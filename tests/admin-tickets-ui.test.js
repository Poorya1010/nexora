import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { adminTicketCallback, adminTicketMessage } from "../src/bot/admin-tickets-ui.js";

function fixture(t) {
  const sql = new DatabaseSync(":memory:");
  sql.exec(readFileSync(new URL("../migrations/0001_init.sql", import.meta.url), "utf8"));
  for (const id of ["1","2","3"]) sql.prepare("INSERT INTO users(telegram_id) VALUES (?)").run(id);
  const DB = {
    prepare(query) {
      const stmt = sql.prepare(query);
      function bind(...args) {
        const values = Object.fromEntries(args.map((a, i) => [String(i + 1), a]));
        return {
          run: async () => ({ meta: stmt.run(values) }),
          first: async () => stmt.get(values) ?? null,
          all: async () => ({ results: stmt.all(values) })
        };
      }
      return { bind };
    },
    async batch(values) {
      sql.exec("BEGIN");
      try { const result = await Promise.all(values.map(v => v.run())); sql.exec("COMMIT"); return result; }
      catch (err) { sql.exec("ROLLBACK"); throw err; }
    }
  };
  const env = { DB, APP_MODE: "sandbox", ADMIN_TELEGRAM_ID: "2", TELEGRAM_BOT_TOKEN: "mock" };
  const sent = [];
  let rejectCustomer = false;
  t.mock.method(globalThis, "fetch", async (url, opts) => {
    const endpoint = new URL(url);
    assert.equal(endpoint.hostname, "api.telegram.org");
    const payload = JSON.parse(opts.body);
    const id = sent.length + 1;
    sent.push({ method: endpoint.pathname.split("/").at(-1), id, ...payload });
    if (rejectCustomer && String(payload.chat_id) === "1") {
      return Response.json({ ok: false, description: "fake error with sensitive information" }, { status: 403 });
    }
    return Response.json({ ok: true, result: { message_id: id } });
  });
  t.after(() => sql.close());
  function addTicket({ mode = "sandbox", status = "open" } = {}) {
    const id = crypto.randomUUID();
    sql.prepare("INSERT INTO tickets(id,telegram_id,subject,status,environment) VALUES(?, '1','موضوع خصوصی',?,?)")
      .run(id, status, mode);
    return id;
  }
  function callback(data, user = 2, chat = { id: user, type: "private" }) {
    return adminTicketCallback(env, { from: { id: user }, data, message: { chat } });
  }
  function message(text, to, user = 2, chat = { id: user, type: "private" }) {
    return adminTicketMessage(env, {
      from: { id: user }, chat, text,
      ...(to ? { reply_to_message: { from: { is_bot: true }, message_id: to.id, text: to.text } } : {})
    });
  }
  return { sql, sent, env, addTicket, callback, message, failSend() { rejectCustomer = true; } };
}

test("sandbox admin ticket queue and thread are private, paginated, with explicit close and attachment actions", async t => {
  const f = fixture(t);
  const live = f.addTicket({ mode: "live", status: "waiting_admin" });
  const sandbox = f.addTicket({ status: "waiting_admin" });
  for (let i = 0; i < 9; i++) f.addTicket();
  for (let i = 0; i < 7; i++) {
    f.sql.prepare("INSERT INTO ticket_messages(id,ticket_id,sender_telegram_id,message_text) VALUES(?,?,'1',?)")
      .run(crypto.randomUUID(), sandbox, "history " + i);
  }
  const attachmentId = crypto.randomUUID();
  f.sql.prepare("INSERT INTO ticket_messages(id,ticket_id,sender_telegram_id,telegram_file_id) VALUES(?,?,'1','photo:photo_file')").run(attachmentId, sandbox);
  await f.callback("admin:tickets", 3);
  await f.callback("admin:tickets", 2, { id: -10, type: "group" });
  await f.callback("admin:tickets", 2, { id: 1, type: "private" });
  assert.equal(f.sent.length, 0);
  await f.callback("admin:tickets");
  assert.equal(f.sent.at(-1).reply_markup.inline_keyboard.length, 10);
  assert.equal(f.sent.at(-1).reply_markup.inline_keyboard[0][0].callback_data, "at:view:" + sandbox);
  await f.callback("at:list:1");
  assert.equal(f.sent.at(-1).reply_markup.inline_keyboard.length, 4);
  await f.callback("at:view:" + live);
  assert.match(f.sent.at(-1).text, /پیدا نشد/);
  await f.callback("at:view:" + sandbox);
  assert.match(f.sent.at(-1).text, /history 6/);
  assert.doesNotMatch(f.sent.at(-1).text, /history 0|photo_file/);
  await f.callback("at:view:" + sandbox + ":1");
  assert.match(f.sent.at(-1).text, /history 0/);
  await f.callback("at:files:" + sandbox);
  assert.equal(f.sent.at(-1).reply_markup.inline_keyboard[0][0].callback_data, "support:file:" + attachmentId);
  await f.callback("at:close:" + sandbox);
  assert.equal(f.sql.prepare("SELECT status FROM tickets WHERE id=?").get(sandbox).status, "waiting_admin");
  const confirm = f.sent.at(-1).reply_markup.inline_keyboard[0][0].callback_data;
  await f.callback(confirm);
  await f.callback(confirm);
  assert.equal(f.sql.prepare("SELECT status FROM tickets WHERE id=?").get(sandbox).status, "closed");
  assert.equal(f.sql.prepare("SELECT COUNT(*) AS n FROM admin_audit_logs").get().n, 1);
});

test("persistent admin prompt binds reply to exact bot message, supports cancel and consumes at most once", async t => {
  const f = fixture(t);
  const ticket = f.addTicket();
  await f.callback("at:reply:" + ticket);
  const first = f.sent.at(-1);
  assert.equal(first.reply_markup.force_reply, true);
  assert.equal(f.sql.prepare("SELECT COUNT(*) AS n FROM app_settings WHERE setting_key LIKE 'sandbox_admin_ticket_reply:%'").get().n, 1);
  const before = f.sent.length;
  assert.equal(await f.message("unrelated"), false);
  assert.equal(await f.message("/another", first), false);
  assert.equal(await f.message("customer impersonation", first, 3), false);
  assert.equal(f.sent.length, before);
  await f.message("/cancelreply");
  await f.message("cancelled reply", first);
  assert.match(f.sent.at(-1).text, /معتبر نیست/);
  await f.callback("at:reply:" + ticket);
  const second = f.sent.at(-1);
  assert.equal(await f.message("outdated reply", first), true);
  await Promise.all([f.message("delivered note", second), f.message("duplicate note", second)]);
  assert.equal(f.sent.filter(m => String(m.chat_id) === "1").length, 1);
  const saved = f.sql.prepare("SELECT message_text FROM ticket_messages WHERE ticket_id=?").all(ticket);
  assert.equal(saved.length, 1);
  assert.match(saved[0].message_text, /note/);
  assert.equal(f.sql.prepare("SELECT status FROM tickets WHERE id=?").get(ticket).status, "waiting_user");
  assert.equal(f.sql.prepare("SELECT COUNT(*) AS n FROM admin_audit_logs").get().n, 1);
});

test("admin reply send failure is explicit, never logs Telegram error text or repeats automatically", async t => {
  const f = fixture(t);
  const id = f.addTicket({ status: "waiting_admin" });
  await f.callback("at:reply:" + id);
  const prompt = f.sent.at(-1);
  f.failSend();
  await f.message("sample response", prompt);
  assert.match(f.sent.at(-1).text, /تحویل را تأیید نکرد/);
  assert.doesNotMatch(f.sent.at(-1).text, /sensitive information/);
  await f.message("repeat", prompt);
  assert.equal(f.sent.filter(m => String(m.chat_id) === "1").length, 1);
  assert.equal(f.sql.prepare("SELECT COUNT(*) AS n FROM ticket_messages").get().n, 0);
  assert.equal(f.sql.prepare("SELECT status FROM tickets WHERE id=?").get(id).status, "waiting_admin");
  f.env.APP_MODE = "live";
  const before = f.sent.length;
  assert.equal(await f.callback("admin:tickets"), true);
  assert.equal(await f.message("/cancelreply"), false);
  assert.equal(f.sent.length, before);
});
