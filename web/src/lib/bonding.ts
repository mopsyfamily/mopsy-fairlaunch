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

// ── The deployed BondingCurve contract (Stage 3) ──

/** FairLaunchFactory.BONDING_SUPPLY and REF_MAX_AGE; BondingCurve sale states. */
export const BONDING_SUPPLY = 10n ** 27n;
export const REF_MAX_AGE = 7 * 86_400;
export const TRADING = 1;
export const PENDING = 2;
export const GRADUATED = 3;

/** BondingCurve.saleOf(token). */
export type Sale = {
  curve: Curve;
  q: bigint;
  t: bigint;
  supply: bigint;
  launchId: bigint;
  poolId: `0x${string}`;
  buyFeeBps: number;
  sellFeeBps: number;
  state: number;
};

/** Quote per token on the curve now (18-decimal quote and token). */
export const salePrice = (s: Pick<Sale, "q" | "t">) => Number(s.q) / Number(s.t);

/** Live progress to graduation, 0..1: the curve's sellable tokens sold so far (1 = graduates). Not a share of supply. */
export function saleProgress(s: Sale): number {
  const total = s.curve.t0 - s.curve.tGrad;
  if (s.state !== TRADING || total <= 0n) return 1;
  return Number(((s.curve.t0 - s.t) * 1_000_000n) / total) / 1_000_000;
}

/** Share of the whole supply sold on the curve so far, 0..~0.803 (graduation sells ≈80.3%). */
export function supplySold(s: Sale): number {
  if (s.supply <= 0n) return 0;
  return Number(((s.curve.t0 - s.t) * 1_000_000n) / s.supply) / 1_000_000;
}

/** Share of the whole supply the curve sells by graduation: ≈80.3% for every launch (t0 - tGrad over supply). */
export const gradSupplyShare = (s: Sale) => Number(((s.curve.t0 - s.curve.tGrad) * 1_000_000n) / s.supply) / 1_000_000;

/** BondingCurve.quoteBuy: tokens out and quote spent (fee included) for `amountIn` now. Same rounding as the contract. */
export function quoteBuy(s: Sale, amountIn: bigint): { out: bigint; spent: bigint; fee: bigint; graduates: boolean } {
  const bps = BigInt(s.buyFeeBps);
  let fee = (amountIn * bps) / 10_000n;
  const { out, used } = buy(s.curve, s.q, s.t, amountIn - fee);
  if (used < amountIn - fee) {
    const f = (used * bps) / (10_000n - bps);
    fee = f < amountIn - used ? f : amountIn - used;
  }
  return { out, spent: used + fee, fee, graduates: s.t - out === s.curve.tGrad };
}

/** BondingCurve.quoteSell: quote out after the fee for `tokensIn` now. */
export function quoteSell(s: Sale, tokensIn: bigint): bigint {
  const gross = sell(s.curve, s.q, s.t, tokensIn);
  return gross - (gross * BigInt(s.sellFeeBps)) / 10_000n;
}
