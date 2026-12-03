import { useQuery } from "@tanstack/react-query";

/**
 * HYPE in USD, for the USD valuation presets. Two independent sources must agree before a USD figure is used:
 * Hyperliquid's own HYPE/USDC spot market (where HYPE trades) and CoinGecko's aggregate. If either is missing,
 * stale or more than MAX_DIVERGENCE apart, the presets are switched off and the creator enters the FDV in HYPE.
 * Both are fetched by our own /api/hype-usd route (CoinGecko refuses browser requests, and one cached server read
 * spares its rate limit); the browser checks the two raw prices again here.
 * The contracts never see this price: the creator's wallet signs a start tick, shown in HYPE, before sending.
 */
export const HYPERLIQUID_INFO = "https://api.hyperliquid.xyz/info";
export const COINGECKO_PRICE = "https://api.coingecko.com/api/v3/simple/price?ids=hyperliquid&vs_currencies=usd";
export const MAX_DIVERGENCE = 0.02;
const HL_HYPE_SPOT = "@107"; // Hyperliquid spot index of HYPE/USDC

export type HypeUsd =
  | { ok: true; usd: number; sources: { hyperliquid: number; coingecko: number }; at: number }
  | { ok: false; reason: string; sources: { hyperliquid?: number; coingecko?: number } };

/** Pure check, unit-tested: both prices present, positive and within MAX_DIVERGENCE of each other. */
export function validateHypeUsd(hyperliquid: number | undefined, coingecko: number | undefined, at = Date.now()): HypeUsd {
  const sources = { hyperliquid, coingecko };
  const good = (n: number | undefined): n is number => typeof n === "number" && Number.isFinite(n) && n > 0;
  if (!good(hyperliquid)) return { ok: false, reason: "Hyperliquid's HYPE price is unavailable.", sources };
  if (!good(coingecko)) return { ok: false, reason: "CoinGecko's HYPE price is unavailable.", sources };
  const diff = Math.abs(hyperliquid - coingecko) / Math.min(hyperliquid, coingecko);
  if (diff > MAX_DIVERGENCE) {
    return { ok: false, reason: `HYPE prices disagree by ${(diff * 100).toFixed(1)}% between sources.`, sources };
  }
  // Hyperliquid's spot market is where HYPE trades; CoinGecko only confirms it.
  return { ok: true, usd: hyperliquid, sources: { hyperliquid, coingecko }, at };
}

/** Server side (api/hype-usd): both raw prices. */
export async function fetchHypeSources(): Promise<{ hyperliquid?: number; coingecko?: number }> {
  const hl = fetch(HYPERLIQUID_INFO, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ type: "allMids" }), cache: "no-store" })
    .then(async (r) => (r.ok ? Number(((await r.json()) as Record<string, string>)[HL_HYPE_SPOT]) : undefined))
    .catch(() => undefined);
  const cg = fetch(COINGECKO_PRICE, { cache: "no-store" })
    .then(async (r) => (r.ok ? ((await r.json()) as { hyperliquid?: { usd?: number } }).hyperliquid?.usd : undefined))
    .catch(() => undefined);
  const [hyperliquid, coingecko] = await Promise.all([hl, cg]);
  return { hyperliquid, coingecko };
}

export function useHypeUsd() {
  return useQuery({
    queryKey: ["hype-usd"],
    staleTime: 30_000,
    refetchInterval: 60_000,
    retry: 1,
    queryFn: async (): Promise<HypeUsd> => {
      const r = await fetch("/api/hype-usd").catch(() => undefined);
      const j = r?.ok ? ((await r.json()) as { hyperliquid?: number; coingecko?: number }) : {};
      return validateHypeUsd(j.hyperliquid, j.coingecko);
    },
  });
}
