import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import {readFileSync} from "node:fs";
import {createStarsTestWorker} from "../experiments/stars-test/worker.js";

function fixture(t) {
  const sql=new DatabaseSync(":memory:");t.after(()=>sql.close());
  sql.exec(readFileSync(new URL("../experiments/stars-test/schema.sql",import.meta.url),"utf8"));
  const DB={prepare(q){
    const s=sql.prepare(q);return {bind(...v){return {run:async()=>({meta:s.run(Object.fromEntries(v.map((x,i)=>[String(i+1),x])))})};}};
  }};
  const env={APP_MODE:"stars-test",STARS_TEST_ENABLED:"YES",STARS_TEST_DB:DB,STARS_TESTER_IDS:"1",
    STARS_TEST_WEBHOOK_SECRET:"fixture-webhook-secret-stars-test-only",STARS_TEST_BOT_TOKEN:"1234567:aaaaaaaaaaaaaaaaaaaaaaaaaaa"};
  const seen=[]; let now=Date.now(), broken=false;
  const worker=createStarsTestWorker({now:()=>now,fetchImpl:async(url,opts)=>{
    const dest=new URL(url);
    assert.equal(dest.hostname,"api.telegram.org");
    assert.ok(dest.pathname.includes("/test/"));
    const method=dest.pathname.split("/").at(-1);
    seen.push({method,body:JSON.parse(opts.body)});
    if(method==="refundStarPayment"&&broken)throw new Error("transport uncertain");
    return Response.json({ok:true,result:true});
  }});
  const send=(update,secret=env.STARS_TEST_WEBHOOK_SECRET)=>worker.fetch(new Request("https://unit.invalid/telegram/stars-test-webhook",
    {method:"POST",headers:{"x-telegram-bot-api-secret-token":secret},body:JSON.stringify(update)}),env);
  const text=(s,id=1)=>({message:{chat:{type:"private",id},from:{id},text:s}});
  const charge=(payload,id="charge_1",available=5)=>({message:{chat:{type:"private",id:1},from:{id:1},
    successful_payment:{invoice_payload:payload,total_amount:available,currency:"XTR",telegram_payment_charge_id:id}}});
  const check=(payload,total=5,id=1)=>({pre_checkout_query:{id:"pc1",from:{id},currency:"XTR",invoice_payload:payload,total_amount:total}});
  return {sql,env,seen,send,text,charge,check,advance:m=>{now+=m;},breakRefund:()=>{broken=true;}};
}
test("official Stars test transport validates owner, payload, currency and expiry; payment and delivery at most once",async t=>{
  const {sql,env,seen,send,text,charge,check,advance}=fixture(t);
  env.APP_MODE="sandbox";
  assert.equal((await send(text("/starsdemo"))).status,503);
  env.APP_MODE="stars-test";
  assert.equal((await send(text("/starsdemo"),"wrong")).status,401);
  assert.equal((await send(text("/starsdemo",2))).status,200);
  assert.equal(seen.length,0);
  await send(text("/starsdemo"));
  const inv=seen.at(-1);
  assert.equal(inv.method,"sendInvoice"); assert.equal(inv.body.currency,"XTR");
  const p=inv.body.payload;
  await send(charge(p)); assert.equal(seen.length,1);
  await send(check(p,5,2)); assert.equal(seen.at(-1).body.ok,false);
  await send(check(p,50)); assert.equal(seen.at(-1).body.ok,false);
  await send(check(p)); assert.equal(seen.at(-1).body.ok,true);
  await send(charge(p,"charge_private",123));
  await Promise.all([send(charge(p,"charge_private")),send(charge(p,"charge_private"))]);
  assert.equal(sql.prepare("SELECT status FROM stars_test_invoices").get().status,"fulfilled");
  assert.equal(seen.filter(x=>x.method==="sendMessage"&&x.body.text.includes("TEST-ONLY-")).length,1);
  assert.doesNotMatch(JSON.stringify(seen),/charge_private/);
  advance(31000);
  await send(text("/starsdemo")); const next=seen.at(-1).body.payload;
  advance(310000); await send(check(next)); assert.equal(seen.at(-1).body.ok,false);
});
test("confirmed post-payment shortage refunds only through test endpoint; uncertain replies never double-send",async t=>{
  const {sql,env,seen,send,text,charge,check,advance,breakRefund}=fixture(t);
  env.STARS_TEST_SHORTAGE_AFTER_PAY="YES";
  await send(text("/starsdemo")); const p=seen.at(-1).body.payload; await send(check(p));
  await Promise.all([send(charge(p,"ref_1")),send(charge(p,"ref_1"))]);
  assert.equal(sql.prepare("SELECT status FROM stars_test_invoices WHERE id=?").get(p).status,"refunded");
  assert.equal(seen.filter(x=>x.method==="refundStarPayment").length,1);
  advance(40000);
  breakRefund();
  await send(text("/starsdemo")); const other=seen.at(-1).body.payload; await send(check(other));
  await send(charge(other,"ref_2")); await send(charge(other,"ref_2"));
  assert.equal(sql.prepare("SELECT status FROM stars_test_invoices WHERE id=?").get(other).status,"refund_review");
  assert.equal(seen.filter(x=>x.method==="refundStarPayment").length,2);
});
