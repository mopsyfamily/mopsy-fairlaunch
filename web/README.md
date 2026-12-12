# MOPSY web

Frontend for MOPSY on Elysium (chain 99901), live at **[mopsy.family](https://mopsy.family)**.
Next.js 16 (App Router, Cache Components), TypeScript, Tailwind CSS 4, wagmi 3, viem 2. Wallets: browser wallets only (MetaMask, Rabby, any EIP-6963 wallet; on phones, the wallet app's built-in browser). No accounts.

## Pages

| Route | What it does |
|---|---|
| `/` | The two launch modes, the terms every launch is bound by (each tied to the contract that enforces it), the fee flow, and the latest launches |
| `/explore` | Every launch, newest first: price and fully diluted value from each pool's or curve's live state, plus fees and mode. Search by name, symbol or address; filter by mode and sort |
| `/create` | The launch form for Direct and bonding-curve launches. Mirrors every contract rule, shows the exact on-chain record, simulates the launch before the wallet prompt, then opens the new token's page |
| `/token/[address]` | Live price, chart and holders. Bonding launches trade on the curve until they graduate; pools trade through Uniswap's Universal Router 2.2.0, in native HYPE or WHYPE, with minimum outputs from the real V4Quoter. Also: holder rewards and claiming, sending pending trading fees, the creator-buy lock, and the full record (pool id, locked vs live liquidity, fee recipients) |
| `/portfolio` | Holdings: balances valued at the pool or curve price, claimable rewards, and My locks (countdown, beneficiary, history, unlock). My launches (`?tab=launches`, also reached from `/launches`): launches the wallet created or that pay fees to it |
| `/claim` | Social fee claims: sign in with the account a launch named, then claim to your wallet |
| `/admin` | LP fee collection for the protocol's locked positions (not indexed) |
| `/terms`, `/privacy` | Terms of use and privacy notice |

No page shows invented data. A pre-launch build (`MOPSY_PRELAUNCH=1`, no factory) says so in every chain-dependent section.

## Setup

```powershell
cd web
npm install
copy .env.example .env.local   # set NEXT_PUBLIC_FACTORY to the deployed factory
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
  - The Ripple Core on the landing page: a ray-marched ribbon (three.js / React Three Fiber) that moves with the scroll story (GSAP ScrollTrigger).
  - Glass panels for the working surfaces.
- **Type:** Cormorant Garamond for display, Manrope for the interface, IBM Plex Mono for figures and addresses.
- **Motion:** respects `prefers-reduced-motion`. Animations stop, and neither WebGL layer redraws while idle.
- **Loading:** shaders compile off the main thread, and the 3D layers start after first paint.

## Known limits

- **Discovery** reads launches from chain with no indexer. Immutable launch data is cached, and Explore pages 24 at a time. This was measured at 150 launches. Portfolio still reads one balance per launch, so add event indexing past a few thousand launches ([mopsy-indexer](https://github.com/mopsyfamily/mopsy-indexer) indexes the same events).
- **Market:** WHYPE is the only quote asset the factory accepts today, so every launch pairs with HYPE. Create shows a read-only "Paired with" row and always sends WHYPE; the app checks `isQuoteAsset(WHYPE)` and the factory enforces its allow-list. A later market is enabled on chain by the owner, then added to `QUOTE_CANDIDATES` (`src/lib/chain.ts`) with a real selector in Create. The HYPE icon is a neutral MOPSY mark, not Hyper Foundation's logo (see the root docs/DEPLOYMENT.md, "Third-party marks").
- **Trading:** exact-input swaps only. Pool trades default to native HYPE: the router wraps on buys and unwraps on sells in the same transaction. Permit2 approvals are needed only when paying in WHYPE and for sells.
- **Tests:** every flow is covered by browser tests on a mainnet fork (see e2e/README.md).
