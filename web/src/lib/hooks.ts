"use client";

import { useCallback, useMemo, useSyncExternalStore } from "react";
import { useQueries, useQuery } from "@tanstack/react-query";
import { useAccount, useBlock, useConfig, usePublicClient, useReadContract, useReadContracts, useWriteContract } from "wagmi";
import { readContracts } from "wagmi/actions";
import { BaseError, UnauthorizedProviderError, UserRejectedRequestError, type Address } from "viem";
import { bondingCurveAbi, fairLaunchFactoryAbi } from "./abi";
import { GRADUATED, TRADING, saleProgress, salePrice, type Sale } from "./bonding";
import { erc20Abi, stateViewAbi } from "./external";
import { FACTORY, QUOTE_CANDIDATES, V4, chain } from "./chain";
import { hiddenFromDiscovery, isHiddenFromDiscovery } from "./discovery";
import { priceFromSqrt, type Launch } from "./mopsy";

const factory = FACTORY ? ({ address: FACTORY, abi: fairLaunchFactoryAbi } as const) : undefined;

/** For batched reads that should all succeed: wagmi reports a failed call (RPC down, timeout) inside a successful
 * result, which reads as "zero" or "none". This turns any failed call into a query error, so pages say the chain
 * could not be read (and RecoverReads retries) instead of showing an empty state that isn't true. */
export function strictReads<T extends readonly { status: "success" | "failure"; error?: Error }[]>(data: T): T {
  const failed = data.find((r) => r.status === "failure");
  if (failed) throw failed.error ?? new Error("A read failed");
  return data;
}

/** Factory wiring: hook, locker and vault are created by (or bound to) the factory and never change. */
export function useProtocol() {
  const q = useReadContracts({
    contracts: factory
      ? [
          { ...factory, functionName: "hook" },
          { ...factory, functionName: "locker" },
          { ...factory, functionName: "vault" },
          { ...factory, functionName: "launchCount" },
          { ...factory, functionName: "bonding" },
          { ...factory, functionName: "refStartMcap" },
          { ...factory, functionName: "refUpdatedAt" },
        ]
      : [],
    // New launches from anyone appear without a reload.
    query: { enabled: !!factory, refetchInterval: 12_000, select: strictReads },
  });
  const [hook, locker, vault, count, bonding, refStartMcap, refUpdatedAt] = q.data?.map((r) => r.result) ?? [];
  return {
    deployed: !!factory,
    hook: hook as Address | undefined,
    locker: locker as Address | undefined,
    vault: vault as Address | undefined,
    count: count as bigint | undefined,
    /** Dual Launch: the BondingCurve contract, and the owner's reference start market cap (WHYPE wei) and its time. */
    bonding: bonding as Address | undefined,
    refStartMcap: refStartMcap as bigint | undefined,
    refUpdatedAt: refUpdatedAt as bigint | undefined,
    isLoading: q.isLoading,
    error: q.error,
    refetch: q.refetch,
  };
}

export type LaunchRow = {
  id: number;
  launch: Launch;
  name?: string;
  symbol?: string;
  supply?: bigint;
  quoteSymbol?: string;
  quoteDecimals?: number;
  /** quote per token: the curve's price before graduation, the pool's current sqrtPrice after */
  price?: number;
  /** Bonding launches: the curve's live state (graduated once sale.state is GRADUATED). */
  sale?: Sale;
  fdv?: number;
};

// Launch records and token metadata never change after launch: read once per fixed block of ids and kept for the
// session. A new launch only reads its own block. Queries marked immutable are skipped by the post-transaction
// refresh (see TxButton). Only pool prices are live.
const CHUNK = 100;
const IMMUTABLE = { immutable: true } as const;
type Static = { id: number; launch: Launch; name: string; symbol: string; supply: bigint };

/** Launches by id, enriched with token and quote metadata and the live pool price. */
export function useLaunchRows(ids: number[]) {
  const config = useConfig();
  const idKey = ids.join(",");
  const chunks = useMemo(() => {
    const m = new Map<number, number[]>();
    for (const i of idKey ? idKey.split(",").map(Number) : []) {
      const c = Math.floor(i / CHUNK);
      if (!m.has(c)) m.set(c, []);
      m.get(c)!.push(i);
    }
    return [...m.values()].map((xs) => xs.sort((a, b) => a - b));
  }, [idKey]);

  const statics = useQueries({
    queries: chunks.map((chunk) => ({
      queryKey: ["launch-static", FACTORY, chunk.join(",")],
      enabled: !!factory,
      staleTime: Infinity,
      gcTime: Infinity,
      meta: IMMUTABLE,
      queryFn: async (): Promise<Static[]> => {
        const ls = (await readContracts(config, {
          allowFailure: false,
          contracts: chunk.map((i) => ({ ...factory!, functionName: "getLaunch", args: [BigInt(i)] }) as const),
        })) as Launch[];
        const meta = await readContracts(config, {
          allowFailure: false,
          contracts: ls.flatMap((l) => [
            { address: l.token, abi: erc20Abi, functionName: "name" } as const,
            { address: l.token, abi: erc20Abi, functionName: "symbol" } as const,
            { address: l.token, abi: erc20Abi, functionName: "totalSupply" } as const,
          ]),
        });
        return ls.map((launch, k) => ({
          id: chunk[k],
          launch,
          name: meta[k * 3] as string,
          symbol: meta[k * 3 + 1] as string,
          supply: meta[k * 3 + 2] as bigint,
        }));
      },
    })),
  });
  const byId = new Map<number, Static>();
  for (const q of statics) for (const s of q.data ?? []) byId.set(s.id, s);
  const known = ids.map((i) => byId.get(i)).filter((s): s is Static => !!s);

  // A handful of quote assets serve every launch: read each one's symbol and decimals once.
  const quoteKey = [...new Set(known.map((s) => s.launch.quote.toLowerCase()))].sort().join(",");
  const quotes = useQuery({
    queryKey: ["quote-meta", quoteKey],
    enabled: !!quoteKey,
    staleTime: Infinity,
    gcTime: Infinity,
    meta: IMMUTABLE,
    queryFn: async () => {
      const qs = quoteKey.split(",") as Address[];
      const r = await readContracts(config, {
        allowFailure: false,
        contracts: qs.flatMap((a) => [
          { address: a, abi: erc20Abi, functionName: "symbol" } as const,
          { address: a, abi: erc20Abi, functionName: "decimals" } as const,
        ]),
      });
      return Object.fromEntries(qs.map((a, i) => [a, { symbol: r[i * 2] as string, decimals: r[i * 2 + 1] as number }]));
    },
  });

  // Bonding launches change until they graduate: their curve and their launch record (the locked position is set at
  // graduation) are read live, every 10 s, in one multicall.
  const bondingIds = known.filter((s) => s.launch.bonding);
  const bondingKey = bondingIds.map((s) => s.id).join(",");
  const curves = useQuery({
    queryKey: ["bonding-live", FACTORY, bondingKey],
    enabled: !!bondingKey,
    staleTime: 5_000,
    refetchInterval: 10_000,
    queryFn: async () => {
      const bonding = (await readContracts(config, { allowFailure: false, contracts: [{ ...factory!, functionName: "bonding" }] }))[0] as Address;
      const r = await readContracts(config, {
        allowFailure: false,
        contracts: bondingIds.flatMap((s) => [
          { address: bonding, abi: bondingCurveAbi, functionName: "saleOf", args: [s.launch.token] } as const,
          { ...factory!, functionName: "getLaunch", args: [BigInt(s.id)] } as const,
        ]),
      });
      return Object.fromEntries(bondingIds.map((s, i) => [s.id, { sale: r[i * 2] as Sale, launch: r[i * 2 + 1] as Launch }]));
    },
  });

  // Live: one slot0 per pool, in a single batched multicall, refreshed every 30 s.
  const poolKey = known.map((s) => s.launch.poolId).join(",");
  const prices = useQuery({
    queryKey: ["pool-prices", poolKey],
    enabled: !!poolKey,
    staleTime: 15_000,
    refetchInterval: 30_000,
    queryFn: async () => {
      const r = await readContracts(config, {
        contracts: known.map((s) => ({ address: V4.stateView, abi: stateViewAbi, functionName: "getSlot0", args: [s.launch.poolId] }) as const),
      });
      return Object.fromEntries(known.map((s, i) => [s.launch.poolId, (r[i].result as readonly [bigint, number, number, number] | undefined)?.[0]]));
    },
  });

  const rows: LaunchRow[] = known.map((s) => {
    const q = quotes.data?.[s.launch.quote.toLowerCase()];
    const live = curves.data?.[s.id];
    const onCurve = s.launch.bonding && live?.sale.state !== GRADUATED;
    const sqrt = prices.data?.[s.launch.poolId];
    const tokenIs0 = s.launch.token.toLowerCase() < s.launch.quote.toLowerCase();
    // Before graduation a bonding launch's pool doesn't exist (slot0 is zero): its price is the curve's.
    const price = onCurve ? (live ? salePrice(live.sale) : undefined) : sqrt && q ? priceFromSqrt(sqrt, tokenIs0, q.decimals) : undefined;
    return {
      id: s.id,
      launch: live?.launch ?? s.launch,
      sale: live?.sale,
      name: s.name,
      symbol: s.symbol,
      supply: s.supply,
      quoteSymbol: q?.symbol,
      quoteDecimals: q?.decimals,
      price,
      fdv: price !== undefined ? price * (Number(s.supply) / 1e18) : undefined,
    };
  });

  return {
    rows,
    isLoading: statics.some((q) => q.isLoading) || quotes.isLoading || curves.isLoading,
    error: statics.find((q) => q.error)?.error ?? quotes.error ?? prices.error ?? curves.error,
    refetch: () => {
      prices.refetch();
      // refetch() runs even a disabled query: on a Direct launch that would flip isLoading and remount the page.
      if (bondingKey) curves.refetch();
    },
  };
}

/** Launches newest first: all of them, or only the latest `limit`. */
export function useAllLaunches(limit?: number) {
  const p = useProtocol();
  const n = Number(p.count ?? 0n);
  const k = limit === undefined ? n : Math.min(n, limit);
  const ids = Array.from({ length: k }, (_, i) => n - 1 - i);
  const r = useLaunchRows(ids);
  return { ...r, deployed: p.deployed, isLoading: p.isLoading || r.isLoading, error: p.error ?? r.error };
}

/** Launches for public discovery (Explore, landing): useAllLaunches without the QA launches in discovery.ts. Holdings,
 * claims and token pages keep using useAllLaunches, so those launches stay reachable there. */
export function usePublicLaunches(limit?: number) {
  const hidden = hiddenFromDiscovery(chain.id).length;
  const all = useAllLaunches(limit === undefined ? undefined : limit + hidden);
  const rows = useMemo(() => {
    const kept = all.rows.filter((r) => !isHiddenFromDiscovery(chain.id, r.launch.token));
    return limit === undefined ? kept : kept.slice(0, limit);
  }, [all.rows, limit]);
  return { ...all, rows };
}

/** Quote assets the factory currently accepts, with on-chain symbol and decimals. */
export function useQuoteAssets() {
  const q = useReadContracts({
    contracts: QUOTE_CANDIDATES.flatMap((a) => [
      ...(factory ? [{ ...factory, functionName: "isQuoteAsset", args: [a] } as const] : []),
      { address: a, abi: erc20Abi, functionName: "symbol" } as const,
      { address: a, abi: erc20Abi, functionName: "decimals" } as const,
    ]),
    query: { select: strictReads },
  });
  const k = factory ? 3 : 2;
  const assets = QUOTE_CANDIDATES.map((address, i) => {
    const r = q.data?.slice(i * k, i * k + k).map((x) => x.result);
    return {
      address,
      allowed: factory ? (r?.[0] as boolean | undefined) : undefined,
      symbol: r?.[k - 2] as string | undefined,
      decimals: r?.[k - 1] as number | undefined,
    };
  });
  return { assets, isLoading: q.isLoading };
}

export function useLaunchIdOf(token: Address | undefined) {
  return useReadContract({
    address: FACTORY,
    abi: fairLaunchFactoryAbi,
    functionName: "launchIdOf",
    args: token ? [token] : undefined,
    query: { enabled: !!FACTORY && !!token },
  });
}

// Wall clock as an external store: 0 during prerender and hydration, then the real time, ticking every 30 s.
// Keeps Date.now() out of render (prerendered pages would freeze it); event handlers read Date.now() directly.
let nowCache = 0;
let timer: ReturnType<typeof setInterval> | undefined;
const listeners = new Set<() => void>();
const tick = () => {
  nowCache = Math.floor(Date.now() / 1000);
  listeners.forEach((l) => l());
};
function subscribeNow(l: () => void) {
  listeners.add(l);
  if (listeners.size === 1) {
    tick();
    timer = setInterval(tick, 30_000);
  }
  return () => {
    listeners.delete(l);
    if (listeners.size === 0) clearInterval(timer);
  };
}

const noSubscribe = () => () => {};
/** False while React hydrates server HTML, true after: chain reads another component already finished must not change the first client render. */
export function useHydrated() {
  return useSyncExternalStore(noSubscribe, () => true, () => false);
}

/** Current unix time in seconds (0 until the browser has mounted). */
export function useNow() {
  return useSyncExternalStore(subscribeNow, () => nowCache, () => 0);
}

/** Chain time: the latest block's timestamp, which is what vesting and locks are measured against.
 *  Falls back to the wall clock until the first block arrives. */
export function useChainNow() {
  const wall = useNow();
  const { data } = useBlock({ watch: true });
  return data ? Number(data.timestamp) : wall;
}

/**
 * wagmi's writeContractAsync, sent with our own gas estimate plus headroom (25% + 25,000).
 * A transaction executes in a later block than the one it was estimated against. Holder-reward streaming settles
 * per elapsed second, so a token transfer can cost a little more then than in the estimate; with no headroom a buy
 * could run out of gas (found by the transaction-lifecycle E2E test). Unused gas is not charged.
 */
export function useWrite() {
  const { writeContractAsync } = useWriteContract();
  const client = usePublicClient();
  const { address, connector } = useAccount();
  const write = useCallback(
    async (params: Parameters<typeof writeContractAsync>[0]) => {
      let gas = params.gas;
      if (gas === undefined && client && address) {
        const estimate = await client.estimateContractGas({ ...params, account: address } as never);
        gas = estimate + estimate / 4n + 25_000n;
      }
      const send = () => writeContractAsync({ ...params, gas } as never);
      try {
        return await send();
      } catch (e) {
        // MetaMask 13 refuses (4100) every send on a network added after the site connected, although it lists the
        // network as permitted; granting account access again fixes it. 4100 means nothing was sent: one retry is safe.
        if (!connector || !(e instanceof BaseError && e.walk((x) => x instanceof UnauthorizedProviderError))) throw e;
        const provider = (await connector.getProvider()) as { request(a: { method: string; params: unknown[] }): Promise<unknown> };
        try {
          await provider.request({ method: "wallet_requestPermissions", params: [{ eth_accounts: {} }] });
        } catch (p) {
          if ((p as { code?: number }).code === 4001) throw new UserRejectedRequestError(p as Error);
          throw e;
        }
        return send();
      }
    },
    [writeContractAsync, client, address, connector],
  );
  return write as typeof writeContractAsync;
}

/** The liquidity column for a launch: the locked share for Direct, the curve's progress until a bonding launch graduates. */
export function liquidityText(r: LaunchRow): string {
  if (!r.launch.bonding) return `${(r.launch.liquidityBps / 100).toLocaleString("en-US", { maximumFractionDigits: 2 })}% locked`;
  if (!r.sale) return "…";
  if (r.sale.state === GRADUATED) return "100% locked";
  if (r.sale.state !== TRADING) return "Graduating";
  return `${(saleProgress(r.sale) * 100).toFixed(1)}% to graduation`;
}

/** The launch's mode as people read it: Direct, on the curve, or graduated into its pool. */
export function launchMode(r: LaunchRow): "Direct" | "Bonding" | "Graduating" | "Graduated" {
  if (!r.launch.bonding) return "Direct";
  if (r.sale?.state === GRADUATED) return "Graduated";
  if (r.sale && r.sale.state !== TRADING) return "Graduating";
  return "Bonding";
}

/** On the bonding curve right now (pool fee not charged yet). */
export const onCurve = (r: LaunchRow) => r.launch.bonding && r.sale?.state !== GRADUATED;
