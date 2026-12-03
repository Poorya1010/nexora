import { sendMessage } from "../integrations/telegram.js";
const ORDER=/^stars_[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const USER=/^[1-9]\d{0,15}$/;
export const STOCKOUT_CREDITED="sandbox_stars_stockout_credited";
export function phase7Sandbox(env) {
  return env.APP_MODE==="sandbox"&&env.SANDBOX_FULL_PACKAGE==="YES"&&env.SANDBOX_PHASE7==="YES";
}
const key=id=>"sandbox.phase7.stockout:"+id;

export async function handlePhase7StockoutCommand(env,m){
  const cmd=/^\/teststockout(?:\s+(\S+))?$/.exec(String(m?.text||"").trim());
  if(!cmd)return false;
  const u=m?.from?.id,c=m?.chat;
  if(!phase7Sandbox(env)||c?.type!=="private"||!USER.test(String(u))||String(u)!==String(c.id)||String(u)!==String(env.ADMIN_TELEGRAM_ID||""))return true;
  if(!cmd[1]||!ORDER.test(cmd[1])){
    await sendMessage(env,c.id,"برای آزمون اتمام موجودی بعد از پرداخت: /teststockout شناسهٔ فاکتور آزمایشی");
    return true;
  }
  const created=new Date().toISOString();
  const r=await env.DB.prepare(`INSERT INTO app_settings(setting_key,setting_value,updated_by,updated_at)
    SELECT ?1,'armed',?2,?3 FROM orders WHERE environment='sandbox' AND currency='XTR'
    AND status='sandbox_stars_pending' AND supplier_order_id IS NULL AND id=?4
    ON CONFLICT(setting_key) DO NOTHING`).bind(key(cmd[1]),String(u),created,cmd[1]).run();
  await sendMessage(env,c.id,Number(r.meta?.changes)===1?"شبیه‌ساز فعال شد: پس از دکمهٔ پرداخت موفق، این فاکتور یک بار اعتبار آزمایشی می‌گیرد و کد تحویل صادر نمی‌شود.":"فاکتور در انتظار پرداخت پیدا نشد یا شبیه‌ساز قبلاً برای آن فعال شده است.");
  return true;
}

export async function stockoutArmed(env,order){
  if(!phase7Sandbox(env)||order?.environment!=="sandbox"||order.currency!=="XTR"||!ORDER.test(order.id))return false;
  const r=await env.DB.prepare("SELECT setting_value FROM app_settings WHERE setting_key=?1").bind(key(order.id)).first();
  return r?.setting_value==="armed";
}
export function stockoutCreditStatements(env,order,paymentId,at){
  // Extension of the checkout D1 batch, not a compensating action after it.
  // TESTC is a non-spendable mock unit, 1 per simulated XTR, not cash.
  return [
    env.DB.prepare(`INSERT INTO wallet_ledger(id,telegram_id,entry_type,amount_minor,currency,reference_id,description,environment)
      SELECT ?1,o.telegram_id,'credit',o.sale_price_minor,'TESTC',?1,'sandbox_postpay_stockout','sandbox'
      FROM orders AS o JOIN payments p ON p.order_id=o.id AND p.id=?2 WHERE o.environment='sandbox' AND o.currency='XTR'
      AND o.status=?3 AND o.supplier_order_id IS NULL AND o.id=?4 AND p.status='sandbox_stars_paid'
      AND p.environment='sandbox' AND p.currency='XTR' AND p.expected_amount_minor=o.sale_price_minor
      ON CONFLICT(reference_id) DO NOTHING`).bind("sandbox-stockout:"+order.id,paymentId,STOCKOUT_CREDITED,order.id),
    env.DB.prepare(`UPDATE app_settings SET setting_value='used',updated_at=?1 WHERE setting_key=?2 AND setting_value='armed'
      AND EXISTS(SELECT 1 FROM wallet_ledger WHERE reference_id=?3 AND environment='sandbox' AND currency='TESTC')`)
      .bind(at,key(order.id),"sandbox-stockout:"+order.id)
  ];
}
