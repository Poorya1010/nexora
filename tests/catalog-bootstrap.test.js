import test from "node:test";
import assert from "node:assert/strict";
import {connectCatalog} from "../src/core/catalog-bootstrap.js";
import {fetchLivePagluCatalog} from "../src/core/live-paglu-catalog.js";
const HOOK="https://nexora-catalog.pooryarezazadeh1.workers.dev/telegram/webhook";
const NOW=1798000000000,key="a".repeat(64), secret="b".repeat(43), token="catalog-fixture-token";
async function mockCatalog(services){
  return fetchLivePagluCatalog({APP_MODE:"catalog",LIVE_CATALOG_PUBLIC_APPROVAL:"YES",LIVE_PAGLU_READONLY_API_KEY:"fixture-bootstrap-readonly-key"},{
    now:()=>NOW,fetchImpl:async()=>Response.json({status:"ok",services})
  });
}
async function run({auth=key,expires=NOW+60000,method="POST",host=new URL(HOOK).origin,
  existing="",name="NexoraShop1Bot",supplier=true,mode="catalog",redirect=false}={}){
  const calls=[];
  let webhook=existing;
  const req=new Request(host+"/_ops/catalog-connect",{method,headers:{Authorization:"Bearer "+auth}});
  const r=await connectCatalog(req,{APP_MODE:mode,CATALOG_BOOTSTRAP_KEY:expires+"."+key,
    CATALOG_TELEGRAM_BOT_TOKEN:token,CATALOG_TELEGRAM_WEBHOOK_SECRET:secret},{
    cfg:{configured:true,username:"nexorashop1bot"},now:()=>NOW,
    checkSupplier:async()=>{calls.push("supplier");return supplier===true?mockCatalog([{service_id:"p",name:"One Month",available_stock:1}]):supplier;},
    fetchImpl:async(url,options)=>{
      const m=url.slice(url.lastIndexOf("/")+1);
      assert.equal(url,"https://api.telegram.org/bot"+token+"/"+m);
      assert.equal(options.redirect,"manual");assert.equal(options.method,"POST");
      calls.push(m);
      if(redirect)return new Response("",{status:307,headers:{Location:"https://must-not-follow.invalid"}});
      if(m==="getMe")return Response.json({ok:true,result:{is_bot:true,username:name}});
      if(m==="getWebhookInfo")return Response.json({ok:true,result:{url:webhook}});
      assert.equal(m,"setWebhook");
      assert.deepEqual(JSON.parse(options.body),{url:HOOK,secret_token:secret,allowed_updates:["message","callback_query"],drop_pending_updates:false});
      webhook=HOOK;
      return Response.json({ok:true,result:true});
    }
  });
  const result=await r.text();
  assert.ok(!result.includes(token)&&!result.includes(secret)&&!result.includes(key));
  return {status:r.status,state:JSON.parse(result).state,calls};
}
test("mobile setup is invisible and makes no requests without a valid matching temporary secret and exact host",async()=>{
  for(const p of [{auth:"no"},{expires:NOW},{expires:NOW+25*60000},{host:"https://preview.invalid"},{method:"GET"},{mode:"sandbox"}]){
    assert.deepEqual(await run(p),{status:404,state:"not_found",calls:[]});
  }
});
test("mobile setup does not overwrite external hooks, use a test bot, or enable an unavailable supplier",async()=>{
  for(const p of [{existing:"https://other.invalid/example"},{name:"NexoraTestBot"},{supplier:false}]){
    const res=await run(p);
    assert.ok(res.status>=400);
    assert.ok(!res.calls.includes("setWebhook"));
  }
});
test("mobile setup connects only the catalog bot after supplier validation and is idempotent",async()=>{
  assert.deepEqual(await run(),{status:200,state:"webhook_verified",calls:["getMe","getWebhookInfo","supplier","setWebhook","getWebhookInfo"]});
  assert.deepEqual(await run({existing:HOOK}),{status:200,state:"webhook_already_matches",calls:["getMe","getWebhookInfo","supplier"]});
});

test("the Telegram bootstrap refuses redirects without following their destination",async()=>{
  assert.deepEqual(await run({redirect:true}),{status:502,state:"telegram_identity_redirect_refused",calls:["getMe"]});
});

test("Paglu authorization errors are distinguishable without creating a webhook",async()=>{
  for(const [reason,state] of [["CATALOG_AUTH_REJECTED","supplier_http_401"],["CATALOG_ACCESS_DENIED","supplier_http_403"],["CATALOG_TIMEOUT","supplier_timeout"],["CATALOG_INVALID","supplier_unexpected_catalog"],["fake-private-detail","supplier_catalog_unverified"]]){
    assert.deepEqual(await run({supplier:{ok:false,reason}}),{status:424,state,calls:["getMe","getWebhookInfo","supplier"]});
  }
});

test("bootstrap rejects empty and no positive-stock catalogs",async()=>{
  for(const services of [[],[{service_id:"out",name:"Sold out",available_stock:0}],
    [{service_id:"unknown",name:"Unknown",available_stock:null}]]){
    assert.deepEqual(await run({supplier:await mockCatalog(services)}),{status:424,state:"supplier_no_positive_stock",calls:["getMe","getWebhookInfo","supplier"]});
  }
  assert.deepEqual(await run({supplier:{ok:true,snapshot:{observedAt:NOW,products:[{stock:1}]}}}),
    {status:424,state:"supplier_catalog_unverified",calls:["getMe","getWebhookInfo","supplier"]});
});
