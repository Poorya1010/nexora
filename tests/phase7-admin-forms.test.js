import test from "node:test";
import assert from "node:assert/strict";
import {DatabaseSync} from "node:sqlite";
import {readdirSync,readFileSync} from "node:fs";
import {phase7AdminFormsCallback,phase7AdminFormsMessage} from "../src/bot/phase7-admin-forms.js";

function fixture(t) {
  const sql=new DatabaseSync(":memory:");
  for(const name of readdirSync(new URL("../migrations/",import.meta.url)).filter(s=>s.endsWith(".sql")).sort())
    sql.exec(readFileSync(new URL("../migrations/"+name,import.meta.url),"utf8"));
  t.after(()=>sql.close());
  for(const id of ["1","2","3"]) sql.prepare("INSERT INTO users(telegram_id) VALUES (?)").run(id);
  const DB={prepare(query){const stmt=sql.prepare(query);return {bind(...args){
    const values=Object.fromEntries(args.map((a,i)=>[String(i+1),a]));
    return {run:async()=>({meta:stmt.run(values)}),first:async()=>stmt.get(values)??null,all:async()=>({results:stmt.all(values)})};
  }};}};
  const env={DB,APP_MODE:"sandbox",SANDBOX_FULL_PACKAGE:"YES",ADMIN_TELEGRAM_ID:"2",TELEGRAM_BOT_TOKEN:"mock"};
  const sent=[];const changes=[];
  t.mock.method(globalThis,"fetch",async(url,opts)=>{
    const endpoint=new URL(url);
    assert.equal(endpoint.hostname,"api.telegram.org");
    assert.match(endpoint.pathname,/\/sendMessage$/);
    const id=sent.length+1;
    sent.push({id,...JSON.parse(opts.body)});
    return Response.json({ok:true,result:{message_id:id}});
  });
  const actions=Object.fromEntries(["addProduct","editProduct","manualOrder","deliverOrder"].map(k=>[k,async (e,who,id,cmd)=>{
    assert.equal(e,env);assert.equal(who,2);assert.equal(id,"2");changes.push([k,cmd]);
  }]));
  function click(data,id=2,chat={type:"private",id}) {
    return phase7AdminFormsCallback(env,{data,from:{id},message:{chat}},actions);
  }
  function reply(text,original=sent.at(-1),id=2,chat={type:"private",id}) {
    return phase7AdminFormsMessage(env,{text,from:{id},chat,...(original?{reply_to_message:{message_id:original.id,text:original.text,from:{is_bot:true}}}:{})});
  }
  function confirm() {return sent.at(-1).reply_markup.inline_keyboard[0][0].callback_data;}
  function saveOrder(id,status="manual_pending",mode="sandbox") {
    sql.prepare("INSERT INTO orders(id,telegram_id,service_id,quantity,currency,idempotency_key,status,environment,created_at) VALUES(?,'1','MANUAL_ORDER',1,'XTR',?,?,?,'2026-12-03T13:29:00.002Z')").run(id,id,status,mode);
  }
  return {sql,env,sent,changes,click,reply,confirm,saveOrder};
}

test("admin only, validated step-by-step product creation; stale prompts and repeated confirms are harmless",async t=>{
  const f=fixture(t);
  await f.click("p7f:newproduct",3);
  await f.click("p7f:newproduct",2,{id:-1,type:"group"});
  f.env.APP_MODE="live";
  await f.click("p7f:newproduct");
  assert.equal(f.sent.length,0);
  f.env.APP_MODE="sandbox";
  await f.click("p7f:newproduct");
  assert.equal(f.sent.at(-1).reply_markup.force_reply,true);
  const first=f.sent.at(-1);
  assert.equal(await f.reply("/unrelated",first),false);
  await f.reply("اشتراک آزمایشی");
  await f.reply("stale",first);
  assert.match(f.sent.at(-1).text,/جایگزین شده/);
  const price=f.sent.at(-2);
  await f.reply("۲۵",price);
  await f.reply("۰");
  await f.reply("شرح نمونه");
  const confirm=f.confirm();
  assert.match(confirm,/^p7f:apply:/);
  assert.equal(f.changes.length,0);
  await Promise.all([f.click(confirm),f.click(confirm)]);
  assert.equal(f.changes.length,1);
  assert.equal(f.changes[0][0],"addProduct");
  assert.match(f.changes[0][1],/^\/addproduct FORM_[\da-f-]+\|اشتراک آزمایشی\|25\|XTR\|0\|شرح نمونه$/);
});

test("edit via sandbox product row, validate before preview, block supplier stock changes and cancel",async t=>{
  const f=fixture(t);
  const shop=f.sql.prepare("INSERT INTO products(service_id,name,environment,source) VALUES(?,?,?,?)");
  const manual=shop.run("MANUAL_1","محصول دستی","sandbox","manual").lastInsertRowid;
  const supplier=shop.run("PAGLU_1","تأمین‌کننده","sandbox","paglu").lastInsertRowid;
  const live=shop.run("LIVE_1","محصول واقعی","live","manual").lastInsertRowid;
  await f.click("p7f:edit:"+live);
  assert.match(f.sent.at(-1).text,/پیدا نشد/);
  await f.click("p7f:edit:"+supplier);
  assert.ok(!f.sent.at(-1).reply_markup.inline_keyboard.flat().some(x=>x.callback_data.endsWith(":stock")));
  await f.click("p7f:field:"+supplier+":stock");
  assert.ok(!f.sent.at(-1).reply_markup.force_reply);
  await f.click("p7f:field:"+manual+":stock");
  await f.reply("-1");
  assert.match(f.sent.at(-1).text,/نامعتبر/);
  await f.reply("۷");
  const confirm=f.confirm();
  const cancel=f.sent.at(-1).reply_markup.inline_keyboard[0][1].callback_data;
  await f.click(cancel);
  await f.click(confirm);
  assert.equal(f.changes.length,0);
  await f.click("p7f:field:"+manual+":name");
  await f.reply("نام جدید");
  await f.click(f.confirm());
  assert.deepEqual(f.changes,[["editProduct","/editproduct MANUAL_1|name|نام جدید"]]);
});

test("manual order, code/date search, link to latest sandbox ticket and synthetic-only confirmed delivery",async t=>{
  const f=fixture(t);
  const id="manual_"+crypto.randomUUID();
  const stars="stars_"+crypto.randomUUID();
  const live="manual_"+crypto.randomUUID();
  const ticket=crypto.randomUUID();
  f.saveOrder(id);f.saveOrder(stars,"delivered");f.saveOrder(live,"manual_pending","live");
  f.sql.prepare("INSERT INTO tickets(id,telegram_id,environment) VALUES(?,'1','sandbox')").run(ticket);
  await f.click("p7f:neworder");
  await f.reply("۱");
  await f.reply("نمونه");
  await f.reply("۱۲۳");
  await f.click(f.confirm());
  assert.deepEqual(f.changes,[["manualOrder","/manualorder 1|نمونه|123|XTR"]]);
  await f.click("p7f:code");
  await f.reply(id);
  const links=f.sent.at(-1).reply_markup.inline_keyboard.flat();
  assert.ok(links.some(x=>x.callback_data==="dos:order:"+id));
  assert.ok(links.some(x=>x.callback_data==="at:view:"+ticket));
  await f.click("p7f:date");
  await f.reply("۲۰۲۶-۱۲-۰۳");
  const rows=f.sent.at(-1).reply_markup.inline_keyboard.flat();
  assert.ok(rows.some(x=>x.callback_data==="p7f:result:"+id));
  assert.ok(rows.some(x=>x.callback_data==="p7f:result:"+stars));
  assert.ok(!rows.some(x=>x.callback_data==="p7f:result:"+live));
  await f.click("p7f:deliver:"+id);
  await f.click(f.confirm());
  assert.deepEqual(f.changes[1],["deliverOrder","/deliverorder "+id+"|TEST"]);
  assert.ok(f.sent.every(x=>x.chat_id===2));
});
