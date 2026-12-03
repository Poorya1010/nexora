import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { handleSandboxWalletCommand, handleSandboxWalletCallback } from "../src/bot/phase7-wallet.js";

test("the test wallet reserves, returns and spends only synthetic funds exactly once", async t => {
  const sql = new DatabaseSync(":memory:");
  t.after(() => sql.close());
  for (const migration of ["0001_init.sql", "0005_wallet_sandbox.sql"]) {
    sql.exec(readFileSync(new URL("../migrations/" + migration, import.meta.url), "utf8"));
  }
  sql.exec("INSERT INTO users(telegram_id) VALUES ('1'),('2'),('3');");
  const DB = {
    prepare(query) { return { bind(...args) {
      const statement = sql.prepare(query);
      const values = Object.fromEntries(args.map((val, idx) => [String(idx + 1), val]));
      return {
        run: async () => ({ meta: statement.run(values) }),
        first: async () => statement.get(values) ?? null,
        all: async () => ({ results: statement.all(values) })
      };
    } }; },
    async batch(statements) {
      sql.exec("BEGIN");
      try {
        const results = [];
        for (const statement of statements) results.push(await statement.run());
        sql.exec("COMMIT");
        return results;
      } catch (error) { sql.exec("ROLLBACK"); throw error; }
    }
  };
  const env = { DB, APP_MODE:"sandbox", ADMIN_TELEGRAM_ID:"1", TELEGRAM_BOT_TOKEN:"mock" };
  const messages = [];
  t.mock.method(globalThis, "fetch", async (input, options) => {
    assert.equal(new URL(input).pathname.split("/").at(-1), "sendMessage");
    messages.push(JSON.parse(options.body));
    return Response.json({ ok: true, result: {} });
  });
  const cmd = (text, user, id, type = "private") => handleSandboxWalletCommand(env, {
    text, from: { id: user }, chat: { id: user, type }, message_id: id
  });
  const cb = (data, user, type = "private") => handleSandboxWalletCallback(env, {
    data, from: { id: user }, message: { chat: { id: user, type } }
  });
  const ledger = () => sql.prepare("SELECT telegram_id, entry_type, amount_minor FROM wallet_ledger ORDER BY rowid").all().map(row => Object.values(row));
  await cmd("/walletadjust 2 +20", 3, 10);
  await cmd("/walletadjust 2 +20", 1, 10, "group");
  assert.deepEqual(ledger(), []);
  await cmd("/walletadjust 2 +۲۰", 1, 10);
  await cmd("/walletadjust 2 +20", 1, 10);
  await cmd("/walletadjust 2 -3", 1, 11);
  await cmd("/walletadjust 2 -30", 1, 12);
  await cmd("/walletadjust 99 +10", 1, 13);
  assert.deepEqual(ledger(), [["2","credit",20],["2","debit",3]]);
  await cmd("/withdraw ۱۲", 2, 9);
  assert.equal(messages.at(-1).reply_markup.inline_keyboard[0][0].callback_data, "w:c:9:12");
  await cb("w:c:9:12", 2, "group");
  await cb("w:c:9:12", 2);
  await cb("w:c:9:16", 2);
  await cb("w:c:10:12", 2);
  assert.deepEqual(ledger().at(-1), ["2","debit",12]);
  assert.equal(ledger().length, 3);
  assert.equal(sql.prepare("SELECT COUNT(*) AS n FROM sandbox_withdrawals").get().n, 1);
  await cb("w:a:2:9", 2);
  assert.equal(sql.prepare("SELECT status FROM sandbox_withdrawals").get().status, "pending");
  await cmd("/withdrawals", 1, 14);
  assert.ok(messages.at(-1).reply_markup.inline_keyboard[0].some(button => button.callback_data === "w:r:2:9"));
  await cb("w:r:2:9", 1);
  await cb("w:r:2:9", 1);
  assert.deepEqual(ledger().at(-1), ["2","credit",12]);
  await cb("w:c:11:6", 2);
  await cb("w:a:2:11", 1);
  await cb("w:r:2:11", 1);
  assert.equal(ledger().length, 5);
  assert.match(sql.prepare("SELECT payout_reference FROM sandbox_withdrawals WHERE status='approved'").get().payout_reference, /^TEST-PAYOUT-/);
  await cb("w:list", 3);
  assert.doesNotMatch(messages.at(-1).text, /TEST-PAYOUT-/);
  await cb("w:list", 2);
  assert.match(messages.at(-1).text, /TEST-PAYOUT-/);
  assert.equal(sql.prepare("SELECT COUNT(*) AS n FROM admin_audit_logs").get().n, 4);
  env.APP_MODE = "live";
  await cmd("/walletadjust 2 +20", 1, 30);
  await cb("w:c:88:10", 2);
  assert.equal(ledger().length, 5);
});
