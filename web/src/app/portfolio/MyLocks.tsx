"use client";

import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import type { Address, Hash } from "viem";
import { usePublicClient, useReadContracts } from "wagmi";
import { Notice, TxButton } from "@/components/ui";
import { tokenLockAbi, vestingVaultAbi } from "@/lib/abi";
import { TOKEN_LOCKER, WHYPE, chain, explorer } from "@/lib/chain";
import { logsIn } from "@/lib/history";
import { strictReads, useWrite, type LaunchRow } from "@/lib/hooks";
import { lockerVested, useLockerHistory, useLockerLocks, useTokenMeta } from "@/lib/locker";
import { fmt, short } from "@/lib/mopsy";

type Schedule = {
  token: Address;
  beneficiary: Address;
  total: bigint;
  released: bigint;
  start: bigint;
  cliff: bigint;
  end: bigint;
};
type Event = {
  kind: "locked" | "released";
  amount: bigint;
  hash: Hash;
  at: number;
};
export type Lock = { id: bigint; s: Schedule; history: Event[] };

/**
 * The vault schedules paying `address`, found from the vault's own ScheduleCreated logs (beneficiary is indexed),
 * with their live state and every lock/release transaction.
 */
export function useMyLocks(
  vault: Address | undefined,
  address: Address | undefined,
) {
  const client = usePublicClient();
  const logs = useQuery({
    queryKey: ["my-locks", vault, address],
    enabled: !!client && !!vault && !!address,
    refetchInterval: 30_000,
    queryFn: async () => {
      // From block 0: the beneficiary filter makes the scan cheap (about 1 s on Elysium mainnet), while finding the
      // vault's first block by timestamp took about 30 s of block reads.
      const from = 0n;
      const head = await client!.getBlock();
      const [created, released] = await Promise.all([
        logsIn(
          (f, t) =>
            client!.getContractEvents({
              address: vault!,
              abi: vestingVaultAbi,
              eventName: "ScheduleCreated",
              args: { beneficiary: address },
              fromBlock: f,
              toBlock: t,
            }),
          from,
          head.number,
        ),
        logsIn(
          (f, t) =>
            client!.getContractEvents({
              address: vault!,
              abi: vestingVaultAbi,
              eventName: "Released",
              args: { beneficiary: address },
              fromBlock: f,
              toBlock: t,
            }),
          from,
          head.number,
        ),
      ]);
      const times = new Map<bigint, number>();
      await Promise.all(
        [...new Set([...created, ...released].map((l) => l.blockNumber!))].map(
          async (n) =>
            times.set(
              n,
              Number((await client!.getBlock({ blockNumber: n })).timestamp),
            ),
        ),
      );
      const ev = (
        kind: Event["kind"],
        l: (typeof created)[number] | (typeof released)[number],
        amount: bigint,
      ): Event => ({
        kind,
        amount,
        hash: l.transactionHash!,
        at: times.get(l.blockNumber!) ?? 0,
      });
      // logsIn widens the event type; the queries above fix which event each list holds.
      const rel = released.map((r) => ({
        log: r,
        ...(r.args as { id: bigint; amount: bigint }),
      }));
      return created.map((c) => {
        const { id, total } = c.args as { id: bigint; total: bigint };
        return {
          id,
          history: [
            ev("locked", c, total),
            ...rel
              .filter((r) => r.id === id)
              .map((r) => ev("released", r.log, r.amount)),
          ],
        };
      });
    },
  });
  const ids = logs.data ?? [];
  const live = useReadContracts({
    contracts: ids.map(
      ({ id }) =>
        ({
          address: vault!,
          abi: vestingVaultAbi,
          functionName: "getSchedule",
          args: [id],
        }) as const,
    ),
    query: { enabled: !!vault && ids.length > 0, select: strictReads },
  });
  const locks: Lock[] = ids
    .map(({ id, history }, i) => ({
      id,
      history,
      s: live.data?.[i]?.result as Schedule | undefined,
    }))
    .filter((x): x is Lock => !!x.s)
    .sort((a, b) => Number(a.s.end - b.s.end));
  return {
    locks,
    isLoading: logs.isLoading || (ids.length > 0 && live.isLoading),
    error: logs.error ?? live.error,
    // refetch() runs even a disabled query: with no vault it would scan the whole chain's logs.
    refetch: () => {
      if (logs.isEnabled) logs.refetch();
      if (live.isEnabled) live.refetch();
    },
  };
}

/** Releasable now from the launch vault: nothing before the cliff, all at the end, linear between (VestingVault.vested). */
function releasable(s: Schedule, now: number) {
  const vested =
    now < Number(s.cliff)
      ? 0n
      : now >= Number(s.end)
        ? s.total
        : (s.total * BigInt(now - Number(s.cliff))) / (s.end - s.cliff);
  return vested - s.released;
}

const utc = (t: number | bigint) =>
  new Date(Number(t) * 1000).toLocaleString("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "UTC",
  }) + " UTC";

function countdown(secs: number) {
  const d = Math.floor(secs / 86400);
  const h = Math.floor((secs % 86400) / 3600);
  const m = Math.floor((secs % 3600) / 60);
  return d > 0 ? `${d}d ${h}h ${m}m` : h > 0 ? `${h}h ${m}m` : `${Math.max(1, m)}m`;
}

/** One lock, from either source, in the terms the card shows. */
type Item = {
  key: string;
  source: "launch" | "locker";
  token: Address;
  name?: string;
  sym: string;
  decimals: number;
  mopsy: boolean;
  beneficiary: Address;
  contract: Address;
  /** Vesting runs linearly from `from` to `end`; nothing before `cliff`. A plain lock has cliff == end. */
  from: number;
  cliff: number;
  end: number;
  total: bigint;
  released: bigint;
  free: bigint;
  history: Event[];
  release: { label: string; send: () => Promise<Hash> };
  rewards?: { amount: bigint; symbol: string; send: () => Promise<Hash> };
};

export function MyLocks({
  vault,
  address,
  rows,
  now,
  data,
  vault3,
  data3,
}: {
  vault?: Address;
  address: Address;
  rows: LaunchRow[];
  now: number;
  data: ReturnType<typeof useMyLocks>;
  /** The V3 (MOPSY pairs) launch vault and its locks, when V3 is configured. */
  vault3?: Address;
  data3?: ReturnType<typeof useMyLocks>;
}) {
  const writeContractAsync = useWrite();
  const locker = useLockerLocks({ beneficiary: address });
  const history = useLockerHistory(
    address,
    locker.locks.map((l) => l.lock),
  );
  const meta = useTokenMeta(locker.locks.map((l) => l.token));
  const rowOf = (t: Address) => rows.find((r) => r.launch.token.toLowerCase() === t.toLowerCase());

  const vaults = [
    { vault, data, prefix: "v" },
    ...(data3 ? [{ vault: vault3, data: data3, prefix: "v3-" }] : []),
  ];
  const items: Item[] = [
    ...vaults.flatMap(({ vault, data, prefix }) => data.locks.map(({ id, s, history: h }): Item => {
      const r = rowOf(s.token);
      return {
        key: `${prefix}${id}`,
        source: "launch",
        token: s.token,
        name: r?.name,
        sym: r?.symbol ?? "",
        decimals: 18,
        mopsy: !!r,
        beneficiary: s.beneficiary,
        contract: vault!,
        from: Number(s.cliff),
        cliff: Number(s.cliff),
        end: Number(s.end),
        total: s.total,
        released: s.released,
        free: releasable(s, now),
        history: h,
        release: {
          label: s.cliff === s.end ? "Unlock tokens" : "Release vested",
          send: () => writeContractAsync({ chainId: chain.id, address: vault!, abi: vestingVaultAbi, functionName: "release", args: [id] }),
        },
      };
    })),
    ...locker.locks.map((l): Item => {
      const r = rowOf(l.token);
      const m = meta.meta(l.token);
      const rewards = l.rewards.owed + l.rewards.held;
      // A MOPSY pair's holder rewards are paid in MOPSY (its quote); every other launch's in WHYPE.
      const rewardToken = r?.market === "v3" ? r.launch.quote : WHYPE;
      return {
        key: `l${l.id}`,
        source: "locker",
        token: l.token,
        name: r?.name ?? m.name,
        sym: r?.symbol ?? m.symbol ?? "",
        decimals: m.decimals ?? 18,
        mopsy: !!r,
        beneficiary: l.beneficiary,
        contract: l.lock,
        from: l.start,
        cliff: l.cliff,
        end: l.end,
        total: l.total,
        released: l.claimed,
        free: lockerVested(l, now) - l.claimed,
        history: history.data?.get(l.lock.toLowerCase()) ?? [],
        release: {
          label: l.cliff === l.end ? "Unlock tokens" : "Claim vested",
          send: () => writeContractAsync({ chainId: chain.id, address: l.lock, abi: tokenLockAbi, functionName: "claim" }),
        },
        rewards:
          rewards > 0n
            ? {
                amount: rewards,
                symbol: r?.market === "v3" ? "MOPSY" : "WHYPE",
                // Owed rewards are claimed and forwarded in one call; WHYPE already pushed here only needs forwarding.
                send: () =>
                  l.rewards.owed > 0n
                    ? writeContractAsync({ chainId: chain.id, address: l.lock, abi: tokenLockAbi, functionName: "claimRewards" })
                    : writeContractAsync({ chainId: chain.id, address: l.lock, abi: tokenLockAbi, functionName: "sweep", args: [rewardToken] }),
              }
            : undefined,
      };
    }),
  ].sort((a, b) => a.end - b.end);

  const isLoading = data.isLoading || !!data3?.isLoading || locker.isLoading;
  const error = data.error ?? data3?.error ?? locker.error;
  const refetch = () => {
    data.refetch();
    data3?.refetch();
    locker.refetch();
    if (history.isEnabled) void history.refetch(); // disabled with no Locker or no locks: refetch() would scan every chain log
  };

  return (
    <section aria-labelledby="h-vest" className="mt-14">
      <div className="mb-4 flex flex-wrap items-baseline justify-between gap-3">
        <h2 id="h-vest" className="label">
          My locks · {isLoading ? "…" : items.length}
        </h2>
        <Link href="/locker" className="link text-[13px] text-text-2">
          Lock tokens
        </Link>
      </div>
      {error ? (
        <Notice title="Your locks could not be read." tone="error">
          {error.message.split("\n")[0]}. Retrying automatically.
        </Notice>
      ) : isLoading ? (
        <p className="text-text-3">Reading the vault and the locker…</p>
      ) : items.length === 0 ? (
        <p className="text-text-3">
          Nothing is locked or vesting to this wallet.
          {!TOKEN_LOCKER && " Locks made with the Locker will show here once it is deployed."}
        </p>
      ) : (
        <ul className="grid gap-3">
          {items.map((it) => (
            <LockCard key={it.key} it={it} now={now} onDone={refetch} />
          ))}
        </ul>
      )}
    </section>
  );
}

function LockCard({ it, now, onDone }: { it: Item; now: number; onDone: () => void }) {
  const plain = it.cliff === it.end;
  const done = it.total > 0n && it.released >= it.total;
  const waiting = now < it.cliff;
  const status = done ? "Released" : it.free > 0n ? "Unlockable" : "Locked";
  const progress = done ? 1 : now < it.cliff ? 0 : Math.min(1, (now - it.from) / (it.end - it.from || 1));
  const amt = (v: bigint) => `${fmt(v, it.decimals, 2)} ${it.sym}`.trim();
  return (
    <li className="glass grid gap-5 rounded-[22px] p-5 sm:p-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          {it.mopsy ? (
            <Link href={`/token/${it.token}`} className="group">
              <span className="display block truncate text-[26px] leading-none group-hover:italic">{it.name}</span>
            </Link>
          ) : (
            <a className="group" href={explorer("token", it.token)} target="_blank" rel="noopener noreferrer">
              <span className="display block truncate text-[26px] leading-none group-hover:italic">{it.name ?? short(it.token)}</span>
            </a>
          )}
          <p className="num mt-2 text-[15px]">
            {fmt(it.total, it.decimals, 2)} <span className="text-text-3">{it.sym}</span>
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <span className="num rounded-full border border-white/10 px-3 py-1 text-[12px] text-text-3">
            {it.source === "launch" ? "At launch" : "Locker"}
          </span>
          <span
            className={`num rounded-full border px-3 py-1 text-[12px] ${
              status === "Unlockable" ? "border-copper/50 text-copper-hi" : status === "Released" ? "border-white/10 text-text-3" : "border-white/15 text-text-2"
            }`}
          >
            {status}
          </span>
        </div>
      </div>

      <dl className="grid gap-x-6 gap-y-3 text-[13px] sm:grid-cols-4">
        <div>
          <dt className="text-text-3">{plain ? "Unlocks" : "Vests"}</dt>
          <dd className="num mt-0.5">{plain ? utc(it.end) : `${utc(it.from)} → ${utc(it.end)}`}</dd>
        </div>
        <div>
          <dt className="text-text-3">{done ? "Released" : waiting ? "Time left" : it.free > 0n ? "Ready to unlock" : "Next"}</dt>
          <dd className="num mt-0.5">{done ? amt(it.released) : waiting ? countdown(it.cliff - now) : amt(it.free)}</dd>
        </div>
        <div>
          <dt className="text-text-3">Beneficiary</dt>
          <dd className="mt-0.5">
            <a className="link num" href={explorer("address", it.beneficiary)} target="_blank" rel="noopener noreferrer">
              {short(it.beneficiary)}
            </a>
          </dd>
        </div>
        <div>
          <dt className="text-text-3">{it.source === "launch" ? "Vault" : "Lock contract"}</dt>
          <dd className="mt-0.5">
            <a className="link num" href={explorer("address", it.contract)} target="_blank" rel="noopener noreferrer">
              {short(it.contract)}
            </a>
          </dd>
        </div>
      </dl>

      {!plain && (
        <div>
          <div
            className="h-1 overflow-hidden rounded-full bg-white/[0.07]"
            role="progressbar"
            aria-valuenow={Math.round(progress * 100)}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-label="Vested"
          >
            <div className="h-full bg-copper" style={{ width: `${progress * 100}%` }} />
          </div>
          <p className="num mt-2 text-[12.5px] text-text-3">
            {Math.round(progress * 100)}% vested · {amt(it.released)} released
            {!waiting && it.cliff > it.from && ` · cliff ${utc(it.cliff)}`}
            {waiting && it.cliff > it.from && ` · nothing before ${utc(it.cliff)}`}
          </p>
        </div>
      )}

      {it.rewards && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-line bg-white/[0.02] px-4 py-3">
          <p className="text-[13px] text-text-2">
            Holder rewards earned while locked:{" "}
            <span className="num text-copper-hi">{fmt(it.rewards.amount, 18, 6)} {it.rewards.symbol}</span>
          </p>
          <TxButton label="Collect rewards" send={it.rewards.send} onDone={onDone} />
        </div>
      )}

      <div className="grid gap-4 sm:grid-cols-[1fr_auto] sm:items-end">
        <ol className="grid gap-1.5 text-[12.5px] text-text-2" aria-label="Transactions">
          {it.history.map((e) => (
            <li key={e.hash + e.kind} className="num flex flex-wrap gap-x-2">
              <span className="text-text">{e.kind === "locked" ? "Locked" : "Released"}</span>
              <span>{amt(e.amount)}</span>
              <span className="text-text-3">· {utc(e.at)} ·</span>
              <a className="link" href={explorer("tx", e.hash)} target="_blank" rel="noopener noreferrer">
                {short(e.hash)}
              </a>
            </li>
          ))}
        </ol>
        <TxButton primary={it.free > 0n} label={it.release.label} disabled={it.free === 0n} send={it.release.send} onDone={onDone} />
      </div>
    </li>
  );
}
