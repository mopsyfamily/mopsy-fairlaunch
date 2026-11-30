"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Suspense, useEffect, useRef, useState } from "react";
import { useBlockNumber } from "wagmi";
import { ConnectButton } from "./Wallet";

const NAV = [
  { href: "/explore", label: "Explore" },
  { href: "/create", label: "Create" },
  { href: "/launches", label: "My launches" },
  { href: "/portfolio", label: "Portfolio" },
];

function Block() {
  const { data } = useBlockNumber({ watch: { enabled: true, pollingInterval: 12_000 } });
  return (
    <span className="num">
      Elysium · 99901{data !== undefined && <> · block {data.toLocaleString("en-US")}</>}
    </span>
  );
}

export default function Masthead() {
  return (
    <Suspense fallback={<Bar path="" />}>
      <WithPath />
    </Suspense>
  );
}

function WithPath() {
  return <Bar path={usePathname()} />;
}

function Bar({ path }: { path: string }) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);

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

  const navLink = (n: (typeof NAV)[number], mobile = false) => {
    const active = path === n.href || path.startsWith(`${n.href}/`);
    return (
      <Link
        key={n.href}
        href={n.href}
        onClick={() => setOpen(false)}
        aria-current={active ? "page" : undefined}
        className={
          mobile
            ? `display block border-b border-rule py-4 text-[34px] ${active ? "italic" : ""}`
            : `relative py-1 text-[14px] ${active ? "font-semibold text-ink" : "text-ink-2 hover:text-ink"}`
        }
      >
        {n.label}
        {!mobile && active && <span className="absolute inset-x-0 -bottom-[13px] h-[2px] bg-ink" aria-hidden />}
      </Link>
    );
  };

  return (
    <header className="mx-auto w-full max-w-[1280px] px-5 pt-4 sm:px-8">
      <div className="label flex items-center justify-between gap-4 pb-3">
        <Block />
        <span className="hidden sm:inline">soreya.family</span>
      </div>
      <div className="rule-in h-px bg-rule-strong" />
      <div className="flex items-center justify-between gap-6 py-3">
        <Link href="/" className="display text-[30px] leading-none tracking-[-0.01em]" aria-label="SOREYA home">
          SOREYA
        </Link>
        <nav aria-label="Main" className="hidden items-center gap-7 md:flex">
          {NAV.map((n) => navLink(n))}
        </nav>
        <div className="flex items-center gap-3">
          <div className="hidden md:block">
            <ConnectButton />
          </div>
          <button
            ref={trigger}
            className="h-9 border border-ink px-3 text-[13px] font-medium md:hidden"
            aria-expanded={open}
            aria-controls="mobile-nav"
            onClick={() => setOpen((o) => !o)}
          >
            {open ? "Close" : "Menu"}
          </button>
        </div>
      </div>
      <div className="h-px bg-rule-strong" />
      {open && (
        <div id="mobile-nav" className="border-b border-rule-strong pb-6 md:hidden">
          <nav aria-label="Main">{NAV.map((n) => navLink(n, true))}</nav>
          <div className="pt-5">
            <ConnectButton />
          </div>
        </div>
      )}
    </header>
  );
}
