import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {DatabaseSync} from "node:sqlite";
import {createLivePilot} from "../src/live-pilot.js";

function fixture(options={}) {
  const sqlite=new DatabaseSync(":memory:"); let time=1800000000000;
  sqlite.exec(readFileSync(new URL("../live-migrations/0001_stars_pilot.sql",import.meta.url),"utf8"));
  const db={
    prepare(sql){
      const wrap=(v=[])=>{
        const stmt=()=>sqlite.prepare(sql);
        const b=Object.fromEntries(v.map((x,i)=>[String(i+1),x]));
        return {bind:(...args)=>wrap(args),first:()=>stmt().get(b),run:()=>({meta:stmt().run(b)})};
      };
      return wrap();
    },
    async batch(stmts){sqlite.exec("BEGIN");try{const r=stmts.map(s=>s.run());sqlite.exec("COMMIT");return r;}catch(e){sqlite.exec("ROLLBACK");throw e;}}
  };
  const env={APP_MODE:"live-pilot",LIVE_PILOT_OPEN:"YES",LIVE_PILOT_ITEM_APPROVED:"YES",LIVE_PILOT_SKU:"approved-item",LIVE_PILOT_TITLE:"Pilot",
    LIVE_PILOT_XTR:"10",LIVE_PILOT_SUPPORT:"@approvedsupport",LIVE_PILOT_CHANNEL:"@EXORA6",LIVE_PILOT_TERMS:"Approved pilot terms with refunds and delivery.",
    LIVE_PILOT_DB:db,LIVE_PILOT_BOT_TOKEN:"12345:"+"A".repeat(32),LIVE_PILOT_BOT_USERNAME:"NexoraPilotBot",
    LIVE_PILOT_WEBHOOK_SECRET:"S".repeat(40),LIVE_PILOT_BUYER:"100",LIVE_PILOT_ADMIN:"200"};
  const calls=[];
  const app=createLivePilot({now:()=>time,request:async (url,req)=>{
    const method=url.split("/").at(-1); calls.push([method,JSON.parse(req.body)]);
    if(options.fail?.includes(method)) throw new Error("transport uncertainty");
    return Response.json({ok:true,result:method==="getMe"?{username:options.username||env.LIVE_PILOT_BOT_USERNAME,is_bot:true}:
      method==="getChatMember"?{status:options.member||"member"}:true});
  }});
  const update=(body,secret=env.LIVE_PILOT_WEBHOOK_SECRET)=>app.fetch(new Request("https://example.test/telegram/live-pilot",{method:"POST",
    headers:{"x-telegram-bot-api-secret-token":secret},body:JSON.stringify(body)}),env);
  const msg=(from,text, extra={})=>update({message:{chat:{type:"private",id:from},from:{id:from},text,...extra}});
  const inv=()=>calls.find(([n])=>n==="sendInvoice")?.[1].payload;
  const pre=(patch={})=>update({pre_checkout_query:{id:"query",from:{id:100},currency:"XTR",total_amount:10,invoice_payload:inv(),...patch}});
  const paid=(patch={})=>msg(100,undefined,{successful_payment:{currency:"XTR",total_amount:10,invoice_payload:inv(),telegram_payment_charge_id:"charge",...patch}});
  return {env,update,msg,inv,pre,paid,calls,sqlite,advance:(ms)=>{time+=ms;},row:()=>sqlite.prepare("SELECT * FROM nexora_pilot_orders").get()};
}
test("wrong auth, wrong database and wrong bot cannot create invoices",async()=>{
  const f=fixture({username:"NexoraShop1Bot"});
  assert.equal((await f.update({},"wrong")).status,401);
  assert.equal(f.calls.length,0);
  assert.equal((await f.msg(100,"/buy")).status,500);
  assert.equal(f.inv(),undefined);
  f.sqlite.exec("UPDATE nexora_live_identity SET marker='sandbox'");
  assert.equal((await f.msg(100,"/buy")).status,503);
});
test("membership, authorization and release switch are enforced",async()=>{
  const f=fixture({member:"left"});
  await f.msg(300,"/buy"); assert.equal(f.inv(),undefined);
  await f.msg(100,"/acceptterms"); await f.msg(100,"/buy"); assert.equal(f.inv(),undefined);
  f.env.LIVE_PILOT_OPEN="NO"; await f.msg(100,"/buy");
  assert.equal(f.calls.filter(([k])=>k==="getChatMember").length,1);
});
test("invoice, exact precheck, payment replay, private state and authorized delivery",async()=>{
  const f=fixture(); await f.msg(100,"/buy"); assert.equal(f.inv(),undefined);
  await f.msg(100,"/acceptterms"); await f.msg(100,"/buy"); await f.msg(100,"/buy");
  assert.equal(f.calls.filter(([k])=>k==="sendInvoice").length,1);
  await f.paid(); assert.equal(f.row().state,"pending");
  await f.pre({from:{id:101}}); await f.pre({total_amount:1}); await f.pre({currency:"USD"});
  assert.equal(f.row().state,"pending");
  await f.pre(); await f.pre({id:"other-check"}); assert.equal(f.row().check_id,"query");
  f.env.LIVE_PILOT_OPEN="NO";
  await f.paid({total_amount:1}); assert.equal(f.row().state,"prechecked");
  await f.paid(); await f.paid(); assert.equal(f.row().state,"paid");
  assert.equal(f.calls.filter(([k,v])=>k==="sendMessage"&&v.text.startsWith("پرداخت ثبت شد")).length,1);
  await f.msg(100,"/confirmdelivery "+f.inv()); assert.equal(f.row().state,"paid");
  await f.msg(200,"/confirmdelivery "+f.inv()); assert.equal(f.row().state,"fulfilled");
  await f.msg(200,"/refund "+f.inv()); assert.ok(!f.calls.some(([k])=>k==="refundStarPayment"));
});
test("one refund after paid, uncertain response never retried",async()=>{
  for(const uncertain of [false,true]){
    const f=fixture({fail:uncertain?["refundStarPayment"]:[]});
    await f.msg(100,"/acceptterms"); await f.msg(100,"/buy"); await f.pre(); await f.paid(); await f.msg(200,"/refund "+f.inv()); await f.msg(200,"/refund "+f.inv());
    assert.equal(f.row().state,uncertain?"refund_review":"refunded");
    assert.equal(f.calls.filter(([k])=>k==="refundStarPayment").length,1);
  }
});
test("expired invoice is rejected; lost invoice reply cannot immediately duplicate",async()=>{
  const f=fixture({fail:["sendInvoice"]}); await f.msg(100,"/acceptterms");
  assert.equal((await f.msg(100,"/buy")).status,500);
  await f.msg(100,"/buy"); assert.equal(f.calls.filter(([k])=>k==="sendInvoice").length,1);
  f.advance(600001); await f.pre(); assert.equal(f.calls.at(-1)[1].ok,false);
  await f.msg(100,"/buy");
  assert.equal(f.sqlite.prepare("SELECT COUNT(*) AS n FROM nexora_pilot_orders WHERE state='expired'").get().n,1);
});

test("terms revision invalidates consent and one pilot SKU cannot be resold after fulfillment",async()=>{
  const f=fixture(); await f.msg(100,"/acceptterms");
  f.env.LIVE_PILOT_TERMS+=" Updated conditions.";
  await f.msg(100,"/buy"); assert.equal(f.inv(),undefined);
  await f.msg(100,"/acceptterms"); await f.msg(100,"/buy"); await f.pre(); await f.paid();
  await f.msg(200,"/confirmdelivery "+f.inv()); await f.msg(100,"/buy");
  assert.equal(f.calls.filter(([k])=>k==="sendInvoice").length,1);
});
