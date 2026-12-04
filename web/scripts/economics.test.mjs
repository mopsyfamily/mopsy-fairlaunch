// node --test scripts/economics.test.mjs   (Node 24 loads the .ts module directly)
import { test } from "node:test";
import assert from "node:assert/strict";
import { buyCost, priceAfter, priceAtTick, splitSupply, vestingText, withBuyFees } from "../src/lib/economics.ts";

const E18 = 10n ** 18n;

test("Pure Fair: the whole supply goes to the pool, nothing else", () => {
  for (const tokens of [1n, 1_000_000_000n, 10_000_000_000n, 100_000_000_000n, 10n ** 15n]) {
    const s = splitSupply(tokens * E18, []);
    assert.equal(s.pool, tokens * E18);
    assert.deepEqual(s.allocations, []);
    assert.equal(s.dust, 0n);
  }
});

test("Flexible: same flooring as FairLaunchFactory (pool = S - S*sum/BPS, each = S*bps/BPS)", () => {
  const S = 987_654_321_987_653n * E18;
  const s = splitSupply(S, [1250]);
  assert.equal(s.allocations[0], (S * 1250n) / 10_000n);
  assert.equal(s.pool, S - (S * 1250n) / 10_000n);
  assert.equal(s.dust, 0n);
  assert.equal(s.pool + s.allocations[0], S);

  // Separate floors can leave wei that the factory burns. Odd wei supply makes it visible.
  const odd = 10n ** 18n + 7n;
  const t = splitSupply(odd, [3333, 3333]);
  assert.equal(t.allocations[0], (odd * 3333n) / 10_000n);
  assert.equal(t.pool, odd - (odd * 6666n) / 10_000n);
  assert.equal(t.pool + t.allocations[0] + t.allocations[1] + t.dust, odd, "everything accounted for");
  assert.ok(t.dust >= 0n && t.dust < 8n);

  // The factory's 50% floor: pool never below half.
  const half = splitSupply(1_000_000_000n * E18, [2500, 2500]);
  assert.equal(half.pool, 500_000_000n * E18);
});

test("opening price follows the tick; FDV is price x supply, not HYPE in the pool", () => {
  assert.equal(priceAtTick(0), 1);
  assert.ok(Math.abs(priceAtTick(200) / priceAtTick(0) - 1.0001 ** 200) < 1e-12);
  // The screenshot case: 5 HYPE FDV on 10T tokens rounds to tick -283200, 5.028e-13 HYPE per token, 5.028 HYPE FDV.
  const p = priceAtTick(-283200);
  assert.ok(Math.abs(p * 1e13 - 5.028) < 0.001, String(p * 1e13));
});

test("buy cost on the single-sided curve matches Uniswap's liquidity math", () => {
  const T = 1e13; // pool tokens (10T supply, Pure Fair)
  const P0 = priceAtTick(-283200);
  // Independent: L from getLiquidityForAmount0 with a finite upper bound, then quote = L * (sqrtP1 - sqrtP0).
  const sqrtA = Math.sqrt(P0);
  const sqrtB = Math.sqrt(1.0001 ** 887200);
  const L = T / (1 / sqrtA - 1 / sqrtB);
  for (const f of [0.0001, 0.01, 0.1, 0.5, 0.9]) {
    const sqrtP1 = 1 / (1 / sqrtA - (f * T) / L);
    const exact = L * (sqrtP1 - sqrtA);
    const got = buyCost(T, P0, f * T);
    assert.ok(Math.abs(got / exact - 1) < 1e-9, `f=${f}: ${got} vs ${exact}`);
    assert.ok(Math.abs(priceAfter(P0, f) / (sqrtP1 * sqrtP1) - 1) < 1e-9);
  }
  // Buying 1% of the pool at 5.028 HYPE FDV costs ~0.0508 HYPE before fees: slightly more than 1% of FDV (0.0503).
  assert.ok(Math.abs(buyCost(T, P0, 0.01 * T) - (T * P0 * 0.01) / 0.99) < 1e-12);
  assert.ok(Math.abs(buyCost(T, P0, 0.01 * T) - 0.0508) < 0.0001);
  assert.equal(buyCost(T, P0, T), undefined, "can't buy the whole pool");
  assert.equal(buyCost(0, P0, 1), undefined);
  assert.equal(buyCost(T, P0, 0), 0);
});

test("fees: hook buy fee comes off the input first, then the 1% LP fee", () => {
  assert.ok(Math.abs(withBuyFees(99, 0) - 100) < 1e-12);
  assert.ok(Math.abs(withBuyFees(1, 500) - 1 / (0.95 * 0.99)) < 1e-12);
});

test("vesting text matches VestingVault (nothing before the cliff, linear after)", () => {
  assert.equal(vestingText(30, 180), "Locked 30 days, then vests linearly over 180 days (all released at day 210)");
  assert.equal(vestingText(90, 0), "Locked 90 days, then fully released");
  assert.equal(vestingText(0, 365), "Vests linearly over 365 days");
  assert.equal(vestingText(1, 0), "Locked 1 day, then fully released");
  // Inputs the factory or the form would reject never read as a real schedule.
  assert.equal(vestingText(0, 0), "Needs a cliff or a vesting period");
  assert.equal(vestingText(Number.NaN, 180), "Schedule incomplete");
  assert.equal(vestingText(30, Number.POSITIVE_INFINITY), "Schedule incomplete");
  assert.equal(vestingText(-1, 180), "Schedule incomplete");
  assert.equal(vestingText(1.5, 0.25), "Locked 1.5 days, then vests linearly over 0.25 days (all released at day 1.75)");
});

test("fee tiers: 0.4% protocol inside the tier, the 1% pool fee compounds on top", async () => {
  const { FEE_TIERS, PROTOCOL_FEE_BPS, feeSplit, isFeeTier, totalCostBps } = await import("../src/lib/economics.ts");
  assert.deepEqual([...FEE_TIERS], [100, 200, 300, 500]);
  assert.equal(PROTOCOL_FEE_BPS, 40);
  for (const b of [0, 40, 150, 400, 501]) assert.equal(isFeeTier(b), false);
  // The 2% tier, holder share 0% and 50%: 0.4% protocol, 1.6% creator side.
  assert.deepEqual(feeSplit(200, 0), { protocol: 40, creator: 160, holders: 0, share: 0, recipient: 160 });
  assert.deepEqual(feeSplit(200, 5_000), { protocol: 40, creator: 160, holders: 80, share: 0, recipient: 80 });
  assert.deepEqual(feeSplit(100, 0), { protocol: 40, creator: 60, holders: 0, share: 0, recipient: 60 });
  // Revenue share side by side with holders: 2% tier, 50% holders, 30% share -> 0.8 / 0.48 / 0.32 points.
  assert.deepEqual(feeSplit(200, 5_000, 3_000), { protocol: 40, creator: 160, holders: 80, share: 48, recipient: 32 });
  for (const t of FEE_TIERS) {
    const s = feeSplit(t, 2_500, 1_500);
    assert.equal(s.protocol + s.holders + s.share + s.recipient, t, "nothing lost");
  }
  // 100 HYPE buy at 2%: 2 hook fee, then 1% of 98 = 0.98 pool fee -> 2.98 in total.
  assert.ok(Math.abs(totalCostBps(200) - 298) < 1e-9);
  assert.ok(Math.abs(totalCostBps(100) - 199) < 1e-9);
  assert.ok(Math.abs(totalCostBps(500) - 595) < 1e-9);
});

test("USD presets and graduation: the milestone is an FDV, the pool holds far less quote", async () => {
  const { VALUATION_PRESETS, graduation, buyCost } = await import("../src/lib/economics.ts");
  assert.deepEqual(
    VALUATION_PRESETS.map((p) => [p.key, p.openUsd, p.targetUsd]),
    [["starter", 3000, 50000], ["standard", 5000, 80000], ["premium", 10000, 150000]],
  );
  // Starter, Pure Fair, 1B supply, HYPE at $50: opens at 60 HYPE FDV, graduates at 1,000 HYPE FDV.
  const g = graduation(60, 1000, 1e9, 1e9);
  assert.ok(Math.abs(g.priceMultiple - 50000 / 3000) < 1e-9);
  // Quote in the pool = FDV0 * (sqrt(r) - 1): 60 * (4.0825 - 1) = 184.95 HYPE, about 18% of the 1,000 HYPE FDV.
  assert.ok(Math.abs(g.quoteInPool - 60 * (Math.sqrt(50000 / 3000) - 1)) < 1e-9);
  // Independent check against the curve: buying the same tokens costs exactly that.
  const cost = buyCost(1e9, 60 / 1e9, g.tokensSold);
  assert.ok(Math.abs(cost / g.quoteInPool - 1) < 1e-12);
  // Allocations shrink the pool, not the milestone: 80% in the pool needs 80% of the quote.
  assert.ok(Math.abs(graduation(60, 1000, 0.8e9, 1e9).quoteInPool / g.quoteInPool - 0.8) < 1e-12);
  assert.equal(graduation(60, 50, 1e9, 1e9), undefined, "target must be above the opening value");
});

test("HYPE/USD needs two agreeing sources", async () => {
  const { validateHypeUsd } = await import("../src/lib/price.ts");
  assert.deepEqual(validateHypeUsd(67.02, 67.3, 1).ok, true);
  assert.equal(validateHypeUsd(67.02, 67.3, 1).usd, 67.02, "Hyperliquid spot is used; CoinGecko confirms");
  assert.equal(validateHypeUsd(67, 70, 1).ok, false, "4.5% apart: refused");
  assert.equal(validateHypeUsd(undefined, 67, 1).ok, false);
  assert.equal(validateHypeUsd(67, Number.NaN, 1).ok, false);
  assert.equal(validateHypeUsd(0, 0, 1).ok, false);
});

test("creator launch buy: fees off first, then the curve; inverse of buyCost; 10% cap", async () => {
  const { initialBuyEstimate, maxInitialBuy, buyCost, withBuyFees, MAX_INITIAL_BUY_BPS } = await import("../src/lib/economics.ts");
  const T = 1e9; // whole supply in the pool
  const P0 = 1e-8; // 10 HYPE FDV
  const e = initialBuyEstimate(0.5, 200, T, T, P0);
  // 2% hook fee (0.4% of the input to the protocol), 1% LP fee on the rest.
  assert.ok(Math.abs(e.hookFee - 0.01) < 1e-15);
  assert.ok(Math.abs(e.protocolFee - 0.002) < 1e-15);
  assert.ok(Math.abs(e.lpFee - 0.0049) < 1e-15);
  assert.ok(Math.abs(e.net - 0.4851) < 1e-12);
  // The tokens it buys cost exactly the net amount on the curve.
  assert.ok(Math.abs(buyCost(T, P0, e.tokens) / e.net - 1) < 1e-12);
  assert.ok(Math.abs(e.shareOfSupplyBps - (e.tokens / T) * 10_000) < 1e-9);
  assert.equal(e.overCap, false);
  assert.ok(e.avgPrice > P0 && e.priceAfter > e.avgPrice, "average above the opening price, below the price after");
  // The cap: spending maxInitialBuy buys exactly 10% of supply.
  const max = maxInitialBuy(200, T, T, P0);
  assert.ok(Math.abs(max - withBuyFees(buyCost(T, P0, T / 10), 200)) < 1e-12);
  assert.ok(Math.abs(initialBuyEstimate(max, 200, T, T, P0).shareOfSupplyBps - MAX_INITIAL_BUY_BPS) < 1e-6);
  assert.equal(initialBuyEstimate(max * 1.01, 200, T, T, P0).overCap, true);
  assert.equal(initialBuyEstimate(0, 200, T, T, P0), undefined, "no buy");
});

test("opening values whose position would overflow uint128 liquidity are refused before the wallet", async () => {
  const { startTickFor } = await import("../src/lib/mopsy.ts");
  // 1B tokens at ~1e35 HYPE FDV (tick ~600,000): the factory reverts SafeCastOverflow (test_priceRangeEdges).
  assert.equal(startTickFor(1.14e35, 1e9, 18), undefined);
  // Still extreme but representable (tick ~300,000, ~1e13 HYPE per token): allowed, as on chain.
  assert.ok(startTickFor(1.0001 ** 300_000 * 1e9, 1e9, 18) !== undefined);
  // Ordinary values are untouched.
  assert.equal(startTickFor(10, 1e9, 18), -184_200);
});

test("fee destinations: one at 100% or two with any split, matching the factory's rule", async () => {
  const { routeBps, isValidRoute, routeOf, feeSplit, FEE_TIERS } = await import("../src/lib/economics.ts");
  assert.deepEqual(routeBps(["creator"], 30), { rewardBps: 0, shareBps: 0, creatorBps: 10_000 }, "one: 100%, split ignored");
  assert.deepEqual(routeBps(["holders"], 0), { rewardBps: 10_000, shareBps: 0, creatorBps: 0 });
  assert.deepEqual(routeBps(["recipient"], 0), { rewardBps: 0, shareBps: 10_000, creatorBps: 0 });
  // The split goes to the first in creator, holders, recipient order, whatever order they were picked in.
  assert.deepEqual(routeBps(["holders", "creator"], 25), { rewardBps: 7_500, shareBps: 0, creatorBps: 2_500 });
  assert.deepEqual(routeBps(["recipient", "creator"], 50), { rewardBps: 0, shareBps: 5_000, creatorBps: 5_000 });
  assert.deepEqual(routeBps(["recipient", "holders"], 33.33), { rewardBps: 3_333, shareBps: 6_667, creatorBps: 0 });
  // Boundaries collapse to one destination.
  assert.deepEqual(routeBps(["holders", "recipient"], 100), { rewardBps: 10_000, shareBps: 0, creatorBps: 0 });
  assert.deepEqual(routeBps(["holders", "recipient"], 0), { rewardBps: 0, shareBps: 10_000, creatorBps: 0 });
  assert.equal(routeBps([], 50), undefined, "none");
  assert.equal(routeBps(["creator", "holders", "recipient"], 50), undefined, "never three");
  assert.equal(routeBps(["creator", "holders"], 100.01), undefined);
  assert.equal(routeBps(["creator", "holders"], -1), undefined);
  assert.equal(routeBps(["creator", "holders"], Number.NaN), undefined);
  // Every route the wizard can produce is one the factory accepts; three-way splits are not.
  for (const pick of [["creator"], ["holders"], ["recipient"], ["creator", "holders"], ["creator", "recipient"], ["holders", "recipient"]]) {
    for (const pct of [0, 0.01, 1, 33.33, 50, 99.99, 100]) {
      const r = routeBps(pick, pct);
      assert.ok(r && isValidRoute(r.rewardBps, r.shareBps), `${pick} ${pct}`);
      assert.equal(r.rewardBps + r.shareBps + r.creatorBps, 10_000, "nothing unallocated");
      // Effective percentages: protocol + the destinations = the tier, for every tier.
      for (const tier of FEE_TIERS) {
        const s = feeSplit(tier, r.rewardBps, r.shareBps);
        assert.ok(Math.abs(s.protocol + s.holders + s.share + s.recipient - tier) < 1e-9);
      }
    }
  }
  assert.equal(isValidRoute(5_000, 3_000), false);
  assert.equal(isValidRoute(1, 1), false);
  assert.equal(isValidRoute(6_000, 4_001), false);
  assert.deepEqual(routeOf(0, 0), [{ destination: "creator", bps: 10_000 }]);
  assert.deepEqual(routeOf(7_000, 3_000), [{ destination: "holders", bps: 7_000 }, { destination: "recipient", bps: 3_000 }]);
  assert.deepEqual(routeOf(0, 2_500), [{ destination: "creator", bps: 7_500 }, { destination: "recipient", bps: 2_500 }]);
});

test("native HYPE routes: buys wrap and settle exactly the amount; sells are exact-out and pay exactly the HYPE out", async () => {
  const { decodeAbiParameters } = await import("viem");
  const { nativeBuySwap, nativeSellSwap, exactInSwap, gasReserve } = await import("../src/lib/mopsy.ts");
  const WH = "0xbA876237B0F021A6c6D852d6c26E107997cC5E81";
  const TOKEN = "0x00000000000000000000000000000000000000cc";
  const key = { currency0: WH, currency1: TOKEN, fee: 10_000, tickSpacing: 200, hooks: "0x00000000000000000000000000000000000000ab" };
  const ra = (h) => decodeAbiParameters([{ type: "address" }, { type: "uint256" }], h);
  const v4 = (h) => decodeAbiParameters([{ type: "bytes" }, { type: "bytes[]" }], h);
  const one = 10n ** 18n;

  const b = nativeBuySwap(key, true, WH, one, 123n);
  assert.equal(b.commands, "0x0b10", "WRAP_ETH, V4_SWAP: no UNWRAP_WETH, which would pay out the router's whole WHYPE");
  assert.equal(b.inputs.length, 2);
  const [wrapTo, wrapAmt] = ra(b.inputs[0]);
  assert.equal(wrapTo, "0x0000000000000000000000000000000000000002", "wrap into the router");
  assert.equal(wrapAmt, one, "exactly the amount, never CONTRACT_BALANCE");
  const [actions, params] = v4(b.inputs[1]);
  assert.equal(actions, "0x060b0f", "SWAP_EXACT_IN_SINGLE, SETTLE, TAKE_ALL");
  const [settleCur, settleAmt, payerIsUser] = decodeAbiParameters([{ type: "address" }, { type: "uint256" }, { type: "bool" }], params[1]);
  assert.deepEqual([settleCur, settleAmt, payerIsUser], [WH, one, false], "the router pays exactly the amount in WHYPE");
  assert.deepEqual(ra(params[2]), [TOKEN, 123n], "tokens to the buyer, at least the minimum");
  // The swap itself is the same as the WHYPE route's.
  assert.equal(params[0], v4(exactInSwap(key, true, one, 123n).inputs[0])[1][0]);

  // Sell for exactly 77 wei of HYPE, at most 5 tokens.
  const s = nativeSellSwap(key, false, WH, 77n, 5n * one);
  assert.equal(s.commands, "0x100c05", "V4_SWAP, UNWRAP_WETH, TRANSFER");
  const [sa, sp] = v4(s.inputs[0]);
  assert.equal(sa, "0x080c0e", "SWAP_EXACT_OUT_SINGLE, SETTLE_ALL, TAKE");
  const [single] = decodeAbiParameters(
    [{ type: "tuple", components: [{ type: "tuple", components: [{ type: "address" }, { type: "address" }, { type: "uint24" }, { type: "int24" }, { type: "address" }] }, { type: "bool" }, { type: "uint128" }, { type: "uint128" }, { type: "uint256" }, { type: "bytes" }] }],
    sp[0],
  );
  assert.equal(single[1], false, "zeroForOne as given: token (currency1) in, WHYPE (currency0) out");
  assert.deepEqual([single[2], single[3]], [77n, 5n * one], "amountOut, then amountInMaximum");
  assert.deepEqual(ra(sp[1]), [TOKEN, 5n * one], "the seller pays at most the tokens entered (Permit2)");
  assert.deepEqual(
    decodeAbiParameters([{ type: "address" }, { type: "address" }, { type: "uint256" }], sp[2]),
    [WH, "0x0000000000000000000000000000000000000002", 77n],
    "exactly the HYPE out, as WHYPE, to the router",
  );
  assert.deepEqual(ra(s.inputs[1]), ["0x0000000000000000000000000000000000000002", 77n], "unwrapped into the router itself");
  assert.deepEqual(
    decodeAbiParameters([{ type: "address" }, { type: "address" }, { type: "uint256" }], s.inputs[2]),
    ["0x0000000000000000000000000000000000000000", "0x0000000000000000000000000000000000000001", 77n],
    "exactly the HYPE out to the seller: no whole-balance payout",
  );

  assert.equal(gasReserve(10n ** 9n, 600_000n), 12n * 10n ** 14n, "2 x gas x price");
  assert.equal(gasReserve(undefined, 600_000n), 0n, "unknown price: no reserve rather than a blocked form");
});
