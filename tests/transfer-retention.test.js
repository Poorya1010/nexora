import test from "node:test";
import assert from "node:assert/strict";
import {DatabaseSync} from "node:sqlite";
import {readdirSync,readFileSync} from "node:fs";
import {pruneSandboxTransferData} from "../src/core/transfer-retention.js";

test("sandbox retention expires prompts, handles and notes while leaving order evidence and live data alone",async t=>{
  const sql=new DatabaseSync(":memory:");t.after(()=>sql.close());
  for(const name of readdirSync(new URL("../migrations/",import.meta.url)).filter(s=>s.endsWith(".sql")).sort())
    sql.exec(readFileSync(new URL("../migrations/"+name,import.meta.url),"utf8"));
  const DB={
    prepare(query){
      const s=sql.prepare(query);
      function bind(...args){
        const p=Object.fromEntries(args.map((a,i)=>[String(i+1),a]));
        return {run:()=>({meta:s.run(p)}),first:()=>s.get(p)??null};
      }
      return {bind,...bind()};
    },
    batch(rows){sql.exec("BEGIN");try{const out=rows.map(r=>r.run());sql.exec("COMMIT");return out;}catch(e){sql.exec("ROLLBACK");throw e;}}
  };
  const n=Date.parse("2026-12-03T00:00:00Z");
  sql.exec("INSERT INTO users(telegram_id) VALUES('11'),('22')");
  for(const [id,age] of [["11",32],["22",5]]){
    const ts=new Date(n-age*86_400_000).toISOString();
    sql.prepare("INSERT INTO sandbox_transfer_orders(id,telegram_id,product_id,product_name,quantity,total_toman,quote_json,idempotency_key,status,created_at,expires_at) VALUES(?,?,'p','demo',1,1000,'{}',?,'needs_attention',?,?)").run("o"+id,id,"key"+id,ts,ts);
    sql.prepare("INSERT INTO sandbox_transfer_reviews(order_id,user_id,status,file_kind,file_id,submitted_at,reviewed_at,reason,user_reply,replied_at) VALUES(?,?,'rejected','photo','sample',?,?,'demo reason','demo reply',?)").run("o"+id,id,ts,ts,ts);
  }
  sql.prepare("INSERT INTO app_settings(setting_key,setting_value) VALUES('sandbox_transfer_review_prompt:11',?),('sandbox_transfer_review_prompt:22',?)").run(JSON.stringify({until:n-1}),JSON.stringify({until:n+1}));
  sql.prepare("INSERT INTO sandbox_transfer_registration VALUES('11','complete',?,?),('22','complete',?,?)").run(n-1,n-2,n+1,n-2);
  assert.equal(await pruneSandboxTransferData({APP_MODE:"live",DB},{now:n}),false);
  assert.equal(sql.prepare("SELECT count(file_id) n FROM sandbox_transfer_reviews").get().n,2);
  assert.equal(await pruneSandboxTransferData({APP_MODE:"sandbox",DB,SANDBOX_TRANSFER_CHECKOUT:"NO"},{now:n}),true);
  assert.deepEqual(sql.prepare("SELECT file_id,reason,user_reply,status FROM sandbox_transfer_reviews WHERE order_id='o11'").get(),Object.assign(Object.create(null),{file_id:null,reason:null,user_reply:null,status:"rejected"}));
  assert.equal(sql.prepare("SELECT file_id FROM sandbox_transfer_reviews WHERE order_id='o22'").get().file_id,"sample");
  assert.equal(sql.prepare("SELECT count(*) n FROM sandbox_transfer_orders").get().n,2);
  assert.equal(sql.prepare("SELECT count(*) n FROM app_settings WHERE setting_key LIKE 'sandbox_transfer_review_prompt:%'").get().n,1);
  assert.equal(sql.prepare("SELECT telegram_id FROM sandbox_transfer_registration").get().telegram_id,"22");
});
