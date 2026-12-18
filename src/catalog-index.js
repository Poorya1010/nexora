import { fetchLivePagluCatalog,livePagluCatalogReadiness,readFreshLivePagluCatalog } from "./core/live-paglu-catalog.js";
import { answerCallbackQuery,getMe,sendMessage,sendProtectedMessage } from "./integrations/telegram.js";
import { connectCatalog } from "./core/catalog-bootstrap.js";
import { countFa } from "./bot/brand.js";
import legacySandboxWorker from "./index.js";
import { createCatalogSandboxBridge } from "./core/catalog-sandbox-bridge.js";
import { freshNobitexRate } from "./core/transfer-rate.js";

function formatToman(irr){
  const n=BigInt(irr);
  const fmt=new Intl.NumberFormat("fa-IR");
  return fmt.format(n/10n)+(n%10n?"٫"+fmt.format(n%10n):"");
}
const STATUS_CB="nxa:status";
const statusMarkup=(demo)=>({reply_markup:{inline_keyboard:[[B("بررسی موجودی و نرخ",STATUS_CB)],...(demo?[[B("🧪 ورود به نسخهٔ آزمایشی","nxa:preview")]]:[])]}});
const homeBody="✦ NEXORA | نکسورا\n\nاشتراک‌های دیجیتال و ابزارهای هوش مصنوعی\nبرای دیدن فهرست و موجودی، «محصولات» را بزن.\n\nکاتالوگ فقط برای مشاهده است؛ پرداخت فعال نیست.";

const route="/telegram/webhook";
const username=/^[A-Za-z][A-Za-z0-9_]{2,28}bot$/i;
const token=/^\d{6,16}:[A-Za-z0-9_-]{20,}$/;
const secret=/^[A-Za-z0-9_-]{24,256}$/;
const TEST_BOT="nexoratestbot";
const MAX_UPDATES=1500;
const json=(value,status=200)=>Response.json(value,{status,headers:{"Cache-Control":"no-store"}});
const text=(value,status=200)=>new Response(value,{status,headers:{"Cache-Control":"no-store"}});
const B=(text,callback_data)=>({text,callback_data});
const HOME="🏠 صفحه اصلی",PRODUCTS="🛍️ محصولات",HELP="ℹ️ راهنمای خرید";
const keyboard=(operator,demo=false)=>({reply_markup:{keyboard:[[{text:PRODUCTS},{text:HELP}],[{text:HOME},...(operator?[{text:"⚙️ مدیریت"}]:[])],...(demo?[[{text:"🧪 نسخهٔ آزمایشی"}]]:[])],resize_keyboard:true,is_persistent:true,input_field_placeholder:"یک گزینه را انتخاب کن"}});
const buttons=(rows)=>({link_preview_options:{is_disabled:true},reply_markup:{inline_keyboard:rows}});
const stockLine=(stock)=>stock===null?"⚪ موجودی گزارش نشده":stock===0?"🔴 ناموجود":"🟢 موجود: "+countFa(stock);
const productLabel=(p)=>[p.stock===null?"⚪":p.stock===0?"🔴":"🟢",Array.from(p.name).slice(0,40).join("")+(Array.from(p.name).length>40?"…":"")].join(" ");
async function selectionKey(products){
  const b=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(JSON.stringify(products.map(({name,stock})=>({name,stock})))));
  return Array.from(new Uint8Array(b).slice(0,8),n=>n.toString(16).padStart(2,"0")).join("");
}

function constantMatch(expected,got){
  if(typeof expected!=="string"||typeof got!=="string"||expected.length!==got.length)return false;
  let d=0;for(let i=0;i<expected.length;i++)d|=expected.charCodeAt(i)^got.charCodeAt(i);
  return d===0;
}
function clientSetup(e){
  const u=e.CATALOG_TELEGRAM_USERNAME, t=e.CATALOG_TELEGRAM_BOT_TOKEN, s=e.CATALOG_TELEGRAM_WEBHOOK_SECRET;
  const configured=typeof u==="string"&&username.test(u)&&u.toLowerCase()!==TEST_BOT&&
    typeof t==="string"&&token.test(t)&&typeof s==="string"&&secret.test(s);
  // Don't accept the existing development credential or alias as catalog credentials.
  const isolated=configured&&!constantMatch(t,e.TELEGRAM_BOT_TOKEN)&&!constantMatch(s,e.TELEGRAM_WEBHOOK_SECRET);
  return {configured:Boolean(isolated),username:configured?u.toLowerCase():""};
}
function catalogApproval(e){
  const r=livePagluCatalogReadiness(e);
  return e.APP_MODE==="catalog"&&e.LIVE_CATALOG_PUBLIC_APPROVAL==="YES"&&r.enabled===true;
}
function freshClock(t,now,ttl){return Number.isSafeInteger(t)&&Number.isSafeInteger(now)&&t<=now&&now-t<=ttl;}
export function createCatalogWorker({catalogFetch=fetchLivePagluCatalog,now=Date.now,sandboxFetch=legacySandboxWorker.fetch.bind(legacySandboxWorker)}={}){
  const bridge=createCatalogSandboxBridge({sandboxFetch,now});
  // No persistence or buyer records. Best-effort duplicate suppression local to this isolate.
  const handled=new Map();
  const buckets=new Map();
  let identity,identityPending,readPending,snapshot,lastRead=0;
  let catalogScope=null,ratePending,lastRate=null,lastRateAttempt=null;
  async function rateForOperator(e){
    if(e.CATALOG_NOBITEX_READONLY!=="YES"||e.CATALOG_NOBITEX_ORDERBOOK_UNIT!=="IRR")return {status:"off"};
    const t=now();
    if(ratePending)return ratePending;
    if(lastRate&&freshClock(Date.parse(lastRate.observedAt),t,120_000)&&freshClock(lastRateAttempt,t,15_000))return {status:"fresh",quote:lastRate};
    if(freshClock(lastRateAttempt,t,15_000))return {status:"unavailable"};
    lastRateAttempt=t;
    const task=freshNobitexRate({now}).then(quote=>{lastRate=quote;return {status:"fresh",quote};},()=>{lastRate=null;return {status:"unavailable"};});
    ratePending=task;
    return task.finally(()=>{if(ratePending===task)ratePending=null;});
  }
  function allow(id,limit=12){
    const t=now();
    if(buckets.size>MAX_UPDATES){for(const [k,v] of buckets){if(!freshClock(v.at,t,60_000))buckets.delete(k);}}
    if(buckets.size>MAX_UPDATES&&!buckets.has(id))return false;
    const v=buckets.get(id);
    if(v&&freshClock(v.at,t,60_000)){
      if(v.count>=limit)return false;
      v.count++;
    }else buckets.set(id,{at:t,count:1});
    return true;
  }
  async function checkIdentity(e,expected){
    const t=now(),k=e.CATALOG_TELEGRAM_BOT_TOKEN;
    if(identity?.key===k&&identity.expected===expected&&freshClock(identity.at,t,identity.ok?30*60_000:15_000))return identity.ok;
    if(identityPending?.key===k&&identityPending?.expected===expected)return identityPending.task;
    const task=(async()=>{
      let ok=false;
      try{
        const r=await getMe({TELEGRAM_BOT_TOKEN:k});
        ok=r?.is_bot===true&&typeof r.username==="string"&&r.username.toLowerCase()===expected&&expected!==TEST_BOT;
      }catch{}
      identity={at:now(),ok,key:k,expected};
      return ok;
    })();
    identityPending={key:k,expected,task};
    return task.finally(()=>{if(identityPending?.task===task)identityPending=null;});
  }
  async function items(e){
    // Refuse to reuse a branded snapshot if its dedicated credential has changed.
    if(catalogScope!==e.LIVE_PAGLU_READONLY_API_KEY){
      catalogScope=e.LIVE_PAGLU_READONLY_API_KEY;snapshot=null;lastRead=0;readPending=null;
    }
    const cached=snapshot&&readFreshLivePagluCatalog(snapshot,now());
    if(cached)return cached;
    if(readPending)return readPending;
    if(lastRead&&freshClock(lastRead,now(),15000))return null;
    const scoped=catalogScope;
    const task=(async()=>{
      lastRead=now();
      const r=await catalogFetch(e,{fetchImpl:globalThis.fetch,reserveSlot:async()=>{},now});
      if(!r?.ok||scoped!==catalogScope)return null;
      snapshot=r.snapshot;
      return readFreshLivePagluCatalog(snapshot,now());
    })();
    readPending=task;
    return task.finally(()=>{if(readPending===task)readPending=null;});
  }
  return {async fetch(req,e){
    const u=new URL(req.url);
    const enabled=catalogApproval(e), cfg=clientSetup(e);
    if(u.pathname==="/_ops/catalog-connect")return connectCatalog(req,e,{
      cfg,now,fetchImpl:globalThis.fetch,
      checkSupplier:()=>catalogFetch({...e,LIVE_CATALOG_PUBLIC_APPROVAL:"YES"},{fetchImpl:globalThis.fetch,now})
    });
    if(req.method==="GET"&&u.pathname==="/health")return json({
      ok:enabled&&cfg.configured,mode:"catalog_only",catalogApproved:enabled,telegramConfigured:cfg.configured,
      checkoutEnabled:false,realOrdersEnabled:false,withdrawalsEnabled:false
    },enabled&&cfg.configured?200:503);
    if(req.method!=="POST"||u.pathname!==route)return text("not found",404);
    if(!enabled||!cfg.configured)return text("catalog unavailable",503);
    if(!constantMatch(e.CATALOG_TELEGRAM_WEBHOOK_SECRET,req.headers.get("X-Telegram-Bot-Api-Secret-Token")))return text("unauthorized",401);
    if(Number(req.headers.get("content-length"))>65_536)return text("too large",413);
    let upd;
    try{const b=await req.text(); if(new TextEncoder().encode(b).byteLength>65_536)return text("too large",413); upd=JSON.parse(b);}
    catch{return text("invalid",400);}
    if(!Number.isSafeInteger(upd?.update_id)||upd.update_id<0)return text("invalid",400);
    if(handled.has(upd.update_id))return text("duplicate");
    const q=upd.callback_query,m=q?.message??upd.message;
    const who=q?.from??m?.from;
    if(m?.chat?.type!=="private"||!Number.isSafeInteger(who?.id)||who.id<1||m.chat.id!==who.id||who.is_bot)return text("ignored");
    const p=q?/^nxc:(0|[1-9]\d{0,2})$/.exec(q.data??""):null;
    const message=String(m?.text??"").trim();
    const card=q?/^nxc:product:([a-f0-9]{24})$/.exec(q.data??""):null;
    const legacyCard=q?/^nxc:item:([a-f0-9]{16}):(0|[1-9]\d{0,3})$/.exec(q.data??""):null;
    const homeRequest=q?.data==="nxc:home"||(!q&&(message===HOME||/^\/start(?:@[\w]+)?(?:\s|$)/i.test(message)));
    const helpRequest=q?.data==="nxc:help"||(!q&&(message===HELP||/^\/help(?:@[\w]+)?$/i.test(message)));
    const browseRequest=!!p||!!card||!!legacyCard||(!q&&(message===PRODUCTS||/^\/catalog(?:@[\w]+)?$/i.test(message)));
    const adminId=e.CATALOG_OPERATOR_TELEGRAM_ID;
    const operator=typeof adminId==="string"&&/^[1-9]\d{0,15}$/.test(adminId)&&String(who.id)===adminId;
    const adminCmd=q?q.data===STATUS_CB:message==="⚙️ مدیریت"||/^\/(?:admin|catalogstatus)(?:@[\w]+)?$/i.test(message);
    if(adminCmd&&!operator)return text("ignored");
    const demo=bridge.enabled(e,who);
    const previewCommand=/^\/preview(?:@([A-Za-z0-9_]+))?$/i.exec(message);
    const previewRequested=q ? q.data==="nxa:preview" :
      message==="🧪 نسخهٔ آزمایشی"||Boolean(previewCommand&&(!previewCommand[1]||previewCommand[1].toLowerCase()===cfg.username));
    const unavailablePreview=previewRequested&&!demo&&operator&&e.CATALOG_PREVIEW_SANDBOX_APPROVED==="YES"&&
      e.CATALOG_PREVIEW_OWNER_TELEGRAM_ID===adminId;
    const enter=demo&&(q?.data==="nxa:preview"||(!q&&message==="🧪 نسخهٔ آزمایشی"));
    const exit=demo&&(q?.data==="nxa:previewoff"||(!q&&message==="خروج از تست"));
    if(q&&!browseRequest&&!adminCmd&&!homeRequest&&!helpRequest&&!demo&&!unavailablePreview)return text("ignored");
    if(!allow(who.id,demo?45:12)){
      const bucket=buckets.get(who.id),t=now();
      // One lightweight acknowledgment per short interval, without lifting the
      // browse limit or making provider requests for throttled taps.
      if(bucket&&typeof q?.id==="string"&&/^[A-Za-z0-9_-]{1,128}$/.test(q.id)&&
          identity?.ok&&identity.key===e.CATALOG_TELEGRAM_BOT_TOKEN&&identity.expected===cfg.username&&
          freshClock(identity.at,t,30*60_000)&&!freshClock(bucket.noticeAt,t,8_000)){
        bucket.noticeAt=t;
        await answerCallbackQuery({TELEGRAM_BOT_TOKEN:e.CATALOG_TELEGRAM_BOT_TOKEN},q.id,
          "درخواست‌ها زیاد شد؛ کمی بعد دوباره امتحان کن.").catch(()=>{});
      }
      return text("limited");
    }
    if(!await checkIdentity(e,cfg.username))return text("identity unavailable",503);
    if(handled.has(upd.update_id))return text("duplicate");
    handled.set(upd.update_id,now());
    while(handled.size>MAX_UPDATES)handled.delete(handled.keys().next().value);
    const botEnv={TELEGRAM_BOT_TOKEN:e.CATALOG_TELEGRAM_BOT_TOKEN};
    if(unavailablePreview){
      if(q?.id)await answerCallbackQuery(botEnv,q.id).catch(()=>{});
      try{
        await sendProtectedMessage(botEnv,who.id,"🧪 محیط آزمایشی فعلاً در دسترس نیست. کاتالوگ فقط برای مشاهده باز است و سفارش واقعی ثبت نمی‌شود.");
      }catch{handled.delete(upd.update_id);return text("preview reply unavailable",503);}
      return text("ok");
    }
    if(demo){
      const onExit=async()=>{
        if(q?.id)await answerCallbackQuery(botEnv,q.id).catch(()=>{});
        await sendProtectedMessage(botEnv,who.id,homeBody,keyboard(operator,demo));
        return text("ok");
      };
      try{
        const bridged=await bridge.dispatch(req,e,upd,who,{verified:true,enter,exit,onExit});
        if(bridged){if(bridged.status>=500)handled.delete(upd.update_id);return bridged;}
      }catch{handled.delete(upd.update_id);return text("preview temporarily unavailable",503);}
    }
    if(q&&!browseRequest&&!adminCmd&&!homeRequest&&!helpRequest)return text("ignored");
    if(q?.id)await answerCallbackQuery(botEnv,q.id).catch(()=>{});
    if(adminCmd){
      let body="پنل مدیریت نکسورا | فقط‌خواندنی\nخرید، برداشت، انتقال وجه و ثبت سفارش واقعی غیرفعال است.";
      if(q||/^\/catalogstatus/i.test(message)){
        const [products,r]=await Promise.all([items(e).catch(()=>null),rateForOperator(e)]);
        const known=Array.isArray(products);
        const summary=known?"پگلو: "+countFa(products.length)+" محصول قابل نمایش، "+countFa(products.filter(p=>Number.isSafeInteger(p.stock)&&p.stock>0).length)+" با موجودی مثبت؛ داده ممکن است تا دو دقیقه قدمت داشته باشد.":"پگلو: موجودی تازه تأیید نشد.";
        const fx=r.status==="fresh"?"نوبیتکس: هر تتر "+formatToman(r.quote.irrPerUsdt)+" تومان (نرخ نمایشی؛ نه قیمت فاکتور).\nزمان داده: "+new Intl.DateTimeFormat("fa-IR",{timeZone:"Asia/Tehran",dateStyle:"short",timeStyle:"medium"}).format(Date.parse(r.quote.observedAt)):
          r.status==="off"?"نوبیتکس: بررسی فقط‌خواندنی یا واحد ریال هنوز تنظیم نشده.":"نوبیتکس: نرخ تازه تأیید نشد؛ نرخ حدسی نمایش داده نمی‌شود.";
        body+="\n\n"+summary+"\n"+fx;
      }
      try{await sendProtectedMessage(botEnv,who.id,body,statusMarkup(demo));}
      catch{handled.delete(upd.update_id);return text("operator reply unavailable",503);}
      return text("ok");
    }
    const reply=async(body,extra)=>{
      try{await sendMessage(botEnv,who.id,body,extra);return text("ok");}
      catch{handled.delete(upd.update_id);return text("catalog reply unavailable",503);}
    };
    if(helpRequest)return reply("ℹ️ راهنمای نکسورا\n\n۱. «محصولات» را بزن.\n۲. روی نام محصول بزن تا وضعیت موجودی آن را ببینی.\n۳. برای برگشت از دکمهٔ «صفحه اصلی» استفاده کن.\n\nاین نسخه دریافت وجه و ثبت سفارش ندارد؛ برای این ربات رسید یا اطلاعات بانکی نفرست.",buttons([[B(PRODUCTS,"nxc:0"),B(HOME,"nxc:home")]]));
    if(homeRequest||!browseRequest)return reply(homeBody,keyboard(operator,demo));
    let products;
    try{products=await items(e);}catch{}
    if(!products)return reply("⚪ موجودی تازه از تأمین‌کننده تأیید نشد. کمی بعد دوباره امتحان کن.",buttons([[B("🔄 تلاش دوباره","nxc:0"),B(HOME,"nxc:home")]]));
    const size=6,pages=Math.max(1,Math.ceil(products.length/size));
    if(card||legacyCard){
      let j=-1;
      if(card){
        const first=products.findIndex(x=>x.handle===card[1]);
        if(first>=0&&products.findLastIndex(x=>x.handle===card[1])===first)j=first;
      }else if(legacyCard[1]===await selectionKey(products)){
        j=Number(legacyCard[2]);
      }
      const item=products[j];
      if(!item)return reply("فهرست محصولات تغییر کرده. دوباره از فهرست انتخاب کن.",buttons([[B(PRODUCTS,"nxc:0"),B(HOME,"nxc:home")]]));
      return reply("✦ جزئیات محصول\n\n"+item.name+"\n"+stockLine(item.stock)+"\n\nموجودی ممکن است تا دو دقیقه پیش بررسی شده باشد. قیمت و خرید در این نسخه فعال نیست.",buttons([[B("‹ برگشت به فهرست","nxc:"+Math.floor(j/size)),B(HOME,"nxc:home")]]));
    }
    const i=Math.min(p?Number(p[1]):0,pages-1),start=i*size;
    const nav=[...(i>0?[B("‹ قبلی","nxc:"+(i-1))]:[]),...(i+1<pages?[B("بعدی ›","nxc:"+(i+1))]:[])];
    const tiles=products.slice(start,start+size).map(item=>[B(productLabel(item),"nxc:product:"+item.handle)]);
    return reply(["🛍️ محصولات نکسورا","صفحهٔ "+countFa(i+1)+" از "+countFa(pages),
      tiles.length?"روی نام محصول بزن تا جزئیات و موجودی‌اش را ببینی.\n🟢 موجود · 🔴 ناموجود · ⚪ نامشخص":"هیچ محصولی برای نمایش برنگشت."
    ].join("\n\n"),buttons([...tiles,...(nav.length?[nav]:[]),[B("نمایش دوباره","nxc:"+i),B(HOME,"nxc:home")]]));
  }};
}
export default createCatalogWorker();
