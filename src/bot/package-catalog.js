import { sendMessage } from "../integrations/telegram.js";
import { BRAND,CATALOG_PAGE_SIZE,countFa } from "./brand.js";
import { plainText,stockInfo } from "./catalog-view.js";
const categories={all:["همه"],ai:["هوش مصنوعی",/chatgpt|gemini|claude|هوش مصنوعی/i],vpn:["شبکه و VPN",/vpn|proton|شبکه|وی پی ان/i],design:["طراحی و تدوین",/capcut|adobe|canva|طراحی|تدوین/i],learn:["آموزش",/duolingo|udemy|آموزش|دوره/i],audio:["موسیقی و صدا",/music|elevenlabs|موسیقی|صدا/i],other:["سایر"]};
const stocks={all:"همه",available:"🟢 موجود",unavailable:"🔴 موجود نیست",pending:"⚪ در حال بررسی"};
const b=(text,callback_data)=>({text,callback_data});
const cb=(c="all",s="all",f=false,p=0)=>["catx",c,s,+f,p].join(":");
export const catalogToolsRow=()=>[b("🔎 جست‌وجو و دسته‌بندی","catx:menu")];
export function normalizedCatalogSearch(value){
  return plainText(value,96).normalize("NFKC").toLowerCase().replace(/[يى]/g,"ی").replace(/ك/g,"ک").replace(/[\p{M}ـ]/gu,"")
    .replace(/[۰-۹٠-٩]/gu,c=>String(c.codePointAt(0)-(c>="۰"?0x6f0:0x660))).replace(/[^\p{L}\p{N}]+/gu," ").trim().replace(/\s+/gu," ");
}
function category(p){
  const v=normalizedCatalogSearch(p.category)||normalizedCatalogSearch(p.name);
  return Object.entries(categories).find(([k,[,r]])=>k===v||r?.test(v))?.[0]??"other";
}
export function selectCatalogProducts(products,{category:c="all",stock:s="all",featured=false,query=""}={}){
  const q=normalizedCatalogSearch(query);
  return products.filter(p=>{
    if(!p||c!=="all"&&category(p)!==c)return false;
    const k=stockInfo(p).key;
    if(s!=="all"&&k!==s || featured&&(!p.featured||k!=="available"))return false;
    const hay=[p.name,p.original_name,p.service_id,p.category,p.duration].map(normalizedCatalogSearch).join(" ");
    return !q||q.split(" ").every(w=>hay.includes(w))||hay.replace(/ /g,"").includes(q.replace(/ /g,""));
  }).sort((a,r)=>stockInfo(a).rank-stockInfo(r).rank||Number(Boolean(r.featured))-Number(Boolean(a.featured))||(a.sort_order??100)-(r.sort_order??100));
}
function menu(env,id){
  return sendMessage(env,id,`✦ ${BRAND} | کاوش فروشگاه\nبرای جست‌وجو بنویس: /search موسیقی`,{reply_markup:{inline_keyboard:[
    [b("همهٔ محصولات",cb()),b("✨ پیشنهادهای ویژه",cb("all","available",true))],
    ...[["ai","vpn"],["design","learn"],["audio","other"]].map(ks=>ks.map(k=>b(categories[k][0],cb(k)))),
    [b(stocks.available,cb("all","available")),b(stocks.unavailable,cb("all","unavailable"))],
    [b(stocks.pending,cb("all","pending")),b("‹ کاتالوگ اصلی","catalog:0")]
  ]}});
}
async function results(env,id,f,{listProducts,priceFor}){
  let all;try{all=selectCatalogProducts(await listProducts(env),f);}catch{return sendMessage(env,id,"کاتالوگ فعلاً در دسترس نیست؛ قیمت حدسی نمایش داده نمی‌شود.");}
  const n=Math.max(1,Math.ceil(all.length/CATALOG_PAGE_SIZE)),p=Math.min(f.page,n-1), part=all.slice(p*CATALOG_PAGE_SIZE,(p+1)*CATALOG_PAGE_SIZE);
  const title=f.query?`جست‌وجو: ${plainText(f.query,60)}` : f.featured?"پیشنهاد ویژه":`${categories[f.category][0]} · ${stocks[f.stock]}`;
  const markup=part.filter(x=>/^[A-Za-z0-9_-]{1,54}$/.test(x.service_id)).map(x=>[b(`${stockInfo(x).marker} ${plainText(x.name,52)}`,"product:"+x.service_id)]);
  if(!f.query&&n>1)markup.push([...(p?[b("‹ قبلی",cb(f.category,f.stock,f.featured,p-1))]:[]),...(p<n-1?[b("بعدی ›",cb(f.category,f.stock,f.featured,p+1))]:[])]);
  if(!f.query&&f.category!=="all")markup.push(Object.keys(stocks).map(s=>b(stocks[s],cb(f.category,s))));
  markup.push(catalogToolsRow());
  const body=await Promise.all(part.map(async x=>{const z=stockInfo(x);const quote=await priceFor?.(x);return `${z.marker} ${plainText(x.name,84)}\n└─ ${z.detail}${quote?.synthetic===true&&quote.currency==="XTR"?` · ${countFa(quote.amountXtr)} ⭐ آزمایشی`:""}`;}));
  return sendMessage(env,id,[`✦ ${BRAND} | ${title}`,"",...(body.length?body:["موردی پیدا نشد."]), "",f.query?(n>1?"برای نتیجهٔ دقیق‌تر، عبارت کامل‌تری جست‌وجو کن.":""):`صفحهٔ ${countFa(p+1)} از ${countFa(n)}`].join("\n"),{reply_markup:{inline_keyboard:markup}});
}
export function handlePackageCatalogCallback(env,id,data,deps){
  if(env.APP_MODE!=="sandbox")return;
  if(data==="catx:menu")return menu(env,id);
  const m=/^catx:([a-z]+):([a-z]+):([01]):([0-9]{1,5})$/.exec(data);
  if(m&&Object.hasOwn(categories,m[1])&&Object.hasOwn(stocks,m[2]))return results(env,id,{category:m[1],stock:m[2],featured:m[3]==="1",page:+m[4]},deps);
}
export function handlePackageCatalogSearch(env,id,text,deps){
  if(env.APP_MODE!=="sandbox")return;
  const m=/^\/search(?:@[A-Za-z0-9_]+)?(?:\s+(.*))?$/us.exec(text);
  if(!m)return;
  const q=plainText(m[1],70);
  return q?results(env,id,{category:"all",stock:"all",query:q,page:0},deps):menu(env,id);
}
