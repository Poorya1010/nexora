import { resolveAppMode } from "../core/mode.js";
import { sendMessage } from "../integrations/telegram.js";
import { packageSupportMessage } from "./package-support.js";

const TITLE = "✍️ پاسخ به تیکت آزمایشی";
const TTL = 15 * 60 * 1000;
const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const STATUS = {
  open: "باز",
  waiting_admin: "در انتظار مدیر",
  waiting_user: "در انتظار کاربر",
  closed: "بسته"
};
const safe = (value, n) => String(value ?? "").replace(/[\u0000-\u0008\u000b-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, "").trim().slice(0, n);
const privateAdmin = (env, chat, user) => resolveAppMode(env) === "sandbox" && chat?.type === "private" &&
  Number.isSafeInteger(user?.id) && user.id > 0 && String(chat.id) === String(user.id) &&
  String(user.id) === String(env.ADMIN_TELEGRAM_ID || "");
const stateKey = user => "sandbox_admin_ticket_reply:" + user;
const button = (text, callback_data) => ({ text, callback_data });
const listButton = [button("↩ فهرست تیکت‌ها", "at:list:0")];
const threadButton = id => [button("↩ بازگشت به تیکت", "at:view:" + id)];

function send(env, id, text, rows, extra = {}) {
  return sendMessage(env, id, text, {
    protect_content: true,
    link_preview_options: { is_disabled: true },
    ...(rows?.length ? { reply_markup: { inline_keyboard: rows } } : {}),
    ...extra
  });
}
function getTicket(env, id) {
  return env.DB.prepare("SELECT id,telegram_id,subject,status FROM tickets WHERE id=?1 AND environment='sandbox'")
    .bind(id).first();
}
function parsePage(raw) {
  return /^\d{1,3}$/.test(raw ?? "0") ? Number(raw ?? "0") : null;
}

async function list(env, user, page) {
  const size = 8;
  const { results = [] } = await env.DB.prepare(
    "SELECT id,subject,status FROM tickets WHERE environment='sandbox' ORDER BY CASE status WHEN 'waiting_admin' THEN 0 WHEN 'open' THEN 1 WHEN 'waiting_user' THEN 2 ELSE 3 END, updated_at DESC,id DESC LIMIT ?1 OFFSET ?2"
  ).bind(size + 1, page * size).all();
  const rows = results.slice(0, size).map(t => [
    button((safe(t.subject, 26) || "تیکت") + " · " + STATUS[t.status] + " · " + t.id.slice(-5), "at:view:" + t.id)
  ]);
  const nav = [];
  if (page > 0) nav.push(button("‹ قبلی", "at:list:" + (page - 1)));
  if (page < 999 && results.length > size) nav.push(button("بعدی ›", "at:list:" + (page + 1)));
  if (nav.length) rows.push(nav);
  rows.push([button("⚙️ منوی مدیریت", "pkgadm:home")]);
  return send(env, user, "🎫 مدیریت تیکت‌های آزمایشی\n\n" +
    (results.length ? "تیکت‌های نیازمند پاسخ در اولویت‌اند." : "در این صفحه تیکتی نیست."), rows);
}

async function thread(env, user, ticket, page) {
  const { results = [] } = await env.DB.prepare(
    "SELECT m.sender_telegram_id,m.message_text,m.telegram_file_id FROM ticket_messages m JOIN tickets t ON t.id=m.ticket_id WHERE t.id=?1 AND t.environment='sandbox' ORDER BY m.created_at DESC,m.rowid DESC LIMIT 6 OFFSET ?2"
  ).bind(ticket.id, page * 5).all();
  const rows = [];
  const nav = [];
  if (page > 0) nav.push(button("‹ جدیدتر", "at:view:" + ticket.id + ":" + (page - 1)));
  if (page < 999 && results.length > 5) nav.push(button("قدیمی‌تر ›", "at:view:" + ticket.id + ":" + (page + 1)));
  if (nav.length) rows.push(nav);
  if (ticket.status !== "closed") rows.push([button("✍️ پاسخ", "at:reply:" + ticket.id), button("🔒 بستن", "at:close:" + ticket.id)]);
  rows.push([button("📎 پیوست‌ها", "at:files:" + ticket.id)], listButton);
  const history = results.slice(0, 5).reverse().map(m => {
    const author = String(m.sender_telegram_id) === String(ticket.telegram_id) ? "کاربر" : "پشتیبانی";
    return author + ": " + (safe(m.message_text, 650) || "بدون متن") + (m.telegram_file_id ? " 📎" : "");
  });
  return send(env, user, [
    "🎫 " + (safe(ticket.subject, 90) || "تیکت پشتیبانی"),
    "وضعیت: " + STATUS[ticket.status],
    "کد: " + ticket.id,
    "",
    ...(history.length ? history : ["در این صفحه پیامی ثبت نشده."])
  ].join("\n"), rows);
}

async function promptReply(env, user, ticket) {
  if (ticket.status === "closed") return send(env, user, "این تیکت بسته است.", [threadButton(ticket.id)]);
  const prompt = await send(env, user, [
    TITLE,
    "تیکت: " + ticket.id,
    "",
    "متن پاسخ را فقط با Reply به همین پیام بفرست. برای لغو: /cancelreply",
    "این درخواست تا ۱۵ دقیقه معتبر است."
  ].join("\n"), null, { reply_markup: { force_reply: true } });
  if (!Number.isSafeInteger(prompt?.message_id) || prompt.message_id <= 0) {
    return send(env, user, "ثبت مرحلهٔ پاسخ ممکن نشد؛ هیچ پاسخی به کاربر نرفت.", [threadButton(ticket.id)]);
  }
  await env.DB.prepare(
    "INSERT INTO app_settings(setting_key,setting_value,updated_by,updated_at) VALUES(?1,?2,?3,?4) ON CONFLICT(setting_key) DO UPDATE SET setting_value=excluded.setting_value,updated_by=excluded.updated_by,updated_at=excluded.updated_at WHERE CAST(json_extract(app_settings.setting_value,'$.message') AS INTEGER) < ?5"
  ).bind(stateKey(user), JSON.stringify({ message: prompt.message_id, ticket: ticket.id, expiresAt: Date.now() + TTL }), user,
    new Date().toISOString(), prompt.message_id).run();
}

export async function adminTicketCallback(env, query) {
  const data = typeof query?.data === "string" ? query.data : "";
  if (data !== "admin:tickets" && !data.startsWith("at:")) return false;
  const chat = query.message?.chat;
  if (!privateAdmin(env, chat, query.from)) return true;
  const user = String(query.from.id);
  if (data === "admin:tickets") {
    await list(env, user, 0);
    return true;
  }
  const [, action, id, rawPage, rest] = data.split(":");
  if (rest !== undefined) return true;
  if (action === "list") {
    const page = parsePage(id);
    if (page !== null && rawPage === undefined) await list(env, user, page);
    return true;
  }
  if (!UUID.test(id) || !["view", "reply", "close", "confirm", "files"].includes(action)) return true;
  const page = parsePage(rawPage);
  if (page === null || (action !== "view" && rawPage !== undefined)) return true;
  const ticket = await getTicket(env, id);
  if (!ticket) {
    await send(env, user, "تیکت آزمایشی پیدا نشد.", [listButton]);
    return true;
  }
  if (action === "view") await thread(env, user, ticket, page);
  if (action === "reply") await promptReply(env, user, ticket);
  if (action === "files") await packageSupportMessage(env, { chat, from: query.from, text: "/supportfiles " + ticket.id });
  if (action === "close") {
    if (ticket.status === "closed") await send(env, user, "این تیکت از قبل بسته شده.", [threadButton(id)]);
    else await send(env, user, "تیکت " + id + " پس از تأیید بسته می‌شود. مطمئنی؟", [
      [button("بله، تیکت بسته شود", "at:confirm:" + id), button("انصراف", "at:view:" + id)]
    ]);
  }
  if (action === "confirm") {
    const stamped = new Date().toISOString();
    const [closed] = await env.DB.batch([
      env.DB.prepare("UPDATE tickets SET status='closed',updated_at=?1 WHERE id=?2 AND environment='sandbox' AND status!='closed'").bind(stamped, id),
      env.DB.prepare(
        "INSERT INTO admin_audit_logs(id,admin_telegram_id,action,target_type,target_id) SELECT ?1,?2,'sandbox.ticket.closed','ticket',?3 WHERE changes()>0"
      ).bind(crypto.randomUUID(), user, id)
    ]);
    await send(env, user, closed?.meta?.changes ? "تیکت بسته شد." : "این تیکت از قبل بسته شده.", [threadButton(id)]);
  }
  return true;
}

export async function adminTicketMessage(env, message) {
  if (!privateAdmin(env, message?.chat, message?.from)) return false;
  const user = String(message.from.id);
  const key = stateKey(user);
  const raw = typeof message.text === "string" ? message.text.trim() : "";
  if (raw === "/cancelreply") {
    const cancelled = await env.DB.prepare("DELETE FROM app_settings WHERE setting_key=?1").bind(key).run();
    await send(env, user, cancelled?.meta?.changes ? "پاسخ لغو شد؛ چیزی به کاربر ارسال نشد." : "پاسخ فعالی برای لغو نیست.", [listButton]);
    return true;
  }
  const replyTo = message.reply_to_message;
  if (!replyTo?.from?.is_bot || !Number.isSafeInteger(replyTo.message_id) ||
      !String(replyTo.text || "").startsWith(TITLE + "\n")) return false;
  const snapshot = await env.DB.prepare("SELECT setting_value FROM app_settings WHERE setting_key=?1").bind(key).first();
  let state;
  try { state = JSON.parse(snapshot?.setting_value); } catch {}
  if (!state || state.message !== replyTo.message_id || !UUID.test(state.ticket) ||
      !Number.isSafeInteger(state.expiresAt) || Date.now() >= state.expiresAt) {
    if (state?.message === replyTo.message_id) await env.DB.prepare(
      "DELETE FROM app_settings WHERE setting_key=?1 AND setting_value=?2"
    ).bind(key, snapshot.setting_value).run();
    await send(env, user, "این درخواست پاسخ دیگر معتبر نیست. از داخل خود تیکت دوباره «پاسخ» را بزن.", [listButton]);
    return true;
  }
  if (!raw || raw.startsWith("/") || raw.length > 2000 || message.forward_origin || message.via_bot) {
    if (raw.startsWith("/")) return false;
    await send(env, user, "متن پاسخ باید ۱ تا ۲۰۰۰ نویسه باشد؛ دوباره به همان پیام Reply کن.");
    return true;
  }
  const claim = await env.DB.prepare(
    "DELETE FROM app_settings WHERE setting_key=?1 AND setting_value=?2 AND EXISTS(SELECT 1 FROM tickets WHERE id=?3 AND environment='sandbox' AND status!='closed')"
  ).bind(key, snapshot.setting_value, state.ticket).run();
  if (!claim?.meta?.changes) {
    await send(env, user, "تیکت بسته شده یا این درخواست پاسخ قبلاً پردازش شده؛ چیزی ارسال نشد.", [threadButton(state.ticket)]);
    return true;
  }
  const ticket = await getTicket(env, state.ticket);
  if (!ticket || ticket.status === "closed") {
    await send(env, user, "این تیکت بسته است؛ چیزی ارسال نشد.", [threadButton(state.ticket)]);
    return true;
  }
  const typed = safe(raw, 2000);
  if (!typed) {
    await send(env, user, "متن پاسخ خالی است؛ چیزی ارسال نشد.", [threadButton(ticket.id)]);
    return true;
  }
  try {
    await send(env, ticket.telegram_id, "🎫 پاسخ پشتیبانی نکسورا\nتیکت: " + ticket.id + "\n\n" + typed, [
      [button("دیدن تیکت", "support:ticket:" + ticket.id)]
    ]);
  } catch {
    await send(env, user, "تلگرام تحویل را تأیید نکرد. برای جلوگیری از ارسال دوباره، خودکار تکرار نشد؛ قبل از تلاش دوباره وضعیت را بررسی کن.", [threadButton(ticket.id)]);
    return true;
  }
  try {
    const now = new Date().toISOString();
    await env.DB.batch([
      env.DB.prepare("INSERT INTO ticket_messages(id,ticket_id,sender_telegram_id,message_text) VALUES(?1,?2,?3,?4)")
        .bind(crypto.randomUUID(), ticket.id, user, typed),
      env.DB.prepare("UPDATE tickets SET status='waiting_user',updated_at=?1 WHERE id=?2 AND environment='sandbox' AND status!='closed'")
        .bind(now, ticket.id),
      env.DB.prepare("INSERT INTO admin_audit_logs(id,admin_telegram_id,action,target_type,target_id) VALUES(?1,?2,'sandbox.ticket.replied','ticket',?3)")
        .bind(crypto.randomUUID(), user, ticket.id)
    ]);
  } catch {
    await send(env, user, "تلگرام ارسال را تأیید کرد، ولی ثبت در تاریخچه ناموفق بود. پاسخ را دوباره نفرست.", [threadButton(ticket.id)]);
    return true;
  }
  await send(env, user, "✅ پاسخ ارسال و در تاریخچهٔ تیکت ثبت شد.", [threadButton(ticket.id)]);
  return true;
}
