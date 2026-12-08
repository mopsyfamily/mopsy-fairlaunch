// HYPE/USD for bonding reference renewals: the same two sources and the same 2% agreement rule as the website
// (web/src/lib/price.ts). Used by server.mjs (/price, fetched fresh for the page) and prepare-renewal.mjs.
export const MAX_DIVERGENCE = 0.02;
export const START_MCAP_USD = 3_000; // web/src/lib/bonding.ts START_MCAP_USD

export async function fetchHypeSources() {
  const timeout = () => AbortSignal.timeout(10_000);
  const hl = fetch("https://api.hyperliquid.xyz/info", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ type: "allMids" }),
    signal: timeout(),
  })
    .then(async (r) => (r.ok ? Number((await r.json())["@107"]) : undefined)) // Hyperliquid spot index of HYPE/USDC
    .catch(() => undefined);
  const cg = fetch("https://api.coingecko.com/api/v3/simple/price?ids=hyperliquid&vs_currencies=usd", { signal: timeout() })
    .then(async (r) => (r.ok ? (await r.json())?.hyperliquid?.usd : undefined))
    .catch(() => undefined);
  const [hyperliquid, coingecko] = await Promise.all([hl, cg]);
  return { hyperliquid, coingecko, at: Date.now() };
}

/** Both prices present and within MAX_DIVERGENCE; Hyperliquid (where HYPE trades) is the price used. */
export function validateHypeUsd({ hyperliquid, coingecko }) {
  const good = (n) => typeof n === "number" && Number.isFinite(n) && n > 0;
  if (!good(hyperliquid)) return { ok: false, reason: "Hyperliquid's HYPE price is unavailable" };
  if (!good(coingecko)) return { ok: false, reason: "CoinGecko's HYPE price is unavailable" };
  const divergence = Math.abs(hyperliquid - coingecko) / Math.min(hyperliquid, coingecko);
  if (divergence > MAX_DIVERGENCE) return { ok: false, reason: `sources disagree by ${(divergence * 100).toFixed(2)}%`, divergence };
  return { ok: true, usd: hyperliquid, divergence };
}
