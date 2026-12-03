export const MAIN_MENU = [
  [{ text: "🛒 خرید محصول" }, { text: "💰 کیف پول من" }],
  [{ text: "📦 سفارش‌های من" }, { text: "🔑 API من" }],
  [{ text: "🎫 پشتیبانی" }, { text: "📢 عضویت در کانال" }],
  [{ text: "🎁 دعوت و کسب اعتبار" }, { text: "📘 راهنمای استفاده" }]
];

export const mainMenuMarkup = {
  keyboard: MAIN_MENU,
  resize_keyboard: true,
  is_persistent: true
};

export function productListMarkup(products) {
  return {
    inline_keyboard: products.slice(0, 30).map((product) => {
      const stock = product.available_stock;
      const marker = stock === null || stock === undefined
        ? "⚪"
        : Number(stock) > 0 ? "🟢" : "🔴";
      return [{
        text: `${marker} ${product.name}`.slice(0, 60),
        callback_data: `product:${product.service_id}`
      }];
    })
  };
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
