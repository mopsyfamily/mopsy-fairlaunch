"use client";

import { usePrivy } from "@privy-io/react-auth";

/** Privy's wallet picker. Loaded only in builds with a Privy app id (see Wallet.tsx). */
export default function PrivyConnect() {
  const { connectWallet, ready } = usePrivy();
  return (
    <button className="btn btn-primary h-10" onClick={() => connectWallet()} disabled={!ready}>
      Connect wallet
    </button>
  );
}
