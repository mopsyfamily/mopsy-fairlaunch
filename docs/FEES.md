# Fees

MOPSY V1 is free to launch: `FairLaunchFactory.launch` takes no payment, only network gas. Revenue comes from a
fixed protocol share of every trade, inside the trading fee the creator picks.

## Two separate fees on every trade

| Fee | Charged by | Rate | Paid in | Goes to |
|---|---|---|---|---|
| **Trading fee** | `FairLaunchHook` | the creator's tier per side: 1%, 2%, 3% or 5% of the gross HYPE (`isFeeTier`) | WHYPE | split below |
| **Uniswap pool fee** | the v4 pool (`FairLaunchFactory.LP_FEE`) | 1% of the swap input | HYPE on buys, **launch tokens on sells** | the locked LP position, collected to the launch's fee recipient (`PermanentLPLocker.collectFees`) |

The tier is the MOPSY trading fee only. The pool fee is always shown next to it, and the app shows the trader's
total too. They compound: the trading fee comes off first, then the pool fee off what is left, so a trader pays
`1 − (1 − tier)(1 − 1%)` before price impact (2.98% at the 2% tier).

## How the trading fee is split (`FairLaunchHook._take`)

For one fee-paying swap with tier `bps`:

```
F         = bps of the gross quote          (unchanged: exact-out amounts are grossed up, net × bps / (10,000 − bps))
protocol  = F × 40 / bps                    (= 0.4% of the gross quote, whatever the tier; rounds down)
creator   = F − protocol                    (0.6%, 1.6%, 2.6% or 4.6%)
holders   = creator × rewardBps / 10,000    (streamed by LaunchToken over REWARD_DURATION; refused → fee recipient)
share     = creator × shareBps / 10,000     (optional revenue-share recipient, fixed at launch)
recipient = creator − holders − share       (rewardBps + shareBps ≤ 100%)
```

- `protocol + holders + share + recipient = F` exactly. Rounding dust goes to the fee recipient.
- The protocol part depends only on the trade size: never on `rewardBps`, the fee recipient or anything else a
  creator sets. It is never on top of the tier.
- `rewardBps` and `shareBps` are both shares of the creator side (the fee after MOPSY's 0.4%), side by side; a
  refused holder share goes to the fee recipient, never to the share recipient or the protocol.

## Where the money sits and how it leaves

| Bucket | Holds | Paid out by | To |
|---|---|---|---|
| `pendingFees[pool]` | the creator side of that pool's fees | `distribute(pool)`, anyone | `pendingHolderFees` to the token (pushed to holders by the keeper, or claimed), `pendingShareFees` to the share recipient, the rest to the fee recipient |
| `pendingProtocol` | the protocol part of every pool's fees | `sweepProtocol()`, anyone | the `ProtocolFeeVault`, in WHYPE |
| `ProtocolFeeVault` balance | swept protocol fees | `forward()`, anyone | the treasury Safe, only |

**Public revenue accounting.** Every fee-paying swap emits `FeeTaken(pool, isBuy, fee, protocolFee)`. Every sweep
emits `ProtocolFeesSwept(amount)`. The vault exposes `totalForwarded(WHYPE)` and `totalReceived(WHYPE)` (forwarded
plus held), and each `forward` emits `Forwarded(token, amount, totalForwarded)`. So
`Σ FeeTaken.protocolFee = Σ ProtocolFeesSwept + pendingProtocol`, and `Σ ProtocolFeesSwept = vault.totalReceived`
(plus any stray transfers to the vault). Both identities are tested (`test/ProtocolFee*.t.sol`).

All of it is held as WHYPE ERC-6909 claims in the PoolManager: the hook's claim balance always equals
`Σ pendingFees + pendingProtocol` (tested by fuzzing in `test/ProtocolFee.t.sol`).

Payouts leave **1 wei** behind: `sweepProtocol` pays all but 1 wei, and `distribute` pays holders in full and the
fee and share recipients all but 1 wei each. That wei is backed by a real claim and simply stays. It keeps each storage slot non-zero, so
the next swap after a payout costs the same gas as before it. Otherwise anyone could sweep or distribute just before
other people's swaps and make each cost 17,000 to 68,000 gas more than its wallet estimated (review finding A).
Each pool's two balances share one storage slot for the same reason.

## What nobody can change

- `PROTOCOL_FEE_BPS = 40` and the tier set are constants; `protocolVault` and `whype` are immutables set when the hook
  is deployed, and the vault's `treasury` is immutable too. The hook has no owner and no setters. There is no buyback, burn or governance path.
- The hook accepts WHYPE pools only, so protocol revenue is always WHYPE. The factory owner can still allow other
  quote assets, but the hook refuses to register them: a new market needs a new hook and factory.
- The treasury can never be replaced. Signers are rotated inside the Safe itself. The deployment checks require a canonical Safe with threshold ≥ 2 that does
  not count the deployer as a signer (`DeployChecks._checkSafeTreasury`).

## Worked example: 2% tier, holder share 0%

Tested as `test_workedExample_2pctTier` (10B supply, ~10,000 HYPE FDV).

**Buy, paying 100 HYPE**

| | HYPE | To |
|---|---|---|
| Trading fee, 2% of 100 | 2.00 | |
| of which protocol | 0.40 | treasury |
| of which creator side | 1.60 | fee recipient |
| Pool fee, 1% of the 98 left | 0.98 | locked LP → fee recipient |
| Buys tokens on the curve | 97.02 | pool |

**Sell, tokens worth 100 HYPE at the current price**

| | HYPE value | To |
|---|---|---|
| Pool fee, 1% of the tokens | 1.00, in tokens | locked LP → fee recipient |
| Pool pays out | 99.00 | |
| Trading fee, 2% of 99 | 1.98 | |
| of which protocol | 0.396 | treasury |
| of which creator side | 1.584 | fee recipient |
| Seller receives | 97.02 | |

Each side costs the trader 2.98%. With a 50% holder share, each creator side splits evenly between holders and the
fee recipient; the protocol part does not change.

## Edge cases

- **No 0% launches.** Every launch pays at least the 1% tier, so the protocol fee always fits.
- **Tiny trades** round the protocol part down to 0 below about `bps / 40` wei of fee. Splitting trades to avoid it
  costs far more gas than it saves.
- **Multi-hop routes** through two MOPSY pools pay each pool's trading fee, so two protocol fees.
- **Refused holder share** (almost nothing held outside the pool) goes to the fee recipient, never the treasury.
- **Uniswap's own protocol fee** (PoolManager owner, up to 0.1%, off today) would add to the trader's cost.

## Gas

Measured with `test_gas_swapOverheadVersusPlainPool` (Universal Router 2.2.0, fork), against PR #7 without the
protocol fee: about **+6,300 gas per swap without holder rewards and +1,400 with them** (the pool's two balances
now share a slot, which pays back most of the cost when rewards are on), plus about +23,000 on the very first fee-paying swap ever (zero to non-zero). A swap
costs the same before and after a sweep or a distribute (`test_gas_payoutsDoNotMakeTheNextSwapDearer`).
`sweepProtocol` is paid by whoever calls it.
