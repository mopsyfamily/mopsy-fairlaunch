# Elysium RPC: options, benchmarks and failover

Measured 2026-12-01 from one residential connection with `web/scripts/bench-rpc.mjs`, which is read-only and sends about 400 requests per endpoint. Re-run before choosing:

```powershell
cd web
node scripts/bench-rpc.mjs https://rpc.elysium.kinetiq.xyz https://rpc-elysium-mainnet.t.conduit.xyz <your-endpoint>
```

## Keyless public endpoints (measured)

| | `rpc.elysium.kinetiq.xyz` (documented public) | `rpc-elysium-mainnet.t.conduit.xyz` (Conduit, the chain operator; answers without a key, not documented as public) |
|---|---|---|
| Chain ID | 99901 | 99901 |
| Latency p50 / p95, sequential | 111 / 127 ms | 109 / 143 ms |
| `eth_call` (Multicall3) p50 | 109 ms | 114 ms |
| Head lag behind wall clock | 0.3–0.8 s | 0.4 s |
| 60 concurrent `eth_call` | 11 ok, 49 × HTTP 429 | 6 ok, 54 × HTTP 429 |
| 10 req/s for 30 s | 234/300 ok, the rest 429 | 232/300 ok, the rest 429 |
| Head advance in 30 s | 280–305 blocks (~9–10 blocks/s) | 280 blocks |
| Rate limit | about 7–8 `eth_call`/s per client IP; cheap calls such as `eth_blockNumber` are allowed more | similar; the limit appears separate from Kinetiq's |
| SLA, published limits | none | none |

Both are fast and current, but rate-limited. The site's reads come from each visitor's own browser, so the limit applies per visitor, not to the site as a whole.

## Keyed providers (from provider pages, not measured)

These need an account. All figures are as published in late November 2026; check the pricing page before buying.

| Provider | Mainnet URL | Free tier | Paid entry |
|---|---|---|---|
| Alchemy | `https://elysium-mainnet.g.alchemy.com/v2/<key>` | 30M CU/month, 15 RPS (per third-party comparison) | pay as you go, about $0.52/1M CU, 300 RPS |
| Dwellir | `https://api-elysium-mainnet-archive.n.dwellir.com/<key>` | 100,000 responses/day, 20 RPS | $49: 25M responses, 100 RPS |
| Chainstack | per-account URL | 3M requests/month, 25 RPS | $49: 20M, 250 RPS |
| QuickNode | per-account URL | trial | $49: 80M credits, 50 RPS |
| Conduit Nodes | keyed | 100M CU | $50: 1B CU |

Sources: [Alchemy](https://www.alchemy.com/rpc/elysium.md), [Dwellir comparison](https://www.dwellir.com/blog/top-elysium-rpc-providers), [Chainstack comparison](https://chainstack.com/learn/compare/best-elysium-rpc-providers-in-2026/), [Chainstack Elysium docs](https://docs.chainstack.com/docs/elysium-tooling).

## What the site needs

Measured on the fork build, per visitor:

| Page | First 5 s | Steady state |
|---|---|---|
| Landing, Explore | 5 requests | 0.1 req/s |
| Portfolio | 10 | 1.1 req/s |
| Token page | 45 on the fork; about 20 estimated on mainnet (the fork's uneven block rate slows the chart's block search) | 1.1 req/s |

The token page's chart had to find its launch block by binary search: 24 sequential header reads on mainnet, repeated every 30 s. It now searches once per pool, with a cached interpolation search: 5–11 reads for recent launches, measured on mainnet, with results identical to bisection (`web/src/lib/blockAt.ts`, tested in `web/scripts/blockAt.test.mjs`).

## Failover in the app

The order is `NEXT_PUBLIC_RPC_URL` entries, then Kinetiq public, then Conduit public (`web/src/lib/chain.ts`). The public fallbacks apply only when every configured endpoint is https, so a local fork never falls back to mainnet. Each endpoint has a 10 s timeout and one retry with backoff, for errors that are safe to repeat (network, timeout, 429, 5xx). Then the next endpoint is tried. Failed reads are retried every 10 s and when the browser comes back online. The CSP's `connect-src` is built from the same list (`web/next.config.ts`). Wallets are handed only the Kinetiq public URL when they add the network.

## Recommendation

- **Pre-launch (today):** keyless is enough. Pages make almost no reads.
- **Before public launching:** a keyed primary with an origin-restricted key, for example Alchemy or Dwellir at the entry paid tier. Put its URL first in `NEXT_PUBLIC_RPC_URL`; the two public endpoints stay as fallbacks.
  - **Why:** a busy token page can burst past 7–8 req/s per visitor. Retries and failover recover from that, but slowly.
  - **Key exposure:** the URL is public in the browser. Restrict the key to `https://mopsy-fairlaunch.vercel.app` (and any later domain) at the provider. `check:env` warns when a URL carries a key.
- **Deployment and Verify scripts** (`--rpc-url`) can use the same keyed endpoint, or the public one. They make only a few hundred calls.
