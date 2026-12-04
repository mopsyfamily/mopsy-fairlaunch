# MOPSY Dual Launch: Direct and Bonding

Status: **Stage 2 of 4.** The curve math (Stage 1) and the contracts (Stage 2) are done and tested on an Elysium fork.
Nothing is deployed, and the app doesn't use them yet (Stage 3).

## What the creator chooses

**Inputs:**
- token metadata and links;
- the launch mode (**Direct** or **Bonding**);
- the quote asset;
- an optional launch buy;
- the trading-fee tier (1/2/3/5%);
- the creator-side split: creator wallet, holder rewards and/or a GitHub account, as today (0–100%).

**Fixed by MOPSY, never chosen:**
- **Supply:** 1,000,000,000 tokens.
- **Prices:** the opening price, the ticks and the liquidity shape.
- **Bonding curve:** its reserves and the graduation point.

## USD targets: market caps, not liquidity raised

**Targets:**
- **$3,000** starting market cap and **$50,000** graduation market cap.
- Market cap means price × the full supply. Every token exists from launch, so it equals the FDV.

**How they're priced:**
- **Off chain:** the app converts the $3,000 into HYPE only from a **validated HYPE/USD price** (`lib/price.ts`).
  Hyperliquid and CoinGecko must both answer and agree.
- **Without a validated price:** `startMcapQuote` returns nothing and the launch can't be priced. It is never guessed
  or defaulted.
- **On chain:** only the ratio exists, m = 50,000 / 3,000 = 16.67. The curve is fixed in HYPE at launch.
- **Drift:** if HYPE/USD moves after launch, the USD value of the graduation point moves with it. The app says so.

## Bonding mode: the curve

A constant-product curve on **virtual reserves** (q, t), with price = q / t:
- **Rounding:** every operation rounds against the trader, so q·t never falls.
- **Contract:** `src/BondingCurveMath.sol`.
- **App mirror:** `web/src/lib/bonding.ts`. It matches the contract to the wei.

**Derivation.** S is the supply, M0 the start market cap in quote units, and m = 50/3.
- Price p = q/t and k = q·t, so p = q²/k.
- Graduation at m·p0 means qGrad = q0·√m and tGrad = t0/√m.
- At graduation:
  - the real quote raised is R = qGrad − q0;
  - the tokens left, L, open the Uniswap v4 pool at the curve's last price, R / L = qGrad / tGrad;
  - with S = sold + L, this gives **t0 = S·m/(m−1)** and **q0 = M0·m/(m−1)**.

| At $3,000 start, 1B supply | Value |
|---|---|
| Virtual token reserve t0 | 1.0638 × supply |
| Virtual quote reserve q0 | $3,191 in HYPE |
| Sold on the curve before graduation | **80.32%** of supply, (50/47)·(1 − √(3/50)) |
| Left for the v4 pool | **19.68%** of supply |
| Quote raised by graduation (net of fees) | **≈ $9,838** in HYPE |
| Pool at graduation | ≈ $9,838 of HYPE + 19.68% of tokens (≈ $9,838 at that price) |
| DEX opening price / curve's last price | **1.000000** (no jump, nothing to arbitrage) |

**Trading on the curve:**
- **Buys are capped at graduation.** The buy that reaches it takes exactly the tokens left, pays only what they cost and
  gets the rest refunded.
- **Sells are limited to tokens actually sold,** so the real quote held, q − q0, never goes negative.
- **Trading fees are separate:** the same tier and split as the pool, charged on top of these amounts, never taken from
  the reserves.

**Tests:**
- `test/BondingCurveMath.t.sol`:
  - a shared vector with the app;
  - fuzzing: the closed forms; graduation opening at the curve price with every token and every wei of quote
    accounted for; a buy and sell back never profits; splitting a buy never beats one buy;
  - fuzzed from random points along the curve: a buy and sell back never profits, and splitting a buy never beats one
    buy;
  - an invariant run of random buys and sells, about 1% of the start reserve each, with a check that every run really
    trades (a forced-failure run showed 498 of 500 calls trading): solvency, token accounting, never past graduation,
    q·t never falling;
  - `init` refuses degenerate curves: below one whole token, below a 1e12-wei start market cap (where rounding would
    move the graduation point), or with nothing to sell.
- `web/scripts/bonding.test.mjs`:
  - the same vector;
  - the refusal to price without a validated quote price;
  - exact pricing at any quote price, sub-cent included.

## Bonding mode: the contracts (Stage 2)

**`src/BondingCurve.sol`**, created by the factory in its constructor (like the locker and the vesting vault):
- **Holds** every bonding launch's supply and its real quote. `totalReserves` is the WHYPE all curves hold, and the
  contract's WHYPE balance never falls below it.
- **`buy(token, amountIn, minOut, deadline)`:**
  - pays in native HYPE (msg.value, wrapped automatically) or WHYPE;
  - the fee is the launch's buy tier of what is spent;
  - the buy that reaches graduation takes exactly the tokens left, pays only for those plus their fee, and gets the
    rest back in what it paid with.
- **`sell(token, tokensIn, minOut, deadline, unwrap)`:** pays out WHYPE, or native HYPE when `unwrap`. The fee is the
  sell tier of the quote paid out, and `minOut` is checked after it.
- **Every trade:** a deadline, slippage limit, and reentrancy guard; quotes come from `quoteBuy` and `quoteSell`.

**Fees go through the hook, not around it.**
- Each curve trade hands its fee to the hook at once, through `FairLaunchHook.chargeCurveFee`. Only the bonding
  contract can call it.
- The hook turns the WHYPE into its PoolManager claims and books it with the same code as a pool swap's fee:
  - the 0.4% protocol part;
  - the creator wallet;
  - holder rewards through `notifyReward`;
  - the GitHub share through the social vault.
- So `LaunchToken` and `SocialFeeVault` need no change. `distribute`, `sweepProtocol`, the keeper and GitHub claims
  work as they do for pools.
- The curve never holds a fee, so its reserves are only ever the curve's.

**Start market cap: the owner's reference, exactly.**
- The factory stores `refStartMcap` in WHYPE wei. The owner sets it to $3,000 from a validated HYPE/USD price.
- **Bounds:** 0.01 to 1,000,000 WHYPE, and at most 2x up or down per update.
- **Staleness:** bonding launches are refused when it is unset or older than 7 days. Direct launches are unaffected.
- **No creator input.** This is stricter than the ±10% band proposed: a creator can't choose a cheaper or dearer start.
  In Stage 3 the app will warn when the reference is more than a few percent off the live price.
- **Supply:** fixed at 1B (`BONDING_SUPPLY`). The quote is WHYPE only.

**Graduation is atomic, inside the buy that reaches it:**
- the curve sends the pool its amounts, from its accounting (`graduationLiquidity`), never from balances;
- `FairLaunchFactory.graduateBonding` (bonding only) opens the MOPSY-hooked pool at their ratio, which is the curve's
  last price;
- it mints one **full-range** position to the **ProtocolLPLocker**: locked forever, its LP fees to the protocol;
- token dust is burned; any WHYPE left in the factory (a few wei of sizing dust, or donations) goes to the protocol fee
  vault.
- Curve trades pay the launch's fee tier but not the pool's 1% LP fee: that starts at graduation, as protocol revenue
  through the locker.

**Graduation can't freeze a launch.**
- A graduating buy needs at least 1.5M gas left before it graduates, or it reverts whole. So a low gas limit, by
  accident or on purpose, can't defer graduation.
- The buy calls graduation on itself in a try/catch. If graduation still fails, the buy settles and the launch is
  marked **pending**.
- Anyone can then call `graduate(token)` to finish it.
- While pending, the curve doesn't trade and nothing can be lost.
- Measured on the fork: the graduating buy costs about **1.14M gas** as its own transaction. Elysium's RPC reports a
  block gas limit of 2^50.

**The creator's launch buy** (msg.value on `launchBonding`) goes through the curve with the same fee, the same 10%
cap and the same lock options as Direct.

**Tests (`test/Bonding.t.sol`, Elysium fork):**
- launch, refusals, and reference bounds and age;
- native and WHYPE buys and sells, with fees booked by the hook and none left in the curve;
- slippage and deadlines;
- access control;
- atomic graduation: exact amounts, the locked position, opening at the curve price, then trading in the pool with the
  same tier;
- the forced-failure fallback;
- the graduating buy at every gas limit from 150k up: it reverts whole or settles graduated (pending only on a real
  failure, which `graduate` then finishes);
- the creator's buy, cap and lock;
- a GitHub share on curve fees;
- Direct unchanged;
- a fuzzed round trip;
- an invariant run (random native and WHYPE buys and sells by three traders, through graduation): reserves equal the
  curve's real quote, no fee stays in the curve, q·t never falls, every token is accounted for.

## Direct mode (Stage 3)

The current v2 launch, unchanged on chain: a single-sided v4 position from the opening price up, locked forever.

**What changes is the interface:**
- the opening price is always the $3,000 market cap, priced as above;
- the tick is derived from it, and supply is fixed;
- the $50,000 point stays a display milestone, because Direct pools have no curve and nothing migrates.

## What stays as v2

- **Fees:** the 0.4% protocol fee inside the trading fee, and the creator/holder/GitHub split.
- **GitHub recipients:** numeric-id binding, the social vault and signed claims.
- **Trading:** native HYPE trading.
- **LP and admin:** protocol LP fees through the locker, and the admin and owner controls.

## Decisions taken for Stage 2

1. **Fee routing:** through the hook (above), not by the curve paying recipients itself. Same split, no change to the
   token or vaults.
2. **Quote assets:** WHYPE only. The curve takes its quote from the hook, so another verified asset (Kinetiq, the MOPSY
   token) needs the hook's per-asset protocol fee and a validated USD price first.
3. **Start market cap:** the owner's reference exactly, bounded and refused when stale (above).
4. **Graduation gas:** the graduating buyer pays it (about 1.14M), with the permissionless fallback.

## Stages

1. **Done:** the math, the app mirror, tests and this design.
2. **Done:** the bonding contract (buy, sell, fees, graduation), the factory's bonding mode, the hook's curve-fee entry,
   and Foundry unit, fuzz, invariant and fork tests.
3. **App:** the simplified wizard (mode, fixed pricing), curve trading with native HYPE, graduation, Direct
   auto-pricing, and fork E2E.
4. **Review:** an independent security review, fixes, and the full suites.
