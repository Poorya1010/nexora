import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readdirSync, readFileSync } from "node:fs";
import {
  createSandboxWalletTopup, readSandboxWalletTopupResult, readSandboxWalletBalance,
  getSandboxWalletPayableInvoice, debitSandboxWalletForInvoice, settleSandboxWalletPurchase,
  parseSandboxWalletTopupAmount
} from "../src/bot/transfer-wallet.js";

function fixture(t){
  const sql=new DatabaseSync(":memory:");
  t.after(()=>sql.close());
  const dir=new URL("../migrations/",import.meta.url);
  for(const name of readdirSync(dir).filter(n=>/^000[1-9]_.+\.sql$/.test(n)).sort())sql.exec(readFileSync(new URL(name,dir),"utf8"));
  sql.exec("INSERT INTO users(telegram_id) VALUES('1'),('2'),('3')");
  const DB={
    prepare(query){
      const stmt=sql.prepare(query);
      function bind(...args){
        const params=Object.fromEntries(args.map((a,i)=>[String(i+1),a]));
        return {run:()=>({meta:stmt.run(params)}),first:()=>stmt.get(params)??null,all:()=>({results:stmt.all(params)})};
      }
      return {bind,...bind()};
    },
    batch(work){
      sql.exec("BEGIN IMMEDIATE");
      try {const result=work.map(statement=>statement.run());sql.exec("COMMIT");return result;}
      catch(e){sql.exec("ROLLBACK");throw e;}
    }
  };
  const env={APP_MODE:"sandbox",SANDBOX_FULL_PACKAGE:"YES",SANDBOX_TRANSFER_CHECKOUT:"YES",DB};
  const topup=(toman,key,userId=1)=>createSandboxWalletTopup(env,{userId,toman,idempotencyKey:key});
  const balance=(userId=1)=>readSandboxWalletBalance(env,userId);
  const review=(order,patch={})=>{
    sql.prepare("UPDATE sandbox_transfer_reviews SET status='received',file_kind='fixture',submitted_at=? WHERE order_id=?")
      .run(patch.submittedAt??order.created_at,order.id);
  };
  let n=0;
  const approve=(order,{amount=order.total_toman,ref="DEMO-WALLET-"+(++n),exception=null}={})=>
    sql.prepare(`UPDATE sandbox_transfer_reviews SET status='approved',reviewer_id='3',reviewed_at=?,
      synthetic_bank_ref=?,confirmed_toman=?,exception_kind=? WHERE order_id=?`).run(new Date().toISOString(),ref,amount,exception,order.id);
  const addInvoice=(totalToman,{userId=1,productId="DEMO_ITEM",qty=1,expired=false,wrongQuote=false}={})=>{
    const id="transfer_"+crypto.randomUUID(), created=new Date(Date.now()-1000).toISOString(),
      expires=new Date(Date.now()+(expired?-1:15*60000)).toISOString();
    sql.prepare(`INSERT INTO sandbox_transfer_orders(id,telegram_id,product_id,product_name,quantity,total_toman,quote_json,
      idempotency_key,created_at,expires_at) VALUES(?,?,?,'Mock',?,?,?,?,?,?)`).run(id,String(userId),productId,qty,totalToman,
      JSON.stringify({environment:"sandbox",invoiceToman:String(totalToman+(wrongQuote?1:0))}),"demo:"+id,created,expires);
    sql.prepare(`INSERT INTO sandbox_transfer_reviews(order_id,user_id) VALUES(?,?)`).run(id,String(userId));
    return id;
  };
  const debit=(orderId,availableStock=5,userId=1)=>debitSandboxWalletForInvoice(env,{orderId,userId,availableStock});
  const settle=(orderId,availableStock)=>settleSandboxWalletPurchase(env,{orderId,availableStock});
  return {sql,env,topup,balance,review,approve,addInvoice,debit,settle};
}

test("custom topup uses fixture review, credits exact amount once, and never credits bad proof",async t=>{
  const {sql,env,topup,balance,review,approve}=fixture(t);
  assert.equal(parseSandboxWalletTopupAmount("۱۲۳۴۵"),12345);
  for(const x of [0,"0","01","۱.۵","1e4","-5","1,500","1000000001",{}])assert.equal(parseSandboxWalletTopupAmount(x),null);
  const order=await topup("۱۲۳۴۵","tg-message:11");
  assert.equal(order.product_id,"NXW_TOPUP");
  assert.equal(order.quantity,1);
  assert.equal(await balance(),0);
  assert.equal((await topup("99999","tg-message:11")).id,order.id);
  assert.equal((await readSandboxWalletTopupResult(env,order.id)).credited,false);
  assert.throws(()=>approve(order),/NEXORA_TOPUP_PROOF_INVALID/);
  review(order);
  assert.throws(()=>approve(order,{amount:2}),/NEXORA_TOPUP_PROOF_INVALID/);
  assert.throws(()=>approve(order,{exception:"amount_mismatch"}),/NEXORA_TOPUP_PROOF_INVALID/);
  const ref="DEMO-UNIQUE-TEST";
  approve(order,{ref});
  approve(order,{ref});
  assert.equal(await balance(),12345);
  const summary=await readSandboxWalletTopupResult(env,order.id);
  assert.equal(summary.credited,true);
  assert.equal(summary.order.status,"fulfilled_mock");
  assert.equal(JSON.parse(summary.order.quote_json).walletState,"credited");
  assert.equal(sql.prepare("SELECT COUNT(*) AS n FROM sandbox_toman_wallet_entries").get().n,1);
  const late=await topup(500,"late");
  review(late,{submittedAt:late.expires_at});
  assert.throws(()=>approve(late),/NEXORA_TOPUP_PROOF_INVALID/);
  const duplicate=await topup(500,"duplicate");
  review(duplicate);
  assert.throws(()=>approve(duplicate,{ref}),/UNIQUE constraint/);
  assert.equal(await balance(),12345);
});

test("insufficient funds cannot race, same checkout debits once, stockout restores exactly once",async t=>{
  const {sql,topup,balance,review,approve,addInvoice,debit,settle}=fixture(t);
  const credit=await topup(1500,"fund");
  review(credit);
  approve(credit);
  const orders=[addInvoice(1000),addInvoice(1000)];
  const r=await Promise.all(orders.map(id=>debit(id)));
  assert.equal(r.filter(x=>x.status==="paid").length,1);
  assert.equal(r.filter(x=>x.status==="insufficient").length,1);
  const successful=r.findIndex(x=>x.status==="paid"), paid=orders[successful], other=orders[1-successful];
  assert.equal((await debit(paid)).status,"already_paid");
  assert.equal(await balance(),500);
  assert.equal(sql.prepare("SELECT status FROM sandbox_transfer_orders WHERE id=?").get(paid).status,"needs_attention");
  const results=await Promise.all([settle(paid,0),settle(paid,0)]);
  assert.deepEqual(results.map(x=>x.status).sort(),["already_refunded","refunded"]);
  assert.equal(await balance(),1500);
  assert.equal((await debit(paid)).status,"refunded");
  assert.equal((await debit(other)).status,"paid");
  assert.equal((await settle(other,1)).status,"fulfilled");
  assert.equal((await settle(other,0)).status,"already_fulfilled");
  assert.equal(await balance(),500);
  assert.equal(sql.prepare("SELECT COUNT(*) AS n FROM sandbox_toman_wallet_entries WHERE order_id=?").get(paid).n,2);
  assert.equal(sql.prepare("SELECT status FROM sandbox_transfer_reviews WHERE order_id=?").get(other).status,"awaiting","wallet payment is never a bank proof");
});

test("wallet rejects cross-user, expired, ambiguously quoted, receipt-started, topup and live invoices",async t=>{
  const {sql,env,addInvoice,debit,topup,balance}=fixture(t);
  const valid=addInvoice(20);
  assert.ok(await getSandboxWalletPayableInvoice(env,{userId:1,orderId:valid}));
  assert.equal(await getSandboxWalletPayableInvoice(env,{userId:2,orderId:valid}),null);
  assert.equal((await debit(valid,5,2)).status,"unavailable");
  assert.equal((await debit(addInvoice(20,{expired:true}))).status,"unavailable");
  assert.equal((await debit(addInvoice(20,{wrongQuote:true}))).status,"unavailable");
  assert.equal((await debit(addInvoice(20,{qty:5}),4)).status,"unavailable");
  sql.prepare("UPDATE sandbox_transfer_reviews SET status='received',submitted_at=? WHERE order_id=?").run(new Date().toISOString(),valid);
  assert.equal((await debit(valid)).status,"unavailable");
  const credit=await topup(20,"target");
  assert.equal((await debit(credit.id)).status,"unavailable");
  assert.equal(await balance(),0);
  env.APP_MODE="live";
  assert.equal(await topup(10,"forbidden"),null);
  assert.equal((await debit(valid)).status,"unavailable");
  assert.equal(await balance(),null);
  assert.equal(sql.prepare("SELECT COUNT(*) AS n FROM sandbox_toman_wallet_entries").get().n,0);
});
