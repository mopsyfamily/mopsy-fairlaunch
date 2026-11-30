"use client";

import Link from "next/link";
import type { LaunchRow } from "@/lib/hooks";
import { date, fmtNum, pct } from "@/lib/soreya";

/** The ledger: one row per launch, the deciding facts first (what it is, what it trades at, what it costs to trade). */
export function LaunchTable({ rows, caption }: { rows: LaunchRow[]; caption: string }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[760px] border-collapse text-left">
        <caption className="sr-only">{caption}</caption>
        <thead>
          <tr className="label border-b border-rule-strong">
            <th className="py-2 pr-4 font-medium">No.</th>
            <th className="py-2 pr-4 font-medium">Token</th>
            <th className="py-2 pr-4 text-right font-medium">Price</th>
            <th className="py-2 pr-4 text-right font-medium">Fully diluted</th>
            <th className="py-2 pr-4 text-right font-medium">Buy / sell fee</th>
            <th className="py-2 pr-4 text-right font-medium">In pool</th>
            <th className="py-2 text-right font-medium">Launched</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.id} className="group border-b border-rule transition-colors hover:bg-paper-2">
              <td className="num py-4 pr-4 align-top text-ink-3">{String(r.id + 1).padStart(3, "0")}</td>
              <td className="py-3 pr-4">
                <Link href={`/token/${r.launch.token}`} className="block">
                  <span className="display text-[24px] leading-tight group-hover:italic">{r.name ?? "…"}</span>
                  <span className="num ml-2 text-[13px] text-ink-3">{r.symbol}</span>
                </Link>
              </td>
              <td className="num py-4 pr-4 text-right align-top">
                {r.price !== undefined ? fmtNum(r.price, 4) : "…"} <span className="text-ink-3">{r.quoteSymbol}</span>
              </td>
              <td className="num py-4 pr-4 text-right align-top">
                {r.fdv !== undefined ? fmtNum(r.fdv, 2) : "…"} <span className="text-ink-3">{r.quoteSymbol}</span>
              </td>
              <td className="num py-4 pr-4 text-right align-top">
                {pct(r.launch.buyFeeBps)} / {pct(r.launch.sellFeeBps)}
              </td>
              <td className="py-4 pr-4 text-right align-top">
                {r.launch.pureFair ? "All supply" : <span className="num">{pct(r.launch.liquidityBps)}</span>}
              </td>
              <td className="num py-4 text-right align-top text-ink-2">{date(r.launch.launchedAt)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
