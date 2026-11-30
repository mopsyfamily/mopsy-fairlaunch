/**
 * First block whose timestamp is >= ts. Interpolation search (blocks come at a near-constant rate, so a guess
 * from the timestamps lands close) alternated with bisection, so it never takes more than about twice the
 * bisection's steps. Exact either way: the answer is the boundary where timestamps cross ts.
 * Measured on Elysium mainnet: see docs/RPC.md (vs 24 reads for plain bisection).
 */
export async function blockAt(timestampOf: (n: bigint) => Promise<bigint>, ts: bigint, latest: bigint, latestTs: bigint) {
  if (latestTs < ts) return latest + 1n; // not mined yet
  // Bracket first, galloping back from the head: recent history has a steady block rate, the chain's early
  // history does not, so interpolating over the whole chain would guess badly. ~10 blocks/s is the first guess.
  let hi = latest;
  let tHi = latestTs;
  let lo = 0n;
  let tLo = 0n;
  for (let back = (latestTs - ts) * 10n + 10n; ; back *= 4n) {
    if (back >= hi) {
      tLo = await timestampOf(0n);
      if (tLo >= ts) return 0n;
      break;
    }
    const t = await timestampOf(hi - back);
    if (t < ts) {
      [lo, tLo] = [hi - back, t];
      break;
    }
    [hi, tHi] = [hi - back, t];
  }
  // Invariant: ts(lo) < ts <= ts(hi).
  for (let step = 0; hi - lo > 1n; step++) {
    // Aim half a second before ts: the answer is the first block of ts's second, not somewhere inside it.
    let mid = step % 2 === 0 && tHi > tLo ? lo + ((2n * (ts - tLo) - 1n) * (hi - lo)) / (2n * (tHi - tLo)) : (lo + hi) / 2n;
    if (mid <= lo) mid = lo + 1n;
    if (mid >= hi) mid = hi - 1n;
    const t = await timestampOf(mid);
    if (t < ts) [lo, tLo] = [mid, t];
    else [hi, tHi] = [mid, t];
  }
  return hi;
}
