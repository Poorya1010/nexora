import { STOCKOUT_CREDITED, stockoutArmed, stockoutCreditStatements } from "./phase7-stockout.js";
import { sendTrackedReceipt, syntheticDeliveryCodes, recordSandboxCodeCreation } from "./order-delivery-evidence.js";
import { BRAND,countFa } from "./brand.js";
import { plainText } from "./catalog-view.js";
import { createSandboxDelivery } from "../core/sandbox.js";
import { answerCallbackQuery,sendMessage } from "../integrations/telegram.js";
const id=/^stars_[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const PENDING="sandbox_stars_pending", PAID="sandbox_stars_paid", FAILED="sandbox_stars_failed", EXPIRED="sandbox_stars_expired", REFUNDED="sandbox_stars_refunded";
const labels={[PENDING]:"در انتظار پرداخت آزمایشی",[FAILED]:"پرداخت آزمایشی ناموفق",[EXPIRED]:"مهلت پرداخت تمام شد",delivered:"تحویل آزمایشی انجام شد",[REFUNDED]:"بازپرداخت آزمایشی ثبت شد",[STOCKOUT_CREDITED]:"موجودی تمام شد؛ اعتبار آزمایشی ثبت شد"};
const user=x=>/^[1-9]\d{0,15}$/.test(String(x));
const amount=x=>Number.isSafeInteger(x)&&x>0&&x<=1_000_000;
const cutoff=()=>new Date(Date.now()-900_000).toISOString();
const changes=x=>Number(x?.meta?.changes||0);
const on=env=>env.APP_MODE==="sandbox";
export const sandboxStarsReceiptCallback=x=>id.test(x)?"pstars:receipt:"+x:null;
export const sandboxStarsRefundCallback=x=>id.test(x)?"pstars:refund:"+x:null;

async function find(env,x,owner=null){
  return on(env)&&id.test(x)?env.DB.prepare(`SELECT * FROM orders WHERE environment='sandbox' AND currency='XTR'
    AND supplier_order_id IS NULL AND id=?1 AND (?2 IS NULL OR telegram_id=?2)`).bind(x,owner===null?null:String(owner)).first():null;
}

export async function createSandboxStarsOrder(env,{userId,product,quantity=1,checkoutKey,stars,snapshot={}}){
  if(!on(env))throw new Error("NEXORA_STARS_SANDBOX_ONLY");
  if(!user(userId)||!/^[a-zA-Z0-9:_-]{1,96}$/.test(String(checkoutKey??""))||!amount(stars)||
      !Number.isSafeInteger(quantity)||quantity<1||quantity>10||
      typeof product?.service_id!=="string"||!product.service_id.trim()||product.service_id.length>128||
      !Number.isSafeInteger(product.available_stock)||product.available_stock<quantity||product.stock_fresh===false)
    throw new Error("NEXORA_STARS_QUOTE_INVALID");
  const order="stars_"+crypto.randomUUID(), key="mockstars:"+userId+":"+checkoutKey;
  const margin=Number.isSafeInteger(snapshot.margin_bps)&&snapshot.margin_bps>=0&&snapshot.margin_bps<10_000?snapshot.margin_bps:null;
  const data=JSON.stringify({product_name:plainText(product.name,96)||plainText(product.service_id,96),quote:snapshot,mock:true,stars});
  await env.DB.prepare(`INSERT INTO orders(id,telegram_id,service_id,quantity,currency,margin_bps,price_snapshot_json,idempotency_key,status,environment,sale_price_minor)
    VALUES(?1,?2,?3,?4,'XTR',?5,?6,?7,?8,'sandbox',?9) ON CONFLICT(idempotency_key) DO NOTHING`)
    .bind(order,String(userId),product.service_id,quantity,margin,data,key,PENDING,stars).run();
  return env.DB.prepare("SELECT * FROM orders WHERE idempotency_key=?1 AND telegram_id=?2 AND environment='sandbox' AND currency='XTR'")
    .bind(key,String(userId)).first();
}
async function refresh(env,o){
  if(o?.status===PENDING&&o.created_at<=cutoff()){
    await env.DB.prepare("UPDATE orders SET status=?1 WHERE id=?2 AND environment='sandbox' AND currency='XTR' AND status=?3 AND created_at<=?4")
      .bind(EXPIRED,o.id,PENDING,cutoff()).run();
    return find(env,o.id,o.telegram_id);
  }
  return o;
}
export async function renderSandboxStarsOrder(env,chatId,initial){
  if(!initial||!on(env)||!user(chatId)||String(chatId)!==initial.telegram_id||!id.test(initial.id)||initial.environment!=="sandbox"||initial.currency!=="XTR")return;
  const o=await refresh(env,initial);
  if(!o)return;
  let name=o.service_id;
  try{name=JSON.parse(o.price_snapshot_json)?.product_name||name;}catch{}
  const codes=syntheticDeliveryCodes(o);
  let discount, unit, subtotal; try {const q=JSON.parse(o.price_snapshot_json)?.quote; discount=q?.coupon?.discountStars; unit=q?.unitStars; subtotal=q?.subtotalStars;} catch {}
  const keys=o.status===PENDING?[
    [{text:"✅ شبیه‌سازی پرداخت موفق",callback_data:"pstars:ok:"+o.id,style:"success"}],
    [{text:"✖️ شبیه‌سازی پرداخت ناموفق",callback_data:"pstars:fail:"+o.id,style:"danger"}]
  ]:[];
  if(o.status===STOCKOUT_CREDITED)keys.push([{text:"💰 کیف پول و درخواست برداشت آزمایشی",callback_data:"w7:home"}]);
  keys.push([{text:"📦 سفارش‌های من",callback_data:"orders:list"},{text:"🎫 پشتیبانی",callback_data:"support:open:payment"}]);
  return sendTrackedReceipt(env,chatId,o,[
    "✦ "+BRAND+" | فاکتور و رسید آزمایشی Stars","📦 "+plainText(name,96),
    "📊 وضعیت: "+(labels[o.status]||"در حال پیگیری"),"🔢 تعداد: "+countFa(o.quantity),
    ...(o.quantity>1&&Number.isSafeInteger(unit)&&Number.isSafeInteger(subtotal)?["⭐ قیمت واحد: "+countFa(unit)+" Stars آزمایشی","🧮 جمع قبل از تخفیف: "+countFa(subtotal)+" Stars آزمایشی"]:[]),
    "⭐ مبلغ: "+countFa(o.sale_price_minor)+" Stars شبیه‌سازی‌شده","🧾 کد پیگیری: "+o.id,
    ...(Number.isSafeInteger(discount)&&discount>0?["🎟 تخفیف ثبت‌شده: "+countFa(discount)+" Stars آزمایشی"]:[]),
    ...(o.status===PENDING?["⏳ اعتبار فاکتور: ۱۵ دقیقه"]:[]),
    ...(o.status===STOCKOUT_CREDITED?["", "متأسفیم، در این سناریوی آزمایشی موجودی درست پس از پرداخت تمام شد. محصولی تحویل نشد.",
      "معادل مبلغ پرداخت شبیه‌سازی‌شده به کیف پول آزمایشی برگشت. می‌توانی گردش اعتبار را ببینی یا درخواست برداشت آزمایشی ثبت کنی. واریز واقعی انجام نمی‌شود."]:[]),
    ...(codes.length?["","🔑 کدهای تحویل آزمایشی:",...codes]:[]),"","🧪 هیچ Stars واقعی جابه‌جا نشده و خریدی از تأمین‌کننده ثبت نشده است."
  ].join("\n"),{inline_keyboard:keys},codes);
}
async function settle(env,o,success){
  const shortage=success&&await stockoutArmed(env,o);
  const payStatus=success?PAID:FAILED, orderStatus=shortage?STOCKOUT_CREDITED:success?"delivered":FAILED;
  const payment="mock_"+o.id, edge=cutoff();
  const at=new Date().toISOString();
  const code=success&&!shortage?JSON.stringify(createSandboxDelivery(o.id,o.quantity)):null;
  const r=await env.DB.batch([
    env.DB.prepare(`INSERT INTO payments(id,order_id,expected_amount_minor,currency,status,environment)
      SELECT ?1,id,sale_price_minor,'XTR',?2,'sandbox' FROM orders WHERE id=?3 AND telegram_id=?4
      AND environment='sandbox' AND currency='XTR' AND status=?5 AND created_at>?6 AND sale_price_minor=?7 AND supplier_order_id IS NULL`)
      .bind(payment,payStatus,o.id,o.telegram_id,PENDING,edge,o.sale_price_minor),
    env.DB.prepare(`UPDATE orders SET status=?1,delivered_products_json=?2,updated_at=?3
      WHERE id=?4 AND telegram_id=?5 AND environment='sandbox' AND currency='XTR' AND status=?6
      AND created_at>?7 AND supplier_order_id IS NULL AND EXISTS (SELECT 1 FROM payments WHERE id=?8 AND order_id=orders.id
      AND status=?9 AND expected_amount_minor=orders.sale_price_minor AND currency='XTR' AND environment='sandbox')`)
      .bind(orderStatus,code,at,o.id,o.telegram_id,PENDING,edge,payment,payStatus),
    ...(shortage?stockoutCreditStatements(env,o,payment,at):[])
  ]);
  return {changed:changes(r[1])===1,order:await refresh(env,await find(env,o.id,o.telegram_id))};
}
export async function refundSandboxStarsOrder(env,{adminId,orderId,onRefunded}){
  if(!on(env)||!user(adminId)||String(adminId)!==String(env.ADMIN_TELEGRAM_ID||""))return {changed:false,order:null};
  const o=await find(env,orderId);
  if(!o||o.status!=="delivered"){
    if(o?.status===REFUNDED&&onRefunded)await onRefunded(o);
    return {changed:false,order:o};
  }
  const p="mock_"+o.id, now=new Date().toISOString();
  const r=await env.DB.batch([
    env.DB.prepare(`UPDATE payments SET status=?1,reviewed_by=?2,reviewed_at=?3 WHERE id=?4 AND order_id=?5
      AND status=?6 AND currency='XTR' AND environment='sandbox' AND expected_amount_minor=?7
      AND EXISTS(SELECT 1 FROM orders WHERE id=payments.order_id AND status='delivered' AND environment='sandbox')`)
      .bind(REFUNDED,String(adminId),now,p,o.id,PAID,o.sale_price_minor),
    env.DB.prepare(`UPDATE orders SET status=?1,delivered_products_json=NULL,updated_at=?2 WHERE id=?3 AND status='delivered'
      AND currency='XTR' AND environment='sandbox' AND supplier_order_id IS NULL AND EXISTS(SELECT 1 FROM payments
      WHERE id=?4 AND order_id=orders.id AND status=?1 AND currency='XTR' AND environment='sandbox')`).bind(REFUNDED,now,o.id,p),
    env.DB.prepare(`INSERT INTO admin_audit_logs(id,admin_telegram_id,action,target_type,target_id)
      SELECT ?1,?2,'sandbox_stars_refund','order',id FROM orders WHERE id=?3 AND status=?4
      ON CONFLICT(id) DO NOTHING`).bind("mockrefund_"+o.id,String(adminId),o.id,REFUNDED)
  ]);
  const changed=changes(r[1])===1, saved=await find(env,o.id);
  if(saved?.status===REFUNDED&&onRefunded)await onRefunded(saved);
  return {changed,order:saved};
}
export async function handleSandboxStarsCallback(env,q,{preCheckout,onDelivered,onRefunded,afterReceipt}={}){
  const raw=String(q?.data||"");
  if(!raw.startsWith("pstars:"))return false;
  await answerCallbackQuery(env,q.id).catch(()=>{});
  const m=/^pstars:(ok|fail|receipt|refund):(stars_[a-f0-9-]{36})$/.exec(raw);
  const u=q.from?.id,c=q.message?.chat;
  if(!m||!on(env)||!user(u)||c?.type!=="private"||String(c.id)!==String(u))return true;
  const [,action,oId]=m;
  if(action==="refund"){
    const r=await refundSandboxStarsOrder(env,{adminId:u,orderId:oId,onRefunded});
    await sendMessage(env,c.id,r.changed?"بازپرداخت آزمایشی ثبت شد.":"سفارش قابل بازپرداخت نیست یا دسترسی ندارید.");
    return true;
  }
  let o=await refresh(env,await find(env,oId,u));
  if(!o){await sendMessage(env,c.id,"فاکتور آزمایشی پیدا نشد.");return true;}
  if(o.status===PENDING&&action!=="receipt"){
    if(!amount(o.sale_price_minor)||!Number.isSafeInteger(o.quantity)||o.quantity<1||o.quantity>10)return true;
    if(action==="ok"){
      let allowed=false;
      try{allowed=await preCheckout?.(o);}catch{}
      if(allowed!==true){await sendMessage(env,c.id,typeof allowed==="string"?allowed:"پرداخت آزمایشی فعلاً در دسترس نیست؛ فاکتور تغییر نکرد.");return true;}
    }
    const settled=await settle(env,o,action==="ok");
    o=settled.order;
    if(settled.changed&&o?.status==="delivered") await recordSandboxCodeCreation(env,o);
  }
  // Hooks can run again after an interrupted webhook; their storage is idempotent.
  if(o?.status==="delivered"&&action==="ok"&&onDelivered)await onDelivered(o);
  await renderSandboxStarsOrder(env,c.id,o);
  if(o?.status==="delivered"&&afterReceipt)await afterReceipt(o);
  return true;
}
