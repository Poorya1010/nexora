import { answerCallbackQuery,sendMessage } from "../integrations/telegram.js";
import { countFa } from "./brand.js";
import { checkPagluCatalogQuantity,pagluCatalogReadiness,readFreshPagluCatalog } from "../core/paglu-catalog-stage.js";
const B=(text,callback_data)=>({text,callback_data});
const back=B("‹ کاتالوگ نکسورا","products:back"), list=B("‹ فهرست پگلو","pgv:list:0");
const label=n=>n===null?"⚪ موجودی گزارش نشده":n===0?"🔴 موجود نیست · ۰ عدد":"🟢 "+countFa(n)+" عدد موجود طبق پاسخ پگلو";
const note="فقط پیش‌نمایش است؛ سفارشی از پگلو ثبت نمی‌شود. سقف مستقل هر سفارش از API تأیید نشده است.";
const send=(e,c,s,k)=>sendMessage(e,c,s,{reply_markup:{inline_keyboard:k},link_preview_options:{is_disabled:true}});
export const pagluCatalogPreviewButton=()=>B("📋 موجودی پگلو | پیش‌نمایش","pgv:list:0");
export async function handlePagluCatalogPreviewCallback(env,q,{loadSnapshot,allowCatalog,now=Date.now}={}){
  const d=String(q?.data??"");
  if(!d.startsWith("pgv:"))return false;
  if(q?.id)await answerCallbackQuery(env,q.id).catch(()=>{});
  const c=q?.message?.chat,actor=q?.from?.id;
  if(c?.type!=="private"||!Number.isSafeInteger(actor)||actor<1||c.id!==actor)return true;
  const page=/^pgv:list:(0|[1-9]\d{0,2})$/.exec(d);
  const detail=/^pgv:(item|[1-9]|10):([A-Za-z0-9_-]{1,48})$/.exec(d);
  if(!page&&!detail)return true;
  if(!pagluCatalogReadiness(env).enabled||typeof loadSnapshot!=="function"){
    await send(env,c.id,"نمای موجودی پگلو فعال نیست.",[[back]]);return true;}
  if(typeof allowCatalog==="function"&&!await allowCatalog(actor)){
    await send(env,c.id,"تعداد درخواست‌ها زیاد است؛ کمی بعد دوباره امتحان کن.",[[back]]);return true;}
  let s,items=null;
  try{const r=await loadSnapshot(env);if(r?.ok){s=r.snapshot;items=readFreshPagluCatalog(s,now());}}catch{}
  if(!items){await send(env,c.id,"موجودی تازه در دسترس نیست؛ مقدار قبلی یا تخمینی نمایش داده نمی‌شود.",[[B("تلاش دوباره",d)],[back]]);return true;}
  if(detail){
    const p=items.find(r=>r.id===detail[2]);
    if(!p){await send(env,c.id,"محصول در پاسخ تازه موجود نیست یا شناخته نشد.",[[list]]);return true;}
    const n=detail[1]==="item"?null:Number(detail[1]);
    let extra="";
    if(n){const Q=checkPagluCatalogQuantity({snapshot:s,serviceId:p.id,quantity:n,now:now()});extra=Q.withinReportedStock?"\nتعداد "+countFa(n)+" از موجودی گزارش‌شده بیشتر نیست.":"\nتعداد انتخابی قابل تأیید نیست.";}
    const ks=[1,2,3,5,10].filter(x=>p.stock!==null&&x<=p.stock).map(x=>B(countFa(x),"pgv:"+x+":"+p.id));
    await send(env,c.id,p.name+"\n"+label(p.stock)+extra+"\n\n"+note,[...(ks.length?[ks]:[]),[list,back]]);
    return true;
  }
  const size=6,pages=Math.max(1,Math.ceil(items.length/size)),i=Math.min(Number(page[1]),pages-1);
  const visible=items.slice(i*size,(i+1)*size);
  const nav=[...(i>0?[B("‹ قبلی","pgv:list:"+(i-1))]:[]),...(i+1<pages?[B("بعدی ›","pgv:list:"+(i+1))]:[])];
  const rows=visible.map(p=>[B(Array.from(p.name).slice(0,48).join(""),"pgv:item:"+p.id)]);
  await send(env,c.id,["📋 فهرست پگلو | فقط مشاهده","صفحهٔ "+countFa(i+1)+" از "+countFa(pages),visible.map(p=>p.name+"\n"+label(p.stock)).join("\n\n")||"مورد معتبری در پاسخ تازه نبود.",note].join("\n\n"),[...rows,...(nav.length?[nav]:[]),[back]]);
  return true;
}
