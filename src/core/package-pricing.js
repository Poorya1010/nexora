import { calculateGrossMarginPriceMinor } from "./pricing.js";
const KEY="sandbox_provider_snapshot_v1", SOURCE="mock-paglu-nobitex";
const pos=n=>Number.isSafeInteger(n)&&n>0, natural=n=>Number.isSafeInteger(n)&&n>=0;
const ceil=(n,d)=>(n+d-1n)/d;
const checked=n=>n<=BigInt(Number.MAX_SAFE_INTEGER)?Number(n):null;
export async function syncSandboxCatalogSnapshot(env,{now=Date.now()}={}) {
  if(env.APP_MODE!=="sandbox" || !natural(now) || now>8.64e15) return null;
  const snapshot={source:SOURCE,synthetic:true,syncedAt:now,fxIrrPerUsdt:1_000_000,irrPerXtr:10_000,mockWalletMicroUsdt:50_000_000,
    products:{DEMO_MUSIC_1M:{availableStock:5,costMicroUsdt:1_000_000,feeIrr:0},DEMO_VPN_1M:{availableStock:0,costMicroUsdt:2_000_000,feeIrr:0}}};
  await env.DB.prepare(`INSERT INTO app_settings(setting_key,setting_value,updated_at) VALUES (?1,?2,?3)
    ON CONFLICT(setting_key) DO UPDATE SET setting_value=excluded.setting_value, updated_at=excluded.updated_at
    WHERE app_settings.updated_at<=excluded.updated_at`).bind(KEY,JSON.stringify(snapshot),new Date(now).toISOString()).run();
  return snapshot;
}
export async function readSandboxCatalogSnapshot(env) {
  if(env.APP_MODE!=="sandbox") return null;
  const row=await env.DB.prepare("SELECT setting_value FROM app_settings WHERE setting_key=?1").bind(KEY).first();
  try {const s=JSON.parse(row?.setting_value);return s?.source===SOURCE&&s.synthetic===true?s:null;} catch {return null;}
}
export function makeSandboxStarQuote({product,snapshot,marginBps=2000,now=Date.now()}) {
  if(!natural(now)||product?.is_sandbox!==true||product.stock_fresh!==true||!pos(product.available_stock)) return null;
  const base={currency:"XTR",synthetic:true};
  if(product.source==="manual") {
    const price=String(product.manual_price_text??"").trim().replace(/[۰-۹٠-٩]/gu,c=>String(c.codePointAt(0)-(c>="۰"?0x6f0:0x660)));
    const amount=Number(price);
    return String(product.manual_currency??"").trim().toUpperCase()==="XTR"&&/^\d{1,15}$/.test(price)&&pos(amount)&&amount<=1_000_000
      ? {...base,amount,amountXtr:amount,formula:"explicit_mock_stars_v1",syncedAt:now} : null;
  }
  if(snapshot?.source!==SOURCE || snapshot.synthetic!==true || !natural(snapshot.syncedAt)||snapshot.syncedAt>now||
    now-snapshot.syncedAt>30*60_000 || !pos(snapshot.fxIrrPerUsdt)||!pos(snapshot.irrPerXtr)||
    !Object.hasOwn(snapshot.products??{},product.service_id)||!natural(marginBps)||marginBps>=10_000) return null;
  const item=snapshot.products[product.service_id];
  if(!pos(item.availableStock)||!pos(item.costMicroUsdt)||!natural(item.feeIrr))return null;
  const costIrr=checked(ceil(BigInt(item.costMicroUsdt)*BigInt(snapshot.fxIrrPerUsdt),1_000_000n)+BigInt(item.feeIrr));
  if(!pos(costIrr))return null;
  let saleIrr;try{saleIrr=calculateGrossMarginPriceMinor(costIrr,marginBps);}catch{return null;}
  const amount=checked(ceil(BigInt(saleIrr),BigInt(snapshot.irrPerXtr)));
  return !pos(amount)||amount>1_000_000 ? null : {...base,amount,amountXtr:amount,costIrr,saleIrr,marginBps,
    fxIrrPerUsdt:snapshot.fxIrrPerUsdt,irrPerXtr:snapshot.irrPerXtr,syncedAt:snapshot.syncedAt,formula:"mock_gross_margin_irr_xtr_v1"};
}
// Dependency injection only. Never fetches externally or uses keys on its own.
export function createReadOnlyCatalogAdapter({getPagluProducts,getPagluMe,getNobitexMarketStats}) {
  const decimal=v=>(typeof v==="string"||typeof v==="number")&&/^\d{1,16}(?:\.\d{1,12})?$/.test(String(v))?String(v):null;
  return {async read(){
    const [p,w,f]=await Promise.all([getPagluProducts(),getPagluMe(),getNobitexMarketStats()]);
    const services=Array.isArray(p)?p:p?.services, pair=f?.stats?.["usdt-rls"];
    const rate=typeof pair?.latest==="string"&&/^\d{1,16}(?:\.0+)?$/.test(pair.latest)?Number(pair.latest):null;
    if(!Array.isArray(services)||!decimal(w?.wallet_crypto)||f?.status!=="ok"||pair?.isClosed!==false||!pos(rate)) throw new Error("CATALOG_SOURCE_INVALID");
    return {rateIrr:rate,rateSource:"Nobitex:usdt-rls",observedAt:Date.now(),walletCrypto:decimal(w.wallet_crypto),
      services:services.flatMap(i=>{
        if(typeof i?.service_id!=="string"||!(/^[A-Za-z0-9_-]{1,50}$/).test(i.service_id)||typeof i.name!=="string")return [];
        const v=typeof i.available_stock==="string"&&/^\d{1,12}$/.test(i.available_stock)?Number(i.available_stock):i.available_stock;
        return [{service_id:i.service_id,name:i.name,available_stock:natural(v)?v:null,cryptoPrice:decimal(i.prices?.cryptoPrice??i.cryptoPrice),
          requires_shein_verification:i.requires_shein_verification===true}];
      })};
  }};
}
