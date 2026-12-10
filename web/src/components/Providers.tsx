"use client";

import { createContext, useEffect, useState, type ReactNode } from "react";
import { Hydrate, WagmiContext } from "wagmi";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { wagmiConfig } from "@/lib/chain";

/** False on the server and while the page hydrates; true once it has. */
const Hydrated = createContext(false);

export default function Providers({ children }: { children: ReactNode }) {
  const [qc] = useState(
    () => new QueryClient({ defaultOptions: { queries: { staleTime: 15_000, refetchOnWindowFocus: false, retry: 2 } } }),
  );
  // Parts of a page (anything under a Suspense boundary, the header included) hydrate after the root. Wallet state
  // lives outside React, so if the wallet reconnected before they hydrated they would render "connected" against
  // server HTML that said "disconnected" (React error #418). Changing this context makes React finish hydrating every
  // pending boundary first; only then does wagmi restore and reconnect the wallet (Hydrate mounts after it).
  const [hydrated, setHydrated] = useState(false);
  // eslint-disable-next-line react-hooks/set-state-in-effect -- intentional: this update is what makes React finish pending boundaries first
  useEffect(() => setHydrated(true), []);
  return (
    <WagmiContext.Provider value={wagmiConfig}>
      {hydrated && <Hydrate config={wagmiConfig}>{null}</Hydrate>}
      <QueryClientProvider client={qc}>
        <Hydrated.Provider value={hydrated}>{children}</Hydrated.Provider>
      </QueryClientProvider>
    </WagmiContext.Provider>
  );
}
