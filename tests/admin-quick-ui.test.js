import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readdirSync, readFileSync } from "node:fs";
import { handleSandboxAdminQuickUI } from "../src/bot/admin-quick-ui.js";

function fixture(t) {
  const sql = new DatabaseSync(":memory:");
  t.after(() => sql.close());
  const migrations = new URL("../migrations/", import.meta.url);
  for (const file of readdirSync(migrations).sort().filter(file => /^\d.*\.sql$/.test(file))) {
    sql.exec(readFileSync(new URL(file, migrations), "utf8"));
  }
  const DB = {
    prepare(query) {
      const stmt = sql.prepare(query);
      function bind(...args) {
        const input = Object.fromEntries(args.map((a, i) => [String(i + 1), a]));
        return {
          first: async () => (args.length ? stmt.get(input) : stmt.get()) ?? null,
          all: async () => ({ results: args.length ? stmt.all(input) : stmt.all() }),
          _run: () => ({ meta: args.length ? stmt.run(input) : stmt.run() })
        };
      }
      return { bind, ...bind() };
    },
    async batch(statements) {
      sql.exec("BEGIN IMMEDIATE");
      try { const result = statements.map(stmt => stmt._run()); sql.exec("COMMIT"); return result; }
      catch (error) { sql.exec("ROLLBACK"); throw error; }
    }
  };
  const env = {
    APP_MODE: "sandbox", SANDBOX_FULL_PACKAGE: "YES", ADMIN_TELEGRAM_ID: "123",
    SANDBOX_REPORT_VIEWER_IDS: "456", TELEGRAM_BOT_TOKEN: "mock", DB
  };
  const messages = [];
  t.mock.method(globalThis, "fetch", async (url, opts) => {
    const target = new URL(url);
    assert.equal(target.hostname, "api.telegram.org");
    assert.ok(target.pathname.endsWith("/sendMessage"));
    messages.push(JSON.parse(opts.body));
    return Response.json({ ok: true, result: { message_id: messages.length } });
  });
  const click = (data, who = 123, id = who, type = "private", tuning = {}) =>
    handleSandboxAdminQuickUI({ ...env, ...tuning }, { data, from: { id: who }, message: { chat: { id, type } } });
  const last = () => messages.at(-1);
  const links = () => last().reply_markup.inline_keyboard.flat();
  return { env, sql, click, last, links, messages };
}

test("owner quick UI: paged product links show a read-only sandbox preview, not live rows or codes", async t => {
  const { sql, click, last, links, messages } = fixture(t);
  const add = sql.prepare("INSERT INTO products(service_id,name,environment,source,visible,sort_order,description,manual_stock,delivery_format) VALUES (?,?,?,?,?,?,?,?,?)");
  for (let i = 0; i < 10; i++) add.run(`manual${i}`, `نمونه ${i}`, "sandbox", "manual", i > 0 ? 1 : 0, i, "توضیح آزمایشی", i, "DO_NOT_SHOW");
  const live = add.run("live-product", "live title", "live", "manual", 1, -1, "live data", 2, "do not show");
  assert.equal(await click("pkgadm:csv", 456), false, "CSV route unaffected");
  assert.equal(await click("pkgadm:products", 456), true);
  await click("pkgadm:settings", 123, 123, "group");
  await click("pkgadm:products", 123, 456);
  await click("pkgadm:products", 123, 123, "private", { APP_MODE: "live" });
  await click("pkgadm:products", 123, 123, "private", { SANDBOX_FULL_PACKAGE: "NO" });
  assert.equal(messages.length, 0);
  await click("pkgadm:products");
  assert.equal(links().filter(x => x.callback_data.startsWith("pkgadm:qproduct:")).length, 8);
  assert.match(links()[0].text, /🙈/);
  const next = links().find(x => x.callback_data === "pkgadm:qproducts:1");
  assert.ok(next);
  await click(links()[0].callback_data);
  assert.match(last().text, /مخفی/);
  assert.match(last().text, /موجود نیست/);
  assert.doesNotMatch(last().text, /DO_NOT_SHOW/);
  assert.ok(links().every(x => /^pkgadm:/.test(x.callback_data)));
  await click(next.callback_data);
  assert.equal(links().filter(x => x.callback_data.startsWith("pkgadm:qproduct:")).length, 2);
  await click(`pkgadm:qproduct:${live.lastInsertRowid}:1`);
  assert.match(last().text, /پیدا نشد/);
  assert.doesNotMatch(last().text, /live/);
  assert.equal(sql.prepare("SELECT COUNT(*) AS n FROM products").get().n, 11);
});

test("sandbox margin and maintenance quick updates require confirmation; replay is rejected and audited once", async t => {
  const { sql, click, last, links } = fixture(t);
  const get = key => sql.prepare("SELECT setting_value FROM app_settings WHERE setting_key=?").get(key)?.setting_value;
  await click("pkgadm:settings");
  assert.match(last().text, /۲۰٪/);
  await click("pkgadm:qmargin");
  await click(links().find(x => x.callback_data.endsWith(":2500")).callback_data);
  assert.equal(get("margin_bps"), "2000");
  const confirm = links()[0].callback_data;
  assert.ok(Buffer.byteLength(confirm) <= 64);
  await click(confirm, 456);
  await click(confirm.replace(":2500:", ":3000:"));
  assert.match(last().text, /قدیمی/);
  assert.equal(get("margin_bps"), "2000");
  await Promise.all([click(confirm), click(confirm)]);
  assert.equal(get("margin_bps"), "2500");
  assert.equal(sql.prepare("SELECT COUNT(*) AS n FROM admin_audit_logs WHERE action='sandbox.quick.margin'").get().n, 1);
  await click(confirm);
  assert.match(last().text, /قدیمی/);
  await click("pkgadm:settings");
  await click(links().find(x => x.callback_data.includes(":maintenance:")).callback_data);
  assert.notEqual(get("maintenance_mode"), "true");
  await click(links()[0].callback_data);
  assert.equal(get("maintenance_mode"), "true");
  await click("pkgadm:settings");
  assert.ok(links().some(x => x.callback_data === "pkgadm:qask:maintenance:false"));
  await click("pkgadm:qask:maintenance:false");
  await click(links()[0].callback_data);
  assert.equal(get("maintenance_mode"), "false");
  assert.equal(sql.prepare("SELECT COUNT(*) AS n FROM admin_audit_logs WHERE action='sandbox.quick.maintenance'").get().n, 2);
});

test("audit pagination never exposes actor, arbitrary operation text, target or embedded JSON", async t => {
  const { sql, click, last, links } = fixture(t);
  const add = sql.prepare("INSERT INTO admin_audit_logs(id,admin_telegram_id,action,target_id,details_json) VALUES(?,?,?,?,?)");
  for (let i = 0; i < 10; i++) add.run(`audit-${i}`, "99999999", "secret-action", "secret-target", '{"secret":"never show"}');
  await click("pkgadm:audit");
  assert.equal(last().text.split("عملیات مدیریتی").length - 1, 8);
  assert.doesNotMatch(last().text, /99999999|secret|never show/);
  await click(links().find(x => x.callback_data.endsWith("qaudit:1")).callback_data);
  assert.equal(last().text.split("عملیات مدیریتی").length - 1, 2);
  assert.doesNotMatch(last().text, /99999999|secret|never show/);
});
