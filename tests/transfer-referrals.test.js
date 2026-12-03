import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { recordTransferReferral, completeTransferReferral, showTransferReferrals } from "../src/bot/transfer-referrals.js";

test("transfer referral preserves first attribution and sends a private milestone once", async t => {
  const sql = new DatabaseSync(":memory:");
  t.after(() => sql.close());
  for (const migration of ["0001_init.sql","0007_sandbox_manual_transfer.sql","0010_sandbox_transfer_referrals.sql"]) {
    sql.exec(readFileSync(new URL("../migrations/"+migration, import.meta.url), "utf8"));
  }
  // Wallet dependency is limited to the validated debit/refund representation.
  sql.exec("CREATE TABLE sandbox_toman_wallet_entries (order_id TEXT,telegram_id TEXT,kind TEXT,amount_toman INTEGER);");
  const DB = {
    prepare(query) { return { bind(...args) {
      const stmt = sql.prepare(query);
      const values = Object.fromEntries(args.map((val, i) => [String(i+1),val]));
      return {
        run: async () => ({meta:stmt.run(values)}),
        first: async () => stmt.get(values) ?? null,
        all: async () => ({results:stmt.all(values)})
      };
    } }; },
    async batch(statements) {
      sql.exec("BEGIN");
      try {
        const results = [];
        for (const statement of statements) results.push(await statement.run());
        sql.exec("COMMIT");
        return results;
      } catch (e) { sql.exec("ROLLBACK"); throw e; }
    }
  };
  const env = { DB, APP_MODE:"sandbox", SANDBOX_FULL_PACKAGE:"YES", SANDBOX_TRANSFER_CHECKOUT:"YES", TELEGRAM_BOT_TOKEN:"mock" };
  const sent = [];
  t.mock.method(globalThis,"fetch",async (url, opts) => {
    const method = new URL(url).pathname.split("/").at(-1);
    if (method === "getMe") return Response.json({ok:true,result:{username:"NexoraTestBot"}});
    assert.equal(method,"sendMessage");
    sent.push(JSON.parse(opts.body));
    return Response.json({ok:true,result:{}});
  });
  const register = (...ids) => ids.forEach(id => sql.prepare("INSERT INTO users(telegram_id) VALUES(?)").run(String(id)));
  const refer = (id, inviter, chatId=id) => recordTransferReferral(env,{chatId,userId:id,referrerId:inviter});
  register(1,3,7);
  assert.equal(await refer(2,1,-1),false);
  assert.equal(await refer(2,8),false);
  assert.equal(await refer(2,2),false);
  assert.equal(await refer(7,1),false);
  assert.equal(await refer(2,1),true);
  assert.equal(await refer(2,3),false);
  assert.equal(await refer(4,1),true);
  register(2,4);
  const at="2026-12-03T11:00:00.000Z";
  const addOrder=(user, method, state, delivered, product="demo") => {
    const id="transfer_"+crypto.randomUUID();
    sql.prepare(`INSERT INTO sandbox_transfer_orders(id,telegram_id,product_id,product_name,quantity,total_toman,quote_json,idempotency_key,status,created_at,expires_at,delivered_at)
      VALUES (?, ?, ?, 'نمونه', 1, 12000, ?, ?, ?, ?, ?, ?)`).run(id,String(user),product,
      JSON.stringify(method==="wallet"?{walletState:"fulfilled",paymentMethod:"sandbox_toman_wallet"}:{}),id,state,at,at,delivered);
    return id;
  };
  const review = (id,user,status) => sql.prepare("INSERT INTO sandbox_transfer_reviews(order_id,user_id,status) VALUES(?,?,?)").run(id,String(user),status);
  const addEntry = (id,user,kind,amount) => sql.prepare("INSERT INTO sandbox_toman_wallet_entries VALUES(?,?,?,?)").run(id,String(user),kind,amount);
  const order1=addOrder(2,"bank","awaiting_receipt",null);
  review(order1,2,"approved");
  assert.equal(await completeTransferReferral(env,order1),false);
  sql.prepare("UPDATE sandbox_transfer_orders SET status='fulfilled_mock',delivered_at=? WHERE id=?").run(at,order1);
  assert.equal(await completeTransferReferral(env,order1),true);
  assert.equal(await completeTransferReferral(env,order1),false);
  assert.equal(sql.prepare("SELECT COUNT(*) n FROM wallet_ledger").get().n,0);
  assert.deepEqual(sent.map(x=>[x.chat_id,x.protect_content]),[[2,true],[1,true]]);
  assert.ok(sent.every(x => !x.text.includes(order1)));

  env.SANDBOX_REFERRAL_REWARD_MINOR="15";
  assert.equal(await completeTransferReferral(env,order1),false,"a previously unrewarded milestone isn't retroactively credited");
  const topup=addOrder(4,"bank","fulfilled_mock",at,"NXW_TOPUP");
  review(topup,4,"approved");
  assert.equal(await completeTransferReferral(env,topup),false);
  const rejected=addOrder(4,"bank","fulfilled_mock",at);
  review(rejected,4,"rejected");
  assert.equal(await completeTransferReferral(env,rejected),false);
  const refunded=addOrder(4,"wallet","fulfilled_mock",at);
  addEntry(refunded,4,"checkout_debit",12000);
  addEntry(refunded,4,"checkout_refund",12000);
  assert.equal(await completeTransferReferral(env,refunded),false);
  const wallet=addOrder(4,"wallet","fulfilled_mock","2026-12-03T11:30:00Z");
  assert.equal(await completeTransferReferral(env,wallet),false);
  addEntry(wallet,1,"checkout_debit",12000);
  addEntry(wallet,4,"checkout_debit",11000);
  assert.equal(await completeTransferReferral(env,wallet),false);
  addEntry(wallet,4,"checkout_debit",12000);
  assert.equal(await completeTransferReferral(env,wallet),true);
  const later=addOrder(4,"bank","fulfilled_mock","2026-12-03T11:31:00Z");
  review(later,4,"approved");
  assert.equal(await completeTransferReferral(env,later),false);
  const credit=sql.prepare("SELECT telegram_id,currency,amount_minor FROM wallet_ledger").get();
  assert.deepEqual(Object.values(credit),["1","TESTC",15]);
  assert.equal(sent.length,4);

  await showTransferReferrals(env,1,1);
  assert.match(sent.at(-1).text,/t\.me\/NexoraTestBot\?start=ref_1/);
  assert.match(sent.at(-1).text,/تحویل واجد شرایط: ۱۵ اعتبار تستی/);
  assert.match(sent.at(-1).text,/تکمیل‌شده: ۲/);
  assert.match(sent.at(-1).text,/دارای اعتبار: ۱/);
  assert.equal(sent.at(-1).protect_content,true);
  assert.equal(await showTransferReferrals(env,-100,1),false);
  env.APP_MODE="live";
  assert.equal(await refer(5,1),false);
  assert.equal(await completeTransferReferral(env,later),false);
  assert.equal(sent.length,5);
});
