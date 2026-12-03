export function resolveAppMode(env = {}) {
  return env.APP_MODE === "live" ? "live" : "sandbox";
}

export function assertLiveModeApproved(env = {}) {
  if (resolveAppMode(env) === "live" && env.LIVE_MODE_APPROVED !== "YES") {
    throw new Error("LIVE_MODE_NOT_APPROVED");
  }
  return true;
}

export function getEnvironmentLabel(env = {}) {
  return resolveAppMode(env) === "sandbox" ? "محیط آزمایشی" : "محیط عملیاتی";
}

// Authenticate Telegram webhooks in both sandbox and live.
export function isWebhookAuthorized(env = {}, suppliedSecret = null) {
  const expected = env.TELEGRAM_WEBHOOK_SECRET;
  return typeof expected === "string" &&
    /^[A-Za-z0-9_-]{1,256}$/.test(expected) && suppliedSecret === expected;
}
