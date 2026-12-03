import test from "node:test";
import assert from "node:assert/strict";
import {
  evaluateLiveLaunchReadiness, REAL_OPERATIONS_LOCKED,
  LIVE_DEPLOYMENT_MARKER, LIVE_DATABASE_MARKER
} from "../src/core/live-launch-readiness.js";

const release = "7".repeat(40);
const now = Date.parse("2026-12-03T14:00:00Z");
const base = { RELEASE_SHA: release, CATALOG_TELEGRAM_USERNAME: "NexoraCatalogBot", LIVE_BOT_USERNAME: "NexoraCommerceBot" };
const meta = { release, verifiedAt: now - 60_000 };
const fixture = {
  catalog: {
    ...meta, workerName: "nexora-catalog", databaseBound: false, actualBotUsername: "@NexoraCatalogBot",
    catalogPublicationApproved: true, providerCredentialVerifiedReadOnly: true, separateFromCommerceCredential: true,
    catalogOnlyRoutesVerified: true, checkoutBlocked: true, publicFieldsOnly: true,
    catalogVerifiedAt: now - 60_000, inventoryVerified: true
  },
  liveIdentity: {
    ...meta, workerName: "nexora-live", databaseName: "nexora-live", databaseMarker: LIVE_DATABASE_MARKER,
    separateWebhookCredentialsVerified: true, actualBotUsername: "nexoracommercebot"
  },
  payment: {
    ...meta, method: "XTR", ownerApproved: true, telegramEligibilityVerified: true, paymentEndpointExercisedInTest: true,
    fundsVerified: true, fundsVerifiedAt: now - 60_000, refundPathVerified: true, duplicateRefundBlocked: true
  },
  quote: {
    ...meta, supplierStockVerified: true, stockVerifiedAt: now - 60_000, rateSourceVerified: true,
    currencyUnitsVerified: true, rateVerifiedAt: now - 60_000, quotePinnedToOrder: true
  },
  fulfillment: {
    ...meta, originalBuyerOnly: true, paymentVerifiedBeforeDelivery: true, productionBackendContractVerified: true,
    receiptOnlyAfterConfirmedFulfillment: true, duplicateChargesBlocked: true, duplicateSupplierOrdersBlocked: true,
    timeoutReconciliationDrilled: true
  },
  recovery: {
    ...meta, pauseStopsNewOrders: true, inFlightStatePreserved: true,
    rollbackRehearsed: true, restoreRehearsed: true, alertsObserved: true
  }
};

test("a separately approved read-only catalog has no D1 and never enables commerce", () => {
  const env = { ...base, APP_MODE: "catalog", LIVE_CATALOG_PUBLIC_APPROVAL: "YES" };
  const measure = current => evaluateLiveLaunchReadiness(current, fixture, { now });
  const result = measure(env);
  assert.equal(result.catalogOnlyReady, true);
  assert.equal(result.commercePrerequisitesMet, false);
  assert.ok(Object.values(result.realOperations).every(value => value === false));
  assert.equal(measure({ ...env, LIVE_CATALOG_PUBLIC_APPROVAL: "NO" }).catalogOnlyReady, false);
  assert.equal(measure({ ...env, DB: {} }).catalogOnlyReady, false);
  assert.equal(measure({ ...env, CATALOG_TELEGRAM_USERNAME: "@NEXORATESTBOT" }).catalogOnlyReady, false);
  assert.equal(evaluateLiveLaunchReadiness(env, {
    ...fixture, catalog: { ...fixture.catalog, checkoutBlocked: false }
  }, { now }).catalogOnlyReady, false);
});

test("even perfect release-bound evidence never grants a real operation on this release", () => {
  const env = { ...base, APP_MODE: "live", LIVE_DEPLOYMENT_MARKER, LIVE_MODE_APPROVED: "YES" };
  const result = evaluateLiveLaunchReadiness(env, fixture, { now });
  assert.equal(result.catalogOnlyReady, false);
  assert.equal(result.commercePrerequisitesMet, true);
  assert.deepEqual(result.blockers.commerce, ["COMMERCE_DISABLED_IN_CURRENT_RELEASE"]);
  assert.strictEqual(result.realOperations, REAL_OPERATIONS_LOCKED);
  assert.ok(Object.isFrozen(result.realOperations));
  assert.ok(Object.values(result.realOperations).every(value => value === false));
});

test("stale, future, mismatched-release and unsafe readiness evidence fail closed, flags alone are not evidence", () => {
  const env = { ...base, APP_MODE: "live", LIVE_DEPLOYMENT_MARKER, LIVE_MODE_APPROVED: "YES", PAGLU_API_KEY: "TEST_DO_NOT_EXPOSE" };
  const result = evaluateLiveLaunchReadiness(env, {
    ...fixture,
    liveIdentity: { ...fixture.liveIdentity, databaseMarker: "nexora-sandbox-v1" },
    payment: { ...fixture.payment, method: "CARD", fundsVerifiedAt: now + 1 },
    fulfillment: { ...fixture.fulfillment, release: "f".repeat(40) },
    quote: { ...fixture.quote, stockVerifiedAt: now - 301_000, rateVerifiedAt: now - 300_001 },
    recovery: { ...fixture.recovery, inFlightStatePreserved: false }
  }, { now });
  assert.equal(result.commercePrerequisitesMet, false);
  for (const name of ["exactDeployment", "paymentApproved", "fundsConfirmed", "freshStock", "freshRate", "backendEvidence",
    "duplicatesAndReconciliation", "pauseAndRecovery"]) assert.equal(result.checks.commerce[name], false, name);
  assert.equal(evaluateLiveLaunchReadiness(env, {}, { now }).commercePrerequisitesMet, false);
  assert.doesNotMatch(JSON.stringify(result), /TEST_DO_NOT_EXPOSE/);
});
