import test from "node:test";
import assert from "node:assert/strict";
import worker from "../src/index.js";

const updateRequest = () => new Request("https://nexora.example/telegram/webhook", {
  method: "POST",
  headers: { "Content-Type": "application/json", "X-Telegram-Bot-Api-Secret-Token": "test-secret" },
  body: JSON.stringify({ update_id: 101, message: { text: "/start" } })
});

test("webhook returns a clear 503 when the Telegram runtime secret is missing", async () => {
  const response = await worker.fetch(updateRequest(), { APP_MODE: "sandbox", TELEGRAM_WEBHOOK_SECRET: "test-secret", DB: {} });
  const body = await response.json();
  assert.equal(response.status, 503);
  assert.equal(body.error, "TELEGRAM_BOT_TOKEN_NOT_CONFIGURED");
});

test("webhook returns a clear 503 when the D1 binding is missing", async () => {
  const response = await worker.fetch(updateRequest(), { APP_MODE: "sandbox", TELEGRAM_WEBHOOK_SECRET: "test-secret", TELEGRAM_BOT_TOKEN: "test-token" });
  const body = await response.json();
  assert.equal(response.status, 503);
  assert.equal(body.error, "DATABASE_BINDING_MISSING");
});

test("sandbox webhook processes /start and sends a Telegram reply when runtime bindings exist", async () => {
  const calls = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), body: JSON.parse(init.body) });
    return new Response(JSON.stringify({ ok: true, result: { message_id: 1 } }), {
      status: 200,
      headers: { "Content-Type": "application/json", "X-Telegram-Bot-Api-Secret-Token": "test-secret" }
    });
  };

  const db = {
    prepare(sql) {
      return {
        bind(...values) {
          return {
            async run() {
              calls.push({ sql, values });
              return { meta: { changes: 1 } };
            },
            async first() { return null; }
          };
        }
      };
    }
  };

  try {
    const response = await worker.fetch(
      new Request("https://nexora.example/telegram/webhook", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Telegram-Bot-Api-Secret-Token": "test-secret" },
        body: JSON.stringify({
          update_id: 102,
          message: {
            chat: { id: 555 },
            from: { id: 555, first_name: "Tester" },
            text: "/start"
          }
        })
      }),
      { APP_MODE: "sandbox", TELEGRAM_WEBHOOK_SECRET: "test-secret", DB: db, TELEGRAM_BOT_TOKEN: "test-token" }
    );

    assert.equal(response.status, 200);
    assert.equal(await response.text(), "ok");
    const telegramCall = calls.find((call) => call.url?.includes("/sendMessage"));
    assert.ok(telegramCall);
    assert.equal(telegramCall.body.chat_id, 555);
    assert.match(telegramCall.body.text, /NEXORA/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});


test("sandbox webhook requires authentication before touching the database", async () => {
  const response = await worker.fetch(new Request("https://nexora.example/telegram/webhook", { method: "POST" }), {
    APP_MODE: "sandbox", TELEGRAM_WEBHOOK_SECRET: "test-secret",
    get DB() { throw new Error("D1 must not be accessed"); }
  });
  assert.equal(response.status, 401);
});
