/**
 * These are visibly synthetic fixtures. They must never be shown as real
 * supplier products or used by the live order adapter.
 */
export const SANDBOX_PRODUCTS = [
  {
    service_id: "DEMO_MUSIC_1M",
    name: "نمونه آزمایشی اشتراک موسیقی ۱ ماهه",
    available_stock: 5,
    test_cost_minor: 100,
    requires_shein_verification: false,
    prices: { upiPrice: 50, cryptoPrice: 0.5 },
    is_sandbox: true
  },
  {
    service_id: "DEMO_VPN_1M",
    name: "نمونه آزمایشی VPN یک‌ماهه",
    available_stock: 0,
    requires_shein_verification: false,
    prices: { upiPrice: 0, cryptoPrice: 0 },
    is_sandbox: true
  }
];

export function createSandboxOrder({ serviceId, product: suppliedProduct = null, telegramId, quantity = 1 }) {
  const product = suppliedProduct || SANDBOX_PRODUCTS.find((item) => item.service_id === serviceId);
  if (!product || String(product.service_id) !== String(serviceId)) {
    throw new Error("SANDBOX_PRODUCT_NOT_FOUND");
  }
  // In Sandbox, only synthetic fixtures and owner-created manual products may
  // be purchased. A supplier-synced/live product must never enter this path.
  if (product.is_sandbox !== true && product.source !== "manual") {
    throw new Error("SANDBOX_PRODUCT_NOT_ALLOWED");
  }
  if (!Number.isInteger(quantity) || quantity < 1) throw new Error("INVALID_QUANTITY");
  if (!Number.isInteger(Number(product.available_stock)) || Number(product.available_stock) < quantity) {
    throw new Error("SANDBOX_OUT_OF_STOCK");
  }

  return {
    order_id: `sandbox_${crypto.randomUUID()}`,
    service_id: serviceId,
    telegram_id: String(telegramId),
    quantity,
    status: "sandbox_awaiting_test_payment",
    environment: "sandbox",
    products: []
  };
}

export function createSandboxDelivery(orderId, quantity = 1) {
  return Array.from({ length: quantity }, (_, index) => `NEXORA-TEST-${orderId.slice(-6)}-${index + 1}`);
}
