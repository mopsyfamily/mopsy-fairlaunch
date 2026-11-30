"use client";

import Link from "next/link";
import type { Address } from "viem";
import { useAccount, useReadContracts, useWriteContract } from "wagmi";
import { NotDeployed, Notice, TxButton } from "@/components/ui";
import { ConnectButton } from "@/components/Wallet";
import { launchTokenAbi, vestingVaultAbi } from "@/lib/abi";
import { useAllLaunches, useNow, useProtocol } from "@/lib/hooks";
import { date, fmt, fmtNum } from "@/lib/soreya";

type Schedule = { token: Address; beneficiary: Address; total: bigint; released: bigint; start: bigint; cliff: bigint; end: bigint };

export default function Holdings() {
  const { address } = useAccount();
  const { vault } = useProtocol();
  const { rows, deployed, isLoading, error } = useAllLaunches();
  const { writeContractAsync } = useWriteContract();
  const now = useNow();

  const pos = useReadContracts({
    contracts: address
      ? rows.flatMap((r) => [
          { address: r.launch.token, abi: launchTokenAbi, functionName: "balanceOf", args: [address] } as const,
          { address: r.launch.token, abi: launchTokenAbi, functionName: "claimable", args: [address] } as const,
        ])
      : [],
    query: { enabled: !!address && rows.length > 0 },
  });
  const count = useReadContracts({
    contracts: vault ? [{ address: vault, abi: vestingVaultAbi, functionName: "scheduleCount" }] : [],
    query: { enabled: !!vault },
  });
  const n = Number((count.data?.[0]?.result as bigint | undefined) ?? 0n);
  // shortcut: scans every vault schedule; index by beneficiary (ScheduleCreated logs) past a few hundred.
  const scheds = useReadContracts({
    contracts: vault ? Array.from({ length: n }, (_, i) => ({ address: vault, abi: vestingVaultAbi, functionName: "getSchedule", args: [BigInt(i)] }) as const) : [],
    query: { enabled: !!vault && !!address && n > 0 },
  });

  if (!deployed) return <NotDeployed />;
  if (!address)
    return (
      <Notice title="Connect a wallet to see your portfolio.">
        <div className="mt-4">
          <ConnectButton />
        </div>
      </Notice>
    );
  if (error)
    return (
      <Notice title="The ledger could not be read." tone="error">
        {error.message.split("\n")[0]}. Reload to try again.
      </Notice>
    );
  if (isLoading || pos.isLoading) return <p className="py-8 text-ink-3">Reading your positions from Elysium…</p>;

  const held = rows
    .map((r, i) => ({ r, bal: pos.data?.[i * 2]?.result as bigint | undefined, rew: pos.data?.[i * 2 + 1]?.result as bigint | undefined }))
    .filter((x) => (x.bal ?? 0n) > 0n || (x.rew ?? 0n) > 0n);
  const mine = (scheds.data ?? [])
    .map((r, id) => ({ id, s: r.result as Schedule | undefined }))
    .filter((x): x is { id: number; s: Schedule } => !!x.s && x.s.beneficiary.toLowerCase() === address.toLowerCase());
  const symbolOf = (t: Address) => rows.find((r) => r.launch.token.toLowerCase() === t.toLowerCase())?.symbol ?? "";

  const refresh = () => {
    pos.refetch();
    scheds.refetch();
  };

  return (
    <div className="space-y-16">
      <section>
        <h2 className="label mb-3 border-t border-rule-strong pt-4">Holdings · {held.length}</h2>
        {held.length === 0 ? (
          <Notice title="No SOREYA tokens in this wallet.">
            Buy into a launch from <Link className="link" href="/explore">Explore</Link>; it appears here once the trade confirms.
          </Notice>
        ) : (
          <ul>
            {held.map(({ r, bal, rew }) => (
              <li key={r.id} className="grid gap-4 border-b border-rule py-5 sm:grid-cols-[1fr_10rem_10rem_auto] sm:items-center">
                <Link href={`/token/${r.launch.token}`} className="group">
                  <span className="display text-[26px] group-hover:italic">{r.name}</span>
                  <span className="num ml-2 text-[13px] text-ink-3">{r.symbol}</span>
                </Link>
                <div className="num text-right">
                  {fmt(bal)}
                  <span className="block text-[12.5px] text-ink-3">
                    ≈ {r.price !== undefined && bal !== undefined ? fmtNum(r.price * (Number(bal) / 1e18), 4) : "…"} {r.quoteSymbol}
                  </span>
                </div>
                <div className="num text-right">
                  {r.launch.rewardBps === 0 ? <span className="text-ink-3">no rewards</span> : <>{fmt(rew, r.quoteDecimals ?? 18, 6)} {r.quoteSymbol}</>}
                  <span className="block text-[12.5px] text-ink-3">to claim</span>
                </div>
                <TxButton
                  label="Claim"
                  disabled={!rew}
                  send={() => writeContractAsync({ address: r.launch.token, abi: launchTokenAbi, functionName: "claimRewards" })}
                  onDone={refresh}
                />
              </li>
            ))}
          </ul>
        )}
      </section>

      <section>
        <h2 className="label mb-3 border-t border-rule-strong pt-4">Vesting to you · {mine.length}</h2>
        {mine.length === 0 ? (
          <p className="text-ink-3">Nothing is locked or vesting to this wallet.</p>
        ) : (
          <ul>
            {mine.map(({ id, s }) => (
              <li key={id} className="grid gap-3 border-b border-rule py-4 sm:grid-cols-[1fr_auto] sm:items-center">
                <p>
                  <span className="num">{fmt(s.total, 18, 2)}</span> {symbolOf(s.token)} ·{" "}
                  {s.cliff === s.end ? `locked until ${date(s.end)}` : `vests ${date(s.cliff)} → ${date(s.end)}`} ·{" "}
                  <span className="num">{fmt(s.released, 18, 2)}</span> released
                </p>
                <TxButton
                  label="Release vested"
                  disabled={Number(s.cliff) > now || s.released === s.total}
                  send={() => writeContractAsync({ address: vault!, abi: vestingVaultAbi, functionName: "release", args: [BigInt(id)] })}
                  onDone={refresh}
                />
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
