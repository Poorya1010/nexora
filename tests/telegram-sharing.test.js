import test from "node:test";
import assert from "node:assert/strict";
import {
  sendProtectedMessage, sendShareableCatalogPhoto
} from "../src/integrations/telegram.js";

const env = { TELEGRAM_BOT_TOKEN: "mock" };
const ok = Response.json({ ok: true, result: { message_id: 7 } });
const logo = new Blob(["png asset"], { type: "image/png" });

test("shareable catalog photo uses native Telegram with explicit unprotected content and stable public navigation", async t => {
  const markup = { inline_keyboard: [[{ text: "بعدی", callback_data: "catalog:1" }]] };
  const intercepted = t.mock.method(globalThis, "fetch", async (url, init) => {
    assert.ok(url.endsWith("/sendPhoto"), "never calls protected sendWidget");
    const form = init.body;
    assert.equal(form.get("chat_id"), "123");
    assert.equal(form.get("protect_content"), "false");
    assert.equal(form.get("caption"), "🛍️ کاتالوگ");
    assert.deepEqual(JSON.parse(form.get("reply_markup")), markup);
    assert.equal(form.get("photo").type, "image/png");
    return ok.clone();
  });
  assert.equal((await sendShareableCatalogPhoto(env, 123, logo, "[product] کاتالوگ", markup)).message_id, 7);
  assert.equal(intercepted.mock.callCount(), 1);
});

test("protected transport cannot be downgraded or have its destination overridden", async t => {
  t.mock.method(globalThis, "fetch", async (url, init) => {
    assert.ok(url.endsWith("/sendMessage"));
    assert.deepEqual(JSON.parse(init.body), {
      chat_id: 123, text: "کد خصوصی", protect_content: true, disable_notification: true
    });
    return ok.clone();
  });
  await sendProtectedMessage(env, 123, "کد خصوصی", { chat_id: -1001, text: "غلط", protect_content: false, disable_notification: true });
});
