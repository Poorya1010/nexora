import { sendMessage } from "../integrations/telegram.js";
import { readDeliveryEvidence, sendTrackedReceipt, syntheticDeliveryCodes } from "./order-delivery-evidence.js";
import { plainText } from "./catalog-view.js";
import { countFa } from "./brand.js";
import { SANDBOX_PRODUCTS } from "../core/sandbox.js";

const ORDER_ID = /^(?:stars_|sandbox_|manual_)[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const GROUP_ID = /^-100[0-9]{6,12}$/;
const USER_ID = /^[1-9][0-9]{0,15}$/;
const validUser = id => USER_ID.test(String(id)) && Number.isSafeInteger(Number(id));
const SERVICE_ID = /^[a-z0-9_-]{1,48}$/i;
const EVENT_KEY = /^[a-z0-9][a-z0-9:_-]{0,95}$/i;
const NONCE = /^[a-f0-9]{32}$/;
const DESTINATION = "sandbox.announcements.private_destination.v1";
const home = { text: "‹ پیش‌نمایش اعلان‌ها", callback_data: "pkgadm:announcements" };
const safe = env => env?.APP_MODE === "sandbox" && env?.SANDBOX_FULL_PACKAGE === "YES" && env.DB;
function privateOwner(env, chat, user) {
  return Boolean(safe(env) && chat?.type === "private" && validUser(user) &&
    String(chat.id) === String(user) && String(user) === String(env.ADMIN_TELEGRAM_ID ?? ""));
}
const send = (env, chat, text, rows = [[home]]) =>
  sendMessage(env, chat, text, { reply_markup: { inline_keyboard: rows } });

function configuredGroup(env) {
  const id = String(env.SANDBOX_ANNOUNCEMENT_GROUP_ID ?? "");
  return env.SANDBOX_ANNOUNCEMENT_GROUP_VERIFIED_PRIVATE === "YES" && GROUP_ID.test(id) ? id : null;
}

async function approvedGroup(env) {
  const configured = configuredGroup(env);
  if (!configured) return null;
  const row = await env.DB.prepare(
    "SELECT setting_value, updated_by FROM app_settings WHERE setting_key=?1"
  ).bind(DESTINATION).first();
  return row?.setting_value === configured && row.updated_by === String(env.ADMIN_TELEGRAM_ID ?? "") ? configured : null;
}

function publicTitle(value) {
  return plainText(String(value ?? "")
    .replace(/https?:\/\/\S+|(?:www\.|t\.me\/)\S+|(?:\S+@\S+\.[\w]+)|@[a-z0-9_]+/gi, "")
    .replace(/[-+]?\p{Decimal_Number}{7,}/gu, "")
    .replace(/\[(?:brand|product|available|unavailable|sparkle|premium)\]/gi, ""), 76);
}
const coarseTime = new Intl.DateTimeFormat("fa-IR", { timeZone: "Asia/Tehran", month: "short", day: "numeric", hour: "2-digit", hourCycle: "h23" });
function tehranHour(raw) {
  const date = new Date(raw);
  if (!raw || Number.isNaN(date.getTime())) return null;
  const parts = coarseTime.formatToParts(date);
  const piece = type => parts.find(part => part.type === type)?.value;
  return `${piece("day")} ${piece("month")}، حدود ساعت ${piece("hour")} تهران`;
}

function makeNotice(env, { kind, title, quantity, at, serviceId, added }) {
  const time = tehranHour(at);
  if (!time || !["delivery", "restock", "stock", "inventory"].includes(kind) || !Number.isSafeInteger(quantity) || quantity < 0 ||
      (kind !== "stock" && quantity === 0)) return null;
  const username = String(env.SANDBOX_TELEGRAM_BOT_USERNAME ?? "").replace(/^@/, "");
  const url = kind !== "stock" && /^[A-Za-z][A-Za-z0-9_]{1,28}bot$/i.test(username)
    ? `https://t.me/${username}?start=${SERVICE_ID.test(serviceId ?? "") && serviceId !== "MANUAL_ORDER" ? "p_"+serviceId : "nexora"}` : null;
  const headline = {
    delivery: "✅ تحویل آزمایشی موفق",
    restock: "🟢 شارژ موجودی آزمایشی",
    stock: "🔴 محصول آزمایشی ناموجود شد",
    inventory: "📊 وضعیت فعلی موجودی آزمایشی"
  }[kind];
  return { url, text: [
    `✦ NEXORA | نکسورا • ${headline}`, "",
    `📦 محصول: ${publicTitle(title) || "محصول آزمایشی"}`,
    ...(kind === "restock" && Number.isSafeInteger(added) && added > 0 ? [`➕ اضافه‌شده: ${countFa(added)}`] : []),
    `${kind === "delivery" ? "🔢 تعداد تحویل" : "📊 موجودی"}: ${countFa(quantity)}`,
    `🕒 ${time}`, "", "🧪 رویداد محیط آزمایشی؛ خرید یا پرداخت واقعی نیست."
  ].join("\n") };
}

async function loadDelivered(env, orderId) {
  if (!safe(env) || !ORDER_ID.test(orderId)) return null;
  const order = await env.DB.prepare(
    `SELECT id, telegram_id, service_id, quantity, status, updated_at, delivered_products_json
       FROM orders WHERE environment='sandbox' AND status='delivered' AND supplier_order_id IS NULL AND id=?1`
  ).bind(orderId).first();
  const codes = syntheticDeliveryCodes(order);
  return order && codes.length && validUser(order.telegram_id) ? { order, codes } : null;
}

async function deliveryNotice(env, order) {
  const evidence = await readDeliveryEvidence(env, order.id);
  if (evidence?.status !== "sent") return null;
  const product = await env.DB.prepare(
    "SELECT COALESCE(display_name,name) AS title FROM products WHERE service_id=?1 AND environment='sandbox' AND visible=1"
  ).bind(order.service_id).first();
  const title = product?.title || SANDBOX_PRODUCTS.find(item => item.service_id === order.service_id)?.name ||
    (order.service_id === "MANUAL_ORDER" ? "سفارش دستی آزمایشی" : "محصول آزمایشی");
  return makeNotice(env, { kind: "delivery", title, quantity: order.quantity, at: evidence.at || order.updated_at, serviceId:order.service_id });
}

async function insertStage(env, kind, eventKey, dest, notice, stockGuard = null) {
  const changed = await env.DB.prepare(
    `INSERT OR IGNORE INTO sandbox_announcement_staging(kind,event_key,destination,preview_text,shop_url)
        SELECT ?1,?2,?3,?4,?5 WHERE EXISTS (
          SELECT 1 FROM app_settings WHERE setting_key=?6 AND setting_value=?3 AND updated_by=?7
        ) AND (
          (?1='delivery' AND EXISTS (
            SELECT 1 FROM orders WHERE environment='sandbox' AND status='delivered' AND supplier_order_id IS NULL
              AND id=?2 AND delivered_products_json IS NOT NULL
          )) OR (?1 IN ('stock','restock') AND EXISTS (
            SELECT 1 FROM products WHERE environment='sandbox' AND source='manual' AND visible=1
              AND service_id=?8 AND manual_stock=?9 AND updated_at=?10
          ))
        )`
  ).bind(kind, eventKey, dest, notice.text, notice.url, DESTINATION, String(env.ADMIN_TELEGRAM_ID),
    stockGuard?.serviceId ?? null, stockGuard?.after ?? null, stockGuard?.updatedAt ?? null).run();
  return Number(changed.meta?.changes || 0) === 1;
}

export async function stageSandboxDeliveryAnnouncement(env, { orderId } = {}) {
  if (!safe(env) || !ORDER_ID.test(orderId)) return false;
  const dest = await approvedGroup(env);
  if (!dest) return false;
  const delivered = await loadDelivered(env, orderId);
  const notice = delivered && await deliveryNotice(env, delivered.order);
  return notice ? insertStage(env, "delivery", orderId, dest, notice) : false;
}

async function stockItem(env, serviceId) {
  if (!SERVICE_ID.test(serviceId)) return null;
  return env.DB.prepare(
    `SELECT COALESCE(display_name,name) AS title, manual_stock, updated_at
      FROM products WHERE service_id=?1 AND environment='sandbox' AND source='manual' AND visible=1`
  ).bind(serviceId).first();
}

export async function stageSandboxStockAnnouncement(env, { serviceId, before, after, eventKey } = {}) {
  if (!safe(env) || !SERVICE_ID.test(serviceId) || !EVENT_KEY.test(eventKey) ||
      !Number.isSafeInteger(before) || before < 0 || !Number.isSafeInteger(after) || after < 0) return false;
  const kind = before > 0 && after === 0 ? "stock" : before === 0 && after > 0 ? "restock" : null;
  if (!kind) return false;
  const dest = await approvedGroup(env);
  if (!dest) return false;
  const item = await stockItem(env, serviceId);
  const notice = item?.manual_stock === after && makeNotice(env,
    { kind, title: item.title, quantity: after, at: item.updated_at, serviceId, added:after-before });
  return notice ? insertStage(env, kind, eventKey, dest, notice, { serviceId, after, updatedAt: item.updated_at }) : false;
}

function preview(env, chatId, notice) {
  if (!notice) return send(env, chatId, "رویداد آزمایشی معتبر برای پیش‌نمایش پیدا نشد.");
  const rows = [...(notice.url ? [[{ text: "🛒 خرید آزمایشی", url: notice.url, style: "success" }]] : []), [home]];
  return send(env, chatId, "🔒 فقط پیش‌نمایش مدیر | هیچ پیام گروهی ارسال نمی‌شود.\n\n" + notice.text, rows);
}

const stagedSize = 6;
const stagedKind = { delivery: "تحویل آزمایشی", stock: "ناموجود شد", restock: "شارژ مجدد" };
async function stagedList(env, chatId, page) {
  const destination = await approvedGroup(env);
  if (!destination) return send(env, chatId, "ابتدا مقصد خصوصی دقیق را فعال کن.");
  const { results = [] } = await env.DB.prepare(
    `SELECT rowid AS row_key, kind FROM sandbox_announcement_staging
      WHERE destination=?1 ORDER BY rowid DESC LIMIT ?2 OFFSET ?3`
  ).bind(destination, stagedSize + 1, page * stagedSize).all();
  const buttons = results.slice(0, stagedSize).map((item, index) => [{
    text: `${countFa(page * stagedSize + index + 1)}. ${stagedKind[item.kind]}`,
    callback_data: `pkgadm:ann:show:${item.row_key}`
  }]);
  const pages = [];
  if (page > 0) pages.push({ text: "‹ قبلی", callback_data: `pkgadm:ann:list:${page - 1}` });
  if (page < 9_999 && results.length > stagedSize) pages.push({ text: "بعدی ›", callback_data: `pkgadm:ann:list:${page + 1}` });
  return send(env, chatId, buttons.length ? "📋 مرحله‌بندی خصوصی | هیچ پیام واقعی ارسال نشده است." : "در این صفحه موردی ثبت نشده است.",
    [...buttons, ...(pages.length ? [pages] : []), [home]]);
}

async function stagedPreview(env, chatId, id) {
  const destination = await approvedGroup(env);
  if (!destination) return send(env, chatId, "مرحله‌بندی برای مقصد فعلی خاموش است.");
  const row = await env.DB.prepare(
    `SELECT preview_text, shop_url FROM sandbox_announcement_staging
      WHERE destination=?1 AND rowid=?2`
  ).bind(destination, id).first();
  const url = /^https:\/\/t\.me\/[a-z][a-z0-9_]{1,28}bot\?start=(?:nexora|p_[a-z0-9_-]{1,48})$/i.test(row?.shop_url ?? "") ? row.shop_url : null;
  return preview(env, chatId, row ? { text: row.preview_text, url } : null);
}

async function homeMenu(env, chatId) {
  const destination = await approvedGroup(env);
  return send(env, chatId, [
    "📣 اعلان‌های آزمایشی نکسورا",
    `مرحله‌بندی گروه خصوصی: ${destination ? "فعال برای گروه تأییدشده" : "خاموش"}`,
    "ارسال به گروه در این نسخه خاموش است.",
    "",
    "رسید تحویل برای پیش‌نمایش: /announcepreview شناسه‌سفارش",
    "نمونهٔ موجودی فعلی: /announcestock شناسه‌محصول",
    "تأیید مقصد مجاز: /announcedestination شناسه‌عددی یا off",
    "ارسال دوبارهٔ کد ساختگی به خریدار: /deliveryresend شناسه‌سفارش"
  ].join("\n"), [
    ...(destination ? [[{ text: "📋 موارد آمادهٔ مرور", callback_data: "pkgadm:ann:list:0" }]] : []),
    [{ text: "‹ داشبورد", callback_data: "pkgadm:home" }]
  ]);
}

async function setDestination(env, chatId, actor, value) {
  if (value !== "off" && value !== configuredGroup(env)) return send(env, chatId, "این گروه به عنوان مقصد خصوصیِ مجاز تنظیم نشده است.");
  await env.DB.prepare(
    `INSERT INTO app_settings(setting_key,setting_value,updated_by,updated_at) VALUES(?1,?2,?3,?4)
        ON CONFLICT(setting_key) DO UPDATE SET setting_value=excluded.setting_value,
          updated_by=excluded.updated_by,updated_at=excluded.updated_at`
  ).bind(DESTINATION, value, String(actor), new Date().toISOString()).run();
  return send(env, chatId, value === "off"
    ? "مرحله‌بندی رویدادهای جدید خاموش شد."
    : "ثبت رویداد فقط برای این گروه خصوصی آماده شد. هنوز هیچ پیامی به گروه ارسال نمی‌شود.");
}

async function requestResend(env, chatId, actor, orderId) {
  const delivered = await loadDelivered(env, orderId);
  if (!delivered) return send(env, chatId, "این سفارش کد ساختگی معتبر برای ارسال دوباره ندارد.");
  const nonce = crypto.randomUUID().replaceAll("-", "");
  const now = Date.now();
  const result = await env.DB.prepare(
    `INSERT INTO sandbox_delivery_resend(order_id,nonce,admin_telegram_id,status,expires_at,updated_at)
      VALUES(?1,?2,?3,'pending',?4,?5)
     ON CONFLICT(order_id) DO UPDATE SET nonce=excluded.nonce,admin_telegram_id=excluded.admin_telegram_id,
       expires_at=excluded.expires_at,updated_at=excluded.updated_at WHERE sandbox_delivery_resend.status='pending'`
  ).bind(orderId, nonce, String(actor), now + 10 * 60_000, new Date(now).toISOString()).run();
  if (Number(result.meta?.changes || 0) !== 1) return send(env, chatId, "برای این سفارش قبلاً یک تلاش ارسال دوباره ثبت شده است.");
  return send(env, chatId, "فقط کد ساختگی همین سفارش برای همان خریدار در چت خصوصی ارسال شود؟ این کار یک‌بار مجاز است و پیامی به گروه نمی‌فرستد.", [
    [{ text: "✅ تأیید ارسال خصوصی", callback_data: `pkgadm:ann:send:${nonce}` }], [home]
  ]);
}

async function applyResend(env, chatId, actor, nonce) {
  const now = Date.now();
  const request = await env.DB.prepare(
    "SELECT order_id FROM sandbox_delivery_resend WHERE nonce=?1 AND admin_telegram_id=?2 AND status='pending' AND expires_at>=?3"
  ).bind(nonce, String(actor), now).first();
  const delivered = request && await loadDelivered(env, request.order_id);
  if (!delivered) return send(env, chatId, "درخواست معتبر نیست، منقضی شده یا سفارش دیگر قابل تحویل نیست.");
  const { order, codes } = delivered;
  const changed = await env.DB.prepare(
    `UPDATE sandbox_delivery_resend SET status='sending', updated_at=?1
      WHERE nonce=?2 AND admin_telegram_id=?3 AND status='pending' AND expires_at>=?4 AND EXISTS(
        SELECT 1 FROM orders WHERE id=?5 AND environment='sandbox' AND status='delivered' AND telegram_id=?6
          AND supplier_order_id IS NULL AND delivered_products_json=?7)`
  ).bind(new Date(now).toISOString(), nonce, String(actor), now, order.id, String(order.telegram_id), order.delivered_products_json).run();
  if (Number(changed.meta?.changes || 0) !== 1) return send(env, chatId, "این درخواست دیگر قابل اجرا نیست.");
  let sent = false;
  try {
    await sendTrackedReceipt(env, Number(order.telegram_id), order, [
      "🧪 نکسورا | ارسال دوبارهٔ کد ساختگی", "", ...codes,
      "", "این کد فقط برای آزمایش است."
    ].join("\n"), {}, codes);
    sent = true;
  } catch { /* No automatic retry for uncertain transport. */ }
  await env.DB.prepare(
    "UPDATE sandbox_delivery_resend SET status=?1,updated_at=?2 WHERE nonce=?3 AND status='sending'"
  ).bind(sent ? "sent" : "uncertain", new Date().toISOString(), nonce).run();
  if (sent) await stageSandboxDeliveryAnnouncement(env, { orderId: order.id }).catch(() => {});
  return send(env, chatId, sent
    ? "کد ساختگی همان سفارش در چت خصوصی خریدار ارسال شد."
    : "ارسال تأیید نشد و خودکار تکرار نمی‌شود. خریدار می‌تواند رسیدش را باز کند.");
}

export async function handleSandboxAnnouncementAdmin(env, query) {
  const data = String(query?.data ?? "");
  if (data !== "pkgadm:announcements" && !data.startsWith("pkgadm:ann:")) return false;
  const chat = query.message?.chat, actor = query.from?.id;
  if (!privateOwner(env, chat, actor)) return true;
  if (data === "pkgadm:announcements") await homeMenu(env, chat.id);
  else {
    const [, , action, raw, extra] = data.split(":");
    if (extra !== undefined) return true;
    if (action === "dest" && (raw === "off" || GROUP_ID.test(raw))) await setDestination(env, chat.id, actor, raw);
    if (action === "send" && NONCE.test(raw)) await applyResend(env, chat.id, actor, raw);
    if (action === "list" && /^\d{1,4}$/.test(raw)) await stagedList(env, chat.id, Number(raw));
    if (action === "show" && /^[1-9]\d{0,14}$/.test(raw)) await stagedPreview(env, chat.id, Number(raw));
  }
  return true;
}

export async function handleSandboxAnnouncementCommand(env, message) {
  const cmd = /^\/(announcepreview|announcestock|announcedestination|deliveryresend)(?:\s+(\S+))?$/.exec(String(message?.text ?? "").trim());
  if (!cmd) return false;
  const chat = message.chat, actor = message.from?.id;
  if (!privateOwner(env, chat, actor)) return true;
  const [, action, arg] = cmd;
  if (action === "announcepreview") {
    const d = await loadDelivered(env, arg);
    await preview(env, chat.id, d && await deliveryNotice(env, d.order));
  } else if (action === "announcestock") {
    const item = await stockItem(env, arg);
    await preview(env, chat.id, item && makeNotice(env, { kind: item.manual_stock > 0 ? "inventory" : "stock",
      title: item.title, quantity: item.manual_stock, at: item.updated_at, serviceId:arg }));
  } else if (action === "announcedestination") {
    if (arg === "off" || (configuredGroup(env) && configuredGroup(env) === arg)) await send(env, chat.id,
      arg === "off" ? "مرحله‌بندی اعلان‌های جدید غیرفعال شود؟" : `رویداد آزمایشی فقط برای گروه خصوصی ${arg} ثبت شود؟ هیچ ارسال گروهی انجام نمی‌شود.`,
      [[{ text: "✅ تأیید", callback_data: `pkgadm:ann:dest:${arg}` }], [home]]);
    else await send(env, chat.id, "شناسه با گروه خصوصی تأییدشده در تنظیمات یکی نیست؛ مقصد همچنان خاموش است.");
  } else {
    await requestResend(env, chat.id, actor, arg);
  }
  return true;
}
