# Final fee configuration (stacked on #17)

The approved model, implemented with the smallest change to the existing hook. The three buckets the hook already
had (holders `rewardBps`, a second wallet `shareBps`, and the fee recipient's remainder) are exactly the three
approved destinations. What changed is the rule over them, the rounding remainder in one route, and the naming.
Details: [FEES.md](FEES.md#the-creator-sides-destinations).

## The model

1. **MOPSY's 0.4%.** A fixed 0.4% of the gross quote on every fee-bearing trade, the creator's launch buy included,
   inside the 1/2/3/5% tier. It flows hook → `sweepProtocol` → `ProtocolFeeVault` → `forward` → treasury Safe. There
   is no burn and no exemption. Unchanged since #12.
2. **The creator side** (tier − 0.4%) goes to **one** destination at 100%, or **two** with any 0–100% split, among
   the Creator Wallet (`feeRecipient`), Holder Rewards (`rewardBps`) and one Recipient Wallet (`shareRecipient`,
   `shareBps`). Never three, never unallocated.
3. **Fixed per launch.** The configuration is written once in `register`; neither the hook nor the factory has a
   setter. Each part rounds down; the remainder goes to the creator wallet, or to the recipient wallet when the route
   is holders + recipient. The wizard validates the addresses and shows the effective percentages before launch.
4. **Unchanged:** the launch buy (real HYPE, 10% cap), the 0–100% lock, the single-sided v4 position, permanent LP
   custody, FDV-only graduation.
5. **Launch-buy fee recycling is kept.** Any holder part of the launch buy is refused (nobody holds yet) and goes to
   the creator wallet, as does the 1% LP fee. This is disclosed in the wizard's buy step, on the token page and in
   [CREATOR-BUY.md](CREATOR-BUY.md#where-the-launch-buys-fees-go). Nothing is redirected to MOPSY or burned.

## Changes

| Area | Change |
|---|---|
| `FairLaunchFactory.launch` | `BadShares` unless `rewardBps == 0`, or `shareBps == 0`, or both sum to exactly 100% (and never over); `BadRecipient` when the recipient wallet equals the creator wallet. The existing checks stay: recipient wallet set exactly when `shareBps > 0`, never infrastructure; creator wallet required. |
| `FairLaunchHook.register` | The same rule, as `InvalidConfig` (defence in depth: the hook is where the config lives). |
| `FairLaunchHook._take` | Holders + recipient: `share = creatorSide − holders` (exact remainder), so the creator wallet receives no rounding it isn't routed. Other routes unchanged (floor per part, remainder to the creator wallet). |
| Keeper (`web/keeper/core.mjs`) | Prunes holders owed nothing who hold nothing (R-07). Distributes or sweeps only when the call can pay at least `minPayout`, net of the 1–2 wei each bucket keeps: before, a pool with nothing new could get a no-op `distribute` every pass when `minPayout` was tiny (found by the new zero-holder E2E). Forwards the fee vault only when it holds at least `minPayout`. Launches with `rewardBps == 0` were already never indexed; now commented and tested. |
| Wizard | "Where your share goes": three checkboxes (at most two), a split slider with a numeric field, the recipient wallet address (shown when chosen), and the creator wallet address (always). Validation: at least one destination, split 0–100, recipient wallet valid and different from the creator wallet. The breakdown table shows each destination's effective % of the trade per side. Older drafts with a valid split carry over; three-way drafts reset to the creator wallet. |
| Token page and cards | "Fee split (after 0.4% to MOPSY)" in the record, the creator and recipient wallets, the route in the fee note; launch-buy disclosure reworded. |
| Docs | FEES.md (route table, rounding, effective rates), CREATOR-BUY.md (recycling table), WALLET-QA-V1.md (A4–A5a), audit README (threat model, scope). |

The factory's runtime is 19,511 bytes and the hook's 8,794, both far under the 24,576 limit.

## Economic edge cases

| Case | Behaviour | Evidence |
|---|---|---|
| Holders 100%, or holders + recipient, before anyone holds | The holder part is refused and goes to the creator wallet, even though it isn't routed. This applies only while eligible supply is under 1e6 wei, i.e. nobody holds outside the pool: in practice the launch buy and the very first buy. | `test_everyTierEveryRoute_exactSplitAndPayout` (the creator wallet holds only the refused first-buy part), `test_launchBuy_everyRoute_protocolPaidAndRecycled` |
| A creator that is its own creator wallet, buying at launch | Net cost ≈ 0.4% plus whatever is routed to a recipient wallet; the creator side and the 1% LP fee come back. Kept and disclosed as approved. | same, and FINAL-SECURITY-REVIEW R-01 |
| Split at 0% or 100% | The same as one destination; the wizard sends one-destination parameters, and the contracts accept either form. | unit `routeBps` boundaries; Foundry routes `[1,0]`, `[9999,0]`, `[0,1]`, `[1,9999]` … |
| Rounding | At most 1 wei per part per trade. With holders + recipient the recipient takes it; otherwise the creator wallet does. Below about `tier/40` wei of fee the protocol part rounds to 0 (unchanged since #12). | `testFuzz_routesConserveExactly` (trades from 1e4 wei), `RevenueShare.testFuzz_exactConservation` |
| Recipient wallet = creator wallet | Refused (`BadRecipient`), so a launch can't pass for two destinations while having one. Two different addresses owned by one person are possible and harmless. | `test_validationAndImmutability` |
| Recipient wallet is a contract that can't move WHYPE | Its fees are stuck with it, as the creator chose. Infrastructure addresses are refused. | `RevenueShare.test_validation` |
| No holder allocation | The token has no reward path (`rewardToken == 0`); `claimable` is 0; the keeper never indexes or pays it, and distributes its fees only when worth it. | `test_zeroHolderAllocation_noRewardPath`, E2E `zz-keeper` "a launch with no holder allocation" |
| The 1 wei kept per bucket | Unchanged: one per paid destination, backed by a real claim, to keep swap gas stable. | `FEES.md` |
| The 1% LP fee | Not part of the trading-fee route: it always goes to the creator wallet. Shown in the breakdown and the wallet field's hint. | `test_launchBuy_leavesLpPrincipalLocked` |

## R-07 and R-08 (from #17)

- **R-07 keeper index growth: fixed in part.** Addresses that hold nothing and are owed nothing are dropped from
  the index; a later transfer to one re-indexes it from the next block scanned. Tested in E2E: "holders who leave are
  pruned, and come back".
  - **Residual:** dust holders (1 wei each) aren't pruned and are still read each pass. That costs RPC reads only
    (`eth_call` via Multicall3, 400 per call), never gas or funds, and holders can always claim themselves.
  - **Mitigations:** a dedicated RPC (a deployment blocker already); a per-pass read cap if it's ever seen in
    practice.
  - **Contracts:** with `skipContracts`, contract addresses are never read, so they cost nothing and aren't pruned.
- **R-08 unchecked `transfer` in the factory: confirmed not exploitable, no change.**
  - **WHYPE in the launch-buy callback:** the PoolManager's `settle()` credits only the measured balance change. A
    WHYPE transfer that returned `false` without moving funds would leave the debt open, and `unlock` reverts with
    `CurrencyNotSettled`, so the whole launch reverts.
  - **Token transfers:** the other transfers move `LaunchToken` (OZ ERC20, reverts on failure).
  - **Conclusion:** no unchecked return can strand or mis-account funds. `SafeERC20` would be cosmetic here; left to
    the external audit's taste.

## External-audit implications

- **New or changed logic to review:**
  - the route rule in `FairLaunchFactory.launch` and `FairLaunchHook.register`;
  - the holders + recipient remainder in `FairLaunchHook._take` (one branch, a subtraction that can't underflow
    because `holders ≤ creatorSide`);
  - keeper pruning.
- **Unchanged invariants still hold:**
  - fee conservation (`protocol + holders + share + creator wallet = fee`);
  - the protocol part `= fee × 40 / tier`;
  - hook solvency (claims = Σ pending + protocol);
  - no double payout.

  The fuzz and invariant suites that prove them all pass, plus the new route suite.
- **Deployment:** the hook and factory bytecode changed, so the hook's CREATE2 salt is mined again and the
  `EXPECTED_*` addresses in `Deploy.s.sol` must be recomputed from the final reviewed commit. Nothing is deployed.
- **Integrators and indexers:**
  - `PoolRegistered` and `getLaunch` still carry `rewardBps`, `shareBps`, `feeRecipient` and `shareRecipient`; the
    creator wallet's share is `10,000 − rewardBps − shareBps`.
  - With holders + recipient, the recipient's per-trade amount is `creatorSide − holders`, not
    `creatorSide × shareBps / 10,000`. It differs by at most 1 wei.
- **Scope to add:** this PR's diff on top of #17.

## Tests

| Suite | Result |
|---|---|
| `forge fmt --check` | clean |
| `forge test`, pinned block 13,494,537 | 131/131 (23 suites) |
| `FORK_LATEST=true forge test` | 131/131 |
| New: `test/FeeDestinations.t.sol` | 5: 14 routes and boundaries × 4 tiers, buys and sells, exact per-destination amounts and payouts; a 256-run fuzz over tier, route, split, mode and size down to 1e4 wei; the launch buy in every route through the vault to the treasury; validation (three destinations, over 100%, recipient = creator, missing wallets) and immutability; zero holder allocation |
| Updated | `RevenueShare.t.sol` (fuzz over both recipient routes; validation of three-way and same-wallet), `FinalReview.t.sol`, `ProtocolFeeAdversarial.t.sol` (invariant setup on valid routes) |
| Web unit | 39/39, incl. the route mapping (every route × split × tier: valid on chain, nothing unallocated, effective % sum to the tier) |
| Type check, lint | clean |
| Playwright on a fresh anvil fork with these contracts | 59 passed, 6 skipped (opt-in: pre-launch, stress). New: keeper pruning and re-indexing; zero-holder launch (distributed, never indexed, no payouts, no repeat transaction); wizard routes, the disabled third checkbox, the same-wallet error, effective rates, on-chain record |
| Pre-launch suite (`MOPSY_PRELAUNCH=1`) | 4/4 |
| `npm audit --omit=dev` | 0 vulnerabilities |

Nothing was merged, deployed or broadcast beyond the local anvil fork. No wallets were funded, and the keeper was not
activated.
