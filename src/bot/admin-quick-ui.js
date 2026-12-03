import { sendMessage } from "../integrations/telegram.js";
import { marginBpsToPercent } from "../core/pricing.js";
import { sandboxMaintenanceEnabled } from "../core/package-operations.js";
import { countFa } from "./brand.js";
import { plainText } from "./catalog-view.js";
import { fullSandbox } from "./package-admin.js";

const pageSize = 8;
const backHome = ["‹ داشبورد", "pkgadm:home"];
const button = ([text, callback_data]) => ({ text, callback_data });
const send = (env, chat, text, rows) => sendMessage(env, chat, text, {
  reply_markup: { inline_keyboard: rows.map(row => row.map(button)) }
});
const auditDate = new Intl.DateTimeFormat("fa-IR", { dateStyle: "short", timeStyle: "short", timeZone: "UTC" });
function dateText(value) {
  if (!/^[0-9]{4}-[0-9]{2}-[0-9]{2}[T ][0-9]{2}:[0-9]{2}/.test(value ?? "")) return "زمان ثبت نشده";
  const date = new Date(value.slice(0, 16).replace(" ", "T") + ":00Z");
  return Number.isNaN(date.getTime()) ? "زمان ثبت نشده" : auditDate.format(date) + " (UTC)";
}
const firstPage = value => /^\d{1,5}$/.test(value) ? Number(value) : null;

function pageButtons(base, page, hasMore) {
  const links = [];
  if (page > 0) links.push(["‹ قبلی", `${base}:${page - 1}`]);
  if (hasMore && page < 99_999) links.push(["بعدی ›", `${base}:${page + 1}`]);
  return links.length ? [links] : [];
}

async function listProducts(env, chat, page) {
  const { results = [] } = await env.DB.prepare(
    `SELECT rowid AS row_key, COALESCE(display_name, name) AS title, visible
       FROM products WHERE environment = 'sandbox'
       ORDER BY sort_order ASC, service_id ASC LIMIT ?1 OFFSET ?2`
  ).bind(pageSize + 1, pageSize * page).all();
  const links = results.slice(0, pageSize).map(item => [[
    `${item.visible ? "👁" : "🙈"} ${plainText(item.title, 44) || "محصول بی‌نام"}`,
    `pkgadm:qproduct:${item.row_key}:${page}`
  ]]);
  return send(env, chat, [
    `🧩 مدیریت کاتالوگ آزمایشی | صفحهٔ ${countFa(page + 1)}`,
    "پیش‌نمایش، کالا یا موجودی را تغییر نمی‌دهد.",
    "افزودن آزمایشی: /addproduct DEMO42|اشتراک نمونه|25|XTR|3|محصول آزمایشی",
    "ویرایش موجودی دستی: /editproduct MANUAL_DEMO42|stock|1",
    "راهنمای بقیهٔ فیلدها: /producthelp",
    ...(!links.length ? ["محصولی در این صفحه نیست."] : [])
  ].join("\n\n"), [...links, ...pageButtons("pkgadm:qproducts", page, results.length > pageSize), [backHome]]);
}

async function previewProduct(env, chat, rowKey, page) {
  const item = await env.DB.prepare(
    `SELECT service_id, COALESCE(display_name, name) AS title, visible, featured,
            source, category, duration, description, manual_stock
       FROM products WHERE rowid = ?1 AND environment = 'sandbox'`
  ).bind(rowKey).first();
  const rows = [[["‹ بازگشت به محصولات", `pkgadm:qproducts:${page}`]], [backHome]];
  if(item&&env.SANDBOX_PHASE7==="YES") rows.unshift([["✏️ ویرایش محصول", "p7f:edit:"+rowKey]]);

  if (!item) return send(env, chat, "این محصول در کاتالوگ آزمایشی پیدا نشد.", rows);
  const clipped = (key, length) => plainText(item[key], length);
  const stock = item.source !== "manual" ? "وابسته به دادهٔ تأمین‌کننده" :
    Number.isSafeInteger(item.manual_stock) && item.manual_stock > 0 ? countFa(item.manual_stock) : "موجود نیست";
  return send(env, chat, [
    `🧩 پیش‌نمایش محصول آزمایشی | ${clipped("title", 84)}`,
    `شناسه: ${clipped("service_id", 64)}`,
    `نمایش: ${item.visible ? "نمایان" : "مخفی"}${item.featured ? " | پیشنهاد ویژه" : ""}`,
    `منبع: ${item.source === "manual" ? "دستی" : "تأمین‌کننده"} | موجودی: ${stock}`,
    ...(clipped("category", 42) ? [`دسته: ${clipped("category", 42)}`] : []),
    ...(clipped("duration", 42) ? [`مدت: ${clipped("duration", 42)}`] : []),
    ...(clipped("description", 480) ? ["", clipped("description", 480)] : []),
    "", "این پیش‌نمایش دکمهٔ خرید ندارد."
  ].join("\n"), rows);
}

const fields = {
  margin: { key: "margin_bps", options: ["1500", "2000", "2500", "3000"], label: "حاشیهٔ سود", fallback: "2000" },
  maintenance: { key: "maintenance_mode", options: ["true", "false"], label: "حالت تعمیر", fallback: "false" }
};
const settingText = (type, value) => type === "maintenance"
  ? value === "false" ? "خاموش" : "روشن"
  : Number.isSafeInteger(Number(value)) && Number(value) >= 0 && Number(value) < 10000
    ? `${new Intl.NumberFormat("fa-IR").format(marginBpsToPercent(Number(value)))}٪`
    : "نامعتبر";

function readSetting(env, field) {
  return env.DB.prepare("SELECT setting_value, updated_at FROM app_settings WHERE setting_key = ?1")
    .bind(field.key).first();
}

async function revision(row, type, value) {
  const bytes = new Uint8Array(await crypto.subtle.digest("SHA-256",
    new TextEncoder().encode(JSON.stringify([type, value, row ? [row.setting_value, row.updated_at] : null]))));
  return Array.from(bytes.slice(0, 10), byte => byte.toString(16).padStart(2, "0")).join("");
}

async function showSettings(env, chat) {
  const [margin, maintenance] = await Promise.all([
    readSetting(env, fields.margin), sandboxMaintenanceEnabled(env)
  ]);
  return send(env, chat, [
    "⚙️ تنظیمات آزمایشی نکسورا",
    `حاشیهٔ سود: ${settingText("margin", margin?.setting_value ?? fields.margin.fallback)}`,
    `حالت تعمیر: ${settingText("maintenance", String(maintenance))}`,
    "", "قیمت سفارش‌های ثبت‌شده تغییر نمی‌کند. قیمت‌های نمونه و خرید آزمایشی فقط در همین محیط‌اند."
  ].join("\n"), [
    [["حاشیهٔ سود", "pkgadm:qmargin"]],
    [[maintenance ? "ازسرگیری خرید آزمایشی" : "توقف خرید آزمایشی",
      `pkgadm:qask:maintenance:${!maintenance}`]],
    [backHome]
  ]);
}

function marginChoices(env, chat) {
  return send(env, chat, "حاشیهٔ سود پیشنهادی برای سفارش‌های آزمایشی جدید را انتخاب کن.", [
    fields.margin.options.map(value => [settingText("margin", value), `pkgadm:qask:margin:${value}`]),
    [["‹ تنظیمات", "pkgadm:settings"]]
  ]);
}

async function confirmSetting(env, chat, type, value) {
  const field = fields[type];
  const row = await readSetting(env, field);
  const current = row?.setting_value ?? field.fallback;
  if (current === value) return send(env, chat, "این تنظیم همین حالا فعال است.", [[["‹ تنظیمات", "pkgadm:settings"]]]);
  const stamp = await revision(row, type, value);
  return send(env, chat, `تغییر ${field.label} از «${settingText(type, current)}» به «${settingText(type, value)}» فقط در محیط آزمایشی انجام شود؟`, [
    [["✅ تأیید تغییر", `pkgadm:qapply:${type}:${value}:${stamp}`]],
    [["لغو", "pkgadm:settings"]]
  ]);
}

async function applySetting(env, chat, who, type, value, stamp) {
  const field = fields[type];
  const row = await readSetting(env, field);
  const cancel = [[["‹ تنظیمات", "pkgadm:settings"]]];
  if (await revision(row, type, value) !== stamp) return send(env, chat, "این تأیید قدیمی است. دوباره از تنظیمات انتخاب کن.", cancel);
  if ((row?.setting_value ?? field.fallback) === value) return send(env, chat, "این تنظیم از قبل اعمال شده.", cancel);
  let millis = Date.now();
  if (new Date(millis).toISOString() === row?.updated_at) millis++;
  const date = new Date(millis).toISOString();
  // Same optimistic guard in both statements; D1 batch is atomic. If a
  // concurrent confirmation or legacy command changes settings, neither writes.
  const audit = env.DB.prepare(
    `INSERT INTO admin_audit_logs (id, admin_telegram_id, action, target_type, details_json)
        SELECT ?1, ?2, ?3, 'settings', ?4
        WHERE EXISTS(SELECT 1 FROM app_settings WHERE setting_key=?5 AND setting_value=?6 AND updated_at=?7)
           OR (?6 IS NULL AND NOT EXISTS(SELECT 1 FROM app_settings WHERE setting_key=?5))`
  ).bind(crypto.randomUUID(), String(who), `sandbox.quick.${type}`,
    JSON.stringify({ value }), field.key, row?.setting_value ?? null, row?.updated_at ?? null);
  const update = env.DB.prepare(
    `INSERT INTO app_settings(setting_key,setting_value,updated_by,updated_at)
        SELECT ?1,?2,?3,?4 WHERE ?5 IS NULL
          OR EXISTS(SELECT 1 FROM app_settings WHERE setting_key=?1 AND setting_value=?5 AND updated_at=?6)
        ON CONFLICT(setting_key) DO UPDATE SET setting_value=excluded.setting_value,
          updated_by=excluded.updated_by, updated_at=excluded.updated_at
        WHERE app_settings.setting_value=?5 AND app_settings.updated_at=?6`
  ).bind(field.key, value, String(who), date, row?.setting_value ?? null, row?.updated_at ?? null);
  const [, result] = await env.DB.batch([audit, update]);
  return send(env, chat, result?.meta?.changes === 1
    ? `✅ ${field.label} در محیط آزمایشی به «${settingText(type, value)}» تغییر کرد.`
    : "این تأیید قدیمی است. دوباره از تنظیمات انتخاب کن.", cancel);
}

const auditLabels = new Map([
  ["sandbox.quick.maintenance", "تغییر حالت تعمیر"], ["sandbox.maintenance", "تغییر حالت تعمیر"],
  ["sandbox.quick.margin", "تغییر حاشیهٔ سود آزمایشی"], ["margin.updated", "تغییر حاشیهٔ سود"],
  ["product.manual.created", "افزودن محصول دستی"], ["product.stock.updated", "تغییر موجودی"],
  ["product.updated", "ویرایش محصول"], ["product.shown", "نمایان کردن محصول"],
  ["product.hidden", "مخفی کردن محصول"], ["product.manual.deleted", "حذف محصول دستی"],
  ["order.manual.created", "ثبت سفارش دستی"], ["order.manual.delivered", "تحویل سفارش دستی"],
  ["emoji.custom_id.updated", "تغییر تنظیمات ایموجی"]
]);
async function showAudit(env, chat, page) {
  const { results = [] } = await env.DB.prepare(
    "SELECT action, created_at FROM admin_audit_logs ORDER BY created_at DESC, id DESC LIMIT ?1 OFFSET ?2"
  ).bind(pageSize + 1, pageSize * page).all();
  const lines = results.slice(0, pageSize).map(item =>
    `• ${auditLabels.get(item.action) ?? "عملیات مدیریتی"} | ${dateText(item.created_at)}`);
  return send(env, chat, [
    `📒 ثبت عملیات آزمایشی | صفحهٔ ${countFa(page + 1)}`,
    "فقط عنوان عملیات و زمان نمایش داده می‌شود.", "",
    ...(lines.length ? lines : ["موردی در این صفحه نیست."])
  ].join("\n"), [...pageButtons("pkgadm:qaudit", page, results.length > pageSize), [backHome]]);
}

export async function handleSandboxAdminQuickUI(env, query) {
  const data = typeof query?.data === "string" ? query.data : "";
  if (!["pkgadm:products", "pkgadm:settings", "pkgadm:audit"].includes(data) && !data.startsWith("pkgadm:q")) return false;
  const chat = query.message?.chat, who = query.from?.id;
  if (!fullSandbox(env) || !env.DB || chat?.type !== "private" || !Number.isSafeInteger(who) || who < 1 ||
      chat.id !== who || String(who) !== String(env.ADMIN_TELEGRAM_ID ?? "")) return true;
  if (data === "pkgadm:products") await listProducts(env, chat.id, 0);
  else if (data === "pkgadm:settings") await showSettings(env, chat.id);
  else if (data === "pkgadm:audit") await showAudit(env, chat.id, 0);
  else if (data === "pkgadm:qmargin") await marginChoices(env, chat.id);
  else {
    const [, route, kind, value, stamp, ...extra] = data.split(":");
    if (extra.length) return true;
    if (value === undefined && firstPage(kind) !== null) {
      if (route === "qproducts") await listProducts(env, chat.id, firstPage(kind));
      if (route === "qaudit") await showAudit(env, chat.id, firstPage(kind));
    } else if (route === "qproduct" && stamp === undefined && /^[1-9]\d{0,14}$/.test(kind) && firstPage(value) !== null) {
      await previewProduct(env, chat.id, Number(kind), firstPage(value));
    } else if ((kind === "margin" || kind === "maintenance") && fields[kind].options.includes(value)) {
      if (route === "qask" && stamp === undefined) await confirmSetting(env, chat.id, kind, value);
      if (route === "qapply" && /^[a-f0-9]{20}$/.test(stamp)) await applySetting(env, chat.id, who, kind, value, stamp);
    }
  }
  return true;
}
