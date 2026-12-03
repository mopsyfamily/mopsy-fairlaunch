# Static analysis of the audit commit

| | |
|---|---|
| Commit | `89b3ab637a674df60b4f09ceb1cca03b6437ee03` (tag `v1-audit`); `src/`, `lib/`, `script/`, `test/` and `foundry.toml` were checked byte-identical before the run, submodules at the recorded commits |
| Date | 2026-12-02 |
| Slither | 0.11.6 (Trail of Bits, from PyPI `slither-analyzer`), 102 detectors, 61 contracts compiled; filtered to `src/` (`--filter-paths "lib/\|test/\|script/" --exclude-dependencies`) |
| Aderyn | **not run**: Cyfrin retired Aderyn and withdrew every official binary and installer on 2026-11-13 (npm, Homebrew, cyfrinup and the shell installer all refuse). Only historical source remains; building it means installing a Rust toolchain for unmaintained software, which was not done. The external auditor's own tooling should cover this gap. |
| Contract changes | **none**. Two verification tests were run from a temporary file that was deleted afterwards; `test/` is unchanged. |

**Result: 42 findings, 0 true vulnerabilities.** No finding needs a code change before the external audit. Four are
recorded as informational notes for the auditor (marked **Note**).

| # | Slither severity | Detector | Location | Verdict | Why |
|---|---|---|---|---|---|
| 1 | High | unchecked-transfer | `FairLaunchFactory._initialBuy`, `l.token.transfer(msg.sender, …)` (l.290) | False positive | `LaunchToken` is OZ ERC20: it reverts on any failure and otherwise returns `true`. Verified: a transfer above balance reverts, a valid one returns `true` (temporary test). |
| 2 | High | unchecked-transfer | `FairLaunchFactory.unlockCallback`, WHYPE `transfer(poolManager, owed)` (l.321) | False positive (verified) | `settle()` credits only the PoolManager's measured balance change. A WHYPE transfer returning `false` without moving funds leaves the debt open, and the PoolManager reverts the whole launch with `CurrencyNotSettled`. Verified by a test that mocks the transfer to return `false`: the launch reverts with exactly that error, the creator keeps the HYPE, and no launch exists. Same conclusion as FINAL-SECURITY-REVIEW R-08. |
| 3 | High | unchecked-transfer | `FairLaunchFactory.launch`, dust `transfer(DEAD, …)` (l.262) | False positive | As #1. |
| 4 | High | unchecked-transfer | `_initialBuy`, `transfer(vault, locked)` (l.286) | False positive | As #1. A failed transfer would also make `vault.create` fail its own balance pull. |
| 5 | Medium | divide-before-multiply | `_seedLiquidity`: `MAX_TICK / TICK_SPACING * TICK_SPACING` | False positive | Intended: rounds the maximum tick down to a usable multiple of the tick spacing. |
| 6 | Medium | divide-before-multiply | `LaunchToken.notifyReward`: `leftover = remaining × rewardRateMag`, then `/ REWARD_DURATION` | Note | The standard StakingRewards pattern. The rate rounds down, so dust (< 1 wei per stream, in magnified units) stays in the contract and holders can never be owed more than was paid in. Covered by `StreamInvariants.invariant_neverOwedMoreThanPaid` and `invariant_solvent`. |
| 7–10 | Medium | incorrect-equality | `amount == 0` early returns in `ProtocolFeeVault.forwardToken`, `LaunchToken.claimRewards`, `VestingVault.release`; `a == 0 \|\| a < minAmount` in `payout` | False positive | Ordinary "nothing to do" guards on computed amounts, not balance checks an attacker could game by donating. |
| 11 | Medium | reentrancy-no-eth | `LaunchToken.payout`: `claimedRewards[h] -= a` after the transfer call | False positive | Checks-effects-interactions: every holder's claim is recorded before any external call, and only a *failed* transfer rolls its own claim back. Re-entering `claimRewards` or `payout` for any listed holder reads 0. The calls go to the MOPSY hook (fixed) and WHYPE (no recipient callbacks, pinned implementation). Covered by `AutoPayout.t.sol` (repeats, failed transfers) and the 10,000-holder E2E stress. **Note** for the auditor: this relies on WHYPE having no transfer callbacks; see the upgrade-authority risk. |
| 12 | Medium | reentrancy-no-eth | `FairLaunchFactory.launch` writes after external calls | False positive | `launch` is `nonReentrant`. The callees are the MOPSY hook, the pinned PoolManager, PositionManager and Permit2, and the new `LaunchToken`; none can call back into the factory except the PoolManager's `unlockCallback`, which only the factory's own `unlock` triggers. |
| 13–14 | Medium | uninitialized-local | `_initialBuy`: `until`, `sid` | Note | Intentionally 0 when nothing is locked. As a result, `lockScheduleId` is 0 without a lock, the same as the first real schedule. Already documented (FINAL-SECURITY-REVIEW R-04): integrators must check `lockedTokens > 0`. |
| 15–16 | Medium | unused-return | `poolManager.unlock(...)` in `distribute` and `sweepProtocol` | False positive | The hook's `unlockCallback` returns empty bytes; nothing to read. |
| 17 | Medium | unused-return | `PermanentLPLocker.collectFees`: second return of `getPoolAndPositionInfo` | False positive | Only the pool key is needed. Unchanged since `main`. |
| 18 | Medium | unused-return | `poolManager.initialize` returns the tick | False positive | The tick is already known (`startTick`). |
| 19 | Medium | unused-return | `LaunchToken.approve(permit2, …)` | False positive | OZ ERC20 `approve` always returns `true` or reverts. |
| 20 | Medium | unused-return | `poolManager.settle()` returns the amount paid | False positive | The PoolManager enforces a zero delta when the unlock ends; see #2. |
| 21 | Low | calls-loop | `payout`: transfer per holder | By design | Batch push payouts; each failure is isolated. The keeper caps batch gas (`maxTxGas`) and halves batches that would exceed it. |
| 22 | Low | missing-zero-check | `LaunchToken` constructor `hook_` | False positive | Tokens are only deployed by the factory, which always passes its immutable, non-zero hook. |
| 23 | Low | reentrancy-benign | `FairLaunchFactory.launch` | False positive | `nonReentrant`; as #12. |
| 24 | Low | reentrancy-benign | `FairLaunchHook._take` writes after `poolManager.mint` | False positive | ERC-6909 `mint` in the PoolManager makes no callback; the PoolManager is the trusted caller of `_take`. |
| 25–32 | Low | reentrancy-events | events after calls in `distribute`, `_take`, `sweepProtocol`, `payout`, `release`, `collectFees`, `forwardToken`, `claimRewards` | Accepted (informational) | Only event ordering. Every listed function has fixed destinations and its state is updated before the calls. |
| 33–39 | Low | timestamp | `_currentMag`, `notifyReward`, `claimRewards`, `payout`, `VestingVault.vested/release/_get` | Accepted | Streaming over 1 h and lock expiry are time-based by design; trust in sequencer timestamps is documented (REWARDS.md, "Why one hour"). Several flagged comparisons (`amount == 0`, `id >= length`, balance checks) don't involve time at all. |
| 40 | Info | cyclomatic-complexity | `FairLaunchFactory.launch` (16) | Note | Mostly input validation; each branch is covered by `InitialBuy`, `FeeDestinations`, `RevenueShare` and `LaunchE2E` tests. Not refactored: the code is frozen. |
| 41 | Info | low-level-calls | `payout` uses `call` for the transfer | By design | So that one failing holder doesn't revert the batch. The return is checked: success and either `true`, or empty return data from a contract. |
| 42 | Info | missing-inheritance | `FairLaunchHook` doesn't inherit `IRewardSource` | Cosmetic | It implements `distributeToken(address)` with the matching signature. A possible clean-up after the audit; not worth changing frozen code. |

## Recommended follow-ups (none blocking the audit)

1. Ask the auditor to run their own static analysis, including an Aderyn-class detector set, since Aderyn could not be
   installed from any supported source.
2. Optional cosmetic changes after the audit (not before, to keep the audited bytecode):
   - `SafeERC20` in the factory, so this detector class reports nothing;
   - `FairLaunchHook is IRewardSource`.

   Neither changes behaviour.

## Reproduce

```
git checkout v1-audit && git submodule update --init --recursive
python -m venv .venv && .venv/Scripts/pip install slither-analyzer==0.11.6
.venv/Scripts/slither . --filter-paths "lib/|test/|script/" --exclude-dependencies
```
