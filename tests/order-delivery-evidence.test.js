import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import {readDeliveryEvidence,sendTrackedReceipt,confirmSandboxDelivery,syntheticDeliveryCodes} from "../src/bot/order-delivery-evidence.js";
import {createSandboxDelivery} from "../src/core/sandbox.js";
test("Telegram transport evidence and customer's explicit receipt confirmation are separate; no leaked real credential",async t=>{
  const sql=new DatabaseSync(":memory:"); t.after(()=>sql.close());
  sql.exec(readFileSync(new URL("../migrations/0001_init.sql",import.meta.url),"utf8"));
  sql.exec("INSERT INTO users(telegram_id) VALUES('10'),('20')");
  const env={APP_MODE:"sandbox",SANDBOX_FULL_PACKAGE:"YES",TELEGRAM_BOT_TOKEN:"mock",
    DB:{prepare(q){
      const s=sql.prepare(q); return {bind(...args){const p=Object.fromEntries(args.map((a,i)=>[String(i+1),a]));return {run:async()=>({meta:s.run(p)}),first:async()=>s.get(p)};}};
    }}};
  let status=403, outgoing=[];
  t.mock.method(globalThis,"fetch",async(u,o)=>{
    outgoing.push(JSON.parse(o.body));
    return Response.json(status===200?{ok:true,result:{message_id:7}}:{ok:false},{status});
  });
  const id="stars_12345678-1234-1234-1234-123456abcdef";
  const codes=createSandboxDelivery(id,1);
  sql.prepare("INSERT INTO orders(id,telegram_id,service_id,quantity,currency,idempotency_key,status,environment,delivered_products_json) VALUES(?,'10','demo',1,'XTR','p1','delivered','sandbox',?)").run(id,JSON.stringify(codes));
  const order=sql.prepare("SELECT * FROM orders WHERE id=?").get(id);
  assert.equal(await readDeliveryEvidence(env,id),null);
  assert.deepEqual(syntheticDeliveryCodes({...order,delivered_products_json:JSON.stringify(["real@example.test:password"])}),[]);
  assert.deepEqual(syntheticDeliveryCodes(order),codes);
  await assert.rejects(sendTrackedReceipt(env,10,order,"sample",{inline_keyboard:[]},codes));
  assert.equal((await readDeliveryEvidence(env,id)).status,"failed");
  assert.equal(await confirmSandboxDelivery(env,id,10),false);
  status=200;
  await sendTrackedReceipt(env,10,order,"sample",{inline_keyboard:[]},codes);
  assert.ok(outgoing.at(-1).reply_markup.inline_keyboard[0][0].callback_data.startsWith("dack:"));
  assert.equal((await readDeliveryEvidence(env,id)).status,"sent");
  assert.equal((await readDeliveryEvidence(env,id)).acknowledgedAt,undefined);
  assert.equal(await confirmSandboxDelivery(env,id,20),false);
  assert.equal(await confirmSandboxDelivery(env,id,10),true);
  const e=await readDeliveryEvidence(env,id);
  assert.ok(e.acknowledgedAt);
  status=503;
  await assert.rejects(sendTrackedReceipt(env,10,order,"sample",{inline_keyboard:[]},codes));
  const last=await readDeliveryEvidence(env,id);
  assert.equal(last.status,"sent");
  assert.equal(last.at,e.at);
  assert.equal(last.attempts,3);
  assert.equal(last.acknowledgedAt,e.acknowledgedAt);
});
