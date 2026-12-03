import { parseNobitexOrderbookRate } from "./transfer-pricing.js";

const NOBITEX_URL = "https://apiv2.nobitex.ir/v3/orderbook/USDTIRT";
const MAX_BODY_BYTES = 128 * 1024;
const MAX_TIMEOUT_MS = 6000;
export const NOBITEX_MAX_AGE_MS = 120_000;
export const SYNTHETIC_MAX_AGE_MS = 30 * 60_000;

class TransferRateError extends Error {
  constructor(code, httpStatus) {
    super(code);
    this.name = "TransferRateError";
    this.code = code;
    this.httpStatus = httpStatus;
  }
}
const problem=(code,httpStatus)=>new TransferRateError(code,httpStatus);
const validEpoch=ms=>Number.isSafeInteger(ms)&&ms>=1_000_000_000_000&&ms<=9_999_999_999_999;
const positiveRate=x=>typeof x==="number"?Number.isSafeInteger(x)&&x>0:typeof x==="string"&&/^[1-9]\d{0,23}$/.test(x);
function assertFresh(observed,current,maxAge){
  if(!validEpoch(observed)||!validEpoch(current))throw problem("TRANSFER_RATE_TIMESTAMP_INVALID");
  if(observed>current)throw problem("TRANSFER_RATE_FROM_FUTURE");
  if(current-observed>maxAge)throw problem("TRANSFER_RATE_STALE");
}

export function sandboxTransferRateMode(env){
  if(env?.APP_MODE!=="sandbox"||env.SANDBOX_FULL_PACKAGE!=="YES"||env.SANDBOX_TRANSFER_CHECKOUT!=="YES")return "disabled";
  const flag=env.SANDBOX_TRANSFER_NOBITEX_RATE;
  if(flag==="YES")return "nobitex_read_only";
  return flag===undefined||flag===""||flag==="NO"?"synthetic":"invalid";
}

async function parseBounded(response){
  const media=response.headers.get("content-type")?.split(";",1)[0].trim();
  if(!/^application\/(?:[A-Za-z0-9._+-]+\+)?json$/i.test(media??""))throw problem("TRANSFER_RATE_INVALID_RESPONSE");
  const contentLength=response.headers.get("content-length");
  if(contentLength!==null&&(!/^\d{1,10}$/.test(contentLength)||Number(contentLength)>MAX_BODY_BYTES))
    throw problem("TRANSFER_RATE_PAYLOAD_TOO_LARGE");
  if(!response.body)throw problem("TRANSFER_RATE_INVALID_RESPONSE");
  const reader=response.body.getReader(), decoder=new TextDecoder("utf-8",{fatal:true});
  let text="", size=0, complete=false;
  try{
    while(true){
      const {value,done}=await reader.read();
      if(done){complete=true;break;}
      size+=value.byteLength;
      if(size>MAX_BODY_BYTES)throw problem("TRANSFER_RATE_PAYLOAD_TOO_LARGE");
      text+=decoder.decode(value,{stream:true});
    }
    text+=decoder.decode();
    return JSON.parse(text);
  }catch(e){
    if(e instanceof TransferRateError)throw e;
    throw problem("TRANSFER_RATE_INVALID_RESPONSE");
  }finally{
    if(!complete)void reader.cancel().catch(()=>{});
    reader.releaseLock();
  }
}

export async function freshNobitexRate({fetchImpl=globalThis.fetch,now=Date.now,timeoutMs=MAX_TIMEOUT_MS}={}){
  if(!Number.isSafeInteger(timeoutMs)||timeoutMs<1||timeoutMs>MAX_TIMEOUT_MS)throw problem("TRANSFER_RATE_CONFIG_INVALID");
  const controller=new AbortController();
  let timer;
  const deadline=new Promise((_,reject)=>{
    timer=setTimeout(()=>{reject(problem("TRANSFER_RATE_TIMEOUT"));controller.abort();},timeoutMs);
  });
  const result=(async()=>{
    let response;
    try{
      // Nobitex's documented public read-only market-data endpoint. Never forward credentials,
      // runtime headers, Telegram identifiers, custom URLs, or follow redirects.
      response=await fetchImpl(NOBITEX_URL,{
        method:"GET",redirect:"manual",credentials:"omit",
        headers:{Accept:"application/json","Cache-Control":"no-cache"},signal:controller.signal
      });
    }catch{
      throw problem(controller.signal.aborted?"TRANSFER_RATE_TIMEOUT":"TRANSFER_RATE_NETWORK");
    }
    if((response?.status>=300&&response.status<400)||response?.redirected||(response?.url&&response.url!==NOBITEX_URL)) {
      controller.abort();
      throw problem("TRANSFER_RATE_REDIRECT");
    }
    if(response?.status!==200) {
      controller.abort();
      throw problem("TRANSFER_RATE_HTTP",Number.isInteger(response?.status)&&response.status>=100&&response.status<=599?response.status:undefined);
    }
    const raw=await parseBounded(response);
    // v3 returns integer Unix milliseconds; do not treat receipt time or
    // last trade time as a fresh book observation.
    const book=raw&&Object.hasOwn(raw,"USDTIRT")?raw.USDTIRT:raw;
    assertFresh(book?.lastUpdate,now(),NOBITEX_MAX_AGE_MS);
    try{return Object.freeze(parseNobitexOrderbookRate(raw,{symbol:"USDTIRT",priceUnit:"IRR"}));}
    catch{throw problem("TRANSFER_RATE_INVALID_RESPONSE");}
  })();
  try{return await Promise.race([result,deadline]);}
  finally{clearTimeout(timer);}
}

/** Never fall back to synthetic FX if a real, read-only quote was requested. */
export async function resolveSandboxTransferRate(env,snapshot,options={}){
  const mode=sandboxTransferRateMode(env);
  if(mode==="disabled")throw problem("TRANSFER_RATE_DISABLED");
  if(mode==="invalid")throw problem("TRANSFER_RATE_CONFIG_INVALID");
  if(mode==="nobitex_read_only")return freshNobitexRate(options);
  if(snapshot?.source!=="mock-paglu-nobitex"||snapshot.synthetic!==true||!positiveRate(snapshot.fxIrrPerUsdt))
    throw problem("TRANSFER_RATE_SYNTHETIC_INVALID");
  assertFresh(snapshot.syncedAt,(options.now??Date.now)(),SYNTHETIC_MAX_AGE_MS);
  return Object.freeze({source:"synthetic",irrPerUsdt:snapshot.fxIrrPerUsdt,observedAt:snapshot.syncedAt});
}

/** Only an explicitly configured admin in their own private chat can probe. */
export async function inspectSandboxTransferRate(env,{requesterId,chat}={},options={}){
  if(!Number.isSafeInteger(requesterId)||requesterId<1||String(requesterId)!==String(env?.ADMIN_TELEGRAM_ID??"")||
    chat?.type!=="private"||chat.id!==requesterId)return null;
  const mode=sandboxTransferRateMode(env);
  if(mode!=="nobitex_read_only")return {
    mode,status:mode==="invalid"?"unavailable":mode,
    ...(mode==="invalid"?{code:"TRANSFER_RATE_CONFIG_INVALID"}:{})
  };
  try{
    const rate=await freshNobitexRate(options);
    const ageMs=(options.now??Date.now)()-Date.parse(rate.observedAt);
    return {mode,status:"fresh",observedAt:rate.observedAt,ageMs,rateIrrPerUsdt:rate.irrPerUsdt};
  }catch(e){
    return {mode,status:"unavailable",code:e instanceof TransferRateError?e.code:"TRANSFER_RATE_FAILED",
      ...(Number.isInteger(e?.httpStatus)?{httpStatus:e.httpStatus}:{})};
  }
}
