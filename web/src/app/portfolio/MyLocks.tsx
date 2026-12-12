"use client";

import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import type { Address, Hash } from "viem";
import { usePublicClient, useReadContracts } from "wagmi";
import { Notice, TxButton } from "@/components/ui";
import { vestingVaultAbi } from "@/lib/abi";
import { chain, explorer } from "@/lib/chain";
import { logsIn } from "@/lib/history";
import { strictReads, useWrite, type LaunchRow } from "@/lib/hooks";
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
    refetch: () => {
      logs.refetch();
      live.refetch();
    },
  };
}

/** Releasable now: nothing before the cliff, all at the end, linear between (VestingVault.vested). */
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
  return d > 0
    ? `${d}d ${h}h ${m}m`
    : h > 0
      ? `${h}h ${m}m`
      : `${Math.max(1, m)}m`;
}

export function MyLocks({
  vault,
  rows,
  now,
  data,
}: {
  vault: Address;
  rows: LaunchRow[];
  now: number;
  data: ReturnType<typeof useMyLocks>;
}) {
  const writeContractAsync = useWrite();
  const { locks, isLoading, error, refetch } = data;
  const rowOf = (t: Address) =>
    rows.find((r) => r.launch.token.toLowerCase() === t.toLowerCase());

  return (
    <section aria-labelledby="h-vest" className="mt-14">
      <h2 id="h-vest" className="label mb-4">
        My locks · {isLoading ? "…" : locks.length}
      </h2>
      {error ? (
        <Notice title="Your locks could not be read." tone="error">
          {error.message.split("\n")[0]}. Retrying automatically.
        </Notice>
      ) : isLoading ? (
        <p className="text-text-3">Reading the vesting vault…</p>
      ) : locks.length === 0 ? (
        <p className="text-text-3">
          Nothing is locked or vesting to this wallet.
        </p>
      ) : (
        <ul className="grid gap-3">
          {locks.map(({ id, s, history }) => {
            const r = rowOf(s.token);
            const sym = r?.symbol ?? "";
            const plain = s.cliff === s.end;
            const done = s.released === s.total;
            const free = releasable(s, now);
            const waiting = now < Number(s.cliff);
            const status = done
              ? "Released"
              : free > 0n
                ? "Unlockable"
                : "Locked";
            const progress = done
              ? 1
              : now < Number(s.cliff)
                ? 0
                : Math.min(
                    1,
                    (now - Number(s.cliff)) / (Number(s.end - s.cliff) || 1),
                  );
            return (
              <li
                key={id.toString()}
                className="glass grid gap-5 rounded-[22px] p-5 sm:p-6"
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0">
                    {r ? (
                      <Link href={`/token/${s.token}`} className="group">
                        <span className="display block truncate text-[26px] leading-none group-hover:italic">
                          {r.name}
                        </span>
                      </Link>
                    ) : (
                      <a
                        className="link num text-[15px]"
                        href={explorer("token", s.token)}
                        target="_blank"
                        rel="noopener noreferrer"
                      >
                        {short(s.token)}
                      </a>
                    )}
                    <p className="num mt-2 text-[15px]">
                      {fmt(s.total, 18, 2)}{" "}
                      <span className="text-text-3">{sym}</span>
                    </p>
                  </div>
                  <span
                    className={`num rounded-full border px-3 py-1 text-[12px] ${
                      status === "Unlockable"
                        ? "border-copper/50 text-copper-hi"
                        : status === "Released"
                          ? "border-white/10 text-text-3"
                          : "border-white/15 text-text-2"
                    }`}
                  >
                    {status}
                  </span>
                </div>

                <dl className="grid gap-x-6 gap-y-3 text-[13px] sm:grid-cols-3">
                  <div>
                    <dt className="text-text-3">
                      {plain ? "Unlocks" : "Vests"}
                    </dt>
                    <dd className="num mt-0.5">
                      {plain ? utc(s.end) : `${utc(s.cliff)} → ${utc(s.end)}`}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-text-3">
                      {done
                        ? "Released"
                        : waiting
                          ? "Time left"
                          : free > 0n
                            ? "Ready to unlock"
                            : "Next"}
                    </dt>
                    <dd className="num mt-0.5">
                      {done
                        ? `${fmt(s.released, 18, 2)} ${sym}`
                        : waiting
                          ? countdown(Number(s.cliff) - now)
                          : `${fmt(free, 18, 2)} ${sym}`}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-text-3">Beneficiary</dt>
                    <dd className="mt-0.5">
                      <a
                        className="link num"
                        href={explorer("address", s.beneficiary)}
                        target="_blank"
                        rel="noopener noreferrer"
                      >
                        {short(s.beneficiary)}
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
                      <div
                        className="h-full bg-copper"
                        style={{ width: `${progress * 100}%` }}
                      />
                    </div>
                    <p className="num mt-2 text-[12.5px] text-text-3">
                      {Math.round(progress * 100)}% vested ·{" "}
                      {fmt(s.released, 18, 2)} released
                    </p>
                  </div>
                )}

                <div className="grid gap-4 sm:grid-cols-[1fr_auto] sm:items-end">
                  <ol
                    className="grid gap-1.5 text-[12.5px] text-text-2"
                    aria-label="Transactions"
                  >
                    {history.map((e) => (
                      <li
                        key={e.hash + e.kind}
                        className="num flex flex-wrap gap-x-2"
                      >
                        <span className="text-text">
                          {e.kind === "locked" ? "Locked" : "Released"}
                        </span>
                        <span>
                          {fmt(e.amount, 18, 2)} {sym}
                        </span>
                        <span className="text-text-3">· {utc(e.at)} ·</span>
                        <a
                          className="link"
                          href={explorer("tx", e.hash)}
                          target="_blank"
                          rel="noopener noreferrer"
                        >
                          {short(e.hash)}
                        </a>
                      </li>
                    ))}
                  </ol>
                  <TxButton
                    primary={free > 0n}
                    label={plain ? "Unlock tokens" : "Release vested"}
                    disabled={free === 0n}
                    send={() =>
                      writeContractAsync({
                        chainId: chain.id,
                        address: vault,
                        abi: vestingVaultAbi,
                        functionName: "release",
                        args: [id],
                      })
                    }
                    onDone={refetch}
                  />
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
