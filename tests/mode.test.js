import test from "node:test";
import assert from "node:assert/strict";
import { assertLiveModeApproved, resolveAppMode } from "../src/core/mode.js";

test("sandbox is the default mode", () => {
  assert.equal(resolveAppMode({}), "sandbox");
  assert.equal(resolveAppMode({ APP_MODE: "sandbox" }), "sandbox");
});

test("live mode is blocked unless explicit approval secret is present", () => {
  assert.throws(() => assertLiveModeApproved({ APP_MODE: "live" }), /LIVE_MODE_NOT_APPROVED/);
  assert.equal(assertLiveModeApproved({ APP_MODE: "live", LIVE_MODE_APPROVED: "YES" }), true);
});
