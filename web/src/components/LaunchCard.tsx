"use client";

import Link from "next/link";
import { liquidityText, type LaunchRow } from "@/lib/hooks";
import { GRADUATED } from "@/lib/bonding";
import { date, fmtNum, pct } from "@/lib/mopsy";

/** One launch as a glass card: identity first, then what it trades at and what it costs to trade. */
export function LaunchCard({ r }: { r: LaunchRow }) {
  return (
    <Link
      href={`/token/${r.launch.token}`}
      className="glass group block rounded-[22px] p-6 transition-[border-color,transform] duration-300 [transition-timing-function:var(--ease)] hover:-translate-y-0.5 hover:border-line-2"
    >
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0">
          <p className="display truncate text-[34px] leading-none group-hover:italic">{r.name ?? "…"}</p>
          <p className="num mt-2 text-[12.5px] text-text-3">
            {r.symbol} · No. {String(r.id + 1).padStart(3, "0")}
          </p>
        </div>
        <span className="label shrink-0 pt-1">{r.launch.initialBuyTokens > 0n ? "Creator bought" : "No creator buy"}</span>
      </div>
      <dl className="mt-8 grid grid-cols-2 gap-x-6 gap-y-4 text-[13px]">
        <div>
          <dt className="text-text-3">Price</dt>
          <dd className="num mt-0.5 text-[15px]">
            {r.price !== undefined ? fmtNum(r.price, 4) : "…"} <span className="text-text-3">{r.quoteSymbol}</span>
          </dd>
        </div>
        <div>
          <dt className="text-text-3">Fully diluted</dt>
          <dd className="num mt-0.5 text-[15px]">
            {r.fdv !== undefined ? fmtNum(r.fdv, 3) : "…"} <span className="text-text-3">{r.quoteSymbol}</span>
          </dd>
        </div>
        <div>
          <dt className="text-text-3">Buy / sell fee</dt>
          <dd className="num mt-0.5">
            {pct(r.launch.buyFeeBps)} / {pct(r.launch.sellFeeBps)} <span className="text-text-3">{r.launch.bonding && r.sale?.state !== GRADUATED ? "curve" : "+1% pool"}</span>
          </dd>
        </div>
        <div>
          <dt className="text-text-3">Liquidity locked</dt>
          <dd className="num mt-0.5">{liquidityText(r)}</dd>
        </div>
      </dl>
      <p className="mt-6 border-t border-line pt-4 text-[12.5px] text-text-3">
        Launched {date(r.launch.launchedAt)}
        {r.launch.rewardBps > 0 && <> · {pct(r.launch.rewardBps)} of the creator fee to holders</>}
      </p>
    </Link>
  );
}
