# MOPSY web

Frontend for MOPSY on Elysium (chain 99901), intended domain **mopsy.family**.
Next.js 16 (App Router, Cache Components), TypeScript, Tailwind CSS 4, wagmi 3, viem 2. Wallets: browser wallets only (MetaMask, Rabby, any EIP-6963 wallet; on phones, the wallet app's built-in browser). No accounts.

## Pages

| Route | What it does |
|---|---|
| `/` | The terms every launch is bound by (each tied to the contract that enforces it), the latest launches, and the V1 market (HYPE, held as WHYPE) with the factory's live status |
| `/explore` | Every launch, newest first: price and fully diluted value from each pool's live state, plus fees and mode. Search by name, symbol or address; filter by quote and mode |
| `/create` | The launch form. Mirrors every contract rule, shows the exact on-chain record, simulates `FairLaunchFactory.launch` before the wallet prompt, then opens the new token's page |
| `/token/[address]` | Live price and value. Trading through Uniswap's Universal Router 2.2.0, with minimum outputs from the real V4Quoter and Permit2 approvals. Also: holder rewards and claiming, sending pending trading fees, collecting LP fees, vesting schedules, and the full record (pool id, locked vs live liquidity, recipients) |
| `/launches` | Launches the connected wallet created, and launches that pay fees to it |
| `/portfolio` | Balances in MOPSY launches valued at the pool price, claimable rewards, and allocations vesting to the wallet |

No page shows invented data. Until the factory is deployed, every chain-dependent section says so. The Create form still works as a draft.

## Setup

```powershell
cd web
npm install
copy .env.example .env.local   # set NEXT_PUBLIC_FACTORY once MOPSY is deployed
npm run dev
```

The variables are documented in [.env.example](.env.example). For production, `npm run build:production` first runs `npm run check:env`, which checks:
- **Factory:** it is the factory recorded as verified in `deployments/99901.json`, and on every configured RPC its code and hook still match that record.
- **RPCs:** each is https and serves chain 99901.
- **Pre-launch:** with no factory the build is refused unless `MOPSY_PRELAUNCH=1`; pages then say MOPSY is not live yet.
- **Secrets:** no secret-looking `NEXT_PUBLIC_` variable is set.

**RPC failover:** reads try each configured endpoint in turn, then the public Elysium RPC (https configurations only). Each endpoint has a 10 s timeout and gets one retry, only for failures that are safe to repeat. Transactions always go through the user's wallet, so nothing can be sent twice. Reads that fail are retried every 10 s and when the browser comes back online. Pages report a read failure instead of showing an empty state.

**Security headers:** Content-Security-Policy, `X-Frame-Options: DENY`, `Cross-Origin-Opener-Policy: same-origin`, HSTS, `nosniff`, a referrer policy and a permissions policy. They are set in `next.config.ts`.

**Vercel:** `vercel.json` (Root Directory `web`) runs `npm run build:production`. Project setup and environment variables: [docs/DEPLOYMENT.md](../docs/DEPLOYMENT.md) section G.

ABIs come from the Foundry build, so the UI can't drift from the contracts:

```powershell
forge build; node web/scripts/gen-abis.mjs
```

## Checks

```powershell
npx tsc --noEmit; npm run lint; npm run build
npm run e2e   # browser tests on a local Elysium fork: see e2e/README.md
```

## Design

- **Look:** cinematic and dark.
  - A WebGL light field behind every page.
  - A liquid-metal 3D "Core" on the landing page that moves with the scroll story (GSAP ScrollTrigger, three.js / React Three Fiber).
  - Glass panels for the working surfaces.
- **Type:** Cormorant Garamond for display, Manrope for the interface, IBM Plex Mono for figures and addresses.
- **Motion:** respects `prefers-reduced-motion`. Animations stop, and neither WebGL layer redraws while idle.
- **Loading:** shaders compile off the main thread, and the 3D layers start after first paint.

## Known limits

- **Discovery** reads launches from chain with no indexer. Immutable launch data is cached, and Explore pages 24 at a time. This was measured at 150 launches. Portfolio still reads one balance per launch, so add event indexing past a few thousand launches.
- **Market:** V1 launches pair with HYPE only. Create shows a read-only "Paired with" row and always sends WHYPE; the app checks `isQuoteAsset(WHYPE)` and the factory enforces its allow-list. A later market is enabled on chain by the owner, then added to `QUOTE_CANDIDATES` (`src/lib/chain.ts`) with a real selector in Create. The HYPE mark is Hyperliquid's official blob from their brand kit; Hyper Foundation owns the marks, so the name is shown as Hyperliquid™.
- **Trading:** exact-input swaps through Universal Router 2.2.0. Payment is in WHYPE, with a one-click HYPE wrap; there's no native-HYPE route.
- **Real wallets:** none tested yet, and no factory exists on mainnet. Every flow is covered by browser tests on a mainnet fork.
