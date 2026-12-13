"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { useRef } from "react";
import gsap from "gsap";
import { useGSAP } from "@gsap/react";
import { formatUnits, getAddress, isAddress, type Address } from "viem";
import { useAccount, useReadContracts } from "wagmi";
import { PriceChart } from "@/components/PriceChart";
import { Addr, Exact, Figure, NotDeployed, Notice, Skeleton, TxButton, Words } from "@/components/ui";
import { fairLaunchHookAbi, launchTokenAbi, protocolLPLockerAbi, vestingVaultAbi } from "@/lib/abi";
import { FACTORY, PAIR, V4, chain, explorer } from "@/lib/chain";
import { isOfficial } from "@/lib/discovery";
import { positionManagerAbi, stateViewAbi } from "@/lib/external";
import { collectibleFees, positionSalt, positionTicks, sci } from "@/lib/lp";
import { usePriceHistory, useTokenLinks } from "@/lib/history";
import { VerifiedImage } from "@/components/VerifiedImage";
import { useHypeUsd } from "@/lib/price";
import { TokenLinksView } from "@/components/TokenLinks";
import { strictReads, useLaunchIdOf, useLaunchRows, useChainNow, useProtocol, type LaunchRow, useWrite } from "@/lib/hooks";
import { date, fmt, fmtNum, pct } from "@/lib/mopsy";
import { RewardRules } from "@/components/RewardRules";
import { destinationName, routeOf } from "@/lib/economics";
import { accountLabel } from "@/lib/social";
import Trade from "./Trade";
import CurveTrade from "./CurveTrade";
import { TokenLocks } from "./TokenLocks";
import { OfficialTag } from "@/components/OfficialTag";
import { GRADUATED, PENDING, gradSupplyShare, saleProgress, salePrice, supplySold } from "@/lib/bonding";

type Schedule = { token: Address; beneficiary: Address; total: bigint; released: bigint; start: bigint; cliff: bigint; end: bigint };

export default function TokenView() {
  const { address: raw } = useParams<{ address: string }>();
  const token = isAddress(raw) ? getAddress(raw) : undefined;
  const idQ = useLaunchIdOf(token);
  const market = idQ.market ?? "v2";
  const v2 = useProtocol("v2");
  const v3 = useProtocol("v3");
  const { hook, locker, vault, bonding } = market === "v3" ? v3 : v2;
  const id = idQ.id;
  const { rows, isLoading, refetch } = useLaunchRows(id !== undefined ? [id] : [], market);
  const row = rows[0];

  const shell = (n: React.ReactNode) => <div className="pt-36 md:pt-44">{n}</div>;
  if (!token)
    return shell(
      <Notice title="That is not a token address.">
        Check the link, or find the launch in{" "}
        <Link className="link text-text" href="/explore">
          Explore
        </Link>
        .
      </Notice>,
    );
  if (!FACTORY) return shell(<NotDeployed />);
  if (idQ.isLoading || (id !== undefined && isLoading)) return shell(<Skeleton rows={4} />);
  if (idQ.error)
    return shell(
      <Notice title="Elysium did not answer." tone="error">
        {idQ.error.message.split("\n")[0]}. Retrying automatically.
      </Notice>,
    );
  if (id === undefined || !row)
    return shell(
      <Notice title="Not a MOPSY launch.">
        The factory has no launch for <span className="num text-text">{token}</span>. Tokens created elsewhere are not listed
        here, even if their name looks familiar.
      </Notice>,
    );
  // The launch's own factory wiring (V2 or V3), read alongside the record.
  if (!hook || !locker || !vault) return shell(<Skeleton rows={4} />);

  return <Launched row={row} hook={hook} locker={locker} vault={vault} bonding={bonding} refetch={refetch} />;
}

function Panel({ title, kicker, children }: { title: string; kicker?: string; children: React.ReactNode }) {
  return (
    <section data-panel className="glass rounded-[28px] p-6 sm:p-8">
      {kicker && <p className="label">{kicker}</p>}
      <h2 className="display mt-2 text-[34px] leading-tight">{title}</h2>
      <div className="mt-5">{children}</div>
    </section>
  );
}

function Launched({
  row,
  hook,
  locker,
  vault,
  bonding,
  refetch,
}: {
  row: LaunchRow;
  hook: Address;
  locker: Address;
  vault: Address;
  bonding?: Address;
  refetch: () => void;
}) {
  const l = row.launch;
  const sale = row.sale;
  // A bonding launch trades on its curve until it graduates; only then does it have a pool and a locked position.
  const onCurve = l.bonding && sale?.state !== GRADUATED;
  const hasPosition = l.positionId > 0n;
  // The curve's graduation price, q0*t0/tGrad^2 (quote per token).
  const gradPrice = sale ? (Number(sale.curve.q0) * Number(sale.curve.t0)) / Number(sale.curve.tGrad) ** 2 : undefined;
  const { address } = useAccount();
  const writeContractAsync = useWrite(); // estimate + headroom (lib/hooks.ts)
  const qd = row.quoteDecimals ?? 18;
  const now = useChainNow(); // vesting is measured in chain time, not this computer's clock
  const history = usePriceHistory(row);
  const meta = useTokenLinks(row);
  const hype = useHypeUsd();
  // USD per unit of the quote: HYPE/USD, times MOPSY's price in HYPE for a MOPSY pair. Estimates only.
  const hypeUsd = hype.data?.ok && row.quoteHype ? hype.data.usd * row.quoteHype : undefined;
  const pair = PAIR[row.market];
  const root = useRef<HTMLElement>(null);

  const live = useReadContracts({
    contracts: [
      { address: hook, abi: fairLaunchHookAbi, functionName: "pendingFees", args: [l.poolId] },
      { address: hook, abi: fairLaunchHookAbi, functionName: "pendingHolderFees", args: [l.poolId] },
      { address: l.token, abi: launchTokenAbi, functionName: "totalRewardsReceived" },
      { address: l.token, abi: launchTokenAbi, functionName: "eligibleSupply" },
      { address: locker, abi: protocolLPLockerAbi, functionName: "lockedLiquidity", args: [l.positionId] },
      { address: V4.positionManager, abi: positionManagerAbi, functionName: "getPositionLiquidity", args: [l.positionId] },
      { address: vault, abi: vestingVaultAbi, functionName: "scheduleCount" },
    ],
    query: { select: strictReads },
  });
  const mine = useReadContracts({
    contracts: [
      { address: l.token, abi: launchTokenAbi, functionName: "balanceOf", args: [address!] },
      { address: l.token, abi: launchTokenAbi, functionName: "claimable", args: [address!] },
    ],
    query: { enabled: !!address, select: strictReads },
  });
  const [pending, pendingHolders, rewardsTotal, eligible, lockedLiq, liveLiq] = (live.data?.map((r) => r.result) ?? []) as (bigint | undefined)[];

  // Collectible LP fees, read-only: the position's tick range (fixed), then its fee growth now vs. at the last collect.
  // Same formula the PoolManager applies when the locker collects, so the preview is exact at the block it was read.
  const posInfo = useReadContracts({
    contracts: [{ address: V4.positionManager, abi: positionManagerAbi, functionName: "getPoolAndPositionInfo", args: [l.positionId] }] as const,
    query: { enabled: hasPosition, select: strictReads, staleTime: Infinity },
  });
  const pos = posInfo.data?.[0]?.result as readonly [{ currency0: Address }, bigint] | undefined;
  const ticks = pos ? positionTicks(pos[1]) : undefined;
  const lpRead = useReadContracts({
    contracts: ticks
      ? ([
          { address: V4.stateView, abi: stateViewAbi, functionName: "getPositionInfo", args: [l.poolId, V4.positionManager, ticks.tickLower, ticks.tickUpper, positionSalt(l.positionId)] },
          { address: V4.stateView, abi: stateViewAbi, functionName: "getFeeGrowthInside", args: [l.poolId, ticks.tickLower, ticks.tickUpper] },
        ] as const)
      : [],
    query: { enabled: !!ticks, select: strictReads, refetchInterval: 15_000 },
  });
  const lpFees = (() => {
    const [p, g] = (lpRead.data?.map((r) => r.result) ?? []) as [(readonly [bigint, bigint, bigint])?, (readonly [bigint, bigint])?];
    if (!pos || !p || !g) return undefined;
    const fee0 = collectibleFees(g[0], p[1], p[0]);
    const fee1 = collectibleFees(g[1], p[2], p[0]);
    const tokenIs0 = getAddress(pos[0].currency0) === getAddress(l.token);
    return { token: tokenIs0 ? fee0 : fee1, quote: tokenIs0 ? fee1 : fee0 };
  })();
  const [bal, claimable] = (mine.data?.map((r) => r.result) ?? []) as (bigint | undefined)[];

  // The creator's launch lock, if any: one vault schedule, recorded in the launch.
  const scheds = useReadContracts({
    contracts: [{ address: vault, abi: vestingVaultAbi, functionName: "getSchedule", args: [l.lockScheduleId] }] as const,
    query: { enabled: l.lockedTokens > 0n, select: strictReads },
  });
  const lock = scheds.data?.[0]?.result as Schedule | undefined;

  const all = () => {
    live.refetch();
    mine.refetch();
    scheds.refetch();
    lpRead.refetch();
    history.refetch();
    refetch();
  };

  useGSAP(
    () => {
      const mm = gsap.matchMedia();
      mm.add("(prefers-reduced-motion: no-preference)", () => {
        gsap.from(".reveal-word", { opacity: 0, filter: "blur(16px)", y: 20, duration: 1.2, ease: "expo.out", stagger: 0.06 });
        gsap.from("[data-fig]", { opacity: 0, y: 16, duration: 0.9, ease: "power3.out", stagger: 0.06, delay: 0.25 });
        gsap.from("[data-panel]", { opacity: 0, y: 40, duration: 1, ease: "expo.out", stagger: 0.08, delay: 0.35 });
      });
    },
    { scope: root },
  );

  const intact = lockedLiq !== undefined && liveLiq !== undefined && liveLiq >= lockedLiq;
  const info = meta.data?.links;

  return (
    <article ref={root} className="pt-28 md:pt-32">
      <header className="grid gap-8 pb-8 lg:grid-cols-12">
        <div className="lg:col-span-8">
          <p className="label">
            {l.bonding ? (onCurve ? "Bonding curve" : "Graduated") : "Direct"} · {l.initialBuyTokens > 0n ? "Creator bought at launch" : "No creator buy"} · {date(l.launchedAt)}
          </p>
          <h1 className="display mt-4 break-words text-[clamp(42px,5.8vw,84px)] leading-[0.98]">
            <Words text={row.name ?? "…"} />
          </h1>
          <p className="num mt-4 flex items-center gap-3 text-[14px] text-text-2">
            {info?.image && <VerifiedImage image={info.image} alt={`${row.symbol ?? "Token"} image`} className="h-10 w-10 rounded-xl border border-line object-cover" />}
            <span>
              {row.symbol} · <Addr a={l.token} href={explorer("token", l.token)} />
            </span>
            <OfficialTag token={l.token} />
          </p>
          {info?.description && <p className="mt-4 max-w-[60ch] whitespace-pre-line text-[15px] text-text-2">{info.description}</p>}
        </div>
        <dl className="grid grid-cols-2 gap-x-8 gap-y-6 self-end lg:col-span-4">
          <Figure
            fig
            label={`Price · ${row.quoteSymbol}`}
            value={row.price !== undefined ? fmtNum(row.price, 6) : "…"}
            tone="copper"
            note={row.market === "v3" && hypeUsd && row.price !== undefined ? `≈ $${fmtNum(row.price * hypeUsd, 4)} per token, estimated via HYPE` : undefined}
          />
          <Figure fig label={`Fully diluted · ${row.quoteSymbol}`} value={row.fdv !== undefined ? fmtNum(row.fdv, 4) : "…"} note={`${fmt(row.supply, 18, 0)} supply`} />
          <Figure
            fig
            label="Buy / sell fee"
            value={`${pct(l.buyFeeBps)} / ${pct(l.sellFeeBps)}`}
            note={`0.4% to MOPSY, the rest to ${routeOf(l.rewardBps, l.shareBps).map((x) => `${destinationName(x.destination, l.shareKind).replace(/^(Holder|Creator|Recipient)/, (w) => w.toLowerCase())} ${pct(x.bps)}`).join(", ")} · ${onCurve ? "no pool fee on the curve" : "plus the pool's 1% to MOPSY"}`}
          />
          {onCurve ? (
            <Figure
              fig
              label="To graduation"
              value={sale ? `${(saleProgress(sale) * 100).toFixed(1)}%` : "…"}
              note={
                sale?.state === PENDING
                  ? "sold out: graduation pending"
                  : sale
                    ? `${(supplySold(sale) * 100).toFixed(1)}% of supply sold · graduates at ≈${(gradSupplyShare(sale) * 100).toFixed(1)}%`
                    : undefined
              }
            />
          ) : (
            <Figure fig label="Liquidity" value={l.bonding ? "Full range" : pct(l.liquidityBps)} note={l.bonding ? "graduated from the curve, locked forever" : "of supply, locked forever"} />
          )}
        </dl>
      </header>

      <div className="grid gap-6 lg:grid-cols-12">
        <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] content-start gap-6 lg:col-span-8">
          <div data-panel>
            <PriceChart points={history.data ?? []} quote={row.quoteSymbol} loading={history.isLoading} error={history.error} />
          </div>

          {onCurve && sale && (
            <Panel kicker="Bonding curve" title={sale.state === PENDING ? "Sold out. Graduating." : "Trading on the curve."}>
              <p className="max-w-[60ch] text-[14.5px] text-text-2">
                The whole supply started on the MOPSY bonding curve. Each buy raises the price and each sell lowers it, along one fixed curve.
                Graduation comes when about 80.3% of the supply has sold: the market cap is then 50/3 of the start, and the buy that gets
                there opens the Uniswap v4 pool at the curve&apos;s last price, with everything the curve raised and the rest of the supply,
                in one full-range position locked forever. The bar shows the live progress toward that point. This launch&apos;s fee tiers
                apply on the curve and in the pool; the pool&apos;s 1% fee only starts after graduation.
              </p>
              <div
                className="mt-6 h-2 overflow-hidden rounded-full bg-white/10"
                role="progressbar"
                aria-label="Progress to graduation"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={Math.round(saleProgress(sale) * 100)}
              >
                <div className="h-full rounded-full bg-copper" style={{ width: `${Math.min(100, saleProgress(sale) * 100)}%` }} />
              </div>
              <dl className="mt-6 grid gap-6 sm:grid-cols-3">
                <Figure label={`Raised · ${pair}`} value={fmt(sale.q - sale.curve.q0, 18, 4)} note="held for the pool, separate from fees" />
                <Figure
                  label={`Price now · ${pair}`}
                  value={fmtNum(salePrice(sale), 8)}
                  note={hypeUsd ? `≈ $${Math.round((salePrice(sale) * hypeUsd * Number(sale.supply)) / 1e18).toLocaleString("en-US")} market cap` : undefined}
                />
                <Figure
                  label={`Graduates at · ${pair}`}
                  value={gradPrice !== undefined ? fmtNum(gradPrice, 8) : "…"}
                  note={hypeUsd && gradPrice !== undefined ? `≈ $${Math.round((gradPrice * hypeUsd * Number(sale.supply)) / 1e18).toLocaleString("en-US")} market cap` : undefined}
                />
              </dl>
              {bonding && (
                <p className="mt-6 text-[13px] text-text-3">
                  Bonding curve <Addr a={bonding} />
                </p>
              )}
            </Panel>
          )}

          {hasPosition && (
          <Panel kicker="Permanent lock" title="The liquidity cannot leave.">
            <p className="max-w-[60ch] text-[14.5px] text-text-2">
              The launch position is Uniswap v4 position <span className="num text-text">#{l.positionId.toString()}</span>, held by the
              MOPSY locker. The locker has no withdraw, transfer or approve function. Its owner, the MOPSY Safe, can only change
              which wallet may collect the position&apos;s fees and which wallet receives them. Collecting fees is a zero-liquidity
              decrease, so it cannot touch principal.
            </p>
            <dl className="mt-6 grid gap-6 sm:grid-cols-3">
              <Figure label="Liquidity at launch" value={lockedLiq === undefined ? "…" : <Exact shown={sci(lockedLiq)} exact={lockedLiq.toString()} label="liquidity at launch" />} note="v4 liquidity units, not tokens" />
              <Figure
                label="Liquidity now"
                value={liveLiq === undefined ? "…" : <Exact shown={sci(liveLiq)} exact={liveLiq.toString()} label="liquidity now" />}
                note={intact ? "intact, read live from the PositionManager" : undefined}
              />
              <Figure label="Tokens seeded" value={fmt(l.liquidityTokens, 18, 2)} note={`${l.burnedDust.toString()} wei left over and burned`} />
            </dl>
            <p className="mt-6 text-[13px] text-text-3">
              Locker <Addr a={locker} /> · Position Manager <Addr a={V4.positionManager} />
            </p>
          </Panel>
          )}

          <Panel kicker="Fees" title="Where the trading fees go.">
            <p className="max-w-[60ch] text-[14.5px] text-text-2">
              Trading fees wait in the Uniswap PoolManager until anyone sends them on, by this launch&apos;s fee split. The 1% pool
              fee is separate: it builds up inside the locked position and belongs to the MOPSY protocol, which collects it to its
              own recipient wallet. The creator does not receive it. Launch tokens collected that way are ordinary holdings: while
              MOPSY&apos;s recipient wallet holds them, they earn holder rewards like anyone else&apos;s.
            </p>
            <dl className="mt-6 grid gap-6 sm:grid-cols-2">
              <Figure label={`Waiting · ${row.quoteSymbol}`} value={fmt(pending, qd, 6)} note={`${fmt(pendingHolders, qd, 6)} already owed to holders`} />
              <Figure label={`Credited to holders · ${row.quoteSymbol}`} value={fmt(rewardsTotal, qd, 6)} note={`${fmt(eligible, 18, 0)} tokens earning`} />
              <div className="sm:col-span-2">
                <dt className="label">Pool fees earned by the locked position</dt>
                {lpFees === undefined ? (
                  <dd className="mt-2 text-[13px] text-text-3">{lpRead.isError || posInfo.isError ? "Couldn't read the position's fees right now." : "Reading the position…"}</dd>
                ) : (
                  <>
                    <dd className="num mt-2 flex flex-wrap gap-x-6 gap-y-1 text-[18px] leading-tight">
                      <Exact shown={`${fmt(lpFees.token, 18, 4)} ${row.symbol ?? ""}`} exact={formatUnits(lpFees.token, 18)} label={`collectible ${row.symbol ?? "token"}`} />
                      <Exact shown={`${fmt(lpFees.quote, qd, 6)} ${row.quoteSymbol}`} exact={formatUnits(lpFees.quote, qd)} label={`collectible ${row.quoteSymbol}`} />
                    </dd>
                    <dd className="mt-1 text-[12.5px] text-text-3">
                      Since the protocol&apos;s last collection, read live. Protocol revenue, not payable to the creator or holders. Separate
                      from the liquidity, which never moves.
                    </dd>
                  </>
                )}
              </div>
            </dl>
            {l.rewardBps > 0 && <RewardRules quote={row.quoteSymbol} upgradeable={row.market !== "v3"} />}
            <div className="mt-6 flex flex-wrap gap-4">
              <TxButton
                label="Send trading fees"
                // distribute keeps 1 wei of the recipient's part (a warm slot for the next swap); nothing else to send
                disabled={!pending || (pending <= 1n && !pendingHolders)}
                send={() => writeContractAsync({ chainId: chain.id, address: hook, abi: fairLaunchHookAbi, functionName: "distribute", args: [l.poolId] })}
                onDone={all}
              />
            </div>
          </Panel>

          {l.initialBuyTokens > 0n && (
            <Panel kicker="Creator" title="The creator's launch buy.">
              <p className="text-[14.5px] text-text-2">
                Bought in the launch transaction with <span className="num text-text">{fmt(l.initialBuyQuote, 18, 4)}</span> {pair}, at the pool&apos;s price and fees:{" "}
                <span className="num text-text">{fmt(l.initialBuyTokens, 18, 2)}</span> {row.symbol}. No tokens were given away free.
              </p>
              <p className="mt-2 text-[13px] text-text-3">
                The buy paid the full trading and pool fees, but apart from the 0.4% protocol share, the rest went by this launch&apos;s fee split, with any
                holder part going to the creator wallet (nobody else held tokens yet). The 1% pool fee went to the locked position, as on every trade.
              </p>
              {l.lockedTokens > 0n && (
                <div className="mt-4 grid gap-3 sm:grid-cols-[1fr_auto] sm:items-center">
                  <p className="text-[13.5px] text-text-2">
                    <span className="num text-text">{fmt(l.lockedTokens, 18, 2)}</span> {row.symbol} locked in the vault until {date(l.lockUntil)}: not withdrawable before
                    then, by anyone. {lock && lock.released > 0n ? "Released." : ""}
                  </p>
                  <TxButton
                    label="Release locked tokens"
                    disabled={Number(l.lockUntil) > now || !lock || lock.released === lock.total}
                    send={() => writeContractAsync({ chainId: chain.id, address: vault, abi: vestingVaultAbi, functionName: "release", args: [l.lockScheduleId] })}
                    onDone={all}
                  />
                </div>
              )}
            </Panel>
          )}

          {/* The official token shows no Token locks panel (owner request); its locks stay on chain and in My locks. */}
          {!isOfficial(chain.id, l.token) && <TokenLocks token={l.token} symbol={row.symbol ?? ""} now={now} />}

          <Panel kicker="The record" title="Every term, as stored.">
            <dl className="divide-y divide-line text-[13.5px]">
              {(
                [
                  ["Creator", <Addr key="c" a={l.creator} full />],
                  ["Fee split (after 0.4% to MOPSY)", routeOf(l.rewardBps, l.shareBps).map((x) => `${destinationName(x.destination, l.shareKind)} ${pct(x.bps)}`).join(" · ")],
                  ["Creator wallet", <Addr key="f" a={l.feeRecipient} full />],
                  ...(l.shareBps > 0
                    ? l.shareKind > 0
                      ? ([
                          [
                            "Recipient account",
                            <span key="s">
                              {accountLabel(l.shareKind, l.shareSocialId)}, paid through the MOPSY social vault.{" "}
                              <Link className="link text-text" href="/claim">
                                Claim
                              </Link>
                            </span>,
                          ],
                        ] as const)
                      : ([["Recipient wallet", <Addr key="s" a={l.shareRecipient} full />]] as const)
                    : []),
                  ["Quote asset", <Addr key="q" a={l.quote} href={explorer("token", l.quote)} full />],
                  ["Pool id", <span key="p" className="num break-all text-text-2">{l.poolId}</span>],
                  ["Hook", <Addr key="h" a={hook} full />],
                  [
                    "Liquidity",
                    <span key="m">
                      {l.bonding
                        ? onCurve
                          ? `Bonding curve; at graduation the raised ${pair} and the unsold supply go into one full-range pool position, locked forever`
                          : "Graduated: one full-range pool position, locked forever"
                        : "100% of supply in the pool, locked forever"}
                    </span>,
                  ],
                ] as const
              ).map(([k, v]) => (
                <div key={k} className="grid gap-1 py-3 sm:grid-cols-[9rem_1fr]">
                  <dt className="text-text-3">{k}</dt>
                  <dd>{v}</dd>
                </div>
              ))}
            </dl>
          </Panel>
        </div>

        <aside className="grid min-w-0 grid-cols-[minmax(0,1fr)] content-start gap-6 lg:sticky lg:top-24 lg:col-span-4 lg:self-start">
          {meta.data?.links && <TokenLinksView links={meta.data.links} tx={meta.data.tx} />}
          <div data-panel>
            {onCurve ? (
              bonding && sale ? <CurveTrade row={row} bonding={bonding} onTraded={all} /> : <Skeleton rows={3} />
            ) : (
              <Trade row={row} hook={hook} onTraded={all} />
            )}
          </div>
          {address && (
            <section data-panel className="glass rounded-[28px] p-6" aria-labelledby="holding">
              <h2 id="holding" className="label">
                Your holding
              </h2>
              <dl className="mt-4 grid grid-cols-2 gap-6">
                <Figure label={row.symbol ?? "Balance"} value={fmt(bal)} />
                <Figure
                  label={`Rewards · ${row.quoteSymbol}`}
                  value={l.rewardBps === 0 ? "off" : fmt(claimable, qd, 6)}
                  note={l.rewardBps === 0 ? "this launch pays no holder rewards" : "streamed from every fee-paying trade"}
                />
              </dl>
              {l.rewardBps > 0 && (
                <TxButton
                  className="mt-5"
                  block
                  label="Claim rewards"
                  disabled={!claimable}
                  send={() => writeContractAsync({ chainId: chain.id, address: l.token, abi: launchTokenAbi, functionName: "claimRewards" })}
                  onDone={all}
                />
              )}
            </section>
          )}
        </aside>
      </div>
    </article>
  );
}
