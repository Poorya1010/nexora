import test from "node:test";
import assert from "node:assert/strict";
import {getChatMember,sendMessage,sendReportDocument,sendWelcomePhoto} from "../src/integrations/telegram.js";
test("single-owner rehearsal transport blocks wrong recipients, group membership and override tricks",async t=>{
  const fixture={TELEGRAM_BOT_TOKEN:"fixture",TELEGRAM_PRIVATE_RECIPIENT:"10"};
  const sent=[];
  t.mock.method(globalThis,"fetch",async (url,args)=>{
    const body=typeof args.body==="string"?JSON.parse(args.body):Object.fromEntries(args.body);
    sent.push({path:new URL(url).pathname,body});
    return Response.json({ok:true,result:{message_id:1}});
  });
  const blocked=/TELEGRAM_PREVIEW_RECIPIENT_BLOCKED/;
  await assert.rejects(getChatMember(fixture,"@channel",10),blocked);
  await assert.rejects(sendMessage(fixture,11,"wrong"),blocked);
  await assert.rejects(sendMessage(fixture,10,"overridden",{chat_id:11}),blocked);
  await assert.rejects(sendReportDocument(fixture,11,"fixture"),blocked);
  await assert.rejects(sendWelcomePhoto(fixture,11,new Blob(["sample"]),"fixture"),blocked);
  assert.equal(sent.length,0);
  await sendMessage(fixture,10,"sample",{protect_content:false,reply_markup:{keyboard:[[{text:"fixture"}]]}});
  assert.equal(sent[0].body.protect_content,true);
  assert.equal(sent[0].body.reply_markup.keyboard.at(-1).at(-1).text,"خروج از تست");
  await sendWelcomePhoto(fixture,10,new Blob(["sample"]),"sample",{keyboard:[[{text:"fixture"}]]},{explicitlyShareable:true});
  assert.equal(sent[1].body.protect_content,"true");
  assert.equal(JSON.parse(sent[1].body.reply_markup).keyboard.at(-1).at(-1).text,"خروج از تست");
});

test("only the owner's isolated synthetic rehearsal permits capture across message, photo and report",async t=>{
  const fixture={APP_MODE:"sandbox",CATALOG_PREVIEW_SINGLE_OWNER:"YES",TELEGRAM_BOT_TOKEN:"fixture",TELEGRAM_PRIVATE_RECIPIENT:"10"};
  const seen=[];
  t.mock.method(globalThis,"fetch",async (_url,args)=>{
    const value=typeof args.body==="string"?JSON.parse(args.body):Object.fromEntries(args.body);
    seen.push(value);return Response.json({ok:true,result:{message_id:1}});
  });
  const denied=/TELEGRAM_PREVIEW_RECIPIENT_BLOCKED/;
  await assert.rejects(sendMessage(fixture,11,"fixture"),denied);
  await assert.rejects(sendWelcomePhoto(fixture,11,new Blob(["sample"]),"fixture"),denied);
  await assert.rejects(sendReportDocument(fixture,11,"fixture"),denied);
  await sendMessage(fixture,10,"fixture",{protect_content:true});
  await sendWelcomePhoto(fixture,10,new Blob(["sample"]),"fixture");
  await sendReportDocument(fixture,10,"fixture");
  await sendMessage({...fixture,APP_MODE:"live"},10,"protected",{protect_content:false});
  assert.deepEqual(seen.map(x=>x.protect_content),[false,"false","false",true]);
});
