// The app's bonding-curve quotes (src/lib/bonding.ts) against the contract's: the same vector as
// test/BondingCurveMath.t.sol, to the wei. Run: node --test scripts/bonding.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { buy, graduationLiquidity, init, sell, startMcapQuote, GRADUATION_MCAP_USD, START_MCAP_USD } from "../src/lib/bonding.ts";

const S = 10n ** 27n;

test("same numbers as BondingCurveMath.sol: init, a buy, a sell, the graduating buy, the pool amounts", () => {
  const c = init(S, 50n * 10n ** 18n);
  assert.deepEqual(c, { q0: 53191489361702127659n, t0: 1063829787234042553191489361n, tGrad: 260584015189699797681509964n });
  const b1 = buy(c, c.q0, c.t0, 7n * 10n ** 18n);
  assert.deepEqual(b1, { out: 123718628490632732415461436n, used: 7n * 10n ** 18n });
  let q = c.q0 + b1.used;
  let t = c.t0 - b1.out;
  assert.equal(sell(c, q, t, b1.out / 2n), 3716081816475886657n);
  const g = buy(c, q, t, 10n ** 24n);
  assert.deepEqual(g, { out: 679527143553710023094517961n, used: 156961856629714370405n });
  q += g.used;
  t -= g.out;
  assert.equal(t, c.tGrad, "stops exactly at graduation");
  assert.deepEqual(graduationLiquidity(c, S, q), { lpTokens: 196754227955657244490020603n, lpQuote: 163961856629714370405n });
});

test("the USD targets are a 3K:50K market-cap ratio, and the start is never priced from a guess", () => {
  assert.equal(GRADUATION_MCAP_USD / START_MCAP_USD, 50 / 3);
  // $3,000 at $60 per HYPE is 50 HYPE.
  assert.equal(startMcapQuote(60), 50n * 10n ** 18n);
  assert.equal(startMcapQuote(63.3), 47393364928910000000n, "15 significant digits");
  assert.equal(startMcapQuote(0.0000015), 2n * 10n ** 27n, "exact for a sub-cent quote too");
  for (const bad of [undefined, 0, -1, NaN, Infinity]) assert.equal(startMcapQuote(bad), undefined, String(bad));
  assert.equal(startMcapQuote(60, Infinity), undefined);
  assert.equal(startMcapQuote(1e30), undefined, "rounds to zero wei: refused, not 0");
});

test("guards: zero amounts, nothing to sell back, nothing after graduation", () => {
  const c = init(S, 50n * 10n ** 18n);
  assert.throws(() => init(0n, 1n));
  assert.throws(() => init(1n, 1n), /bad curve/, "born graduated");
  assert.throws(() => init(S, 10n ** 12n - 1n), /bad curve/);
  assert.throws(() => buy(c, c.q0, c.t0, 0n));
  assert.throws(() => sell(c, c.q0, c.t0, 1n), /sell too large/);
  assert.throws(() => buy(c, c.q0 * 5n, c.tGrad, 1n), /graduated/);
});

test("quoteBuy / quoteSell match BondingCurve's fee rules: fee on what is spent, refund past graduation", async () => {
  const { quoteBuy, quoteSell, saleProgress, TRADING, GRADUATED } = await import("../src/lib/bonding.ts");
  const c = init(S, 50n * 10n ** 18n);
  const sale = { curve: c, q: c.q0, t: c.t0, supply: S, launchId: 0n, poolId: "0x", buyFeeBps: 200, sellFeeBps: 300, state: TRADING };
  // An ordinary buy: 2% of the input is the fee, the rest moves the curve.
  const a = quoteBuy(sale, 10n ** 18n);
  assert.equal(a.fee, 2n * 10n ** 16n);
  assert.equal(a.spent, 10n ** 18n);
  assert.equal(a.out, buy(c, c.q0, c.t0, 10n ** 18n - a.fee).out);
  assert.equal(a.graduates, false);
  // The graduating buy: takes exactly what is left, the fee is grossed up on what it used, the rest is refunded.
  const g = quoteBuy(sale, 10n ** 24n);
  const used = buy(c, c.q0, c.t0, 10n ** 24n).used;
  assert.equal(g.graduates, true);
  assert.equal(g.out, c.t0 - c.tGrad);
  assert.equal(g.fee, (used * 200n) / 9_800n);
  assert.equal(g.spent, used + g.fee);
  // A sell pays out the curve's quote less the sell fee.
  const q1 = c.q0 + a.spent - a.fee;
  const t1 = c.t0 - a.out;
  const gross = sell(c, q1, t1, a.out);
  assert.equal(quoteSell({ ...sale, q: q1, t: t1 }, a.out), gross - (gross * 300n) / 10_000n);
  // Progress: 0 at the start, 1 once graduated.
  assert.equal(saleProgress(sale), 0);
  assert.equal(saleProgress({ ...sale, state: GRADUATED }), 1);
});

test("live progress to graduation is not the share of supply sold: graduation sells ≈80.3%", async () => {
  const { gradSupplyShare, saleProgress, supplySold, TRADING } = await import("../src/lib/bonding.ts");
  const curve = init(S, 50n * 10n ** 18n);
  const sale = (t) => ({ curve, q: curve.q0, t, supply: S, launchId: 0n, poolId: "0x", buyFeeBps: 100, sellFeeBps: 100, state: TRADING });
  assert.ok(Math.abs(gradSupplyShare(sale(curve.t0)) - 0.803245) < 1e-6, "≈80.3% of supply at graduation, for every launch");
  assert.equal(supplySold(sale(curve.t0)), 0);
  assert.equal(saleProgress(sale(curve.t0)), 0);
  // Halfway to graduation is ≈40.2% of supply sold, not 50%.
  const half = curve.t0 - (curve.t0 - curve.tGrad) / 2n;
  assert.ok(Math.abs(saleProgress(sale(half)) - 0.5) < 1e-5);
  assert.ok(Math.abs(supplySold(sale(half)) - 0.401622) < 1e-6);
});
