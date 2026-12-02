import test from "node:test";
import assert from "node:assert/strict";
import { createPagluClient, PagluApiError } from "../src/integrations/paglu.js";

test("products request sends X-API-Key and parses services", async () => {
  let captured;
  const client = createPagluClient({
    apiKey: "test-key",
    fetchImpl: async (url, init) => {
      captured = { url, init };
      return new Response(JSON.stringify({
        status: "success",
        services: [{ service_id: "x", name: "Test", available_stock: 0 }]
      }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
  });

  const products = await client.getProducts();
  assert.equal(products[0].available_stock, 0);
  assert.equal(captured.init.headers["X-API-Key"], "test-key");
  assert.equal(captured.url, "https://lootpaglu.in/api/v1/products");
});

test("order request sends Idempotency-Key and documented currency", async () => {
  let captured;
  const client = createPagluClient({
    apiKey: "test-key",
    beforeRequest: async () => {},
    fetchImpl: async (url, init) => {
      captured = { url, init };
      return new Response(JSON.stringify({ success: true, order_id: "test-order" }), { status: 200 });
    }
  });

  await client.createOrder({
    serviceId: "Paglu_1",
    quantity: 1,
    currency: "crypto",
    idempotencyKey: "uuid-test"
  });

  assert.equal(captured.init.headers["Idempotency-Key"], "uuid-test");
  assert.deepEqual(JSON.parse(captured.init.body), {
    service_id: "Paglu_1",
    quantity: 1,
    currency: "crypto"
  });
});

test("does not retry or hide supplier rate-limit errors", async () => {
  const client = createPagluClient({
    apiKey: "test-key",
    fetchImpl: async () => new Response(JSON.stringify({ error: "Too many requests" }), { status: 429 })
  });
  await assert.rejects(client.getMe(), (error) => {
    assert.ok(error instanceof PagluApiError);
    assert.equal(error.status, 429);
    return true;
  });
});

test("requires an idempotency key for supplier order creation", () => {
  const client = createPagluClient({ apiKey: "test-key" });
  assert.throws(() => client.createOrder({
    serviceId: "Paglu_1",
    quantity: 1,
    currency: "inr"
  }), /IDEMPOTENCY_KEY_REQUIRED/);
});
