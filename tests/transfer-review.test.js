import test from "node:test";
import assert from "node:assert/strict";
import {DatabaseSync} from "node:sqlite";
import {readFileSync,readdirSync} from "node:fs";
import {transferCallback,transferMessage} from "../src/bot/transfer-review.js";

function fixture(t) {
  const sql=new DatabaseSync(":memory:");
  t.after(()=>sql.close());
  for(const name of readdirSync(new URL("../migrations/",import.meta.url)).filter(s=>s.endsWith(".sql")).sort())
    sql.exec(readFileSync(new URL("../migrations/"+name,import.meta.url),"utf8"));
  for(const id of ["1","2","3"]) sql.prepare("INSERT INTO users(telegram_id) VALUES (?)").run(id);
  const DB={prepare(query){const stmt=sql.prepare(query);return {bind(...args){
    const values=Object.fromEntries(args.map((a,i)=>[String(i+1),a]));
    return {run:async()=>({meta:stmt.run(values)}),first:async()=>stmt.get(values)??null,all:async()=>({results:stmt.all(values)})};
  }};},async batch(items){return Promise.all(items.map(item=>item.run()));}};
  const env={DB,APP_MODE:"sandbox",SANDBOX_TRANSFER_CHECKOUT:"YES",ADMIN_TELEGRAM_ID:"2",TELEGRAM_BOT_TOKEN:"mock"};
  const seen=[];
  let approved=0;
  t.mock.method(globalThis,"fetch",async(url,opts)=>{
    const endpoint=new URL(url);
    assert.equal(endpoint.hostname,"api.telegram.org");
    const id=seen.length+1;
    seen.push({id,method:endpoint.pathname.split("/").at(-1),...JSON.parse(opts.body)});
    return Response.json({ok:true,result:{message_id:id}});
  });
  const actions={onApproved(e,id,who){assert.equal(e,env);assert.equal(who,2);assert.equal(review(id).status,"approved");approved++;}};
  function click(op,who,idOrPage,chat={id:who,type:"private"}) {
    return transferCallback(env,{data:"trx:"+op+":"+idOrPage,from:{id:who},message:{chat}},actions);
  }
  function msg(who,text,to=seen.at(-1),extra={}) {
    return transferMessage(env,{text,from:{id:who},chat:{id:who,type:"private"},
      ...(to?{reply_to_message:{message_id:to.id,text:to.text,from:{is_bot:true}}}:{}),...extra});
  }
  function order() {
    const id="transfer_"+crypto.randomUUID();
    sql.prepare("INSERT INTO sandbox_transfer_orders(id,telegram_id,product_id,product_name,quantity,total_toman,quote_json,idempotency_key,created_at,expires_at) VALUES(?,'1','DEMO','نمونه',1,100,'{}',?,?,?)").run(id,id,new Date().toISOString(),new Date(Date.now()+900000).toISOString());
    sql.prepare("INSERT INTO sandbox_transfer_reviews(order_id,user_id) VALUES(?,'1')").run(id);
    return id;
  }
  const review=id=>sql.prepare("SELECT * FROM sandbox_transfer_reviews WHERE order_id=?").get(id);
  const action = () => seen.at(-1).reply_markup.inline_keyboard[0][0].callback_data.split(":").at(-1);
  return {sql,env,seen,click,msg,order,review,action,approved:()=>approved};
}

test("isolated receipt: only exact private buyer prompt, expires, rejects forged, capture only one synthetic handle",async t=>{
  const f=fixture(t), id=f.order();
  await f.click("upload",1,id,{id:-1,type:"group"});
  assert.equal(f.seen.length,0);
  await f.click("upload",3,id);
  assert.match(f.seen.at(-1).text,/پیدا نشد/);
  await f.click("upload",1,id);
  const prompt=f.seen.at(-1);
  assert.equal(prompt.reply_markup.force_reply,true);
  assert.match(prompt.text,/رسید بانکی.*نفرست/);
  assert.equal(await f.msg(1,"TEST",null),false);
  await f.msg(3,"TEST",prompt);
  assert.equal(f.review(id).status,"awaiting");
  await f.msg(1,null,prompt,{document:{file_id:"danger",mime_type:"application/zip"}});
  assert.equal(f.review(id).status,"awaiting");
  await Promise.all([f.msg(1,"TEST",prompt),f.msg(1,"TEST",prompt)]);
  assert.equal(f.review(id).status,"received");
  assert.equal(f.review(id).file_kind,"fixture");
  assert.equal(f.review(id).file_id,null);
  const notices=f.seen.filter(m=>m.chat_id===2&&/صف بررسی اضافه شد/.test(m.text||""));
  assert.equal(notices.length,1);
  assert.equal(notices[0].reply_markup.inline_keyboard[0][0].callback_data,"trx:review:"+id);
  await f.msg(1,null,prompt,{photo:[{file_id:"late_image"}]});
  assert.equal(f.review(id).file_id,null);
  const late=f.order();
  await f.click("upload",1,late);
  const latePrompt=f.seen.at(-1);
  f.sql.prepare("UPDATE sandbox_transfer_orders SET expires_at='2001-01-01T00:00:00Z' WHERE id=?").run(late);
  await f.msg(1,"TEST",latePrompt);
  assert.equal(f.review(late).status,"received");
  assert.equal(f.review(late).exception_kind,"late_receipt");
  assert.equal(f.sql.prepare("SELECT status FROM sandbox_transfer_orders WHERE id=?").get(late).status,"needs_attention");
  await f.click("review",2,late);
  assert.ok(!f.seen.at(-1).reply_markup.inline_keyboard.flat().some(x=>x.callback_data==="trx:approve:"+late));
  f.env.APP_MODE="live";
  const count=f.seen.length;
  assert.equal(await f.click("queue",2,"0"),true);
  assert.equal(await f.msg(1,"TEST",latePrompt),false);
  assert.equal(f.seen.length,count);
});

test("review permission, explicit rejection reason, private buyer follow-up, and idempotent approval",async t=>{
  const f=fixture(t), id=f.order();
  await f.click("upload",1,id);
  await f.msg(1,null,f.seen.at(-1),{photo:[{file_id:"synthetic_receipt",file_size:200}]});
  assert.equal(f.review(id).file_id,"synthetic_receipt");
  assert.doesNotMatch(f.seen.filter(m=>m.chat_id===2).map(m=>m.text).join("\n"),/synthetic_receipt/);
  const count=f.seen.length;
  await f.click("queue",1,"0");
  await f.click("review",1,id);
  await f.click("file",3,id);
  await f.click("file",2,id,{id:1,type:"private"});
  assert.equal(f.seen.length,count);
  await f.click("queue",2,"0");
  assert.ok(f.seen.at(-1).reply_markup.inline_keyboard.flat().some(x=>x.callback_data==="trx:review:"+id));
  await f.click("file",2,id);
  assert.equal(f.seen.at(-1).photo,"synthetic_receipt");
  assert.equal(f.seen.at(-1).chat_id,2);
  assert.equal(f.seen.at(-1).protect_content,true);
  await f.click("reject",2,id);
  const stale=f.action();
  await f.click("rr",2,id);
  const reasonPrompt=f.seen.at(-1);
  await f.click("ok",2,stale);
  assert.equal(f.review(id).status,"received");
  await f.msg(2,"تصویر آزمایشی ناخوانا بود",reasonPrompt);
  assert.equal(f.review(id).status,"received");
  const reject=f.action();
  await Promise.all([f.click("ok",2,reject),f.click("ok",2,reject)]);
  assert.equal(f.review(id).status,"rejected");
  const buyerNotices=f.seen.filter(m=>m.chat_id===1&&/نتیجهٔ بررسی رسید آزمایشی آماده است/.test(m.text||""));
  assert.equal(buyerNotices.length,1);
  assert.doesNotMatch(buyerNotices[0].text,/ناخوانا|synthetic_receipt/);
  assert.match(f.review(id).reason,/ناخوانا/);
  await f.click("status",1,id);
  assert.match(f.seen.at(-1).text,/ناخوانا/);
  assert.doesNotMatch(f.seen.at(-1).text,/synthetic_receipt/);
  await f.click("reply",1,id);
  const notePrompt=f.seen.at(-1);
  await f.msg(1,"نمونهٔ پاسخ مشتری",notePrompt);
  await f.msg(1,"بازپخش",notePrompt);
  assert.match(f.review(id).user_reply,/پاسخ مشتری/);
  await f.click("review",2,id);
  assert.match(f.seen.at(-1).text,/پاسخ مشتری/);
  await f.click("upload",1,id);
  await f.msg(1,"TEST");
  assert.equal(f.review(id).status,"received");
  await f.click("approve",2,id);
  const match=f.seen.at(-1);
  assert.equal(match.reply_markup.force_reply,true);
  await f.msg(2,"BANK-461 | 100",match);
  assert.equal(f.review(id).status,"received");
  await f.msg(2,"demo-bank-001 | ۱۰۰",match);
  const confirm=f.action();
  await f.click("ok",3,confirm);
  assert.equal(f.review(id).status,"received");
  await Promise.all([f.click("ok",2,confirm),f.click("ok",2,confirm)]);
  assert.equal(f.review(id).status,"approved");
  assert.equal(f.review(id).synthetic_bank_ref,"DEMO-BANK-001");
  assert.equal(f.review(id).confirmed_toman,100);
  assert.equal(f.approved(),1);
  assert.equal(f.sql.prepare("SELECT status FROM sandbox_transfer_orders WHERE id=?").get(id).status,"awaiting_receipt");
  assert.ok(f.seen.every(m=>m.chat_id>0));
});

test("mismatched and duplicate references become manual exceptions, and retained proof is time-bounded",async t=>{
  const f=fixture(t);
  async function submit() {
    const id=f.order();
    await f.click("upload",1,id);
    await f.msg(1,"TEST");
    return id;
  }
  async function reconcile(id,input) {
    await f.click("approve",2,id);
    assert.equal(f.seen.at(-1).reply_markup.force_reply,true);
    await f.msg(2,input);
    await f.click("ok",2,f.action());
  }
  const good=await submit();
  await reconcile(good,"DEMO-TEST-01 | 100");
  assert.equal(f.approved(),1);
  const duplicate=await submit();
  await reconcile(duplicate,"demo-test-01 | 100");
  const mismatch=await submit();
  await reconcile(mismatch,"DEMO-TEST-02 | 99");
  assert.equal(f.review(duplicate).exception_kind,"duplicate_ref");
  assert.equal(f.review(mismatch).exception_kind,"amount_mismatch");
  assert.equal(f.review(duplicate).synthetic_bank_ref,null);
  assert.equal(f.review(mismatch).confirmed_toman,99);
  assert.equal(f.approved(),1);
  for (const id of [duplicate,mismatch]) {
    assert.equal(f.sql.prepare("SELECT status FROM sandbox_transfer_orders WHERE id=?").get(id).status,"needs_attention");
    await f.click("review",2,id);
    const items=f.seen.at(-1).reply_markup.inline_keyboard.flat();
    assert.ok(items.some(x=>x.callback_data==="trx:reject:"+id));
    assert.ok(!items.some(x=>x.callback_data==="trx:approve:"+id));
    await f.click("status",1,id);
    assert.match(f.seen.at(-1).text,/بررسی دستی/);
    assert.doesNotMatch(f.seen.at(-1).text,/DEMO-TEST/);
  }
  const aged=f.order();
  await f.click("upload",1,aged);
  await f.msg(1,null,f.seen.at(-1),{photo:[{file_id:"dummy"}]});
  f.sql.prepare("UPDATE sandbox_transfer_reviews SET submitted_at='2001-01-01T00:00:00.001Z' WHERE order_id=?").run(aged);
  await f.click("review",2,aged);
  assert.ok(!f.seen.at(-1).reply_markup.inline_keyboard.flat().some(x=>x.callback_data==="trx:file:"+aged||x.callback_data==="trx:approve:"+aged));
  await f.click("file",2,aged);
  assert.equal(f.seen.at(-1).method,"sendMessage");
  assert.match(f.seen.at(-1).text,/مهلت نگهداری/);
});
