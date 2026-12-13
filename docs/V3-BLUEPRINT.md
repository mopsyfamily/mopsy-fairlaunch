# MOPSY V3: TOKEN/MOPSY launches (blueprint)

Status: decisions made, contracts implemented and tested on a fork (section 9). Nothing is deployed and no mainnet
transaction is planned by this document: mainnet waits for a final review and the owner's explicit approval. V2 (factory
`0xfB8D…07FF`, hook `0x957c…a0Cc`), the official MOPSY token `0xaFe6…AC0F`, its pool and production stay unchanged.

Goal: a second, separate factory and hook where launches pair with **MOPSY** instead of WHYPE, in Direct and Bonding
mode, with permanent LP locks. Every fee is taken and paid in MOPSY, never converted.

## 1. What was inspected (2026-12-13)

| Part | Finding | Consequence for V3 |
|---|---|---|
| `FairLaunchHook` | Generic Uniswap v4 fee logic. WHYPE appears only as one immutable address, and `register` rejects any other quote (`quote != whype`). | The V2 hook cannot serve MOPSY pools. V3 needs its own hook, but almost no new logic: the same code with the quote as an immutable parameter. |
| `FairLaunchFactory` | `setQuoteAsset` exists, but allowing MOPSY there would only make every launch revert in the hook. Creator buys are `msg.value` (native HYPE, wrapped). The bonding reference is in WHYPE. Deploys its own LP locker, vesting vault and bonding curve. | A V3 factory: ERC-20 creator buys in MOPSY, bonding reference in MOPSY units, its own locker, vault and curve. |
| `BondingCurve` | Native HYPE in and out (`IWHYPE.deposit/withdraw`, `unwrap`). Reserves are internal accounting, not balances. Graduation opens the pool at the curve's last price; only the factory can initialize a hooked pool (`beforeInitialize`). | Remove the native paths. The pricing and graduation logic stays as is. |
| `LaunchToken` | Holder rewards are paid in an immutable `rewardToken`. | Unchanged: V3 tokens use `rewardToken = MOPSY`. |
| MOPSY itself | A V2 `LaunchToken` with `rewardToken = 0`. Its transfers make no external call (`_update` skips accrual), with no tax and no hooks. 18 decimals. | Safe as a plain ERC-20 quote, with no reentrancy surface from the quote token. |
| `SocialFeeVault` | WHYPE-only. `WINDOW_FLOOR = 10 ether` is sized in WHYPE. | A V3 instance with MOPSY, and the floor as a constructor parameter (10 MOPSY is about $0.0001). |
| `ProtocolFeeVault` | `forwardToken(any)` is permissionless. | Reuse the V2 vault: it already forwards MOPSY to the treasury. |
| `TokenLocker` (live) | Token-agnostic. `claimRewards` forwards the token's own `rewardToken`. | Works with V3 tokens and MOPSY rewards with no change. |
| `ProtocolLPLocker`, `VestingVault` | No quote assumptions. | Same code, new instances created by the V3 factory. |
| Website, keeper | One `NEXT_PUBLIC_FACTORY`, one record, prices and USD presets from HYPE/USD. | Multi-factory reads, MOPSY pricing, V3 keeper jobs. |

**MOPSY/WHYPE pool today** (StateView, pool `0x6ace…4e7e`): about **38.2 WHYPE (≈ $2,300) and 570M MOPSY** in range.
MOPSY's FDV is about **$9,500**, and **≈ 4.3 HYPE moves its price by 10%**. This single pool is where all HYPE enters
and leaves V3.

## 2. Decisions (owner, 2026-12-13)

1. **Bonding opens at a fixed 10M MOPSY** market cap for the 1B supply (`BONDING_START_MCAP`, a constant). V2's
   graduation ratio (50/3) and supply split (about 80.3% sold on the curve, 19.7% into the locked pool) are kept, so
   every bonding launch graduates at about **166.7M MOPSY** after raising about **32.8M MOPSY**, all of it locked in
   the launch's pool. No owner setter, no reference to renew.
2. **Direct and Bonding** are both supported from the start.
3. **Protocol revenue** accrues to the existing **Treasury Safe** `0xe6F1…d843`, **in MOPSY**, and is managed by
   hand: no automatic conversion, buyback or burn anywhere in the contracts. The 0.4% protocol share goes through the
   shared ProtocolFeeVault (`0x2c35…0E7b`, whose only destination is that Safe); the 1% LP fees of V3 pools go to
   the Safe directly (the V3 LP locker's fee recipient).
4. **Launch presets are in MOPSY**: Direct opens at 10M, 30M or 100M MOPSY of market cap, or a custom value. The
   contracts never read a USD price, and the website shows USD only as information, never as a value the creator
   signs.
5. **Social fee claims**: at most 20% of what an account is owed per rolling 24 hours, or **5M MOPSY** if larger
   (`windowFloor`), never more than is owed. The guardian (Treasury Safe) can veto attester rotations and pause
   claims, as in V2.

Why MOPSY units: V2's $3,000 start and ~$50,000 graduation would be 317M and 5.29B MOPSY at today's price, more than
MOPSY's whole supply. Sizes in MOPSY float in USD with MOPSY.

| Bonding start (M0) | Raised at graduation | Graduation market cap | Today in USD (start / raised / graduation) |
|---|---|---|---|
| **10M MOPSY (chosen)** | 32.8M MOPSY | 167M MOPSY | $95 / $310 / $1,577 |

Each graduation locks about 3.3% of MOPSY's supply permanently in that launch's LP, out of free float for good. That
is a real effect and should be presented plainly, not as a promise.

## 3. Lean architecture

```
                 V2 (unchanged)                              V3 (new, separate)
   FairLaunchFactory ── FairLaunchHook(WHYPE)     FairLaunchFactoryV3 ── FairLaunchHook(MOPSY)
        │                    │                           │                     │
   BondingCurve(WHYPE)   TOKEN/WHYPE pools        BondingCurveV3(MOPSY)    TOKEN/MOPSY pools
   ProtocolLPLocker      VestingVault             ProtocolLPLocker (new)   VestingVault (new)
   SocialFeeVault(WHYPE)                          SocialFeeVaultV3(MOPSY)
                └──────── ProtocolFeeVault (shared, forwards any token) ────────┘
                └──────── TokenLocker (shared, token-agnostic) ──────────────────┘
   MOPSY/WHYPE pool (V2 hook) = the only bridge between HYPE and every V3 pool
```

### Contract changes (as implemented: a diff of V2, not a rewrite)

1. **Hook: no new code.** `FairLaunchHook` (V2 source, unchanged) is deployed again with MOPSY as its quote (its
   constructor parameter is still named `whype`; every check against it now means MOPSY). Fee, split, distribution and
   permission logic are byte-for-byte V2's. The address is mined for the same permission bits.
2. **`src/FairLaunchFactoryV3.sol`**:
   - `launch` and `launchBonding` are not payable. The creator buy is `p.buyAmount` MOPSY, pulled with
     `transferFrom` and swapped in the same transaction through the pool (Direct) or the curve (Bonding), with V2's
     10% cap, lock options and slippage check.
   - One immutable quote, read from the hook (`quoteAsset`). The quote-asset list is gone.
   - `BONDING_START_MCAP = 10M MOPSY` constant. `setRefStartMcap`, its bounds, cooldown and staleness are gone, and so
     are the `minStartMcap`/`maxStartMcap` arguments.
   - **No owner.** V2's owner could only curate quotes and set the reference; V3 has neither. The Owner Safe owns only
     the LP locker (collector and fee recipient rotation) and the social vault (attester), as in V2.
3. **`src/BondingCurveV3.sol`**: no `IWHYPE`, no `receive()`, no `msg.value`, no `unwrap` argument. `buy` pulls
   MOPSY, `sell` and refunds pay MOPSY. Curve maths, reserves, fees and graduation are V2's.
4. **`src/SocialFeeVaultV3.sol`**: pays `quote` (MOPSY); the claim window's floor (`windowFloor`, V2 10 WHYPE) is a
   constructor parameter. Attester, rotation delay and guardian are unchanged.
5. **Unchanged code, new instances**: `LaunchToken` (`rewardToken = MOPSY`), `ProtocolLPLocker` (fee recipient =
   Treasury Safe), `VestingVault`.
6. **Shared, no change**: `ProtocolFeeVault`, `TokenLocker`.

V2 sources are not modified, so V2's verified bytecode and its 258 tests are unaffected.

## 4. Pricing and manipulation resistance

- **Direct opening price**: as in V2, the creator signs a start tick (now in MOPSY per token), and the contracts never
  read a price. Presets are **MOPSY market caps** (for example 10M / 30M / 100M MOPSY), so the signed tick never
  depends on a USD price that can be pushed: pumping MOPSY (≈ 4.3 HYPE per 10%) before a launch changes only the USD
  shown beside the preset, not what the creator signs. The USD figure is labelled as an estimate.
- **Bonding start**: the fixed 10M MOPSY constant. No oracle, no owner input, nothing to manipulate at launch time.
- **Graduation**: decided inside the curve by its own reserves (50/3 ratio). Only the factory can initialize a hooked
  pool, at the curve's last price, with internal accounting rather than balances. Donations, front-running the pool
  creation or MOPSY/WHYPE manipulation cannot change the graduation price. Unchanged from V2.

## 5. Security review points

1. **Cross-pool routing (HYPE → MOPSY → TOKEN)**: a Universal Router `V4_SWAP` multi-hop through two return-delta
   hooks: the V2 hook takes its fee in WHYPE on hop 1, and the V3 hook takes its fee in MOPSY on hop 2. Both hooks only
   mint their own claims for their own pool's quote, and the PoolManager nets the deltas per currency. Requirements:
   - Fork tests of exact-in and exact-out multi-hop buys and sells, including the "must fill completely" rule when
     MOPSY is the specified side of hop 2.
   - Quoter parity with execution.
   - Minimum-out protection on the whole route.
2. **Nested hook execution**: hooks never call another pool. `distribute` and `sweepProtocol` use
   `poolManager.unlock`, which reverts while already unlocked, so they cannot run inside a swap or a route. Test this
   explicitly.
3. **Reward accounting**: unchanged `LaunchToken` maths, with MOPSY as the reward token. MOPSY transfers make no
   callback (rewardToken 0), so there is no reentrancy through the quote. Check the excluded set: PoolManager, V3
   locker, vault, curve, factory and hook, plus DEAD. TokenLocker clones stay included, so locked holders still earn.
4. **Fee stacking for HYPE users**: a buy pays the MOPSY buy fee 1% + 1% pool, then the V3 tier + 1% pool, about
   **4%+**. A sell pays about **5%+** (MOPSY sell 2%). The site must show the total before signing.
5. **Liquidity and reflexivity**:
   - Every V3 price in HYPE is TOKEN/MOPSY × MOPSY/HYPE.
   - A MOPSY sell-off reprices all V3 tokens at once, and HYPE volume into V3 is limited by a $2.3k pool.
   - Large MOPSY holders, including the creator's 88.28M (lock ends 16 Dec 2026), can move every V3 pair.
   - Mitigations: MOPSY-unit targets, a website warning when a HYPE route's price impact on MOPSY is high, and a
     staged rollout.
6. **Owner powers** (Owner Safe): the social attester with delay, and the V3 LP fee collector and recipient. The V3
   factory has no owner and no bonding reference. The Safe has no access to launches, reserves, LP or fees.
7. **Protocol revenue in MOPSY**: the 0.4% share and the 1% LP fees arrive at the Treasury Safe as MOPSY and are never
   converted, bought back or burned by the contracts. The Safe manages them by hand; selling would move the MOPSY
   price.
8. **Indexers and aggregators**: GMGN and others may not support non-native quote pairs. Do not assume listing.

## 6. Off-chain changes

- **Website**:
  - Pair selector in Create (HYPE | MOPSY), MOPSY creator buy with approve or Permit2.
  - Explore, Portfolio and token pages read both factories (launch key = factory + id; a token page finds its factory
    from the launch record).
  - Prices shown in the pair's quote plus USD.
  - Trade: pay with MOPSY directly, or with HYPE through the 2-hop route with full fee and impact display.
  - Claim lists V3 social fees.
  - `check:env` checks `NEXT_PUBLIC_FACTORY_V3` against `deployments/99901-v3.json` and the on-chain codehash, like
    the locker.
- **Keeper**: V3 LP fee collection, protocol sweep, holder-reward payouts for V3 tokens. No weekly reference renewal
  (fixed 10M MOPSY start).
- **Indexer**: a second factory source. Same events, a `quote`/`version` column.
- **SDK**: quote-aware types and builders, a route builder for HYPE ↔ MOPSY ↔ TOKEN.
- **Integrations and docs**: V3 manifest entries, ABIs and event topics; docs pages for MOPSY pairs, fee stacking
  and MOPSY-unit targets.

## 7. Phases (no mainnet step without explicit approval)

1. **Decisions**: done (section 2).
2. **Contracts**: done for a first pass (section 9). Next: invariant tests for the V3 curve's reserves and reward
   conservation with MOPSY, a gas report, an internal review of the whole diff by a second reviewer, and an external
   audit if chosen.
3. **Fork rehearsal**: full V3 deployment script, run on an Elysium fork; website E2E on the fork (Direct, Bonding
   through graduation, HYPE routes, rewards, social claims, TokenLocker).
4. **Off-chain**: website, keeper, indexer, SDK, integrations and docs on branches, all against the fork.
5. **Mainnet** (owner broadcasts; approval-gated script and verify-and-record script as for the TokenLocker): deploy,
   explorer verification, read-only smoke tests. Only after a final review and explicit approval.
6. **Rollout**: V3 in Create next to V2; V2 stays the default pair.

## 8. Open questions for the owner

1. External audit before mainnet.

Decided since (owner, 2026-12-13): the social claim window floor is **5M MOPSY** (V2's rolling 24-hour limit of 20%
of what is owed, the guardian's veto and pause unchanged); Direct presets are **10M, 30M and 100M MOPSY plus a
custom value**.

## 9. Implementation status and test results

Fork tests: `test/v3/V3.t.sol`, on Elysium mainnet at block 23,900,000 with the **live** MOPSY token, MOPSY/WHYPE pool,
ProtocolFeeVault, TokenLocker, Universal Router 2.2.0 and Permit2 (V3 contracts exist only in the fork). 17 tests, all
passing; the full suite is 278/278 (V2's 258 unchanged).

| Area | What is proven |
|---|---|
| Wiring | MOPSY is the quote of the hook, factory, curve and social vault; V3 LP fees go to the Treasury Safe; protocol share to the shared vault; 10M start. |
| Quote and value | Any other quote reverts in both modes; native coin is refused by the factory and the curve; a lock needs a buy. |
| Direct | Creator buy in MOPSY, capped, half locked in the vesting vault; 2% fee in MOPSY; creator side, holder rewards (streamed) and social share paid in MOPSY; protocol share hook → vault → Treasury Safe in MOPSY; LP fees (MOPSY and the launch token) to the Treasury Safe; no WHYPE held anywhere in V3. |
| Bonding | Opens at 10M MOPSY; buys and sells settle in MOPSY with V2 fees; graduation at 50/3 × start, **raising 32,792,371 MOPSY** into a pool opened at the curve's last price, position held by the permanent locker, refund in MOPSY, no dust left in the factory. Creator buy with a full lock, allowance fully used. |
| Routing | Universal Router multi-hop WHYPE → MOPSY → TOKEN exact-in equals the two swaps done one at a time, both hooks charge their own fee, nothing stranded in the router or the user's MOPSY; exact-out through both hooks delivers the exact amount; TOKEN → MOPSY → WHYPE sell. The website's HYPE sell route (exact-out, WHYPE unwrapped inside the router, exactly the amount TRANSFERred) pays the seller exactly that amount while WHYPE and HYPE sit in the router, and leaves them there. |
| Social, locker | An X account's share accrues and is claimed in MOPSY with the attester's signature; the live TokenLocker locks and releases a V3 token. |
| Invariants | `test/v3/CurveInvariantsV3.t.sol`, 512 runs × 500 calls over two concurrent sales with an ERC-20 quote: the curve holds exactly its reserves, every unit of quote is accounted for (buyers = sellers + reserves + fees + graduations), each sale's tokens and reserve match its curve, and a buy-then-sell never profits. A deterministic case drives a sale through graduation. |
| Deployment | `script/DeployV3.s.sol` checks the chain, Uniswap code hashes, that MOPSY is this build's LaunchToken with no reward hook, the shared fee vault's treasury, both Safes (canonical 1.4.1, threshold ≥ 2, no module or guard, no shared signer), the hot roles and the mined hook address; deploys; then checks every contract's bytecode against the build and all wiring, roles and limits. Broadcasting to mainnet needs `MOPSY_V3_DEPLOY_APPROVED=99901`, the reviewed addresses and the plan hash. Rehearsed on a local anvil fork (broadcast, all checks passed) and as a fork test (`test/v3/DeployV3.t.sol`) that runs the script and launches through the result. |

Security review of the diff (internal, first pass):

1. **Creator buy accounting**: Direct pulls exactly `buyAmount` and the unlock callback pays exactly the swap's input
   (exact-in, a partial fill reverts in the hook), so nothing is left in the factory. Bonding approves the curve for
   `buyAmount`; the 10% cap is far below the ~80% sold before graduation, so the creator buy can never graduate and
   take a refund (a test asserts the allowance is fully used).
2. **No new trust**: the factory has no owner and reads no price. The Owner Safe's remaining powers (LP fee collector
   and recipient, social attester with delay) are V2's.
3. **Quote token behaviour**: MOPSY is a fixed-supply LaunchToken with no transfer fee and no reward hook
   (`rewardToken = 0`), so transfers make no external call: no reentrancy through the quote, and balances move
   exactly.
4. **Nested hooks**: hooks never call another pool; `distribute` and `sweepProtocol` use `poolManager.unlock`, which
   reverts inside a swap. Routes through both hooks net correctly (tested).
5. **Fee stacking** (unchanged from section 5): about 4%+ to buy and 5%+ to sell from HYPE. The site must show the
   total before signing.
6. **Independent review** (a second reviewer, without this document): no critical, high or medium findings. Low and
   informational points, with their handling:
   - A curve can be pushed into PENDING by a final buy made from inside a PoolManager unlock with a fee rounding to
     zero (graduation's own unlock then fails). Inherited from V2, nothing is lost, and anyone can call `graduate()`;
     kept as V2 so the curve stays the audited code. Now tested on V3 too (`test_bonding_pendingGraduation_anyoneFinishes`):
     the buy stands, the curve refuses trades, and a stranger's `graduate` opens the locked pool. **Accepted.**
   - The social floor means the 20% daily limit applies only above 25M MOPSY owed. That mirrors V2 (which applied it
     above 50 WHYPE); at today's price 5M MOPSY ≈ $47, a tighter floor than V2's ≈ $600. **Decided by the owner (5M).**
   - The curve cannot be called from inside a v4 unlock (inherited): frontends and aggregators buy MOPSY first, then
     call the curve. **Accepted**; the site and the SDK do exactly that.
   - LP fees of the locked positions arrive in both currencies (MOPSY and the launch token), as in V2. **Accepted**:
     both go to the Treasury Safe, managed by hand.
   - A second, redundant quote check in the factory. **Kept**: it costs a little gas and changes no behaviour.
   - Found after the review, in the website (not the contracts): the HYPE sell route through both pools was exact-in
     and ended with `UNWRAP_WETH` to the seller, which pays the router's whole WHYPE balance, so WHYPE stranded in the
     router would have reached the seller and counted toward the seller's minimum. **Fixed**: it is now exact-out like
     V2's single-pool HYPE sell (`TAKE` to the router, unwrap into the router, `TRANSFER` exactly the amount), with a
     unit test of the calldata and the fork test above. The SDK refuses native-HYPE V3 sells and its V2 sell already
     used the exact pattern.
7. **Known limits**: graduation pools are thin (~32.8M MOPSY ≈ $310 today), and every V3 price follows MOPSY. These
   are economic properties of the decision, not contract bugs, and belong in the site's warnings and the docs.

Mainnet plan, addresses, gas, activation and rollback: [MAINNET-DEPLOY-V3-99901.md](MAINNET-DEPLOY-V3-99901.md).
