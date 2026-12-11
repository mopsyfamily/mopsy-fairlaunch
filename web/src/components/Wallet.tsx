"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { useAccount, useBalance, useConnect, useDisconnect, useSwitchChain } from "wagmi";
import { PUBLIC_RPC, RPCS, chain, explorer } from "@/lib/chain";
import { fmt, short } from "@/lib/mopsy";

// The RPC a wallet is offered when it adds Elysium: the public one, never this site's own endpoint. A local fork build
// (no https RPC) offers the fork itself, so a test wallet never signs on mainnet.
const WALLET_RPC = RPCS[0].startsWith("https://") ? PUBLIC_RPC : RPCS[0];
// Official download pages only.
const INSTALL = [
  ["MetaMask", "https://metamask.io/download/"],
  ["Rabby", "https://rabby.io/"],
] as const;
// Phones have no wallet extensions: wallet apps open sites in their own built-in browser.
const isPhone = () => typeof window !== "undefined" && window.matchMedia("(pointer: coarse)").matches;
const NewTab = () => <span className="sr-only">(opens in a new tab)</span>;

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
  const [details, setDetails] = useState(false);
  const closeDetails = useCallback(() => setDetails(false), []); // stable: the panel focuses itself once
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
      <span className="relative inline-flex gap-2">
        <button
          className="btn btn-primary h-10"
          disabled={isPending}
          onClick={() => {
            setDetails(false);
            switchChainAsync({
              chainId: chain.id,
              // If the wallet doesn't know Elysium yet, it adds it with these details (it asks the user first).
              addEthereumChainParameter: {
                chainName: chain.name,
                nativeCurrency: chain.nativeCurrency,
                rpcUrls: [WALLET_RPC],
                blockExplorerUrls: [chain.blockExplorers.default.url],
              },
            }).catch((e) => {
              // wagmi reports any failed network add as a user rejection; the wallet's own error is its cause.
              const cause = (e as { cause?: { code?: number } }).cause;
              const text = cause?.code !== undefined && cause.code !== 4001 ? "" : walletError(e);
              // The user's own "no", or a request already open, is said in a note; anything else means the wallet
              // couldn't switch or add Elysium itself, so show how to add it by hand.
              if (text === CANCELLED || text === PENDING) setNote(text);
              else setDetails(true);
            });
          }}
        >
          {isPending ? "Check your wallet…" : "Switch to Elysium"}
        </button>
        <button
          className="btn btn-ghost h-10 w-10 px-0 text-[15px]"
          aria-label="Elysium network details"
          aria-expanded={details}
          onClick={() => setDetails((d) => !d)}
        >
          ?
        </button>
        {details && <NetworkDetails side={side} onClose={closeDetails} />}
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
        <div role="menu" className={`glass glass-strong pop-in absolute ${side} top-12 z-50 w-72 max-w-[calc(100vw-2rem)] rounded-[20px] p-2`}>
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

const CANCELLED = "Cancelled in your wallet.";
const NO_WALLET = "no-wallet";
const PENDING = "Your wallet already has a request open. Open the wallet to answer it.";

/** Wallet errors in plain words: what happened and what to do. */
function walletError(e: unknown): string {
  const err = e as { name?: string; code?: number; shortMessage?: string; message?: string } | undefined;
  const msg = `${err?.name ?? ""} ${err?.shortMessage ?? err?.message ?? ""}`;
  if (err?.code === 4001 || /UserRejected|rejected|denied/i.test(msg)) return CANCELLED;
  if (/ProviderNotFound|Provider not found/i.test(msg)) return NO_WALLET;
  if (err?.code === -32002 || /already pending/i.test(msg)) return PENDING;
  if (/Unrecognized chain|4902|not been added|wallet_addEthereumChain/i.test(msg)) return "Your wallet could not add Elysium. Use the network details (?) to add it by hand.";
  return (err?.shortMessage ?? err?.message ?? "The wallet did not answer.").split("\n")[0];
}

/** A panel that stays until closed (it holds links and copy buttons): Escape or the close button dismisses it. */
function Panel({ label, side, onClose, children }: { label: string; side: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    ref.current?.focus();
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <div
      ref={ref}
      role="dialog"
      aria-label={label}
      tabIndex={-1}
      // Near-opaque: it holds values to read and copy, so the page must not show through.
      className={`glass pop-in absolute ${side} top-12 z-50 w-80 max-w-[calc(100vw-2rem)] rounded-[20px] bg-[rgb(14_12_11/0.96)] p-4 text-[13.5px] text-text-2 outline-none`}
    >
      <div className="flex items-start justify-between gap-3">
        <p className="label pt-1">{label}</p>
        <button className="-mr-2 -mt-2 grid h-11 w-11 place-items-center rounded-full text-text-2 hover:text-text" aria-label="Close" onClick={onClose}>
          ×
        </button>
      </div>
      {children}
    </div>
  );
}

function CopyButton({ value, label }: { value: string; label: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      className="h-11 shrink-0 rounded-xl px-3 text-[12.5px] text-text-2 hover:bg-white/[0.06] hover:text-text"
      aria-label={`Copy ${label}`}
      onClick={async () => {
        await navigator.clipboard.writeText(value).catch(() => undefined);
        setDone(true);
        setTimeout(() => setDone(false), 1500);
      }}
    >
      {done ? "Copied" : "Copy"}
    </button>
  );
}

/** Everything needed to add Elysium by hand, for wallets that can't add it from the site. */
function NetworkDetails({ side, onClose }: { side: string; onClose: () => void }) {
  const rows = [
    ["Network name", chain.name],
    ["RPC URL", WALLET_RPC],
    ["Chain ID", String(chain.id)],
    ["Currency symbol", chain.nativeCurrency.symbol],
    ["Block explorer", chain.blockExplorers.default.url],
  ] as const;
  return (
    <Panel label="Elysium network" side={side} onClose={onClose}>
      <p className="mt-2">
        MOPSY runs on Elysium. &ldquo;Switch to Elysium&rdquo; asks your wallet to add it; if your wallet can&rsquo;t, add a
        network with these details:
      </p>
      <dl className="mt-3 grid gap-1">
        {rows.map(([k, v]) => (
          <div key={k} className="flex items-center justify-between gap-2 border-t border-line pt-1">
            <div className="min-w-0">
              <dt className="text-[11.5px] text-text-3">{k}</dt>
              <dd className="num break-all text-[12.5px] text-text">{v}</dd>
            </div>
            <CopyButton value={v} label={k} />
          </div>
        ))}
      </dl>
    </Panel>
  );
}

/** No wallet in this browser: how to get one, or (on a phone) how to open MOPSY inside a wallet app. */
function WalletHelp({ side, onClose }: { side: string; onClose: () => void }) {
  const phone = isPhone();
  const here = typeof window !== "undefined" ? window.location.href : "";
  // MetaMask's documented link into its in-app browser: link.metamask.io/dapp/<host and path, no scheme>.
  const metamask = typeof window !== "undefined" ? `https://link.metamask.io/dapp/${window.location.host}${window.location.pathname}` : "";
  const installs = (
    <ul className="mt-2 grid gap-1">
      {INSTALL.map(([name, href]) => (
        <li key={name}>
          <a className="flex h-11 items-center justify-between rounded-xl px-3 text-text hover:bg-white/[0.06]" href={href} target="_blank" rel="noreferrer">
            {name} <span className="text-[12px] text-text-3">{new URL(href).host}</span>
            <NewTab />
          </a>
        </li>
      ))}
    </ul>
  );
  return phone ? (
    <Panel label="Open in a wallet app" side={side} onClose={onClose}>
      <p className="mt-2">This browser has no wallet. Wallet apps open MOPSY in their own built-in browser.</p>
      <a className="btn btn-primary mt-3 w-full" href={metamask}>
        Open in MetaMask
      </a>
      <div className="mt-3 flex items-center justify-between gap-2">
        <p>Rabby: open the app&rsquo;s browser and paste this page&rsquo;s link.</p>
        <CopyButton value={here} label="this page's link" />
      </div>
      <p className="mt-4 border-t border-line pt-3 text-text-3">No wallet app yet? Official downloads:</p>
      {installs}
    </Panel>
  ) : (
    <Panel label="No browser wallet found" side={side} onClose={onClose}>
      <p className="mt-2">MOPSY works with browser wallets. Install one from its official site, create or import an account, then reload this page.</p>
      {installs}
      <button className="btn btn-ghost mt-3 h-10 w-full" onClick={() => window.location.reload()}>
        I&rsquo;ve installed one: reload
      </button>
    </Panel>
  );
}

/** A short message under the button, visible on every screen size, read out by screen readers. */
function WalletNote({ text, onClose, side }: { text: string; onClose: () => void; side: string }) {
  useEffect(() => {
    const t = setTimeout(onClose, 8000);
    return () => clearTimeout(t);
  }, [text, onClose]);
  return (
    <p role="alert" className={`glass glass-strong pop-in absolute ${side} top-12 z-50 w-64 max-w-[calc(100vw-2rem)] rounded-2xl px-4 py-3 text-[12.5px] text-text-2`}>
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
        {isPending ? "Check your wallet…" : "Connect wallet"}
      </button>
      {choosing && (
        <div role="menu" aria-label="Choose a wallet" className={`glass glass-strong pop-in absolute ${side} top-12 z-50 w-60 max-w-[calc(100vw-2rem)] rounded-[20px] p-2`}>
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
      {note === NO_WALLET ? <WalletHelp side={side} onClose={clear} /> : note && <WalletNote text={note} onClose={clear} side={side} />}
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
