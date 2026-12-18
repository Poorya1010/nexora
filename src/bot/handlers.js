import { handleTransferWalletCallback,handleTransferWalletMessage,notifyWalletTopupIfAny } from "./transfer-wallet-ui.js";
import { recordTransferReferral,showTransferReferrals,completeTransferReferral } from "./transfer-referrals.js";
import { fetchPagluCatalogStage,pagluCatalogReadiness,readFreshPagluCatalog } from "../core/paglu-catalog-stage.js";
import { handlePagluCatalogPreviewCallback,pagluCatalogPreviewButton } from "./paglu-catalog-preview.js";
import { inspectSandboxTransferRate } from "../core/transfer-rate.js";
import { handleBuyerTransferOrderCallback,handleBuyerTransferTracking,showBuyerTransferOrders } from "./transfer-order-history.js";
import { sandboxTransferEnabled,transferCatalogPrice,transferInvoiceCallback,transferInvoiceMessage,fulfillMockTransfer } from "./transfer-checkout.js";
import { hasTransferContactRegistration,sendTransferContactRegistrationPrompt,handleTransferContactCallback,handleTransferContactMessage } from "./transfer-contact.js";
import { transferCallback,transferMessage } from "./transfer-review.js";
import { phase7Sandbox, handlePhase7StockoutCommand } from "./phase7-stockout.js";
import { quoteSandboxCoupon, isSandboxCouponConflict, handlePhase7CouponCallback, handlePhase7CouponMessage } from "./phase7-coupons.js";
import { handleSandboxWalletCommand, handleSandboxWalletCallback } from "./phase7-wallet.js";
import { phase7AdminFormsCallback, phase7AdminFormsMessage } from "./phase7-admin-forms.js";
import { handleSandboxAnnouncementAdmin, handleSandboxAnnouncementCommand, stageSandboxStockAnnouncement, stageSandboxDeliveryAnnouncement } from "./phase7-announcements.js";
import { supplierStageReadiness, probeSupplierStage, quoteStagedSupplierProduct } from "../core/phase7-supplier.js";
import { showAdminDossier, handleAdminDossierCallback, handleAdminDossierMessage } from "./admin-dossier.js";
import { adminTicketCallback, adminTicketMessage } from "./admin-tickets-ui.js";
import { handleSandboxAdminQuickUI } from "./admin-quick-ui.js";
import { confirmSandboxDelivery, sendTrackedReceipt, syntheticDeliveryCodes, recordSandboxCodeCreation } from "./order-delivery-evidence.js";
import { calculateGrossMarginPriceMinor, marginBpsToPercent, parseMarginPercentToBps } from "../core/pricing.js";
import { resolveAppMode } from "../core/mode.js";
import { SANDBOX_PRODUCTS, createSandboxOrder, createSandboxDelivery } from "../core/sandbox.js";
import { createPagluClient } from "../integrations/paglu.js";
import { reserveSupplierSlot } from "../integrations/supplier-rate-limit.js";
import { answerCallbackQuery, getChatMember, getMe, sendMessage, sendWelcomePhoto, sendShareableCatalogPhoto } from "../integrations/telegram.js";
import { adminMenuMarkup, sandboxAdminMenuMarkup, mainMenuMarkup, productDetailsMarkup, productListMarkup } from "./keyboards.js";

import { BRAND, CATALOG_PAGE_SIZE, countFa, previewDeliveryNotice, sandboxReceipt, summarizeOrders, welcomeText } from "./brand.js";

import { catalogOrder, plainText, priceView, stockInfo } from "./catalog-view.js";

import { fullSandbox, packageAdminCommand, showPackageAdmin } from "./package-admin.js";
import { catalogToolsRow, handlePackageCatalogCallback, handlePackageCatalogSearch } from "./package-catalog.js";
import { createSandboxStarsOrder, handleSandboxStarsCallback, renderSandboxStarsOrder, refundSandboxStarsOrder, sandboxStarsReceiptCallback } from "./package-payments.js";
import { recordSandboxReferral, maybeAwardSandboxReferral, maybeReverseSandboxReferral, showSandboxReferral, showSandboxWallet } from "./package-referrals.js";
import { packageSupportMessage, packageSupportCallback, packageSupportFallback } from "./package-support.js";
import { syncSandboxCatalogSnapshot, readSandboxCatalogSnapshot, makeSandboxStarQuote } from "../core/package-pricing.js";
import { consumeSandboxAction, sandboxMaintenanceEnabled, stageSandboxNotice, sandboxNoticePreview } from "../core/package-operations.js";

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

async function quoteContext(env) {
  const snapshot = await readSandboxCatalogSnapshot(env) || await syncSandboxCatalogSnapshot(env);
  const transfer=sandboxTransferEnabled(env);
  const marginBps=Number(await getSetting(env.DB,transfer?"sandbox_toman_margin_bps":"margin_bps",transfer?"1000":"2000"));
  return { snapshot,marginBps };
}
function filteredDemo(product, snapshot) {
  const fresh = Number.isSafeInteger(snapshot?.syncedAt) && snapshot.syncedAt <= Date.now() &&
    Date.now() - snapshot.syncedAt <= 30 * 60_000;
  const stock = snapshot?.products?.[product.service_id]?.availableStock;
  return { ...product, source: "paglu", available_stock: fresh ? stock : null, stock_fresh: fresh,
    ...(product.service_id === "DEMO_MUSIC_1M" ? { featured: true, featured_text: "نمونهٔ پیشنهادی برای خرید آزمایشی" } : {}) };
}
async function packageCatalogDeps(env) {
  const ctx = await quoteContext(env);
  return { listProducts: () => listProducts(env, ctx.snapshot), priceFor: product => makeSandboxStarQuote({ product, ...ctx }) };
}
function couponDeps(env) {
  return {
    listCouponProducts: () => listProducts(env),
    canCouponProduct: async id => {
      const product = await findProduct(env,id);
      return product ? (makeSandboxStarQuote({product,...await quoteContext(env)})?.amountXtr ?? false) : false;
    }
  };
}
const pagluCache=new WeakMap();
async function loadPagluCatalog(env){
  if(!pagluCatalogReadiness(env).enabled)return {ok:false};
  const key=env.DB;
  if(!key)return {ok:false};
  let ctx=pagluCache.get(key);
  if(ctx?.value&&readFreshPagluCatalog(ctx.value.snapshot))return ctx.value;
  if(ctx?.active)return ctx.active;
  ctx={};pagluCache.set(key,ctx);
  ctx.active=fetchPagluCatalogStage(env,{fetchImpl:globalThis.fetch,reserveSlot:()=>reserveSupplierSlot(env.DB)}).then(v=>{
    if(v.ok)ctx.value=v;return v;
  }).finally(()=>{ctx.active=null;});
  return ctx.active;
}
function withPagluPreview(env,markup,privateChat){
  return privateChat&&pagluCatalogReadiness(env).enabled
    ? {...markup,inline_keyboard:[...markup.inline_keyboard,[pagluCatalogPreviewButton()]]}:markup;
}
const transferDeps=env=>({
  find:id=>findProduct(env,id),context:()=>quoteContext(env),
  contact:id=>hasTransferContactRegistration(env,id),
  register:(c,id)=>sendTransferContactRegistrationPrompt(env,c,id),
  topupAllowed:async id=>!(await sandboxMaintenanceEnabled(env))&&await consumeSandboxAction(env,{actorId:id,action:"synthetic-topup",limit:5}),
  onFulfilled:id=>completeTransferReferral(env,id),
  allowed:async id=>!(await sandboxMaintenanceEnabled(env)) &&
    await consumeSandboxAction(env,{actorId:id,action:"purchase"}) && await isChannelMember(env,id).catch(()=>false)
});
const transferEffects=env=>({onApproved:async(_env,id)=>{
  if(await notifyWalletTopupIfAny(env,id,{}))return;
  await fulfillMockTransfer(env,id,transferDeps(env));
  await completeTransferReferral(env,id);
}});
function offerLabel(quote) {
  if (!quote) return null;
  const num = countFa(quote.amountXtr);
  return { label: num + " Stars آزمایشی", short: num + " ⭐ تست" };
}
function packageMarkup(markup, enabled) {
  if (!enabled) return markup;
  return { ...markup, inline_keyboard: [...markup.inline_keyboard,catalogToolsRow()] };
}

async function listProducts(env, packageSnapshot) {
  const mode = resolveAppMode(env);
  if (mode === "sandbox") {
    const manual = await getManualProducts(env);
    const snapshot = fullSandbox(env) ? packageSnapshot ?? (await quoteContext(env)).snapshot : null;
    const demo = SANDBOX_PRODUCTS.map(product => fullSandbox(env)
      ? filteredDemo(product,snapshot) : ({ ...product, source: "paglu", stock_fresh: true }));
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
    if (demo) return fullSandbox(env) ? filteredDemo(demo,(await quoteContext(env)).snapshot) : { ...demo, source: "paglu", stock_fresh: true };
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
  // Do not request channel or real membership data during the private fixture rehearsal.
  if(env.APP_MODE==="sandbox"&&env.CATALOG_PREVIEW_SINGLE_OWNER==="YES"){
    return /^[1-9]\d{0,15}$/.test(String(userId??""))&&String(userId)===env.ADMIN_TELEGRAM_ID&&String(userId)===env.TELEGRAM_PRIVATE_RECIPIENT;
  }
  const member = await getChatMember(env, CHANNEL(env), userId);
  return ["creator", "administrator", "member"].includes(member.status) ||
    (member.status === "restricted" && member.is_member === true);
}

const ownerPreviewMenu = {
  keyboard:[[{text:"🛒 خرید محصول"},{text:"📦 سفارش‌های من"}],
    [{text:"🧾 رسیدهای آزمایشی"},{text:"⚙️ مدیریت آزمایشی"}],
    [{text:"📘 راهنمای استفاده"},{text:"↩️ خروج از تست"}]],
  resize_keyboard:true,is_persistent:true
};

const isOwnerPreview = (env,chatId) => env.APP_MODE==="sandbox" &&
  env.CATALOG_PREVIEW_SINGLE_OWNER==="YES" && String(chatId)===env.ADMIN_TELEGRAM_ID &&
  String(chatId)===env.TELEGRAM_PRIVATE_RECIPIENT;

const ownerPreviewGuide = [
  "📘 راهنمای ثبت و تحویل سفارش نمونه",
  "۱. «خرید محصول» را بزن، محصول نمونه و تعداد را انتخاب کن و فاکتور تومانی آزمایشی را باز کن.",
  "۲. «واریز کردم (آزمایشی)» را بزن و در پاسخ مستقیم به فرم فقط TEST بنویس. عکس رسید یا اطلاعات واقعی نفرست.",
  "۳. در «رسیدهای آزمایشی» سفارش را باز کن و «تطبیق مبلغ و شناسهٔ آزمایشی» را بزن. در پاسخ به همان فرم، یک شناسهٔ ساختگی تازه، علامت | و مبلغِ دقیقِ خود فاکتور را بنویس و تأیید را بزن.",
  "۴. نتیجه را در «سفارش‌های من» ببین یا شمارهٔ فاکتور را مثل «پیگیری ۱» بفرست.",
  "هیچ وجهی واریز نکن. این تمرین از کیف پول واقعی یا پگلو خرید نمی‌کند."
].join("\n\n");

async function showWelcome(env, chatId) {
  if(isOwnerPreview(env,chatId)){
    return sendMessage(env,chatId,[
      "🧪 محیط آزمایشی نکسورا | میز کار مدیر",
      "برای یک سفارش نمونه: «خرید محصول» ← محصول نمونه ← «فاکتور تومانی آزمایشی» ← «واریز کردم (آزمایشی)».",
      "به فرم با TEST جواب بده. بعد از «🧾 رسیدهای آزمایشی» رسید را بررسی کن و نتیجه را در «سفارش‌های من» ببین.",
      "فقط دادهٔ ساختگی بفرست. این میز کار هیچ پرداخت یا سفارش واقعی پگلو انجام نمی‌دهد."
    ].join("\n\n"),{reply_markup:ownerPreviewMenu});
  }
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
    const ctx = fullSandbox(env) ? await quoteContext(env) : null;
    const products = catalogOrder(await listProducts(env,ctx?.snapshot));
    if (!products.length) {
      return await sendMessage(env, chatId, "فعلاً محصولی برای نمایش دریافت نشد.", { reply_markup: mainMenuMarkup });
    }
    const mode = resolveAppMode(env);
    const margin = mode === "sandbox" ? Number(await getSetting(env.DB, "margin_bps", "2000")) : 0;
    const pageCount = Math.ceil(products.length / CATALOG_PAGE_SIZE);
    const page = Math.max(0, Math.min(requestedPage, pageCount - 1));
    const offset = page * CATALOG_PAGE_SIZE;
    const visible = products.slice(offset, offset + CATALOG_PAGE_SIZE)
      .map(product => ({ ...product, price: sandboxTransferEnabled(env) ? transferCatalogPrice(product,ctx) : ctx ? offerLabel(makeSandboxStarQuote({product,...ctx})) : priceView(product,mode,margin) }));
    if (visual && allowVisual && env.ASSETS) {
      try {
        const image = await env.ASSETS.fetch(new Request("https://assets.local/nexora-logo.png"));
        if (!image.ok) throw new Error("NEXORA_LOGO_UNAVAILABLE");
        const caption = [
          `✦ ${BRAND} | کاتالوگ قابل فوروارد`,
          ...(mode === "sandbox" ? ["🧪 نسخهٔ آزمایشی"] : []),
          `صفحهٔ ${countFa(page + 1)} از ${countFa(pageCount)}`, "",
          ...visible.map(product => {
            const stock = stockInfo(product);
            return `${stock.marker} ${plainText(product.name, 50)} | ${stock.label}${product.price ? ` | ${plainText(product.price.short, 30)}` : ""}`;
          }),
          "", "برای دیدن جزئیات، محصول را انتخاب کن."
        ].join("\n");
        return await sendShareableCatalogPhoto(env, chatId, await image.blob(), caption,
          packageMarkup(productListMarkup(visible, { page, pageCount, allowVisual: true, visual: true }), Boolean(ctx) && !sandboxTransferEnabled(env)));
      } catch {
        console.warn("nexora_catalog_photo_unavailable");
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
      reply_markup: withPagluPreview(env,packageMarkup(productListMarkup(visible, { page, pageCount, allowVisual }), Boolean(ctx) && allowVisual && !sandboxTransferEnabled(env)),allowVisual)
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
  const quote = fullSandbox(env) ? makeSandboxStarQuote({product,...await quoteContext(env)}) : null;
  const canBuy = stockInfo(product).key === "available" && (!fullSandbox(env) || Boolean(quote));
  const transfer=sandboxTransferEnabled(env);
  const transferPrice=transfer?transferCatalogPrice(product,await quoteContext(env)):null;
  const details = productDetailsMarkup(serviceId,!transfer&&canBuy?product.available_stock:0);
  if(transfer&&transferPrice&&Number(chatId)>0&&/^[A-Za-z0-9_-]{1,48}$/.test(serviceId))
    details.inline_keyboard.unshift([{text:"🧪 فاکتور تومانی آزمایشی",callback_data:"xpay:open:"+serviceId,style:"primary"}]);
  if(!transfer&&phase7Sandbox(env)&&Number(chatId)>0) details.inline_keyboard.push([{text:"🎟 وارد کردن کد تخفیف",callback_data:"cp:enter"}]);
  await sendMessage(
    env,
    chatId,
    productMessage(product, transfer ? transferPrice : fullSandbox(env) ? offerLabel(quote) : priceView(product,mode,margin)),
    { reply_markup: details }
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

async function beginPurchase(env, chatId, userId, serviceId, checkoutKey) {
  if (fullSandbox(env)) {
    if (await sandboxMaintenanceEnabled(env)) return sendMessage(env,chatId,"خرید آزمایشی به‌دلیل تعمیر موقتاً بسته است.");
    if (!await consumeSandboxAction(env,{actorId:userId,action:"purchase"})) return sendMessage(env,chatId,"درخواست‌ها زیاد است؛ یک دقیقه بعد دوباره امتحان کن.");
  }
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

  if (fullSandbox(env)) {
    const quote = makeSandboxStarQuote({product,...await quoteContext(env)});
    if (!quote) return sendMessage(env,chatId,"مبلغ آزمایشی معتبر نیست. سفارشی ثبت نشد.");
    await env.DB.prepare("INSERT OR IGNORE INTO users (telegram_id) VALUES (?1)").bind(String(userId)).run();
    const promo = phase7Sandbox(env) ? await quoteSandboxCoupon(env,{userId,productId:serviceId,stars:quote.amountXtr}) : null;
    if(promo?.reason) return sendMessage(env,chatId,promo.reason,{reply_markup:{inline_keyboard:[[{text:"🎟 کد دیگر",callback_data:"cp:enter"}]]}});
    let order;
    try {
      order = await createSandboxStarsOrder(env,{
        userId,product,checkoutKey,stars:promo?.stars??quote.amountXtr,
        snapshot:{...quote,margin_bps:quote.marginBps,...(promo?.coupon?{coupon:promo.coupon}:{})}
      });
    } catch(e) {
      if(phase7Sandbox(env)&&isSandboxCouponConflict(e))return sendMessage(env,chatId,"این کد همین حالا رزرو یا استفاده شد. وضعیت کد را بررسی کن یا کد دیگری وارد کن.");
      throw e;
    }
    return renderSandboxStarsOrder(env,chatId,order);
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
    const product = await env.DB.prepare("SELECT source, manual_stock FROM products WHERE service_id = ?1 AND environment = ?2").bind(id, resolveAppMode(env)).first();
    if (!product) return sendMessage(env, chatId, "محصول پیدا نشد.");
    if (product.source !== "manual") return sendMessage(env, chatId, "موجودی محصول Paglu باید از API تأمین‌کننده دریافت شود؛ موجودی API را دستی override نمی‌کنیم.");
    await env.DB.prepare("UPDATE products SET manual_stock = ?1, available_stock = ?1, updated_at = ?2 WHERE service_id = ?3 AND environment = ?4")
      .bind(stock, nowIso(), id, resolveAppMode(env)).run();
    await writeAudit(env.DB, adminId, "product.stock.updated", "product", id, { stock });
    if(fullSandbox(env)) {
      const before = Number(product.manual_stock ?? 0);
      const kind = before > 0 && stock === 0 ? "stock" : before === 0 && stock > 0 ? "restock" : null;
      if(kind){
        const eventKey=newId();
        await stageSandboxNotice(env,{kind,eventKey});
        if(phase7Sandbox(env))await stageSandboxStockAnnouncement(env,{serviceId:id,before,after:stock,eventKey});
      }
    }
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
  if (fullSandbox(env)) {
    if (!/^[1-9]\d{0,15}$/.test(targetId)) return sendMessage(env,chatId,"شناسهٔ کاربر آزمایشی معتبر نیست.");
    const target = await env.DB.prepare("SELECT telegram_id FROM users WHERE telegram_id=?1 AND status='active'").bind(targetId).first();
    if (!target) return sendMessage(env,chatId,"کاربر باید قبلاً ربات آزمایشی را شروع کرده باشد.");
    if (!/^[1-9]\d{0,5}$/.test(amount) || !["XTR","TEST"].includes(currency.toUpperCase()))
      return sendMessage(env,chatId,"سفارش دستی آزمایشی فقط مبلغ نمونهٔ صحیح با واحد XTR یا TEST می‌پذیرد.");
  }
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
  if (fullSandbox(env)) return; // Local only; the user may open their order history themselves.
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
  if (fullSandbox(env)) {
    if (!/^manual_[a-f0-9-]{36}$/.test(order.id) || !/^[1-9]\d{0,15}$/.test(String(order.telegram_id)))
      return sendMessage(env,chatId,"این سفارش دستی آزمایشی معتبر نیست.");
    if (delivery !== "TEST") return sendMessage(env,chatId,"برای تحویل آزمایشی از /deliverorder ORDER_ID|TEST استفاده کن؛ اطلاعات واقعی نفرست.");
    const code = createSandboxDelivery(orderId,1);
    const createdAt = nowIso();
    const changed = await env.DB.prepare(`UPDATE orders SET status='delivered',delivered_products_json=?1,updated_at=?2
      WHERE id=?3 AND environment='sandbox' AND status='manual_pending'`).bind(JSON.stringify(code),createdAt,orderId).run();
    if (!Number(changed.meta?.changes || 0)) return sendMessage(env,chatId,"تحویل قبلاً ثبت شده است.");
    await recordSandboxCodeCreation(env,{...order,status:"delivered",updated_at:createdAt});
    await writeAudit(env.DB,adminId,"order.manual.delivered","order",orderId);
    await stageSandboxNotice(env,{kind:"delivery",eventKey:orderId});
    return sendMessage(env,chatId,"کد ساختگی در رسید خصوصی مشتری ثبت شد؛ هیچ پیامی ارسال نشد.");
  }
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
    `SELECT id, telegram_id, service_id, quantity, sale_price_minor, status, price_snapshot_json, delivered_products_json, updated_at
     FROM orders WHERE id = ?1 AND telegram_id = ?2 AND environment = 'sandbox'`
  ).bind(orderId, String(userId)).first();
}

async function showOwnOrders(env, chatId, userId, page=0) {
  const mode = resolveAppMode(env);
  const size = fullSandbox(env) ? 6 : 10;
  const result = await env.DB.prepare(
    `SELECT id, service_id, status FROM orders WHERE telegram_id=?1 AND environment=?2
     ORDER BY created_at DESC, rowid DESC LIMIT ?3 OFFSET ?4`
  ).bind(String(userId),mode,size+1,page*size).all();
  const rows = result.results || [], orders = rows.slice(0,size);
  const rowsButtons = mode === "sandbox" ? orders.flatMap(order => {
    const target = sandboxOrderId(order.id) ? `receipt:${order.id}` :
      fullSandbox(env) ? sandboxStarsReceiptCallback(order.id) ??
        (/^manual_[a-f0-9-]{36}$/.test(order.id) ? "manualreceipt:"+order.id : null) : null;
    return target ? [[{text:`🧾 رسید ${order.id.slice(-8)}`,callback_data:target}]] : [];
  }) : [];
  if(fullSandbox(env) && (page || rows.length>size)) rowsButtons.push([
    ...(page?[{text:"‹ قبلی",callback_data:"orders:page:"+(page-1)}]:[]),
    ...(rows.length>size?[{text:"بعدی ›",callback_data:"orders:page:"+(page+1)}]:[])
  ]);
  return sendMessage(env,chatId,summarizeOrders(orders),{reply_markup:rowsButtons.length?{inline_keyboard:rowsButtons}:mainMenuMarkup});
}

async function packagePreCheckout(env,order) {
  if (await sandboxMaintenanceEnabled(env)) return "خرید آزمایشی موقتاً بسته است.";
  if (!await consumeSandboxAction(env,{actorId:order.telegram_id,action:"mock-payment",limit:10})) return "درخواست‌ها زیاد است؛ بعداً امتحان کن.";
  if (!await isChannelMember(env,Number(order.telegram_id))) return "برای ادامهٔ پرداخت باید عضو کانال باشی.";
  const product = await findProduct(env,order.service_id);
  if (!product || stockInfo(product).key!=="available" || product.available_stock<order.quantity) return "موجودی قابل تأیید نیست.";
  // The invoice keeps its original price; only provider/stock freshness is checked.
  return Boolean(makeSandboxStarQuote({product,...await quoteContext(env)}));
}
const awardIds = o => ({orderId:o.id,userId:o.telegram_id});
function adminDeps(env,chatId,userId) {
  return {
    getSnapshot:()=>readSandboxCatalogSnapshot(env),
    getMargin:async()=>(await quoteContext(env)).marginBps,
    setMaintenance:enabled=>env.DB.batch([
      env.DB.prepare(`INSERT INTO app_settings(setting_key,setting_value,updated_by,updated_at) VALUES('maintenance_mode',?1,?2,?3)
        ON CONFLICT(setting_key) DO UPDATE SET setting_value=excluded.setting_value,updated_by=excluded.updated_by,updated_at=excluded.updated_at`)
        .bind(String(enabled),String(userId),nowIso()),
      env.DB.prepare("INSERT INTO admin_audit_logs(id,admin_telegram_id,action,target_type,details_json) VALUES(?1,?2,'sandbox.maintenance','settings',?3)")
        .bind(newId(),String(userId),JSON.stringify({enabled}))
    ]),
    previewProduct:serviceId=>showProduct(env,chatId,serviceId),
    previewNotice:kind=>sandboxNoticePreview(env,{kind,actorId:userId,chatId,chatType:"private"}),
    refund:async orderId=>(await refundSandboxStarsOrder(env,{adminId:userId,orderId,
      onRefunded:o=>maybeReverseSandboxReferral(env,awardIds(o))})).changed
  };
}

function showAlertPreview(env, chatId) {
  // Destination is the current private chat, never the configured alert channel.
  // Preview and optional test posting use the same static, synthetic template.
  return sendMessage(env, chatId, previewDeliveryNotice());
}

const phase7FormActions={addProduct:addManualProduct,editProduct,manualOrder:createManualOrder,deliverOrder:deliverManualOrder};
const phase7Receipt=(env,result,orderId)=>phase7Sandbox(env) ?
  stageSandboxDeliveryAnnouncement(env,{orderId}).catch(()=>{}).then(()=>result) : result;
const withdrawPrompt="💸 مبلغ برداشت آزمایشی را عددی، در پاسخ به همین پیام بفرست. اطلاعات بانکی یا نام وارد نکن.";

async function ownerPhase7Tools(env,message) {
  const who=message.from?.id,c=message.chat;
  if(c?.type!=="private"||String(c.id)!==String(who))return false;
  const text=String(message.text||"").trim();
  const prior=message.reply_to_message?.from?.is_bot===true?message.reply_to_message.text:"";
  const adjustment=/^💰 تنظیم اعتبار آزمایشی کاربر ([1-9]\d{0,15})\n/.exec(prior||"");
  if(adjustment&&!text.startsWith("/")&&String(who)===String(env.ADMIN_TELEGRAM_ID||""))
    return handleSandboxWalletCommand(env,{...message,text:"/walletadjust "+adjustment[1]+" "+text});
  if(message.reply_to_message?.from?.is_bot===true&&message.reply_to_message.text===withdrawPrompt&&!text.startsWith("/"))
    return handleSandboxWalletCommand(env,{...message,text:"/withdraw "+text});
  const m=/^\/(supplierstatus|suppliercheck)(?:\s+([A-Za-z0-9_-]{1,54}))?$/.exec(text);
  if(!m)return false;
  if(String(who)!==String(env.ADMIN_TELEGRAM_ID||""))return true;
  if(m[1]==="supplierstatus") {
    const s=supplierStageReadiness(env);
    await sendMessage(env,c.id,"اتصال فقط‌خواندنی تأمین‌کننده و نرخ ارز: "+(s.readyToProbe?"آمادهٔ تست مجاز":"خاموش یا تنظیمات کافی نیست")+
      "\nسفارش واقعی، پرداخت و ارسال عمومی غیرفعال‌اند.");
    return true;
  }
  if(!await consumeSandboxAction(env,{actorId:who,action:"supplier-probe",limit:2}))return true;
  const result=await probeSupplierStage(env,{fetchImpl:fetch,reserveSlot:()=>reserveSupplierSlot(env.DB)});
  if(!result.ok)await sendMessage(env,c.id,"بررسی فقط‌خواندنی انجام نشد: "+result.reason,{protect_content:true});
  else {
    const snapshot=result.snapshot;
    const q=m[2]?quoteStagedSupplierProduct({snapshot,serviceId:m[2],netIrrPerStar:Number(env.STAGED_NET_IRR_PER_STAR),
      feeIrr:env.STAGED_EXTRA_FEE_IRR?.match(/^[0-9]+$/)?Number(env.STAGED_EXTRA_FEE_IRR):NaN,
      marginBps:Number(await getSetting(env.DB,"margin_bps","2000"))}):null;
    await sendMessage(env,c.id,"خواندن فقط‌خواندنی موفق: "+countFa(snapshot.products.length)+" محصول، نرخ نمونهٔ خوانده‌شده "+countFa(snapshot.fxIrrPerUsdt)+" ریال. "+
      (m[2]?q?"پیش‌نمایش غیرقابل‌پرداخت: "+countFa(q.amountXtr)+" Stars.":"قیمت قابل محاسبه نیست.":"قیمت زنده برای خرید فعال نشده است."),{protect_content:true});
  }
  return true;
}

async function handleCallback(env, query) {
  const data = String(query.data || "");
  const chatId = query.message?.chat?.id;
  const userId = query.from?.id;
  const allowVisual = query.message?.chat?.type === "private";
  const privateOwner = allowVisual && String(chatId) === String(userId) && Number.isSafeInteger(userId) && userId > 0;
  if (await handlePagluCatalogPreviewCallback(env,query,{loadSnapshot:loadPagluCatalog,allowCatalog:actorId=>consumeSandboxAction(env,{actorId,action:"paglu-preview",limit:12})}))return;
  if (await handleTransferWalletCallback(env,query,transferDeps(env)))return;
  if (await handleBuyerTransferOrderCallback(env,query)) return;
  if (await handleTransferContactCallback(env,query)) return;
  if (data.startsWith("trx:")) {
    if(query.id)await answerCallbackQuery(env,query.id).catch(()=>{});
    if (await transferCallback(env,query,transferEffects(env))) return;
  }
  if (data.startsWith("xpay:")) {
    await answerCallbackQuery(env,query.id).catch(()=>{});
    if (await transferInvoiceCallback(env,query,transferDeps(env))) return;
  }
  if (sandboxTransferEnabled(env) && (data.startsWith("buy:") || data.startsWith("membership:") || /^pstars:(ok|fail):/.test(data))) {
    await answerCallbackQuery(env,query.id).catch(()=>{});
    if(privateOwner) return sendMessage(env,chatId,"این خرید Stars در حالت تست دستی غیرفعال است. محصول را دوباره از فروشگاه باز کن.");
    return;
  }
  if (fullSandbox(env) && await handleSandboxStarsCallback(env,query,{
    preCheckout:o=>packagePreCheckout(env,o),
    onDelivered:async o=>{
      await stageSandboxNotice(env,{kind:"delivery",eventKey:o.id});
      await maybeAwardSandboxReferral(env,awardIds(o));
    },
    onRefunded:o=>maybeReverseSandboxReferral(env,awardIds(o)),
    afterReceipt:o=>phase7Receipt(env,null,o.id)
  })) return;
  if (phase7Sandbox(env) && await handlePhase7CouponCallback(env,query,couponDeps(env))) return;
  if (fullSandbox(env) && await handleAdminDossierCallback(env,query)) return;
  await answerCallbackQuery(env, query.id).catch(() => {});
  if (data.startsWith("admin:") && !privateOwner) return;
  if(phase7Sandbox(env)){
    if(await phase7AdminFormsCallback(env,query,phase7FormActions))return;
    if(await handleSandboxAnnouncementAdmin(env,query))return;
    if(data==="w7:home"&&privateOwner){
      await handleSandboxWalletCommand(env,{from:query.from,chat:query.message.chat,text:"/wallet"});
      return sendMessage(env,chatId,"💸 برای برداشت فقط مبلغ نمونه لازم است.",{reply_markup:{inline_keyboard:[[{text:"ثبت برداشت آزمایشی",callback_data:"w7:withdraw"}]]}});
    }
    if(data==="w7:withdraw"&&privateOwner)return sendMessage(env,chatId,withdrawPrompt,{reply_markup:{force_reply:true,selective:true}});
    if(privateOwner&&String(userId)===String(env.ADMIN_TELEGRAM_ID||"")){
      const edit=/^w7:user:([1-9]\d{0,15})$/.exec(data);
      if(edit){
        const id=edit[1];
        const target=await env.DB.prepare("SELECT telegram_id FROM users WHERE telegram_id=?1 AND status='active'").bind(id).first();
        if(!target)return sendMessage(env,chatId,"کاربر فعال آزمایشی پیدا نشد.");
        const sum=await env.DB.prepare(`SELECT COALESCE(SUM(CASE entry_type WHEN 'credit' THEN amount_minor WHEN 'debit' THEN -amount_minor ELSE 0 END),0) balance
          FROM wallet_ledger WHERE telegram_id=?1 AND environment='sandbox' AND currency='TESTC'`).bind(id).first();
        return sendMessage(env,chatId,`💰 تنظیم اعتبار آزمایشی کاربر ${id}\nمانده: ${countFa(sum.balance)} اعتبار نمونه. در Reply با علامت + یا − مبلغ نمونه را بفرست، مثلاً +10 یا -10. این اعتبار پول نیست.`,
          {protect_content:true,reply_markup:{force_reply:true,selective:true}});
      }
      const resend=/^w7:resend:((?:stars_|sandbox_|manual_)[a-f0-9-]{36})$/.exec(data);
      if(resend)return handleSandboxAnnouncementCommand(env,{chat:query.message.chat,from:query.from,text:"/deliveryresend "+resend[1]});
    }
    if(await handleSandboxWalletCallback(env,query))return;
  }
  if (await packageSupportCallback(env,query)) return;
  if (fullSandbox(env)) {
    if (await adminTicketCallback(env,query)) return;
    if (await handleSandboxAdminQuickUI(env,query)) return;
    if (data.startsWith("dack:")) {
      if (!privateOwner) return;
      const ok = await confirmSandboxDelivery(env,data.slice(5),userId);
      return sendMessage(env,chatId,ok ? "✅ تأییدت ثبت شد. کد آزمایشی را گرفتی." : "تأیید دریافت ثبت نشد. رسید را دوباره از «سفارش‌های من» باز کن.");
    }
    if (data.startsWith("pkgadm:")) {
      if (privateOwner && !await showAdminDossier(env,chatId,userId,data.slice(7))) {
        await showPackageAdmin(env,chatId,userId,data.slice(7),adminDeps(env,chatId,userId));
      }
      return;
    }
    if (data.startsWith("catx:") && !sandboxTransferEnabled(env)) {
      if (privateOwner) await handlePackageCatalogCallback(env,chatId,data,await packageCatalogDeps(env));
      return;
    }
    if (/^manualreceipt:manual_[a-f0-9-]{36}$/.test(data)) {
      if (!privateOwner) return;
      const order = await env.DB.prepare(`SELECT * FROM orders WHERE environment='sandbox' AND id=?1 AND telegram_id=?2`)
        .bind(data.slice(14),String(userId)).first();
      if (!order) return sendMessage(env,chatId,"سفارش دستی آزمایشی پیدا نشد.");
      let title = "سفارش دستی";
      try { title = plainText(JSON.parse(order.price_snapshot_json)?.title,96) || title; } catch {}
      const codes = syntheticDeliveryCodes(order);
      const sent=await sendTrackedReceipt(env,chatId,order,sandboxReceipt(order,title,codes),
        {inline_keyboard:[[{text:"‹ سفارش‌های من",callback_data:"orders:list"}]]},codes);
      return phase7Receipt(env,sent,order.id);
    }
    if (privateOwner && /^wallet:[0-9]{1,6}$/.test(data)) return showSandboxWallet(env,chatId,userId,Number(data.slice(7)));
    if (privateOwner && /^orders:page:[0-9]{1,6}$/.test(data)) return showOwnOrders(env,chatId,userId,Number(data.slice(12)));
  }
  if (data === "products:back") return showProducts(env, chatId, 0, { allowVisual });
  if (/^catalog:visual:[0-9]{1,6}$/.test(data)) return showProducts(env, chatId, Number(data.slice(15)), { allowVisual, visual: true });
  if (/^catalog:[0-9]{1,6}$/.test(data)) return showProducts(env, chatId, Number(data.slice(8)), { allowVisual });

  if (data.startsWith("product:")) {
    return showProduct(env, chatId, data.slice("product:".length));
  }

  if (data.startsWith("buy:") || data.startsWith("membership:")) {
    if (!privateOwner) return sendMessage(env, chatId, privateShopOnly);
    return beginPurchase(env, chatId, userId, data.slice(data.indexOf(":") + 1), query.id);
  }

  if (data === "xtoh:archive") {
    if(privateOwner&&sandboxTransferEnabled(env))return showOwnOrders(env,chatId,userId);
    return;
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
      const codes = syntheticDeliveryCodes(order);
      if (fullSandbox(env)) return sendTrackedReceipt(env,chatId,order,sandboxReceipt(order,sandboxProductName(order),codes),sandboxOrderActions(order),codes);
      return sendMessage(env, chatId, sandboxReceipt(order, sandboxProductName(order), sandboxCodes(order)), {
        reply_markup: sandboxOrderActions(order)
      });
    }

    const delivery = failed ? null : createSandboxDelivery(orderId, order.quantity);
    const finishedAt = nowIso();
    const result = await env.DB.prepare(
      `UPDATE orders SET status = ?1, delivered_products_json = ?2, updated_at = ?3
       WHERE id = ?4 AND telegram_id = ?5 AND environment = 'sandbox'
       AND status = 'sandbox_awaiting_test_payment'`
    ).bind(
      failed ? "sandbox_payment_failed" : "delivered",
      delivery === null ? null : JSON.stringify(delivery), finishedAt, orderId, String(userId)
    ).run();
    if (!Number(result.meta?.changes || 0)) {
      return sendMessage(env, chatId, "نتیجهٔ این سفارش آزمایشی قبلاً ثبت شده است.", {
        reply_markup: { inline_keyboard: [[{ text: "🧾 دیدن رسید", callback_data: `receipt:${orderId}` }]] }
      });
    }
    const finalOrder = { ...order, updated_at:finishedAt, status: failed ? "sandbox_payment_failed" : "delivered" };
    if(!failed && fullSandbox(env)) await recordSandboxCodeCreation(env,finalOrder);
    const receipt = sandboxReceipt(finalOrder, sandboxProductName(order), delivery ?? []);
    const reply = fullSandbox(env) ?
      await sendTrackedReceipt(env,chatId,finalOrder,receipt,sandboxOrderActions(finalOrder),delivery??[]) :
      await sendMessage(env,chatId,receipt,{reply_markup:sandboxOrderActions(finalOrder)});
    if (failed) return reply;
    if (fullSandbox(env)) {
      await stageSandboxNotice(env,{kind:"delivery",eventKey:orderId});
      return reply;
    }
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
      const bps = (await quoteContext(env)).marginBps;
      return sendMessage(env, chatId, `حاشیه سود فعلی: ${marginBpsToPercent(bps)}٪\nبرای تغییر از دستور /setmargin 20 استفاده کن.`);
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
  if (!Number.isSafeInteger(user?.id) || user.id <= 0) return;
  const userId = String(user.id);
  const text = String(message.text || "").trim();

  const inPrivate = message.chat.type==="private" && String(chatId)===userId;
  const invite = fullSandbox(env) && inPrivate ? /^\/start ref_([1-9]\d{0,15})$/.exec(text) : null;
  if(invite){
    const attrs={chatId,userId,referrerId:invite[1]};
    if(sandboxTransferEnabled(env))await recordTransferReferral(env,attrs);
    else await recordSandboxReferral(env,attrs);
  }
  await ensureUser(env.DB, user);

  if (await handleTransferContactMessage(env,message)) return;
  if (await handleBuyerTransferTracking(env,message)) return;
  if (await transferMessage(env,message,transferEffects(env))) return;
  if (await transferInvoiceMessage(env,message,transferDeps(env))) return;
  if (await handleTransferWalletMessage(env,message,transferDeps(env))) return;
  if (text==="/transferrate") {
    if(!sandboxTransferEnabled(env)||!inPrivate||userId!==String(env.ADMIN_TELEGRAM_ID))return;
    // One read-only sample; does not change the rate used by invoices.
    const r=await inspectSandboxTransferRate({...env,SANDBOX_TRANSFER_NOBITEX_RATE:"YES"},{requesterId:user.id,chat:message.chat});
    if(!r)return;
    const configured=env.SANDBOX_TRANSFER_NOBITEX_RATE==="YES"?"منبع فاکتور: نوبیتکس":"منبع فاکتور همچنان نرخ نمونه است.";
    const irr=Number(r.rateIrrPerUsdt);
    const checked=r.status==="fresh"&&Number.isSafeInteger(irr)&&irr>0
      ?"✅ نرخ تازهٔ نوبیتکس خوانده شد.\nبه ازای یک تتر: "+countFa(irr)+" ریال.\nزمان نرخ: "+r.observedAt
      :"⚠️ نرخ تازه از داخل ربات تأیید نشد."+(r.code?"\nکد وضعیت: "+r.code:"");
    return sendMessage(env,chatId,"🧪 نتیجهٔ بررسی فقط‌خواندنی\n"+checked+"\n"+configured,{protect_content:true});
  }
  if (sandboxTransferEnabled(env) && text==="/transferreviews" && inPrivate && userId===String(env.ADMIN_TELEGRAM_ID))
    return transferCallback(env,{data:"trx:queue:0",from:user,message:{chat:message.chat}},transferEffects(env));
  if (text === "/start" || text === "/start nexora" || invite) return showWelcome(env, chatId);
  if(phase7Sandbox(env)){
    if(inPrivate&&/^\/start p_[A-Za-z0-9_-]{1,54}$/.test(text)) return showProduct(env,chatId,text.slice(9));
    if(await phase7AdminFormsMessage(env,message))return;
    if(await handlePhase7StockoutCommand(env,message))return;
    if(await handleSandboxAnnouncementCommand(env,message))return;
    if(await handlePhase7CouponMessage(env,message,couponDeps(env)))return;
    if(await ownerPhase7Tools(env,message))return;
    if(await handleSandboxWalletCommand(env,message)){
      if(inPrivate&&(text==="/wallet"||text==="💰 کیف پول من"))
        await sendMessage(env,chatId,"برداشت آزمایشی به حساب بانکی وصل نیست.",{reply_markup:{inline_keyboard:[[{text:"ثبت برداشت آزمایشی",callback_data:"w7:withdraw"}]]}});
      return;
    }
  }
  if (fullSandbox(env)) {
    if (await adminTicketMessage(env,message)) return;
    if (await handleAdminDossierMessage(env,message)) return;
    if (await packageAdminCommand(env,message,adminDeps(env,chatId,user.id))) return;
    if (!sandboxTransferEnabled(env) && /^\/search(?:@[A-Za-z0-9_]+)?(?:\s|$)/u.test(text)) {
      if (inPrivate) return handlePackageCatalogSearch(env,chatId,text,await packageCatalogDeps(env));
      return;
    }
  }
  if (await packageSupportMessage(env,message)) return;
  if (/^\/(admin|producthelp|addproduct|editproduct|hideproduct|showproduct|deleteproduct|manualorder|deliverorder|setemoji|emojihelp|setmargin)(?:\s|$)/.test(text)
     && !inPrivate) return;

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
    if (!inPrivate || userId !== String(env.ADMIN_TELEGRAM_ID || "")) {
      return sendMessage(env, chatId, "دسترسی غیرمجاز.");
    }
    const value = text.split(/\s+/)[1];
    if (value === undefined) {
      return sendMessage(env, chatId, "روش استفاده: /setmargin 20");
    }
    try {
      const bps = parseMarginPercentToBps(value);
      const transfer=sandboxTransferEnabled(env);
      const key=transfer?"sandbox_toman_margin_bps":"margin_bps";
      await setSetting(env.DB,key,bps,userId);
      await writeAudit(env.DB,userId,"margin.updated","app_setting",key,{margin_bps:bps});
      return sendMessage(env,chatId,"حاشیه سود "+(transfer?"فاکتور تومانی آزمایشی ":"")+"به "+marginBpsToPercent(bps)+"٪ تغییر کرد. این مقدار فقط روی سفارش‌های جدید اعمال می‌شود.");
    } catch {
      return sendMessage(env, chatId, "درصد نامعتبر است. عددی از ۰ تا کمتر از ۱۰۰ با حداکثر دو رقم اعشار وارد کن.");
    }
  }

  if (text === "🛒 خرید محصول") return showProducts(env, chatId, 0, { allowVisual: message.chat.type === "private" });

  if (text === "💰 کیف پول من") {
    if (!inPrivate) return;
    if (fullSandbox(env)) return showSandboxWallet(env,chatId,userId);
    const row = await env.DB.prepare(
      `SELECT
        COALESCE(SUM(CASE WHEN entry_type = 'credit' THEN amount_minor ELSE -amount_minor END), 0) AS balance
       FROM wallet_ledger WHERE telegram_id = ?1 AND environment = ?2`
    ).bind(userId, resolveAppMode(env)).first();
    return sendMessage(env, chatId, `موجودی اعتباری: ${row?.balance ?? 0} واحد خرد\nواحد پول و نمایش نهایی هنوز باید تنظیم شود.`, { reply_markup: mainMenuMarkup });
  }

  if (text === "📦 سفارش‌های من") {
    if (await showBuyerTransferOrders(env,message.chat,user.id)) return;
    if (message.chat.type !== "private") return sendMessage(env, chatId, privateShopOnly);
    return showOwnOrders(env, chatId, userId);
  }

  if (text === "🎫 پشتیبانی" || text === "/paysupport") {
    if (message.chat.type !== "private") return sendMessage(env, chatId, "برای پشتیبانی در گفت‌وگوی خصوصی ربات پیام بده.");
    const existing = await env.DB.prepare(
      "SELECT id FROM tickets WHERE telegram_id = ?1 AND environment = ?2 AND status != 'closed' ORDER BY updated_at DESC LIMIT 1"
    ).bind(userId, resolveAppMode(env)).first();
    if (existing) return sendMessage(env, chatId, `تیکت باز شما: ${existing.id}\nبرای افزودن پیام از /supportmsg و بعد متن پیام استفاده کن.`, { reply_markup: mainMenuMarkup });
    const ticketId = newId();
    await env.DB.prepare(
      "INSERT INTO tickets(id, telegram_id, subject, status, environment) VALUES (?1, ?2, 'درخواست پشتیبانی', 'open', ?3)"
    ).bind(ticketId, userId, resolveAppMode(env)).run();
    return sendMessage(env, chatId, `تیکت شما با شناسه ${ticketId} ایجاد شد. برای افزودن پیام از /supportmsg و بعد متن پیام استفاده کن.`, { reply_markup: mainMenuMarkup });
  }

  if (text === "📢 عضویت در کانال") {
    return sendMessage(env, chatId, `کانال رسمی:\nhttps://t.me/${CHANNEL(env).replace("@", "")}`, { reply_markup: mainMenuMarkup });
  }

  if (text === "🔑 API من") {
    return sendMessage(env, chatId, "این بخش برای API اختصاصی مشتری است و تا تعیین مشخصات دسترسی، غیرفعال می‌ماند.", { reply_markup: mainMenuMarkup });
  }

  if (text === "🎁 دعوت و کسب اعتبار") {
    if (!inPrivate) return;
    if(sandboxTransferEnabled(env))return showTransferReferrals(env,chatId,userId);
    if (fullSandbox(env)) return showSandboxReferral(env,chatId,userId);
    try {
      const bot = await getMe(env);
      return sendMessage(env, chatId, `لینک دعوت شما:\nhttps://t.me/${bot.username}?start=ref_${userId}\n\nشرایط و مبلغ پاداش هنوز توسط مدیر تنظیم نشده است.`, { reply_markup: mainMenuMarkup });
    } catch {
      return sendMessage(env, chatId, "لینک دعوت پس از اتصال ربات فعال می‌شود.", { reply_markup: mainMenuMarkup });
    }
  }

  if (text === "📘 راهنمای استفاده") {
    if(inPrivate&&isOwnerPreview(env,chatId))return sendMessage(env,chatId,ownerPreviewGuide,{reply_markup:ownerPreviewMenu});
    if(sandboxTransferEnabled(env))return sendMessage(env,chatId,"📘 راهنمای نکسورای آزمایشی\nمحصول نمونه را انتخاب کن، فاکتور تومانی بگیر و رسید نمونه ثبت کن یا از موجودی نمونهٔ کیف پول استفاده کن. هیچ وجهی واریز نکن.",{reply_markup:mainMenuMarkup});
    if(fullSandbox(env)) return sendMessage(env,chatId,[
      "📘 راهنمای نکسورا | نسخهٔ آزمایشی",
      "• پیدا کردن محصول: «خرید محصول» ← دسته‌بندی یا /search",
      "• برای دیدن کاتالوگ نیازی به عضویت نیست؛ برای خرید عضویت بررسی می‌شود.",
      "• Stars این نسخه ساختگی‌اند و مبلغی پرداخت نمی‌شود.",
      "• رسید و کد ساختگی در «سفارش‌های من» در دسترس است.",
      "• مشکل پرداخت: /paysupport | مشکل تحویل: /deliverysupport",
      "• وضعیت و پیام‌های پشتیبانی: /supporthistory"
    ].join("\n"),{reply_markup:mainMenuMarkup});
    return sendMessage(env, chatId, "۱. محصولات را مشاهده کن.\n۲. جزئیات و موجودی را بررسی کن.\n۳. برای خرید، عضویت کانال بررسی می‌شود.\n۴. سفارش و پرداخت طبق دستور ربات انجام می‌شود.\n\nدر محیط آزمایشی هیچ پرداخت واقعی انجام نمی‌شود.", { reply_markup: mainMenuMarkup });
  }

  if (await packageSupportFallback(env,message)) return;
  const legacySupport = resolveAppMode(env) !== "sandbox" && inPrivate && /^\/supportmsg\s+(\S[\s\S]*)$/u.exec(text);
  if (legacySupport) {
    const id = newId();
    const mode = resolveAppMode(env);
    const inserted = await env.DB.prepare(
      `INSERT INTO ticket_messages(id, ticket_id, sender_telegram_id, message_text)
       SELECT ?1,id,?2,?3 FROM tickets WHERE telegram_id=?2 AND environment=?4
         AND status IN ('open','waiting_admin','waiting_user') ORDER BY updated_at DESC LIMIT 1`
    ).bind(id,userId,legacySupport[1].slice(0,2000),mode).run();
    if (!inserted.meta?.changes) return sendMessage(env,chatId,"اول از منوی پشتیبانی تیکت باز کن.");
    await env.DB.prepare(
      "UPDATE tickets SET status='waiting_admin', updated_at=?1 WHERE id=(SELECT ticket_id FROM ticket_messages WHERE id=?2) AND status!='closed'"
    ).bind(nowIso(),id).run();
    return sendMessage(env,chatId,"پیامت به تیکت پشتیبانی اضافه شد.");
  }

  return sendMessage(env, chatId, "گزینه موردنظر را از منوی اصلی انتخاب کن.", { reply_markup: mainMenuMarkup });
}

export async function handleUpdate(env, update) {
  if (update.message) return handleMessage(env, update.message);
  if (update.callback_query) return handleCallback(env, update.callback_query);
}
