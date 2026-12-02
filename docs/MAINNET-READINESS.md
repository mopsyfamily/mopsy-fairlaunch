# MOPSY mainnet readiness (Elysium, chain 99901)

Status as of 2026-12-01. The steps are in [DEPLOYMENT.md](DEPLOYMENT.md). This page says what is done, what is missing and who must act.

**Verdict: NO-GO.** The code and gates are ready. The open items below are owner decisions and inputs, plus an external audit.

## 1. Revalidated against current mainnet (done)

| Check | Result |
|---|---|
| All 57 Foundry tests on **current** mainnet state (`FORK_LATEST=true forge test`), not just the pinned block | pass |
| Real `Deploy.s.sol` dry run against live mainnet, block 14,067,485, nothing sent | every gate passes: Uniswap v4 PoolManager / PositionManager / Permit2 / CREATE2 deployer code unchanged, PositionManager wiring, all four quote assets' proxies, implementations and beacon unchanged; simulated deployment passes post-deploy bytecode and wiring checks |
| V1 market (PR #10) | `Deploy.s.sol` now constructs the factory with WHYPE only (`DeployChecks.v1QuoteAssets()`); the post-deploy check requires WHYPE enabled and, on a fresh deployment, kHYPE, vkHYPE and kmHYPE off. Later markets are enabled by the owner Safe with `setQuoteAsset` after review (DEPLOYMENT.md, "More markets") |
| Gas for the deployment | 8,021,031, about 0.008 HYPE at the measured fees |
| Safe contracts on Elysium | Safe 1.4.1 (singleton, SafeL2, proxy factory, MultiSend, fallback handler) and 1.3.0 at canonical addresses |
| Owner Safe gate | owner must be a canonical Safe with threshold ≥ 2 that does not count the deployer or treasury as signers; tested against real Safes on the fork |

## 2. Roles and wallet setup (your inputs)

| Role | What it is | Rules (enforced by `script/DeployChecks.sol`) | Status |
|---|---|---|---|
| **Owner** | Safe multisig. Can only enable or disable quote assets for future launches (the hook still accepts WHYPE only). It never touches pools, LP, fees, rewards or vesting. | contract; canonical Safe 1.4.1/1.3.0; threshold ≥ 2; ≠ deployer; deployer and treasury not signers; not a protocol contract | **missing** |
| **Deployer** | one fresh key that sends the 4 deployment transactions, then has no role | ≠ owner; not a Safe signer; balance ≥ `MIN_DEPLOYER_BALANCE` (0.05 HYPE default; about 0.008 needed) | **missing** |
| **Treasury** | Safe that receives the 0.4% protocol fee in WHYPE. Fixed in the hook forever ([FEES.md](FEES.md)) | canonical Safe, threshold ≥ 2; ≠ owner, ≠ deployer; deployer not a signer | **missing** (required) |
| **Launch fee recipients** | each creator sets their own when launching | refused if it is a protocol, Uniswap or MOPSY contract | per launch |

**Owner Safe setup.** Signers use their own hardware wallets. Pick at least 3 signers and threshold 2 (or 3 of 5).

1. If the Safe{Wallet} app lists Elysium, create the Safe there. I could not confirm that it does. Otherwise create it with the canonical factory. This is the command, tested on the local fork:
   ```powershell
   $Z="0x0000000000000000000000000000000000000000"
   $INIT = cast calldata "setup(address[],uint256,address,bytes,address,address,uint256,address)" "[<signer1>,<signer2>,<signer3>]" 2 $Z 0x 0xfd0732Dc9E303f09fCEf3a7388Ad10A83459Ec99 $Z 0 $Z
   # predict the address first (read-only):
   cast call 0x4e1DCf7AD4e460CfD30791CCC4F9c8a4f820ec67 "createProxyWithNonce(address,bytes,uint256)(address)" 0x29fcB43b46531BcA003ddC8FCB67FFE91900C762 $INIT <saltNonce> --rpc-url https://rpc.elysium.kinetiq.xyz
   # SENDS (needs your approval and a funded signer key; costs a little HYPE):
   cast send 0x4e1DCf7AD4e460CfD30791CCC4F9c8a4f820ec67 "createProxyWithNonce(address,bytes,uint256)" 0x29fcB43b46531BcA003ddC8FCB67FFE91900C762 $INIT <saltNonce> --rpc-url https://rpc.elysium.kinetiq.xyz --ledger
   ```
2. Check it: `cast call <safe> "getThreshold()(uint256)"` and `"getOwners()(address[])"`.
3. **Deployer:** create a new key that is used for nothing else, in an encrypted keystore (`cast wallet import mopsy-deployer --interactive`) or a hardware wallet. Fund it with about 0.05 HYPE.
4. Send me the three addresses (Safe, deployer, treasury). Addresses only, never keys. I then run the dry run (DEPLOYMENT.md B1) with them; it checks every rule above against the chain.

Owner transactions after deployment (for example `setQuoteAsset`) are proposed and signed through Safe{Wallet} if it supports Elysium, or with the Safe CLI otherwise.

## 3. Security review (done, with open findings)

The Phase 3 audit fixes are in, with regression tests. A Phase 8 independent review re-read all six contracts, confirmed by reproduction:

| # | Severity | Finding | Status |
|---|---|---|---|
| 1 | Medium | Tokens borrowed **outside** the PoolManager (another DEX pool's flash swap, a lending market) let a trader recapture about 90% of the holder share of their own fee. The open-delta guard only covered PoolManager borrows. | **Fixed on branch `fix/streamed-holder-rewards`:** holder shares stream over 1 hour; a zero-time borrower now gets 0 (`test/StreamedRewards.t.sol`). Needs external audit before merge |
| 2 | Low | Swaps run while another PoolManager delta is open (multi-hop, pay-first aggregators) send the holder share to the fee recipient. | **Fixed on the same branch:** the open-delta guard is no longer needed; every route credits holders |
| 4 | Medium (found while testing the fix) | Streaming made a transfer's gas depend on elapsed time; a buy estimated in one block and run a second later ran out of gas (+69k gas). This was the "intermittent" lifecycle E2E failure: the trace showed an out-of-gas revert inside the token. | **Fixed on the branch:** stream state starts non-zero (variance now +12.3k, `test_transferGasBarelyDependsOnElapsedTime`), and the app sends estimate + 25% + 25,000 gas. The lifecycle test then passed 8 of 8 reruns on the same reverted fork that had failed its first run |
| 5 | Medium (anti-flash guarantee broken; impact bounded to the paused remainder) | **F-01, found by the Phase 9 adversarial review.** When every holder sold (eligible supply below 1/1e6) and the stream stayed paused past its original end, `_accrue` back-dated `lastAccrual`. The next buyer, or a same-block borrow-and-repay, could claim the whole unstreamed remainder having held for 0 s (PoC: 40 of 40 ether; through the real hook, `lastAccrual` back-dated by 3,600 s). | **Fixed on `integration/rewards-supply` (`6c170f9`, local):** a paused stream restarts its remaining duration from now. Regression, fuzz, fork and invariant tests (`invariant_zeroHoldEarnsNothing`) fail on the old code and pass now |
| D-1 | Design | Each new fee re-spreads the unstreamed remainder over a fresh hour: under steady trading the payout decays (about 63% after 1 h, 95% after 3 h) instead of finishing in an hour. Nothing is lost. | Accepted trade-off; documented |
| D-2 | Design | A sequencer that skews timestamps by X seconds lets a holder of share s earn about s·X/3600 of a stream without holding through it. | Accepted; `test_residual_sequencerTimestampJump` bounds it |
| D-3 | Design | After everyone exits, the first buyer of a dust position (≥ 1/1e6 of supply) earns the paused remainder by holding through it. | By design (they hold for it); F-01 removed the zero-hold version |
| I-2 | Info | Holder shares streamed to holders that never claim (contracts, other AMM pairs) stay in the token contract forever. | Design; documented |
| 3 | Medium (suspected) | A quote-asset upgrade that blocks the fee recipient or adds a transfer fee would stall `distribute`, and with it holder claims, for that pool permanently. | Not demonstrated; on the audit list |
| — | Sound | Hook deltas (all four swap directions, exact-out gross-up, partial fills), pool initialization (only the factory, not front-runnable), permanent LP lock, reward math, reentrancy order, vesting, access control | — |

**External audit scope (required before GO):**
1. Holder-reward crediting: flash-loan resistance beyond the PoolManager, multi-hop behaviour, whether checkpoints are needed (findings 1 and 2).
2. `beforeSwap`/`afterSwap` return deltas against the exact v4-core deployed on Elysium: exact-output rounding, partial-fill check, fee gross-up.
3. Quote-asset exposure: upgrade, pause, blocklist and fee-on-transfer, and the liveness of `distribute` (finding 3).
4. Elysium specifics: hook address flags, transient storage, Permit2 behaviour, block timing.
5. The deployment scripts and gates (`script/`), including hook salt mining and address prediction.
6. The streamed-reward math in `LaunchToken` (`_currentMag`, `_accrue`, `notifyReward`, the pause): the invariant suite (`test/StreamInvariants.t.sol`, 256,000 random calls) and the targeted attacks (`test/StreamAttacks.t.sol`) are a starting point, not a proof. Also review `REWARD_DURATION` and the sequencer-timestamp trust assumption (REWARDS.md, "Why one hour").
7. The F-01 fix (`LaunchToken._accrue`, paused branch) and the D-1 to D-3 trade-offs above.
8. Run static analysis (Slither, Aderyn): not installed here, so not yet run.
9. Gas margins for third-party frontends: swaps cost about 12k more gas once a second has passed since the last settlement.
10. Reviewed commit: the one tagged for deployment. All six files under `src/` and `script/`.

## 4. Real-wallet QA (needs you)

Automated tests cover the wallet flows with a scripted wallet (35 browser tests on the fork). Real MetaMask and Rabby need a person: [WALLET-QA.md](WALLET-QA.md) lists 18 steps and which of them only a person can check. On a fresh fork, `DeployLocal.s.sol` deploys the factory to `0x851356ae760d987E095750cCeb3bC6014560891C` (the address depends on the fork's starting nonce; the script prints it), and the fork build is served on `http://localhost:3211`.

## 5. Credentials and inputs still needed

| Item | Used for | Secret? |
|---|---|---|
| Owner Safe address, signers, threshold | `OWNER` | no |
| Deployer address; the key stays in your keystore or hardware wallet | `EXPECTED_DEPLOYER`, `--account`/`--ledger` | the key is; never send it |
| Treasury Safe address (required, immutable) | `TREASURY` | no |
| Dedicated RPC URL with an origin-restricted key | `NEXT_PUBLIC_RPC_URL` | public in the browser; restrict it at the provider |
| External audit report | GO line 1 | no |
| Written GO (names, date) for deployment and for enabling public launching | E. GO / NO-GO | no |

## 6. GO / NO-GO (current status)

> **Superseded for status (2026-12-02):** the audit commit is `89b3ab6` (PR #18). Its tests pass at 131/131 on the
> pinned block and on current mainnet, and in the browser E2E (59 passed, 6 opt-in skips). A mainnet dry run passes at
> block 15,464,351 with placeholder roles. Current owner steps: [LAUNCH-CHECKLIST.md](LAUNCH-CHECKLIST.md). The
> table below is the 2026-12-01 snapshot.

| # | Check | Status |
|---|---|---|
| 1 | External audit done; findings fixed or accepted in writing | ❌ not started |
| 2 | Finding 1 fix (`fix/streamed-holder-rewards`) and the F-01 fix audited and merged | ⏳ both implemented and tested on `integration/rewards-supply`; awaiting external audit and your merge decision |
| 3 | Deploying the audited commit from a clean tree | ⏳ after 1 and 2 |
| 4 | `forge test` (pinned and `FORK_LATEST=true`) and the browser E2E pass | ✅ 2026-12-01 on `integration/rewards-supply`: 79/79 both ways; E2E 35 passed, 5 skipped by design |
| 5 | Dry run on mainnet passes every gate (B1), with the real roles | ✅ with placeholder roles (2026-12-01, block 14,386,959, Safe and EOA gates overridden); ❌ with real roles (addresses missing) |
| 6 | Plan reviewed by a second person; hook and factory addresses recorded | ❌ |
| 7 | Owner is the intended Safe (threshold ≥ 2); owner ≠ deployer ≠ treasury; deployer not a signer | ❌ addresses missing (gate ready) |
| 8 | Deployer key in a hardware wallet or keystore, funded, no pending transactions | ❌ |
| 9 | Quote assets unchanged since review, and the upgrade-authority risk accepted | ✅ unchanged at block 14,067,485; ❌ acceptance not recorded |
| 10 | Frontend: dedicated RPC set, `check:env` passes with the verified record, real-wallet QA passed | ❌ RPC and QA pending |
| 11 | Holder-reward behaviour (streaming) shown in the UI | ✅ on the fix branch |

Public launching becomes possible only when `NEXT_PUBLIC_FACTORY` is set and `MOPSY_PRELAUNCH` is removed in Vercel. That needs `deployments/99901.json`, which exists only after a verified deployment. Until then the live site stays pre-launch.
