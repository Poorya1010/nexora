import { countFa } from "./brand.js";
import { calculateGrossMarginPriceMinor } from "../core/pricing.js";

const STOCK = {
  available: { marker: "🟢", label: "موجود", style: "success", rank: 0 },
  unavailable: { marker: "🔴", label: "موجود نیست", style: "danger", rank: 2 },
  pending: { marker: "⚪", label: "در حال بررسی", rank: 1 }
};

export function plainText(value, maxLength) {
  return Array.from(String(value ?? "").replace(/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g, " ").replace(/\s+/gu, " ").trim())
    .slice(0, maxLength).join("");
}

export function stockInfo(product) {
  const count = product.available_stock;
  if (product.stock_fresh === false || !Number.isSafeInteger(count) || count < 0) {
    return { ...STOCK.pending, key: "pending", detail: STOCK.pending.label };
  }
  if (count === 0) return { ...STOCK.unavailable, key: "unavailable", detail: STOCK.unavailable.label };
  return { ...STOCK.available, key: "available", detail: `${countFa(count)} عدد موجود` };
}

export function catalogOrder(products) {
  return [...products].sort((a, b) => stockInfo(a).rank - stockInfo(b).rank);
}

export function priceView(product, mode, marginBps) {
  if (mode === "sandbox" && Number.isSafeInteger(product.test_cost_minor) && product.test_cost_minor >= 0) {
    const price = calculateGrossMarginPriceMinor(product.test_cost_minor, marginBps);
    return { label: `${countFa(price)} واحد آزمایشی`, short: `${countFa(price)} تست` };
  }
  // Display only an explicitly configured sales price, never a supplier cost.
  const price = plainText(product.manual_price_text, 28);
  const currency = plainText(product.manual_currency, 12);
  return price && currency
    ? { label: `${price} ${currency}`, short: plainText(`${price} ${currency}`, 17) }
    : null;
}

function xml(value) {
  return String(value).replace(/[&<>"']/g, char => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  })[char]);
}

const ICONS = [
  [/chatgpt|gemini|claude|هوش مصنوعی/iu, "spark"],
  [/vpn|proton|express|شبکه/iu, "shield"],
  [/adobe|capcut|edit|طراحی|تدوین/iu, "design"],
  [/duolingo|udemy|آموزش|دوره/iu, "learn"],
  [/music|elevenlabs|pocket|موسیقی|صدا/iu, "audio"]
];

const PATHS = {
  spark: "M12 2l2.8 7.2L22 12l-7.2 2.8L12 22l-2.8-7.2L2 12l7.2-2.8Z",
  shield: "M12 2l8 3v6c0 5-3 8-8 11-5-3-8-6-8-11V5Z M8 12l3 3 5-6",
  design: "M4 20l5-1 11-11-4-4L5 15Z M14 6l4 4",
  learn: "M3 5c4-1 7 0 9 2 2-2 5-3 9-2v14c-4-1-7 0-9 2-2-2-5-3-9-2Z M12 7v14",
  audio: "M3 10v4m4-8v12m5-15v18m5-15v12m4-8v4",
  box: "M4 7l8-4 8 4v10l-8 4-8-4Zm0 0 8 4 8-4m-8 4v10"
};

function cardIcon(product) {
  const hint = `${plainText(product.name, 85)} ${plainText(product.category, 30)}`;
  const kind = ICONS.find(([pattern]) => pattern.test(hint))?.[1] || "box";
  return `<span class="icon"><svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="#dedaff" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="${PATHS[kind]}"/></svg></span>`;
}

export function visualCatalog(products, { page, pageCount, mode }) {
  const css = "body{margin:0;background:#111426;color:#f5f2ff;font-size:14px}main{padding:10px}header{padding:6px 6px 10px}strong{font-size:17px}small{color:#c3bddc}article{display:flex;align-items:center;gap:8px;margin:0 0 6px;padding:7px;border-radius:12px;background:#1f233b;border-right:3px solid #aeb3c7}.available{border-color:#52d69e}.unavailable{border-color:#f58f9e}.icon{display:flex;justify-content:center;align-items:center;flex:0 0 35px;height:35px;border-radius:9px;background:linear-gradient(140deg,#5533a0,#24568c)}.copy{flex:1;min-width:0}.title{font-weight:bold;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.stock{font-size:12px}.available .stock{color:#7bdfb8}.unavailable .stock{color:#ffb1ba}.pending .stock{color:#c3c6d8}.price{color:#e1d7ff;font-size:12px}";
  const cards = products.slice(0, 6).map(product => {
    const status = stockInfo(product);
    return `<article class="${status.key}">${cardIcon(product)}<div class="copy"><div class="title">${xml(plainText(product.name, 60))}</div><div class="stock">${xml(status.detail)}${product.price ? ` <span class="price">· ${xml(product.price.label)}</span>` : ""}</div></div></article>`;
  }).join("");
  return `<style>${css}</style><main dir="rtl"><header><strong>✦ نکسورا | کاتالوگ</strong><br><small>صفحهٔ ${countFa(page + 1)} از ${countFa(pageCount)}${mode === "sandbox" ? " · آزمایشی" : ""}</small></header>${cards}</main>`;
}
