"use client";

import { useAccount, useChainId, useConnect, useDisconnect, useSwitchChain } from "wagmi";
import { usePrivy } from "@privy-io/react-auth";
import { chain } from "@/lib/chain";
import { PRIVY_ENABLED } from "@/lib/privy";
import { short } from "@/lib/soreya";

const btn =
  "inline-flex h-9 items-center gap-2 border border-ink px-3.5 text-[13px] font-medium transition-colors hover:bg-ink hover:text-paper disabled:opacity-50";

function Connected() {
  const { address } = useAccount();
  const chainId = useChainId();
  const { switchChain, isPending } = useSwitchChain();
  const { disconnect } = useDisconnect();
  if (chainId !== chain.id)
    return (
      <button className={btn} onClick={() => switchChain({ chainId: chain.id })} disabled={isPending}>
        {isPending ? "Switching…" : "Switch to Elysium"}
      </button>
    );
  return (
    <button className={btn} onClick={() => disconnect()} title="Disconnect">
      <span className="num">{address ? short(address) : ""}</span>
    </button>
  );
}

function PrivyConnect() {
  const { connectWallet, ready } = usePrivy();
  return (
    <button className={btn} onClick={() => connectWallet()} disabled={!ready}>
      Connect wallet
    </button>
  );
}

function InjectedConnect() {
  const { connect, connectors, isPending, error } = useConnect();
  const injected = connectors[0];
  return (
    <span className="inline-flex items-center gap-3">
      {error && <span className="text-[12px] text-brick">{error.message.split("\n")[0]}</span>}
      <button className={btn} onClick={() => injected && connect({ connector: injected })} disabled={isPending || !injected}>
        {isPending ? "Connecting…" : "Connect wallet"}
      </button>
    </span>
  );
}

export function ConnectButton() {
  const { isConnected } = useAccount();
  if (isConnected) return <Connected />;
  return PRIVY_ENABLED ? <PrivyConnect /> : <InjectedConnect />;
}

/** True when a write can be sent: connected and on Elysium. */
export function useReady() {
  const { address, isConnected } = useAccount();
  const chainId = useChainId();
  return { address, ready: isConnected && chainId === chain.id };
}
