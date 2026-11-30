"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { getAddress, isAddress, type Address } from "viem";
import { useAccount, useReadContracts, useWriteContract } from "wagmi";
import { Addr, Figure, NotDeployed, Notice, TxButton } from "@/components/ui";
import { fairLaunchHookAbi, launchTokenAbi, permanentLPLockerAbi, vestingVaultAbi } from "@/lib/abi";
import { FACTORY, V4, explorer } from "@/lib/chain";
import { positionManagerAbi } from "@/lib/external";
import { useLaunchIdOf, useLaunchRows, useNow, useProtocol } from "@/lib/hooks";
import { date, fmt, fmtNum, pct } from "@/lib/soreya";
import Trade from "./Trade";

type Schedule = { token: Address; beneficiary: Address; total: bigint; released: bigint; start: bigint; cliff: bigint; end: bigint };

export default function TokenView() {
  const { address: raw } = useParams<{ address: string }>();
  const token = isAddress(raw) ? getAddress(raw) : undefined;
  const { hook, locker, vault } = useProtocol();
  const idQ = useLaunchIdOf(token);
  const id = idQ.data ? Number(idQ.data) - 1 : undefined;
  const { rows, isLoading, refetch } = useLaunchRows(id !== undefined ? [id] : []);
  const row = rows[0];

  if (!FACTORY) return <NotDeployed />;
  if (!token) return <Notice title="That is not a token address.">Check the link, or find the launch in <Link className="link" href="/explore">Explore</Link>.</Notice>;
  if (idQ.isLoading || (id !== undefined && isLoading)) return <p className="py-16 text-ink-3">Reading the launch from Elysium…</p>;
  if (idQ.error) return <Notice title="Elysium did not answer." tone="error">{idQ.error.message.split("\n")[0]}. Reload to try again.</Notice>;
  if (id === undefined || !row)
    return (
      <Notice title="Not a SOREYA launch.">
        The factory has no launch for <span className="num">{token}</span>. Tokens created elsewhere are not listed here, even if their name looks familiar.
      </Notice>
    );

  return <Launched row={row} hook={hook!} locker={locker!} vault={vault!} refetch={refetch} />;
}

function Launched({
  row,
  hook,
  locker,
  vault,
  refetch,
}: {
  row: NonNullable<ReturnType<typeof useLaunchRows>["rows"][number]>;
  hook: Address;
  locker: Address;
  vault: Address;
  refetch: () => void;
}) {
  const l = row.launch;
  const { address } = useAccount();
  const { writeContractAsync } = useWriteContract();
  const qd = row.quoteDecimals ?? 18;
  const now = useNow();

  const live = useReadContracts({
    contracts: [
      { address: hook, abi: fairLaunchHookAbi, functionName: "pendingFees", args: [l.poolId] },
      { address: hook, abi: fairLaunchHookAbi, functionName: "pendingHolderFees", args: [l.poolId] },
      { address: l.token, abi: launchTokenAbi, functionName: "totalRewardsReceived" },
      { address: l.token, abi: launchTokenAbi, functionName: "eligibleSupply" },
      { address: locker, abi: permanentLPLockerAbi, functionName: "lockedLiquidity", args: [l.positionId] },
      { address: V4.positionManager, abi: positionManagerAbi, functionName: "getPositionLiquidity", args: [l.positionId] },
      { address: vault, abi: vestingVaultAbi, functionName: "scheduleCount" },
    ],
  });
  const mine = useReadContracts({
    contracts: [
      { address: l.token, abi: launchTokenAbi, functionName: "balanceOf", args: [address!] },
      { address: l.token, abi: launchTokenAbi, functionName: "claimable", args: [address!] },
    ],
    query: { enabled: !!address },
  });
  const [pending, pendingHolders, rewardsTotal, eligible, lockedLiq, liveLiq, schedCount] = (live.data?.map((r) => r.result) ??
    []) as (bigint | undefined)[];
  const [bal, claimable] = (mine.data?.map((r) => r.result) ?? []) as (bigint | undefined)[];

  // shortcut: scans every vault schedule for this token; index by launch (AllocationCreated logs) past a few hundred.
  const n = Number(schedCount ?? 0n);
  const scheds = useReadContracts({
    contracts: l.pureFair ? [] : Array.from({ length: n }, (_, i) => ({ address: vault, abi: vestingVaultAbi, functionName: "getSchedule", args: [BigInt(i)] }) as const),
    query: { enabled: !l.pureFair && n > 0 },
  });
  const schedules = (scheds.data ?? [])
    .map((r, i) => ({ id: i, s: r.result as Schedule | undefined }))
    .filter((x): x is { id: number; s: Schedule } => !!x.s && x.s.token.toLowerCase() === l.token.toLowerCase());

  const all = () => {
    live.refetch();
    mine.refetch();
    scheds.refetch();
    refetch();
  };

  return (
    <article>
      <header className="grid gap-6 pb-10 pt-12 md:grid-cols-12 md:pt-16">
        <div className="md:col-span-3 md:pt-3">
          <p className="label">Launch no. {String(row.id + 1).padStart(3, "0")}</p>
          <p className="mt-1 text-[13.5px] text-ink-2">
            {l.pureFair ? "Pure Fair" : "Flexible"} · {date(l.launchedAt)}
          </p>
        </div>
        <div className="md:col-span-9">
          <h1 className="display settle text-[clamp(48px,8vw,112px)]">{row.name}</h1>
          <p className="settle-2 num mt-3 text-[15px] text-ink-2">
            {row.symbol} · <Addr a={l.token} href={explorer("token", l.token)} />
          </p>
        </div>
      </header>

      <dl className="grid grid-cols-2 gap-x-8 gap-y-6 pb-12 md:grid-cols-4">
        <Figure label={`Price, ${row.quoteSymbol}`} value={row.price !== undefined ? fmtNum(row.price, 6) : "…"} note="current pool price" />
        <Figure label={`Fully diluted, ${row.quoteSymbol}`} value={row.fdv !== undefined ? fmtNum(row.fdv, 4) : "…"} note={`${fmt(row.supply, 18, 0)} supply`} />
        <Figure label="Buy / sell fee" value={`${pct(l.buyFeeBps)} / ${pct(l.sellFeeBps)}`} note={`${pct(l.rewardBps)} of fees to holders`} />
        <Figure label="Liquidity" value={pct(l.liquidityBps)} note="of supply, locked forever" />
      </dl>

      <div className="grid gap-12 md:grid-cols-12">
        <div className="md:col-span-5 md:order-2">
          <Trade row={row} hook={hook} onTraded={all} />
        </div>

        <div className="space-y-12 md:col-span-7">
          {address && (
            <section className="border-t-2 border-ink pt-4">
              <h2 className="display text-[30px]">Your holding</h2>
              <dl className="mt-4 grid grid-cols-2 gap-6">
                <Figure label={row.symbol ?? "Balance"} value={fmt(bal)} />
                <Figure
                  label={`Rewards, ${row.quoteSymbol}`}
                  value={l.rewardBps === 0 ? "off" : fmt(claimable, qd, 6)}
                  note={l.rewardBps === 0 ? "this launch pays no holder rewards" : "credited on every fee-paying trade"}
                />
              </dl>
              {l.rewardBps > 0 && (
                <TxButton
                  className="mt-5"
                  label="Claim rewards"
                  disabled={!claimable}
                  send={() => writeContractAsync({ address: l.token, abi: launchTokenAbi, functionName: "claimRewards" })}
                  onDone={all}
                />
              )}
            </section>
          )}

          <section className="border-t-2 border-ink pt-4">
            <h2 className="display text-[30px]">Fees</h2>
            <p className="mt-2 max-w-[58ch] text-ink-2">
              Trading fees wait in the Uniswap PoolManager until anyone sends them on. The LP fee builds up inside the locked
              position and can be collected by anyone, always to the same recipient. Neither action can touch the liquidity.
            </p>
            <dl className="mt-5 grid grid-cols-2 gap-6">
              <Figure label={`Waiting, ${row.quoteSymbol}`} value={fmt(pending, qd, 6)} note={`${fmt(pendingHolders, qd, 6)} already owed to holders`} />
              <Figure label={`Paid to holders, ${row.quoteSymbol}`} value={fmt(rewardsTotal, qd, 6)} note={`${fmt(eligible, 18, 0)} tokens earning`} />
            </dl>
            <div className="mt-6 flex flex-wrap gap-6">
              <TxButton
                label="Send trading fees"
                disabled={!pending}
                send={() => writeContractAsync({ address: hook, abi: fairLaunchHookAbi, functionName: "distribute", args: [l.poolId] })}
                onDone={all}
              />
              <TxButton
                label="Collect LP fees"
                send={() => writeContractAsync({ address: locker, abi: permanentLPLockerAbi, functionName: "collectFees", args: [l.positionId] })}
                onDone={all}
              />
            </div>
          </section>

          {!l.pureFair && (
            <section className="border-t-2 border-ink pt-4">
              <h2 className="display text-[30px]">Allocations</h2>
              <p className="mt-2 text-ink-2">Held by the SOREYA vault. Schedules were written at launch and cannot change.</p>
              {scheds.isLoading ? (
                <p className="mt-4 text-ink-3">Reading schedules…</p>
              ) : (
                <ul className="mt-4">
                  {schedules.map(({ id, s }) => (
                    <li key={id} className="grid gap-2 border-b border-rule py-4 sm:grid-cols-[1fr_auto]">
                      <div>
                        <p className="num text-[13px]">
                          <Addr a={s.beneficiary} />
                        </p>
                        <p className="mt-1 text-[13.5px] text-ink-2">
                          <span className="num">{fmt(s.total, 18, 2)}</span> {row.symbol} ·{" "}
                          {s.cliff === s.end ? `locked until ${date(s.end)}` : `vests ${date(s.cliff)} → ${date(s.end)}`} ·{" "}
                          <span className="num">{fmt(s.released, 18, 2)}</span> released
                        </p>
                      </div>
                      <TxButton
                        label="Release vested"
                        disabled={Number(s.cliff) > now || s.released === s.total}
                        send={() => writeContractAsync({ address: vault, abi: vestingVaultAbi, functionName: "release", args: [BigInt(id)] })}
                        onDone={all}
                      />
                    </li>
                  ))}
                </ul>
              )}
            </section>
          )}

          <section className="border-t-2 border-ink pt-4">
            <h2 className="display text-[30px]">The record</h2>
            <dl className="mt-4 divide-y divide-rule text-[13.5px]">
              {[
                ["Creator", <Addr key="c" a={l.creator} />],
                ["Fee recipient", <Addr key="f" a={l.feeRecipient} />],
                ["Quote asset", <Addr key="q" a={l.quote} href={explorer("token", l.quote)} />],
                ["Pool id", <span key="p" className="num break-all">{l.poolId}</span>],
                ["LP position", <span key="n" className="num">#{l.positionId.toString()} in the permanent locker</span>],
                [
                  "Locked liquidity",
                  <span key="l" className="num">
                    {lockedLiq?.toString() ?? "…"} at launch · {liveLiq?.toString() ?? "…"} now
                    {lockedLiq !== undefined && liveLiq !== undefined && liveLiq >= lockedLiq ? " · intact" : ""}
                  </span>,
                ],
                ["Tokens seeded", <span key="t" className="num">{fmt(l.liquidityTokens, 18, 2)} (+{l.burnedDust.toString()} wei rounding dust burned)</span>],
                ["Hook", <Addr key="h" a={hook} />],
              ].map(([k, v]) => (
                <div key={k as string} className="grid gap-1 py-2.5 sm:grid-cols-[10rem_1fr]">
                  <dt className="text-ink-3">{k}</dt>
                  <dd>{v}</dd>
                </div>
              ))}
            </dl>
          </section>
        </div>
      </div>
    </article>
  );
}
