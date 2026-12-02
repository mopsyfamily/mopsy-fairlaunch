# Holder rewards: exact behavior and risks

This describes what `LaunchToken` and `FairLaunchHook` do, line for line. The token page and the Create wizard show a short version of it ("How holder rewards work").

## Where rewards come from

- A launch sets `rewardBps` (0–100%) once, at launch. `0` turns rewards off for good.
- Rewards are a share of the hook's **trading fee** only, paid in the quote asset, and only of the creator side: the fee after MOPSY's fixed 0.4% protocol part ([FEES.md](FEES.md)). The pool's 1% LP fee never goes to holders; it goes to the fee recipient through the locker.
- Every fee is `bps` of the trader's gross quote amount, in all four swap modes. Fees under one wei round down to zero, so trades of a few wei pay nothing.

## How a trade pays holders: streamed over one hour

Inside each fee-paying swap the hook calls `LaunchToken.notifyReward(feeShare)`. The token adds the share to a **stream**: whatever is still unpaid plus `feeShare` is paid out evenly over the next `REWARD_DURATION` (1 hour), at a constant rate per second. This is the StakingRewards pattern. Every balance change first settles the stream up to that second, at the balances from before the change. Each holder's claimable amount is `balance × index` minus their corrections and past claims. Consequences:

- **Earned by holding over time.** A holder earns `rate × seconds held × balance / eligibleSupply`. Joining halfway through a stream earns from the second half only.
- **Borrowed balances earn nothing.** Tokens borrowed and returned within one transaction, or within the same second, are held for zero time. That covers a flash loan from the PoolManager, another DEX pool or a lending market. To take a share, an attacker must hold for real and pay to borrow for that long; they then earn only their time-weighted share, like anyone else.
- **Buyers share like everyone else.** A buyer who keeps their tokens earns from later streams, including the rest of the one their own fee extended, in proportion to their balance and time. That is the same rule as for every holder, not a rebate.
- **No pot to snipe.** Nothing is paid out in a lump, so buying just before a `distribute` earns nothing extra.
- **Rewards don't follow tokens.** Moving or selling tokens stops further earning. What was already earned stays with the address that earned it.
- **Rounding.** Each settlement rounds down by less than one wei per holder. The dust stays in the token contract.

Before Phase 8 the share was credited instantly to balances at the moment of the trade. An independent review showed that someone could borrow the token from another pool or a lending market for one transaction, count as a large holder, and win back about 90% of the holder share of their own fee. On a fork test the borrower then took 0.2152 of 0.2403 WHYPE. Streaming makes that borrower's gain zero (`test/StreamedRewards.t.sol`).

## Why one hour, and what risk remains

`REWARD_DURATION` is a constant: it can't be changed after deployment. One hour was chosen against these requirements.

**What the duration has to do.** Make taking a share cost something real. Under streaming, the only way to earn is to hold. Someone who borrows B tokens for d seconds earns exactly `R × d/D × B/(h+B)` of a stream of R, where h is everyone else's eligible balance. That is the share an honest holder of B would earn for the same time; `testFuzz_borrowAndHoldEarnsOnlyItsTimeWeightedShare` checks this exactly. So the "attack" is just holding, and its cost is whatever borrowing B for d seconds costs: interest, collateral, and price risk on a volatile launch token.

| D | Effect on holders | Borrow-and-hold for the full stream | Fit |
|---|---|---|---|
| 1 minute | rewards almost immediate | very cheap: a minute of interest and price risk | barely better than instant crediting |
| **1 hour** | rewards visible within minutes, complete within the hour | an hour of interest and price risk on a token that can move tens of percent in that time | **chosen** |
| 1 day | slow; someone who holds for a few hours misses most of it | very expensive | discourages the short-term holding that generates the fees |
| 1 week | rewards feel like vesting | prohibitive | wrong product: these are trading-fee rebates, not staking |

**Arithmetic for one hour.** Take a stream of R = 1 WHYPE and an honest eligible float h. To take half of it (B = h, held the whole hour), the borrower needs h tokens for an hour. At a 50% APR borrow rate, an hour costs about 0.0057% of B's value. If B is worth more than about 8,800 WHYPE, the interest alone exceeds the 0.5 WHYPE gained. Far smaller sizes already lose money to the hour's price risk on a launch token. A borrower who also pays the trading fee has to clear `fee × (1 − rewardBps)` before any rebate. Borrowing for less than the hour earns proportionally less, at the same rate per unit of time. So no length of borrow is "free".

**Remaining risks**
- **Sequencer timestamps.** Streaming speed is wall-clock time as the chain reports it. A sequencer that jumps the timestamp forward by J seconds between two blocks streams `min(J, D)/D` of every running stream in that gap. Anyone holding across that block, borrowed or not, takes their pro-rata part. With a full-hour jump, a borrower holding 50% of a float of 51% takes 98% of a stream (`test_residual_sequencerTimestampJump`, 9,803 bps). On Elysium the sequencer is operated by Conduit, and rollup rules bound how far timestamps may drift from the parent chain. This is a sequencer-trust assumption, like transaction ordering. A longer D does not fix it, because a large enough jump covers any D. Monitoring for timestamp jumps is the practical control.
- **Holding is still rewarded per unit of time.** Large holders, including borrowed positions held for the full hour at real cost, earn their time-weighted share. That is the intended design, not an exploit.
- **Unclaimable holders.** Contracts that hold but never claim (other pools, bridges) still earn and leave their share in the token. This is unchanged.
- **Gas varies a little with elapsed time.** Settling the stream inside a transfer costs about 12,300 gas more once at least one second has passed since the last settlement than in the same second (`test_transferGasBarelyDependsOnElapsedTime`). The stream state starts non-zero so that a swap never pays a zero-to-non-zero storage write; without that, the difference was 69,000 gas and buys ran out of gas. The MOPSY app sends every transaction with its own estimate plus 25% + 25,000 gas. Other frontends or bots that send a raw estimate with no margin could still run out of gas on a swap. Most wallets add a margin.

## Who is eligible

- **Never eligible, fixed at deployment:** PoolManager (all pool reserves), PositionManager, factory, vesting vault, LP locker, hook, and `0x…dEaD`. `eligibleSupply = totalSupply − tokens held by those addresses`.
- **Everyone else is eligible**, including contracts. Some will never call `claimRewards()`:
  - other DEX pools that list the token,
  - bridges, routers, and exchange wallets,
  - the token contract itself, if tokens are sent to it.

  Their share stays in the token contract forever. It is **not** redistributed, so in practice holders who can claim receive less than `rewardBps` of fees whenever such contracts hold the token.
- Vested allocations start earning when they are released from the vault to the beneficiary.

## When the holder share goes to the fee recipient instead

| Case | Why |
|---|---|
| `rewardBps = 0` | Rewards are off for this launch. |
| Eligible supply is below `totalSupply / 1,000,000` (0.0001%) **at the time of the trade** | Right after launch almost everything sits in the pool. Streaming to a handful of tokens would hand them the whole share and push the reward index toward its overflow bound. |

Every route credits holders, including multi-hop routes, batched swaps and aggregators that settle input first. The open-delta rule from the Phase 3 fix (M-01) is gone: streaming makes a PoolManager borrow worthless, and so does any other borrow.

**Pauses.** If eligible supply drops below that threshold while a stream is running (everyone sold), the stream pauses. When someone holds again, the unstreamed remainder restarts from that moment over the time the stream still had left, so nothing is lost and nothing is paid for the paused time. A newcomer who buys after a pause earns only for the time they hold, like anyone else (audit finding F-01: before the fix, a pause that outlasted the stream let the next buyer claim the whole remainder at once; regression tests in `test/StreamAttacks.t.sol`, `test/StreamedRewards.t.sol` and the `invariant_zeroHoldEarnsNothing` invariant).

## Claiming

- `claimRewards()` pays the caller's whole claimable amount. If the token contract holds too little of the quote asset, it first calls `hook.distributeToken()`. That moves every fee waiting for this pool: the holder part to the token contract and the rest to the fee recipient.
- `distribute` can be triggered by anyone. It only moves amounts that are already allocated; who gets what was fixed at trade time.
- A claim reverts when that `distribute` reverts. That happens if the quote asset refuses the transfer to the fee recipient or the token contract, or if the claim is made from inside a PoolManager unlock.
- Because the recipient payment and the holder payment happen in one call, a quote asset that started blocking the (immutable) fee recipient, or charging a transfer fee, would stop holder payouts for that pool for good. The review flagged this as suspected, not demonstrated; it is on the external-audit list.
- `claimable()` grows every second while a stream runs. Claiming pays what has streamed so far; the rest keeps streaming.

## Upgradeable quote assets

V1 launches pair with HYPE only, so WHYPE is the one quote asset a V1 factory enables. It is an upgradeable contract, and so are the Kinetiq tokens that may be enabled later; all are controlled by one external authority. Verified on chain, block 13,774,530:

| Asset | Proxy | Upgrade path | Controlled by |
|---|---|---|---|
| WHYPE `0xbA87…5E81` | EIP-1967 transparent proxy | ProxyAdmin `0xdeae…a30a` | `0xce4C…42b9` |
| kHYPE, vkHYPE, kmHYPE (not enabled in V1) | Beacon proxies | Beacon `0x659f…625E` | `0xce4C…42b9` |

`0xce4C…42b9` is itself an upgradeable contract whose governance type is not identified.

An upgrade could add transfer fees, blocklists or pausing, or change balances. MOPSY can't prevent or reverse that. The effects would be:

- **Distribute and claims:** they revert if transfers to the fee recipient or the token contract are blocked.
- **Swaps:** they fail if the PoolManager can no longer move the asset.
- **Rewards:** they are recorded as nominal amounts of the asset. Their value is the issuer's risk.

The deployment scripts pin each implementation:

- `script/DeployChecks.sol` stops a deployment if WHYPE's implementation changed since review, and a fresh deployment if any other known quote asset is enabled.
- `script/Verify.s.sol` reports a change on an existing deployment.

The factory owner can disable a quote asset for **future** launches only. Existing pools always keep their quote asset.
