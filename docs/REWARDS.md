# Holder rewards: exact behavior and risks

This describes what `LaunchToken` and `FairLaunchHook` do, line for line. The token page and the Create wizard show a short version of it ("How holder rewards work").

## Where rewards come from

- A launch sets `rewardBps` (0–100%) once, at launch. `0` turns rewards off for good.
- Rewards are a share of the hook's **trading fee** only, paid in the quote asset. The pool's 1% LP fee never goes to holders; it goes to the fee recipient through the locker.
- Every fee is `bps` of the trader's gross quote amount, in all four swap modes. Fees under one wei round down to zero, so trades of a few wei pay nothing.

## When a trade credits holders

Inside each fee-paying swap the hook calls `LaunchToken.notifyReward(feeShare)`. The token then adds `feeShare × 2¹²⁸ / eligibleSupply` to its reward index. Each holder's claimable amount is `balance × index` minus their corrections and past claims. Consequences:

- **Snapshot at the trade.** The share is split pro rata over balances at that instant, before the trader's own tokens move. A buyer never earns from their own buy. A seller gets back at most their pro-rata share of the holder part of their own sell fee.
- **No pot to snipe.** Nothing accumulates for a later payout, so buying just before a "distribution" earns nothing extra.
- **Rewards don't follow tokens.** Moving or selling tokens later leaves already-credited rewards with the address that earned them.
- **Rounding.** Each credit rounds down by less than one wei per holder. The dust stays in the token contract.

## Who is eligible

- **Never eligible, fixed at deployment:** PoolManager (all pool reserves), PositionManager, factory, vesting vault, LP locker, hook, and `0x…dEaD`. `eligibleSupply = totalSupply − tokens held by those addresses`.
- **Everyone else is eligible**, including contracts. Some will never call `claimRewards()`:
  - other DEX pools that list the token,
  - bridges, routers, and exchange wallets,
  - the token contract itself, if tokens are sent to it.

  Their share stays in the token contract forever. It is **not** redistributed, so in practice holders who can claim receive less than `rewardBps` of fees whenever such contracts hold the token.
- Vested allocations start earning when they are released from the vault to the beneficiary.

## When the holder share is skipped

The holder share then goes to the launch's **fee recipient** instead. Nothing is lost, and skipped amounts are never credited later. This happens in three cases.

| Case | Why |
|---|---|
| `rewardBps = 0` | Rewards are off for this launch. |
| Eligible supply is below `totalSupply / 1,000,000` (0.0001%) | Right after launch almost everything sits in the pool. Crediting a handful of tokens would hand them the whole share and push the reward index toward its overflow bound. |
| The PoolManager has an open delta when the fee is taken | Prevents the flash-borrow capture found in audit (M-01). Inside one unlock a trader could borrow the pool's own reward-excluded reserves, swap, and collect most of the holder share of their own fee. A borrow always leaves an open delta. Legitimate routes can be affected too: multi-hop routes where this pool is not the first hop, batched swaps, and aggregators that settle input before swapping. A direct single swap through Uniswap's Universal Router, which is what the MOPSY app sends, always credits holders. |

## Known limitation: tokens borrowed outside the PoolManager

Found in the Phase 8 independent review (`test/KnownLimitations.t.sol`, `test_known_externalFlashLoanRecapturesHolderShare`).

Holders are credited pro rata to balances **at the moment of the swap**. The open-delta rule above only catches tokens borrowed from the PoolManager itself. A trader who borrows the token anywhere else in the same transaction, then sells and repays, counts as a large holder while the fee is credited. Examples are a flash loan from another DEX pool or a lending market. They keep that credit.

- **Measured on the fork:** sell fee 5%, `rewardBps` 10,000, the trader's real share of eligible supply 1.5%. The holder share of their fee was 0.2403 WHYPE. They won back 0.2152 (89.5%), other holders got 0.0251, and the lender got nothing.
- **Effect:** with enough borrowable supply, the trader's effective fee approaches `fee × (1 − rewardBps/10,000)`, and real holders receive almost nothing from that trade.
- **When it applies:** as soon as the token can be borrowed somewhere outside the PoolManager, such as another DEX pool or a lending market listing. That can happen on its own after launch.
- **Options (a decision before mainnet):**
  - change the contracts to credit balances from before the current block (per-block checkpoints, as in ERC20Votes), or to defer each swap's holder share to the next swap in a later block; or
  - accept it, keep it disclosed (the token page and create wizard now say so), and consider capping `rewardBps` so the fee can't be mostly rebated.

## Claiming

- `claimRewards()` pays the caller's whole claimable amount. If the token contract holds too little of the quote asset, it first calls `hook.distributeToken()`. That moves every fee waiting for this pool: the holder part to the token contract and the rest to the fee recipient.
- `distribute` can be triggered by anyone. It only moves amounts that are already allocated; who gets what was fixed at trade time.
- A claim reverts when that `distribute` reverts. That happens if the quote asset refuses the transfer to the fee recipient or the token contract, or if the claim is made from inside a PoolManager unlock.
- Because the recipient payment and the holder payment happen in one call, a quote asset that started blocking the (immutable) fee recipient, or charging a transfer fee, would stop holder payouts for that pool for good. The review flagged this as suspected, not demonstrated; it is on the external-audit list.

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
