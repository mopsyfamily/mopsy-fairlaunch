import { HYPE_MARKET } from "@/lib/chain";

/**
 * HYPE token mark: Hyperliquid's official blob (brand kit, "Hyperliquid SVG format", Hyperliquid_Blob_Green.svg,
 * path copied verbatim) in the brand mint, on the brand's dark green as a round token icon. Hyper Foundation owns
 * the HYPE and HYPERLIQUID marks and the blob logo; see hyperliquid.gitbook.io/hyperliquid-docs/brand-kit.
 */
export function HypeMark({ size = 24 }: { size?: number }) {
  return (
    <svg viewBox="0 0 200 200" width={size} height={size} aria-hidden className="shrink-0">
      <circle cx="100" cy="100" r="100" fill="#011916" />
      <path
        fill="#97fce4"
        d="M175.11589,99.27891c0,49.46366-30.3687,65.33789-46.47302,51.30413-13.11357-11.5031-17.02471-35.88989-36.81018-38.42055-25.07698-2.99085-27.37764,30.36839-43.94216,30.36839-19.3254,0-23.00642-27.83773-23.00642-42.33179,0-14.72405,4.14115-34.73961,20.47565-34.73961,19.09528,0,20.24566,28.75802,44.17226,27.14754,23.69661-1.61047,24.1567-31.51877,39.80103-44.17224,13.57335-11.27313,45.78283.69019,45.78283,50.84413Z"
      />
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
