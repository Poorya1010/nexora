import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import worker from "../src/index.js";

test("private support: one open ticket, admin-only review, reply, and close", async () => {
  const sql = new DatabaseSync(":memory:");
  sql.exec(readFileSync(new URL("../migrations/0001_init.sql", import.meta.url), "utf8"));
  const db = {
    prepare(query) {
      const stmt = sql.prepare(query);
      return {
        bind(...args) {
          const values = Object.fromEntries(args.map((v, i) => [String(i + 1), v]));
          return {
            run: async () => ({ meta: stmt.run(values) }),
            first: async () => stmt.get(values) ?? null,
            all: async () => ({ results: stmt.all(values) })
          };
        }
      };
    },
    batch: operations => Promise.all(operations.map(op => op.run()))
  };
  const sent = [];
  const original = globalThis.fetch;
  globalThis.fetch = async (url, opts) => {
    assert.equal(new URL(url).hostname, "api.telegram.org");
    sent.push(JSON.parse(opts.body));
    return Response.json({ ok: true, result: { message_id: sent.length } });
  };
  let updateId = 0;
  async function update(data) {
    const request = new Request("https://unit-test.invalid/telegram/webhook", {
      method: "POST",
      headers: { "X-Telegram-Bot-Api-Secret-Token": "sandbox-secret" },
      body: JSON.stringify({update_id: ++updateId,...data})
    });
    const res = await worker.fetch(request, {
      DB: db, APP_MODE: "sandbox", ADMIN_TELEGRAM_ID: "2",
      TELEGRAM_BOT_TOKEN: "mock", TELEGRAM_WEBHOOK_SECRET: "sandbox-secret"
    });
    assert.equal(res.status, 200);
    return sent.at(-1);
  }
  function message(sender,text,type="private",reply) {
    return update({message:{chat:{id:sender,type},from:{id:sender},text,...(reply?{reply_to_message:reply}:{})}});
  }
  try {
    await message(1, "🎫 پشتیبانی");
    const id = sql.prepare("SELECT id FROM tickets").get().id;
    await message(1, "/paysupport");
    assert.equal(sql.prepare("SELECT COUNT(*) AS n FROM tickets").get().n, 1);
    await message(1, "ordinary message");
    assert.equal(sql.prepare("SELECT COUNT(*) AS n FROM ticket_messages").get().n, 0);
    const prompt = await update({callback_query:{id:"support",from:{id:1},message:{chat:{id:1,type:"private"}},data:"support:write:"+id}});
    assert.equal(prompt.reply_markup.force_reply,true);
    await message(1, "test question","private",{from:{is_bot:true},message_id:sent.indexOf(prompt)+1,text:prompt.text});
    assert.match((await message(2, "/tickets")).text, new RegExp(id));
    assert.match((await message(2, "/ticket " + id)).text, /test question/);
    assert.doesNotMatch((await message(1, "/ticket " + id)).text, /test question/);
    assert.doesNotMatch((await message(2, "/ticket " + id, "supergroup")).text, /test question/);
    await message(2, "/replyticket " + id + "|test answer");
    assert.ok(sent.some(item => String(item.chat_id) === "1" && /test answer/.test(item.text)));
    assert.equal(sql.prepare("SELECT status FROM tickets WHERE id = ?").get(id).status, "waiting_user");
    await message(2, "/closeticket " + id);
    assert.equal(sql.prepare("SELECT status FROM tickets WHERE id = ?").get(id).status, "closed");
    await message(2, "/replyticket " + id + "|must not send");
    assert.ok(!sent.some(item => /must not send/.test(item.text)));
  } finally {
    globalThis.fetch = original;
    sql.close();
  }
});
