"use client";

import dynamic from "next/dynamic";
import Link from "next/link";
import { useRef } from "react";
import gsap from "gsap";
import { ScrollTrigger } from "gsap/ScrollTrigger";
import { useGSAP } from "@gsap/react";
import { LaunchCard } from "@/components/LaunchCard";
import { NotDeployed, Notice, Skeleton, Words, useMagnetic } from "@/components/ui";
import { atmosphere, core } from "@/lib/atmosphere";
import { HYPE_MARKET, explorer } from "@/lib/chain";
import { HypeMark } from "@/components/MarketField";
import { useAllLaunches, useQuoteAssets } from "@/lib/hooks";

gsap.registerPlugin(ScrollTrigger, useGSAP);

const MopsyCore = dynamic(() => import("@/components/MopsyCore"), { ssr: false });

const MANIFESTO =
  "A launch should be a fact, not a promise. MOPSY writes the supply, the pool, the price and the fees into contracts that nobody, including us, can change afterwards.";

const TERMS = [
  ["The supply is fixed at birth.", "Minted once, in full. No mint function, no owner, no transfer tax.", "LaunchToken"],
  ["The liquidity can never leave.", "Minted straight to a locker with no withdraw, transfer or approve path.", "ProtocolLPLocker"],
  ["The whole supply goes to the pool.", "No free tokens. Creators buy at launch like anyone, up to 10%, and can lock what they buy.", "FairLaunchFactory"],
  ["Fees are fixed in code.", "Free to launch. Creators pick 1%, 2%, 3% or 5% per side, with MOPSY's 0.4% inside it; the pool's 1% is separate and goes to MOPSY.", "FairLaunchHook"],
  ["Holders share as they hold.", "Each fee's holder share streams over an hour, so nobody can step in just before a payout.", "LaunchToken"],
] as const;

function MagneticLink({ href, children, primary }: { href: string; children: React.ReactNode; primary?: boolean }) {
  const ref = useMagnetic<HTMLAnchorElement>(0.22);
  return (
    <Link ref={ref} href={href} className={`btn ${primary ? "btn-primary" : "btn-ghost"} h-12 px-7`}>
      {children}
    </Link>
  );
}

function Latest() {
  const { rows, deployed, isLoading, error } = useAllLaunches(6); // the landing shows the latest six
  if (!deployed) return <NotDeployed />;
  if (error)
    return (
      <Notice title="The ledger could not be read." tone="error">
        The Elysium RPC did not answer: {error.message.split("\n")[0]}. Retrying automatically.
      </Notice>
    );
  if (isLoading) return <Skeleton rows={2} />;
  if (rows.length === 0)
    return (
      <Notice title="No launches yet.">
        The factory is live and empty.{" "}
        <Link className="link text-text" href="/create">
          Write the first one
        </Link>
        .
      </Notice>
    );
  return (
    <div className="grid gap-5 md:grid-cols-2 lg:grid-cols-3">
      {rows.slice(0, 6).map((r) => (
        <div key={r.id} data-card>
          <LaunchCard r={r} />
        </div>
      ))}
    </div>
  );
}

/** The V1 market, with the factory's live answer once MOPSY is deployed. */
function Market() {
  const { assets } = useQuoteAssets();
  const allowed = assets.find((a) => a.address === HYPE_MARKET.quote)?.allowed;
  return (
    <div className="glass flex flex-wrap items-center gap-x-4 gap-y-2 rounded-[22px] px-6 py-5">
      <HypeMark size={32} />
      <span className="display text-[30px]">{HYPE_MARKET.symbol}</span>
      <span className="text-[14px] text-text-3">{HYPE_MARKET.name}</span>
      <span className="ml-auto flex items-baseline gap-3 text-[12px] text-text-3">
        {allowed !== undefined && <span>{allowed ? "Enabled on the factory" : "Not enabled on the factory"}</span>}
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
          const hero = desktop ? { x: 0.56, y: 0.04, scale: 1.05 } : { x: 0.38, y: 0.3, scale: 1.1 };
          gsap.set(atmosphere, { palette: 0, intensity: 0.85, drift: 0 });

          const heroOpacity = desktop ? 1 : 0.55; // on phones the Core is a backdrop behind the headline
          if (!motion) {
            Object.assign(core, hero, { ring: 0, opacity: heroOpacity });
            return;
          }

          // ── 1 · Hero: words resolve from blur, the Core rises out of the dark ──
          Object.assign(core, hero, { y: hero.y - 0.25, ring: 0, opacity: 0 });
          gsap.to(core, { y: hero.y, opacity: heroOpacity, duration: 2.2, ease: "expo.out", delay: 0.2 });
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

          // Section-to-section moves of palette and Core, abutting so the scene is continuous.
          const leg = (trigger: string, to: { palette: number; core: Partial<typeof core> }) => {
            const st = { trigger, start: "top bottom", end: "top 25%", scrub: 1.2 };
            gsap.to(atmosphere, { palette: to.palette, ease: "none", immediateRender: false, scrollTrigger: st });
            gsap.to(core, { ...to.core, ease: "none", immediateRender: false, scrollTrigger: { ...st } });
          };
          leg("[data-manifesto]", { palette: 0.85, core: desktop ? { x: -0.68, y: 0.22, scale: 0.5 } : { x: 0.3, y: 0.55, scale: 0.6, opacity: 0.35 } });
          leg("[data-modes]", { palette: 1.35, core: { opacity: 0, scale: 0.55 } }); // out of view behind the glass cards, never half-visible
          leg("[data-lock]", { palette: 2.0, core: desktop ? { x: -0.55, y: -0.42, scale: 0.62, opacity: 1, ring: 1 } : { x: 0.3, y: 0.5, scale: 0.55, opacity: 0.35, ring: 1 } }); // the empty space under the lock copy, clear of the terms
          leg("[data-discover]", { palette: 2.45, core: { opacity: 0, scale: 0.6, ring: 1 } });
          leg("[data-cta]", { palette: 3.0, core: desktop ? { x: 0, y: 0.12, scale: 0.85, opacity: 0.4, ring: 0.4 } : { x: 0, y: 0.4, scale: 0.6, opacity: 0.35, ring: 0.4 } });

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
      <section data-hero className="relative flex min-h-[100svh] flex-col justify-end pb-20 pt-40 md:pb-24">
        <p data-hero-fade className="label legible">
          Elysium · Uniswap v4 · Liquidity locked forever
        </p>
        <h1 className="display mt-6 max-w-[11ch] text-[clamp(64px,12.5vw,176px)]">
          <Words text="Liquidity," />
          <br />
          <Words text="cast in" /> <Words text="metal." className="italic text-copper-hi" />
        </h1>
        <div className="legible mt-10 grid max-w-[760px] gap-6 text-[14.5px] text-text-2 sm:grid-cols-2">
          <p data-hero-fade>
            MOPSY launches a fixed-supply token straight into a Uniswap v4 pool on Elysium. No bonding curve, no migration,
            no moment where the liquidity can walk away.
          </p>
          <p data-hero-fade>
            The position is minted into a locker that has no way out. Fees flow; principal stays. Every term is written
            once and readable on chain.
          </p>
        </div>
        <div data-hero-fade className="mt-10 flex flex-wrap items-center gap-3">
          <MagneticLink href="/create" primary>
            Create a launch
          </MagneticLink>
          <MagneticLink href="/explore">Explore launches</MagneticLink>
        </div>
      </section>

      {/* 2 · Manifesto */}
      <section data-manifesto className="grid min-h-[90svh] items-center py-32 md:grid-cols-12">
        <p className="label md:col-span-3 md:self-start md:pt-6">The premise</p>
        <p className="display text-[clamp(34px,4.6vw,68px)] leading-[1.08] md:col-span-9">
          <Words text={MANIFESTO} />
        </p>
      </section>

      {/* 3 · Launch modes */}
      <section data-modes className="py-32">
        <div className="mb-10 flex flex-wrap items-end justify-between gap-6">
          <h2 className="display text-[clamp(44px,6vw,92px)]">
            Two ways <em>to begin.</em>
          </h2>
          <p className="max-w-[40ch] text-text-2">Both open trading on Uniswap v4 in the same transaction that creates the token.</p>
        </div>
        <div className="grid gap-5 md:grid-cols-2">
          <article data-mode="fair" className="glass rounded-[28px] p-8 md:p-12">
            <p data-mode-line className="label">
              No launch buy
            </p>
            <p data-mode-line className="display mt-5 text-[clamp(40px,4.4vw,68px)] leading-[0.98]">
              The whole supply, in the pool.
            </p>
            <p data-mode-line className="mt-6 max-w-[52ch] text-text-2">
              The creator gets nothing for free. Every token is bought from the same pool, starting at the same opening
              price. One hundred percent of the supply is liquidity.
            </p>
          </article>
          <article data-mode="flex" className="glass rounded-[28px] p-8 md:p-12">
            <p data-mode-line className="label">
              Creator launch buy
            </p>
            <p data-mode-line className="display mt-5 text-[clamp(40px,4.4vw,68px)] leading-[0.98]">
              Bought, not given.
            </p>
            <p data-mode-line className="mt-6 max-w-[52ch] text-text-2">
              The creator can buy in the launch transaction itself, with real HYPE, at the pool&apos;s price and fees, up to
              10% of the supply. Any share of it can be locked until a set date; nobody can withdraw it before then.
            </p>
          </article>
        </div>
      </section>

      {/* 4 · Liquidity protection */}
      <section data-lock className="grid gap-12 py-32 md:grid-cols-12">
        <div className="md:col-span-6">
          <p className="label">The lock</p>
          <h2 className="display mt-6 text-[clamp(48px,7vw,112px)] leading-[1]">
            <Words text="Principal" />
            <br />
            <Words text="cannot leave." className="italic text-copper-hi" />
          </h2>
          <p className="mt-8 max-w-[44ch] text-text-2">
            The launch position is minted to a locker with no withdraw, no transfer and no approval. The pool fees it earns
            belong to MOPSY: only MOPSY&apos;s admin wallet can collect them, always to MOPSY&apos;s recipient wallet. Nobody can
            remove the liquidity, MOPSY included.
          </p>
        </div>
        <ol className="md:col-span-6 md:pt-10">
          {TERMS.map(([title, body, by], i) => (
            <li key={title} data-term className="py-6">
              <div data-rule className="h-px origin-left bg-line-2" />
              <div data-body className="mt-6 grid gap-2 sm:grid-cols-[3rem_1fr]">
                <span className="num text-[12px] text-text-3">0{i + 1}</span>
                <div>
                  <h3 className="display text-[30px] leading-tight">{title}</h3>
                  <p className="mt-2 text-[14px] text-text-2">{body}</p>
                  <p className="num mt-2 text-[11.5px] text-text-3">enforced by {by}</p>
                </div>
              </div>
            </li>
          ))}
        </ol>
      </section>

      {/* 5 · Token discovery */}
      <section data-discover className="py-32">
        <div className="mb-10 flex flex-wrap items-end justify-between gap-6">
          <div>
            <p className="label">The ledger</p>
            <h2 className="display mt-5 text-[clamp(44px,6vw,92px)]">Latest launches.</h2>
          </div>
          <Link href="/explore" className="btn btn-ghost">
            Explore all
          </Link>
        </div>
        <Latest />
        <div className="mt-20">
          <p className="label mb-5">Market</p>
          <Market />
          <p className="mt-4 max-w-[64ch] text-[13px] text-text-3">
            Every V1 launch pairs with HYPE. Uniswap v4 pools hold it as WHYPE, wrapped 1:1. You trade in HYPE: the swap wraps
            it on a buy and unwraps it on a sell, in the same transaction. More markets come later, each reviewed and then enabled on chain by the owner multisig.
          </p>
        </div>
      </section>

      {/* 6 · Final call */}
      <section data-cta className="flex min-h-[80svh] flex-col items-center justify-center py-32 text-center">
        <p className="label">One transaction</p>
        <h2 className="display mt-6 max-w-[14ch] text-[clamp(56px,9vw,144px)]">
          <Words text="Write the terms" /> <Words text="once." className="italic text-copper-hi" />
        </h2>
        <p className="mt-8 max-w-[52ch] text-text-2">
          Token, pool, price, liquidity and lock, created together. If any step fails, nothing happens at all.
        </p>
        <div className="mt-10 flex flex-wrap justify-center gap-3">
          <MagneticLink href="/create" primary>
            Create a launch
          </MagneticLink>
          <MagneticLink href="/explore">Read the ledger</MagneticLink>
        </div>
      </section>
    </div>
  );
}
