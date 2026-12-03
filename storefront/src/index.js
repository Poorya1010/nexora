import { fixtureProducts } from "./sources.js";
import { shopPage, orderPage, adminPage, errorPage, walletPage } from "./pages.js";
import { openOrder, changeOrder, customerOrder, adminOrder, money,fulfill } from "./orders.js";
import {createWallet,walletAction,walletSummary} from "./wallet.js";
import {growthEmpty,createCoupon,reserveCoupon,settleCoupon,attributeReferral,confirmReferralDelivery,getReferralStats,settleReferralReward,markReferralRefund} from "./growth.js";

const LIM=140;
const AUTH=/^[A-Za-z0-9_-]{32,160}$/;
const ID=/^[0-9a-f]{24}$/;
const SID=/^[0-9a-f]{48}$/;
const COOKIE="__Host-nexora_preview";
const MODE="storefront_demo";
const configured=e=>e?.APP_MODE===MODE&&e.PREVIEW_ENABLED==="YES"&&AUTH.test(e.PREVIEW_ADMIN_TOKEN??"")&&Boolean(e.STORE);
const headers={"Cache-Control":"no-store","X-Content-Type-Options":"nosniff","Referrer-Policy":"same-origin",
"Content-Security-Policy":"default-src 'none'; script-src 'none'; style-src 'unsafe-inline'; img-src 'self' data:; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
"Permissions-Policy":"geolocation=(),camera=(),microphone=(),payment=()","X-Robots-Tag":"noindex, nofollow"};
const html=(b,status=200,h={})=>new Response(b,{status,headers:{...headers,"Content-Type":"text/html; charset=utf-8",...h}});
const j=(b,status=200)=>Response.json(b,{status,headers});
const fail=(msg="این عملیات مجاز نیست یا اطلاعات آزمایشی معتبر نیست.",status=400)=>html(errorPage(msg),status);
const hex=n=>Array.from(crypto.getRandomValues(new Uint8Array(n)),x=>x.toString(16).padStart(2,"0")).join("");
const cookie=s=>COOKIE+"="+s+"; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=604800";
const csrf=async(s,secret)=>{
 const key=await crypto.subtle.importKey("raw",new TextEncoder().encode(secret),{name:"HMAC",hash:"SHA-256"},false,["sign"]);
 const mac=await crypto.subtle.sign("HMAC",key,new TextEncoder().encode("nexora-preview:"+s));
 return Array.from(new Uint8Array(mac),x=>x.toString(16).padStart(2,"0")).join("");
};
const equal=(a,b)=>{if(typeof a!=="string"||a.length!==b.length)return false;let d=0;for(let i=0;i<b.length;i++)d|=a.charCodeAt(i)^b.charCodeAt(i);return d===0;};
const isAdmin=(req,e)=>equal(req.headers.get("Authorization"),"Basic "+btoa("admin:"+e.PREVIEW_ADMIN_TOKEN));
const go=(path,s)=>new Response(null,{status:303,headers:{...headers,Location:path,"Set-Cookie":cookie(s)}});
const getSid=req=>req.headers.get("Cookie")?.split(/;\s*/).find(x=>x.startsWith(COOKIE+"="))?.slice(COOKIE.length+1);
const customerAlias=async id=>Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode("nexora-preview-admin-customer:"+id))),x=>x.toString(16).padStart(2,"0")).join("").slice(0,32);
const capObj=(v)=>Object.keys(v).length;
const escape=s=>String(s??"").replace(/[&<>"']/g,x=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[x]));
function inlinePage(title,form){return '<!doctype html><meta charset="utf-8"><html lang="fa" dir="rtl"><meta name="viewport" content="width=device-width, initial-scale=1"><title>'+title+'</title><style>body{font:1rem system-ui;max-width:48rem;margin:2rem auto;padding:1rem;color:#e5f3ed;background:#101818}input,button,select{font:inherit;margin:.4rem;padding:.5rem}label{display:block}a{color:#75ecd3}input{max-width:90%}</style><h1>'+title+'</h1>'+form+'<p><a href="/">خانه</a> | <a href="/admin">پنل مدیر</a></p>'}
function options(x){return x.map(([id,n])=>'<option value="'+escape(id)+'">'+escape(n)+'</option>').join("")}
function adminTools(csrfToken,customers){
 const c=Object.keys(customers).map(id=>[id,id.slice(0,8)]);
 return inlinePage("ابزارهای آزمایشی مدیر",
 '<p>این فرم‌ها هیچ پرداخت، سفارش پگلو یا ارسال پیام واقعی انجام نمی‌دهند.</p>'+
 '<h2>کوپن</h2><form method="post" action="/admin/coupons"><input type="hidden" name="csrf" value="'+csrfToken+'">'+
 '<label>کد <input name="code" required maxlength="24"></label><label>تخفیف سفارش (تومان) <input name="amount" type="number" min="1" required></label>'+
 '<label>اعتبار (دقیقه) <input name="minutes" type="number" min="1" max="1440" value="60" required></label>'+
 '<label>کاربر اختصاصی (اختیاری) <select name="assigned"><option value="">عمومی</option>'+options(c)+'</select></label>'+
 '<label>محصول <select name="productId">'+options(fixtureProducts.map(p=>[p.id,p.name]))+'</select></label>'+
 '<button>ساخت کوپن یک‌بارمصرف</button></form><h2>کیف پول آزمایشی</h2>'+
 '<form method="post" action="/admin/wallet"><input type="hidden" name="csrf" value="'+csrfToken+'"><label>حساب <select name="customer" required>'+options(c)+'</select></label>'+
 '<label>عملیات <select name="operation">'+options([["topup.approve","تأیید شارژ"],["topup.reject","رد شارژ"],["adjust.credit","افزایش"],["adjust.debit","کاهش"],["withdraw.approve","تسویهٔ شبیه‌سازی‌شده"],["withdraw.reject","رد برداشت"]])+'</select></label>'+
 '<label>مبلغ آزمایشی <input name="amount" type="number" min="1" required></label><label>مرجع DEMO <input name="reference" maxlength="48" required></label><label>علت <input name="reason" maxlength="160"></label><button>ثبت</button></form>');
}
async function smallForm(req){
 if((req.headers.get("Content-Type")??"").split(";")[0]!=="application/x-www-form-urlencoded")return null;
 const stream=req.body?.getReader(); if(!stream)return null;
 const decoder=new TextDecoder("utf-8",{fatal:true});let s="",n=0;
 try{while(true){const {value,done}=await stream.read();if(done)break;n+=value.length;if(n>4096){void stream.cancel().catch(()=>{});return null} s+=decoder.decode(value,{stream:true});}s+=decoder.decode()}catch{return null}finally{stream.releaseLock()}
 const p=new URLSearchParams(s);
 return [...p].length<=16?Object.fromEntries(p):null;
}
export async function makeApp(req,e){
 const u=new URL(req.url);
 if(u.pathname==="/health"&&req.method==="GET")return j({ready:configured(e),mode:MODE,realPayments:false,realSupplierOrders:false,realRefunds:false,sms:false,groupAlerts:false},configured(e)?200:503);
 if(!configured(e))return fail("فروشگاه آزمایشی هنوز تنظیم نشده است.",503);
 const admin=u.pathname==="/admin"||u.pathname.startsWith("/admin/");
 if(admin&&!isAdmin(req,e))return html(errorPage("ورود مدیر لازم است."),401,{"WWW-Authenticate":'Basic realm="Nexora preview", charset="UTF-8"'});
 const current=getSid(req);const sid=SID.test(current??"")?current:hex(24);
 const nonce=await csrf(sid,e.PREVIEW_ADMIN_TOKEN), extra={"Set-Cookie":cookie(sid)};
 const st=e.STORE.getByName("nexora-preview-v1");
 const api=async(action,args={})=>{
   const r=await st.fetch("https://store.internal/action",{method:"POST",body:JSON.stringify({action,args,actor:sid,admin,now:Date.now()})});
   return r.json();
 };
 async function adminCustomers(customers){
   return Object.fromEntries(await Promise.all(Object.keys(customers).map(async id=>[await customerAlias(id),id])));
 }
 const orderPath=/^\/order\/([\da-f]{24})(?:\/(receipt|confirm|refund|ticket|wallet))?$/.exec(u.pathname);
 const adminPath=/^\/admin\/orders\/([\da-f]{24})\/(approve|review|reject|resend|refund|reply|reconcile)$/.exec(u.pathname);
 if(req.method==="GET"){
   if(u.pathname==="/"){
     if(ID.test(u.searchParams.get("ref")??""))await api("referral",{ref:u.searchParams.get("ref")});
     const products=await api("catalog.list");
     return html(shopPage({products:products.products??[],nonce,attempt:hex(12)}),200,extra);
   }
   if(orderPath&&!orderPath[2]){const r=await api("find",{id:orderPath[1]});return r.order?html(orderPage({order:r.order,nonce}),200,extra):fail("این سفارش پیدا نشد.",404)}
   if(u.pathname==="/wallet"){const r=await api("wallet.get");return html(walletPage({wallet:r.wallet,nonce}),200,extra)}
   if(u.pathname==="/invite"){const r=await api("referral.issue",{code:hex(12)});if(!r.ok||!ID.test(r.code??""))return fail("ساخت لینک فعلاً ممکن نیست.",409);
     const url=new URL("/?ref="+r.code,u.origin).href, s=r.stats??{};
     return html(inlinePage("دعوت آزمایشی",'<p>لینک دعوت نمونه:</p><p><code dir="ltr">'+escape(url)+'</code></p><p>دعوت‌ها: '+escape(s.attributed??0)+' | دریافت تأییدشده: '+escape(s.delivered??0)+'</p><p>پاداش مالی فعال نیست.</p>'),200,extra)}
   if(u.pathname==="/admin"){const r=await api("admin.list"),q=(u.searchParams.get("q")??"").trim().slice(0,48);
     const from=Date.parse(u.searchParams.get("from")??"");const to=Date.parse(u.searchParams.get("to")??"");
     const views=await Promise.all((r.orders??[]).map(async o=>({...o,customerId:await customerAlias(o.customerId)})));
     const orders=views.filter(o=>(!q||o.id.includes(q)||o.customerId.startsWith(q))&&(!Number.isFinite(from)||o.createdAt>=from)&&(!Number.isFinite(to)||o.createdAt<to+86400000));
     return html(adminPage({orders,csrf:nonce,q}),200,extra)}
   if(u.pathname==="/admin/tools"){const r=await api("admin.list");return html(adminTools(nonce,await adminCustomers(r.customers??{})),200,extra)}
 }
 if(req.method==="POST"){
   if(!current||!SID.test(current)||req.headers.get("Origin")!==u.origin)return fail("درخواست نامعتبر است؛ صفحه را دوباره باز کن.",403);
   const form=await smallForm(req);
   if(!form||!equal(form.nonce??form.csrf,nonce))return fail("اعتبار فرم تمام شد؛ صفحه را دوباره باز کن.",403);
   let action=null,args={...form},target="/admin";
   if(u.pathname==="/order"){
     if(!ID.test(form.attempt??""))return fail("این فرم سفارش قدیمی است؛ صفحه فروشگاه را دوباره باز کن.",409);
     action="create"; args.id=(await csrf("order:"+sid+":"+form.attempt,e.PREVIEW_ADMIN_TOKEN)).slice(0,24);
   }
   else if(orderPath?.[2]){args.id=orderPath[1];action=({refund:"refund_request",wallet:"wallet_pay"})[orderPath[2]]??orderPath[2];target="/order/"+args.id;}
   else if(adminPath){args.id=adminPath[1];action=adminPath[2];}
   else if(u.pathname==="/wallet"){action="wallet.customer";target="/wallet";}
   else if(u.pathname==="/admin/wallet"){action="wallet.admin";target="/admin/tools";}
   else if(u.pathname==="/admin/coupons"){action="coupon.new";target="/admin/tools";}
   if(!action)return fail("صفحه پیدا نشد.",404);
   if(action==="wallet.admin"||(action==="coupon.new"&&args.assigned)){
     const field=action==="wallet.admin"?"customer":"assigned";
     const key=args[field];
     if(!/^[a-f0-9]{32}$/.test(key??""))return fail("حساب آزمایشی معتبر نیست.",409);
     const r=await api("admin.list");
     const aliases=await adminCustomers(r.customers??{});
     if(!Object.hasOwn(aliases,key))return fail("حساب آزمایشی معتبر نیست.",409);
     args[field]=aliases[key];
   }
   const r=await api(action,args);
   return r.ok?go(action==="create"?"/order/"+args.id:target,sid):fail(({stock:"تعداد یا موجودی این محصول معتبر نیست.",receipt:"برای تست از مرجع DEMO-… و مبلغ درست استفاده کن.",duplicate:"این شمارهٔ پیگیری قبلاً ثبت شده.",reconcile:"مبلغ، مرجع یا وضعیت رسید با سفارش تطبیق نداره.",coupon:"کوپن معتبر نیست یا برای این سفارش قابل استفاده نیست.",missing:"سفارش پیدا نشد.",limit:"ظرفیت نسخهٔ آزمایشی پر شده."})[r.error]??"این مرحله مجاز نیست یا دادهٔ آزمایشی معتبر نیست.",r.error==="missing"?404:409);
 }
 return fail("صفحه پیدا نشد.",404);
}

export function blank(){
 return {orders:{},customers:{},refs:{},growth:growthEmpty(),couponProducts:{},invites:{},events:[],rate:{}};
}
const STOCK_USED=new Set(["fulfilling_unknown","delivery_failed","delivered","received"]);
function availableProducts(s){
 return fixtureProducts.map(p=>({...p,stock:Math.max(0,p.stock-Object.values(s.orders).filter(o=>o.productId===p.id&&STOCK_USED.has(o.status)).reduce((n,o)=>n+o.quantity,0))}));
}
const customer=(s,id)=>{
 if(!s.customers[id]&&capObj(s.customers)>=LIM)throw Error("limit");
 return s.customers[id]??=( {wallet:createWallet(),orders:0} );
};
const walletMutation=(s,id,{action,amount,ref,reason,now})=>{
 const w=customer(s,id);
 if(w.wallet.entries.length>=120)throw Error("limit");
 if(action==="topup.submit"){
   const k=String(ref??"").trim().toUpperCase();
   if(s.refs[k]&&(s.refs[k].owner!==id||s.refs[k].kind!=="topup"))throw Error("duplicate");
   const q=walletAction(w.wallet,{action,amount,ref,reason,now});
   s.refs[k]={owner:id,kind:"topup"}; w.wallet=q.wallet;
 }else w.wallet=walletAction(w.wallet,{action,amount,ref,reason,now}).wallet;
};
function cleanupExpired(s,now){
 for(const o of Object.values(s.orders))if(o.status==="awaiting_payment"&&o.expiresAt<=now&&o.couponCode){
   const q=settleCoupon(s.growth,{orderId:o.id,outcome:"release"});
   if(q.ok)s.growth=q.state;
 }
}
function appendEvent(s,o,type,now){
 if(s.events.some(x=>x.type===type&&x.order===o.id))return;
 s.events.push({type,order:o.id,at:now,external:false});
 if(s.events.length>80)s.events.shift();
}
export function processAction(s,{actor,admin,now,action,args:a={}}){
 if(!SID.test(actor??"")||!Number.isSafeInteger(now))throw Error("state");
 if(action==="catalog.list")return {ok:true,products:availableProducts(s)};
 if(action==="find"){
   const o=s.orders[a.id];return o&&o.owner===actor?{ok:true,order:customerOrder(o)}:{ok:false,error:"missing"};
 }
 if(action==="wallet.get"){
   const wallet=s.customers[actor]?.wallet??createWallet();
   return {ok:true,wallet:{...walletSummary(wallet),entries:wallet.entries.slice(-15).reverse().map(e=>({...e,amount:e.amountToman,kind:e.action,createdAt:e.at}))}};
 }
 if(action==="referral.stats")return {ok:true,stats:getReferralStats(s.growth,actor)};
 if(action==="admin.list"){
   if(!admin)throw Error("state");
   return {ok:true,orders:Object.values(s.orders).slice(-100).reverse().map(adminOrder),
     customers:Object.fromEntries(Object.keys(s.customers).map(id=>[id,true]))};
 }
 const adminOnly=new Set(["approve","review","reject","refund","resend","reply","reconcile","coupon.new","wallet.admin"]);
 if(adminOnly.has(action)&&admin!==true)throw Error("state");
 if(action==="create"&&ID.test(a.id??"")&&Object.hasOwn(s.orders,a.id)){
   const existing=s.orders[a.id], coupon=String(a.coupon??"").trim().toUpperCase();
   if(existing.owner!==actor||existing.productId!==a.productId||existing.quantity!==money(a.quantity)||(existing.couponCode??"")!==coupon)throw Error("state");
   return {ok:true};
 }
 const rate=s.rate[actor];
 if(!rate&&capObj(s.rate)>=LIM){for(const [id,d] of Object.entries(s.rate))if(now-d.at>60_000)delete s.rate[id];}
 if(!s.rate[actor]&&capObj(s.rate)>=LIM)throw Error("limit");
 if(!rate||now-rate.at>60_000)s.rate[actor]={at:now,n:1};else if(++rate.n>18)throw Error("limit");
 cleanupExpired(s,now);
 if(action==="referral.issue"){
   const c=customer(s,actor);
   if(!c.invite){if(!ID.test(a.code??"")||s.invites[a.code])throw Error("state");c.invite=a.code;s.invites[a.code]=actor;}
   return {ok:true,code:c.invite,stats:getReferralStats(s.growth,actor)};
 }
 if(action==="referral"){
   const referrer=ID.test(a.ref??"")?s.invites[a.ref]:null;
   if(!referrer||referrer===actor||s.customers[actor])return {ok:true};
   customer(s,actor);
   const v=attributeReferral(s.growth,{referrerId:referrer,buyerId:actor,firstStart:true});
   if(v.ok)s.growth=v.state;return {ok:true};
 }
 if(action==="coupon.new"){
   if(capObj(s.couponProducts)>=60)throw Error("limit");
   const minutes=money(a.minutes), amount=money(a.amount);
   if(!minutes||minutes>1440||!amount||!fixtureProducts.some(p=>p.id===a.productId)||(a.assigned&&!s.customers[a.assigned]))throw Error("coupon");
   const q=createCoupon(s.growth,{actorId:"owner",ownerId:"owner",code:a.code,discount:amount,expiresAt:now+minutes*60_000,maxUses:1,assignedUserId:a.assigned||null,now});
   if(!q.ok)throw Error("coupon");s.growth=q.state;s.couponProducts[String(a.code).trim().toUpperCase()]=a.productId;return {ok:true};
 }
 if(action==="wallet.customer"){
   const op=({topup:"topup.submit",withdraw:"withdraw.request"})[a.action];
   if(!op)throw Error("state");
   walletMutation(s,actor,{action:op,amount:a.amount,ref:a.reference,now});return {ok:true};
 }
 if(action==="wallet.admin"){
   if(!SID.test(a.customer??"")||!s.customers[a.customer]||
      !["topup.approve","topup.reject","adjust.credit","adjust.debit","withdraw.approve","withdraw.reject"].includes(a.operation))throw Error("state");
   walletMutation(s,a.customer,{action:a.operation,amount:a.amount,ref:a.reference,reason:a.reason,now});return {ok:true};
 }
 if(action==="create"){
   if(!ID.test(a.id??"")||s.orders[a.id]||capObj(s.orders)>=LIM)throw Error("limit");
   const c=customer(s,actor);if(c.orders>=12)throw Error("limit");
   const products=availableProducts(s);
   const o=openOrder(products,{...a,owner:actor},now);
   if(String(a.coupon??"").trim()){
     const key=String(a.coupon).trim().toUpperCase();
     if(s.couponProducts[key]!==a.productId)throw Error("coupon");
     const q=reserveCoupon(s.growth,{code:key,userId:actor,orderId:o.id,unitPrice:o.unitToman,unitFloor:o.floorToman??Math.ceil(o.unitToman*0.9),quantity:o.quantity,now});
     if(!q.ok)throw Error("coupon");
     s.growth=q.state;o.total=q.reservation.total;o.couponCode=key;
   }
   s.orders[o.id]=o;c.orders++;return {ok:true};
 }
 if(!ID.test(a.id??""))throw Error("missing");
 const o=s.orders[a.id];
 if(!o||(!adminOnly.has(action)&&o.owner!==actor))throw Error("missing");
 const refUsed=ref=>Boolean(s.refs[ref]);
 const taken=Object.values(s.orders).filter(k=>k.id!==o.id&&k.productId===o.productId&&["fulfilling_unknown","delivery_failed","delivered","received"].includes(k.status)).reduce((n,k)=>n+k.quantity,0);
 const max=fixtureProducts.find(p=>p.id===o.productId)?.stock??0;
 let next;
 if(action==="wallet_pay"){
   if(o.status!=="awaiting_payment"||now>=o.expiresAt||taken+o.quantity>max)throw Error("stock");
   walletMutation(s,actor,{action:"checkout.debit",amount:o.total,ref:o.id,now});
   next=fulfill({...o,paidAt:now,payment:"demo_wallet"},"ok",now);
 }else if(action==="reconcile"){
   if(o.status!=="fulfilling_unknown"||!["ok","stockout"].includes(a.scenario)||String(a.note??"").trim().length<3)throw Error("state");
   next=fulfill({...o,notes:[...o.notes,String(a.note).trim().slice(0,200)]},taken+o.quantity>max?"stockout":a.scenario,now);
 }else next=changeOrder(o,action,{...a,scenario:action==="approve"&&taken+o.quantity>max?"stockout":a.scenario},now,refUsed);
 if(action==="receipt")s.refs[next.receipt.ref]={owner:o.owner,kind:"order_receipt"};
 if(action==="refund")s.refs[next.refund.ref]={owner:o.owner,kind:"order_refund"};
 if(next.status==="refund_available"&&next.payment==="demo_wallet"){
   walletMutation(s,o.owner,{action:"checkout.refund",amount:o.total,ref:o.id,now});
   next.status="refunded";
 }
 if((["delivered","received"].includes(next.status)&&next.paidAt)||["rejected","refund_available","refunded"].includes(next.status)){
   const r=settleCoupon(s.growth,{orderId:o.id,outcome:["delivered","received"].includes(next.status)?"commit":"release"});
   if(r.ok)s.growth=r.state;
 }
 if(next.status==="received"&&o.status!=="received"){
   const v=confirmReferralDelivery(s.growth,{buyerId:o.owner,orderId:o.id,status:"delivered",paymentConfirmed:!!next.paidAt,now});
   if(v.ok)s.growth=v.state;
   const reward=settleReferralReward(s.growth,{buyerId:o.owner,now,holdMs:86400_000,rewardAmount:0});
   if(reward.ok)s.growth=reward.state;
   appendEvent(s,next,"demo_received",now);
 }
 if(next.status==="refunded"){const v=markReferralRefund(s.growth,{buyerId:o.owner,orderId:o.id,now});if(v.ok)s.growth=v.state;}
 s.orders[o.id]=next; return {ok:true};
}
export class NexoraPreviewStore{
 constructor(ctx){this.ctx=ctx;this.sql=ctx.storage.sql;this.sql.exec("CREATE TABLE IF NOT EXISTS demo_state (id INTEGER PRIMARY KEY, payload TEXT NOT NULL)");}
 async fetch(req){
   if(req.method!=="POST"||new URL(req.url).pathname!=="/action")return j({ok:false},404);
   const input=await req.json();
   try{
     return j(this.ctx.storage.transactionSync(()=>{
       const row=this.sql.exec("SELECT payload FROM demo_state WHERE id = 1").toArray()[0];
       const s=row?JSON.parse(row.payload):blank();
       const out=processAction(s,input);
       if(!["find","wallet.get","referral.stats","admin.list","catalog.list"].includes(input.action)){
         const saved=JSON.stringify(s);if(new TextEncoder().encode(saved).length>750_000)throw Error("limit");
         this.sql.exec("INSERT INTO demo_state(id,payload) VALUES(1,?) ON CONFLICT(id) DO UPDATE SET payload=excluded.payload",saved);
       }
       return out;
     }));
   }catch(e){return j({ok:false,error:/^[A-Za-z_]{1,60}$/.test(e?.message??"")?e.message:"state"},409);}
 }
}
export default {fetch:makeApp};
