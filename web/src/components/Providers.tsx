"use client";

import { useState, type ReactNode } from "react";
import { WagmiProvider } from "wagmi";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { PrivyProvider } from "@privy-io/react-auth";
import { WagmiProvider as PrivyWagmiProvider, createConfig as createPrivyWagmiConfig } from "@privy-io/wagmi";
import { chain, transports, wagmiConfig } from "@/lib/chain";
import { PRIVY_APP_ID, PRIVY_CLIENT_ID, PRIVY_ENABLED, privyConfig } from "@/lib/privy";

// Same chain and transports either way; only the connector list differs, so hook types stay identical.
const privyWagmiConfig = PRIVY_ENABLED
  ? (createPrivyWagmiConfig({ chains: [chain], transports, ssr: true }) as unknown as typeof wagmiConfig)
  : undefined;

export default function Providers({ children }: { children: ReactNode }) {
  const [qc] = useState(
    () => new QueryClient({ defaultOptions: { queries: { staleTime: 15_000, refetchOnWindowFocus: false, retry: 2 } } }),
  );
  // wagmi's ssr mode starts disconnected on server and client alike, so pages render on the server and
  // wallet state fills in after hydration.
  const app = children;

  if (privyWagmiConfig)
    return (
      <PrivyProvider appId={PRIVY_APP_ID} clientId={PRIVY_CLIENT_ID} config={privyConfig}>
        <QueryClientProvider client={qc}>
          <PrivyWagmiProvider config={privyWagmiConfig}>{app}</PrivyWagmiProvider>
        </QueryClientProvider>
      </PrivyProvider>
    );

  return (
    <WagmiProvider config={wagmiConfig}>
      <QueryClientProvider client={qc}>{app}</QueryClientProvider>
    </WagmiProvider>
  );
}
