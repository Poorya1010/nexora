const DAY=86_400_000;
// Removes only sandbox handles/text from D1. Does not delete Telegram's own copy.
export async function pruneSandboxTransferData(env,{now=Date.now()}={}){
  if(env.APP_MODE!=="sandbox"||!env.DB||!Number.isSafeInteger(now)||now<1_000_000_000_000)return false;
  const schema=await env.DB.prepare("SELECT COUNT(*) n FROM sqlite_master WHERE type='table' AND name IN ('sandbox_transfer_registration','sandbox_transfer_reviews')").first();
  if(Number(schema?.n)!==2)return false;
  const receiptCutoff=new Date(now-7*DAY).toISOString();
  const notesCutoff=new Date(now-30*DAY).toISOString();
  await env.DB.batch([
    env.DB.prepare("DELETE FROM sandbox_transfer_registration WHERE expires_at<=?1").bind(now),
    env.DB.prepare("DELETE FROM app_settings WHERE setting_key GLOB 'sandbox_transfer_review_prompt:*' AND json_valid(setting_value) AND CAST(json_extract(setting_value,'$.until') AS INTEGER)<=?1").bind(now),
    env.DB.prepare("UPDATE sandbox_transfer_reviews SET file_id=NULL WHERE file_id IS NOT NULL AND submitted_at<=?1").bind(receiptCutoff),
    env.DB.prepare("UPDATE sandbox_transfer_reviews SET reason=CASE WHEN reviewed_at<=?1 THEN NULL ELSE reason END,user_reply=CASE WHEN replied_at<=?1 THEN NULL ELSE user_reply END WHERE (reason IS NOT NULL AND reviewed_at<=?1) OR (user_reply IS NOT NULL AND replied_at<=?1)").bind(notesCutoff)
  ]);
  return true;
}
