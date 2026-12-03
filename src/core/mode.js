export function resolveAppMode(env = {}) {
  return env.APP_MODE === "live" ? "live" : "sandbox";
}

export function assertLiveModeApproved(env = {}) {
  // The legacy Worker must never be repurposed for live commerce or catalog traffic.
  if (env.APP_MODE==="live") throw new Error("LIVE_MODE_NOT_APPROVED");
  if (env.APP_MODE==="catalog") throw new Error("CATALOG_REQUIRES_DEDICATED_WORKER");
  if (env.APP_MODE!==undefined&&env.APP_MODE!=="sandbox") throw new Error("MODE_NOT_SUPPORTED");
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
