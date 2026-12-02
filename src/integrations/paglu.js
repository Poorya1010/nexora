export class PagluApiError extends Error {
  constructor(message, { status = 0, payload = null } = {}) {
    super(message);
    this.name = "PagluApiError";
    this.status = status;
    this.payload = payload;
  }
}

export function createPagluClient({
  apiKey,
  baseUrl = "https://lootpaglu.in",
  fetchImpl = fetch,
  beforeRequest = async () => {}
}) {
  if (!apiKey) throw new Error("PAGLU_API_KEY_MISSING");

  async function request(path, { method = "GET", body, idempotencyKey } = {}) {
    await beforeRequest();

    const headers = {
      "X-API-Key": apiKey,
      "Accept": "application/json"
    };
    if (body !== undefined) headers["Content-Type"] = "application/json";
    if (idempotencyKey) headers["Idempotency-Key"] = idempotencyKey;

    const response = await fetchImpl(`${baseUrl}${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body)
    });

    let payload = null;
    try {
      payload = await response.json();
    } catch {
      payload = null;
    }

    if (!response.ok) {
      const message = payload?.error || `PAGLU_HTTP_${response.status}`;
      throw new PagluApiError(message, { status: response.status, payload });
    }
    return payload;
  }

  return {
    getMe() {
      return request("/api/v1/me");
    },
    async getProducts() {
      const result = await request("/api/v1/products");
      if (!Array.isArray(result?.services)) {
        throw new PagluApiError("PAGLU_PRODUCTS_RESPONSE_INVALID", { payload: result });
      }
      return result.services;
    },
    createOrder({ serviceId, quantity, currency, idempotencyKey }) {
      if (!idempotencyKey) throw new Error("IDEMPOTENCY_KEY_REQUIRED");
      if (!["inr", "crypto"].includes(currency)) throw new Error("UNSUPPORTED_SUPPLIER_CURRENCY");
      if (!Number.isInteger(quantity) || quantity < 1) throw new Error("INVALID_QUANTITY");

      return request("/api/v1/order", {
        method: "POST",
        idempotencyKey,
        body: {
          service_id: serviceId,
          quantity,
          currency
        }
      });
    },
    getOrders({ page = 1, limit = 50 } = {}) {
      if (!Number.isInteger(page) || page < 1) throw new Error("INVALID_PAGE");
      if (!Number.isInteger(limit) || limit < 1 || limit > 200) throw new Error("INVALID_LIMIT");
      return request(`/api/v1/orders?page=${page}&limit=${limit}`);
    },
    getOrder(orderId) {
      if (!orderId) throw new Error("ORDER_ID_REQUIRED");
      return request(`/api/v1/order/${encodeURIComponent(orderId)}`);
    },
    getStats() {
      return request("/api/v1/stats");
    }
  };
}
