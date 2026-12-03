import test from "node:test";
import assert from "node:assert/strict";
import {
  growthEmpty, createCoupon, reserveCoupon, settleCoupon, attributeReferral,
  confirmReferralDelivery, markReferralRefund, settleReferralReward, getReferralStats
} from "../src/growth.js";

const coupon = { actorId: "owner", ownerId: "owner", code: "DEMO10", discount: 10, expiresAt: 100, now: 1 };
const checkout = { code: "demo10", userId: "first", orderId: "order1", unitPrice: 70, unitFloor: 60, quantity: 2, now: 99 };

test("owner creates an immutable fixed coupon; reject non-finite prices, expiry and floor violations", () => {
  const clean = growthEmpty();
  assert.equal(createCoupon(clean, { ...coupon, actorId: "buyer" }).reason, "owner-required");
  assert.equal(createCoupon(clean, { ...coupon, discount: 1.2 }).reason, "invalid-coupon");
  assert.equal(createCoupon(clean, { ...coupon, code: "Dß" }).reason, "invalid-coupon");
  assert.equal(createCoupon(clean, { ...coupon, expiresAt: 1 }).reason, "invalid-coupon");
  const created = createCoupon(clean, coupon);
  assert.equal(created.ok, true);
  assert.deepEqual(clean, growthEmpty());
  assert.equal(createCoupon(created.state, { ...coupon, code: " demo10 " }).reason, "coupon-exists");
  assert.equal(reserveCoupon(created.state, { ...checkout, now: 100 }).reason, "coupon-expired");
  assert.equal(reserveCoupon(created.state, { ...checkout, unitPrice: Number.MAX_SAFE_INTEGER }).reason, "invalid-price");
  assert.equal(reserveCoupon(created.state, { ...checkout, unitFloor: 66 }).reason, "below-floor");
  assert.equal(reserveCoupon(created.state, { ...checkout, unitCost: 66 }).reason, "below-floor");
  assert.equal(reserveCoupon(created.state, { ...checkout, unitFloor: undefined }).reason, "invalid-reservation");
  const valid = reserveCoupon(created.state, checkout);
  assert.equal(valid.reservation.total, 130);
  assert.equal(valid.reservation.discount, 10);
  assert.equal(valid.reservation.status, "reserved");
  assert.equal(reserveCoupon(valid.state, { ...checkout, now: 200 }).duplicate, true);
  assert.equal(reserveCoupon(valid.state, { ...checkout, unitFloor: 59 }).reason, "order-conflict");
  assert.equal(reserveCoupon(valid.state, { ...checkout, userId: "other" }).reason, "order-conflict");
});

test("public uses are limited atomically by reservations; releases free a use; commit is final", () => {
  let state = createCoupon(growthEmpty(), { ...coupon, maxUses: 1 }).state;
  state = reserveCoupon(state, checkout).state;
  assert.equal(reserveCoupon(state, { ...checkout, orderId: "order2" }).reason, "already-used");
  assert.equal(reserveCoupon(state, { ...checkout, userId: "other", orderId: "order2" }).reason, "coupon-exhausted");
  state = settleCoupon(state, { orderId: "order1", outcome: "release" }).state;
  assert.equal(settleCoupon(state, { orderId: "order1", outcome: "release" }).duplicate, true);
  assert.equal(settleCoupon(state, { orderId: "order1", outcome: "commit" }).reason, "already-settled");
  assert.equal(reserveCoupon(state, checkout).reason, "order-released");
  state = reserveCoupon(state, { ...checkout, userId: "other", orderId: "order2" }).state;
  state = settleCoupon(state, { orderId: "order2", outcome: "commit" }).state;
  assert.equal(settleCoupon(state, { orderId: "order2", outcome: "commit" }).duplicate, true);
  assert.equal(settleCoupon(state, { orderId: "order2", outcome: "release" }).reason, "already-settled");
  assert.equal(reserveCoupon(state, { ...checkout, orderId: "order3" }).reason, "coupon-exhausted");
});

test("public coupon may serve distinct buyers; assigned one-time code is bound to the named buyer", () => {
  let state = createCoupon(growthEmpty(), coupon).state;
  state = reserveCoupon(state, checkout).state;
  assert.equal(reserveCoupon(state, { ...checkout, userId: "other", orderId: "order2" }).ok, true);
  state = settleCoupon(state, { orderId: "order1", outcome: "commit" }).state;
  assert.equal(reserveCoupon(state, { ...checkout, orderId: "retry" }).reason, "already-used");
  state = createCoupon(state, { ...coupon, code: "VIP", assignedUserId: "other" }).state;
  assert.equal(reserveCoupon(state, { ...checkout, code: "vip", orderId: "order3" }).reason, "not-assigned");
  state = reserveCoupon(state, { ...checkout, code: "vip", userId: "other", orderId: "order3" }).state;
  assert.equal(reserveCoupon(state, { ...checkout, code: "vip", userId: "other", orderId: "order4" }).reason, "already-used");
});

test("confirmed non-refunded first delivery, hold, default-off issuance and refund reversal", () => {
  let state = growthEmpty();
  const link = { referrerId: "owner", buyerId: "buyer", firstStart: true };
  const event = { buyerId: "buyer", orderId: "order1", status: "delivered", paymentConfirmed: true, now: 30 };
  assert.equal(attributeReferral(state, { ...link, referrerId: "buyer" }).reason, "invalid-referral");
  assert.equal(attributeReferral(state, { ...link, firstStart: false }).reason, "not-first-start");
  state = attributeReferral(state, link).state;
  assert.equal(attributeReferral(state, link).duplicate, true);
  assert.equal(attributeReferral(state, { ...link, referrerId: "other" }).reason, "already-attributed");
  assert.equal(confirmReferralDelivery(state, { ...event, paymentConfirmed: false }).reason, "unconfirmed-delivery");
  assert.equal(confirmReferralDelivery(state, { ...event, status: "pending" }).reason, "unconfirmed-delivery");
  state = confirmReferralDelivery(state, event).state;
  state = confirmReferralDelivery(state, { ...event, orderId: "order2", now: 31 }).state;
  assert.equal(confirmReferralDelivery(state, { ...event, buyerId: "other" }).reason, "order-conflict");
  assert.equal(settleReferralReward(state, { buyerId: "buyer", now: 34, holdMs: 5, rewardAmount: 10 }).reason, "in-hold");
  assert.equal(settleReferralReward(state, { buyerId: "buyer", now: 35, holdMs: 5 }).reason, "reward-off");
  assert.equal(Object.keys(state.rewards).length, 0);

  state = markReferralRefund(state, { ...event, now: 34 }).state;
  assert.equal(settleReferralReward(state, { buyerId: "buyer", now: 35, holdMs: 5, rewardAmount: 10 }).reason, "in-hold");
  const result = settleReferralReward(state, { buyerId: "buyer", now: 36, holdMs: 5, rewardAmount: 10 });
  assert.equal(result.issued, true);
  assert.equal(result.reward.orderId, "order2");
  assert.equal(result.reward.amount, 10);
  state = result.state;
  const replay = settleReferralReward(state, { buyerId: "buyer", now: 50, holdMs: 5, rewardAmount: 50 });
  assert.equal(replay.issued, false);
  assert.equal(replay.reward.amount, 10);
  assert.deepEqual(getReferralStats(state, "owner"), { attributed: 1, delivered: 1, rewarded: 1 });
  assert.deepEqual(getReferralStats(state, "other"), { attributed: 0, delivered: 0, rewarded: 0 });
  assert.equal(markReferralRefund(state, { buyerId: "other", orderId: "order2", now: 42 }).reason, "invalid-refund");
  const reversal = markReferralRefund(state, { buyerId: "buyer", orderId: "order2", now: 42 });
  assert.equal(reversal.rewardReversal.reversalKey, "referral-reversal:buyer");
  assert.equal(reversal.rewardReversal.status, "reversed");
  state = reversal.state;
  assert.equal(markReferralRefund(state, { buyerId: "buyer", orderId: "order2", now: 42 }).rewardReversal, undefined);
  assert.equal(confirmReferralDelivery(state, { ...event, orderId: "order2", now: 44 }).duplicate, true);
  assert.deepEqual(getReferralStats(state, "owner"), { attributed: 1, delivered: 0, rewarded: 0 });
  state = confirmReferralDelivery(state, { ...event, orderId: "order3", now: 45 }).state;
  assert.equal(settleReferralReward(state, { buyerId: "buyer", now: 50, holdMs: 5, rewardAmount: 50 }).issued, false);
});
