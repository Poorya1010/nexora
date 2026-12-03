import test from "node:test";
import assert from "node:assert/strict";
import { assertLiveModeApproved, isWebhookAuthorized, resolveAppMode } from "../src/core/mode.js";

test("sandbox is the default mode", () => {
  assert.equal(resolveAppMode({}), "sandbox");
  assert.equal(resolveAppMode({ APP_MODE: "sandbox" }), "sandbox");
});

test("legacy commerce is blocked even with an approval flag; catalog needs its dedicated Worker", () => {
  assert.throws(() => assertLiveModeApproved({ APP_MODE: "live" }), /LIVE_MODE_NOT_APPROVED/);
  assert.throws(() => assertLiveModeApproved({ APP_MODE: "live", LIVE_MODE_APPROVED: "YES" }), /LIVE_MODE_NOT_APPROVED/);
  assert.throws(() => assertLiveModeApproved({ APP_MODE: "catalog" }), /CATALOG_REQUIRES_DEDICATED_WORKER/);
});

test("sandbox webhook requires the configured secret", () => {
  const env = { APP_MODE: "sandbox", TELEGRAM_WEBHOOK_SECRET: "secret-123" };
  assert.equal(isWebhookAuthorized(env, "secret-123"), true);
  assert.equal(isWebhookAuthorized(env, null), false);
  assert.equal(isWebhookAuthorized(env, "wrong"), false);
  assert.equal(isWebhookAuthorized({ APP_MODE: "sandbox" }, null), false);
  assert.equal(isWebhookAuthorized({ TELEGRAM_WEBHOOK_SECRET: " " }, " "), false);
});

test("live webhook still requires the configured secret", () => {
  assert.equal(isWebhookAuthorized({ APP_MODE: "live", TELEGRAM_WEBHOOK_SECRET: "secret-123" }, "secret-123"), true);
  assert.equal(isWebhookAuthorized({ APP_MODE: "live", TELEGRAM_WEBHOOK_SECRET: "secret-123" }, "wrong"), false);
  assert.equal(isWebhookAuthorized({ APP_MODE: "live" }, null), false);
});
