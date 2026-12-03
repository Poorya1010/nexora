import { calculateGrossMarginPriceMinor, marginBpsToPercent, parseMarginPercentToBps } from "../core/pricing.js";
import { resolveAppMode } from "../core/mode.js";
import { SANDBOX_PRODUCTS, createSandboxOrder, createSandboxDelivery } from "../core/sandbox.js";
import { createPagluClient } from "../integrations/paglu.js";
import { reserveSupplierSlot } from "../integrations/supplier-rate-limit.js";
import { answerCallbackQuery, getChatMember, getMe, sendMessage, sendWelcomePhoto, sendCatalogWidget } from "../integrations/telegram.js";
import { adminMenuMarkup, sandboxAdminMenuMarkup, mainMenuMarkup, productDetailsMarkup, productListMarkup } from "./keyboards.js";

import { BRAND, CATALOG_PAGE_SIZE, countFa, previewDeliveryNotice, sandboxReceipt, summarizeOrders, welcomeText } from "./brand.js";

import { catalogOrder, plainText, priceView, stockInfo, visualCatalog } from "./catalog-view.js";

const CHANNEL = (env) => env.TELEGRAM_CHANNEL_ID || "@EXORA6";
const sandboxOrderId = (id) => /^sandbox_[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(id);
const privateShopOnly = "برای خرید یا دیدن سفارش‌ها، گفت‌وگوی خصوصی ربات را باز کن.";
const nowIso = () => new Date().toISOString();
const newId = () => crypto.randomUUID();

async function getSetting(db, key, fallback = null) {
  const row = await db.prepare(
    "SELECT setting_value FROM app_settings WHERE setting_key = ?1"
  ).bind(key).first();
  return row?.setting_value ?? fallback;
}

async function setSetting(db, key, value, adminId) {
  await db.prepare(
    `INSERT INTO app_settings(setting_key, setting_value, updated_by, updated_at)
     VALUES (?1, ?2, ?3, ?4)
     ON CONFLICT(setting_key) DO UPDATE SET
       setting_value = excluded.setting_value,
       updated_by = excluded.updated_by,
       updated_at = excluded.updated_at`
  ).bind(key, String(value), String(adminId), nowIso()).run();
}

async function writeAudit(db, adminId, action, targetType = null, targetId = null, details = {}) {
  await db.prepare(
    `INSERT INTO admin_audit_logs(id, admin_telegram_id, action, target_type, target_id, details_json)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6)`
  ).bind(newId(), String(adminId), action, targetType, targetId, JSON.stringify(details)).run();
}

async function ensureUser(db, user) {
  await db.prepare(
    `INSERT INTO users(telegram_id, username, first_name, last_name)
     VALUES (?1, ?2, ?3, ?4)
     ON CONFLICT(telegram_id) DO UPDATE SET
       username = excluded.username,
       first_name = excluded.first_name,
       last_name = excluded.last_name,
       updated_at = ?5`
  ).bind(
    String(user.id),
    user.username || null,
    user.first_name || null,
    user.last_name || null,
    nowIso()
  ).run();
}

function supplierClient(env) {
  return createPagluClient({
    apiKey: env.PAGLU_API_KEY,
    baseUrl: env.PAGLU_API_BASE || "https://lootpaglu.in",
    beforeRequest: () => reserveSupplierSlot(env.DB)
  });
}

function normalizeProduct(product, environment) {
  return {
    service_id: String(product.service_id),
    name: String(product.name || product.service_id),
    display_name: null,
    source: "paglu",
    available_stock: product.available_stock === null || product.available_stock === undefined
      ? null
      : (Number.isInteger(Number(product.available_stock)) && Number(product.available_stock) >= 0
        ? Number(product.available_stock)
        : null),
    stock_fresh: true,
    requires_shein_verification: Boolean(product.requires_shein_verification),
    prices: product.prices || {},
    is_sandbox: environment === "sandbox"
  };
}

async function upsertProducts(db, products, environment) {
  for (const raw of products) {
    const product = normalizeProduct(raw, environment);
    await db.prepare(
      `INSERT INTO products(
        service_id, name, source, available_stock, requires_shein_verification,
        supplier_prices_json, raw_json, visible, stock_fresh, last_synced_at, environment
      ) VALUES (?1, ?2, 'paglu', ?3, ?4, ?5, ?6, 1, 1, ?7, ?8)
      ON CONFLICT(service_id) DO UPDATE SET
        name = excluded.name,
        available_stock = excluded.available_stock,
        requires_shein_verification = excluded.requires_shein_verification,
        supplier_prices_json = excluded.supplier_prices_json,
        raw_json = excluded.raw_json,
        stock_fresh = 1,
        last_synced_at = excluded.last_synced_at,
        updated_at = excluded.last_synced_at
      WHERE products.source = 'paglu'`
    ).bind(
      product.service_id,
      product.name,
      product.available_stock,
      product.requires_shein_verification ? 1 : 0,
      JSON.stringify(product.prices),
      JSON.stringify(raw),
      nowIso(),
      environment
    ).run();
  }
}

function productRowToObject(row) {
  const manual = row.source === "manual";
  const stock = manual ? row.manual_stock : row.available_stock;
  return {
    service_id: row.service_id,
    name: row.display_name || row.name,
    original_name: row.name,
    source: row.source || "paglu",
    category: row.category || null,
    short_description: row.short_description || null,
    description: row.description || null,
    specifications: row.specifications || null,
    duration: row.duration || null,
    delivery_format: row.delivery_format || null,
    how_to_use: row.how_to_use || null,
    warranty_text: row.warranty_text || null,
    terms_text: row.terms_text || null,
    featured: Number(row.featured) === 1,
    featured_text: row.featured_text || null,
    sort_order: Number(row.sort_order || 100),
    manual_price_text: row.manual_price_text || null,
    manual_currency: row.manual_currency || null,
    available_stock: stock === null || stock === undefined ? null : Number(stock),
    stock_fresh: manual || Number(row.stock_fresh) === 1,
    requires_shein_verification: Boolean(row.requires_shein_verification),
    prices: JSON.parse(row.supplier_prices_json || "{}"),
    is_sandbox: row.environment === "sandbox"
  };
}

async function getManualProducts(env) {
  const rows = await env.DB.prepare(
    "SELECT * FROM products WHERE source = 'manual' AND visible = 1 AND environment = ?1 ORDER BY featured DESC, sort_order ASC, name ASC"
  ).bind(resolveAppMode(env)).all();
  return (rows.results || []).map(productRowToObject);
}

async function listProducts(env) {
  const mode = resolveAppMode(env);
  if (mode === "sandbox") {
    const manual = await getManualProducts(env);
    const demo = SANDBOX_PRODUCTS.map((product) => ({ ...product, source: "paglu", stock_fresh: true }));
    return [...demo, ...manual].sort((a, b) => Number(Boolean(b.featured)) - Number(Boolean(a.featured)) || (a.sort_order || 100) - (b.sort_order || 100));
  }

  // Mark the cached API catalog stale before syncing. Manual products are untouched.
  await env.DB.prepare(
    "UPDATE products SET stock_fresh = 0 WHERE source = 'paglu' AND environment = 'live' AND visible = 1"
  ).run();

  try {
    const services = await supplierClient(env).getProducts();
    await upsertProducts(env.DB, services, "live");
  } catch (error) {
    const cached = await env.DB.prepare(
      "SELECT * FROM products WHERE visible = 1 AND environment = 'live' ORDER BY featured DESC, sort_order ASC, name ASC"
    ).all();
    if (!cached.results?.length) throw error;
    return cached.results.map(productRowToObject);
  }

  const rows = await env.DB.prepare(
    "SELECT * FROM products WHERE visible = 1 AND environment = 'live' ORDER BY featured DESC, sort_order ASC, name ASC"
  ).all();
  return (rows.results || []).map(productRowToObject);
}

async function findProduct(env, serviceId) {
  if (resolveAppMode(env) === "sandbox") {
    const demo = SANDBOX_PRODUCTS.find((item) => item.service_id === serviceId);
    if (demo) return { ...demo, source: "paglu", stock_fresh: true };
  }
  const row = await env.DB.prepare(
    "SELECT * FROM products WHERE service_id = ?1 AND visible = 1 AND environment = ?2"
  ).bind(serviceId, resolveAppMode(env)).first();
  return row ? productRowToObject(row) : null;
}


function productMessage(product, price) {
  const sections = [
    `[product] ${product.name}`,
    product.category ? `دسته‌بندی: ${product.category}` : null,
    product.duration ? `📅 مدت: ${product.duration}` : null,
    price ? `💳 قیمت: ${price.label}` : "💳 قیمت فروش هنوز ثبت نشده",
    `📦 وضعیت موجودی: ${stockInfo(product).detail}`,
    product.short_description,
    product.description ? `\n📝 توضیحات\n${product.description}` : null,
    product.specifications ? `\n✨ مشخصات\n${product.specifications}` : null,
    product.delivery_format ? `\n📨 قالب تحویل\n${product.delivery_format}` : null,
    product.how_to_use ? `\n🚀 نحوه استفاده\n${product.how_to_use}` : null,
    product.warranty_text ? `\n🛡️ گارانتی\n${product.warranty_text}` : null,
    product.terms_text ? `\n📋 قوانین و شرایط\n${product.terms_text}` : null,
    product.featured && product.featured_text ? `\n[sparkle] پیشنهاد ویژه\n${product.featured_text}` : null,
    product.is_sandbox ? "\n🧪 این محصول صرفاً نمونه آزمایشی است." : null
  ].filter(Boolean);
  return sections.join("\n");
}

async function isChannelMember(env, userId) {
  const member = await getChatMember(env, CHANNEL(env), userId);
  return ["creator", "administrator", "member"].includes(member.status) ||
    (member.status === "restricted" && member.is_member === true);
}

async function showWelcome(env, chatId) {
  const text = welcomeText(resolveAppMode(env));
  if (env.ASSETS) {
    try {
      const file = await env.ASSETS.fetch(new Request("https://assets.local/nexora-logo.png"));
      if (!file.ok) throw new Error("NEXORA_LOGO_UNAVAILABLE");
      return await sendWelcomePhoto(env, chatId, await file.blob(), text, mainMenuMarkup);
    } catch {
      console.warn("nexora_welcome_photo_unavailable");
    }
  }
  return sendMessage(env, chatId, text, { reply_markup: mainMenuMarkup });
}

async function showProducts(env, chatId, requestedPage = 0, { allowVisual = false, visual = false } = {}) {
  try {
    const products = catalogOrder(await listProducts(env));
    if (!products.length) {
      return await sendMessage(env, chatId, "فعلاً محصولی برای نمایش دریافت نشد.", { reply_markup: mainMenuMarkup });
    }
    const mode = resolveAppMode(env);
    const margin = mode === "sandbox" ? Number(await getSetting(env.DB, "margin_bps", "2000")) : 0;
    const pageCount = Math.ceil(products.length / CATALOG_PAGE_SIZE);
    const page = Math.max(0, Math.min(requestedPage, pageCount - 1));
    const offset = page * CATALOG_PAGE_SIZE;
    const visible = products.slice(offset, offset + CATALOG_PAGE_SIZE)
      .map(product => ({ ...product, price: priceView(product, mode, margin) }));
    if (visual && allowVisual) {
      try {
        return await sendCatalogWidget(
          env, chatId, visualCatalog(visible, { page, pageCount, mode }),
          "✦ برای دیدن جزئیات، دکمهٔ محصول را بزن.",
          productListMarkup(visible, { page, pageCount, allowVisual: true, visual: true })
        );
      } catch {
        console.warn("nexora_catalog_widget_unavailable");
      }
    }
    const lines = visible.map(product => {
      const status = stockInfo(product);
      return `${status.marker} ${plainText(product.name, 95)}${product.featured ? " [sparkle]" : ""}\n   └─ ${status.detail}${product.price ? `  |  ${product.price.label}` : ""}`;
    });
    const featured = page === 0 ? products.filter(p => p.featured && stockInfo(p).key === "available").slice(0, 3) : [];
    const offers = featured.length ? [
      "", "[sparkle] پیشنهاد ویژه",
      ...featured.map(p => `• ${plainText(p.name, 80)}${p.featured_text ? ` | ${plainText(p.featured_text, 95)}` : ""}`)
    ] : [];
    const message = [
      `[brand] ${BRAND}`,
      "[product] کاتالوگ | موجودی و جزئیات",
      ...(mode === "sandbox" ? ["🧪 نسخهٔ آزمایشی | هیچ پرداختی واقعی نیست."] : []),
      `صفحهٔ ${countFa(page + 1)} از ${countFa(pageCount)}`,
      "", lines.join("\n\n"), ...offers, "", "برای دیدن شرایط و شروع خرید، محصول را انتخاب کن."
    ].join("\n");
    return await sendMessage(env, chatId, message, {
      reply_markup: productListMarkup(visible, { page, pageCount, allowVisual })
    });
  } catch {
    return sendMessage(env, chatId, "فعلاً کاتالوگ در دسترس نیست. موجودی یا قیمت حدسی نمایش داده نمی‌شود.", { reply_markup: mainMenuMarkup });
  }
}

async function showProduct(env, chatId, serviceId) {
  const product = await findProduct(env, serviceId);
  if (!product) {
    await sendMessage(env, chatId, "این محصول در فهرست فعلی پیدا نشد.");
    return;
  }
  const mode = resolveAppMode(env);
  const margin = mode === "sandbox" ? Number(await getSetting(env.DB, "margin_bps", "2000")) : 0;
  const canBuy = stockInfo(product).key === "available";
  await sendMessage(
    env,
    chatId,
    productMessage(product, priceView(product, mode, margin)),
    { reply_markup: productDetailsMarkup(serviceId, canBuy ? product.available_stock : 0) }
  );
}

function membershipActions(env, serviceId) {
  const channel = CHANNEL(env);
  const channelButton = /^@[A-Za-z0-9_]+$/.test(channel)
    ? [[{ text: "📢 عضویت در کانال", url: `https://t.me/${channel.slice(1)}` }]]
    : [];
  return {
    inline_keyboard: [
      ...channelButton,
      [{ text: "🔄 بررسی دوبارهٔ عضویت", callback_data: `membership:${serviceId}`, style: "primary" }],
      [{ text: "‹ بازگشت به محصول", callback_data: `product:${serviceId}` }]
    ]
  };
}

async function beginPurchase(env, chatId, userId, serviceId) {
  let member;
  try {
    member = await isChannelMember(env, userId);
  } catch {
    // Don't log a Telegram error body, channel identifier or user data.
    console.warn("nexora_purchase_membership_unavailable");
    return sendMessage(env, chatId,
      "فعلاً نمی‌توانیم عضویت کانال را بررسی کنیم و سفارشی ثبت نشد. کمی بعد دوباره امتحان کن.",
      { reply_markup: membershipActions(env, serviceId) });
  }

  if (!member) {
    return sendMessage(env, chatId, "برای ادامهٔ خرید، عضو کانال شو و بعد «بررسی دوبارهٔ عضویت» را بزن.", {
      reply_markup: membershipActions(env, serviceId)
    });
  }

  let product;
  try {
    // Refresh the supplier catalog immediately before a live purchase.
    if (resolveAppMode(env) === "live") await listProducts(env);
    product = await findProduct(env, serviceId);
  } catch {
    await sendMessage(env, chatId, "موجودی محصول اکنون قابل تأیید نیست؛ خرید متوقف شد.");
    return;
  }
  if (!product || product.stock_fresh === false ||
      !Number.isInteger(Number(product.available_stock)) ||
      Number(product.available_stock) <= 0) {
    await sendMessage(env, chatId, "این محصول موجود نیست یا موجودی تازه و معتبر برای خرید در دسترس نیست.");
    return;
  }

  if (resolveAppMode(env) === "sandbox") {
    const order = createSandboxOrder({ serviceId, product, telegramId: userId, quantity: 1 });
    const marginBps = Number(await getSetting(env.DB, "margin_bps", "2000"));
    // Demo fixtures have explicitly synthetic costs; user-created manual prices are not supplier costs.
    const costMinor = product.test_cost_minor ?? null;
    const salePriceMinor = costMinor === null ? null : calculateGrossMarginPriceMinor(costMinor, marginBps);
    await env.DB.prepare(
      `INSERT INTO orders(
        id, telegram_id, service_id, quantity, currency, idempotency_key,
        status, environment, cost_minor, sale_price_minor, margin_bps, price_snapshot_json
      ) VALUES (?1, ?2, ?3, 1, 'TEST', ?4, ?5, 'sandbox', ?6, ?7, ?8, ?9)`
    ).bind(
      order.order_id, String(userId), serviceId, newId(), order.status,
      costMinor, salePriceMinor, marginBps,
      JSON.stringify({
        mode: "sandbox", synthetic: true, currency: "TEST",
        cost_minor: costMinor, sale_price_minor: salePriceMinor, margin_bps: marginBps,
        formula: "gross_margin_v1", product_name: plainText(product.name, 96)
      })
    ).run();

    const pending = { id: order.order_id, quantity: 1, sale_price_minor: salePriceMinor, status: order.status };
    await sendMessage(env, chatId, sandboxReceipt(pending, plainText(product.name, 96)), {
      reply_markup: sandboxOrderActions(pending)
    });
    return;
  }

  const paymentConfigured = Boolean(
    await getSetting(env.DB, "payment_instructions", "")
  );
  if (!paymentConfigured) {
    await sendMessage(env, chatId, "اطلاعات پرداخت دستی هنوز توسط مدیر تنظیم نشده است؛ سفارش واقعی ثبت نشد.");
    return;
  }

  await sendMessage(env, chatId, "گردش‌کار پرداخت واقعی در مرحله بعد تکمیل می‌شود. فعلاً هیچ سفارش واقعی به تأمین‌کننده ارسال نشده است.");
}

function parsePipeArgs(text, command) {
  return text.slice(command.length).trim().split("|").map((part) => part.trim());
}

function safeManualId(value) {
  const clean = String(value || "").toUpperCase().replace(/[^A-Z0-9_-]/g, "_").slice(0, 36);
  if (!clean || clean.length < 2) throw new Error("شناسه محصول نامعتبر است.");
  return clean.startsWith("MANUAL_") ? clean : `MANUAL_${clean}`;
}

async function adminProductHelp(env, chatId) {
  return sendMessage(env, chatId,
    "🧩 مدیریت کاتالوگ NEXORA\n\n" +
    "/addproduct ID|نام|قیمت|ارز|موجودی|توضیح کوتاه\n" +
    "/editproduct ID|field|value\n" +
    "/hideproduct ID  — مخفی‌کردن\n" +
    "/showproduct ID  — نمایش\n" +
    "/deleteproduct ID  — حذف فقط محصول دستی\n\n" +
    "فیلدهای قابل ویرایش: name, category, short, description, specifications, duration, delivery, howto, warranty, terms, price, currency, stock, featured, featured_text, sort_order\n\n" +
    "نمونه افزودن:\n/addproduct CAPCUT1|کپ‌کات پرو یک‌ماهه|4.5|USDT|3|اکانت خصوصی با گارانتی",
    { reply_markup: adminMenuMarkup }
  );
}

async function addManualProduct(env, chatId, adminId, text) {
  const [rawId, name, price, currency, rawStock, shortDescription] = parsePipeArgs(text, "/addproduct");
  if (!rawId || !name || !price || !currency || rawStock === undefined || !shortDescription) {
    return sendMessage(env, chatId, "فرمت ناقص است.\n/addproduct ID|نام|قیمت|ارز|موجودی|توضیح کوتاه");
  }
  const id = safeManualId(rawId);
  const stock = Number(rawStock);
  if (!Number.isInteger(stock) || stock < 0) return sendMessage(env, chatId, "موجودی باید عدد صحیح صفر یا بیشتر باشد.");
  if (!/^\d+(?:[.,]\d{1,8})?$/.test(price)) return sendMessage(env, chatId, "قیمت نامعتبر است؛ مانند 4.5 یا 120000.");
  const environment = resolveAppMode(env);
  try {
    await env.DB.prepare(
      `INSERT INTO products(
        service_id, name, display_name, source, available_stock, manual_stock,
        manual_price_text, manual_currency, short_description, visible, stock_fresh,
        environment, sort_order
      ) VALUES (?1, ?2, ?2, 'manual', ?3, ?3, ?4, ?5, ?6, 1, 1, ?7, 100)`
    ).bind(id, name, stock, price.replace(",", "."), currency.toUpperCase(), shortDescription, environment).run();
    await writeAudit(env.DB, adminId, "product.manual.created", "product", id, { environment, stock });
    return sendMessage(env, chatId, `محصول دستی «${name}» با شناسه ${id} در محیط ${environment} ساخته شد.`);
  } catch (error) {
    return sendMessage(env, chatId, "ساخت محصول انجام نشد؛ احتمالاً این شناسه قبلاً استفاده شده است.");
  }
}

async function editProduct(env, chatId, adminId, text) {
  const [id, field, ...valueParts] = parsePipeArgs(text, "/editproduct");
  const value = valueParts.join("|");
  if (!id || !field || value === "") return sendMessage(env, chatId, "فرمت: /editproduct ID|field|value");
  const columns = {
    name: "display_name", category: "category", short: "short_description",
    description: "description", specifications: "specifications", duration: "duration",
    delivery: "delivery_format", howto: "how_to_use", warranty: "warranty_text",
    terms: "terms_text", price: "manual_price_text", currency: "manual_currency",
    featured_text: "featured_text"
  };
  let column = columns[field];
  let parsed = value;
  if (field === "featured") {
    column = "featured";
    if (!["on", "off", "1", "0"].includes(value.toLowerCase())) return sendMessage(env, chatId, "featured باید on یا off باشد.");
    parsed = ["on", "1"].includes(value.toLowerCase()) ? 1 : 0;
  }
  if (field === "sort_order") {
    column = "sort_order";
    parsed = Number(value);
    if (!Number.isInteger(parsed)) return sendMessage(env, chatId, "sort_order باید عدد صحیح باشد.");
  }
  if (field === "stock") {
    const stock = Number(value);
    if (!Number.isInteger(stock) || stock < 0) return sendMessage(env, chatId, "موجودی باید عدد صحیح صفر یا بیشتر باشد.");
    const product = await env.DB.prepare("SELECT source FROM products WHERE service_id = ?1 AND environment = ?2").bind(id, resolveAppMode(env)).first();
    if (!product) return sendMessage(env, chatId, "محصول پیدا نشد.");
    if (product.source !== "manual") return sendMessage(env, chatId, "موجودی محصول Paglu باید از API تأمین‌کننده دریافت شود؛ موجودی API را دستی override نمی‌کنیم.");
    await env.DB.prepare("UPDATE products SET manual_stock = ?1, available_stock = ?1, updated_at = ?2 WHERE service_id = ?3 AND environment = ?4")
      .bind(stock, nowIso(), id, resolveAppMode(env)).run();
    await writeAudit(env.DB, adminId, "product.stock.updated", "product", id, { stock });
    return sendMessage(env, chatId, `موجودی ${id} به ${stock} تغییر کرد.`);
  }
  if (!column) return sendMessage(env, chatId, "فیلد ناشناخته است. از /producthelp استفاده کن.");
  await env.DB.prepare(`UPDATE products SET ${column} = ?1, updated_at = ?2 WHERE service_id = ?3 AND environment = ?4`)
    .bind(parsed, nowIso(), id, resolveAppMode(env)).run();
  await writeAudit(env.DB, adminId, "product.updated", "product", id, { field });
  return sendMessage(env, chatId, `فیلد ${field} برای محصول ${id} به‌روزرسانی شد.`);
}

async function setProductVisibility(env, chatId, adminId, id, visible) {
  if (!id) return sendMessage(env, chatId, "شناسه محصول را وارد کن.");
  const result = await env.DB.prepare(
    "UPDATE products SET visible = ?1, updated_at = ?2 WHERE service_id = ?3 AND environment = ?4"
  ).bind(visible ? 1 : 0, nowIso(), id, resolveAppMode(env)).run();
  if (!Number(result.meta?.changes || 0)) return sendMessage(env, chatId, "محصول پیدا نشد.");
  await writeAudit(env.DB, adminId, visible ? "product.shown" : "product.hidden", "product", id);
  return sendMessage(env, chatId, visible ? "محصول دوباره نمایش داده می‌شود." : "محصول از کاتالوگ مخفی شد.");
}

async function deleteManualProduct(env, chatId, adminId, id) {
  if (!id) return sendMessage(env, chatId, "شناسه محصول را وارد کن.");
  const result = await env.DB.prepare(
    "DELETE FROM products WHERE service_id = ?1 AND source = 'manual' AND environment = ?2"
  ).bind(id, resolveAppMode(env)).run();
  if (!Number(result.meta?.changes || 0)) return sendMessage(env, chatId, "محصول دستی پیدا نشد؛ محصولات Paglu از این دستور حذف نمی‌شوند.");
  await writeAudit(env.DB, adminId, "product.manual.deleted", "product", id);
  return sendMessage(env, chatId, "محصول دستی حذف شد.");
}

async function createManualOrder(env, chatId, adminId, text) {
  const [targetId, title, amount, currency, ...noteParts] = parsePipeArgs(text, "/manualorder");
  const note = noteParts.join("|");
  if (!targetId || !title || !amount || !currency) {
    return sendMessage(env, chatId, "فرمت: /manualorder TELEGRAM_ID|عنوان سفارش|مبلغ|ارز|یادداشت اختیاری");
  }
  if (!/^\d+(?:[.,]\d{1,8})?$/.test(amount)) return sendMessage(env, chatId, "مبلغ نامعتبر است.");
  const orderId = `manual_${newId()}`;
  const environment = resolveAppMode(env);
  await env.DB.prepare(
    "INSERT OR IGNORE INTO users(telegram_id, status) VALUES (?1, 'active')"
  ).bind(String(targetId)).run();
  await env.DB.prepare(
    `INSERT INTO orders(
      id, telegram_id, service_id, quantity, currency, sale_price_minor,
      price_snapshot_json, idempotency_key, status, environment
    ) VALUES (?1, ?2, 'MANUAL_ORDER', 1, ?3, NULL, ?4, ?5, 'manual_pending', ?6)`
  ).bind(
    orderId, String(targetId), currency.toUpperCase(),
    JSON.stringify({ manual: true, title, amount_text: amount.replace(",", "."), note, created_by: String(adminId) }),
    newId(), environment
  ).run();
  await writeAudit(env.DB, adminId, "order.manual.created", "order", orderId, { targetId, currency });
  await sendMessage(env, chatId, `سفارش دستی ${orderId} ثبت شد. وضعیت: در انتظار اقدام مدیر.`);
  try {
    await sendMessage(env, targetId, `[brand] سفارش اختصاصی برای شما ثبت شد.\nعنوان: ${title}\nمبلغ: ${amount} ${currency.toUpperCase()}\nوضعیت: در انتظار تکمیل توسط پشتیبانی${note ? `\nتوضیح: ${note}` : ""}`);
  } catch {
    await sendMessage(env, chatId, "سفارش ذخیره شد، اما پیام به مشتری ارسال نشد. ممکن است مشتری هنوز ربات را Start نکرده باشد.");
  }
}

async function deliverManualOrder(env, chatId, adminId, text) {
  const separator = text.indexOf("|");
  if (separator < 0) return sendMessage(env, chatId, "فرمت: /deliverorder ORDER_ID|متن یا کد تحویل");
  const orderId = text.slice("/deliverorder".length, separator).trim();
  const delivery = text.slice(separator + 1).trim();
  if (!orderId || !delivery) return sendMessage(env, chatId, "شناسه سفارش و متن تحویل الزامی است.");
  const order = await env.DB.prepare(
    "SELECT * FROM orders WHERE id = ?1 AND environment = ?2 AND status = 'manual_pending'"
  ).bind(orderId, resolveAppMode(env)).first();
  if (!order) return sendMessage(env, chatId, "سفارش دستی در انتظار تحویل پیدا نشد.");
  try {
    await sendMessage(env, order.telegram_id, `[shield] تحویل سفارش ${orderId}\n\n${delivery}`);
  } catch {
    return sendMessage(env, chatId, "ارسال به مشتری ناموفق بود؛ وضعیت سفارش تغییر نکرد.");
  }
  await env.DB.prepare(
    "UPDATE orders SET status = 'delivered', delivered_products_json = ?1, updated_at = ?2 WHERE id = ?3 AND environment = ?4"
  ).bind(JSON.stringify([delivery]), nowIso(), orderId, resolveAppMode(env)).run();
  await writeAudit(env.DB, adminId, "order.manual.delivered", "order", orderId);
  return sendMessage(env, chatId, `تحویل سفارش ${orderId} ثبت شد.`);
}

async function setPremiumEmoji(env, chatId, adminId, text) {
  const [role, emojiId] = parsePipeArgs(text, "/setemoji");
  const roles = ["brand", "sparkle", "product", "available", "unavailable", "premium", "lightning", "shield"];
  if (!roles.includes(role) || !/^\d{5,30}$/.test(emojiId || "")) {
    return sendMessage(env, chatId, "فرمت: /setemoji role|custom_emoji_id\nنقش‌ها: " + roles.join(", "));
  }
  await setSetting(env.DB, `emoji_${role}`, emojiId, adminId);
  await writeAudit(env.DB, adminId, "emoji.custom_id.updated", "app_setting", `emoji_${role}`);
  const premiumStatus = env.TELEGRAM_OWNER_PREMIUM === "YES"
    ? "پیش‌نیاز Premium مالک فعال اعلام شده است."
    : "شناسه ذخیره شد، اما تا تأیید Premium بودن مالک، پیام‌ها از ایموجی استاندارد استفاده می‌کنند.";
  return sendMessage(env, chatId, `شناسه ایموجی ${role} ذخیره شد.\n${premiumStatus}`);
}

async function adminEmojiHelp(env, chatId) {
  return sendMessage(env, chatId,
    "✨ تنظیم ایموجی‌های اختصاصی\n\n/setemoji brand|CUSTOM_EMOJI_ID\nنقش‌های مجاز: brand, sparkle, product, available, unavailable, premium, lightning, shield\n\nبرای ارسال Custom Emoji در پیام خصوصی ربات، مالک ربات باید Telegram Premium داشته باشد و شناسه واقعی ایموجی از بسته تلگرام ثبت شود. در غیر این صورت Unicode fallback نمایش داده می‌شود.",
    { reply_markup: adminMenuMarkup }
  );
}

async function adminTickets(env, chatId, text = "/tickets") {
  const mode = resolveAppMode(env);
  const [command, rest = ""] = text.match(/^(\S+)\s*([\s\S]*)$/u)?.slice(1) ?? [];
  if (command === "/tickets") {
    const { results = [] } = await env.DB.prepare(
      "SELECT id, status FROM tickets WHERE environment = ?1 AND status != 'closed' ORDER BY updated_at DESC LIMIT 10"
    ).bind(mode).all();
    const lines = results.map(row => `• ${row.id} | ${row.status}`);
    return sendMessage(env, chatId, [
      "🎫 ۱۰ تیکت باز اخیر", ...lines,
      ...(lines.length ? [] : ["تیکت بازی وجود ندارد."]),
      "", "مشاهده: /ticket ID", "پاسخ: /replyticket ID|متن", "بستن: /closeticket ID"
    ].join("\n"));
  }

  const separator = rest.indexOf("|");
  const ticketId = (separator < 0 ? rest : rest.slice(0, separator)).trim();
  if (!/^[\da-f-]{36}$/iu.test(ticketId)) return sendMessage(env, chatId, "شناسهٔ تیکت را بررسی کن.");
  const ticket = await env.DB.prepare(
    "SELECT id, telegram_id, status FROM tickets WHERE id = ?1 AND environment = ?2"
  ).bind(ticketId, mode).first();
  if (!ticket) return sendMessage(env, chatId, "تیکت در این محیط پیدا نشد.");
  if (command === "/ticket") {
    const { results = [] } = await env.DB.prepare(
      "SELECT sender_telegram_id, message_text, telegram_file_id FROM ticket_messages WHERE ticket_id = ?1 ORDER BY created_at DESC, rowid DESC LIMIT 5"
    ).bind(ticket.id).all();
    const body = results.reverse().map(row => {
      const sender = String(row.sender_telegram_id) === String(ticket.telegram_id) ? "کاربر" : "پشتیبانی";
      const excerpt = (row.message_text || "").slice(0, 550);
      return `${sender}: ${excerpt || "بدون متن"}${row.telegram_file_id ? " [پیوست ثبت شده]" : ""}`;
    }).join("\n");
    return sendMessage(env, chatId, `🎫 ${ticket.id} | ${ticket.status}\n\n${body || "هنوز پیامی ثبت نشده."}`);
  }
  if (ticket.status === "closed") return sendMessage(env, chatId, "این تیکت بسته است.");
  if (command === "/closeticket") {
    await env.DB.prepare(
      "UPDATE tickets SET status = 'closed', updated_at = ?1 WHERE id = ?2 AND environment = ?3"
    ).bind(nowIso(), ticket.id, mode).run();
    return sendMessage(env, chatId, "تیکت بسته شد.");
  }

  const reply = separator < 0 ? "" : rest.slice(separator + 1).trim();
  if (!reply || reply.length > 2000) return sendMessage(env, chatId, "متن پاسخ باید ۱ تا ۲۰۰۰ نویسه باشد.");
  try {
    await sendMessage(env, ticket.telegram_id, `🎫 پاسخ پشتیبانی نکسورا\nتیکت: ${ticket.id}\n\n${reply}`);
  } catch {
    return sendMessage(env, chatId, "پاسخ نرسید؛ وضعیت تیکت تغییر نکرد.");
  }
  await env.DB.batch([
    env.DB.prepare(
      "INSERT INTO ticket_messages(id, ticket_id, sender_telegram_id, message_text) VALUES (?1, ?2, ?3, ?4)"
    ).bind(newId(), ticket.id, String(env.ADMIN_TELEGRAM_ID), reply),
    env.DB.prepare(
      "UPDATE tickets SET status = 'waiting_user', updated_at = ?1 WHERE id = ?2 AND environment = ?3 AND status != 'closed'"
    ).bind(nowIso(), ticket.id, mode)
  ]);
  return sendMessage(env, chatId, "پاسخ برای کاربر ارسال و در تیکت ثبت شد.");
}

function sandboxOrderActions(order) {
  const buttons = order.status === "sandbox_awaiting_test_payment"
    ? [
        [{ text: "🧪 شبیه‌سازی پرداخت موفق", callback_data: `testpay:${order.id}`, style: "success" }],
        [{ text: "🧪 شبیه‌سازی پرداخت ناموفق", callback_data: `testfail:${order.id}`, style: "danger" }]
      ]
    : [];
  return { inline_keyboard: [...buttons, [{ text: "📦 سفارش‌های من", callback_data: "orders:list" }]] };
}

function sandboxProductName(order) {
  let name;
  try { name = JSON.parse(order.price_snapshot_json)?.product_name; } catch {}
  return plainText(name, 96)
    || SANDBOX_PRODUCTS.find(item => item.service_id === order.service_id)?.name
    || plainText(order.service_id, 96);
}

function sandboxCodes(order) {
  if (order.status !== "delivered") return [];
  try {
    const list = JSON.parse(order.delivered_products_json);
    return Array.isArray(list) ? list.filter(code =>
      typeof code === "string" && /^NEXORA-TEST-[0-9a-f]{6}-[0-9]+$/.test(code)
    ).slice(0, 20) : [];
  } catch { return []; }
}

async function sandboxReceiptOrder(env, orderId, userId) {
  if (resolveAppMode(env) !== "sandbox" || !sandboxOrderId(orderId)) return null;
  return env.DB.prepare(
    `SELECT id, service_id, quantity, sale_price_minor, status, price_snapshot_json, delivered_products_json
     FROM orders WHERE id = ?1 AND telegram_id = ?2 AND environment = 'sandbox'`
  ).bind(orderId, String(userId)).first();
}

async function showOwnOrders(env, chatId, userId) {
  const mode = resolveAppMode(env);
  const result = await env.DB.prepare(
    `SELECT id, service_id, status FROM orders WHERE telegram_id = ?1 AND environment = ?2
     ORDER BY created_at DESC, rowid DESC LIMIT 10`
  ).bind(String(userId), mode).all();
  const orders = result.results || [];
  const buttons = mode === "sandbox" ? orders.filter(order => sandboxOrderId(order.id)).map(order =>
    [{ text: `🧾 رسید ${order.id.slice(-8)}`, callback_data: `receipt:${order.id}` }]
  ) : [];
  return sendMessage(env, chatId, summarizeOrders(orders), {
    reply_markup: buttons.length ? { inline_keyboard: buttons } : mainMenuMarkup
  });
}

function showAlertPreview(env, chatId) {
  // Destination is the current private chat, never the configured alert channel.
  // Preview and optional test posting use the same static, synthetic template.
  return sendMessage(env, chatId, previewDeliveryNotice());
}

async function handleCallback(env, query) {
  const data = String(query.data || "");
  const chatId = query.message?.chat?.id;
  const userId = query.from?.id;
  await answerCallbackQuery(env, query.id).catch(() => {});

  const allowVisual = query.message?.chat?.type === "private";
  if (data === "products:back") return showProducts(env, chatId, 0, { allowVisual });
  if (/^catalog:visual:[0-9]{1,6}$/.test(data)) return showProducts(env, chatId, Number(data.slice(15)), { allowVisual, visual: true });
  if (/^catalog:[0-9]{1,6}$/.test(data)) return showProducts(env, chatId, Number(data.slice(8)), { allowVisual });

  if (data.startsWith("product:")) {
    return showProduct(env, chatId, data.slice("product:".length));
  }

  if (data.startsWith("buy:") || data.startsWith("membership:")) {
    if (!allowVisual) return sendMessage(env, chatId, privateShopOnly);
    return beginPurchase(env, chatId, userId, data.slice(data.indexOf(":") + 1));
  }

  if (data === "orders:list") {
    if (!allowVisual) return sendMessage(env, chatId, privateShopOnly);
    return showOwnOrders(env, chatId, userId);
  }

  if (data.startsWith("receipt:") || data.startsWith("testpay:") || data.startsWith("testfail:")) {
    if (!allowVisual) return sendMessage(env, chatId, privateShopOnly);
    if (resolveAppMode(env) !== "sandbox") {
      return sendMessage(env, chatId, "این عملیات فقط در محیط آزمایشی مجاز است.");
    }
    const failed = data.startsWith("testfail:");
    const orderId = data.slice(data.indexOf(":") + 1);
    const order = await sandboxReceiptOrder(env, orderId, userId);
    if (!order) return sendMessage(env, chatId, "سفارش آزمایشی پیدا نشد.");

    if (data.startsWith("receipt:")) {
      return sendMessage(env, chatId, sandboxReceipt(order, sandboxProductName(order), sandboxCodes(order)), {
        reply_markup: sandboxOrderActions(order)
      });
    }

    const delivery = failed ? null : createSandboxDelivery(orderId, order.quantity);
    const result = await env.DB.prepare(
      `UPDATE orders SET status = ?1, delivered_products_json = ?2, updated_at = ?3
       WHERE id = ?4 AND telegram_id = ?5 AND environment = 'sandbox'
       AND status = 'sandbox_awaiting_test_payment'`
    ).bind(
      failed ? "sandbox_payment_failed" : "delivered",
      delivery === null ? null : JSON.stringify(delivery), nowIso(), orderId, String(userId)
    ).run();
    if (!Number(result.meta?.changes || 0)) {
      return sendMessage(env, chatId, "نتیجهٔ این سفارش آزمایشی قبلاً ثبت شده است.", {
        reply_markup: { inline_keyboard: [[{ text: "🧾 دیدن رسید", callback_data: `receipt:${orderId}` }]] }
      });
    }
    const finalOrder = { ...order, status: failed ? "sandbox_payment_failed" : "delivered" };
    const receipt = sandboxReceipt(finalOrder, sandboxProductName(order), delivery ?? []);
    const reply = await sendMessage(env, chatId, receipt, { reply_markup: sandboxOrderActions(finalOrder) });
    if (failed) return reply;
    const alerts = env.SANDBOX_ALERTS_CHAT_ID;
    if (env.SANDBOX_ALERTS_ENABLED === "YES" && typeof alerts === "string" && /^-100[0-9]+$/.test(alerts)) {
      try {
        await sendMessage(env, alerts, previewDeliveryNotice());
      } catch {
        console.warn("nexora_sandbox_test_notice_unavailable");
      }
    }
    return reply;
  }

  if (data === "admin:alertpreview") {
    if (!allowVisual || String(chatId) !== String(userId) ||
        String(userId) !== String(env.ADMIN_TELEGRAM_ID || "") || resolveAppMode(env) !== "sandbox") return;
    return showAlertPreview(env, chatId);
  }

  if (data === "admin:tickets") {
    if (query.message?.chat?.type !== "private" || String(userId) !== String(env.ADMIN_TELEGRAM_ID || "")) return;
    return adminTickets(env, chatId);
  }

  if (data === "admin:products" || data === "admin:manualorder" || data === "admin:emoji") {
    if (String(userId) !== String(env.ADMIN_TELEGRAM_ID || "")) return sendMessage(env, chatId, "دسترسی غیرمجاز.");
    if (data === "admin:tickets") {
    if (query.message?.chat?.type !== "private" || String(userId) !== String(env.ADMIN_TELEGRAM_ID || "")) return;
    return adminTickets(env, chatId);
  }

  if (data === "admin:products") return adminProductHelp(env, chatId);
    if (data === "admin:manualorder") return sendMessage(env, chatId, "برای ثبت سفارش دستی:\n/manualorder TELEGRAM_ID|عنوان سفارش|مبلغ|ارز|یادداشت اختیاری\n\nبرای تحویل:\n/deliverorder ORDER_ID|متن تحویل");
    return adminEmojiHelp(env, chatId);
  }

  if (data === "admin:status" || data === "admin:sandbox" || data === "admin:margin") {
    if (String(userId) !== String(env.ADMIN_TELEGRAM_ID || "")) {
      return sendMessage(env, chatId, "دسترسی غیرمجاز.");
    }
    if (data === "admin:margin") {
      const bps = Number(await getSetting(env.DB, "margin_bps", "2000"));
      return sendMessage(env, chatId, `حاشیه سود واقعی فعلی: ${marginBpsToPercent(bps)}٪\nبرای تغییر از دستور /setmargin 20 استفاده کن.`);
    }
    if (data === "admin:sandbox") {
      return sendMessage(env, chatId, "محیط آزمایش از تنظیم APP_MODE=sandbox فعال می‌شود. سفارش، پرداخت و تحویل آزمایشی به سرویس واقعی وصل نمی‌شوند.");
    }
    return sendMessage(env, chatId, `وضعیت: ${resolveAppMode(env)}\nحالت تعمیر: ${await getSetting(env.DB, "maintenance_mode", "false")}`);
  }
}

async function handleMessage(env, message) {
  const chatId = message.chat.id;
  const user = message.from;
  const userId = String(user.id);
  const text = String(message.text || "").trim();

  await ensureUser(env.DB, user);

  if (text === "/start" || text === "/start nexora") return showWelcome(env, chatId);

  // This generic sample can be previewed without granting admin access.
  if (text === "/alertpreview") {
    if (resolveAppMode(env) !== "sandbox" || message.chat.type !== "private" || String(chatId) !== userId) return;
    return showAlertPreview(env, chatId);
  }

  if (text === "/admin") {
    if (userId !== String(env.ADMIN_TELEGRAM_ID || "")) {
      return sendMessage(env, chatId, "دسترسی غیرمجاز.");
    }
    const previewAvailable = resolveAppMode(env) === "sandbox" && message.chat.type === "private";
    return sendMessage(env, chatId, "پنل مدیریت NEXORA", {
      reply_markup: previewAvailable ? sandboxAdminMenuMarkup : adminMenuMarkup
    });
  }

  if (/^\/(tickets|ticket|replyticket|closeticket)(?:\s|$)/u.test(text)) {
    if (message.chat.type !== "private" || userId !== String(env.ADMIN_TELEGRAM_ID || "")) {
      return sendMessage(env, chatId, "مدیریت تیکت فقط در گفت‌وگوی خصوصی مدیر در دسترس است.");
    }
    return adminTickets(env, chatId, text);
  }

  if (text === "/producthelp") {
    if (userId !== String(env.ADMIN_TELEGRAM_ID || "")) return sendMessage(env, chatId, "دسترسی غیرمجاز.");
    return adminProductHelp(env, chatId);
  }
  if (text.startsWith("/addproduct ")) {
    if (userId !== String(env.ADMIN_TELEGRAM_ID || "")) return sendMessage(env, chatId, "دسترسی غیرمجاز.");
    return addManualProduct(env, chatId, userId, text);
  }
  if (text.startsWith("/editproduct ")) {
    if (userId !== String(env.ADMIN_TELEGRAM_ID || "")) return sendMessage(env, chatId, "دسترسی غیرمجاز.");
    return editProduct(env, chatId, userId, text);
  }
  if (text.startsWith("/hideproduct ")) {
    if (userId !== String(env.ADMIN_TELEGRAM_ID || "")) return sendMessage(env, chatId, "دسترسی غیرمجاز.");
    return setProductVisibility(env, chatId, userId, text.slice("/hideproduct".length).trim(), false);
  }
  if (text.startsWith("/showproduct ")) {
    if (userId !== String(env.ADMIN_TELEGRAM_ID || "")) return sendMessage(env, chatId, "دسترسی غیرمجاز.");
    return setProductVisibility(env, chatId, userId, text.slice("/showproduct".length).trim(), true);
  }
  if (text.startsWith("/deleteproduct ")) {
    if (userId !== String(env.ADMIN_TELEGRAM_ID || "")) return sendMessage(env, chatId, "دسترسی غیرمجاز.");
    return deleteManualProduct(env, chatId, userId, text.slice("/deleteproduct".length).trim());
  }
  if (text.startsWith("/manualorder ")) {
    if (userId !== String(env.ADMIN_TELEGRAM_ID || "")) return sendMessage(env, chatId, "دسترسی غیرمجاز.");
    return createManualOrder(env, chatId, userId, text);
  }
  if (text.startsWith("/deliverorder ")) {
    if (userId !== String(env.ADMIN_TELEGRAM_ID || "")) return sendMessage(env, chatId, "دسترسی غیرمجاز.");
    return deliverManualOrder(env, chatId, userId, text);
  }
  if (text.startsWith("/setemoji ")) {
    if (userId !== String(env.ADMIN_TELEGRAM_ID || "")) return sendMessage(env, chatId, "دسترسی غیرمجاز.");
    return setPremiumEmoji(env, chatId, userId, text);
  }
  if (text === "/emojihelp") {
    if (userId !== String(env.ADMIN_TELEGRAM_ID || "")) return sendMessage(env, chatId, "دسترسی غیرمجاز.");
    return adminEmojiHelp(env, chatId);
  }

  if (text.startsWith("/setmargin")) {
    if (userId !== String(env.ADMIN_TELEGRAM_ID || "")) {
      return sendMessage(env, chatId, "دسترسی غیرمجاز.");
    }
    const value = text.split(/\s+/)[1];
    if (value === undefined) {
      return sendMessage(env, chatId, "روش استفاده: /setmargin 20");
    }
    try {
      const bps = parseMarginPercentToBps(value);
      await setSetting(env.DB, "margin_bps", bps, userId);
      await writeAudit(env.DB, userId, "margin.updated", "app_setting", "margin_bps", { margin_bps: bps });
      return sendMessage(env, chatId, `حاشیه سود واقعی به ${marginBpsToPercent(bps)}٪ تغییر کرد. این مقدار روی سفارش‌های جدید اعمال می‌شود.`);
    } catch {
      return sendMessage(env, chatId, "درصد نامعتبر است. عددی از ۰ تا کمتر از ۱۰۰ با حداکثر دو رقم اعشار وارد کن.");
    }
  }

  if (text === "🛒 خرید محصول") return showProducts(env, chatId, 0, { allowVisual: message.chat.type === "private" });

  if (text === "💰 کیف پول من") {
    const row = await env.DB.prepare(
      `SELECT
        COALESCE(SUM(CASE WHEN entry_type = 'credit' THEN amount_minor ELSE -amount_minor END), 0) AS balance
       FROM wallet_ledger WHERE telegram_id = ?1 AND environment = ?2`
    ).bind(userId, resolveAppMode(env)).first();
    return sendMessage(env, chatId, `موجودی اعتباری: ${row?.balance ?? 0} واحد خرد\nواحد پول و نمایش نهایی هنوز باید تنظیم شود.`, { reply_markup: mainMenuMarkup });
  }

  if (text === "📦 سفارش‌های من") {
    if (message.chat.type !== "private") return sendMessage(env, chatId, privateShopOnly);
    return showOwnOrders(env, chatId, userId);
  }

  if (text === "🎫 پشتیبانی" || text === "/paysupport") {
    if (message.chat.type !== "private") return sendMessage(env, chatId, "برای پشتیبانی در گفت‌وگوی خصوصی ربات پیام بده.");
    const existing = await env.DB.prepare(
      "SELECT id FROM tickets WHERE telegram_id = ?1 AND environment = ?2 AND status != 'closed' ORDER BY updated_at DESC LIMIT 1"
    ).bind(userId, resolveAppMode(env)).first();
    if (existing) return sendMessage(env, chatId, `تیکت باز شما: ${existing.id}\nپیامت را همین‌جا بفرست.`, { reply_markup: mainMenuMarkup });
    const ticketId = newId();
    await env.DB.prepare(
      "INSERT INTO tickets(id, telegram_id, subject, status, environment) VALUES (?1, ?2, 'درخواست پشتیبانی', 'open', ?3)"
    ).bind(ticketId, userId, resolveAppMode(env)).run();
    return sendMessage(env, chatId, `تیکت شما با شناسه ${ticketId} ایجاد شد. پیام بعدی‌ات را ارسال کن تا به تیکت متصل شود.`, { reply_markup: mainMenuMarkup });
  }

  if (text === "📢 عضویت در کانال") {
    return sendMessage(env, chatId, `کانال رسمی:\nhttps://t.me/${CHANNEL(env).replace("@", "")}`, { reply_markup: mainMenuMarkup });
  }

  if (text === "🔑 API من") {
    return sendMessage(env, chatId, "این بخش برای API اختصاصی مشتری است و تا تعیین مشخصات دسترسی، غیرفعال می‌ماند.", { reply_markup: mainMenuMarkup });
  }

  if (text === "🎁 دعوت و کسب اعتبار") {
    try {
      const bot = await getMe(env);
      return sendMessage(env, chatId, `لینک دعوت شما:\nhttps://t.me/${bot.username}?start=ref_${userId}\n\nشرایط و مبلغ پاداش هنوز توسط مدیر تنظیم نشده است.`, { reply_markup: mainMenuMarkup });
    } catch {
      return sendMessage(env, chatId, "لینک دعوت پس از اتصال ربات فعال می‌شود.", { reply_markup: mainMenuMarkup });
    }
  }

  if (text === "📘 راهنمای استفاده") {
    return sendMessage(env, chatId, "۱. محصولات را مشاهده کن.\n۲. جزئیات و موجودی را بررسی کن.\n۳. برای خرید، عضویت کانال بررسی می‌شود.\n۴. سفارش و پرداخت طبق دستور ربات انجام می‌شود.\n\nدر محیط آزمایشی هیچ پرداخت واقعی انجام نمی‌شود.", { reply_markup: mainMenuMarkup });
  }

  const openTicket = await env.DB.prepare(
    `SELECT id FROM tickets
     WHERE telegram_id = ?1 AND environment = ?2 AND status IN ('open','waiting_admin','waiting_user')
     ORDER BY updated_at DESC LIMIT 1`
  ).bind(userId, resolveAppMode(env)).first();

  if (message.chat.type === "private" && openTicket && (message.text || message.photo || message.document)) {
    await env.DB.prepare(
      `INSERT INTO ticket_messages(id, ticket_id, sender_telegram_id, message_text, telegram_file_id)
       VALUES (?1, ?2, ?3, ?4, ?5)`
    ).bind(
      newId(),
      openTicket.id,
      userId,
      message.text || null,
      message.photo?.at(-1)?.file_id || message.document?.file_id || null
    ).run();
    await env.DB.prepare(
      "UPDATE tickets SET status = 'waiting_admin', updated_at = ?1 WHERE id = ?2"
    ).bind(nowIso(), openTicket.id).run();
    return sendMessage(env, chatId, "پیامت به تیکت پشتیبانی اضافه شد.");
  }

  return sendMessage(env, chatId, "گزینه موردنظر را از منوی اصلی انتخاب کن.", { reply_markup: mainMenuMarkup });
}

export async function handleUpdate(env, update) {
  if (update.message) return handleMessage(env, update.message);
  if (update.callback_query) return handleCallback(env, update.callback_query);
}
