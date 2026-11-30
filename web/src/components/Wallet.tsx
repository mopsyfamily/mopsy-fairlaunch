"use client";

import dynamic from "next/dynamic";
import { useEffect, useRef, useState } from "react";
import { useAccount, useBalance, useConnect, useDisconnect, useSwitchChain } from "wagmi";
import { chain, explorer } from "@/lib/chain";
import { PRIVY_ENABLED } from "@/lib/privy";

import { fmt, short } from "@/lib/mopsy";

// Inlined at build time: builds without a Privy app id never include the Privy SDK.
const PrivyConnect = process.env.NEXT_PUBLIC_PRIVY_APP_ID ? dynamic(() => import("./PrivyConnect")) : null;

/** Connected wallet: a glass chip that opens a glass menu (balance, copy, explorer, disconnect). */
function Connected() {
  // The wallet's own chain (useChainId() would report the app's configured chain, hiding a wrong network).
  const { address, chainId } = useAccount();
  const { switchChain, isPending } = useSwitchChain();
  const { disconnect } = useDisconnect();
  const { data: bal } = useBalance({ address });
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const btn = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => !box.current?.contains(e.target as Node) && setOpen(false);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOpen(false);
        btn.current?.focus();
      }
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  if (chainId !== chain.id)
    return (
      <button className="btn btn-primary h-10" onClick={() => switchChain({ chainId: chain.id })} disabled={isPending}>
        {isPending ? "Switching…" : "Switch to Elysium"}
      </button>
    );

  return (
    <div ref={box} className="relative">
      <button
        ref={btn}
        className="btn btn-ghost h-10 gap-2.5 px-4"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
      >
        <span className="h-1.5 w-1.5 rounded-full bg-up" aria-hidden />
        <span className="num text-[13px]">{address ? short(address) : ""}</span>
        <span className="sr-only">Connected to Elysium. Open wallet menu</span>
      </button>
      {open && address && (
        <div role="menu" className="glass glass-strong absolute right-0 top-12 w-72 rounded-[20px] p-2">
          <div className="px-3 pb-3 pt-2">
            <p className="label">Connected · Elysium</p>
            <p className="num mt-1 break-all text-[12.5px] text-text-2">{address}</p>
            <p className="num mt-2 text-[15px]">{fmt(bal?.value, 18, 4)} HYPE</p>
          </div>
          <div className="border-t border-line pt-1">
            <button
              role="menuitem"
              className="flex h-11 w-full items-center rounded-xl px-3 text-left text-[14px] hover:bg-white/[0.06]"
              onClick={async () => {
                await navigator.clipboard.writeText(address);
                setCopied(true);
                setTimeout(() => setCopied(false), 1500);
              }}
            >
              {copied ? "Copied" : "Copy address"}
            </button>
            <a
              role="menuitem"
              className="flex h-11 items-center rounded-xl px-3 text-[14px] hover:bg-white/[0.06]"
              href={explorer("address", address)}
              target="_blank"
              rel="noreferrer"
            >
              View on explorer
            </a>
            <button
              role="menuitem"
              className="flex h-11 w-full items-center rounded-xl px-3 text-left text-[14px] text-down hover:bg-white/[0.06]"
              onClick={() => {
                setOpen(false);
                disconnect();
              }}
            >
              Disconnect
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

function InjectedConnect() {
  const { connect, connectors, isPending, error } = useConnect();
  const injected = connectors[0];
  return (
    <span className="inline-flex items-center gap-3">
      {error && <span className="hidden max-w-[220px] truncate text-[12px] text-down lg:inline">{error.message.split("\n")[0]}</span>}
      <button className="btn btn-primary h-10" onClick={() => injected && connect({ connector: injected })} disabled={isPending || !injected}>
        {isPending ? "Connecting…" : "Connect wallet"}
      </button>
    </span>
  );
}

export function ConnectButton() {
  const { isConnected } = useAccount();
  if (isConnected) return <Connected />;
  return PRIVY_ENABLED && PrivyConnect ? <PrivyConnect /> : <InjectedConnect />;
}

/** True when a write can be sent: connected and on Elysium. */
export function useReady() {
  const { address, isConnected, chainId } = useAccount();
  return { address, ready: isConnected && chainId === chain.id };
}
