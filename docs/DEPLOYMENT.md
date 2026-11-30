# MOPSY mainnet deployment runbook (Elysium, chain 99901)

Follow these steps in order. Every command is a dry run or read-only unless it is marked **SENDS**.

Two steps spend money:
- **B4** deploys the contracts.
- **D3** is a small real launch.

Neither may run without a recorded GO (section E).

## What gets deployed

| # | Contract | How | Constructor |
|---|---|---|---|
| 1 | `FairLaunchHook` | CREATE2 through `0x4e59…956C`, with a salt mined so the address's low 14 bits equal the hook permissions (`beforeInitialize`, `beforeSwap`, `afterSwap`, and both return deltas). Deployer nonce `n`. | `(PoolManager, predicted factory address)` |
| 2 | `FairLaunchFactory` | CREATE from the deployer at nonce `n+1` | `(OWNER, PoolManager, PositionManager, Permit2, hook, [WHYPE, kHYPE, vkHYPE, kmHYPE])` |
| 3 | `PermanentLPLocker` | Created by the factory constructor | `(PositionManager)` |
| 4 | `VestingVault` | Created by the factory constructor | none |

**Roles.**
- **OWNER** (`Ownable2Step`) can only call `setQuoteAsset`, which affects **future** launches. It can't touch launched tokens, pools, LP positions, fees, rewards or vesting. Use a multisig.
- **There is no protocol treasury.** The contracts take no protocol fee: each launch names its own fee recipient. `TREASURY` in the scripts is optional. It records the team's operations address, and the checks keep it apart from the owner and the deployer.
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
| kHYPE, vkHYPE, kmHYPE | `0x2488…E9d0`, `0x119e…485E`, `0xa60a…aC96` | proxy codehash, beacon `0x659f…625E`, beacon implementation `0xbD08…EfD6`, symbols, decimals |

All four quote assets are upgradeable, and both upgrade paths are controlled by `0xce4C…42b9`. See [REWARDS.md](REWARDS.md#upgradeable-quote-assets). If a pinned value changed, review the change, then update the constant in its own commit.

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

1. **Dry run against mainnet** (sends nothing). The pre-deployment checks run here: chain id, dependency codehashes, quote assets and their implementations, owner/treasury/deployer separation, whether the owner is a contract, deployer balance, the predicted addresses being empty, and the hook address flags.
   ```powershell
   $env:OWNER="0x<multisig>"; $env:TREASURY="0x<ops address, optional>"
   forge script script/Deploy.s.sol --rpc-url $env:ELYSIUM_RPC_URL --sender 0x<deployer>
   ```
   It writes `deployments/99901.plan.json`.
2. **Review the plan** with a second person: chain id, deployer, the deployer's nonce, owner, treasury, hook address, salt, init-code hash, and factory address. The post-deployment checks have already run against the simulated deployment. Record the hook and factory addresses in the GO record.
3. **Freeze the plan.** The deployer must send no other transaction until B4. Any other transaction changes the nonce, so both addresses change and B4 refuses to run.
4. **Broadcast (SENDS 2 transactions; requires GO).**
   ```powershell
   $env:MOPSY_DEPLOY_APPROVED="99901"
   $env:EXPECTED_DEPLOYER="0x<deployer>"; $env:EXPECTED_HOOK="0x<from plan>"; $env:EXPECTED_FACTORY="0x<from plan>"
   forge script script/Deploy.s.sol --rpc-url $env:ELYSIUM_RPC_URL --account mopsy-deployer --sender 0x<deployer> --broadcast --slow
   ```
   `--slow` waits for the hook transaction before it sends the factory.
   - **If the hook lands but the factory transaction fails:** the hook is unusable but harmless, because only its predicted factory can register pools. Do not retry with the same plan, since the nonce moved. Go back to B1 for a new plan.
5. **Clear the approval** right away:
   ```powershell
   Remove-Item Env:MOPSY_DEPLOY_APPROVED
   ```

## C. Verify (read-only)

1. Check bytecode, wiring and ownership, then write the record:
   ```powershell
   $env:FACTORY="0x<factory>"; $env:OWNER="0x<multisig>"; $env:WRITE_RECORD="1"
   forge script script/Verify.s.sol --tc Verify --rpc-url $env:ELYSIUM_RPC_URL
   ```
   It must print `bytecode, wiring and ownership: OK` and `quote assets: as reviewed`. Then commit `deployments/99901.json`.

   What it checks:
   - **Bytecode:** the runtime bytecode of the factory, hook, locker and vault equals this build's artifacts, with only the immutable slots allowed to differ.
   - **Hook address:** its permission flags are correct.
   - **Wiring:** every immutable points at the expected PoolManager, PositionManager, Permit2, hook, factory, locker and vault, and the fee cap is 500 bps.
   - **Ownership:** the factory owner is `OWNER`, with no transfer pending.
   - **Quote assets:** all four are enabled.
2. **Publish the sources on the explorer** (Blockscout-compatible API at `https://elysium.kinetiq.xyz/api`; Uniswap's contracts there are verified). This step hasn't been run yet, so confirm the verifier flags on the first try.
   ```powershell
   forge verify-contract 0x<hook> src/FairLaunchHook.sol:FairLaunchHook --verifier blockscout --verifier-url https://elysium.kinetiq.xyz/api/ --constructor-args $(cast abi-encode "f(address,address)" 0xE2e105d3F7209A9DA11f83cCf3E7398a753823F1 0x<factory>)
   forge verify-contract 0x<factory> src/FairLaunchFactory.sol:FairLaunchFactory --verifier blockscout --verifier-url https://elysium.kinetiq.xyz/api/ --constructor-args $(cast abi-encode "f(address,address,address,address,address,address[])" 0x<owner> 0xE2e105d3F7209A9DA11f83cCf3E7398a753823F1 0x1d1C51b9d07fD27d36412A2b66CC23D19Eb3E518 0x000000000022D473030F116dDEE9F6B43aC78BA3 0x<hook> "[0xbA876237B0F021A6c6D852d6c26E107997cC5E81,0x248888D396A546A69A188f3Deb476964e581E9d0,0x119e8ab9F722295DC32F284Ef8D4cf95671C485E,0xa60a69b0508500a0181C299Ba4EAC4B81E19aC96]")
   forge verify-contract 0x<locker> src/PermanentLPLocker.sol:PermanentLPLocker --verifier blockscout --verifier-url https://elysium.kinetiq.xyz/api/ --constructor-args $(cast abi-encode "f(address)" 0x1d1C51b9d07fD27d36412A2b66CC23D19Eb3E518)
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
   copy .env.example .env.production.local   # fill in: factory, dedicated RPC, Privy ids
   npm run build:production                    # check:env validates the env, then builds
   ```
   `check:env` checks the following:
   - **Factory:** the address is a MOPSY factory on every configured RPC.
   - **RPCs:** each one is https and serves chain 99901.
   - **Privy and WalletConnect:** the IDs are well formed.
   - **Secrets:** no secret-looking `NEXT_PUBLIC_` variable.
3. **Small real launch (SENDS; requires GO; spends a little real value).** Using a team wallet with a small amount:
   1. Launch a clearly labelled test token.
   2. Buy and sell for a small amount.
   3. Run `distribute` and `collectFees`.
   4. Claim rewards.
   5. Check each result on the explorer.

   The launch is permanent: its LP can never be removed. Label it honestly, or skip this step and rely on D1.
4. **Privy, if used:**
   - In the Privy dashboard: allowed origins exactly `https://mopsy.family` (and `www` if it's served); login method "wallet" only; embedded wallets off; a production app client.
   - In WalletConnect Cloud: allowlist the same domains.
   - Then connect MetaMask, Rabby and one WalletConnect mobile wallet on the production URL, with the browser console open. Any `Content-Security-Policy` error means an origin must be added in `web/next.config.ts`.

## E. GO / NO-GO

Record a decision with names and the date for **B4** and again for **D3**. Each is GO only if every line holds.

| # | Check | Evidence |
|---|---|---|
| 1 | External audit done; findings resolved or accepted in writing | audit report and commit |
| 2 | Deploying the audited commit; clean tree; submodules at the recorded commits | `git rev-parse HEAD`, `git submodule status` |
| 3 | `forge test` all passing; browser E2E all passing on a fork | CI run or log |
| 4 | Dry run passed every pre-deployment check (B1) | `deployments/99901.plan.json` |
| 5 | Plan reviewed by a second person; hook and factory addresses recorded | GO record |
| 6 | Owner is the intended multisig; signers and threshold confirmed; owner ≠ deployer ≠ treasury | multisig UI and plan |
| 7 | Deployer key in hardware wallet or encrypted keystore; deployer funded; no other pending transactions | `cast nonce`, `cast balance` |
| 8 | Quote-asset implementations still as reviewed (B1 passes), and the team accepts the upgrade-authority risk | B1 output, REWARDS.md |
| 9 | Frontend env passes `check:env`; dedicated RPC origin-restricted; Privy configured, or knowingly off | `npm run check:env` output |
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

The repository has no remote yet. To publish it privately, **only after approval to push**:

```powershell
gh auth status
gh repo create <org-or-user>/mopsy-fairlaunch --private --source . --remote origin --description "MOPSY fair-launch platform (Elysium, Uniswap v4)"
git push -u origin main     # needs explicit approval
```

Before the first push:
1. Re-run the history scan below. It must print nothing.
2. Confirm `git status --ignored` shows no `.env*` files other than `.env.example`.
3. Confirm the remote is private:
   ```powershell
   gh repo view --json visibility
   ```

```powershell
git log --all --name-only --format= | Sort-Object -Unique | Select-String -Pattern '\.env($|\.)|\.key$|\.pem$|keystore|mnemonic' | Where-Object { $_ -notmatch '\.env\.example$' }
```

After the first push, set up protection:
- **Branch protection on `main`:** require the CI checks and one review, and block force-pushes.
- **Secret scanning and push protection:** enable them if your plan includes them for private repositories.
- **Dependabot alerts:** enable them.

## Known open items

- **zod advisory (high):** GHSA-mrhx-c7xc-m3w5, a memory-exhaustion DoS in zod < 4.6.6. It comes in through Privy → WalletConnect/Reown and Coinbase SDKs, which require zod 3, so it can't be overridden safely. It only ships when a Privy app ID is set. CI fails on critical advisories only.
- **Content-Security-Policy:** `web/next.config.ts` sends a CSP built from the configured RPCs. It allows Privy's and WalletConnect's documented origins only when a Privy app ID is set. Without Privy it is tested end to end (no violations in the browser suite). With Privy it is untested until real IDs exist, so watch the browser console for `Content-Security-Policy` errors during D4.
- **xStocks:** not deployed on Elysium. Add them as quote assets only after reviewing them like the existing ones.
