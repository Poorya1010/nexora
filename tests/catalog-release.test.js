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
  let now=N,items=0,me=0,fx=0,reply=[],answers=[],drop=false,servicesOverride=null;
  const e={...env,...extras};
  t.mock.method(globalThis,"fetch",async (u,o)=>{
    const x=new URL(u);
    if(x.hostname==="lootpaglu.in"){
      items++;
      assert.equal(x.pathname,"/api/v1/products");assert.equal(o.method,"GET");assert.equal(o.redirect,"manual");
      assert.equal(o.headers["X-API-Key"],env.LIVE_PAGLU_READONLY_API_KEY);
      return Response.json({status:"ok",services:servicesOverride??[
        {service_id:"p",name:"One Month [brand] https://untrusted.invalid",available_stock:"1",price:"private-price"},
        {service_id:"zero",name:"Sold out",available_stock:0},
        {service_id:"unknown",name:"Unknown",available_stock:null},
        {service_id:"reflected",name:e.LIVE_PAGLU_READONLY_API_KEY,available_stock:200}
      ]});
    }
    if(x.hostname==="apiv2.nobitex.ir"){
      fx++;
      assert.equal(x.pathname,"/v3/orderbook/USDTIRT");
      assert.equal(o.method,"GET");assert.equal(o.redirect,"manual");assert.equal(o.credentials,"omit");
      assert.deepEqual(Object.keys(o.headers).sort(),["Accept","Cache-Control"]);
      return Response.json({status:"ok",lastUpdate:now-(e.nobitexAge??0),asks:[["1431005","1"]],bids:[]});
    }
    assert.equal(x.hostname,"api.telegram.org");
    assert.ok(x.pathname.startsWith("/bot"+env.CATALOG_TELEGRAM_BOT_TOKEN+"/"));
    const method=x.pathname.split("/").at(-1);
    assert.ok(["getMe","answerCallbackQuery","sendMessage"].includes(method));
    if(method==="getMe")me++;
    if(method==="answerCallbackQuery")answers.push(JSON.parse(o.body));
    if(method==="sendMessage"){if(drop){drop=false;return Response.json({ok:false},{status:503});} reply.push(JSON.parse(o.body));}
    return Response.json({ok:true,result:method==="getMe"?{username:e.fakeBot??env.CATALOG_TELEGRAM_USERNAME,is_bot:true}:{message_id:reply.length}});
  });
  const w=createCatalogWorker({now:()=>now});
  const webhook=(update,{override=e,auth=e.CATALOG_TELEGRAM_WEBHOOK_SECRET}={})=>w.fetch(new Request("https://catalog.invalid/telegram/webhook",{method:"POST",headers:{"X-Telegram-Bot-Api-Secret-Token":auth},body:JSON.stringify(update)}),override);
  const privateMsg=(id,text="/catalog",chat={id:1,type:"private"})=>({update_id:id,message:{text,chat,from:{id:1}}});
  return {e,w,webhook,privateMsg,reply,answers,setProducts:x=>{servicesOverride=x;},dropNext:()=>{drop=true;},fxCount:()=>fx,counts:()=>[me,items],advance:x=>{now+=x;}};
}
test("dedicated catalog reads Paglu once, displays available/zero/unknown, and cannot order",async t=>{
  const f=testSetup(t);
  const health=await f.w.fetch(new Request("https://catalog.invalid/health"),f.e);
  assert.deepEqual(await health.json(),{ok:true,mode:"catalog_only",catalogApproved:true,telegramConfigured:true,checkoutEnabled:false,realOrdersEnabled:false,withdrawalsEnabled:false});
  assert.equal((await f.webhook(f.privateMsg(1))).status,200);
  assert.equal((await f.webhook(f.privateMsg(1))).status,200);
  assert.equal((await f.webhook(f.privateMsg(2,"/buy anything"))).status,200);
  const display=f.reply[0];
  assert.match(display.text,/ناموجود/);assert.match(display.text,/نامشخص/);
  const names=display.reply_markup.inline_keyboard.flat().map(b=>b.text).join(" ");
  assert.match(names,/🟢 One Month/);assert.match(names,/🔴 Sold out/);assert.match(names,/⚪ Unknown/);
  assert.doesNotMatch(JSON.stringify(f.reply),/untrusted.invalid|private-price|fixture-distinct|NEXORA-TEST|شماره کارت/);
  assert.ok(display.reply_markup.inline_keyboard.flat().every(b=>b.callback_data.startsWith("nxc:")));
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

test("operator-only status checks Paglu and public Nobitex without credentials or checkout",async t=>{
  const f=testSetup(t,{CATALOG_OPERATOR_TELEGRAM_ID:"1",CATALOG_NOBITEX_READONLY:"YES",CATALOG_NOBITEX_ORDERBOOK_UNIT:"IRR"});
  const outsider=f.privateMsg(1,"/catalogstatus",{id:2,type:"private"}); outsider.message.from.id=2;
  await f.webhook(outsider);
  await f.webhook(f.privateMsg(2,"/catalogstatus",{id:-123,type:"supergroup"}));
  assert.deepEqual(f.counts(),[0,0]);assert.equal(f.fxCount(),0);assert.equal(f.reply.length,0);
  await f.webhook(f.privateMsg(3,"/admin"));
  assert.match(f.reply[0].text,/پنل مدیریت نکسورا/);assert.equal(f.reply[0].protect_content,true);
  assert.equal(f.fxCount(),0);
  await f.webhook({update_id:4,callback_query:{id:"owner-status",from:{id:1},message:{chat:{id:1,type:"private"}},data:"nxa:status"}});
  assert.equal(f.fxCount(),1);assert.deepEqual(f.counts(),[1,1]);
  assert.match(f.reply[1].text,/۱۴۳٬۱۰۰٫۵ تومان/);assert.match(f.reply[1].text,/با موجودی مثبت/);
  assert.equal(f.reply[1].protect_content,true);
  assert.doesNotMatch(JSON.stringify(f.reply),/fixture-distinct|private-price|شماره کارت/);
  await f.webhook(f.privateMsg(5,"/catalogstatus"));
  assert.equal(f.fxCount(),1);
});
test("status checks stay read-only and fail closed for absent units and stale data",async t=>{
  const f=testSetup(t,{CATALOG_OPERATOR_TELEGRAM_ID:"1",CATALOG_NOBITEX_READONLY:"YES",nobitexAge:130000});
  await f.webhook(f.privateMsg(1,"/catalogstatus"));
  assert.equal(f.fxCount(),0);assert.match(f.reply[0].text,/هنوز تنظیم نشده/);
  await f.webhook(f.privateMsg(2,"/catalogstatus"),{override:{...f.e,CATALOG_NOBITEX_ORDERBOOK_UNIT:"IRR"}});
  assert.equal(f.fxCount(),1);assert.match(f.reply[1].text,/نرخ تازه تأیید نشد/);
  assert.doesNotMatch(f.reply[1].text,/۱۴۳٬۱۰۰/);
});

test("start has a persistent home keyboard and cards expose only current safe product details",async t=>{
  const f=testSetup(t);
  const tap=(id,data)=>f.webhook({update_id:id,callback_query:{id:"q-"+id,data,from:{id:1},message:{chat:{id:1,type:"private"}}}});
  await f.webhook(f.privateMsg(1,"/start"));
  assert.deepEqual(f.reply[0].reply_markup.keyboard.flat().map(x=>x.text),["🛍️ محصولات","ℹ️ راهنمای خرید","🏠 صفحه اصلی"]);
  assert.equal(f.reply[0].reply_markup.is_persistent,true);
  assert.deepEqual(f.counts(),[1,0]);
  await f.webhook(f.privateMsg(2,"🛍️ محصولات"));
  const button=f.reply[1].reply_markup.inline_keyboard[0][0];
  assert.ok(new TextEncoder().encode(button.callback_data).length<=64);
  await tap(3,button.callback_data);
  assert.match(f.reply[2].text,/جزئیات محصول/);assert.match(f.reply[2].text,/One Month/);assert.match(f.reply[2].text,/موجود:/);
  assert.doesNotMatch(JSON.stringify(f.reply),/untrusted.invalid|private-price|fixture-distinct|شماره کارت/);
  await tap(4,"nxc:item:0000000000000000:0");
  assert.match(f.reply[3].text,/فهرست محصولات تغییر کرده/);
  await tap(5,"nxc:home");
  assert.equal(f.reply[4].reply_markup.is_persistent,true);
  await f.webhook(f.privateMsg(6,"ℹ️ راهنمای خرید"));
  assert.match(f.reply[5].text,/رسید یا اطلاعات بانکی نفرست/);
});
test("transient catalog send failure allows the same Telegram update to retry",async t=>{
  const f=testSetup(t);f.dropNext();
  assert.equal((await f.webhook(f.privateMsg(1,"/start"))).status,503);
  assert.equal((await f.webhook(f.privateMsg(1,"/start"))).status,200);
  assert.equal(f.reply.length,1);
});

test("a previous product button stays accurate when refreshed stock and ordering change",async t=>{
  const f=testSetup(t);
  const tap=(id,data)=>f.webhook({update_id:id,callback_query:{id:"q-"+id,data,from:{id:1},message:{chat:{id:1,type:"private"}}}});
  await f.webhook(f.privateMsg(1));
  const card=f.reply[0].reply_markup.inline_keyboard[0][0].callback_data;
  assert.match(card,/^nxc:product:[a-f0-9]{24}$/);
  f.setProducts([{service_id:"zero",name:"Now In Stock",available_stock:5},
    {service_id:"p",name:"One Month",available_stock:0}]);
  f.advance(121000);
  await tap(2,card);
  assert.match(f.reply.at(-1).text,/One Month/);
  assert.match(f.reply.at(-1).text,/ناموجود/);
  assert.doesNotMatch(f.reply.at(-1).text,/Now In Stock/);
  f.setProducts([{service_id:"new-id",name:"One Month",available_stock:5}]);
  f.advance(121000);
  await tap(3,card);
  assert.match(f.reply.at(-1).text,/فهرست محصولات تغییر کرده/);
  assert.doesNotMatch(f.reply.at(-1).text,/جزئیات محصول/);
});

test("rate-limited navigation gets a bounded retry message without calling the supplier",async t=>{
  const f=testSetup(t);
  const tap=(id,data)=>f.webhook({update_id:id,callback_query:{id:"q-"+id,data,from:{id:1},message:{chat:{id:1,type:"private"}}}});
  for(let i=1;i<=12;i++)await f.webhook(f.privateMsg(i,"/start"));
  assert.equal(await (await tap(13,"nxc:0")).text(),"limited");
  assert.equal(await (await tap(14,"nxc:0")).text(),"limited");
  assert.equal(f.answers.length,1);
  assert.match(f.answers[0].text,/کمی بعد/);
  assert.deepEqual(f.counts(),[1,0]);
  assert.equal(f.reply.length,12);
});

test("only the verified owner gets feedback when the approved rehearsal is missing its binding",async t=>{
  const f=testSetup(t,{CATALOG_OPERATOR_TELEGRAM_ID:"1",CATALOG_PREVIEW_OWNER_TELEGRAM_ID:"1",CATALOG_PREVIEW_SANDBOX_APPROVED:"YES"});
  assert.equal((await f.webhook(f.privateMsg(1,"/preview"))).status,200);
  assert.match(f.reply.at(-1).text,/محیط آزمایشی فعلاً در دسترس نیست/);
  const outsider=f.privateMsg(2,"/preview",{id:2,type:"private"}); outsider.message.from.id=2;
  assert.equal((await f.webhook(outsider)).status,200);
  assert.doesNotMatch(f.reply.at(-1).text,/محیط آزمایشی فعلاً در دسترس نیست/);
  assert.equal((await f.webhook({update_id:3,callback_query:{id:"old-owner-entry",data:"nxa:preview",from:{id:1},
    message:{chat:{id:1,type:"private"}}}})).status,200);
  assert.match(f.reply.at(-1).text,/محیط آزمایشی فعلاً در دسترس نیست/);
  assert.deepEqual(f.counts(),[1,0]);
});
