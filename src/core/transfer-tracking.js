export function parseTransferTrackingCommand(text) {
  const match=/^(?:پیگیری|\/track)\s+([0-9۰-۹٠-٩]{1,9})$/u.exec(String(text??"").trim());
  if(!match)return null;
  const number=Number(match[1].replace(/[۰-۹٠-٩]/g,d=>String(d.charCodeAt(0)-(d>="۰"?0x06f0:0x0660))));
  return Number.isSafeInteger(number)&&number>0?number:null;
}

export const transferTrackingLabel = (number, fallback) =>
  Number.isSafeInteger(number)&&number>0 ? "کد پیگیری: "+number : "کد پیگیری: "+fallback;

export async function readTransferTrackingNumber(db,orderId,ownerId) {
  const row=await db.prepare(`SELECT t.number FROM sandbox_transfer_tracking t
    JOIN sandbox_transfer_orders o ON o.id=t.order_id
    WHERE o.id=?1 AND o.telegram_id=?2`).bind(orderId,String(ownerId)).first();
  return row?.number??null;
}
