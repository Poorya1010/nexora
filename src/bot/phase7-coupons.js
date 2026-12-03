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
const buyerPrompt = "🎟 کد NX را بدون هیچ دستور دیگری بفرست.";
const createPrompt = {
  global:"🎟 برای ساخت کد همگانی یک‌بارمصرف، در پاسخ بنویس: شناسه‌محصول مقدار‌تخفیف‌به‌Stars مدت‌اعتبار‌به‌دقیقه",
  user:"🎟 برای ساخت کد اختصاصی، در پاسخ بنویس: شناسه‌عددی‌خریدار شناسه‌محصول مقدار‌تخفیف‌به‌Stars مدت‌اعتبار‌به‌دقیقه"
};
const couponToken = value => num(value).normalize('NFKC').replace(/[\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/gu, "").replace(/[‐‑‒–—−]/gu,"-").trim().toUpperCase();
const pickerSize=6;
const formatValues = value => t(value).split(/[\s|،]+/u).filter(Boolean);
const productLink = id => typeof id==="string" && /^[A-Za-z0-9_-]{1,54}$/u.test(id);
const shortText = value => Array.from(t(value).replace(/[\x00-\x1f\x7f\u202a-\u202e]/gu," ")).slice(0,51).join("");
async function couponProducts(env,chat,kind,page,{listCouponProducts}={}) {
  const products = typeof listCouponProducts==="function" ? await listCouponProducts() : [];
  const usable = Array.isArray(products) ? products.filter(p=>p?.stock_fresh===true && Number.isSafeInteger(p.available_stock) && p.available_stock>0 && productLink(p.service_id)) : [];
  const last = Math.max(0,Math.ceil(usable.length/pickerSize)-1);
  const index = Math.min(page,last);
  const nav = [ ...(index ? [button("‹ قبلی","cp:page:"+kind+":"+(index-1))] : []), ...(index<last ? [button("بعدی ›","cp:page:"+kind+":"+(index+1))] : []) ];
  const list = usable.slice(index*pickerSize,(index+1)*pickerSize).map(p=>[button(shortText(p.name)||p.service_id,"cp:"+(kind==="global"?"g":"u")+":"+p.service_id)]);
  if(nav.length)list.push(nav);
  list.push([button("‹ کدهای تخفیف","cp:admin")]);
  const text = list.length>1 ? "🎟 ساخت کد "+(kind==="global"?"همگانی یک‌بارمصرف":"اختصاصی")+"\nاول محصول را از دکمه‌های زیر انتخاب کن." : "فعلاً محصول موجود و قابل انتخابی نیست. موجودی و قیمت آزمایشی را بررسی کن.";
  return sendMessage(env,chat,text,{protect_content:true,reply_markup:{inline_keyboard:list}});
}
function guidedCoupon(kind,id) {
  return ["🎟 ساخت کد "+(kind==="g"?"همگانی":"اختصاصی"),"محصول: "+id,"",
    kind==="g" ? "فقط دو عدد بفرست: مقدار تخفیف به Stars، سپس مدت اعتبار به دقیقه." : "فقط سه عدد بفرست: شناسهٔ عددی خریدار، مقدار تخفیف به Stars، سپس مدت اعتبار به دقیقه.",
    kind==="g" ? "مثال: ۵ ۶۰ (۵ Stars تخفیف، اعتبار ۶۰ دقیقه)" : "مثال: ۱۲۳۴۵۶۷۸۹ ۵ ۶۰ (گیرندهٔ نمونه، ۵ Stars تخفیف، ۶۰ دقیقه اعتبار)",
    "عددهای نمونه را با مقدارهای خودت عوض کن."].join("\n");
}
function parseGuided(prompt) {
  const match=/^🎟 ساخت کد (همگانی|اختصاصی)\nمحصول: ([A-Za-z0-9_-]{1,54})\n/u.exec(prompt);
  if(!match)return null;
  const kind=match[1]==="همگانی"?"g":"u";
  return guidedCoupon(kind,match[2])===prompt ? {kind,productId:match[2]} : null;
}
async function redeemSandboxCoupon(env,chat,who,code) {
  const r=await selectSandboxCoupon(env,{userId:who,code});
  if(!r)return sendMessage(env,chat,"این کد معتبر نیست، منقضی شده یا برای این حساب در دسترس نیست.",{protect_content:true});
  const actions=productLink(r.product_id) ? {reply_markup:rows([button("🛒 ادامه خرید با تخفیف","buy:"+r.product_id)],[button("📦 مشاهدهٔ محصول","product:"+r.product_id)],[button("🎟 کد دیگر","cp:enter")])} : {};
  return sendMessage(env,chat,"✅ کد انتخاب شد؛ هنوز مصرف نشده.\nتخفیف: "+countFa(r.discount_stars)+" Stars آزمایشی. برای اعمال آن روی فاکتور، «ادامه خرید با تخفیف» را بزن.",{protect_content:true,...actions});
}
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
  if(!ENABLED(env)||!USER.test(String(userId))||!CODE.test(couponToken(code)))return null;
  const selected=couponToken(code);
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
  const list=[[{text:"📋 کپی کد",copy_text:{text:r.code}}]];
  if(r.target_telegram_id&&(!r.outbound_status||r.outbound_status==="none"))
    list.push([button("📨 ارسال خصوصی کد به "+r.target_telegram_id,"cp:send:"+r.code)]);
  list.push([button("‹ کدهای تخفیف","cp:admin")]);
  await sendMessage(env,chat,summary(r),{protect_content:Boolean(r.target_telegram_id),reply_markup:{inline_keyboard:list}});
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
    await sendMessage(env,r.target_telegram_id,summary(r,false),{protect_content:true,reply_markup:rows([button("✅ اعمال همین کد","cp:apply:"+r.code)])});
    sent=true;
  }catch{}
  // If transport outcome is ambiguous, don't automatically send duplicate messages.
  await env.DB.prepare("UPDATE sandbox_coupons SET outbound_status=?1 WHERE code=?2 AND outbound_status='claimed'").bind(sent?"sent":"unconfirmed",r.code).run();
  await sendMessage(env,chat,sent?"تلگرام ارسال خصوصی کد آزمایشی را پذیرفت.":"ارسال خصوصی کد تأیید نشد و خودکار تکرار نمی‌شود.");
}

export async function handlePhase7CouponCallback(env,q,deps={}){
  const data=t(q?.data);
  if(!data.startsWith("cp:"))return false;
  if(q?.id)await answerCallbackQuery(env,q.id).catch(()=>{});
  const who=q?.from?.id, chat=q?.message?.chat;
  if(!ENABLED(env)||!ownChat(who,chat)||data.length>64)return true;
  if(data==="cp:enter"){
    await sendMessage(env,chat.id,buyerPrompt,{reply_markup:{force_reply:true,selective:true,input_field_placeholder:"NX-…"}});
    return true;
  }
  const apply=/^cp:apply:(NX-[A-F0-9]{20})$/u.exec(data);
  if(apply){await redeemSandboxCoupon(env,chat.id,who,apply[1]);return true;}
  if(!owner(env,who))return true;
  if(data==="cp:admin")return showPhase7Coupons(env,chat.id,who);
  const page=/^cp:page:(global|user):([0-9]{1,5})$/u.exec(data);
  if(page){await couponProducts(env,chat.id,page[1],Number(page[2]),deps);return true;}
  const [,action,arg,extra]=data.split(":");
  if(extra!==undefined)return true;
  if(action==="new"&&Object.hasOwn(createPrompt,arg)){
    await couponProducts(env,chat.id,arg,0,deps);
    return true;
  }
  if((action==="g"||action==="u")&&productLink(arg)){
    const price=typeof deps.canCouponProduct==="function" ? await deps.canCouponProduct(arg) : false;
    if(!price||(Number.isSafeInteger(price)&&price<2)){
      await sendMessage(env,chat.id,"محصول پیدا نشد یا مبلغ فعلی برای تخفیف معتبر نیست.",{reply_markup:rows([button("‹ انتخاب محصول","cp:new:"+(action==="g"?"global":"user"))])});
      return true;
    }
    await sendMessage(env,chat.id,guidedCoupon(action,arg),{protect_content:true,reply_markup:{force_reply:true,selective:true,input_field_placeholder:action==="g"?"۵ ۶۰":"۱۲۳۴۵۶۷۸۹ ۵ ۶۰"}});
  }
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
  const cmd=/^\/(coupon|couponclear|couponcreate)(?:@[A-Za-z0-9_]{1,32})?(?:\s+(.*))?$/us.exec(text);
  const guided=parseGuided(prompt);
  const legacy=Object.keys(createPrompt).find(k=>createPrompt[k]===prompt);
  const isBare=CODE.test(couponToken(text));
  if(!cmd&&!guided&&!legacy&&!isBare&&prompt!==buyerPrompt)return false;
  if(!ENABLED(env)||!ownChat(who,chat))return true;
  if(cmd?.[1]==="couponclear"){
    await env.DB.prepare("DELETE FROM sandbox_coupon_selections WHERE telegram_id=?1").bind(String(who)).run();
    await sendMessage(env,chat.id,"کد انتخاب‌شده برداشته شد. فاکتورهایی که قبلاً صادر شده‌اند تغییر نکردند.");
    return true;
  }
  if(cmd?.[1]==="couponcreate"||guided||legacy){
    if(!owner(env,who))return true;
    const tokens=formatValues(guided||legacy?text:cmd?.[2]);
    const kind=guided?(guided.kind==="g"?"global":"user"):(legacy||tokens.shift());
    const targetUserId=kind==="user"?num(tokens.shift()):null;
    const productId=guided?.productId||tokens.shift();
    const [discountRaw,minutesRaw]=tokens;
    const discountStars=Number(num(discountRaw)), minutes=Number(num(minutesRaw));
    if(!["global","user"].includes(kind)||tokens.length!==2||!productLink(productId)||!/^\d{1,6}$/u.test(num(discountRaw))||!/^\d{1,5}$/u.test(num(minutesRaw))){
      if(guided)await sendMessage(env,chat.id,guidedCoupon(guided.kind,guided.productId),{protect_content:true,reply_markup:{force_reply:true,selective:true}});
      else await sendMessage(env,chat.id,"🎟 برای ساخت، «ساخت همگانی» یا «ساخت اختصاصی» را بزن و محصول واقعی را انتخاب کن.",{reply_markup:rows([button("ساخت همگانی","cp:new:global"),button("ساخت اختصاصی","cp:new:user")])});
      return true;
    }
    const price=typeof canCouponProduct==="function"?await canCouponProduct(productId):true;
    if(!price){await sendMessage(env,chat.id,"محصول موجود با قیمت آزمایشی معتبر پیدا نشد.",{reply_markup:rows([button("‹ انتخاب محصول","cp:new:"+kind)])});return true;}
    if(Number.isSafeInteger(price)&&discountStars>=price){
      const message="تخفیف باید کمتر از "+countFa(price)+" Stars باشد تا فاکتور حداقل ۱ Star بماند.";
      if(guided)await sendMessage(env,chat.id,message,{reply_markup:rows([button("تلاش دوباره","cp:"+guided.kind+":"+productId)])});
      else await sendMessage(env,chat.id,message,{reply_markup:rows([button("‹ انتخاب محصول","cp:new:"+kind)])});
      return true;
    }
    const r=await createSandboxCoupon(env,{adminId:who,productId,targetUserId,discountStars,minutes});
    if(!r)await sendMessage(env,chat.id,"تخفیف حداقل ۱ Star و اعتبار ۱ دقیقه تا ۳۰ روز است. گیرندهٔ اختصاصی باید ربات را قبلاً شروع کرده باشد.",{reply_markup:rows([button("تلاش دوباره",guided?"cp:"+guided.kind+":"+productId:"cp:new:"+kind)])});
    else await managerCard(env,chat.id,r);
    return true;
  }
  const code=cmd?t(cmd[2]):text;
  if(!code){await sendMessage(env,chat.id,buyerPrompt,{reply_markup:{force_reply:true,selective:true,input_field_placeholder:"NX-…"}});return true;}
  await redeemSandboxCoupon(env,chat.id,who,code);
  return true;
}
