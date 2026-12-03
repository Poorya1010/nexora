import { previewDeliveryNotice } from "../bot/brand.js";

const sandbox = env => env?.APP_MODE === "sandbox" && env.DB;
const telegramId = value => /^[1-9][0-9]{0,15}$/.test(String(value ?? ""));
const noticeKinds = new Set(["delivery", "stock", "restock"]);
const actionName = value => typeof value === "string" && /^[a-z][a-z0-9_-]{0,23}$/.test(value);

export async function sandboxMaintenanceEnabled(env) {
  if (!sandbox(env)) return true;
  const setting = await env.DB.prepare(
    "SELECT setting_value FROM app_settings WHERE setting_key = 'maintenance_mode'"
  ).first();
  return setting != null && setting.setting_value !== "false";
}

/* One conditional write, so simultaneous requests cannot overshoot the bucket. */
export async function consumeSandboxAction(env, { actorId, action, limit = 6, windowMs = 60_000, now = Date.now() } = {}) {
  if (!sandbox(env) || !telegramId(actorId) || !actionName(action) ||
      !Number.isSafeInteger(limit) || limit < 1 || limit > 100 ||
      !Number.isSafeInteger(windowMs) || windowMs < 1_000 || windowMs > 3_600_000 ||
      !Number.isSafeInteger(now) || now < 0) return false;
  const start = now - now % windowMs;
  const claimed = await env.DB.prepare(
    `INSERT INTO sandbox_action_limits (actor_id, action, bucket_start, attempts)
     VALUES (?1, ?2, ?3, 1)
     ON CONFLICT(actor_id, action, bucket_start) DO UPDATE SET attempts = attempts + 1
     WHERE attempts < ?4 RETURNING attempts`
  ).bind(String(actorId), action, start, limit).first();
  return Boolean(claimed);
}

export async function pruneSandboxActionLimits(env, { now = Date.now() } = {}) {
  if (!sandbox(env) || !Number.isSafeInteger(now) || now < 172_800_000) return 0;
  const result = await env.DB.prepare("DELETE FROM sandbox_action_limits WHERE bucket_start < ?1")
    .bind(now - 172_800_000).run();
  return Number(result.meta?.changes || 0);
}

/* This is intentionally a staging ledger, never an outbound queue. Deduplication
   applies per kind; callers should supply a stable, opaque internal event ID. */
export async function stageSandboxNotice(env, { kind, eventKey } = {}) {
  if (!sandbox(env) || !noticeKinds.has(kind) || typeof eventKey !== "string" ||
      !/^[a-z0-9][a-z0-9:_-]{0,95}$/i.test(eventKey)) return false;
  const result = await env.DB.prepare(
    "INSERT OR IGNORE INTO sandbox_notice_events (kind, event_key) VALUES (?1, ?2)"
  ).bind(kind, eventKey).run();
  return Number(result.meta?.changes || 0) === 1;
}

export function sandboxNoticePreview(env, { kind = "delivery", actorId, chatId, chatType } = {}) {
  if (!sandbox(env) || !noticeKinds.has(kind) || chatType !== "private" ||
      !telegramId(actorId) || String(actorId) !== String(chatId) ||
      String(actorId) !== String(env.ADMIN_TELEGRAM_ID ?? "")) return null;
  if (kind === "delivery") return previewDeliveryNotice();
  return kind === "restock"
    ? "✦ NEXORA | نکسورا | شارژ موجودی\n└─ 🟢 یک محصول نمونه دوباره موجود شد\n\n🧪 پیش‌نمایش آزمایشی؛ این پیام به کانال نرفته است."
    : "✦ NEXORA | نکسورا | وضعیت موجودی\n└─ 🔴 موجودی یک محصول نمونه تمام شد\n\n🧪 پیش‌نمایش آزمایشی؛ این پیام به کانال نرفته است.";
}

/* Only manager UI should consume the summary; no IDs, amounts or key values. */
export async function sandboxOpsSummary(env) {
  if (!sandbox(env)) return null;
  const row = await env.DB.prepare(
    `SELECT (SELECT count(*) FROM sandbox_notice_events) AS staged_notices,
            (SELECT count(*) FROM sandbox_notice_events WHERE kind = 'delivery') AS staged_deliveries,
            (SELECT count(*) FROM sandbox_action_limits) AS action_buckets`
  ).first();
  return {
    maintenance: await sandboxMaintenanceEnabled(env),
    stagedNotices: Number(row?.staged_notices || 0),
    stagedDeliveries: Number(row?.staged_deliveries || 0),
    actionBuckets: Number(row?.action_buckets || 0),
    publicAnnouncements: false
  };
}
