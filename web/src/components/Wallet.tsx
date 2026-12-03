"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useAccount, useBalance, useConnect, useDisconnect, useSwitchChain } from "wagmi";
import { PUBLIC_RPC, RPCS, chain, explorer } from "@/lib/chain";
import { fmt, short } from "@/lib/mopsy";

/** Connected wallet: a glass chip that opens a glass menu (balance, copy, explorer, disconnect). */
function Connected({ side }: { side: string }) {
  // The wallet's own chain (useChainId() would report the app's configured chain, hiding a wrong network).
  const { address, chainId } = useAccount();
  const { switchChainAsync, isPending } = useSwitchChain();
  const [note, setNote] = useState("");
  const clear = useCallback(() => setNote(""), []);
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
      <span className="relative inline-flex">
        <button
          className="btn btn-primary h-10"
          disabled={isPending}
          onClick={() =>
            switchChainAsync({
              chainId: chain.id,
              // If the wallet doesn't know Elysium yet it adds it with the public RPC, never this site's own endpoint.
              // A local fork build (no https RPC) offers the fork itself, so a test wallet never signs on mainnet.
              addEthereumChainParameter: {
                chainName: chain.name,
                nativeCurrency: chain.nativeCurrency,
                rpcUrls: [RPCS[0].startsWith("https://") ? PUBLIC_RPC : RPCS[0]],
                blockExplorerUrls: [chain.blockExplorers.default.url],
              },
            }).catch((e) => setNote(walletError(e)))
          }
        >
          {isPending ? "Switching…" : "Switch to Elysium"}
        </button>
        {note && <WalletNote text={note} onClose={clear} side={side} />}
      </span>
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
        <div role="menu" className={`glass glass-strong absolute ${side} top-12 z-50 w-72 max-w-[calc(100vw-2rem)] rounded-[20px] p-2`}>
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

/** Wallet errors in plain words: what happened and what to do. */
function walletError(e: unknown): string {
  const err = e as { name?: string; code?: number; shortMessage?: string; message?: string } | undefined;
  const msg = `${err?.name ?? ""} ${err?.shortMessage ?? err?.message ?? ""}`;
  if (err?.code === 4001 || /UserRejected|rejected|denied/i.test(msg)) return "Cancelled in your wallet.";
  if (/ProviderNotFound|Provider not found/i.test(msg))
    // Phones have no wallet extensions: wallet apps (MetaMask, Rabby) open dapps in their own built-in browser.
    return typeof window !== "undefined" && window.matchMedia("(pointer: coarse)").matches
      ? "No wallet in this browser. Open this page in your wallet app's built-in browser (MetaMask, Rabby)."
      : "No browser wallet found. Install MetaMask or Rabby, then reload.";
  if (err?.code === -32002 || /already pending/i.test(msg)) return "Your wallet already has a request open. Check the wallet window.";
  if (/Unrecognized chain|4902|not been added|wallet_addEthereumChain/i.test(msg)) return "Your wallet could not add Elysium. Add chain 99901 in the wallet and try again.";
  return (err?.shortMessage ?? err?.message ?? "The wallet did not answer.").split("\n")[0];
}

/** A short message under the button, visible on every screen size, read out by screen readers. */
function WalletNote({ text, onClose, side }: { text: string; onClose: () => void; side: string }) {
  useEffect(() => {
    const t = setTimeout(onClose, 8000);
    return () => clearTimeout(t);
  }, [text, onClose]);
  return (
    <p role="alert" className={`glass glass-strong absolute ${side} top-12 z-50 w-64 max-w-[calc(100vw-2rem)] rounded-2xl px-4 py-3 text-[12.5px] text-text-2`}>
      {text}
    </p>
  );
}

/** Browser wallets. With several installed (EIP-6963), the user picks one; with one, it connects straight away. */
function InjectedConnect({ side }: { side: string }) {
  const { connectAsync, connectors, isPending } = useConnect();
  const [note, setNote] = useState("");
  const [choosing, setChoosing] = useState(false);
  const clear = useCallback(() => setNote(""), []);
  // Discovered wallets announce themselves (each has an rdns id); the generic connector is window.ethereum, which is
  // one of them whenever any were discovered, so it is only offered when nothing announced itself.
  const announced = connectors.filter((c) => c.id !== "injected");
  const options = announced.length ? announced : connectors.filter((c) => c.id === "injected");
  const box = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!choosing) return;
    const onDown = (e: MouseEvent) => !box.current?.contains(e.target as Node) && setChoosing(false);
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setChoosing(false);
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [choosing]);

  async function go(c: (typeof connectors)[number]) {
    setChoosing(false);
    setNote("");
    try {
      // A wallet on another network still connects; the header then asks to switch, as a separate, visible step.
      await connectAsync({ connector: c });
    } catch (e) {
      setNote(walletError(e));
    }
  }

  return (
    <span ref={box} className="relative inline-flex">
      <button
        className="btn btn-primary h-10"
        aria-haspopup={options.length > 1 ? "menu" : undefined}
        aria-expanded={options.length > 1 ? choosing : undefined}
        onClick={() => (options.length > 1 ? setChoosing((o) => !o) : options[0] ? go(options[0]) : setNote(walletError({ name: "ProviderNotFoundError" })))}
        disabled={isPending}
      >
        {isPending ? "Connecting…" : "Connect wallet"}
      </button>
      {choosing && (
        <div role="menu" aria-label="Choose a wallet" className={`glass glass-strong absolute ${side} top-12 z-50 w-60 max-w-[calc(100vw-2rem)] rounded-[20px] p-2`}>
          {options.map((c) => (
            <button
              key={c.uid}
              role="menuitem"
              className="flex h-11 w-full items-center gap-3 rounded-xl px-3 text-left text-[14px] hover:bg-white/[0.06]"
              onClick={() => go(c)}
            >
              {/* eslint-disable-next-line @next/next/no-img-element -- wallet-provided data: URI icon */}
              {c.icon && <img src={c.icon} alt="" width={20} height={20} className="rounded" />}
              {c.name}
            </button>
          ))}
        </div>
      )}
      {note && <WalletNote text={note} onClose={clear} side={side} />}
    </span>
  );
}

/** align: which edge of the button its menus and messages line up with ("end" for the right-hand header slot). */
export function ConnectButton({ align = "start" }: { align?: "start" | "end" }) {
  const { isConnected } = useAccount();
  const side = align === "end" ? "right-0" : "left-0";
  return isConnected ? <Connected side={side} /> : <InjectedConnect side={side} />;
}

/** True when a write can be sent: connected and on Elysium. */
export function useReady() {
  const { address, isConnected, chainId } = useAccount();
  return { address, ready: isConnected && chainId === chain.id };
}
