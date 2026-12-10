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
/** The diagram's three destinations: where each sits and which example route's parts it receives. */
const DESTS = [
  { key: "Holders", label: "Holders", y: 200 },
  { key: "GitHub account", label: "GitHub", y: 300 },
  { key: "Creator wallet", label: "Creator", y: 360 },
] as const;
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
  // This destination's share of the distributable part under the chosen route (0 when it gets nothing).
  const share = (name: string) => ROUTES[route].parts.find(([n]) => n === name)?.[1] ?? 0;

  return (
    <div className="grid gap-10 lg:grid-cols-12">
      {/* The routing diagram: desktop draws curved hairlines, phones stack it vertically. */}
      <figure className="lg:col-span-7" aria-labelledby="fee-flow-caption">
        <svg viewBox="0 0 640 400" className="hidden w-full md:block" role="img" aria-labelledby="fee-flow-caption">
          <g fill="none" strokeWidth="1.25" strokeLinecap="round">
            <path data-flow-path d="M120 190 C 210 190, 210 80, 300 80" className="stroke-line-2" />
            <path data-flow-path d="M120 190 C 210 190, 210 300, 300 300" className="stroke-copper" />
            {DESTS.map((d) => (
              <path
                key={d.key}
                data-flow-path
                d={`M420 300 C 480 300, 480 ${d.y}, 540 ${d.y}`}
                className={`transition-[stroke] duration-500 ${share(d.key) ? "stroke-copper" : "stroke-line"}`}
              />
            ))}
          </g>
          <g className="fill-text" fontFamily="var(--font-cormorant), Georgia, serif">
            <text data-flow-node x="0" y="186" fontSize="26">Trade</text>
            <text data-flow-node x="306" y="76" fontSize="22">MOPSY</text>
            <text data-flow-node x="306" y="296" fontSize="22">Distributable</text>
            {DESTS.map((d) => (
              <text key={d.key} data-flow-node x="546" y={d.y - 4} fontSize="19" className={`transition-[fill] duration-500 ${share(d.key) ? "fill-text" : "fill-text-3/40"}`}>
                {d.label}
              </text>
            ))}
          </g>
          <g fontSize="12">
            <text data-flow-node x="0" y="210" className="fill-copper-hi/70">
              {t / 100}% tier selected
            </text>
            <text data-flow-node x="306" y="98" className="fill-text-3">
              0.4% · {num(protocol)} HYPE
            </text>
            <text data-flow-node x="306" y="318" className="fill-copper-hi/70">
              {num(distributable)} HYPE
            </text>
            <text data-flow-node x="306" y="334" className="fill-text-3">
              one or two destinations
            </text>
          </g>
          <g fontSize="12" fontFamily="var(--font-plex-mono), monospace" className="fill-copper-hi">
            {DESTS.map((d) =>
              share(d.key) ? (
                <text key={d.key} x="546" y={d.y + 16}>
                  {num(distributable * share(d.key))} HYPE
                </text>
              ) : null,
            )}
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
        <dl className="mt-7 divide-y divide-line text-[14px]" aria-live="polite">
          <div className="flex justify-between gap-4 py-3">
            <dt className="text-text-2">Protocol fee · MOPSY</dt>
            <dd className="num">{num(protocol)}</dd>
          </div>
          <div className="flex justify-between gap-4 py-3">
            <dt className="text-text-2">Distributable</dt>
            <dd className="num">{num(distributable)}</dd>
          </div>
          {ROUTES[route].parts.map(([name, share]) => (
            <div key={name} className="flex justify-between gap-4 py-2 pl-4 text-[13px]">
              <dt className="flex items-center gap-2.5 text-text-2">
                <span aria-hidden="true" className="size-1.5 rounded-full bg-copper" />
                {name}
              </dt>
              <dd className="num text-text-2">{num(distributable * share)}</dd>
            </div>
          ))}
          <div className="flex justify-between gap-4 py-3">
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
