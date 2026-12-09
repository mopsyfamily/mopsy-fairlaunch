"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { PageHead } from "@/components/ui";
import Holdings from "./Holdings";
import MyLaunches from "./MyLaunches";

const TABS = [
  { key: "holdings", label: "Holdings", href: "/portfolio" },
  { key: "launches", label: "My launches", href: "/portfolio?tab=launches" },
] as const;

/** Portfolio with its two tabs, Holdings and My launches; the tab lives in the URL (?tab=launches) so it can be linked. */
export default function PortfolioView() {
  const tab = useSearchParams().get("tab") === "launches" ? "launches" : "holdings";
  return (
    <div className="min-h-[80vh]">
      <PageHead
        kicker="Portfolio"
        title={tab === "launches" ? "What you started." : "What you hold."}
        dek={
          tab === "launches" ? (
            "Launches created by the connected wallet, and launches that send their fees to it."
          ) : (
            <>
              Balances in MOPSY launches at each pool or curve&apos;s live price, holder rewards waiting to be claimed, and anything
              vesting to you. Fees sent to a GitHub account are claimed on{" "}
              <Link className="link text-text" href="/claim">
                Claim
              </Link>
              .
            </>
          )
        }
      >
        {tab === "launches" && (
          <Link href="/create" className="btn btn-primary">
            Create a launch
          </Link>
        )}
      </PageHead>
      <nav aria-label="Portfolio" className="mb-10 inline-flex rounded-full border border-line bg-white/[0.03] p-1">
        {TABS.map((t) => (
          <Link
            key={t.key}
            href={t.href}
            aria-current={tab === t.key ? "page" : undefined}
            className={`flex h-11 items-center rounded-full px-5 text-[13px] font-semibold transition-colors duration-200 sm:h-10 ${
              tab === t.key ? "bg-text text-void" : "text-text-2 hover:text-text"
            }`}
          >
            {t.label}
          </Link>
        ))}
      </nav>
      {tab === "launches" ? <MyLaunches /> : <Holdings />}
    </div>
  );
}
