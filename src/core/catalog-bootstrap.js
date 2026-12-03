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
  const call=async (method,body={})=>{
    const r=await fetchImpl(prefix+method,{method:"POST",redirect:"error",signal:AbortSignal.timeout(6000),
      headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});
    const j=await r.json();
    if(!r.ok||j?.ok!==true)throw new Error("telegram_rejected");
    return j.result;
  };
  try {
    const who=await call("getMe");
    if(who?.is_bot!==true||String(who.username).toLowerCase()!==SAME_BOT) return response(409,"wrong_bot");
    const old=await call("getWebhookInfo");
    if(typeof old?.url!=="string") return response(502,"telegram_check_failed");
    if(old.url&&old.url!==HOOK) return response(409,"different_webhook_already_set");
    // Run the same read-only catalogue request from the deployed Worker, without enabling user-facing responses.
    if(!await checkSupplier()) return response(424,"supplier_catalog_unverified");
    if(Number(key[1])<=now()) return response(409,"setup_expired");
    if(old.url===HOOK) return response(200,"webhook_already_matches");
    const set=await call("setWebhook",{url:HOOK,secret_token:e.CATALOG_TELEGRAM_WEBHOOK_SECRET,
      allowed_updates:["message","callback_query"],drop_pending_updates:false});
    if(set!==true) return response(502,"telegram_set_unconfirmed");
    const confirm=await call("getWebhookInfo");
    return confirm?.url===HOOK?response(200,"webhook_verified"):response(502,"telegram_set_unconfirmed");
  } catch {
    return response(502,"provider_check_failed");
  }
}
