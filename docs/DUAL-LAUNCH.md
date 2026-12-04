# MOPSY Dual Launch: Direct and Bonding

Status: **Stage 1 of 4.** The curve math, its tests and this design are done. No launch path, contract deployment or
UI change uses them yet.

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

## Bonding mode: graduation (Stage 2)

Graduation happens atomically, inside the buy that reaches it:
- the factory creates the MOPSY-hooked v4 pool, initialized at the curve's last price;
- it mints one **full-range, two-sided** position from the tokens and quote the curve holds for it;
- that position goes to the **ProtocolLPLocker**: locked forever, with its LP fees going to the protocol (v2,
  unchanged);
- rounding dust is burned (tokens) or sent to the protocol fee vault (quote).

After graduation, trading moves to the pool with the same hook, fees and split, and native HYPE routes (v2).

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

## Stage 2 requirements (from the Stage 1 security review)

An independent review found no exploitable bug in the Stage 1 math. It confirmed:
- the derivation and that every rounding goes against the trader;
- the graduation cap and solvency;
- that the TypeScript matches the contract to the wei;
- that nobody can pre-initialize the v4 pool, because the hook accepts only the factory, for a registered key.

It set these requirements for Stage 2:
- **Graduation must never freeze the curve.** Once the curve is near the end, every buy graduates, so a revert there
  would block all buys. External calls in the trade path must not be able to revert: fees accrue in the bonding
  contract and recipients pull them. A permissionless `graduate()` is the fallback, and fork tests must show the
  graduating buy succeeds and fits the chain's block gas limit.
- **Fee routing needs contract changes, not just calls.**
  - `LaunchToken.notifyReward` and `SocialFeeVault.credit` accept the hook only.
  - `LaunchToken`'s excluded set must include the bonding contract, which holds most of the supply. Otherwise it would
    soak up holder rewards.
  - The social account must be bound to the pool id at launch, and funds transferred before `credit` is called.
  - There must be a rule for the holder share when too little is sold for `notifyReward`.
- **Slippage and deadlines on every curve trade:** `buy(minOut, deadline)` and `sell(minQuoteOut, deadline)`. The fee
  is charged on the quote actually used, and the rest is refunded.
- **Pool sizing from internal accounting** (`graduationLiquidity`), never from balances, so donations can't move the
  opening price. Any excess balance goes to the protocol.
- **External audit:** the bonding contract, the token and vault changes, and the graduation path.

## Decisions needed before Stage 2

1. **Fee routing on the curve.** Before graduation there is no v4 pool, so the hook can't collect fees.
   - **Proposed:** the bonding contract applies the same split at trade time.
     - 0.4% to the protocol fee vault;
     - the creator wallet part transferred directly;
     - the holder part through `LaunchToken.notifyReward`;
     - the GitHub part to the social vault.
   - **Contract change this needs:** `SocialFeeVault.credit` accepts the hook only today. It would also accept the
     bonding contract, fixed at deployment.
2. **Quote assets.** The hook refuses any quote but WHYPE: protocol revenue is WHYPE-only. More verified Elysium assets
   and the MOPSY token need per-asset protocol-fee handling and a validated USD price for each.
   - **Proposed:** WHYPE only in this work.
   - **The MOPSY token:** behind an owner switch, after its deployment and verification.
3. **On-chain bounds for the start market cap.** The app prices $3,000 from USD, but a direct contract call could pass
   any value, and a fixed range goes stale as HYPE moves.
   - **Proposed:** the factory stores an owner-set reference start market cap (in HYPE) and accepts the caller's value
     only within a small band (e.g. ±10%).
   - **Supply:** the factory enforces the fixed 1B on chain.
4. **Graduation gas.** The graduating buyer pays it: pool creation, the mint and locking, roughly 1M gas. The app
   warns on that buy.

## Stages

1. **Done here:** the math, the app mirror, tests and this design.
2. **Contracts:** the bonding contract (buy, sell, fees, graduation), the factory mode switch, the vault's crediting
   change, and Foundry unit, fuzz, invariant and fork tests.
3. **App:** the simplified wizard (mode, fixed pricing), curve trading with native HYPE, graduation, Direct
   auto-pricing, and fork E2E.
4. **Review:** an independent security review, fixes, and the full suites.
