/**
 * HYPE/USD from Hyperliquid spot and CoinGecko, both raw, for the USD valuation presets (src/lib/price.ts validates
 * them in the browser). Server-side because CoinGecko refuses browser requests; one read per 30 s per instance
 * keeps well inside its public rate limit. No secrets, no user input.
 */
import { fetchHypeSources } from "@/lib/price";

let cached: { at: number; body: { hyperliquid?: number; coingecko?: number; at: number } } | undefined;

export async function GET() {
  const now = Date.now();
  if (!cached || now - cached.at > 30_000) {
    const s = await fetchHypeSources();
    cached = { at: now, body: { ...s, at: now } };
  }
  return new Response(JSON.stringify(cached.body), {
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
  });
}
