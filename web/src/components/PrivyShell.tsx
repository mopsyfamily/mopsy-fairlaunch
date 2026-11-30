"use client";

import type { ReactNode } from "react";
import type { QueryClient } from "@tanstack/react-query";
import { QueryClientProvider } from "@tanstack/react-query";
import { PrivyProvider } from "@privy-io/react-auth";
import { WagmiProvider as PrivyWagmiProvider, createConfig as createPrivyWagmiConfig } from "@privy-io/wagmi";
import { BATCH, POLLING_MS, chain, transports, wagmiConfig } from "@/lib/chain";
import { PRIVY_APP_ID, PRIVY_CLIENT_ID, privyConfig } from "@/lib/privy";

// Loaded only when NEXT_PUBLIC_PRIVY_APP_ID is set at build time (see Providers.tsx), so builds without Privy
// never ship its SDKs. Same chain and transports as the injected setup, so hook types stay identical.
const privyWagmiConfig = createPrivyWagmiConfig({ chains: [chain], transports, ssr: true, pollingInterval: POLLING_MS, batch: BATCH }) as unknown as typeof wagmiConfig;

export default function PrivyShell({ client, children }: { client: QueryClient; children: ReactNode }) {
  return (
    <PrivyProvider appId={PRIVY_APP_ID} clientId={PRIVY_CLIENT_ID} config={privyConfig}>
      <QueryClientProvider client={client}>
        <PrivyWagmiProvider config={privyWagmiConfig}>{children}</PrivyWagmiProvider>
      </QueryClientProvider>
    </PrivyProvider>
  );
}
