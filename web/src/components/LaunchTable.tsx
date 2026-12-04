"use client";

import Link from "next/link";
import { liquidityText, type LaunchRow } from "@/lib/hooks";
import { date, fmtNum, pct } from "@/lib/mopsy";

/** Dense view: one row per launch, the deciding facts first. Scrolls sideways inside its glass on small screens. */
export function LaunchTable({ rows, caption }: { rows: LaunchRow[]; caption: string }) {
  return (
    <div className="glass overflow-x-auto rounded-[22px]">
      <table className="w-full min-w-[820px] border-collapse text-left">
        <caption className="sr-only">{caption}</caption>
        <thead>
          <tr className="label border-b border-line">
            <th scope="col" className="px-6 py-4 font-semibold">Token</th>
            <th scope="col" className="px-4 py-4 text-right font-semibold">Price</th>
            <th scope="col" className="px-4 py-4 text-right font-semibold">Fully diluted</th>
            <th scope="col" className="px-4 py-4 text-right font-semibold">
              Buy / sell fee <span className="font-normal text-text-3">+1% pool</span>
            </th>
            <th scope="col" className="px-4 py-4 text-right font-semibold">Locked</th>
            <th scope="col" className="px-6 py-4 text-right font-semibold">Launched</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.id} className="group border-b border-line last:border-0 transition-colors hover:bg-white/[0.035]">
              <td className="px-6 py-4">
                <Link href={`/token/${r.launch.token}`} className="flex items-baseline gap-3">
                  <span className="display text-[24px] leading-tight group-hover:italic">{r.name ?? "…"}</span>
                  <span className="num text-[12px] text-text-3">{r.symbol}</span>
                </Link>
              </td>
              <td className="num px-4 py-4 text-right">
                {r.price !== undefined ? fmtNum(r.price, 4) : "…"} <span className="text-text-3">{r.quoteSymbol}</span>
              </td>
              <td className="num px-4 py-4 text-right">
                {r.fdv !== undefined ? fmtNum(r.fdv, 3) : "…"} <span className="text-text-3">{r.quoteSymbol}</span>
              </td>
              <td className="num px-4 py-4 text-right">
                {pct(r.launch.buyFeeBps)} / {pct(r.launch.sellFeeBps)}
              </td>
              <td className="num px-4 py-4 text-right">{liquidityText(r)}</td>
              <td className="num px-6 py-4 text-right text-text-2">{date(r.launch.launchedAt)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
