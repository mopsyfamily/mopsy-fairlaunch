# SOREYA web

Frontend for SOREYA on Elysium (chain 99901), intended domain **soreya.family**.
Next.js 16 (App Router, Cache Components), TypeScript, Tailwind CSS 4, wagmi 3, viem 2, Privy.

## Pages

| Route | What it does |
|---|---|
| `/` | The terms every launch is bound by (each tied to the contract that enforces it), the latest launches, and the quote assets, read live from chain |
| `/explore` | Every launch, newest first: price and fully diluted value from each pool's live state, plus fees and mode. Search by name, symbol or address; filter by quote and mode |
| `/create` | The launch form. Mirrors every contract rule, shows the exact on-chain record, simulates `FairLaunchFactory.launch` before the wallet prompt, then opens the new token's page |
| `/token/[address]` | Live price and value. Trading through Uniswap's Universal Router 2.2.0, with minimum outputs from the real V4Quoter and Permit2 approvals. Also: holder rewards and claiming, sending pending trading fees, collecting LP fees, vesting schedules, and the full record (pool id, locked vs live liquidity, recipients) |
| `/launches` | Launches the connected wallet created, and launches that pay fees to it |
| `/portfolio` | Balances in SOREYA launches valued at the pool price, claimable rewards, and allocations vesting to the wallet |

No page shows invented data. Until the factory is deployed, every chain-dependent section says so. The Create form still works as a draft.

## Setup

```powershell
cd web
npm install
copy .env.example .env.local   # set NEXT_PUBLIC_FACTORY once SOREYA is deployed
npm run dev
```

- `NEXT_PUBLIC_FACTORY`: the SOREYA factory on Elysium mainnet. The hook, locker and vault addresses are read from it.
- `NEXT_PUBLIC_PRIVY_APP_ID` (optional): enables Privy wallet connection. External wallets only; there are no embedded wallets. Without it the app uses the browser wallet directly.
- `NEXT_PUBLIC_RPC_URL` (optional): comma-separated RPC endpoints. Defaults to the public Elysium RPC.

ABIs come from the Foundry build, so the UI can't drift from the contracts:

```powershell
forge build; node web/scripts/gen-abis.mjs
```

## Checks

```powershell
npx tsc --noEmit; npm run lint; npm run build
```

## Design

The site reads like a public ledger:
- **Colors:** warm paper and ink with hairline rules. Vermilion is the only accent and marks only the primary action and focus.
- **Type:** Newsreader for display, Schibsted Grotesk for the interface, DM Mono for figures and addresses.
- **Motion:** a one-time rule draw and headline settle, disabled under `prefers-reduced-motion`.

## Known limits

- **Lists read everything.** Explore, My launches, Portfolio and the allocation lists read all launches and vault schedules in one multicall each. That's fine for hundreds; add event indexing past that (marked `shortcut:` in code).
- **Quote assets:** only the known candidates are checked against `isQuoteAsset` (WHYPE, kHYPE, vkHYPE, kmHYPE). xStocks need adding to `QUOTE_CANDIDATES` once they exist on Elysium.
- **Trading:** exact-input swaps with a fixed 1% slippage limit. Payment is in WHYPE, with a one-click HYPE wrap; there's no native-HYPE route.
- **Not yet tried with a real wallet:** no factory exists on chain, so trading, launching and claiming haven't run end to end in the browser. The contract side of every call is covered by the fork tests.
