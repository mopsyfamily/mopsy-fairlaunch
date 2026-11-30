"use client";

import { useState, type ReactNode } from "react";
import { BaseError, type Hash } from "viem";
import { usePublicClient } from "wagmi";
import { explorer } from "@/lib/chain";
import { useReady } from "./Wallet";

export function PageHead({ kicker, title, dek }: { kicker: string; title: ReactNode; dek?: ReactNode }) {
  return (
    <div className="grid gap-6 pb-10 pt-12 md:grid-cols-12 md:pt-16">
      <p className="label settle md:col-span-3 md:pt-3">{kicker}</p>
      <div className="md:col-span-9">
        <h1 className="display settle-2 text-[clamp(44px,7vw,92px)]">{title}</h1>
        {dek && <p className="settle-3 mt-5 max-w-[60ch] text-[17px] text-ink-2">{dek}</p>}
      </div>
    </div>
  );
}

export function Figure({ label, value, note }: { label: string; value: ReactNode; note?: ReactNode }) {
  return (
    <div className="border-t border-rule-strong pt-2">
      <dt className="label">{label}</dt>
      <dd className="num mt-1 text-[22px] leading-tight">{value}</dd>
      {note && <dd className="mt-0.5 text-[12.5px] text-ink-3">{note}</dd>}
    </div>
  );
}

/** Empty, waiting and error states: say why, and what to do next. */
export function Notice({ title, children, tone = "plain" }: { title: string; children?: ReactNode; tone?: "plain" | "error" }) {
  return (
    <div className={`border-y py-8 ${tone === "error" ? "border-brick" : "border-rule-strong"}`} role={tone === "error" ? "alert" : "status"}>
      <p className={`display text-[28px] ${tone === "error" ? "text-brick" : ""}`}>{title}</p>
      {children && <div className="mt-2 max-w-[62ch] text-ink-2">{children}</div>}
    </div>
  );
}

export function NotDeployed() {
  return (
    <Notice title="SOREYA is not deployed yet.">
      The contracts are built and tested on an Elysium mainnet fork, but no factory exists on chain. Once it is deployed,
      set <code className="num">NEXT_PUBLIC_FACTORY</code> and this page shows live launches. Nothing here is simulated.
    </Notice>
  );
}

export function Addr({ a, href }: { a: string; href?: string }) {
  return (
    <a className="num link break-all" href={href ?? explorer("address", a)} target="_blank" rel="noreferrer">
      {a}
    </a>
  );
}

export const errorText = (e: unknown) =>
  e instanceof BaseError ? e.shortMessage : e instanceof Error ? e.message.split("\n")[0] : "Transaction failed";

type TxState = { s: "idle" } | { s: "signing" } | { s: "mining"; hash: Hash } | { s: "done"; hash: Hash } | { s: "error"; msg: string };

/** Every write goes through here: wallet prompt, wait for the receipt, then show the result with a link. */
export function TxButton({
  label,
  send,
  onDone,
  disabled,
  primary,
  className = "",
}: {
  label: string;
  send: () => Promise<Hash>;
  onDone?: (receipt: Awaited<ReturnType<NonNullable<ReturnType<typeof usePublicClient>>["waitForTransactionReceipt"]>>) => void;
  disabled?: boolean;
  primary?: boolean;
  className?: string;
}) {
  const client = usePublicClient();
  const { ready } = useReady();
  const [st, setSt] = useState<TxState>({ s: "idle" });
  const busy = st.s === "signing" || st.s === "mining";

  async function run() {
    try {
      setSt({ s: "signing" });
      const hash = await send();
      setSt({ s: "mining", hash });
      const receipt = await client!.waitForTransactionReceipt({ hash });
      if (receipt.status !== "success") throw new Error("Reverted on chain");
      setSt({ s: "done", hash });
      onDone?.(receipt);
    } catch (e) {
      setSt({ s: "error", msg: errorText(e) });
    }
  }

  const base = primary
    ? "bg-vermilion text-paper hover:bg-vermilion-ink"
    : "border border-ink text-ink hover:bg-ink hover:text-paper";
  return (
    <div className={className}>
      <button
        className={`inline-flex h-11 items-center px-5 text-[14px] font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${base}`}
        onClick={run}
        disabled={disabled || busy || !ready}
      >
        {st.s === "signing" ? "Confirm in wallet…" : st.s === "mining" ? "Waiting for block…" : label}
      </button>
      <p className="mt-2 min-h-[1.2em] text-[12.5px]" aria-live="polite">
        {!ready && <span className="text-ink-3">Connect a wallet on Elysium to continue.</span>}
        {ready && (st.s === "mining" || st.s === "done") && (
          <a className="num link text-ink-2" href={explorer("tx", st.hash)} target="_blank" rel="noreferrer">
            {st.s === "done" ? "Confirmed" : "Sent"} · {st.hash.slice(0, 12)}…
          </a>
        )}
        {ready && st.s === "error" && <span className="text-brick">{st.msg}</span>}
      </p>
    </div>
  );
}
