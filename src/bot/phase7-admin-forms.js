import { fullSandbox } from "./package-admin.js";
import { sendMessage } from "../integrations/telegram.js";

const prefix = "✍️ فرم آزمایشی نکسورا";
const ttl = 15 * 60 * 1000;
const productId = /^[a-z\d_-]{1,48}$/i;
const orderId = /^(?:stars_|sandbox_|manual_)[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i;
const manualId = id => id.startsWith("manual_") && orderId.test(id);
const sandbox = (env, chat, user) => fullSandbox(env) && chat?.type === "private" &&
  Number.isSafeInteger(user?.id) && user.id > 0 && chat.id === user.id && String(user.id) === String(env.ADMIN_TELEGRAM_ID || "");
const key = (who) => "sandbox_phase7_form:" + who;
const clean = s => String(s ?? "").replace(/[\u0000-\u0008\u000b-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, "").trim();
const digits = s => s.replace(/[۰-۹٠-٩]/g, c => String((c.charCodeAt(0) & 15)));
const integer = (s,max,min=1) => /^\d{1,15}$/.test(digits(s)) &&
  Number(digits(s)) >= min && Number(digits(s)) <= max ? String(Number(digits(s))) : null;
const text = (s,max) => s && !s.includes("|") && !s.startsWith("/") && s.length <= max ? s : null;
const fields = {
  name: ["نام", 100], category: ["دسته‌بندی", 80], short: ["توضیح کوتاه", 240], description: ["توضیحات", 1000],
  specifications: ["مشخصات", 600], duration: ["مدت", 80], delivery: ["نوع تحویل", 100],
  howto: ["راهنمای استفاده", 1000], warranty: ["گارانتی", 600], terms: ["شرایط", 600],
  price: ["قیمت Stars آزمایشی", 0], stock: ["موجودی", 0], featured: ["ویژه‌سازی (روشن یا خاموش)", 0],
  featured_text: ["متن ویژه", 120], sort_order: ["ترتیب (صفر یا بیشتر)", 0]
};
const titles = {
  product: ["نام محصول", "قیمت نمونه به Stars (عدد صحیح)", "موجودی (صفر یا بیشتر)", "توضیح کوتاه محصول"],
  order: ["شناسهٔ عددی کاربر آزمایشی", "عنوان نمونهٔ سفارش", "مبلغ نمونه به Stars (عدد صحیح)"],
  code: ["کد کامل سفارش آزمایشی"],
  date: ["تاریخ میلادی سفارش به شکل YYYY-MM-DD"]
};
const b = (label, callback_data) => ({ text: label, callback_data });
const home = [b("‹ فرم‌های مدیریت", "p7f:home")];
const back = [b("‹ داشبورد", "pkgadm:home")];
const send = (env,who,message,rows=[],more={}) => sendMessage(env,who,message,{
  protect_content:true, link_preview_options:{is_disabled:true},
  ...(rows.length ? {reply_markup:{inline_keyboard:rows}} : {}), ...more
});
function dateNumber(value) {
  const d = digits(value);
  if (!/^20\d{2}-\d{2}-\d{2}$/.test(d)) return null;
  const stamp = Date.parse(d + "T00:00:00Z");
  return Number.isFinite(stamp) && new Date(stamp).toISOString().slice(0,10) === d ? stamp : null;
}
async function state(env,who) {
  const row = await env.DB.prepare("SELECT setting_value FROM app_settings WHERE setting_key=?1").bind(key(who)).first();
  if (!row) return null;
  try {return {raw:row.setting_value, data:JSON.parse(row.setting_value)};} catch {return null;}
}
async function remove(env,who,raw) {
  const result = await env.DB.prepare("DELETE FROM app_settings WHERE setting_key=?1 AND setting_value=?2").bind(key(who),raw).run();
  return Number(result.meta?.changes || 0) > 0;
}
async function replace(env,who,data,previous) {
  const encoded = JSON.stringify(data);
  const ts = new Date().toISOString();
  if (previous !== undefined) {
    const result = await env.DB.prepare("UPDATE app_settings SET setting_value=?1,updated_at=?2 WHERE setting_key=?3 AND setting_value=?4")
      .bind(encoded,ts,key(who),previous).run();
    return Number(result.meta?.changes || 0) > 0;
  }
  await env.DB.prepare("INSERT INTO app_settings(setting_key,setting_value,updated_by,updated_at) VALUES(?1,?2,?3,?4) ON CONFLICT(setting_key) DO UPDATE SET setting_value=excluded.setting_value,updated_by=excluded.updated_by,updated_at=excluded.updated_at")
    .bind(key(who),encoded,String(who),ts).run();
  return true;
}
const current = entry => !!entry && Number.isSafeInteger(entry.data?.until) && entry.data.until > Date.now();
function reset(data) { return {...data, token:crypto.randomUUID().slice(0,12), until:Date.now()+ttl}; }

async function prompt(env,who,model,previous,warning="") {
  const question = model.kind === "edit" ? fields[model.field]?.[0] : titles[model.kind]?.[model.values.length];
  if (!question) return;
  const p = await send(env,who,[prefix, warning, question, "به همین پیام Reply کن؛ لغو: /cancelform", "فقط دادهٔ آزمایشی وارد کن."].filter(Boolean).join("\n"),[],
    {reply_markup:{force_reply:true}});
  if (!Number.isSafeInteger(p?.message_id) || p.message_id <= 0) return;
  const view = reset({...model, message:p.message_id, stage:"input"});
  if (previous === undefined) {
    // Don't let a delayed Telegram response overwrite a newer active prompt.
    const original = await state(env,who);
    if (original && original.data.message >= p.message_id) return;
    if (original) await replace(env,who,view,original.raw);
    else await env.DB.prepare("INSERT OR IGNORE INTO app_settings(setting_key,setting_value,updated_by) VALUES(?1,?2,?3)")
      .bind(key(who),JSON.stringify(view),String(who)).run();
  } else await replace(env,who,view,previous);
}

async function makePreview(env,who,model,summary,previous) {
  const p = reset({...model,stage:"confirm"});
  if (!(await replace(env,who,p,previous))) return;
  return send(env,who,"پیش‌نمایش (آزمایشی)\n\n"+summary + "\n\nتا وقتی تأیید نکنی، تغییری ثبت نمی‌شود.",[
    [b("✅ تأیید و ثبت", "p7f:apply:" + p.token),b("انصراف","p7f:cancel:"+p.token)],
    home
  ]);
}

function getProduct(env,row) {
  return env.DB.prepare("SELECT service_id,COALESCE(display_name,name) AS name,source FROM products WHERE rowid=?1 AND environment='sandbox'")
    .bind(Number(row)).first();
}
function getOrder(env,id) {
  return env.DB.prepare("SELECT id,telegram_id,status,created_at FROM orders WHERE id=?1 AND environment='sandbox'").bind(id).first();
}
async function showOrder(env,who,id) {
  const order = await getOrder(env,id);
  if (!order) return send(env,who,"سفارش آزمایشی با این کد پیدا نشد.",[home]);
  const ticket = await env.DB.prepare("SELECT id FROM tickets WHERE telegram_id=?1 AND environment='sandbox' ORDER BY updated_at DESC,id DESC LIMIT 1")
    .bind(order.telegram_id).first();
  const links = [[b("جزئیات سفارش","dos:order:"+order.id)]];
  if (order.status === "manual_pending" && manualId(order.id)) links.push([b("تحویل کد آزمایشی","p7f:deliver:"+order.id)]);
  if (ticket && /^[a-f\d-]{36}$/i.test(ticket.id)) links.push([b("آخرین تیکت این کاربر","at:view:"+ticket.id)]);
  return send(env,who,"🧾 سفارش آزمایشی\n"+order.id+"\nتاریخ: "+String(order.created_at).slice(0,10),[...links,home]);
}
async function showDay(env,who,date,page) {
  const time = dateNumber(date);
  if (time === null) return;
  const start = new Date(time).toISOString();
  const stop = new Date(time+86400000).toISOString();
  const size=8;
  const {results=[]} = await env.DB.prepare("SELECT id FROM orders WHERE environment='sandbox' AND created_at>=?1 AND created_at<?2 ORDER BY created_at DESC,id DESC LIMIT ?3 OFFSET ?4")
    .bind(start,stop,size+1,page*size).all();
  const rows = results.slice(0,size).filter(x=>orderId.test(x.id)).map(x=>[b("سفارش "+x.id.slice(-8),"p7f:result:"+x.id)]);
  const nav = [];
  if(page>0) nav.push(b("‹ قبلی","p7f:day:"+date+":"+(page-1)));
  if(results.length>size && page<99) nav.push(b("بعدی ›","p7f:day:"+date+":"+(page+1)));
  if(nav.length) rows.push(nav);
  return send(env,who,"🗓️ سفارش‌های آزمایشی روز "+date+" (UTC)"+(results.length?"":"\nموردی پیدا نشد."),[...rows,home]);
}

async function commit(env,who,entry,actions) {
  const data = entry.data;
  if (!await remove(env,who,entry.raw)) return;
  const fn = {product:"addProduct", edit:"editProduct", order:"manualOrder", deliver:"deliverOrder"}[data.kind];
  if (!fn || typeof actions?.[fn] !== "function") return send(env,who,"این عملیات در دسترس نیست؛ تغییری ثبت نشد.",[home]);
  const v=data.values;
  let cmd;
  if(data.kind==="product") cmd="/addproduct "+data.id+"|"+v[0]+"|"+v[1]+"|XTR|"+v[2]+"|"+v[3];
  else if(data.kind==="order") cmd="/manualorder "+v[0]+"|"+v[1]+"|"+v[2]+"|XTR";
  else if(data.kind==="edit") {
    const fresh=await getProduct(env,data.row);
    if(!fresh || fresh.service_id!==data.id || (data.field==="stock" && fresh.source!=="manual")) return send(env,who,"محصول تغییر کرده یا در محیط آزمایش پیدا نشد.",[home]);
    cmd="/editproduct "+data.id+"|"+data.field+"|"+v[0];
  } else {
    const order=await getOrder(env,data.id);
    if(!order || !manualId(order.id) || order.status!=="manual_pending") return send(env,who,"سفارش دستی در انتظار تحویل پیدا نشد.",[home]);
    cmd="/deliverorder "+order.id+"|TEST";
  }
  try {await actions[fn](env,who,String(who),cmd);}
  catch {await send(env,who,"نتیجهٔ ثبت قطعی نیست. قبل از تکرار، وضعیت را در پنل بررسی کن.",[home]);}
}

export async function phase7AdminFormsCallback(env,query,actions={}) {
  const raw=query?.data;
  if(typeof raw!=="string" || !raw.startsWith("p7f:")) return false;
  if(!sandbox(env,query.message?.chat,query.from)) return true;
  const who=query.from.id;
  const [,option,arg,extra,tail]=raw.split(":");
  if(tail!==undefined) return true;
  if(option==="home" && !arg) await send(env,who,"🛠️ فرم‌های مدیریت نکسورا (آزمایشی)",[
    [b("➕ ساخت محصول","p7f:newproduct"),b("✏️ ویرایش از فهرست","pkgadm:products")],
    [b("🧾 ثبت سفارش دستی","p7f:neworder"),b("🔎 جست‌وجو با کد","p7f:code")],
    [b("🗓️ جست‌وجو با تاریخ","p7f:date")],
    back
  ]);
  if(!arg && ["newproduct","neworder","date","code"].includes(option))
    await prompt(env,who,{kind:{newproduct:"product",neworder:"order",date:"date",code:"code"}[option], values:[]});
  if(["edit","field"].includes(option) && /^\d{1,15}$/.test(arg || "")) {
    const item=await getProduct(env,arg);
    if(!item || !productId.test(item.service_id)) {await send(env,who,"محصول آزمایشی پیدا نشد.",[home]);return true;}
    const fieldKeys=Object.keys(fields).filter(f=>!["stock","price"].includes(f) || item.source==="manual");
    if(option==="edit" && extra===undefined) {
      const row=[];
      while(fieldKeys.length) row.push(fieldKeys.splice(0,2).map(f=>b(fields[f][0],"p7f:field:"+arg+":"+f)));
      await send(env,who,"ویرایش "+clean(item.name).slice(0,90)+"\nفیلد موردنظر رو انتخاب کن.",[...row,home]);
    }
    if(option==="field" && fieldKeys.includes(extra))
      await prompt(env,who,{kind:"edit",id:item.service_id,row:arg,field:extra,values:[]});
  }
  if(option==="deliver" && orderId.test(arg) && manualId(arg) && extra===undefined) {
    const order=await getOrder(env,arg);
    if(order?.status==="manual_pending")
      await makePreview(env,who,{kind:"deliver",id:arg,values:[]},"برای سفارش "+arg+" فقط کد ساختگی در رسید خصوصی ثبت می‌شود. هیچ پیامی به مشتری نمی‌رود.");
    else await send(env,who,"سفارش دستی در انتظار تحویل پیدا نشد.",[home]);
  }
  if(option==="result" && orderId.test(arg) && extra===undefined) await showOrder(env,who,arg);
  if(option==="day" && /^\d{1,2}$/.test(extra || "") && dateNumber(arg)!==null) await showDay(env,who,arg,Number(extra));
  if(["cancel","apply"].includes(option) && /^[a-f0-9-]{12}$/.test(arg||"") && extra===undefined) {
    const entry=await state(env,who);
    if(!current(entry) || entry.data?.token!==arg || entry.data?.stage!=="confirm")
      await send(env,who,"این تأیید منقضی شده یا قبلاً پردازش شده است.",[home]);
    else if(option==="cancel"){
      if(await remove(env,who,entry.raw)) await send(env,who,"فرم لغو شد؛ تغییری ثبت نشد.",[home]);
    } else await commit(env,who,entry,actions);
  }
  return true;
}

function formValue(input, model) {
  const {kind,values,field}=model;
  const i=values.length;
  if(kind==="product") return [v=>text(v,100),v=>integer(v,1_000_000),v=>integer(v,1_000_000,0),v=>text(v,240)][i]?.(input);
  if(kind==="order") return [v=>integer(v,9_007_199_254_740_991),v=>text(v,140),v=>integer(v,999_999)][i]?.(input);
  if(kind==="code") return orderId.test(input) ? input.toLowerCase() : null;
  if(kind==="date") return dateNumber(input)!==null ? digits(input) : null;
  if(kind==="edit" && Object.hasOwn(fields,field)){
    if(field==="featured") return {"روشن":"on","خاموش":"off","on":"on","off":"off"}[input] ?? null;
    if(field==="price") return integer(input,1_000_000);
    if(["stock","sort_order"].includes(field)) return integer(input,1_000_000,0);
    return text(input,fields[field][1]);
  }
  return null;
}

export async function phase7AdminFormsMessage(env,message) {
  if(!sandbox(env,message?.chat,message?.from)) return false;
  const who=message.from.id;
  const input=clean(message.text);
  if(input==="/cancelform"){
    const entry=await state(env,who);
    const cancelled=entry&&await remove(env,who,entry.raw);
    await send(env,who,cancelled?"فرم لغو شد؛ تغییری ثبت نشد.":"فرم فعالی برای لغو نیست.",[home]);
    return true;
  }
  if(input.startsWith("/")) return false;
  const target=message.reply_to_message;
  if(!target?.from?.is_bot || !String(target.text||"").startsWith(prefix+"\n")) return false;
  const entry=await state(env,who);
  if(!current(entry)||entry.data?.message!==target.message_id||entry.data?.stage!=="input"){
    await send(env,who,"این مرحله منقضی یا جایگزین شده؛ از منوی فرم مرحلهٔ تازه باز کن.",[home]);
    return true;
  }
  const model=entry.data;
  const parsed=!message.forward_origin&&!message.via_bot?formValue(input,model):null;
  if(!parsed){
    await prompt(env,who,model,entry.raw,"مقدار نامعتبره؛ قالب خواسته‌شده را امتحان کن.");
    return true;
  }
  model.values.push(parsed);
  if(model.kind==="code"||model.kind==="date"){
    if(await remove(env,who,entry.raw)){
      if(model.kind==="code") await showOrder(env,who,parsed);
      else await showDay(env,who,parsed,0);
    }
    return true;
  }
  if(titles[model.kind]?.length>model.values.length){
    await prompt(env,who,model,entry.raw);
    return true;
  }
  const v=model.values;
  if(model.kind==="product") {
    model.id="FORM_"+crypto.randomUUID().slice(0,18);
    await makePreview(env,who,model,"محصول: "+v[0]+"\nقیمت آزمایشی: "+v[1]+" ⭐\nموجودی: "+v[2]+"\nتوضیح: "+v[3],entry.raw);
  } else if(model.kind==="order"){
    const user=await env.DB.prepare("SELECT telegram_id FROM users WHERE telegram_id=?1 AND status='active'").bind(v[0]).first();
    if(!user){
      await prompt(env,who,{...model,values:[]},entry.raw,"کاربر باید قبلاً ربات آزمایشی را شروع کرده باشد.");
    } else await makePreview(env,who,model,"سفارش: "+v[1]+"\nمشتری آزمایشی: "+v[0]+"\nمبلغ نمونه: "+v[2]+" ⭐\nهیچ پیامی به مشتری نمی‌رود.",entry.raw);
  } else if(model.kind==="edit"){
    await makePreview(env,who,model,"محصول: "+model.id+"\n"+fields[model.field][0]+": "+v[0],entry.raw);
  }
  return true;
}
