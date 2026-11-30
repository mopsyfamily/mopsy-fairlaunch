"use client";

import { useSyncExternalStore } from "react";
import { useBlock, useReadContract, useReadContracts } from "wagmi";
import type { Address } from "viem";
import { fairLaunchFactoryAbi } from "./abi";
import { erc20Abi, stateViewAbi } from "./external";
import { FACTORY, QUOTE_CANDIDATES, V4 } from "./chain";
import { priceFromSqrt, type Launch } from "./mopsy";

const factory = FACTORY ? ({ address: FACTORY, abi: fairLaunchFactoryAbi } as const) : undefined;

/** Factory wiring: hook, locker and vault are created by (or bound to) the factory and never change. */
export function useProtocol() {
  const q = useReadContracts({
    contracts: factory
      ? [
          { ...factory, functionName: "hook" },
          { ...factory, functionName: "locker" },
          { ...factory, functionName: "vault" },
          { ...factory, functionName: "launchCount" },
        ]
      : [],
    // New launches from anyone appear without a reload.
    query: { enabled: !!factory, refetchInterval: 12_000 },
  });
  const [hook, locker, vault, count] = q.data?.map((r) => r.result) ?? [];
  return {
    deployed: !!factory,
    hook: hook as Address | undefined,
    locker: locker as Address | undefined,
    vault: vault as Address | undefined,
    count: count as bigint | undefined,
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
  /** quote per token, from the pool's current sqrtPrice */
  price?: number;
  fdv?: number;
};

/** Launches by id, enriched with token and quote metadata and the live pool price. */
export function useLaunchRows(ids: number[]) {
  const launches = useReadContracts({
    contracts: factory ? ids.map((i) => ({ ...factory, functionName: "getLaunch", args: [BigInt(i)] }) as const) : [],
    query: { enabled: !!factory && ids.length > 0 },
  });
  const ls = (launches.data?.map((r) => r.result).filter(Boolean) ?? []) as Launch[];

  const meta = useReadContracts({
    contracts: ls.flatMap((l) => [
      { address: l.token, abi: erc20Abi, functionName: "name" },
      { address: l.token, abi: erc20Abi, functionName: "symbol" },
      { address: l.token, abi: erc20Abi, functionName: "totalSupply" },
      { address: l.quote, abi: erc20Abi, functionName: "symbol" },
      { address: l.quote, abi: erc20Abi, functionName: "decimals" },
      { address: V4.stateView, abi: stateViewAbi, functionName: "getSlot0", args: [l.poolId] },
    ]),
    query: { enabled: ls.length > 0 },
  });

  const rows: LaunchRow[] = ls.map((launch, i) => {
    const m = meta.data?.slice(i * 6, i * 6 + 6).map((r) => r.result);
    const supply = m?.[2] as bigint | undefined;
    const quoteDecimals = m?.[4] as number | undefined;
    const slot0 = m?.[5] as readonly [bigint, number, number, number] | undefined;
    const tokenIs0 = launch.token.toLowerCase() < launch.quote.toLowerCase();
    const price = slot0 && quoteDecimals !== undefined ? priceFromSqrt(slot0[0], tokenIs0, quoteDecimals) : undefined;
    return {
      id: ids[i],
      launch,
      name: m?.[0] as string | undefined,
      symbol: m?.[1] as string | undefined,
      supply,
      quoteSymbol: m?.[3] as string | undefined,
      quoteDecimals,
      price,
      fdv: price !== undefined && supply !== undefined ? price * (Number(supply) / 1e18) : undefined,
    };
  });

  return {
    rows,
    isLoading: launches.isLoading || meta.isLoading,
    error: launches.error ?? meta.error,
    refetch: () => {
      launches.refetch();
      meta.refetch();
    },
  };
}

/** Every launch, newest first. shortcut: reads all ids in one multicall; add paging past a few hundred launches. */
export function useAllLaunches() {
  const p = useProtocol();
  const n = Number(p.count ?? 0n);
  const ids = Array.from({ length: n }, (_, i) => n - 1 - i);
  const r = useLaunchRows(ids);
  return { ...r, deployed: p.deployed, isLoading: p.isLoading || r.isLoading, error: p.error ?? r.error };
}

/** Quote assets the factory currently accepts, with on-chain symbol and decimals. */
export function useQuoteAssets() {
  const q = useReadContracts({
    contracts: QUOTE_CANDIDATES.flatMap((a) => [
      ...(factory ? [{ ...factory, functionName: "isQuoteAsset", args: [a] } as const] : []),
      { address: a, abi: erc20Abi, functionName: "symbol" } as const,
      { address: a, abi: erc20Abi, functionName: "decimals" } as const,
    ]),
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
