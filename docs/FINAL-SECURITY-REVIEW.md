# MOPSY V1: final security and economic review (PR #7 through #16)

Scope: the stacked contract and keeper changes from `fix/streamed-holder-rewards` (#7) through `feat/creator-buy`
(#16, head `912dbf6`), with the creator launch flow as the focus. Two passes: the author's own review with new
interaction tests, and an independent adversarial read of `src/*` and `web/keeper/core.mjs`. This is an internal
review, not a substitute for the external audit ([audit/README.md](audit/README.md)).

**Result:** no Critical, High or Medium issue. One Low issue was fixed in the contracts (R-02). One Low/economic point
is now disclosed in the app and docs (R-01). One test false positive was fixed (R-09). The rest are informational and
documented below.

## Findings

| ID | Severity | Title | Status |
|---|---|---|---|
| R-01 | Low (economic) | The creator recovers most of its own launch-buy fees | Disclosed (token page, CREATOR-BUY.md) |
| R-02 | Low | Tokens sent to the token contract earned rewards nobody can use | **Fixed** (`LaunchToken`) + test |
| R-03 | Low / Info | An extreme opening price overflows the position's uint128 liquidity | Pre-existing, atomic; **UI guard added** + test |
| R-04 | Info | `lockScheduleId` is 0 when there is no lock (also a real schedule id) | Documented |
| R-05 | Info | `minTokensOut` and `lockDuration` are ignored when there is no buy | Documented |
| R-06 | Info | Non-WHYPE quote assets can be allow-listed but every launch with them reverts | Documented |
| R-07 | Info | The keeper's holder index can be inflated with dust transfers | Pruning added in the follow-up ([FEE-CONFIG-REPORT.md](FEE-CONFIG-REPORT.md#r-07-and-r-08-from-17)) |
| R-08 | Info | Unchecked `transfer` return values in the factory | Confirmed not exploitable (settlement checks balances); no change |
| R-09 | Test | `test_noEscapeOpcodes` read embedded metadata as opcodes | **Fixed** (test) |

### R-01: The creator recovers most of its own launch-buy fees (Low, economic)

The launch buy is charged exactly like any buy (`test_launchBuyFee_routedLikeAnyBuy_withShareAndRewards`), but where the
fees go differs:
- At that moment nobody holds tokens (`eligibleSupply() == 0`), so the holder part is refused and goes to the fee
  recipient.
- The 1% LP fee accrues to the locked position and `collectFees` pays it to the same recipient.

A creator that is its own fee recipient therefore pays about 0.4% (protocol) plus any revenue share, against the full
tier plus 1% for later buyers. For example, a 100 HYPE launch buy at 5% gets back about 4.6 + 0.95 HYPE.

No funds are at risk, and the 10% supply cap is what bounds the launch buy, not its fees. The earlier wording ("at the
pool's price and fees") was accurate about what is charged but not about who receives it. The token page's "The
creator's launch buy" panel and [CREATOR-BUY.md](CREATOR-BUY.md) now say so.

If fee parity is a product goal, the creator side of the launch-buy fee could be redirected to the protocol or burned.
That is a design decision and is not made here.

### R-02: Tokens sent to the token contract earned unusable rewards (Low, fixed)

`address(token)` was not in the reward exclusion list (the factory can't add it before deployment). Tokens sent there
by mistake counted as eligible and took their share of every stream. `payout([token])` would then "pay" the token
itself, so that WHYPE was dead and every real holder was diluted.

**Fix:** the `LaunchToken` constructor now excludes `address(this)`, one line. Its balance at construction is 0, so
`excludedSupply` needs no adjustment.

**Test:** `FinalReview.t.sol::test_tokensSentToTokenContract_earnNothing` fails on the old code ("assertion failed")
and passes with the fix.

### R-03: Extreme opening price overflows liquidity (Low/Info, pre-existing)

At about 1e35 HYPE FDV (tick ≈ 600,000 with 1B tokens), the single-sided position's liquidity no longer fits a uint128
and `launch` reverts with SafeCastOverflow, atomically and with nothing left behind. This is far beyond any real
valuation.

`startTickFor` in `web/src/lib/mopsy.ts` now refuses such values before the wallet (`liquidity ≈ supply × √price ≥
2^127`). Evidence: `test_priceRangeEdges`, plus the economics unit test "opening values whose position would overflow…".

At the other end, the cheapest usable price (tick −887,000) makes any buy exceed the 10% cap. It reverts with
`BuyTooLarge`, while the launch without a buy works.

### R-04: `lockScheduleId == 0` without a lock (Info)

When `lockBps == 0`, or the locked amount rounds to 0, the record keeps `lockScheduleId = 0`, which is also the first
real vault schedule. The app gates on `lockedTokens > 0` (`TokenView.tsx`), and indexers must do the same. This is
documented in the struct comment.

### R-05: Buy-only parameters ignored without a buy (Info)

With `msg.value == 0`, `minTokensOut` and `lockDuration` are not read, and `lockBps` must be 0 (`BadLock`). Nothing is
lost. Integrators should not assume a `lockDuration` was validated on a no-buy launch.

### R-06: Quote allow-list wider than the hook (Info)

The owner Safe can allow any contract as a quote asset, but `hook.register` accepts WHYPE pools only, and `_initialBuy`
wraps with `IWETH.deposit`. A launch with another quote therefore reverts and never mis-prices.

The setter is left open on purpose (`script/DeployChecks.sol` reserves it for future, separately reviewed assets).
Enabling one later needs a hook and factory change and its own review ([QUOTE-ASSETS.md](QUOTE-ASSETS.md)).

### R-07: Keeper holder index growth (Info)

Every `Transfer.to` is indexed and read on each pass. Someone sending 1 wei to a million fresh addresses costs
themselves gas once, and costs the keeper about 2,500 multicall reads per token per pass. Payouts are unaffected
(`minPayout`), and gas spend is capped.

The `isContract` result is cached, so an address that gets code later stays a wallet (relevant only with
`skipContracts`).

Suggested hardening before scale: prune addresses with zero balance and nothing claimable, and cap reads per pass.

### R-08: Unchecked `transfer` returns (Info)

`FairLaunchFactory` uses plain `transfer` for WHYPE (callback settlement) and for launch tokens. Both revert on
failure today: OZ ERC20, and WETH9-style WHYPE pinned by codehash in `DeployChecks`. A WHYPE upgrade to a
false-returning token would be needed to matter. Switching to `SafeERC20`, as the hook already does, is a cheap
hardening for the external audit to weigh.

### R-09: Opcode scan false positive (test, fixed)

`Security.t.sol::test_noEscapeOpcodes` scanned the factory's runtime linearly. The factory embeds LaunchToken's
creation code, including LaunchToken's own CBOR metadata hash. After R-02 changed that hash, byte 31 of it happened to
be `0xff`.

This is data, not an instruction. The test now skips every embedded solc metadata block (`a264…5822 … 0033`), not only
the final one. All five contracts still have no DELEGATECALL, CALLCODE or SELFDESTRUCT.

## Previously known limitations (unchanged)

- **Fee avoidance:** trading through a separate pool without the hook avoids fees (there is no transfer tax by
  design).
- **Outside liquidity:** anyone can add liquidity and earn part of the 1% LP fee.
- **Cap per transaction:** the 10% cap applies to the launch transaction only. The creator can buy more later, or from
  other wallets in the next block, like anyone.
- **Trust in WHYPE and the treasury:** WHYPE is upgradeable by its issuer, and the treasury Safe is immutable in the
  fee vault.

## What was checked and found sound

| Area | Checked | Evidence |
|---|---|---|
| Atomic launch and buy | Unlock callback is PoolManager-only and only reachable from `launch` (`nonReentrant`). Exact-in settlement owes exactly `msg.value`. Partial fills revert. Slippage and the cap are checked after the swap. Any failure unwinds HYPE, token, pool and position | `InitialBuy.t.sol` (11), `test_factoryHoldsNothing` |
| Pricing | Same tokens and fees as an ordinary first buy. Both token orderings agree (1e-6) | `InitialBuy`, `test_launchBuy_bothTokenOrderings` |
| Fee accounting on the launch buy | 0.4% protocol, holders refused, share and recipient split exactly, claims fully backed | `test_launchBuyFee_routedLikeAnyBuy_withShareAndRewards` |
| Locks | Only the factory creates. No early exit. Release is permissionless and pays only the creator: nothing at `until−1`, everything at `until`. The vault earns no rewards; released tokens earn from release onward | `InitialBuy`, `test_payoutsAfterLaunchBuy_creatorPaid_vaultNever` |
| LP custody | The locker can only collect fees. Principal and ownership are unchanged by the launch buy and by later trading | `test_launchBuy_leavesLpPrincipalLocked`, `Security.t.sol` |
| Trading continuity | The creator sells unlocked tokens at once. A whale buys more than 80% of supply and sells it all back. Later trades work and the lock is untouched | `test_tradingContinuity_afterLaunchBuy_andAtExtremes` |
| Price range | Cheapest start: buy refused cleanly. Extreme high start: reverts atomically (R-03). Very high but representable start: buy fills under the cap | `test_priceRangeEdges` |
| Fee vault and treasury | Forward only to the immutable Safe. Protocol part is exact | `ProtocolFee*.t.sol`, invariants |
| Holder payouts | `claimedRewards` is written before the transfer. Repeats get 0, a failed transfer rolls back, the vault is never paid | `AutoPayout.t.sol`, E2E `zz-keeper`, stress |
| Exclusions | Pool manager, position manager, factory, vault, locker, hook, dead address, and now the token itself | `Security`, `test_tokensSentToTokenContract_earnNothing` |

## Test evidence (this branch)

| Suite | Result |
|---|---|
| `forge fmt --check` | clean |
| `forge test` (pinned block 13,494,537) | 126/126 (22 suites), incl. 8 new in `FinalReview.t.sol` |
| `FORK_LATEST=true forge test` (block 15,340,349) | 126/126 |
| Web unit (`node --test scripts/*.test.mjs`) | 38/38 |
| Type check, lint | clean |
| Playwright on the anvil fork (contracts redeployed with the fix) | 57 passed, 6 skipped (opt-in: pre-launch, stress) |
| Pre-launch suite (`MOPSY_PRELAUNCH=1` build) | 4/4 |
| `npm audit --omit=dev` | 0 vulnerabilities |
| R-02 regression test against the unfixed `LaunchToken` | fails (as expected) |

## Remaining deployment blockers (need the owner)

1. **External audit** of the scope in [audit/README.md](audit/README.md), including this review's fix, with R-01
   (fee parity) and R-08 (SafeERC20) raised for decision.
2. **Addresses:** the treasury Safe, the factory owner Safe and the deployer, entered as `EXPECTED_*` for
   `Deploy.s.sol`.
3. **A dedicated Elysium RPC** for the app and the keeper.
4. **Pinata:** a scoped JWT set server-side in Vercel only, plus Vercel Firewall rate limiting for `/api/upload`.
5. **Keeper:** host, funded gas wallet, alert webhook, and `KEEPER_MAINNET=enabled` only after approval. Consider R-07
   pruning before high holder counts.
6. **Real-wallet QA** ([WALLET-QA-V1.md](WALLET-QA-V1.md)) on the fork, then on mainnet with small amounts.
7. **Approvals** to merge #7 through #16 and this PR, deploy, set the factory address in production, and lift
   `MOPSY_PRELAUNCH`.
