import test from "node:test";
import assert from "node:assert/strict";
import { createWallet, walletAction, walletSummary, normalizeMockWalletRef, MockWalletError } from "../src/wallet.js";

const time="2026-12-03T11:40:00.000Z";
const go=(w,action,ref,amount,reason)=>walletAction(w,{action,ref,amount,reason,now:time});
const code=x=>e=>e instanceof MockWalletError && e.code===x && e.message===x;
function fund(amount){
  const p=go(createWallet(),"topup.submit","DEMO-START",amount);
  return go(p.wallet,"topup.approve","DEMO-START");
}

test("arbitrary integer test topup is inert until approval and is posted once per normalized receipt",()=>{
  const w=createWallet();
  const intent=go(w,"topup.submit"," demo-q123 ", "۱۲۳۴۵");
  assert.deepEqual(w,{version:1,entries:[]});
  assert.equal(intent.status,"pending_topup");
  assert.equal(normalizeMockWalletRef("topup.submit","demo-q123"),"DEMO-Q123");
  assert.equal(intent.wallet.entries[0].ref,"DEMO-Q123");
  assert.equal(intent.wallet.entries[0].amountToman,12345);
  assert.equal(intent.wallet.entries[0].at,time);
  assert.equal(intent.balanceToman,0);
  assert.throws(()=>go(intent.wallet,"topup.approve","DEMO-Q123",1),code("WALLET_LINK_AMOUNT_MISMATCH"));
  const approval=go(intent.wallet,"topup.approve","DEMO-Q123");
  assert.equal(approval.status,"credited");
  assert.equal(approval.balanceToman,12345);
  assert.equal(go(approval.wallet,"topup.submit","demo-q123",12345).status,"credited");
  assert.equal(go(approval.wallet,"topup.approve","DEMO-Q123").replayed,true);
  assert.equal(go(approval.wallet,"topup.approve","DEMO-Q123").wallet.entries.length,2);
  assert.throws(()=>go(approval.wallet,"topup.submit","demo-q123",12346),code("WALLET_REPLAY_CONFLICT"));
  assert.throws(()=>go(approval.wallet,"topup.reject","DEMO-Q123"),code("WALLET_TOPUP_NOT_PENDING"));
  const other=go(approval.wallet,"topup.submit","DEMO-DENIED",321);
  const closed=go(other.wallet,"topup.reject","DEMO-DENIED");
  assert.equal(closed.status,"rejected");
  assert.equal(closed.balanceToman,12345);
  assert.throws(()=>go(closed.wallet,"topup.approve","DEMO-DENIED"),code("WALLET_TOPUP_NOT_PENDING"));
  assert.deepEqual(walletSummary(JSON.parse(JSON.stringify(closed.wallet))),
    {balanceToman:12345,heldToman:0,availableToman:12345});
});

test("checkout debits only available funds once and refund can restore only its original debit",()=>{
  const w=fund(101).wallet;
  assert.throws(()=>go(w,"checkout.debit","cart-002",102),code("WALLET_INSUFFICIENT"));
  const buy=go(w,"checkout.debit","cart-001",81);
  assert.equal(buy.wallet.entries.at(-1).balanceEffectToman,-81);
  assert.equal(buy.availableToman,20);
  assert.equal(go(buy.wallet,"checkout.debit","cart-001",81).replayed,true);
  assert.throws(()=>go(buy.wallet,"checkout.debit","cart-001",1),code("WALLET_REPLAY_CONFLICT"));
  assert.throws(()=>go(buy.wallet,"checkout.refund","cart-001",2),code("WALLET_LINK_AMOUNT_MISMATCH"));
  assert.throws(()=>go(buy.wallet,"checkout.refund","cart-002"),code("WALLET_DEBIT_NOT_REFUNDABLE"));
  const refund=go(buy.wallet,"checkout.refund","cart-001");
  assert.equal(refund.entry.amountToman,81);
  assert.equal(refund.status,"refunded");
  assert.equal(refund.availableToman,101);
  assert.equal(go(refund.wallet,"checkout.refund","cart-001").replayed,true);
  assert.equal(go(refund.wallet,"checkout.debit","cart-001",81).status,"refunded");
});

test("test withdrawals hold before review, reject releases, and approval is mock-only exactly once",()=>{
  const w=fund(2000).wallet;
  const ask=go(w,"withdraw.request","DEMO-W01",1999);
  assert.equal(ask.status,"withdrawal_held");
  assert.deepEqual(walletSummary(ask.wallet),{balanceToman:2000,heldToman:1999,availableToman:1});
  assert.throws(()=>go(ask.wallet,"checkout.debit","invoice-02",2),code("WALLET_INSUFFICIENT"));
  assert.throws(()=>go(ask.wallet,"withdraw.request","DEMO-W02",2),code("WALLET_INSUFFICIENT"));
  const reject=go(ask.wallet,"withdraw.reject","DEMO-W01");
  assert.equal(reject.status,"withdrawal_released");
  assert.equal(reject.availableToman,2000);
  assert.throws(()=>go(reject.wallet,"withdraw.approve","DEMO-W01"),code("WALLET_WITHDRAWAL_NOT_HELD"));
  const held=go(reject.wallet,"withdraw.request","DEMO-W02",500);
  const paid=go(held.wallet,"withdraw.approve","DEMO-W02");
  assert.equal(paid.status,"withdrawal_mock_settled");
  assert.deepEqual(walletSummary(paid.wallet),{balanceToman:1500,heldToman:0,availableToman:1500});
  assert.equal(go(paid.wallet,"withdraw.approve","DEMO-W02").replayed,true);
  assert.equal(paid.wallet.entries.at(-1).balanceEffectToman,-500);
});

test("manual corrections need audited reasons, obey holds, reject sensitive-looking refs, and cannot overflow",()=>{
  const w=createWallet();
  assert.throws(()=>go(w,"adjust.credit","admin-01",80),code("WALLET_REASON_REQUIRED"));
  const credit=go(w,"adjust.credit","admin-01",80,"اصلاح آزمایشی");
  assert.equal(credit.entry.reason,"اصلاح آزمایشی");
  const held=go(credit.wallet,"withdraw.request","DEMO-HOLD",75);
  assert.throws(()=>go(held.wallet,"adjust.debit","admin-02",6,"نمونهٔ اصلاح"),code("WALLET_INSUFFICIENT"));
  assert.throws(()=>go(held.wallet,"adjust.debit","admin-02",5,"۱۱۱۱-۲۲۲۲-۳۳۳۳-۴۴۴۴"),code("WALLET_REASON_INVALID"));
  for (const ref of ["1234-1234-1234-1234","DEMO-1234-1234-1234-1234","6300000000000000"]) {
    assert.throws(()=>go(w,"topup.submit",ref,100),code("WALLET_MOCK_REF_REQUIRED"));
  }
  for(const amount of [0,-1,1.3,1e16,"2e3","099","۱٫۲"]) {
    assert.throws(()=>go(w,"topup.submit","DEMO-FIXTURE",amount),code("WALLET_AMOUNT_INVALID"));
  }
  const ceiling=go(w,"adjust.credit","sum-big",Number.MAX_SAFE_INTEGER,"حداکثر آزمایشی");
  assert.throws(()=>go(ceiling.wallet,"adjust.credit","sum-next",1,"اصلاح آزمایشی"),code("WALLET_OVERFLOW"));
  const tampered=structuredClone(credit.wallet);
  tampered.entries[0].balanceEffectToman=99;
  assert.throws(()=>walletSummary(tampered),code("WALLET_STATE_INVALID"));
});
