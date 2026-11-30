"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import { LaunchTable } from "@/components/LaunchTable";
import { NotDeployed, Notice } from "@/components/ui";
import { useAllLaunches } from "@/lib/hooks";

export default function ExploreList() {
  const { rows, deployed, isLoading, error } = useAllLaunches();
  const [q, setQ] = useState("");
  const [quote, setQuote] = useState("all");
  const [mode, setMode] = useState<"all" | "fair" | "flex">("all");

  const quotes = useMemo(() => [...new Set(rows.map((r) => r.quoteSymbol).filter(Boolean))] as string[], [rows]);
  const shown = rows.filter((r) => {
    const needle = q.trim().toLowerCase();
    const hit =
      !needle ||
      r.name?.toLowerCase().includes(needle) ||
      r.symbol?.toLowerCase().includes(needle) ||
      r.launch.token.toLowerCase() === needle;
    const m = mode === "all" || (mode === "fair") === r.launch.pureFair;
    return hit && m && (quote === "all" || r.quoteSymbol === quote);
  });

  if (!deployed) return <NotDeployed />;
  if (error)
    return (
      <Notice title="The ledger could not be read." tone="error">
        The Elysium RPC did not answer: {error.message.split("\n")[0]}. Reload to try again.
      </Notice>
    );

  return (
    <section>
      <div className="mb-6 grid gap-4 border-t border-rule-strong pt-4 sm:grid-cols-[1fr_auto_auto]">
        <label className="block">
          <span className="label">Search</span>
          <input
            className="field mt-1"
            placeholder="Name, symbol or token address"
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
        </label>
        <label className="block">
          <span className="label">Quote</span>
          <select className="field mt-1 pr-8" value={quote} onChange={(e) => setQuote(e.target.value)}>
            <option value="all">All</option>
            {quotes.map((s) => (
              <option key={s}>{s}</option>
            ))}
          </select>
        </label>
        <fieldset>
          <legend className="label">Mode</legend>
          <div className="mt-1 flex h-[43px] border-b border-rule-strong bg-paper-2 text-[13px]">
            {(["all", "fair", "flex"] as const).map((m) => (
              <button
                key={m}
                onClick={() => setMode(m)}
                aria-pressed={mode === m}
                className={`px-3 ${mode === m ? "bg-ink text-paper" : "text-ink-2 hover:text-ink"}`}
              >
                {m === "all" ? "All" : m === "fair" ? "Pure Fair" : "Flexible"}
              </button>
            ))}
          </div>
        </fieldset>
      </div>

      {isLoading ? (
        <p className="py-8 text-ink-3">Reading launches from Elysium…</p>
      ) : rows.length === 0 ? (
        <Notice title="No launches yet.">
          The factory is live and nothing has launched. <Link className="link" href="/create">Create the first one</Link>.
        </Notice>
      ) : shown.length === 0 ? (
        <Notice title="Nothing matches.">
          No launch fits these filters. Clear the search or set the filters back to All.
        </Notice>
      ) : (
        <>
          <p className="label mb-2">
            {shown.length} of {rows.length} launches
          </p>
          <LaunchTable rows={shown} caption="All launches" />
        </>
      )}
    </section>
  );
}
