"use client";

import Link from "next/link";
import { useAccount, useReadContracts } from "wagmi";
import { Figure, NotDeployed, Notice, Skeleton, TxButton } from "@/components/ui";
import { ConnectButton } from "@/components/Wallet";
import { launchTokenAbi } from "@/lib/abi";
import { pairSuffix, strictReads, useAllLaunches, useChainNow, useProtocol, useWrite } from "@/lib/hooks";
import { fmt, fmtNum } from "@/lib/mopsy";
import { FACTORY_V3, chain } from "@/lib/chain";
import { MyLocks, useMyLocks } from "./MyLocks";

/** Rendered inside /portfolio, under its shared header and tabs. */
export default function Holdings() {
  const { address } = useAccount();
  const { vault } = useProtocol();
  const { vault: vault3 } = useProtocol("v3");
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
  const locks = useMyLocks(vault, address);
  const locks3 = useMyLocks(vault3, address);


  if (!deployed)
    return (
      <>
        <NotDeployed />
      </>
    );
  if (!address)
    return (
      <>
        <Notice title="Connect a wallet to see your portfolio.">
          <div className="mt-5">
            <ConnectButton />
          </div>
        </Notice>
      </>
    );
  const readError = error ?? pos.error;
  if (readError)
    return (
      <>
        <Notice title="The ledger could not be read." tone="error">
          {readError.message.split("\n")[0]}. Retrying automatically.
        </Notice>
      </>
    );
  // Never conclude "no tokens" from balances that haven't been read.
  if (isLoading || pos.isLoading || (rows.length > 0 && !pos.data))
    return (
      <>
        <Skeleton rows={3} />
      </>
    );

  const held = rows
    .map((r, i) => ({ r, bal: pos.data?.[i * 2]?.result as bigint | undefined, rew: pos.data?.[i * 2 + 1]?.result as bigint | undefined }))
    .filter((x) => (x.bal ?? 0n) > 0n || (x.rew ?? 0n) > 0n);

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
    locks.refetch();
    locks3.refetch();
  };

  return (
    <>
      {held.length > 0 && (
        <dl className="glass mb-10 grid gap-8 rounded-[28px] p-7 sm:grid-cols-2 lg:grid-cols-4">
          <Figure label="Positions" value={held.length} note={`${locks.locks.length + locks3.locks.length} lock${locks.locks.length + locks3.locks.length === 1 ? "" : "s"}`} />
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
              <li key={r.key} className="glass grid gap-5 rounded-[22px] p-5 sm:grid-cols-[1fr_11rem_11rem_auto] sm:items-center sm:p-6">
                <Link href={`/token/${r.launch.token}`} className="group min-w-0">
                  <span className="display block truncate text-[30px] leading-none group-hover:italic">{r.name}</span>
                  <span className="num mt-1.5 block text-[12.5px] text-text-3">
                    {r.symbol}
                    {pairSuffix(r)}
                  </span>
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

      <MyLocks vault={vault} address={address} rows={rows} now={now} data={locks} {...(FACTORY_V3 ? { vault3, data3: locks3 } : {})} />
    </>
  );
}
