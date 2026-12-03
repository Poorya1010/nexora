import { canReconcileReceipt } from "./orders.js";
const CSS="<style>\n:root{color-scheme:dark;--ink:#071318;--board:#0e2026;--board2:#122931;--line:#294148;--text:#f7fbfa;--muted:#a9c2c2;--mint:#a2e8cc;--gold:#ffda8b;--coral:#ffc0bf;--round:1.9rem;font:16px/1.82 Tahoma,\"Segoe UI\",sans-serif}\n*{box-sizing:border-box}body{margin:0;color:var(--text);background:radial-gradient(ellipse at 82% 7%,#174047 0%,transparent 38rem),var(--ink)}bdi,code{overflow-wrap:anywhere}button,input,textarea,select{font:inherit}a{color:inherit;text-decoration:none}a:focus-visible,button:focus-visible,input:focus-visible,select:focus-visible,textarea:focus-visible,summary:focus-visible{outline:2px solid var(--gold);outline-offset:3px}\n.shell{width:min(100% - 2rem,73rem);margin-inline:auto}.nav{min-height:4.7rem;border-block-end:1px solid var(--line);display:flex;align-items:center;justify-content:space-between;gap:1rem}.links{display:flex;flex-wrap:wrap;gap:.45rem;justify-content:flex-end}.links a,.link{border:1px solid var(--line);padding:.38rem .8rem;border-radius:1rem;color:var(--muted);font-size:.84rem}.links a:hover,.link:hover{border-color:var(--mint);color:var(--mint)}\n.brand{display:inline-flex;align-items:center;gap:.55rem;font-weight:bold}.brand em{font-size:.62rem;font-weight:normal;color:var(--mint);font-style:normal;display:block;letter-spacing:.19em}.mark{width:2.2rem;height:2.2rem;display:grid;place-items:center;position:relative;background:var(--mint);color:#08221b;border-radius:.72rem;font:700 1.15rem/1 \"Segoe UI\",sans-serif}.flag{background:#332c19;color:var(--gold);border:1px solid #625233;margin-top:1.15rem;border-radius:1rem;padding:.54rem .9rem;font-size:.81rem;display:flex;gap:.6rem;align-items:flex-start}.flag strong{white-space:nowrap}\n.hero{margin-block:1.15rem 2.4rem;display:grid;gap:1.1rem;align-items:center;min-height:15rem;padding:clamp(1.25rem,5vw,3rem);border-radius:var(--round);border:1px solid var(--line);background:linear-gradient(135deg,#10242a,#081b21)}.kicker{color:var(--mint);font-size:.75rem;font-weight:bold;letter-spacing:.03em}.hero h1{font-size:clamp(2rem,6vw,4.25rem);line-height:1.24;margin:.27rem 0 .58rem}.hero p,.desc{color:var(--muted);margin:0}.hero .cta{margin-top:1rem}.hero-art{display:none;place-items:center;overflow:hidden;color:var(--gold);min-height:12rem;border-radius:1.45rem;border:1px solid var(--line);background:repeating-radial-gradient(circle,#204047 0 1px,transparent 1px 18px);font:800 clamp(5rem,15vw,9rem)/1 Georgia,serif}.hero-art span{transform:rotate(-9deg);text-shadow:0 10px 49px #ffd78b66}\n.section{margin-block:1.4rem 3rem}.head{display:flex;justify-content:space-between;align-items:flex-start;gap:.6rem;flex-wrap:wrap;margin-bottom:1rem}.head h1,.head h2{margin:0;font-size:clamp(1.6rem,4vw,2.4rem);line-height:1.25}.head p{color:var(--muted);margin:.35rem 0 0}.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,17.5rem),1fr));gap:.9rem}.card,.panel,details.entry{border:1px solid var(--line);border-radius:var(--round);background:linear-gradient(160deg,var(--board2),var(--board))}.card{padding:1.2rem;display:flex;flex-direction:column;gap:.7rem;min-width:0}.card-head{display:flex;justify-content:space-between;align-items:center;gap:.5rem}.icon{display:grid;place-items:center;width:2.4rem;height:2.4rem;background:#193b3c;color:var(--mint);border-radius:.7rem;font-size:1.3rem}.card h3{line-height:1.42;margin:0;font-size:1.17rem;overflow-wrap:anywhere}.desc{font-size:.88rem;min-height:1.4rem;overflow-wrap:anywhere}.badge{display:inline-flex;gap:.25rem;align-items:center;border:1px solid #326056;border-radius:1rem;line-height:1.35;padding:.31rem .61rem;font-size:.73rem;color:var(--mint);white-space:normal}.badge.warn{color:var(--gold);border-color:#68604a}.badge.fail{color:var(--coral);border-color:#785451}.badge b{font-size:.76em}.price{border-block-start:1px solid var(--line);padding-block-start:.63rem;margin-top:auto}.price strong,.balance strong{color:var(--gold);font-size:1.35rem}.price small,.tip{font-size:.76rem;color:var(--muted)}.field-row{display:flex;flex-wrap:wrap;gap:.65rem;align-items:flex-end}.field-row>*{flex:1 1 8rem}.stack{display:grid;gap:.55rem}.form-set{display:grid;gap:.65rem;margin-top:.7rem}.box{display:grid;gap:.2rem;color:var(--muted);font-size:.84rem}input,select,textarea{background:#0b1c21;color:var(--text);border:1px solid #36515a;border-radius:.73rem;padding:.54rem .67rem;width:100%;min-height:2.65rem;accent-color:var(--mint)}input::placeholder,textarea::placeholder{color:#8aa2a6}input[type=number]{direction:ltr;text-align:end}textarea{min-height:5.2rem;resize:vertical}.cta,button{display:inline-flex;justify-content:center;align-items:center;min-height:2.7rem;line-height:1.35;gap:.38rem;border:1px solid transparent;border-radius:.78rem;padding:.58rem .9rem;color:#05221a;background:var(--mint);cursor:pointer;font-weight:bold}.cta:hover,button:hover{background:#c1fae5}.secondary{background:transparent;color:var(--text);border-color:#48626b}.secondary:hover{background:#1b3d43;color:var(--text)}.negative{background:#64373d;color:#fff4f3}.negative:hover{background:#7f4448}.off{color:var(--muted);text-align:center;padding:.45rem .5rem;font-size:.82rem;border:1px dashed var(--line);border-radius:.7rem}\n.panel{padding:clamp(1rem,3vw,1.55rem);min-width:0}.panel h2,.panel h3{margin:0 0 .7rem}.panel p{margin-block:.45rem}.panel-actions{display:grid;gap:1rem}.facts{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,10rem),1fr));gap:.45rem;margin:0}.facts>div{background:#0b1c21;border:1px solid #2b444a;border-radius:1rem;padding:.75rem}.facts dt{font-size:.74rem;color:var(--muted)}.facts dd{font-weight:bold;margin:0;overflow-wrap:anywhere}.note{border-inline-start:3px solid #397363;padding:.28rem .7rem;color:var(--muted);background:#10282c;border-radius:.55rem;font-size:.87rem;overflow-wrap:anywhere}.code{background:#08191c;border:1px dashed #477067;border-radius:.85rem;padding:.55rem .85rem;color:var(--mint);font-size:1rem}.problem{color:var(--coral)}.empty{text-align:center;padding:1.5rem;border:1px dashed var(--line);border-radius:1rem;color:var(--muted)}\ndetails.entry{padding:.75rem 1rem;margin-bottom:.6rem}summary{cursor:pointer;line-height:1.6}.entry summary strong{margin-inline-end:.55rem}.entry summary .badge{margin-inline-start:.35rem}.entry-body{margin-block-start:.7rem;padding-block-start:.7rem;border-top:1px solid var(--line)}.entry-body .panel{border-radius:1rem;padding:.85rem}.entry-body .grid{margin-block:1rem}.bill{font-size:.8rem;margin-block-start:.7rem}.foot{border-block-start:1px solid var(--line);padding:1.2rem 0;color:var(--muted);font-size:.78rem;display:flex;justify-content:space-between;gap:1rem;flex-wrap:wrap}.flow{display:flex;gap:.5rem;flex-wrap:wrap;margin:0;list-style:none;padding:0}.flow li{border:1px solid var(--line);padding:.33rem .67rem;border-radius:1rem;color:var(--muted);font-size:.78rem}.flow li.on{color:var(--mint);border-color:#458577}\n@media(min-width:42rem){.hero{grid-template-columns:minmax(0,1.7fr) minmax(0,1fr)}.hero-art{display:grid}.split{display:grid;grid-template-columns:minmax(0,1.18fr) minmax(0,1fr);gap:1rem;align-items:start}}\n@media(max-width:27rem){.shell{width:calc(100% - 1.15rem)}.nav{gap:.4rem}.links a{padding:.27rem .5rem}.flag{font-size:.74rem}.card,.panel{padding:.88rem}}\n@media(prefers-reduced-motion:no-preference){a,button{transition:background .15s,color .15s,border-color .15s}}\n</style>";
const html = value => String(value ?? "").replace(/[&<>"']/g,x=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[x]));
const segment = value => {
  try {
    const s=String(value??"");
    // Literal dot segments would normalize out of the action route.
    return s==="."||s===".." ? "" : encodeURIComponent(s);
  } catch {return "";}
};
const formatter = new Intl.NumberFormat("fa-IR");
const number = value => Number.isSafeInteger(value) ? formatter.format(value) : "—";
const money = v => number(v)+" تومان آزمایشی";
const states = {
  awaiting_payment:["در انتظار رسید نمونه","warn"],receipt_submitted:["رسید ثبت شد","warn"],
  manual_review:["در بررسی دستی","warn"],rejected:["رسید رد شد","fail"],
  fulfilling_unknown:["نتیجهٔ تحویل نامشخص","warn"],delivery_failed:["ارسال آزمایشی ناموفق","fail"],
  delivered:["آمادهٔ دریافت",""],received:["دریافت تأیید شد",""],
  refund_available:["آمادهٔ درخواست بازگشت","warn"],refund_requested:["در انتظار بررسی بازگشت","warn"],refunded:["بازگشت آزمایشی ثبت شد",""]
};
const state = s => Object.hasOwn(states,s) ? states[s] : ["وضعیت نامشخص","warn"];
const badge = (text,tone="") => '<span class="badge '+tone+'"><b aria-hidden="true">●</b>'+html(text)+'</span>';
const orderBadge = s => badge(...state(s));
const hidden = (name,value) => '<input type="hidden" name="'+name+'" value="'+html(value)+'">';
const form = (action,body,button,appearance="") => '<form method="post" class="form-set" action="'+html(action)+'">'+body+
  '<button type="submit" class="'+appearance+'">'+html(button)+'</button></form>';
const box = (caption,input) => '<label class="box"><span>'+html(caption)+'</span>'+input+'</label>';
const input = (name,props="") => '<input name="'+name+'" '+props+'>';
const reference = caption => box(caption,input("reference",'placeholder="DEMO-BANK-001" maxlength="37" dir="ltr" spellcheck="false" autocomplete="off" required'));
const amount = (caption,name="observedToman",required=true) => box(caption,input(name,'type="number" min="1" max="1000000000" inputmode="numeric"'+(required?' required':'')));
const note = (label,name="note",required=false) => box(label,'<textarea name="'+name+'" maxlength="600"'+(required?' required':'')+'></textarea>');
const viewer = (label,value) => "<div><dt>"+html(label)+"</dt><dd>"+value+"</dd></div>";
const empty = text => '<p class="empty">'+html(text)+'</p>';

function layout(title,content) {
  return '<!doctype html><html lang="fa" dir="rtl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">'+
    '<meta name="robots" content="noindex,nofollow"><meta name="theme-color" content="#071318"><title>'+html(title)+' | نکسورا آزمایشی</title>'+CSS+
    '</head><body><header class="shell nav"><a class="brand" href="/" aria-label="صفحهٔ اصلی نکسورا"><span class="mark" aria-hidden="true">N</span><span>نکسورا<em>NEXORA</em></span></a>'+
    '<nav aria-label="اطلاعات فروشگاه" class="links"><a href="/#catalog">کاتالوگ</a><a href="/wallet">کیف پول آزمایشی</a><a href="/invite">لینک دعوت</a></nav></header>'+
    '<main class="shell"><aside class="flag"><strong>◈ محیط آزمایشی</strong><span>هیچ پرداخت، انتقال وجه یا تحویل واقعی در این نسخه انجام نمی‌شود.</span></aside>'+
    content+'</main><footer class="shell foot"><span>NEXORA | فروشگاه آزمایشی نکسورا</span><span>فقط از اطلاعات ساختگی استفاده کن.</span></footer></body></html>';
}
function productCard(product,nonce,attempt) {
  const available=Number.isSafeInteger(product.stock)&&product.stock>0;
  const max=Number.isSafeInteger(product.maxQuantity)?Math.min(product.maxQuantity,product.stock,10):Math.min(product.stock,10);
  const sell=available&&max>0&&Number.isSafeInteger(product.unitToman)&&product.unitToman>0&&typeof product.id==="string"&&product.id.length>0;
  const title=html(product.name)||"محصول نمونه";
  const price=Number.isSafeInteger(product.unitToman)&&product.unitToman>0?'<strong>'+number(product.unitToman)+'</strong> <small>تومان آزمایشی / واحد</small>':'<small>قیمت نمونه تعیین نشده</small>';
  const content='<article class="card"><div class="card-head"><span class="icon" aria-hidden="true">✦</span>'+
    (available?badge(number(product.stock)+" عدد موجود"):badge(product.stock===0?"ناموجود":"موجودی نامشخص","warn"))+
    '</div><h3>'+title+'</h3><div class="desc">'+html(product.description)+'</div><div class="price">'+price+'</div>';
  if(!sell) return content+'<div class="off">فعلاً ثبت سفارش در دسترس نیست.</div></article>';
  return content+form("/order",hidden("productId",product.id)+hidden("nonce",nonce)+hidden("attempt",attempt)+'<div class="field-row">'+
    box("تعداد",input("quantity",'type="number" inputmode="numeric" min="1" max="'+max+'" value="1" required'))+
    box("کد تخفیف (اختیاری)",input("coupon",'placeholder="کد آزمایشی" maxlength="40" dir="ltr" autocomplete="off"'))+'</div>',
    "ساخت سفارش نمونه")+'</article>';
}
export function shopPage({products=[],nonce="",attempt=""}={}) {
  const items=Array.isArray(products)?products.filter(x=>x&&typeof x==="object"):[];
  return layout("فروشگاه",'<section class="hero"><div><div class="kicker">✦ فروشگاه دیجیتال نکسورا</div><h1>خرید دیجیتال،<br>در محیط آزمایشی</h1>'+
    '<p>محصول موردنظرت را انتخاب کن و تمام مسیر سفارش، بررسی رسید نمونه و پیگیری را بدون پرداخت واقعی امتحان کن.</p>'+
    '<a class="cta" href="#catalog">دیدن محصولات <span aria-hidden="true">↓</span></a></div><div class="hero-art" aria-hidden="true"><span>N</span></div></section>'+
    '<section class="section" id="catalog"><div class="head"><div><div class="kicker">۰۱ / انتخاب محصول</div><h2>کاتالوگ نکسورا</h2><p>موجودی و قیمت هر کارت نمونهٔ آزمایشی است.</p></div>'+
    badge(number(items.length)+" محصول")+'</div>'+
    (items.length?'<div class="grid">'+items.map(product=>productCard(product,nonce,attempt)).join("")+'</div>':empty("هنوز محصولی برای نمایش وجود ندارد."))+
    '</section>');
}
const stepIndex = status=>(
  status==="awaiting_payment"?0:["receipt_submitted","manual_review","rejected"].includes(status)?1:
    ["delivered","received"].includes(status)?3:2
);
const timeline = status => '<ol class="flow" aria-label="مرحلهٔ فعلی سفارش">'+
  ["فاکتور نمونه","بررسی رسید","پردازش تحویل","دریافت محصول"].map((item,i)=>'<li'+
    (Object.hasOwn(states,status)&&i===stepIndex(status)?' class="on" aria-current="step"':'')+'>'+html(item)+'</li>').join("")+'</ol>';
function when(t){
 const d=new Date(t); if(!Number.isFinite(d.getTime()))return "نامشخص";
 return new Intl.DateTimeFormat("fa-IR",{dateStyle:"medium",timeStyle:"short",timeZone:"Asia/Tehran"}).format(d);
}
function ticket(entries) {
  if(!Array.isArray(entries)||!entries.length) return empty("هنوز پیامی در این سفارش ثبت نشده.");
  return entries.filter(x=>x&&typeof x==="object").slice(-20).map(x=>
    '<p class="note"><strong>'+html(["admin","support"].includes(x.from)?"پشتیبانی":"مشتری")+'</strong><br>'+
    html(x.body)+'<br><small><bdi>'+html(when(x.at))+'</bdi></small></p>').join("");
}
export function orderPage({order={},nonce=""}={}) {
  if(!order||!segment(order.id))return errorPage("سفارش آزمایشی پیدا نشد.");
  const path="/order/"+segment(order.id), csrf=hidden("nonce",nonce), s=order.status;
  const body=[
    '<div class="head"><div><div class="kicker">۰۲ / پیگیری سفارش</div><h1>'+html(order.productName||"سفارش نمونه")+'</h1><p><bdi>'+
       html(order.id)+'</bdi></p></div>'+orderBadge(s)+'</div>',
    timeline(s),
    '<dl class="facts bill">'+viewer("تعداد",number(order.quantity))+viewer("مبلغ سفارش",money(order.total))+
      viewer("زمان ثبت","<bdi>"+html(when(order.createdAt))+"</bdi>")+'</dl>'
  ].join("");
  let action="";
  if(s==="awaiting_payment")action='<section class="panel"><h2>ثبت رسید ساختگی</h2>'+
    '<p class="note">رسید بانکی یا شمارهٔ کارت واقعی وارد نکن. فقط شناسهٔ نمونه با پیشوند DEMO و مبلغ آزمایش ثبت کن.</p>'+
    form(path+"/receipt",csrf+reference("شناسهٔ رسید ساختگی")+amount("مبلغ مشاهده‌شده (تومان آزمایشی)"),"ثبت رسید برای بررسی")+form(path+"/wallet",csrf,"پرداخت با اعتبار ساختگی","secondary")+'</section>';
  if(s==="delivered"||s==="received")action='<section class="panel"><h2>دریافت آزمایشی</h2>'+
    (order.deliveryCode?'<p class="code" dir="ltr"><bdi>'+html(order.deliveryCode)+'</bdi></p>':'<p class="note">هنوز کد نمونه‌ای برای نمایش در دسترس نیست.</p>')+
    (s==="delivered"?form(path+"/confirm",csrf,"تأیید دریافت آزمایشی"):'<p class="note">دریافت این سفارش تأیید شده است.</p>')+'</section>';
  if(s==="refund_available")action='<section class="panel"><h2>بازگشت آزمایشی</h2><p class="note">این درخواست فقط گردش‌کار نمونه را جلو می‌برد و وجهی منتقل نمی‌کند.</p>'+
    form(path+"/refund",csrf,"ثبت درخواست بازگشت نمونه","secondary")+'</section>';
  if(!action)action='<section class="panel"><h2>وضعیت پیگیری</h2><p class="note">'+
    html(({receipt_submitted:"رسید ساختگی برای بررسی خصوصی ثبت شده.",manual_review:"مدیر نتیجه را دستی بررسی می‌کند؛ ثبت دوباره لازم نیست.",rejected:"نتیجهٔ بررسی ثبت شد. اگر نیاز به پیگیری داری، همین‌جا پیام بگذار.",fulfilling_unknown:"تا روشن شدن نتیجه، دوباره سفارش ثبت نکن.",delivery_failed:"در انتظار پیگیری مدیر است.",refund_requested:"درخواست بازگشت نمونه برای مدیر ثبت شد.",refunded:"بازگشت نمونه ثبت شد؛ هیچ وجه واقعی جابه‌جا نشده."})[s]||"از همین صفحه می‌توانی وضعیت و پیام‌های پشتیبانی را دنبال کنی.")+'</p></section>';
  const history=Array.isArray(order.ticket)?order.ticket:(Array.isArray(order.tickets)?order.tickets:order.testTicket);
  return layout("پیگیری سفارش",'<section class="section"><div class="panel">'+body+'</div></section>'+
    '<section class="section split"><div class="panel-actions">'+action+
    (order.reply?'<div class="panel"><h3>پیام پشتیبانی</h3><p class="note">'+html(order.reply)+'</p></div>':"")+
    '</div><section class="panel"><h2>پیام‌های سفارش</h2>'+ticket(history)+
    form(path+"/ticket",csrf+note("پیام آزمایشی (بدون رمز یا اطلاعات مالی)","message",true),"ثبت پیام","secondary")+'</section></section>');
}
function adminActions(order,csrf) {
  const prefix="/admin/orders/"+segment(order.id)+"/", s=order.status, hiddenCsrf=hidden("csrf",csrf);
  const section=(title,body)=>'<section class="panel"><h3>'+html(title)+'</h3>'+body+'</section>';
  const controls=[];
  const fmt=(action,body,label,look)=>form(prefix+action,hiddenCsrf+body,label,look);
  if(canReconcileReceipt(order)) {
    const scenario=box("سناریوی تحویل آزمایشی",'<select name="scenario"><option value="ok">موفق</option><option value="stockout">اتمام موجودی</option><option value="timeout">نتیجه نامعلوم</option><option value="delivery_failed">ارسال ناموفق</option></select>');
    const held=s==="manual_review";
    controls.push(section("تطبیق مستقل رسید",fmt("approve",reference("شناسهٔ ساختگی برای تطبیق")+amount("مبلغ تطبیق‌شده (تومان آزمایشی)")+scenario+
      note(held?"دلیل پایان بررسی دستی":"توضیح اختیاری","note",held),held?"ثبت نتیجهٔ بررسی و تأیید نمونه":"تأیید نمونه")));
  }
  if(s==="receipt_submitted")controls.push(section("رد رسید نمونه",fmt("reject",note("دلیل رد نمونه"),"رد رسید","negative")));
  if(s==="manual_review")controls.push(section("رد رسید بررسی‌شده",fmt("reject",note("دلیل رد نمونه"),"رد رسید","negative")));
  if(s==="fulfilling_unknown")controls.push(section("تطبیق تحویل نامعلوم",fmt("reconcile",box("نتیجهٔ ثبت‌شده در سناریوی تست",'<select name="scenario"><option value="ok">تحویل ثبت شده</option><option value="stockout">اتمام موجودی</option></select>')+note("دلیل و شاهد ساختگی","note",true),"ثبت نتیجهٔ تطبیق")));
  if(s==="receipt_submitted")controls.push(section("بررسی دستی",fmt("review",note("دلیل بررسی بیشتر"),"انتقال به بررسی دستی","secondary")));
  if(["delivery_failed","delivered"].includes(s))controls.push(section("ارسال آزمایشی",fmt("resend","","ارسال مجدد نمونه","secondary")));
  if(s==="refund_requested")controls.push(section("بازگشت آزمایشی",fmt("refund",reference("شناسهٔ پیگیری ساختگی بازپرداخت")+note("یادداشت بازگشت نمونه"),"تأیید بازگشت نمونه","negative")));
  controls.push(section("پاسخ به مشتری",fmt("reply",note("پیام خصوصی سفارش","note",true),"ثبت پاسخ","secondary")));
  return '<div class="grid">'+controls.join("")+'</div>';
}
export function adminPage({orders=[],csrf="",q=""}={}) {
  const items=Array.isArray(orders)?orders.filter(x=>x&&segment(x.id)):[];
  return layout("مدیریت آزمایشی",'<section class="section"><div class="head"><div><div class="kicker">کنترل نکسورا</div><h1>داشبورد سفارش‌های نمونه</h1><p>مبالغ و شناسه‌ها آزمایشی‌اند. کد تحویل و اطلاعات بانکی در این صفحه نمایش داده نمی‌شود.</p></div>'+
    badge(number(items.length)+" سفارش")+'</div><p><a class="cta secondary" href="/admin/tools">مدیریت کیف پول و کوپن</a></p><form method="get" action="/admin"><label>کد سفارش یا شناسهٔ آزمایشی <input name="q" maxlength="48" value="'+html(q)+'"></label><label>از تاریخ <input type="date" name="from"></label><label>تا تاریخ <input type="date" name="to"></label><button>جست‌وجو</button></form>'+
    (items.length?items.map(o=>'<details class="entry"><summary><strong>'+html(o.productName||"سفارش نمونه")+'</strong>'+
      '<span><bdi>'+html(o.id)+'</bdi></span>'+orderBadge(o.status)+'</summary><div class="entry-body">'+
      '<dl class="facts">'+viewer("تعداد",number(o.quantity))+viewer("مبلغ",money(o.total))+viewer("زمان","<bdi>"+html(when(o.createdAt))+"</bdi>")+
      viewer("خریدار آزمایشی","<bdi>"+html(o.customerId)+"</bdi>")+'</dl>'+
      (o.receipt?'<p class="note">رسید اعلام‌شده: <bdi>'+html(o.receipt.ref)+'</bdi> • '+money(o.receipt.amount)+'</p>':"")+
      adminActions(o,csrf)+'<h3>تاریخچهٔ پیام‌ها</h3>'+ticket(o.ticket||o.tickets||o.testTicket)+'</div></details>').join("")
      :empty("سفارش آزمایشی ثبت نشده است."))+'</section>');
}
export function walletPage({wallet={},nonce=""}={}) {
  const {entries=[],balance,balanceToman} = wallet||{};
  const csrf=hidden("nonce",nonce);
  return layout("کیف پول آزمایشی",'<section class="section"><div class="head"><div><div class="kicker">اعتبار ساختگی</div><h1>کیف پول آزمایشی</h1><p>برای آزمایش منطق اعتبار؛ نه دریافت و نه برداشت وجه واقعی.</p></div></div>'+
    '<div class="panel balance">ماندهٔ نمونه<br><strong>'+money(balanceToman??balance)+'</strong></div></section>'+
    '<section class="section split"><section class="panel"><h2>ثبت عملیات نمونه</h2><p class="note">فقط مبلغ و شناسهٔ ساختگی وارد کن؛ هیچ مقصد واقعی لازم نیست.</p>'+
    form("/wallet",csrf+box("نوع عملیات",'<select name="action"><option value="topup">افزایش اعتبار نمونه</option><option value="withdraw">درخواست کاهش اعتبار نمونه</option></select>')+
    amount("مبلغ نمونه","amount")+reference("شناسهٔ ساختگی"),"ثبت عملیات آزمایشی")+'</section><section class="panel"><h2>سوابق نمونه</h2>'+
    (Array.isArray(entries)&&entries.length?entries.filter(x=>x&&typeof x==="object").slice(0,20).map(x=>'<p class="note">'+
      html(x.kind==="topup"?"افزایش اعتبار":x.kind==="withdraw"?"کاهش اعتبار":x.kind||"تراکنش آزمایشی")+" • "+money(x.amount??x.amountToman)+'<br>'+
      html(x.status??"")+' <bdi>'+html(when(x.createdAt??""))+'</bdi></p>').join(""):empty("سابقه‌ای ثبت نشده است."))+'</section></section>');
}
export function errorPage(message) {
  return layout("راهنما",'<section class="section panel"><div class="head"><div><div class="kicker">فروشگاه آزمایشی</div><h1>ادامهٔ سفارش ممکن نشد</h1></div></div>'+
    '<p class="note problem">'+html(message||"درخواست انجام نشد. دوباره تلاش کن.")+'</p><a class="cta secondary" href="/">بازگشت به فروشگاه</a></section>');
}
