import { phase7Sandbox } from "./phase7-stockout.js";
import { sandboxTransferEnabled } from "./transfer-checkout.js";
import { sendMessage,answerCallbackQuery } from "../integrations/telegram.js";
import { plainText } from "./catalog-view.js";
import { countFa } from "./brand.js";
import { readDeliveryEvidence,syntheticDeliveryCodes } from "./order-delivery-evidence.js";

const ORDER=/^(stars|sandbox|manual)_[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const TRANSFER_ORDER=/^transfer_[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const USER=/^[1-9]\d{0,15}$/, size=6;
const digits=v=>String(v??"").replace(/[۰-۹٠-٩]/gu,c=>String(c.charCodeAt(0)-(c>="۰"?0x6f0:0x660)));
const isOwner=(env,u,chat)=>env.APP_MODE==="sandbox"&&env.SANDBOX_FULL_PACKAGE==="YES"&&USER.test(String(u))&&
  String(u)===String(env.ADMIN_TELEGRAM_ID||"")&&chat?.type==="private"&&String(chat.id)===String(u);
const b=(text,callback_data)=>({text,callback_data});
const home=b("‹ داشبورد","pkgadm:home"), users=b("‹ کاربران","dos:users:0"), orders=b("‹ سفارش‌ها","dos:orders:all:0");
const label={active:"فعال",blocked:"مسدود",disabled:"غیرفعال",delivered:"تحویل ثبت شده",manual_pending:"منتظر تحویل دستی",
  sandbox_stars_pending:"منتظر پرداخت",sandbox_awaiting_test_payment:"منتظر پرداخت",sandbox_stars_paid:"پرداخت آزمایشی ثبت شده",
  sandbox_stars_failed:"پرداخت ناموفق",sandbox_payment_failed:"پرداخت ناموفق",sandbox_stars_expired:"فاکتور منقضی",
  sandbox_stars_refunded:"بازپرداخت آزمایشی ثبت شده",sandbox_stars_stockout_credited:"ناموجود پس از پرداخت؛ اعتبار نمونه برگشت",failed:"ناموفق",cancelled:"لغوشده",awaiting_payment:"منتظر پرداخت"};
const labelFor=k=>Object.hasOwn(label,k)?label[k]:"نامشخص";
const parse=s=>{try{return JSON.parse(s)||{};}catch{return {};}};
const name=u=>plainText([u.first_name,u.last_name].filter(Boolean).join(" "),55)||plainText(u.username,45)||"نام ثبت نشده";
const product=o=>plainText(parse(o.price_snapshot_json).product_name||parse(o.price_snapshot_json).title||o.service_id,88)||"محصول نامشخص";
const unit=c=>c==="XTR"?"Stars آزمایشی":c==="TEST"?"واحد آزمایشی":/^[A-Z]{2,8}$/.test(String(c))?c:"واحد نامشخص";
const price=o=> Number.isSafeInteger(o.sale_price_minor)?countFa(o.sale_price_minor)+" "+unit(o.currency):
  /^\d{1,16}(?:\.\d{1,8})?$/.test(String(parse(o.price_snapshot_json).amount_text??""))?parse(o.price_snapshot_json).amount_text+" "+unit(o.currency):"ثبت نشده";
const tehran=new Intl.DateTimeFormat("fa-IR",{timeZone:"Asia/Tehran",dateStyle:"short",timeStyle:"medium"});
function time(v) {
  if(typeof v!=="string"||!/^\d{4}-\d\d-\d\d[ T]\d\d:\d\d:\d\d(?:\.\d{1,3})?Z?$/.test(v))return "ثبت نشده";
  const d=new Date(v.replace(" ","T").replace(/Z?$/,"Z"));
  return Number.isFinite(d.getTime())?tehran.format(d)+" تهران | "+d.toISOString()+" UTC":"ثبت نشده";
}
const send=(env,id,text,rows)=>sendMessage(env,id,text,{protect_content:true,reply_markup:{inline_keyboard:rows}});
const list=r=>r?.results??[];
const pageNav=(page,rows,fn)=>{
  const row=[];
  if(page>0)row.push(b("‹ قبلی",fn(page-1)));
  if(rows.length>size&&page<9999)row.push(b("بعدی ›",fn(page+1)));
  return row.length?[row]:[];
};
const qkey=u=>"sandbox.dossier.search:"+u;
const prompt="🔎 جست‌وجوی کاربر\nبه همین پیام Reply بزن و نام، نام‌کاربری یا شناسهٔ عددی را بفرست.";
async function showUsers(e,c,u,page=0) {
  const saved=await e.DB.prepare("SELECT setting_value FROM app_settings WHERE setting_key=?1").bind(qkey(u)).first();
  const term=plainText(saved?.setting_value,48);
  const rows=list(await e.DB.prepare(`SELECT telegram_id, username, first_name,last_name,status FROM users
    WHERE ?1='' OR instr(telegram_id,?1)>0 OR instr(lower(COALESCE(username,'')),lower(?1))>0
    OR instr(COALESCE(first_name,'')||' '||COALESCE(last_name,''),?1)>0
    ORDER BY created_at DESC,telegram_id DESC LIMIT ?2 OFFSET ?3`).bind(term,size+1,page*size).all());
  const shown=rows.slice(0,size).filter(x=>USER.test(x.telegram_id));
  await send(e,c,["👥 کاربران | صفحهٔ "+countFa(page+1),...(term?["جست‌وجو: "+term]:[]),
    ...(shown.length?["روی نام کاربر بزن تا پرونده باز بشه."]:["کاربری پیدا نشد."])].join("\n"),[
    ...shown.map(x=>[b("👤 "+name(x)+" · "+x.telegram_id,"dos:user:"+x.telegram_id)]),
    ...pageNav(page,rows,p=>"dos:users:"+p),[b("🔎 جست‌وجو","dos:find"),...(term?[b("پاک‌کردن فیلتر","dos:clear")]:[])],[home]
  ]);
}
async function transferSummary(env, userId) {
  // Transfer checkout has its own sandbox-only tables. Never read them while
  // the feature is off or trust a review owned by a different Telegram user.
  if (!sandboxTransferEnabled(env)) return null;
  return env.DB.prepare(`SELECT COUNT(*) AS order_count,
    (SELECT o.id FROM sandbox_transfer_orders o
      JOIN sandbox_transfer_reviews r ON r.order_id=o.id AND r.user_id=o.telegram_id
      WHERE o.telegram_id=?1 ORDER BY o.created_at DESC,o.id DESC LIMIT 1) AS latest_review
    FROM sandbox_transfer_orders WHERE telegram_id=?1`).bind(userId).first();
}
async function showUser(e,c,id) {
  if(!USER.test(id))return;
  const u=await e.DB.prepare(`SELECT u.*,
    (SELECT COUNT(*) FROM orders o WHERE o.telegram_id=u.telegram_id AND o.environment='sandbox') orders_n,
    (SELECT COUNT(*) FROM orders o WHERE o.telegram_id=u.telegram_id AND o.environment='sandbox' AND o.status='delivered') delivered_n,
    (SELECT COUNT(*) FROM tickets t WHERE t.telegram_id=u.telegram_id AND t.environment='sandbox') tickets_n
    FROM users u WHERE u.telegram_id=?1`).bind(id).first();
  if(!u)return send(e,c,"پروندهٔ کاربر پیدا نشد.",[[users]]);
  const lastTicket = phase7Sandbox(e) ? await e.DB.prepare("SELECT id FROM tickets WHERE telegram_id=?1 AND environment='sandbox' ORDER BY updated_at DESC LIMIT 1").bind(id).first() : null;
  const more = phase7Sandbox(e) ? [[b("💰 اعتبار کاربر","w7:user:"+id),...(lastTicket&&/^[a-f0-9-]{36}$/.test(lastTicket.id)?[b("🎫 آخرین تیکت","at:view:"+lastTicket.id)]:[])]] : [];
  const transfer = await transferSummary(e,id);
  const review = TRANSFER_ORDER.test(transfer?.latest_review ?? "")
    ? [[b("🧪 بررسی آخرین فاکتور تومانی","trx:review:"+transfer.latest_review)]] : [];
  await send(e,c,["👤 پروندهٔ کاربر آزمایشی","نام: "+name(u),"شناسهٔ تلگرام: "+id,"نام کاربری: "+(/^[a-zA-Z0-9_]{1,32}$/.test(u.username||"")?"@"+u.username:"ثبت نشده"),
    "وضعیت: "+labelFor(u.status),"ثبت کاربر: "+time(u.created_at),"آخرین تغییر پرونده: "+time(u.updated_at),
    (transfer?"سایر سفارش‌های آزمایشی: ":"سفارش: ")+countFa(u.orders_n)+" | تحویل ثبت‌شده: "+countFa(u.delivered_n)+" | تیکت: "+countFa(u.tickets_n),
    ...(transfer?["فاکتور تومانی آزمایشی: "+countFa(transfer.order_count)]:[])].join("\n"),
    [[b(transfer?"🧾 سایر سفارش‌های این کاربر":"🧾 سفارش‌های این کاربر","dos:userorders:"+id+":0")],...review,...more,[users,home]]);

}
const filters={
  all:["همه","1"],wait:["در انتظار","status IN ('sandbox_stars_pending','sandbox_awaiting_test_payment','awaiting_payment','awaiting_review','pending','manual_pending')"],
  done:["تحویل‌شده","status='delivered'"],fail:["ناموفق / منقضی","status IN ('failed','sandbox_stars_failed','sandbox_stars_expired','sandbox_payment_failed','cancelled')"],
  refund:["بازپرداخت","status='sandbox_stars_refunded'"],
  nosend:["ارسال ناموفق",`status='delivered' AND EXISTS (SELECT 1 FROM app_settings ev WHERE ev.setting_key='sandbox.delivery.v1:'||orders.id
    AND json_extract(CASE WHEN json_valid(ev.setting_value) THEN ev.setting_value ELSE '{}' END,'$.status')='failed')`],
  noack:["دریافت تأیید نشده",`status='delivered' AND EXISTS (SELECT 1 FROM app_settings ev WHERE ev.setting_key='sandbox.delivery.v1:'||orders.id
    AND json_extract(CASE WHEN json_valid(ev.setting_value) THEN ev.setting_value ELSE '{}' END,'$.status')='sent'
    AND json_extract(CASE WHEN json_valid(ev.setting_value) THEN ev.setting_value ELSE '{}' END,'$.acknowledgedAt') IS NULL)`]

};
async function showOrders(e,c,f="all",page=0,u=null) {
  if(!Object.hasOwn(filters,f)||(u&&!USER.test(u))||(!phase7Sandbox(e)&&["nosend","noack"].includes(f)))return;
  const rows=list(await e.DB.prepare(`SELECT id,service_id,telegram_id,price_snapshot_json,currency,sale_price_minor,status FROM orders
    WHERE environment='sandbox' AND (?1 IS NULL OR telegram_id=?1) AND `+filters[f][1]+` ORDER BY created_at DESC,id DESC LIMIT ?2 OFFSET ?3`).bind(u,size+1,page*size).all());
  const shown=rows.slice(0,size).filter(o=>ORDER.test(o.id));
  const next=p=>u?"dos:userorders:"+u+":"+p:"dos:orders:"+f+":"+p;
  const nav=u?[[b("‹ پروندهٔ کاربر","dos:user:"+u),orders]]:[["all","wait","done"].map(k=>b(filters[k][0],"dos:orders:"+k+":0")),["fail","refund"].map(k=>b(filters[k][0],"dos:orders:"+k+":0"))];
  if(!u&&phase7Sandbox(e))nav.push(
    ["nosend","noack"].map(k=>b(filters[k][0],"dos:orders:"+k+":0")),
    [b("🔎 کد سفارش","p7f:code"),b("🗓️ فیلتر تاریخ","p7f:date")]);
  await send(e,c,["🧾 "+(u?"سفارش‌های کاربر "+u:"سفارش‌های آزمایشی | "+filters[f][0])+" | صفحهٔ "+countFa(page+1),
    ...(shown.length?shown.map(o=>"• "+product(o)+" | "+labelFor(o.status)+" | "+price(o)):["سفارشی پیدا نشد."])].join("\n"),
    [...shown.map(o=>[b("🧾 "+product(o).slice(0,40)+" · "+o.id.slice(-6),"dos:order:"+o.id)]),...pageNav(page,rows,next),...nav,[home]]);
}
async function showOrder(e,c,id) {
  if(!ORDER.test(id))return;
  const o=await e.DB.prepare("SELECT * FROM orders WHERE environment='sandbox' AND id=?1").bind(id).first();
  if(!o)return send(e,c,"سفارش آزمایشی پیدا نشد.",[[orders]]);
  const payments=list(await e.DB.prepare(`SELECT id,status,currency,expected_amount_minor,created_at,reviewed_at FROM payments
    WHERE environment='sandbox' AND order_id=?1 ORDER BY created_at DESC,id DESC LIMIT 8`).bind(id).all());
  const p=payments.find(x=>id.startsWith("stars_")&&x.id==="mock_"+id&&x.currency==="XTR"&&o.currency==="XTR"&&!o.supplier_order_id&&
    x.expected_amount_minor===o.sale_price_minor&&["sandbox_stars_paid","sandbox_stars_refunded"].includes(x.status));
  const ev=await readDeliveryEvidence(e,id);
  const pay=o.status==="delivered"||o.status==="sandbox_stars_refunded"||o.status==="sandbox_stars_stockout_credited"?time(p?.created_at):"پرداخت تأییدشده‌ای نیست";
  const tracked=ev?.status==="sent"?"پذیرش ارسال توسط تلگرام: "+time(ev.at):ev?.status==="failed"?"آخرین تلاش ثبت‌شده ناموفق بود: "+time(ev.at):"پذیرش ارسال توسط تلگرام: مدرکی ثبت نشده";
  const codes=!o.supplier_order_id&&["XTR","TEST"].includes(o.currency)?syntheticDeliveryCodes(o):[];
  const quote=parse(o.price_snapshot_json).quote??{};
  const pct=Number.isSafeInteger(quote.marginBps)&&quote.marginBps>=0&&quote.marginBps<10000?countFa(quote.marginBps/100)+"٪":null;
  const rows=[];
  if(USER.test(o.telegram_id))rows.push([b("👤 پروندهٔ کاربر","dos:user:"+o.telegram_id),b("سفارش‌های کاربر","dos:userorders:"+o.telegram_id+":0")]);
  if(p?.status==="sandbox_stars_paid"&&o.status==="delivered")rows.push([b("بازپرداخت آزمایشی…","dos:refund:"+id)]);
  if(phase7Sandbox(e)){
    const ticket=await e.DB.prepare("SELECT id FROM tickets WHERE telegram_id=?1 AND environment='sandbox' ORDER BY updated_at DESC LIMIT 1").bind(o.telegram_id).first();
    if(ticket&&/^[a-f0-9-]{36}$/.test(ticket.id))rows.push([b("🎫 آخرین تیکت این کاربر","at:view:"+ticket.id)]);
    if(o.status==="manual_pending"&&id.startsWith("manual_"))rows.push([b("✅ تحویل کد آزمایشی","p7f:deliver:"+id)]);
    if(codes.length)rows.push([b("🔁 درخواست ارسال دوبارهٔ کد تست","w7:resend:"+id)]);
  }
  rows.push([orders,home]);
  const recorded=ev?.recordedAt;
  await send(e,c,["🧾 پروندهٔ سفارش آزمایشی","شناسهٔ سفارش: "+id,"کاربر: "+plainText(o.telegram_id,16),
    "محصول: "+product(o)+" ("+plainText(o.service_id,48)+")","تعداد: "+countFa(o.quantity),"مبلغ سفارش: "+price(o),"وضعیت: "+labelFor(o.status),
    "ثبت سفارش: "+time(o.created_at),"ثبت پرداخت تأییدشده: "+pay,
    ...(p?.reviewed_at?["زمان بازپرداخت آزمایشی: "+time(p.reviewed_at)]:[]),
    "ثبت کد تحویل در ربات: "+time(recorded),
    tracked,"تأیید دریافت توسط مشتری: "+(ev?.acknowledgedAt?time(ev.acknowledgedAt):"ثبت نشده"),
    ...(codes.length?["کدهای ساختگیِ تحویل: "+codes.join("، ")]:o.delivered_products_json?["محتوای غیرقابل‌تأیید محفوظ است."]:[]),
    ...(pct?["حاشیهٔ سودِ همین سفارش: "+pct]:[]),
    "پذیرش ارسال توسط تلگرام به معنی خواندن پیام نیست.","","💳 سابقهٔ پرداخت:",
    ...(payments.length?payments.map(x=>"• "+labelFor(x.status)+" | "+countFa(x.expected_amount_minor)+" "+unit(x.currency)+" | "+time(x.created_at)):["پرداختی ثبت نشده."])].join("\n"),rows);
}
export async function showAdminDossier(e,c,u,section){
  if(!isOwner(e,u,{type:"private",id:c})||!["users","orders"].includes(section))return false;
  if(section==="users")await showUsers(e,c,u);else await showOrders(e,c);
  return true;
}
export async function handleAdminDossierCallback(e,q){
  const data=String(q?.data||"");
  if(!data.startsWith("dos:"))return false;
  if(q?.id)await answerCallbackQuery(e,q.id).catch(()=>{});
  const u=q.from?.id,c=q.message?.chat;
  if(!isOwner(e,u,c)||data.length>64)return true;
  const [,k,a,v,extra]=data.split(":");
  const page=x=>/^\d{1,4}$/.test(x??"")?Number(x):-1;
  if(extra!==undefined)return true;
  if(k==="find"&&a===undefined)await sendMessage(e,c.id,prompt,{protect_content:true,reply_markup:{force_reply:true,selective:true,input_field_placeholder:"نام، نام‌کاربری یا شناسه"}});
  if(k==="clear"&&a===undefined){await e.DB.prepare("DELETE FROM app_settings WHERE setting_key=?1").bind(qkey(u)).run();await showUsers(e,c.id,u);}
  if(k==="users"&&v===undefined&&page(a)>=0)await showUsers(e,c.id,u,page(a));
  if(k==="user"&&v===undefined)await showUser(e,c.id,a);
  if(k==="orders"&&page(v)>=0)await showOrders(e,c.id,a,page(v));
  if(k==="userorders"&&USER.test(a)&&page(v)>=0)await showOrders(e,c.id,"all",page(v),a);
  if(k==="order"&&v===undefined)await showOrder(e,c.id,a);
  if(k==="refund"&&v===undefined&&a?.startsWith("stars_")&&ORDER.test(a)){
    const o=await e.DB.prepare("SELECT id FROM orders WHERE id=?1 AND environment='sandbox' AND currency='XTR' AND status='delivered' AND supplier_order_id IS NULL").bind(a).first();
    if(o)await send(e,c.id,"بازپرداخت فقط شبیه‌سازی می‌شه و کد ساختگی از رسید برداشته می‌شه. تأیید می‌کنی؟",
      [[b("✅ تأیید بازپرداخت","pstars:refund:"+a),b("انصراف","dos:order:"+a)]]);
  }
  return true;
}
export async function handleAdminDossierMessage(e,m){
  const u=m?.from?.id,c=m?.chat,text=String(m?.text||"").trim();
  const cmd=/^\/usersearch(?:@[a-zA-Z0-9_]{1,32})?(?:\s+(.*))?$/u.exec(text);
  const reply=!!text&&!text.startsWith("/")&&m?.reply_to_message?.from?.is_bot===true&&m?.reply_to_message?.text===prompt;
  if(!cmd&&!reply)return false;
  if(!isOwner(e,u,c))return true;
  const term=digits(plainText(cmd?cmd[1]:text,48).replace(/^@/,""));
  if(!term){await send(e,c.id,"برای نمونه: /usersearch نام‌کاربری",[[users]]);return true;}
  await e.DB.prepare(`INSERT INTO app_settings(setting_key,setting_value,updated_by,updated_at) VALUES(?1,?2,?3,?4)
    ON CONFLICT(setting_key) DO UPDATE SET setting_value=excluded.setting_value,updated_by=excluded.updated_by,updated_at=excluded.updated_at`)
    .bind(qkey(u),term,String(u),new Date().toISOString()).run();
  await showUsers(e,c.id,u);
  return true;
}
