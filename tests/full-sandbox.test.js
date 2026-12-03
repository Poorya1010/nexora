import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readdirSync,readFileSync } from "node:fs";
import worker from "../src/index.js";
import {createReadOnlyCatalogAdapter,makeSandboxStarQuote,readSandboxCatalogSnapshot,syncSandboxCatalogSnapshot} from "../src/core/package-pricing.js";
import {normalizedCatalogSearch,selectCatalogProducts} from "../src/bot/package-catalog.js";

function fixture(t) {
  const sql=new DatabaseSync(":memory:"); t.after(()=>sql.close());
  for(const name of readdirSync(new URL("../migrations/",import.meta.url)).filter(s=>s.endsWith(".sql")).sort())
    sql.exec(readFileSync(new URL("../migrations/"+name,import.meta.url),"utf8"));
  const DB={
    prepare(query){
      const stmt=sql.prepare(query);
      function bind(...args){
        const argsMap=Object.fromEntries(args.map((a,i)=>[String(i+1),a]));
        return {run:()=>({meta:stmt.run(argsMap)}),first:()=>stmt.get(argsMap)??null,all:()=>({results:stmt.all(argsMap)})};
      }
      return {bind,...bind()};
    },
    batch(rows){
      sql.exec("BEGIN IMMEDIATE");
      try {const result=rows.map(r=>r.run());sql.exec("COMMIT");return result;}catch(e){sql.exec("ROLLBACK");throw e;}
    }
  };
  const env={APP_MODE:"sandbox",SANDBOX_FULL_PACKAGE:"YES",DB,ADMIN_TELEGRAM_ID:"3",SANDBOX_REPORT_VIEWER_IDS:"5",
    TELEGRAM_BOT_TOKEN:"mock",TELEGRAM_WEBHOOK_SECRET:"mock-secret",SANDBOX_ALERTS_ENABLED:"YES",SANDBOX_ALERTS_CHAT_ID:"-1001122"};
  const seen=[]; let membership="member", i=0;
  t.mock.method(globalThis,"fetch",async(url,opts)=>{
    const dest=new URL(url), method=dest.pathname.split("/").pop();
    assert.equal(dest.hostname,"api.telegram.org","never use supplier/FX externally");
    assert.ok(["sendMessage","sendDocument","getChatMember","getMe","answerCallbackQuery"].includes(method),method);
    const data=method==="sendDocument"?{chat_id:Number(opts.body.get("chat_id")),csv:await opts.body.get("document").text()}:JSON.parse(opts.body);
    assert.notEqual(String(data.chat_id),env.SANDBOX_ALERTS_CHAT_ID,"never send to configured channel");
    seen.push({method,...data});
    const result=method==="getChatMember"?{status:membership}:method==="getMe"?{username:"NexoraTestBot"}:{};
    return Response.json({ok:true,result});
  });
  const send=async(update,updateId=++i)=>{
    const res=await worker.fetch(new Request("https://mock.invalid/telegram/webhook",{method:"POST",
      headers:{"X-Telegram-Bot-Api-Secret-Token":"mock-secret"},body:JSON.stringify({update_id:updateId,...update})}),env);
    assert.equal(res.status,200,await res.text());
    return seen.findLast(s=>s.method==="sendMessage"||s.method==="sendDocument");
  };
  return {sql,env,seen,member:v=>{membership=v;},message:(id,text,type="private",chat=id)=>send({message:{message_id:i+1,from:{id},chat:{id:chat,type},text}}),
    cb:(id,data,key="q"+(i+1),chat=id,type="private")=>send({callback_query:{id:key,from:{id},message:{chat:{id:chat,type}},data}})};
}
const keys=m=>m.reply_markup?.inline_keyboard?.flat()??[];
const receipt=o=>"pstars:receipt:"+o;
test("integrated Telegram webhook: catalog, membership, fixed-price Stars, private delivery, referral and refund",async t=>{
  const {sql,env,seen,member,message,cb}=fixture(t);
  env.SANDBOX_REFERRAL_REWARD_MINOR="12";
  await message(1,"/start");
  await message(2,"/start ref_1");
  await message(3,"/start");
  await message(2,"/start ref_3");
  assert.deepEqual(sql.prepare("SELECT referrer_telegram_id id FROM referrals").get().id,"1");
  const cat=await message(2,"🛒 خرید محصول");
  assert.match(cat.text,/موجود نیست/);
  assert.match(cat.text,/۱۲۵ Stars آزمایشی/);
  assert.ok(keys(cat).some(b=>b.callback_data==="catx:menu"));
  const found=await message(2,"/search موسيقي");
  assert.match(found.text,/۱۲۵ ⭐ آزمایشی/);
  assert.equal(keys(found)[0].callback_data,"product:DEMO_MUSIC_1M");
  assert.match((await cb(2,"catx:all:unavailable:0:0")).text,/موجود نیست/);
  member("left");
  assert.match((await cb(2,"buy:DEMO_MUSIC_1M")).text,/عضو کانال/);
  assert.equal(sql.prepare("SELECT COUNT(*) n FROM orders").get().n,0);
  member("member");
  const invoice=await cb(2,"buy:DEMO_MUSIC_1M","same-key");
  assert.match(invoice.text,/۱۲۵ Stars شبیه‌سازی‌شده/);
  await cb(2,"buy:DEMO_MUSIC_1M","same-key");
  assert.equal(sql.prepare("SELECT COUNT(*) n FROM orders").get().n,1);
  const order=sql.prepare("SELECT * FROM orders").get();
  const pay=keys(invoice).find(b=>b.callback_data.startsWith("pstars:ok:")).callback_data;
  assert.ok(keys(invoice).every(x=>Buffer.byteLength(x.callback_data)<=64));
  await message(3,"/setmargin 50");
  member("left");
  assert.match((await cb(2,pay)).text,/عضو کانال/);
  assert.equal(sql.prepare("SELECT COUNT(*) n FROM payments").get().n,0);
  member("member");
  await Promise.all([cb(2,pay),cb(2,pay)]);
  assert.equal(sql.prepare("SELECT COUNT(*) n FROM payments").get().n,1);
  assert.equal(sql.prepare("SELECT expected_amount_minor n FROM payments").get().n,125);
  assert.equal(sql.prepare("SELECT COUNT(*) n FROM sandbox_notice_events").get().n,1);
  assert.equal(sql.prepare("SELECT COUNT(*) n FROM wallet_ledger").get().n,1);
  assert.match((await message(1,"💰 کیف پول من")).text,/۱۲ اعتبار تستی/);
  assert.match((await cb(2,receipt(order.id))).text,/NEXORA-TEST-/);
  assert.match((await cb(1,receipt(order.id))).text,/پیدا نشد/);
  const before=seen.filter(x=>x.method==="sendMessage").length;
  await cb(2,receipt(order.id),"g",-100,"supergroup");
  assert.equal(seen.filter(x=>x.method==="sendMessage").length,before);
  assert.ok(keys(await message(2,"📦 سفارش‌های من")).some(b=>b.callback_data===receipt(order.id)));
  await message(3,"/testrefund "+order.id);
  await message(3,"/testrefund "+order.id);
  const refunded=await cb(2,receipt(order.id));
  assert.match(refunded.text,/بازپرداخت آزمایشی ثبت شد/);
  assert.doesNotMatch(refunded.text,/NEXORA-TEST-/);
  assert.match((await message(1,"💰 کیف پول من")).text,/۰ اعتبار تستی/);
  assert.equal(sql.prepare("SELECT COUNT(*) n FROM wallet_ledger").get().n,2);
});
test("integrated manager: private roles, sanitized CSV, maintenance, stock expiry, mock manual delivery and notices",async t=>{
  const {sql,env,seen,message,cb}=fixture(t);
  await message(1,"/start"); await message(3,"/start"); await message(5,"/start");
  assert.match((await message(1,"/myid")).text,/شناسهٔ تلگرام خودت: 1/);
  assert.match((await message(3,"/admin")).text,/مدیریت آزمایشی/);
  assert.ok(keys(await message(5,"/admin")).every(b=>b.callback_data==="pkgadm:csv"));
  const before=seen.filter(x=>x.method==="sendMessage").length;
  await cb(5,"pkgadm:users"); await cb(3,"pkgadm:users","group",-1,"supergroup");
  assert.equal(seen.filter(x=>x.method==="sendMessage").length,before);
  const csv=await cb(5,"pkgadm:csv");
  assert.equal(csv.method,"sendDocument"); assert.equal(csv.chat_id,5);
  assert.match(csv.csv,/^products,orders,pending,tickets,notices,/);
  assert.doesNotMatch(csv.csv,/telegram|secret/);
  assert.match((await cb(3,"pkgadm:notice-restock")).text,/شارژ موجودی/);
  await message(3,"/maintenance on");
  assert.match((await cb(1,"buy:DEMO_MUSIC_1M")).text,/تعمیر/);
  await message(3,"/maintenance off");
  await syncSandboxCatalogSnapshot(env,{now:Date.now()-3_600_000});
  const unknown=await message(1,"🛒 خرید محصول");
  assert.match(unknown.text,/در حال بررسی/);
  assert.doesNotMatch(unknown.text,/۱۲۵ Stars/);
  await worker.scheduled({scheduledTime:Date.now()},env);
  assert.match((await message(1,"🛒 خرید محصول")).text,/۱۲۵ Stars/);
  assert.match((await message(3,"/manualorder -1001122|test|10|XTR")).text,/معتبر نیست/);
  await message(3,"/manualorder 1|نمونهٔ دستی|10|XTR");
  const row=sql.prepare("SELECT id FROM orders WHERE status='manual_pending'").get();
  assert.ok(row);
  assert.match((await message(3,"/deliverorder "+row.id+"|TEST")).text,/کد ساختگی/);
  assert.match((await cb(1,"manualreceipt:"+row.id)).text,/NEXORA-TEST-/);
  assert.match((await cb(5,"manualreceipt:"+row.id)).text,/پیدا نشد/);
  assert.match((await message(1,"/paysupport")).text,/تیکت/);
});
test("quote contract rejects stale inventory, malformed currencies and bad read-only source data",async t=>{
  const {env}=fixture(t), now=Date.now();
  const s=await syncSandboxCatalogSnapshot(env,{now});
  await syncSandboxCatalogSnapshot(env,{now:now-1});
  assert.equal((await readSandboxCatalogSnapshot(env)).syncedAt,now);
  const product={service_id:"DEMO_MUSIC_1M",name:"موسيقي ١ ماهه",available_stock:5,stock_fresh:true,is_sandbox:true};
  assert.equal(normalizedCatalogSearch(" مُوسـيقي‌ ١ ماهه "),"موسیقی 1 ماهه");
  assert.equal(selectCatalogProducts([product],{query:"موسیقی ۱"})[0],product);
  assert.equal(makeSandboxStarQuote({product,snapshot:s,now}).amount,125);
  assert.equal(makeSandboxStarQuote({product,snapshot:s,now:now+1_800_001}),null);
  const read=createReadOnlyCatalogAdapter({getPagluProducts:async()=>[{service_id:"item_1",name:" نمونه",available_stock:"0"}],
    getPagluMe:async()=>({wallet_crypto:1.75}),getNobitexMarketStats:async()=>({status:"ok",stats:{"usdt-rls":{latest:"10000",isClosed:false}}})});
  assert.equal((await read.read()).rateIrr,10000);
  assert.equal((await read.read()).services[0].available_stock,0);
  assert.equal(read.createOrder,undefined);
});
test("mock checkout failure and expiry never expose delivery codes",async t=>{
  const {sql,message,cb}=fixture(t);
  await message(7,"/start");
  const invoice=await cb(7,"buy:DEMO_MUSIC_1M");
  const fail=keys(invoice).find(b=>b.callback_data.startsWith("pstars:fail:")).callback_data;
  const f=await cb(7,fail);
  assert.match(f.text,/ناموفق/);assert.doesNotMatch(f.text,/NEXORA-TEST-/);
  const second=await cb(7,"buy:DEMO_MUSIC_1M");
  const pay=keys(second).find(b=>b.callback_data.startsWith("pstars:ok:")).callback_data;
  sql.prepare("UPDATE orders SET created_at='2000-01-01' WHERE status='sandbox_stars_pending'").run();
  const stale=await cb(7,pay);
  assert.match(stale.text,/مهلت پرداخت تمام شد/);
  assert.doesNotMatch(stale.text,/NEXORA-TEST-/);
  assert.equal(sql.prepare("SELECT count(*) n FROM payments WHERE status='sandbox_stars_paid'").get().n,0);
});
test("health detects unapplied additive schema only while package is enabled",async t=>{
  const {sql,env}=fixture(t);
  const check=async()=>await (await worker.fetch(new Request("https://mock.invalid/health"),env)).json();
  assert.equal((await check()).checks.sandbox_package_schema_ready,true);
  sql.exec("DROP TABLE sandbox_action_limits");
  const response=await check();
  assert.equal(response.ready,false);
  assert.ok(response.missing.includes("sandbox_package_schema_ready"));
  delete env.SANDBOX_FULL_PACKAGE;
  assert.equal((await check()).checks.sandbox_package_schema_ready,undefined);
});
