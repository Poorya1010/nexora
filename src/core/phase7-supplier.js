import {calculateGrossMarginPriceMinor} from "./pricing.js";
const HOST="https://lootpaglu.in/api/v1/", BOOK="https://apiv2.nobitex.ir/v3/orderbook/USDTIRT", TTL=120000;
const pos=x=>Number.isSafeInteger(x)&&x>0, natural=x=>Number.isSafeInteger(x)&&x>=0;
const fresh=(t,n)=>natural(n)&&natural(t)&&t<=n&&n-t<=TTL;
const fid=x=>typeof x==="string"&&/^[A-Za-z0-9_-]{1,54}$/.test(x);
const safe=n=>n>=0n&&n<=BigInt(Number.MAX_SAFE_INTEGER)?Number(n):null;
const exactInt=x=>["number","string"].includes(typeof x)&&/^\d{1,16}$/.test(String(x))?safe(BigInt(x)):null;
const units=(v,m)=>{
  const t=["number","string"].includes(typeof v)?String(v):"";
  const a=/^(\d{1,15})(?:\.(\d{1,6}))?$/.exec(t);
  return a?safe(BigInt(a[1])*m+BigInt((a[2]||"").padEnd(6,"0"))):null;
};
const snapshots=new WeakSet();
export function supplierStageReadiness(e={}) {
  const sandbox=e.APP_MODE==="sandbox", explicitlyEnabled=e.SUPPLIER_PROBE_ENABLED==="YES";
  const dedicatedKeyConfigured=typeof e.PAGLU_READONLY_API_KEY==="string"&&/^[!-~]{16,512}$/.test(e.PAGLU_READONLY_API_KEY);
  const unitsConfirmed=e.PAGLU_CRYPTO_UNIT==="USDT"&&e.NOBITEX_ORDERBOOK_UNIT==="IRR";
  return {sandbox,explicitlyEnabled,dedicatedKeyConfigured,unitsConfirmed,readyToProbe:sandbox&&explicitlyEnabled&&dedicatedKeyConfigured&&unitsConfirmed,realOrderingEnabled:false};
}
class ProbeError extends Error {}
async function get(getter,url,key) {
  const headers={Accept:"application/json"};
  if(key)headers["X-API-Key"]=key;
  let r;
  try {r=await getter(url,{method:"GET",redirect:"error",headers,signal:AbortSignal.timeout(6000)});}catch{throw new ProbeError("SOURCE_UNREACHABLE");}
  if(r.redirected)throw new ProbeError("SOURCE_REDIRECTED");
  if(!r.ok)throw new ProbeError(({401:"SOURCE_UNAUTHORIZED",403:"SOURCE_UNAUTHORIZED",429:"SOURCE_RATE_LIMITED",503:"SOURCE_UNAVAILABLE"})[r.status]||"SOURCE_HTTP_ERROR");
  try{return await r.json();}catch{throw new ProbeError("SOURCE_INVALID");}
}
export async function probeSupplierStage(e={}, {fetchImpl,reserveSlot,now=Date.now}={}) {
  const readiness=supplierStageReadiness(e);
  if(!readiness.readyToProbe)return {ok:false,reason:"PROBE_DISABLED_OR_UNVERIFIED",readiness};
  if(typeof fetchImpl!=="function"||typeof reserveSlot!=="function"||typeof now!=="function")return {ok:false,reason:"PROBE_DEPENDENCIES_MISSING",readiness};
  try{
    await reserveSlot();
    const w=await get(fetchImpl,HOST+"me",e.PAGLU_READONLY_API_KEY),walletAt=now();
    await reserveSlot();
    const c=await get(fetchImpl,HOST+"products",e.PAGLU_READONLY_API_KEY),stockAt=now();
    const availableWalletMicroUsdt=units(w?.wallet_crypto,1_000_000n);
    if(!natural(availableWalletMicroUsdt)||!Array.isArray(c?.services)||c.services.length>2000)throw new ProbeError("SOURCE_INVALID");
    const keys=new Set();
    const products=c.services.map(p=>{
      if(!fid(p?.service_id)||keys.has(p.service_id))throw new ProbeError("SOURCE_INVALID");
      keys.add(p.service_id);
      return Object.freeze({id:p.service_id,stock:exactInt(p.available_stock),costMicroUsdt:units(p.prices?.cryptoPrice??p.cryptoPrice,1_000_000n),
        simpleFulfillmentVerified:p.requires_shein_verification===false});
    });
    const b=await get(fetchImpl,BOOK),checkedAt=now(),fxAt=b?.lastUpdate,fxIrrPerUsdt=exactInt(b?.asks?.[0]?.[0]);
    if(b?.status!=="ok"||!fresh(fxAt,checkedAt)||!pos(fxIrrPerUsdt)||!pos(units(b?.asks?.[0]?.[1],1_000_000n)))throw new ProbeError("FX_STALE_OR_INVALID");
    if(!fresh(walletAt,checkedAt)||!fresh(stockAt,checkedAt))throw new ProbeError("SOURCE_STALE");
    const snapshot=Object.freeze({type:"nonpayable_staging",walletAt,stockAt,checkedAt,availableWalletMicroUsdt,products:Object.freeze(products),fxAt,fxIrrPerUsdt});
    snapshots.add(snapshot);
    return {ok:true,readiness,snapshot};
  }catch(err){return {ok:false,reason:err instanceof ProbeError?err.message:"PROBE_FAILED",readiness};}
}
export function quoteStagedSupplierProduct({snapshot,serviceId,quantity=1,marginBps=2000,feeIrr,netIrrPerStar,now=Date.now()}={}) {
  if(!snapshots.has(snapshot)||!fid(serviceId)||!pos(quantity)||!natural(feeIrr)||!pos(netIrrPerStar)||
    !["fxAt","stockAt","walletAt","checkedAt"].every(k=>fresh(snapshot[k],now)))return null;
  const p=snapshot.products.find(x=>x.id===serviceId);
  if(!p?.simpleFulfillmentVerified||!pos(p.costMicroUsdt)||!natural(p.stock)||p.stock<quantity)return null;
  const supplierCost=BigInt(p.costMicroUsdt)*BigInt(quantity);
  if(supplierCost>BigInt(snapshot.availableWalletMicroUsdt))return null;
  const costIrr=safe((supplierCost*BigInt(snapshot.fxIrrPerUsdt)+999999n)/1000000n+BigInt(feeIrr));
  if(!pos(costIrr))return null;
  let saleIrr;try{saleIrr=calculateGrossMarginPriceMinor(costIrr,marginBps);}catch{return null;}
  const amountXtr=safe((BigInt(saleIrr)+BigInt(netIrrPerStar)-1n)/BigInt(netIrrPerStar));
  if(!pos(amountXtr))return null;
  return Object.freeze({kind:"supplier_price_preview",currency:"XTR",amountXtr,payable:false,serviceId,quantity,costIrr,saleIrr,feeIrr,marginBps,netIrrPerStar,
    fxIrrPerUsdt:snapshot.fxIrrPerUsdt,fxAt:snapshot.fxAt,stockAt:snapshot.stockAt,expiresAt:Math.min(snapshot.fxAt,snapshot.stockAt,snapshot.walletAt)+TTL,
    formula:"staged_gross_margin_irr_xtr_v1"});
}
