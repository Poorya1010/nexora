import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { packageSupportMessage, packageSupportCallback, packageSupportFallback } from "../src/bot/package-support.js";

function fixture(t) {
  const sql = new DatabaseSync(":memory:");
  sql.exec(readFileSync(new URL("../migrations/0001_init.sql", import.meta.url), "utf8"));
  for (const id of ["1", "2", "3"]) sql.prepare("INSERT INTO users(telegram_id) VALUES (?)").run(id);
  const DB = {
    prepare(query) {
      const stmt = sql.prepare(query);
      return {
        bind(...args) {
          const values = Object.fromEntries(args.map((a, i) => [String(i + 1), a]));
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
  const env = { DB, APP_MODE: "sandbox", ADMIN_TELEGRAM_ID: "2", TELEGRAM_BOT_TOKEN: "mock" };
  const sent = [];
  t.mock.method(globalThis, "fetch", async (url, opts) => {
    const endpoint = new URL(url);
    assert.equal(endpoint.hostname, "api.telegram.org");
    sent.push({ method: endpoint.pathname.split("/").at(-1), ...JSON.parse(opts.body) });
    return Response.json({ ok: true, result: { message_id: sent.length } });
  });
  t.after(() => sql.close());
  function event(user, text, extras = {}) {
    return { from: { id: user }, chat: { id: user, type: "private" }, text, ...extras };
  }
  function cmd(user, text, extras) { return packageSupportMessage(env, event(user, text, extras)); }
  function record(user, text, extras) { return packageSupportFallback(env, event(user, text, extras)); }
  function click(user, data, chat = { id: user, type: "private" }) {
    return packageSupportCallback(env, { from: { id: user }, data, message: { chat } });
  }
  async function prompt(user,id) {
    await click(user,"support:write:"+id);
    assert.equal(sent.at(-1).reply_markup.force_reply,true);
    return {from:{is_bot:true},message_id:sent.length,text:sent.at(-1).text};
  }
  return { sql, sent, env, cmd, record, click, prompt };
}

test("sandbox support opens one ticket, separates issue categories and restricts history", async t => {
  const f = fixture(t);
  const { sql, sent, env } = f;
  await f.cmd(1, "/support");
  assert.ok(sent.at(-1).reply_markup.inline_keyboard.flat().some(b => b.callback_data === "support:open:delivery"));
  await Promise.all([f.cmd(1, "/paysupport"), f.cmd(1, "/paysupport")]);
  const ticket = sql.prepare("SELECT * FROM tickets WHERE telegram_id='1'").all();
  assert.equal(ticket.length, 1);
  const id = ticket[0].id;
  assert.match(ticket[0].subject, /پرداخت/);
  const testMessage = "شرح خصوصی مشکل برای پشتیبانی";
  assert.equal(await f.record(1, "/notasupportmessage"), false);
  assert.equal(await f.record(1, "forwarded content", { forward_origin: { type: "user" } }), false);
  assert.equal(await f.record(1, "group content", { chat: { id: -10, type: "group" } }), false);
  assert.equal(await f.record(1, "ordinary text with an open ticket"), false);
  assert.equal(await f.record(1, null, {photo:[{file_id:"ordinary_file"}]}), false);
  assert.equal(await f.record(1, "arbitrary reply", {reply_to_message:{from:{is_bot:true},message_id:1,text:"ordinary"}}), false);
  assert.equal(sql.prepare("SELECT COUNT(*) AS n FROM ticket_messages").get().n, 0);
  const prompt = await f.prompt(1,id);
  assert.equal(await f.record(1, "ordinary text with a pending prompt"), false);
  assert.equal(await f.record(3, "invalid owner", {reply_to_message:prompt}), true);
  assert.equal(await f.record(1, testMessage, {reply_to_message:prompt}), true);
  assert.equal(await f.record(1, "consumed prompt", {reply_to_message:prompt}), true);
  assert.equal(sql.prepare("SELECT COUNT(*) AS n FROM ticket_messages").get().n, 1);
  await f.cmd(1, "/supporthistory");
  assert.ok(sent.at(-1).reply_markup.inline_keyboard.flat().some(b => b.callback_data === "support:ticket:" + id));
  await f.click(1, "support:ticket:" + id);
  assert.ok(sent.at(-1).text.includes(testMessage));
  assert.match(sent.at(-1).text, /در انتظار پاسخ پشتیبانی/);
  assert.equal(sent.at(-1).protect_content, true);
  await f.click(3, "support:ticket:" + id);
  assert.doesNotMatch(sent.at(-1).text, /شرح خصوصی/);
  const before = sent.length;
  await f.click(1, "support:ticket:" + id, { id: -10, type: "group" });
  assert.equal(sent.length, before);
  sql.prepare("UPDATE tickets SET status='closed' WHERE id=?").run(id);
  await f.click(1, "support:open:delivery");
  assert.match(sql.prepare("SELECT subject FROM tickets WHERE status='open'").get().subject, /تحویل/);
  env.APP_MODE = "live";
  assert.equal(await f.cmd(1, "/supporthistory"), false);
  assert.equal(await f.click(1, "support:list:0"), false);
  assert.equal(await f.record(1, "live"), false);
});

test("sandbox attachments retain caption and can only be opened by the admin in their own private chat", async t => {
  const f = fixture(t);
  const { sql, sent } = f;
  await f.cmd(1, "/paysupport");
  const ticket = sql.prepare("SELECT id FROM tickets").get().id;
  const photoPrompt = await f.prompt(1,ticket);
  assert.equal(await f.record(1, null, { caption: "مشکل تصویر", photo: [{ file_id: "small" }, { file_id: "large" }],reply_to_message:photoPrompt }), true);
  const documentPrompt = await f.prompt(1,ticket);
  assert.equal(await f.record(1, null, { document: { file_id: "upload" },reply_to_message:documentPrompt }), true);
  const [photo, document] = sql.prepare("SELECT * FROM ticket_messages ORDER BY rowid").all();
  assert.match(photo.message_text, /مشکل تصویر/);
  assert.equal(photo.telegram_file_id, "photo:large");
  assert.equal(document.telegram_file_id, "document:upload");
  await f.click(1, "support:ticket:" + ticket);
  assert.match(sent.at(-1).text, /پیوست ثبت شده/);
  assert.doesNotMatch(sent.at(-1).text, /photo:large|document:upload/);
  const before = sent.length;
  await f.cmd(1, "/supportfiles " + ticket);
  await f.click(1, "support:file:" + photo.id);
  await f.click(2, "support:file:" + photo.id, { id: 1, type: "private" });
  await f.click(2, "support:file:" + photo.id, { id: -1, type: "supergroup" });
  assert.equal(sent.length, before);
  await f.cmd(2, "/supportfiles " + ticket);
  assert.equal(sent.at(-1).reply_markup.inline_keyboard.length, 2);
  assert.doesNotMatch(sent.at(-1).text, /photo:large|document:upload/);
  await f.click(2, "support:file:" + photo.id);
  assert.deepEqual(sent.at(-1), { method: "sendPhoto", chat_id: 2, photo: "large", protect_content: true });
  await f.click(2, "support:file:" + document.id);
  assert.deepEqual(sent.at(-1), { method: "sendDocument", chat_id: 2, document: "upload", protect_content: true });
});

test("pending prompts can be replaced, cancelled or expired and cannot create multiple entries",async t=>{
  const f=fixture(t);
  await f.cmd(1,"/paysupport");
  const id=f.sql.prepare("SELECT id FROM tickets").get().id;
  const old=await f.prompt(1,id);
  const before=await f.prompt(1,id);
  await f.record(1,"replacement",{reply_to_message:old});
  await f.cmd(1,"/cancelsupport");
  await f.record(1,"cancelled",{reply_to_message:before});
  const expired=await f.prompt(1,id);
  f.sql.prepare("UPDATE app_settings SET setting_value=json_set(setting_value,'$.until',0) WHERE setting_key='sandbox_customer_support_prompt:1'").run();
  await f.record(1,"expired",{reply_to_message:expired});
  const open=await f.prompt(1,id);
  await Promise.all([f.record(1,"first",{reply_to_message:open}),f.record(1,"second",{reply_to_message:open})]);
  assert.equal(f.sql.prepare("SELECT COUNT(*) AS n FROM ticket_messages").get().n,1);
  const closed=await f.prompt(1,id);
  f.sql.prepare("UPDATE tickets SET status='closed' WHERE id=?").run(id);
  await f.record(1,"closed",{reply_to_message:closed});
  assert.equal(f.sql.prepare("SELECT COUNT(*) AS n FROM ticket_messages").get().n,1);
});
