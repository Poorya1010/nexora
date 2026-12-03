import { sendMessage, sendProtectedMessage } from "../integrations/telegram.js";
import { createSandboxDelivery } from "../core/sandbox.js";

const ORDER_ID=/^(?:stars_|sandbox_|manual_)[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const key=id=>"sandbox.delivery.v1:"+id;
const approved=(env,order)=>env.APP_MODE==="sandbox"&&env.SANDBOX_FULL_PACKAGE==="YES"&&ORDER_ID.test(order?.id)&&order.status==="delivered";
export function syntheticDeliveryCodes(order) {
  if(!ORDER_ID.test(order?.id)||order?.status!=="delivered"||!Number.isInteger(order.quantity)||order.quantity<1||order.quantity>20)return [];
  const expected=createSandboxDelivery(order.id,order.quantity);
  try{
    const actual=JSON.parse(order.delivered_products_json);
    return Array.isArray(actual)&&actual.length===expected.length&&actual.every((code,i)=>code===expected[i])?actual:[];
  }catch{return [];}
}
export const sandboxDeliveryAckButton=order=>ORDER_ID.test(order?.id)?
  {text:"✅ کد آزمایشی را گرفتم",callback_data:"dack:"+order.id,style:"success"}:null;

export async function readDeliveryEvidence(env,orderId) {
  if(env.APP_MODE!=="sandbox"||env.SANDBOX_FULL_PACKAGE!=="YES"||!ORDER_ID.test(orderId))return null;
  const row=await env.DB.prepare("SELECT setting_value FROM app_settings WHERE setting_key=?1").bind(key(orderId)).first();
  try{
    const v=JSON.parse(row?.setting_value);
    return ["sent","failed","unknown"].includes(v?.status)&&Number.isSafeInteger(v.attempts)?
      {status:v.status,at:v.at,attempts:v.attempts,channel:"telegram",recordedAt:v.recordedAt??undefined,acknowledgedAt:v.acknowledgedAt??undefined}:null;
  }catch{return null;}
}
export async function recordSandboxCodeCreation(env,order) {
  if(!approved(env,order)||typeof order.updated_at!=="string") return;
  try {
  await env.DB.prepare(`INSERT INTO app_settings(setting_key,setting_value,updated_at)
    VALUES(?1,json_object('status','unknown','attempts',0,'recordedAt',?2),?2)
    ON CONFLICT(setting_key) DO UPDATE SET setting_value=json_set(
      CASE WHEN json_valid(app_settings.setting_value) THEN app_settings.setting_value ELSE '{}' END,
      '$.recordedAt',COALESCE(json_extract(CASE WHEN json_valid(app_settings.setting_value) THEN app_settings.setting_value ELSE '{}' END,'$.recordedAt'),?2))`)
    .bind(key(order.id),order.updated_at).run();
  } catch { console.warn("nexora_delivery_evidence_unavailable"); }
}
async function record(env,order,status,at){
  // If a Telegram send has ever succeeded, later transport failures do not erase it.
  await env.DB.prepare(`INSERT INTO app_settings(setting_key,setting_value,updated_at)
    VALUES(?1,json_object('status',?2,'at',?3,'attempts',1),?3)
    ON CONFLICT(setting_key) DO UPDATE SET setting_value=json_set(
      CASE WHEN json_valid(app_settings.setting_value) THEN app_settings.setting_value ELSE '{}' END,
      '$.attempts',COALESCE(json_extract(CASE WHEN json_valid(app_settings.setting_value) THEN app_settings.setting_value ELSE '{}' END,'$.attempts'),0)+1,
      '$.status',CASE WHEN json_extract(CASE WHEN json_valid(app_settings.setting_value) THEN app_settings.setting_value ELSE '{}' END,'$.status')='sent'
        THEN 'sent' ELSE ?2 END,
      '$.at',CASE WHEN json_extract(CASE WHEN json_valid(app_settings.setting_value) THEN app_settings.setting_value ELSE '{}' END,'$.status')='sent'
        THEN json_extract(app_settings.setting_value,'$.at') ELSE ?3 END),updated_at=?3`).bind(key(order.id),status,at).run();
}

export async function sendTrackedReceipt(env,chatId,order,text,markup,codes){
  const tracking=approved(env,order)&&/^[1-9]\d{0,15}$/.test(String(chatId))&&String(chatId)===String(order.telegram_id)&&codes?.length>0;
  let reply_markup=markup;
  if(tracking)reply_markup={...markup,inline_keyboard:[...(markup?.inline_keyboard??[]),[sandboxDeliveryAckButton(order)]]};
  let result;
  try { result=await (codes?.length ? sendProtectedMessage : sendMessage)(env,chatId,text,{reply_markup}); }
  catch(e) {
    if(tracking)await record(env,order,Number.isInteger(e?.status)&&e.status>=400&&e.status<500?"failed":"unknown",new Date().toISOString()).catch(()=>{});
    throw e;
  }
  if(tracking)await record(env,order,"sent",new Date().toISOString()).catch(()=>{console.warn("nexora_delivery_evidence_unavailable");});
  return result;
}
export async function confirmSandboxDelivery(env,orderId,userId){
  if(env.APP_MODE!=="sandbox"||env.SANDBOX_FULL_PACKAGE!=="YES"||!ORDER_ID.test(orderId)||!/^[1-9]\d{0,15}$/.test(String(userId)))return false;
  const t=new Date().toISOString();
  const result=await env.DB.prepare(`UPDATE app_settings SET setting_value=json_set(setting_value,'$.acknowledgedAt',COALESCE(json_extract(setting_value,'$.acknowledgedAt'),?1)),updated_at=?1
    WHERE setting_key=?2 AND json_valid(setting_value) AND json_extract(setting_value,'$.status')='sent'
    AND EXISTS(SELECT 1 FROM orders WHERE environment='sandbox' AND status='delivered' AND id=?3 AND telegram_id=?4 AND delivered_products_json IS NOT NULL)`)
    .bind(t,key(orderId),orderId,String(userId)).run();
  return Number(result.meta?.changes)===1;
}
