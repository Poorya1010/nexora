import test from "node:test";
import assert from "node:assert/strict";
import { parseUsdtMicros, quoteSandboxTransferPrice, parseNobitexOrderbookRate, SandboxTransferPricingError } from "../src/core/transfer-pricing.js";

const nowMs = Date.parse("2026-12-03T11:00:00.000Z");
const baseRate = {source:"synthetic",irrPerUsdt:"1000000",observedAt:"2026-12-03T10:59:30.000Z"};
const base = {environment:"sandbox",costUsdtMicros:"10000000",rate:baseRate,stock:2,nowMs};
const err = code => e => e instanceof SandboxTransferPricingError && e.code === code;

test("converts USDT decimal text into micros without floating-point rounding",()=>{
  assert.equal(parseUsdtMicros("0.500001"), "500001");
  assert.equal(parseUsdtMicros(10), "10000000");
  assert.equal(parseUsdtMicros("0.000001"), "1");
  for (const bad of [0,"0.000000","0.0000001",0.5,"1e-6","-1","01.4"," 1",null]) assert.throws(()=>parseUsdtMicros(bad),err("TRANSFER_COST_INVALID"));
});

test("gross margin is not a markup; exact IRR to toman and ceil only at invoice",()=>{
  const q = quoteSandboxTransferPrice(base);
  assert.equal(q.costUsdtMicros,"10000000");
  assert.equal(q.totalCostIrrCeil,"10000000");
  assert.equal(q.invoiceToman,"1250000");
  assert.equal(q.invoiceIrr,"12500000");
  assert.equal(q.marginBps,2000);
  assert.equal(q.rateObservedAt,"2026-12-03T10:59:30.000Z");
  assert.equal(q.rateMode,"synthetic");
  assert.equal(Object.isFrozen(q),true);
  assert.equal(JSON.parse(JSON.stringify(q)).invoiceToman,"1250000");
  const edge={...base,costUsdtMicros:"10000001"};
  assert.equal(quoteSandboxTransferPrice(edge).invoiceToman,"1251000");
  assert.equal(quoteSandboxTransferPrice({...edge,roundToman:500,quantity:2}).invoiceToman,"2500500");
  const tiny={...base,costUsdtMicros:1n,rate:{...baseRate,irrPerUsdt:1n},roundToman:1};
  assert.equal(quoteSandboxTransferPrice(tiny).invoiceToman,"1");
});

test("valid frozen snapshots stay exact beyond JS safe integer boundaries",()=>{
  const cost=12345678901234567n, rate=4319541n, qty=2n, step=1000n, margin=2000n;
  const q=quoteSandboxTransferPrice({...base,costUsdtMicros:cost,quantity:Number(qty),rate:{...baseRate,irrPerUsdt:rate}});
  const inv=BigInt(q.invoiceToman), num=cost*rate*qty*10000n, den=1000000n*10n*(10000n-margin);
  assert.ok(inv>BigInt(Number.MAX_SAFE_INTEGER));
  assert.equal(inv%step,0n);
  assert.ok(inv*den>=num);
  assert.ok((inv-step)*den<num);
  assert.throws(()=>quoteSandboxTransferPrice({...base,costUsdtMicros:Number(cost)}),err("TRANSFER_COST_INVALID"));
});

test("stale, invalid, ambiguous rate and stock stop pricing",()=>{
  const make=(rate,patch={})=>quoteSandboxTransferPrice({...base,rate:{...baseRate,...rate},...patch});
  assert.throws(()=>make({}, {environment:"live"}),err("TRANSFER_SANDBOX_ONLY"));
  assert.throws(()=>make({}, {stock:null}),err("TRANSFER_STOCK_UNKNOWN"));
  assert.throws(()=>make({}, {stockFresh:false}),err("TRANSFER_STOCK_UNKNOWN"));
  assert.throws(()=>make({}, {stock:0}),err("TRANSFER_OUT_OF_STOCK"));
  assert.throws(()=>make({}, {quantity:0}),err("TRANSFER_QUANTITY_INVALID"));
  assert.throws(()=>make({}, {quantity:3}),err("TRANSFER_OUT_OF_STOCK"));
  assert.throws(()=>make({observedAt:nowMs-300001}),err("TRANSFER_RATE_STALE"));
  assert.equal(make({observedAt:nowMs-300000}).invoiceToman,"1250000");
  assert.throws(()=>make({observedAt:nowMs+1}),err("TRANSFER_RATE_FROM_FUTURE"));
  assert.throws(()=>make({observedAt:"2026-02-31T10:59:30.000Z"}),err("TRANSFER_RATE_TIMESTAMP_INVALID"));
  assert.throws(()=>make({observedAt:nowMs/1000}),err("TRANSFER_RATE_TIMESTAMP_INVALID"));
  assert.throws(()=>make({irrPerUsdt:"1000000.5"}),err("TRANSFER_RATE_INVALID"));
  assert.throws(()=>make({priceUnit:"TOMAN"}),err("TRANSFER_RATE_SOURCE_INVALID"));
  assert.throws(()=>make({}, {marginBps:10_000}),err("TRANSFER_MARGIN_INVALID"));
  assert.throws(()=>make({}, {roundToman:0}),err("TRANSFER_ROUNDING_INVALID"));
});

test("Nobitex parser accepts only explicitly normalized IRR book and requires read-only approval at quote",()=>{
  const payload = {status:"ok",lastUpdate:nowMs-1_000,asks:[["1000000","1.2"],["900000","1.1"]]};
  const options = {symbol:"USDTIRT",priceUnit:"IRR"};
  const rate = parseNobitexOrderbookRate(payload,options);
  assert.deepEqual(rate,parseNobitexOrderbookRate({status:"ok",USDTIRT:payload},options));
  assert.equal(rate.reference,"best_ask");
  assert.equal(rate.irrPerUsdt,"900000");
  assert.throws(()=>quoteSandboxTransferPrice({...base,rate}),err("TRANSFER_NOBITEX_NOT_AUTHORIZED"));
  assert.throws(()=>quoteSandboxTransferPrice({...base,rate,readOnlyNobitexAuthorized:"YES"}),err("TRANSFER_NOBITEX_NOT_AUTHORIZED"));
  const q=quoteSandboxTransferPrice({...base,rate,readOnlyNobitexAuthorized:true});
  assert.equal(q.rateMode,"nobitex_read_only");
  assert.equal(q.invoiceToman,"1125000");
  assert.throws(()=>parseNobitexOrderbookRate(payload),err("TRANSFER_NOBITEX_PAYLOAD_INVALID"));
  assert.throws(()=>parseNobitexOrderbookRate(payload,{...options,priceUnit:"TOMAN"}),err("TRANSFER_NOBITEX_PAYLOAD_INVALID"));
  assert.throws(()=>parseNobitexOrderbookRate(payload,{...options,symbol:"BTCIRT"}),err("TRANSFER_NOBITEX_PAYLOAD_INVALID"));
  assert.throws(()=>parseNobitexOrderbookRate({...payload,asks:[["10","0.0"]]},options),err("TRANSFER_NOBITEX_PAYLOAD_INVALID"));
  assert.throws(()=>parseNobitexOrderbookRate({...payload,status:"failed"},options),err("TRANSFER_NOBITEX_PAYLOAD_INVALID"));
});
