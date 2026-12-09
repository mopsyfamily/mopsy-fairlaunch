"use client";

import { useState } from "react";
import { Segmented } from "@/components/ui";
import { PROTOCOL_FEE_BPS } from "@/lib/economics";

/** Fee tiers the hook accepts for each side (FairLaunchHook): exactly one of these. */
const TIERS = ["100", "200", "300", "500"] as const;
type Tier = (typeof TIERS)[number];
type Route = "holders" | "split" | "creator";
const ROUTES: Record<Route, { label: string; parts: [string, number][] }> = {
  holders: { label: "Holders", parts: [["Holders", 1]] },
  split: { label: "Holders + GitHub", parts: [["Holders", 0.5], ["GitHub account", 0.5]] },
  creator: { label: "Creator", parts: [["Creator wallet", 1]] },
};
const TRADE = 100; // HYPE, the worked example's trade size
const num = (n: number) => n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/**
 * Where a trade's fees go, drawn as one routing diagram plus a worked example. Every figure is arithmetic on protocol
 * constants for an example trade: nothing here is read from the chain or presented as activity.
 */
export function FeeFlow() {
  const [tier, setTier] = useState<Tier>("300");
  const [route, setRoute] = useState<Route>("split");
  const t = Number(tier);
  const protocol = (TRADE * PROTOCOL_FEE_BPS) / 10_000;
  const distributable = (TRADE * (t - PROTOCOL_FEE_BPS)) / 10_000;
  // In the pool the hook's fee comes off the input first, then Uniswap's 1% LP fee on what is left.
  const pool = (TRADE - (TRADE * t) / 10_000) * 0.01;

  return (
    <div className="grid gap-10 lg:grid-cols-12">
      {/* The routing diagram: desktop draws curved hairlines, phones stack it vertically. */}
      <figure className="lg:col-span-7" aria-labelledby="fee-flow-caption">
        <svg viewBox="0 0 640 380" className="hidden w-full md:block" role="img" aria-labelledby="fee-flow-caption">
          <g fill="none" strokeWidth="1.25" strokeLinecap="round">
            <path data-flow-path d="M120 190 C 210 190, 210 80, 300 80" className="stroke-line-2" />
            <path data-flow-path d="M120 190 C 210 190, 210 300, 300 300" className="stroke-copper" />
            <path data-flow-path d="M420 300 C 480 300, 480 200, 540 200" className="stroke-copper" />
            <path data-flow-path d="M420 300 C 480 300, 480 300, 540 300" className="stroke-copper" />
            <path data-flow-path d="M420 300 C 480 300, 480 360, 540 360" className="stroke-copper" />
          </g>
          <g className="fill-text" fontFamily="var(--font-cormorant), Georgia, serif">
            <text data-flow-node x="0" y="186" fontSize="26">Trade</text>
            <text data-flow-node x="306" y="76" fontSize="22">MOPSY</text>
            <text data-flow-node x="306" y="296" fontSize="22">Distributable</text>
            <text data-flow-node x="546" y="196" fontSize="19">Holders</text>
            <text data-flow-node x="546" y="296" fontSize="19">GitHub</text>
            <text data-flow-node x="546" y="356" fontSize="19">Creator</text>
          </g>
          <g className="fill-text-3" fontSize="12">
            <text data-flow-node x="0" y="210">your tier: 1, 2, 3 or 5%</text>
            <text data-flow-node x="306" y="98">0.4%, inside the tier</text>
            <text data-flow-node x="306" y="318">tier − 0.4%</text>
            <text data-flow-node x="306" y="334">one or two destinations</text>
          </g>
        </svg>
        <ol className="grid gap-5 border-l border-line-2 pl-5 md:hidden">
          <li>
            <p className="display text-[24px] leading-tight">Trade</p>
            <p className="text-[13px] text-text-3">Your tier: 1, 2, 3 or 5% per side</p>
          </li>
          <li>
            <p className="display text-[22px] leading-tight">MOPSY · 0.4%</p>
            <p className="text-[13px] text-text-3">Inside the tier, never on top</p>
          </li>
          <li>
            <p className="display text-[22px] leading-tight">Distributable · tier − 0.4%</p>
            <p className="text-[13px] text-text-3">To holders, a GitHub account or the creator wallet: one or two of them</p>
          </li>
        </ol>
        <figcaption id="fee-flow-caption" className="sr-only">
          Each trade pays the launch&apos;s fee tier. MOPSY takes 0.4% of the trade inside the tier. The rest of the tier is
          distributable and goes to the destinations the creator chose at launch: holders, a GitHub account or the creator wallet,
          one or two of them.
        </figcaption>
      </figure>

      {/* Worked example: constants only, labelled as an example. */}
      <div className="glass rounded-[28px] p-7 lg:col-span-5">
        <p className="label">Example · a {TRADE} HYPE trade</p>
        <div className="mt-5 grid gap-4">
          <Segmented label="Fee tier" value={tier} onChange={setTier} options={TIERS.map((v) => ({ value: v, label: `${Number(v) / 100}%` }))} touch />
          <Segmented label="Distributable goes to" value={route} onChange={setRoute} options={(Object.keys(ROUTES) as Route[]).map((k) => ({ value: k, label: ROUTES[k].label }))} touch />
        </div>
        <dl className="mt-6 divide-y divide-line text-[14px]" aria-live="polite">
          <div className="flex justify-between gap-4 py-2.5">
            <dt className="text-text-2">Protocol fee · MOPSY</dt>
            <dd className="num">{num(protocol)}</dd>
          </div>
          <div className="flex justify-between gap-4 py-2.5">
            <dt className="text-text-2">Distributable</dt>
            <dd className="num">{num(distributable)}</dd>
          </div>
          {ROUTES[route].parts.map(([name, share]) => (
            <div key={name} className="flex justify-between gap-4 py-2 pl-4 text-[13px]">
              <dt className="text-text-3">→ {name}</dt>
              <dd className="num text-text-2">{num(distributable * share)}</dd>
            </div>
          ))}
          <div className="flex justify-between gap-4 py-2.5">
            <dt className="text-text-2">
              Pool fee · MOPSY <span className="block text-[12px] text-text-3">In the pool only: not on the curve</span>
            </dt>
            <dd className="num">≈ {num(pool)}</dd>
          </div>
        </dl>
        <p className="mt-4 text-[12px] text-text-3">HYPE, before price impact. The tier and its destinations are fixed at launch.</p>
      </div>
    </div>
  );
}
