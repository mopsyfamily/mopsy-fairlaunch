/**
 * The handle a GitHub or X user id has today (accounts get renamed). Display only: launches and claims use the id.
 * GET ?provider=github|x&id=… · cached briefly.
 */
import { parseUserId } from "@/lib/social";
import { currentHandle } from "@/lib/server/social";
import { clientIp, json, providerKeys, providerParam, resolveLimiter, sameOrigin } from "@/lib/server/http";

export async function GET(request: Request) {
  if (process.env.MOPSY_PRELAUNCH === "1") return json(503, { error: "Social recipients open when MOPSY is live." });
  if (!sameOrigin(request)) return json(403, { error: "Look-ups come from this site only." });
  const rl = resolveLimiter.check(clientIp(request));
  if (!rl.ok) return json(429, { error: "Too many look-ups. Try again later." }, { "Retry-After": String(rl.retryAfterSec) });
  const url = new URL(request.url);
  const provider = providerParam(url.searchParams.get("provider"));
  const id = parseUserId(url.searchParams.get("id"));
  if (!provider || !id) return json(400, { error: "Unknown account." });
  const login = await currentHandle(provider, id.toString(), providerKeys());
  return json(200, { provider, id: id.toString(), login: login ?? null }, { "Cache-Control": "private, max-age=300" });
}
