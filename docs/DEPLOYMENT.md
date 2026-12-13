# MOPSY mainnet deployment runbook (Elysium, chain 99901)

Current status, missing inputs and the live GO/NO-GO: [MAINNET-READINESS.md](MAINNET-READINESS.md). RPC choice and benchmarks: [RPC.md](RPC.md).

Follow these steps in order. Every command is a dry run or read-only unless it is marked **SENDS**.

Two steps spend money:
- **B4** deploys the contracts.
- **D3** is a small real launch.

Neither may run without a recorded GO (section E).

## What gets deployed

| # | Contract | How | Constructor |
|---|---|---|---|
v2 table. On mainnet v2 reuses the deployed `ProtocolFeeVault` (`FEE_VAULT`), so the numbering starts at the social vault.

| # | Contract | How | Constructor |
|---|---|---|---|
| 1 | `ProtocolFeeVault` | Reused (`FEE_VAULT`), or CREATE at nonce `n` for rehearsals | `(WHYPE, TREASURY)` |
| 2 | `SocialFeeVault` | CREATE from the deployer | `(WHYPE, predicted factory, predicted hook, OWNER, ATTESTER)` |
| 3 | `FairLaunchHook` | CREATE2 through `0x4e59…956C` (one deployer nonce), with a salt mined so the address's low 14 bits equal the hook permissions (`beforeInitialize`, `beforeSwap`, `afterSwap`, and both return deltas) | `(PoolManager, predicted factory, WHYPE, fee vault)` |
| 4 | `FairLaunchFactory` | CREATE from the deployer, next nonce | `(OWNER, PoolManager, PositionManager, Permit2, hook, [WHYPE], social vault, LP_COLLECTOR, LP_RECIPIENT)` |
| 5 | `ProtocolLPLocker` | Created by the factory constructor | `(PositionManager, OWNER, LP_COLLECTOR, LP_RECIPIENT)` |
| 5 | `VestingVault` | Created by the factory constructor | none |

**Roles.**
- **OWNER** (`Ownable2Step`) can only call `setQuoteAsset`, which affects **future** launches. It can't touch launched tokens, pools, LP positions, fees, rewards or vesting. Use a multisig.
- **TREASURY** receives MOPSY's 0.4% protocol fee from every trade, in WHYPE ([FEES.md](FEES.md)). It is written into the ProtocolFeeVault at deployment (the hook sweeps to the vault; anyone can forward the vault to it) and can never change, so it is required and must be a canonical Safe with threshold ≥ 2, apart from the owner and the deployer, with the deployer not a signer. `ALLOW_NON_SAFE_TREASURY=true` relaxes that for rehearsals only.
- **LP_COLLECTOR** (Admin Wallet): the only address that can collect LP fees. **LP_RECIPIENT** (Recipient Wallet): receives every collected LP fee, in WHYPE and launch tokens. **ATTESTER**: the server key that signs social-fee claim authorizations. All three must differ from each other, the owner, the treasury and the deployer (`DeployChecks._checkRoles`). The owner Safe can rotate each of them later (`setCollector`, `setFeeRecipient`; the attester only with `proposeAttester` and `acceptAttester` 48 hours later). **GUARDIAN** (v2: the Treasury Safe) can veto an attester rotation, pause social claims, and is the only party that resumes them; it must be a Safe, apart from the owner, the deployer and the other roles (`DeployChecks._checkGuardian`).
- **The deployer** is a fresh, single-use EOA. After deployment it has no rights at all.

**Gas.** The dry run on a mainnet fork used about 8.0M gas. At the 2026-11-30 base fee of about 0.5 gwei that's roughly 0.004 HYPE. The scripts require at least 0.05 HYPE (`MIN_DEPLOYER_BALANCE`).

**Reviewed external dependencies.** These are pinned in `script/DeployChecks.sol`; a mismatch stops the deployment.

| Dependency | Address | Pinned |
|---|---|---|
| PoolManager | `0xE2e105d3F7209A9DA11f83cCf3E7398a753823F1` | codehash |
| PositionManager | `0x1d1C51b9d07fD27d36412A2b66CC23D19Eb3E518` | codehash, `poolManager()`, `permit2()`, `WETH9()` |
| Permit2 | `0x000000000022D473030F116dDEE9F6B43aC78BA3` | codehash |
| CREATE2 deployer | `0x4e59b44847b379578588920cA78FbF26c0B4956C` | codehash |
| WHYPE | `0xbA876237B0F021A6c6D852d6c26E107997cC5E81` | proxy codehash, implementation `0xf098…0542`, symbol, decimals |

WHYPE is the only quote asset of a V1 deployment. It is upgradeable, and its upgrade path is controlled by `0xce4C…42b9`. See [REWARDS.md](REWARDS.md#upgradeable-quote-assets). If a pinned value changed, review the change, then update the constant in its own commit.

## A. Preconditions (no keys involved)

1. Get an external audit of `src/` at the commit being deployed. Every finding must be resolved or explicitly accepted.
2. Check out the reviewed commit with a clean tree (`git status` is empty). Then build:
   ```powershell
   git submodule update --init --recursive; forge build --sizes
   ```
3. Run the full test suite. Expect **all tests passing**: Foundry, plus browser E2E on a fork (see `web/e2e/README.md`).
   ```powershell
   forge test
   ```
4. Confirm the owner multisig on Elysium: its signers, its threshold, and that the signers can execute a transaction (for example, a zero-value self-call).
5. Prepare the deployer: a fresh EOA funded with 0.05–0.1 HYPE. Its key lives in a hardware wallet or an encrypted keystore (`cast wallet import mopsy-deployer --interactive`). Never put it in `.env` files or on the command line.
6. Choose RPC access. Use a dedicated Elysium RPC endpoint for the deployment if you have one (`$env:ELYSIUM_RPC_URL`), otherwise `https://rpc.elysium.kinetiq.xyz`.

## B. Deploy

1. **Dry run against mainnet** (sends nothing). Rebuild first, so the plan and its code hashes come from this
   commit and not from a stale `out/`. The pre-deployment checks run here: chain id, dependency codehashes, quote
   assets and their implementations, the owner, treasury, guardian and LP_RECIPIENT Safes (each a canonical Safe
   1.4.1 proxy on SafeL2 1.4.1, threshold at least 2 with a spare signer, no module, no guard, the canonical fallback
   handler, and the owner and guardian Safes sharing no signer), role separation, deployer balance, the predicted
   addresses being empty, and the hook address flags.
   ```powershell
   forge build --force
   $env:OWNER="0x<owner Safe>"; $env:TREASURY="0x<treasury Safe>"; $env:FEE_VAULT="0x<deployed fee vault>"
   $env:LP_COLLECTOR="0x<collector>"; $env:LP_RECIPIENT="0x<LP recipient Safe>"; $env:ATTESTER="0x<attester>"
   $env:GUARDIAN="0x<treasury Safe>"
   forge script script/Deploy.s.sol --rpc-url $env:ELYSIUM_RPC_URL --sender 0x<deployer>
   ```
   It writes `deployments/99901.plan.json` and prints the `plan hash`. Never set `ALLOW_*` or `MIN_DEPLOYER_BALANCE`
   for mainnet: the broadcast refuses them.
2. **Review the plan** with the reviewer checklist (v2: [V2-PLAN-REVIEW-99901.md](V2-PLAN-REVIEW-99901.md)). The plan
   hash binds every address, role, salt and code hash in the plan and the three Safes' nonces.
3. **Freeze the plan.** The deployer must send no other transaction until B4, and the three Safes must execute none.
   Either changes the plan hash (a deployer transaction also moves every address), and B4 refuses to run.
4. **Broadcast (SENDS 3 transactions: social vault, hook through the CREATE2 deployer, factory; requires GO).**
   Rebuild again, then paste every value from the reviewed plan:
   ```powershell
   forge build --force
   $env:MOPSY_DEPLOY_APPROVED="99901"
   $env:EXPECTED_DEPLOYER="0x<deployer>"; $env:EXPECTED_OWNER="0x<owner>"; $env:EXPECTED_TREASURY="0x<treasury>"
   $env:EXPECTED_LP_COLLECTOR="0x<lpCollector>"; $env:EXPECTED_LP_RECIPIENT="0x<lpRecipient>"; $env:EXPECTED_ATTESTER="0x<attester>"; $env:EXPECTED_GUARDIAN="0x<guardian>"
   $env:EXPECTED_FEE_VAULT="0x<protocolFeeVault>"; $env:EXPECTED_SOCIAL_VAULT="0x<socialVault>"
   $env:EXPECTED_HOOK="0x<hook>"; $env:EXPECTED_FACTORY="0x<factory>"; $env:EXPECTED_PLAN_HASH="0x<planHash>"
   forge script script/Deploy.s.sol --rpc-url $env:ELYSIUM_RPC_URL --account mopsy-deployer --sender 0x<deployer> --broadcast --slow
   ```
   Forge runs the whole script, including the simulated deployment and the plan-hash check, before it sends
   anything, so any mismatch stops it with nothing sent. `--slow` waits for each transaction before the next.
   - **If someone deploys the identical hook at the planned address first** (the salt is public), the run stops
     with "predicted hook address already has code" and nothing is sent. Make a new plan (accepted risk L-1 in
     [V2-AGENT-REVIEW-99901.md](V2-AGENT-REVIEW-99901.md)).
   - **If the hook lands but the factory transaction fails:** the hook is unusable but harmless, because only its predicted factory can register pools. Do not retry with the same plan, since the nonce moved. Go back to B1 for a new plan.
5. **Clear the approval** right away:
   ```powershell
   Remove-Item Env:MOPSY_DEPLOY_APPROVED
   ```

## C. Verify (read-only)

1. Check bytecode, wiring and ownership, then write the record:
   ```powershell
   $env:FACTORY="0x<factory>"; $env:OWNER="0x<owner Safe>"; $env:TREASURY="0x<treasury Safe>"; $env:WRITE_RECORD="1"
   $env:PLAN="deployments/99901-v2.plan.json"   # the reviewed plan: every address, role and code hash must match it
   forge script script/Verify.s.sol --tc Verify --rpc-url $env:ELYSIUM_RPC_URL
   ```
   It must print `bytecode, wiring and ownership: OK`, `matches the reviewed plan` and `quote assets: as reviewed`. Then commit `deployments/99901.json`.

   What it checks:
   - **Bytecode:** the runtime bytecode of the factory, hook, locker and vault equals this build's artifacts, with only the immutable slots allowed to differ.
   - **Hook address:** its permission flags are correct.
   - **Wiring:** every immutable points at the expected PoolManager, PositionManager, Permit2, hook, factory, locker and vault, and the fee cap is 500 bps.
   - **Ownership:** the factory owner is `OWNER`, with no transfer pending.
   - **Quote assets:** WHYPE is enabled, and on a fresh deployment nothing else is (kHYPE, vkHYPE and kmHYPE are checked to be off).
2. **Publish the sources on the explorer** (Blockscout-compatible API at `https://elysium.kinetiq.xyz/api`; Uniswap's contracts there are verified). This step hasn't been run yet, so confirm the verifier flags on the first try.
   ```powershell
   forge verify-contract 0x<fee vault> src/ProtocolFeeVault.sol:ProtocolFeeVault --verifier blockscout --verifier-url https://elysium.kinetiq.xyz/api/ --constructor-args $(cast abi-encode "f(address,address)" 0xbA876237B0F021A6c6D852d6c26E107997cC5E81 0x<treasury Safe>)
   forge verify-contract 0x<hook> src/FairLaunchHook.sol:FairLaunchHook --verifier blockscout --verifier-url https://elysium.kinetiq.xyz/api/ --constructor-args $(cast abi-encode "f(address,address,address,address)" 0xE2e105d3F7209A9DA11f83cCf3E7398a753823F1 0x<factory> 0xbA876237B0F021A6c6D852d6c26E107997cC5E81 0x<fee vault>)
   forge verify-contract 0x<factory> src/FairLaunchFactory.sol:FairLaunchFactory --verifier blockscout --verifier-url https://elysium.kinetiq.xyz/api/ --constructor-args $(cast abi-encode "f(address,address,address,address,address,address[],address,address,address)" 0x<owner> 0xE2e105d3F7209A9DA11f83cCf3E7398a753823F1 0x1d1C51b9d07fD27d36412A2b66CC23D19Eb3E518 0x000000000022D473030F116dDEE9F6B43aC78BA3 0x<hook> "[0xbA876237B0F021A6c6D852d6c26E107997cC5E81]" 0x<social vault> 0x<LP_COLLECTOR> 0x<LP_RECIPIENT>)
   forge verify-contract 0x<locker> src/ProtocolLPLocker.sol:ProtocolLPLocker --verifier blockscout --verifier-url https://elysium.kinetiq.xyz/api/ --constructor-args $(cast abi-encode "f(address,address,address,address)" 0x1d1C51b9d07fD27d36412A2b66CC23D19Eb3E518 0x<owner> 0x<LP_COLLECTOR> 0x<LP_RECIPIENT>)
   forge verify-contract 0x<social vault> src/SocialFeeVault.sol:SocialFeeVault --verifier blockscout --verifier-url https://elysium.kinetiq.xyz/api/ --constructor-args $(cast abi-encode "f(address,address,address,address,address,address)" 0xbA876237B0F021A6c6D852d6c26E107997cC5E81 0x<factory> 0x<hook> 0x<owner> 0x<ATTESTER> 0x<GUARDIAN>)
   forge verify-contract 0x<vault> src/VestingVault.sol:VestingVault --verifier blockscout --verifier-url https://elysium.kinetiq.xyz/api/
   ```
3. **Ownership proof:** have the multisig sign one no-op owner transaction to prove it controls the factory. For example, `setQuoteAsset(WHYPE, true)` changes nothing.

## D. Smoke tests

1. **Fork smoke test (no funds).** Fork mainnet after the deployment and run the whole browser suite against the **real** factory:
   - Remove `web/e2e/.snapshot` first, so the fork is snapshotted at the real deployment.
   - Build with `NEXT_PUBLIC_FACTORY=0x<factory>` and `NEXT_PUBLIC_RPC_URL=http://127.0.0.1:8545`.
   - Run with `E2E_FACTORY=0x<factory>`.

   Expect every test to pass:
   - Pure Fair and Flexible launches.
   - Universal Router and Permit2 buys and sells.
   - Slippage protection.
   - Holder rewards claim.
   - Distribution.
   - LP lock enforcement.
   - Vesting release.
   - Transaction lifecycle.
   - Accessibility.
2. **Frontend production build:**
   ```powershell
   cd web
   copy .env.example .env.production.local   # fill in: factory, dedicated RPC
   npm run build:production                    # check:env validates the env, then builds
   ```
   `check:env` checks the following:
   - **Factory:** the address is the verified factory in `deployments/99901.json`, and on the build RPC its code, hook and owner still match that record.
   - **RPCs:** each browser RPC (`NEXT_PUBLIC_RPC_URL`) is https; it is checked offline only, because an origin-restricted key refuses a server. The network checks (chain 99901, factory code, hook, owner) go to the server-only `BUILD_RPC_URL`, by default the public Elysium RPC.
   - **Pre-launch mode:** `MOPSY_PRELAUNCH=1` is allowed only while no factory is set; with a factory it is an error.
   - **Secrets:** no secret-looking `NEXT_PUBLIC_` variable.
3. **Small real launch (SENDS; requires GO; spends a little real value).** Using a team wallet with a small amount:
   1. Launch a clearly labelled test token.
   2. Buy and sell for a small amount.
   3. Run `distribute` and `collectFees`.
   4. Claim rewards.
   5. Check each result on the explorer.

   The launch is permanent: its LP can never be removed. Label it honestly, or skip this step and rely on D1.
4. **Real wallets on the production URL:** run [WALLET-QA.md](WALLET-QA.md) part 2 with MetaMask and Rabby (desktop) and one phone wallet's built-in browser, with the browser console open. Any `Content-Security-Policy` error is a NO-GO until fixed in `web/next.config.ts`.

## E. GO / NO-GO

Record a decision with names and the date for **B4** and again for **D3**. Each is GO only if every line holds.

| # | Check | Evidence |
|---|---|---|
| 1 | External audit done; findings resolved or accepted in writing | audit report and commit |
| 2 | Deploying the audited commit; clean tree; submodules at the recorded commits | `git rev-parse HEAD`, `git submodule status` |
| 3 | `forge test` all passing; browser E2E all passing on a fork | CI run or log |
| 4 | Dry run passed every pre-deployment check (B1) | `deployments/99901.plan.json` |
| 5 | Plan reviewed by a second person; hook and factory addresses recorded | GO record |
| 6 | Owner is the intended Safe (canonical singleton, threshold ≥ 2, enforced by B1); signers confirmed; owner ≠ deployer ≠ treasury; deployer and treasury not signers | Safe `getOwners`/`getThreshold`, plan |
| 7 | Deployer key in hardware wallet or encrypted keystore; deployer funded; no other pending transactions | `cast nonce`, `cast balance` |
| 8 | Quote-asset implementations still as reviewed (B1 passes), and the team accepts the upgrade-authority risk | B1 output, REWARDS.md |
| 9 | Frontend env passes `check:env` with the real factory and no `MOPSY_PRELAUNCH`; dedicated RPC origin-restricted; real-wallet QA (WALLET-QA.md) passed | `npm run check:env` output, QA record |
| 10 | Holder-reward behavior and risks reviewed and shown in the UI | REWARDS.md, token page |

NO-GO if any line fails, if anything changed since the dry run, or if anyone on the review is unsure.

## F. Rollback and incident limits

The contracts are immutable by design. Know these limits before going live.

- **No pause, no upgrade, no withdrawal.** Pools, LP positions, fees, rewards and vesting schedules keep working as deployed, forever. A bug in a deployed contract can't be patched.
- **The only lever is stopping new launches.** The owner multisig can call `setQuoteAsset(asset, false)` for every quote asset. New launches then revert with `QuoteNotAllowed`. Existing pools keep trading, and existing tokens keep their quote asset.
- **Redeploying creates a separate system.** A new factory gets new addresses. Launches made on the old factory stay there and still work. The app reads one factory, so it would stop listing them unless both are added.
- **Frontend rollback:** redeploy the previous build, or point `NEXT_PUBLIC_FACTORY` elsewhere. This changes only the website, never on-chain state.
- **Quote-asset incident:** an upgrade by `0xce4C…42b9` can break transfers. MOPSY can't fix that for existing pools. Disable the asset for future launches and tell holders (REWARDS.md).
- **A failed deployment step costs only gas.** See the note in B4.

## Private repository

The code is at `github.com/mopsyfamily/mopsy-fairlaunch` (private). Commits use only the `mopsyfamily` identity.
Repository security (checked 2026-12-01; the account is on GitHub Free):

| Feature | Status |
|---|---|
| Dependabot alerts | **on** |
| Dependabot security updates (automatic fix PRs) | **on** |
| Dependabot version updates | `.github/dependabot.yml`: weekly, npm (`web`) and GitHub Actions |
| Secret scan | CI job `Secret scan` on every push: no key/env/keystore file names in any commit, no private key or assigned secret in tracked files |
| GitHub secret scanning and push protection | **not available**: GitHub returns "not available for this repository" (private repo without GitHub Advanced Security) |
| Branch protection / rulesets on `main` | **not available**: GitHub returns "Upgrade to GitHub Pro or make this repository public" |

With GitHub Pro (or a Team organization), turn on for `main`: required status checks `Secret scan`, `Contracts (Foundry, Elysium fork)` and `Web (lint, types, build, audit)`; block force-pushes and deletion. Requiring a review only makes sense once there is a second maintainer. Until then, the rule is enforced by habit: nothing is merged or deployed with a red CI.

The history scan below must print nothing before any push:

```powershell
git log --all --name-only --format= | Sort-Object -Unique | Select-String -Pattern '\.env($|\.)|\.key$|\.pem$|keystore|mnemonic' | Where-Object { $_ -notmatch '\.env\.example$' }
```

## G. Website on Vercel (mopsy.family)

`web/vercel.json` holds the build settings: `npm ci --ignore-scripts`, then `npm run build:production` (the env check, then `next build`), Node 24 (`engines`), and a permanent redirect from `www.mopsy.family` to `mopsy.family`. Security headers come from `web/next.config.ts`, so they are the same locally, in CI and on Vercel.

**Wallets.** Browser wallets only: MetaMask, Rabby and any wallet that announces itself (EIP-6963); on phones, the wallet app's built-in browser. No accounts, no sign-up, no third-party wallet SDK. Privy was removed in Phase 6. It added a third-party auth iframe, 15 high-severity dependency advisories and wider CSP exceptions, for a wallet picker the app already has. The one thing given up is WalletConnect QR pairing (a phone wallet signing for a desktop browser). It can be added later with wagmi's `walletConnect` connector and a WalletConnect project ID, if users ask for it.

**Current deployment (checked 2026-12-02, outside and in the dashboard):**
- **Production URL:** https://modesenyapszn.vercel.app, serving the pre-launch build of `main` (both pre-launch
  notices present, security headers sent, no upload API). The former https://mopsy-fairlaunch.vercel.app returns 404,
  and no active configuration (CI, scripts, CSP, `vercel.json`, app, keeper, deploy) refers to it.
- **Project:** `modesenyapszn` (renamed from `mopsy-fairlaunch`) in the Vercel team gLabs (`gonzlabs`). Its only domain is
  `modesenyapszn.vercel.app` (verified). The leftover team alias `mopsy-fairlaunch-gonzlabs.vercel.app` was removed on
  2026-12-02 with the owner's approval; both old addresses now return 404. Production deployment `dpl_8ar2oFwB…` (CLI, promoted 2026-12-02). Root Directory `web`, files outside the root included, Node 24.x, framework Next.js.
- **Environment:** `MOPSY_PRELAUNCH=1` for Production and Preview. `NEXT_PUBLIC_FACTORY` and `NEXT_PUBLIC_RPC_URL` are unset (public Elysium RPC).
- **Deployment Protection:** Vercel Authentication on Preview deployments only, so production is public and previews redirect to a Vercel login.
- **Deployed from the CLI,** from a `git archive` of the commit, so no local files are uploaded. The GitHub repository is **not connected**: Vercel answered "add a Login Connection to your GitHub account first". To deploy on push, the team owner adds a GitHub login connection in Vercel and installs the Vercel GitHub app on `mopsyfamily/mopsy-fairlaunch`. After that, every push to `main` deploys to production.
- **Production domain `mopsy.family`** since 2026-12-07 (GO-LIVE-V2.md section 4b). `vercel.json` redirects `www.mopsy.family` and `modesenyapszn.vercel.app` to it, because MetaMask flags every `*.vercel.app` subdomain as a drainer.

**Project setup for a custom domain later (steps 1, 2 and 4 are done for the current project):**
1. Import `mopsyfamily/mopsy-fairlaunch` with **Root Directory `web`**. Framework and commands come from `vercel.json`. Keep "Include files outside the root directory in the Build Step" on (the default): the production env check reads `deployments/99901.json`.
2. Decide when deploys may happen before connecting Git: with the Git integration on, every push to `main` deploys to production.
3. Domains: add `mopsy.family` and `www.mopsy.family` and set DNS as Vercel instructs. HSTS (`includeSubDomains`, 2 years) is sent, so every subdomain must serve HTTPS.
4. Turn on **Deployment Protection** for Preview deployments (otherwise they are public URLs).
5. Environment variables (Production, and Preview if used). All are public build values; the frontend has no secrets:

| Variable | Before contracts exist | After deployment (D2) |
|---|---|---|
| `MOPSY_PRELAUNCH` | `1` | **delete it** |
| `NEXT_PUBLIC_FACTORY` | unset | factory from `deployments/99901.json`; `check:env` refuses any other address, and refuses it if the code or hook on chain differ from that record |
| `NEXT_PUBLIC_RPC_URL` | dedicated endpoint, or unset for the public RPC | dedicated endpoint (origin-restricted key) |

`NEXT_PUBLIC_` values are baked in at build time: after changing one, redeploy.

**Pre-launch state.** With `MOPSY_PRELAUNCH=1` and no factory, every page renders and says "MOPSY is not live on Elysium yet": nothing to launch, trade or claim, nothing simulated. `check:env` refuses a build with no factory unless `MOPSY_PRELAUNCH=1`, and refuses `MOPSY_PRELAUNCH=1` together with a factory, so going live is one deliberate change. CI builds this exact pre-launch configuration on every push.

**What has been validated locally (no deploy):**
- `vercel.json` passes Vercel's published schema (`https://openapi.vercel.sh/vercel.json`); a misspelled key is rejected. Vercel's own builder (`vercel build`) can't run on this Windows machine (it needs symlink rights), so the build itself was validated as `npm run build:production`, the command Vercel runs.
- The pre-launch build, served locally, passes `web/e2e/prelaunch.spec.ts` at 375, 768 and 1440 px:
  - every public page loads, says MOPSY is not live, has no horizontal overflow, and breaks no CSP rule;
  - no page renders a transaction button except Create's draft form, whose launch button stays disabled; even with a wallet connected, nothing else has an input;
  - every route sends the security headers, and unknown routes return 404.

  The `www` and legacy-host redirects live in `vercel.json`, so only Vercel applies them. Their source is
  `/:path(.*)`: the earlier `/:path*` never matched the bare root, so `https://www.mopsy.family/` served the page
  (fixed 2026-12-10). Check the root and a deep path on both hosts after each deploy:
  ```powershell
  foreach ($h in 'www.mopsy.family','modesenyapszn.vercel.app') { foreach ($p in '/','/explore?x=1') { curl.exe -s -o NUL -w "$h$p %{http_code} %{redirect_url}`n" "https://$h$p" } }   # expect 308 to https://mopsy.family/...
  ```

**After each production deploy:**
```powershell
curl.exe -sI https://mopsy.family/ | Select-String "content-security-policy|strict-transport|x-frame|cross-origin-opener"
```
Then open the site with the console open: no `Content-Security-Policy` errors, the 3D scene renders, and "Connect wallet" works.

**Browser RPC key.** `NEXT_PUBLIC_RPC_URL` is an Alchemy key with an origin allowlist (checked 2026-12-10 by sending
`eth_blockNumber` with different `Origin` headers): `mopsy.family` and `modesenyapszn.vercel.app` are answered; `www.mopsy.family`,
any other origin and requests with no `Origin` get 403. The keeper uses its own server key, so this allowlist can't affect it.
Optional tightening in the Alchemy dashboard: drop `modesenyapszn.vercel.app`, which now only redirects.

**Production deployments (newest first).** Deploy from a `git archive` of the merged commit with the project link copied
in (`.vercel/project.json`), then `npx vercel@68.0.0 --scope gonzlabs deploy --prod`. To roll back:
`npx vercel@68.0.0 --scope gonzlabs promote <previous deployment URL>`.

| Date (UTC) | Commit | Deployment | Rollback target | QA |
|---|---|---|---|---|
| 2026-12-13 15:59 | `96fb693` (PR #14, My locks: refetch only enabled queries; stops whole-chain log scans after an unlock or collect) | `dpl_8LaxRyuNyaRo9FhFvfoL3VKPsjbi` (`modesenyapszn-yip7jicxg-gonzlabs.vercel.app`) | `dpl_DF7PUNm8WdFjEo2Qd12kJNVi4QL6` (`modesenyapszn-eew71tf0l-gonzlabs.vercel.app`) | Deployed on the owner's GO; V3 not in this build and `NEXT_PUBLIC_FACTORY_V3` unset; local: tsc, lint, 82/82 unit; fork e2e with TokenLocker configured: launch-trade 14/14 (incl. #12) and locker; live: Explore and the MOPSY page load, a HYPE buy quote works, My locks shows the creator lock (read-only wallet), every My locks `eth_getLogs` scoped to a contract address |
| 2026-12-13 01:20 | `7e434da` (PR #12, official MOPSY token page shows no Token locks panel; other token pages unchanged) | `dpl_DF7PUNm8WdFjEo2Qd12kJNVi4QL6` (`modesenyapszn-eew71tf0l-gonzlabs.vercel.app`) | `dpl_EVbUfNuGM4HnkLAQMdghdtHZLgYh` (`modesenyapszn-j7or8l7rl-gonzlabs.vercel.app`) | Deployed on the owner's GO; local: tsc, lint; local dev against mainnet: no panel on MOPSY, panel kept on QAD; live: no panel on MOPSY, OFFICIAL tag, record and LP lock shown, 3 routes 200 |
| 2026-12-13 00:31 | `8b9be0e` (PR #11, Official tag on the MOPSY token `0xaFe6…AC0F`: token page, Explore cards and table, matched by exact chain id and address) | `dpl_EVbUfNuGM4HnkLAQMdghdtHZLgYh` (`modesenyapszn-j7or8l7rl-gonzlabs.vercel.app`) | `dpl_DvpRiMyWRu1tHhC2WBCJ4Awbw64d` (`modesenyapszn-9wut1qong-gonzlabs.vercel.app`) | Deployed on the owner's instruction without waiting for CI; local: tsc, lint, discovery tests 3/3; local dev against mainnet: tag on the MOPSY token page and Explore card, none on QAD; live: tag on the token page and Explore card, 4 routes 200, `www` 308 |
| 2026-12-12 23:55 | `0b4b1ed` (PR #10, standalone TokenLocker: Locker page and navbar link, token lock or linear vesting with optional cliff for any ERC-20, locker locks in My locks with WHYPE rewards and on token pages, Token locker in the footer; Production env `NEXT_PUBLIC_LOCKER` added, checked by `check:env` against `deployments/99901-token-locker.json`) | `dpl_DvpRiMyWRu1tHhC2WBCJ4Awbw64d` (`modesenyapszn-9wut1qong-gonzlabs.vercel.app`) | `dpl_bdK7vh7rVauwF7y7Aqmp4taGhYNV` (`modesenyapszn-nvxdujpz6-gonzlabs.vercel.app`) | CI 3/3; Foundry 258/258; fork e2e: locker 2/2, a11y 4/4, launch-trade 14/14; local mainnet production build (`check:env`: locker matches its verified record); build log: locker matches its verified record; live: 7 routes 200 and unknown 404, `www` and legacy host 308 incl. `/locker`, 4 security headers, OAuth start 302, `/locker` links locker `0x4189…C321`, token page Token locks panel, footer Token locker, 375 px no overflow, no console errors |
| 2026-12-12 17:32 | `e46ec7b` (PR #53, Portfolio My locks: amount, status, unlock date in UTC, countdown, beneficiary, lock and release transactions, Unlock button on the existing vault; locks found by beneficiary from the vault's logs; Create names the launching wallet as lock beneficiary) | `dpl_bdK7vh7rVauwF7y7Aqmp4taGhYNV` (`modesenyapszn-nvxdujpz6-gonzlabs.vercel.app`) | `dpl_9VBqeitU14K3m9sEb5to8qcXPx66` (`modesenyapszn-akiqthlie-gonzlabs.vercel.app`) | CI 6/6; fork: `launch-trade.spec.ts` 14/14 (lock shown while locked, unlocked from Portfolio after expiry), a 100% / 90-day lock launched from its beneficiary shown on desktop and 390 px; local: tsc, lint, unit tests 80/80, build; live: production RPC full-range beneficiary log query 430 ms, My locks loads in 1 s for a wallet with no locks (desktop and mobile, no overflow, no page errors, no sign or send request), hydration matrix 24/24, footer 43/43, no launch number 22/22, click-through 4/4, discovery hiding 19/19, read-only wallet 12/12, 11 routes 200, `www` 308, OAuth start 302 |
| 2026-12-12 16:03 | `837a493` (PR #52, MOPSY ripple mark as the site icon: `favicon.ico` 16/32/48, `icon.png` 512, `apple-icon.png` 180) | `dpl_9VBqeitU14K3m9sEb5to8qcXPx66` (`modesenyapszn-akiqthlie-gonzlabs.vercel.app`) | `dpl_F8iot8T8NHbJrFuXPqFKnEJJfN49` (`modesenyapszn-9b7hb8mcj-gonzlabs.vercel.app`) | CI 6/6; local: tsc, lint, unit tests 80/80, build, hydration matrix 24/24; live: head links all three icons, each 200 at its exact size, served favicon equals the repo file, hydration matrix 24/24, routes 200, `www` 308, OAuth start 302 |
| 2026-12-11 15:26 | `5b05d2b` (PR #50, community contributor's UI: Ripple Core, trading amount shortcuts and buy/sell switch, Explore skeleton and reset, Create step marks; nav block pill removed, neutral HYPE mark kept, Core bounded ray march and no overlap with copy) | `dpl_F8iot8T8NHbJrFuXPqFKnEJJfN49` (`modesenyapszn-9b7hb8mcj-gonzlabs.vercel.app`) | `dpl_8sfQEk8JjnXXs78GxNWoouTJXvie` (`modesenyapszn-j2k012fhr-gonzlabs.vercel.app`) | CI 6/6; local: tsc, lint, unit tests 80/80, build, hydration matrix 24/24, footer 43/43, no launch number 22/22, click-through 4/4, discovery hiding 19/19, read-only wallet 12/12, 390 px no overflow; live: same suite all pass (wallet connects, Holdings, My launches, trade panel on desktop and mobile; no sign or send request), 8 routes 200, `www` 308, OAuth start 302, 390 px no overflow, no page errors |
| 2026-12-10 20:10 | `7b948c0` (PR #48, UI matched to the reference screenshots: smaller page headings, nav block pill, hero eyebrow and scroll cue, fee diagram follows tier and route, lock icon tiles, footer headings, Create record header) | `dpl_8sfQEk8JjnXXs78GxNWoouTJXvie` (`modesenyapszn-j2k012fhr-gonzlabs.vercel.app`) | `dpl_6tuxNT4Rp3hCpM8RtpaLhsFtJXqn` (`modesenyapszn-4g828hij2-gonzlabs.vercel.app`) | CI 6/6; local: tsc, lint, unit tests 80/80, hydration matrix, footer, no launch number, click-through all pass, 390 px no overflow; live: hydration matrix 24/24, footer checks 43/43, no launch number 22/22, footer click-through 4/4 (0 covered), discovery hiding 19/19, `www` 308, OAuth start 302 |
| 2026-12-10 12:05 | `12a0103` (PR #46, footer links to X, Telegram and GitHub; landing-page footer clickable again) | `dpl_6tuxNT4Rp3hCpM8RtpaLhsFtJXqn` (`modesenyapszn-4g828hij2-gonzlabs.vercel.app`) | `dpl_EcwQwVgkBvnd5g3VmgKeFeEq2XA8` (`modesenyapszn-nq4s95zz7-gonzlabs.vercel.app`) | CI 6/6; `check:env` ok (mainnet hook, 2 launches); live: no footer link covered on `/` or `/explore` (before: all 12 covered by the 3D canvas on `/`), footer checks 44/44 at 390/768/1440 (href, new tab, `noopener noreferrer`, label, 44 px, focus ring, hover, no overflow, no page errors), hydration matrix 54/54, discovery hiding 19/19, no launch number, `www` 308, OAuth start 302 |
| 2026-12-10 09:45 | `a605209` (PR #44, hydration error #418 fixed: the wallet reconnects only after the page has hydrated) | `dpl_EcwQwVgkBvnd5g3VmgKeFeEq2XA8` (`modesenyapszn-nq4s95zz7-gonzlabs.vercel.app`) | `dpl_yiozH1DmvN3k9CjLvonDym3aNKyy` (`modesenyapszn-n49wy11gu-gonzlabs.vercel.app`) | CI 6/6; `check:env` ok (mainnet hook, 2 launches); fork: hydration matrix (9 routes × no wallet / wallet not authorized / wallet reconnecting on load × desktop and mobile, incl. connect by click) 54/54 on dev and production builds, e2e 72 passed, 0 failed, 16 skipped (opt-in and social specs without a local secret); live: matrix 54/54 with a read-only wallet, discovery hiding 19/19, no launch number and no page errors on 14 page views, `www` 308, OAuth start 302 |
| 2026-12-10 07:13 | `d3fd941` (PR #43, visible launch numbers removed) | `dpl_yiozH1DmvN3k9CjLvonDym3aNKyy` (`modesenyapszn-n49wy11gu-gonzlabs.vercel.app`) | `dpl_CELyx8u8HQQjeH8Li3mQuwB2zTPE` (`modesenyapszn-ll4b0cjlg-gonzlabs.vercel.app`) | CI 6/6; fork: no "No. NNN" on 16 page views, token headers keep mode, creator buy and date; live: no number on 14 page views (desktop and mobile), discovery hiding 19/19, `www` 308 |
| 2026-12-09 23:44 | `842c207` (PR #42, QA launches TIDE and QAD hidden from discovery) | `dpl_CELyx8u8HQQjeH8Li3mQuwB2zTPE` (`modesenyapszn-ll4b0cjlg-gonzlabs.vercel.app`) | `dpl_DpXsgP462ERrkvRzZmSEdaksdXBy` (`modesenyapszn-2xujx9i8f-gonzlabs.vercel.app`) | CI 6/6; unit tests 80/80; fork 19/19 before and after a new launch (new launches listed, direct URLs, holdings and claims intact); live 19/19, `launchCount` still 2 |
| 2026-12-09 23:15 | `c75c7e8` (PR #41, `www` and legacy-host redirects incl. root) | `dpl_DpXsgP462ERrkvRzZmSEdaksdXBy` (`modesenyapszn-2xujx9i8f-gonzlabs.vercel.app`) | `dpl_FthEFwTsxiwLbW5hoPFQmwJrmGts` (`modesenyapszn-pcfisxf1o-gonzlabs.vercel.app`) | CI 6/6; `www.mopsy.family` and `modesenyapszn.vercel.app` return 308 to the apex for `/`, `/?ref=x`, `/explore`, a token page and the OAuth callback; apex routes 200; GitHub OAuth start 302 with the registered `redirect_uri`; security headers present; read-only connected wallet 12/12 |
| 2026-12-09 22:12 | `ddbc997` (PR #40, V2 frontend refresh) | `dpl_FthEFwTsxiwLbW5hoPFQmwJrmGts` (`modesenyapszn-pcfisxf1o-gonzlabs.vercel.app`) | `dpl_5tAxqGvTjTtCEaZk5azYaQ1Qu7fe` (`modesenyapszn-2l24tvz87-gonzlabs.vercel.app`) | CI 6/6; `check:env` ok (mainnet factory and hook, 2 launches); e2e on a local fork 81 passed, 0 failed, 7 opt-in skipped; wallet QA on a mainnet fork 19/19, nothing broadcast; live: every route 200 (`/launches` 307 to Portfolio), 0 overflow and 0 page errors at 390/1280/1440/1920 and reduced motion, read-only connected wallet 12/12 (no sign or send request) |

## H. Mainnet requirements (owner inputs and decisions)

The code can't produce any of these; each is an input or a decision from the team.

| Requirement | What is needed | Where it is used | Status |
|---|---|---|---|
| RPC provider | A dedicated Elysium (chain 99901) HTTPS endpoint sized for the site's traffic, API key restricted by origin to `https://mopsy.family` (see "Browser RPC key" above). A second provider is optional; the public RPC is always the last fallback | `NEXT_PUBLIC_RPC_URL`; the CSP follows it automatically | done: Alchemy, origin-restricted (2026-12-10) |
| Owner multisig | A deployed multisig on Elysium, signers and threshold confirmed. It can only enable or disable quote assets for future launches | `OWNER`; B1 refuses an EOA owner | missing |
| Treasury | Safe receiving the 0.4% protocol fee via the ProtocolFeeVault, immutably; different from owner and deployer | `TREASURY` | missing |
| Image pinning | Pinata **scoped** API key (JWT) with only the `pinFileToIPFS` permission, stored as a Vercel **Production** secret, never `NEXT_PUBLIC_` (see "Image uploads" below) | `PINATA_JWT` | missing |
| IPFS gateway | Origin that serves token images (optional; default `https://gateway.pinata.cloud`, or your Pinata dedicated gateway; ipfs.io no longer serves path requests). Images are hash-checked in the browser either way | `NEXT_PUBLIC_IPFS_GATEWAY` | default |
| Upload limits | Per-IP and per-instance uploads per hour (optional; defaults 10 and 300) | `UPLOAD_LIMIT_PER_HOUR`, `UPLOAD_LIMIT_TOTAL_PER_HOUR` | default |
| Keeper wallet | Low-value EOA paying gas for automatic payouts ([KEEPER.md](KEEPER.md)); never holds revenue | `KEEPER_PRIVATE_KEY` (keeper host only) | missing |
| Keeper alerts | Slack or Discord webhook for low balance, gas holds and failures | `ALERT_WEBHOOK_URL` (keeper host only) | missing |
| Keeper activation | Must be `enabled` for the keeper to send on mainnet; set only after deployment and approval | `KEEPER_MAINNET` | unset (off) |
| Deployer | A fresh key in a hardware wallet or encrypted keystore, funded with HYPE for about 8.0M gas, no pending transactions, no role afterwards | B2–B4 (`--account` / `--ledger`) | missing |
| External audit | Independent review of `src/` at the commit to be deployed; findings fixed or accepted in writing | GO line 1 | not started |
| Transaction approvals | Written GO with names and date at B4 (deploy) and again at D3 (first real launch); a second person reviews the dry-run plan; the three `EXPECTED_*` addresses are copied from the reviewed plan | E. GO / NO-GO; `MOPSY_DEPLOY_APPROVED=99901` | pending |
| Real-wallet QA | WALLET-QA.md part 1 before GO, part 2 on the production URL | GO line 9 | pending (needs a person with the wallets) |
| Explorer verification | Source verification on the Elysium explorer | C | after deployment |

## I. MOPSY V3 (TOKEN/MOPSY): not deployed

V3 is a separate factory next to V2 (decisions and review: [V3-BLUEPRINT.md](V3-BLUEPRINT.md)). Nothing below has run
on mainnet. Every mainnet step waits for a final review and the owner's explicit approval.

1. **Dry run** (sends nothing): `OWNER=<Owner Safe> TREASURY=<Treasury Safe> LP_COLLECTOR=<keeper/collector wallet>
   ATTESTER=<attester> forge script script/DeployV3.s.sol --rpc-url elysium --sender <deployer>`. It checks the chain,
   Uniswap code hashes, the MOPSY token (this build's LaunchToken, no reward hook), the shared fee vault's treasury,
   both Safes and the hot roles, then prints the addresses and the plan hash.
2. **Broadcast** (owner's deployer key, after approval): the same command with `--broadcast`, plus
   `MOPSY_V3_DEPLOY_APPROVED=99901` and `EXPECTED_DEPLOYER`, `EXPECTED_SOCIAL_VAULT`, `EXPECTED_HOOK`,
   `EXPECTED_FACTORY`, `EXPECTED_PLAN_HASH` copied from the reviewed dry run. Three transactions: social vault, hook
   (CREATE2), factory. `broadcast/` and `deployments/*.plan.json` stay uncommitted.
3. **Verify and record** (read-only): `FACTORY_V3=<factory> OWNER=… TREASURY=… forge script script/VerifyV3.s.sol
   --rpc-url elysium`, then with `WRITE_RECORD=true V3_BLOCK=<deployment block>` to write
   `deployments/99901-v3.json` (refused on a local node). Commit the record.
4. **Website**: set `NEXT_PUBLIC_FACTORY_V3` in Vercel Production (a Production setting change: approval needed);
   `check:env` refuses any address other than the recorded one or changed code. Without it the site shows no V3.
5. **Keeper**: `FACTORY_V3` in the keeper's environment (a VPS change: approval needed). Its V3 pass keeps its own
   index and pays in MOPSY.

Exact commands, addresses and rollback: [MAINNET-DEPLOY-V3-99901.md](MAINNET-DEPLOY-V3-99901.md). Rehearsed: on a local anvil fork with the real Safes, fee vault and MOPSY (`DeployV3` broadcast, `VerifyV3`, a launch,
and a keeper pass that swept and forwarded MOPSY to the Treasury Safe), and in CI by `test/v3/DeployV3.t.sol`.

## Third-party marks

HYPE and HYPERLIQUID are trademarks of Hyper Foundation, and so is its blob logo, colours and look and feel ([Trademark Usage and Licensing Guidelines](https://hyperliquid.gitbook.io/hyperliquid-docs/brand-kit/foundation-trademark-guidelines), 14 November 2026). The guidelines license accurate references to the Hyperliquid ecosystem. Without written permission they forbid altering the logo or its colours, combining it with other graphics into a composite mark, and commercial use that implies a connection with Hyperliquid.

So the app:
- names the market as "HYPE" and "Hyperliquid™", as identifiers only;
- uses a neutral MOPSY token mark (a ring with an "H" in the site's own colours), not the blob logo or the brand mint;
- states in the footer: "HYPE and HYPERLIQUID are trademarks of Hyper Foundation. MOPSY is not affiliated with or endorsed by Hyper Foundation."

To use the official logo, request written permission from Hyper Foundation (notices@hyperfoundation.org) first.

## Known open items

- **Dependencies:** `npm audit --omit=dev` reports 0 advisories since Privy was removed; CI fails on any moderate or higher.
- **Content-Security-Policy:** built from the configured RPCs plus the public fallback RPC (`web/next.config.ts`). No third-party script, frame or connect origin. Tested in the browser suite with no violations.
- **More markets (after V1):** see [QUOTE-ASSETS.md](QUOTE-ASSETS.md) for the current evidence. The V1 hook registers WHYPE pools only (protocol fees are WHYPE), so a new market also needs a new hook and factory. The factory side accepts any ERC-20 quote asset the owner enables. To add one (Kinetiq's kHYPE `0x2488…E9d0`, vkHYPE `0x119e…485E`, kmHYPE `0xa60a…aC96`, or xStocks once deployed on Elysium): review its code, upgrade path and transfer behaviour as WHYPE was (see REWARDS.md, "Upgradeable quote assets"), have the owner Safe call `setQuoteAsset(asset, true)`, then add it to `QUOTE_CANDIDATES` in `web/src/lib/chain.ts` and turn the Create step's market row into a selector. The Kinetiq tokens are beacon proxies on beacon `0x659f…625E` (implementation `0xbD08…EfD6` when last reviewed), upgraded by the same `0xce4C…42b9`.

## Image uploads

Step-by-step setup (restricted key, Vercel secret, firewall rule): [PINATA.md](PINATA.md).

`/api/upload` pins token images to IPFS through Pinata. It is off until `PINATA_JWT` is set, and it's always off on
the pre-launch site.

**What you provide:** in Pinata, create an API key with **only** the `pinFileToIPFS` permission (Pinata calls this a
scoped key) and copy its JWT. Add it in Vercel as `PINATA_JWT` for Production, marked sensitive. Optionally, set
`NEXT_PUBLIC_IPFS_GATEWAY` to your Pinata dedicated gateway.

**What each upload goes through:**
- Same-origin requests only.
- A rate limit: 10 per IP per hour, 300 per server instance per hour.
- At most 1 MB.
- PNG, JPEG, GIF or WebP, where the file's own bytes must match the declared type. SVG is refused, since it can
  contain scripts.
- The browser's SHA-256 must equal the server's.

The launch records the CID and SHA-256. Every page fetches the bytes and shows the image only if they hash to the
recorded value.

**Rate limits across instances:** the limit lives in each serverless instance's memory, so also add a Vercel
Firewall rate-limit rule on `/api/upload`, for example 20 requests per minute per IP. If abuse continues, rotate the
Pinata key.

