"use client";

import dynamic from "next/dynamic";
import { useState, type ReactNode } from "react";
import { WagmiProvider } from "wagmi";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { wagmiConfig } from "@/lib/chain";
import { PRIVY_ENABLED } from "@/lib/privy";

// NEXT_PUBLIC_ values are inlined at build time: without a Privy app id this branch is dead code and the
// Privy, WalletConnect and Coinbase SDKs are left out of the bundle entirely.
const PrivyShell = process.env.NEXT_PUBLIC_PRIVY_APP_ID ? dynamic(() => import("./PrivyShell")) : null;

export default function Providers({ children }: { children: ReactNode }) {
  const [qc] = useState(
    () => new QueryClient({ defaultOptions: { queries: { staleTime: 15_000, refetchOnWindowFocus: false, retry: 2 } } }),
  );
  // wagmi's ssr mode starts disconnected on server and client alike, so pages render on the server and
  // wallet state fills in after hydration.
  if (PRIVY_ENABLED && PrivyShell) return <PrivyShell client={qc}>{children}</PrivyShell>;

  return (
    <WagmiProvider config={wagmiConfig}>
      <QueryClientProvider client={qc}>{children}</QueryClientProvider>
    </WagmiProvider>
  );
}
