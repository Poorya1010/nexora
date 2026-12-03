/**
 * Advisory launch-readiness evaluator. It never grants permission to run a
 * real checkout and performs no I/O. Pass measurements from a trusted launch
 * review, not caller-provided HTTP query data or guessed environment flags.
 */
export const LIVE_DEPLOYMENT_MARKER = "NEXORA_LIVE_COMMERCE_V1";
export const LIVE_DATABASE_MARKER = "nexora-live-v1";
export const LIVE_WORKER_NAME = "nexora-live";
export const LIVE_DATABASE_NAME = "nexora-live";
export const CATALOG_WORKER_NAME = "nexora-catalog";

export const REAL_OPERATIONS_LOCKED = Object.freeze({
  acceptPayment: false,
  supplierPurchase: false,
  liveDelivery: false,
  liveRefund: false,
  payout: false,
  publicAnnouncement: false
});

const MIN = 60_000;
const HOUR = 60 * MIN;
const validRelease = release => typeof release === "string" && /^[0-9a-f]{40}$/i.test(release);
const botHandle = value => {
  const clean = typeof value === "string" ? value.trim().replace(/^@/, "").toLowerCase() : "";
  return /^[a-z][a-z0-9_]{1,28}bot$/.test(clean) ? clean : null;
};
function fresh(at, now, maxAge) {
  return Number.isSafeInteger(at) && Number.isSafeInteger(now) && at > 0 && at <= now && now - at <= maxAge;
}
const matches = (entry, release, now, ttl) =>
  validRelease(release) && entry?.release === release && fresh(entry.verifiedAt, now, ttl);

function handlesDistinct(...handles) {
  return handles.every(Boolean) && new Set(handles).size === handles.length;
}

export function evaluateLiveLaunchReadiness(env = {}, evidence = {}, { now = Date.now() } = {}) {
  const mode = ["sandbox", "catalog", "live"].includes(env.APP_MODE) ? env.APP_MODE : "unknown";
  const release = env.RELEASE_SHA;
  const sandboxBot = botHandle(env.SANDBOX_BOT_USERNAME ?? "NexoraTestBot");
  const catalogBot = botHandle(env.CATALOG_TELEGRAM_USERNAME);
  const liveBot = botHandle(env.LIVE_BOT_USERNAME);
  const c = evidence?.catalog;
  const catalogChecks = {
    dedicatedDeployment: mode === "catalog" && matches(c, release, now, HOUR) &&
      c.workerName === CATALOG_WORKER_NAME && c.databaseBound === false && !env.DB,
    distinctBot: handlesDistinct(sandboxBot, catalogBot) && catalogBot !== "nexoratestbot" && botHandle(c?.actualBotUsername) === catalogBot,
    approvedCatalog: env.LIVE_CATALOG_PUBLIC_APPROVAL === "YES" && c?.catalogPublicationApproved === true,
    readOnlyCredential: c?.providerCredentialVerifiedReadOnly === true && c?.separateFromCommerceCredential === true,
    catalogSurface: c?.catalogOnlyRoutesVerified === true && c?.checkoutBlocked === true && c?.publicFieldsOnly === true,
    freshCatalog: fresh(c?.catalogVerifiedAt, now, 10 * MIN) && c?.inventoryVerified === true
  };

  const id = evidence?.liveIdentity;
  const p = evidence?.payment;
  const f = evidence?.fulfillment;
  const q = evidence?.quote;
  const r = evidence?.recovery;
  const liveChecks = {
    commerceMode: mode === "live" && env.LIVE_DEPLOYMENT_MARKER === LIVE_DEPLOYMENT_MARKER,
    exactDeployment: matches(id, release, now, HOUR) && id.workerName === LIVE_WORKER_NAME &&
      id.databaseName === LIVE_DATABASE_NAME && id.databaseMarker === LIVE_DATABASE_MARKER &&
      id.separateWebhookCredentialsVerified === true,
    distinctBot: handlesDistinct(sandboxBot, catalogBot, liveBot) && botHandle(id?.actualBotUsername) === liveBot,
    paymentApproved: matches(p, release, now, 24 * HOUR) && p.method === "XTR" &&
      p.ownerApproved === true && p.telegramEligibilityVerified === true && p.paymentEndpointExercisedInTest === true,
    fundsConfirmed: matches(p, release, now, 24 * HOUR) && p.fundsVerified === true && fresh(p.fundsVerifiedAt, now, 5 * MIN),
    refundsVerified: matches(p, release, now, 24 * HOUR) && p.refundPathVerified === true && p.duplicateRefundBlocked === true,
    freshStock: matches(q, release, now, HOUR) && q.supplierStockVerified === true && fresh(q.stockVerifiedAt, now, 5 * MIN),
    freshRate: matches(q, release, now, HOUR) && q.rateSourceVerified === true && q.currencyUnitsVerified === true &&
      fresh(q.rateVerifiedAt, now, 5 * MIN) && q.quotePinnedToOrder === true,
    backendEvidence: matches(f, release, now, 24 * HOUR) && f.originalBuyerOnly === true &&
      f.paymentVerifiedBeforeDelivery === true && f.productionBackendContractVerified === true &&
      f.receiptOnlyAfterConfirmedFulfillment === true,
    duplicatesAndReconciliation: matches(f, release, now, 24 * HOUR) && f.duplicateChargesBlocked === true &&
      f.duplicateSupplierOrdersBlocked === true && f.timeoutReconciliationDrilled === true,
    pauseAndRecovery: matches(r, release, now, 24 * HOUR) && r.pauseStopsNewOrders === true &&
      r.inFlightStatePreserved === true && r.rollbackRehearsed === true && r.restoreRehearsed === true &&
      r.alertsObserved === true
  };

  const catalogBlockers = Object.keys(catalogChecks).filter(key => !catalogChecks[key]);
  const commerceBlockers = Object.keys(liveChecks).filter(key => !liveChecks[key]);
  return {
    mode,
    catalogOnlyReady: catalogBlockers.length === 0,
    commercePrerequisitesMet: commerceBlockers.length === 0,
    checks: { catalog: catalogChecks, commerce: liveChecks },
    blockers: { catalog: catalogBlockers, commerce: ["COMMERCE_DISABLED_IN_CURRENT_RELEASE", ...commerceBlockers] },
    realOperations: REAL_OPERATIONS_LOCKED
  };
}
