import type { ReactNode } from "react";
import { formatUnits } from "viem";
import { buyCost, feeSplit, graduation, totalCostBps, type Split } from "@/lib/economics";
import { fmtNum, pct, short } from "@/lib/mopsy";
import { groupDigits } from "@/lib/supply";

const H = "HYPE";
/** Exact token amount from wei, grouped: 123,456,790,248,456.625 */
export const fmtTokens = (wei: bigint) => {
  const [i, f] = formatUnits(wei, 18).split(".");
  return groupDigits(i) + (f ? `.${f}` : "");
};

/** One cell. Pairs side by side from sm up; `wide` spans the row and closes the grid (no bottom border). */
function Item({ label, value, note, wide }: { label: string; value: ReactNode; note?: ReactNode; wide?: boolean }) {
  return (
    <div className={`border-line px-4 py-3 ${wide ? "sm:col-span-2" : "border-b sm:odd:border-r"}`}>
      <dt className="label">{label}</dt>
      <dd className="num mt-1 text-[15px] text-text [overflow-wrap:anywhere]">{value}</dd>
      {note && <dd className="mt-0.5 text-[12px] leading-snug text-text-3">{note}</dd>}
    </div>
  );
}

/**
 * The pool step's live economics, as FairLaunchFactory builds the pool: a token-only position from the opening price
 * up, so no HYPE goes in and the creator deposits nothing. FDV is a valuation of the whole supply, not pool money.
 */
export function PoolEconomics({ price, fdv, tick, split, poolBps }: { price?: number; fdv?: number; tick?: number; split?: Split; poolBps: number }) {
  const pool = split ? Number(formatUnits(split.pool, 18)) : undefined;
  const supply = split ? Number(formatUnits(split.supply, 18)) : undefined;
  const cost = (share: number) => (price !== undefined && pool && supply ? buyCost(pool, price, share * supply) : undefined);
  const c1 = cost(0.01);
  const c10 = cost(0.1);
  const hype = (n: number | undefined, d = 4) => (n === undefined ? "—" : `${fmtNum(n, d)} ${H}`);
  return (
    <section aria-labelledby="economics-title" className="grid gap-2">
      <h3 id="economics-title" className="label">
        Launch economics
      </h3>
      <dl className="grid rounded-2xl border border-line sm:grid-cols-2">
        <Item label="Opening price" value={price === undefined ? "—" : `${fmtNum(price, 6)} ${H}`} note={tick === undefined ? "per token" : `per token · start tick ${tick}`} />
        <Item label="Opening FDV" value={hype(fdv)} note="Price × total supply. A valuation, not HYPE in the pool." />
        <Item
          label="Tokens in the pool"
          value={split ? fmtTokens(split.pool) : "—"}
          note={`${pct(poolBps)} of supply, from the opening price up. Locked forever.`}
        />
        <Item label="HYPE in the pool at launch" value={`0 ${H}`} note="Tokens only at launch; buyers add HYPE." />
        <Item label="You deposit" value={`0 ${H}`} note="No HYPE, only the network fee." />
        <Item label="Market cap at launch" value={`0 ${H}`} note="Nothing circulates at launch: buys and vesting releases add to it." />
        <Item
          wide
          label="Buying from the pool, before fees"
          value={c1 === undefined ? "—" : `1% ≈ ${hype(c1)} · 10% ≈ ${hype(c10)}`}
          note="Share of total supply, along the pool's price curve. The buy fee and the 1% pool fee come on top."
        />
      </dl>
    </section>
  );
}

/**
 * Where each side's fees go, as FairLaunchHook and the locked LP charge them. The trading fee holds MOPSY's 0.4%;
 * the 1% Uniswap pool fee is separate, so the trader's total is shown too, never the tier alone.
 */
export function FeeBreakdown({ buyBps, sellBps, rewardBps, shareBps = 0 }: { buyBps: number; sellBps: number; rewardBps: number; shareBps?: number }) {
  const b = feeSplit(buyBps, rewardBps, shareBps);
  const s = feeSplit(sellBps, rewardBps, shareBps);
  const rows: [string, string, string, string?][] = [
    ["Trading fee", pct(buyBps), pct(sellBps), "Charged by the MOPSY hook, in HYPE"],
    ["MOPSY protocol", pct(b.protocol), pct(s.protocol), "Inside the trading fee, never on top"],
    ...(rewardBps > 0 ? ([["To holders", pct(b.holders), pct(s.holders), "Streamed over an hour"]] as [string, string, string, string][]) : []),
    ...(shareBps > 0 ? ([["To the share recipient", pct(b.share), pct(s.share), "Paid automatically, like your fees"]] as [string, string, string, string][]) : []),
    ["To your fee recipient", pct(b.recipient), pct(s.recipient)],
    ["Uniswap pool fee", "1%", "1%", "To your fee recipient; paid in tokens on sells"],
    ["Trader pays in total", `≈ ${pct(totalCostBps(buyBps))}`, `≈ ${pct(totalCostBps(sellBps))}`, "Before price impact"],
  ];
  return (
    <section aria-labelledby="fees-title" className="grid gap-2">
      <h3 id="fees-title" className="label">
        Where each trade&apos;s fees go
      </h3>
      <table className="w-full rounded-2xl border border-line text-[13px]">
        <thead>
          <tr className="text-text-3">
            <th scope="col" className="px-4 py-2.5 text-left font-normal">
              <span className="sr-only">Fee</span>
            </th>
            <th scope="col" className="px-3 py-2.5 text-right font-normal">
              Buy
            </th>
            <th scope="col" className="px-4 py-2.5 text-right font-normal">
              Sell
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map(([k, buy, sell, note], i) => (
            <tr key={k} className={`border-t border-line ${i === rows.length - 1 ? "font-semibold" : ""}`}>
              <th scope="row" className="px-4 py-2.5 text-left font-normal">
                <span className={i === rows.length - 1 ? "text-text" : "text-text-2"}>{k}</span>
                {note && <span className="block text-[11.5px] leading-snug text-text-3">{note}</span>}
              </th>
              <td className="num whitespace-nowrap px-3 py-2.5 text-right text-text">{buy}</td>
              <td className="num whitespace-nowrap px-4 py-2.5 text-right text-text">{sell}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

const usd = (n: number) => `$${n.toLocaleString("en-US", { maximumFractionDigits: n < 100 ? 2 : 0 })}`;

/**
 * The graduation milestone of a USD preset, on the pool as it will open. FDV is a valuation of every token at the
 * last price; the pool only ever holds the HYPE buyers paid in. Graduation moves nothing: no migration, no unlock.
 */
export function GraduationPanel({
  label,
  openUsd,
  targetUsd,
  hypeUsd,
  openFdv,
  split,
}: {
  label: string;
  openUsd: number;
  targetUsd: number;
  hypeUsd: number;
  openFdv?: number;
  split?: Split;
}) {
  const supply = split ? Number(formatUnits(split.supply, 18)) : undefined;
  const pool = split ? Number(formatUnits(split.pool, 18)) : undefined;
  const g = openFdv && supply && pool ? graduation(openFdv, targetUsd / hypeUsd, pool, supply) : undefined;
  return (
    <section aria-labelledby="graduation-title" className="grid gap-2">
      <h3 id="graduation-title" className="label">
        {label} milestone
      </h3>
      <dl className="grid rounded-2xl border border-line sm:grid-cols-2">
        <Item label="Opening FDV" value={openFdv ? `${usd(openFdv * hypeUsd)} · ${fmtNum(openFdv, 4)} ${H}` : usd(openUsd)} note="Snapped to the pool's price steps (about 2% apart)." />
        <Item label="Graduation FDV" value={`${usd(targetUsd)} · ${fmtNum(targetUsd / hypeUsd, 4)} ${H}`} note={g ? `${fmtNum(g.priceMultiple, 3)}x the opening price` : undefined} />
        <Item
          label="HYPE in the pool at graduation"
          value={g ? `${fmtNum(g.quoteInPool, 4)} ${H} · ${usd(g.quoteInPool * hypeUsd)}` : "—"}
          note="Paid in by buyers, before fees. Far below the FDV: FDV values every token, the pool holds only this."
        />
        <Item label="Pool tokens bought by then" value={g ? `${fmtNum(g.tokensSold / (pool ?? 1) * 100, 3)}%` : "—"} note="Of the tokens in the pool." />
        <Item
          wide
          label="What graduation means"
          value="A milestone, nothing moves"
          note="No migration and no unlock: the same pool keeps trading, and its liquidity stays locked forever. USD figures use HYPE at the confirmed price."
        />
      </dl>
    </section>
  );
}

function Row({ swatch, name, detail, amount, share }: { swatch: string; name: ReactNode; detail: ReactNode; amount: string; share: string }) {
  return (
    <li className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-4 gap-y-1 border-t border-line px-4 py-3 first:border-t-0">
      <span className="flex min-w-0 items-baseline gap-2 text-[14px] text-text">
        <span aria-hidden className={`h-2 w-2 shrink-0 translate-y-[-1px] rounded-full ${swatch}`} />
        <span className="min-w-0 break-words">{name}</span>
      </span>
      <span className="num text-right text-[14px] text-text [overflow-wrap:anywhere]">
        {amount}
        {share && (
          <>
            {" "}
            <span className="ml-1 text-[12px] text-text-3">{share}</span>
          </>
        )}
      </span>
      <span className="col-span-2 pl-4 text-[12px] leading-snug text-text-3">{detail}</span>
    </li>
  );
}

/** The supply split step: exactly where every token goes, as the factory computes it. */
export function SupplyBreakdown({
  split,
  poolBps,
  allocations,
}: {
  split: Split;
  poolBps: number;
  allocations: { beneficiary: string; bps: number; schedule: string }[];
}) {
  return (
    <section aria-labelledby="distribution-title" className="grid gap-2">
      <h3 id="distribution-title" className="label">
        Token distribution
      </h3>
      <ul className="rounded-2xl border border-line">
        <Row
          swatch="bg-copper"
          name="Liquidity pool"
          detail="Permanently locked LP, never withdrawable. Its 1% LP fee goes to the fee recipient; a tiny liquidity rounding remainder is burned."
          amount={fmtTokens(split.pool)}
          share={pct(poolBps)}
        />
        {allocations.map((a, i) => (
          <Row
            key={i}
            swatch="bg-silver/60"
            name={`Allocation ${i + 1}${/^0x[0-9a-fA-F]{40}$/.test(a.beneficiary) ? ` · ${short(a.beneficiary)}` : ""}`}
            detail={`${a.schedule}. Held by the vesting vault.`}
            amount={fmtTokens(split.allocations[i] ?? 0n)}
            share={pct(a.bps)}
          />
        ))}
        {split.dust > 0n && <Row swatch="bg-white/20" name="Rounding dust, burned" detail="Left by rounding each allocation down." amount={`${split.dust} wei`} share="" />}
        <li className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-4 border-t border-line px-4 py-3">
          <span className="text-[13px] text-text-2">Total supply</span>
          <span className="num text-right text-[14px] text-text [overflow-wrap:anywhere]">{fmtTokens(split.supply)}</span>
        </li>
      </ul>
    </section>
  );
}
