import { resolveAppMode } from "../core/mode.js";
import { sendMessage } from "../integrations/telegram.js";

const subjects = {
  general: "درخواست پشتیبانی",
  payment: "مشکل پرداخت آزمایشی",
  delivery: "مشکل تحویل آزمایشی"
};
const statuses = {
  open: "باز",
  waiting_admin: "در انتظار پاسخ پشتیبانی",
  waiting_user: "در انتظار پاسخ شما",
  closed: "بسته"
};
const disposable = /[\u0000-\u0008\u000b-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g;
const privateOwnChat = (chat, from) => chat?.type === "private" && Number.isSafeInteger(from?.id) &&
  from.id > 0 && String(chat.id) === String(from.id);
const isAdmin = (env, from) => String(from.id) === String(env.ADMIN_TELEGRAM_ID || "");
const clean = value => String(value ?? "").replace(disposable, "").trim();
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const findOpen = (DB, user) => DB.prepare(
  "SELECT id, subject, status FROM tickets WHERE telegram_id=?1 AND environment='sandbox' AND status!='closed' ORDER BY updated_at DESC, id DESC LIMIT 1"
).bind(user).first();

const menuButtons = [
  [{ text: "💳 مشکل پرداخت", callback_data: "support:open:payment" },
   { text: "📦 مشکل تحویل", callback_data: "support:open:delivery" }],
  [{ text: "🗨️ درخواست دیگر", callback_data: "support:open:general" }],
  [{ text: "🗂️ تاریخچهٔ تیکت‌ها", callback_data: "support:list:0" }]
];
function send(env, chat, lines, rows) {
  return sendMessage(env, chat.id, lines.join("\n"), {
    protect_content: true,
    link_preview_options: { is_disabled: true },
    ...(rows?.length ? { reply_markup: { inline_keyboard: rows } } : {})
  });
}

async function openTicket(env, chat, user, category) {
  const subject = subjects[category];
  const id = crypto.randomUUID();
  await env.DB.prepare(
    "INSERT INTO tickets(id,telegram_id,subject,status,environment) SELECT ?1,?2,?3,'open','sandbox' WHERE NOT EXISTS (SELECT 1 FROM tickets WHERE telegram_id=?2 AND environment='sandbox' AND status!='closed')"
  ).bind(id, user, subject).run();
  const ticket = await findOpen(env.DB, user);
  if (!ticket) return send(env, chat, ["تیکت قبلی بسته شد؛ دوباره تلاش کن."], menuButtons);
  return send(env, chat, [
    "🎫 " + (ticket.id === id ? "تیکت آزمایشی ایجاد شد." : "تیکت باز شما"),
    "موضوع: " + ticket.subject,
    "وضعیت: " + statuses[ticket.status],
    "کد پیگیری: " + ticket.id,
    "",
    "متن، عکس یا فایل را همین‌جا بفرست. رمز، توکن یا اطلاعات کارت نفرست."
  ], [
    [{ text: "💬 پیام‌های تیکت", callback_data: "support:ticket:" + ticket.id }],
    ...menuButtons
  ]);
}

async function listTickets(env, chat, user, page) {
  const size = 6;
  const { results = [] } = await env.DB.prepare(
    "SELECT id, subject, status FROM tickets WHERE telegram_id=?1 AND environment='sandbox' ORDER BY updated_at DESC, id DESC LIMIT ?2 OFFSET ?3"
  ).bind(user, size + 1, page * size).all();
  const displayed = results.slice(0, size);
  const rows = displayed.map(t => [{
    text: (clean(t.subject).slice(0, 28) || "تیکت") + " · " + statuses[t.status],
    callback_data: "support:ticket:" + t.id
  }]);
  const nav = [];
  if (page > 0) nav.push({ text: "‹ صفحهٔ قبل", callback_data: "support:list:" + (page - 1) });
  if (results.length > size && page < 999) nav.push({ text: "صفحهٔ بعد ›", callback_data: "support:list:" + (page + 1) });
  return send(env, chat, ["🗂️ تیکت‌های آزمایشی من", displayed.length ? "برای دیدن پیام‌ها یک تیکت رو انتخاب کن." : "تیکتی در این صفحه نیست."],
    [...rows, ...(nav.length ? [nav] : []), ...menuButtons.slice(0, 2)]);
}

async function ticketDetails(env, chat, user, id, page) {
  const ticket = await env.DB.prepare(
    "SELECT id, subject, status FROM tickets WHERE id=?1 AND telegram_id=?2 AND environment='sandbox'"
  ).bind(id, user).first();
  if (!ticket) return send(env, chat, ["این تیکت یافت نشد."], menuButtons);
  const { results = [] } = await env.DB.prepare(
    "SELECT sender_telegram_id,message_text,telegram_file_id FROM ticket_messages WHERE ticket_id=?1 ORDER BY created_at DESC,rowid DESC LIMIT 6 OFFSET ?2"
  ).bind(id, page * 5).all();
  const lines = [
    "🎫 " + clean(ticket.subject).slice(0, 100),
    "وضعیت: " + statuses[ticket.status],
    "کد پیگیری: " + id,
    ""
  ];
  for (const msg of results.slice(0, 5).reverse()) {
    const sender = String(msg.sender_telegram_id) === user ? "شما" : "پشتیبانی";
    lines.push(sender + ": " + (clean(msg.message_text).slice(0, 650) || "بدون متن") +
      (msg.telegram_file_id ? " 📎 پیوست ثبت شده" : ""));
  }
  if (!results.length) lines.push("در این صفحه پیامی ثبت نشده.");
  const nav = [];
  if (page > 0) nav.push({ text: "‹ پیام‌های جدیدتر", callback_data: "support:ticket:" + id + ":" + (page - 1) });
  if (results.length > 5 && page < 999) nav.push({ text: "پیام‌های قدیمی‌تر ›", callback_data: "support:ticket:" + id + ":" + (page + 1) });
  return send(env, chat, lines, [...(nav.length ? [nav] : []), menuButtons.at(-1)]);
}

async function listAttachments(env, chat, ticketId) {
  const { results = [] } = await env.DB.prepare(
    "SELECT m.id,m.telegram_file_id FROM ticket_messages m JOIN tickets t ON t.id=m.ticket_id WHERE t.id=?1 AND t.environment='sandbox' AND (m.telegram_file_id LIKE 'photo:%' OR m.telegram_file_id LIKE 'document:%') ORDER BY m.created_at DESC,m.rowid DESC LIMIT 12"
  ).bind(ticketId).all();
  return send(env, chat, ["📎 پیوست‌های پشتیبانی آزمایشی", results.length ? "پیوست موردنظر را باز کن." : "پیوستی برای نمایش پیدا نشد."],
    results.map((item, index) => [{ text: "مشاهدهٔ پیوست " + (index + 1), callback_data: "support:file:" + item.id }]));
}

async function sendAttachment(env, chat, messageId) {
  const found = await env.DB.prepare(
    "SELECT m.telegram_file_id FROM ticket_messages m JOIN tickets t ON t.id=m.ticket_id WHERE m.id=?1 AND t.environment='sandbox'"
  ).bind(messageId).first();
  const attachment = /^(photo|document):([A-Za-z0-9_-]{1,2048})$/.exec(found?.telegram_file_id || "");
  if (!attachment) return send(env, chat, ["پیوست قابل نمایش نیست."]);
  const [, type, handle] = attachment;
  const method = type === "photo" ? "sendPhoto" : "sendDocument";
  // Reuse Telegram's file handle without downloading, logging or disclosing it.
  try {
    const response = await fetch("https://api.telegram.org/bot" + env.TELEGRAM_BOT_TOKEN + "/" + method, {
      method: "POST",
      headers: { "content-type": "application/json" },
      signal: AbortSignal.timeout(6000),
      body: JSON.stringify({ chat_id: chat.id, [type]: handle, protect_content: true })
    });
    if (!response.ok || !(await response.json()).ok) throw new Error("Unsent");
  } catch {
    return send(env, chat, ["تلگرام نتوانست این پیوست را نمایش دهد."]);
  }
}

export async function packageSupportMessage(env, message) {
  if (resolveAppMode(env) !== "sandbox") return false;
  const { chat, from } = message;
  const text = clean(message.text);
  const adminFiles = /^\/supportfiles(?:\s+(.*))?$/iu.exec(text);
  const group = text === "🎫 پشتیبانی";
  const category = group ? "general" : text === "/paysupport" ? "payment" : text === "/deliverysupport" ? "delivery" : null;
  if (!category && !adminFiles && text !== "/supporthistory" && text !== "/support") return false;
  if (!privateOwnChat(chat, from)) {
    if (!adminFiles && chat?.id != null) await send(env, chat, ["برای پشتیبانی به گفت‌وگوی خصوصی ربات برو."]);
    return true;
  }
  const user = String(from.id);
  if (adminFiles) {
    if (isAdmin(env, from)) {
      if (uuid.test(adminFiles[1] || "")) await listAttachments(env, chat, adminFiles[1]);
      else await send(env, chat, ["فرمت: /supportfiles شناسه-تیکت"]);
    }
  } else if (text === "/supporthistory") await listTickets(env, chat, user, 0);
  else if (category) await openTicket(env, chat, user, category);
  else await send(env, chat, ["🎫 پشتیبانی نکسورا", "موضوع درخواست را انتخاب کن."], menuButtons);
  return true;
}

export async function packageSupportCallback(env, query) {
  if (resolveAppMode(env) !== "sandbox" || !query.data?.startsWith("support:")) return false;
  const chat = query.message?.chat;
  if (!privateOwnChat(chat, query.from)) return true;
  const user = String(query.from.id);
  const [, action, value, pageValue, extra] = query.data.split(":");
  if (extra !== undefined) return true;
  const page = (raw) => /^\d{1,3}$/.test(raw ?? "0") ? Number(raw ?? "0") : null;
  if (action === "open" && /^(general|payment|delivery)$/.test(value) && pageValue === undefined) {
    await openTicket(env, chat, user, value);
  } else if (action === "list" && pageValue === undefined && page(value) !== null) {
    await listTickets(env, chat, user, page(value));
  } else if (action === "ticket" && uuid.test(value) && page(pageValue) !== null) {
    await ticketDetails(env, chat, user, value, page(pageValue));
  } else if (action === "file" && isAdmin(env, query.from) && uuid.test(value) && pageValue === undefined) {
    await sendAttachment(env, chat, value);
  }
  return true;
}

export async function packageSupportFallback(env, message) {
  if (resolveAppMode(env) !== "sandbox" || !privateOwnChat(message.chat, message.from)) return false;
  const user = String(message.from.id);
  const raw = clean(message.text ?? message.caption);
  // Known shop menus are routed earlier. Unknown slash commands are never ticket content.
  if (raw.startsWith("/") || message.forward_origin || message.forward_date || message.via_bot) return false;
  const photo = Array.isArray(message.photo) ? message.photo.at(-1)?.file_id : null;
  const document = message.document?.file_id;
  const handle = photo || document;
  const attachment = /^[A-Za-z0-9_-]{1,2048}$/.test(handle || "") ? (photo ? "photo:" : "document:") + handle : null;
  if (!raw && !attachment) return false;
  const ticket = await findOpen(env.DB, user);
  if (!ticket) return false;
  const now = new Date().toISOString();
  const result = await env.DB.batch([
    env.DB.prepare(
      "INSERT INTO ticket_messages(id,ticket_id,sender_telegram_id,message_text,telegram_file_id) SELECT ?1,id,?2,?3,?4 FROM tickets WHERE id=?5 AND telegram_id=?2 AND environment='sandbox' AND status!='closed'"
    ).bind(crypto.randomUUID(), user, raw.slice(0, 3500) || null, attachment, ticket.id),
    env.DB.prepare(
      "UPDATE tickets SET status='waiting_admin', updated_at=?1 WHERE id=?2 AND telegram_id=?3 AND environment='sandbox' AND status!='closed'"
    ).bind(now, ticket.id, user)
  ]);
  if (!result[0]?.meta?.changes) return false;
  await send(env, message.chat, ["✅ پیام به تیکت پشتیبانی اضافه شد."], [
    [{ text: "مشاهدهٔ وضعیت تیکت", callback_data: "support:ticket:" + ticket.id }]
  ]);
  return true;
}
