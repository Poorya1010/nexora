import test from "node:test";
import assert from "node:assert/strict";
import {
  resolveSandboxTransferRate, inspectSandboxTransferRate, sandboxTransferRateMode,
  NOBITEX_MAX_AGE_MS, SYNTHETIC_MAX_AGE_MS
} from "../src/core/transfer-rate.js";
import { transferInvoiceCallback } from "../src/bot/transfer-checkout.js";

const endpoint = "https://apiv2.nobitex.ir/v3/orderbook/USDTIRT";
const nowMs = Date.parse("2026-12-03T11:00:00.000Z");
const now = () => nowMs;
const mockSnapshot = {source:"mock-paglu-nobitex",synthetic:true,fxIrrPerUsdt:1_000_000,syncedAt:nowMs-30_000};
const off = {APP_MODE:"sandbox",SANDBOX_FULL_PACKAGE:"YES",SANDBOX_TRANSFER_CHECKOUT:"YES"};
const live = {...off,SANDBOX_TRANSFER_NOBITEX_RATE:"YES",ADMIN_TELEGRAM_ID:"42",TELEGRAM_BOT_TOKEN:"do-not-forward"};
const book = {status:"ok",lastUpdate:nowMs-1000,asks:[["1305000","2.25"],["1300000","0.1"]]};
const json = (body=book,init={}) => new Response(JSON.stringify(body),{...init,headers:{"Content-Type":"application/json",...init.headers}});
const error = code => e => e.code === code;

test("sandbox defaults explicitly to a validated synthetic fixture without any fetch",async()=>{
  let requests=0;
  const fetchImpl=()=>{requests++;throw new Error("forbidden");};
  const r=await resolveSandboxTransferRate(off,mockSnapshot,{fetchImpl,now});
  assert.deepEqual(r,{source:"synthetic",irrPerUsdt:1_000_000,observedAt:mockSnapshot.syncedAt});
  assert.equal(requests,0);
  assert.equal(sandboxTransferRateMode({...off,SANDBOX_TRANSFER_NOBITEX_RATE:"NO"}),"synthetic");
  await assert.rejects(resolveSandboxTransferRate({...off,SANDBOX_TRANSFER_NOBITEX_RATE:"yes"},mockSnapshot,{fetchImpl,now}),error("TRANSFER_RATE_CONFIG_INVALID"));
  await assert.rejects(resolveSandboxTransferRate({...off,APP_MODE:"live"},mockSnapshot,{fetchImpl,now}),error("TRANSFER_RATE_DISABLED"));
  await assert.rejects(resolveSandboxTransferRate(off,{...mockSnapshot,synthetic:false},{fetchImpl,now}),error("TRANSFER_RATE_SYNTHETIC_INVALID"));
  await assert.rejects(resolveSandboxTransferRate(off,{...mockSnapshot,syncedAt:nowMs-SYNTHETIC_MAX_AGE_MS-1},{fetchImpl,now}),error("TRANSFER_RATE_STALE"));
  assert.equal(requests,0);
});

test("Worker makes only a fixed-host, credentialless GET and returns a genuinely observed, fresh IRR rate",async()=>{
  let calls=0;
  const rate=await resolveSandboxTransferRate({...live,NOBITEX_URL:"https://evil.invalid"},mockSnapshot,{
    now,fetchImpl:async(url,options)=>{
      calls++;
      assert.equal(url,endpoint);
      assert.equal(options.method,"GET");
      assert.equal(options.credentials,"omit");
      assert.equal(options.redirect,"manual");
      assert.deepEqual(options.headers,{Accept:"application/json","Cache-Control":"no-cache"});
      assert.equal(options.body,undefined);
      assert.equal(typeof options.signal.aborted,"boolean");
      return json({...book,lastUpdate:nowMs-NOBITEX_MAX_AGE_MS});
    }
  });
  assert.equal(calls,1);
  assert.equal(rate.source,"nobitex");
  assert.equal(rate.priceUnit,"IRR");
  assert.equal(rate.irrPerUsdt,"1300000");
  assert.equal(rate.observedAt,new Date(nowMs-NOBITEX_MAX_AGE_MS).toISOString());
});

test("requested Nobitex never falls back to synthetic on errors, ambiguity, future or stale provider time",async()=>{
  const attempt = fetchImpl => resolveSandboxTransferRate(live,mockSnapshot,{now,fetchImpl});
  await assert.rejects(attempt(async()=>json({...book,lastUpdate:nowMs-NOBITEX_MAX_AGE_MS-1})),error("TRANSFER_RATE_STALE"));
  await assert.rejects(attempt(async()=>json({...book,lastUpdate:nowMs+1})),error("TRANSFER_RATE_FROM_FUTURE"));
  await assert.rejects(attempt(async()=>json({...book,lastUpdate:String(nowMs)})),error("TRANSFER_RATE_TIMESTAMP_INVALID"));
  await assert.rejects(attempt(async()=>json({...book,asks:[]})),error("TRANSFER_RATE_INVALID_RESPONSE"));
  await assert.rejects(attempt(async()=>new Response("PRIVATE BODY", {status:200})),error("TRANSFER_RATE_INVALID_RESPONSE"));
  await assert.rejects(attempt(async()=>new Response("PRIVATE BODY", {status:403})), e=>e.code==="TRANSFER_RATE_HTTP"&&e.httpStatus===403&&!e.message.includes("PRIVATE"));
  await assert.rejects(attempt(async()=>({status:200,redirected:true,url:"https://evil.invalid"})),error("TRANSFER_RATE_REDIRECT"));
  await assert.rejects(attempt(async()=>new Response(null,{status:302,headers:{Location:"https://elsewhere.invalid"}})),error("TRANSFER_RATE_REDIRECT"));
  await assert.rejects(attempt(async()=>{throw new Error("SENSITIVE ERROR");}), e=>e.code==="TRANSFER_RATE_NETWORK"&&!e.message.includes("SENSITIVE"));
  await assert.rejects(attempt(async()=>json(book,{headers:{"content-length":"131073"}})),error("TRANSFER_RATE_PAYLOAD_TOO_LARGE"));
  await assert.rejects(attempt(async()=>new Response(" ".repeat(131073),{headers:{"content-type":"application/json"}})),error("TRANSFER_RATE_PAYLOAD_TOO_LARGE"));
});

test("rate verification is deadline-bound and admin diagnostics are private and sanitized",async()=>{
  let signal;
  await assert.rejects(resolveSandboxTransferRate(live,mockSnapshot,{now,timeoutMs:8,fetchImpl:(_url,args)=>{
    signal=args.signal;
    return new Promise(()=>{});
  }}),error("TRANSFER_RATE_TIMEOUT"));
  assert.equal(signal.aborted,true);
  let queries=0;
  const options={now,fetchImpl:async()=>{queries++;return json();}};
  const request = (id=42,type="private",chatId=id) => ({requesterId:id,chat:{type,id:chatId}});
  assert.equal(await inspectSandboxTransferRate(live,request(9),options),null);
  assert.equal(await inspectSandboxTransferRate(live,request(42,"group",-999),options),null);
  assert.equal(await inspectSandboxTransferRate(live,request(42,"private",9),options),null);
  assert.equal(queries,0);
  assert.deepEqual(await inspectSandboxTransferRate(live,request(),options),{
    mode:"nobitex_read_only",status:"fresh",observedAt:new Date(nowMs-1000).toISOString(),ageMs:1000,rateIrrPerUsdt:"1300000"
  });
  assert.equal(queries,1);
  assert.deepEqual(await inspectSandboxTransferRate(live,request(),{now,fetchImpl:async()=>new Response("secret",{status:503})}),
    {mode:"nobitex_read_only",status:"unavailable",code:"TRANSFER_RATE_HTTP",httpStatus:503});
  assert.deepEqual(await inspectSandboxTransferRate({...off,ADMIN_TELEGRAM_ID:"42"},request(),options),{mode:"synthetic",status:"synthetic"});
  assert.equal(queries,1);
});

test("checkout API outage cannot write a synthetic-priced invoice after opt-in",async t=>{
  const posted=[];
  let inserts=0;
  const env={...live,DB:{
    prepare(sql){ assert.match(sql,/SELECT/);return {bind(){return {first:async()=>null};}}; },
    batch(){inserts++;throw new Error("invoice creation forbidden");}
  }};
  t.mock.method(globalThis,"fetch",async(url,opts)=>{
    if(url===endpoint)return new Response("outage",{status:503});
    assert.equal(new URL(url).hostname,"api.telegram.org");
    assert.equal(new URL(url).pathname.split("/").at(-1),"sendMessage");
    posted.push(JSON.parse(opts.body));
    return json({ok:true,result:true});
  });
  const deps={
    contact:async()=>true,allowed:async()=>true,
    find:async()=>({service_id:"DEMO_MUSIC_1M",name:"نمونه",available_stock:3,stock_fresh:true}),
    context:async()=>({snapshot:{...mockSnapshot,syncedAt:Date.now(),products:{DEMO_MUSIC_1M:{costMicroUsdt:1_000_000}}},marginBps:2000})
  };
  const q={id:"checkout",data:"xpay:1:DEMO_MUSIC_1M",from:{id:42},message:{chat:{id:42,type:"private"},message_id:123}};
  assert.equal(await transferInvoiceCallback(env,q,deps),true);
  assert.equal(inserts,0);
  assert.equal(posted.length,1);
  assert.match(posted[0].text,/فاکتور صادر نشد/);
});
