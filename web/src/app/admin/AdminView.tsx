"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { getAddress, isAddressEqual, type Address, type Hex } from "viem";
import { useAccount, useReadContracts } from "wagmi";
import { Addr, Notice, NotDeployed, PageHead, Skeleton, TxButton } from "@/components/ui";
import { ConnectButton } from "@/components/Wallet";
import { protocolLPLockerAbi } from "@/lib/abi";
import { chain, V4 } from "@/lib/chain";
import { positionManagerAbi, stateViewAbi } from "@/lib/external";
import { strictReads, useAllLaunches, useProtocol, useWrite, type LaunchRow } from "@/lib/hooks";
import { collectibleFees, positionSalt, positionTicks } from "@/lib/lp";
import { fmt } from "@/lib/mopsy";

/** Positions per collection transaction: each is a zero-liquidity decrease plus a take, roughly 120k gas. */
const MAX_BATCH = 25;

type Fees = { token: bigint; quote: bigint };

/** Every launch's collectible LP fees, read live: the PoolManager's own formula (lib/lp.ts), exact at the block read. */
function useLpFees(rows: LaunchRow[]) {
  const infos = useReadContracts({
    contracts: rows.map((r) => ({ address: V4.positionManager, abi: positionManagerAbi, functionName: "getPoolAndPositionInfo", args: [r.launch.positionId] }) as const),
    query: { enabled: rows.length > 0, select: strictReads, staleTime: Infinity },
  });
  const pos = (infos.data ?? []).map((x) => x.result as readonly [{ currency0: Address }, bigint] | undefined);
  const ticks = pos.map((p) => (p ? positionTicks(p[1]) : undefined));
  const ready = rows.length > 0 && ticks.length === rows.length && ticks.every(Boolean);
  const growth = useReadContracts({
    contracts: ready
      ? rows.flatMap((r, i) => {
          const t = ticks[i]!;
          return [
            { address: V4.stateView, abi: stateViewAbi, functionName: "getPositionInfo", args: [r.launch.poolId, V4.positionManager, t.tickLower, t.tickUpper, positionSalt(r.launch.positionId)] },
            { address: V4.stateView, abi: stateViewAbi, functionName: "getFeeGrowthInside", args: [r.launch.poolId, t.tickLower, t.tickUpper] },
          ] as const;
        })
      : [],
    query: { enabled: ready, select: strictReads, refetchInterval: 15_000 },
  });
  const fees = new Map<number, Fees>();
  const g = growth.data?.map((x) => x.result);
  if (g && ready) {
    rows.forEach((r, i) => {
      const p = g[2 * i] as readonly [bigint, bigint, bigint];
      const now = g[2 * i + 1] as readonly [bigint, bigint];
      const f0 = collectibleFees(now[0], p[1], p[0]);
      const f1 = collectibleFees(now[1], p[2], p[0]);
      const tokenIs0 = getAddress(pos[i]![0].currency0) === getAddress(r.launch.token);
      fees.set(r.id, { token: tokenIs0 ? f0 : f1, quote: tokenIs0 ? f1 : f0 });
    });
  }
  return { fees, isLoading: infos.isLoading || growth.isLoading, error: infos.error ?? growth.error, refetch: growth.refetch };
}

export default function AdminView() {
  const { address } = useAccount();
  const { locker } = useProtocol();
  const write = useWrite();
  const launches = useAllLaunches();
  const { deployed, isLoading, error } = launches;
  // Only launches with a locked position: a bonding launch has none until it graduates. Only HYPE pairs: this page
  // drives the V2 LP locker (MOPSY pairs have their own, collected by the keeper).
  const rows = launches.rows.filter((r) => r.market === "v2" && r.launch.positionId > 0n);
  const roles = useReadContracts({
    contracts: locker
      ? ([
          { address: locker, abi: protocolLPLockerAbi, functionName: "collector" },
          { address: locker, abi: protocolLPLockerAbi, functionName: "feeRecipient" },
          { address: locker, abi: protocolLPLockerAbi, functionName: "owner" },
        ] as const)
      : [],
    query: { enabled: !!locker, select: strictReads, refetchInterval: 30_000 },
  });
  const [collector, recipient, owner] = (roles.data?.map((r) => r.result) ?? []) as (Address | undefined)[];
  const isCollector = !!address && !!collector && isAddressEqual(address, collector);
  const lp = useLpFees(isCollector ? rows : []);
  const [picked, setPicked] = useState<Set<number>>(new Set());

  const withFees = useMemo(() => rows.filter((r) => {
    const f = lp.fees.get(r.id);
    return f && (f.token > 0n || f.quote > 0n);
  }), [rows, lp.fees]);
  const chosen = rows.filter((r) => picked.has(r.id));
  const total = chosen.reduce((s, r) => s + (lp.fees.get(r.id)?.quote ?? 0n), 0n);
  const toggle = (id: number) =>
    setPicked((p) => {
      const n = new Set(p);
      if (n.has(id)) n.delete(id);
      else if (n.size < MAX_BATCH) n.add(id);
      return n;
    });

  const head = (
    <PageHead
      kicker="Protocol"
      title="LP fee collection."
      dek="The 1% pool fee earned by every MOPSY launch position belongs to the protocol. Only the admin wallet can collect it, and every collection pays the recipient wallet, never the wallet that sends it."
    />
  );

  let body: React.ReactNode;
  if (!deployed) body = <NotDeployed />;
  else if (roles.error || error)
    body = (
      <Notice title="The chain could not be read." tone="error">
        Retrying automatically.
      </Notice>
    );
  else if (!collector) body = <Skeleton rows={2} />;
  else if (!address)
    body = (
      <Notice title="Connect the admin wallet.">
        <div className="mt-5">
          <ConnectButton />
        </div>
      </Notice>
    );
  else if (!isCollector)
    body = (
      <Notice title="This page is for the MOPSY admin wallet.">
        The connected wallet can&apos;t collect: the locker accepts collections from <Addr a={collector} /> only, and that is checked on chain, not by
        this page. <Link className="link text-text" href="/explore">Back to the launches</Link>.
      </Notice>
    );
  else if (isLoading || lp.isLoading) body = <Skeleton rows={4} />;
  else
    body = (
      <div className="space-y-8">
        <section className="glass rounded-3xl p-6 md:p-8">
          <div className="flex flex-wrap items-end justify-between gap-4">
            <div>
              <p className="label">Selected · {chosen.length} of at most {MAX_BATCH} per transaction</p>
              <p className="num mt-2 text-[22px]">{fmt(total, 18, 6)} WHYPE</p>
              <p className="mt-1 text-[12.5px] text-text-3">plus each launch&apos;s token-side fees, also paid to the recipient wallet.</p>
            </div>
            <div className="flex flex-wrap gap-3">
              <button type="button" className="btn" onClick={() => setPicked(new Set(withFees.slice(0, MAX_BATCH).map((r) => r.id)))} disabled={withFees.length === 0}>
                Select launches with fees
              </button>
              <TxButton
                primary
                label={`Collect ${chosen.length || ""} to the recipient`.replace("  ", " ")}
                disabled={chosen.length === 0}
                send={() =>
                  write({ chainId: chain.id, address: locker!, abi: protocolLPLockerAbi, functionName: "collectFees", args: [chosen.map((r) => r.launch.positionId)] })
                }
                onDone={() => {
                  setPicked(new Set());
                  lp.refetch();
                }}
              />
            </div>
          </div>
          {lp.error && <p className="mt-4 text-[13px] text-down">Couldn&apos;t read some positions right now. Retrying.</p>}
        </section>

        <div className="overflow-x-auto">
          <table className="w-full min-w-[640px] text-left text-[13.5px]">
            <caption className="sr-only">Launches and their collectible LP fees</caption>
            <thead className="label">
              <tr className="border-b border-line">
                <th scope="col" className="py-3 pr-3">
                  <span className="sr-only">Select</span>
                </th>
                <th scope="col" className="py-3 pr-3">Launch</th>
                <th scope="col" className="py-3 pr-3">Position</th>
                <th scope="col" className="py-3 pr-3 text-right">WHYPE</th>
                <th scope="col" className="py-3 text-right">Token</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => {
                const f = lp.fees.get(r.id);
                const none = !f || (f.token === 0n && f.quote === 0n);
                const full = !picked.has(r.id) && picked.size >= MAX_BATCH;
                return (
                  <tr key={r.id} className="border-b border-line/60">
                    <td className="py-2 pr-3">
                      <input
                        type="checkbox"
                        className="size-5 accent-[var(--color-copper,#c08457)]"
                        aria-label={`Select ${r.symbol ?? "launch"}`}
                        checked={picked.has(r.id)}
                        disabled={full}
                        onChange={() => toggle(r.id)}
                      />
                    </td>
                    <td className="py-2 pr-3">
                      <Link className="link" href={`/token/${r.launch.token}`}>
                        {r.symbol ?? "…"}
                      </Link>
                    </td>
                    <td className="num py-2 pr-3 text-text-2">#{r.launch.positionId.toString()}</td>
                    <td className={`num py-2 pr-3 text-right ${none ? "text-text-3" : ""}`}>{f ? fmt(f.quote, r.quoteDecimals ?? 18, 6) : "…"}</td>
                    <td className={`num py-2 text-right ${none ? "text-text-3" : ""}`}>{f ? fmt(f.token, 18, 2) : "…"}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
    );

  return (
    <>
      {head}
      {body}
      {locker && (
        <dl className="mt-12 grid gap-4 border-t border-line pt-8 text-[13px] sm:grid-cols-2">
          {(
            [
              ["Locker", locker],
              ["Admin wallet (collects)", collector],
              ["Recipient wallet (receives)", recipient],
              ["Owner (rotates both)", owner],
            ] as [string, Address | Hex | undefined][]
          ).map(([k, v]) => (
            <div key={k}>
              <dt className="text-text-3">{k}</dt>
              <dd className="mt-1">{v ? <Addr a={v} full /> : "…"}</dd>
            </div>
          ))}
        </dl>
      )}
    </>
  );
}
