"use client";

import Link from "next/link";
import { launchMode, liquidityText, onCurve, pairSuffix, type LaunchRow } from "@/lib/hooks";
import { TRADING, saleProgress } from "@/lib/bonding";
import { destinationName, routeOf } from "@/lib/economics";
import { date, fmtNum, pct } from "@/lib/mopsy";
import { OfficialTag } from "./OfficialTag";

/** "Holders 50% · Creator wallet 50%": where the distributable part of the fee goes, named as launched. */
export function routeText(r: LaunchRow) {
  return routeOf(r.launch.rewardBps, r.launch.shareBps)
    .map((x) => `${destinationName(x.destination, r.launch.shareKind).replace("Holder rewards", "Holders")} ${pct(x.bps)}`)
    .join(" · ");
}

/** The creator's launch buy as a share of supply, if there was one. */
function creatorBuy(r: LaunchRow) {
  if (r.launch.initialBuyTokens === 0n || !r.supply) return undefined;
  return `Creator bought ${((Number(r.launch.initialBuyTokens) / Number(r.supply)) * 100).toLocaleString("en-US", { maximumFractionDigits: 2 })}%`;
}

/** One launch as a glass card: identity and mode first, then what it trades at and what it costs to trade. */
export function LaunchCard({ r }: { r: LaunchRow }) {
  const curve = onCurve(r);
  const progress = r.sale && r.sale.state === TRADING ? saleProgress(r.sale) : undefined;
  const bought = creatorBuy(r);
  const mode = launchMode(r);
  const dotColor = mode === "Graduated" ? "bg-up" : mode === "Bonding" || mode === "Graduating" ? "bg-copper" : "bg-text-3";
  return (
    <Link
      href={`/token/${r.launch.token}`}
      className="glass group block rounded-[22px] p-6 transition-[border-color,transform] duration-300 [transition-timing-function:var(--ease)] hover:-translate-y-0.5 hover:border-line-2"
    >
      <div className="flex items-start justify-between gap-4">
        <div className="flex min-w-0 items-center gap-3">
          <span
            aria-hidden="true"
            className="num flex size-10 shrink-0 items-center justify-center rounded-xl border border-line bg-white/[0.04] text-[12px] text-copper-hi"
          >
            {(r.symbol ?? r.name ?? "?").slice(0, 2).toUpperCase()}
          </span>
          <div className="min-w-0">
            <p className="display truncate text-[34px] leading-none group-hover:italic">{r.name ?? "…"}</p>
            <p className="num mt-1.5 flex items-center gap-2 text-[12.5px] text-text-3">
              {r.symbol}
              {pairSuffix(r)}
              <OfficialTag token={r.launch.token} />
            </p>
          </div>
        </div>
        <span className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-line bg-white/[0.03] px-2.5 py-1 text-[10.5px] font-semibold uppercase tracking-[0.14em] text-text-2">
          <span className={`h-1.5 w-1.5 rounded-full ${dotColor}`} aria-hidden="true" />
          {mode}
        </span>
      </div>
      <dl className="mt-8 grid grid-cols-2 gap-x-6 gap-y-4 text-[13px]">
        <div>
          <dt className="text-text-3">Price</dt>
          <dd className="num mt-0.5 whitespace-nowrap text-[15px]">
            {r.price !== undefined ? fmtNum(r.price, 4) : "…"} <span className="text-text-3">{r.quoteSymbol}</span>
          </dd>
        </div>
        <div>
          <dt className="text-text-3">Fully diluted</dt>
          <dd className="num mt-0.5 whitespace-nowrap text-[15px]">
            {r.fdv !== undefined ? fmtNum(r.fdv, 3) : "…"} <span className="text-text-3">{r.quoteSymbol}</span>
          </dd>
        </div>
        <div>
          <dt className="text-text-3">Buy / sell fee</dt>
          <dd className="num mt-0.5">
            {pct(r.launch.buyFeeBps)} / {pct(r.launch.sellFeeBps)} <span className="text-text-3">{curve ? "on curve" : "+1% pool"}</span>
          </dd>
        </div>
        <div>
          <dt className="text-text-3">{curve ? "Graduation" : "Liquidity"}</dt>
          <dd className="num mt-0.5">{liquidityText(r)}</dd>
          {progress !== undefined && (
            <div
              className="mt-2 h-1 w-full overflow-hidden rounded-full bg-white/10"
              role="progressbar"
              aria-label="Progress to graduation"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={Math.round(progress * 100)}
            >
              <div className="h-full rounded-full bg-copper" style={{ width: `${Math.min(100, progress * 100)}%` }} />
            </div>
          )}
        </div>
      </dl>
      <p className="mt-6 border-t border-line pt-4 text-[12.5px] text-text-3">
        Launched {date(r.launch.launchedAt)} · {routeText(r)}
        {bought && <> · {bought}</>}
      </p>
    </Link>
  );
}
