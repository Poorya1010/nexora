import { sendMessage, sendProtectedMessage } from "../integrations/telegram.js";
import { parseNobitexOrderbookRate, quoteSandboxTransferPrice } from "../core/transfer-pricing.js";
import { plainText, stockInfo } from "./catalog-view.js";
import { countFa } from "./brand.js";

const endpoint="https://apiv2.nobitex.ir/v3/orderbook/USDTIRT";
const pid=/^[A-Za-z0-9_-]{1,48}$/;
const oid=/^transfer_[a-f0-9-]{36}$/;
const button=(text,callback_data)=>({text,callback_data});
const inline=(...rows)=>({inline_keyboard:rows});
const owned=(chat,from)=>chat?.type==="private"&&Number.isSafeInteger(from?.id)&&from.id>0&&String(chat.id)===String(from.id);
export const sandboxTransferEnabled=env=>env.APP_MODE==="sandbox"&&env.SANDBOX_FULL_PACKAGE==="YES"&&env.SANDBOX_TRANSFER_CHECKOUT==="YES";
const cap=product=>stockInfo(product).key==="available"?Math.min(10,product.available_stock):0;
const clock=()=>new Date().toISOString();
const prompt=id=>"🔢 تعداد دلخواه | فاکتور تومانی آزمایشی\nمحصول: "+id+"\nبه همین پیام با عدد ۱ تا ۱۰ جواب بده.";
function normalizedNumber(v){return String(v??"").trim().replace(/[۰-۹٠-٩]/g,d=>String(d.charCodeAt(0)-(d>="۰"?0x06f0:0x0660)));}
async function payRate(env,ctx){
  if(env.SANDBOX_TRANSFER_NOBITEX_RATE!=="YES")
    return {source:"synthetic",irrPerUsdt:ctx.snapshot.fxIrrPerUsdt,observedAt:ctx.snapshot.syncedAt};
  const res=await fetch(endpoint,{method:"GET",redirect:"error",headers:{Accept:"application/json"},signal:AbortSignal.timeout(6000)});
  if(!res.ok||res.redirected)throw new Error("NEXORA_FX_UNAVAILABLE");
  return parseNobitexOrderbookRate(await res.json(),{symbol:"USDTIRT",priceUnit:"IRR"});
}
export function transferCatalogPrice(product,ctx){
  const item=ctx?.snapshot?.products?.[product.service_id];
  if(!item||!cap(product))return null;
  try {
    const quote=quoteSandboxTransferPrice({environment:"sandbox",costUsdtMicros:item.costMicroUsdt,
      stock:cap(product),marginBps:ctx.marginBps,rate:{source:"synthetic",irrPerUsdt:ctx.snapshot.fxIrrPerUsdt,observedAt:ctx.snapshot.syncedAt},maxRateAgeMs:30*60_000});
    const label=countFa(Number(quote.invoiceToman))+" تومان نمونه";
    return {label,short:label};
  }catch{return null;}
}
async function showInvoice(env,c,order){
  return sendProtectedMessage(env,c.id,[
    "🧪 فاکتور تومانی آزمایشی نکسورا","📦 "+order.product_name,
    "تعداد: "+countFa(order.quantity),"مبلغ دقیق فاکتور: "+countFa(order.total_toman)+" تومان آزمایشی",
    "⏳ اعتبار فاکتور: ۱۵ دقیقه از صدور","کد پیگیری: "+order.id,"",
    "هیچ پولی واریز نکن. شماره کارت واقعی در این نسخه نمایش داده نمی‌شود.",
    "در جریان واقعی باید از رسید تصویر بگیری؛ برای این تست فقط گزینهٔ رسید ساختگی را استفاده کن."
  ].join("\n"),{reply_markup:inline([button("✅ واریز کردم (آزمایشی)","trx:upload:"+order.id)],[button("📌 پیگیری رسید","trx:status:"+order.id)])});
}
async function createInvoice(env,chat,who,id,n,checkoutKey,deps){
  if(!await deps.contact(who))return deps.register(chat.id,who);
  if(!await deps.allowed(who))return sendMessage(env,chat.id,"برای فاکتور آزمایشی، عضویت یا دسترسی خرید باید دوباره بررسی شود.");
  const product=await deps.find(id);
  if(!product||!Number.isSafeInteger(n)||n<1||n>cap(product))return sendMessage(env,chat.id,"تعداد درخواستی بیشتر از موجودی یا سقف سفارش است.");
  const existing=await env.DB.prepare("SELECT * FROM sandbox_transfer_orders WHERE idempotency_key=?1 AND telegram_id=?2").bind(checkoutKey,String(who)).first();
  if(existing)return existing.expires_at>clock()?showInvoice(env,chat,existing):sendMessage(env,chat.id,"این فاکتور منقضی شده. دوباره محصول را باز کن.");
  const ctx=await deps.context();
  const item=ctx?.snapshot?.products?.[id];
  if(!item)return sendMessage(env,chat.id,"قیمت تومانی این محصول هنوز برای تست آماده نیست.");
  let quote;
  try {
    const rate=await payRate(env,ctx);
    quote=quoteSandboxTransferPrice({environment:"sandbox",costUsdtMicros:item.costMicroUsdt,rate,
      stock:cap(product),quantity:n,marginBps:ctx.marginBps,readOnlyNobitexAuthorized:env.SANDBOX_TRANSFER_NOBITEX_RATE==="YES",
      maxRateAgeMs:rate.source==="nobitex"?120_000:30*60_000});
  }catch{return sendMessage(env,chat.id,"نرخ یا قیمت معتبر در دسترس نیست؛ فاکتور صادر نشد.");}
  const total=Number(quote.invoiceToman);
  if(!Number.isSafeInteger(total)||total<1||total>1_000_000_000)return sendMessage(env,chat.id,"مبلغ خارج از محدودهٔ تست است.");
  const orderId="transfer_"+crypto.randomUUID(), created=clock(), expires=new Date(Date.now()+15*60_000).toISOString();
  await env.DB.batch([
    env.DB.prepare("INSERT INTO sandbox_transfer_orders(id,telegram_id,product_id,product_name,quantity,total_toman,quote_json,idempotency_key,created_at,expires_at) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10) ON CONFLICT(idempotency_key) DO NOTHING")
      .bind(orderId,String(who),id,plainText(product.name,80),n,total,JSON.stringify(quote),checkoutKey,created,expires),
    env.DB.prepare("INSERT OR IGNORE INTO sandbox_transfer_reviews(order_id,user_id) SELECT id,telegram_id FROM sandbox_transfer_orders WHERE idempotency_key=?1 AND telegram_id=?2").bind(checkoutKey,String(who))
  ]);
  const order=await env.DB.prepare("SELECT * FROM sandbox_transfer_orders WHERE idempotency_key=?1 AND telegram_id=?2").bind(checkoutKey,String(who)).first();
  if(order)return showInvoice(env,chat,order);
}
export async function transferInvoiceCallback(env,q,deps){
  const data=String(q?.data??"");
  if(!data.startsWith("xpay:"))return false;
  const chat=q?.message?.chat,who=q?.from?.id;
  if(!sandboxTransferEnabled(env)||!owned(chat,q.from))return true;
  const m=/^xpay:(open|custom|[1-9]|10):([A-Za-z0-9_-]{1,48})$/.exec(data);
  if(!m)return true;
  const [,action,id]=m;
  if(!await deps.contact(who)){await deps.register(chat.id,who);return true;}
  if(action==="custom"){
    await sendMessage(env,chat.id,prompt(id),{reply_markup:{force_reply:true,input_field_placeholder:"مثلاً ۴"}});return true;
  }
  if(action==="open"){
    const product=await deps.find(id), max=product?cap(product):0;
    if(max<1){await sendMessage(env,chat.id,"محصول موجود و قابل آزمون نیست.");return true;}
    const keys=[1,2,3,5,10].filter(x=>x<=max).map(x=>button(countFa(x),"xpay:"+x+":"+id));
    await sendMessage(env,chat.id,"🧪 "+plainText(product.name,90)+"\nتعداد سفارش آزمایشی را انتخاب کن.",{reply_markup:inline(keys.slice(0,3),
      ...(keys.length>3?[keys.slice(3)]:[]),...(max>1?[[button("✏️ تعداد دلخواه","xpay:custom:"+id)]]:[]),[button("بازگشت","product:"+id)])});
    return true;
  }
  const msg=Number(q.message?.message_id);
  if(Number.isSafeInteger(msg)&&msg>0)await createInvoice(env,chat,who,id,Number(action),"sbx-x:"+who+":"+msg+":"+action,deps);
  return true;
}
export async function transferInvoiceMessage(env,m,deps){
  const chat=m?.chat,who=m?.from?.id,reply=m?.reply_to_message;
  if(!sandboxTransferEnabled(env)||!owned(chat,m?.from)||reply?.from?.is_bot!==true)return false;
  const id=/^🔢 تعداد دلخواه \| فاکتور تومانی آزمایشی\nمحصول: ([A-Za-z0-9_-]{1,48})\n/u.exec(reply.text??"")?.[1];
  if(!pid.test(id??"")||reply.text!==prompt(id))return false;
  const n=normalizedNumber(m.text);
  if(!/^(?:[1-9]|10)$/.test(n)||!Number.isSafeInteger(reply.message_id)||reply.message_id<1){
    await sendMessage(env,chat.id,"فقط یک عدد کامل بین ۱ تا ۱۰ بفرست.");return true;
  }
  await createInvoice(env,chat,who,id,Number(n),"sbx-x:"+who+":r"+reply.message_id,deps);
  return true;
}
export async function fulfillMockTransfer(env,id,deps){
  if(!sandboxTransferEnabled(env)||!oid.test(id??""))return;
  const x=await env.DB.prepare("SELECT o.* FROM sandbox_transfer_orders o JOIN sandbox_transfer_reviews r ON r.order_id=o.id AND r.user_id=o.telegram_id WHERE o.id=?1 AND r.status='approved'").bind(id).first();
  if(!x||x.status!=="awaiting_receipt")return;
  const product=await deps.find(x.product_id).catch(()=>null);
  const enough=product&&cap(product)>=x.quantity;
  const state=enough?"fulfilled_mock":"needs_attention";
  const updated=await env.DB.prepare("UPDATE sandbox_transfer_orders SET status=?1, delivered_at=?2 WHERE id=?3 AND status='awaiting_receipt' AND EXISTS (SELECT 1 FROM sandbox_transfer_reviews WHERE order_id=?3 AND status='approved')").bind(state,enough?clock():null,id).run();
  if(!updated.meta?.changes)return;
  // No supplier/API write, no wallet balance changes and no real fulfillment.
  try{
    await sendProtectedMessage(env,Number(x.telegram_id),enough
      ?"✅ رسید نمونه تأیید شد و تحویل آزمایشی انجام شد.\nکد ساختگی: NEXORA-MOCK-"+id.slice(-12)
      :"⚠️ رسید نمونه تأیید شد، ولی موجودی آزمایشی قابل تأیید نیست. برای پیگیری به پشتیبانی پیام بده.",
      {reply_markup:inline([button("پیگیری رسید","trx:status:"+id)])});
    await env.DB.prepare("UPDATE sandbox_transfer_orders SET delivery_notified_at=?1 WHERE id=?2").bind(clock(),id).run();
  }catch{/* Ambiguous send: don't automatically send duplicate codes. */}
}
