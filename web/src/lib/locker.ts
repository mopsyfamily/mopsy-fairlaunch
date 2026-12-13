"use client";

import { useQuery } from "@tanstack/react-query";
import { erc20Abi, type Address, type Hash } from "viem";
import { usePublicClient, useReadContract, useReadContracts } from "wagmi";
import { launchTokenAbi, tokenLockAbi, tokenLockerAbi } from "./abi";
import { FACTORY_V3, MOPSY, TOKEN_LOCKER, WHYPE } from "./chain";
import { logsIn } from "./history";
import { strictReads } from "./hooks";

/** TokenLocker.MAX_LOCK and the factory's MIN_LOCK, in seconds. */
export const MAX_LOCK = 1460 * 86_400;

export type LockerLock = {
  id: bigint;
  lock: Address;
  token: Address;
  creator: Address;
  beneficiary: Address;
  start: number;
  cliff: number;
  end: number;
  total: bigint;
  claimed: bigint;
};

/** TokenLock.vestedAmount: nothing before the cliff, linear from start to end, everything at the end. */
export function lockerVested(l: Pick<LockerLock, "start" | "cliff" | "end" | "total">, now: number) {
  if (now < l.cliff) return 0n;
  if (now >= l.end) return l.total;
  return (l.total * BigInt(now - l.start)) / BigInt(l.end - l.start);
}

export type TokenMeta = { name?: string; symbol?: string; decimals?: number };

/** name, symbol and decimals of any ERC-20s; a token that doesn't answer one of them just lacks it. */
export function useTokenMeta(tokens: Address[]) {
  const list = [...new Set(tokens.map((t) => t.toLowerCase() as Address))];
  const q = useReadContracts({
    allowFailure: true,
    contracts: list.flatMap((address) => [
      { address, abi: erc20Abi, functionName: "name" } as const,
      { address, abi: erc20Abi, functionName: "symbol" } as const,
      { address, abi: erc20Abi, functionName: "decimals" } as const,
    ]),
    query: { enabled: list.length > 0, meta: { immutable: true }, staleTime: Infinity },
  });
  const meta = new Map<string, TokenMeta>();
  list.forEach((t, i) => {
    const r = q.data?.slice(i * 3, i * 3 + 3);
    meta.set(t, {
      name: r?.[0]?.result as string | undefined,
      symbol: r?.[1]?.result as string | undefined,
      decimals: r?.[2]?.result as number | undefined,
    });
  });
  return { meta: (t: Address) => meta.get(t.toLowerCase()) ?? {}, isLoading: q.isLoading };
}

/**
 * Locker locks paying `beneficiary`, or holding `token`, with their live terms. For each lock also the WHYPE holder
 * rewards it can forward: what its MOPSY launch token owes it (claimable) plus WHYPE already pushed to it (payout).
 */
export function useLockerLocks(by: { beneficiary?: Address; token?: Address }) {
  const fn = by.beneficiary ? "locksOfBeneficiary" : "locksOfToken";
  const arg = by.beneficiary ?? by.token;
  const ids = useReadContract({
    address: TOKEN_LOCKER,
    abi: tokenLockerAbi,
    functionName: fn,
    args: arg ? [arg] : undefined,
    query: { enabled: !!TOKEN_LOCKER && !!arg, refetchInterval: 30_000 },
  });
  const idList = (ids.data as readonly bigint[] | undefined) ?? [];
  const infos = useReadContracts({
    contracts: idList.map((id) => ({ address: TOKEN_LOCKER!, abi: tokenLockerAbi, functionName: "getLock", args: [id] }) as const),
    query: { enabled: idList.length > 0, select: strictReads },
  });
  const locks: LockerLock[] = idList.flatMap((id, i) => {
    const r = infos.data?.[i]?.result as
      | { lock: Address; token: Address; creator: Address; beneficiary: Address; start: number; cliff: number; end: number; total: bigint; claimed: bigint }
      | undefined;
    return r ? [{ id, ...r, start: Number(r.start), cliff: Number(r.cliff), end: Number(r.end) }] : [];
  });
  const rewards = useReadContracts({
    allowFailure: true,
    contracts: locks.flatMap((l) => [
      { address: l.token, abi: launchTokenAbi, functionName: "rewardToken" } as const,
      { address: l.token, abi: launchTokenAbi, functionName: "claimable", args: [l.lock] } as const,
      { address: WHYPE, abi: erc20Abi, functionName: "balanceOf", args: [l.lock] } as const,
      // MOPSY pairs (V3) pay holder rewards in MOPSY.
      ...(FACTORY_V3 ? [{ address: MOPSY, abi: erc20Abi, functionName: "balanceOf", args: [l.lock] } as const] : []),
    ]),
    query: { enabled: locks.length > 0 },
  });
  const rewardsOf = (i: number) => {
    const k = FACTORY_V3 ? 4 : 3;
    const r = rewards.data?.slice(i * k, i * k + k);
    const rewardToken = r?.[0]?.result as Address | undefined;
    const inMopsy = !!FACTORY_V3 && !!rewardToken && rewardToken.toLowerCase() === MOPSY.toLowerCase();
    const pays = inMopsy || (!!rewardToken && rewardToken.toLowerCase() === WHYPE.toLowerCase());
    return {
      owed: pays ? ((r?.[1]?.result as bigint | undefined) ?? 0n) : 0n,
      held: ((inMopsy ? r?.[3]?.result : r?.[2]?.result) as bigint | undefined) ?? 0n,
    };
  };
  return {
    locks: locks.map((l, i) => ({ ...l, rewards: rewardsOf(i) })),
    isLoading: ids.isLoading || (idList.length > 0 && infos.isLoading),
    error: ids.error ?? infos.error,
    // refetch() runs even a disabled query: with no Locker configured it would call an empty address.
    refetch: () => {
      if (ids.isEnabled) ids.refetch();
      if (infos.isEnabled) infos.refetch();
      if (rewards.isEnabled) rewards.refetch();
    },
  };
}

export type LockerEvent = { kind: "locked" | "released"; amount: bigint; hash: Hash; at: number };

/** Each lock's transactions: its LockCreated (by the indexed beneficiary) and every Claimed from the lock itself. */
export function useLockerHistory(beneficiary: Address | undefined, locks: Address[]) {
  const client = usePublicClient();
  return useQuery({
    queryKey: ["locker-history", beneficiary, locks.join()],
    enabled: !!client && !!TOKEN_LOCKER && !!beneficiary && locks.length > 0,
    refetchInterval: 30_000,
    queryFn: async () => {
      const head = await client!.getBlockNumber();
      const [created, claimed] = await Promise.all([
        logsIn(
          (f, t) =>
            client!.getContractEvents({ address: TOKEN_LOCKER!, abi: tokenLockerAbi, eventName: "LockCreated", args: { beneficiary }, fromBlock: f, toBlock: t }),
          0n,
          head,
        ),
        logsIn(
          (f, t) => client!.getContractEvents({ address: locks, abi: tokenLockAbi, eventName: "Claimed", fromBlock: f, toBlock: t }),
          0n,
          head,
        ),
      ]);
      const times = new Map<bigint, number>();
      await Promise.all(
        [...new Set([...created, ...claimed].map((l) => l.blockNumber!))].map(async (n) =>
          times.set(n, Number((await client!.getBlock({ blockNumber: n })).timestamp)),
        ),
      );
      const out = new Map<string, LockerEvent[]>();
      const add = (lock: string, e: LockerEvent) => out.set(lock.toLowerCase(), [...(out.get(lock.toLowerCase()) ?? []), e]);
      for (const c of created) {
        const a = c.args as { lock: Address; amount: bigint };
        add(a.lock, { kind: "locked", amount: a.amount, hash: c.transactionHash!, at: times.get(c.blockNumber!) ?? 0 });
      }
      for (const c of claimed) {
        const a = c.args as { amount: bigint };
        add(c.address, { kind: "released", amount: a.amount, hash: c.transactionHash!, at: times.get(c.blockNumber!) ?? 0 });
      }
      return out;
    },
  });
}

