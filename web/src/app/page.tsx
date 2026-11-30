import Link from "next/link";
import { Latest, QuoteAssets } from "./home-live";

// The terms every launch is bound by, and the contract that enforces each one. This is the product.
const TERMS = [
  {
    n: "I",
    title: "The supply is fixed at birth.",
    body: "Each token is minted once, in full, when it is created. There is no mint function, no owner and no transfer tax.",
    by: "LaunchToken",
  },
  {
    n: "II",
    title: "The liquidity can never leave.",
    body: "The launch position is minted straight to a locker with no withdraw, transfer or approve path. Fees can be collected; principal cannot.",
    by: "PermanentLPLocker",
  },
  {
    n: "III",
    title: "At least half goes to the pool.",
    body: "Pure Fair puts the entire supply in the pool. Flexible lets a creator keep up to half, and every share of it must be locked or vested.",
    by: "FairLaunchFactory · VestingVault",
  },
  {
    n: "IV",
    title: "Trading fees are capped in code.",
    body: "Buy and sell fees are chosen at launch, fixed for good, and can never exceed 5%. The ceiling is a constant, not a setting.",
    by: "FairLaunchHook",
  },
  {
    n: "V",
    title: "Holders can share the fees.",
    body: "A launch can send part of every trading fee to its holders, credited swap by swap, so nobody can step in just before a payout.",
    by: "FairLaunchHook · LaunchToken",
  },
];

export default function Home() {
  return (
    <>
      <section className="grid gap-10 pb-16 pt-14 md:grid-cols-12 md:pt-20">
        <div className="md:col-span-9">
          <h1 className="display settle text-[clamp(56px,10.5vw,148px)]">
            Every launch,
            <br />
            <em>on the record.</em>
          </h1>
        </div>
        <div className="flex flex-col justify-end gap-6 md:col-span-3">
          <p className="settle-2 text-[17px] text-ink-2">
            SOREYA puts a fixed-supply token straight into a Uniswap v4 pool on Elysium. No bonding curve, no
            migration. The liquidity is locked forever and every term is readable on chain.
          </p>
          <div className="settle-3 flex flex-wrap items-center gap-5">
            <Link
              href="/create"
              className="inline-flex h-11 items-center bg-vermilion px-5 text-[14px] font-medium text-paper transition-colors hover:bg-vermilion-ink"
            >
              Create a launch
            </Link>
            <Link href="/explore" className="link text-[14px] font-medium">
              Read the ledger
            </Link>
          </div>
        </div>
      </section>

      <section aria-labelledby="terms" className="border-t border-rule-strong pt-4">
        <div className="grid gap-6 md:grid-cols-12">
          <h2 id="terms" className="label md:col-span-3 md:pt-2">
            The terms
          </h2>
          <ol className="md:col-span-9">
            {TERMS.map((t) => (
              <li key={t.n} className="grid gap-x-6 gap-y-2 border-b border-rule py-6 sm:grid-cols-[3.5rem_1fr_14rem]">
                <span className="display text-[28px] italic text-ink-3">{t.n}</span>
                <div>
                  <h3 className="display text-[clamp(26px,3vw,36px)] leading-[1.05]">{t.title}</h3>
                  <p className="mt-2 max-w-[58ch] text-ink-2">{t.body}</p>
                </div>
                <p className="num text-[12.5px] text-ink-3 sm:pt-2 sm:text-right">{t.by}</p>
              </li>
            ))}
          </ol>
        </div>
      </section>

      <section aria-labelledby="modes" className="grid gap-10 py-20 md:grid-cols-12">
        <h2 id="modes" className="display text-[clamp(36px,5vw,64px)] md:col-span-5">
          Two ways to launch.
        </h2>
        <div className="grid gap-10 sm:grid-cols-2 md:col-span-7">
          <div>
            <p className="label">Pure Fair</p>
            <p className="display mt-2 text-[30px] leading-tight">The whole supply, in the pool.</p>
            <p className="mt-3 text-ink-2">
              The creator keeps nothing. Everyone, creator included, buys from the same pool at the same opening price.
            </p>
          </div>
          <div>
            <p className="label">Flexible</p>
            <p className="display mt-2 text-[30px] leading-tight">Up to half, on a schedule.</p>
            <p className="mt-3 text-ink-2">
              Up to eight allocations for the creator or a treasury, each locked until a cliff or vested in a straight
              line after it. Written once, never changed.
            </p>
          </div>
        </div>
      </section>

      <Latest />
      <QuoteAssets />
    </>
  );
}
