import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  consumeSandboxAction, pruneSandboxActionLimits, sandboxMaintenanceEnabled,
  sandboxNoticePreview, sandboxOpsSummary, stageSandboxNotice
} from "../src/core/package-operations.js";

function databaseAdapter(sql) {
  return {
    prepare(query) {
      const stmt = sql.prepare(query);
      function bind(...args) {
        const input = Object.fromEntries(args.map((a, i) => [String(i + 1), a]));
        return {
          first: async () => (args.length ? stmt.get(input) : stmt.get()) ?? null,
          run: async () => ({ meta: args.length ? stmt.run(input) : stmt.run() })
        };
      }
      return { bind, ...bind() };
    }
  };
}

function fixture(t) {
  const sql = new DatabaseSync(":memory:");
  t.after(() => sql.close());
  const migrations = new URL("../migrations/", import.meta.url);
  for (const migration of readdirSync(migrations).sort().filter(file => /^\d+.*\.sql$/.test(file))) {
    sql.exec(readFileSync(new URL(migration, migrations), "utf8"));
  }
  return { sql, env: { APP_MODE: "sandbox", ADMIN_TELEGRAM_ID: "123", DB: databaseAdapter(sql) } };
}

test("sandbox limiter is bounded despite parallel updates and prunes old buckets", async t => {
  const { env } = fixture(t);
  const a = { actorId: 123, action: "purchase", limit: 3, windowMs: 2000, now: 3001 };
  const results = await Promise.all(Array.from({ length: 10 }, () => consumeSandboxAction(env, a)));
  assert.equal(results.filter(Boolean).length, 3);
  assert.equal(await consumeSandboxAction(env, { ...a, now: 3999 }), false);
  assert.equal(await consumeSandboxAction(env, { ...a, now: 4000 }), true);
  assert.equal(await consumeSandboxAction(env, { ...a, actorId: 234 }), true);
  assert.equal(await consumeSandboxAction({ ...env, APP_MODE: "live" }, a), false);
  assert.equal(await consumeSandboxAction(env, { ...a, actorId: -1001 }), false);
  assert.equal(await consumeSandboxAction(env, { ...a, limit: 101 }), false);
  assert.equal(await pruneSandboxActionLimits(env, { now: 172_803_000 }), 2);
  assert.equal((await sandboxOpsSummary(env)).actionBuckets, 1);
});

test("maintenance gates sandbox mutations without hiding read-only diagnostics", async t => {
  const { sql, env } = fixture(t);
  assert.equal(await sandboxMaintenanceEnabled(env), false);
  assert.equal(await sandboxMaintenanceEnabled({ ...env, DB: undefined }), true);
  sql.exec("INSERT OR REPLACE INTO app_settings(setting_key,setting_value) VALUES ('maintenance_mode','true')");
  assert.equal(await sandboxMaintenanceEnabled(env), true);
  assert.equal((await sandboxOpsSummary(env)).maintenance, true);
  sql.exec("UPDATE app_settings SET setting_value = 'invalid' WHERE setting_key = 'maintenance_mode'");
  assert.equal(await sandboxMaintenanceEnabled(env), true);
  sql.exec("UPDATE app_settings SET setting_value = 'false' WHERE setting_key = 'maintenance_mode'");
  assert.equal(await sandboxMaintenanceEnabled(env), false);
});

test("notice preview and deduplicated staging never send to an external chat", async t => {
  const { env } = fixture(t);
  const mockFetch = t.mock.method(globalThis, "fetch", async () => assert.fail("outbound call"));
  const preview = { actorId: 123, chatId: 123, chatType: "private" };
  assert.match(sandboxNoticePreview(env, preview), /گزارش تحویل/);
  assert.match(sandboxNoticePreview(env, { ...preview, kind: "restock" }), /دوباره موجود/);
  assert.match(sandboxNoticePreview(env, { ...preview, kind: "stock" }), /تمام شد/);
  assert.equal(sandboxNoticePreview(env, { ...preview, chatId: 456 }), null);
  assert.equal(sandboxNoticePreview(env, { ...preview, actorId: 456, chatId: 456 }), null);
  assert.equal(sandboxNoticePreview(env, { ...preview, chatType: "channel" }), null);
  assert.equal(sandboxNoticePreview(env, { ...preview, kind: "unknown" }), null);
  assert.equal(sandboxNoticePreview({ ...env, APP_MODE: "live" }, preview), null);
  const event = { kind: "delivery", eventKey: "sandbox_order_12" };
  const inserts = await Promise.all([stageSandboxNotice(env, event), stageSandboxNotice(env, event)]);
  assert.equal(inserts.filter(Boolean).length, 1);
  assert.equal(await stageSandboxNotice(env, { ...event, eventKey: "arbitrary details here" }), false);
  assert.equal(await stageSandboxNotice(env, { ...event, kind: "restock" }), true);
  assert.equal(await stageSandboxNotice({ ...env, APP_MODE: "live" }, event), false);
  assert.deepEqual(await sandboxOpsSummary(env), {
    maintenance: false, stagedNotices: 2, stagedDeliveries: 1, actionBuckets: 0, publicAnnouncements: false
  });
  assert.equal(mockFetch.mock.callCount(), 0);
});

test("restoring a synthetic SQLite snapshot preserves staged dedupe and safety settings", async t => {
  const { sql, env } = fixture(t);
  const folder = mkdtempSync(join(tmpdir(), "nexora-backup-test-"));
  const path = join(folder, "synthetic.sqlite");
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  await stageSandboxNotice(env, { kind: "delivery", eventKey: "demo-1" });
  sql.exec("INSERT OR REPLACE INTO app_settings(setting_key,setting_value) VALUES ('maintenance_mode','true')");
  sql.prepare("VACUUM INTO ?").run(path);
  const restored = new DatabaseSync(path);
  t.after(() => restored.close());
  const recovered = { ...env, DB: databaseAdapter(restored) };
  assert.equal(await sandboxMaintenanceEnabled(recovered), true);
  assert.equal(await stageSandboxNotice(recovered, { kind: "delivery", eventKey: "demo-1" }), false);
  assert.equal((await sandboxOpsSummary(recovered)).stagedDeliveries, 1);
});
