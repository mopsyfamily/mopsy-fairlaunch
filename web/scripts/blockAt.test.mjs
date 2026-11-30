// node --test scripts/   (Node 24 loads the .ts module directly)
import { test } from "node:test";
import assert from "node:assert/strict";
import { blockAt } from "../src/lib/blockAt.ts";

// Deterministic chain: bursts of blocks sharing a second, gaps, and rate changes, like a real L2 history.
function chain(n, seed) {
  let x = seed;
  const rnd = () => ((x = (x * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
  const ts = [1_700_000_000n];
  for (let i = 1; i < n; i++) ts.push(ts[i - 1] + (rnd() < 0.85 ? 0n : BigInt(1 + Math.floor(rnd() * (i > n / 2 ? 3 : 40)))));
  return ts;
}
const brute = (ts, t) => {
  const i = ts.findIndex((v) => v >= t);
  return i === -1 ? BigInt(ts.length) : BigInt(i);
};

test("matches brute force on irregular chains, including edges", async () => {
  for (const seed of [1, 7, 42, 99]) {
    const ts = chain(20_000, seed);
    const last = BigInt(ts.length - 1);
    const targets = [ts[0] - 5n, ts[0], ts[1], ts.at(-1), ts.at(-1) + 1n];
    for (let k = 0; k < 200; k++) targets.push(ts[0] + BigInt(Math.floor((Number(ts.at(-1) - ts[0]) * k) / 200)));
    for (const t of targets) {
      let calls = 0;
      const got = await blockAt(async (b) => (calls++, ts[Number(b)]), t, last, ts.at(-1));
      assert.equal(got, brute(ts, t), `seed ${seed}, ts ${t}`);
      assert.ok(calls <= 2 * Math.ceil(Math.log2(ts.length)) + 2, `too many reads: ${calls}`);
    }
  }
});

test("uniform chain converges in a handful of reads", async () => {
  const ts = Array.from({ length: 14_000_000 }, (_, i) => 1_700_000_000n + BigInt(Math.floor(i / 9)));
  let calls = 0;
  const got = await blockAt(async (b) => (calls++, ts[Number(b)]), ts[9_123_457], BigInt(ts.length - 1), ts.at(-1));
  assert.equal(got, brute(ts, ts[9_123_457]));
  assert.ok(calls <= 8, `reads: ${calls}`);
});
