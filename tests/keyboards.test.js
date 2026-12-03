import test from "node:test";
import assert from "node:assert/strict";
import { mainMenuMarkup, productDetailsMarkup } from "../src/bot/keyboards.js";
import { sendMessage } from "../src/integrations/telegram.js";

test("Telegram receives a native, color-coded two-column Persian menu", async t => {
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, opts) => {
    assert.equal(new URL(url).hostname, "api.telegram.org");
    calls.push(JSON.parse(opts.body));
    return Response.json({ ok: true, result: { message_id: 1 } });
  });
  await sendMessage({ TELEGRAM_BOT_TOKEN: "mock" }, 1, "NEXORA", { reply_markup: mainMenuMarkup });
  const keyboard = calls[0].reply_markup.keyboard;
  assert.deepEqual(keyboard.map(row => row.map(b => b.style)), [
    ["danger", "danger"], ["success", "success"], ["primary", "primary"], ["success", "success"]
  ]);
  assert.deepEqual(keyboard.flat().map(b => b.text), [
    "🛒 خرید محصول", "💰 کیف پول من", "📦 سفارش‌های من", "🔑 API من",
    "🎫 پشتیبانی", "📢 عضویت در کانال", "🎁 دعوت و کسب اعتبار", "📘 راهنمای استفاده"
  ]);
  assert.ok(calls[0].reply_markup.resize_keyboard);
});

test("out of stock product details do not offer a purchase button", () => {
  assert.deepEqual(productDetailsMarkup("test", 0).inline_keyboard.flat().map(b => b.callback_data), ["products:back"]);
  assert.ok(productDetailsMarkup("test", 1).inline_keyboard.flat().some(b => b.callback_data === "buy:test"));
});
