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
  // Do not accept order, product, or customer data in a public notification.
  return [
    `✨ ${BRAND} | گزارش تحویل`,
    "",
    "✅ یک سفارش آزمایشی با موفقیت تحویل شد.",
    "🧪 این پیام صرفاً برای تست است و خرید واقعی ثبت نشده."
  ].join("\n");
}

export function summarizeOrders(orders) {
  const labels = {
    delivered: "تحویل‌شده",
    sandbox_awaiting_test_payment: "منتظر پرداخت آزمایشی",
    sandbox_payment_failed: "پرداخت آزمایشی ناموفق",
    awaiting_payment: "منتظر پرداخت",
    awaiting_review: "در انتظار بررسی",
    pending: "در انتظار پردازش",
    manual_pending: "در انتظار تحویل دستی",
    failed: "ناموفق"
  };
  if (!orders.length) return "📦 سفارش‌های من\n\nهنوز سفارشی ثبت نشده است.";
  return "📦 سفارش‌های من\n\n" + orders.map(order =>
    `• ${order.service_id} | ${labels[order.status] ?? "در حال پیگیری"}\n  کد پیگیری: ${order.id}`
  ).join("\n\n");
}
