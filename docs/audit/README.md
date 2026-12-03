# MOPSY V1: audit package

A single external engagement covering the stacked changes below, relative to `main` (`5e1e58e`, the live pre-launch
site). No contract in this scope is deployed on mainnet.

## Scope

| PR | Branch | Head | Adds |
|---|---|---|---|
| #7 | `fix/streamed-holder-rewards` | `6fcac9c` | Holder rewards streamed over 1 h (StakingRewards-style rate on the magnified-dividend token), against flash-loan recapture |
| F-01 | `integration/rewards-supply` | `451b354` (fix `6c170f9`) | A stream paused past its end no longer back-dates; #7 merged with `main` |
| #12 | `feat/protocol-fee` | `14548da` | Fee tiers 1/2/3/5%; fixed 0.4% protocol share inside the tier; `sweepProtocol`; 1 wei kept per payout (gas-stable slots) |
| #13 | `feat/v1-upgrades` | `e59688b` | `ProtocolFeeVault` → treasury Safe; per-launch revenue share; `LaunchToken.payout` (batch push); wizard and USD presets |
| #14 | `feat/v1-integration` | `63d4837` | Off-chain only: production keeper, upload hardening, verified images |
| #15 | `feat/v1-production` | `ca6d986` | Off-chain only: keeper scaling fix (parallel code checks), VPS kit, upload checks, this package |
| #16 | `feat/creator-buy` | `912dbf6` | **Contracts:** no free allocations; payable `launch` with an atomic creator buy (≤ 10% of supply, slippage guard) and an optional vault lock ([CREATOR-BUY.md](../CREATOR-BUY.md)) |
| #17 | `review/final-security` | `15a50b5` | Final internal review ([FINAL-SECURITY-REVIEW.md](../FINAL-SECURITY-REVIEW.md)): `LaunchToken` excludes its own address from rewards (R-02); launch-buy fee disclosure; UI guard for overflowing opening prices |
| this PR | `feat/fee-destinations` | — | Final fee configuration ([FEE-CONFIG-REPORT.md](../FEE-CONFIG-REPORT.md)): the creator side to one destination or two (creator wallet, holder rewards, recipient wallet), never three; exact remainder to the recipient in holders + recipient; keeper pruning |

Each PR is stacked on the one above. A full diff for the contracts: `git diff 5e1e58e origin/feat/v1-upgrades -- src script`.

**Contracts in scope** (`src/`): `FairLaunchFactory`, `FairLaunchHook`, `LaunchToken`, `ProtocolFeeVault`,
`PermanentLPLocker`, `VestingVault` (the last two are unchanged since `main`, in scope for interactions only), and
`Elysium` (constants). Deployment: `script/Deploy.s.sol`, `script/DeployChecks.sol`, `script/Verify.s.sol`.

**Off-chain in scope:** `web/keeper/core.mjs`, `web/scripts/keeper.mjs` (it only calls permissionless functions),
`web/src/app/api/upload/route.ts`, `web/src/app/api/hype-usd/route.ts`, `web/src/lib/{image,links,price}.ts`,
`web/src/components/VerifiedImage.tsx`, and the CSP in `web/next.config.ts`.

## External dependencies (Elysium mainnet, chain 99901)

| Contract | Address | Pinned by |
|---|---|---|
| Uniswap v4 PoolManager | `0xE2e105d3F7209A9DA11f83cCf3E7398a753823F1` | codehash `0xbb5f…f7a1` (DeployChecks) |
| v4 PositionManager | `0x1d1C51b9d07fD27d36412A2b66CC23D19Eb3E518` | codehash `0xad18…94e7` |
| Permit2 | `0x000000000022D473030F116dDEE9F6B43aC78BA3` | codehash `0xecc8…cfdc` |
| CREATE2 deployer | `0x4e59b44847b379578588920cA78FbF26c0B4956C` | codehash `0x2fa8…4989` |
| WHYPE (EIP-1967 proxy) | `0xbA876237B0F021A6c6D852d6c26E107997cC5E81` | proxy codehash `0x5706…5353`; implementation `0xf098387f303B6bBfE9dA7CB16F70639b76430542`; upgrade authority `0xce4C…42b9` |
| Universal Router 2.2.0 (app) | `0x1B341FDD55d56F8E08409A2C25DDFad93Eb03C1a` | fork tests |
| V4Quoter (app) | `0x379F556c5a748BD7Cc9baF0F7A344094Ac1814f5` | fork tests |
| Multicall3 (keeper) | `0xcA11bde05977b3631167028862bE2a173976CA11` | — |

**MOPSY addresses:** none yet. `Deploy.s.sol` predicts vault (nonce n), hook (CREATE2, mined flags, n+1) and factory
(n+2), and refuses to broadcast if they differ from the reviewed plan (`EXPECTED_*`).

## Trust assumptions

1. **PoolManager and PositionManager** behave as Uniswap v4 as pinned. The PoolManager owner can enable a protocol fee
   of up to 0.1% (`0xA9aE…Da8D`, off today). It can't touch LP principal (tested).
2. **WHYPE** is upgradeable by its issuer. Today it has no blacklist, pause or transfer hooks on `transfer`. An
   upgrade could block transfers:
   - `distribute` and `sweepProtocol` would revert, and fees would stay recorded in the hook;
   - `payout` skips and reports a failed holder transfer;
   - swaps would be affected only if PoolManager settlement fails.
3. **The treasury Safe** (immutable in the vault) is run by its signers. Losing it means losing future protocol
   revenue, with no rotation path, by design.
4. **The factory owner Safe** can only enable or disable quote assets. The hook accepts WHYPE pools only.
5. **The keeper** is untrusted for funds: every call is permissionless and pays fixed destinations. It is trusted only
   for liveness (paying gas).
6. **HYPE/USD** (Hyperliquid and CoinGecko, server-side) only affects how the opening value is suggested. The creator
   signs a start tick shown in HYPE, and contracts never see a price.
7. **Pinata and the IPFS gateway** are untrusted for content: the SHA-256 recorded at launch is checked in the browser
   before display.

## Threat model (what an attacker would try, and what stops it)

| Attacker | Goal | Defence | Evidence |
|---|---|---|---|
| Trader | pay less than the tier | fee from the executed amount; exact-output gross-up; `PartialFill` revert when the trader fixed the HYPE amount | `PartialFill.t.sol`, `testFuzz_feeOnExecutedOnly` |
| Trader | avoid the protocol share | `protocol = fee × 40 / tier` on every fee-paying swap, independent of creator settings | `testFuzz_splitIsExactInEveryMode`, `testFuzz_protocolNeverExceedsTierOrRate` |
| Flash borrower | capture holder rewards | rewards stream over 1 h; zero hold time earns nothing | `StreamAttacks.t.sol`, `invariant_roundTripBorrowersGainNothing` |
| Anyone | back-date a paused stream (F-01) | a pause restarts the remainder from now | `testFuzz_F01_pauseNeverBackdates` |
| Anyone | drain hook claims or redirect payouts | `unlockCallback` is PoolManager-only, destinations fixed, nested sweep reverts | `test_treasuryAccess_noDirectOrNestedPath` |
| Griefer | make others' swaps run out of gas via payouts | 1 wei kept per bucket; packed slots | `test_gas_payoutsDoNotMakeTheNextSwapDearer` |
| Keeper or anyone | double-pay or redirect holder rewards | `payout` uses `claimedRewards`, pays the holder only, skips repeats | `AutoPayout.t.sol`, E2E `zz-keeper`, 10k stress |
| Creator | take more than the creator side, a third destination, or mis-set the split | one destination at 100% or two summing to 100% (`BadShares`); recipient wallet ≠ creator wallet and never infrastructure; fixed at launch | `FeeDestinations.t.sol`, `RevenueShare.t.sol` |
| Creator | pull liquidity | position held by `PermanentLPLocker` with no exit path | `Security.t.sol` (lock tests) |
| Uploader | abuse the Pinata key, upload scripts | server-only JWT, scoped key, same origin, rate limit, byte-sniffed types (no SVG), hash agreement | `scripts/upload-check.mjs` (15/15) |
| Gateway | serve a different image | SHA-256 recorded on chain is checked before display | E2E `wizard-metadata` (tampered bytes) |

## Invariants (with the tests that check them)

| Invariant | Tests |
|---|---|
| Fee conservation: `fee = protocol + holders + share + recipient` exactly; protocol = `fee × 40 / tier` | `testFuzz_splitIsExactInEveryMode`, `RevenueShare.testFuzz_exactConservation`, E2E per-event check |
| Solvency: the hook's WHYPE claims = Σ pending fees + pending protocol | `invariant_claimsEqualOwed`, `testFuzz_conservedAcrossPoolsAndPayouts` |
| The treasury gets exactly every protocol wei charged (less what is pending) | `invariant_treasuryGetsExactlyTheProtocolPart`, vault tests |
| Holder rewards: owed ≤ paid in, solvent, time-weighted | `StreamInvariants.t.sol` (5 invariants), `Security.testFuzz_rewards_conservedUnderRandomTrading` |
| No double payout, push or pull | `AutoPayout.t.sol`; stress: one `RewardsClaimed` per holder at 1,000 and 10,000 holders through a crash |
| The LP principal can never decrease or leave the locker | `Security.t.sol`, `LaunchE2E.t.sol` |
| Vesting: nothing before the cliff, linear after | `Unit.testFuzz_linearAfterCliff` |

## Known limitations

- Fee avoidance through a separate pool without the hook (no transfer tax by design).
- Anyone can add liquidity to a MOPSY pool and earn part of the 1% LP fee (true since `main`).
- The treasury is immutable; signers are rotated inside the Safe.
- WHYPE-only V1: kHYPE is liquid but would need a fee path in kHYPE; vkHYPE, kmHYPE and xStocks are not usable or not
  deployed ([QUOTE-ASSETS.md](../QUOTE-ASSETS.md)).
- 1 wei stays in the hook per payout bucket (protocol, each creator wallet, each recipient wallet).
- Keeper liveness depends on the operator. Holders can always claim themselves.
- Holder discovery reads `Transfer` logs, incrementally after the first pass.
- Upload rate limit is per server instance; Vercel Firewall covers it across instances.

## Reproduce

```
# Contracts (needs network access to the public Elysium RPC for the fork tests)
forge build --sizes
forge test                                  # pinned fork block 13,494,537
FORK_LATEST=true forge test                 # current mainnet state
forge test --match-test test_gas_ -vv       # gas tables (swaps, payouts)

# Web unit tests
cd web && node --test scripts/*.test.mjs

# Browser E2E on a local fork (web/e2e/README.md)
anvil --fork-url https://rpc.elysium.kinetiq.xyz --port 8545 --chain-id 99901 --block-time 1
forge script script/DeployLocal.s.sol --rpc-url http://127.0.0.1:8545 --broadcast --unlocked --sender 0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266
cd web
NEXT_DIST_DIR=.next-e2e NEXT_PUBLIC_FACTORY=<FACTORY> NEXT_PUBLIC_RPC_URL=http://127.0.0.1:8545 npx next build
NEXT_DIST_DIR=.next-e2e npx next start --port 3211 &
E2E_FACTORY=<FACTORY> npx playwright test

# Keeper stress (same fork, run on its own)
E2E_STRESS=10000 E2E_FACTORY=<FACTORY> npx playwright test stress-payouts

# Upload protections against a real server and a mock Pinata
PINATA_JWT=test-dummy-jwt-not-a-real-secret NEXT_DIST_DIR=.next-upload npx next build
node scripts/upload-check.mjs
```

Findings and results of the final internal review are in [FINAL-SECURITY-REVIEW.md](../FINAL-SECURITY-REVIEW.md); earlier
results in [V1-PRODUCTION-REPORT.md](../V1-PRODUCTION-REPORT.md). Earlier reports:
[V1-UPGRADES-REPORT.md](../V1-UPGRADES-REPORT.md), [V1-INTEGRATION-REPORT.md](../V1-INTEGRATION-REPORT.md),
[FEES.md](../FEES.md), [REWARDS.md](../REWARDS.md), [KEEPER.md](../KEEPER.md), [PINATA.md](../PINATA.md),
[MAINNET-READINESS.md](../MAINNET-READINESS.md).
