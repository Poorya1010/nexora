export const BRAND = "NEXORA | نکسورا";
export const CATALOG_PAGE_SIZE = 6;
const digits = new Intl.NumberFormat("fa-IR", { useGrouping: false });

export const countFa = n => digits.format(n);

export function welcomeText(mode) {
  return [
    `[brand] ${BRAND}`,
    "فروشگاه اشتراک‌های دیجیتال و ابزارهای هوش مصنوعی",
    "",
    "موجودی و جزئیات محصول را ببین، سفارش‌هایت را پیگیری کن یا برای پشتیبانی تیکت بزن.",
    ...(mode === "sandbox" ? ["", "🧪 نسخهٔ آزمایشی | هیچ پرداخت یا سفارشی واقعی نیست."] : [])
  ].join("\n");
}

export function previewDeliveryNotice() {
  // The optional test feed must never receive order or customer data.
  return [
    `✦ ${BRAND} | گزارش تحویل`,
    "└─ ✅ یک سفارش آزمایشی تحویل شد",
    "",
    "🧪 گزارش نمونه؛ هیچ خرید واقعی انجام نشده است."
  ].join("\n");
}

const ORDER_STATUS = {
  delivered: "تحویل‌شده",
  sandbox_stars_pending: "منتظر پرداخت آزمایشی Stars",
  sandbox_stars_failed: "پرداخت آزمایشی ناموفق",
  sandbox_stars_stockout_credited: "ناموجود پس از پرداخت؛ اعتبار نمونه برگشت",
  sandbox_stars_expired: "مهلت فاکتور تمام شده",
  sandbox_stars_refunded: "بازپرداخت آزمایشی ثبت شد",
  sandbox_awaiting_test_payment: "منتظر پرداخت آزمایشی",
  sandbox_payment_failed: "پرداخت آزمایشی ناموفق",
  awaiting_payment: "منتظر پرداخت",
  awaiting_review: "در انتظار بررسی",
  pending: "در انتظار پردازش",
  manual_pending: "در انتظار تحویل دستی",
  failed: "ناموفق"
};

export function sandboxReceipt(order, productName, codes = []) {
  return [
    `✦ ${BRAND} | رسید آزمایشی`,
    "",
    `📦 محصول: ${productName}`,
    `📊 وضعیت: ${ORDER_STATUS[order.status] ?? "در حال پیگیری"}`,
    `🔢 تعداد: ${countFa(order.quantity)}`,
    Number.isSafeInteger(order.sale_price_minor)
      ? `💳 مبلغ نمونه: ${countFa(order.sale_price_minor)} واحد آزمایشی`
      : "💳 مبلغ نمونه تعیین نشده است.",
    `🧾 کد پیگیری: ${order.id}`,
    ...(codes.length ? ["", "🔑 کدهای آزمایشی:", ...codes] : []),
    "",
    "🧪 این رسید واقعی نیست و هیچ مبلغی پرداخت نشده است."
  ].join("\n");
}

export function summarizeOrders(orders) {
  if (!orders.length) return "📦 سفارش‌های من\n\nهنوز سفارشی ثبت نشده است.";
  return "📦 سفارش‌های من\n\n" + orders.map(order =>
    `• ${order.service_id} | ${ORDER_STATUS[order.status] ?? "در حال پیگیری"}\n  کد پیگیری: ${order.id}`
  ).join("\n\n");
}
