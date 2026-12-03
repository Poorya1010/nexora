/** Exact pricing for the sandbox-only manual-transfer workflow. No network or transfers. */
const MICROS = 1_000_000n;
const BPS = 10_000n;
const IRR_PER_TOMAN = 10n;
const MAX_INPUT = 10n ** 24n - 1n;
const MAX_RATE_AGE_MS = 24 * 60 * 60 * 1000;
const UTC_ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/;
const NOBITEX_MARKET = "USDTIRT";

export class SandboxTransferPricingError extends Error {
  constructor(code) {
    super(code);
    this.name = "SandboxTransferPricingError";
    this.code = code;
  }
}
function fail(code) { throw new SandboxTransferPricingError(code); }

function integer(value, code, max = MAX_INPUT) {
  let n;
  if (typeof value === "bigint") n = value;
  else if (typeof value === "number" && Number.isSafeInteger(value)) n = BigInt(value);
  else if (typeof value === "string" && /^(0|[1-9]\d{0,23})$/.test(value)) n = BigInt(value);
  else fail(code);
  if (n < 1n || n > max) fail(code);
  return n;
}

const ceilDiv = (n, d) => (n + d - 1n) / d;

function epoch(value) {
  let ms;
  if (typeof value === "number") ms = value;
  else if (typeof value === "string" && UTC_ISO.test(value)) {
    const canonical = value.includes(".") ? value.replace(/\.(\d{1,3})Z$/, (_, ms) => "." + ms.padEnd(3, "0") + "Z") : value.replace(/Z$/, ".000Z");
    ms = Date.parse(canonical);
    if (!Number.isFinite(ms) || new Date(ms).toISOString() !== canonical) fail("TRANSFER_RATE_TIMESTAMP_INVALID");
  } else fail("TRANSFER_RATE_TIMESTAMP_INVALID");
  if (!Number.isSafeInteger(ms) || ms < 1_000_000_000_000 || ms > 9_999_999_999_999) fail("TRANSFER_RATE_TIMESTAMP_INVALID");
  return ms;
}

/** Decimal text or exact whole number only; rounded floating-point USDT is rejected. */
export function parseUsdtMicros(decimal) {
  const validText = typeof decimal === "string" ? decimal
    : typeof decimal === "bigint" || (typeof decimal === "number" && Number.isSafeInteger(decimal)) ? String(decimal) : "";
  const parts = /^(0|[1-9]\d{0,17})(?:\.(\d{1,6}))?$/.exec(validText);
  if (!parts) fail("TRANSFER_COST_INVALID");
  const micro = BigInt(parts[1]) * MICROS + BigInt((parts[2] ?? "").padEnd(6, "0"));
  if (micro < 1n) fail("TRANSFER_COST_INVALID");
  return micro.toString();
}

/**
 * Normalize a dated public Nobitex v3 orderbook. The caller must attest the
 * requested/prefetched market and the source denomination explicitly. Never
 * infer a toman/IRR conversion from the provider's ticker suffix alone.
 * The cheapest valid ask is an indicative replacement-cost input, not a fill.
 */
export function parseNobitexOrderbookRate(payload, {symbol, priceUnit} = {}) {
  if (symbol !== NOBITEX_MARKET || priceUnit !== "IRR" || payload?.status !== "ok")
    fail("TRANSFER_NOBITEX_PAYLOAD_INVALID");
  const book = Object.hasOwn(payload, symbol) ? payload[symbol] : payload;
  if ((book?.symbol !== undefined && book.symbol !== symbol) || !Array.isArray(book?.asks) ||
      book.asks.length === 0 || book.asks.length > 1000) fail("TRANSFER_NOBITEX_PAYLOAD_INVALID");
  const observed = epoch(book.lastUpdate);
  let ask;
  for (const level of book.asks) {
    if (!Array.isArray(level) || level.length !== 2 ||
      typeof level[1] !== "string" || !/^(?:0|[1-9]\d{0,23})(?:\.\d{1,18})?$/.test(level[1]) ||
      !/[1-9]/.test(level[1])) fail("TRANSFER_NOBITEX_PAYLOAD_INVALID");
    const price = integer(level[0], "TRANSFER_NOBITEX_PAYLOAD_INVALID");
    if (ask === undefined || price < ask) ask = price;
  }
  return {source:"nobitex", symbol, priceUnit:"IRR", irrPerUsdt:ask.toString(), observedAt:new Date(observed).toISOString(), reference:"best_ask"};
}

/** Return a JSON-safe, immutable snapshot; cost is per item, invoice is total. */
export function quoteSandboxTransferPrice({
  environment, costUsdtMicros, rate, readOnlyNobitexAuthorized = false,
  stock, stockFresh = true, quantity = 1, marginBps = 2000, roundToman = 1000,
  nowMs = Date.now(), maxRateAgeMs = 300_000
} = {}) {
  if (environment !== "sandbox") fail("TRANSFER_SANDBOX_ONLY");
  if (!Number.isSafeInteger(quantity) || quantity < 1) fail("TRANSFER_QUANTITY_INVALID");
  if (!Number.isSafeInteger(stock) || stock < 0 || stockFresh !== true) fail("TRANSFER_STOCK_UNKNOWN");
  if (stock < quantity) fail("TRANSFER_OUT_OF_STOCK");
  if (!Number.isSafeInteger(marginBps) || marginBps < 0 || marginBps >= 10_000) fail("TRANSFER_MARGIN_INVALID");
  if (rate?.source !== "synthetic" && rate?.source !== "nobitex") fail("TRANSFER_RATE_SOURCE_INVALID");
  if (rate.source === "nobitex" && readOnlyNobitexAuthorized !== true) fail("TRANSFER_NOBITEX_NOT_AUTHORIZED");
  if ((rate.priceUnit !== undefined && rate.priceUnit !== "IRR") ||
    (rate.symbol !== undefined && rate.symbol !== NOBITEX_MARKET)) fail("TRANSFER_RATE_SOURCE_INVALID");
  const observed = epoch(rate.observedAt);
  const now = epoch(nowMs);
  if (!Number.isSafeInteger(maxRateAgeMs) || maxRateAgeMs < 1 || maxRateAgeMs > MAX_RATE_AGE_MS)
    fail("TRANSFER_RATE_MAX_AGE_INVALID");
  if (observed > now) fail("TRANSFER_RATE_FROM_FUTURE");
  if (now - observed > maxRateAgeMs) fail("TRANSFER_RATE_STALE");

  const costMicros = integer(costUsdtMicros, "TRANSFER_COST_INVALID");
  const rateIrr = integer(rate.irrPerUsdt, "TRANSFER_RATE_INVALID");
  const stepToman = integer(roundToman, "TRANSFER_ROUNDING_INVALID", 1_000_000_000n);
  const costNumerator = costMicros * rateIrr * BigInt(quantity);
  // One rounding at the final invoice increment, using the full rational value:
  // (qty × USDT micros × IRR/USDT × 10000) / (1e6 × 10 × (10000 - marginBps)).
  const grossDenominator = MICROS * IRR_PER_TOMAN * (BPS - BigInt(marginBps));
  const invoiceToman = ceilDiv(costNumerator * BPS, grossDenominator * stepToman) * stepToman;
  return Object.freeze({
    formula:"usdt-micros-irr-toman-gross-ceil-v1", environment:"sandbox",
    rateSource:rate.source, rateMode:rate.source === "synthetic" ? "synthetic" : "nobitex_read_only",
    rateObservedAt:new Date(observed).toISOString(), quotedAt:new Date(now).toISOString(),
    rateIrrPerUsdt:rateIrr.toString(), costUsdtMicros:costMicros.toString(),
    totalCostIrrCeil:ceilDiv(costNumerator, MICROS).toString(), quantity, availableStock:stock,
    marginBps, roundToman:stepToman.toString(), invoiceToman:invoiceToman.toString(),
    invoiceIrr:(invoiceToman * IRR_PER_TOMAN).toString()
  });
}
