const URL="https://lootpaglu.in/api/v1/products", TTL=120_000, BYTE_CAP=1_000_000;
const IDS=/^[A-Za-z0-9_-]{1,48}$/;
const proofs=new WeakSet();
const recent=(n,clock)=>Number.isSafeInteger(n)&&Number.isSafeInteger(clock)&&n>=0&&clock>=n&&clock-n<=TTL;
export function pagluCatalogReadiness(env={}){
  const sandbox=env.APP_MODE==="sandbox"&&env.SANDBOX_FULL_PACKAGE==="YES";
  const explicit=env.SANDBOX_PAGLU_CATALOG_PREVIEW==="YES";
  const dedicatedKeyConfigured=typeof env.PAGLU_READONLY_API_KEY==="string"&&/^[\x21-\x7e]{16,512}$/.test(env.PAGLU_READONLY_API_KEY);
  return {sandbox,explicit,dedicatedKeyConfigured,enabled:sandbox&&explicit&&dedicatedKeyConfigured,realOrderingEnabled:false};
}
function normalized(s){
  if(typeof s!=="string")return "";
  return Array.from(s.replace(/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g," ").replace(/https?:\/\/\S+|\[[a-z_-]+\]/gi," ").replace(/\s+/g," ").trim()).slice(0,95).join("");
}
function rows(body){
  if(!Array.isArray(body?.services)||body.services.length>2000||![undefined,true,"ok","success"].includes(body.status))return null;
  const seen=new Map(),conflict=new Set();
  for(const p of body.services){
    if(typeof p?.service_id!=="string"||!IDS.test(p.service_id))continue;
    const id=p.service_id,name=normalized(p.name);
    const raw=typeof p.available_stock==="string"&&/^\d{1,15}$/.test(p.available_stock)?Number(p.available_stock):p.available_stock;
    const stock=Number.isSafeInteger(raw)&&raw>=0?raw:null;
    const product=name?Object.freeze({id,name,stock}):null;
    const prior=seen.get(id);
    if(!seen.has(id))seen.set(id,product);
    else if(!prior||!product||prior.name!==name||prior.stock!==stock)conflict.add(id);
  }
  return Object.freeze([...seen.values()].filter(p=>p&&!conflict.has(p.id)));
}
async function boundedJSON(res){
  if(!res.body||Number(res.headers.get("content-length"))>BYTE_CAP)return null;
  const rd=res.body.getReader(),d=new TextDecoder("utf-8",{fatal:true});let text="",length=0;
  try{
    while(true){
      const {value,done}=await rd.read();if(done)break;
      length+=value.byteLength;if(length>BYTE_CAP){void rd.cancel().catch(()=>{});return null;}
      text+=d.decode(value,{stream:true});
    }
    return JSON.parse(text+d.decode());
  }catch{return null;}finally{rd.releaseLock();}
}
export async function fetchPagluCatalogStage(env={}, {fetchImpl,reserveSlot,now=Date.now}={}){
  const readiness=pagluCatalogReadiness(env);
  const nope=reason=>({ok:false,reason,readiness});
  if(!readiness.enabled)return nope("CATALOG_NOT_CONFIGURED");
  if(typeof fetchImpl!=="function"||typeof reserveSlot!=="function")return nope("CATALOG_PROBE_DEPENDENCIES");
  try{await reserveSlot();}catch{return nope("CATALOG_RATE_LIMIT");}
  try{
    const start=now();
    const res=await fetchImpl(URL,{method:"GET",redirect:"error",headers:{Accept:"application/json","Cache-Control":"no-cache","X-API-Key":env.PAGLU_READONLY_API_KEY},signal:AbortSignal.timeout(6000)});
    if(res?.status!==200||res.redirected||(res.url&&res.url!==URL))return nope(res?.status===429?"CATALOG_RATE_LIMIT":"CATALOG_UNAVAILABLE");
    const products=rows(await boundedJSON(res)),observedAt=now();
    if(!products||!recent(start,observedAt))return nope("CATALOG_INVALID");
    const snapshot=Object.freeze({kind:"paglu_read_only_preview",observedAt,products,payable:false});
    proofs.add(snapshot);
    return {ok:true,snapshot,readiness};
  }catch{return nope("CATALOG_UNREACHABLE");}
}
export const readFreshPagluCatalog=(s,n=Date.now())=>proofs.has(s)&&recent(s.observedAt,n)?s.products:null;
export function checkPagluCatalogQuantity({snapshot,serviceId,quantity,now=Date.now()}={}){
  const availableStock=readFreshPagluCatalog(snapshot,now)?.find(p=>p.id===serviceId)?.stock??null;
  return {availableStock,perOrderLimit:null,payable:false,withinReportedStock:availableStock!==null&&Number.isSafeInteger(quantity)&&quantity>0&&quantity<=availableStock};
}
