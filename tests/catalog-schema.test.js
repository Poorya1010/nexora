import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

test("catalog migration supports API and manual sources plus editable product content", async () => {
  const sql = await readFile(new URL("../migrations/0002_catalog_management.sql", import.meta.url), "utf8");
  for (const column of [
    "source", "display_name", "short_description", "description", "specifications",
    "duration", "delivery_format", "how_to_use", "warranty_text", "terms_text",
    "featured", "featured_text", "sort_order", "manual_price_text", "manual_currency", "manual_stock"
  ]) {
    assert.match(sql, new RegExp(`ADD COLUMN ${column}\\b`));
  }
  assert.match(sql, /catalog_sources', 'both'/);
});
