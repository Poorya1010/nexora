import { parseTransferTrackingCommand,transferTrackingLabel } from "../core/transfer-tracking.js";
import { answerCallbackQuery,sendProtectedMessage } from "../integrations/telegram.js";
import { countFa } from "./brand.js";
import { plainText } from "./catalog-view.js";
import { sandboxTransferEnabled,transferMockDeliveryCode } from "./transfer-checkout.js";
const ID=/^transfer_[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const PAGE=5;
const own=(c,id)=>c?.type==="private"&&Number.isSafeInteger(id)&&id>0&&String(c.id)===String(id);
const button=(text,callback_data)=>({text,callback_data});
const title="🧪 سفارش‌های من | فاکتور تومانی آزمایشی";
const sample="در این حالت هیچ وجه یا محصول واقعی جابه‌جا نمی‌شود.";
const source="SELECT o.id,o.product_name,o.quantity,o.total_toman,o.created_at,o.expires_at,o.status fulfillment,o.product_id,t.number tracking_number,json_extract(o.quote_json,'$.walletState') wallet_state,r.status settlement,r.exception_kind FROM sandbox_transfer_orders o LEFT JOIN sandbox_transfer_reviews r ON r.order_id=o.id AND r.user_id=o.telegram_id LEFT JOIN sandbox_transfer_tracking t ON t.order_id=o.id";
const exceptions={late_receipt:"رسید دیرهنگام",amount_mismatch:"مغایرت مبلغ",duplicate_ref:"شناسهٔ واریز تکراری"};
function view(r,now=Date.now()){
  const expiry=Date.parse(r.expires_at);
  const open=Number.isFinite(expiry)&&expiry>now;
  const late=Number.isFinite(expiry)&&!open;
  const stage=r.settlement;
  if(r.product_id==="NXW_TOPUP"&&r.fulfillment==="fulfilled_mock")return {pay:"رسید شارژ نمونه تأیید شد",deliver:"اعتبار نمونه به کیف پول اضافه شد",next:"برای خرید از موجودی نمونه استفاده کن."};
  if(r.wallet_state==="fulfilled")return {pay:"از کیف پول نمونه پرداخت شد",deliver:"تحویل آزمایشی انجام شد",next:"اقدامی لازم نیست."};
  if(r.wallet_state==="refunded")return {pay:"اعتبار نمونه به کیف پول برگشت",deliver:"تحویل انجام نشد",next:"کیف پول یا پشتیبانی را باز کن."};
  if(r.wallet_state==="debited")return {pay:"از کیف پول نمونه پرداخت شد",deliver:"در حال بررسی",next:"دوباره پرداخت نکن؛ از پشتیبانی پیگیری کن."};
  if(r.exception_kind||r.fulfillment==="needs_attention")return {
    pay:stage==="approved"?"رسید نمونه تأیید شد":stage==="rejected"?"رسید نمونه رد شد":"نیاز به بررسی دستی",
    deliver:"خودکار انجام نشد؛ نیاز به پیگیری",
    next:(exceptions[r.exception_kind]?exceptions[r.exception_kind]+". ":"")+"وضعیت رسید را باز کن یا با پشتیبانی پیام بده."
  };
  if(stage==="approved")return {pay:"رسید نمونه تأیید شد",deliver:r.fulfillment==="fulfilled_mock"?"تحویل آزمایشی انجام شد":"در انتظار تحویل آزمایشی",next:r.fulfillment==="fulfilled_mock"?"اقدامی لازم نیست.":"بعداً همین سفارش را دوباره بررسی کن."};
  if(stage==="received")return {pay:"رسید نمونه در صف بررسی است",deliver:"انجام نشده",next:"منتظر بررسی بمان؛ رسید دیگری نفرست."};
  if(stage==="awaiting"||stage==="rejected")return {
    pay:stage==="rejected"?"رسید نمونه رد شد":open?"در انتظار رسید نمونه":"مهلت فاکتور تمام شد",
    deliver:"انجام نشده",
    next:late?"فقط رسید نمونهٔ دیرهنگام را برای بررسی دستی ثبت کن. تحویل خودکار انجام نمی‌شود.":open?"فقط رسید نمونه بفرست.":"با پشتیبانی تماس بگیر.",
    upload:open||late,late
  };
  return {pay:"نامشخص",deliver:"انجام نشده",next:"با پشتیبانی پیام بده."};
}
const name=r=>plainText(r.product_name,75).replace(/\[(?:brand|sparkle|product|available|unavailable|premium|lightning|shield)\]/g,"")||"محصول نمونه";
function row(r,v){return ["📦 "+name(r)+" × "+countFa(r.quantity),
  transferTrackingLabel(r.tracking_number,r.id),
  "مبلغ ثابت فاکتور: "+countFa(r.total_toman)+" تومان آزمایشی","تسویه: "+v.pay,"تحویل: "+v.deliver].join("\n");}
export async function showBuyerTransferOrders(env,chat,id,page=0){
  if(!sandboxTransferEnabled(env))return false;
  if(!own(chat,id)||!Number.isSafeInteger(page)||page<0||page>99)return true;
  const {results=[]}=await env.DB.prepare(source+" WHERE o.telegram_id=?1 ORDER BY o.created_at DESC,o.id DESC LIMIT ?2 OFFSET ?3").bind(String(id),PAGE+1,page*PAGE).all();
  const items=results.slice(0,PAGE).filter(r=>ID.test(r.id));
  const rows=items.map(r=>[button((r.tracking_number?"#"+r.tracking_number+" · ":"")+plainText(name(r),45),"xtoh:item:"+r.id)]);
  const nav=[...(page>0?[button("‹ قبلی","xtoh:list:"+(page-1))]:[]),...(results.length>PAGE&&page<99?[button("بعدی ›","xtoh:list:"+(page+1))]:[])];
  if(nav.length)rows.push(nav);
  rows.push([button("رسیدهای آزمایشی قبلی","xtoh:archive")]);
  await sendProtectedMessage(env,chat.id,[title,items.length?items.map(r=>row(r,view(r))).join("\n\n"):"فاکتور تومانی آزمایشی در این صفحه نیست.","برای باز کردن سفارش با شماره، مثلاً «پیگیری ۱» بفرست.",sample].join("\n\n"),{reply_markup:{inline_keyboard:rows}});
  return true;
}
export async function handleBuyerTransferOrderCallback(env,q){
  const d=String(q?.data??"");
  if(!d.startsWith("xtoh:")||d==="xtoh:archive")return false;
  if(q?.id)await answerCallbackQuery(env,q.id).catch(()=>{});
  const c=q.message?.chat,id=q.from?.id;
  if(!sandboxTransferEnabled(env)||!own(c,id))return true;
  const p=/^xtoh:list:(0|[1-9][0-9]?)$/.exec(d);
  if(p)return showBuyerTransferOrders(env,c,id,Number(p[1]));
  const orderId=d.startsWith("xtoh:item:")?d.slice(10):"";
  if(!ID.test(orderId))return true;
  const r=await env.DB.prepare(source+" WHERE o.id=?1 AND o.telegram_id=?2").bind(orderId,String(id)).first();
  return showBuyerTransferOrder(env,c,r);
}
export async function handleBuyerTransferTracking(env,m){
  const number=parseTransferTrackingCommand(m?.text);
  if(number===null||!sandboxTransferEnabled(env))return false;
  const c=m?.chat,id=m?.from?.id;
  if(!own(c,id))return true;
  const r=await env.DB.prepare(source+" WHERE t.number=?1 AND o.telegram_id=?2").bind(number,String(id)).first();
  return showBuyerTransferOrder(env,c,r);
}
async function showBuyerTransferOrder(env,c,r){
  if(!r){
    await sendProtectedMessage(env,c.id,"این سفارش در فهرست سفارش‌های تو پیدا نشد.");
    return true;
  }
  const v=view(r), rows=[];
  if(v.upload)rows.push([button(v.late?"📎 ثبت رسید دیرهنگام برای بررسی":"📎 ثبت رسید نمونه","trx:upload:"+r.id)]);
  rows.push([button("وضعیت رسید و پیام‌ها","trx:status:"+r.id)]);
  rows.push([button("↻ تازه‌سازی","xtoh:item:"+r.id),button("‹ سفارش‌های من","xtoh:list:0")]);
  // Recover the same synthetic code on demand; never resend a notification or
  // reveal it for an unpaid, failed, refunded, or wallet-top-up record.
  const code=ID.test(r.id)&&r.product_id!=="NXW_TOPUP"&&r.fulfillment==="fulfilled_mock"&&
    (r.wallet_state==="fulfilled" || (!r.wallet_state&&r.settlement==="approved"))
    ? "کد ساختگی: "+transferMockDeliveryCode(r.id) : null;
  await sendProtectedMessage(env,c.id,[title,row(r,v),code,"قدم بعدی: "+v.next,sample].filter(Boolean).join("\n\n"),{reply_markup:{inline_keyboard:rows}});
  return true;
}
