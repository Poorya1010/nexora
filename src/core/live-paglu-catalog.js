const ENDPOINT="https://lootpaglu.in/api/v1/products";
const TTL=120_000,BYTES=1_000_000,DEADLINE=6000;
const proofs=new WeakSet();
const recent=(a,b,ttl)=>Number.isSafeInteger(a)&&Number.isSafeInteger(b)&&a>=0&&b>=a&&b-a<=ttl;
export function livePagluCatalogReadiness(e={}){
  const catalogMode=e.APP_MODE==="catalog",explicit=e.LIVE_CATALOG_PUBLIC_APPROVAL==="YES";
  const dedicatedKeyConfigured=typeof e.LIVE_PAGLU_READONLY_API_KEY==="string"&&/^[\x21-\x7e]{16,512}$/.test(e.LIVE_PAGLU_READONLY_API_KEY)&&
    e.LIVE_PAGLU_READONLY_API_KEY!==e.PAGLU_API_KEY&&e.LIVE_PAGLU_READONLY_API_KEY!==e.PAGLU_READONLY_API_KEY;
  return {catalogMode,explicit,dedicatedKeyConfigured,enabled:catalogMode&&explicit&&dedicatedKeyConfigured,realOrderingEnabled:false};
}
function normalized(raw,key){
  if(typeof raw!=="string"||raw.includes(key)||/LootPaglu_[a-z0-9]{16,}/i.test(raw))return "";
  return Array.from(raw.replace(/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g," ").replace(/(?:https?:\/\/|www\.|tg:\/\/|mailto:)\S+|\S+@\S+\.\S+/gi," ").replace(/\[[a-z_-]+\]|[<>]/gi," ").replace(/\s+/g," ").trim()).slice(0,95).join("");
}
// Keep the supplier decimals without math, margin, currency conversion or padding.
function sourceDecimal(value){
  if(typeof value==="number" && (!Number.isFinite(value)||value<0))return null;
  if(typeof value!=="string"&&typeof value!=="number")return null;
  const m=/^(0|[1-9][0-9]{0,10})(?:\.([0-9]{1,8}))?$/.exec(String(value));
  if(!m || (typeof value==="number"&&(m[1]+(m[2]||"")).replace(/^0+/,"").length>15))return null;
  const fraction=m[2]?.replace(/0+$/,"");
  return fraction?m[1]+"."+fraction:m[1];
}
function products(b,key,withPrices){
  if(!Array.isArray(b?.services)||b.services.length>2000||![undefined,true,"ok","success"].includes(b.status))return null;
  const seen=new Map(), conflict=new Set();
  for(const p of b.services){
    const id=p?.service_id;
    if(typeof id!=="string"||!/^[A-Za-z0-9_-]{1,54}$/.test(id))continue;
    const name=normalized(p.name,key),raw=typeof p.available_stock==="string"&&/^\d{1,15}$/.test(p.available_stock)?Number(p.available_stock):p.available_stock;
    const stock=Number.isSafeInteger(raw)&&raw>=0?raw:null;
    const prices=withPrices?Object.freeze({
      upi:sourceDecimal(p?.prices?.upiPrice),
      crypto:sourceDecimal(p?.prices?.cryptoPrice)
    }):null;
    const row=name?Object.freeze({name,stock,...(withPrices?{prices}:{})}):null;
    if(!seen.has(id))seen.set(id,row);
    else if(!row||!seen.get(id)||seen.get(id).name!==name||seen.get(id).stock!==stock||JSON.stringify(seen.get(id).prices)!==JSON.stringify(row.prices))conflict.add(id);
  }
  return Object.freeze([...seen].flatMap(([id,row])=>row&&!conflict.has(id)?[row]:[]));
}
async function boundedJSON(res){
  if(!res.body||Number(res.headers.get("content-length"))>BYTES)return null;
  const rd=res.body.getReader(),d=new TextDecoder("utf-8",{fatal:true});let text="",n=0;
  try{
    while(true){
      const {value,done}=await rd.read();if(done)break;
      n+=value.byteLength;if(n>BYTES){void rd.cancel().catch(()=>{});return null;}
      text+=d.decode(value,{stream:true});
    }
    return JSON.parse(text+d.decode());
  }catch{return null;}finally{rd.releaseLock();}
}
export async function fetchLivePagluCatalog(e={}, {fetchImpl,reserveSlot,now=Date.now}={}){
  const readiness=livePagluCatalogReadiness(e);
  const nope=reason=>({ok:false,reason,readiness});
  if(!readiness.enabled)return nope("CATALOG_NOT_CONFIGURED");
  if(typeof fetchImpl!=="function"||typeof now!=="function"||(reserveSlot!==undefined&&typeof reserveSlot!=="function"))
    return nope("CATALOG_DEPENDENCIES");
  if(reserveSlot)try{await reserveSlot();}catch{return nope("CATALOG_RATE_LIMIT");}
  try{
    const t=now(),key=e.LIVE_PAGLU_READONLY_API_KEY;
    const res=await fetchImpl(ENDPOINT,{method:"GET",redirect:"manual",headers:{Accept:"application/json","Cache-Control":"no-cache","X-API-Key":key},signal:AbortSignal.timeout(DEADLINE)});
    if(!res)return nope("CATALOG_UNREACHABLE");
    const status=res.status;
    if(res.redirected||(status>=300&&status<400)||(res.url&&res.url!==ENDPOINT))return nope("CATALOG_REDIRECT");
    if(status!==200)return nope(({401:"CATALOG_AUTH_REJECTED",403:"CATALOG_ACCESS_DENIED",429:"CATALOG_RATE_LIMIT"})[status]??(status>=500?"CATALOG_PROVIDER_ERROR":"CATALOG_UNAVAILABLE"));
    const rows=products(await boundedJSON(res),key,e.CATALOG_SOURCE_PRICES==="YES"),observedAt=now();
    if(!rows||!recent(t,observedAt,DEADLINE))return nope("CATALOG_INVALID");
    const snapshot=Object.freeze({kind:"live_public_catalog",observedAt,products:rows,payable:false});
    proofs.add(snapshot);
    return {ok:true,snapshot,readiness};
  }catch(error){return nope(["TimeoutError","AbortError"].includes(error?.name)?"CATALOG_TIMEOUT":"CATALOG_UNREACHABLE");}
}
export const readFreshLivePagluCatalog=(s,now=Date.now())=>proofs.has(s)&&recent(s.observedAt,now,TTL)?s.products:null;
