import { defineChain, fallback, getAddress, isAddress, type Address } from "viem";
import { createConfig, http } from "wagmi";
import { injected } from "wagmi/connectors";

// Kinetiq Elysium mainnet. Chain id verified with eth_chainId; Uniswap v4 is deployed only on mainnet.
// Not viem's `elysiumTestnet`, which is an unrelated chain (id 1338).
export const PUBLIC_RPC = "https://rpc.elysium.kinetiq.xyz";
// Keyless fallbacks, in order (benchmarks: docs/RPC.md). Conduit runs the chain; its public endpoint answers without
// a key but is not documented as public, so it is last: if it starts refusing, failover just moves past it.
// Keep in sync with next.config.ts (CSP connect-src).
export const PUBLIC_RPCS = [PUBLIC_RPC, "https://rpc-elysium-mainnet.t.conduit.xyz"];
const configured = (process.env.NEXT_PUBLIC_RPC_URL || PUBLIC_RPC)
  .split(",")
  .map((u) => u.trim())
  .filter(Boolean);
// Failover order: the configured endpoints, then the keyless public RPCs as a last resort. Only for https (mainnet)
// configurations: a local fork must never silently fall back to mainnet state.
export const RPCS = configured.every((u) => u.startsWith("https://")) ? [...new Set([...configured, ...PUBLIC_RPCS])] : configured;
const rpcs = RPCS;

export const chain = defineChain({
  id: 99901,
  name: "Elysium",
  nativeCurrency: { name: "HYPE", symbol: "HYPE", decimals: 18 },
  rpcUrls: { default: { http: rpcs } },
  blockExplorers: { default: { name: "Elysium explorer", url: "https://elysium.kinetiq.xyz" } },
  contracts: { multicall3: { address: "0xcA11bde05977b3631167028862bE2a173976CA11", blockCreated: 1343 } },
});

// Each endpoint: 10 s timeout, one retry with backoff, and only for failures viem deems safe to repeat (network
// errors, timeouts, 429/5xx on reads). Then the next endpoint. Transactions never go through here: the wallet
// sends them, so nothing here can submit one twice.
const transports = {
  [chain.id]: fallback(
    rpcs.map((u) => http(u, { timeout: 10_000, retryCount: 1, retryDelay: 400 })),
    { retryCount: 1 },
  ),
} as Record<typeof chain.id, ReturnType<typeof fallback>>;

// Elysium makes ~9 blocks a second: poll for receipts and block updates every second, not wagmi's default 4 s.
const POLLING_MS = 1_000;
// viem packs only 1 KB of calldata per multicall by default, so a list of a thousand launches becomes 100+ RPC
// requests. 16 KB keeps each eth_call to a few million gas while cutting requests ~16x.
const BATCH = { multicall: { batchSize: 16_384 } } as const;

/** Browser wallets only: window.ethereum plus every wallet that announces itself (EIP-6963). No accounts, no third-party SDK. */
export const wagmiConfig = createConfig({ chains: [chain], connectors: [injected()], transports, ssr: true, pollingInterval: POLLING_MS, batch: BATCH });

declare module "wagmi" {
  interface Register {
    config: typeof wagmiConfig;
  }
}

// Uniswap v4 on Elysium (Uniswap sdks#782; each checked on chain: poolManager() matches).
export const V4 = {
  poolManager: "0xE2e105d3F7209A9DA11f83cCf3E7398a753823F1",
  positionManager: "0x1d1C51b9d07fD27d36412A2b66CC23D19Eb3E518",
  universalRouter: "0x1B341FDD55d56F8E08409A2C25DDFad93Eb03C1a", // UR 2.2.0, fork-tested with launch pools
  quoter: "0x379F556c5a748BD7Cc9baF0F7A344094Ac1814f5",
  stateView: "0x27eD73aE0652fdCf71d6793412A7525f32bE9dfE",
  permit2: "0x000000000022D473030F116dDEE9F6B43aC78BA3",
} as const satisfies Record<string, Address>;

export const WHYPE: Address = "0xbA876237B0F021A6c6D852d6c26E107997cC5E81";

/** The market a new launch pairs with. V1 offers HYPE only; Uniswap v4 pools hold it as WHYPE (wrapped 1:1). */
export const HYPE_MARKET = { quote: WHYPE, symbol: "HYPE", name: "Hyperliquid™", decimals: 18 } as const;

/** Quote assets the app asks the factory about (isQuoteAsset() is the source of truth). V1: WHYPE only. A later
 *  market (Kinetiq's kHYPE, vkHYPE, kmHYPE, or xStocks once deployed on Elysium) is added here after the owner Safe
 *  enables it on chain with setQuoteAsset. */
export const QUOTE_CANDIDATES: Address[] = [WHYPE];

const factoryEnv = process.env.NEXT_PUBLIC_FACTORY?.trim() ?? "";
/** Undefined until MOPSY is deployed and NEXT_PUBLIC_FACTORY is set. Pages say so instead of showing anything made up. */
export const FACTORY: Address | undefined = isAddress(factoryEnv) ? getAddress(factoryEnv) : undefined;

const factoryV3Env = process.env.NEXT_PUBLIC_FACTORY_V3?.trim() ?? "";
/** MOPSY V3, launches paired with MOPSY (TOKEN/MOPSY pools). Undefined until it is deployed and NEXT_PUBLIC_FACTORY_V3 is
 *  set: every V3 surface is then hidden or says MOPSY pairs are not live yet, never anything made up. */
export const FACTORY_V3: Address | undefined = isAddress(factoryV3Env) ? getAddress(factoryV3Env) : undefined;

/** Which factory a launch came from: "v2" pairs with HYPE (WHYPE), "v3" with MOPSY. Launch ids are per factory. */
export type Market = "v2" | "v3";
export const FACTORIES: Record<Market, Address | undefined> = { v2: FACTORY, v3: FACTORY_V3 };
/** The quote a market's prices and fees are shown in. */
export const PAIR: Record<Market, string> = { v2: "HYPE", v3: "MOPSY" };

/** The official MOPSY token (a V2 launch, 18 decimals): the quote of every V3 launch. */
export const MOPSY: Address = "0xaFe6A9a6a55Bc0E8712d77414892422cB16DAC0F";
export const MOPSY_MARKET = { quote: MOPSY, symbol: "MOPSY", name: "MOPSY", decimals: 18 } as const;
/** The live MOPSY/WHYPE pool (V2 hook): the only bridge between HYPE and every V3 pool. MOPSY is currency0. */
export const MOPSY_HYPE_POOL = {
  currency0: MOPSY,
  currency1: WHYPE,
  fee: 10_000,
  tickSpacing: 200,
  hooks: "0x957ce558D0A73CfbbDF928f1f75EFA45b303a0Cc",
} as const satisfies { currency0: Address; currency1: Address; fee: number; tickSpacing: number; hooks: Address };

const lockerEnv = process.env.NEXT_PUBLIC_LOCKER?.trim() ?? "";
/** The standalone TokenLocker. Undefined until it is deployed and NEXT_PUBLIC_LOCKER is set: the Locker page and
 *  lock lists then say it isn't live, instead of showing anything made up. */
export const TOKEN_LOCKER: Address | undefined = isAddress(lockerEnv) ? getAddress(lockerEnv) : undefined;

export const explorer = (kind: "address" | "tx" | "token", v: string) => `${chain.blockExplorers.default.url}/${kind}/${v}`;
