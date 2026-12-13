# Browser E2E on a local Elysium fork

The app runs against a private, in-memory copy of Elysium mainnet:
- **Real contracts:** the real Uniswap v4 PoolManager, PositionManager, Universal Router 2.2.0, V4Quoter, Permit2, WHYPE and Kinetiq tokens, plus MOPSY deployed onto the fork.
- **Nothing leaves your machine:** no transaction reaches the real chain and no real funds are involved.

## How it works

- **Wallet:** `wallet.ts` injects a minimal EIP-1193 wallet as `window.ethereum`, so the app runs its normal injected-wallet code. Requests go to the fork, where anvil signs with its public test accounts.
  - It can start on another chain, to test the switch-network flow.
  - It can reject the next transaction with error 4001, like a user pressing "Reject".
- **Assertions:** they read the chain directly (`chain.ts`), so a test passes only when the contracts actually changed state.
- **Fresh state:** each run starts from the same snapshot, taken right after deployment (`global-setup.ts`).
- **Plain test wallets:** on Elysium mainnet, anvil's ten public accounts carry EIP-7702 delegations that forward any
  HYPE they receive to another address. The fork copies them, so global setup removes that code before the snapshot.
  Otherwise native HYPE paid to a test wallet, from a sell or a refund, would disappear.

## Run

```powershell
# 1. Fork Elysium mainnet locally
anvil --fork-url https://rpc.elysium.kinetiq.xyz --port 8545 --chain-id 99901 --block-time 1

# 2. Deploy MOPSY onto the fork (refuses anything but anvil's test account and test balance)
forge script script/DeployLocal.s.sol --rpc-url http://127.0.0.1:8545 --broadcast --unlocked --sender 0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266

# 3. Build and serve the app against the fork (separate output folder; port 3211)
cd web
$env:NEXT_DIST_DIR=".next-e2e"; $env:NEXT_PUBLIC_FACTORY="<FACTORY from step 2>"; $env:NEXT_PUBLIC_RPC_URL="http://127.0.0.1:8545"; npx next build
$env:NEXT_DIST_DIR=".next-e2e"; npx next start --port 3211

# 4. Run (uses your installed Chrome)
$env:E2E_FACTORY="<FACTORY from step 2>"; npm run e2e
```

**Locker** (`locker.spec.ts`) also needs the standalone TokenLocker on the fork. Deploy it after step 2, then add
`$env:NEXT_PUBLIC_LOCKER="<TokenLocker>"` to the build and `$env:E2E_TOKEN_LOCKER="<TokenLocker>"` to the run.
Without it those tests are skipped. With anvil's test account the script writes no deployments file:

```powershell
forge script script/DeployTokenLocker.s.sol --rpc-url http://127.0.0.1:8545 --broadcast --unlocked --sender 0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266
```

On a fresh fork, step 2 deploys the factory to `0x998abeb3E57409262aE5b751f60747921B33613E` (v2: the social vault
takes the deployer nonce before the hook and the factory).

**MOPSY V3** (`v3.spec.ts`: TOKEN/MOPSY pairs) needs the V3 factory on the same fork, deployed after step 2 and before
the first run (the snapshot is taken then). The fork must be at a block after 23,556,693 (MOPSY's launch). The script
checks the real Safes and roles on the fork; anvil's account 0 deploys:

```powershell
$env:OWNER="0x13734839c1EBbBe483cF725328517C3613260218"; $env:TREASURY="0xe6F196fB4f618eB9F951c9E60Edf8662c2Ead843"
$env:LP_COLLECTOR="0x31c238f2498F210d7b7f5D98172c8E6632839f4b"; $env:ATTESTER="0x7A1D27B222e43b71651BC4AfA85165AcD7FB126E"
forge script script/DeployV3.s.sol --rpc-url http://127.0.0.1:8545 --broadcast --unlocked --sender 0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266
```

Add `$env:NEXT_PUBLIC_FACTORY_V3="<factory it prints>"` to the build and `$env:E2E_FACTORY_V3="<same>"` to the run.
Without it the spec is skipped. To run a second fork beside another one, start anvil on another port and set
`E2E_FORK_RPC` (for example `http://127.0.0.1:8547`) and `E2E_BASE_URL`; that fork keeps its own snapshot file.

**Dual Launch** (`bonding.spec.ts`) sets the bonding reference start market cap itself, as the factory owner
(DeployLocal makes anvil #1 the owner). Its pending-graduation test briefly replaces the PositionManager's code on the
fork to make one graduation fail, then restores it.

**v2 social claims** (`v2-protocol-social.spec.ts`) need the server's social settings at build and start time, with
local placeholders only: `SOCIAL_SESSION_SECRET` (any random 32+ characters; the spec mints its session cookie with
it, passed as `E2E_SOCIAL_SECRET`), `ATTESTER_PRIVATE_KEY` set to anvil account #5's public test key (DeployLocal makes
#5 the attester), and placeholder `GITHUB_CLIENT_ID` / `GITHUB_CLIENT_SECRET` (no request reaches GitHub: the spec
stubs the handle look-up and the OAuth round-trip is covered by `scripts/social.test.mjs`). Without
`E2E_SOCIAL_SECRET` those tests are skipped.

**Against the real deployment procedure instead of `DeployLocal`:** on a fresh fork at port 8545, run
`R=http://127.0.0.1:8545 bash ops/rehearse-mainnet.sh` (Safe owner and treasury, `Deploy.s.sol`, `Verify.s.sol`). Build
the app with the factory it prints, then run with `E2E_FACTORY=<factory>` and `E2E_OWNER=<owner Safe>`. The market test
impersonates the Safe to toggle the quote asset. Use a fresh fork for each full run: global setup snapshots the fork on
its first run and reverts to that snapshot on every later run.

## Pre-launch build

`prelaunch.spec.ts` checks the build Vercel serves before any contract exists. It needs no fork and is skipped in normal runs:

```powershell
$env:MOPSY_PRELAUNCH="1"; $env:NEXT_DIST_DIR=".next-e2e-prod"; npm run build:production
$env:NEXT_DIST_DIR=".next-e2e-prod"; npx next start --port 3212
$env:E2E_PRELAUNCH="1"; $env:E2E_BASE_URL="http://localhost:3212"; npx playwright test prelaunch
```

## What is covered

`launch-trade.spec.ts` runs in order, each step on chain:
1. **Wrong network:** a wallet on the wrong network is asked to switch, then connects.
2. **Pure Fair launch:** a wallet rejection leaves the chain untouched, then the launch lands. Terms, fees and the locker owning the position are checked.
3. **Buy with native HYPE:**
   - one transaction, with no wrap and no approvals;
   - nothing is left in the router;
   - the WHYPE route still works through its two Permit2 approvals.
4. **Sell:**
   - for exactly the HYPE shown (exact-out): the HYPE received equals the transaction's `TRANSFER`, at most the tokens
     entered are sold, and WHYPE left in the router stays there;
   - for WHYPE, exact-in, through the same router.

   Then "Max" leaves a gas reserve when paying in HYPE.
5. **Transaction lifecycle:**
   - A double click sends one transaction.
   - If the RPC drops while waiting for the receipt, the button becomes "Check status" and never sends twice.
   - After a reload, an unresolved transaction is picked up and resolved.
   - A quote outage is reported as a network problem and the trade can't be sent without a live quote.
6. **Slippage protection:** another wallet's trade lands first, and the stale quote reverts with balances unchanged.
7. **Holder rewards:** credited by the other wallet's trade, then claimed from Portfolio for the exact amount.
8. **Fees and the LP lock:**
   - Fees are distributed, and LP fees collected with liquidity unchanged.
   - Moving the position out of the locker reverts.
9. **Flexible launch:** a vesting allocation is released after the schedule, measured in chain time.
10. **Discovery:** Explore search and My launches show both launches.
11. **Phone layout:** every route fits a phone screen.

`perf.spec.ts` covers Core Web Vitals, main-thread long tasks, JS downloaded and landing-page frame rate, at desktop and phone sizes.

`wallet.spec.ts` covers the wallet connection itself:
- no wallet installed, and a refused connection;
- choosing between several EIP-6963 wallets;
- the session restoring on reload, and a disconnect that survives a reload;
- account and network switches made in the wallet;
- an RPC outage that is reported and then recovers by itself;
- the security headers, with no Content-Security-Policy violations anywhere in the run.

`a11y.spec.ts` runs an axe-core WCAG 2.2 AA scan of every route at desktop and phone size, checks keyboard focus, and checks that under reduced motion nothing keeps animating and neither WebGL layer redraws while idle.

`discovery.spec.ts` measures Explore and Portfolio with many launches. It is skipped unless `E2E_STRESS=1`, and in that mode the fork is not reset:

```powershell
node e2e/seed-launches.mjs <FACTORY> 1000   # fork only: refuses any other chain
$env:E2E_STRESS="1"; npx playwright test e2e/discovery.spec.ts
```

The next normal run reverts the fork to the post-deploy snapshot, removing the seeded launches.

`stress-payouts.spec.ts` is the keeper at scale: N holders on one launch, paid exactly once, including after a
crash. It is skipped unless `E2E_STRESS=<holders>` (at least 600: the crash is simulated after the keeper's third
payout transaction of 200), and runs on its own:

```powershell
$env:E2E_STRESS="1000"; npx playwright test stress-payouts
```

`social-hardening.spec.ts` attacks sign-in and claims:
- forged and stale OAuth callbacks;
- expired, tampered and revoked sessions;
- requests from other sites;
- a replayed authorization.

Its store-outage test runs only against a second server whose Upstash URL points nowhere:

```powershell
$env:UPSTASH_REDIS_REST_URL="http://127.0.0.1:9"; $env:UPSTASH_REDIS_REST_TOKEN="x"; npx next start --port 3216
$env:E2E_STORE_DOWN_BASE="http://localhost:3216"; npx playwright test social-hardening
```

**Skipped in a normal run (7, all on purpose):** the store-outage test (1, needs `E2E_STORE_DOWN_BASE`), `prelaunch.spec.ts` (4, needs `E2E_PRELAUNCH` and the pre-launch
build), `discovery.spec.ts` (1, needs `E2E_STRESS=1` on a seeded fork) and `stress-payouts.spec.ts` (1, needs
`E2E_STRESS=<holders>`).
