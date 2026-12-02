import { HYPE_MARKET } from "@/lib/chain";

/**
 * Neutral HYPE token mark in MOPSY's own colours: a ring with an "H". Hyper Foundation's blob logo and brand colours
 * are deliberately not used: its guidelines forbid altering the logo or combining it into another mark without
 * written permission, and MOPSY has none (docs/DEPLOYMENT.md, "Third-party marks").
 */
export function HypeMark({ size = 24 }: { size?: number }) {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} aria-hidden className="shrink-0 text-text">
      <circle cx="12" cy="12" r="11.25" fill="currentColor" fillOpacity="0.08" stroke="currentColor" strokeOpacity="0.28" strokeWidth="1.5" />
      <path d="M8.6 7.6v8.8M15.4 7.6v8.8M8.6 12h6.8" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" />
    </svg>
  );
}

/**
 * Step 02 market: one compact row, laid out like a selector (mark, ticker, name). V1 has a single market, so it is a
 * read-only row with no menu or chevron; it becomes a real selector once there is something to choose.
 */
export function MarketField({ error }: { error?: string }) {
  return (
    <div>
      <span id="market-label" className="label">
        Paired with
      </span>
      <div
        role="group"
        aria-labelledby="market-label"
        aria-describedby="market-note"
        className={`mt-2 flex h-[46px] items-center gap-3 rounded-[12px] border bg-white/[0.035] px-3.5 ${error ? "border-down" : "border-line"}`}
      >
        <HypeMark />
        <span className="text-[15px] font-semibold text-text">{HYPE_MARKET.symbol}</span>
        <span className="min-w-0 truncate text-[14px] text-text-3">{HYPE_MARKET.name}</span>
      </div>
      <p id="market-note" className={`mt-1.5 text-[12.5px] ${error ? "text-down" : "text-text-3"}`}>
        {error ?? "The only market at launch. The pool holds it as WHYPE, wrapped 1:1 from HYPE."}
      </p>
    </div>
  );
}
