import { encodeAbiParameters, encodePacked, formatUnits, keccak256, type Address, type Hex } from "viem";

// Mirrors FairLaunchFactory constants. Kept in one place; the contract is the authority.
export const LP_FEE = 10_000; // 1%
export const TICK_SPACING = 200;
export const MAX_FEE_BPS = 500;
export const MIN_LIQUIDITY_BPS = 5_000;
export const MAX_ALLOCATIONS = 8;
const MAX_USABLE_TICK = 887_200;

export type Launch = {
  token: Address;
  creator: Address;
  quote: Address;
  poolId: Hex;
  positionId: bigint;
  liquidity: bigint;
  liquidityTokens: bigint;
  burnedDust: bigint;
  liquidityBps: number;
  buyFeeBps: number;
  sellFeeBps: number;
  rewardBps: number;
  shareBps: number;
  feeRecipient: Address;
  shareRecipient: Address;
  /** 0 = wallet (shareRecipient), 1 = GitHub, 2 = X (shareSocialId, paid through the SocialFeeVault) */
  shareKind: number;
  shareSocialId: bigint;
  launchedAt: bigint;
  pureFair: boolean;
  initialBuyQuote: bigint;
  initialBuyTokens: bigint;
  lockedTokens: bigint;
  lockScheduleId: bigint;
  lockUntil: bigint;
  /** A bonding launch (BondingCurve until graduation). positionId, liquidity and liquidityTokens are 0 until it graduates. */
  bonding: boolean;
};

export function poolKey(l: Pick<Launch, "token" | "quote">, hook: Address) {
  const tokenIs0 = l.token.toLowerCase() < l.quote.toLowerCase();
  return {
    currency0: tokenIs0 ? l.token : l.quote,
    currency1: tokenIs0 ? l.quote : l.token,
    fee: LP_FEE,
    tickSpacing: TICK_SPACING,
    hooks: hook,
  } as const;
}

const keyAbi = [{ type: "address" }, { type: "address" }, { type: "uint24" }, { type: "int24" }, { type: "address" }] as const;
/** PoolId: keccak256 of the ABI-encoded PoolKey, as Uniswap v4's PoolIdLibrary computes it. */
export function poolIdOf(k: { currency0: Address; currency1: Address; fee: number; tickSpacing: number; hooks: Address }): Hex {
  return keccak256(encodeAbiParameters(keyAbi, [k.currency0, k.currency1, k.fee, k.tickSpacing, k.hooks]));
}

/** Quote per launch token (human units) from the pool's sqrtPriceX96. Launch tokens always have 18 decimals. */
export function priceFromSqrt(sqrtPriceX96: bigint, tokenIs0: boolean, quoteDecimals: number): number {
  const ratio = (Number(sqrtPriceX96) / 2 ** 96) ** 2; // currency1 per currency0, raw units
  const raw = tokenIs0 ? ratio : 1 / ratio; // quote per token, raw
  return raw * 10 ** (18 - quoteDecimals);
}

/** Factory startTick (tick of raw quote-per-token) for a target fully diluted value, rounded to the tick spacing. */
export function startTickFor(fdvQuote: number, supply: number, quoteDecimals: number): number | undefined {
  if (!(fdvQuote > 0) || !(supply > 0)) return undefined;
  const raw = (fdvQuote / supply) * 10 ** (quoteDecimals - 18);
  const tick = Math.round(Math.log(raw) / Math.log(1.0001) / TICK_SPACING) * TICK_SPACING;
  if (!Number.isFinite(tick) || tick <= -MAX_USABLE_TICK || tick >= MAX_USABLE_TICK) return undefined;
  // The single-sided position's liquidity is about supply (wei) x sqrt(price) in either token order, and must fit a
  // uint128 (FairLaunchFactory._seedLiquidity reverts SafeCastOverflow otherwise, e.g. 1B tokens at ~1e35 HYPE FDV).
  // Refuse well before that (2^127), so an absurd valuation is caught here, not at the wallet.
  if (supply * 1e18 * Math.sqrt(1.0001 ** tick) >= 2 ** 127) return undefined;
  return tick;
}

/** Fully diluted value that a startTick really opens at (after rounding). */
export function fdvAtTick(tick: number, supply: number, quoteDecimals: number): number {
  return 1.0001 ** tick * 10 ** (18 - quoteDecimals) * supply;
}

// ───────────── Universal Router: V4_SWAP (swap, settle, take), with native HYPE wrapped or unwrapped around it ─────────────

// Router commands (Universal Router Commands.sol) and v4 actions (v4-periphery Actions.sol).
const V4_SWAP = 0x10;
const WRAP_ETH = 0x0b;
const UNWRAP_WETH = 0x0c;
const TRANSFER = 0x05; // an exact amount of a token from the router; address(0) is native HYPE
const NATIVE = "0x0000000000000000000000000000000000000000";
const SWAP_EXACT_IN_SINGLE = 0x06;
const SWAP_EXACT_OUT_SINGLE = 0x08;
const SETTLE = 0x0b;
const SETTLE_ALL = 0x0c;
const TAKE = 0x0e;
const TAKE_ALL = 0x0f;
// Router recipient and amount aliases (ActionConstants.sol).
const MSG_SENDER = "0x0000000000000000000000000000000000000001";
const ADDRESS_THIS = "0x0000000000000000000000000000000000000002";

const singleParams = [
  {
    type: "tuple",
    components: [
      {
        name: "poolKey",
        type: "tuple",
        components: [
          { name: "currency0", type: "address" },
          { name: "currency1", type: "address" },
          { name: "fee", type: "uint24" },
          { name: "tickSpacing", type: "int24" },
          { name: "hooks", type: "address" },
        ],
      },
      { name: "zeroForOne", type: "bool" },
      { name: "amountIn", type: "uint128" },
      { name: "amountOutMinimum", type: "uint128" },
      { name: "minHopPriceX36", type: "uint256" },
      { name: "hookData", type: "bytes" },
    ],
  },
] as const;

/** Calldata for UniversalRouter.execute: exact-in single swap through a MOPSY pool. */
export function exactInSwap(key: ReturnType<typeof poolKey>, zeroForOne: boolean, amountIn: bigint, minOut: bigint) {
  const [cin, cout] = zeroForOne ? [key.currency0, key.currency1] : [key.currency1, key.currency0];
  const params = [
    encodeAbiParameters(singleParams, [{ poolKey: key, zeroForOne, amountIn, amountOutMinimum: minOut, minHopPriceX36: 0n, hookData: "0x" }]),
    encodeAbiParameters([{ type: "address" }, { type: "uint256" }], [cin, amountIn]),
    encodeAbiParameters([{ type: "address" }, { type: "uint256" }], [cout, minOut]),
  ];
  const actions = encodePacked(["uint8", "uint8", "uint8"], [SWAP_EXACT_IN_SINGLE, SETTLE_ALL, TAKE_ALL]);
  const input = encodeAbiParameters([{ type: "bytes" }, { type: "bytes[]" }], [actions, params]);
  return { commands: encodePacked(["uint8"], [V4_SWAP]), inputs: [input] };
}

const v4Input = (actions: number[], params: Hex[]) =>
  encodeAbiParameters([{ type: "bytes" }, { type: "bytes[]" }], [encodePacked(actions.map(() => "uint8"), actions), params]);
const recipientAmount = (to: Address, amount: bigint) => encodeAbiParameters([{ type: "address" }, { type: "uint256" }], [to, amount]);

/**
 * Buy with native HYPE (pool quote WHYPE); send exactly amountIn as the transaction's value. The router wraps exactly
 * amountIn and settles exactly amountIn from its WHYPE (a different debt leaves a delta, and the swap reverts), then
 * sends the tokens to the buyer. No whole-balance command, so nothing else the router holds can reach the buyer. No
 * approvals.
 */
export function nativeBuySwap(key: ReturnType<typeof poolKey>, zeroForOne: boolean, whype: Address, amountIn: bigint, minOut: bigint) {
  const [, cout] = zeroForOne ? [key.currency0, key.currency1] : [key.currency1, key.currency0];
  const params = [
    encodeAbiParameters(singleParams, [{ poolKey: key, zeroForOne, amountIn, amountOutMinimum: minOut, minHopPriceX36: 0n, hookData: "0x" }]),
    encodeAbiParameters([{ type: "address" }, { type: "uint256" }, { type: "bool" }], [whype, amountIn, false]), // router pays, exactly
    recipientAmount(cout, minOut),
  ];
  return {
    commands: encodePacked(["uint8", "uint8"], [WRAP_ETH, V4_SWAP]),
    inputs: [recipientAmount(ADDRESS_THIS, amountIn), v4Input([SWAP_EXACT_IN_SINGLE, SETTLE, TAKE_ALL], params)],
  };
}

/**
 * Sell for native HYPE, exact-out: the seller receives exactly `hypeOut` HYPE and sells at most `maxIn` tokens (the
 * slippage limit). The WHYPE out is taken to the router, which unwraps its WHYPE into itself and TRANSFERs exactly
 * `hypeOut`. The router can only unwrap its whole WHYPE balance, so the exact TRANSFER is what keeps anything else the
 * router holds from reaching the seller.
 */
export function nativeSellSwap(key: ReturnType<typeof poolKey>, zeroForOne: boolean, whype: Address, hypeOut: bigint, maxIn: bigint) {
  const [cin] = zeroForOne ? [key.currency0, key.currency1] : [key.currency1, key.currency0];
  const params = [
    // ExactOutputSingleParams has the same layout: amountOut, then amountInMaximum.
    encodeAbiParameters(singleParams, [{ poolKey: key, zeroForOne, amountIn: hypeOut, amountOutMinimum: maxIn, minHopPriceX36: 0n, hookData: "0x" }]),
    recipientAmount(cin, maxIn), // SETTLE_ALL: the debt, at most maxIn
    encodeAbiParameters([{ type: "address" }, { type: "address" }, { type: "uint256" }], [whype, ADDRESS_THIS, hypeOut]),
  ];
  return {
    commands: encodePacked(["uint8", "uint8", "uint8"], [V4_SWAP, UNWRAP_WETH, TRANSFER]),
    inputs: [
      v4Input([SWAP_EXACT_OUT_SINGLE, SETTLE_ALL, TAKE], params),
      recipientAmount(ADDRESS_THIS, hypeOut), // unwrap into the router itself
      encodeAbiParameters([{ type: "address" }, { type: "address" }, { type: "uint256" }], [NATIVE, MSG_SENDER, hypeOut]),
    ],
  };
}

// ───────────── Two hops through MOPSY: HYPE ↔ MOPSY (MOPSY/WHYPE pool) ↔ TOKEN (a V3 pool) ─────────────

const SWAP_EXACT_IN = 0x07;
const pathAbi = {
  type: "tuple[]",
  components: [
    { name: "intermediateCurrency", type: "address" },
    { name: "fee", type: "uint24" },
    { name: "tickSpacing", type: "int24" },
    { name: "hooks", type: "address" },
    { name: "hookData", type: "bytes" },
  ],
} as const;
const exactInParams = [
  {
    type: "tuple",
    components: [{ name: "currencyIn", type: "address" }, { ...pathAbi, name: "path" }, { name: "minHopPriceX36", type: "uint256[]" }, { name: "amountIn", type: "uint128" }, { name: "amountOutMinimum", type: "uint128" }],
  },
] as const;
type Key = { currency0: Address; currency1: Address; fee: number; tickSpacing: number; hooks: Address };
export type PathKey = { intermediateCurrency: Address; fee: number; tickSpacing: number; hooks: Address; hookData: Hex };
const hop = (to: Address, k: Key): PathKey => ({ intermediateCurrency: to, fee: k.fee, tickSpacing: k.tickSpacing, hooks: k.hooks, hookData: "0x" });

/** HYPE → MOPSY → TOKEN as a v4 path: WHYPE in, through the MOPSY/WHYPE pool, then the launch's TOKEN/MOPSY pool. */
export const buyPath = (mopsyPool: Key, mopsy: Address, launchPool: Key, token: Address) => [hop(mopsy, mopsyPool), hop(token, launchPool)];
/** TOKEN → MOPSY → HYPE: the same two pools, the other way. */
export const sellPath = (mopsyPool: Key, mopsy: Address, launchPool: Key, whype: Address) => [hop(mopsy, launchPool), hop(whype, mopsyPool)];

/**
 * Buy a MOPSY-paired token with native HYPE through both pools, in one transaction: the router wraps exactly amountIn
 * and settles exactly that from its own WHYPE (as nativeBuySwap), swaps along `path`, and sends the tokens to the buyer.
 * `minOut` guards the whole route. Send exactly amountIn as the transaction's value.
 */
export function nativeBuyRoute(whype: Address, path: PathKey[], amountIn: bigint, minOut: bigint) {
  const out = path[path.length - 1].intermediateCurrency;
  const params = [
    encodeAbiParameters(exactInParams, [{ currencyIn: whype, path, minHopPriceX36: [], amountIn, amountOutMinimum: minOut }]),
    encodeAbiParameters([{ type: "address" }, { type: "uint256" }, { type: "bool" }], [whype, amountIn, false]), // router pays, exactly
    recipientAmount(out, minOut),
  ];
  return {
    commands: encodePacked(["uint8", "uint8"], [WRAP_ETH, V4_SWAP]),
    inputs: [recipientAmount(ADDRESS_THIS, amountIn), v4Input([SWAP_EXACT_IN, SETTLE, TAKE_ALL], params)],
  };
}

const SWAP_EXACT_OUT = 0x09;
const exactOutParams = [
  {
    type: "tuple",
    components: [{ name: "currencyOut", type: "address" }, { ...pathAbi, name: "path" }, { name: "minHopPriceX36", type: "uint256[]" }, { name: "amountOut", type: "uint128" }, { name: "amountInMaximum", type: "uint128" }],
  },
] as const;

/** An exact-in path re-keyed for exact-out (router and quoter): hop i names its input currency, not its output. */
export const exactOutPath = (tokenIn: Address, path: PathKey[]): PathKey[] =>
  path.map((h, i) => ({ ...h, intermediateCurrency: i === 0 ? tokenIn : path[i - 1].intermediateCurrency }));

/**
 * Sell a MOPSY-paired token for native HYPE through both pools, exact-out like nativeSellSwap: the seller receives
 * exactly `hypeOut` HYPE and sells at most `maxIn` tokens (the slippage limit). `path` is sellPath (TOKEN → MOPSY →
 * WHYPE); the router reads an exact-out path from the output end, so it is re-keyed here. The WHYPE out is taken to the
 * router, unwrapped into the router itself, and exactly `hypeOut` is TRANSFERred, so WHYPE or HYPE already sitting in
 * the router can never reach the seller.
 */
export function nativeSellRoute(token: Address, path: PathKey[], hypeOut: bigint, maxIn: bigint) {
  const whype = path[path.length - 1].intermediateCurrency;
  const outPath = exactOutPath(token, path);
  const params = [
    encodeAbiParameters(exactOutParams, [{ currencyOut: whype, path: outPath, minHopPriceX36: [], amountOut: hypeOut, amountInMaximum: maxIn }]),
    recipientAmount(token, maxIn), // SETTLE_ALL: the debt, at most maxIn
    encodeAbiParameters([{ type: "address" }, { type: "address" }, { type: "uint256" }], [whype, ADDRESS_THIS, hypeOut]),
  ];
  return {
    commands: encodePacked(["uint8", "uint8", "uint8"], [V4_SWAP, UNWRAP_WETH, TRANSFER]),
    inputs: [
      v4Input([SWAP_EXACT_OUT, SETTLE_ALL, TAKE], params),
      recipientAmount(ADDRESS_THIS, hypeOut), // unwrap into the router itself
      encodeAbiParameters([{ type: "address" }, { type: "address" }, { type: "uint256" }], [NATIVE, MSG_SENDER, hypeOut]),
    ],
  };
}

/**
 * HYPE to keep for gas when spending native HYPE: twice the gas the transaction is expected to use at today's price
 * (the wallet re-estimates; this only stops "Max" from leaving the account unable to pay for the transaction).
 */
export const gasReserve = (gasPrice: bigint | undefined, gasUnits: bigint) => (gasPrice ?? 0n) * gasUnits * 2n;
/** Gas used, rounded up (measured on the fork: a HYPE buy ≈ 350k, a HYPE sell ≈ 275k; a launch with a buy and a lock ≤ 2.9M). */
export const SWAP_GAS = 500_000n;
export const LAUNCH_GAS = 4_000_000n;

// ───────────── formatting ─────────────

export const pct = (bps: number) => `${(bps / 100).toLocaleString("en-US", { maximumFractionDigits: 2 })}%`;

export function fmt(v: bigint | undefined, decimals = 18, digits = 4): string {
  if (v === undefined) return "—";
  return fmtNum(Number(formatUnits(v, decimals)), digits);
}

export function fmtNum(n: number, digits = 4): string {
  if (!Number.isFinite(n)) return "—";
  if (n === 0) return "0";
  const abs = Math.abs(n);
  if (abs >= 1e9) return `${(n / 1e9).toLocaleString("en-US", { maximumFractionDigits: 2 })}B`;
  if (abs >= 1e6) return `${(n / 1e6).toLocaleString("en-US", { maximumFractionDigits: 2 })}M`;
  if (abs >= 1) return n.toLocaleString("en-US", { maximumFractionDigits: digits });
  return n.toLocaleString("en-US", { maximumSignificantDigits: digits });
}

export const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;

export const date = (seconds: bigint | number) =>
  new Date(Number(seconds) * 1000).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
