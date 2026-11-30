// Benchmarks Elysium RPC endpoints the way the site uses them. Read-only: eth_chainId, eth_blockNumber,
// eth_getBlockByNumber and eth_call (Multicall3 aggregate of WHYPE reads), nothing is ever sent.
//   node scripts/bench-rpc.mjs [url ...]          (default: NEXT_PUBLIC_RPC_URL entries, else the public RPC)
//   --quick   skip the burst and sustained phases
// Keep the load polite: about 400 requests per endpoint in total.
const MULTICALL = "0xcA11bde05977b3631167028862bE2a173976CA11";
const WHYPE = "0xbA876237B0F021A6c6D852d6c26E107997cC5E81";
// aggregate3([(WHYPE, true, totalSupply()), (WHYPE, true, decimals())])
const AGG =
  "0x82ad56cb" +
  "0000000000000000000000000000000000000000000000000000000000000020" +
  "0000000000000000000000000000000000000000000000000000000000000002" +
  "0000000000000000000000000000000000000000000000000000000000000040" +
  "00000000000000000000000000000000000000000000000000000000000000e0" +
  ["18160ddd", "313ce567"]
    .map(
      (sel) =>
        WHYPE.slice(2).toLowerCase().padStart(64, "0") +
        "0000000000000000000000000000000000000000000000000000000000000001" +
        "0000000000000000000000000000000000000000000000000000000000000060" +
        "0000000000000000000000000000000000000000000000000000000000000004" +
        sel.padEnd(64, "0"),
    )
    .join("");

const args = process.argv.slice(2);
const quick = args.includes("--quick");
const urls = args.filter((a) => !a.startsWith("--"));
if (!urls.length) urls.push(...(process.env.NEXT_PUBLIC_RPC_URL || "https://rpc.elysium.kinetiq.xyz").split(",").map((s) => s.trim()).filter(Boolean));

let id = 0;
async function call(url, method, params = [], timeout = 10_000) {
  const t = performance.now();
  try {
    const r = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: ++id, method, params }),
      signal: AbortSignal.timeout(timeout),
    });
    const ms = performance.now() - t;
    if (r.status === 429) return { ms, err: "429" };
    if (!r.ok) return { ms, err: `HTTP ${r.status}` };
    const j = await r.json();
    return j.error ? { ms, err: `rpc ${j.error.code}` } : { ms, result: j.result };
  } catch (e) {
    return { ms: performance.now() - t, err: e.name === "TimeoutError" ? "timeout" : "network" };
  }
}
const pct = (xs, p) => (xs.length ? xs.slice().sort((a, b) => a - b)[Math.min(xs.length - 1, Math.floor((p / 100) * xs.length))] : NaN);
const f = (n) => (Number.isFinite(n) ? `${Math.round(n)} ms` : "-");
const tally = (rs) => rs.reduce((m, r) => (r.err ? ((m[r.err] = (m[r.err] ?? 0) + 1), m) : m), {});

async function bench(url) {
  const host = new URL(url).host;
  console.log(`\n== ${host}`);
  const cid = await call(url, "eth_chainId");
  if (cid.err || parseInt(cid.result, 16) !== 99901) {
    console.log(`  chain: ${cid.err ?? parseInt(cid.result, 16)} (not Elysium 99901), skipped`);
    return { host, ok: false };
  }
  // Sequential latency of the calls the site makes.
  const seq = {};
  for (const [name, m, p] of [
    ["eth_blockNumber", "eth_blockNumber", []],
    ["eth_call multicall", "eth_call", [{ to: MULTICALL, data: AGG }, "latest"]],
    ["eth_getBlockByNumber", "eth_getBlockByNumber", ["latest", false]],
  ]) {
    const rs = [];
    for (let i = 0; i < 25; i++) rs.push(await call(url, m, p));
    const ok = rs.filter((r) => !r.err).map((r) => r.ms);
    seq[name] = { p50: pct(ok, 50), p95: pct(ok, 95), errors: tally(rs) };
    console.log(`  ${name.padEnd(22)} p50 ${f(seq[name].p50).padStart(7)}  p95 ${f(seq[name].p95).padStart(7)}  errors ${JSON.stringify(seq[name].errors)}`);
  }
  // Freshness: how far the endpoint's head lags wall-clock time.
  const head = await call(url, "eth_getBlockByNumber", ["latest", false]);
  const lag = head.result ? Date.now() / 1000 - parseInt(head.result.timestamp, 16) : NaN;
  console.log(`  head block ${head.result ? parseInt(head.result.number, 16) : "-"}, ${Number.isFinite(lag) ? lag.toFixed(1) + " s" : "-"} behind wall clock`);
  if (quick) return { host, ok: true, seq, lag };

  // Burst: 60 concurrent reads, like a cold page load across many visitors.
  const burst = await Promise.all(Array.from({ length: 60 }, () => call(url, "eth_call", [{ to: MULTICALL, data: AGG }, "latest"])));
  const bOk = burst.filter((r) => !r.err).map((r) => r.ms);
  console.log(`  burst 60 concurrent     p50 ${f(pct(bOk, 50)).padStart(7)}  p95 ${f(pct(bOk, 95)).padStart(7)}  ok ${bOk.length}/60  errors ${JSON.stringify(tally(burst))}`);

  // Sustained: 10 requests/second for 30 s; watch errors and whether the head keeps moving.
  const sus = [];
  let first, last;
  for (let s = 0; s < 30; s++) {
    const t0 = performance.now();
    const batch = await Promise.all(Array.from({ length: 10 }, (_, i) => call(url, i ? "eth_call" : "eth_blockNumber", i ? [{ to: MULTICALL, data: AGG }, "latest"] : [])));
    sus.push(...batch);
    const bn = batch[0].result ? parseInt(batch[0].result, 16) : undefined;
    if (bn !== undefined) {
      first ??= bn;
      last = bn;
    }
    const wait = 1000 - (performance.now() - t0);
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  }
  const sOk = sus.filter((r) => !r.err).map((r) => r.ms);
  console.log(`  sustained 10 rps x 30 s p50 ${f(pct(sOk, 50)).padStart(7)}  p95 ${f(pct(sOk, 95)).padStart(7)}  ok ${sOk.length}/${sus.length}  errors ${JSON.stringify(tally(sus))}`);
  console.log(`  head advanced ${last - first} blocks in 30 s`);
  return { host, ok: true, seq, lag, burst: { ok: bOk.length, n: 60 }, sustained: { ok: sOk.length, n: sus.length }, advanced: last - first };
}

for (const u of urls) await bench(u);
