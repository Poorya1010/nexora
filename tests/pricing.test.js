import test from "node:test";
import assert from "node:assert/strict";
import {
  calculateGrossMarginPriceMinor,
  calculateGrossProfitMinor,
  marginBpsToPercent,
  parseMarginPercentToBps
} from "../src/core/pricing.js";

test("20% gross margin on cost 100.00 gives sale price 125.00", () => {
  const sale = calculateGrossMarginPriceMinor(10_000, 2_000);
  assert.equal(sale, 12_500);
  assert.equal(calculateGrossProfitMinor(10_000, sale), 2_500);
});

test("zero margin preserves cost", () => {
  assert.equal(calculateGrossMarginPriceMinor(9_999, 0), 9_999);
});

test("rounds up to the next minor unit rather than losing margin", () => {
  assert.equal(calculateGrossMarginPriceMinor(100, 3_333), 150);
});

test("converts admin percentage to basis points", () => {
  assert.equal(parseMarginPercentToBps("20"), 2_000);
  assert.equal(parseMarginPercentToBps("20.25"), 2_025);
  assert.equal(marginBpsToPercent(2_000), 20);
});

test("rejects invalid margins and money values", () => {
  assert.throws(() => parseMarginPercentToBps("100"), RangeError);
  assert.throws(() => parseMarginPercentToBps("-1"), RangeError);
  assert.throws(() => calculateGrossMarginPriceMinor(100, 10_000), RangeError);
  assert.throws(() => calculateGrossMarginPriceMinor(-1, 2_000), TypeError);
});
