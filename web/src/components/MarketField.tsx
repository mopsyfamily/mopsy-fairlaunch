import { HYPE_MARKET } from "@/lib/chain";

/** Round token mark in Hyperliquid's mint, with an "H" drawn in strokes so it renders the same everywhere. */
function HypeMark() {
  return (
    <svg viewBox="0 0 24 24" width="24" height="24" aria-hidden className="shrink-0">
      <circle cx="12" cy="12" r="12" fill="#97FCE4" />
      <path d="M8.2 7.2v9.6M15.8 7.2v9.6M8.2 12h7.6" stroke="#072723" strokeWidth="2.2" strokeLinecap="round" />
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
