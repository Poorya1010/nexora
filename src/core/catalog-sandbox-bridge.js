import { parseTransferTrackingCommand } from "./transfer-tracking.js";
import { sendMessage } from "../integrations/telegram.js";
import { syncSandboxCatalogSnapshot } from "./package-pricing.js";

export const CATALOG_PREVIEW_DB_MARKER_KEY = "catalog.preview.db.identity.v1";
export const CATALOG_PREVIEW_DB_MARKER = "nexora-catalog-preview-v1";
export const CATALOG_PREVIEW_TTL = 20 * 60_000;
const ownerId = /^[1-9]\d{0,15}$/;
const botToken = /^\d{6,16}:[A-Za-z0-9_-]{20,}$/;
const botUsername = /^[A-Za-z][A-Za-z0-9_]{2,28}bot$/i;
const hookSecret = /^[A-Za-z0-9_-]{24,256}$/;
const webhook = "/telegram/webhook";
const REPLAY_RESET_IDLE = 7 * 24 * 60 * 60_000;
const sessionKey = id => "catalog.preview.session.v1:" + id;
const text = (value, status = 200) =>
  new Response(value, { status, headers: { "Cache-Control": "no-store" } });

function equalSecret(actual, expected) {
  if (typeof actual !== "string" || actual.length !== expected.length) return false;
  let diff = 0;
  for (let i=0;i<actual.length;i++) diff |= actual.charCodeAt(i) ^ expected.charCodeAt(i);
  return diff === 0;
}
function previewOwner(env) {
  const who = env?.CATALOG_PREVIEW_OWNER_TELEGRAM_ID;
  if (env?.APP_MODE !== "catalog" || env.LIVE_CATALOG_PUBLIC_APPROVAL !== "YES" ||
      env.CATALOG_PREVIEW_SANDBOX_APPROVED !== "YES" || typeof who !== "string" || !ownerId.test(who) ||
      !Number.isSafeInteger(Number(who)) || env.CATALOG_OPERATOR_TELEGRAM_ID !== who ||
      typeof env.CATALOG_PREVIEW_DB?.prepare !== "function" || env.DB != null ||
      !botUsername.test(env.CATALOG_TELEGRAM_USERNAME ?? "") || String(env.CATALOG_TELEGRAM_USERNAME).toLowerCase() === "nexoratestbot" ||
      !botToken.test(env.CATALOG_TELEGRAM_BOT_TOKEN ?? "") || !hookSecret.test(env.CATALOG_TELEGRAM_WEBHOOK_SECRET ?? "")) return null;
  if (env.TELEGRAM_BOT_TOKEN === env.CATALOG_TELEGRAM_BOT_TOKEN ||
      env.TELEGRAM_WEBHOOK_SECRET === env.CATALOG_TELEGRAM_WEBHOOK_SECRET) return null;
  return who;
}
function enabled(env, who) {
  const owner = previewOwner(env);
  const id = typeof who === "object" ? who?.id : who;
  return Boolean(owner && (typeof id === "number" || typeof id === "string") &&
    String(id) === owner && who?.is_bot !== true);
}

/* Deliberate fixed vocabulary. No supplier, rate network, notification, live,
   provider-payment, group, credentials, or arbitrary parent env spread. */
function isolatedEnv(env, owner) {
  return Object.freeze({
    DB: env.CATALOG_PREVIEW_DB,
    APP_MODE: "sandbox",
    ADMIN_TELEGRAM_ID: owner,
    TELEGRAM_PRIVATE_RECIPIENT: owner,
    TELEGRAM_BOT_TOKEN: env.CATALOG_TELEGRAM_BOT_TOKEN,
    TELEGRAM_WEBHOOK_SECRET: env.CATALOG_TELEGRAM_WEBHOOK_SECRET,
    CATALOG_PREVIEW_SINGLE_OWNER: "YES",
    SANDBOX_FULL_PACKAGE: "YES",
    SANDBOX_PHASE7: "YES",
    SANDBOX_TRANSFER_CHECKOUT: "YES"
  });
}
function botActor(env, value) {
  return value?.is_bot === true && Number.isSafeInteger(value.id) &&
    String(value.id) === env.CATALOG_TELEGRAM_BOT_TOKEN.split(":",1)[0];
}
function ownerChat(message, owner) {
  return message?.chat?.type === "private" && Number.isSafeInteger(message.chat.id) && String(message.chat.id) === owner;
}
function messageActor(from, owner) {
  return from?.is_bot === false && Number.isSafeInteger(from.id) && String(from.id) === owner;
}
const utf8 = s => new TextEncoder().encode(s).length;
const catalogCommand = /^(?:\/start(?:@[a-z0-9_]+)?(?:\s|$)|\/(?:help|catalog|admin|catalogstatus)(?:@[a-z0-9_]+)?$)/i;
const catalogLabels = new Set(["🏠 صفحه اصلی","🛍️ محصولات","ℹ️ راهنمای خرید","⚙️ مدیریت"]);
const previewLabels = new Set(["🛒 خرید محصول","💰 کیف پول من","📦 سفارش‌های من","🎫 پشتیبانی","🎁 دعوت و کسب اعتبار","📘 راهنمای استفاده","⚙️ مدیریت آزمایشی","🧾 رسیدهای آزمایشی"]);
const previewCommand = /^\/(?:previewadmin|search|wallet|paysupport|maintenance|producthelp|addproduct|editproduct|hideproduct|showproduct|setmargin|tickets?|closeticket|transferreviews)(?:\s|$)/i;
const previewCallback = /^(?:admin|at|buy|catalog|catx|cp|dack|dos|membership|orders|p7f|pkgadm|product|products|receipt|support|trx|twv|w|w7|wallet|xpay|xtoh):[a-z0-9_:.-]{1,61}$/i;
const blockedCallback = /^(?:w7:resend|pkgadm:ann:|p7f:manual|p7f:deliver|admin:manualorder|admin:emoji|dos:refund)/i;
const blockedText = /(?:[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9.-]+\.[a-z]{2,}|(?:^|[^\p{L}\p{N}])(?:[+() -]*\p{Nd}){10,}(?=$|[^\p{L}\p{N}])|\b\d{6,16}:[A-Za-z0-9_-]{20,}\b)/iu;
function controlCommand(input, name, username) {
  const m = /^\/([a-z]+)(?:@([a-z0-9_]+))?$/i.exec(input);
  return m?.[1]?.toLowerCase() === name &&
    (!m[2] || m[2].toLowerCase() === username.toLowerCase());
}
const portedMessage = (who, message, value, reply) => ({
  message_id: message.message_id, date: Number.isSafeInteger(message.date) ? message.date : 0,
  chat: { id: Number(who), type: "private" },
  from: { id: Number(who), is_bot: false, first_name: "اپراتور آزمایشی" },
  text: value, ...(reply ? { reply_to_message: reply } : {})
});
function mediaOrContact(message) {
  return ["contact","photo","document","video","audio","voice","animation","video_note","sticker",
    "location","venue","passport_data","successful_payment","refunded_payment","invoice","web_app_data","business_connection_id",
    "forward_origin","forward_from","forward_from_chat","users_shared","chat_shared","poll","dice"]
    .some(field => message?.[field] != null);
}
function markerConfirmed(env) {
  return env.CATALOG_PREVIEW_DB.prepare("SELECT setting_value FROM app_settings WHERE setting_key=?1")
    .bind(CATALOG_PREVIEW_DB_MARKER_KEY).first().then(row => row?.setting_value === CATALOG_PREVIEW_DB_MARKER);
}
async function setControl(env, owner, updateId, activeUntil, at, resetBefore) {
  const res = await env.CATALOG_PREVIEW_DB.prepare(
    `INSERT INTO app_settings(setting_key,setting_value,updated_by,updated_at)
       VALUES(?1,json_object('controlId',CAST(?2 AS INTEGER),'activeUntil',CAST(?3 AS INTEGER)),?4,?5)
     ON CONFLICT(setting_key) DO UPDATE SET setting_value=excluded.setting_value,
       updated_by=excluded.updated_by,updated_at=excluded.updated_at
     WHERE app_settings.updated_by=?4 AND json_valid(app_settings.setting_value)
       AND json_type(app_settings.setting_value,'$.controlId')='integer'
       AND (json_extract(app_settings.setting_value,'$.controlId')<?2
            OR (?6 IS NOT NULL AND app_settings.updated_at<?6))`
  ).bind(sessionKey(owner), updateId, activeUntil, owner, new Date(at).toISOString(), resetBefore).run();
  return Number(res.meta?.changes || 0) === 1;
}
async function activeSession(env, owner, now, updateId) {
  const row = await env.CATALOG_PREVIEW_DB.prepare(
    "SELECT setting_value FROM app_settings WHERE setting_key=?1 AND updated_by=?2"
  ).bind(sessionKey(owner),owner).first();
  let state;
  try { state = JSON.parse(row?.setting_value ?? "null"); } catch { return false; }
  return Number.isSafeInteger(state?.activeUntil) && state.activeUntil > now &&
    state.activeUntil<=now+CATALOG_PREVIEW_TTL && Number.isSafeInteger(state.controlId) &&
    updateId>state.controlId;
}
async function prime(env, at) {
  await syncSandboxCatalogSnapshot(env,{now:at});
  await env.DB.prepare(
    `INSERT INTO sandbox_transfer_registration(telegram_id,step,expires_at,updated_at)
      VALUES(?1,'complete',?2,?3)
      ON CONFLICT(telegram_id) DO UPDATE SET step='complete',expires_at=excluded.expires_at,updated_at=excluded.updated_at`
  ).bind(env.ADMIN_TELEGRAM_ID,at+CATALOG_PREVIEW_TTL,at).run();
}

export function createCatalogSandboxBridge({sandboxFetch,now=Date.now,notify=sendMessage}={}) {
  if (typeof sandboxFetch !== "function" || typeof now !== "function" || typeof notify !== "function")
    throw new TypeError("CATALOG_PREVIEW_HANDLERS_REQUIRED");

  async function dispatch(req,env,update,who,{verified,enter=false,exit=false,onExit}={}) {
    if (verified !== true || req?.method !== "POST" || !enabled(env,who) ||
        new URL(req.url).pathname !== webhook ||
        !equalSecret(req.headers.get("X-Telegram-Bot-Api-Secret-Token"),env.CATALOG_TELEGRAM_WEBHOOK_SECRET) ||
        !Number.isSafeInteger(update?.update_id) || update.update_id < 0 ||
        Object.keys(update).some(key=>!["update_id","message","callback_query"].includes(key))) return null;

    const owner=previewOwner(env), q=update.callback_query, m=q?.message??update.message;
    if ((q&&update.message) || !ownerChat(m,owner) || !messageActor(q?.from??m?.from,owner) ||
        !Number.isSafeInteger(m.message_id) || m.message_id<1) return null;
    if (q && (!botActor(env,m.from) || typeof q.id!=="string" || !/^[0-9]{1,64}$/.test(q.id))) return null;

    const data=typeof q?.data==="string"?q.data:"";
    const plain=typeof m.text==="string"?m.text.trim():"";
    const username=env.CATALOG_TELEGRAM_USERNAME;
    const wantsExit=q ? data==="nxa:previewoff" : plain==="خروج از تست"||plain==="↩️ خروج از تست"||controlCommand(plain,"previewoff",username);
    const wantsEnter=q ? data==="nxa:preview" : plain==="🧪 نسخهٔ آزمایشی"||controlCommand(plain,"preview",username);
    // Outer router may mark its exact entry shortcuts, but may not turn a public
    // browse, operator status, or arbitrary callback into a sandbox action.
    if ((enter&&!wantsEnter) || (exit&&!wantsExit)) return null;
    if (!wantsEnter&&!wantsExit && (q ? /^(?:nxc:|nxa:)/.test(data) : catalogLabels.has(plain)||catalogCommand.test(plain))) return null;

    const at=now();
    if (!Number.isSafeInteger(at) || at<1 || at+CATALOG_PREVIEW_TTL>8.64e15) return null;
    let reply=null;
    const to=m.reply_to_message;
    const optedInReply=!q&&!!to&&ownerChat(to,owner)&&botActor(env,to.from)&&
      Number.isSafeInteger(to.message_id)&&to.message_id>0&&typeof to.text==="string"&&utf8(to.text)<=4096;

    // Media/contact and sensitive raw text are never passed to sandbox storage.
    // Once preview is active, a rejected fixture attempt is consumed rather than
    // accidentally becoming a public catalog command.
    const rejected=!q&&(mediaOrContact(m)||blockedText.test(plain)||utf8(plain)>4096);
    const supported=q?utf8(data)<=64&&previewCallback.test(data)&&!blockedCallback.test(data):
      previewLabels.has(plain)||previewCommand.test(plain)||parseTransferTrackingCommand(plain)!==null||optedInReply||rejected;
    if(!wantsExit&&!wantsEnter&&!supported)return null;

    try {
      if(!await markerConfirmed(env))return wantsEnter||wantsExit?text("preview unavailable",503):null;
      const mapped=isolatedEnv(env,owner);
      // Telegram can pick a new random update id after a week without
      // updates. Only a recent direct owner message can reset an old control.
      const sentAt=Number.isSafeInteger(m.date)?m.date*1000:0;
      const resetBefore=!q&&sentAt>0&&sentAt<=at&&at-sentAt<300_000&&at>REPLAY_RESET_IDLE
        ? new Date(at-REPLAY_RESET_IDLE).toISOString() : null;
      if(wantsExit){
        if(!await setControl(env,owner,update.update_id,0,at,resetBefore))return text("duplicate");
        return typeof onExit==="function" ? await onExit() : null;
      }
      if(wantsEnter){
        // Prepare only synthetic contact and price state; never run the old
        // contact registration or fetch a market rate on this worker.
        if(!await setControl(env,owner,update.update_id,0,at,resetBefore))return text("duplicate");
        await prime(mapped,at);
        const activated=await env.CATALOG_PREVIEW_DB.prepare(
          `UPDATE app_settings SET setting_value=json_set(setting_value,'$.activeUntil',CAST(?1 AS INTEGER))
           WHERE setting_key=?2 AND updated_by=?3 AND json_valid(setting_value) AND json_extract(setting_value,'$.controlId')=?4`
        ).bind(at+CATALOG_PREVIEW_TTL,sessionKey(owner),owner,update.update_id).run();
        if(Number(activated.meta?.changes || 0)!==1)return text("duplicate");
      }else if(!await activeSession(env,owner,at,update.update_id))return null;

      if(rejected){
        // Never pass through the attachment, caption, contact or rejected input.
        await notify(mapped,Number(owner),
          "این ورودی در تمرین پذیرفته نمی‌شود. عکس یا اطلاعات واقعی نفرست. برای رسید نمونه، روی همان فرم رسید «پاسخ» بزن و فقط TEST بنویس.");
        return text("preview only accepts synthetic text");
      }
      if(optedInReply)reply={
        message_id:to.message_id,date:Number.isSafeInteger(to.date)?to.date:0,
        chat:{id:Number(owner),type:"private"},
        from:{id:to.from.id,is_bot:true},text:to.text
      };
      const start=wantsEnter?"/start":
        plain==="🧾 رسیدهای آزمایشی"?"/transferreviews":
        (plain==="⚙️ مدیریت آزمایشی"||controlCommand(plain,"previewadmin",username))?"/admin":plain;
      const delegated=q&&!wantsEnter ? { callback_query:{
        id:q.id,data,from:{id:Number(owner),is_bot:false,first_name:"اپراتور آزمایشی"},
        message:{message_id:m.message_id,date:Number.isSafeInteger(m.date)?m.date:0,chat:{id:Number(owner),type:"private"},
          from:{id:m.from.id,is_bot:true}}
      }} : { message:portedMessage(owner,m,start,reply) };
      const forwarded=new Request(req.url,{method:"POST",
        headers:{"Content-Type":"application/json","X-Telegram-Bot-Api-Secret-Token":env.CATALOG_TELEGRAM_WEBHOOK_SECRET},
        body:JSON.stringify({update_id:update.update_id,...delegated})});
      return await sandboxFetch(forwarded,mapped);
    } catch { return text("preview unavailable",503); }
  }
  return Object.freeze({enabled,dispatch});
}
