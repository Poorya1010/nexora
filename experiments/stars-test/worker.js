// Isolated experiment. Never included in the running NEXORA bot's bundle.
const HOST="https://api.telegram.org";
const ALLOWED=new Set(["sendInvoice","answerPreCheckoutQuery","refundStarPayment","sendMessage"]);
const INVOICE=/^xtrtest_[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const ID=/^[1-9]\d{0,15}$/;
const reply=(s,status=200)=>new Response(s,{status});
const owner=(env,id)=>ID.test(String(id))&&String(env.STARS_TESTER_IDS||"").split(",").map(x=>x.trim()).includes(String(id));
const active=env=>env.APP_MODE==="stars-test"&&env.STARS_TEST_ENABLED==="YES"&&!!env.STARS_TEST_DB
  && /^\d{4,20}:[A-Za-z0-9_-]{20,100}$/.test(env.STARS_TEST_BOT_TOKEN||"")
  && /^[A-Za-z0-9_-]{24,128}$/.test(env.STARS_TEST_WEBHOOK_SECRET||"");
export function createStarsTestWorker({fetchImpl=fetch,now=Date.now}={}) {
  async function call(env,method,body) {
    if(!active(env)||!ALLOWED.has(method))throw new Error("TEST_TRANSPORT_BLOCKED");
    const r=await fetchImpl(HOST+"/bot"+env.STARS_TEST_BOT_TOKEN+"/test/"+method,{method:"POST",
      headers:{"content-type":"application/json"},body:JSON.stringify(body),redirect:"error",signal:AbortSignal.timeout(4500)});
    const result=await r.json().catch(()=>null);
    if(!r.ok||result?.ok!==true)throw new Error("TEST_TELEGRAM_REQUEST_FAILED");
    return result.result;
  }
  const msg=(env,who,text)=>call(env,"sendMessage",{chat_id:Number(who),text,protect_content:true});
  async function invoice(env,who) {
    const db=env.STARS_TEST_DB;
    const time=now(), payload="xtrtest_"+crypto.randomUUID();
    // Bound the tester's retries even if Telegram returns an ambiguous error.
    const add=await db.prepare(`INSERT INTO stars_test_invoices(id,actor,xtr,status,created_ms,expires_ms)
      SELECT ?1,?2,5,'pending',?3,?4 WHERE NOT EXISTS(SELECT 1 FROM stars_test_invoices WHERE actor=?2 AND created_ms>?5)`)
      .bind(payload,who,time,time+300000,time-30000).run();
    if(!Number(add.meta?.changes))return msg(env,who,"برای فاکتور آزمایشی بعدی ۳۰ ثانیه صبر کن.");
    return call(env,"sendInvoice",{chat_id:Number(who),title:"نکسورا | فاکتور تست Stars",description:"فقط در Test Server تلگرام؛ هیچ پول واقعی جابه‌جا نمی‌شود.",
      payload,provider_token:"",currency:"XTR",prices:[{label:"نمونهٔ تست",amount:5}],start_parameter:"stars_test_only"});
  }
  async function precheck(env,q) {
    if(typeof q.id!=="string")return;
    const t=now();
    if(!owner(env,q.from?.id)||q.currency!=="XTR"||!INVOICE.test(q.invoice_payload)||q.total_amount!==5)
      return call(env,"answerPreCheckoutQuery",{pre_checkout_query_id:q.id,ok:false,error_message:"این فاکتور آزمایشی معتبر نیست."});
    const result=await env.STARS_TEST_DB.prepare(`UPDATE stars_test_invoices SET status='prechecked',checked_ms=?1
      WHERE id=?2 AND actor=?3 AND expires_ms>=?1 AND status IN ('pending','prechecked') AND xtr=?4`)
      .bind(t,q.invoice_payload,String(q.from.id),q.total_amount).run();
    const ok=Number(result.meta?.changes)===1;
    return call(env,"answerPreCheckoutQuery",{pre_checkout_query_id:q.id,ok,...(ok?{}:{error_message:"فاکتور آزمایشی منقضی یا استفاده شده است."})});
  }
  async function paid(env,m,who) {
    const x=m.successful_payment, db=env.STARS_TEST_DB;
    if(x.currency!=="XTR"||x.total_amount!==5||!INVOICE.test(x.invoice_payload)||typeof x.telegram_payment_charge_id!=="string"||
      !/^[A-Za-z0-9_-]{1,160}$/.test(x.telegram_payment_charge_id))return;
    const shortage=env.STARS_TEST_SHORTAGE_AFTER_PAY==="YES";
    const next=shortage?"refund_started":"fulfilled";
    const r=await db.prepare(`UPDATE OR IGNORE stars_test_invoices SET status=?1,charge_id=?2
      WHERE id=?3 AND actor=?4 AND status='prechecked' AND xtr=?5 AND checked_ms IS NOT NULL`)
      .bind(next,x.telegram_payment_charge_id,x.invoice_payload,who,x.total_amount).run();
    if(!Number(r.meta?.changes))return; // exact charge and invoice can settle once
    if(!shortage)return msg(env,who,"✅ پرداخت Test Server ثبت شد. کد تست تو: TEST-ONLY-"+x.invoice_payload.slice(-8));
    let state="refunded";
    try{
      const ok=await call(env,"refundStarPayment",{user_id:Number(who),telegram_payment_charge_id:x.telegram_payment_charge_id});
      if(ok!==true)state="refund_review";
    }catch{state="refund_review";} // do not retry an uncertain payment automatically
    await db.prepare("UPDATE stars_test_invoices SET status=?1 WHERE id=?2 AND status='refund_started'").bind(state,x.invoice_payload).run();
    return msg(env,who,state==="refunded"?"موجودی نمونه پس از پرداخت تمام شد. Stars آزمایشی به همان تلگرام برگردانده شد.":"موجودی نمونه تمام شد؛ بازپرداخت آزمایشی نیاز به بررسی دارد. هیچ برداشت نقدی انجام نمی‌شود.");
  }
  return {async fetch(request,env){
    if(new URL(request.url).pathname!=="/telegram/stars-test-webhook"||request.method!=="POST")return reply("not found",404);
    if(!active(env))return reply("test worker disabled",503);
    if(request.headers.get("x-telegram-bot-api-secret-token")!==env.STARS_TEST_WEBHOOK_SECRET)return reply("unauthorized",401);
    try{
      const update=await request.json();
      if(update?.pre_checkout_query)await precheck(env,update.pre_checkout_query);
      else {
        const m=update?.message,who=String(m?.from?.id??"");
        if(m?.chat?.type==="private"&&String(m.chat.id)===who&&owner(env,who)){
          if(m.successful_payment)await paid(env,m,who);
          else if(m.text==="/starsdemo")await invoice(env,who);
        }
      }
      return reply("ok");
    }catch {return reply("test request could not be completed",500);}
  }};
}
export default createStarsTestWorker();
