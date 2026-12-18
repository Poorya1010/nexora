import test from "node:test";
import assert from "node:assert/strict";
import {DatabaseSync} from "node:sqlite";
import {readFileSync,readdirSync} from "node:fs";
import {createCatalogWorker} from "../src/catalog-index.js";

test("main bot serves the public catalog and private fixture menu with the real handlers",async t=>{
  const sql=new DatabaseSync(":memory:"); t.after(()=>sql.close());
  for(const name of readdirSync(new URL("../migrations/",import.meta.url)).filter(s=>s.endsWith(".sql")).sort())
    sql.exec(readFileSync(new URL("../migrations/"+name,import.meta.url),"utf8"));
  sql.prepare("INSERT INTO app_settings(setting_key,setting_value) VALUES(?,?)").run("catalog.preview.db.identity.v1","nexora-catalog-preview-v1");
  const calls=[];
  function prepare(query){
    const stmt=sql.prepare(query);
    const wrap=(values)=>({run:async()=>({meta:stmt.run(values)}),first:async()=>stmt.get(values)??null,all:async()=>({results:stmt.all(values)})});
    return {...wrap({}),bind(...args){return wrap(Object.fromEntries(args.map((a,i)=>[String(i+1),a])));}};
  }
  const DB={prepare,async batch(items){return Promise.all(items.map(item=>item.run()));}};
  const env={APP_MODE:"catalog",LIVE_CATALOG_PUBLIC_APPROVAL:"YES",LIVE_PAGLU_READONLY_API_KEY:"fixture-distinct-catalog-secret",
    CATALOG_TELEGRAM_BOT_TOKEN:"1234567:fixture-catalog_token-example",CATALOG_TELEGRAM_WEBHOOK_SECRET:"fixture-webhook-secret-example",
    CATALOG_TELEGRAM_USERNAME:"NexoraCatalogBot",CATALOG_OPERATOR_TELEGRAM_ID:"2",
    CATALOG_PREVIEW_SANDBOX_APPROVED:"YES",CATALOG_PREVIEW_OWNER_TELEGRAM_ID:"2",CATALOG_PREVIEW_DB:DB};
  let supplierReads=0, failedDeliveryNotices=0;
  t.mock.method(globalThis,"fetch",async (u,o)=>{
    const x=new URL(u);
    if(x.hostname==="lootpaglu.in"){
      supplierReads++;
      assert.equal(o.method,"GET");assert.equal(x.pathname,"/api/v1/products");
      return Response.json({status:"ok",services:[{service_id:"p",name:"Provider fixture",available_stock:4}]});
    }
    assert.equal(x.hostname,"api.telegram.org");
    const method=x.pathname.split("/").at(-1);
    assert.ok(["getMe","answerCallbackQuery","sendMessage"].includes(method),method);
    const body=JSON.parse(o.body);
    if(method==="sendMessage"&&body.text?.includes("رسید نمونه تأیید شد و تحویل آزمایشی انجام شد.")&&body.text?.includes("NEXORA-MOCK-")){
      failedDeliveryNotices++;
      return Response.json({ok:false},{status:503});
    }
    if(method==="sendMessage")calls.push(body);
    return Response.json({ok:true,result:method==="getMe"?{username:env.CATALOG_TELEGRAM_USERNAME,is_bot:true}:{message_id:calls.length}});
  });
  const w=createCatalogWorker();
  const sender=(id)=>({id,is_bot:false,first_name:"never-store-this",username:"never_store_this"});
  const msg=(update_id,id,text,chat={id,type:"private"})=>({update_id,message:{message_id:update_id,text,chat,from:sender(id)}});
  const callback=(update_id,data)=>({update_id,callback_query:{id:String(update_id),data,from:sender(2),message:{message_id:update_id,chat:{id:2,type:"private"},from:{id:1234567,is_bot:true}}}});
  const req=(update)=>w.fetch(new Request("https://catalog.invalid/telegram/webhook",{method:"POST",
    headers:{"X-Telegram-Bot-Api-Secret-Token":env.CATALOG_TELEGRAM_WEBHOOK_SECRET},body:JSON.stringify(update)}),env);
  assert.equal((await req(msg(1,9,"/preview"))).status,200);
  assert.doesNotMatch(JSON.stringify(calls.at(-1)),/نسخهٔ آزمایشی/);
  assert.equal(sql.prepare("SELECT COUNT(*) n FROM users").get().n,0);
  assert.equal((await req(msg(2,2,"/start"))).status,200);
  assert.match(JSON.stringify(calls.at(-1)),/نسخهٔ آزمایشی/);
  const beforeRehearsal=calls.length;
  assert.equal((await req(msg(3,2,"🧪 نسخهٔ آزمایشی"))).status,200);
  assert.match(calls.at(-1).text,/محیط آزمایشی|نسخهٔ آزمایشی/);
  assert.equal(calls.at(-1).protect_content,false);
  assert.match(JSON.stringify(calls.at(-1)),/سفارش‌های من/);
  assert.match(JSON.stringify(calls.at(-1).reply_markup),/رسیدهای آزمایشی/);
  assert.match(JSON.stringify(calls.at(-1).reply_markup),/مدیریت آزمایشی/);
  assert.doesNotMatch(JSON.stringify(calls.at(-1).reply_markup),/API من|عضویت در کانال/);
  assert.ok(!sql.prepare("SELECT username,first_name FROM users WHERE telegram_id='2'").get()?.first_name?.includes("never-store"));
  assert.equal((await req(msg(4,2,"🛒 خرید محصول"))).status,200);
  assert.equal(calls.at(-1).protect_content,false);
  assert.match(JSON.stringify(calls.at(-1)),/product:DEMO_MUSIC_1M/);
  assert.equal((await req(callback(5,"product:DEMO_MUSIC_1M"))).status,200);
  assert.match(JSON.stringify(calls.at(-1)),/xpay:open:DEMO_MUSIC_1M/);
  assert.equal((await req(callback(6,"xpay:open:DEMO_MUSIC_1M"))).status,200);
  assert.match(JSON.stringify(calls.at(-1)),/xpay:1:DEMO_MUSIC_1M/);
  assert.equal((await req(callback(7,"xpay:1:DEMO_MUSIC_1M"))).status,200);
  assert.match(calls.at(-1).text,/هیچ پولی واریز نکن/);
  assert.match(calls.at(-1).text,/کد پیگیری: 1(?:\n|$)/);
  assert.doesNotMatch(calls.at(-1).text,/transfer_/);
  const order=sql.prepare("SELECT id,total_toman FROM sandbox_transfer_orders").get();
  assert.ok(order?.id);
  assert.equal((await req(callback(8,"trx:upload:"+order.id))).status,200);
  const respond=async (n,body)=>{
    const u=msg(n,2,body);
    u.message.reply_to_message={message_id:calls.length,text:calls.at(-1).text,from:{id:1234567,is_bot:true},chat:{id:2,type:"private"}};
    return req(u);
  };
  assert.equal((await respond(9,"TEST")).status,200);
  assert.equal(sql.prepare("SELECT status FROM sandbox_transfer_reviews").get().status,"received");
  assert.equal((await req(callback(10,"trx:approve:"+order.id))).status,200);
  assert.equal((await respond(11,"DEMO-BANK-321 | "+order.total_toman)).status,200);
  const finish=calls.at(-1).reply_markup.inline_keyboard.flat().find(b=>b.callback_data.startsWith("trx:ok:"));
  assert.ok(finish);
  assert.equal((await req(callback(12,finish.callback_data))).status,200);
  assert.equal(sql.prepare("SELECT status FROM sandbox_transfer_reviews").get().status,"approved");
  assert.equal(sql.prepare("SELECT status FROM sandbox_transfer_orders").get().status,"fulfilled_mock");
  assert.equal(failedDeliveryNotices,1);
  assert.equal(sql.prepare("SELECT delivery_notified_at FROM sandbox_transfer_orders").get().delivery_notified_at,null);
  assert.equal(supplierReads,0);
  assert.equal((await req(msg(13,2,"⚙️ مدیریت آزمایشی"))).status,200);
  assert.match(JSON.stringify(calls.at(-1)),/pkgadm:|dos:|trx:/);
  assert.ok(calls.slice(beforeRehearsal).length>4);
  assert.ok(calls.slice(beforeRehearsal).every(m=>m.chat_id===2&&m.protect_content===false));
  assert.equal((await req(msg(14,2,"خروج از تست"))).status,200);
  assert.match(calls.at(-1).text,/کاتالوگ فقط برای مشاهده/);
  assert.equal((await req(msg(15,9,"/catalog"))).status,200);
  assert.match(JSON.stringify(calls.at(-1)),/Provider fixture/);
  assert.equal(supplierReads,1);
  assert.equal((await req(msg(16,2,"🧾 رسیدهای آزمایشی"))).status,200);
  assert.doesNotMatch(JSON.stringify(calls.at(-1)),/کارت‌به‌کارت آزمایشی/);
  assert.equal((await req(msg(17,2,"/preview"))).status,200);
  assert.equal((await req(msg(18,2,"🧾 رسیدهای آزمایشی"))).status,200);
  assert.match(JSON.stringify(calls.at(-1)),/رسید|پرونده/);
  assert.equal(supplierReads,1);

  assert.equal((await req(msg(19,2,"📘 راهنمای استفاده"))).status,200);
  assert.match(calls.at(-1).text,/TEST/);
  assert.match(calls.at(-1).text,/تطبیق مبلغ و شناسهٔ آزمایشی/);
  assert.match(JSON.stringify(calls.at(-1).reply_markup),/رسیدهای آزمایشی/);
  assert.equal(calls.at(-1).protect_content,false);
  const reviewCount=sql.prepare("SELECT COUNT(*) n FROM sandbox_transfer_reviews").get().n;
  const photo=msg(20,2,"");
  photo.message.photo=[{file_id:"fixture-photo-never-forward"}];
  assert.equal((await req(photo)).status,200);
  const feedback=calls.at(-1);
  assert.equal(feedback.chat_id,2);
  assert.equal(feedback.protect_content,false);
  assert.match(feedback.text,/عکس یا اطلاعات واقعی نفرست/);
  assert.doesNotMatch(JSON.stringify(feedback),/fixture-photo/);
  assert.equal(sql.prepare("SELECT COUNT(*) n FROM sandbox_transfer_reviews").get().n,reviewCount);
  assert.equal((await req(msg(21,2,"پیگیری ۱"))).status,200);
  assert.match(calls.at(-1).text,/کد پیگیری: 1/);
  assert.match(calls.at(-1).text,/تحویل آزمایشی انجام شد/);
  assert.ok(calls.at(-1).text.includes("کد ساختگی: NEXORA-MOCK-"+order.id.slice(-12)));
  assert.equal(failedDeliveryNotices,1,"viewing the code must not retry the delivery notice");
  assert.doesNotMatch(calls.at(-1).text,/transfer_/);
  assert.equal((await req(callback(22,"trx:status:"+order.id))).status,200);
  assert.match(calls.at(-1).text,/کد پیگیری: 1/);
  assert.doesNotMatch(calls.at(-1).text,/transfer_/);
  assert.equal(supplierReads,1);
});
