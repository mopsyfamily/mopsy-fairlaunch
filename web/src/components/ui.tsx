"use client";

import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import gsap from "gsap";
import { useGSAP } from "@gsap/react";
import { BaseError, ContractFunctionRevertedError, UnauthorizedProviderError, UserRejectedRequestError, type Hash } from "viem";
import { useQueryClient } from "@tanstack/react-query";
import { usePublicClient } from "wagmi";
import { explorer } from "@/lib/chain";
import { useReady } from "./Wallet";

gsap.registerPlugin(useGSAP);

/** Splits a string into words wrapped for the blur-to-sharp reveal. */
export function Words({ text, className = "" }: { text: string; className?: string }) {
  return (
    <>
      {text.split(" ").map((w, i) => (
        <span key={i} className={`reveal-word ${className}`}>
          {w}
          {" "}
        </span>
      ))}
    </>
  );
}

/** Page heading for app routes: words resolve from blur, the dek follows. */
export function PageHead({ kicker, title, dek, children }: { kicker: string; title: string; dek?: ReactNode; children?: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useGSAP(
    () => {
      const mm = gsap.matchMedia();
      mm.add("(prefers-reduced-motion: no-preference)", () => {
        gsap.from(".reveal-word", { opacity: 0, filter: "blur(14px)", y: 18, duration: 1.1, ease: "expo.out", stagger: 0.06 });
        gsap.from("[data-fade]", { opacity: 0, y: 14, duration: 0.9, ease: "power3.out", delay: 0.35, stagger: 0.08 });
      });
    },
    { scope: ref },
  );
  return (
    <div ref={ref} className="legible grid gap-6 pb-8 pt-28 md:grid-cols-12 md:items-end md:gap-8 md:pb-10 md:pt-32">
      <div className="md:col-span-7">
        <p data-fade className="label">
          {kicker}
        </p>
        <h1 className="display mt-3 text-[clamp(40px,5.4vw,76px)] leading-[0.98]">
          <Words text={title} />
        </h1>
      </div>
      <div className="flex flex-col justify-end gap-4 md:col-span-5">
        {dek && (
          <p data-fade className="max-w-[46ch] text-[15px] leading-[1.6] text-text-2">
            {dek}
          </p>
        )}
        {children && <div data-fade>{children}</div>}
      </div>
    </div>
  );
}

/** One dt/dd group; must sit directly inside a <dl>. `fig` marks it for the token page's entrance reveal. */
export function Figure({ label, value, note, tone, fig }: { label: string; value: ReactNode; note?: ReactNode; tone?: "copper"; fig?: boolean }) {
  return (
    <div data-fig={fig || undefined}>
      <dt className="label">{label}</dt>
      <dd className={`num mt-2 text-[22px] leading-tight ${tone === "copper" ? "text-copper-hi" : ""}`}>{value}</dd>
      {note && <dd className="mt-1 text-[12.5px] text-text-3">{note}</dd>}
    </div>
  );
}

/** A long exact value shown short, with the exact value in a tooltip and a copy control (touch devices have no hover). */
export function Exact({ shown, exact, label }: { shown: string; exact: string; label: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <span className="inline-flex max-w-full flex-wrap items-baseline gap-x-2">
      <span title={exact} className="min-w-0 break-all">
        {shown}
      </span>
      <button
        type="button"
        className="-my-3 inline-flex h-11 items-center px-1 font-sans text-[12px] text-text-3 hover:text-text"
        aria-label={`Copy exact ${label}: ${exact}`}
        onClick={async () => {
          await navigator.clipboard.writeText(exact).catch(() => undefined);
          setCopied(true);
          setTimeout(() => setCopied(false), 1500);
        }}
      >
        {copied ? "Copied" : "Copy"}
      </button>
    </span>
  );
}

/** Empty, waiting and error states: say why, and what to do next. */
/** A labelled form control with its error (or hint) underneath. */
export function Field({ label, error, hint, children }: { label: string; error?: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <label className="block">
      <span className="label">{label}</span>
      <div className="mt-2">{children}</div>
      {error ? (
        <span className="mt-1.5 block text-[12.5px] text-down">{error}</span>
      ) : (
        hint && <span className="mt-1.5 block text-[12.5px] text-text-3">{hint}</span>
      )}
    </label>
  );
}

export function Notice({ title, children, tone = "plain" }: { title: string; children?: ReactNode; tone?: "plain" | "error" }) {
  return (
    <div className="glass rounded-[22px] px-6 py-7 sm:px-8" role={tone === "error" ? "alert" : "status"}>
      <div className={`mb-4 h-[2px] w-10 rounded-full ${tone === "error" ? "bg-down/70" : "bg-copper/70"}`} aria-hidden="true" />
      <p className={`display text-[28px] leading-[1.12] sm:text-[32px] ${tone === "error" ? "text-down" : ""}`}>{title}</p>
      {children && <div className="mt-3 max-w-[62ch] text-[14.5px] leading-[1.6] text-text-2">{children}</div>}
    </div>
  );
}

export function NotDeployed() {
  return (
    <Notice title="MOPSY is not live on Elysium yet.">
      The contracts are built and tested against a fork of Elysium mainnet, but they have not been deployed, so there is
      nothing to launch, trade or claim. This page will show real launches from the chain once they exist. Nothing here
      is simulated.
    </Notice>
  );
}

export function Skeleton({ rows = 3 }: { rows?: number }) {
  return (
    <div className="space-y-3" role="status" aria-busy="true" aria-label="Loading">
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="h-16 animate-pulse rounded-2xl bg-white/[0.04] motion-reduce:animate-none" />
      ))}
    </div>
  );
}

export function CardGridSkeleton({ count = 3 }: { count?: number }) {
  return (
    <div className="grid gap-5 md:grid-cols-2 lg:grid-cols-3" role="status" aria-busy="true" aria-label="Loading launches">
      {Array.from({ length: count }, (_, i) => (
        <div key={i} className="glass rounded-[22px] p-6">
          <div className="flex items-start justify-between gap-4">
            <div className="flex items-center gap-3">
              <div className="size-10 animate-pulse rounded-xl bg-white/[0.05] motion-reduce:animate-none" />
              <div className="space-y-2">
                <div className="h-6 w-32 animate-pulse rounded bg-white/[0.06] motion-reduce:animate-none" />
                <div className="h-3 w-16 animate-pulse rounded bg-white/[0.04] motion-reduce:animate-none" />
              </div>
            </div>
            <div className="h-6 w-20 animate-pulse rounded-full bg-white/[0.04] motion-reduce:animate-none" />
          </div>
          <div className="mt-8 grid grid-cols-2 gap-x-6 gap-y-4">
            {Array.from({ length: 4 }, (_, j) => (
              <div key={j} className="space-y-2">
                <div className="h-3 w-16 animate-pulse rounded bg-white/[0.04] motion-reduce:animate-none" />
                <div className="h-4 w-24 animate-pulse rounded bg-white/[0.06] motion-reduce:animate-none" />
              </div>
            ))}
          </div>
          <div className="mt-6 border-t border-line pt-4">
            <div className="h-3 w-48 animate-pulse rounded bg-white/[0.04] motion-reduce:animate-none" />
          </div>
        </div>
      ))}
    </div>
  );
}

export function Addr({ a, href, full }: { a: string; href?: string; full?: boolean }) {
  return (
    <a className="num link break-all text-text-2 hover:text-text" href={href ?? explorer("address", a)} target="_blank" rel="noreferrer">
      {full ? a : `${a.slice(0, 8)}…${a.slice(-6)}`}
    </a>
  );
}

/** Glass segmented control (Buy/Sell, view modes, launch mode). */
export function Segmented<T extends string>({
  value,
  options,
  onChange,
  label,
  touch = false,
}: {
  value: T;
  options: readonly { value: T; label: string }[];
  onChange: (v: T) => void;
  label: string;
  /** 44px-tall options below the sm breakpoint, for controls people tap on phones. */
  touch?: boolean;
}) {
  return (
    <div role="radiogroup" aria-label={label} className="inline-flex rounded-full border border-line bg-white/[0.03] p-1">
      {options.map((o) => (
        <button
          key={o.value}
          role="radio"
          aria-checked={value === o.value}
          onClick={() => onChange(o.value)}
          className={`${touch ? "h-11 min-w-11 px-3 sm:h-9 sm:px-4" : "h-9 px-4"} rounded-full text-[12.5px] font-semibold transition-colors duration-200 ${
            value === o.value ? "bg-text text-void shadow-[0_1px_3px_rgb(0_0_0/0.4)]" : "text-text-2 hover:bg-white/[0.05] hover:text-text"
          }`}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

/** Accessible glass dropdown (listbox) with keyboard support. */
export function Select<T extends string>({
  value,
  options,
  onChange,
  label,
  className = "",
}: {
  value: T;
  options: readonly { value: T; label: string; hint?: string }[];
  onChange: (v: T) => void;
  label: string;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const [hi, setHi] = useState(0);
  const id = useId();
  const box = useRef<HTMLDivElement>(null);
  const btn = useRef<HTMLButtonElement>(null);
  const current = options.find((o) => o.value === value) ?? options[0];

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => !box.current?.contains(e.target as Node) && setOpen(false);
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [open]);

  const choose = (i: number) => {
    onChange(options[i].value);
    setOpen(false);
    btn.current?.focus();
  };

  return (
    <div ref={box} className={`relative ${className}`}>
      <span id={`${id}-l`} className="label">
        {label}
      </span>
      <button
        ref={btn}
        type="button"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-labelledby={`${id}-l ${id}-v`}
        onClick={() => {
          setHi(Math.max(0, options.indexOf(current)));
          setOpen((o) => !o);
        }}
        onKeyDown={(e) => {
          if (!open && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
            e.preventDefault();
            setHi(Math.max(0, options.indexOf(current)));
            setOpen(true);
            return;
          }
          if (!open) return;
          if (["ArrowDown", "ArrowUp", "Enter", " ", "Escape"].includes(e.key)) e.preventDefault();
          if (e.key === "ArrowDown") setHi((h) => Math.min(options.length - 1, h + 1));
          else if (e.key === "ArrowUp") setHi((h) => Math.max(0, h - 1));
          else if (e.key === "Enter" || e.key === " ") choose(hi);
          else if (e.key === "Escape") setOpen(false);
        }}
        className="field mt-2 flex items-center justify-between gap-3 text-left"
      >
        <span id={`${id}-v`} className="truncate">
          {current?.label}
        </span>
        <svg
          aria-hidden="true"
          viewBox="0 0 24 24"
          width="14"
          height="14"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          className={`shrink-0 text-text-3 transition-transform duration-200 ${open ? "rotate-180" : ""}`}
        >
          <path d="M6 9l6 6 6-6" />
        </svg>
      </button>
      {open && (
        <ul
          role="listbox"
          aria-labelledby={`${id}-l`}
          aria-activedescendant={`${id}-o${hi}`}
          className="glass glass-strong pop-in absolute left-0 right-0 top-[calc(100%+6px)] z-40 max-h-72 overflow-auto rounded-2xl p-1.5"
        >
          {options.map((o, i) => (
            <li
              id={`${id}-o${i}`}
              key={o.value}
              role="option"
              aria-selected={o.value === value}
              onMouseEnter={() => setHi(i)}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => choose(i)}
              className={`flex cursor-pointer items-center justify-between gap-3 rounded-xl px-3 py-2.5 text-[14px] ${
                i === hi ? "bg-white/[0.07]" : ""
              } ${o.value === value ? "text-copper-hi" : ""}`}
            >
              <span>{o.label}</span>
              {o.hint && <span className="num text-[12px] text-text-3">{o.hint}</span>}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** Pulls an element toward the pointer a few pixels: a tactile hint on primary actions. Off under reduced motion. */
export function useMagnetic<T extends HTMLElement>(strength = 0.25) {
  const ref = useRef<T>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el || window.matchMedia("(prefers-reduced-motion: reduce), (pointer: coarse)").matches) return;
    const xTo = gsap.quickTo(el, "x", { duration: 0.6, ease: "power3.out" });
    const yTo = gsap.quickTo(el, "y", { duration: 0.6, ease: "power3.out" });
    const move = (e: PointerEvent) => {
      const r = el.getBoundingClientRect();
      xTo((e.clientX - (r.left + r.width / 2)) * strength);
      yTo((e.clientY - (r.top + r.height / 2)) * strength);
    };
    const leave = () => {
      xTo(0);
      yTo(0);
    };
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerleave", leave);
    return () => {
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerleave", leave);
    };
  }, [strength]);
  return ref;
}

export const errorText = (e: unknown) => {
  if (e instanceof BaseError && e.walk((x) => x instanceof UserRejectedRequestError)) return "Cancelled in your wallet. Nothing was sent.";
  // 4100: MetaMask 13 refuses every send on a network added after the site connected, until the site reconnects.
  if (e instanceof BaseError && e.walk((x) => x instanceof UnauthorizedProviderError))
    return "Your wallet hasn't approved this site on Elysium yet. Disconnect from the wallet menu, connect again, then retry. Nothing was sent.";
  return e instanceof BaseError ? e.shortMessage : e instanceof Error ? e.message.split("\n")[0] : "Transaction failed";
};

/** True when a read failed because the contract reverted, as opposed to the RPC being unreachable. */
export const isRevert = (e: unknown) => e instanceof BaseError && !!e.walk((x) => x instanceof ContractFunctionRevertedError);

// Sent transactions are remembered until their receipt is seen, so a reload or a dropped RPC never loses one.
const PENDING = "mopsy:pending-tx";
type Sent = { hash: Hash; label: string; at: number };
const readSent = (): Sent[] => {
  try {
    return (JSON.parse(localStorage.getItem(PENDING) ?? "[]") as Sent[]).filter((t) => Date.now() - t.at < 86_400_000);
  } catch {
    return [];
  }
};
const writeSent = (xs: Sent[]) => {
  try {
    localStorage.setItem(PENDING, JSON.stringify(xs));
  } catch {}
};
const rememberSent = (t: Sent) => writeSent([...readSent().filter((x) => x.hash !== t.hash), t]);
const forgetSent = (hash: Hash) => writeSent(readSent().filter((x) => x.hash !== hash));

type Receipt = Awaited<ReturnType<NonNullable<ReturnType<typeof usePublicClient>>["waitForTransactionReceipt"]>>;
type TxState =
  | { s: "idle" }
  | { s: "signing" }
  | { s: "mining"; hash: Hash }
  | { s: "done"; hash: Hash }
  | { s: "reverted"; hash: Hash }
  | { s: "unknown"; hash: Hash; msg: string }
  | { s: "error"; msg: string };

/** Every write goes through here: wallet prompt, wait for the receipt, then show the result with a link.
 * Once a transaction is sent the button never offers to send it again until its outcome is known: if the RPC
 * drops while waiting it turns into "Check status", so a swap can't be paid twice by accident. */
export function TxButton({
  label,
  send,
  onDone,
  disabled,
  primary,
  block,
  className = "",
}: {
  label: string;
  send: () => Promise<Hash>;
  onDone?: (receipt: Receipt) => void;
  disabled?: boolean;
  primary?: boolean;
  block?: boolean;
  className?: string;
}) {
  const client = usePublicClient();
  const queries = useQueryClient();
  const { ready, address } = useReady();
  const [st, setSt] = useState<TxState>({ s: "idle" });
  // A finished result belongs to the account that sent it: clear it when the wallet switches account.
  // An unresolved send ("unknown") is kept, so it can still be checked.
  const [owner, setOwner] = useState(address);
  if (owner !== address) {
    setOwner(address);
    if (st.s === "done" || st.s === "reverted" || st.s === "error") setSt({ s: "idle" });
  }
  const inFlight = useRef(false); // a second click can land before React re-renders the disabled button
  const busy = st.s === "signing" || st.s === "mining";

  async function settle(hash: Hash) {
    setSt({ s: "mining", hash });
    let cancelled = false;
    let receipt: Receipt;
    try {
      receipt = await client!.waitForTransactionReceipt({
        hash,
        onReplaced: (r) => {
          // A wallet "speed up" keeps the action; a wallet "cancel" replaces it with an empty transfer.
          cancelled = r.reason === "cancelled";
        },
      });
    } catch (e) {
      setSt({ s: "unknown", hash, msg: errorText(e) });
      return;
    }
    forgetSent(hash);
    if (cancelled) return setSt({ s: "error", msg: "Cancelled in your wallet. Nothing was changed." });
    if (receipt.status !== "success") return setSt({ s: "reverted", hash: receipt.transactionHash });
    setSt({ s: "done", hash: receipt.transactionHash });
    // Any confirmed write can change any read (lists, balances, rewards): refresh them all, without blocking the
    // next click on slow ones (price history scans logs).
    void queries.invalidateQueries({ predicate: (q) => q.meta?.immutable !== true });
    onDone?.(receipt);
  }

  async function run() {
    if (inFlight.current) return;
    inFlight.current = true;
    try {
      if (st.s === "unknown") return await settle(st.hash);
      setSt({ s: "signing" });
      let hash: Hash;
      try {
        hash = await send();
      } catch (e) {
        return setSt({ s: "error", msg: errorText(e) });
      }
      rememberSent({ hash, label, at: Date.now() });
      await settle(hash);
    } finally {
      inFlight.current = false;
    }
  }

  const link = (h: Hash, text: string) => (
    <a className="num link text-text-2" href={explorer("tx", h)} target="_blank" rel="noreferrer">
      {text} · {h.slice(0, 12)}…
    </a>
  );

  return (
    <div className={className}>
      <button
        className={`btn ${primary ? "btn-primary" : "btn-ghost"} ${block ? "w-full" : ""}`}
        onClick={run}
        disabled={st.s === "unknown" ? false : disabled || busy || !ready}
        aria-busy={busy}
        data-tx=""
      >
        {busy && <span aria-hidden="true" className="h-3.5 w-3.5 animate-spin rounded-full border-[1.5px] border-current border-t-transparent motion-reduce:animate-none" />}
        {st.s === "signing" ? "Confirm in wallet…" : st.s === "mining" ? "Waiting for block…" : st.s === "unknown" ? "Check status" : label}
      </button>
      <p className="mt-2 min-h-[1.25em] text-[12.5px]" aria-live="polite">
        {!ready && st.s !== "unknown" && <span className="text-text-3">Connect a wallet on Elysium to continue.</span>}
        {ready && st.s === "mining" && link(st.hash, "Sent")}
        {ready && st.s === "done" && link(st.hash, "Confirmed")}
        {st.s === "reverted" && <span className="text-down">Reverted on chain; only gas was spent. {link(st.hash, "View")}</span>}
        {st.s === "unknown" && (
          <span className="text-down">
            Sent, but its result could not be read ({st.msg}). Check status before sending again. {link(st.hash, "View")}
          </span>
        )}
        {ready && st.s === "error" && <span className="text-down">{st.msg}</span>}
      </p>
    </div>
  );
}

type Recovered = Sent & { status: "pending" | "success" | "reverted" | "unknown" };

/** Reads that failed (RPC down, rate-limited, offline) retry themselves: every 10 s while any is failing, and at once
 * when the browser comes back online. Pages then recover without a reload. */
export function RecoverReads() {
  const queries = useQueryClient();
  useEffect(() => {
    const retry = () => queries.refetchQueries({ type: "active", predicate: (q) => q.state.status === "error" });
    const t = setInterval(() => queries.getQueryCache().findAll({ type: "active", predicate: (q) => q.state.status === "error" }).length && retry(), 10_000);
    window.addEventListener("online", retry);
    return () => {
      clearInterval(t);
      window.removeEventListener("online", retry);
    };
  }, [queries]);
  return null;
}

/** Transactions sent before the last reload whose outcome was never seen: resolved here, shown until dismissed. */
export function RecoveredTxs() {
  const client = usePublicClient();
  const queries = useQueryClient();
  const [items, setItems] = useState<Recovered[]>([]);

  useEffect(() => {
    if (!client) return;
    let live = true;
    (async () => {
      const sent = readSent();
      if (!sent.length) return;
      setItems(sent.map((t) => ({ ...t, status: "pending" })));
      for (const t of sent) {
        let status: Recovered["status"];
        try {
          const r = await client.waitForTransactionReceipt({ hash: t.hash, timeout: 60_000 });
          status = r.status === "success" ? "success" : "reverted";
          forgetSent(t.hash);
        } catch {
          status = "unknown";
        }
        if (!live) return;
        setItems((xs) => xs.map((x) => (x.hash === t.hash ? { ...x, status } : x)));
      }
      await queries.invalidateQueries({ predicate: (q) => q.meta?.immutable !== true });
    })();
    return () => {
      live = false;
    };
  }, [client, queries]);

  if (!items.length) return null;
  const word = { pending: "Waiting for block…", success: "Confirmed", reverted: "Reverted", unknown: "Not found yet" };
  return (
    <aside className="glass fixed bottom-4 left-1/2 z-50 w-[min(92vw,420px)] -translate-x-1/2 rounded-2xl p-4 text-[13px]" aria-live="polite">
      <div className="flex items-baseline justify-between gap-3">
        <p className="label">Sent before you reloaded</p>
        <button className="link min-h-11 px-2 text-text-3 hover:text-text" onClick={() => setItems([])}>
          Dismiss
        </button>
      </div>
      <ul className="mt-1 space-y-1.5">
        {items.map((t) => (
          <li key={t.hash} className="flex items-baseline justify-between gap-3">
            <span className="truncate">{t.label}</span>
            <a
              className={`num link shrink-0 ${t.status === "reverted" ? "text-down" : "text-text-2"}`}
              href={explorer("tx", t.hash)}
              target="_blank"
              rel="noreferrer"
            >
              {word[t.status]} · {t.hash.slice(0, 10)}…
            </a>
          </li>
        ))}
      </ul>
    </aside>
  );
}
