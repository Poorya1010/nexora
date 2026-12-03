import {readFreshLivePagluCatalog} from "./live-paglu-catalog.js";

const HOOK = "https://nexora-catalog.pooryarezazadeh1.workers.dev/telegram/webhook";
const SETUP = new URL("/_ops/catalog-connect", HOOK).href;
const KEY = /^(\d{13})\.([a-f0-9]{64})$/;
const SAME_BOT = "nexorashop1bot";
const MAX_AGE = 20 * 60_000;
const response = (status, state) => Response.json({state}, {status, headers:{"Cache-Control":"no-store"}});
function equal(a,b) {
  if(typeof a !== "string" || a.length !== b.length) return false;
  let diff=0;
  for(let i=0;i<b.length;i++) diff|=a.charCodeAt(i)^b.charCodeAt(i);
  return diff===0;
}

export async function connectCatalog(req,e,{cfg,now,fetchImpl,checkSupplier}){
  // The key is one-off, time-bounded, separate from the Telegram webhook secret, and never enters a URL.
  const key=typeof e.CATALOG_BOOTSTRAP_KEY==="string"?KEY.exec(e.CATALOG_BOOTSTRAP_KEY):null;
  const remaining=key?Number(key[1])-now():0;
  if(req.method!=="POST"||req.url!==SETUP||e.APP_MODE!=="catalog"||!key||remaining<=0||remaining>MAX_AGE||
      !equal(req.headers.get("Authorization"),"Bearer "+key[2])) return response(404,"not_found");
  if(!cfg.configured||cfg.username!==SAME_BOT||e.CATALOG_TELEGRAM_WEBHOOK_SECRET===key[2])
    return response(409,"catalog_config_incomplete");
  const prefix="https://api.telegram.org/bot"+e.CATALOG_TELEGRAM_BOT_TOKEN+"/";
  let step="telegram_identity";
  const call=async (method,body={})=>{
    const r=await fetchImpl(prefix+method,{method:"POST",redirect:"manual",signal:AbortSignal.timeout(6000),
      headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});
    // Older Workers reject redirect:"error" before making a request. Manual never follows a redirect.
    if(r.redirected||(r.status>=300&&r.status<400))throw new Error("redirect_refused");
    const j=await r.json().catch(()=>null);
    if(!j&&r.status>=200&&r.status<300)throw new Error("invalid_response");
    if(!r.ok||j?.ok!==true){
      const code=Number(j?.error_code??r.status);
      const kind=code===401?"unauthorized":code===404?"not_found":code===429?"rate_limited":"rejected";
      throw new Error(kind);
    }
    return j.result;
  };
  try {
    const who=await call("getMe");
    if(who?.is_bot!==true||String(who.username).toLowerCase()!==SAME_BOT) return response(409,"wrong_bot");
    step="telegram_existing_webhook";
    const old=await call("getWebhookInfo");
    if(typeof old?.url!=="string") return response(502,"telegram_check_failed");
    if(old.url&&old.url!==HOOK) return response(409,"different_webhook_already_set");
    // Run the same read-only catalogue request from the deployed Worker, without enabling user-facing responses.
    step="supplier_catalog";
    const supplier=await checkSupplier();
    if(supplier?.ok!==true){
      const code=({CATALOG_NOT_CONFIGURED:"supplier_key_config",CATALOG_AUTH_REJECTED:"supplier_http_401",
        CATALOG_ACCESS_DENIED:"supplier_http_403",CATALOG_RATE_LIMIT:"supplier_rate_limited",
        CATALOG_REDIRECT:"supplier_redirect_refused",CATALOG_TIMEOUT:"supplier_timeout",
        CATALOG_PROVIDER_ERROR:"supplier_server_error",CATALOG_UNREACHABLE:"supplier_network_error",
        CATALOG_INVALID:"supplier_unexpected_catalog"})[supplier?.reason];
      return response(424,typeof code==="string"?code:"supplier_catalog_unverified");
    }
    const items=readFreshLivePagluCatalog(supplier.snapshot,now());
    if(!items) return response(424,"supplier_catalog_unverified");
    if(!items.some(p=>Number.isSafeInteger(p.stock)&&p.stock>0)) return response(424,"supplier_no_positive_stock");
    if(Number(key[1])<=now()) return response(409,"setup_expired");
    if(old.url===HOOK) return response(200,"webhook_already_matches");
    step="telegram_register";
    const set=await call("setWebhook",{url:HOOK,secret_token:e.CATALOG_TELEGRAM_WEBHOOK_SECRET,
      allowed_updates:["message","callback_query"],drop_pending_updates:false});
    if(set!==true) return response(502,"telegram_set_unconfirmed");
    step="telegram_verify";
    const confirm=await call("getWebhookInfo");
    return confirm?.url===HOOK?response(200,"webhook_verified"):response(502,"telegram_set_unconfirmed");
  } catch (error) {
    // All values here are codes we own; do not reflect a provider's body, exception or request URL.
    const known=["unauthorized","not_found","rate_limited","rejected","redirect_refused","invalid_response"];
    const kind=known.includes(error?.message)?error.message:error?.name==="TimeoutError"?"timeout":"request_failed";
    return response(502,step+"_"+kind);
  }
}
