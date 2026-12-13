"use client";

import Link from "next/link";
import { useMemo, useRef, useState } from "react";
import gsap from "gsap";
import { useGSAP } from "@gsap/react";
import { LaunchCard } from "@/components/LaunchCard";
import { LaunchTable } from "@/components/LaunchTable";
import { CardGridSkeleton, NotDeployed, Notice, PageHead, Segmented, Select } from "@/components/ui";
import { launchMode, usePublicLaunches, type LaunchRow } from "@/lib/hooks";

type Sort = "new" | "old" | "fdv" | "price" | "fee";
const SORTS = [
  { value: "new", label: "Newest first" },
  { value: "old", label: "Oldest first" },
  { value: "fdv", label: "Fully diluted, high to low" },
  { value: "price", label: "Price, high to low" },
  { value: "fee", label: "Lowest total fee" },
] as const;

const PAGE = 24;
const inHype = (r: LaunchRow, v: number | undefined) => (v !== undefined && r.quoteHype !== undefined ? v * r.quoteHype : -1);

export default function ExploreList() {
  const { rows, deployed, isLoading, error } = usePublicLaunches();
  const [q, setQ] = useState("");
  const [mode, setMode] = useState<"all" | "direct" | "curve" | "graduated">("all");
  const [sort, setSort] = useState<Sort>("new");
  const [view, setView] = useState<"cards" | "table">("cards");
  // Render a page at a time: a thousand glass cards is a heavy DOM and a long entrance animation.
  const [limit, setLimit] = useState(PAGE);
  const filters = `${q}|${mode}|${sort}|${view}`;
  const [seen, setSeen] = useState(filters);
  if (seen !== filters) {
    setSeen(filters); // new filters start again from the first page
    setLimit(PAGE);
  }
  const list = useRef<HTMLDivElement>(null);

  const shown = useMemo(() => {
    const needle = q.trim().toLowerCase();
    const out = rows.filter((r) => {
      const hit =
        !needle ||
        r.name?.toLowerCase().includes(needle) ||
        r.symbol?.toLowerCase().includes(needle) ||
        r.launch.token.toLowerCase() === needle;
      const m = launchMode(r);
      const modeHit = mode === "all" || (mode === "direct" ? m === "Direct" : mode === "curve" ? m === "Bonding" || m === "Graduating" : m === "Graduated");
      return hit && modeHit;
    });
    const by: Record<Sort, (a: (typeof out)[number], b: (typeof out)[number]) => number> = {
      // Both factories, so by launch time (ids are per factory); values in HYPE, so MOPSY pairs compare with HYPE pairs.
      new: (a, b) => Number(b.launch.launchedAt - a.launch.launchedAt) || b.id - a.id,
      old: (a, b) => Number(a.launch.launchedAt - b.launch.launchedAt) || a.id - b.id,
      fdv: (a, b) => inHype(b, b.fdv) - inHype(a, a.fdv),
      price: (a, b) => inHype(b, b.price) - inHype(a, a.price),
      fee: (a, b) => a.launch.buyFeeBps + a.launch.sellFeeBps - (b.launch.buyFeeBps + b.launch.sellFeeBps),
    };
    return out.sort(by[sort]);
  }, [rows, q, mode, sort]);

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
    { scope: list, dependencies: [view, mode, sort, Math.min(limit, shown.length)] },
  );

  const body = !deployed ? (
    <NotDeployed />
  ) : error ? (
    <Notice title="The ledger could not be read." tone="error">
      The Elysium RPC did not answer: {error.message.split("\n")[0]}. Retrying automatically.
    </Notice>
  ) : isLoading ? (
    <CardGridSkeleton count={6} />
  ) : rows.length === 0 ? (
    <Notice title="No launches yet.">
      The factory is live.{" "}
      <Link className="link text-text" href="/create">
        Create the first one
      </Link>
      .
    </Notice>
  ) : shown.length === 0 ? (
    <Notice title="Nothing matches.">
      <p>No launch fits these filters. Clear the search or set the filters back to All.</p>
      <button
        type="button"
        className="btn btn-ghost mt-5 h-10"
        onClick={() => {
          setQ("");
          setMode("all");
        }}
      >
        Reset filters
      </button>
    </Notice>
  ) : view === "cards" ? (
    <div className="grid gap-5 md:grid-cols-2 xl:grid-cols-3">
      {visible.map((r) => (
        <div key={r.key} data-item>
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
        dek="Read straight from the MOPSY factory on Elysium. Prices come live from each pool or curve; nothing is cached, ranked or curated."
      />

      {/* No filters before the factory exists: there is nothing to search. */}
      {deployed && (
        <div className="glass relative z-10 mb-8 grid gap-4 rounded-[24px] p-4 sm:p-5 lg:grid-cols-[1.6fr_1fr_auto] lg:items-end">
          <label className="block">
            <span className="label">Search</span>
            <div className="relative mt-2">
              <svg
                aria-hidden="true"
                viewBox="0 0 24 24"
                width="16"
                height="16"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.75"
                strokeLinecap="round"
                strokeLinejoin="round"
                className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-text-3"
              >
                <circle cx="11" cy="11" r="7" />
                <path d="m20 20-3.5-3.5" />
              </svg>
              <input
                className="field pl-10"
                type="search"
                placeholder="Name, symbol or token address"
                value={q}
                onChange={(e) => setQ(e.target.value)}
              />
            </div>
          </label>
          <Select label="Sort" value={sort} onChange={setSort} options={SORTS} />
          <div className="flex flex-wrap items-end gap-3">
            <Segmented
              label="Launch mode"
              value={mode}
              onChange={setMode}
              options={[
                { value: "all", label: "All" },
                { value: "direct", label: "Direct" },
                { value: "curve", label: "On the curve" },
                { value: "graduated", label: "Graduated" },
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
