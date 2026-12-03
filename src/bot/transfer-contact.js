import { answerCallbackQuery,sendMessage } from "../integrations/telegram.js";
import { mainMenuMarkup } from "./keyboards.js";
const SESSION=15*60_000, COMPLETE=30*24*60*60_000;
const own=(c,id)=>c?.type==="private"&&Number.isSafeInteger(id)&&id>0&&String(c.id)===String(id);
const on=e=>e.APP_MODE==="sandbox"&&e.SANDBOX_FULL_PACKAGE==="YES"&&e.SANDBOX_TRANSFER_CHECKOUT==="YES";
const cancelText="انصراف از ثبت تماس";
const email="📧 فقط در پاسخ به همین پیام یک ایمیل ساختگی مثل test@example.com بفرست. ایمیل واقعی نفرست.";
const state=(e,id,now=Date.now())=>e.DB.prepare("SELECT step FROM sandbox_transfer_registration WHERE telegram_id=?1 AND expires_at>?2").bind(String(id),now).first();
const phone=(e,c)=>sendMessage(e,c,"۱. فقط با دکمهٔ زیر شمارهٔ حساب خودت را بفرست. شماره را تایپ نکن.",{reply_markup:{keyboard:[[{text:"📱 اشتراک شمارهٔ خودم",request_contact:true}],[{text:cancelText}]],resize_keyboard:true,one_time_keyboard:true}});
const mail=(e,c)=>sendMessage(e,c,email,{reply_markup:{force_reply:true,input_field_placeholder:"test@example.com"}});
const forwarded=m=>Boolean(m.forward_origin||m.forward_date||m.is_automatic_forward);
export async function hasTransferContactRegistration(e,id) {
  return on(e)&&Number.isSafeInteger(id)&&id>0&&(await state(e,id))?.step==="complete";
}
export async function sendTransferContactRegistrationPrompt(e,c,id) {
  if(!on(e)||!own({id:c,type:"private"},id))return false;
  await sendMessage(e,c,"🛡 ثبت تماس آزمایشی\nتلگرام فقط با اجازهٔ تو شمارهٔ حساب خودت را در همین چت می‌فرستد و پیام در تاریخچهٔ تلگرام می‌ماند. نکسورا شماره و ایمیل را ذخیره نمی‌کند؛ فقط وضعیت ثبت تماس را تا ۳۰ روز نگه می‌دارد. برای ایمیل فقط نمونهٔ ساختگی وارد کن.",{reply_markup:{inline_keyboard:[[{text:"موافقم و ادامه می‌دهم",callback_data:"xreg:consent"}],[{text:"انصراف",callback_data:"xreg:cancel"}]]}});
  return true;
}
async function clear(e,c,id,all){
  await e.DB.prepare(all?"DELETE FROM sandbox_transfer_registration WHERE telegram_id=?1":"DELETE FROM sandbox_transfer_registration WHERE telegram_id=?1 AND step<>'complete'").bind(String(id)).run();
  return sendMessage(e,c,all?"وضعیت ثبت تماس پاک شد.":"ثبت تماس لغو شد.",{reply_markup:mainMenuMarkup});
}
export async function handleTransferContactCallback(e,q){
  const d=String(q?.data??"");if(!d.startsWith("xreg:"))return false;
  if(q?.id)await answerCallbackQuery(e,q.id).catch(()=>{});
  const c=q.message?.chat,id=q.from?.id;
  if(!on(e)||!own(c,id))return true;
  if(d==="xreg:cancel"){await clear(e,c.id,id,false);return true;}
  if(d!=="xreg:consent")return true;
  const now=Date.now();
  await e.DB.prepare("INSERT INTO sandbox_transfer_registration(telegram_id,step,expires_at,updated_at) VALUES(?1,'phone',?2,?3) ON CONFLICT(telegram_id) DO UPDATE SET step='phone',expires_at=excluded.expires_at,updated_at=excluded.updated_at WHERE sandbox_transfer_registration.expires_at<=excluded.updated_at").bind(String(id),now+SESSION,now).run();
  const current=(await state(e,id,now))?.step;
  if(current==="phone")await phone(e,c.id);
  if(current==="email")await mail(e,c.id);
  if(current==="complete")await sendMessage(e,c.id,"ثبت تماس قبلاً کامل شده. محصول را دوباره از فروشگاه باز کن.",{reply_markup:mainMenuMarkup});
  return true;
}
export async function handleTransferContactMessage(e,m){
  const c=m?.chat,id=m?.from?.id,val=String(m?.text??"").trim();
  const cmd=/^\/transfercontactclear(?:@[A-Za-z0-9_]{1,32})?$/i.test(val);
  const reply=m?.reply_to_message?.from?.is_bot===true&&m.reply_to_message.text===email;
  if(!m?.contact&&!reply&&!cmd&&val!==cancelText)return false;
  if(!on(e)||!own(c,id)||forwarded(m))return true;
  if(cmd||val===cancelText){await clear(e,c.id,id,cmd);return true;}
  const now=Date.now(),current=(await state(e,id,now))?.step;
  if(!current){await sendMessage(e,c.id,"ثبت تماس فعال نیست؛ محصول را دوباره باز کن.",{reply_markup:mainMenuMarkup});return true;}
  if(m.contact&&current==="phone"){
    if(String(m.contact.user_id)!==String(id)||typeof m.contact.phone_number!=="string"||!m.contact.phone_number.trim()){await phone(e,c.id);return true;}
    const r=await e.DB.prepare("UPDATE sandbox_transfer_registration SET step='email',updated_at=?2 WHERE telegram_id=?1 AND step='phone' AND expires_at>?2").bind(String(id),now).run();
    if(r.meta?.changes)await sendMessage(e,c.id,"✅ شمارهٔ خودت دریافت شد و ذخیره نشد.",{reply_markup:{remove_keyboard:true}});
    if(r.meta?.changes||(await state(e,id,now))?.step==="email")await mail(e,c.id);
  }else if(m.contact&&current==="email")await mail(e,c.id);
  if(reply&&current==="email"){
    if(!/^[A-Za-z0-9][A-Za-z0-9._+-]{0,62}@example\.com$/i.test(val)){await mail(e,c.id);return true;}
    const r=await e.DB.prepare("UPDATE sandbox_transfer_registration SET step='complete',expires_at=?3,updated_at=?2 WHERE telegram_id=?1 AND step='email' AND expires_at>?2").bind(String(id),now,now+COMPLETE).run();
    if(r.meta?.changes)await sendMessage(e,c.id,"✅ ثبت تماس آزمایشی کامل شد. هیچ شماره یا ایمیلی ذخیره نشد. محصول را دوباره از فروشگاه باز کن.",{reply_markup:mainMenuMarkup});
  }
  return true;
}
