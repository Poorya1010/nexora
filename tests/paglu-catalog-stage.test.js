import test from "node:test";
import assert from "node:assert/strict";
import {checkPagluCatalogQuantity,fetchPagluCatalogStage,readFreshPagluCatalog} from "../src/core/paglu-catalog-stage.js";
import {handlePagluCatalogPreviewCallback} from "../src/bot/paglu-catalog-preview.js";
const now=1800000000000;
const key="fixture-read-only-key-is-not-live";
const env={APP_MODE:"sandbox",SANDBOX_FULL_PACKAGE:"YES",SANDBOX_PAGLU_CATALOG_PREVIEW:"YES",PAGLU_READONLY_API_KEY:key,TELEGRAM_BOT_TOKEN:"fixture"};
const products={status:"success",services:[
  {service_id:"p",name:"ExpressVPN",available_stock:"1",price:"SENSITIVE_FIXTURE_COST"},
  {service_id:"zero",name:"Demo zero",available_stock:0},
  {service_id:"unknown",name:"Demo unknown",available_stock:null},
  {service_id:"conflict",name:"Conflicting demo",available_stock:1},
  {service_id:"conflict",name:"Conflicting demo",available_stock:9}
]};
test("exact read-only Paglu inventory preserves zero and unknown, checks quantity, never guesses limits",async()=>{
  let hits=0,slots=0;
  const deps={now:()=>now,reserveSlot:async()=>{slots++;},fetchImpl:async(url,o)=>{
    hits++;assert.equal(url,"https://lootpaglu.in/api/v1/products");assert.equal(o.method,"GET");assert.equal(o.redirect,"error");assert.equal(o.headers["X-API-Key"],key);
    return Response.json(products);
  }};
  for(const off of [{...env,APP_MODE:"live"},{...env,SANDBOX_PAGLU_CATALOG_PREVIEW:"NO"},{...env,PAGLU_API_KEY:key,PAGLU_READONLY_API_KEY:undefined}]){
    assert.equal((await fetchPagluCatalogStage(off,deps)).ok,false);
  }
  assert.equal(hits,0);
  const a=await fetchPagluCatalogStage(env,deps);
  assert.equal(hits,1);assert.equal(slots,1);
  assert.deepEqual(readFreshPagluCatalog(a.snapshot,now).map(r=>[r.id,r.stock]),[["p",1],["zero",0],["unknown",null]]);
  const args={snapshot:a.snapshot,now,serviceId:"p"};
  assert.deepEqual(checkPagluCatalogQuantity({...args,quantity:1}),{availableStock:1,perOrderLimit:null,payable:false,withinReportedStock:true});
  assert.equal(checkPagluCatalogQuantity({...args,quantity:2}).withinReportedStock,false);
  assert.equal(checkPagluCatalogQuantity({...args,quantity:1,now:now+121000}).availableStock,null);
  assert.doesNotMatch(JSON.stringify(a),/SENSITIVE_FIXTURE_COST|fixture-read-only-key/);
});

test("private read-only product detail shows only verified quantity options and cannot buy",async t=>{
  const a=await fetchPagluCatalogStage(env,{now:()=>now,reserveSlot:async()=>{},fetchImpl:async()=>Response.json(products)});
  const sent=[];
  t.mock.method(globalThis,"fetch",async(u,o)=>{const x=new URL(u);assert.equal(x.hostname,"api.telegram.org");
    if(x.pathname.endsWith("/sendMessage"))sent.push(JSON.parse(o.body));
    return Response.json({ok:true,result:{message_id:sent.length}});});
  const q=(data,type="private")=>({data,id:"mock",from:{id:5},message:{chat:{id:5,type}}});
  const deps={loadSnapshot:async()=>a,now:()=>now};
  await handlePagluCatalogPreviewCallback(env,q("pgv:list:0","supergroup"),deps);
  assert.equal(sent.length,0);
  await handlePagluCatalogPreviewCallback(env,q("pgv:list:0"),deps);
  assert.match(sent.at(-1).text,/موجود نیست/);assert.match(sent.at(-1).text,/موجودی گزارش نشده/);
  await handlePagluCatalogPreviewCallback(env,q("pgv:item:p"),deps);
  const rows=sent.at(-1).reply_markup.inline_keyboard.flat();
  assert.ok(rows.some(x=>x.callback_data==="pgv:1:p"));assert.ok(!rows.some(x=>x.callback_data==="pgv:2:p"));
  await handlePagluCatalogPreviewCallback(env,q("pgv:2:p"),deps);
  assert.match(sent.at(-1).text,/قابل تأیید نیست/);
  assert.doesNotMatch(JSON.stringify(sent),/SENSITIVE_FIXTURE_COST|buy:|xpay:/);
});
