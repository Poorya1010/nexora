import { DatabaseSync } from "node:sqlite";
import { readdirSync,readFileSync } from "node:fs";
import test from "node:test";
import assert from "node:assert/strict";
import worker from "../src/index.js";

function dbWithCoreSchema() {
  return {
    prepare(sql) {
      assert.match(sql, /sqlite_master/);
      assert.match(sql, /pragma_table_info/);
      return {
        async first() { return { table_count: 11, catalog_column_count: 17 }; }
      };
    }
  };
}

test("health endpoint reports missing runtime token without exposing secret values", async () => {
  const response = await worker.fetch(
    new Request("https://nexora.example/health"),
    { APP_MODE: "sandbox", DB: dbWithCoreSchema(), TELEGRAM_BOT_TOKEN: "" }
  );
  const body = await response.json();
  assert.equal(response.status, 200);
  assert.equal(body.ok, true);
  assert.equal(body.ready, false);
  assert.equal(body.checks.telegram_bot_token_configured, false);
  assert.ok(body.missing.includes("telegram_bot_token_configured"));
  assert.equal(JSON.stringify(body).includes("secret-value"), false);
});

test("health endpoint reports ready when core runtime bindings and schema exist", async () => {
  const response = await worker.fetch(
    new Request("https://nexora.example/health"),
    {
      APP_MODE: "sandbox",
      DB: dbWithCoreSchema(),
      TELEGRAM_BOT_TOKEN: "test-token",
      ADMIN_TELEGRAM_ID: "123456",
      TELEGRAM_WEBHOOK_SECRET: "test-secret"
    }
  );
  const body = await response.json();
  assert.equal(response.status, 200);
  assert.equal(body.ready, true);
  assert.equal(body.checks.database_reachable, true);
  assert.equal(body.checks.core_schema_ready, true);
  assert.equal(body.checks.catalog_schema_ready, true);
  assert.equal(body.checks.webhook_secret_configured, true);
});

test("health endpoint reports an unreachable or unbound database", async () => {
  const response = await worker.fetch(
    new Request("https://nexora.example/health"),
    { APP_MODE: "sandbox", TELEGRAM_BOT_TOKEN: "test-token" }
  );
  const body = await response.json();
  assert.equal(body.ready, false);
  assert.equal(body.checks.database_binding, false);
  assert.ok(body.missing.includes("database_binding"));
});


test("health endpoint reports when the catalog migration has not been applied", async () => {
  const response = await worker.fetch(
    new Request("https://nexora.example/health"),
    {
      APP_MODE: "sandbox",
      DB: {
        prepare() {
          return { async first() { return { table_count: 11, catalog_column_count: 0 }; } };
        }
      },
      TELEGRAM_BOT_TOKEN: "test-token"
    }
  );
  const body = await response.json();
  assert.equal(body.ready, false);
  assert.equal(body.checks.core_schema_ready, true);
  assert.equal(body.checks.catalog_schema_ready, false);
  assert.ok(body.missing.includes("catalog_schema_ready"));
});


test("sandbox with a token but no webhook secret is not ready", async () => {
  const res = await worker.fetch(new Request("https://nexora.example/health"), {
    APP_MODE: "sandbox", DB: dbWithCoreSchema(), TELEGRAM_BOT_TOKEN: "test-token"
  });
  const body = await res.json();
  assert.equal(body.ready, false);
  assert.ok(body.missing.includes("webhook_secret_configured"));
});

test("transfer health stays unready until both tracking schema objects are installed",async t=>{
  const sql=new DatabaseSync(":memory:"); t.after(()=>sql.close());
  const dir=new URL("../migrations/",import.meta.url);
  const apply=f=>sql.exec(readFileSync(new URL(f,dir),"utf8"));
  for(const file of readdirSync(dir).filter(f=>/^00(?:0\d|10)_.*\.sql$/.test(f)).sort())apply(file);
  const DB={prepare(q){return {first:async()=>sql.prepare(q).get()};}};
  const env={APP_MODE:"sandbox",SANDBOX_FULL_PACKAGE:"YES",SANDBOX_TRANSFER_CHECKOUT:"YES",
    DB,TELEGRAM_BOT_TOKEN:"fixture",TELEGRAM_WEBHOOK_SECRET:"fixture-secret"};
  const read=async()=>await (await worker.fetch(new Request("https://fixture.invalid/health"),env)).json();
  assert.equal((await read()).checks.sandbox_transfer_schema_ready,false);
  apply("0011_sandbox_transfer_tracking.sql");
  assert.equal((await read()).checks.sandbox_transfer_schema_ready,true);
  sql.exec("DROP TRIGGER sandbox_transfer_tracking_after_insert"); // local fixture only
  assert.equal((await read()).checks.sandbox_transfer_schema_ready,false);
});
