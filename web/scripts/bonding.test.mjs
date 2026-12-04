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
