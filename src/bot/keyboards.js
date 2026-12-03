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

export function productListMarkup(products, { page = 0, pageCount = 1 } = {}) {
  const rows = products.map((product) => {
      const stock = product.available_stock;
      const marker = stock === null || stock === undefined
        ? "⚪"
        : Number(stock) > 0 ? "🟢" : "🔴";
      return [{
        text: `${marker} ${product.name}`.slice(0, 60),
        callback_data: `product:${product.service_id}`
      }];
    });
  const nav = [];
  if (page > 0) nav.push({ text: "‹ قبلی", callback_data: `catalog:${page - 1}` });
  if (page + 1 < pageCount) nav.push({ text: "بعدی ›", callback_data: `catalog:${page + 1}` });
  if (nav.length) rows.push(nav);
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
