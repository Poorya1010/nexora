import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { createSandboxCoupon, selectSandboxCoupon, quoteSandboxCoupon, isSandboxCouponConflict, handlePhase7CouponCallback, handlePhase7CouponMessage } from "../src/bot/phase7-coupons.js";
import { createSandboxStarsOrder } from "../src/bot/package-payments.js";

function fixture(t) {
  const sql = new DatabaseSync(":memory:");
  t.after(() => sql.close());
  for(const name of ["0001_init.sql","0002_catalog_management.sql","0003_sandbox_package.sql","0004_coupons_sandbox.sql"]){
    sql.exec(readFileSync(new URL("../migrations/"+name,import.meta.url),"utf8"));
  }
  sql.exec("INSERT INTO users(telegram_id) VALUES ('1'),('2'),('3')");
  const env={APP_MODE:"sandbox",SANDBOX_FULL_PACKAGE:"YES",ADMIN_TELEGRAM_ID:"3",TELEGRAM_BOT_TOKEN:"mock",DB:{prepare(q){
    const stmt=sql.prepare(q);
    const bind=(...args)=>{
      const p=Object.fromEntries(args.map((a,i)=>[String(i+1),a]));
      return {first:()=>stmt.get(p)??null,all:()=>({results:stmt.all(p)}),run:()=>({meta:stmt.run(p)})};
    };
    return {bind,...bind()};
  }}};
  const item={service_id:"DEMO",name:"نمونه",available_stock:10,stock_fresh:true};
  const create=(extra={})=>createSandboxCoupon(env,{adminId:3,productId:item.service_id,discountStars:8,minutes:60,...extra});
  const select=(userId,code)=>selectSandboxCoupon(env,{userId,code});
  const quote=(userId,productId=item.service_id,stars=20)=>quoteSandboxCoupon(env,{userId,productId,stars});
  const invoice=(userId,key,offer,override={})=>createSandboxStarsOrder(env,{
    userId,product:item,checkoutKey:key,stars:offer.stars,snapshot:{coupon:offer.coupon},...override
  });
  const messages=[];
  t.mock.method(globalThis,"fetch",async(u,o)=>{
    const uri=new URL(u);
    assert.equal(uri.hostname,"api.telegram.org");
    const method=uri.pathname.split("/").at(-1);
    assert.ok(["answerCallbackQuery","sendMessage"].includes(method),method);
    if(method==="sendMessage")messages.push(JSON.parse(o.body));
    return Response.json({ok:true,result:true});
  });
  const callback=(data,who=3,id=who,type="private")=>handlePhase7CouponCallback(env,{id:"mock",data,from:{id:who},message:{chat:{id,type}}});
  const message=(text,who=3,id=who,type="private")=>handlePhase7CouponMessage(env,{text,from:{id:who},chat:{id,type}});
  return {sql,env,item,create,select,quote,invoice,callback,message,messages};
}

test("global code is atomically reserved once; replay preserves the same invoice and amount",async t=>{
  const {create,select,quote,invoice,sql}=fixture(t);
  const c=await create();
  assert.ok(c?.code);
  await Promise.all([select(1,c.code),select(2,c.code)]);
  const [a,b]=await Promise.all([quote(1),quote(2)]);
  assert.equal(a.stars,12);
  assert.deepEqual(a.coupon,{code:c.code,baseStars:20,discountStars:8});
  const results=await Promise.allSettled([invoice(1,"attempt1",a),invoice(2,"attempt2",b)]);
  assert.equal(results.filter(r=>r.status==="fulfilled").length,1);
  assert.ok(isSandboxCouponConflict(results.find(r=>r.status==="rejected").reason));
  assert.equal(sql.prepare("SELECT COUNT(*) n FROM orders").get().n,1);
  const i=results.findIndex(r=>r.status==="fulfilled"), order=results[i].value, buyer=i+1;
  assert.equal(order.sale_price_minor,12);
  assert.equal(sql.prepare("SELECT reserved_order_id FROM sandbox_coupons WHERE code=?").get(c.code).reserved_order_id,order.id);
  const replay=await invoice(buyer,"attempt"+buyer,i===0?a:b);
  assert.equal(replay.id,order.id);
  sql.prepare("UPDATE orders SET status='delivered' WHERE id=?").run(order.id);
  assert.equal((await quote(buyer)).coupon,null,"redemption clears only its matching buyer selection");
  assert.ok((await quote(buyer===1?2:1)).reason);
  sql.prepare("UPDATE orders SET status='sandbox_stars_refunded' WHERE id=?").run(order.id);
  assert.equal(await select(buyer,c.code),null,"a redeemed code stays used after refund");
});

test("target, product, amount, expiry, and current reservation all enforced by storage",async t=>{
  const {create,select,quote,invoice,sql}=fixture(t);
  assert.equal(await create({adminId:2}),null);
  assert.equal(await create({targetUserId:999}),null);
  const c=await create({targetUserId:2});
  assert.equal(await select(1,c.code),null);
  assert.ok(await select(2,c.code.toLowerCase()));
  assert.ok((await quote(2,"WRONG")).reason);
  assert.ok((await quote(2,"DEMO",8)).reason);
  const x=await quote(2);
  await assert.rejects(()=>invoice(2,"raced",x,{stars:11}),isSandboxCouponConflict);
  const old=await invoice(2,"old",x);
  assert.ok((await quote(2)).reason);
  // Expire the original hold without letting its pending state be rewritten.
  sql.prepare("UPDATE orders SET created_at='2000-01-01T00:00:00.000Z' WHERE id=?").run(old.id);
  const newer=await invoice(2,"new",await quote(2));
  assert.throws(()=>sql.prepare("UPDATE orders SET status='sandbox_stars_stockout_credited' WHERE id=?").run(old.id),isSandboxCouponConflict);
  sql.prepare("UPDATE orders SET status='sandbox_stars_failed' WHERE id=?").run(newer.id);
  const third=await invoice(2,"newest",await quote(2));
  sql.prepare("UPDATE orders SET status='sandbox_stars_stockout_credited' WHERE id=?").run(third.id);
  assert.equal(await select(2,c.code),null,"paid then credited is a consumed coupon");
  const expired=await create({targetUserId:2});
  sql.prepare("UPDATE sandbox_coupons SET expires_at='2000-01-01T00:00:00.000Z' WHERE code=?").run(expired.code);
  assert.equal(await select(2,expired.code),null);
});

test("only explicit owner action sends a targeted test code, once, in the intended private chat",async t=>{
  const {env,sql,callback,message,messages}=fixture(t);
  await message("/couponcreate user ۲ DEMO ۸ ۶۰",2);
  await message("/couponcreate user ۲ DEMO ۸ ۶۰",3,-900,"supergroup");
  assert.equal(sql.prepare("SELECT COUNT(*) n FROM sandbox_coupons").get().n,0);
  await message("/couponcreate user ۲ DEMO ۸ ۶۰");
  const code=sql.prepare("SELECT code FROM sandbox_coupons").get().code;
  assert.deepEqual(messages.map(x=>String(x.chat_id)),["3"]);
  await callback("cp:send:"+code,2);
  await callback("cp:send:"+code,3,-900,"supergroup");
  assert.equal(messages.length,1);
  await Promise.all([callback("cp:send:"+code),callback("cp:send:"+code)]);
  assert.equal(messages.filter(x=>String(x.chat_id)==="2").length,1);
  assert.equal(sql.prepare("SELECT outbound_status FROM sandbox_coupons").get().outbound_status,"sent");
  const before=messages.length;
  env.APP_MODE="live";
  await message("/couponcreate global DEMO 8 60");
  await callback("cp:send:"+code);
  assert.equal(messages.length,before);
});

test("guided picker creates a usable code; buyer pastes it or uses the dedicated button",async t=>{
  const {sql,env,item,quote,invoice,messages}=fixture(t);
  const deps={listCouponProducts:async()=>[item,{...item,service_id:"EMPTY",available_stock:0}],canCouponProduct:async id=>id===item.service_id?20:false};
  const cb=(data,id=3)=>handlePhase7CouponCallback(env,{id:"t",data,from:{id},message:{chat:{id,type:"private"}}},deps);
  const msg=(text,id=3,prompt)=>handlePhase7CouponMessage(env,{text,from:{id},chat:{id,type:"private"},...(prompt?{reply_to_message:{from:{is_bot:true},text:prompt}}:{})},deps);
  const count=()=>sql.prepare("SELECT COUNT(*) AS n FROM sandbox_coupons").get().n;
  await cb("cp:new:global");
  const chooser=messages.at(-1);
  assert.match(chooser.text,/محصول/);
  assert.equal(chooser.reply_markup.inline_keyboard[0][0].callback_data,"cp:g:DEMO");
  assert.ok(!JSON.stringify(chooser.reply_markup).includes("EMPTY"));
  await cb("cp:g:DEMO");
  const prompt=messages.at(-1).text;
  assert.match(prompt,/۵ ۶۰/);
  await msg("۲۰ ۶۰",3,prompt);
  assert.match(messages.at(-1).text,/حداقل ۱ Star/);
  assert.equal(count(),0);
  await msg("۸ ۶۰",2,prompt);
  assert.equal(count(),0);
  await msg("۸ | ۶۰",3,prompt);
  const first=sql.prepare("SELECT code FROM sandbox_coupons").get().code;
  assert.ok(messages.at(-1).reply_markup.inline_keyboard.flat().some(b=>b.copy_text?.text===first));
  assert.equal(await msg(first.toLowerCase().replace("-","‑"),1),true);
  assert.equal(messages.at(-1).reply_markup.inline_keyboard[0][0].callback_data,"buy:DEMO");
  const discounted=await quote(1);
  assert.equal(discounted.stars,12);
  assert.equal((await invoice(1,"guided-flow",discounted)).sale_price_minor,12);
  await cb("cp:new:user");
  await cb(messages.at(-1).reply_markup.inline_keyboard[0][0].callback_data);
  const privatePrompt=messages.at(-1).text;
  await msg("۵ ۶۰",3,privatePrompt);
  assert.equal(count(),1);
  await msg("۲ ۵ ۶۰",3,privatePrompt);
  const second=sql.prepare("SELECT code FROM sandbox_coupons WHERE target_telegram_id=?").get("2").code;
  await cb("cp:send:"+second);
  const notice=messages.find(x=>String(x.chat_id)==="2"&&x.text.includes(second));
  const apply=notice.reply_markup.inline_keyboard[0][0].callback_data;
  assert.equal(apply,"cp:apply:"+second);
  await cb(apply,1);
  assert.match(messages.at(-1).text,/در دسترس نیست/);
  await cb(apply,2);
  assert.equal((await quote(2)).stars,15);
  assert.equal(count(),2);
});
