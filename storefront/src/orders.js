const REVIEW_MS=30*60_000;
const receiptRef=(value)=>/^DEMO-[A-Z0-9-]{4,36}$/.test(value)&&!/\d{12,}/.test(value.replace(/[^\d]/g,""));
export const money=(v)=>typeof v==="string"&&/^[1-9]\d{0,8}$/.test(v)?Number(v):null;
export const openOrder=(catalog, data, now)=>{
  const p=catalog.find(p=>p.id===data.productId);
  const q=money(data.quantity);
  if(!p||!q||!Number.isSafeInteger(p.stock)||!Number.isSafeInteger(p.maxQuantity)||
    q>p.stock||q>p.maxQuantity||!Number.isSafeInteger(p.unitToman)||p.unitToman<1)throw Error("stock");
  const total=p.unitToman*q;if(!Number.isSafeInteger(total))throw Error("amount");
  return {id:data.id,owner:data.owner,productId:p.id,productName:p.name,quantity:q,unitToman:p.unitToman,
    total,subtotal:total,floorToman:p.floorToman,createdAt:now,expiresAt:now+REVIEW_MS,status:"awaiting_payment",
    testTicket:[],deliveryAttempts:0,deliveryCode:null,receipt:null,notes:[]};
};
// Only a previously captured, timely, amount-matched synthetic receipt can
// leave an operator hold through approval. Late/mismatched receipts still need
// rejection or a separately designed exception workflow.
export function canReconcileReceipt(order) {
  const receipt=order?.receipt;
  return ["receipt_submitted","manual_review"].includes(order?.status)&&
    typeof receipt?.ref==="string"&&receiptRef(receipt.ref)&&receipt.amount===order.total&&
    Number.isSafeInteger(receipt.at)&&Number.isSafeInteger(order.createdAt)&&Number.isSafeInteger(order.expiresAt)&&
    receipt.at>=order.createdAt&&receipt.at<order.expiresAt;
}
export function changeOrder(order, action, f, now, usedRef) {
  const o=structuredClone(order);
  const move=(status)=>{o.status=status;o.updatedAt=now;return o;};
  const reason=String(f.note??"").trim().slice(0,200);
  switch(action){
    case "receipt": {
      if(o.status!=="awaiting_payment")throw Error("state");
      const ref=String(f.reference??"").trim().toUpperCase(), amount=money(f.observedToman);
      if(!receiptRef(ref)||!amount)throw Error("receipt");
      if(usedRef(ref))throw Error("duplicate");
      o.receipt={ref,amount,at:now};
      return move(now>=o.expiresAt||amount!==o.total?"manual_review":"receipt_submitted");
    }
    case "approve":{
      if(!canReconcileReceipt(o)||String(f.reference??"").trim().toUpperCase()!==o.receipt.ref||
         money(f.observedToman)!==o.total||(o.status==="manual_review"&&reason.length<3))throw Error("reconcile");
      if(reason) o.notes.push(reason);
      o.paidAt=now;
      return fulfill(o,f.scenario,now);
    }
    case "review":
      if(o.status!=="receipt_submitted")throw Error("state");
      if(reason) o.notes.push(reason); return move("manual_review");
    case "reject":
      if(!["receipt_submitted","manual_review"].includes(o.status))throw Error("state");
      if(reason) o.customerReason=reason;return move("rejected");
    case "confirm":
      if(!["delivered","received"].includes(o.status))throw Error("state");
      return o.status==="received"?o:move("received");
    case "resend":
      if(!["delivery_failed","delivered"].includes(o.status)||!o.deliveryCode)throw Error("state");
      o.deliveryAttempts+=1;return move("delivered");
    case "refund_request": if(o.status!=="refund_available")throw Error("state");return move("refund_requested");
    case "refund":
      if(o.status!=="refund_requested"||!receiptRef(String(f.reference??"")))throw Error("receipt");
      if(usedRef(f.reference))throw Error("duplicate");
      o.refund={ref:f.reference,at:now};return move("refunded");
    case "ticket":
    case "reply": {
      const body=String(f.message??f.note??"").trim();
      if(!body||body.length>400||o.testTicket.length>=12||/[0-9۰-۹٠-٩]{12,}/.test(body.replace(/[ -]/g,"")))throw Error("ticket");
      o.testTicket.push({from:action==="ticket"?"customer":"admin",body,at:now});return move(o.status);
    }
    default:throw Error("state");
  }
}
export function fulfill(order,scenario,now){
  if(!["ok","stockout","timeout","delivery_failed"].includes(scenario??"ok"))throw Error("scenario");
  const o={...order,updatedAt:now};
  if(scenario==="stockout"){o.status="refund_available";return o;}
  if(scenario==="timeout"){o.status="fulfilling_unknown";return o;}
  o.deliveryCode="DEMO-"+o.id.slice(0,8).toUpperCase();
  o.deliveryAttempts=1;
  o.status=scenario==="delivery_failed"?"delivery_failed":"delivered";
  return o;
}
export function customerOrder(o){
  const {owner,receipt,refund,notes,...view}=o;
  if(!["delivered","received"].includes(view.status)) view.deliveryCode=null;
  return view;
}
export function adminOrder(o){const {owner,deliveryCode,...view}=o;return {...view,customerId:owner,deliveryCode:deliveryCode?"ثبت شده (آزمایشی)":null};}
