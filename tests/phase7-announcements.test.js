import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readdirSync, readFileSync } from "node:fs";
import { createSandboxDelivery } from "../src/core/sandbox.js";
import {
  handleSandboxAnnouncementAdmin, handleSandboxAnnouncementCommand,
  stageSandboxDeliveryAnnouncement, stageSandboxStockAnnouncement
} from "../src/bot/phase7-announcements.js";

function fixture(t) {
  const sql = new DatabaseSync(":memory:");
  t.after(() => sql.close());
  const migrations = new URL("../migrations/", import.meta.url);
  for (const file of readdirSync(migrations).sort().filter(file => /^\d.*\.sql$/.test(file))) {
    sql.exec(readFileSync(new URL(file, migrations), "utf8"));
  }
  const DB = {
    prepare(query) {
      const stmt = sql.prepare(query);
      function bind(...args) {
        const input = Object.fromEntries(args.map((a, i) => [String(i + 1), a]));
        return {
          first: async () => (args.length ? stmt.get(input) : stmt.get()) ?? null,
          all: async () => ({ results: args.length ? stmt.all(input) : stmt.all() }),
          run: async () => ({ meta: args.length ? stmt.run(input) : stmt.run() })
        };
      }
      return { bind, ...bind() };
    }
  };
  const env = {
    APP_MODE: "sandbox", SANDBOX_FULL_PACKAGE: "YES", ADMIN_TELEGRAM_ID: "123",
    SANDBOX_TELEGRAM_BOT_USERNAME: "NexoraTestBot", TELEGRAM_BOT_TOKEN: "mock", DB
  };
  const messages = [];
  let refuseBuyer = false;
  const buyer = 543216789;
  const group = "-1001234567890";
  t.mock.method(globalThis, "fetch", async (url, opts) => {
    const target = new URL(url);
    assert.equal(target.hostname, "api.telegram.org");
    assert.ok(target.pathname.endsWith("/sendMessage"));
    const request = JSON.parse(opts.body);
    assert.ok([123,buyer].includes(request.chat_id), "never sends to a group");
    messages.push(request);
    if (request.chat_id === buyer && refuseBuyer) throw new Error("transport uncertain");
    return Response.json({ ok: true, result: { message_id: messages.length } });
  });
  const click = (data, who = 123, id = who, type = "private") => handleSandboxAnnouncementAdmin(env,
    { data, from: { id: who }, message: { chat: { id, type } } });
  const say = (text, who = 123, id = who, type = "private") => handleSandboxAnnouncementCommand(env,
    { text, from: { id: who }, chat: { id, type } });
  const last = () => messages.at(-1);
  const links = () => last().reply_markup.inline_keyboard.flat();
  function order(suffix, { mode = "sandbox", status = "delivered", evidence, rawCodes, supplier = null } = {}) {
    const id = "stars_ef39ba00-7777-9999-8888-" + String(suffix).padStart(12, "0");
    const codes = rawCodes ?? createSandboxDelivery(id, 1);
    const at = "2026-12-03T08:13:59.000Z";
    sql.prepare("INSERT OR IGNORE INTO users(telegram_id) VALUES (?)").run(String(buyer));
    sql.prepare(`INSERT INTO orders(id,telegram_id,service_id,quantity,currency,idempotency_key,status,
      environment,delivered_products_json,price_snapshot_json,updated_at,supplier_order_id)
      VALUES (?,?,'DEMO_MUSIC_1M',1,'XTR',?,?,?,?,?,?,?)`).run(id, String(buyer), id, status, mode,
        JSON.stringify(codes), '{"product_name":"INTERNAL_OWNER_NOTES","sale":987654321}', at, supplier);
    if (evidence) sql.prepare("INSERT INTO app_settings(setting_key, setting_value) VALUES(?,?)").run(
      "sandbox.delivery.v1:" + id, JSON.stringify({ status: evidence, at, attempts: 1 }));
    return id;
  }
  return { env, sql, messages, buyer, group, click, say, last, links, order, rejectBuyer: () => { refuseBuyer = true; } };
}

test("group announcement is disabled by default, stages only for exact approved private group and requires tracked actual sandbox delivery", async t => {
  const {env, sql, say, click, order, group, last, links, messages, buyer} = fixture(t);
  const sent = order(1, { evidence: "sent" });
  const notSent = order(2, { evidence: "failed" });
  const live = order(3, { mode: "live", evidence: "sent" });
  const refunded = order(4, { status: "sandbox_stars_refunded", evidence: "sent" });
  const supplier = order(5, { supplier: "order-production", evidence: "sent" });
  const invalid = order(6, { rawCodes: ["INTERNAL_CODE"], evidence: "sent" });
  const doStage = id => stageSandboxDeliveryAnnouncement(env, { orderId: id });
  assert.equal(await doStage(sent), false);
  await say("/announcepreview " + notSent);
  assert.match(last().text, /پیدا نشد/);
  await say("/announcepreview " + sent);
  assert.match(last().text, /تحویل آزمایشی موفق/);
  assert.match(last().text, /حدود ساعت ۱۱ تهران/);
  assert.doesNotMatch(last().text, /543216789|987654321|08:13|NEXORA-TEST|INTERNAL_OWNER_NOTES/);
  assert.equal(links().find(button => button.url)?.url, "https://t.me/NexoraTestBot?start=p_DEMO_MUSIC_1M");
  assert.equal(links().find(button => button.url)?.style, "success");
  env.SANDBOX_ANNOUNCEMENT_GROUP_ID = group;
  await say("/announcedestination " + group);
  assert.match(last().text, /همچنان خاموش/);
  env.SANDBOX_ANNOUNCEMENT_GROUP_VERIFIED_PRIVATE = "YES";
  await say("/announcedestination -1000000000000");
  assert.match(last().text, /همچنان خاموش/);
  await say("/announcedestination " + group);
  const confirm = links()[0].callback_data;
  assert.equal(await doStage(sent), false, "owner must press confirmation");
  await click(confirm, 456);
  await click(confirm, 123, 123, "group");
  assert.equal(await doStage(sent), false);
  await click(confirm);
  assert.equal(await doStage(notSent), false);
  assert.equal(await doStage(live), false);
  assert.equal(await doStage(refunded), false);
  assert.equal(await doStage(supplier), false);
  assert.equal(await doStage(invalid), false);
  assert.equal(await doStage(sent), true);
  assert.equal(await doStage(sent), false);
  const [entry] = sql.prepare("SELECT * FROM sandbox_announcement_staging").all();
  assert.equal(entry.destination, group);
  assert.doesNotMatch(entry.preview_text, /543216789|987654321|NEXORA-TEST|INTERNAL_OWNER_NOTES/);
  await click("pkgadm:ann:list:0");
  assert.match(links()[0].text, /تحویل آزمایشی/);
  const stagedButton = links()[0].callback_data;
  await click(stagedButton);
  assert.match(last().text, /تحویل آزمایشی موفق/);
  assert.ok(messages.every(msg => msg.chat_id !== buyer));
  env.SANDBOX_ANNOUNCEMENT_GROUP_ID = "-1001111111111";
  assert.equal(await doStage(order(7, { evidence: "sent" })), false, "old approval cannot authorize new group");
  await click(stagedButton);
  assert.match(last().text, /خاموش/);
});

test("stock only stages true sandbox zero crossings, uses public product titles and strips identifying URLs or handles", async t => {
  const {env, sql, say, click, group, links} = fixture(t);
  env.SANDBOX_ANNOUNCEMENT_GROUP_ID = group;
  env.SANDBOX_ANNOUNCEMENT_GROUP_VERIFIED_PRIVATE = "YES";
  await say("/announcedestination " + group);
  await click(links()[0].callback_data);
  sql.prepare(`INSERT INTO products(service_id,name,environment,source,visible,manual_stock,updated_at)
    VALUES ('demo-stock','اشتراک نمونه @secret_user https://x.invalid ۵۴۳۲۱۶۷۸۹','sandbox','manual',1,5,?)`)
    .run("2026-12-03T08:13:59.000Z");
  const stage = (before,after,eventKey) => stageSandboxStockAnnouncement(env, { serviceId: "demo-stock", before, after, eventKey });
  assert.equal(await stage(4,5,"restock-demo"), false);
  assert.equal(await stage(0,6,"restock-demo"), false);
  assert.equal(await stage(0,5,"restock-demo"), true);
  assert.equal(await stage(0,5,"restock-demo"), false);
  sql.prepare("UPDATE products SET manual_stock=0 WHERE service_id='demo-stock'").run();
  assert.equal(await stage(5,0,"stock-demo"), true);
  const entries = sql.prepare("SELECT * FROM sandbox_announcement_staging ORDER BY kind").all();
  assert.deepEqual(entries.map(row => row.kind), ["restock", "stock"]);
  assert.ok(entries.every(row => /اشتراک نمونه/.test(row.preview_text)));
  assert.ok(entries.every(row => !/secret_user|x.invalid|۵۴۳۲۱۶۷۸۹/.test(row.preview_text)));
  assert.equal(entries[1].shop_url, null);
});

test("resend requires owner confirmation and sends original synthetic code once only to the same buyer", async t => {
  const {env, sql, say, click, order, links, messages, buyer} = fixture(t);
  const bad = order(8, { rawCodes: ["ignored live-looking code"] });
  await say("/deliveryresend " + bad);
  const valid = order(9);
  await say("/deliveryresend " + valid, buyer);
  assert.equal(sql.prepare("SELECT count(*) AS n FROM sandbox_delivery_resend").get().n, 0);
  await say("/deliveryresend " + valid);
  const confirm = links()[0].callback_data;
  assert.ok(Buffer.byteLength(confirm) <= 64);
  assert.equal(messages.filter(m => m.chat_id === buyer).length, 0);
  await click(confirm, 123, 456);
  await Promise.all([click(confirm),click(confirm)]);
  await click(confirm);
  await say("/deliveryresend " + valid);
  const buyerMessages = messages.filter(m => m.chat_id === buyer);
  assert.equal(buyerMessages.length, 1);
  assert.match(buyerMessages[0].text, /NEXORA-TEST-000009-1/);
  assert.equal(sql.prepare("SELECT status FROM sandbox_delivery_resend").get().status, "sent");
  assert.equal(sql.prepare("SELECT count(*) AS n FROM sandbox_announcement_staging").get().n, 0);
});

test("uncertain transport is not retried; expired or newly refunded orders never send", async t => {
  const { sql, say, click, order, links, messages, buyer, rejectBuyer } = fixture(t);
  const expired = order(14);
  await say("/deliveryresend " + expired);
  const stale = links()[0].callback_data;
  sql.prepare("UPDATE sandbox_delivery_resend SET expires_at=0 WHERE order_id=?").run(expired);
  await click(stale);
  assert.equal(messages.filter(m => m.chat_id === buyer).length, 0);
  const refunded = order(15);
  await say("/deliveryresend " + refunded);
  const beforeRefund = links()[0].callback_data;
  sql.prepare("UPDATE orders SET status='sandbox_stars_refunded' WHERE id=?").run(refunded);
  await click(beforeRefund);
  assert.equal(messages.filter(m => m.chat_id === buyer).length, 0);
  const uncertain = order(16);
  await say("/deliveryresend " + uncertain);
  const submit = links()[0].callback_data;
  rejectBuyer();
  await click(submit);
  await click(submit);
  assert.equal(messages.filter(m => m.chat_id === buyer).length, 1);
  assert.equal(sql.prepare("SELECT status FROM sandbox_delivery_resend WHERE order_id=?").get(uncertain).status, "uncertain");
});
