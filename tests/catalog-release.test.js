import test from "node:test";
import assert from "node:assert/strict";
import {createCatalogWorker} from "../src/catalog-index.js";
import {fetchLivePagluCatalog,readFreshLivePagluCatalog} from "../src/core/live-paglu-catalog.js";
import sandbox from "../src/index.js";
const N=1_798_000_000_000;
const env={APP_MODE:"catalog",LIVE_CATALOG_PUBLIC_APPROVAL:"YES",
  LIVE_PAGLU_READONLY_API_KEY:"fixture-distinct-catalog-secret",CATALOG_TELEGRAM_BOT_TOKEN:"1234567:fixture-catalog_token-example",
  CATALOG_TELEGRAM_WEBHOOK_SECRET:"fixture-webhook-secret-example",CATALOG_TELEGRAM_USERNAME:"NexoraCatalogBot"};

function testSetup(t,extras={}){
  let now=N,items=0,me=0,reply=[];
  const e={...env,...extras};
  t.mock.method(globalThis,"fetch",async (u,o)=>{
    const x=new URL(u);
    if(x.hostname==="lootpaglu.in"){
      items++;
      assert.equal(x.pathname,"/api/v1/products");assert.equal(o.method,"GET");assert.equal(o.redirect,"manual");
      assert.equal(o.headers["X-API-Key"],env.LIVE_PAGLU_READONLY_API_KEY);
      return Response.json({status:"ok",services:[
        {service_id:"p",name:"One Month [brand] https://untrusted.invalid",available_stock:"1",price:"private-price"},
        {service_id:"zero",name:"Sold out",available_stock:0},
        {service_id:"unknown",name:"Unknown",available_stock:null},
        {service_id:"reflected",name:e.LIVE_PAGLU_READONLY_API_KEY,available_stock:200}
      ]});
    }
    assert.equal(x.hostname,"api.telegram.org");
    assert.ok(x.pathname.startsWith("/bot"+env.CATALOG_TELEGRAM_BOT_TOKEN+"/"));
    const method=x.pathname.split("/").at(-1);
    assert.ok(["getMe","answerCallbackQuery","sendMessage"].includes(method));
    if(method==="getMe")me++;
    if(method==="sendMessage")reply.push(JSON.parse(o.body));
    return Response.json({ok:true,result:method==="getMe"?{username:e.fakeBot??env.CATALOG_TELEGRAM_USERNAME,is_bot:true}:{message_id:reply.length}});
  });
  const w=createCatalogWorker({now:()=>now});
  const webhook=(update,{override=e,auth=e.CATALOG_TELEGRAM_WEBHOOK_SECRET}={})=>w.fetch(new Request("https://catalog.invalid/telegram/webhook",{method:"POST",headers:{"X-Telegram-Bot-Api-Secret-Token":auth},body:JSON.stringify(update)}),override);
  const privateMsg=(id,text="/catalog",chat={id:1,type:"private"})=>({update_id:id,message:{text,chat,from:{id:1}}});
  return {e,w,webhook,privateMsg,reply,counts:()=>[me,items],advance:x=>{now+=x;}};
}
test("dedicated catalog reads Paglu once, displays available/zero/unknown, and cannot order",async t=>{
  const f=testSetup(t);
  const health=await f.w.fetch(new Request("https://catalog.invalid/health"),f.e);
  assert.deepEqual(await health.json(),{ok:true,mode:"catalog_only",catalogApproved:true,telegramConfigured:true,checkoutEnabled:false,realOrdersEnabled:false,withdrawalsEnabled:false});
  assert.equal((await f.webhook(f.privateMsg(1))).status,200);
  assert.equal((await f.webhook(f.privateMsg(1))).status,200);
  assert.equal((await f.webhook(f.privateMsg(2,"/buy anything"))).status,200);
  const display=f.reply[0];
  assert.match(display.text,/One Month/);assert.match(display.text,/موجود نیست/);assert.match(display.text,/موجودی گزارش نشده/);
  assert.doesNotMatch(JSON.stringify(f.reply),/untrusted.invalid|private-price|fixture-distinct|NEXORA-TEST|شماره کارت/);
  assert.ok(display.reply_markup.inline_keyboard.flat().every(b=>b.callback_data.startsWith("nxc:")));
  assert.match(display.text,/دو دقیقه/);
  const replay=display.reply_markup.inline_keyboard.at(-1)[0];
  assert.equal(replay.text,"نمایش دوباره");
  await f.webhook({update_id:30,callback_query:{id:"q-replay",data:replay.callback_data,from:{id:1},message:{chat:{id:1,type:"private"}}}});
  assert.deepEqual(f.counts(),[1,1]);
  f.advance(121000);await f.webhook(f.privateMsg(3));assert.deepEqual(f.counts(),[1,2]);
});
test("private authorization, exact bot identity and dedicated credentials are required",async t=>{
  const f=testSetup(t,{fakeBot:"NexoraTestBot"});
  assert.equal((await f.webhook(f.privateMsg(1),{auth:"invalid"})).status,401);
  assert.equal((await f.webhook(f.privateMsg(2),{override:{...f.e,LIVE_CATALOG_PUBLIC_APPROVAL:"NO"}})).status,503);
  assert.equal((await f.webhook(f.privateMsg(3),{override:{...f.e,TELEGRAM_BOT_TOKEN:env.CATALOG_TELEGRAM_BOT_TOKEN}})).status,503);
  assert.equal((await f.webhook(f.privateMsg(4),{override:{...f.e,PAGLU_READONLY_API_KEY:env.LIVE_PAGLU_READONLY_API_KEY}})).status,503);
  assert.equal((await f.webhook(f.privateMsg(5,"/catalog",{id:-100,type:"supergroup"}))).status,200);
  assert.deepEqual(f.counts(),[0,0]);
  assert.equal((await f.webhook(f.privateMsg(6))).status,503);
  assert.deepEqual(f.counts(),[1,0]);
  assert.equal(f.reply.length,0);
});
test("old Worker never starts real checkout when flags or catalog mode are set on it",async()=>{
  for(const scope of [{APP_MODE:"live",LIVE_MODE_APPROVED:"YES"},{APP_MODE:"catalog",LIVE_CATALOG_PUBLIC_APPROVAL:"YES"}]){
    const r=await sandbox.fetch(new Request("https://worker.invalid/health"),scope);
    assert.equal(r.status,503);
    assert.match((await r.json()).error,/LIVE_MODE_NOT_APPROVED|CATALOG_REQUIRES_DEDICATED_WORKER/);
  }
});
test("inventory authorization rejects fake/stale snapshots, supplier errors and redirects",async()=>{
  const base={reserveSlot:async()=>{},now:()=>N};
  for(const fetchImpl of [async()=>new Response("bad"),async()=>Response.json({status:"error",services:[]}),async()=>({status:200,redirected:true,url:"https://elsewhere.invalid/"})]){
    const a=await fetchLivePagluCatalog(env,{...base,fetchImpl});
    assert.equal(a.ok,false);assert.doesNotMatch(JSON.stringify(a),/fixture-distinct/);
  }
  const b=await fetchLivePagluCatalog(env,{...base,fetchImpl:async()=>Response.json({status:"ok",services:[]})});
  assert.equal(b.ok,true);
  assert.equal(readFreshLivePagluCatalog(b.snapshot,N+121000),null);
  assert.equal(readFreshLivePagluCatalog({...b.snapshot},N),null);
});
