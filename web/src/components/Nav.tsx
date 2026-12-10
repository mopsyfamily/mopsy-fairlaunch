"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Suspense, useEffect, useRef, useState } from "react";
import gsap from "gsap";
import { useBlockNumber } from "wagmi";
import { atmosphere } from "@/lib/atmosphere";
import { ConnectButton } from "./Wallet";

const NAV = [
  { href: "/explore", label: "Explore" },
  { href: "/create", label: "Create" },
  { href: "/portfolio", label: "Portfolio" },
  { href: "/claim", label: "Claim" },
];

// Each app route settles the shared atmosphere into its own quiet light; the landing page drives it by scroll.
const MOOD: Record<string, { palette: number; intensity: number }> = {
  "/explore": { palette: 1.15, intensity: 0.34 },
  "/create": { palette: 0.1, intensity: 0.4 },
  "/claim": { palette: 0.8, intensity: 0.34 },
  "/portfolio": { palette: 1.9, intensity: 0.36 },
  "/token": { palette: 0.35, intensity: 0.32 },
};

function useRouteMood(path: string) {
  useEffect(() => {
    if (path === "/") return;
    const key = Object.keys(MOOD).find((k) => path === k || path.startsWith(`${k}/`));
    const m = key ? MOOD[key] : { palette: 0.6, intensity: 0.36 };
    gsap.to(atmosphere, { ...m, drift: 0, duration: 1.6, ease: "power2.inOut", overwrite: true });
  }, [path]);
}

function Block() {
  const { data } = useBlockNumber({ watch: { enabled: true, pollingInterval: 12_000 } });
  return (
    <span
      className="num hidden h-7 items-center gap-2 rounded-full border border-line px-3 text-[11px] text-text-3 xl:inline-flex"
      title="Latest Elysium block"
    >
      {/* Green once the RPC has answered with a block; grey until then. */}
      <span aria-hidden="true" className={`size-1.5 rounded-full ${data !== undefined ? "bg-[#7fae8c]" : "bg-text-3"}`} />
      {data !== undefined ? `#${data.toLocaleString("en-US")}` : "Elysium"}
    </span>
  );
}

function Bar({ path }: { path: string }) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  useRouteMood(path);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOpen(false);
        trigger.current?.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  const isActive = (href: string) => path === href || path.startsWith(`${href}/`);

  return (
    <header className="fixed inset-x-0 top-0 z-50 px-3 pt-3 sm:px-6 sm:pt-4">
      <div className="glass mx-auto flex h-14 max-w-[1360px] items-center justify-between gap-4 rounded-full pl-6 pr-2">
        <Link href="/" className="flex h-11 items-center text-[13px] font-semibold tracking-[0.42em] text-text" aria-label="MOPSY home">
          MOPSY
        </Link>
        <nav aria-label="Main" className="hidden items-center gap-1 md:flex">
          {NAV.map((n) => (
            <Link
              key={n.href}
              href={n.href}
              aria-current={isActive(n.href) ? "page" : undefined}
              className={`rounded-full border px-4 py-2 text-[11px] font-semibold uppercase tracking-[0.18em] transition-colors duration-200 ${
                isActive(n.href) ? "border-line-2 bg-white/[0.06] text-text" : "border-transparent text-text-2 hover:text-text"
              }`}
            >
              {n.label}
            </Link>
          ))}
        </nav>
        <div className="flex items-center gap-3">
          <Block />
          <div className="hidden md:block">
            <ConnectButton align="end" />
          </div>
          <button
            ref={trigger}
            className="btn btn-ghost h-10 px-4 text-[12px] md:hidden"
            aria-expanded={open}
            aria-controls="mobile-nav"
            onClick={() => setOpen((o) => !o)}
          >
            {open ? "Close" : "Menu"}
          </button>
        </div>
      </div>
      {open && (
        <div id="mobile-nav" className="glass glass-strong mx-auto mt-2 max-w-[1360px] rounded-[22px] p-3 md:hidden">
          <nav aria-label="Main">
            {NAV.map((n) => (
              <Link
                key={n.href}
                href={n.href}
                onClick={() => setOpen(false)}
                aria-current={isActive(n.href) ? "page" : undefined}
                className={`display flex h-14 items-center rounded-2xl px-4 text-[30px] ${isActive(n.href) ? "bg-white/[0.06] italic" : ""}`}
              >
                {n.label}
              </Link>
            ))}
          </nav>
          <div className="border-t border-line p-3 pt-4">
            <ConnectButton />
          </div>
        </div>
      )}
    </header>
  );
}

function WithPath() {
  return <Bar path={usePathname()} />;
}

export default function Nav() {
  return (
    <Suspense fallback={<Bar path="" />}>
      <WithPath />
    </Suspense>
  );
}
