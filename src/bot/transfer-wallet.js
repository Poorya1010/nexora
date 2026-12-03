/** Sandbox-only toman balance. This module never sends messages, transfers or calls a provider. */
export const SANDBOX_WALLET_TOPUP_PRODUCT = "NXW_TOPUP";
const WALLET_PAYMENT = "sandbox_toman_wallet";
const TOPUP_PAYMENT = "sandbox_toman_wallet_topup";
const ORDER = /^transfer_[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const TELEGRAM = /^[1-9]\d{0,15}$/;
const KEY = /^[A-Za-z0-9:_-]{1,96}$/;
const MAX_TOMAN = 1_000_000_000;
const MINUTE = 60_000;

export function sandboxTomanWalletEnabled(env){
  return env?.APP_MODE==="sandbox"&&env.SANDBOX_FULL_PACKAGE==="YES"&&env.SANDBOX_TRANSFER_CHECKOUT==="YES";
}
const numericId=n=>TELEGRAM.test(String(n));
const dateIso=(offset=0)=>new Date(Date.now()+offset).toISOString();
const changed=x=>Number(x?.meta?.changes||0)>0;
const state=o=>{try{return JSON.parse(o?.quote_json)?.walletState;}catch{return null;}};
const ordinaryPayable=`o.product_id<>'NXW_TOPUP' AND o.status='awaiting_receipt'
  AND json_extract(o.quote_json,'$.environment')='sandbox'
  AND json_extract(o.quote_json,'$.invoiceToman')=CAST(o.total_toman AS TEXT)
  AND o.expires_at>?3 AND EXISTS(SELECT 1 FROM sandbox_transfer_reviews r WHERE r.order_id=o.id
    AND r.user_id=o.telegram_id AND r.status='awaiting' AND r.submitted_at IS NULL)`;

export function parseSandboxWalletTopupAmount(input){
  if(typeof input!=="string"&&typeof input!=="number")return null;
  const raw=String(input).trim().replace(/[۰-۹٠-٩]/g,d=>String(d.charCodeAt(0)-(d>="۰"?0x06f0:0x0660)));
  const toman=Number(raw);
  return /^[1-9]\d{0,9}$/.test(raw)&&Number.isSafeInteger(toman)&&toman>=1&&toman<=MAX_TOMAN?toman:null;
}

export async function readSandboxWalletBalance(env,userId){
  if(!sandboxTomanWalletEnabled(env)||!numericId(userId))return null;
  const row=await env.DB.prepare(`SELECT COALESCE(SUM(CASE kind WHEN 'checkout_debit' THEN -amount_toman
    ELSE amount_toman END),0) AS balance FROM sandbox_toman_wallet_entries WHERE telegram_id=?1`).bind(String(userId)).first();
  const amount=Number(row?.balance);
  if(!Number.isSafeInteger(amount)||amount<0)throw new Error("NEXORA_WALLET_BALANCE_INVALID");
  return amount;
}

export async function createSandboxWalletTopup(env,{userId,toman,idempotencyKey}={}){
  if(!sandboxTomanWalletEnabled(env)||!numericId(userId)||typeof idempotencyKey!=="string"||!KEY.test(idempotencyKey))return null;
  const amount=parseSandboxWalletTopupAmount(toman);
  if(amount===null)return null;
  const checkout="wallet-topup:"+userId+":"+idempotencyKey;
  const id="transfer_"+crypto.randomUUID(), createdAt=dateIso(), expiresAt=dateIso(15*MINUTE);
  const quote=JSON.stringify({environment:"sandbox",paymentMethod:TOPUP_PAYMENT,walletState:"awaiting",invoiceToman:String(amount),formula:"sandbox-toman-topup-v1"});
  await env.DB.batch([
    env.DB.prepare(`INSERT INTO sandbox_transfer_orders(id,telegram_id,product_id,product_name,quantity,
        total_toman,quote_json,idempotency_key,created_at,expires_at)
      SELECT ?1,?2,'NXW_TOPUP','شارژ کیف پول تومانی (آزمایشی)',1,?3,?4,?5,?6,?7
        FROM users WHERE telegram_id=?2 AND status='active'
      ON CONFLICT(idempotency_key) DO NOTHING`).bind(id,String(userId),amount,quote,checkout,createdAt,expiresAt),
    env.DB.prepare(`INSERT OR IGNORE INTO sandbox_transfer_reviews(order_id,user_id)
      SELECT id,telegram_id FROM sandbox_transfer_orders WHERE idempotency_key=?1 AND telegram_id=?2 AND product_id='NXW_TOPUP'`)
      .bind(checkout,String(userId))
  ]);
  return env.DB.prepare(`SELECT * FROM sandbox_transfer_orders
    WHERE idempotency_key=?1 AND telegram_id=?2 AND product_id='NXW_TOPUP'`).bind(checkout,String(userId)).first();
}

/** Internal approval hook: caller should not send product fulfillment for recognized top-ups. */
export async function readSandboxWalletTopupResult(env,orderId){
  if(!sandboxTomanWalletEnabled(env)||!ORDER.test(orderId??""))return null;
  const order=await env.DB.prepare(`SELECT o.*,EXISTS(SELECT 1 FROM sandbox_toman_wallet_entries e WHERE e.order_id=o.id
    AND e.telegram_id=o.telegram_id AND e.kind='topup_credit' AND e.amount_toman=o.total_toman) AS wallet_credited
    FROM sandbox_transfer_orders o WHERE o.id=?1 AND o.product_id='NXW_TOPUP'`).bind(orderId).first();
  if(!order)return null;
  return {order,credited:Number(order.wallet_credited)===1,balanceToman:await readSandboxWalletBalance(env,order.telegram_id)};
}

export async function getSandboxWalletPayableInvoice(env,{userId,orderId}={}){
  if(!sandboxTomanWalletEnabled(env)||!numericId(userId)||!ORDER.test(orderId??""))return null;
  return env.DB.prepare(`SELECT o.* FROM sandbox_transfer_orders o
    WHERE o.id=?1 AND o.telegram_id=?2 AND ${ordinaryPayable}`).bind(orderId,String(userId),dateIso()).first();
}

async function ownedOrder(env,orderId,userId){
  return env.DB.prepare("SELECT * FROM sandbox_transfer_orders WHERE id=?1 AND telegram_id=?2 AND product_id<>'NXW_TOPUP'")
    .bind(orderId,String(userId)).first();
}

export async function debitSandboxWalletForInvoice(env,{userId,orderId,availableStock}={}){
  if(!sandboxTomanWalletEnabled(env)||!numericId(userId)||!ORDER.test(orderId??""))
    return {status:"unavailable",order:null,balanceToman:null};
  const who=String(userId), now=dateIso();
  let status="unavailable", didDebit=false;
  if(Number.isSafeInteger(availableStock)&&availableStock>0){
    try{
      const result=await env.DB.prepare(`UPDATE sandbox_transfer_orders AS o SET status='needs_attention',
        quote_json=json_set(quote_json,'$.paymentMethod','${WALLET_PAYMENT}','$.walletState','debited','$.walletDebitedAt',?3)
        WHERE o.id=?1 AND o.telegram_id=?2 AND ${ordinaryPayable} AND o.quantity<=?4`)
        .bind(orderId,who,now,availableStock).run();
      didDebit=changed(result);
    }catch(error){
      const reason=String(error?.message??"");
      if(reason.includes("NEXORA_WALLET_INSUFFICIENT"))status="insufficient";
      else if(!reason.includes("NEXORA_WALLET_ORDER_UNAVAILABLE"))throw error;
    }
  }
  const order=await ownedOrder(env,orderId,who);
  if(didDebit)status="paid";
  else if(state(order)==="refunded")status="refunded";
  else if(["debited","fulfilled"].includes(state(order)))status="already_paid";
  return {status,order,balanceToman:await readSandboxWalletBalance(env,who)};
}

/** Finalize the committed debit after a fresh stock check, or atomically restore the same exact amount. */
export async function settleSandboxWalletPurchase(env,{orderId,availableStock}={}){
  if(!sandboxTomanWalletEnabled(env)||!ORDER.test(orderId??""))
    return {status:"unavailable",order:null,balanceToman:null};
  const stock=Number.isSafeInteger(availableStock)&&availableStock>=0?availableStock:0;
  const changedResult=await env.DB.prepare(`UPDATE sandbox_transfer_orders SET
    status=CASE WHEN quantity<=?1 THEN 'fulfilled_mock' ELSE 'needs_attention' END,
    delivered_at=CASE WHEN quantity<=?1 THEN ?2 END,
    quote_json=json_set(quote_json,'$.walletState',CASE WHEN quantity<=?1 THEN 'fulfilled' ELSE 'refunded' END,'$.walletSettledAt',?2)
    WHERE id=?3 AND product_id<>'NXW_TOPUP' AND status='needs_attention'
      AND json_extract(quote_json,'$.paymentMethod')='${WALLET_PAYMENT}' AND json_extract(quote_json,'$.walletState')='debited'
      AND EXISTS(SELECT 1 FROM sandbox_toman_wallet_entries e WHERE e.order_id=sandbox_transfer_orders.id
        AND e.telegram_id=sandbox_transfer_orders.telegram_id AND e.kind='checkout_debit' AND e.amount_toman=sandbox_transfer_orders.total_toman)`)
    .bind(stock,dateIso(),orderId).run();
  const order=await env.DB.prepare(`SELECT * FROM sandbox_transfer_orders
    WHERE id=?1 AND json_extract(quote_json,'$.paymentMethod')=?2`).bind(orderId,WALLET_PAYMENT).first();
  const internal=state(order), didSettle=changed(changedResult);
  const status=internal==="fulfilled"||internal==="refunded"?(didSettle?internal:"already_"+internal):"unavailable";
  return {status,order,balanceToman:order?await readSandboxWalletBalance(env,order.telegram_id):null};
}
