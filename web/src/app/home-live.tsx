"use client";

import Link from "next/link";
import { LaunchTable } from "@/components/LaunchTable";
import { NotDeployed, Notice } from "@/components/ui";
import { useAllLaunches, useQuoteAssets } from "@/lib/hooks";
import { explorer } from "@/lib/chain";

export function Latest() {
  const { rows, deployed, isLoading, error } = useAllLaunches();
  return (
    <section aria-labelledby="latest" className="border-t border-rule-strong pt-4">
      <div className="mb-6 flex items-baseline justify-between">
        <h2 id="latest" className="label">
          Latest from the ledger
        </h2>
        {deployed && (
          <Link href="/explore" className="link text-[13px]">
            All launches
          </Link>
        )}
      </div>
      {!deployed ? (
        <NotDeployed />
      ) : error ? (
        <Notice title="The ledger could not be read." tone="error">
          The Elysium RPC did not answer: {error.message.split("\n")[0]}. Reload to try again.
        </Notice>
      ) : isLoading ? (
        <p className="py-8 text-ink-3">Reading launches from Elysium…</p>
      ) : rows.length === 0 ? (
        <Notice title="No launches yet.">
          The factory is live and empty. <Link className="link" href="/create">Create the first launch</Link>.
        </Notice>
      ) : (
        <LaunchTable rows={rows.slice(0, 5)} caption="Latest launches" />
      )}
    </section>
  );
}

export function QuoteAssets() {
  const { assets } = useQuoteAssets();
  return (
    <section aria-labelledby="quotes" className="mt-20 grid gap-6 border-t border-rule-strong pt-4 md:grid-cols-12">
      <h2 id="quotes" className="label md:col-span-3 md:pt-2">
        What tokens trade against
      </h2>
      <div className="md:col-span-9">
        <ul className="grid gap-x-8 sm:grid-cols-2">
          {assets.map((a) => (
            <li key={a.address} className="flex items-baseline justify-between gap-4 border-b border-rule py-3">
              <span className="display text-[24px]">{a.symbol ?? "…"}</span>
              <span className="text-right text-[13px]">
                <a className="num link text-ink-2" href={explorer("token", a.address)} target="_blank" rel="noreferrer">
                  {a.address.slice(0, 8)}…{a.address.slice(-4)}
                </a>
                {a.allowed === false && <span className="ml-2 text-ink-3">not enabled</span>}
              </span>
            </li>
          ))}
        </ul>
        <p className="mt-4 max-w-[60ch] text-[13.5px] text-ink-3">
          WHYPE and Kinetiq&apos;s staked HYPE tokens, read live from Elysium. Tokenized stocks (xStocks) are not deployed
          on Elysium yet; they will be added on chain once their issuer contracts exist and are verified.
        </p>
      </div>
    </section>
  );
}
