import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import worker from "../src/index.js";
import { previewDeliveryNotice } from "../src/bot/brand.js";

test("sandbox purchase uses the Telegram entry point, freezes price, and never contacts the supplier", async t => {
  const sql = new DatabaseSync(":memory:");
  t.after(() => sql.close());
  for (const name of ["0001_init.sql", "0002_catalog_management.sql"]) {
    sql.exec(readFileSync(new URL("../migrations/" + name, import.meta.url), "utf8"));
  }
  const DB = {
    prepare(query) {
      const statement = sql.prepare(query);
      function bind(...args) {
        const values = Object.fromEntries(args.map((arg, i) => [String(i + 1), arg]));
        return {
          run: async () => ({ meta: statement.run(values) }),
          first: async () => statement.get(values) ?? null,
          all: async () => ({ results: statement.all(values) })
        };
      }
      return { bind, ...bind() };
    }
  };
  const sent = [];
  let member = false;
  let membershipUnavailable = false;
  let membershipChecks = 0;
  const alertsChat = "-1001234";
  let enableTestAlerts = false;
  let mode = "sandbox";
  t.mock.method(globalThis, "fetch", async (url, opts) => {
    const endpoint = new URL(url);
    assert.equal(endpoint.hostname, "api.telegram.org");
    const method = endpoint.pathname.split("/").at(-1);
    if (method === "getChatMember") {
      membershipChecks++;
      return membershipUnavailable
        ? Response.json({ ok: false, description: "chat not found" }, { status: 400 })
        : Response.json({ ok: true, result: { status: member ? "member" : "left" } });
    }
    if (method === "answerCallbackQuery") return Response.json({ ok: true, result: true });
    assert.equal(method, "sendMessage");
    sent.push(JSON.parse(opts.body));
    return Response.json({ ok: true, result: { message_id: sent.length } });
  });

  let nextId = 0;
  async function send(update) {
    const result = await worker.fetch(new Request("https://unit-test.invalid/telegram/webhook", {
      method: "POST",
      headers: { "X-Telegram-Bot-Api-Secret-Token": "sandbox-secret" },
      body: JSON.stringify({ update_id: ++nextId, ...update })
    }), { DB, APP_MODE: mode, LIVE_MODE_APPROVED: "YES", ADMIN_TELEGRAM_ID: "2", SANDBOX_ALERTS_CHAT_ID: alertsChat, SANDBOX_ALERTS_ENABLED: enableTestAlerts ? "YES" : "NO", TELEGRAM_BOT_TOKEN: "mock", TELEGRAM_WEBHOOK_SECRET: "sandbox-secret" });
    assert.equal(result.status, 200);
    return sent.at(-1);
  }
  const chat = id => ({ id, type: "private" });
  const message = (text, id = 1, target = chat(id)) => send({ message: { from: { id }, chat: target, text } });
  const callback = (data, id = 1, target = chat(id)) =>
    send({ callback_query: { id: String(nextId), from: { id }, message: { chat: target }, data } });
  const orders = () => sql.prepare("SELECT * FROM orders ORDER BY rowid").all();

  assert.match((await message("/start")).text, /نسخهٔ آزمایشی/);
  const catalog = await message("🛒 خرید محصول");
  assert.match(catalog.text, /موجود نیست/);
  assert.equal(membershipChecks, 0, "browsing never checks channel membership");
  const group = { id: -1001, type: "supergroup" };
  assert.match((await callback("buy:DEMO_MUSIC_1M", 1, group)).text, /گفت‌وگوی خصوصی/);
  assert.equal(membershipChecks, 0);
  membershipUnavailable = true;
  const unavailable = await callback("buy:DEMO_MUSIC_1M");
  assert.match(unavailable.text, /سفارشی ثبت نشد/);
  assert.equal(unavailable.reply_markup.inline_keyboard.flat()[0].url, "https://t.me/EXORA6");
  const retry = unavailable.reply_markup.inline_keyboard.flat()[1].callback_data;
  assert.equal(retry, "membership:DEMO_MUSIC_1M");
  assert.equal(orders().length, 0);
  membershipUnavailable = false;
  assert.match((await callback(retry)).text, /عضو کانال/);
  assert.equal(orders().length, 0);
  member = true;
  await callback("buy:DEMO_VPN_1M");
  assert.equal(orders().length, 0);

  assert.match((await callback(retry)).text, /۱۲۵ واحد آزمایشی/);
  const first = orders()[0];
  assert.equal(JSON.parse(first.price_snapshot_json).margin_bps, 2000);
  assert.equal(first.cost_minor, 100);
  await message("/setmargin 50", 2);
  assert.match((await callback("buy:DEMO_MUSIC_1M")).text, /۲۰۰ واحد آزمایشی/);
  const [unchanged, second] = orders();
  assert.equal(unchanged.sale_price_minor, 125);
  assert.equal(second.sale_price_minor, 200);

  assert.match((await callback("testfail:" + first.id)).text, /پرداخت آزمایشی ناموفق/);
  assert.match((await callback("testpay:" + first.id)).text, /قبلاً ثبت/);
  assert.equal(orders()[0].status, "sandbox_payment_failed");
  assert.equal(orders()[0].delivered_products_json, null);
  const failedReceipt = await callback("receipt:" + first.id);
  assert.match(failedReceipt.text, /پرداخت آزمایشی ناموفق/);
  assert.doesNotMatch(failedReceipt.text, /کدهای آزمایشی/);
  const ordersMenu = await message("📦 سفارش‌های من");
  const orderButton = ordersMenu.reply_markup.inline_keyboard.flat().find(button => button.callback_data === "receipt:" + second.id);
  assert.ok(orderButton);
  const pendingReceipt = await callback(orderButton.callback_data);
  assert.match(pendingReceipt.text, /منتظر پرداخت آزمایشی/);
  assert.ok(pendingReceipt.reply_markup.inline_keyboard.flat().some(button => button.callback_data === "testpay:" + second.id));
  assert.match((await callback("testpay:" + second.id, 1, group)).text, /خصوصی/);
  assert.equal(orders()[1].status, "sandbox_awaiting_test_payment");
  const responses = await Promise.all([callback("testpay:" + second.id), callback("testpay:" + second.id)]);
  assert.equal(sent.filter(item => /کدهای آزمایشی/.test(item.text)).length, 1);
  assert.equal(orders()[1].status, "delivered");
  assert.match(JSON.parse(orders()[1].delivered_products_json)[0], /^NEXORA-TEST-/);
  assert.equal(responses.length, 2);
  assert.ok(!sent.some(item => item.chat_id === alertsChat));
  enableTestAlerts = true;
  await callback("buy:DEMO_MUSIC_1M");
  const third = orders().at(-1);
  await Promise.all([callback("testpay:" + third.id), callback("testpay:" + third.id)]);
  const notices = sent.filter(item => item.chat_id === alertsChat);
  assert.equal(notices.length, 1);
  assert.match(notices[0].text, /آزمایشی/);
  assert.ok(!notices[0].text.includes(third.id));
  assert.doesNotMatch(notices[0].text, /NEXORA-TEST-|DEMO_MUSIC|موسیقی|واحد آزمایشی/);
  assert.match((await callback("receipt:" + second.id, 2)).text, /پیدا نشد/);
  assert.match((await callback("receipt:" + second.id, 1, group)).text, /خصوصی/);
  assert.match((await callback("orders:list", 1, group)).text, /خصوصی/);
  const saved = await callback(orderButton.callback_data);
  assert.match(saved.text, /تحویل‌شده/);
  assert.match(saved.text, /اشتراک موسیقی/);
  assert.match(saved.text, /۲۰۰ واحد آزمایشی/);
  assert.ok(saved.text.includes(JSON.parse(orders()[1].delivered_products_json)[0]));
  assert.equal(sent.filter(item => item.chat_id === alertsChat).length, 1, "reading receipts never posts alerts");

  const sample = await message("/alertpreview");
  assert.equal(sample.chat_id, 1);
  assert.equal(sample.text, notices[0].text);
  assert.equal(sample.text, previewDeliveryNotice());
  const admin = await message("/admin", 2);
  assert.ok(admin.reply_markup.inline_keyboard.flat().some(button => button.callback_data === "admin:alertpreview"));
  const adminSample = await callback("admin:alertpreview", 2);
  assert.equal(adminSample.chat_id, 2);
  assert.equal(adminSample.text, sample.text);
  const sentBeforeRestrictedCases = sent.length;
  await callback("admin:alertpreview", 1);
  await callback("admin:alertpreview", 2, group);
  await callback("admin:alertpreview", 2, chat(1));
  await message("/alertpreview", 1, group);
  const legacy=await worker.fetch(new Request("https://mock.invalid/telegram/webhook",{method:"POST"}),{APP_MODE:"live",LIVE_MODE_APPROVED:"YES"});
  assert.equal(legacy.status,503);
  assert.equal(sent.length, sentBeforeRestrictedCases);
  assert.equal(orders().length, 3);
  assert.equal(sent.filter(item => item.chat_id === alertsChat).length, 1, "preview never posts to configured destination");
});
