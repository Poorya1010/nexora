import { sendProtectedMessage,answerCallbackQuery } from "../integrations/telegram.js";
import { countFa } from "./brand.js";
import { stockInfo } from "./catalog-view.js";
import { sandboxTransferEnabled,transferMockDeliveryCode } from "./transfer-checkout.js";
import { createSandboxWalletTopup,readSandboxWalletBalance,getSandboxWalletPayableInvoice,
  debitSandboxWalletForInvoice,settleSandboxWalletPurchase,readSandboxWalletTopupResult,parseSandboxWalletTopupAmount } from "./transfer-wallet.js";

const own=(c,id)=>c?.type==="private"&&Number.isSafeInteger(id)&&id>0&&String(c.id)===String(id);
const OID=/^transfer_[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const amountPrompt="✍️ مبلغ دلخواه شارژ تومانی نمونه را فقط به این پیام Reply کن.\nاز ۱ تا یک میلیارد تومان نمونه، بدون اعشار؛ پول واقعی واریز نکن.";
const button=(text,callback_data)=>({text,callback_data});
const inline=(...rows)=>({reply_markup:{inline_keyboard:rows}});
const norm=s=>String(s??"").trim().replace(/[۰-۹٠-٩]/g,d=>String(d.charCodeAt(0)-(d>="۰"?0x06f0:0x0660)));
const stock=p=>p&&stockInfo(p).key==="available"?p.available_stock:0;
const money=x=>countFa(Number(x)||0)+" تومان آزمایشی";
const NAV=[button("کیف پول آزمایشی","twv:home")];
export async function showTransferWallet(env,c,id){
  if(!sandboxTransferEnabled(env))return false;
  if(!own(c,id))return true;
  const balance=await readSandboxWalletBalance(env,id);
  await sendProtectedMessage(env,c.id,"💰 کیف پول تومانی آزمایشی نکسورا\nموجودی قابل خرج نمونه: "+money(balance)+"\n\nبعد از تأیید رسید نمونه، اعتبار اضافه می‌شود. هیچ واریز یا برداشت واقعی انجام نمی‌شود.",inline([button("➕ شارژ با مبلغ دلخواه","twv:topup")],[button("📦 سفارش‌های من","xtoh:list:0")]));
  return true;
}
export async function notifyWalletTopupIfAny(env,orderId,options){
  const summary=await readSandboxWalletTopupResult(env,orderId);
  if(!summary)return false;
  if(summary.credited&&summary.order?.telegram_id){
    await sendProtectedMessage(env,Number(summary.order.telegram_id),"✅ شارژ نمونه در کیف پول ثبت شد.\nموجودی: "+money(summary.balanceToman),inline(NAV)).catch(()=>{});
  }
  return true;
}
export async function handleTransferWalletMessage(env,m,deps){
  if(!sandboxTransferEnabled(env)||!own(m?.chat,m?.from?.id))return false;
  const c=m.chat,id=m.from.id;
  if(String(m.text??"").trim()==="/wallet"||String(m.text??"").trim()==="💰 کیف پول من")return showTransferWallet(env,c,id);
  const p=m.reply_to_message;
  if(p?.from?.is_bot!==true||p.text!==amountPrompt)return false;
  if(!Number.isSafeInteger(p.message_id)||p.message_id<1||m.forward_origin||m.forward_date)return true;
  if(!await deps.contact(id)){await deps.register(c.id,id);return true;}
  if(!await deps.topupAllowed(id)){await sendProtectedMessage(env,c.id,"شارژ آزمایشی فعلاً در دسترس نیست یا تعداد درخواست‌ها زیاد است.",inline(NAV));return true;}
  const val=norm(m.text);
  const compact=/^[1-9]\d{0,9}$/.test(val)?val:/^[1-9]\d{0,2}([,٬]\d{3})+$/.test(val)?val.replace(/[,٬]/g,""):"";
  const toman=parseSandboxWalletTopupAmount(compact);
  const order=toman===null?null:await createSandboxWalletTopup(env,{userId:id,toman,idempotencyKey:"twv:"+id+":"+p.message_id});
  if(!order||!OID.test(order.id)){await sendProtectedMessage(env,c.id,"مبلغ معتبر نیست یا خارج از محدودهٔ تست است. مبلغ صحیح تومانی را دوباره در همان فرم بفرست.",inline(NAV));return true;}
  if(order.expires_at<=new Date().toISOString()){
    await sendProtectedMessage(env,c.id,"مهلت این شارژ نمونه گذشته؛ از کیف پول یک درخواست تازه بساز.",inline(NAV));return true;
  }
  await sendProtectedMessage(env,c.id,"🧪 درخواست شارژ تومانی نمونه\nمبلغ دقیق: "+money(order.total_toman)+"\nمهلت: ۱۵ دقیقه از صدور\nاین فاکتور شماره‌کارت ندارد؛ هیچ پولی واریز نکن. در مرحلهٔ رسید فقط TEST بفرست.",inline([button("ثبت رسید شارژ نمونه","trx:upload:"+order.id)],NAV));
  return true;
}
export async function handleTransferWalletCallback(env,q,deps){
  const data=String(q?.data??"");
  if(!data.startsWith("twv:"))return false;
  if(q?.id)await answerCallbackQuery(env,q.id).catch(()=>{});
  const c=q.message?.chat,id=q.from?.id;
  if(!sandboxTransferEnabled(env)||!own(c,id))return true;
  if(data==="twv:home")return showTransferWallet(env,c,id);
  if(data==="twv:topup"){
    if(!await deps.contact(id)){await deps.register(c.id,id);return true;}
    await sendProtectedMessage(env,c.id,amountPrompt,{reply_markup:{force_reply:true,input_field_placeholder:"مثلاً ۱۵۰۰۰۰"}});
    return true;
  }
  const oid=data.startsWith("twv:pay:")?data.slice(8):"";
  if(!OID.test(oid))return true;
  let o=await getSandboxWalletPayableInvoice(env,{userId:id,orderId:oid});
  const recovery=!o;
  if(recovery)o=await env.DB.prepare("SELECT o.* FROM sandbox_transfer_orders o JOIN sandbox_toman_wallet_entries e ON e.order_id=o.id AND e.telegram_id=o.telegram_id AND e.kind='checkout_debit' AND e.amount_toman=o.total_toman WHERE o.id=?1 AND o.telegram_id=?2 AND o.status='needs_attention' AND json_extract(o.quote_json,'$.walletState')='debited'").bind(oid,String(id)).first();
  if(!o){await sendProtectedMessage(env,c.id,"این فاکتور دیگر قابل پرداخت نیست یا به حساب تو تعلق ندارد.",inline([button("سفارش‌های من","xtoh:list:0")]));return true;}
  if(!recovery){
    if(!await deps.contact(id)||!await deps.allowed(id)){await sendProtectedMessage(env,c.id,"ثبت تماس، عضویت یا دسترسی خرید قابل تأیید نیست.");return true;}
    const first=await deps.find(o.product_id).catch(()=>null);
    const debit=await debitSandboxWalletForInvoice(env,{userId:id,orderId:oid,availableStock:stock(first)});
    if(debit?.status==="insufficient"){
      await sendProtectedMessage(env,c.id,"موجودی نمونه کافی نیست؛ هیچ اعتباری کم نشد.",inline([button("➕ شارژ کیف پول","twv:topup")],[button("ثبت رسید فاکتور نمونه","trx:upload:"+oid)]));return true;
    }
    if(!["paid","already_paid"].includes(debit?.status)){
      await sendProtectedMessage(env,c.id,"برداشت نمونهٔ جدیدی انجام نشد. وضعیت سفارش را بررسی کن.",inline([button("سفارش‌های من","xtoh:item:"+oid)]));return true;
    }
  }
  const fresh=await deps.find(o.product_id).catch(()=>null);
  const result=await settleSandboxWalletPurchase(env,{orderId:oid,availableStock:stock(fresh)});
  if(result?.status==="fulfilled"){
    await sendProtectedMessage(env,c.id,"✅ از موجودی نمونه پرداخت شد و تحویل آزمایشی تکمیل شد.\nکد ساختگی: "+transferMockDeliveryCode(oid),inline([button("وضعیت سفارش","xtoh:item:"+oid)])).catch(()=>{});
    await deps.onFulfilled?.(oid);
  }else if(result?.status==="refunded"){
    await sendProtectedMessage(env,c.id,"موجودی محصول تأیید نشد و اعتبار نمونه به کیف پول برگشت.",inline(NAV));
  }else{
    await sendProtectedMessage(env,c.id,"پرداخت نمونه ثبت شد ولی نتیجهٔ تحویل نامشخص است. دوباره پرداخت نکن؛ وضعیت سفارش را بررسی کن.",inline([button("وضعیت سفارش","xtoh:item:"+oid)]));
  }
  return true;
}
