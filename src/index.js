import { pruneSandboxTransferData } from "./core/transfer-retention.js";
import { phase7Sandbox } from "./bot/phase7-stockout.js";
import { fullSandbox } from "./bot/package-admin.js";
import { syncSandboxCatalogSnapshot } from "./core/package-pricing.js";
import { pruneSandboxActionLimits } from "./core/package-operations.js";
import { assertLiveModeApproved, isWebhookAuthorized, resolveAppMode } from "./core/mode.js";
import { handleUpdate } from "./bot/handlers.js";

const json = (body, status = 200) => new Response(JSON.stringify(body), {
  status,
  headers: { "Content-Type": "application/json; charset=utf-8" }
});

async function inspectDatabase(db) {
  if (!db) return { bound: false, reachable: false, core_schema_ready: false };
  try {
    const row = await db.prepare(
      `SELECT
        (SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name IN (
          'webhook_updates', 'users', 'products', 'orders', 'app_settings',
          'tickets', 'ticket_messages', 'wallet_ledger', 'referrals',
          'admin_audit_logs', 'supplier_rate_limit'
        )) AS table_count,
        (SELECT COUNT(*) FROM pragma_table_info('products') WHERE name IN (
          'source', 'display_name', 'category', 'short_description', 'description',
          'specifications', 'duration', 'delivery_format', 'how_to_use',
          'warranty_text', 'terms_text', 'featured', 'featured_text', 'sort_order',
          'manual_price_text', 'manual_currency', 'manual_stock'
        )) AS catalog_column_count`
    ).first();
    const tableCount = Number(row?.table_count || 0);
    const catalogColumnCount = Number(row?.catalog_column_count || 0);
    return {
      bound: true,
      reachable: true,
      core_schema_ready: tableCount === 11,
      catalog_schema_ready: catalogColumnCount === 17
    };
  } catch {
    return { bound: true, reachable: false, core_schema_ready: false };
  }
}

function hasRuntimeSecret(value) {
  return typeof value === "string" && value.trim().length > 0;
}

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
    } catch(error) {
      return json({ ok: false, error: error.message }, 503);
    }

    const url = new URL(request.url);

    if (url.pathname === "/health" && request.method === "GET") {
      const mode = resolveAppMode(env);
      const database = await inspectDatabase(env.DB);
      const checks = {
        database_binding: database.bound,
        database_reachable: database.reachable,
        core_schema_ready: database.core_schema_ready,
        catalog_schema_ready: database.catalog_schema_ready,
        telegram_bot_token_configured: hasRuntimeSecret(env.TELEGRAM_BOT_TOKEN),
        admin_telegram_id_configured: hasRuntimeSecret(String(env.ADMIN_TELEGRAM_ID || "")),
        paglu_api_key_configured: hasRuntimeSecret(env.PAGLU_API_KEY),
        webhook_secret_configured: isWebhookAuthorized(env, env.TELEGRAM_WEBHOOK_SECRET)
      };
      if (fullSandbox(env)) {
        try {
          const schema = await env.DB.prepare("SELECT COUNT(*) n FROM sqlite_master WHERE type='table' AND name IN ('sandbox_notice_events','sandbox_action_limits')").first();
          checks.sandbox_package_schema_ready = Number(schema?.n) === 2;
        } catch { checks.sandbox_package_schema_ready = false; }
      }
      if (phase7Sandbox(env)) {
        try {
          const schema = await env.DB.prepare(`SELECT COUNT(*) n FROM sqlite_master WHERE name IN
            ('sandbox_coupons','sandbox_coupon_selections','sandbox_coupon_reserve_invoice','sandbox_coupon_check_before_delivery',
             'sandbox_coupon_clear_after_redemption','sandbox_withdrawals','sandbox_announcement_staging','sandbox_delivery_resend')`).first();
          checks.sandbox_phase7_schema_ready=Number(schema?.n)===8;
        } catch { checks.sandbox_phase7_schema_ready=false; }
      }
      if (mode==="sandbox" && fullSandbox(env) && env.SANDBOX_TRANSFER_CHECKOUT==="YES") {
        try {
          const schema=await env.DB.prepare(`SELECT
            (SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name IN ('sandbox_transfer_registration','sandbox_transfer_orders','sandbox_transfer_reviews')) tables,
            (SELECT COUNT(*) FROM sqlite_master WHERE type='index' AND name='sandbox_transfer_review_unique_fixture_ref') unique_refs,
            (SELECT COUNT(*) FROM pragma_table_info('sandbox_transfer_reviews') WHERE name IN ('synthetic_bank_ref','confirmed_toman','exception_kind')) columns,
            (SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name IN ('sandbox_toman_wallet_entries','sandbox_transfer_referral_milestones')) growth_tables,
            (SELECT COUNT(*) FROM sqlite_master WHERE (type='table' AND name='sandbox_transfer_tracking')
              OR (type='trigger' AND name='sandbox_transfer_tracking_after_insert' AND tbl_name='sandbox_transfer_orders')) tracking_objects
          `).first();
          checks.sandbox_transfer_schema_ready=Number(schema?.tables)===3&&Number(schema?.unique_refs)===1&&Number(schema?.columns)===3&&Number(schema?.growth_tables)===2&&Number(schema?.tracking_objects)===2;
        } catch { checks.sandbox_transfer_schema_ready=false; }
      }
      const ready = checks.database_binding && checks.database_reachable &&
        checks.core_schema_ready && checks.catalog_schema_ready && checks.telegram_bot_token_configured &&
        checks.webhook_secret_configured && checks.sandbox_package_schema_ready !== false && checks.sandbox_phase7_schema_ready !== false && checks.sandbox_transfer_schema_ready !== false;
      const missing = Object.entries(checks)
        .filter(([key, value]) => ["database_binding", "database_reachable", "core_schema_ready", "catalog_schema_ready", "telegram_bot_token_configured"].includes(key) && value !== true)
        .map(([key]) => key);
      if (!checks.webhook_secret_configured) missing.push("webhook_secret_configured");
      if (checks.sandbox_package_schema_ready === false) missing.push("sandbox_package_schema_ready");
      if (checks.sandbox_phase7_schema_ready === false) missing.push("sandbox_phase7_schema_ready");
      if (checks.sandbox_transfer_schema_ready === false) missing.push("sandbox_transfer_schema_ready");

      return json({
        ok: true,
        ready,
        app: "NEXORA",
        mode,
        checks,
        missing,
        timestamp: new Date().toISOString()
      });
    }

    if (url.pathname !== "/telegram/webhook" || request.method !== "POST") {
      return json({ ok: false, error: "NOT_FOUND" }, 404);
    }

    const suppliedSecret = request.headers.get("X-Telegram-Bot-Api-Secret-Token");
    if (!isWebhookAuthorized(env, suppliedSecret)) {
      return json({ ok: false, error: "UNAUTHORIZED_WEBHOOK" }, 401);
    }

    // Fail early with an explicit configuration error. Without these runtime
    // bindings, the Worker cannot persist or reply to an incoming Telegram update.
    if (!env.DB) {
      console.error("nexora_runtime_config_missing", { binding: "DB" });
      return json({ ok: false, error: "DATABASE_BINDING_MISSING" }, 503);
    }
    if (!hasRuntimeSecret(env.TELEGRAM_BOT_TOKEN)) {
      console.error("nexora_runtime_config_missing", { binding: "TELEGRAM_BOT_TOKEN" });
      return json({ ok: false, error: "TELEGRAM_BOT_TOKEN_NOT_CONFIGURED" }, 503);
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
      const code = "UPDATE_PROCESSING_FAILED";
      await env.DB.prepare(
        "UPDATE webhook_updates SET status = 'failed', last_error_code = ?1 WHERE update_id = ?2"
      ).bind(code, update.update_id).run().catch(() => {});
      // Do not log tokens, API keys, receipts, or user payloads.
      console.error("nexora_update_failed", { update_id: update.update_id, code });
      return json({ ok: false, error: "UPDATE_PROCESSING_FAILED" }, 500);
    }
  },

  async scheduled(controller, env) {
    if (!fullSandbox(env) || !env.DB) return;
    const now = Number.isSafeInteger(controller?.scheduledTime) ? controller.scheduledTime : Date.now();
    await syncSandboxCatalogSnapshot(env,{now});
    await pruneSandboxActionLimits(env,{now});
    await pruneSandboxTransferData(env,{now}).catch(()=>{console.warn("nexora_transfer_retention_unavailable");});
  }
};
