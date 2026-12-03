import { answerCallbackQuery, sendMessage } from "../integrations/telegram.js";
import { countFa } from "./brand.js";

const USER = /^[1-9][0-9]{0,15}$/;
const PRODUCT = /^[a-zA-Z0-9_-]{1,64}$/;
const CODE = /^NX-[A-F0-9]{20}$/;
const ENABLED = env => env.APP_MODE === "sandbox" && env.SANDBOX_FULL_PACKAGE === "YES";
const owner = (env, who) => USER.test(String(who)) && String(who) === String(env.ADMIN_TELEGRAM_ID || "");
const ownChat = (who, chat) => USER.test(String(who)) && chat?.type === "private" && String(chat.id) === String(who);
const iso = () => new Date().toISOString();
const changed = r => Number(r?.meta?.changes || 0) === 1;
const t = str => String(str ?? "").trim();
const num = s => t(s).replace(/[۰-۹٠-٩]/g, d => String(d.charCodeAt(0) - (d >= "۰" ? 0x06f0 : 0x0660)));
const rows = (...r) => ({ inline_keyboard:r });
const button = (text, callback_data) => ({text,callback_data});
const buyerPrompt = "🎟 کد تخفیف آزمایشی را در پاسخ به همین پیام بفرست.";
const createPrompt = {
  global:"🎟 برای ساخت کد همگانی یک‌بارمصرف، در پاسخ بنویس: شناسه‌محصول مقدار‌تخفیف‌به‌Stars مدت‌اعتبار‌به‌دقیقه",
  user:"🎟 برای ساخت کد اختصاصی، در پاسخ بنویس: شناسه‌عددی‌خریدار شناسه‌محصول مقدار‌تخفیف‌به‌Stars مدت‌اعتبار‌به‌دقیقه"
};
const usage = "فرمت: /couponcreate global PRODUCT_ID STAR_DISCOUNT MINUTES یا /couponcreate user TELEGRAM_ID PRODUCT_ID STAR_DISCOUNT MINUTES";
const invalidQuote = "کد تخفیف انتخاب‌شده برای این خرید قابل استفاده نیست. کد دیگری وارد کن یا با /couponclear آن را بردار.";
// Keep this condition aligned with 0004 reservation trigger.
const validReservation = `(c.reserved_order_id IS NULL OR EXISTS(
  SELECT 1 FROM orders old WHERE old.id=c.reserved_order_id AND old.environment='sandbox' AND
  (old.status IN ('sandbox_stars_failed','sandbox_stars_expired','cancelled') OR
   (old.status='sandbox_stars_pending' AND old.created_at<=strftime('%Y-%m-%dT%H:%M:%fZ','now','-15 minutes')))
))`;
const validExpiry = "c.expires_at > strftime('%Y-%m-%dT%H:%M:%fZ','now')";
const activeUser = (env, who) => env.DB.prepare("SELECT telegram_id FROM users WHERE telegram_id=?1 AND status='active'").bind(String(who)).first();

export function isSandboxCouponConflict(error){
  return String(error?.message ?? error).includes("NEXORA_COUPON_UNAVAILABLE");
}

export async function createSandboxCoupon(env, {adminId, productId, targetUserId=null, discountStars, minutes}){
  if(!ENABLED(env)||!owner(env,adminId)||!PRODUCT.test(productId)||!Number.isSafeInteger(discountStars)||discountStars<1||discountStars>999999||
    !Number.isSafeInteger(minutes)||minutes<1||minutes>43200|| (targetUserId!==null&&(!USER.test(String(targetUserId))||!await activeUser(env,targetUserId)))) return null;
  const code="NX-"+Array.from(crypto.getRandomValues(new Uint8Array(10)),b=>b.toString(16).padStart(2,"0")).join("").toUpperCase();
  const expiresAt = new Date(Date.now()+minutes*60000).toISOString();
  await env.DB.prepare(`INSERT INTO sandbox_coupons(code,product_id,target_telegram_id,discount_stars,expires_at,created_by,created_at)
      VALUES(?1,?2,?3,?4,?5,?6,?7)`)
    .bind(code,productId,targetUserId===null?null:String(targetUserId),discountStars,expiresAt,String(adminId),iso()).run();
  return {code,product_id:productId,target_telegram_id:targetUserId===null?null:String(targetUserId),discount_stars:discountStars,expires_at:expiresAt};
}

export async function selectSandboxCoupon(env,{userId,code}){
  if(!ENABLED(env)||!USER.test(String(userId))||!CODE.test(t(code).toUpperCase()))return null;
  const selected=t(code).toUpperCase();
  // Clear a previous selection only when the buyer explicitly asks; an invalid typo never
  // silently removes their currently valid discount.
  const result=await env.DB.prepare(`INSERT INTO sandbox_coupon_selections(telegram_id,code)
    SELECT ?1,c.code FROM sandbox_coupons c WHERE c.code=?2 AND ${validExpiry}
      AND (c.target_telegram_id IS NULL OR c.target_telegram_id=?1)
      AND EXISTS(SELECT 1 FROM users WHERE telegram_id=?1 AND status='active') AND ${validReservation}
    ON CONFLICT(telegram_id) DO UPDATE SET code=excluded.code`).bind(String(userId),selected).run();
  if(!changed(result))return null;
  return env.DB.prepare("SELECT code,product_id,discount_stars,expires_at FROM sandbox_coupons WHERE code=?1").bind(selected).first();
}

export async function quoteSandboxCoupon(env,{userId,productId,stars}){
  if(!ENABLED(env)||!USER.test(String(userId))||!Number.isSafeInteger(stars)||stars<1||stars>1000000)return {stars,coupon:null};
  const r=await env.DB.prepare(`SELECT c.code,c.product_id,c.discount_stars,
    CASE WHEN ${validExpiry} AND ${validReservation} AND (c.target_telegram_id IS NULL OR c.target_telegram_id=?1) THEN 1 ELSE 0 END valid
    FROM sandbox_coupon_selections s JOIN sandbox_coupons c ON c.code=s.code WHERE s.telegram_id=?1`).bind(String(userId)).first();
  if(!r)return {stars,coupon:null};
  if(r.valid!==1||r.product_id!==productId||!Number.isSafeInteger(r.discount_stars)||r.discount_stars<1||r.discount_stars>=stars)
    return {stars,coupon:null,reason:invalidQuote};
  return {stars:stars-r.discount_stars,coupon:{code:r.code,baseStars:stars,discountStars:r.discount_stars}};
}

function summary(r, privateTarget=true){
  return ["🎟 کد تخفیف فقط برای خرید آزمایشی",r.code,
    "شناسهٔ محصول: "+r.product_id,
    "تخفیف ثابت: "+countFa(r.discount_stars)+" Stars آزمایشی",
    "اعتبار تا: "+r.expires_at+" (UTC)",
    ...(privateTarget?[r.target_telegram_id?"گیرندهٔ خصوصی: "+r.target_telegram_id:"همگانی؛ فقط یک خرید برای اولین استفاده‌کننده"]:[ "فقط برای حساب تلگرام خودت؛ یک‌بارمصرف." ])].join("\n");
}

async function managerCard(env,chat,r){
  const list=[];
  if(r.target_telegram_id&&(!r.outbound_status||r.outbound_status==="none"))
    list.push([button("📨 ارسال خصوصی کد به "+r.target_telegram_id,"cp:send:"+r.code)]);
  list.push([button("‹ کدهای تخفیف","cp:admin")]);
  await sendMessage(env,chat,summary(r),{protect_content:true,reply_markup:{inline_keyboard:list}});
}

export async function showPhase7Coupons(env,chatId,who){
  if(!ENABLED(env)||!owner(env,who)||String(chatId)!==String(who))return false;
  const recent=(await env.DB.prepare(`SELECT code,product_id,target_telegram_id,expires_at,
      reserved_order_id,outbound_status FROM sandbox_coupons ORDER BY created_at DESC,code DESC LIMIT 8`).all()).results||[];
  await sendMessage(env,chatId,"🎟 کد تخفیف نکسورا | آزمایشی\nکد همگانی فقط یک‌بار برای همه قابل استفاده است. کد اختصاصی فقط برای همان کاربر. با ساخت کد، هیچ پیامی ارسال نمی‌شود.",{
    protect_content:true,reply_markup:rows(
      [button("＋ ساخت همگانی","cp:new:global"),button("＋ ساخت اختصاصی","cp:new:user")],
      ...recent.map(r=>[button((r.target_telegram_id?"👤 ":"🌐 ")+r.code,"cp:view:"+r.code)]),
      [button("‹ داشبورد","pkgadm:home")]
    )
  });
  return true;
}

async function privateSend(env,who,chat,code){
  const r=await env.DB.prepare(`SELECT c.code,c.product_id,c.target_telegram_id,c.discount_stars,c.expires_at FROM sandbox_coupons c
    WHERE c.code=?1 AND c.target_telegram_id IS NOT NULL AND c.outbound_status='none' AND ${validExpiry}
    AND ${validReservation} AND EXISTS(SELECT 1 FROM users WHERE telegram_id=c.target_telegram_id AND status='active')`).bind(code).first();
  if(!r||!USER.test(r.target_telegram_id)){
    await sendMessage(env,chat,"کد قابل ارسال نیست یا ارسال آن قبلاً انجام یا ثبت شده است.");return;
  }
  const claimed=await env.DB.prepare(`UPDATE sandbox_coupons SET outbound_status='claimed'
    WHERE code=?1 AND target_telegram_id=?2 AND outbound_status='none' AND expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')
    AND EXISTS(SELECT 1 FROM users WHERE telegram_id=?2 AND status='active')`).bind(r.code,r.target_telegram_id).run();
  if(!changed(claimed)){await sendMessage(env,chat,"درخواست ارسال قبلاً ثبت شده است.");return;}
  let sent=false;
  try{
    await sendMessage(env,r.target_telegram_id,summary(r,false),{protect_content:true,reply_markup:rows([button("وارد کردن کد","cp:enter")])});
    sent=true;
  }catch{}
  // If transport outcome is ambiguous, don't automatically send duplicate messages.
  await env.DB.prepare("UPDATE sandbox_coupons SET outbound_status=?1 WHERE code=?2 AND outbound_status='claimed'").bind(sent?"sent":"unconfirmed",r.code).run();
  await sendMessage(env,chat,sent?"تلگرام ارسال خصوصی کد آزمایشی را پذیرفت.":"ارسال خصوصی کد تأیید نشد و خودکار تکرار نمی‌شود.");
}

export async function handlePhase7CouponCallback(env,q){
  const data=t(q?.data);
  if(!data.startsWith("cp:"))return false;
  if(q?.id)await answerCallbackQuery(env,q.id).catch(()=>{});
  const who=q?.from?.id, chat=q?.message?.chat;
  if(!ENABLED(env)||!ownChat(who,chat)||data.length>64)return true;
  if(data==="cp:enter"){
    await sendMessage(env,chat.id,buyerPrompt,{reply_markup:{force_reply:true,selective:true,input_field_placeholder:"NX-…"}});
    return true;
  }
  if(!owner(env,who))return true;
  if(data==="cp:admin")return showPhase7Coupons(env,chat.id,who);
  const [,action,arg,extra]=data.split(":");
  if(extra!==undefined)return true;
  if(action==="new"&&Object.hasOwn(createPrompt,arg))
    await sendMessage(env,chat.id,createPrompt[arg],{protect_content:true,reply_markup:{force_reply:true,selective:true}});
  if(action==="view"&&CODE.test(arg)){
    const r=await env.DB.prepare("SELECT code,product_id,target_telegram_id,discount_stars,expires_at,outbound_status FROM sandbox_coupons WHERE code=?1").bind(arg).first();
    if(r)await managerCard(env,chat.id,r);
  }
  if(action==="send"&&CODE.test(arg))await privateSend(env,who,chat.id,arg);
  return true;
}

export async function handlePhase7CouponMessage(env,m,{canCouponProduct}={}){
  const text=t(m?.text), who=m?.from?.id, chat=m?.chat;
  const prompt=m?.reply_to_message?.from?.is_bot===true?t(m?.reply_to_message?.text):"";
  const cmd=/^\/(coupon|couponclear|couponcreate)(?:@[A-Za-z0-9_]{1,32})?(?:\s+(.*))?$/u.exec(text);
  const scope=Object.keys(createPrompt).find(k=>createPrompt[k]===prompt);
  if(!cmd&&!scope&&prompt!==buyerPrompt)return false;
  if(!ENABLED(env)||!ownChat(who,chat))return true;
  if(cmd?.[1]==="couponclear"){
    await env.DB.prepare("DELETE FROM sandbox_coupon_selections WHERE telegram_id=?1").bind(String(who)).run();
    await sendMessage(env,chat.id,"کد انتخاب‌شده برداشته شد. فاکتورهایی که قبلاً صادر شده‌اند تغییر نکردند.");
  }else if(cmd?.[1]==="couponcreate"||scope){
    if(!owner(env,who))return true;
    const tokens=(scope?scope+" "+text:t(cmd?.[2])).split(/\s+/);
    const kind=tokens.shift();
    const targetUserId=kind==="user"?num(tokens.shift()):null;
    const [productId,durationStars,durationMinutes]=tokens;
    if(!["global","user"].includes(kind)||tokens.length!==3||!PRODUCT.test(productId)||!/^\d{1,6}$/.test(num(durationStars))||!/^\d{1,5}$/.test(num(durationMinutes))){
      await sendMessage(env,chat.id,usage);return true;
    }
    if(canCouponProduct&&!await canCouponProduct(productId)){await sendMessage(env,chat.id,"شناسهٔ محصول آزمایشی پیدا نشد.");return true;}
    const r=await createSandboxCoupon(env,{adminId:who,productId,targetUserId,discountStars:Number(num(durationStars)),minutes:Number(num(durationMinutes))});
    if(!r)await sendMessage(env,chat.id,"اطلاعات ساخت معتبر نیست. گیرندهٔ اختصاصی باید ربات آزمایشی را قبلاً شروع کرده باشد. سقف اعتبار ۳۰ روز است.");
    else await managerCard(env,chat.id,r);
  }else{
    const code=cmd?t(cmd[2]):text;
    if(!code){await sendMessage(env,chat.id,buyerPrompt,{reply_markup:{force_reply:true,selective:true}});return true;}
    const r=await selectSandboxCoupon(env,{userId:who,code});
    await sendMessage(env,chat.id,r?"کد برای خرید آزمایشی انتخاب شد. محصول: "+r.product_id+" | تخفیف: "+countFa(r.discount_stars)+" Stars آزمایشی. قیمت فاکتور قبل از پرداخت نمایش داده می‌شود.":"این کد معتبر نیست یا برای این حساب در دسترس نیست.",{protect_content:true});
  }
  return true;
}
