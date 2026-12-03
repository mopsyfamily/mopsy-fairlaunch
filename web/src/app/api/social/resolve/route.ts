/**
 * Launch wizard: a GitHub or X handle → the account's immutable numeric id, which is what the launch records.
 * GET ?provider=github|x&handle=… · same origin only · rate limited per IP and per instance.
 */
import { resolveHandle } from "@/lib/server/social";
import { clientIp, json, providerKeys, providerParam, resolveLimiter, sameOrigin } from "@/lib/server/http";

export async function GET(request: Request) {
  if (process.env.MOPSY_PRELAUNCH === "1") return json(503, { error: "Social recipients open when MOPSY is live." });
  if (!sameOrigin(request)) return json(403, { error: "Look-ups come from this site only." });
  const rl = resolveLimiter.check(clientIp(request));
  if (!rl.ok) return json(429, { error: "Too many look-ups. Try again later." }, { "Retry-After": String(rl.retryAfterSec) });
  const url = new URL(request.url);
  const provider = providerParam(url.searchParams.get("provider"));
  if (!provider) return json(400, { error: "Choose GitHub or X." });
  const r = await resolveHandle(provider, url.searchParams.get("handle") ?? "", providerKeys());
  return r.ok ? json(200, { provider, id: r.id, login: r.login, name: r.name }) : json(r.status, { error: r.error });
}
