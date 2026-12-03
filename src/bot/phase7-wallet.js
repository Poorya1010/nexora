import { getEnvironmentLabel, resolveAppMode } from "../core/mode.js";
import { sendMessage } from "../integrations/telegram.js";
import { showSandboxWallet } from "./package-referrals.js";

const fmt = new Intl.NumberFormat("fa-IR");
const ownerId = env => String(env.ADMIN_TELEGRAM_ID ?? "");
const isId = value => /^[1-9]\d{0,15}$/.test(String(value ?? ""));
const privateChat = (chat, who) => chat?.type === "private" && isId(who) && String(chat.id) === String(who);
const amt = value => /^[1-9]\d{0,6}$/.test(value) && Number(value) <= 1000000 ? Number(value) : 0;
const normalize = value => value.replace(/[۰-۹٠-٩]/g, c => String(c.charCodeAt(0) - (c < "۰" ? 0x660 : 0x6f0)));
// Use fixed symbols/descriptions only; never collect personal bank or card information.
const safeBalance = "SELECT COALESCE(SUM(CASE entry_type WHEN 'debit' THEN -amount_minor WHEN 'credit' THEN amount_minor ELSE 0 END), 0) FROM wallet_ledger WHERE telegram_id = ?1 AND environment = 'sandbox' AND currency = 'TESTC'";
const help = "این کیف پول فقط اعتبار آزمایشی دارد. انتقال بین کاربران و برداشت واقعی ممکن نیست. شماره کارت، شبا و اطلاعات شخصی نفرست.\nبرای نمونهٔ برداشت: /withdraw 10";
const label = {pending: "منتظر بررسی", approved: "تسویهٔ شبیه‌سازی‌شده", rejected: "رد و برگشت اعتبار"};

function audit(env, id, actor, action, type, target, amount, from) {
  return env.DB.prepare("INSERT INTO admin_audit_logs (id,admin_telegram_id,action,target_type,target_id,details_json) " +
    "SELECT ?1,?2,?3,?4,?5,?6 WHERE EXISTS(" + from + ") ON CONFLICT(id) DO NOTHING")
    .bind(id, actor, action, type, target, JSON.stringify({ environment: "sandbox", amount, currency: "TESTC" }));
}

async function adjust(env, actor, messageId, target, sign, amount) {
  const operation = "wallet-adjust:" + actor + ":" + messageId;
  const [entry] = await env.DB.batch([
    env.DB.prepare("INSERT INTO wallet_ledger (id,telegram_id,entry_type,amount_minor,currency,reference_id,description,environment) " +
      "SELECT ?4,telegram_id,?2,?3,'TESTC',?4,?5,'sandbox' FROM users WHERE telegram_id=?1 AND status='active' " +
      "AND (?2='credit' OR (" + safeBalance + ") >= ?3) ON CONFLICT(reference_id) DO NOTHING")
      .bind(target, sign, amount, operation, sign === "credit" ? "owner_credit" : "owner_debit"),
    audit(env, operation, actor, "wallet.adjust." + sign, "wallet", target, amount,
      "SELECT 1 FROM wallet_ledger WHERE id=?1 AND telegram_id=?5 AND environment='sandbox'")
  ]);
  if (Number(entry.meta?.changes || 0)) return "تغییر آزمایشی ثبت شد.";
  const prior = await env.DB.prepare("SELECT id FROM wallet_ledger WHERE id=?1 AND environment='sandbox'").bind(operation).first();
  return prior ? "این تغییر قبلاً ثبت شده است." : "کاربر فعال پیدا نشد یا موجودی برای کسر کافی نیست.";
}

async function beginWithdrawal(env, who, origin, amount) {
  const id = "wd:" + who + ":" + origin;
  const [result] = await env.DB.batch([
    env.DB.prepare("INSERT INTO sandbox_withdrawals (id,telegram_id,amount_minor) " +
      "SELECT ?3, telegram_id, ?2 FROM users WHERE telegram_id=?1 AND status='active' AND (" + safeBalance + ") >= ?2 " +
      "ON CONFLICT(id) DO NOTHING").bind(who, amount, id),
    env.DB.prepare("INSERT INTO wallet_ledger (id,telegram_id,entry_type,amount_minor,currency,reference_id,description,environment) " +
      "SELECT 'hold:' || id,telegram_id,'debit',amount_minor,'TESTC','hold:' || id,'withdrawal_hold','sandbox' " +
      "FROM sandbox_withdrawals WHERE id=?1 AND status='pending' ON CONFLICT(reference_id) DO NOTHING").bind(id)
  ]);
  const row = await env.DB.prepare("SELECT amount_minor,status FROM sandbox_withdrawals WHERE id=?1 AND telegram_id=?2").bind(id, who).first();
  if (!row) return "موجودی آزمایشی کافی نیست یا حساب فعال نیست.";
  if (!Number(result.meta?.changes || 0)) return "این درخواست قبلاً ثبت شده است: " + label[row.status];
  return "درخواست آزمایشی ثبت شد. " + fmt.format(row.amount_minor) + " اعتبار تا بررسی مدیر رزرو شد.";
}

async function reviewWithdrawal(env, actor, id, approve) {
  const row = await env.DB.prepare("SELECT amount_minor,status FROM sandbox_withdrawals WHERE id=?1").bind(id).first();
  if (!row) return "درخواست پیدا نشد.";
  if (row.status !== "pending") return "این درخواست قبلاً بررسی شده است.";
  const destination = approve ? "approved" : "rejected";
  const operation = "wallet-review:" + id;
  const payout = approve ? "TEST-PAYOUT-" + crypto.randomUUID().slice(0, 12).toUpperCase() : null;
  const statements = [
    env.DB.prepare("UPDATE sandbox_withdrawals SET status=?2, reviewed_by=?3, payout_reference=?4, reviewed_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') " +
      "WHERE id=?1 AND status='pending' AND EXISTS (SELECT 1 FROM wallet_ledger WHERE id='hold:' || ?1 AND environment='sandbox')")
      .bind(id, destination, actor, payout),
    audit(env, operation, actor, "wallet.withdraw." + destination, "withdrawal", id, row.amount_minor,
      "SELECT 1 FROM sandbox_withdrawals WHERE id=?5 AND reviewed_by=?2 AND status='" + destination + "'")
  ];
  if (!approve) statements.push(env.DB.prepare(
    "INSERT INTO wallet_ledger (id,telegram_id,entry_type,amount_minor,currency,reference_id,description,environment) " +
    "SELECT 'release:' || id,telegram_id,'credit',amount_minor,'TESTC','release:' || id,'withdrawal_release','sandbox' " +
    "FROM sandbox_withdrawals WHERE id=?1 AND status='rejected' AND reviewed_by=?2 ON CONFLICT(reference_id) DO NOTHING"
  ).bind(id, actor));
  const [review] = await env.DB.batch(statements);
  if (!Number(review.meta?.changes || 0)) return "این درخواست قبلاً بررسی شده یا رزرو معتبر ندارد.";
  return approve ? "برداشت فقط شبیه‌سازی شد؛ هیچ وجهی منتقل نشد.\nکد ساختگی: " + payout
    : "درخواست رد و اعتبار آزمایشی آزاد شد.";
}

async function listWithdrawals(env, who, admin) {
  const query = admin
    ? env.DB.prepare("SELECT id,telegram_id,amount_minor,status FROM sandbox_withdrawals WHERE status='pending' ORDER BY created_at,id LIMIT 10").bind()
    : env.DB.prepare("SELECT amount_minor,status,payout_reference FROM sandbox_withdrawals WHERE telegram_id=?1 ORDER BY created_at DESC,id DESC LIMIT 10").bind(who);
  const { results } = await query.all();
  const lines = results.map(row => "• " + fmt.format(row.amount_minor) + " اعتبار · " + label[row.status] +
    (admin ? " · کاربر " + row.telegram_id + " · " + row.id : row.payout_reference ? "\n  " + row.payout_reference : ""));
  const buttons = admin ? results.map(row => {
    const key = row.id.slice(3);
    return [
      { text: "✓ تأیید " + row.telegram_id, callback_data: "w:a:" + key },
      { text: "✕ رد", callback_data: "w:r:" + key }
    ];
  }) : [];
  return sendMessage(env, Number(who), [
    admin ? "📋 صف برداشت آزمایشی" : "🧾 ده درخواست آخر من",
    ...(lines.length ? lines : ["درخواستی ثبت نشده است."]), "", "هیچ پولی منتقل نمی‌شود."
  ].join("\n"), buttons.length ? { reply_markup: { inline_keyboard: buttons } } : {});
}

export async function handleSandboxWalletCommand(env, message) {
  const text = String(message?.text ?? "").trim();
  const menu = text === "💰 کیف پول من";
  const m = text.match(/^\/(wallet|wallethelp|walletadjust|withdraw|withdrawals|mywithdrawals)(?:\s+([\s\S]*))?$/);
  if (!menu && !m) return false;
  const who = String(message?.from?.id ?? "");
  if (!privateChat(message?.chat, who)) return true;
  const chatId = message.chat.id;
  const command = menu ? "wallet" : m[1];
  if (resolveAppMode(env) !== "sandbox") {
    if (command === "wallet" && menu) return false;
    await sendMessage(env, chatId, "این ابزار فقط برای " + getEnvironmentLabel({ APP_MODE: "sandbox" }) + " است؛ برداشت واقعی غیرفعال است.");
    return true;
  }
  if (command === "wallet") {
    await showSandboxWallet(env, chatId, who);
    await sendMessage(env, chatId, "برداشت فقط آزمایشی است و به حساب بانکی وصل نیست.", { reply_markup: { inline_keyboard: [
      [{ text: "🧾 درخواست‌های من", callback_data: "w:list" }, { text: "❔ راهنمای کیف پول", callback_data: "w:help" }]
    ] } });
  } else if (command === "wallethelp") {
    await sendMessage(env, chatId, help);
  } else if (command === "mywithdrawals") {
    await listWithdrawals(env, who, false);
  } else if (command === "withdraw") {
    const amount = amt(normalize(m[2] ?? ""));
    if (!amount || !isId(message.message_id)) await sendMessage(env, chatId, help);
    else await sendMessage(env, chatId, "برداشت " + fmt.format(amount) + " اعتبار آزمایشی را ثبت می‌کنی؟ وجه واقعی جابه‌جا نمی‌شود.", {
      reply_markup: { inline_keyboard: [[{ text: "ثبت برداشت آزمایشی", callback_data: "w:c:" + message.message_id + ":" + amount }]] }
    });
  } else {
    if (who !== ownerId(env)) {
      await sendMessage(env, chatId, "این ابزار فقط برای مدیر ربات است.");
      return true;
    }
    if (command === "withdrawals") await listWithdrawals(env, who, true);
    else {
      const match = normalize(m[2] ?? "").match(/^([1-9]\d{0,15})\s+([+-])([1-9]\d{0,6})$/);
      const amount = match && amt(match[3]);
      await sendMessage(env, chatId, amount && isId(message.message_id) ?
        await adjust(env, who, message.message_id, match[1], match[2] === "+" ? "credit" : "debit", amount) :
        "نمونه: /walletadjust USER_ID +10 یا /walletadjust USER_ID -10\nفقط اعتبار آزمایشی؛ اطلاعات بانکی نفرست.");
    }
  }
  return true;
}

export async function handleSandboxWalletCallback(env, query) {
  const data = String(query?.data ?? "");
  if (!data.startsWith("w:")) return false;
  const who = String(query?.from?.id ?? "");
  if (resolveAppMode(env) !== "sandbox" || !privateChat(query?.message?.chat, who)) return true;
  const chatId = query.message.chat.id;
  if (data === "w:list") await listWithdrawals(env, who, false);
  else if (data === "w:help") await sendMessage(env, chatId, help);
  else if (data === "w:admin" && who === ownerId(env)) await listWithdrawals(env, who, true);
  else {
    const request = data.match(/^w:c:([1-9]\d{0,15}):([1-9]\d{0,6})$/);
    const review = data.match(/^w:([ar]):([1-9]\d{0,15}):([1-9]\d{0,15})$/);
    if (request && amt(request[2])) await sendMessage(env, chatId, await beginWithdrawal(env, who, request[1], Number(request[2])));
    else if (review && who === ownerId(env)) await sendMessage(env, chatId, await reviewWithdrawal(env, who, "wd:" + review[2] + ":" + review[3], review[1] === "a"));
  }
  return true;
}
