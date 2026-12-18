const EMOJI_FALLBACKS = {
  brand: "✨",
  sparkle: "💎",
  product: "🛍️",
  available: "🟢",
  unavailable: "🔴",
  premium: "🌟",
  lightning: "⚡",
  shield: "🛡️"
};

const EMOJI_TOKEN = /\[(brand|sparkle|product|available|unavailable|premium|lightning|shield)\]/g;

async function getConfiguredEmojiIds(env) {
  if (env.TELEGRAM_OWNER_PREMIUM !== "YES" || !env.DB) return {};
  try {
    const result = await env.DB.prepare(
      "SELECT setting_key, setting_value FROM app_settings WHERE setting_key LIKE 'emoji_%'"
    ).all();
    const ids = {};
    for (const row of result.results || []) {
      const role = row.setting_key.slice("emoji_".length);
      if (Object.hasOwn(EMOJI_FALLBACKS, role) && /^\d{5,30}$/.test(String(row.setting_value))) {
        ids[role] = String(row.setting_value);
      }
    }
    return ids;
  } catch {
    return {};
  }
}

export async function applyPremiumEmojiTokens(env, text) {
  const ids = await getConfiguredEmojiIds(env);
  const entities = [];
  let output = "";
  let cursor = 0;
  for (const match of String(text).matchAll(EMOJI_TOKEN)) {
    const [token, role] = match;
    const start = match.index;
    output += String(text).slice(cursor, start);
    const fallback = EMOJI_FALLBACKS[role];
    const offset = output.length; // Telegram entity offsets are UTF-16 code units.
    output += fallback;
    if (ids[role]) {
      entities.push({
        type: "custom_emoji",
        offset,
        length: fallback.length,
        custom_emoji_id: ids[role]
      });
    }
    cursor = start + token.length;
  }
  output += String(text).slice(cursor);
  return { text: output, entities };
}

// A single-owner catalog rehearsal must never send to another chat or
// expose an accidental payment/Paglu/group action through this transport.
const pinnedMethods=new Set(["sendMessage","sendPhoto","sendDocument","sendWidget","answerCallbackQuery","getMe"]);
export function assertTelegramPrivateRecipient(env, method, chatId){
  if(env.TELEGRAM_PRIVATE_RECIPIENT===undefined)return;
  const owner=env.TELEGRAM_PRIVATE_RECIPIENT;
  if(typeof owner!=="string"||!(/^[1-9]\d{0,15}$/).test(owner)||!pinnedMethods.has(method)||
    (!["answerCallbackQuery","getMe"].includes(method)&&String(chatId)!==owner))throw new Error("TELEGRAM_PREVIEW_RECIPIENT_BLOCKED");
}
// Only the isolated, synthetic, single-owner catalog rehearsal is captureable.
// Its recipient/method restrictions still apply. All other transports keep
// their current protection, including explicitly protected real or admin content.
const protectCatalogPreview = env => !(env.APP_MODE==="sandbox"&&env.CATALOG_PREVIEW_SINGLE_OWNER==="YES");
function protectPreview(env, body){
  if(env.TELEGRAM_PRIVATE_RECIPIENT===undefined)return body;
  const protect_content=protectCatalogPreview(env), key=body.reply_markup;
  if(!Array.isArray(key?.keyboard))return {...body,protect_content};
  const keyboard=key.keyboard.map(row=>row.filter(b=>!["🔑 API من","📢 عضویت در کانال"].includes(b.text))).filter(row=>row.length);
  return {...body,protect_content,reply_markup:{...key,keyboard:[...keyboard,[{text:"⚙️ مدیریت آزمایشی"},{text:"خروج از تست"}]]}};
}
async function callTelegram(env, method, body) {
  assertTelegramPrivateRecipient(env,method,body?.chat_id);
  if (!env.TELEGRAM_BOT_TOKEN) throw new Error("TELEGRAM_BOT_TOKEN_MISSING");

  const response = await fetch(
    `https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/${method}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body)
    }
  );

  const payload = await response.json().catch(() => null);
  if (!response.ok || !payload?.ok) {
    const error = new Error(payload?.description || `TELEGRAM_${method}_FAILED`);
    error.status = response.status;
    throw error;
  }
  return payload.result;
}

export async function sendMessage(env, chatId, text, extra = {}) {
  const { text: renderedText, entities } = await applyPremiumEmojiTokens(env, text);
  const body = protectPreview(env,{ chat_id: chatId, text: renderedText, ...extra });
  if (entities.length && !body.entities) body.entities = entities;
  try {
    return await callTelegram(env, "sendMessage", body);
  } catch (error) {
    // If Telegram rejects a custom emoji entity (unsupported owner/account or stale ID),
    // retry once using the ordinary Unicode fallback without custom entities.
    if (entities.length && /custom emoji|custom_emoji|entity|can't parse entities|cannot parse entities/i.test(error.message)) {
      const fallback = { ...body };
      delete fallback.entities;
      return callTelegram(env, "sendMessage", fallback);
    }
    throw error;
  }
}

// Do not pass account, order or operator data to the intentionally public
// storefront transport. Sensitive callers must opt into protected delivery.
export function sendProtectedMessage(env, chatId, text, extra = {}) {
  const { chat_id: _recipient, text: _body, ...options } = extra;
  return sendMessage(env, chatId, text, { ...options, protect_content: true });
}

// Telegram protects production widgets; use a native photo for the shareable catalog.
export function sendShareableCatalogPhoto(env, chatId, photo, text, markup) {
  return sendWelcomePhoto(env, chatId, photo, text, markup, { explicitlyShareable: true });
}

export async function sendWelcomePhoto(env, chatId, photo, text, markup, options = {}) {
  assertTelegramPrivateRecipient(env,"sendPhoto",chatId);
  if (!env.TELEGRAM_BOT_TOKEN) throw new Error("TELEGRAM_BOT_TOKEN_MISSING");
  const render = await applyPremiumEmojiTokens(env, text);
  const form = new FormData();
  form.set("chat_id", String(chatId));
  form.set("photo", photo, "nexora-logo.png");
  form.set("caption", render.text);
  if (markup) form.set("reply_markup", JSON.stringify(protectPreview(env,{reply_markup:markup}).reply_markup));
  if (env.TELEGRAM_PRIVATE_RECIPIENT!==undefined) form.set("protect_content",String(protectCatalogPreview(env)));
  else if (options.explicitlyShareable === true) form.set("protect_content", "false");
  if (render.entities.length) form.set("caption_entities", JSON.stringify(render.entities));
  const result = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendPhoto`, {
    method: "POST",
    body: form
  });
  const payload = await result.json().catch(() => null);
  if (!result.ok || !payload?.ok) throw new Error("TELEGRAM_SEND_WELCOME_PHOTO_FAILED");
  return payload.result;
}

export function sendCatalogWidget(env, chatId, html, caption, markup) {
  return callTelegram(env, "sendWidget", {
    chat_id: chatId, html, caption, reply_markup: markup,
    allow_queries: false, is_shared: false
  });
}

export function answerCallbackQuery(env, callbackQueryId, text = "") {
  return callTelegram(env, "answerCallbackQuery", {
    callback_query_id: callbackQueryId,
    text
  });
}

export function getChatMember(env, chatId, userId) {
  return callTelegram(env, "getChatMember", {
    chat_id: chatId,
    user_id: userId
  });
}

export function getMe(env) {
  return callTelegram(env, "getMe", {});
}

export async function sendReportDocument(env, chatId, csv) {
  assertTelegramPrivateRecipient(env,"sendDocument",chatId);
  if (!env.TELEGRAM_BOT_TOKEN) throw new Error("TELEGRAM_BOT_TOKEN_MISSING");
  const form = new FormData();
  form.set("chat_id", String(chatId));
  form.set("document", new Blob([csv], { type: "text/csv" }), "nexora-sandbox-summary.csv");
  form.set("caption", "نکسورا | گزارش آماری آزمایشی، بدون اطلاعات مشتری");
  if(env.TELEGRAM_PRIVATE_RECIPIENT!==undefined)form.set("protect_content",String(protectCatalogPreview(env)));
  const response = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendDocument`, { method: "POST", body: form });
  const result = await response.json().catch(() => null);
  if (!response.ok || !result?.ok) throw new Error("TELEGRAM_REPORT_FAILED");
  return result.result;
}
