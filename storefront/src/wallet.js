/**
 * NEXORA storefront mock-only wallet.
 * The caller must enforce operator/customer authorization and save the returned
 * snapshot in one serialized transaction. Within that transaction also reserve
 * topup.submit's normalized receipt ref globally across customer wallets, since
 * no per-customer state can provide cross-customer uniqueness.
 *
 * createWallet() -> {version:1, entries:[]}
 * walletAction(wallet,{action,amount,ref,reason,now}) -> {
 *   wallet, status, balanceToman, heldToman, availableToman, entry, replayed
 * }
 * Amounts are positive integer toman, not IRR; effect amounts in entries are signed.
 * Supply an explicit UTC ISO timestamp or epoch milliseconds for each new action.
 * Use the same ref for topup submit/approval, checkout debit/refund, or withdrawal
 * request/review. Only test DEMO- references are accepted for topup/withdrawal.
 * Approval of a requested withdrawal changes local mock accounting ONLY. This
 * module accepts no bank/card/contact fields, calls no providers, and never pays.
 */
const VERSION = 1;
const ADD = new Set(["topup.submit", "checkout.debit", "adjust.credit", "adjust.debit", "withdraw.request"]);
const KNOWN = new Set([...ADD, "topup.approve", "topup.reject", "checkout.refund", "withdraw.approve", "withdraw.reject"]);
const STATUS = {
  "topup.submit": "pending_topup", "topup.approve": "credited", "topup.reject": "rejected",
  "checkout.debit": "debited", "checkout.refund": "refunded", "adjust.credit": "adjusted", "adjust.debit": "adjusted",
  "withdraw.request": "withdrawal_held", "withdraw.approve": "withdrawal_mock_settled", "withdraw.reject": "withdrawal_released"
};

export class MockWalletError extends Error {
  constructor(code) { super(code); this.name = "MockWalletError"; this.code = code; }
}
const fail = code => { throw new MockWalletError(code); };
const asciiDigits = value => value.replace(/[۰-۹٠-٩]/g,d=>String(d.charCodeAt(0)-(d>="۰"?0x06f0:0x0660)));

function toAmount(value) {
  const clean = typeof value === "string" ? asciiDigits(value.trim()) : value;
  const n = typeof clean === "number" ? clean : typeof clean === "string" && /^[1-9]\d{0,15}$/.test(clean) ? Number(clean) : NaN;
  if (!Number.isSafeInteger(n) || n < 1) fail("WALLET_AMOUNT_INVALID");
  return n;
}
function toRef(action, value) {
  if (typeof value !== "string") fail("WALLET_REF_INVALID");
  const clean = value.trim();
  if (action.startsWith("topup.") || action.startsWith("withdraw.")) {
    const upper = clean.toUpperCase();
    if (!/^DEMO-[A-Z0-9][A-Z0-9-]{2,57}$/.test(upper) ||
        (/^DEMO-[\d-]+$/.test(upper)&&/\d{12,}/.test(upper.replace(/[^\d]/g,"")))) fail("WALLET_MOCK_REF_REQUIRED");
    return upper;
  }
  if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{2,63}$/.test(clean)) fail("WALLET_REF_INVALID");
  return clean;
}
function toReason(value, required) {
  if (value === undefined || value === null || value === "") {
    if (required) fail("WALLET_REASON_REQUIRED");
    return null;
  }
  if (typeof value !== "string") fail("WALLET_REASON_INVALID");
  const clean = value.replace(/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g, " ").replace(/\s+/gu, " ").trim();
  if (clean.length < 3 || clean.length > 120 || /\d{12,}/.test(asciiDigits(clean).replace(/[ -]/g,"")))
    fail("WALLET_REASON_INVALID");
  return clean;
}
function toTimestamp(now) {
  const valid = typeof now === "number" ? Number.isSafeInteger(now) && now >= 0 :
    typeof now === "string" && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(now);
  if (!valid) fail("WALLET_TIMESTAMP_INVALID");
  const date = new Date(now);
  if (!Number.isFinite(date.getTime()) || date.getUTCFullYear() > 9999) fail("WALLET_TIMESTAMP_INVALID");
  const iso = date.toISOString();
  if(typeof now==="string" && iso!==now.replace(/(?:\.\d{3})?Z$/,s=>s.length===1?".000Z":s))
    fail("WALLET_TIMESTAMP_INVALID");
  return iso;
}
export function createWallet() { return {version:VERSION,entries:[]}; }

function signed(view, action, ref, amount) {
  const prior = view.latest.get(ref);
  if (ADD.has(action) && prior) fail("WALLET_REF_CONFLICT");
  if (action === "topup.approve" || action === "topup.reject") {
    if (prior?.action !== "topup.submit") fail("WALLET_TOPUP_NOT_PENDING");
    return [action === "topup.approve" ? amount : 0, 0];
  }
  if (action === "checkout.refund") {
    if (prior?.action !== "checkout.debit") fail("WALLET_DEBIT_NOT_REFUNDABLE");
    return [amount, 0];
  }
  if (action === "withdraw.approve" || action === "withdraw.reject") {
    if (prior?.action !== "withdraw.request") fail("WALLET_WITHDRAWAL_NOT_HELD");
    return [action === "withdraw.approve" ? -amount : 0, -amount];
  }
  if (action === "checkout.debit" || action === "adjust.debit" || action === "withdraw.request") {
    if (view.balance - view.held < amount) fail("WALLET_INSUFFICIENT");
    return action === "withdraw.request" ? [0, amount] : [-amount, 0];
  }
  if (action === "adjust.credit") return [amount, 0];
  return [0, 0];
}
function append(view, input) {
  const {action,ref,reason,at} = input;
  const target = view.latest.get(ref);
  const amount = ADD.has(action) ? input.amount : (target?.amountToman ?? input.amount);
  const [balanceEffectToman, heldEffectToman] = signed(view,action,ref,amount);
  if (!ADD.has(action) && input.amount !== null && input.amount !== amount) fail("WALLET_LINK_AMOUNT_MISMATCH");
  const balance = view.balance + balanceEffectToman, held = view.held + heldEffectToman;
  if (!Number.isSafeInteger(balance) || !Number.isSafeInteger(held)) fail("WALLET_OVERFLOW");
  if (balance<held || held<0) fail("WALLET_STATE_INVALID");
  const entry = {action, ref, amountToman:amount, reason, at, balanceEffectToman, heldEffectToman};
  view.entries.push(entry);
  view.latest.set(ref,entry);
  view.actions.set(action+":"+ref,entry);
  view.balance=balance;
  view.held=held;
  return entry;
}
function computed(wallet) {
  if (wallet?.version!==VERSION || !Array.isArray(wallet.entries)) fail("WALLET_STATE_INVALID");
  const view={entries:[],latest:new Map(),actions:new Map(),balance:0,held:0};
  try {
    for (const e of wallet.entries) {
      if (!KNOWN.has(e?.action) || !Number.isSafeInteger(e.amountToman) || e.amountToman<1 ||
          e.ref!==toRef(e.action,e.ref) || e.at!==toTimestamp(e.at) ||
          e.reason!==toReason(e.reason,e.action.startsWith("adjust."))) fail("WALLET_STATE_INVALID");
      const entry=append(view,{action:e.action,ref:e.ref,amount:e.amountToman,reason:e.reason,at:e.at});
      if (e.balanceEffectToman!==entry.balanceEffectToman || e.heldEffectToman!==entry.heldEffectToman)
        fail("WALLET_STATE_INVALID");
    }
  } catch { fail("WALLET_STATE_INVALID"); }
  return view;
}
const totals = view => ({balanceToman:view.balance,heldToman:view.held,availableToman:view.balance-view.held});
export const walletSummary = wallet => totals(computed(wallet));
export const normalizeMockWalletRef = toRef;

export function walletAction(wallet,{action,amount,ref,reason,now}={}) {
  if (!KNOWN.has(action)) fail("WALLET_ACTION_INVALID");
  const key=toRef(action,ref);
  const why=toReason(reason,action.startsWith("adjust."));
  const money=(ADD.has(action) || amount!==undefined&&amount!==null) ? toAmount(amount) : null;
  const view=computed(wallet), seen=view.actions.get(action+":"+key);
  if (seen) {
    if ((money!==null && money!==seen.amountToman) || seen.reason!==why) fail("WALLET_REPLAY_CONFLICT");
    return {wallet:{version:VERSION,entries:view.entries},status:STATUS[view.latest.get(key).action],
      ...totals(view),entry:seen,replayed:true};
  }
  const entry=append(view,{action,ref:key,amount:money,reason:why,at:toTimestamp(now)});
  return {wallet:{version:VERSION,entries:view.entries},status:STATUS[action],...totals(view),entry,replayed:false};
}
