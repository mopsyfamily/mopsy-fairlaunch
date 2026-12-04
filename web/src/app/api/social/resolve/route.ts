/**
 * Launch wizard: a GitHub or X handle → the account's immutable numeric id, which is what the launch records.
 * GET ?provider=github|x&handle=… · same origin only · rate limited per IP and site-wide (shared store).
 */
import { resolveHandle } from "@/lib/server/social";
import { clientIp, json, limit, LIMITS, providerKeys, providerParam, sameOrigin } from "@/lib/server/http";
import { providerNames } from "@/lib/social";

export async function GET(request: Request) {
  if (process.env.MOPSY_PRELAUNCH === "1") return json(503, { error: "Social recipients open when MOPSY is live." });
  if (!sameOrigin(request)) return json(403, { error: "Look-ups come from this site only." });
  const limited = await limit(LIMITS.lookup(clientIp(request)), "Too many look-ups. Try again later.");
  if (limited) return limited;
  const url = new URL(request.url);
  const provider = providerParam(url.searchParams.get("provider"));
  if (!provider) return json(400, { error: `Choose ${providerNames()}.` });
  const r = await resolveHandle(provider, url.searchParams.get("handle") ?? "", providerKeys());
  return r.ok ? json(200, { provider, id: r.id, login: r.login, name: r.name }) : json(r.status, { error: r.error });
}
