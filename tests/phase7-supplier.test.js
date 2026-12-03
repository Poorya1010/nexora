import test from "node:test";
import assert from "node:assert/strict";
import {supplierStageReadiness,probeSupplierStage,quoteStagedSupplierProduct} from "../src/core/phase7-supplier.js";
const time=1798000000000;
const key="fixture-readonly-key-for-tests";
const env={APP_MODE:"sandbox",SUPPLIER_PROBE_ENABLED:"YES",PAGLU_READONLY_API_KEY:key,PAGLU_CRYPTO_UNIT:"USDT",NOBITEX_ORDERBOOK_UNIT:"IRR"};
const catalog={services:[{service_id:"music",available_stock:5,prices:{cryptoPrice:"1.234567"},requires_shein_verification:false},
  {service_id:"unknown",prices:{cryptoPrice:"1"},requires_shein_verification:false}]};
function setup({rateAt=time-1000,status=200,wallet="12.50"}={}){
  const calls=[];
  return {calls,deps:{now:()=>time,reserveSlot:async()=>{calls.push("slot");},fetchImpl:async(url,opts)=>{
    calls.push(url);assert.equal(opts.method,"GET");assert.equal(opts.redirect,"error");
    if(url.endsWith("/me")){assert.equal(opts.headers["X-API-Key"],key);return Response.json(status===200?{wallet_crypto:wallet}:{key},{status});}
    if(url.endsWith("/products")){assert.equal(opts.headers["X-API-Key"],key);return Response.json(catalog);}
    assert.equal(url,"https://apiv2.nobitex.ir/v3/orderbook/USDTIRT");assert.ok(!opts.headers["X-API-Key"]);
    return Response.json({status:"ok",lastUpdate:rateAt,asks:[["1000000","200.2"]]});
  }}};
}
test("read-only probe is locked without separate scope, confirmed units and dependencies",async()=>{
  const {calls,deps}=setup();
  for(const unsafe of [{...env,APP_MODE:"live"},{...env,PAGLU_READONLY_API_KEY:undefined,PAGLU_API_KEY:key},{...env,NOBITEX_ORDERBOOK_UNIT:"UNKNOWN"}]){
    assert.equal(supplierStageReadiness(unsafe).readyToProbe,false);
    assert.equal((await probeSupplierStage(unsafe,deps)).ok,false);
  }
  assert.equal((await probeSupplierStage(env)).reason,"PROBE_DEPENDENCIES_MISSING");
  assert.deepEqual(calls,[]);
});
test("fixed read GETs, exact IRR pricing, and stale or missing values fail closed",async()=>{
  const {calls,deps}=setup();
  const result=await probeSupplierStage(env,deps);assert.ok(result.ok);
  assert.deepEqual(calls,["slot","https://lootpaglu.in/api/v1/me","slot","https://lootpaglu.in/api/v1/products","https://apiv2.nobitex.ir/v3/orderbook/USDTIRT"]);
  const args={snapshot:result.snapshot,serviceId:"music",quantity:2,netIrrPerStar:10000,feeIrr:500,now:time};
  const q=quoteStagedSupplierProduct(args);
  assert.deepEqual([q.costIrr,q.saleIrr,q.amountXtr,q.payable],[2469634,3087043,309,false]);
  assert.equal(quoteStagedSupplierProduct({...args,serviceId:"unknown"}),null);
  assert.equal(quoteStagedSupplierProduct({...args,now:time+121000}),null);
  assert.equal(quoteStagedSupplierProduct({...args,snapshot:{...result.snapshot}}),null);
  for(const [fixture,reason] of [[{rateAt:time-121000},"FX_STALE_OR_INVALID"],[{status:429},"SOURCE_RATE_LIMITED"],[{wallet:""},"SOURCE_INVALID"]]){
    const rejected=await probeSupplierStage(env,setup(fixture).deps);
    assert.equal(rejected.reason,reason);
    assert.doesNotMatch(JSON.stringify(rejected),new RegExp(key));
  }
});
