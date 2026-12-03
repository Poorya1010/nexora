import { phase7Sandbox } from "./phase7-stockout.js";
import { sendMessage, sendReportDocument } from "../integrations/telegram.js";
import { marginBpsToPercent } from "../core/pricing.js";
import { countFa } from "./brand.js";
import { plainText } from "./catalog-view.js";

export function fullSandbox(env) {
  return env.APP_MODE === "sandbox" && env.SANDBOX_FULL_PACKAGE === "YES";
}

const ownChat = (who, chat) => Number.isSafeInteger(who) && who > 0 && chat?.type === "private" && chat.id === who;
const owner = (env, who) => String(who) === String(env.ADMIN_TELEGRAM_ID || "");
function mayRead(env, who) {
  return owner(env, who) || String(env.SANDBOX_REPORT_VIEWER_IDS || "").split(",").map(s => s.trim()).includes(String(who));
}

const keyboard = (...buttons) => ({ inline_keyboard: buttons.map(([text, callback_data]) => [{ text, callback_data }]) });
const back = ["‹ داشبورد", "pkgadm:home"];
async function readSummary(env) {
  // Aggregate only. A report viewer cannot access names, codes, receipts or user IDs.
  return env.DB.prepare(`SELECT
    (SELECT COUNT(*) FROM products WHERE environment='sandbox') products,
    (SELECT COUNT(*) FROM orders WHERE environment='sandbox') orders,
    (SELECT COUNT(*) FROM orders WHERE environment='sandbox' AND (status LIKE '%await%' OR status = 'sandbox_stars_pending')) pending,
    (SELECT COUNT(*) FROM tickets WHERE environment='sandbox' AND status!='closed') tickets,
    (SELECT COUNT(*) FROM sandbox_notice_events) notices,
    (SELECT COUNT(*) FROM payments WHERE environment='sandbox' AND currency='XTR' AND status='sandbox_stars_paid') paid_count,
    (SELECT COALESCE(SUM(expected_amount_minor),0) FROM payments WHERE environment='sandbox' AND currency='XTR' AND status='sandbox_stars_paid') paid_xtr,
    (SELECT COALESCE(SUM(expected_amount_minor),0) FROM payments WHERE environment='sandbox' AND currency='XTR' AND status='sandbox_stars_refunded') refunded_xtr,
    (SELECT COALESCE(SUM(CAST(json_extract(price_snapshot_json, '$.quote.costIrr') AS INTEGER)),0) FROM orders
      WHERE environment='sandbox' AND id GLOB 'stars_*' AND status='delivered' AND json_valid(price_snapshot_json)) cost_irr,
    (SELECT COALESCE(SUM(CAST(json_extract(price_snapshot_json, '$.quote.saleIrr') AS INTEGER)),0) FROM orders
      WHERE environment='sandbox' AND id GLOB 'stars_*' AND status='delivered' AND json_valid(price_snapshot_json)) sale_irr`).first();
}

async function listManagerRecords(env, mode) {
  const sources = {
    products: `SELECT service_id AS id, name AS title, CASE WHEN visible=1 THEN 'نمایان' ELSE 'مخفی' END AS status FROM products WHERE environment='sandbox' ORDER BY updated_at DESC LIMIT 10`,
    orders: `SELECT id, service_id AS title, status FROM orders WHERE environment='sandbox' ORDER BY created_at DESC LIMIT 10`,
    users: `SELECT telegram_id AS id, COALESCE(username,'') AS title, status FROM users ORDER BY updated_at DESC LIMIT 10`,
    audit: `SELECT COALESCE(target_type,'') AS id, action AS title, strftime('%Y-%m-%d %H:%M',created_at) AS status FROM admin_audit_logs ORDER BY created_at DESC LIMIT 10`
  };
  if (!Object.hasOwn(sources, mode)) return [];
  return (await env.DB.prepare(sources[mode]).all()).results || [];
}

export async function showPackageAdmin(env, chatId, who, section, deps) {
  if (!fullSandbox(env) || !ownChat(who, { type:"private", id:chatId }) || !mayRead(env, who)) return false;
  const isOwner = owner(env, who);
  if (!isOwner && !["home", "csv"].includes(section)) return true;
  if (section === "home" || section === "csv") {
    const s = await readSummary(env);
    const rehearsal=env.CATALOG_PREVIEW_SINGLE_OWNER==="YES";
    const transfers=rehearsal?await env.DB.prepare("SELECT COUNT(*) AS n, COALESCE(SUM(status='fulfilled_mock'),0) AS delivered FROM sandbox_transfer_orders WHERE telegram_id=?1").bind(String(who)).first():null;
    if (section === "csv") {
      const col = ["products","orders","pending","tickets","notices","paid_count","paid_xtr","refunded_xtr","cost_irr","sale_irr"];
      await sendReportDocument(env, chatId, col.join(",") + "\n" + col.map(k => Number(s[k]) || 0).join(",") + "\n");
      return true;
    }
    const cell=(text,callback_data,style)=>({text,callback_data,...(style?{style}:{})});
    const rows = isOwner ? [
      [cell("🧾 سفارش‌ها و پرداخت","pkgadm:orders","primary"),cell("👥 کاربران","pkgadm:users","primary")],
      [cell("🎫 پشتیبانی و تیکت‌ها","admin:tickets","success"),cell("🧩 محصولات","pkgadm:products")],
      [cell("⚙️ تنظیمات","pkgadm:settings"),cell("📒 ثبت عملیات","pkgadm:audit")],
      [cell("📣 پیش‌نمایش اعلان‌ها","pkgadm:notices"),cell("📊 گزارش CSV","pkgadm:csv")]
    ] : [[cell("📊 گزارش آزمایشی CSV","pkgadm:csv")]];
    if(isOwner&&env.APP_MODE==="sandbox"&&env.SANDBOX_TRANSFER_CHECKOUT==="YES")
      rows.push([cell("🧾 رسیدهای کارت‌به‌کارت آزمایشی","trx:queue:0","primary")]);
    if(isOwner&&phase7Sandbox(env)) rows.push(
      [cell("🛠 فرم‌های مدیریت","p7f:home"),cell("🎟 کوپن‌ها","cp:admin")],
      [cell("💰 برداشت‌های آزمایشی","w:admin"),cell("📣 اعلان‌های گروه","pkgadm:announcements")]
    );
    if(rehearsal){
      await sendMessage(env,chatId,[ "✦ نکسورا | مدیریت آزمایشی خصوصی", "🧾 فاکتور تومانی نمونه: "+countFa(transfers?.n??0)+" | تحویل نمونه: "+countFa(transfers?.delivered??0),
        "🎫 تیکت باز: "+countFa(s.tickets)+" | 📦 محصول دستی: "+countFa(s.products),
        "هیچ پول، تسویه یا سفارشی واقعی نیست." ].join("\n\n"),{reply_markup:{inline_keyboard:rows}});
      return true;
    }
    await sendMessage(env,chatId, `✦ نکسورا | مدیریت آزمایشی\n\n🧾 سفارش: ${countFa(s.orders)} | در انتظار: ${countFa(s.pending)}\n🎫 تیکت باز: ${countFa(s.tickets)}\n⭐ پرداخت تأییدشده: ${countFa(s.paid_xtr)} | برگشتی: ${countFa(s.refunded_xtr)}\n📦 محصول دستی: ${countFa(s.products)}\nسود تخمینی نمونه: ${countFa(s.sale_irr-s.cost_irr)} ریال آزمایشی\n\nهیچ مبلغی واقعی نیست.`,{reply_markup:{inline_keyboard:rows}});
    return true;
  }
  if (section === "settings") {
    const snap = await deps.getSnapshot();
    const lines = [
      "⚙️ تنظیمات آزمایشی",
      `• حاشیهٔ سود: ${marginBpsToPercent(await deps.getMargin())}٪ (دستور /setmargin)`,
      "• تأمین‌کننده و نرخ ارز: دادهٔ ساختگی؛ اتصال واقعی خاموش",
      `• آخرین همگام‌سازی: ${snap?.syncedAt ? new Date(snap.syncedAt).toISOString() : "ثبت نشده"}`,
      "• تغییر حالت تعمیر: /maintenance on یا /maintenance off"
    ];
    await sendMessage(env,chatId,lines.join("\n"),{reply_markup:keyboard(back)});
    return true;
  }
  if (section === "notices") {
    await sendMessage(env,chatId,"📣 قالب‌های نکسورا | پیش‌نمایش فقط برای خودت.",
      {reply_markup:keyboard(["✅ تحویل","pkgadm:notice-delivery"],["🟢 شارژ مجدد","pkgadm:notice-restock"],["📦 موجودی","pkgadm:notice-stock"],back)});
    return true;
  }
  if (section.startsWith("notice-")) {
    const sample = deps.previewNotice(section.slice(7));
    if (sample) await sendMessage(env,chatId,sample,{reply_markup:keyboard(back)});
    return true;
  }

  if (!["products","orders","users","audit"].includes(section)) return false;
  const records = await listManagerRecords(env,section);
  const title = {products:"محصولات", orders:"سفارش‌ها", users:"کاربران", audit:"ثبت عملیات"}[section];
  const note = section === "orders"
    ? "\n\nبرای سفارش دستی: /manualorder و /deliverorder\nبرای بازپرداخت آزمایشی: /testrefund شناسه"
    : section === "products"
      ? "\n\nراهنمای افزودن و ویرایش: /producthelp\nپیش‌نمایش: /previewproduct شناسه"
      : "";
  await sendMessage(env,chatId,`${title} | ۱۰ مورد اخیر\n\n${records.map(r=>`• ${plainText(r.title,55)} | ${plainText(r.status,50)}\n  ${plainText(r.id,55)}`).join("\n") || "موردی نیست."}${note}`,
    {reply_markup:keyboard(back)});
  return true;
}

export async function packageAdminCommand(env, message, deps) {
  if (!fullSandbox(env)) return false;
  const chat = message.chat, who = message.from?.id;
  const value = String(message.text || "").trim();
  if (value === "/myid") {
    if (ownChat(who, chat)) await sendMessage(env,chat.id,`شناسهٔ تلگرام خودت: ${who}\nاگر مدیر رباتی، خودت این شناسه را در Cloudflare تنظیم کن.`);
    return true;
  }
  if (value === "/admin" && ownChat(who, chat) && mayRead(env,who)) {
    return showPackageAdmin(env,chat.id,who,"home",deps);
  }
  const task = value.match(/^\/(maintenance|testrefund|previewproduct)(?:\s+(.*))?$/);
  if (!task) return false;
  if (!ownChat(who,chat) || !owner(env,who)) return true;
  const arg = task[2] || "";
  if (task[1] === "maintenance") {
    if (!["on","off"].includes(arg)) await sendMessage(env,chat.id,"/maintenance on یا /maintenance off");
    else {
      await deps.setMaintenance(arg === "on");
      await sendMessage(env,chat.id,arg === "on" ? "خرید آزمایشی متوقف شد." : "خرید آزمایشی دوباره فعال شد.");
    }
  } else if (task[1] === "testrefund") {
    const ok = /^stars_[a-f0-9-]{36}$/.test(arg) && await deps.refund(arg);
    await sendMessage(env,chat.id,ok ? "بازپرداخت فقط در محیط آزمایش ثبت شد." : "این سفارش قابل بازپرداخت آزمایشی نیست.");
  } else if (/^[A-Za-z0-9_-]{1,48}$/.test(arg)) {
    await deps.previewProduct(arg);
  } else await sendMessage(env,chat.id,"روش استفاده: /previewproduct شناسه");
  return true;
}
