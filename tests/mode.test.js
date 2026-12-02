import test from "node:test";
import assert from "node:assert/strict";
import { assertLiveModeApproved, isWebhookAuthorized, resolveAppMode } from "../src/core/mode.js";

test("sandbox is the default mode", () => {
  assert.equal(resolveAppMode({}), "sandbox");
  assert.equal(resolveAppMode({ APP_MODE: "sandbox" }), "sandbox");
});

test("live mode is blocked unless explicit approval secret is present", () => {
  assert.throws(() => assertLiveModeApproved({ APP_MODE: "live" }), /LIVE_MODE_NOT_APPROVED/);
  assert.equal(assertLiveModeApproved({ APP_MODE: "live", LIVE_MODE_APPROVED: "YES" }), true);
});

test("sandbox webhook does not require a webhook secret", () => {
  assert.equal(isWebhookAuthorized({ APP_MODE: "sandbox" }, null), true);
  assert.equal(isWebhookAuthorized({ APP_MODE: "sandbox" }, "anything"), true);
});

test("live webhook still requires the configured secret", () => {
  assert.equal(isWebhookAuthorized({ APP_MODE: "live", TELEGRAM_WEBHOOK_SECRET: "secret-123" }, "secret-123"), true);
  assert.equal(isWebhookAuthorized({ APP_MODE: "live", TELEGRAM_WEBHOOK_SECRET: "secret-123" }, "wrong"), false);
  assert.equal(isWebhookAuthorized({ APP_MODE: "live" }, null), false);
});
