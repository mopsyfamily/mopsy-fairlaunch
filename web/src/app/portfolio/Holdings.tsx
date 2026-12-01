"use client";

import Link from "next/link";
import type { Address } from "viem";
import { useAccount, useReadContracts } from "wagmi";
import { Figure, NotDeployed, Notice, PageHead, Skeleton, TxButton } from "@/components/ui";
import { ConnectButton } from "@/components/Wallet";
import { launchTokenAbi, vestingVaultAbi } from "@/lib/abi";
import { strictReads, useAllLaunches, useChainNow, useProtocol, useWrite } from "@/lib/hooks";
import { date, fmt, fmtNum } from "@/lib/mopsy";
import { chain } from "@/lib/chain";

type Schedule = { token: Address; beneficiary: Address; total: bigint; released: bigint; start: bigint; cliff: bigint; end: bigint };

export default function Holdings() {
  const { address } = useAccount();
  const { vault } = useProtocol();
  const { rows, deployed, isLoading, error } = useAllLaunches();
  const writeContractAsync = useWrite(); // estimate + headroom (lib/hooks.ts)
  const now = useChainNow(); // vesting is measured in chain time, not this computer's clock

  const pos = useReadContracts({
    contracts: address
      ? rows.flatMap((r) => [
          { address: r.launch.token, abi: launchTokenAbi, functionName: "balanceOf", args: [address] } as const,
          { address: r.launch.token, abi: launchTokenAbi, functionName: "claimable", args: [address] } as const,
        ])
      : [],
    query: { enabled: !!address && rows.length > 0, select: strictReads },
  });
  const count = useReadContracts({
    contracts: vault ? [{ address: vault, abi: vestingVaultAbi, functionName: "scheduleCount" }] : [],
    query: { enabled: !!vault, select: strictReads },
  });
  const n = Number((count.data?.[0]?.result as bigint | undefined) ?? 0n);
  // shortcut: scans every vault schedule; index by beneficiary (ScheduleCreated logs) past a few hundred.
  const scheds = useReadContracts({
    contracts: vault ? Array.from({ length: n }, (_, i) => ({ address: vault, abi: vestingVaultAbi, functionName: "getSchedule", args: [BigInt(i)] }) as const) : [],
    query: { enabled: !!vault && !!address && n > 0, select: strictReads },
  });

  const head = (
    <PageHead
      kicker="Portfolio"
      title="What you hold."
      dek="Balances in MOPSY launches, valued at each pool's live price, holder rewards waiting to be claimed, and anything vesting to you."
    />
  );

  if (!deployed)
    return (
      <>
        {head}
        <NotDeployed />
      </>
    );
  if (!address)
    return (
      <>
        {head}
        <Notice title="Connect a wallet to see your portfolio.">
          <div className="mt-5">
            <ConnectButton />
          </div>
        </Notice>
      </>
    );
  const readError = error ?? pos.error ?? count.error ?? scheds.error;
  if (readError)
    return (
      <>
        {head}
        <Notice title="The ledger could not be read." tone="error">
          {readError.message.split("\n")[0]}. Retrying automatically.
        </Notice>
      </>
    );
  // Never conclude "no tokens" from balances that haven't been read.
  if (isLoading || pos.isLoading || (rows.length > 0 && !pos.data))
    return (
      <>
        {head}
        <Skeleton rows={3} />
      </>
    );

  const held = rows
    .map((r, i) => ({ r, bal: pos.data?.[i * 2]?.result as bigint | undefined, rew: pos.data?.[i * 2 + 1]?.result as bigint | undefined }))
    .filter((x) => (x.bal ?? 0n) > 0n || (x.rew ?? 0n) > 0n);
  const mine = (scheds.data ?? [])
    .map((r, id) => ({ id, s: r.result as Schedule | undefined }))
    .filter((x): x is { id: number; s: Schedule } => !!x.s && x.s.beneficiary.toLowerCase() === address.toLowerCase());
  const symbolOf = (t: Address) => rows.find((r) => r.launch.token.toLowerCase() === t.toLowerCase())?.symbol ?? "";

  // Totals per quote asset: values in different quotes are never added together.
  const byQuote = new Map<string, { value: number; rewards: number }>();
  for (const { r, bal, rew } of held) {
    const k = r.quoteSymbol ?? "?";
    const e = byQuote.get(k) ?? { value: 0, rewards: 0 };
    if (r.price !== undefined && bal !== undefined) e.value += r.price * (Number(bal) / 1e18);
    if (rew !== undefined) e.rewards += Number(rew) / 10 ** (r.quoteDecimals ?? 18);
    byQuote.set(k, e);
  }

  const refresh = () => {
    pos.refetch();
    scheds.refetch();
  };

  return (
    <>
      {head}
      {held.length > 0 && (
        <dl className="glass mb-10 grid gap-8 rounded-[28px] p-7 sm:grid-cols-2 lg:grid-cols-4">
          <Figure label="Positions" value={held.length} note={`${mine.length} vesting schedule${mine.length === 1 ? "" : "s"}`} />
          {[...byQuote].map(([q, v]) => (
            <Figure key={q} label={`Value · ${q}`} value={fmtNum(v.value, 4)} note={`${fmtNum(v.rewards, 6)} ${q} in rewards to claim`} tone="copper" />
          ))}
        </dl>
      )}

      <section aria-labelledby="h-hold">
        <h2 id="h-hold" className="label mb-4">
          Holdings · {held.length}
        </h2>
        {held.length === 0 ? (
          <Notice title="No MOPSY tokens in this wallet.">
            Buy into a launch from{" "}
            <Link className="link text-text" href="/explore">
              Explore
            </Link>
            ; it appears here once the trade confirms.
          </Notice>
        ) : (
          <ul className="grid gap-3">
            {held.map(({ r, bal, rew }) => (
              <li key={r.id} className="glass grid gap-5 rounded-[22px] p-5 sm:grid-cols-[1fr_11rem_11rem_auto] sm:items-center sm:p-6">
                <Link href={`/token/${r.launch.token}`} className="group min-w-0">
                  <span className="display block truncate text-[30px] leading-none group-hover:italic">{r.name}</span>
                  <span className="num mt-1.5 block text-[12.5px] text-text-3">{r.symbol}</span>
                </Link>
                <div className="num sm:text-right">
                  <span className="text-[16px]">{fmt(bal)}</span>
                  <span className="block text-[12.5px] text-text-3">
                    ≈ {r.price !== undefined && bal !== undefined ? fmtNum(r.price * (Number(bal) / 1e18), 4) : "…"} {r.quoteSymbol}
                  </span>
                </div>
                <div className="num sm:text-right">
                  {r.launch.rewardBps === 0 ? (
                    <span className="text-text-3">no rewards</span>
                  ) : (
                    <span className="text-[16px] text-copper-hi">
                      {fmt(rew, r.quoteDecimals ?? 18, 6)} <span className="text-text-3">{r.quoteSymbol}</span>
                    </span>
                  )}
                  <span className="block text-[12.5px] text-text-3">to claim</span>
                </div>
                <TxButton
                  label="Claim"
                  disabled={!rew}
                  send={() => writeContractAsync({ chainId: chain.id, address: r.launch.token, abi: launchTokenAbi, functionName: "claimRewards" })}
                  onDone={refresh}
                />
              </li>
            ))}
          </ul>
        )}
      </section>

      <section aria-labelledby="h-vest" className="mt-14">
        <h2 id="h-vest" className="label mb-4">
          Vesting to you · {mine.length}
        </h2>
        {mine.length === 0 ? (
          <p className="text-text-3">Nothing is locked or vesting to this wallet.</p>
        ) : (
          <ul className="grid gap-3">
            {mine.map(({ id, s }) => {
              const total = Number(s.end - s.cliff) || 1;
              const progress = now < Number(s.cliff) ? 0 : Math.min(1, (now - Number(s.cliff)) / total);
              return (
                <li key={id} className="glass grid gap-4 rounded-[22px] p-5 sm:grid-cols-[1fr_auto] sm:items-center sm:p-6">
                  <div>
                    <p className="text-[14.5px]">
                      <span className="num">{fmt(s.total, 18, 2)}</span> {symbolOf(s.token)} ·{" "}
                      <span className="text-text-2">{s.cliff === s.end ? `locked until ${date(s.end)}` : `vests ${date(s.cliff)} → ${date(s.end)}`}</span>
                    </p>
                    <div className="mt-3 h-1 overflow-hidden rounded-full bg-white/[0.07]" role="progressbar" aria-valuenow={Math.round(progress * 100)} aria-valuemin={0} aria-valuemax={100} aria-label="Vested">
                      <div className="h-full bg-copper" style={{ width: `${progress * 100}%` }} />
                    </div>
                    <p className="num mt-2 text-[12.5px] text-text-3">
                      {Math.round(progress * 100)}% vested · {fmt(s.released, 18, 2)} released
                    </p>
                  </div>
                  <TxButton
                    label="Release vested"
                    disabled={Number(s.cliff) > now || s.released === s.total}
                    send={() => writeContractAsync({ chainId: chain.id, address: vault!, abi: vestingVaultAbi, functionName: "release", args: [BigInt(id)] })}
                    onDone={refresh}
                  />
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </>
  );
}
