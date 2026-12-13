"use client";

import dynamic from "next/dynamic";
import Link from "next/link";
import { useRef } from "react";
import gsap from "gsap";
import { ScrollTrigger } from "gsap/ScrollTrigger";
import { useGSAP } from "@gsap/react";
import { FeeFlow } from "@/components/FeeFlow";
import { LaunchCard } from "@/components/LaunchCard";
import { CardGridSkeleton, NotDeployed, Notice, Words, useMagnetic } from "@/components/ui";
import { atmosphere, core } from "@/lib/atmosphere";
import { FACTORY_V3, HYPE_MARKET, MOPSY_MARKET, explorer } from "@/lib/chain";
import { HypeMark } from "@/components/MarketField";
import { useHydrated, usePublicLaunches } from "@/lib/hooks";

gsap.registerPlugin(ScrollTrigger, useGSAP);

const MopsyCore = dynamic(() => import("@/components/MopsyCore"), { ssr: false });

const MANIFESTO =
  "A launch should be a fact, not a promise. MOPSY writes the supply, the price, the fees and the lock into contracts that nobody, including us, can change after launch.";

const TERMS = [
  ["The supply is fixed at birth.", "Minted once, in full. No mint function, no owner, no transfer tax.", "LaunchToken"],
  ["The liquidity can never leave.", "Minted straight to a locker with no withdraw, transfer or approve path.", "ProtocolLPLocker"],
  ["No free tokens.", "Direct puts 100% of the supply in the pool. Bonding puts 100% on the curve, then everything it raised plus the rest of the supply into the pool. Creators buy like anyone, up to 10%, and can lock what they buy.", "FairLaunchFactory"],
  ["Fees are fixed in code.", "Free to launch. Creators pick 1%, 2%, 3% or 5% for buys and for sells, with MOPSY's 0.4% inside it. In the pool, Uniswap's 1% is separate and goes to MOPSY; the curve has none.", "FairLaunchHook"],
  ["Holders share as they hold.", "Each fee's holder share streams over an hour, so nobody can step in just before a payout.", "LaunchToken"],
] as const;

const MODES = [
  {
    key: "direct",
    kicker: "Direct",
    title: "Straight into the pool.",
    body: "The whole supply goes into a Uniswap v4 position that starts at the opening price you choose, locked forever in the same transaction. Trading starts at once; each trade pays your fee tier plus the pool's 1%.",
    facts: [
      ["Supply", "You choose"],
      ["Opening price", "You choose"],
      ["Locked", "100%, at launch"],
    ],
  },
  {
    key: "bonding",
    kicker: "Bonding curve",
    title: "Build momentum. Graduate to liquidity.",
    body: "One billion tokens start on the MOPSY curve at a $3,000 market cap. Each buy raises the price and each sell lowers it, along one fixed curve. On the curve you pay only your fee tier: no pool fee.",
    facts: [
      ["Supply", "1,000,000,000"],
      ["Start", "$3,000 cap"],
      ["Graduates", "at 50/3 of it"],
    ],
  },
] as const;

const FEE_KINDS = [
  ["Protocol fee · 0.4%", "MOPSY's share of every trade, taken inside the tier, never added on top. It goes to the MOPSY treasury."],
  ["Distributable · tier − 0.4%", "The rest of the tier: to holders (streamed over an hour, by balance and time held), a GitHub account bound at launch, or the creator wallet. Fixed forever."],
  ["Pool fee · 1%", "Uniswap's LP fee on the locked position. Charged only in the pool, on Direct launches and after graduation, never on the curve. It goes to MOPSY, not the creator."],
] as const;

function TermIcon({ index }: { index: number }) {
  const common = {
    viewBox: "0 0 24 24",
    width: 18,
    height: 18,
    fill: "none",
    stroke: "currentColor",
    strokeWidth: 1.5,
    strokeLinecap: "round" as const,
    strokeLinejoin: "round" as const,
    "aria-hidden": true,
  };
  switch (index) {
    case 0: // Supply fixed at birth: sealed coin
      return (
        <svg {...common}>
          <circle cx="12" cy="12" r="9" />
          <circle cx="12" cy="12" r="4" />
          <path d="M12 3v5M12 16v5" />
        </svg>
      );
    case 1: // Liquidity can never leave: closed padlock
      return (
        <svg {...common}>
          <rect x="5" y="11" width="14" height="10" rx="2" />
          <path d="M8 11V7a4 4 0 0 1 8 0v4" />
        </svg>
      );
    case 2: // No free tokens: balanced scale
      return (
        <svg {...common}>
          <path d="M12 4v16M7 20h10M5 8h14" />
          <path d="M5 8l-2.5 5h5L5 8ZM19 8l-2.5 5h5L19 8Z" />
        </svg>
      );
    case 3: // Fees fixed in code: code brackets
      return (
        <svg {...common}>
          <path d="M8 7l-5 5 5 5M16 7l5 5-5 5M13.5 5l-3 14" />
        </svg>
      );
    default: // Holders share as they hold: streaming clock
      return (
        <svg {...common}>
          <circle cx="12" cy="12" r="9" />
          <path d="M12 7v5l3.5 2" />
        </svg>
      );
  }
}

function MagneticLink({ href, children, primary }: { href: string; children: React.ReactNode; primary?: boolean }) {
  const ref = useMagnetic<HTMLAnchorElement>(0.22);
  return (
    <Link ref={ref} href={href} className={`btn ${primary ? "btn-primary" : "btn-ghost"} h-12 px-7`}>
      {children}
    </Link>
  );
}

function Latest() {
  const { rows, deployed, isLoading, error } = usePublicLaunches(6); // the landing shows the latest six
  const hydrated = useHydrated();
  if (!deployed) return <NotDeployed />;
  if (!hydrated) return <CardGridSkeleton count={3} />;
  if (error)
    return (
      <Notice title="The ledger could not be read." tone="error">
        The Elysium RPC did not answer: {error.message.split("\n")[0]}. Retrying automatically.
      </Notice>
    );
  if (isLoading) return <CardGridSkeleton count={3} />;
  if (rows.length === 0)
    return (
      <Notice title="No launches yet.">
        The factory is live.{" "}
        <Link className="link text-text" href="/create">
          Write the first one
        </Link>
        .
      </Notice>
    );
  return (
    <div className="grid gap-5 md:grid-cols-2 lg:grid-cols-3">
      {rows.slice(0, 6).map((r) => (
        <div key={r.key} data-card>
          <LaunchCard r={r} />
        </div>
      ))}
    </div>
  );
}

/** MOPSY pairs (V3), once configured: launches quoted in MOPSY. */
function MopsyMarket() {
  return (
    <div className="glass flex flex-wrap items-center gap-x-4 gap-y-2 rounded-[22px] px-6 py-5">
      <span aria-hidden="true" className="num flex size-8 shrink-0 items-center justify-center rounded-full border border-line bg-white/[0.04] text-[11px] text-copper-hi">
        MO
      </span>
      <span className="display text-[30px]">{MOPSY_MARKET.symbol}</span>
      <span className="text-[14px] text-text-3">The official MOPSY token</span>
      <span className="ml-auto flex items-baseline gap-3 text-[12px] text-text-3">
        <Link className="num link hover:text-text" href={`/token/${MOPSY_MARKET.quote}`}>
          MOPSY {MOPSY_MARKET.quote.slice(0, 6)}…{MOPSY_MARKET.quote.slice(-4)}
        </Link>
      </span>
    </div>
  );
}

/** The one market: HYPE, held as WHYPE. */
function Market() {
  return (
    <div className="glass flex flex-wrap items-center gap-x-4 gap-y-2 rounded-[22px] px-6 py-5">
      <HypeMark size={32} />
      <span className="display text-[30px]">{HYPE_MARKET.symbol}</span>
      <span className="text-[14px] text-text-3">{HYPE_MARKET.name}</span>
      <span className="ml-auto flex items-baseline gap-3 text-[12px] text-text-3">
        <a className="num link hover:text-text" href={explorer("token", HYPE_MARKET.quote)} target="_blank" rel="noreferrer">
          WHYPE {HYPE_MARKET.quote.slice(0, 6)}…{HYPE_MARKET.quote.slice(-4)}
        </a>
      </span>
    </div>
  );
}

export default function Landing() {
  const root = useRef<HTMLDivElement>(null);

  useGSAP(
    () => {
      const mm = gsap.matchMedia();

      mm.add(
        {
          motion: "(prefers-reduced-motion: no-preference)",
          still: "(prefers-reduced-motion: reduce)",
          desktop: "(min-width: 768px)",
        },
        (ctx) => {
          const { motion, desktop } = ctx.conditions as { motion: boolean; still: boolean; desktop: boolean };

          // Core resting places per section, in viewport units. Phones keep it above the copy, smaller.
          // Phones: the empty band between the navbar and the eyebrow, clear of every line of text.
          const hero = desktop ? { x: 0.56, y: 0.04, scale: 1.05 } : { x: 0.38, y: 0.51, scale: 1.1 };
          gsap.set(atmosphere, { palette: 0, intensity: 0.85, drift: 0 });

          const heroOpacity = desktop ? 1 : 0.55; // on phones the Core is a backdrop behind the headline
          if (!motion) {
            Object.assign(core, hero, { ring: 0, opacity: heroOpacity });
            return;
          }

          // ── 1 · Hero: words resolve from blur, the Core rises out of the dark ──
          Object.assign(core, hero, { y: hero.y - 0.25, ring: 0, opacity: 0 });
          const rise = gsap.to(core, { y: hero.y, opacity: heroOpacity, duration: 2.2, ease: "expo.out", delay: 0.2 });
          // A scroll during the rise hands the Core to the scroll timelines; otherwise the timed rise would keep fading it
          // back in over whatever section the reader has already reached.
          const stopRise = () => {
            rise.kill();
            ScrollTrigger.update();
          };
          window.addEventListener("scroll", stopRise, { once: true, passive: true });
          gsap.from("[data-hero] .reveal-word", { opacity: 0, filter: "blur(18px)", y: 24, duration: 1.4, ease: "expo.out", stagger: 0.07, delay: 0.15 });
          gsap.from("[data-hero-fade]", { opacity: 0, y: 16, duration: 1, ease: "power3.out", delay: 0.7, stagger: 0.1 });
          gsap.to("[data-hero]", {
            yPercent: -18,
            opacity: 0.15,
            ease: "none",
            scrollTrigger: { trigger: "[data-hero]", start: "top top", end: "bottom top", scrub: true },
          });

          // The light drifts with the whole page, so the atmosphere never restarts between sections.
          gsap.to(atmosphere, {
            drift: 3,
            ease: "none",
            scrollTrigger: { trigger: root.current, start: "top top", end: "bottom bottom", scrub: 1.2 },
          });

          // Core tweens scrub with no lag (scrub: true) so the latest section always wins and the Core's pose is a pure
          // function of scroll; MopsyCore smooths the motion itself. Lagged scrubs would let an earlier fade-in finish after a
          // later fade-out and leave the Core over the copy.
          // Section-to-section moves of palette and Core, abutting so the scene is continuous. Every resting place is clear
          // of text: desktop parks the Core under a sticky column (premise, lock) or beside the final call; phones show it
          // only in the hero, where there is an empty band for it, and fade it out before the headline scrolls into it.
          const leg = (trigger: string | Element, to: { palette: number; core?: Partial<typeof core> }, end = "top 25%", start = "top bottom") => {
            const st = { trigger, start, end, scrub: 1.2 };
            gsap.to(atmosphere, { palette: to.palette, ease: "none", immediateRender: false, scrollTrigger: st });
            if (to.core) gsap.to(core, { ...to.core, ease: "none", immediateRender: false, scrollTrigger: { ...st, scrub: true } });
          };
          const hidden = { opacity: 0, scale: 0.55 };
          leg("[data-manifesto]", { palette: 0.85, core: desktop ? undefined : hidden }, desktop ? "top 25%" : "top 80%");
          // Phones: the Core leaves once, above; later legs move only the light, so a scroll jump (reload mid-page) can't
          // start one of them from the hero pose and leave the Core over the copy.
          leg("[data-modes]", { palette: 1.35 });
          // Out of view behind the glass cards, gone before the section heading rises into the Core's corner.
          const fade = (trigger: string, to: Partial<typeof core>, start: string, end: string) =>
            gsap.to(core, { ...to, ease: "none", immediateRender: false, scrollTrigger: { trigger, start, end, scrub: true } });
          if (desktop) {
            // Premise: the Core fades out before the copy reaches it, crosses unseen and reappears under the sticky label.
            fade("[data-manifesto]", { opacity: 0 }, "top bottom", "top 70%");
            fade("[data-manifesto]", { x: -0.7, y: -0.55, scale: 0.45 }, "top 70%", "top 45%");
            fade("[data-manifesto]", { opacity: 1 }, "top 45%", "top 25%");
            fade("[data-modes]", hidden, "top bottom", "top 85%");
          }
          // Still invisible, the Core also moves to its lock spot here, so in the lock it only fades in, never slides over copy.
          leg("[data-fees]", { palette: 1.7, core: desktop ? { ...hidden, x: -0.55, y: -0.72 } : undefined });
          // The lock copy scrolls up through the bottom-left before it sticks, so the Core arrives only as the section reaches
          // the top (the copy is then above it) and leaves before the launch cards rise into that corner.
          leg("[data-lock]", { palette: 2.0 });
          if (desktop)
            gsap.to(core, {
              scale: 0.38, opacity: 1, ring: 1, ease: "none", immediateRender: false,
              scrollTrigger: { trigger: "[data-lock]", start: "top 20%", end: "top top", scrub: true },
            });
          leg("[data-discover]", { palette: 2.45 });
          // Gone before the first line of the launches section reaches the Core's corner.
          if (desktop) {
            fade("[data-discover]", { opacity: 0, scale: 0.6, ring: 1 }, "top bottom", "top 92%");
            // Invisible, it crosses to the final call's spot, then only fades in there.
            fade("[data-discover]", { x: 0.8, y: -0.55 }, "top 60%", "top 25%");
          }
          leg("[data-cta]", { palette: 3.0 });
          // Right of the centred headline, once the market row above has scrolled past that corner.
          if (desktop) fade("[data-cta]", { scale: 0.4, opacity: 0.5, ring: 0.4 }, "top 55%", "top 20%");
          const footer = document.querySelector("footer");
          if (footer) leg(footer, { palette: 3.0, core: desktop ? { opacity: 0 } : undefined }, "top 88%"); // gone before the footer's contract list (right) arrives

          // ── 2 · Manifesto: each word comes up out of the dark as you read ──
          gsap.fromTo(
            "[data-manifesto] .reveal-word",
            { opacity: 0.32 },
            { opacity: 1, stagger: 0.08, ease: "none", scrollTrigger: { trigger: "[data-manifesto]", start: "top 80%", end: "center 55%", scrub: 0.6 } },
          );

          // ── 3 · Modes: each card is cast upward inside its own outline (clip reveal), then its words settle.
          // Clip-path never changes layout, so a card cannot spill into the next section at any scroll speed. ──
          gsap.utils.toArray<HTMLElement>("[data-mode]").forEach((card, i) => {
            const tl = gsap.timeline({ scrollTrigger: { trigger: card, start: "top 82%", once: true } });
            tl.fromTo(
              card,
              { clipPath: "inset(100% 0% 0% 0% round 28px)" },
              { clipPath: "inset(0% 0% 0% 0% round 28px)", duration: 1.2, ease: "expo.out", delay: desktop ? i * 0.12 : 0, clearProps: "clipPath" },
            ).from(card.querySelectorAll("[data-mode-line]"), { y: 22, opacity: 0, duration: 0.9, ease: "expo.out", stagger: 0.08 }, "-=0.85");
          });

          // ── 4 · The lock: the headline unmasks, the hairlines draw, the terms settle in order ──
          gsap.from("[data-lock] h2 .reveal-word", {
            opacity: 0,
            filter: "blur(16px)",
            y: 24,
            duration: 1.3,
            ease: "expo.out",
            stagger: 0.08,
            scrollTrigger: { trigger: "[data-lock] h2", start: "top 80%", once: true },
          });
          // Terms: each divider draws full width, then its text settles in place. Played once, on time, not tied
          // to scroll position, so text is never left half-transparent or offset from its column.
          gsap.utils.toArray<HTMLElement>("[data-term]").forEach((el) => {
            const tl = gsap.timeline({ scrollTrigger: { trigger: el, start: "top 88%", once: true } });
            tl.fromTo(el.querySelector("[data-rule]"), { scaleX: 0 }, { scaleX: 1, duration: 0.9, ease: "expo.inOut" }).from(
              el.querySelector("[data-body]"),
              { opacity: 0, y: 14, duration: 0.8, ease: "expo.out" },
              "-=0.45",
            );
          });

          // ── 3b · Graduation: the copper fill draws to the graduation point once ──
          gsap.from("[data-grad-fill]", { scaleX: 0, duration: 1.6, ease: "expo.inOut", scrollTrigger: { trigger: "[data-grad]", start: "top 75%", once: true } });

          // ── 4 · Fees: the routes draw in order, then the nodes and the three fee kinds settle ──
          const paths = gsap.utils.toArray<SVGPathElement>("[data-flow-path]");
          paths.forEach((p) => {
            const len = p.getTotalLength();
            gsap.set(p, { strokeDasharray: len, strokeDashoffset: len });
          });
          const fees = gsap.timeline({ scrollTrigger: { trigger: "[data-fees] figure", start: "top 75%", once: true } });
          fees
            .to(paths, { strokeDashoffset: 0, duration: 1.1, ease: "expo.out", stagger: 0.12 })
            .from("[data-flow-node]", { opacity: 0, duration: 0.6, ease: "power2.out", stagger: 0.04 }, "-=0.9");
          gsap.from("[data-fees] h2 .reveal-word", {
            opacity: 0,
            filter: "blur(16px)",
            y: 24,
            duration: 1.3,
            ease: "expo.out",
            stagger: 0.08,
            scrollTrigger: { trigger: "[data-fees] h2", start: "top 80%", once: true },
          });
          gsap.from("[data-fee-kind]", { opacity: 0, y: 14, duration: 0.8, ease: "expo.out", stagger: 0.1, scrollTrigger: { trigger: "[data-fee-kind]", start: "top 88%", once: true } });

          // ── 5 · Discovery: cards rise in a stagger ──
          gsap.from("[data-discover] [data-card]", {
            y: 60,
            opacity: 0,
            duration: 1.1,
            ease: "expo.out",
            stagger: 0.08,
            scrollTrigger: { trigger: "[data-discover]", start: "top 75%", once: true },
          });

          // ── 6 · Final call: the headline resolves from blur once, at reading distance ──
          gsap.from("[data-cta] .reveal-word", {
            opacity: 0,
            filter: "blur(16px)",
            y: 30,
            duration: 1.3,
            ease: "expo.out",
            stagger: 0.08,
            scrollTrigger: { trigger: "[data-cta] h2", start: "top 85%", once: true },
          });

          return () => {
            window.removeEventListener("scroll", stopRise);
            gsap.killTweensOf(core);
          };
        },
      );

      // Fonts and late-loading chain data change the page height; re-measure triggers when that happens.
      document.fonts?.ready.then(() => ScrollTrigger.refresh());
      let h = root.current?.offsetHeight ?? 0;
      let t: ReturnType<typeof setTimeout> | undefined;
      const ro = new ResizeObserver(() => {
        const nh = root.current?.offsetHeight ?? 0;
        if (Math.abs(nh - h) < 2) return;
        h = nh;
        clearTimeout(t);
        t = setTimeout(() => ScrollTrigger.refresh(), 150);
      });
      if (root.current) ro.observe(root.current);
      return () => {
        ro.disconnect();
        clearTimeout(t);
        core.opacity = 0;
      };
    },
    { scope: root },
  );

  return (
    <div ref={root}>
      <MopsyCore />

      {/* 1 · Hero */}
      <section data-hero className="relative flex min-h-[96svh] flex-col justify-end pb-16 pt-32 md:pb-20">
        <p
          data-hero-fade
          className="label legible inline-flex w-fit items-center gap-2.5 rounded-full border border-line bg-white/[0.03] px-4 py-1.5 backdrop-blur-sm"
        >
          <span className="h-1.5 w-1.5 rounded-full bg-copper" aria-hidden="true" />
          <span className="hidden sm:inline">Elysium · Uniswap v4 · Liquidity locked forever</span>
          <span className="sm:hidden">Uniswap v4 · Locked forever</span>
        </p>
        <h1 className="display mt-5 max-w-[11ch] text-[clamp(54px,10vw,144px)] leading-[0.94]">
          <Words text="Liquidity," />
          <br />
          <Words text="cast in" />
          <Words text="metal." className="italic text-copper-hi" />
        </h1>
        <div className="legible mt-8 grid max-w-[780px] gap-6 text-[15px] leading-[1.65] text-text-2 sm:grid-cols-2 sm:gap-8">
          <p data-hero-fade>
            Launch a fixed-supply token on Elysium two ways: Direct, straight into a Uniswap v4 pool, or on a bonding curve
            that graduates into one.
          </p>
          <p data-hero-fade>
            Either way, the pool position is minted into a locker with no way out. Fees flow; principal stays. Every term is
            written once and readable on chain.
          </p>
        </div>
        <div data-hero-fade className="mt-9 flex flex-wrap items-center gap-3">
          <MagneticLink href="/create" primary>
            Create a launch
          </MagneticLink>
          <MagneticLink href="/explore">Explore launches</MagneticLink>
        </div>
        <div
          data-hero-fade
          aria-hidden="true"
          className="pointer-events-none absolute bottom-20 right-0 hidden items-center gap-3 text-[11px] font-semibold uppercase tracking-[0.2em] text-text-3 lg:flex"
        >
          <span>Scroll</span>
          <span className="h-px w-10 bg-line-2" />
        </div>
      </section>

      {/* 2 · Manifesto */}
      <section data-manifesto className="grid items-center gap-6 py-24 md:grid-cols-12 md:gap-10 md:py-32">
        <p className="label md:sticky md:top-28 md:col-span-3 md:self-start md:pt-4">The premise</p>
        <p className="display max-w-[26ch] text-[clamp(30px,4vw,56px)] leading-[1.16] md:col-span-9">
          <Words text={MANIFESTO} />
        </p>
      </section>

      {/* 3 · Launch modes */}
      <section data-modes className="scroll-mt-24 border-t border-line/60 py-20 md:py-28">
        <div className="mb-8 flex flex-wrap items-end justify-between gap-6 md:mb-10">
          <h2 className="display text-[clamp(38px,5vw,72px)] leading-[0.98]">
            Two ways <em>to begin.</em>
          </h2>
          <p className="max-w-[42ch] text-[15px] leading-[1.6] text-text-2">Both write every term in the launch transaction. They differ in where the first trades happen.</p>
        </div>
        <div className="grid gap-6 md:grid-cols-2">
          {MODES.map((m) => (
            <article key={m.key} data-mode={m.key} className="glass flex flex-col rounded-[24px] p-7 md:p-10">
              <p data-mode-line className="label">
                {m.kicker}
              </p>
              <p data-mode-line className="display mt-4 text-[clamp(30px,3vw,46px)] leading-[1.04]">
                {m.title}
              </p>
              <p data-mode-line className="mt-4 max-w-[52ch] text-[15px] leading-[1.65] text-text-2">
                {m.body}
              </p>
              <div className="min-h-8 flex-1" aria-hidden="true" />
              <dl data-mode-line className="mt-6 grid grid-cols-3 gap-4 border-t border-line pt-5 text-[13px]">
                {m.facts.map(([k, v]) => (
                  <div key={k}>
                    <dt className="text-text-3">{k}</dt>
                    <dd className="num mt-1 text-text">{v}</dd>
                  </div>
                ))}
              </dl>
            </article>
          ))}
        </div>

        {/* Graduation: the fixed point every bonding launch graduates at. Live progress toward it is per launch. */}
        <div data-grad className="glass mt-6 grid gap-8 rounded-[24px] p-7 md:p-10 lg:grid-cols-12 lg:items-center">
          <div className="lg:col-span-4">
            <p className="label">Graduation</p>
            <h3 className="display mt-3 text-[clamp(28px,2.6vw,38px)] leading-[1.08]">One buy turns the curve into a pool.</h3>
          </div>
          <div className="lg:col-span-8">
            <p className="max-w-[62ch] text-[15px] leading-[1.65] text-text-2">
              A bonding launch graduates once about 80.3% of its supply has sold, when its market cap reaches 50/3 of the start,
              about 16.7×. The buy that gets there opens a full-range Uniswap v4 pool at the curve&apos;s last price, holding
              everything the curve raised plus the remaining 19.7% of supply, and locks it forever in that same transaction.
            </p>
            <div className="mt-7" aria-hidden="true">
              <div className="flex justify-between text-[12px] text-text-3">
                <span>Curve · $3,000 start</span>
                <span>Pool · locked forever</span>
              </div>
              <div className="relative mt-3 h-px bg-line-2">
                <div data-grad-fill className="absolute inset-y-0 left-0 h-px origin-left bg-copper" style={{ width: "80.3%" }} />
                <span className="absolute top-1/2 h-2 w-2 -translate-x-1/2 -translate-y-1/2 rounded-full bg-copper" style={{ left: "80.3%" }} />
                <span className="absolute right-0 top-1/2 h-3 w-3 -translate-y-1/2 translate-x-1/2 rounded-full border border-text" />
              </div>
              <div className="relative mt-3 h-7 text-[12px]">
                <span className="num absolute -translate-x-full whitespace-nowrap text-text sm:-translate-x-1/2" style={{ left: "80.3%" }}>
                  ≈80.3% of supply sold
                </span>
              </div>
            </div>
            <p className="text-[13px] text-text-3">
              This is the fixed graduation point. Each launch&apos;s live progress toward it shows on its card and its page.
            </p>
          </div>
        </div>

        <p className="mt-6 max-w-[72ch] text-[13.5px] leading-[1.6] text-text-3">
          Either way, the creator can buy up to 10% in the launch transaction, at the same price and fees as anyone, and lock any
          share of it for 1 day to 4 years.
        </p>
      </section>

      {/* 4 · Fee distribution */}
      <section data-fees className="scroll-mt-24 border-t border-line/60 py-20 md:py-28">
        <div className="mb-10 grid gap-6 md:mb-12 md:grid-cols-12 md:items-end">
          <div className="md:col-span-6">
            <p className="label">Where every fee goes</p>
            <h2 className="display mt-4 text-[clamp(38px,5vw,72px)] leading-[0.98]">
              <Words text="Fees," />
              <br />
              <Words text="routed in code." className="italic text-copper-hi" />
            </h2>
          </div>
          <p className="max-w-[48ch] text-[15px] leading-[1.65] text-text-2 md:col-span-6">
            Each launch picks a buy tier and a sell tier: 1%, 2%, 3% or 5%. MOPSY keeps 0.4% of each trade, inside the tier and
            never on top. The rest is distributable and goes where the creator chose at launch, to one destination or split
            between two.
          </p>
        </div>
        <FeeFlow />
        <ol className="glass mt-10 grid divide-y divide-line rounded-[24px] md:grid-cols-3 md:divide-x md:divide-y-0">
          {FEE_KINDS.map(([title, body]) => (
            <li key={title} data-fee-kind className="p-6 md:p-7">
              <h3 className="display text-[24px] leading-tight">{title}</h3>
              <p className="mt-2.5 text-[14px] leading-[1.6] text-text-2">{body}</p>
            </li>
          ))}
        </ol>
        <p className="mt-6 text-[14px] text-text-3">
          Named a GitHub account in a launch?{" "}
          <Link className="link text-text" href="/claim">
            Claim its share
          </Link>
          .
        </p>
      </section>

      {/* 5 · Liquidity protection */}
      <section data-lock className="scroll-mt-24 grid gap-10 border-t border-line/60 py-20 md:py-28 lg:grid-cols-12 lg:gap-16">
        <div className="lg:sticky lg:top-28 lg:col-span-5 lg:self-start">
          <p className="label">The lock</p>
          <h2 className="display mt-4 text-[clamp(40px,5.2vw,80px)] leading-[0.98]">
            <Words text="Principal" />
            <br />
            <Words text="cannot leave." className="italic text-copper-hi" />
          </h2>
          <p className="mt-6 max-w-[42ch] text-[15px] leading-[1.65] text-text-2">
            Every launch position is minted to a locker with no withdraw, no transfer and no approval: a Direct pool at launch, a
            bonding pool at graduation. The pool fees it earns belong to MOPSY. Only MOPSY&apos;s collector can collect them, always
            to MOPSY&apos;s fee wallet. Nobody can remove the liquidity, MOPSY included.
          </p>
        </div>
        <ol className="lg:col-span-7">
          {TERMS.map(([title, body, by], i) => (
            <li key={title} data-term className="py-5 first:pt-0">
              <div data-rule className="h-px origin-left bg-line-2" />
              <div data-body className="mt-5 grid gap-3 sm:grid-cols-[3.25rem_1fr] sm:items-start">
                <span
                  className="mt-0.5 flex size-10 shrink-0 items-center justify-center rounded-xl border border-line bg-white/[0.03] text-copper-hi"
                  aria-hidden="true"
                >
                  <TermIcon index={i} />
                </span>
                <div>
                  <h3 className="display text-[26px] leading-[1.15]">{title}</h3>
                  <p className="mt-1.5 text-[14px] leading-[1.6] text-text-2">{body}</p>
                  <p className="num mt-2 text-[11.5px] text-text-3">enforced by {by}</p>
                </div>
              </div>
            </li>
          ))}
        </ol>
      </section>

      {/* 6 · Token discovery */}
      <section data-discover className="scroll-mt-24 border-t border-line/60 py-20 md:py-28">
        <div className="mb-8 flex flex-wrap items-end justify-between gap-6 md:mb-10">
          <div>
            <p className="label">The ledger</p>
            <h2 className="display mt-4 text-[clamp(38px,5vw,72px)] leading-[0.98]">Latest launches.</h2>
          </div>
          <Link href="/explore" className="btn btn-ghost">
            Explore all
          </Link>
        </div>
        <Latest />
        <div className="mt-14">
          <p className="label mb-4">Market</p>
          <Market />
          {FACTORY_V3 && (
            <div className="mt-3">
              <MopsyMarket />
            </div>
          )}
          <p className="mt-4 max-w-[64ch] text-[13.5px] leading-[1.6] text-text-3">
            {FACTORY_V3
              ? "A launch pairs with HYPE or with MOPSY. HYPE pairs hold it as WHYPE, wrapped 1:1, and trade in HYPE. MOPSY pairs trade in MOPSY, or in HYPE through the MOPSY/HYPE pool, paying both pools' fees."
              : "Every launch pairs with HYPE. Pools and the curve hold it as WHYPE, wrapped 1:1. You trade in HYPE: each trade wraps it on a buy and unwraps it on a sell, in the same transaction."}
          </p>
        </div>
      </section>

      {/* 7 · Final call */}
      <section data-cta className="flex flex-col items-center justify-center border-t border-line/60 py-24 text-center md:py-32">
        <p className="label">One transaction</p>
        <h2 className="display mt-5 max-w-[14ch] text-[clamp(46px,6.8vw,104px)] leading-[0.96]">
          <Words text="Write the terms" />
          <Words text="once." className="italic text-copper-hi" />
        </h2>
        <p className="mt-6 max-w-[48ch] text-[15.5px] leading-[1.65] text-text-2">
          Token, curve or pool, fees and lock, written together. If any step fails, nothing happens at all.
        </p>
        <div className="mt-9 flex flex-wrap justify-center gap-3">
          <MagneticLink href="/create" primary>
            Create a launch
          </MagneticLink>
          <MagneticLink href="/explore">Explore launches</MagneticLink>
        </div>
      </section>
    </div>
  );
}
