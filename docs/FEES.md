# Fees

MOPSY V1 is free to launch: `FairLaunchFactory.launch` takes no payment, only network gas. Revenue comes from a
fixed protocol share of every trade, inside the trading fee the creator picks.

## Two separate fees on every trade

| Fee | Charged by | Rate | Paid in | Goes to |
|---|---|---|---|---|
| **Trading fee** | `FairLaunchHook` | the creator's tier per side: 1%, 2%, 3% or 5% of the gross HYPE (`isFeeTier`) | WHYPE | split below |
| **Uniswap pool fee** | the v4 pool (`FairLaunchFactory.LP_FEE`) | 1% of the swap input | HYPE on buys, **launch tokens on sells** | the locked LP position. **Protocol revenue** (v2): only the locker's collector (Admin Wallet) can collect it, always to the locker's fee recipient (Recipient Wallet), with `ProtocolLPLocker.collectFees`. Never paid to creators. |

The tier is the MOPSY trading fee only. The pool fee is always shown next to it, and the app shows the trader's
total too. They compound: the trading fee comes off first, then the pool fee off what is left, so a trader pays
`1 − (1 − tier)(1 − 1%)` before price impact (2.98% at the 2% tier).

## How the trading fee is split (`FairLaunchHook._take`)

For one fee-paying swap with tier `bps`:

```
F         = bps of the gross quote          (unchanged: exact-out amounts are grossed up, net × bps / (10,000 − bps))
protocol  = F × 40 / bps                    (= 0.4% of the gross quote, whatever the tier; rounds down)
creator   = F − protocol                    (the creator side: 0.6%, 1.6%, 2.6% or 4.6%)
holders   = creator × rewardBps / 10,000    (streamed by LaunchToken over REWARD_DURATION; refused → creator wallet)
share     = creator × shareBps / 10,000     (recipient wallet)
            or creator − holders            (when holders + recipient make 100%: the recipient takes the remainder)
wallet    = creator − holders − share       (creator wallet, feeRecipient)
```

### The creator side's destinations

Three possible destinations, fixed per launch and never changeable: the **creator wallet** (`feeRecipient`),
**holder rewards** (`rewardBps`) and one **recipient wallet** (`shareRecipient`, `shareBps`). A launch uses either
one at 100%, or two with any split from 0 to 100%. Never three, and nothing is left unallocated:

| Route | rewardBps | shareBps | Creator wallet gets |
|---|---|---|---|
| Creator wallet 100% | 0 | 0 | everything |
| Holder rewards 100% | 10,000 | 0 | nothing, except refused holder parts |
| Recipient wallet 100% | 0 | 10,000 | nothing, except refused holder parts |
| Creator + holders | 1–9,999 | 0 | the rest, plus rounding |
| Creator + recipient | 0 | 1–9,999 | the rest, plus rounding |
| Holders + recipient | x | 10,000 − x | nothing, except refused holder parts (the recipient takes rounding) |

`FairLaunchFactory.launch` refuses anything else with `BadShares`: both non-zero without summing to 100%, or a sum
over 100%. It also refuses a recipient wallet equal to the creator wallet (`BadRecipient`). The hook checks the same
on `register`. The creator wallet is always required, even when it is not a fee destination: it receives any holder
part the token refuses. (In v1 it also received the pool's 1% LP fee; in v2 that fee belongs to the protocol.)

The recipient can be a wallet (`shareKind` 0) or a GitHub (1) or X (2) account named by its numeric user id
(`shareSocialId`). An account's share is paid to the `SocialFeeVault`, credited to the account, and claimed by its
owner after signing in with the provider ([V2.md](V2.md)). Social recipients require a WHYPE-quoted launch.

- `protocol + holders + share + wallet = F` exactly. Rounding is floor per part. The remainder goes to the creator
  wallet, or to the recipient wallet when holders + recipient is the route, so no destination outside the route
  receives rounding.
- The protocol part depends only on the trade size: never on the route or anything else a creator sets. It is never
  on top of the tier. There is no creator exemption and no protocol-fee burn.
- **Refused holder parts.** The token refuses a holder credit when almost nothing is held outside the pool (eligible
  supply under 1e6 wei). That part goes to the creator wallet, never the recipient wallet or the protocol. The
  creator's launch buy is always such a trade: see [CREATOR-BUY.md](CREATOR-BUY.md#where-the-launch-buys-fees-go).

## Where the money sits and how it leaves

| Bucket | Holds | Paid out by | To |
|---|---|---|---|
| `pendingFees[pool]` | the creator side of that pool's fees | `distribute(pool)`, anyone | `pendingHolderFees` to the token (pushed to holders by the keeper, or claimed), `pendingShareFees` to the recipient wallet, the rest to the creator wallet |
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
creator and recipient wallets all but 1 wei each. That wei is backed by a real claim and simply stays. It keeps each storage slot non-zero, so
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
| of which creator side | 1.60 | creator wallet |
| Pool fee, 1% of the 98 left | 0.98 | locked LP → creator wallet |
| Buys tokens on the curve | 97.02 | pool |

**Sell, tokens worth 100 HYPE at the current price**

| | HYPE value | To |
|---|---|---|
| Pool fee, 1% of the tokens | 1.00, in tokens | locked LP → creator wallet |
| Pool pays out | 99.00 | |
| Trading fee, 2% of 99 | 1.98 | |
| of which protocol | 0.396 | treasury |
| of which creator side | 1.584 | creator wallet |
| Seller receives | 97.02 | |

Each side costs the trader 2.98%. Effective rates at the 2% tier, of the gross trade, for some routes (the protocol
part never changes):

| Route | MOPSY | Creator wallet | Holder rewards | Recipient wallet |
|---|---|---|---|---|
| Creator 100% | 0.4% | 1.6% | | |
| Creator + holders 50/50 | 0.4% | 0.8% | 0.8% | |
| Holders 70 + recipient 30 | 0.4% | | 1.12% | 0.48% |
| Recipient 100% | 0.4% | | | 1.6% |

The wizard shows this table for the chosen tier and route before launch. The token page shows the route in the
record.

## Edge cases

- **No 0% launches.** Every launch pays at least the 1% tier, so the protocol fee always fits.
- **Tiny trades** round the protocol part down to 0 below about `bps / 40` wei of fee. Splitting trades to avoid it
  costs far more gas than it saves.
- **Multi-hop routes** through two MOPSY pools pay each pool's trading fee, so two protocol fees.
- **Refused holder share** (almost nothing held outside the pool) goes to the creator wallet, never the treasury.
- **Split boundaries.** 0% or 100% in a two-way split is the same as one destination: the wizard sends the
  one-destination parameters, and the contracts accept either.
- **Uniswap's own protocol fee** (PoolManager owner, up to 0.1%, off today) would add to the trader's cost.

## Gas

Measured with `test_gas_swapOverheadVersusPlainPool` (Universal Router 2.2.0, fork), against PR #7 without the
protocol fee: about **+6,300 gas per swap without holder rewards and +1,400 with them** (the pool's two balances
now share a slot, which pays back most of the cost when rewards are on), plus about +23,000 on the very first fee-paying swap ever (zero to non-zero). A swap
costs the same before and after a sweep or a distribute (`test_gas_payoutsDoNotMakeTheNextSwapDearer`).
`sweepProtocol` is paid by whoever calls it.
