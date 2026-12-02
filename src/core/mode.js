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

/**
 * Sandbox webhook authentication is intentionally disabled to simplify
 * first-time testing. Live mode MUST use Telegram's webhook secret header.
 */
export function isWebhookAuthorized(env = {}, suppliedSecret = null) {
  if (resolveAppMode(env) === "sandbox") return true;
  return Boolean(env.TELEGRAM_WEBHOOK_SECRET && suppliedSecret === env.TELEGRAM_WEBHOOK_SECRET);
}
