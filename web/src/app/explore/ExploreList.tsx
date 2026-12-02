"use client";

import Link from "next/link";
import { useMemo, useRef, useState } from "react";
import gsap from "gsap";
import { useGSAP } from "@gsap/react";
import { LaunchCard } from "@/components/LaunchCard";
import { LaunchTable } from "@/components/LaunchTable";
import { NotDeployed, Notice, PageHead, Segmented, Select, Skeleton } from "@/components/ui";
import { useAllLaunches } from "@/lib/hooks";

type Sort = "new" | "old" | "fdv" | "price" | "fee";
const SORTS = [
  { value: "new", label: "Newest first" },
  { value: "old", label: "Oldest first" },
  { value: "fdv", label: "Fully diluted, high to low" },
  { value: "price", label: "Price, high to low" },
  { value: "fee", label: "Lowest total fee" },
] as const;

const PAGE = 24;

export default function ExploreList() {
  const { rows, deployed, isLoading, error } = useAllLaunches();
  const [q, setQ] = useState("");
  const [quote, setQuote] = useState("all");
  const [mode, setMode] = useState<"all" | "fair" | "flex">("all");
  const [sort, setSort] = useState<Sort>("new");
  const [view, setView] = useState<"cards" | "table">("cards");
  // Render a page at a time: a thousand glass cards is a heavy DOM and a long entrance animation.
  const [limit, setLimit] = useState(PAGE);
  const filters = `${q}|${quote}|${mode}|${sort}|${view}`;
  const [seen, setSeen] = useState(filters);
  if (seen !== filters) {
    setSeen(filters); // new filters start again from the first page
    setLimit(PAGE);
  }
  const list = useRef<HTMLDivElement>(null);

  const quotes = useMemo(() => [...new Set(rows.map((r) => r.quoteSymbol).filter(Boolean))] as string[], [rows]);
  const shown = useMemo(() => {
    const needle = q.trim().toLowerCase();
    const out = rows.filter((r) => {
      const hit =
        !needle ||
        r.name?.toLowerCase().includes(needle) ||
        r.symbol?.toLowerCase().includes(needle) ||
        r.launch.token.toLowerCase() === needle;
      return hit && (mode === "all" || (mode === "fair") === (r.launch.initialBuyTokens === 0n)) && (quote === "all" || r.quoteSymbol === quote);
    });
    const by: Record<Sort, (a: (typeof out)[number], b: (typeof out)[number]) => number> = {
      new: (a, b) => b.id - a.id,
      old: (a, b) => a.id - b.id,
      fdv: (a, b) => (b.fdv ?? -1) - (a.fdv ?? -1),
      price: (a, b) => (b.price ?? -1) - (a.price ?? -1),
      fee: (a, b) => a.launch.buyFeeBps + a.launch.sellFeeBps - (b.launch.buyFeeBps + b.launch.sellFeeBps),
    };
    return out.sort(by[sort]);
  }, [rows, q, mode, quote, sort]);

  const visible = shown.slice(0, limit);

  // Results settle in whenever the filter or view changes; never on every keystroke frame.
  useGSAP(
    () => {
      if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
      // Only items not yet animated, and at most ~0.6 s of stagger however many arrive.
      gsap.from("[data-item]:not([data-in])", {
        y: 24,
        opacity: 0,
        duration: 0.7,
        ease: "expo.out",
        stagger: { amount: 0.6 },
        onComplete() {
          this.targets().forEach((el: Element) => el.setAttribute("data-in", ""));
        },
      });
    },
    { scope: list, dependencies: [view, mode, quote, sort, Math.min(limit, shown.length)] },
  );

  const body = !deployed ? (
    <NotDeployed />
  ) : error ? (
    <Notice title="The ledger could not be read." tone="error">
      The Elysium RPC did not answer: {error.message.split("\n")[0]}. Retrying automatically.
    </Notice>
  ) : isLoading ? (
    <Skeleton rows={4} />
  ) : rows.length === 0 ? (
    <Notice title="No launches yet.">
      The factory is live and nothing has launched.{" "}
      <Link className="link text-text" href="/create">
        Create the first one
      </Link>
      .
    </Notice>
  ) : shown.length === 0 ? (
    <Notice title="Nothing matches.">No launch fits these filters. Clear the search or set the filters back to All.</Notice>
  ) : view === "cards" ? (
    <div className="grid gap-5 md:grid-cols-2 xl:grid-cols-3">
      {visible.map((r) => (
        <div key={r.id} data-item>
          <LaunchCard r={r} />
        </div>
      ))}
    </div>
  ) : (
    <div data-item>
      <LaunchTable rows={visible} caption="Launches" />
    </div>
  );

  return (
    <>
      <PageHead
        kicker="Explore"
        title="Every launch, on the record."
        dek="Read straight from the MOPSY factory on Elysium. Prices come from each pool's live state; nothing is cached, ranked or curated."
      />

      {/* No filters before the factory exists: there is nothing to search. */}
      {deployed && (
        <div className="glass relative z-10 mb-8 grid gap-4 rounded-[24px] p-4 sm:p-5 lg:grid-cols-[1.6fr_1fr_1fr_auto] lg:items-end">
          <label className="block">
            <span className="label">Search</span>
            <input
              className="field mt-2"
              type="search"
              placeholder="Name, symbol or token address"
              value={q}
              onChange={(e) => setQ(e.target.value)}
            />
          </label>
          <Select
            label="Quote asset"
            value={quote}
            onChange={setQuote}
            options={[{ value: "all", label: "All quote assets" }, ...quotes.map((s) => ({ value: s, label: s }))]}
          />
          <Select label="Sort" value={sort} onChange={setSort} options={SORTS} />
          <div className="flex flex-wrap items-end gap-3">
            <Segmented
              label="Creator buy"
              value={mode}
              onChange={setMode}
              options={[
                { value: "all", label: "All" },
                { value: "fair", label: "No creator buy" },
                { value: "flex", label: "Creator bought" },
              ]}
            />
            <Segmented
              label="View"
              value={view}
              onChange={setView}
              options={[
                { value: "cards", label: "Cards" },
                { value: "table", label: "Table" },
              ]}
            />
          </div>
        </div>
      )}

      {deployed && !isLoading && rows.length > 0 && (
        <p className="label mb-4" aria-live="polite">
          {shown.length} of {rows.length} launches
        </p>
      )}
      <div ref={list}>{body}</div>
      {visible.length < shown.length && (
        <div className="mt-8 flex flex-col items-center gap-2">
          <button className="btn btn-ghost" onClick={() => setLimit((l) => l + PAGE)}>
            Show {Math.min(PAGE, shown.length - visible.length)} more
          </button>
          <p className="num text-[12.5px] text-text-3">
            Showing {visible.length} of {shown.length}
          </p>
        </div>
      )}
    </>
  );
}
