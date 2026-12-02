# Creator launch flow

The single-sided Uniswap v4 launch is unchanged: no bonding curve and no migration. Since this change, creators get
**no free tokens**. The whole supply always goes to the permanently locked pool position. A creator who wants tokens
buys them in the launch transaction, with real HYPE, at the pool's price and fees, and can lock any share of what
they buy.

## What one launch transaction does (`FairLaunchFactory.launch`, payable)

1. Deploy the token and register its fees with the hook.
2. Initialize the pool and mint the **whole supply** as one single-sided position, held forever by
   `PermanentLPLocker`.
3. Burn the LP rounding dust.
4. **If `msg.value > 0`, the creator's launch buy:**
   - wrap the HYPE to WHYPE;
   - swap it exact-in through the pool (the factory is the PoolManager unlock callback), so the hook charges the buy
     tier (0.4% of it to the protocol) and the pool charges its 1% LP fee, as on any buy;
   - revert unless the tokens bought are at least `minTokensOut` (`Slippage`) and at most **10% of supply**
     (`BuyTooLarge`);
   - lock `lockBps` of them in the existing `VestingVault` as a plain lock (`cliff == end == now + lockDuration`,
     1 day to 4 years), with the creator as beneficiary;
   - send the rest to the creator.
5. Record the buy in the launch (`initialBuyQuote`, `initialBuyTokens`, `lockedTokens`, `lockScheduleId`,
   `lockUntil`) and emit `InitialBuy`.

### Where the launch buy's fees go

They are charged exactly as on any buy: 0.4% to MOPSY (no exemption, no burn), the rest by the launch's route. But
at that moment nobody holds tokens, so:
- any holder part is refused and goes to the creator wallet;
- the 1% LP fee accrues to the locked position and is collected to the creator wallet too.

So when the creator wallet is the creator's own, its net cost is about 0.4% plus whatever goes to a recipient
wallet, not the full tier. This recycling is kept on purpose and disclosed in the wizard's launch-buy step and on
the token page ("The creator's launch buy"). The 10% cap bounds the launch buy, not its fees.

| Route (2% tier, 1 HYPE launch buy) | MOPSY | Creator wallet | Recipient wallet |
|---|---|---|---|
| Creator 100% | 0.004 | 0.016 | |
| Holders 100% | 0.004 | 0.016 (refused) | |
| Recipient 100% | 0.004 | | 0.016 |
| Holders 50 + recipient 50 | 0.004 | 0.008 (refused) | 0.008 |

Plus the 1% LP fee (≈ 0.0098) to the creator wallet. Tested: `FeeDestinations.t.sol`,
`test_launchBuy_everyRoute_protocolPaidAndRecycled`.

Any failure reverts everything, including the HYPE. The pool exists only inside this transaction until it lands, so
nobody can trade before the creator's buy. `minTokensOut` guards only against the transaction itself changing.

## Locks

- **Not withdrawable before expiry**, by anyone. The vault has no early exit, owner or setter. At expiry, anyone can
  call `release`, which pays only the creator.
- Locked tokens **earn no holder rewards** while locked, because the vault is excluded. Released tokens earn like any
  holder's from then on.
- There is no lock without a buy, no lock over 100%, and no duration outside 1 day to 4 years (`BadLock`).

## Removed

- Flexible mode and allocations (free tokens to any beneficiary, up to 50% of supply).
- The creator-facing "Supply split" step and the LP-share setting: liquidity is always 100% of supply, locked
  forever.
- `Allocation`, `MAX_ALLOCATIONS`, `MIN_LIQUIDITY_BPS`, `AllocationCreated`, `BadAllocations`.

The `PermanentLPLocker`, hook, fee tiers, protocol fee and vault, holder rewards, revenue sharing, graduation
milestones and the keeper are unchanged.

## The wizard's "Your launch buy" step

- An optional HYPE amount. The step shows the wallet balance and the most the 10% cap allows.
- **Estimate:** tokens, percentage of supply, fees (trading fee including the 0.4% protocol share, and the pool fee),
  HYPE required. It comes from the curve: net HYPE after fees, then `f = net / (net + supply × P0)`.
- **Exact amount:** once a wallet is connected, the panel shows the amount from simulating the launch itself.
- **Slippage guard:** 0.5% (default) or 1% below the exact simulated amount, set when sending.
- **Lock:** a 0–100% slider; duration from presets (30, 90, 180 days, 1 year) or a custom 1–1,460 days. The panel
  states that locked tokens can't be withdrawn early and earn no holder rewards.
- **Token page:** "The creator's launch buy" panel, with the lock and a **Release locked tokens** button that is
  enabled at expiry.

## Tests

- **Foundry (`test/InitialBuy.t.sol`):**
  - pricing identical to an ordinary buy right after launch (tokens and fees);
  - a zero buy;
  - no lock, a partial lock (33.33%) and a full lock;
  - unlock exactly at expiry: nothing at `until − 1`, everything at `until`, only to the creator;
  - locked tokens earn nothing while unlocked ones do;
  - slippage, cap and lock-rule reverts that leave nothing behind (HYPE kept, no launch, no position);
  - callback access;
  - a supply-accounting fuzz (pool + creator + vault + dust = supply; the factory keeps no tokens, WHYPE or HYPE).

  Converted tests: L-01 (the only schedule is the launcher's own lock), the lifecycle with links and a lock, the
  metadata suffix with a buy, and reward exclusions with a lock.
- **Unit:** the estimate inverts `buyCost` exactly; spending the maximum buys exactly 10%.
- **Browser:**
  - a launch with a buy and a 50% lock (exact amount shown, release disabled until expiry, then released);
  - an awkward custom supply where the simulated amount shown equals the amount bought on chain, the estimate is
    within 0.2%, and every token is accounted for;
  - invalid input (over the cap, lock days out of range, letters, zero buy);
  - links plus a buy in one transaction;
  - a full lock with a custom supply;
  - phone widths.
