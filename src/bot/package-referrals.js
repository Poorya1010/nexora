import {getMe,sendMessage} from "../integrations/telegram.js";
import {countFa} from "./brand.js";
const uid=x=>/^[1-9]\d{0,15}$/.test(String(x));
const oid=x=>/^stars_[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(x);
const privateOwner=(env,c,u)=>env.APP_MODE==="sandbox"&&uid(u)&&String(c)===String(u);
const amount=env=>/^[1-9]\d{0,6}$/.test(String(env.SANDBOX_REFERRAL_REWARD_MINOR??""))?Number(env.SANDBOX_REFERRAL_REWARD_MINOR):0;
export async function recordSandboxReferral(env,{chatId,userId,referrerId}){
  if(!privateOwner(env,chatId,userId)||!uid(referrerId)||String(userId)===String(referrerId))return false;
  const r=await env.DB.prepare(`INSERT INTO referrals(id,referrer_telegram_id,referred_telegram_id,referral_code,environment)
    SELECT ?1, telegram_id, ?2, ?3, 'sandbox' FROM users
    WHERE telegram_id=?4 AND status='active' AND NOT EXISTS(SELECT 1 FROM users WHERE telegram_id=?2)
    ON CONFLICT(referred_telegram_id) DO NOTHING`).bind(crypto.randomUUID(),String(userId),"ref_"+referrerId,String(referrerId)).run();
  return Number(r.meta?.changes)===1;
}
export async function maybeAwardSandboxReferral(env,{orderId,userId}){
  const n=amount(env);
  if(!n||env.APP_MODE!=="sandbox"||!oid(orderId)||!uid(userId))return false;
  const key="referral-credit:"+orderId,u=String(userId);
  const [credit]=await env.DB.batch([
    env.DB.prepare(`INSERT INTO wallet_ledger(id,telegram_id,entry_type,amount_minor,currency,reference_id,description,environment)
      SELECT ?1,r.referrer_telegram_id,'credit',?2,'TESTC','referral-credit:'||r.id,'referral_reward','sandbox'
      FROM referrals r JOIN users ref ON ref.telegram_id=r.referrer_telegram_id AND ref.status='active'
      JOIN orders o ON o.telegram_id=r.referred_telegram_id AND o.id=?3
      JOIN payments p ON p.order_id=o.id AND p.id='mock_'||o.id
      WHERE r.referred_telegram_id=?4 AND r.referrer_telegram_id<>r.referred_telegram_id AND r.environment='sandbox'
      AND r.reward_status='pending' AND o.environment='sandbox' AND o.status='delivered' AND o.currency='XTR'
      AND o.supplier_order_id IS NULL AND o.sale_price_minor>0 AND p.environment='sandbox'
      AND p.status='sandbox_stars_paid' AND p.currency='XTR' AND p.expected_amount_minor=o.sale_price_minor
      ON CONFLICT(reference_id) DO NOTHING`).bind(key,n,orderId,u),
    env.DB.prepare(`UPDATE referrals SET reward_status='credited',reward_amount_minor=?1,currency='TESTC'
      WHERE referred_telegram_id=?2 AND environment='sandbox' AND reward_status='pending'
      AND EXISTS(SELECT 1 FROM wallet_ledger WHERE id=?3 AND reference_id='referral-credit:'||referrals.id)`).bind(n,u,key)
  ]);
  return Number(credit.meta?.changes)===1;
}
export async function maybeReverseSandboxReferral(env,{orderId,userId}){
  if(env.APP_MODE!=="sandbox"||!oid(orderId)||!uid(userId))return false;
  const u=String(userId),key="referral-debit:"+orderId;
  const [debit]=await env.DB.batch([
    env.DB.prepare(`INSERT INTO wallet_ledger(id,telegram_id,entry_type,amount_minor,currency,reference_id,description,environment)
      SELECT ?1,c.telegram_id,'debit',c.amount_minor,'TESTC','referral-debit:'||r.id,'referral_refund','sandbox'
      FROM referrals r JOIN wallet_ledger c ON c.id=?2 AND c.reference_id='referral-credit:'||r.id
      AND c.entry_type='credit' AND c.currency='TESTC' AND c.environment='sandbox'
      JOIN orders o ON o.telegram_id=r.referred_telegram_id AND o.id=?3
      JOIN payments p ON p.order_id=o.id AND p.id='mock_'||o.id
      WHERE r.referred_telegram_id=?4 AND r.environment='sandbox' AND r.reward_status='credited'
      AND o.environment='sandbox' AND o.status='sandbox_stars_refunded' AND o.currency='XTR'
      AND p.environment='sandbox' AND p.status='sandbox_stars_refunded' AND p.currency='XTR'
      ON CONFLICT(reference_id) DO NOTHING`).bind(key,"referral-credit:"+orderId,orderId,u),
    env.DB.prepare(`UPDATE referrals SET reward_status='reversed' WHERE referred_telegram_id=?1
      AND environment='sandbox' AND reward_status='credited'
      AND EXISTS(SELECT 1 FROM wallet_ledger WHERE id=?2 AND reference_id='referral-debit:'||referrals.id)`).bind(u,key)
  ]);
  return Number(debit.meta?.changes)===1;
}
export async function showSandboxWallet(env,c,u,p=0){
  if(!privateOwner(env,c,u))return;
  const where=" WHERE telegram_id=?1 AND environment='sandbox' AND currency='TESTC'";
  const total=await env.DB.prepare("SELECT COUNT(*) n,COALESCE(SUM(CASE entry_type WHEN 'debit' THEN -amount_minor WHEN 'credit' THEN amount_minor ELSE 0 END),0) balance FROM wallet_ledger"+where).bind(String(u)).first();
  const max=Math.max(0,Math.ceil(total.n/8)-1),page=Number.isSafeInteger(p)?Math.min(max,Math.max(0,p)):0;
  const r=await env.DB.prepare("SELECT entry_type,amount_minor,description FROM wallet_ledger"+where+" ORDER BY created_at DESC,rowid DESC LIMIT 8 OFFSET ?2").bind(String(u),page*8).all();
  const rows=r.results.map(x=>(x.entry_type==="debit"?"− ":"+ ")+ countFa(x.amount_minor)+" | "+(x.description==="referral_reward"?"پاداش دعوت":x.description==="referral_refund"?"برگشت پاداش دعوت":"گردش اعتبار"));
  const keys=[];
  if(page)keys.push({text:"‹ قبلی",callback_data:"wallet:"+(page-1)});
  if(page<max)keys.push({text:"بعدی ›",callback_data:"wallet:"+(page+1)});
  return sendMessage(env,c,["💰 کیف پول آزمایشی نکسورا","موجودی: "+countFa(total.balance)+" اعتبار تستی","این اعتبار پول، Stars یا موجودی قابل برداشت نیست.","",...(rows.length?rows:["گردشی ثبت نشده است."])].join("\n"),
    keys.length?{reply_markup:{inline_keyboard:[keys]}}:{});
}
export async function showSandboxReferral(env,c,u){
  if(!privateOwner(env,c,u))return;
  const r=await env.DB.prepare("SELECT COUNT(*) total, SUM(CASE WHEN reward_status='credited' THEN 1 ELSE 0 END) credited FROM referrals WHERE referrer_telegram_id=?1 AND environment='sandbox'").bind(String(u)).first();
  let link="فعلاً در دسترس نیست.";
  try{const b=await getMe(env);if(/^[A-Za-z0-9_]{5,32}$/.test(b?.username||""))link="https://t.me/"+b.username+"?start=ref_"+u;}catch{}
  return sendMessage(env,c,["🎁 دعوت و اعتبار آزمایشی","لینک اختصاصی: "+link,"دعوت‌های ثبت‌شده: "+countFa(r.total),"دعوت‌های دارای اعتبار: "+countFa(r.credited??0),
    amount(env)?"پاداش نمونه: "+countFa(amount(env))+" اعتبار پس از اولین خرید آزمایشی واجد شرایط":"پاداش دعوت هنوز فعال نشده است.","هیچ پاداش واقعی پرداخت نمی‌شود."].join("\n"));
}
