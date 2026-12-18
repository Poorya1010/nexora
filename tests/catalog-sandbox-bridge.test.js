import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readdirSync, readFileSync } from "node:fs";
import {
  createCatalogSandboxBridge, CATALOG_PREVIEW_DB_MARKER,
  CATALOG_PREVIEW_DB_MARKER_KEY, CATALOG_PREVIEW_TTL
} from "../src/core/catalog-sandbox-bridge.js";

function fixture(t) {
  const sql = new DatabaseSync(":memory:");
  t.after(() => sql.close());
  const migrations = new URL("../migrations/", import.meta.url);
  for (const file of readdirSync(migrations).sort().filter(file => /^\d.*\.sql$/.test(file)))
    sql.exec(readFileSync(new URL(file, migrations), "utf8"));
  const queries = [];
  const db = { prepare(query) {
    queries.push(query);
    const st = sql.prepare(query);
    return { bind(...args) {
      const bound=Object.fromEntries(args.map((a,i)=>[String(i+1),a]));
      return {
        first: async()=>st.get(bound)??null,
        run: async()=>({meta:st.run(bound)})
      };
    } };
  } };
  let now = Date.parse("2026-12-03T11:00:00Z");
  const calls = [], blocked = [];
  const bridge = createCatalogSandboxBridge({
    now: ()=>now,
    notify: async (env,id,body)=>blocked.push({ recipient:env.TELEGRAM_PRIVATE_RECIPIENT,id,body }),
    sandboxFetch: async (req,env)=>{
      calls.push({ env, body: await req.json(), header:req.headers.get("X-Telegram-Bot-Api-Secret-Token") });
      return new Response("mock delegated");
    }
  });
  const owner=123;
  const TOKEN="987654:TESTTOKEN0123456789____";
  const HOOK="synthetic-catalog-webhook-secret";
  const env = {
    APP_MODE:"catalog",LIVE_CATALOG_PUBLIC_APPROVAL:"YES",
    CATALOG_PREVIEW_SANDBOX_APPROVED:"YES",CATALOG_PREVIEW_OWNER_TELEGRAM_ID:String(owner),
    CATALOG_OPERATOR_TELEGRAM_ID:String(owner),CATALOG_TELEGRAM_USERNAME:"NexoraShop1Bot",
    CATALOG_TELEGRAM_BOT_TOKEN:TOKEN,CATALOG_TELEGRAM_WEBHOOK_SECRET:HOOK,CATALOG_PREVIEW_DB:db,
    LIVE_PAGLU_READONLY_API_KEY:"must-not-copy",PAGLU_API_KEY:"must-not-copy",
    SANDBOX_TRANSFER_NOBITEX_RATE:"YES",LIVE_MODE_APPROVED:"YES",SANDBOX_ALERTS_ENABLED:"YES"
  };
  const bot={id:987654,is_bot:true};
  const chat=(id=owner,type="private")=>({ id,type });
  const person=id=>({id,is_bot:false,first_name:"Real user",last_name:"Do not persist",username:"PRIVATE_HANDLE"});
  const msg=(id,value,extra={})=>({update_id:id,message:{message_id:id,text:value,chat:chat(),from:person(owner),...extra}});
  const cb=(id,data,extra={})=>({update_id:id,callback_query:{id:String(id*10),data,from:person(owner),
    message:{message_id:id,chat:chat(),from:bot},...extra}});
  const send=(update,{who=person(owner),settings=env,verified=true,secret=HOOK,
    path="/telegram/webhook",...rest}={})=>bridge.dispatch(
      new Request("https://worker.invalid"+path,{method:"POST",headers:{"X-Telegram-Bot-Api-Secret-Token":secret}}),
      settings,update,who,{verified,...rest});
  const marker = value=>sql.prepare("INSERT OR REPLACE INTO app_settings(setting_key,setting_value) VALUES(?,?)").run(
    CATALOG_PREVIEW_DB_MARKER_KEY,value??CATALOG_PREVIEW_DB_MARKER
  );
  return {owner,env,sql,queries,calls,blocked,bridge,send,msg,cb,chat,person,marker,bot,TOKEN,HOOK,advance:n=>{now+=n;}};
}

test("no state or delegation for nonowner, wrong chat/auth, legacy binding, disabled flag, or false public entry", async t=>{
  const { env, queries, calls, send, marker, msg, person, chat, bridge }=fixture(t);
  assert.equal(bridge.enabled(env,person(123)),true);
  assert.equal(bridge.enabled(env,person(999)),false);
  assert.equal(await send(msg(1,"/preview"),{who:person(999)}),null);
  assert.equal(await send(msg(1,"/preview",{from:person(999)})),null);
  assert.equal(await send(msg(1,"/preview",{chat:chat(123,"group")})),null);
  assert.equal(await send(msg(1,"/preview"),{verified:false}),null);
  assert.equal(await send(msg(1,"/preview"),{secret:"wrong"}),null);
  assert.equal(await send(msg(1,"/preview"),{path:"/health"}),null);
  assert.equal(await send(msg(1,"/preview"),{settings:{...env,DB:env.CATALOG_PREVIEW_DB}}),null);
  assert.equal(await send(msg(1,"/preview"),{settings:{...env,CATALOG_PREVIEW_SANDBOX_APPROVED:"NO"}}),null);
  assert.equal(await send(msg(1,"/catalog"),{enter:true}),null);
  assert.equal(queries.length,0);
  assert.equal((await send(msg(1,"/preview"))).status,503);
  marker("legacy sandbox");
  assert.equal((await send(msg(2,"/preview"))).status,503);
  assert.equal(calls.length,0);
});

test("explicit owner session maps minimal sandbox env and fake details, safely delegates synthetic callbacks and reply, and expires",async t=>{
  const { env,sql,queries,calls,blocked,send,marker,msg,cb,chat,bot,HOOK,advance }=fixture(t);
  marker();
  const off=await send(msg(2,"⚙️ مدیریت آزمایشی"));
  assert.equal(off,null);
  assert.equal((await send(msg(3,"/preview@NexoraShop1Bot"))).status,200);
  assert.deepEqual(Object.keys(calls[0].env).sort(),[
    "ADMIN_TELEGRAM_ID","APP_MODE","CATALOG_PREVIEW_SINGLE_OWNER","DB","SANDBOX_FULL_PACKAGE","SANDBOX_PHASE7",
    "SANDBOX_TRANSFER_CHECKOUT","TELEGRAM_BOT_TOKEN","TELEGRAM_PRIVATE_RECIPIENT","TELEGRAM_WEBHOOK_SECRET"
  ].sort());
  assert.equal(calls[0].env.DB,env.CATALOG_PREVIEW_DB);
  assert.equal(calls[0].env.SANDBOX_TRANSFER_CHECKOUT,"YES");
  assert.equal(calls[0].env.TELEGRAM_PRIVATE_RECIPIENT,"123");
  assert.equal(calls[0].header,HOOK);
  assert.equal(calls[0].body.message.text,"/start");
  assert.doesNotMatch(JSON.stringify(calls[0].body),/PRIVATE_HANDLE|Real user|Do not persist/);
  assert.equal(sql.prepare("SELECT step FROM sandbox_transfer_registration WHERE telegram_id='123'").get().step,"complete");
  const n=queries.length;
  for(const [i,label] of ["/start","/catalog","/help","/admin","🏠 صفحه اصلی","🛍️ محصولات","ℹ️ راهنمای خرید"].entries())
    assert.equal(await send(msg(4+i,label)),null);
  assert.equal(await send(cb(20,"nxc:item:1010101010101010:0")),null);
  assert.equal(queries.length,n,"public navigation does not touch preview DB");
  await send(msg(21,"⚙️ مدیریت آزمایشی"));
  assert.equal(calls.at(-1).body.message.text,"/admin");
  await send(cb(22,"xpay:open:DEMO_MUSIC_1M"));
  assert.equal(calls.at(-1).body.callback_query.data,"xpay:open:DEMO_MUSIC_1M");
  const opts={reply_to_message:{message_id:7,chat:chat(),text:"✍️ فرم رسید شبیه‌سازی‌شده نکسورا",from:bot}};
  await send(msg(23,"TEST",opts));
  assert.equal(calls.at(-1).body.message.text,"TEST");
  assert.equal(calls.at(-1).body.message.reply_to_message.from.id,bot.id);
  const c=calls.length;
  for (const [i,raw] of ["real@email.invalid","۰۹۱۲-۱۲۳-۴۵۶۷","09123456789","987654:TESTTOKEN0123456789____"].entries())
    assert.match(await (await send(msg(24+i,raw,opts))).text(),/synthetic text/);
  assert.match(await (await send(msg(29,"TEST",{...opts,photo:[{file_id:"PRIVATE_DOC"}]}))).text(),/synthetic text/);
  assert.match(await (await send(msg(30,"",{contact:{phone_number:"09123456789"}}))).text(),/synthetic text/);
  assert.equal(await send({...msg(31,"TEST",opts),pre_checkout_query:{id:"live"}}),null);
  assert.equal(await send(cb(32,"pstars:ok:example")),null);
  assert.equal(await send(cb(33,"pkgadm:ann:dest:-1001234567890")),null);
  assert.equal(await send(cb(34,"w7:resend:sandbox_fixture")),null);
  assert.equal(await send(cb(35,"xpay:open:DEMO_MUSIC_1M",{message:{message_id:8,chat:chat(),from:{id:123456,is_bot:true}}})),null);
  assert.equal(calls.length,c);
  assert.equal(blocked.length,6);
  assert.ok(blocked.every(({recipient,id,body})=>recipient==="123"&&id===123&&body.includes("TEST")));
  assert.doesNotMatch(JSON.stringify(blocked),/PRIVATE_DOC|email\.invalid|09123456789|TESTTOKEN/);
  advance(CATALOG_PREVIEW_TTL+1);
  assert.equal(await send(msg(36,"⚙️ مدیریت آزمایشی")),null);
  assert.equal(await send(cb(37,"xpay:open:DEMO_MUSIC_1M")),null);
});

test("explicit exit restores public UI callback and rejects old enter replay without resetting fixtures",async t=>{
  const {sql,queries,calls,send,marker,cb,msg}=fixture(t);
  marker();
  await send(cb(100,"nxa:preview"));
  assert.equal(calls.length,1);
  let exits=0;
  const exit=await send(cb(103,"nxa:previewoff"),{exit:true,onExit:async()=>{exits++;return new Response("public restored");}});
  assert.equal(await exit.text(),"public restored");
  assert.equal(exits,1);
  const priming=queries.filter(q=>q.includes("sandbox_transfer_registration")).length;
  assert.equal(await (await send(cb(100,"nxa:preview"))).text(),"duplicate");
  assert.equal(await send(msg(104,"🛒 خرید محصول")),null);
  assert.equal(queries.filter(q=>q.includes("sandbox_transfer_registration")).length,priming);
  assert.equal(sql.prepare("SELECT json_extract(setting_value,'$.activeUntil') until FROM app_settings WHERE setting_key='catalog.preview.session.v1:123'").get().until,0);
  assert.equal(calls.length,1);
});
