import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { handleUpdate } from "../src/bot/handlers.js";

function testDB(t) {
  const sql = new DatabaseSync(":memory:");
  for (const migration of ["0001_init.sql", "0002_catalog_management.sql"]) {
    sql.exec(readFileSync(new URL("../migrations/" + migration, import.meta.url), "utf8"));
  }
  t.after(() => sql.close());
  return {
    prepare(query) {
      const stmt = sql.prepare(query);
      function bind(...args) {
        const values = Object.fromEntries(args.map((arg, i) => [String(i + 1), arg]));
        return {
          run: async () => ({ meta: stmt.run(values) }),
          first: async () => stmt.get(values) ?? null,
          all: async () => ({ results: stmt.all(values) })
        };
      }
      return { bind, ...bind() };
    }
  };
}

test("welcome sends the original logo and falls back to the same branded menu if assets are missing", async t => {
  const logo = readFileSync(new URL("../public/nexora-logo.png", import.meta.url));
  const env = {
    DB: testDB(t), APP_MODE: "sandbox", TELEGRAM_BOT_TOKEN: "mock",
    ASSETS: { fetch: async req => {
      assert.equal(new URL(req.url).pathname, "/nexora-logo.png");
      return new Response(logo, { headers: { "Content-Type": "image/png" } });
    } }
  };
  const sent = [];
  t.mock.method(globalThis, "fetch", async (url, opts) => {
    const n = new URL(url);
    assert.equal(n.hostname, "api.telegram.org");
    if (n.pathname.endsWith("/sendPhoto")) {
      const form = opts.body;
      const file = form.get("photo");
      assert.deepEqual(Buffer.from(await file.arrayBuffer()), logo);
      assert.match(form.get("caption"), /NEXORA.+نکسورا/);
      sent.push(JSON.parse(form.get("reply_markup")));
    } else {
      assert.match(n.pathname, /\/sendMessage$/);
      const body = JSON.parse(opts.body);
      assert.match(body.text, /نسخهٔ آزمایشی/);
      sent.push(body.reply_markup);
    }
    return Response.json({ ok: true, result: { message_id: sent.length } });
  });
  const start = { message: { from: { id: 1 }, chat: { id: 1, type: "private" }, text: "/start" } };
  await handleUpdate(env, start);
  env.ASSETS = { fetch: async () => new Response(null, { status: 404 }) };
  await handleUpdate(env, start);
  assert.equal(sent.length, 2);
  assert.deepEqual(sent[0], sent[1]);
  assert.equal(sent[0].keyboard[0][0].style, "danger");
});

test("catalog uses eight products per page and keeps out-of-stock products visible", async t => {
  const DB = testDB(t);
  for (let i = 0; i < 13; i++) {
    await DB.prepare(`INSERT INTO products(service_id, name, source, environment, visible, sort_order, manual_stock)
      VALUES (?1, ?2, 'manual', 'sandbox', 1, ?3, 0)`)
      .bind(`manual${i}`, `نمونهٔ دستی ${i} ${"م".repeat(155)}`, i + 1).run();
  }
  const sent = [];
  t.mock.method(globalThis, "fetch", async (url, opts) => {
    if (url.endsWith("/sendMessage")) sent.push(JSON.parse(opts.body));
    return Response.json({ ok: true, result: {} });
  });
  const env = { DB, APP_MODE: "sandbox", TELEGRAM_BOT_TOKEN: "mock" };
  const from = { id: 1 }; const chat = { id: 1, type: "private" };
  await handleUpdate(env, { message: { from, chat, text: "🛒 خرید محصول" } });
  const [first] = sent;
  assert.match(first.text, /صفحهٔ ۱ از ۲/);
  assert.match(first.text, /موجود نیست/);
  assert.ok(first.text.length < 4096);
  assert.equal(first.reply_markup.inline_keyboard.length, 9);
  await handleUpdate(env, { callback_query: { from, message: { chat }, id: "c", data: "catalog:1" } });
  const page2 = sent.at(-1);
  assert.match(page2.text, /صفحهٔ ۲ از ۲/);
  assert.deepEqual(page2.reply_markup.inline_keyboard.at(-1).map(b => b.callback_data), ["catalog:0"]);
});
