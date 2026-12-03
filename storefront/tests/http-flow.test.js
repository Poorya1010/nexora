import test from "node:test";
import assert from "node:assert/strict";
import worker,{blank,processAction} from "../src/index.js";
import {fixtureProducts} from "../src/sources.js";
const token="fixture-admin-key-demo-only-0123456789AB",origin="https://nexora-test.invalid";
const secret="Basic "+btoa("admin:"+token);
const unit=String(fixtureProducts[0].unitToman);
function setup(){
 let s=blank();
 const env={APP_MODE:"storefront_demo",PREVIEW_ENABLED:"YES",PREVIEW_ADMIN_TOKEN:token,
   STORE:{getByName:()=>({async fetch(_url,init){const next=structuredClone(s);
     try{const r=processAction(next,JSON.parse(init.body));s=next;return Response.json(r)}
     catch(e){return Response.json({ok:false,error:e.message},{status:409})}}})}};
 const client=(admin=false)=>{
   let cookie="",csrf="",attempt="";
   return {async get(path){const r=await worker.fetch(new Request(origin+path,{headers:{Cookie:cookie,...(admin?{Authorization:secret}:{})}}),env);
     const value=r.headers.get("set-cookie");if(value)cookie=value.split(";")[0];
     const html=await r.text();const n=html.match(/name="(?:nonce|csrf)" value="([a-f0-9]+)"/);if(n)csrf=n[1];const a=html.match(/name="attempt" value="([a-f0-9]+)"/);if(a)attempt=a[1];return {r,html}},
    async post(path,fields,overrides={}){
     return worker.fetch(new Request(origin+path,{method:"POST",headers:{Cookie:cookie,Origin:origin,...(admin?{Authorization:secret}:{}),...overrides},
       body:new URLSearchParams({[admin?"csrf":"nonce"]:csrf,...(path==="/order"?{attempt}:{}),...fields})}),env);
    },get cookie(){return cookie;}};
 };
 return {env,client,get state(){return s}};
}
async function create(c,coupon=""){
 await c.get("/"); const r=await c.post("/order",{productId:fixtureProducts[0].id,quantity:"1",coupon});
 assert.equal(r.status,303);return r.headers.get("location");
}
test("gates fail closed, customer orders stay private, and CSRF is enforced",async()=>{
 const x=setup(),a=x.client(), stranger=x.client();
 const status=await worker.fetch(new Request(origin+"/health"),{...x.env,PREVIEW_ENABLED:"NO"});
 assert.equal(status.status,503);assert.equal((await status.json()).realSupplierOrders,false);
 const home=await a.get("/");assert.match(home.html,/محیط آزمایشی/);assert.match(home.r.headers.get("set-cookie"),/Secure; HttpOnly; SameSite=Lax/);
 assert.equal(home.r.headers.get("Referrer-Policy"),"same-origin");
 assert.equal((await a.get("/admin")).r.status,401);
 const path=await create(a);
 assert.equal((await stranger.get(path)).r.status,404);
 assert.equal((await a.post(path+"/receipt",{reference:"DEMO-1234",observedToman:unit},{Origin:"https://another.invalid"})).status,403);
 assert.equal((await a.post(path+"/receipt",{reference:"DEMO-1234",observedToman:unit,nonce:"wrong"})).status,403);
 assert.equal((await a.post(path+"/receipt",{reference:"DEMO-1234",observedToman:unit},{Origin:"null"})).status,403);
});
test("from receipt to deliver exactly once with correct reconciliation and customer confirmation",async()=>{
 const x=setup(),a=x.client(),b=x.client(),admin=x.client(true);
 const path=await create(a),id=path.split("/").at(-1),ad="/admin/orders/"+id;
 await a.get(path);
 assert.equal((await a.post(path+"/receipt",{reference:"DEMO-2201",observedToman:unit})).status,303);
 const pathB=await create(b);await b.get(pathB);
 assert.equal((await b.post(pathB+"/receipt",{reference:"demo-2201",observedToman:unit})).status,409);
 await admin.get("/admin");
 assert.equal((await admin.post(ad+"/approve",{reference:"DEMO-2201",observedToman:"1",scenario:"ok"})).status,409);
 const receipt={reference:"DEMO-2201",observedToman:unit,scenario:"ok"};
 assert.equal((await admin.post(ad+"/approve",receipt)).status,303);
 assert.equal((await admin.post(ad+"/approve",receipt)).status,409);
 assert.equal(x.state.orders[id].deliveryAttempts,1);
 assert.match((await a.get(path)).html,new RegExp("DEMO-"+id.slice(0,8).toUpperCase()));
 assert.doesNotMatch((await admin.get("/admin")).html,new RegExp("DEMO-"+id.slice(0,8).toUpperCase()));
 assert.equal((await a.post(path+"/confirm",{})).status,303);
 assert.equal(x.state.orders[id].status,"received");
 assert.equal(x.state.events.length,1);assert.equal(x.state.events[0].external,false);
});
test("supplier failure reconciles without a second order and only demo refund happens",async()=>{
 const x=setup(),a=x.client(),admin=x.client(true);
 const path=await create(a),id=path.split("/").at(-1),ad="/admin/orders/"+id;
 await a.get(path);
 await a.post(path+"/receipt",{reference:"DEMO-2202",observedToman:unit});
 await admin.get("/admin");
 await admin.post(ad+"/approve",{reference:"DEMO-2202",observedToman:unit,scenario:"timeout"});
 assert.equal(x.state.orders[id].status,"fulfilling_unknown");
 assert.match((await admin.get("/admin")).html,/\/reconcile/);
 assert.equal((await admin.post(ad+"/reconcile",{scenario:"stockout",note:"سناریوی نمونه"})).status,303);
 await a.get(path);
 await a.post(path+"/refund",{});
 assert.match((await admin.get("/admin")).html,/name="reference"/);
 assert.equal((await admin.post(ad+"/refund",{reference:"DEMO-2203"})).status,303);
 assert.equal((await admin.post(ad+"/refund",{reference:"DEMO-2203"})).status,409);
 assert.equal(x.state.orders[id].status,"refunded");
});
test("wallet, coupon, referral privacy and ticket routes agree with templates",async()=>{
 const x=setup(),a=x.client(),b=x.client(),admin=x.client(true);
 await a.get("/wallet");
 assert.equal((await a.post("/wallet",{action:"topup",amount:"166000",reference:"DEMO-3311"})).status,303);
 const sid=a.cookie.split("=")[1];
 const invite=await a.get("/invite");
 assert.doesNotMatch(invite.html,new RegExp(sid));const code=invite.html.match(/ref=([a-f0-9]{24})/)[1];
 await b.get("/?ref="+code);assert.equal(Object.keys(x.state.growth.referrals).length,1);
 const toolsPage=await admin.get("/admin/tools");
 assert.doesNotMatch(toolsPage.html,new RegExp(sid));
 const dashboard=await admin.get("/admin");
 assert.doesNotMatch(dashboard.html,new RegExp(sid));
 await admin.get("/admin/tools");
 const customer=toolsPage.html.match(/<option value="([a-f0-9]{32})">/)[1];
 assert.equal((await admin.post("/admin/wallet",{customer:sid,operation:"topup.approve",amount:"166000",reference:"DEMO-3311"})).status,409);
 assert.equal((await admin.post("/admin/wallet",{customer,operation:"topup.approve",amount:"166000",reference:"DEMO-3311"})).status,303);
 assert.equal((await admin.post("/admin/coupons",{productId:fixtureProducts[0].id,code:"ONE-123",amount:"1000",minutes:"90",assigned:customer})).status,303);
 const path=await create(a,"ONE-123"),id=path.split("/").at(-1);
 assert.equal(x.state.orders[id].total,Number(unit)-1000);
 await a.get(path);
 assert.equal((await a.post(path+"/wallet",{})).status,303);
 assert.equal(x.state.orders[id].status,"delivered");
 assert.equal((await a.post(path+"/ticket",{message:"نمونهٔ تست"})).status,303);
 await admin.get("/admin");
 assert.equal((await admin.post("/admin/orders/"+id+"/reply",{note:"پاسخ آزمایشی"})).status,303);
 assert.match((await a.get(path)).html,/پاسخ آزمایشی/);
 assert.equal(x.state.growth.couponReservations[id].status,"committed");
});
test("the same buyer cannot reuse a checkout receipt to credit the wallet",async()=>{
 const x=setup(),a=x.client();
 const path=await create(a);
 await a.get(path);
 assert.equal((await a.post(path+"/receipt",{reference:"DEMO-GLOBAL12",observedToman:unit})).status,303);
 await a.get("/wallet");
 assert.equal((await a.post("/wallet",{action:"topup",amount:unit,reference:"DEMO-GLOBAL12"})).status,409);
});

test("repeated checkout submit creates one order; distinct form and browser stay separate",async()=>{
 const x=setup(),a=x.client(),b=x.client(),fields={productId:fixtureProducts[0].id,quantity:"1"};
 const firstPage=await a.get("/");
 const attempt=firstPage.html.match(/name="attempt" value="([a-f0-9]+)"/)[1];
 const first=await a.post("/order",fields),second=await a.post("/order",fields);
 assert.equal(first.status,303);assert.equal(second.status,303);assert.equal(first.headers.get("location"),second.headers.get("location"));
 assert.equal((await a.post("/order",{...fields,coupon:"DIFFERENT"})).status,409);
 await b.get("/");
 const other=await b.post("/order",{...fields,attempt});
 assert.equal(other.status,303);assert.notEqual(other.headers.get("location"),first.headers.get("location"));
 assert.equal(Object.keys(x.state.orders).length,2);
});
test("store page no longer displays sold stock as available",async()=>{
 const x=setup(),a=x.client();
 const p=fixtureProducts[0],now=Date.now();
 for(let i=0;i<p.stock;i++)x.state.orders[i]={productId:p.id,quantity:1,status:"delivered",createdAt:now};
 const home=await a.get("/");
 assert.match(home.html,/ناموجود/);
 assert.doesNotMatch(home.html,/ساخت سفارش نمونه/);
});
test("operator-held timely receipt can be approved exactly once after matching and recording reason",async()=>{
 const x=setup(),a=x.client(),admin=x.client(true);
 const path=await create(a),id=path.split("/").at(-1),ad="/admin/orders/"+id;
 await a.get(path);
 const receipt={reference:"DEMO-HOLD99",observedToman:unit,scenario:"ok"};
 assert.equal((await a.post(path+"/receipt",receipt)).status,303);
 await admin.get("/admin");
 assert.equal((await admin.post(ad+"/review",{note:"نیاز به بررسی بیشتر"})).status,303);
 assert.equal(x.state.orders[id].status,"manual_review");
 const held=await admin.get("/admin");
 assert.ok(held.html.includes(ad+"/approve"));
 assert.match(held.html,/دلیل پایان بررسی دستی/);
 assert.equal((await admin.post(ad+"/approve",receipt)).status,409);
 assert.equal((await admin.post(ad+"/approve",{...receipt,observedToman:"1",note:"تطبیق شد"})).status,409);
 assert.equal((await admin.post(ad+"/approve",{...receipt,note:"تطبیق شد"})).status,303);
 assert.equal((await admin.post(ad+"/approve",{...receipt,note:"تطبیق شد"})).status,409);
 assert.equal(x.state.orders[id].deliveryAttempts,1);
 assert.ok(x.state.orders[id].notes.includes("تطبیق شد"));
});
test("amount-mismatch manual review does not acquire an approval action",async()=>{
 const x=setup(),a=x.client(),admin=x.client(true);
 const path=await create(a),id=path.split("/").at(-1),ad="/admin/orders/"+id;
 await a.get(path);
 await a.post(path+"/receipt",{reference:"DEMO-HOLD98",observedToman:"1"});
 assert.equal(x.state.orders[id].status,"manual_review");
 const adminView=await admin.get("/admin");
 assert.ok(!adminView.html.includes(ad+"/approve"));
 assert.equal((await admin.post(ad+"/approve",{reference:"DEMO-HOLD98",observedToman:unit,note:"نمونه"})).status,409);
 assert.equal(x.state.orders[id].status,"manual_review");
});
