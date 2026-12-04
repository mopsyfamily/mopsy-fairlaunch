// Launch economics, derived from FairLaunchFactory.launch and its Uniswap v4 position:
// - The LP position is single-sided: only launch tokens, in a range from the opening price up to the highest usable
//   price (_seedLiquidity). No HYPE goes in, so the pool holds 0 HYPE at launch and the creator deposits nothing.
// - The opening price is the tick the creator picks (startTick): 1.0001^tick quote per token, in raw units.
// - Pool tokens = supply - supply * allocBps / 10_000; each allocation = supply * bps / 10_000 (both floored, in wei).
//   Whatever rounding leaves in the factory is burned, with the LP's own rounding dust: about 1/sqrt(price) wei
//   (~2e4 wei at 5e-10 HYPE per token; up to ~10 tokens at the lowest price a pool can open at).
// Token amounts here are exact bigints. Prices are floats: they come from a tick, and only describe the curve.

export const BPS = 10_000n;
export const LP_FEE_BPS = 100; // FairLaunchFactory.LP_FEE = 10_000 pips = 1%, paid by every swap to the locked LP (protocol revenue)

export type Split = { supply: bigint; pool: bigint; allocations: bigint[]; dust: bigint };

/** Exactly how the factory divides `supply` (wei) between the pool and the allocations (bps each). */
export function splitSupply(supply: bigint, allocBps: readonly number[]): Split {
  const total = allocBps.reduce((s, b) => s + BigInt(b), 0n);
  const pool = supply - (supply * total) / BPS;
  const allocations = allocBps.map((b) => (supply * BigInt(b)) / BPS);
  // Each allocation is floored separately, so together they can be a few wei short of supply * total / BPS.
  const dust = supply - pool - allocations.reduce((s, a) => s + a, 0n);
  return { supply, pool, allocations, dust };
}

/** Opening price in quote per launch token (human units, both 18 decimals for HYPE). */
export function priceAtTick(tick: number, quoteDecimals = 18): number {
  return 1.0001 ** tick * 10 ** (18 - quoteDecimals);
}

/**
 * Quote needed to buy `tokens` from a single-sided position holding `poolTokens`, opening at `price`, before fees.
 * On [P0, max) the position has L = poolTokens * sqrt(P0) (the max price's term is negligible). Taking a fraction f of
 * its tokens moves sqrt(P) to sqrt(P0) / (1 - f) and costs L * (sqrt(P) - sqrt(P0)) = poolTokens * P0 * f / (1 - f).
 * Undefined when the pool doesn't hold that many tokens.
 */
export function buyCost(poolTokens: number, price: number, tokens: number): number | undefined {
  if (!(poolTokens > 0) || !(tokens >= 0) || tokens >= poolTokens) return undefined;
  const f = tokens / poolTokens;
  return (poolTokens * price * f) / (1 - f);
}

/** FairLaunchHook.isFeeTier: the trading fee a launch picks per side. */
export const FEE_TIERS = [100, 200, 300, 500] as const;
/** FairLaunchHook.PROTOCOL_FEE_BPS: 0.4% of every trade's gross quote to the MOPSY treasury, inside the tier. */
export const PROTOCOL_FEE_BPS = 40;

export const isFeeTier = (bps: number) => (FEE_TIERS as readonly number[]).includes(bps);

/**
 * How the hook splits one side's trading fee, in bps of the gross trade: 0.4% protocol, then the creator side to its
 * destinations: holders (rewardBps of it), the recipient wallet (shareBps) and the creator wallet (the rest). `creator`
 * is the whole creator side; `recipient` is the creator wallet's part. The 1% LP fee is separate (see totalCostBps).
 */
export function feeSplit(tierBps: number, rewardBps: number, shareBps = 0) {
  const creator = tierBps - PROTOCOL_FEE_BPS;
  const holders = (creator * rewardBps) / 10_000;
  const share = (creator * shareBps) / 10_000;
  return { protocol: PROTOCOL_FEE_BPS, creator, holders, share, recipient: creator - holders - share };
}

/** Where the creator side of the trading fee can go (FairLaunchHook): one at 100%, or two with any split. */
export const DESTINATIONS = ["creator", "holders", "recipient"] as const;
export type Destination = (typeof DESTINATIONS)[number];
export const DESTINATION_LABEL: Record<Destination, string> = {
  creator: "Creator wallet",
  holders: "Holder rewards",
  recipient: "Recipient",
};

/**
 * The launch parameters for a choice of destinations: `chosen` in any order (one or two), `firstPct` the percentage
 * (0-100, 0.01 steps) of the creator side to the first chosen in DESTINATIONS order; the second gets the rest.
 * undefined when the choice can't be launched (none, three, or a split out of range).
 */
export function routeBps(chosen: readonly Destination[], firstPct: number) {
  const sel = DESTINATIONS.filter((d) => chosen.includes(d));
  if (sel.length < 1 || sel.length > 2) return undefined;
  const first = sel.length === 1 ? 10_000 : Math.round(firstPct * 100);
  if (!Number.isFinite(first) || first < 0 || first > 10_000) return undefined;
  const bps: Record<Destination, number> = { creator: 0, holders: 0, recipient: 0 };
  bps[sel[0]] = first;
  if (sel[1]) bps[sel[1]] = 10_000 - first;
  return { rewardBps: bps.holders, shareBps: bps.recipient, creatorBps: bps.creator };
}

/** FairLaunchFactory's rule: never three destinations, never over 100% (the creator wallet takes the remainder). */
export const isValidRoute = (rewardBps: number, shareBps: number) =>
  rewardBps >= 0 && shareBps >= 0 && rewardBps + shareBps <= 10_000 && (rewardBps === 0 || shareBps === 0 || rewardBps + shareBps === 10_000);

/** A launched (or drafted) split, back to the destinations it pays, each with its bps of the creator side. */
export function routeOf(rewardBps: number, shareBps: number): { destination: Destination; bps: number }[] {
  const creatorBps = 10_000 - rewardBps - shareBps;
  return (
    [
      ["creator", creatorBps],
      ["holders", rewardBps],
      ["recipient", shareBps],
    ] as const
  )
    .filter(([, b]) => b > 0)
    .map(([destination, bps]) => ({ destination, bps }));
}

/** What a trader pays in fees before price impact, in bps: the trading fee, then the 1% LP fee on the rest. */
export function totalCostBps(tierBps: number): number {
  return 10_000 - ((10_000 - tierBps) * (10_000 - LP_FEE_BPS)) / 10_000;
}

/** FairLaunchFactory limits on the creator's launch buy. */
export const MAX_INITIAL_BUY_BPS = 1_000; // 10% of supply
export const MIN_LOCK_DAYS = 1;
export const MAX_LOCK_DAYS = 4 * 365;

/**
 * The creator's launch buy, on the pool as it opens (the whole supply single-sided from price P0): the hook's buy
 * fee comes off the HYPE first (0.4% of it to the protocol), then the 1% LP fee, then the curve. Inverting buyCost,
 * a net quote C buys the fraction f = C / (C + poolTokens * P0) of the pool. An estimate: the wizard replaces it with
 * the exact amount from simulating the launch once a wallet is connected.
 */
export function initialBuyEstimate(hypeIn: number, buyFeeBps: number, poolTokens: number, supply: number, price: number) {
  if (!(hypeIn > 0) || !(poolTokens > 0) || !(price > 0) || !(supply > 0)) return undefined;
  const hookFee = (hypeIn * buyFeeBps) / 10_000;
  const protocolFee = (hookFee * PROTOCOL_FEE_BPS) / buyFeeBps;
  const lpFee = ((hypeIn - hookFee) * LP_FEE_BPS) / 10_000;
  const net = hypeIn - hookFee - lpFee;
  const f = net / (net + poolTokens * price);
  const tokens = poolTokens * f;
  return {
    tokens,
    shareOfSupplyBps: (tokens / supply) * 10_000,
    hookFee,
    protocolFee,
    lpFee,
    net,
    avgPrice: hypeIn / tokens,
    priceAfter: price / (1 - f) ** 2,
    overCap: tokens > (supply * MAX_INITIAL_BUY_BPS) / 10_000,
  };
}

/** The most HYPE a launch buy can spend before it would take more than MAX_INITIAL_BUY_BPS of supply. */
export function maxInitialBuy(buyFeeBps: number, poolTokens: number, supply: number, price: number): number | undefined {
  const cap = (supply * MAX_INITIAL_BUY_BPS) / 10_000;
  const cost = buyCost(poolTokens, price, cap);
  return cost === undefined ? undefined : withBuyFees(cost, buyFeeBps);
}

/** Opening valuation presets, in USD of fully diluted value, with the FDV milestone that counts as "graduated". */
export const VALUATION_PRESETS = [
  { key: "starter", label: "Starter", openUsd: 3_000, targetUsd: 50_000 },
  { key: "standard", label: "Standard", openUsd: 5_000, targetUsd: 80_000 },
  { key: "premium", label: "Premium", openUsd: 10_000, targetUsd: 150_000 },
] as const;
export type PresetKey = (typeof VALUATION_PRESETS)[number]["key"];

/**
 * What reaching a higher FDV takes on the single-sided curve. Price is FDV / supply, so the price multiple is
 * targetFdv / openFdv = r. Buying moves sqrt(P) from sqrt(P0) to sqrt(P0 * r): the pool sells
 * poolTokens * (1 - 1/sqrt(r)) tokens and takes in poolTokens * P0 * (sqrt(r) - 1) quote, before fees (buyCost with
 * f = 1 - 1/sqrt(r)). That quote is what sits in the pool at the milestone; FDV is only a valuation of all tokens.
 */
export function graduation(openFdv: number, targetFdv: number, poolTokens: number, supply: number) {
  if (!(openFdv > 0) || !(targetFdv > openFdv) || !(poolTokens > 0) || !(supply >= poolTokens)) return undefined;
  const r = targetFdv / openFdv;
  const s = Math.sqrt(r);
  const p0 = openFdv / supply;
  return { priceMultiple: r, quoteInPool: poolTokens * p0 * (s - 1), tokensSold: poolTokens * (1 - 1 / s) };
}

/** The quote a buyer actually sends for a pre-fee cost: the hook's buy fee comes off the input first, then 1% LP fee. */
export function withBuyFees(cost: number, buyFeeBps: number): number {
  return cost / ((1 - buyFeeBps / 10_000) * (1 - LP_FEE_BPS / 10_000));
}

/** Price after buying a fraction `f` of the pool's tokens: P0 / (1 - f)^2. */
export function priceAfter(price: number, f: number): number {
  return price / (1 - f) ** 2;
}

/** VestingVault: nothing before cliff = launch + cliff; then linear until end = cliff + vesting (a lock if 0). */
export function vestingText(cliffDays: number, vestDays: number): string {
  if (!Number.isFinite(cliffDays) || !Number.isFinite(vestDays) || cliffDays < 0 || vestDays < 0) return "Schedule incomplete";
  // FairLaunchFactory rejects an allocation with neither (BadAllocations): it must be locked or vested.
  if (cliffDays + vestDays === 0) return "Needs a cliff or a vesting period";
  const c = cliffDays;
  const v = vestDays;
  const d = (n: number) => `${n.toLocaleString("en-US", { maximumFractionDigits: 2 })} day${n === 1 ? "" : "s"}`;
  if (v === 0) return `Locked ${d(c)}, then fully released`;
  if (c === 0) return `Vests linearly over ${d(v)}`;
  return `Locked ${d(c)}, then vests linearly over ${d(v)} (all released at day ${(c + v).toLocaleString("en-US", { maximumFractionDigits: 2 })})`;
}
