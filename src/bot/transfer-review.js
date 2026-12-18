import { transferTrackingLabel } from "../core/transfer-tracking.js";
import {countFa} from "./brand.js";
import {plainText} from "./catalog-view.js";
import {sendMessage,assertTelegramPrivateRecipient} from "../integrations/telegram.js";

const ORDER=/^transfer_[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const FILE=/^[A-Za-z0-9_-]{1,2048}$/;
const REF=/^DEMO-[A-Z0-9][A-Z0-9-]{3,31}$/;
const FORM="✍️ فرم رسید شبیه‌سازی‌شده نکسورا";
const TTL=15*60*1000;
const labels={awaiting:"در انتظار رسید نمونه",received:"در صف بررسی آزمایشی",approved:"رسید آزمایشی پذیرفته شد",rejected:"رسید آزمایشی رد شد"};
const exceptionLabels={late_receipt:"رسید بعد از مهلت ارسال شد",amount_mismatch:"مبلغ ثبت‌شده با فاکتور برابر نیست",duplicate_ref:"شناسهٔ ساختگی برای سفارش دیگری ثبت شده"};
const now=()=>new Date().toISOString();
const on=env=>env.APP_MODE==="sandbox"&&env.SANDBOX_TRANSFER_CHECKOUT==="YES";
const displayTracking=review=>transferTrackingLabel(review.tracking_number,review.order_id);
const own=(chat,user)=>chat?.type==="private"&&Number.isSafeInteger(user?.id)&&user.id>0&&chat.id===user.id;
const admin=(env,user)=>String(user.id)===String(env.ADMIN_TELEGRAM_ID||"");
const privateId=raw=>/^[1-9]\d{0,15}$/.test(String(raw??""))&&Number.isSafeInteger(Number(raw))?Number(raw):null;
const key=who=>"sandbox_transfer_review_prompt:"+who;
const button=(text,callback_data)=>({text,callback_data});
const statusButton=id=>[button("↩ وضعیت رسید","trx:status:"+id)];
const reviewButton=id=>[button("↩ بررسی رسید","trx:review:"+id)];
const queueButton=[button("↩ صف بررسی رسید","trx:queue:0")];
const tidy=(s,max=600)=>typeof s==="string"&&s.length<=max?s.replace(/[\u0000-\u0008\u000b-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g,"").trim():"";
function say(env,who,text,rows=[],more={}) {
  return sendMessage(env,who,text,{protect_content:true,link_preview_options:{is_disabled:true},
    ...(rows.length?{reply_markup:{inline_keyboard:rows}}:{}),...more});
}
function getReview(env,id) {
  return env.DB.prepare("SELECT r.*,o.expires_at,o.total_toman,o.product_name,o.quantity,o.status fulfillment,t.number tracking_number FROM sandbox_transfer_reviews r JOIN sandbox_transfer_orders o ON o.id=r.order_id AND o.telegram_id=r.user_id LEFT JOIN sandbox_transfer_tracking t ON t.order_id=o.id WHERE r.order_id=?1").bind(id).first();
}
function expired(review) {return typeof review.expires_at!=="string"||review.expires_at<=now();}
const visibleFile=review=>["photo","document"].includes(review.file_kind)&&FILE.test(review.file_id??"")&&
  Number.isFinite(Date.parse(review.submitted_at))&&Date.parse(review.submitted_at)>Date.now()-7*86400000;
const proofReady=review=>review.file_kind==="fixture"||visibleFile(review);
const parseReconciliation=input=>{
  const [untrimmedRef,untrimmedAmount,...more]=input.split("|");
  const ref=untrimmedRef.trim().toUpperCase();
  const localized=untrimmedAmount?.trim().replace(/[۰-۹٠-٩]/g,d=>String(d.charCodeAt(0)&15));
  const amount=Number(localized);
  return REF.test(ref)&&!more.length&&/^[1-9]\d{0,9}$/.test(localized??"")&&amount<=1_000_000_000?{ref,amount}:null;
};
async function status(env,who,review) {
  const rows=[];
  if (["awaiting","rejected"].includes(review.status)&&review.fulfillment==="awaiting_receipt") rows.push([button(expired(review)?"📎 ثبت رسید دیرهنگام برای پیگیری":"📎 ثبت رسید نمونه","trx:upload:"+review.order_id)]);
  if ((["approved","rejected"].includes(review.status)||review.exception_kind)&&review.user_reply==null) rows.push([button("✍️ پیام دربارهٔ نتیجه","trx:reply:"+review.order_id)]);
  const details=[labels[review.status]||"وضعیت نامشخص"];
  if(review.fulfillment==="fulfilled_mock") details.push("تحویل نمونه انجام شد.");
  if(review.fulfillment==="needs_attention") details.push("تحویل نمونه نیاز به پیگیری دارد.");
  if (review.reason) details.push("توضیح مدیر: "+review.reason);
  if (review.user_reply) details.push("پیام شما برای مدیر ثبت شده.");
  if (review.exception_kind) details.push("بررسی دستی: "+exceptionLabels[review.exception_kind]+". تحویل خودکار انجام نمی‌شود.");
  else if (["awaiting","rejected"].includes(review.status)&&expired(review)) details.push("مهلت فاکتور تمام شده؛ ارسال نمونه فقط برای پیگیری دستی است.");
  return say(env,who,["🧪 وضعیت رسید شبیه‌سازی‌شده",displayTracking(review),"",...details,"","هیچ پرداخت واقعی انجام نمی‌شود."].join("\n"),rows);
}
async function queue(env,who,page) {
  const size=8;
  const {results=[]}=await env.DB.prepare("SELECT r.order_id,r.exception_kind,t.number tracking_number FROM sandbox_transfer_reviews r JOIN sandbox_transfer_orders o ON o.id=r.order_id AND o.telegram_id=r.user_id LEFT JOIN sandbox_transfer_tracking t ON t.order_id=o.id WHERE r.status='received' ORDER BY r.exception_kind IS NULL,r.submitted_at DESC,r.order_id DESC LIMIT ?1 OFFSET ?2").bind(size+1,page*size).all();
  const rows=results.slice(0,size).filter(x=>ORDER.test(x.order_id)).map(x=>[button((x.exception_kind?"⚠️ بررسی دستی ":"🧪 رسید ")+(x.tracking_number??x.order_id.slice(-8)),"trx:review:"+x.order_id)]);
  const nav=[];
  if (page>0) nav.push(button("‹ قبلی","trx:queue:"+(page-1)));
  if (results.length>size&&page<99) nav.push(button("بعدی ›","trx:queue:"+(page+1)));
  if (nav.length) rows.push(nav);
  rows.push([button("‹ مدیریت","pkgadm:home")]);
  return say(env,who,"📥 صف رسیدهای شبیه‌سازی‌شده\n"+(results.length?"یک رسید را انتخاب کن.":"رسید منتظر بررسی نیست."),rows);
}
async function adminReview(env,who,review) {
  const id=review.order_id;
  const rows=[];
  if (visibleFile(review)) rows.push([button("📎 نمایش فایل نمونه","trx:file:"+id)]);
  if (review.status==="received") rows.push([
    ...(!review.exception_kind&&review.fulfillment==="awaiting_receipt"&&proofReady(review)?[button("✅ تطبیق مبلغ و شناسهٔ آزمایشی","trx:approve:"+id)]:[]),
    button("❌ رد آزمایشی","trx:reject:"+id)
  ]);
  rows.push(queueButton);
  return say(env,who,["🧪 بررسی رسید شبیه‌سازی‌شده",displayTracking(review),labels[review.status]||"وضعیت نامشخص",
    ...(Number.isSafeInteger(review.total_toman)?["مبلغ ثابت فاکتور: "+countFa(review.total_toman)+" تومان آزمایشی"]:[]),
    ...(review.product_name?["محصول: "+plainText(review.product_name,80)+" × "+countFa(review.quantity)]:[]),
    ...(review.file_kind==="fixture"?["ورودی: رسید نمونهٔ داخلی"]:[]),
    ...(review.status==="received"&&!proofReady(review)?["مدرک نمونه در دسترس نیست؛ فقط پیگیری دستی ممکن است."]:[]),
    ...(review.exception_kind?["⚠️ بررسی دستی: "+exceptionLabels[review.exception_kind]+". تحویل خودکار مسدود است."]:[]),
    ...(review.reason?["توضیح مدیر: "+review.reason]:[]),
    ...(review.user_reply?["پیام کاربر: "+review.user_reply]:[]),
    "این عملیات تأیید بانکی، پرداخت یا تحویل واقعی نیست."].join("\n"),rows);
}
async function showFile(env,who,review) {
  const {file_kind:kind,file_id:id}=review;
  if (!visibleFile(review)) return say(env,who,"فایل نمونه قابل نمایش نیست یا مهلت نگهداری آن گذشته.");
  const method=kind==="photo"?"sendPhoto":"sendDocument";
  // Redisplay through Telegram without downloading or logging the handle itself.
  try {
    assertTelegramPrivateRecipient(env,method,who);
    const response=await fetch("https://api.telegram.org/bot"+env.TELEGRAM_BOT_TOKEN+"/"+method,{
      method:"POST",headers:{"content-type":"application/json"},signal:AbortSignal.timeout(6000),
      body:JSON.stringify({chat_id:who,[kind]:id,protect_content:true})
    });
    if (!response.ok||!(await response.json()).ok) throw new Error("telegram_display_not_confirmed");
  } catch {return say(env,who,"تلگرام نمایش فایل نمونه را تأیید نکرد.",[reviewButton(review.order_id)]);}
}
function set(env,who,old,data) {
  return env.DB.prepare("UPDATE app_settings SET setting_value=?1,updated_at=?2 WHERE setting_key=?3 AND setting_value=?4").bind(JSON.stringify(data),now(),key(who),old).run();
}
function drop(env,who,old) {
  return env.DB.prepare("DELETE FROM app_settings WHERE setting_key=?1 AND setting_value=?2").bind(key(who),old).run();
}
async function read(env,who) {
  const r=await env.DB.prepare("SELECT setting_value FROM app_settings WHERE setting_key=?1").bind(key(who)).first();
  if (!r) return null;
  try {
    const data=JSON.parse(r.setting_value);
    return Number.isSafeInteger(data?.until)&&data.until>Date.now()&&ORDER.test(data.id)?{raw:r.setting_value,data}:null;
  } catch {return null;}
}
async function initial(env,who,data) {
  await env.DB.prepare("INSERT INTO app_settings(setting_key,setting_value,updated_by,updated_at) VALUES(?1,?2,?3,?4) ON CONFLICT(setting_key) DO UPDATE SET setting_value=excluded.setting_value,updated_at=excluded.updated_at WHERE CAST(COALESCE(json_extract(app_settings.setting_value,'$.message'),0) AS INTEGER)<=?5")
    .bind(key(who),JSON.stringify(data),String(who),now(),data.message).run();
}
async function prompt(env,who,data,instruction,review) {
  const reply=await say(env,who,[FORM,displayTracking(review),instruction,"فقط به همین پیام Reply کن؛ لغو: /cancelreceipt"].join("\n"),[],{reply_markup:{force_reply:true}});
  if (!Number.isSafeInteger(reply?.message_id)||reply.message_id<=0) return say(env,who,"ثبت فرم ممکن نشد؛ دوباره تلاش کن.");
  await initial(env,who,{...data,message:reply.message_id,until:Date.now()+TTL});
}
async function decision(env,who,review,verdict,reason=null,previous=null,reconciliation=null) {
  const token=crypto.randomUUID().slice(0,12);
  const mismatch=reconciliation&&reconciliation.amount!==review.total_toman;
  const preview=await say(env,who,["🧪 پیش‌نمایش نتیجهٔ بررسی",displayTracking(review),mismatch?"⚠️ مغایرت مبلغ؛ فقط بررسی دستی":labels[verdict],
    ...(reconciliation?["مبلغ ثبت‌شده: "+countFa(reconciliation.amount)+" تومان آزمایشی","شناسهٔ ساختگی: "+reconciliation.ref,
      "تطبیق باید هم‌مبلغ و شناسه برای اولین بار باشد؛ در غیر این صورت تحویل متوقف می‌شود."]:[]),
    reason?"دلیل: "+reason:"بدون دلیل اضافه.","تأیید، وضعیت رسید آزمایشی را ثبت می‌کند. در صورت رد، به صاحب سفارش پیام کوتاه و خصوصی می‌رسد."].join("\n"),[
    [button("ثبت نتیجه","trx:ok:"+token),button("انصراف","trx:cancel:"+token)],
    ...(!reason&&verdict==="rejected"?[[button("✍️ افزودن دلیل","trx:rr:"+review.order_id)]]:[]),
    reviewButton(review.order_id)
  ]);
  if (!Number.isSafeInteger(preview?.message_id)||preview.message_id<=0) return;
  const data={kind:"decision",id:review.order_id,message:preview.message_id,until:Date.now()+TTL,
    signature:review.submitted_at,file:review.file_id,verdict,reason,token,reconciliation};
  if (previous) await set(env,who,previous.raw,data);
  else await initial(env,who,data);
}
async function confirm(env,who,entry,actions) {
  const {data,raw}=entry;
  let changed;
  let outcome;
  if (data.verdict==="approved") {
    const ref=data.reconciliation?.ref, amount=data.reconciliation?.amount;
    if (!REF.test(ref)||!Number.isSafeInteger(amount)||amount<1||amount>1_000_000_000)
      return say(env,who,"برای پذیرش، فرم تازهٔ تطبیق مبلغ و شناسهٔ ساختگی را کامل کن.",[reviewButton(data.id)]);
    // The branch and reference uniqueness are checked by D1 in the same write transaction.
    const choose="CASE WHEN sandbox_transfer_reviews.submitted_at>=o.expires_at THEN 'late_receipt' WHEN o.total_toman<>?1 THEN 'amount_mismatch' WHEN EXISTS(SELECT 1 FROM sandbox_transfer_reviews other WHERE other.synthetic_bank_ref=?2 AND other.order_id<>?3) THEN 'duplicate_ref' END";
    [changed]=await env.DB.batch([
      env.DB.prepare("UPDATE sandbox_transfer_reviews SET status=CASE WHEN ("+choose+") IS NULL THEN 'approved' ELSE 'received' END, synthetic_bank_ref=CASE WHEN ("+choose+") IS NULL THEN ?2 END, confirmed_toman=?1, exception_kind=("+choose+"), reviewer_id=?4, reviewed_at=?5, reason=NULL FROM sandbox_transfer_orders o WHERE order_id=?3 AND o.id=order_id AND o.telegram_id=user_id AND o.status='awaiting_receipt' AND sandbox_transfer_reviews.status='received' AND exception_kind IS NULL AND submitted_at=?6 AND file_id IS ?7 AND (file_kind='fixture' OR (file_kind IN ('photo','document') AND file_id IS NOT NULL AND submitted_at>?10)) AND EXISTS(SELECT 1 FROM app_settings WHERE setting_key=?8 AND setting_value=?9)")
        .bind(amount,ref,data.id,String(who),now(),data.signature,data.file,key(who),raw,new Date(Date.now()-7*86400000).toISOString()),
      env.DB.prepare("UPDATE sandbox_transfer_orders SET status='needs_attention' WHERE id=?1 AND status='awaiting_receipt' AND EXISTS (SELECT 1 FROM sandbox_transfer_reviews WHERE order_id=?1 AND exception_kind IS NOT NULL)")
        .bind(data.id)
    ]);
    if (changed.meta?.changes) outcome=await getReview(env,data.id);
  } else if (data.verdict==="rejected") {
    changed=await env.DB.prepare("UPDATE sandbox_transfer_reviews SET status='rejected',reviewer_id=?1,reviewed_at=?2,reason=?3 WHERE order_id=?4 AND status='received' AND submitted_at=?5 AND file_id IS ?6 AND EXISTS(SELECT 1 FROM app_settings WHERE setting_key=?7 AND setting_value=?8)")
      .bind(String(who),now(),data.reason,data.id,data.signature,data.file,key(who),raw).run();
  }
  if (!changed?.meta?.changes) return say(env,who,"این رسید عوض شده یا قبلاً بررسی شده؛ دوباره جزئیات را باز کن.",[reviewButton(data.id)]);
  await drop(env,who,raw);
  if (data.verdict==="rejected"||outcome?.exception_kind) {
    const review=outcome||await getReview(env,data.id);
    const buyer=privateId(review?.user_id);
    if (buyer!==null) {
      try {await say(env,buyer,"🧪 نتیجهٔ بررسی رسید آزمایشی آماده است.",[statusButton(data.id)]);}
      catch { /* The private status remains available from the invoice. */ }
    }
  }
  if (outcome?.exception_kind) return say(env,who,"⚠️ "+exceptionLabels[outcome.exception_kind]+". پرونده برای بررسی دستی ثبت شد؛ تحویل انجام نشد.",[reviewButton(data.id),queueButton]);
  if (outcome?.status==="approved"&&typeof actions?.onApproved==="function") {
    try {await actions.onApproved(env,data.id,who);}
    catch {return say(env,who,"پذیرش نمونه ثبت شد ولی مرحلهٔ بعدی تأیید نشد. قبل از تکرار، وضعیت را بررسی کن.",[reviewButton(data.id)]);}
  }
  return say(env,who,"✅ "+labels[data.verdict]+". هیچ پرداخت واقعی تأیید نشد.",[reviewButton(data.id),queueButton]);
}
export async function transferCallback(env,query,actions={}) {
  const callback=query?.data;
  if (typeof callback!=="string"||!callback.startsWith("trx:")) return false;
  if (!on(env)||!own(query.message?.chat,query.from)) return true;
  const who=query.from.id,isAdmin=admin(env,query.from);
  const [,op,value,extra]=callback.split(":");
  if (extra!==undefined) return true;
  if (op==="queue") {
    if (isAdmin&&/^\d{1,2}$/.test(value||"")) await queue(env,who,Number(value));
    return true;
  }
  if (op==="ok"||op==="cancel") {
    if (!isAdmin) return true;
    const entry=await read(env,who);
    if (entry?.data.kind!=="decision"||entry.data.token!==value)
      await say(env,who,"این تأیید منقضی یا جایگزین شده است.",[queueButton]);
    else if (op==="cancel") {
      const dropped=await drop(env,who,entry.raw);
      if (dropped.meta?.changes) await say(env,who,"بررسی لغو شد؛ وضعیت تغییری نکرد.",[reviewButton(entry.data.id)]);
    } else await confirm(env,who,entry,actions);
    return true;
  }
  if (!ORDER.test(value)||!["status","upload","reply","review","file","approve","reject","rr"].includes(op)) return true;
  const customer=["status","upload","reply"].includes(op);
  if (!customer&&!isAdmin) return true;
  const review=await getReview(env,value);
  if (!review||(customer&&String(review.user_id)!==String(who))) {
    await say(env,who,"رسید آزمایشی پیدا نشد.");
    return true;
  }
  if (op==="status") await status(env,who,review);
  else if (op==="upload") {
    if (!["awaiting","rejected"].includes(review.status)||review.fulfillment!=="awaiting_receipt") await status(env,who,review);
    else await prompt(env,who,{kind:"upload",id:value,signature:review.submitted_at,status:review.status},
      "برای تست، «TEST» یا تصویر/PDF ساختگی بفرست. نمونهٔ دیرهنگام فقط برای بررسی دستی است. رسید بانکی، اطلاعات کارت و مبلغ واقعی نفرست.",review);
  } else if (op==="reply") {
    if ((!["approved","rejected"].includes(review.status)&&!review.exception_kind)||review.user_reply!=null) await status(env,who,review);
    else await prompt(env,who,{kind:"reply",id:value,signature:review.reviewed_at},
      "یک پیام نمونه دربارهٔ نتیجه بنویس. پیام فقط برای بررسی خصوصی مدیر ثبت می‌شود.",review);
  } else if (op==="review") await adminReview(env,who,review);
  else if (op==="file") await showFile(env,who,review);
  else if (review.status!=="received") await adminReview(env,who,review);
  else if (op==="approve"){
    if (review.exception_kind||review.fulfillment!=="awaiting_receipt"||!proofReady(review)) await adminReview(env,who,review);
    else await prompt(env,who,{kind:"match",id:value,signature:review.submitted_at,file:review.file_id},
      "تصویر به‌تنهایی کافی نیست. شناسهٔ ساختگی و مبلغ مشاهده‌شده را با این قالب بنویس:\nDEMO-BANK-001 | 123000\nمبلغ فاکتور: "+countFa(review.total_toman)+" تومان آزمایشی. شناسه یا مبلغ واقعی وارد نکن.",review);
  }
  else {
    if (op==="rr") await prompt(env,who,{kind:"reason",id:value,signature:review.submitted_at,file:review.file_id},
      "دلیل کوتاه را بنویس؛ این متن در وضعیت رسید برای صاحب سفارش دیده می‌شود. هیچ دادهٔ بانکی واقعی وارد نکن.",review);
    else await decision(env,who,review,"rejected");
  }
  return true;
}
function readAttachment(message) {
  const photo=Array.isArray(message.photo)?message.photo.at(-1):null;
  const doc=message.document;
  const exceeds=file=>Number.isSafeInteger(file?.file_size)&&file.file_size>5*1024*1024;
  if (photo) return !exceeds(photo)&&FILE.test(photo.file_id??"")?["photo",photo.file_id]:null;
  if (doc) return !exceeds(doc)&&["application/pdf","image/jpeg","image/png","image/webp"].includes(doc.mime_type)&&FILE.test(doc.file_id??"")?["document",doc.file_id]:null;
  return String(message.text??"").trim().toUpperCase()==="TEST"?["fixture",null]:null;
}
export async function transferMessage(env,message) {
  if (!on(env)||!own(message?.chat,message?.from)) return false;
  const who=message.from.id,input=tidy(message.text);
  if (input==="/cancelreceipt") {
    const entry=await read(env,who);
    if (entry) await drop(env,who,entry.raw);
    await say(env,who,entry?"فرم لغو شد؛ چیزی ثبت نشد.":"فرم رسید فعالی برای لغو نیست.");
    return true;
  }
  const reply=message.reply_to_message;
  if (!reply?.from?.is_bot||!String(reply.text||"").startsWith(FORM+"\n")||String(message.text||"").trim().startsWith("/")) return false;
  const entry=await read(env,who);
  if (!entry||entry.data.message!==reply.message_id||entry.data.kind==="decision") {
    await say(env,who,"فرم رسید منقضی، جایگزین یا قبلاً استفاده شده است.");
    return true;
  }
  const {data,raw}=entry;
  const review=await getReview(env,data.id);
  if (!review||(["reason","match"].includes(data.kind)?!admin(env,message.from):String(review.user_id)!==String(who))) {
    await say(env,who,"فرم مجاز نیست یا رسید آزمایشی پیدا نشد.");
    return true;
  }
  if (message.forward_origin||message.forward_date||message.via_bot) {
    await say(env,who,"فقط پیام مستقیم آزمایشی پذیرفته می‌شود؛ فوروارد نکن.");
    return true;
  }
  if (data.kind==="match") {
    const parsed=parseReconciliation(input);
    if (review.status!=="received"||review.exception_kind||review.fulfillment!=="awaiting_receipt"||!proofReady(review)||review.submitted_at!==data.signature||review.file_id!==data.file)
      await say(env,who,"رسید عوض شده یا قبلاً بررسی شده.",[reviewButton(data.id)]);
    else if (!parsed) await say(env,who,"فقط شناسهٔ ساختگی و مبلغ صحیح را در قالب DEMO-BANK-001 | 123000 به همان فرم بفرست.");
    else await decision(env,who,review,"approved",null,entry,parsed);
  } else if (data.kind==="reason") {
    if (review.status!=="received"||review.submitted_at!==data.signature||review.file_id!==data.file)
      await say(env,who,"رسید عوض شده یا قبلاً بررسی شده.",[reviewButton(data.id)]);
    else if (!input) await say(env,who,"دلیل باید ۱ تا ۶۰۰ نویسه باشد. دوباره به همان فرم پاسخ بده.");
    else await decision(env,who,review,"rejected",input,entry);
  } else if (data.kind==="upload") {
    const attachment=readAttachment(message);
    if (!attachment) {await say(env,who,"«TEST» یا عکس/PDF ساختگی حداکثر ۵ مگابایت را به همان فرم بفرست.");return true;}
    const [kind,file]=attachment;
    const stamp=now();
    const [changed]=await env.DB.batch([
      env.DB.prepare("UPDATE sandbox_transfer_reviews SET status='received',file_kind=?1,file_id=?2,submitted_at=?3,reviewer_id=NULL,reviewed_at=NULL,reason=NULL,user_reply=NULL,replied_at=NULL,exception_kind=CASE WHEN o.expires_at<=?3 THEN 'late_receipt' END FROM sandbox_transfer_orders o WHERE order_id=?4 AND user_id=?5 AND sandbox_transfer_reviews.status=?6 AND sandbox_transfer_reviews.status IN('awaiting','rejected') AND submitted_at IS ?7 AND o.id=order_id AND o.telegram_id=user_id AND o.status='awaiting_receipt' AND EXISTS(SELECT 1 FROM app_settings WHERE setting_key=?8 AND setting_value=?9)")
        .bind(kind,file,stamp,data.id,String(who),data.status,data.signature,key(who),raw),
      env.DB.prepare("UPDATE sandbox_transfer_orders SET status='needs_attention' WHERE id=?1 AND status='awaiting_receipt' AND EXISTS (SELECT 1 FROM sandbox_transfer_reviews WHERE order_id=?1 AND exception_kind='late_receipt')")
        .bind(data.id)
    ]);
    if (!changed.meta?.changes) await say(env,who,"وضعیت رسید قبلاً تغییر کرده.",[statusButton(data.id)]);
    else {
      await drop(env,who,raw);
      const owner=privateId(env.ADMIN_TELEGRAM_ID);
      if (owner!==null) {
        try {await say(env,owner,"🧪 یک رسید نمونه به صف بررسی اضافه شد.",[reviewButton(data.id)]);}
        catch { /* Keep the queue available even if Telegram can't notify the admin. */ }
      }
      const current=await getReview(env,data.id);
      await say(env,who,current?.exception_kind==="late_receipt"?
        "⚠️ رسید نمونه دیرهنگام ثبت شد و برای بررسی دستی در صف است؛ تحویل خودکار انجام نمی‌شود.":
        "✅ رسید نمونه ثبت شد و در صف بررسی خصوصی است.",[statusButton(data.id)]);
    }
  } else if (data.kind==="reply") {
    if (!input) {await say(env,who,"پیام باید ۱ تا ۶۰۰ نویسه باشد. دوباره به همان فرم پاسخ بده.");return true;}
    const changed=await env.DB.prepare("UPDATE sandbox_transfer_reviews SET user_reply=?1,replied_at=?2 WHERE order_id=?3 AND user_id=?4 AND (status IN('approved','rejected') OR exception_kind IS NOT NULL) AND reviewed_at IS ?5 AND user_reply IS NULL AND EXISTS(SELECT 1 FROM app_settings WHERE setting_key=?6 AND setting_value=?7)")
      .bind(input,now(),data.id,String(who),data.signature,key(who),raw).run();
    if (changed.meta?.changes) await drop(env,who,raw);
    await say(env,who,changed.meta?.changes?"✅ پیام نمونه برای مدیر ثبت شد.":"این پیام قبلاً ثبت شده یا نتیجهٔ رسید عوض شده.",[statusButton(data.id)]);
  }
  return true;
}
