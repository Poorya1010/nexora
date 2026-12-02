import { assertLiveModeApproved, resolveAppMode } from "./core/mode.js";
import { handleUpdate } from "./bot/handlers.js";

const json = (body, status = 200) => new Response(JSON.stringify(body), {
  status,
  headers: { "Content-Type": "application/json; charset=utf-8" }
});

async function claimUpdate(db, updateId) {
  const inserted = await db.prepare(
    "INSERT OR IGNORE INTO webhook_updates(update_id, status) VALUES (?1, 'processing')"
  ).bind(updateId).run();

  if (Number(inserted.meta?.changes || 0) > 0) return true;

  const existing = await db.prepare(
    "SELECT status, received_at FROM webhook_updates WHERE update_id = ?1"
  ).bind(updateId).first();

  if (existing?.status === "done") return false;

  // Retry failed or abandoned processing updates. Telegram retries are idempotent
  // at the update layer; purchase/order actions have their own idempotency keys.
  await db.prepare(
    "UPDATE webhook_updates SET status = 'processing', last_error_code = NULL WHERE update_id = ?1"
  ).bind(updateId).run();
  return true;
}

export default {
  async fetch(request, env) {
    try {
      assertLiveModeApproved(env);
    } catch {
      return json({ ok: false, error: "LIVE_MODE_NOT_APPROVED" }, 503);
    }

    const url = new URL(request.url);

    if (url.pathname === "/health" && request.method === "GET") {
      return json({
        ok: true,
        app: "NEXORA",
        mode: resolveAppMode(env),
        timestamp: new Date().toISOString()
      });
    }

    if (url.pathname !== "/telegram/webhook" || request.method !== "POST") {
      return json({ ok: false, error: "NOT_FOUND" }, 404);
    }

    const suppliedSecret = request.headers.get("X-Telegram-Bot-Api-Secret-Token");
    if (!env.TELEGRAM_WEBHOOK_SECRET || suppliedSecret !== env.TELEGRAM_WEBHOOK_SECRET) {
      return json({ ok: false, error: "UNAUTHORIZED_WEBHOOK" }, 401);
    }

    let update;
    try {
      update = await request.json();
    } catch {
      return json({ ok: false, error: "INVALID_JSON" }, 400);
    }

    if (!Number.isInteger(update?.update_id)) {
      return json({ ok: false, error: "INVALID_UPDATE_ID" }, 400);
    }

    try {
      const shouldProcess = await claimUpdate(env.DB, update.update_id);
      if (!shouldProcess) return new Response("duplicate", { status: 200 });

      await handleUpdate(env, update);

      await env.DB.prepare(
        "UPDATE webhook_updates SET status = 'done', processed_at = ?1, last_error_code = NULL WHERE update_id = ?2"
      ).bind(new Date().toISOString(), update.update_id).run();

      return new Response("ok", { status: 200 });
    } catch (error) {
      const code = String(error?.message || "UPDATE_FAILED").slice(0, 120);
      await env.DB.prepare(
        "UPDATE webhook_updates SET status = 'failed', last_error_code = ?1 WHERE update_id = ?2"
      ).bind(code, update.update_id).run().catch(() => {});
      // Do not log tokens, API keys, receipts, or user payloads.
      console.error("nexora_update_failed", { update_id: update.update_id, code });
      return json({ ok: false, error: "UPDATE_PROCESSING_FAILED" }, 500);
    }
  },

  async scheduled(controller, env) {
    // Scheduled catalog/rate synchronization will be added after provider
    // credentials and the official exchange-rate endpoint are verified.
    console.log("nexora_cron_placeholder", {
      mode: resolveAppMode(env),
      scheduled_time: controller?.scheduledTime || null
    });
  }
};
