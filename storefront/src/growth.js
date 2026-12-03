// Immutable, serializable storefront domain state. The caller persists each
// result atomically with order changes, and authenticates owner/buyer identity.
// These functions make no external calls or money movements.
export function growthEmpty() {
  return { coupons: {}, couponReservations: {}, referrals: {}, deliveries: {}, rewards: {} };
}

const own = (map, key) => Object.hasOwn(map, key) ? map[key] : undefined;
const id = value => {
  if (typeof value !== "string" && !Number.isSafeInteger(value)) return null;
  const key = String(value);
  return /^[A-Za-z0-9][A-Za-z0-9:_-]{0,95}$/.test(key) ? key : null;
};
const codeKey = value => {
  if (typeof value !== "string") return null;
  const key = value.trim();
  return /^[A-Za-z0-9][A-Za-z0-9_-]{1,39}$/.test(key) ? key.toUpperCase() : null;
};
const pos = n => Number.isSafeInteger(n) && n > 0;
const nat = n => Number.isSafeInteger(n) && n >= 0;
const failure = (state, reason) => ({ ok: false, state, reason });
const success = (state, values = {}) => ({ ok: true, state, ...values });
const replace = (state, field, key, value) => ({ ...state, [field]: { ...state[field], [key]: value } });

export function createCoupon(state, { actorId, ownerId, code, discount, expiresAt, maxUses = null, assignedUserId = null, now }) {
  const author = id(actorId), owner = id(ownerId);
  if (!owner || author !== owner) return failure(state, "owner-required");
  const key = codeKey(code);
  const assignee = assignedUserId === null ? null : id(assignedUserId);
  if (!key || !pos(discount) || !nat(now) || !nat(expiresAt) || expiresAt <= now ||
      (assignedUserId !== null && assignee === null) || (maxUses !== null && !pos(maxUses)) ||
      (assignee && maxUses !== null && maxUses !== 1)) return failure(state, "invalid-coupon");
  if (own(state.coupons, key)) return failure(state, "coupon-exists");
  const coupon = { code: key, discount, expiresAt, maxUses: assignee ? 1 : maxUses, assignedUserId: assignee };
  return success(replace(state, "coupons", key, coupon), { coupon });
}

export function reserveCoupon(state, { code, userId, orderId, unitPrice, unitFloor, unitCost = unitFloor, quantity, now }) {
  const key = codeKey(code), user = id(userId), order = id(orderId);
  if (!key || !user || !order || !pos(unitPrice) || !nat(unitFloor) || !nat(unitCost) || !pos(quantity) || !nat(now))
    return failure(state, "invalid-reservation");
  const subtotal = unitPrice * quantity;
  const floor = Math.max(unitFloor, unitCost) * quantity;
  if (!pos(subtotal) || !nat(floor) || floor > subtotal) return failure(state, "invalid-price");
  const prior = own(state.couponReservations, order);
  if (prior) {
    if (prior.code !== key || prior.userId !== user || prior.unitPrice !== unitPrice ||
        prior.unitFloor !== unitFloor || prior.unitCost !== unitCost || prior.quantity !== quantity)
      return failure(state, "order-conflict");
    return prior.status === "released" ? failure(state, "order-released") :
      success(state, { reservation: prior, duplicate: true });
  }
  const coupon = own(state.coupons, key);
  if (!coupon) return failure(state, "coupon-not-found");
  if (coupon.expiresAt <= now) return failure(state, "coupon-expired");
  if (coupon.assignedUserId !== null && coupon.assignedUserId !== user) return failure(state, "not-assigned");
  const used = Object.values(state.couponReservations).filter(r => r.code === key && r.status !== "released");
  if (used.some(r => r.userId === user)) return failure(state, "already-used");
  if (coupon.maxUses !== null && used.length >= coupon.maxUses) return failure(state, "coupon-exhausted");
  if (subtotal - coupon.discount < floor) return failure(state, "below-floor");
  const reservation = { orderId: order, userId: user, code: key, status: "reserved",
    unitPrice, unitFloor, unitCost, quantity, subtotal, discount: coupon.discount, total: subtotal - coupon.discount };
  return success(replace(state, "couponReservations", order, reservation), { reservation });
}

export function settleCoupon(state, { orderId, outcome }) {
  const order = id(orderId);
  const final = outcome === "commit" ? "committed" : outcome === "release" ? "released" : null;
  if (!order || !final) return failure(state, "invalid-outcome");
  const prior = own(state.couponReservations, order);
  if (!prior) return failure(state, "unknown-reservation");
  if (prior.status === final) return success(state, { reservation: prior, duplicate: true });
  if (prior.status !== "reserved") return failure(state, "already-settled");
  const reservation = { ...prior, status: final };
  return success(replace(state, "couponReservations", order, reservation), { reservation });
}

export function attributeReferral(state, { referrerId, buyerId, firstStart }) {
  const referrer = id(referrerId), buyer = id(buyerId);
  if (!referrer || !buyer || referrer === buyer) return failure(state, "invalid-referral");
  const existing = own(state.referrals, buyer);
  if (existing) return existing.referrerId === referrer ?
    success(state, { referral: existing, duplicate: true }) : failure(state, "already-attributed");
  // Existing purchases must never turn into referral purchases on attribution.
  if (firstStart !== true || Object.values(state.deliveries).some(x => x.buyerId === buyer))
    return failure(state, "not-first-start");
  const referral = { referrerId: referrer, buyerId: buyer };
  return success(replace(state, "referrals", buyer, referral), { referral });
}

// Invoke this only for an authoritative, paid, delivered order, not a pending
// receipt or funding/top-up. Refund and retry are separate event transitions.
export function confirmReferralDelivery(state, { buyerId, orderId, status, paymentConfirmed, now }) {
  const buyer = id(buyerId), order = id(orderId);
  if (!buyer || !order || !nat(now) || status !== "delivered" || paymentConfirmed !== true)
    return failure(state, "unconfirmed-delivery");
  const prior = own(state.deliveries, order);
  if (prior) return prior.buyerId === buyer ? success(state, { delivery: prior, duplicate: true }) :
    failure(state, "order-conflict");
  const delivery = { buyerId: buyer, orderId: order, deliveredAt: now, refundedAt: null };
  return success(replace(state, "deliveries", order, delivery), { delivery });
}

export function markReferralRefund(state, { buyerId, orderId, now }) {
  const buyer = id(buyerId), order = id(orderId);
  const prior = order && own(state.deliveries, order);
  if (!prior || !buyer || prior.buyerId !== buyer || !nat(now) || now < prior.deliveredAt)
    return failure(state, "invalid-refund");
  if (prior.refundedAt !== null) return success(state, { delivery: prior, duplicate: true });
  const delivery = { ...prior, refundedAt: now };
  let next = replace(state, "deliveries", order, delivery);
  const reward = own(state.rewards, buyer);
  if (!reward || reward.orderId !== order || reward.status !== "issued") return success(next, { delivery });
  // This is a replay-safe ledger instruction, NOT a withdrawal or payment.
  const rewardReversal = { ...reward, status: "reversed", reversalKey: "referral-reversal:" + buyer, reversedAt: now };
  next = replace(next, "rewards", buyer, rewardReversal);
  return success(next, { delivery, rewardReversal });
}

const firstDelivery = (state, buyer) => Object.values(state.deliveries)
  .filter(x => x.buyerId === buyer && x.refundedAt === null)
  .sort((a, b) => a.deliveredAt - b.deliveredAt || (a.orderId < b.orderId ? -1 : a.orderId > b.orderId ? 1 : 0))[0];

export function settleReferralReward(state, { buyerId, now, holdMs = 0, rewardAmount = 0 }) {
  const buyer = id(buyerId);
  if (!buyer || !nat(now) || !nat(holdMs) || !nat(rewardAmount)) return failure(state, "invalid-referral-policy");
  const link = own(state.referrals, buyer);
  if (!link) return failure(state, "no-referral");
  const prior = own(state.rewards, buyer);
  if (prior) return success(state, { reward: prior, duplicate: true, issued: false });
  const delivery = firstDelivery(state, buyer);
  if (!delivery) return failure(state, "no-confirmed-delivery");
  if (now < delivery.deliveredAt || now - delivery.deliveredAt < holdMs) return failure(state, "in-hold");
  if (!rewardAmount) return success(state, { eligible: true, issued: false, reason: "reward-off" });
  const reward = { key: "referral-credit:" + buyer, buyerId: buyer, referrerId: link.referrerId,
    orderId: delivery.orderId, amount: rewardAmount, status: "issued", issuedAt: now };
  return success(replace(state, "rewards", buyer, reward), { eligible: true, issued: true, reward });
}

export function getReferralStats(state, referrerId) {
  const referrer = id(referrerId);
  const links = Object.values(state.referrals).filter(x => x.referrerId === referrer);
  return {
    attributed: links.length,
    delivered: links.filter(x => firstDelivery(state, x.buyerId)).length,
    rewarded: links.filter(x => own(state.rewards, x.buyerId)?.status === "issued").length
  };
}
