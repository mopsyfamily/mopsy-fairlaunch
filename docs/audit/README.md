# MOPSY V1: external audit handoff

**Commit to audit:** `89b3ab637a674df60b4f09ceb1cca03b6437ee03` (annotated tag `v1-audit`), the head of `feat/fee-destinations` (PR #18). It
contains every stacked change from PR #7 through #18 on top of `main` (`5e1e58e`, the live pre-launch website). The
handoff branch `audit/handoff` adds documentation only, plus one website metadata line; `src/`, `script/` and
`test/` are byte-identical to the audit commit.

> **Status 2026-12-03:** this exact source is now **deployed on Elysium mainnet** (immutable). The addresses, code
> hashes and bytecode-match evidence are in [REQUEST.md](REQUEST.md). It was written before deployment.

- **Chain:** Kinetiq Elysium mainnet, chain 99901.
- **Toolchain:** solc 0.8.26, `via_ir`, optimizer 200 runs, EVM `cancun`, Foundry 1.10.
- **Build fingerprint:** hook init-code hash `0x60ef1bf96a4eb806781e76261fd1ad38fc71a5b11a681bbe0876b90b90b6c352`,
  from the mainnet dry run at block 15,464,351.

## 1. Scope

| File | nSLOC | Since `main` | Role |
|---|---:|---|---|
| `src/FairLaunchFactory.sol` | ~342 | changed | Launch in one transaction: token, hook registration, pool, single-sided LP, creator buy, lock |
| `src/FairLaunchHook.sol` | ~301 | changed | Uniswap v4 hook: fee tiers, 0.4% protocol share, creator-side split, distribution |
| `src/LaunchToken.sol` | ~143 | changed | Fixed-supply ERC20 with streamed holder rewards (magnified dividends) and batch `payout` |
| `src/ProtocolFeeVault.sol` | ~32 | new | Holds protocol WHYPE; `forward()` sends only to the immutable treasury Safe |
| `src/PermanentLPLocker.sol` | ~43 | unchanged | Owns every LP position forever; can only collect fees |
| `src/VestingVault.sol` | ~62 | unchanged | Cliff and linear schedules; used for the creator's optional lock |
| `src/Elysium.sol` | ~31 | changed | Chain constants |
| `script/Deploy.s.sol`, `DeployChecks.sol`, `Verify.s.sol` | | changed | Gated deployment, dependency pinning, post-deploy verification |

`PermanentLPLocker` and `VestingVault` are unchanged since `main` and in scope for their interactions. The contract
diff: `git diff 5e1e58e 89b3ab6 -- src script` (9 files, +520 / −136).

**Off-chain, for trust assumptions only:**
- the keeper: `web/keeper/core.mjs` and `web/scripts/keeper.mjs`, which only call permissionless functions;
- `web/src/app/api/upload/route.ts`, `web/src/app/api/hype-usd/route.ts` and `web/src/lib/{image,links,price}.ts`;
- the CSP in `web/next.config.ts`.

**How the PRs stack** (each contains the one above; all verified with `git merge-base --is-ancestor`):

| PR | Branch | Head | Adds |
|---|---|---|---|
| #7 | `fix/streamed-holder-rewards` | `6fcac9c` | Holder rewards streamed over 1 h, against flash-loan recapture |
| F-01 | `integration/rewards-supply` | `451b354` (fix `6c170f9`) | A stream paused past its end no longer back-dates; #7 merged with `main` |
| #12 | `feat/protocol-fee` | `14548da` | Fee tiers 1/2/3/5%; fixed 0.4% protocol share inside the tier; 1 wei kept per payout |
| #13 | `feat/v1-upgrades` | `e59688b` | `ProtocolFeeVault`; recipient-wallet share; `LaunchToken.payout` |
| #14 | `feat/v1-integration` | `63d4837` | Off-chain: keeper, upload hardening, verified images |
| #15 | `feat/v1-production` | `ca6d986` | Off-chain: keeper scaling, VPS kit |
| #16 | `feat/creator-buy` | `912dbf6` | No free allocations; payable `launch` with an atomic creator buy (≤ 10%) and optional lock |
| #17 | `review/final-security` | `15a50b5` | Internal review fixes: token excludes itself from rewards (R-02); disclosures |
| #18 | `feat/fee-destinations` | `89b3ab6` | Final fee configuration: the creator side to one or two of three destinations |

## 2. Architecture

```
creator ──launch{value}──▶ FairLaunchFactory ──new──▶ LaunchToken (whole supply minted to the factory)
                               │  hook.register(config)           ▲ notifyReward (holder part, streamed 1 h)
                               │  PoolManager.initialize          │
                               │  PositionManager.mint ──NFT──▶ PermanentLPLocker (forever; collectFees only)
                               │  unlock → swap (creator buy) ──▶ creator  /  VestingVault (lock)
traders ──swap──▶ PoolManager ◀──beforeSwap/afterSwap──▶ FairLaunchHook
                                                           │ fees held as WHYPE ERC-6909 claims
                                                           ├─ distribute(pool) ─▶ creator wallet / recipient wallet / token (holders)
                                                           └─ sweepProtocol() ─▶ ProtocolFeeVault ─forward()─▶ treasury Safe
```

- **No owner powers over launched tokens.** The factory owner (a Safe) can only allow or disallow quote assets for
  future launches. The hook, token, locker, vaults and fee vault have no owner, no setters and no upgrade path.
- **One launch, one transaction.** Any failure reverts everything, including the creator's HYPE. A pool exists only
  inside the transaction that creates it.
- **Quote asset:** WHYPE only. The hook refuses other quotes (`QUOTE-ASSETS.md`).

## 3. Liquidity custody

- **Opening position.** The whole supply goes into one single-sided v4 position from the opening price upward
  (`TICK_SPACING` 200, LP fee 1%). The NFT is minted straight to `PermanentLPLocker`. LP rounding dust goes to `0xdEaD`.
- **The locker's only action** is `collectFees`, a zero-liquidity `DECREASE` plus `TAKE_PAIR`. It is permissionless
  and pays the launch's creator wallet. It never grants approvals, implements no ERC-1271 and no `onERC721Received` (stray NFTs sent with `safeTransferFrom` bounce; any sent
  otherwise stay unregistered and unusable).
- **Evidence:**
  - `Security.t.sol`: `test_lock_*` (permit signatures, burn, subscribe, approval paths, principal under a protocol
    fee);
  - `FinalReview.test_launchBuy_leavesLpPrincipalLocked`;
  - `test_tradingContinuity_afterLaunchBuy_andAtExtremes`, where a whale buys more than 80% of supply and sells it
    all back.
- **Price range.**
  - Extreme opening prices revert atomically: above about 1e35 HYPE FDV the liquidity overflows uint128, and the UI
    refuses them.
  - At the cheapest start, any buy exceeds the 10% cap.
  - Evidence: `test_priceRangeEdges`.

## 4. Fee accounting ([FEES.md](../FEES.md))

**Per fee-bearing swap** with tier `t ∈ {100, 200, 300, 500}` bps, charged on the executed amount in WHYPE:
- **Fee:** `F`. Exact-output amounts are grossed up, and a quote-specified partial fill reverts (`PartialFill`).
- **Protocol:** `F × 40 / t`, which is 0.4% of gross, inside the tier.
- **Creator side:** `F − protocol`, split as follows:
  - holders: `floor(cs × rewardBps / 10⁴)`;
  - recipient wallet: `floor(cs × shareBps / 10⁴)`, or `cs − holders` when holders + recipient is the route;
  - creator wallet: the remainder.
- **Allowed routes:**
  - one destination at 100%, or two with any split;
  - three at once, or over 100%, are refused (`BadShares`), as is a recipient wallet equal to the creator wallet
    (`BadRecipient`);
  - checked in the factory and again in `hook.register`;
  - fixed per launch.
- **Refused holder parts** go to the creator wallet: the token refuses when eligible supply is under 1e6 wei, i.e.
  nobody holds yet.
- **Payouts.**
  - `distribute` pays holders in full and each wallet bucket all but 1 wei. `sweepProtocol` keeps 1 wei. Both are
    permissionless, to fixed destinations.
  - The kept wei keep storage slots warm, so payouts can't make others' swaps cost more than their estimates.
- **Evidence:**
  - `FeeDestinations.t.sol`: 14 routes × 4 tiers, and a fuzz test down to tiny trades;
  - `ProtocolFee*.t.sol`;
  - `RevenueShare.t.sol`;
  - `PartialFill.t.sol`.

## 5. Creator initial buy ([CREATOR-BUY.md](../CREATOR-BUY.md))

- **How the buy works.**
  - `launch` is payable: `msg.value` HYPE is wrapped and swapped exact-in through the new pool, with the factory as
    the `unlockCallback` (PoolManager-only).
  - It pays the same hook and LP fees as any buy.
  - It reverts below `minTokensOut` (`Slippage`), or above 10% of supply (`BuyTooLarge`).
- **Fee recycling.** The launch buy's holder part is refused, because nobody holds yet. It goes to the creator wallet,
  as does the 1% LP fee. So a creator whose creator wallet is their own pays about 0.4% plus any recipient share.
  This is approved product behaviour and disclosed in the UI.
- **Balances.** The factory never keeps HYPE, WHYPE or tokens. There is no `receive()`.
- **Evidence:**
  - `InitialBuy.t.sol`: pricing equals an ordinary first buy; the cap, slippage and lock rules; callback access; a
    supply-accounting fuzz;
  - `test_launchBuy_bothTokenOrderings`;
  - `test_factoryHoldsNothing`;
  - `test_launchBuy_everyRoute_protocolPaidAndRecycled`.

## 6. Token locks

- **What can be locked.** `lockBps` 0–100% of the tokens bought, for 1 day to 4 years. It is a plain lock in
  `VestingVault` (cliff equals end), with the creator as beneficiary. A lock requires a buy (`BadLock`).
- **Release.** Nobody can withdraw early. `release` is permissionless and pays only the beneficiary: nothing at
  `until − 1`, everything at `until`.
- **Rewards.** The vault is excluded from holder rewards, so locked tokens earn nothing. Released tokens earn from
  release onward.
- **Edge case.** `lockScheduleId` is 0 when there is no lock (0 is also a real schedule id). Check
  `lockedTokens > 0`.
- **Evidence:** `InitialBuy.test_partialLock_*`, `test_fullLock_*`, `test_lockedTokensEarnNothing_unlockedEarn`.

## 7. Holder rewards ([REWARDS.md](../REWARDS.md))

- **Mechanism.**
  - The hook credits the holder part with `notifyReward`.
  - The token streams each credit over `REWARD_DURATION` (1 h), with a StakingRewards-style rate on a
    magnified-dividend accumulator.
  - Balance changes settle the stream first (`_accrue` in `_update`), so a zero-hold-time balance earns nothing.
- **Excluded** (immutable): PoolManager, PositionManager, factory, vault, locker, hook, `0xdEaD`, and the token itself
  (R-02).
- **Claiming.** Holders pull with `claimRewards`, or anyone pushes with `payout(holders, minAmount)`.
  `claimedRewards` is written before the transfer; repeats get 0, and a failed transfer rolls back that holder only.
- **F-01.** A stream paused past its end (eligible supply dropped) restarts the remainder from now, never back-dated.
- **Evidence:**
  - `StreamInvariants.t.sol` (5 invariants: solvent, never owed more than paid, zero hold earns nothing, round-trip
    borrowers gain nothing);
  - `StreamAttacks.t.sol`;
  - `AutoPayout.t.sol`;
  - `Security.test_rewards_*`.

## 8. Keeper assumptions ([KEEPER.md](../KEEPER.md))

- **Untrusted for funds.** It calls only permissionless functions (`distribute`, `payout`, `sweepProtocol`,
  `forward`) whose destinations are fixed on chain. A malicious or broken keeper can delay payouts, never redirect
  them. Holders can always claim themselves.
- **Trusted for liveness only.** It pays gas from a low-value wallet. Sends need `KEEPER_MAINNET=enabled`. There are
  gas-price and balance holds, alerts, and one instance at a time.
- **Holder index.** It is built from `Transfer` logs, incrementally. Addresses holding and owed nothing are pruned
  and re-added on their next transfer in. Launches with no holder allocation are never indexed. It acts only when a
  call can pay at least `minPayout` net of kept wei.
- **Residual (R-07).** Dust holders (1 wei each) cost the keeper RPC reads each pass, never gas or funds.

## 9. Invariants

| Invariant | Tests |
|---|---|
| Fee conservation: `fee = protocol + holders + recipient wallet + creator wallet`, exactly, every route | `testFuzz_routesConserveExactly`, `testFuzz_splitIsExactInEveryMode`, `RevenueShare.testFuzz_exactConservation` |
| Protocol part = `fee × 40 / tier`, never above the tier, independent of creator settings | `testFuzz_protocolNeverExceedsTierOrRate`, FeeDestinations |
| Solvency: hook WHYPE claims = Σ pending fees + pending protocol | `invariant_claimsEqualOwed`, `testFuzz_conservedAcrossPoolsAndPayouts` |
| The treasury receives exactly the protocol part (less what is pending) | `invariant_treasuryGetsExactlyTheProtocolPart` |
| Holder rewards: solvent, owed ≤ paid in, time-weighted | `StreamInvariants.t.sol` |
| No double payout, push or pull | `AutoPayout.t.sol`; E2E stress at 1,000 and 10,000 holders through a crash |
| LP principal never decreases or leaves the locker | `Security.test_lock_*`, `LaunchE2E.t.sol` |
| Supply: pool + creator + vault + dust = supply; the factory keeps nothing | `InitialBuy.testFuzz_supplyAccounting`, `test_factoryHoldsNothing` |
| No DELEGATECALL, CALLCODE or SELFDESTRUCT in deployed code | `Security.test_noEscapeOpcodes` |

## 10. Known risks and accepted limitations

| Risk | Status |
|---|---|
| Fee avoidance through a separate pool without the hook (no transfer tax) | accepted by design |
| Anyone can add liquidity to a MOPSY pool and earn part of the 1% LP fee | accepted (true since `main`) |
| WHYPE is upgradeable by its issuer (`0xce4C…42b9`); an upgrade could block transfers: `distribute` and `sweepProtocol` revert and fees stay recorded; `payout` skips the holder; swaps depend on PoolManager settlement | accepted; the implementation is pinned in `DeployChecks`, so a change stops deployment |
| The treasury is immutable (no rotation; signers rotate inside the Safe) | by design |
| The creator recovers most of its own launch-buy fees (R-01) | approved and disclosed |
| The 10% cap applies to the launch transaction only | accepted; later buys are ordinary |
| Contracts can't be paused or patched; the only lever is disallowing quote assets for new launches | by design ([DEPLOYMENT.md](../DEPLOYMENT.md) F) |
| Unchecked `transfer` returns in the factory (R-08) | not exploitable: settlement checks balances, and LaunchToken reverts |
| Keeper dust-holder reads (R-07 residual) | accepted; RPC cost only |
| Tiny trades round the protocol part to 0 (below about `tier/40` wei of fee) | accepted |
| Sequencer timestamps drive the 1-hour stream | accepted ([REWARDS.md](../REWARDS.md), "Why one hour") |
| Static analysis | Slither 0.11.6 run on the audit commit: 42 findings, no true vulnerability ([STATIC-ANALYSIS.md](STATIC-ANALYSIS.md)). Aderyn is retired upstream (no supported install), so please include your own detector set |

## 11. Questions for the auditors

1. The hook's return deltas against the exact v4-core on Elysium: exact-output gross-up, the partial-fill check, and
   fees on the unspecified side.
2. Stream math in `LaunchToken` (`_currentMag`, `_accrue`, `notifyReward`, the pause and F-01) under adversarial
   ordering, multi-hop routes and pay-first routers.
3. The creator buy's `unlockCallback` settlement (sync, transfer, settle, take) and whether anything can be stranded or
   re-entered.
4. The route rule and the holders + recipient remainder branch (#18).
5. Deployment gates: hook salt mining, address prediction, `EXPECTED_*` checks, bytecode matching in `postDeploy`.
6. Elysium specifics: hook address flags, transient storage, Permit2, block timing.

## 12. Reproduce

```
git checkout 89b3ab637a674df60b4f09ceb1cca03b6437ee03 && git submodule update --init --recursive
forge build --sizes
forge test                                  # pinned fork block 13,494,537: 131/131
FORK_LATEST=true forge test                 # current mainnet state: 131/131
forge test --match-test test_gas_ -vv       # gas tables (swaps, payouts)

cd web && npm ci && node --test scripts/*.test.mjs   # 39/39

# Browser E2E on a fresh local fork (web/e2e/README.md): 59 passed, 6 opt-in skips
anvil --fork-url https://rpc.elysium.kinetiq.xyz --port 8545 --chain-id 99901 --block-time 1
forge script script/DeployLocal.s.sol --rpc-url http://127.0.0.1:8545 --broadcast --unlocked --sender 0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266
cd web
NEXT_DIST_DIR=.next-e2e NEXT_PUBLIC_FACTORY=<FACTORY> NEXT_PUBLIC_RPC_URL=http://127.0.0.1:8545 npx next build
NEXT_DIST_DIR=.next-e2e npx next start --port 3211 &
E2E_FACTORY=<FACTORY> npx playwright test

# Mainnet dry run (sends nothing), placeholder roles with the Safe gates relaxed
OWNER=0x…a11ce TREASURY=0x…7ea5 ALLOW_EOA_OWNER=true ALLOW_NON_SAFE_TREASURY=true MIN_DEPLOYER_BALANCE=0 \
  forge script script/Deploy.s.sol --rpc-url https://rpc.elysium.kinetiq.xyz --sender <any address>
```

Use a fresh anvil for the browser suite: its global setup snapshots the fork on the first run and reverts to that
snapshot on every later run.

## 13. External dependencies (Elysium mainnet)

Every pinned value below matched live mainnet at block 15,462,802.

| Contract | Address | Pinned by `DeployChecks` |
|---|---|---|
| Uniswap v4 PoolManager | `0xE2e105d3F7209A9DA11f83cCf3E7398a753823F1` | codehash `0xbb5fb209…0df7a1` |
| v4 PositionManager | `0x1d1C51b9d07fD27d36412A2b66CC23D19Eb3E518` | codehash `0xad189c3c…2c94e7`; `poolManager`, `permit2`, `WETH9` |
| Permit2 | `0x000000000022D473030F116dDEE9F6B43aC78BA3` | codehash `0xecc8810a…27cfdc` |
| CREATE2 deployer | `0x4e59b44847b379578588920cA78FbF26c0B4956C` | codehash `0x2fa86add…7e4989` |
| WHYPE (EIP-1967 proxy) | `0xbA876237B0F021A6c6D852d6c26E107997cC5E81` | proxy codehash `0x5706be52…5f5353`; implementation `0xf098387f303B6bBfE9dA7CB16F70639b76430542` |
| Universal Router 2.2.0 (app) | `0x1B341FDD55d56F8E08409A2C25DDFad93Eb03C1a` | fork tests |
| V4Quoter (app) | `0x379F556c5a748BD7Cc9baF0F7A344094Ac1814f5` | fork tests |
| Multicall3 (keeper) | `0xcA11bde05977b3631167028862bE2a173976CA11` | — |

## 14. History of internal findings

All are fixed or accepted, with tests:
- [MAINNET-READINESS.md](../MAINNET-READINESS.md): findings 1–3 and D-1 to D-3; the F-01 fix.
- [FINAL-SECURITY-REVIEW.md](../FINAL-SECURITY-REVIEW.md): R-01 to R-09.
- [FEE-CONFIG-REPORT.md](../FEE-CONFIG-REPORT.md): R-07 and R-08 follow-up, and a keeper threshold fix.

Earlier reports: [V1-UPGRADES-REPORT.md](../V1-UPGRADES-REPORT.md), [V1-INTEGRATION-REPORT.md](../V1-INTEGRATION-REPORT.md),
[V1-PRODUCTION-REPORT.md](../V1-PRODUCTION-REPORT.md).

The owner's manual steps before deployment are in [LAUNCH-CHECKLIST.md](../LAUNCH-CHECKLIST.md).
