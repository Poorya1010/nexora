const PAGLU="https://lootpaglu.in/api/v1/products";
const RATE="https://apiv2.nobitex.ir/v3/orderbook/USDTIRT";
const TTL=120000,TIMEOUT=5000,MAX=1_000_000;
const S=1_000_000n;
const natural=x=>Number.isSafeInteger(x)&&x>=0;
const fresh=(at,now,ttl=TTL)=>natural(at)&&natural(now)&&now>=at&&now-at<=ttl;
export const fixtureProducts=Object.freeze([Object.freeze({id:"demo-music",name:"اشتراک موسیقی آزمایشی",
 description:"محصول نمونه؛ پرداخت و تحویل واقعی انجام نمی‌شود.",stock:5,maxQuantity:1,unitToman:159000,floorToman:143100})]);
function fixed(v,p=6){
 if(!["number","string"].includes(typeof v))return null;
 const m=new RegExp("^(\\d{1,15})(?:\\.(\\d{1,"+p+"}))?$").exec(String(v));
 return m?BigInt(m[1])*10n**BigInt(p)+BigInt((m[2]??"").padEnd(p,"0")):null;
}
const decimal=n=>String(n/S)+((n%S)?"."+String(n%S).padStart(6,"0").replace(/0+$/,""):"");
export function quoteToman({costUsdt,rateToman,feeToman=0,marginPct=10,roundTo=1}={}){
 const c=fixed(costUsdt),r=fixed(rateToman),m=fixed(marginPct,2);
 if(c===null||r===null||m===null||c<=0n||r<=0n||m>=10000n||!natural(feeToman)||!natural(roundTo)||roundTo<1)return null;
 const step=BigInt(roundTo),num=(c*r+BigInt(feeToman)*S*S)*10000n,den=(10000n-m)*S*S*step;
 const amount=(num+den-1n)/den*step;
 return amount>BigInt(Number.MAX_SAFE_INTEGER)?null:Number(amount);
}
const measure=v=>typeof v==="string"&&/^\d{1,16}$/.test(v)?Number(v):v;
const stock=v=>natural(measure(v))?measure(v):null;
function clean(v,max,key){
 if(typeof v!=="string"||(key&&v.includes(key))||/LootPaglu_[a-z0-9]{16,}/i.test(v))return "";
 return Array.from(v.replace(/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069<>]/gu," ")
   .replace(/(?:https?:\/\/|www\.|tg:\/\/|mailto:)\S+|\S+@\S+\.\S+/giu," ").replace(/\s+/gu," ").trim()).slice(0,max).join("");
}
export function normalizeSupplierCatalog(body,{perOrderCapField,forbiddenText}={}){
 if(!Array.isArray(body?.services)||body.services.length>2000||![undefined,true,"ok","success"].includes(body.status))return null;
 const distinct=new Map(),bad=new Set();
 const cap=typeof perOrderCapField==="string"&&/^[a-z][a-z0-9_]{0,40}$/.test(perOrderCapField)?perOrderCapField:null;
 for(const p of body.services){
   if(typeof p?.service_id!=="string"||!/^[A-Za-z0-9_-]{1,48}$/.test(p.service_id))continue;
   const id=p.service_id,name=clean(p.name,95,forbiddenText),n=stock(p.available_stock), cost=fixed(p.prices?.cryptoPrice??p.cryptoPrice);
   const maxQuantity=n===null||n===0||p.requires_shein_verification===true?0:Math.min(n,cap&&Object.hasOwn(p,cap)?stock(p[cap])??1:1);
   const item=name?Object.freeze({id,name,description:clean(p.description,280,forbiddenText),stock:n,maxQuantity,costUsdt:cost>0n?decimal(cost):null}):null;
   if(!distinct.has(id))distinct.set(id,item);
   else if(JSON.stringify(distinct.get(id))!==JSON.stringify(item))bad.add(id);
 }
 return Object.freeze([...distinct].filter(([id,p])=>p&&!bad.has(id)).map(([,p])=>p));
}
export function parseNobitexRateToman(body,{priceUnit,now=Date.now()}={}){
 if(body?.status!=="ok"||!fresh(body.lastUpdate,now)||!Array.isArray(body.asks)||!["IRR","TOMAN"].includes(priceUnit))return null;
 const a=body.asks[0];if(!Array.isArray(a)||!(fixed(a[1])>0n))return null;
 const r=fixed(a[0],priceUnit==="IRR"?5:6);
 return r>0n?Object.freeze({rateToman:decimal(r),observedAt:body.lastUpdate,source:"nobitex-public-orderbook"}):null;
}
async function requestJson(url,{fetchImpl,headers={},now}){
 if(typeof fetchImpl!=="function")return null;
 try{
   const t=now();
   const r=await fetchImpl(url,{method:"GET",redirect:"manual",headers:{Accept:"application/json","Cache-Control":"no-cache",...headers},signal:AbortSignal.timeout(TIMEOUT)});
   if(r?.status!==200||r.redirected||(r.url&&r.url!==url)||!r.body||Number(r.headers.get("content-length"))>MAX)return null;
   const reader=r.body.getReader(),d=new TextDecoder("utf-8",{fatal:true});let text="",n=0;
   try{while(true){const {done,value}=await reader.read();if(done)break;n+=value.length;if(n>MAX){void reader.cancel().catch(()=>{});return null}text+=d.decode(value,{stream:true})}
      const observedAt=now();return fresh(t,observedAt,TIMEOUT)?{body:JSON.parse(text+d.decode()),observedAt}:null;
   }finally{reader.releaseLock()}
 }catch{return null;}
}
// These read-only adapters are not invoked by the demo Worker. Authorization and inputs are explicit.
export async function fetchSupplierCatalog({approved=false,readOnlyKey,perOrderCapField,fetchImpl,reserveSlot,now=Date.now}={}){
 if(approved!==true||typeof readOnlyKey!=="string"||! /^[\x21-\x7e]{16,512}$/.test(readOnlyKey)||typeof reserveSlot!=="function")return null;
 try{await reserveSlot()}catch{return null}
 const r=await requestJson(PAGLU,{fetchImpl,now,headers:{"X-API-Key":readOnlyKey}});
 if(!r)return null;
 const products=normalizeSupplierCatalog(r.body,{perOrderCapField,forbiddenText:readOnlyKey});
 return products?Object.freeze({products,observedAt:r.observedAt,source:"paglu-products-readonly"}):null;
}
export async function fetchNobitexRateToman({approved=false,priceUnit,fetchImpl,now=Date.now}={}){
 if(approved!==true||!["IRR","TOMAN"].includes(priceUnit))return null;
 const r=await requestJson(RATE,{fetchImpl,now});
 return r?parseNobitexRateToman(r.body,{priceUnit,now:r.observedAt}):null;
}
