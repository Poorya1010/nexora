import test from "node:test";
import assert from "node:assert/strict";
import { applyPremiumEmojiTokens } from "../src/integrations/telegram.js";

test("custom emoji tokens fall back to ordinary Unicode when owner Premium is not enabled", async () => {
  const result = await applyPremiumEmojiTokens({}, "[brand] NEXORA [shield]");
  assert.equal(result.text, "✨ NEXORA 🛡️");
  assert.deepEqual(result.entities, []);
});

test("custom emoji entities are generated only when owner Premium and valid IDs are configured", async () => {
  const env = {
    TELEGRAM_OWNER_PREMIUM: "YES",
    DB: {
      prepare() {
        return {
          async all() {
            return { results: [
              { setting_key: "emoji_brand", setting_value: "123456789012345" },
              { setting_key: "emoji_shield", setting_value: "123456789012346" },
              { setting_key: "emoji_bad", setting_value: "not-an-id" }
            ] };
          }
        };
      }
    }
  };
  const result = await applyPremiumEmojiTokens(env, "[brand] NEXORA [shield]");
  assert.equal(result.text, "✨ NEXORA 🛡️");
  assert.equal(result.entities.length, 2);
  assert.deepEqual(result.entities.map((e) => e.type), ["custom_emoji", "custom_emoji"]);
  assert.equal(result.entities[0].offset, 0);
  assert.equal(result.entities[0].length, "✨".length);
  assert.equal(result.entities[0].custom_emoji_id, "123456789012345");
});
