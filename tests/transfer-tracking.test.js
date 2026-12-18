import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readdirSync,readFileSync } from "node:fs";
import { handleBuyerTransferTracking } from "../src/bot/transfer-order-history.js";
import { parseTransferTrackingCommand } from "../src/core/transfer-tracking.js";

const migrations=new URL("../migrations/",import.meta.url);
const latest="0011_sandbox_transfer_tracking.sql";
function fixture(t,applyTracking=true){
  const sql=new DatabaseSync(":memory:"); t.after(()=>sql.close());
  const apply=file=>sql.exec(readFileSync(new URL(file,migrations),"utf8"));
  for(const file of readdirSync(migrations).filter(f=>f.endsWith(".sql")).sort())
    if(file!==latest||applyTracking)apply(file);
  sql.exec("INSERT INTO users(telegram_id) VALUES('11'),('22')");
  const insert=(id,owner="11",kind="sample",key=id,created="2026-01-01")=>
    sql.prepare(`INSERT INTO sandbox_transfer_orders(id,telegram_id,product_id,product_name,
      quantity,total_toman,quote_json,idempotency_key,created_at,expires_at)
      VALUES(?,?,?,?,1,123,'{}',?,?,'2027-01-01') ON CONFLICT(idempotency_key) DO NOTHING`)
      .run(id,owner,kind,"NEVER SHOW TO OTHER BUYERS",key,created);
  const numbers=()=>sql.prepare("SELECT number,order_id FROM sandbox_transfer_tracking ORDER BY number").all()
    .map(r=>[r.number,r.order_id]);
  return {sql,apply,insert,numbers};
}

test("first purchase is 1, wallet topups and duplicate requests do not consume order numbers", t=>{
  const {insert,numbers,sql}=fixture(t);
  insert("topup","11","NXW_TOPUP");
  assert.deepEqual(numbers(),[]);
  insert("a");
  insert("a-retry","11","sample","a");
  insert("b","22");
  assert.deepEqual(numbers(),[[1,"a"],[2,"b"]]);
  sql.exec("DELETE FROM sandbox_transfer_orders WHERE id='b'");
  insert("c","22");
  assert.deepEqual(numbers(),[[1,"a"],[3,"c"]]);
});

test("migration assigns old purchases chronological numbers without changing internal identifiers",t=>{
  const {sql,apply,insert,numbers}=fixture(t,false);
  insert("late","11","sample","late","2026-01-02");
  insert("early");
  insert("topup","11","NXW_TOPUP");
  apply(latest);
  insert("new-purchase");
  assert.deepEqual(numbers(),[[1,"early"],[2,"late"],[3,"new-purchase"]]);
  assert.equal(sql.prepare("SELECT COUNT(*) n FROM sandbox_transfer_orders").get().n,4);
});

test("guessable display number resolves only inside the requesting buyer's private chat",async t=>{
  const {sql,insert}=fixture(t);
  const secretOrder="transfer_aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
  insert(secretOrder);
  const DB={prepare(query){return {bind(...args){const p=Object.fromEntries(args.map((a,i)=>[String(i+1),a]));
    return {first:async()=>sql.prepare(query).get(p)??null};}};}};
  const env={APP_MODE:"sandbox",SANDBOX_FULL_PACKAGE:"YES",SANDBOX_TRANSFER_CHECKOUT:"YES",DB,TELEGRAM_BOT_TOKEN:"fixture"};
  const seen=[];
  t.mock.method(globalThis,"fetch",async (u,o)=>{
    assert.equal(new URL(u).hostname,"api.telegram.org");
    seen.push(JSON.parse(o.body));
    return Response.json({ok:true,result:{message_id:seen.length}});
  });
  const msg=(from,chat,type="private",text="پیگیری ۱")=>({text,chat:{id:chat,type},from:{id:from}});
  assert.equal(await handleBuyerTransferTracking(env,msg(22,22)),true);
  assert.match(seen.at(-1).text,/پیدا نشد/);
  assert.doesNotMatch(JSON.stringify(seen.at(-1)),/NEVER SHOW|transfer_/);
  assert.equal(await handleBuyerTransferTracking(env,msg(11,-1,"supergroup")),true);
  assert.equal(seen.length,1);
  assert.equal(await handleBuyerTransferTracking(env,msg(11,11,"private","/track ١")),true);
  assert.match(seen.at(-1).text,/کد پیگیری: 1/);
  assert.doesNotMatch(seen.at(-1).text,/transfer_/);
  assert.match(JSON.stringify(seen.at(-1).reply_markup),new RegExp(secretOrder));
  assert.equal(await handleBuyerTransferTracking({...env,APP_MODE:"live"},msg(11,11)),false);
  assert.equal(seen.length,2);
  assert.equal(parseTransferTrackingCommand("پیگیری ۰"),null);
  assert.equal(parseTransferTrackingCommand("پیگیری 1 2"),null);
});
