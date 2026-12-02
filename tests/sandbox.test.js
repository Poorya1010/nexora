import test from "node:test";
import assert from "node:assert/strict";
import { SANDBOX_PRODUCTS, createSandboxOrder, createSandboxDelivery } from "../src/core/sandbox.js";

test("sandbox catalog keeps the zero-stock product visible", () => {
  const product = SANDBOX_PRODUCTS.find((item) => item.service_id === "DEMO_VPN_1M");
  assert.ok(product);
  assert.equal(product.available_stock, 0);
});

test("sandbox order can be created only for an available demo product", () => {
  const order = createSandboxOrder({ serviceId: "DEMO_MUSIC_1M", telegramId: "123" });
  assert.equal(order.environment, "sandbox");
  assert.match(order.order_id, /^sandbox_/);
  assert.throws(
    () => createSandboxOrder({ serviceId: "DEMO_VPN_1M", telegramId: "123" }),
    /SANDBOX_OUT_OF_STOCK/
  );
});

test("sandbox delivery uses clearly synthetic codes", () => {
  const delivery = createSandboxDelivery("sandbox_abcdef", 2);
  assert.equal(delivery.length, 2);
  assert.ok(delivery.every((code) => code.startsWith("NEXORA-TEST-")));
});


test("sandbox order supports owner-created manual products without supplier calls", () => {
  const manualProduct = {
    service_id: "MANUAL_CAPCUT1",
    source: "manual",
    available_stock: 3
  };
  const order = createSandboxOrder({
    serviceId: manualProduct.service_id,
    product: manualProduct,
    telegramId: "456"
  });
  assert.equal(order.service_id, "MANUAL_CAPCUT1");
  assert.equal(order.environment, "sandbox");
  assert.throws(
    () => createSandboxOrder({
      serviceId: "MANUAL_EMPTY",
      product: { service_id: "MANUAL_EMPTY", source: "manual", available_stock: 0 },
      telegramId: "456"
    }),
    /SANDBOX_OUT_OF_STOCK/
  );
});
