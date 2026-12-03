import { getMe, sendProtectedMessage } from "../integrations/telegram.js";
import { countFa } from "./brand.js";
import { recordSandboxReferral } from "./package-referrals.js";

const enabled = env => env.APP_MODE === "sandbox" && env.SANDBOX_FULL_PACKAGE === "YES" &&
  env.SANDBOX_TRANSFER_CHECKOUT === "YES";
const uid = x => /^[1-9]\d{0,15}$/.test(String(x ?? "")) && Number.isSafeInteger(Number(x));
const oid = x => /^transfer_[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(String(x ?? ""));
const own = (chatId, userId) => uid(userId) && String(chatId) === String(userId);
const reward = env => {
  const value = String(env.SANDBOX_REFERRAL_REWARD_MINOR ?? "");
  return /^[1-9]\d{0,6}$/.test(value) ? Number(value) : 0;
};

// Call before ensureUser: a prior start never gets rebound to a different inviter.
export async function recordTransferReferral(env, { chatId, userId, referrerId }) {
  if (!enabled(env) || !own(chatId, userId) || !uid(referrerId)) return false;
  return recordSandboxReferral(env, { chatId, userId, referrerId });
}

export async function showTransferReferrals(env, chatId, userId) {
  if (!enabled(env) || !own(chatId, userId)) return false;
  const stats = await env.DB.prepare(`SELECT COUNT(*) AS signed_up, COUNT(m.order_id) AS fulfilled,
    SUM(CASE WHEN r.reward_status='credited' THEN 1 ELSE 0 END) AS rewarded
    FROM referrals r LEFT JOIN sandbox_transfer_referral_milestones m ON m.referral_id=r.id
    WHERE r.referrer_telegram_id=?1 AND r.environment='sandbox'`).bind(String(userId)).first();
  let url;
  try {
    const bot = await getMe(env);
    if (/^[A-Za-z0-9_]{5,32}$/.test(bot?.username ?? "")) url = "https://t.me/" + bot.username + "?start=ref_" + userId;
  } catch { /* Local milestones still show. */ }

  await sendProtectedMessage(env, Number(chatId), [
    "🎁 دعوت دوستان | نکسورا",
    url ? "لینک اختصاصی تو:\n" + url : "لینک دعوت فعلاً در دسترس نیست.",
    "",
    "شروع‌های ثبت‌شده: " + countFa(stats.signed_up),
    "نخستین خرید آزمایشی تکمیل‌شده: " + countFa(stats.fulfilled),
    "دعوت‌های دارای اعتبار: " + countFa(stats.rewarded ?? 0),
    reward(env) ? "پاداش نمونه برای نخستین تحویل واجد شرایط: " + countFa(reward(env)) + " اعتبار تستی" : "پاداش ثبت دعوت فعلاً فعال نیست.",
    "",
    "لینک فقط در اولین شروع دوستت ثبت می‌شود. هیچ پاداش یا واریز واقعی وجود ندارد."
  ].join("\n"));
  return true;
}

export async function completeTransferReferral(env, orderId) {
  if (!enabled(env) || !oid(orderId)) return false;
  const statements = [
    // The order must have been durably fulfilled by an authorized sandbox payment path.
    // The earliest eligible transfer is the only milestone, even if callbacks replay.
    env.DB.prepare(`WITH eligible AS (
        SELECT o.id,o.telegram_id,o.delivered_at FROM sandbox_transfer_orders o
        WHERE o.telegram_id=(SELECT telegram_id FROM sandbox_transfer_orders WHERE id=?1)
          AND o.product_id<>'NXW_TOPUP' AND o.status='fulfilled_mock' AND o.delivered_at IS NOT NULL
          AND (
            EXISTS(SELECT 1 FROM sandbox_transfer_reviews p WHERE p.order_id=o.id AND p.user_id=o.telegram_id AND p.status='approved')
            OR (json_extract(o.quote_json,'$.walletState')='fulfilled'
              AND json_extract(o.quote_json,'$.paymentMethod')='sandbox_toman_wallet'
              AND EXISTS(SELECT 1 FROM sandbox_toman_wallet_entries e WHERE e.order_id=o.id
                AND e.telegram_id=o.telegram_id AND e.kind='checkout_debit' AND e.amount_toman=o.total_toman)
              AND NOT EXISTS(SELECT 1 FROM sandbox_toman_wallet_entries e WHERE e.order_id=o.id
                AND e.telegram_id=o.telegram_id AND e.kind='checkout_refund'))
          )
      )
      INSERT INTO sandbox_transfer_referral_milestones(referral_id,order_id,reward_amount_minor)
      SELECT r.id,o.id,CASE WHEN r.reward_status='pending' THEN ?2 ELSE 0 END
      FROM eligible o JOIN referrals r ON r.referred_telegram_id=o.telegram_id AND r.environment='sandbox'
      JOIN users ref ON ref.telegram_id=r.referrer_telegram_id AND ref.status='active'
      WHERE o.id=?1 AND r.referrer_telegram_id<>r.referred_telegram_id
        AND NOT EXISTS(SELECT 1 FROM eligible prior WHERE
          prior.delivered_at<o.delivered_at OR (prior.delivered_at=o.delivered_at AND prior.id<o.id))
      ON CONFLICT(referral_id) DO NOTHING`).bind(orderId, reward(env)),
    env.DB.prepare(`INSERT INTO wallet_ledger(id,telegram_id,entry_type,amount_minor,currency,reference_id,description,environment)
      SELECT 'transfer-referral:'||m.order_id,r.referrer_telegram_id,'credit',m.reward_amount_minor,'TESTC',
        'referral-credit:'||r.id,'referral_reward','sandbox'
      FROM sandbox_transfer_referral_milestones m
      JOIN referrals r ON m.referral_id=r.id AND r.environment='sandbox' AND r.reward_status='pending'
      WHERE m.order_id=?1 AND m.reward_amount_minor>0
      ON CONFLICT(reference_id) DO NOTHING`).bind(orderId),
    env.DB.prepare(`UPDATE referrals SET reward_status='credited',currency='TESTC',
      reward_amount_minor=(SELECT amount_minor FROM wallet_ledger WHERE id='transfer-referral:'||?1)
      WHERE environment='sandbox' AND reward_status='pending'
        AND EXISTS(SELECT 1 FROM wallet_ledger WHERE id='transfer-referral:'||?1 AND reference_id='referral-credit:'||referrals.id)`).bind(orderId)
  ];
  const [milestone, credit] = await env.DB.batch(statements);
  if (!Number(milestone.meta?.changes || 0)) return false;
  const people = await env.DB.prepare(`SELECT r.referrer_telegram_id,r.referred_telegram_id,m.reward_amount_minor
    FROM sandbox_transfer_referral_milestones m JOIN referrals r ON r.id=m.referral_id
    WHERE m.order_id=?1`).bind(orderId).first();
  if (!people || !uid(people.referrer_telegram_id) || !uid(people.referred_telegram_id)) return true;

  // Claim via the unique committed milestone before sending. On an ambiguous
  // Telegram error, don't resend; registration/fulfillment counts remain visible.
  const creditDone = Number(credit.meta?.changes || 0) > 0;
  await Promise.allSettled([
    sendProtectedMessage(env, Number(people.referred_telegram_id),
      "🎉 اولین خرید آزمایشی‌ات با لینک دعوت تکمیل شد. هیچ پولی جابه‌جا نشده است."),
    sendProtectedMessage(env, Number(people.referrer_telegram_id),
      "🎉 یک دعوت به اولین تحویل آزمایشی رسید.\n" + (creditDone ?
        countFa(people.reward_amount_minor) + " اعتبار تستی به کیف پول اعتباری آزمایشی اضافه شد." :
        "برای این دعوت اعتبار جدیدی ثبت نشد."))
  ]);
  return true;
}
