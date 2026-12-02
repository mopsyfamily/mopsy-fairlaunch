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
  assert.deepEqual(feeSplit(200, 0), { protocol: 40, creator: 160, holders: 0, recipient: 160 });
  assert.deepEqual(feeSplit(200, 5_000), { protocol: 40, creator: 160, holders: 80, recipient: 80 });
  assert.deepEqual(feeSplit(100, 0), { protocol: 40, creator: 60, holders: 0, recipient: 60 });
  for (const t of FEE_TIERS) {
    const s = feeSplit(t, 2_500);
    assert.equal(s.protocol + s.holders + s.recipient, t, "nothing lost");
  }
  // 100 HYPE buy at 2%: 2 hook fee, then 1% of 98 = 0.98 pool fee -> 2.98 in total.
  assert.ok(Math.abs(totalCostBps(200) - 298) < 1e-9);
  assert.ok(Math.abs(totalCostBps(100) - 199) < 1e-9);
  assert.ok(Math.abs(totalCostBps(500) - 595) < 1e-9);
});
