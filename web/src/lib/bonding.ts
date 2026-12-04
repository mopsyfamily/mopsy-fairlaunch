// The bonding curve, exactly as src/BondingCurveMath.sol computes it (integer math, same rounding), so the app quotes
// what the contract will do. Plus the one off-chain step: pricing the start market cap in quote units from USD.
// docs/DUAL-LAUNCH.md has the derivation.

/** Graduation market cap / start market cap. The USD targets; on chain only their ratio exists. */
export const START_MCAP_USD = 3_000;
export const GRADUATION_MCAP_USD = 50_000;
const MULT_NUM = 50n;
const MULT_DEN = 3n;

export type Curve = { q0: bigint; t0: bigint; tGrad: bigint };

const mulDiv = (a: bigint, b: bigint, d: bigint) => (a * b) / d;
const mulDivUp = (a: bigint, b: bigint, d: bigint) => (a * b + d - 1n) / d;
function sqrt(n: bigint): bigint {
  if (n < 2n) return n;
  let x = n;
  let y = (x + 1n) / 2n;
  while (y < x) {
    x = y;
    y = (x + n / x) / 2n;
  }
  return x; // ⌊√n⌋, as OpenZeppelin Math.sqrt
}

const MIN_SUPPLY = 10n ** 18n;
const MIN_START_MCAP = 10n ** 12n;

export function init(supply: bigint, startMcap: bigint): Curve {
  if (supply < MIN_SUPPLY || startMcap < MIN_START_MCAP) throw new Error("bad curve parameters");
  const t0 = mulDiv(supply, MULT_NUM, MULT_NUM - MULT_DEN);
  const q0 = mulDiv(startMcap, MULT_NUM, MULT_NUM - MULT_DEN);
  const qGrad = sqrt(mulDiv(q0, q0 * MULT_NUM, MULT_DEN));
  const tGrad = mulDivUp(q0, t0, qGrad);
  if (tGrad === 0n || t0 <= tGrad || t0 - tGrad >= supply) throw new Error("bad curve parameters");
  return { q0, t0, tGrad };
}

/** Tokens out and quote used for a buy of `quoteIn` at reserves (q, t); capped at graduation. */
export function buy(c: Curve, q: bigint, t: bigint, quoteIn: bigint): { out: bigint; used: bigint } {
  if (quoteIn <= 0n) throw new Error("zero amount");
  if (t <= c.tGrad) throw new Error("graduated");
  const tAfter = mulDivUp(q, t, q + quoteIn);
  if (tAfter > c.tGrad) return { out: t - tAfter, used: quoteIn };
  return { out: t - c.tGrad, used: mulDivUp(q, t, c.tGrad) - q };
}

/** Quote out for a sell of `tokensIn` at reserves (q, t). */
export function sell(c: Curve, q: bigint, t: bigint, tokensIn: bigint): bigint {
  if (tokensIn <= 0n) throw new Error("zero amount");
  if (t <= c.tGrad) throw new Error("graduated");
  if (t + tokensIn > c.t0) throw new Error("sell too large");
  return q - mulDivUp(q, t, t + tokensIn);
}

export function graduationLiquidity(c: Curve, supply: bigint, q: bigint) {
  return { lpTokens: supply - (c.t0 - c.tGrad), lpQuote: q - c.q0 };
}

/**
 * The start market cap in quote units (18 decimals) for `usd`, at a validated quote/USD price (lib/price.ts:
 * Hyperliquid and CoinGecko agree). Undefined without one: a launch must not be priced from a guess.
 */
export function startMcapQuote(quoteUsd: number | undefined, usd = START_MCAP_USD): bigint | undefined {
  const ok = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n) && n > 0;
  if (!ok(quoteUsd) || !ok(usd)) return undefined;
  // One float division (relative error ~1e-16 at any price), then its 15 significant digits to wei exactly.
  // shortcut: assumes an 18-decimal quote (WHYPE); read the quote's decimals when another quote is enabled.
  const ratio = usd / quoteUsd;
  if (!ok(ratio)) return undefined;
  const [mantissa, e] = ratio.toExponential(14).split("e");
  const digits = BigInt(mantissa.replace(".", "")); // 15 digits: ratio = digits × 10^(e − 14)
  const exp = Number(e) - 14 + 18;
  const wei = exp >= 0 ? digits * 10n ** BigInt(exp) : digits / 10n ** BigInt(-exp);
  return wei > 0n ? wei : undefined;
}
