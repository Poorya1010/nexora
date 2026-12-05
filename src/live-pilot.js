const APP = "live-pilot";
const identity = "nexora-live-v1";
const ID = /^[1-9]\d{0,15}$/;
const INVOICE = /^nx1_[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const ITEM = /^[a-z0-9][a-z0-9_-]{0,40}$/;
const CHARGE = /^[\w-]{1,160}$/;
const TOKEN = /^\d{4,20}:[A-Za-z0-9_-]{20,100}$/;
const WEBHOOK = /^[A-Za-z0-9_-]{32,128}$/;
const methods = new Set(["getMe","getChatMember","sendMessage","sendInvoice","answerPreCheckoutQuery","refundStarPayment"]);
const ok = (text,status=200) => new Response(text,{status});
const changed = r => r.meta?.changes === 1;
const idStr = x => Number.isSafeInteger(x) && ID.test(String(x)) ? String(x) : "";
const hidden = e => e.APP_MODE===APP && TOKEN.test(e.LIVE_PILOT_BOT_TOKEN||"") &&
  WEBHOOK.test(e.LIVE_PILOT_WEBHOOK_SECRET||"") && !!e.LIVE_PILOT_DB && ID.test(e.LIVE_PILOT_BUYER||"") &&
  ID.test(e.LIVE_PILOT_ADMIN||"") && /^[a-z][a-z0-9_]{2,28}bot$/i.test(e.LIVE_PILOT_BOT_USERNAME||"");
const buys = e => e.LIVE_PILOT_OPEN==="YES" && e.LIVE_PILOT_ITEM_APPROVED==="YES" &&
  ITEM.test(e.LIVE_PILOT_SKU||"") && typeof e.LIVE_PILOT_TITLE==="string" && e.LIVE_PILOT_TITLE.trim().length>0 &&
  e.LIVE_PILOT_TITLE.length<=32 && /^\d{1,5}$/.test(e.LIVE_PILOT_XTR||"") &&
  Number(e.LIVE_PILOT_XTR)>0 && /^@[a-zA-Z0-9_]{5,32}$/.test(e.LIVE_PILOT_SUPPORT||"") &&
  typeof e.LIVE_PILOT_TERMS==="string" && e.LIVE_PILOT_TERMS.trim().length>=20 && e.LIVE_PILOT_TERMS.length<=2000 &&
  /^@[a-zA-Z0-9_]{5,32}$/.test(e.LIVE_PILOT_CHANNEL||"");
const auth = (x,y) => {
  if(typeof x!=="string"||x.length!==y.length) return false;
  let diff=0; for(let i=0;i<y.length;i++) diff|=x.charCodeAt(i)^y.charCodeAt(i); return diff===0;
};

export function createLivePilot({request=fetch,now=Date.now}={}) {
  let cache=null;
  async function telegram(env,method,data) {
    if(!hidden(env)||!methods.has(method)) throw new Error("telegram_disabled");
    const r=await request("https://api.telegram.org/bot"+env.LIVE_PILOT_BOT_TOKEN+"/"+method,{
      method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(data),redirect:"error",signal:AbortSignal.timeout(3300)
    });
    const v=await r.json().catch(()=>null);
    if(!r.ok||v?.ok!==true) throw new Error("telegram_request_failed");
    return v.result;
  }
  async function matchBot(env) {
    if(cache?.token===env.LIVE_PILOT_BOT_TOKEN && cache?.name===env.LIVE_PILOT_BOT_USERNAME && cache?.until>now()) return;
    const me=await telegram(env,"getMe",{});
    const actual=String(me?.username||"").toLowerCase();
    if(me?.is_bot!==true || actual!==env.LIVE_PILOT_BOT_USERNAME.toLowerCase() ||
      ["nexoratestbot","nexorashop1bot"].includes(actual)) throw new Error("unexpected_bot");
    cache={token:env.LIVE_PILOT_BOT_TOKEN,name:env.LIVE_PILOT_BOT_USERNAME,until:now()+120000};
  }
  const msg=(e,to,text)=>telegram(e,"sendMessage",{chat_id:Number(to),text,protect_content:true});
  async function termsRevision(e) {
    const bytes=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(e.LIVE_PILOT_TERMS||""));
    return Array.from(new Uint8Array(bytes),n=>n.toString(16).padStart(2,"0")).join("");
  }
  async function makeInvoice(e,buyer) {
    if(!buys(e)) return msg(e,buyer,"فروش فعلاً بسته است.");
    const revision=await termsRevision(e);
    if(!(await e.LIVE_PILOT_DB.prepare("SELECT 1 AS accepted FROM nexora_pilot_consents WHERE buyer=?1 AND revision=?2").bind(buyer,revision).first())?.accepted)
      return msg(e,buyer,"قبل از خرید، /terms را بخوان و با /acceptterms تأیید کن.");
    const member=await telegram(e,"getChatMember",{chat_id:e.LIVE_PILOT_CHANNEL,user_id:Number(buyer)});
    if(!["creator","administrator","member"].includes(member?.status)&&!(member?.status==="restricted"&&member?.is_member===true))
      return msg(e,buyer,"برای ثبت سفارش ابتدا عضو "+e.LIVE_PILOT_CHANNEL+" شو.");
    const db=e.LIVE_PILOT_DB,t=now(),invoice="nx1_"+crypto.randomUUID(),amount=Number(e.LIVE_PILOT_XTR),
      title=e.LIVE_PILOT_TITLE.trim();
    const results=await db.batch([
      db.prepare("UPDATE nexora_pilot_orders SET state='expired' WHERE buyer=?1 AND state='pending' AND expires_ms<?2").bind(buyer,t),
      db.prepare("INSERT OR IGNORE INTO nexora_pilot_orders(invoice,buyer,sku,title,amount_xtr,state,created_ms,expires_ms,terms_rev) VALUES(?1,?2,?3,?4,?5,'pending',?6,?7,?8)")
        .bind(invoice,buyer,e.LIVE_PILOT_SKU,title,amount,t,t+600000,revision)
    ]);
    if(!changed(results[1])) return msg(e,buyer,"سفارش باز است یا موجودی این مرحله تمام شده. برای وضعیت /order و برای پشتیبانی /paysupport را بزن.");
    // On uncertain invoice send, the row survives; do not send a second invoice.
    await telegram(e,"sendInvoice",{chat_id:Number(buyer),title,description:"سفارش خصوصی نکسورا؛ تحویل توسط پشتیبانی انجام می‌شود.",
      payload:invoice,provider_token:"",currency:"XTR",prices:[{label:title,amount}],start_parameter:"nexora_private"});
  }
  async function precheck(e,q) {
    if(typeof q.id!=="string"||q.id.length<1||q.id.length>200) return;
    let valid=false;
    const buyer=idStr(q.from?.id);
    if(buys(e)&& buyer===e.LIVE_PILOT_BUYER && q.currency==="XTR" && INVOICE.test(q.invoice_payload||"") &&
      Number.isSafeInteger(q.total_amount)&&q.total_amount===Number(e.LIVE_PILOT_XTR)){
      try {
        valid=changed(await e.LIVE_PILOT_DB.prepare(`UPDATE OR IGNORE nexora_pilot_orders SET state='prechecked',check_id=?1
          WHERE invoice=?2 AND buyer=?3 AND amount_xtr=?4 AND sku=?5 AND expires_ms>=?6 AND terms_rev=?7
          AND (state='pending' OR (state='prechecked' AND check_id=?1))`)
          .bind(q.id,q.invoice_payload,buyer,q.total_amount,e.LIVE_PILOT_SKU,now(),await termsRevision(e)).run());
      } catch { valid=false; }
    }
    await telegram(e,"answerPreCheckoutQuery",{pre_checkout_query_id:q.id,ok:valid,...(valid?{}:{error_message:"فاکتور معتبر نیست یا فروش متوقف شده است."})});
  }
  async function payment(e,x,buyer) {
    if(x.currency!=="XTR"||!Number.isSafeInteger(x.total_amount)||!INVOICE.test(x.invoice_payload||"")||
      typeof x.telegram_payment_charge_id!=="string"||!CHARGE.test(x.telegram_payment_charge_id)) return;
    const r=await e.LIVE_PILOT_DB.prepare(`UPDATE OR IGNORE nexora_pilot_orders SET state='paid',charge_id=?1,paid_ms=?2
      WHERE invoice=?3 AND buyer=?4 AND amount_xtr=?5 AND state='prechecked' AND check_id IS NOT NULL`)
      .bind(x.telegram_payment_charge_id,now(),x.invoice_payload,buyer,x.total_amount).run();
    if(!changed(r)) return;
    await Promise.allSettled([msg(e,buyer,"پرداخت ثبت شد. کد سفارش: "+x.invoice_payload+"\nوضعیت: /order"),
      msg(e,e.LIVE_PILOT_ADMIN,"سفارش پرداخت‌شدهٔ نکسورا: "+x.invoice_payload+"\nقبل از ثبت تحویل، کالا را از مسیر مجاز به همین خریدار تحویل بده.")]);
  }
  async function state(e,buyer) {
    const row=await e.LIVE_PILOT_DB.prepare("SELECT invoice,state,amount_xtr FROM nexora_pilot_orders WHERE buyer=?1 ORDER BY created_ms DESC LIMIT 1").bind(buyer).first();
    const labels={pending:"در انتظار پرداخت",prechecked:"در انتظار رسید قطعی تلگرام",paid:"پرداخت شد؛ در انتظار تحویل",fulfilled:"تحویل ثبت شد",refund_started:"بازپرداخت در انتظار نتیجه",refund_review:"بازپرداخت نیازمند بررسی",refunded:"بازپرداخت شد",expired:"منقضی"};
    await msg(e,buyer,row?"سفارش "+row.invoice+"\n"+row.amount_xtr+" Stars | "+labels[row.state]:"هنوز سفارشی ثبت نشده است.");
  }
  async function act(e,action,invoice) {
    if(!INVOICE.test(invoice||"")) return msg(e,e.LIVE_PILOT_ADMIN,"کد کامل سفارش را وارد کن.");
    const db=e.LIVE_PILOT_DB;
    const before=await db.prepare("SELECT buyer,charge_id,state FROM nexora_pilot_orders WHERE invoice=?1").bind(invoice).first();
    if(before?.state!=="paid"||!ID.test(before.buyer)||!CHARGE.test(before.charge_id||"")) return msg(e,e.LIVE_PILOT_ADMIN,"سفارش در وضعیت قابل اقدام نیست.");
    const target=action==="/refund"?"refund_started":"fulfilled";
    if(!changed(await db.prepare("UPDATE nexora_pilot_orders SET state=?1,finished_ms=?2 WHERE invoice=?3 AND state='paid'")
      .bind(target,now(),invoice).run()))return;
    if(target==="fulfilled") return msg(e,before.buyer,"تحویل سفارش "+invoice+" توسط پشتیبانی ثبت شد. /paysupport");
    let end="refund_review";
    try {
      if(await telegram(e,"refundStarPayment",{user_id:Number(before.buyer),telegram_payment_charge_id:before.charge_id})===true)end="refunded";
    }catch {} // Never repeat an ambiguous financial operation.
    await db.prepare("UPDATE nexora_pilot_orders SET state=?1 WHERE invoice=?2 AND state='refund_started'").bind(end,invoice).run();
    if(end==="refunded")await msg(e,before.buyer,"بازپرداخت سفارش "+invoice+" ثبت شد.");
    else await msg(e,e.LIVE_PILOT_ADMIN,"نتیجهٔ بازپرداخت نامعلوم است؛ بدون تطبیق تراکنش در تلگرام تلاش دوباره نکن.");
  }
  return {async fetch(req,e){
    const path=new URL(req.url).pathname;
    if(path==="/health"&&req.method==="GET")return Response.json({ok:true,mode:APP,checkoutConfigured:buys(e)&&hidden(e),supplierOrdersEnabled:false});
    if(path!=="/telegram/live-pilot"||req.method!=="POST")return ok("not found",404);
    if(!hidden(e))return ok("unavailable",503);
    if(!auth(req.headers.get("x-telegram-bot-api-secret-token"),e.LIVE_PILOT_WEBHOOK_SECRET))return ok("unauthorized",401);
    try {
      if(Number(req.headers.get("content-length")||"0")>64000)return ok("too large",413);
      const raw=await req.text(); if(raw.length>64000)return ok("too large",413);
      const u=JSON.parse(raw);
      const db=e.LIVE_PILOT_DB;
      if((await db.prepare("SELECT marker FROM nexora_live_identity WHERE id=1").first())?.marker!==identity)return ok("unavailable",503);
      await matchBot(e);
      if(u?.pre_checkout_query)await precheck(e,u.pre_checkout_query);
      else {
        const m=u?.message,who=idStr(m?.from?.id);
        if(!who||m.chat?.type!=="private"||idStr(m.chat?.id)!==who)return ok("ok");
        if(m.successful_payment){await payment(e,m.successful_payment,who);return ok("ok");}
        if(typeof m.text!=="string"||m.text.length>150)return ok("ok");
        const [cmd,arg,extra]=m.text.trim().split(/\s+/);
        if(who===e.LIVE_PILOT_ADMIN&&!extra&&["/refund","/confirmdelivery"].includes(cmd)){await act(e,cmd,arg);return ok("ok");}
        if(who!==e.LIVE_PILOT_BUYER)return ok("ok");
        if(cmd==="/start")await msg(e,who,"نسخهٔ خصوصی نکسورا\nخرید: /buy\nشرایط: /terms و تأیید: /acceptterms\nسفارش: /order\nپشتیبانی پرداخت: /paysupport");
        if(cmd==="/terms")await msg(e,who,buys(e)?e.LIVE_PILOT_TERMS+"\nاگر موافقی /acceptterms را بزن.":"فروش فعلاً بسته است.");
        if(cmd==="/acceptterms"&&buys(e)&&!arg){
          await db.prepare("INSERT OR IGNORE INTO nexora_pilot_consents VALUES(?1,?2,?3)").bind(who,await termsRevision(e),now()).run();
          await msg(e,who,"پذیرش شرایط ثبت شد. ادامه: /buy");
        }
        if(cmd==="/order")await state(e,who);
        if(cmd==="/buy"&&!arg)await makeInvoice(e,who);
        if(cmd==="/paysupport") {
          const handle=e.LIVE_PILOT_SUPPORT||"";
          await msg(e,who,/^@[a-zA-Z0-9_]{5,32}$/.test(handle)?"پشتیبانی پرداخت: "+handle:"راه ارتباطی پشتیبانی هنوز تنظیم نشده است.");
        }
      }
      return ok("ok");
    } catch {return ok("request not completed",500);}
  }};
}
export default createLivePilot();
