const BASIS_POINTS = 10_000;

/**
 * Calculates a true gross-margin sale price.
 * All money values are integer minor units for the selected currency.
 * The result rounds UP to the next minor unit so rounding does not reduce
 * the configured gross margin. Currency precision is configured separately.
 */
export function calculateGrossMarginPriceMinor(totalCostMinor, marginBps) {
  if (!Number.isSafeInteger(totalCostMinor) || totalCostMinor < 0) {
    throw new TypeError("totalCostMinor must be a non-negative safe integer");
  }
  if (!Number.isInteger(marginBps) || marginBps < 0 || marginBps >= BASIS_POINTS) {
    throw new RangeError("marginBps must be an integer from 0 to 9999");
  }
  if (totalCostMinor === 0) return 0;

  const numerator = BigInt(totalCostMinor) * BigInt(BASIS_POINTS);
  const denominator = BigInt(BASIS_POINTS - marginBps);
  const result = (numerator + denominator - 1n) / denominator;

  if (result > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new RangeError("calculated sale price exceeds the safe integer range");
  }
  return Number(result);
}

export function calculateGrossProfitMinor(totalCostMinor, salePriceMinor) {
  if (!Number.isSafeInteger(totalCostMinor) || totalCostMinor < 0) {
    throw new TypeError("totalCostMinor must be a non-negative safe integer");
  }
  if (!Number.isSafeInteger(salePriceMinor) || salePriceMinor < 0) {
    throw new TypeError("salePriceMinor must be a non-negative safe integer");
  }
  return salePriceMinor - totalCostMinor;
}

export function parseMarginPercentToBps(percent) {
  const value = Number(percent);
  if (!Number.isFinite(value) || value < 0 || value >= 100) {
    throw new RangeError("Margin must be at least 0 and less than 100 percent");
  }
  const bps = Math.round(value * 100);
  if (Math.abs(bps / 100 - value) > 1e-9) {
    throw new RangeError("Margin precision cannot exceed two decimal places");
  }
  return bps;
}

export function marginBpsToPercent(marginBps) {
  if (!Number.isInteger(marginBps) || marginBps < 0 || marginBps >= BASIS_POINTS) {
    throw new RangeError("Invalid margin basis points");
  }
  return marginBps / 100;
}
