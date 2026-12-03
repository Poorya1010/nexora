import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync, readdirSync } from "node:fs";
import { handleAdminDossierCallback } from "../src/bot/admin-dossier.js";
import { transferCallback } from "../src/bot/transfer-review.js";

function fixture(t) {
  const sql = new DatabaseSync(":memory:");
  t.after(() => sql.close());
  const migrations = new URL("../migrations/", import.meta.url);
  for (const name of readdirSync(migrations).sort().filter(file => /^\d.*\.sql$/.test(file)))
    sql.exec(readFileSync(new URL(name, migrations), "utf8"));
  for (const id of ["1","2","3"]) sql.prepare("INSERT INTO users(telegram_id) VALUES (?)").run(id);
  const queries = [];
  const DB = { prepare(query) {
    queries.push(query);
    const statement = sql.prepare(query);
    return { bind(...args) {
      const bound = Object.fromEntries(args.map((a, i) => [String(i + 1), a]));
      return {
        first: async () => statement.get(bound) ?? null,
        all: async () => ({ results: statement.all(bound) })
      };
    } };
  } };
  const env = {
    DB, APP_MODE: "sandbox", SANDBOX_FULL_PACKAGE: "YES", SANDBOX_TRANSFER_CHECKOUT: "YES",
    ADMIN_TELEGRAM_ID: "2", TELEGRAM_BOT_TOKEN: "mock"
  };
  const messages = [];
  t.mock.method(globalThis, "fetch", async (url, opts) => {
    const target = new URL(url);
    assert.equal(target.hostname, "api.telegram.org");
    assert.ok(target.pathname.endsWith("/sendMessage"));
    messages.push(JSON.parse(opts.body));
    return Response.json({ ok: true, result: { message_id: messages.length } });
  });
  const click = (data, who = 2, chat = {type:"private",id:who}, route = handleAdminDossierCallback) =>
    route(env, { data, from: { id: who }, message: { chat } });
  const last = () => messages.at(-1);
  function order(user, created, { reviewed = user, product = "نمونه", status = "fulfilled_mock" } = {}) {
    const id = "transfer_" + crypto.randomUUID();
    sql.prepare(`INSERT INTO sandbox_transfer_orders
      (id,telegram_id,product_id,product_name,quantity,total_toman,quote_json,idempotency_key,status,created_at,expires_at)
      VALUES (?,?,'DEMO',?,1,100,'{}',?,?,?,'2027-01-01T00:00:00Z')`).run(id,user,product,id,status,created);
    if (reviewed) sql.prepare("INSERT INTO sandbox_transfer_reviews(order_id,user_id,status) VALUES (?,?,'approved')").run(id,reviewed);
    return id;
  }
  return { env, messages, queries, order, click, last };
}

test("owner dossier reports only this user's transfer count and opens the newest correctly owned protected review", async t => {
  const {order,click,last,messages} = fixture(t);
  const old = order("1","2026-11-30T00:00:00Z");
  const latest = order("1","2026-12-01T00:00:00Z",{product:"جدیدترین محصول همین کاربر"});
  const inconsistent = order("1","2026-12-02T00:00:00Z",{reviewed:"3",product:"wrong buyer receipt"});
  const other = order("3","2026-12-03T00:00:00Z",{product:"other buyer"});
  await click("dos:user:1");
  const dossier = last();
  assert.equal(dossier.chat_id,2);
  assert.equal(dossier.protect_content,true);
  assert.match(dossier.text,/فاکتور تومانی آزمایشی: ۳/);
  const review = dossier.reply_markup.inline_keyboard.flat().find(x=>x.callback_data.startsWith("trx:review:"));
  assert.equal(review.callback_data,"trx:review:"+latest);
  assert.ok(Buffer.byteLength(review.callback_data)<=64);
  assert.doesNotMatch(JSON.stringify(dossier),new RegExp([old,inconsistent,other].join("|")));
  await click(review.callback_data,2,{id:2,type:"private"},transferCallback);
  assert.match(last().text,/جدیدترین محصول همین کاربر/);
  assert.equal(last().protect_content,true);
  assert.ok(messages.every(m=>m.chat_id===2));
});

test("dossier never reads transfer state outside the enabled sandbox private owner route", async t => {
  const {env,click,queries,messages,last,order} = fixture(t);
  order("1","2026-12-03T00:00:00Z");
  await click("dos:user:1",1);
  await click("dos:user:1",2,{id:-1,type:"group"});
  await click("dos:user:1",2,{id:1,type:"private"});
  env.APP_MODE = "live";
  await click("dos:user:1");
  assert.equal(queries.length,0);
  assert.equal(messages.length,0);
  env.APP_MODE = "sandbox";
  env.SANDBOX_TRANSFER_CHECKOUT = "NO";
  await click("dos:user:1");
  assert.doesNotMatch(last().text,/فاکتور تومانی/);
  assert.ok(!queries.some(q=>q.includes("sandbox_transfer")));
  env.SANDBOX_TRANSFER_CHECKOUT = "YES";
  await click("dos:user:2");
  assert.match(last().text,/فاکتور تومانی آزمایشی: ۰/);
  assert.ok(last().reply_markup.inline_keyboard.flat().every(x=>!x.callback_data.startsWith("trx:")));
});
