// LP helpers (src/lib/lp.ts) on synthetic values. Run: node --test scripts/lp.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { collectibleFees, positionSalt, positionTicks, sci } from "../src/lib/lp.ts";

/** PositionManager's packing: poolId (25 bytes) << 56 | tickUpper << 32 | tickLower << 8 | hasSubscriber. */
const pack = (poolId25, tickLower, tickUpper) =>
  (poolId25 << 56n) | ((BigInt(tickUpper) & 0xffffffn) << 32n) | ((BigInt(tickLower) & 0xffffffn) << 8n);

test("tick range decoded from the PositionManager's packed info, negative ticks included", () => {
  const id = 0xabcdefn << 160n; // any 25-byte pool id
  assert.deepEqual(positionTicks(pack(id, -169000, 887200)), { tickLower: -169000, tickUpper: 887200 });
  assert.deepEqual(positionTicks(pack(id, -887200, -200)), { tickLower: -887200, tickUpper: -200 });
  assert.deepEqual(positionTicks(pack(0n, 0, 200)), { tickLower: 0, tickUpper: 200 });
});

test("collectible fees: growth delta × liquidity / 2^128, rounded down like the PoolManager", () => {
  const L = 2n ** 100n;
  assert.equal(collectibleFees(3n << 128n, 0n, L), 3n * L); // whole units of growth
  assert.equal(collectibleFees(10n << 128n, 4n << 128n, L), 6n * L); // only what accrued since the last collect
  assert.equal(collectibleFees(3n, 0n, 2n ** 127n), 1n); // 1.5 rounds down to 1
  assert.equal(collectibleFees(1n, 0n, 2n ** 127n), 0n); // 0.5 rounds down to 0
});

test("nothing is owed right after a collect (growth unchanged since)", () => {
  assert.equal(collectibleFees(123n << 128n, 123n << 128n, 10n ** 24n), 0n);
});

test("fee growth wraps around 2^256 like the PoolManager's unchecked subtraction", () => {
  const last = (1n << 256n) - (5n << 128n); // just below the wrap
  const now = 3n << 128n; // wrapped past zero: 8 << 128 of growth in total
  assert.equal(collectibleFees(now, last, 1000n), 8000n);
});

test("salt is the tokenId as 32 bytes", () => {
  assert.equal(positionSalt(255n), "0x" + "0".repeat(62) + "ff");
  assert.equal(positionSalt(1n << 200n), "0x" + "0".repeat(13) + "1" + "0".repeat(50));
});

test("large integers shown short, without losing the order of magnitude", () => {
  assert.equal(sci(123456789012345678901234n), "1.2345 × 10²³");
  assert.equal(sci(10n ** 24n), "1 × 10²⁴");
  assert.equal(sci(12345n), "12,345");
});
