import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { handleUpdate } from "../src/bot/handlers.js";
import { deflateSync } from "node:zlib";
import { visualCatalog, stockInfo, priceView } from "../src/bot/catalog-view.js";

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

test("catalog uses six products per page, prioritizes availability and keeps sold-out products visible", async t => {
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
  assert.match(first.text, /صفحهٔ ۱ از ۳/);
  assert.match(first.text, /موجود نیست/);
  assert.ok(first.text.length < 4096);
  assert.equal(first.reply_markup.inline_keyboard.length, 8);
  await handleUpdate(env, { callback_query: { from, message: { chat }, id: "c", data: "catalog:1" } });
  const page2 = sent.at(-1);
  assert.match(page2.text, /صفحهٔ ۲ از ۳/);
  assert.deepEqual(page2.reply_markup.inline_keyboard.at(-2).map(b => b.callback_data), ["catalog:0", "catalog:2"]);
  const items = first.reply_markup.inline_keyboard;
  assert.equal(items[0][0].style, "success");
  assert.match(items[0][0].text, /۱۲۵ تست/);
  assert.equal(items[1][0].style, "danger");
  assert.match(items[1][0].text, /موجود نیست/);
});

test("managed catalog never treats stale or unknown stock as available or exposes supplier cost", () => {
  assert.equal(stockInfo({ available_stock: 3, stock_fresh: false }).key, "pending");
  assert.equal(stockInfo({ available_stock: null }).key, "pending");
  assert.equal(stockInfo({ available_stock: 0 }).key, "unavailable");
  assert.equal(priceView({ prices: { cryptoPrice: 5 }, test_cost_minor: 100 }, "live", 2000), null);
  assert.equal(priceView({ manual_price_text: "900" }, "live", 2000), null);
  assert.match(priceView({ manual_price_text: "۹۰۰", manual_currency: "تومان" }, "live", 2000).label, /۹۰۰ تومان/);
});

test("old visual buttons open a shareable native photo with safe text fallback", async t => {
  const DB = testDB(t);
  const sent = [];
  let reject = false;
  t.mock.method(globalThis, "fetch", async (url, opts) => {
    const endpoint = new URL(url);
    assert.equal(endpoint.hostname, "api.telegram.org");
    const method = endpoint.pathname.split("/").at(-1);
    const payload = opts.body instanceof FormData ? Object.fromEntries(opts.body) : JSON.parse(opts.body);
    sent.push({ method, payload });
    return method === "sendPhoto" && reject
      ? Response.json({ ok: false, description: "photo unavailable" }, { status: 400 })
      : Response.json({ ok: true, result: {} });
  });
  const env = { DB, APP_MODE: "sandbox", TELEGRAM_BOT_TOKEN: "mock", ASSETS:{ fetch: async () => new Response(new Blob(["logo"],{type:"image/png"})) } };
  const button = (type,data="catalog:visual:0") => handleUpdate(env, { callback_query: { from: { id: 1 }, message: { chat: { id: 1, type } }, id: "c", data } });
  await button("private");
  const payload = sent.at(-1).payload;
  assert.equal(sent.at(-1).method, "sendPhoto");
  assert.match(payload.caption, /کاتالوگ قابل فوروارد/);
  assert.match(payload.caption, /موجود نیست/);
  assert.notEqual(payload.protect_content,"true");
  assert.ok(JSON.parse(payload.reply_markup).inline_keyboard.at(-1)[0].callback_data === "catalog:0");
  assert.ok(payload.caption.length <= 1024);
  const product = JSON.parse(payload.reply_markup).inline_keyboard.find(r=>r[0].callback_data.startsWith("product:"))[0];
  await button("private", product.callback_data);
  assert.equal(sent.at(-1).method, "sendMessage");
  assert.notEqual(sent.at(-1).payload.protect_content,true);
  reject = true;
  await button("private");
  assert.equal(sent.at(-1).method, "sendMessage");
  assert.notEqual(sent.at(-1).payload.protect_content,true);
  await button("supergroup");
  assert.equal(sent.at(-1).method, "sendMessage");
  assert.ok(!sent.at(-1).payload.reply_markup.inline_keyboard.flat().some(b => b.callback_data.startsWith("catalog:visual")));
  assert.ok(!sent.some(s=>s.method==="sendWidget"));
});

test("visual catalog safely escapes product data and fits the Telegram compression limit", () => {
  const items = Array.from({ length: 6 }, (_, index) => ({
    name: '<img src="https://invalid/"> ' + Array.from({ length: 90 }, (_, i) => String.fromCodePoint(0x10200 + i * (index + 1))).join(""),
    available_stock: 2,
    price: { label: '<a href="x">تومان</a>' }
  }));
  const html = visualCatalog(items, { page: 0, pageCount: 1, mode: "sandbox" });
  assert.doesNotMatch(html, /<img|<a href/);
  assert.match(html, /&lt;img/);
  assert.ok(Buffer.byteLength(html) <= 32768);
  assert.ok(deflateSync(html, { level: 9 }).length <= 4096);
});
