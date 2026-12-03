// Read-only helpers for the launch's locked Uniswap v4 position: its tick range and the fees it can collect now.
// Pure functions (no React), unit-tested in scripts/lp.test.mjs on synthetic values.

const M256 = (1n << 256n) - 1n;
const int24 = (x: bigint) => {
  const v = Number(x & 0xffffffn);
  return v >= 0x800000 ? v - 0x1000000 : v;
};

/** PositionManager's packed PositionInfo: tickLower in bits 8–31, tickUpper in bits 32–55 (signed 24-bit). */
export function positionTicks(info: bigint): { tickLower: number; tickUpper: number } {
  return { tickLower: int24(info >> 8n), tickUpper: int24(info >> 32n) };
}

/**
 * Fees a v4 position has earned since it was last collected: the PoolManager's own formula,
 * (feeGrowthInside now − feeGrowthInside at the last collect, mod 2^256) × liquidity / 2^128, rounded down.
 * Exactly what a zero-liquidity decrease (the locker's collectFees) pays out at that block.
 */
export function collectibleFees(growthNowX128: bigint, growthLastX128: bigint, liquidity: bigint): bigint {
  return (((growthNowX128 - growthLastX128) & M256) * liquidity) >> 128n;
}

/** The position's salt in the PoolManager: the PositionManager uses the tokenId. */
export const positionSalt = (tokenId: bigint) => `0x${tokenId.toString(16).padStart(64, "0")}` as `0x${string}`;

const SUP = "⁰¹²³⁴⁵⁶⁷⁸⁹";
/** A large integer (liquidity units, not tokens) in short scientific form: 123456789012345678901234 → "1.2345 × 10²³". */
export function sci(v: bigint, digits = 5): string {
  const s = (v < 0n ? -v : v).toString();
  if (s.length <= digits) return v.toLocaleString("en-US");
  const mantissa = `${s[0]}.${s.slice(1, digits)}`.replace(/\.?0+$/, "");
  const exp = [...String(s.length - 1)].map((d) => SUP[Number(d)]).join("");
  return `${v < 0n ? "−" : ""}${mantissa} × 10${exp}`;
}
