import { plainText, stockInfo } from "./catalog-view.js";

const styledKey = (text, style) => ({ text, style });

export const MAIN_MENU = [
  [styledKey("🛒 خرید محصول", "danger"), styledKey("💰 کیف پول من", "danger")],
  [styledKey("📦 سفارش‌های من", "success"), styledKey("🔑 API من", "success")],
  [styledKey("🎫 پشتیبانی", "primary"), styledKey("📢 عضویت در کانال", "primary")],
  [styledKey("🎁 دعوت و کسب اعتبار", "success"), styledKey("📘 راهنمای استفاده", "success")]
];

export const mainMenuMarkup = {
  keyboard: MAIN_MENU,
  resize_keyboard: true,
  is_persistent: true
};

export function productListMarkup(products, { page = 0, pageCount = 1, allowVisual = false, visual = false } = {}) {
  const rows = products.flatMap(product => {
    const id = `product:${product.service_id}`;
    if (new TextEncoder().encode(id).length > 64) return [];
    const stock = stockInfo(product);
    const suffix = ` | ${stock.label}${product.price ? ` | ${product.price.short}` : ""}`;
    const name = plainText(product.name, Math.max(12, 57 - Array.from(suffix).length));
    return [[{
      text: `${stock.marker} ${name}${suffix}`,
      callback_data: id,
      ...(stock.style ? { style: stock.style } : {})
    }]];
  });
  const nav = [];
  const prefix = visual ? "catalog:visual:" : "catalog:";
  if (page > 0) nav.push({ text: "‹ قبلی", callback_data: `${prefix}${page - 1}` });
  if (page + 1 < pageCount) nav.push({ text: "بعدی ›", callback_data: `${prefix}${page + 1}` });
  if (nav.length) rows.push(nav);
  if (allowVisual) rows.push([visual
    ? { text: "☰ نمای معمولی", callback_data: `catalog:${page}` }
    : { text: "🖼 نمای تصویری قابل‌فوروارد", callback_data: `catalog:visual:${page}`, style: "primary" }]);
  return { inline_keyboard: rows };
}

export function productDetailsMarkup(serviceId, stock) {
  const rows = [];
  if (Number(stock) > 0) {
    rows.push([{ text: "🛒 ادامه خرید", callback_data: `buy:${serviceId}` }]);
  }
  rows.push([{ text: "↩️ بازگشت به محصولات", callback_data: "products:back" }]);
  return { inline_keyboard: rows };
}

export const adminMenuMarkup = {
  inline_keyboard: [
    [{ text: "📊 وضعیت سیستم", callback_data: "admin:status" }],
    [{ text: "💹 تغییر حاشیه سود", callback_data: "admin:margin" }],
    [{ text: "🎫 تیکت‌های پشتیبانی", callback_data: "admin:tickets" }],
    [{ text: "🧩 مدیریت محصولات", callback_data: "admin:products" }],
    [{ text: "🧾 ثبت سفارش دستی", callback_data: "admin:manualorder" }],
    [{ text: "✨ تنظیم ایموجی‌های ویژه", callback_data: "admin:emoji" }],
    [{ text: "🧪 راهنمای محیط آزمایش", callback_data: "admin:sandbox" }]
  ]
};

export const sandboxAdminMenuMarkup = {
  inline_keyboard: [
    ...adminMenuMarkup.inline_keyboard,
    [{ text: "📣 پیش‌نمایش اعلان تحویل", callback_data: "admin:alertpreview", style: "primary" }]
  ]
};
