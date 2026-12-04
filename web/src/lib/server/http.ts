// Shared plumbing for the social API routes. Server-only: reads secrets from the environment, never exports them.
import { createPublicClient, fallback, http, type Address } from "viem";
import { chain, FACTORY, RPCS } from "@/lib/chain";
import { RateLimiter } from "@/lib/image";
import { isProvider, type ProviderName } from "@/lib/social";
import { readCookie, SESSION_COOKIE, unseal, type OAuthConfig, type Session } from "./social";

export const json = (status: number, body: object, extra: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store", ...extra } });

export const now = () => Math.floor(Date.now() / 1000);

/** Off on the pre-launch site, and until the server has what it needs. Says which, never the values. */
export function socialReady(): { ok: true } | { ok: false; error: string } {
  if (process.env.MOPSY_PRELAUNCH === "1" || !FACTORY) return { ok: false, error: "Social fee claims open when MOPSY is live." };
  if ((process.env.SOCIAL_SESSION_SECRET ?? "").length < 32) return { ok: false, error: "Social sign-in isn't set up on this site yet." };
  return { ok: true };
}

export function oauthConfig(provider: ProviderName, origin: string): OAuthConfig | undefined {
  const [id, secret] = provider === "github" ? [process.env.GITHUB_CLIENT_ID, process.env.GITHUB_CLIENT_SECRET] : [process.env.X_CLIENT_ID, process.env.X_CLIENT_SECRET];
  if (!id || !secret) return undefined;
  return { clientId: id, clientSecret: secret, redirectUri: `${origin}/api/social/oauth/${provider}/callback` };
}

export const providerKeys = () => ({ githubToken: process.env.GITHUB_TOKEN || undefined, xBearer: process.env.X_BEARER_TOKEN || undefined });

export function providerParam(v: string | null | undefined): ProviderName | undefined {
  return isProvider(v) ? v : undefined;
}

/** Same-origin requests only: these routes serve this site's pages, nobody else's. */
export function sameOrigin(request: Request): boolean {
  const origin = request.headers.get("origin");
  if (!origin) return request.headers.get("sec-fetch-site") === "same-origin";
  try {
    return new URL(origin).host === new URL(request.url).host;
  } catch {
    return false;
  }
}

/** The client's IP as the platform saw it. The left-most X-Forwarded-For entry is whatever the client sent, so it is
 *  used only as a last resort, and then the right-most entry (the one our proxy appended). */
export function clientIp(request: Request) {
  const h = request.headers;
  const xff = h.get("x-forwarded-for")?.split(",").map((s) => s.trim()).filter(Boolean);
  return (h.get("x-vercel-forwarded-for")?.split(",")[0] ?? h.get("x-real-ip") ?? xff?.at(-1) ?? "unknown").trim();
}

export function session(request: Request): Session | undefined {
  const s = unseal<Session>(readCookie(request.headers.get("cookie"), SESSION_COOKIE), process.env.SOCIAL_SESSION_SECRET ?? "", now());
  return s && isProvider(s.provider) && typeof s.id === "string" && typeof s.login === "string" ? { provider: s.provider, id: s.id, login: s.login } : undefined;
}

/** Secure cookies always in production, even if TLS ends at a proxy and the request reaches us as http. */
export const isHttps = (request: Request) => process.env.NODE_ENV === "production" || new URL(request.url).protocol === "https:";

/** Chain reads for the server: the same endpoints and failover as the site. */
export const server = createPublicClient({
  chain,
  transport: fallback(RPCS.map((u) => http(u, { timeout: 10_000, retryCount: 1 }))),
});

export const factoryAddress = FACTORY as Address | undefined;

export const resolveLimiter = new RateLimiter(Number(process.env.SOCIAL_RESOLVE_PER_HOUR ?? 120), Number(process.env.SOCIAL_RESOLVE_TOTAL_PER_HOUR ?? 3_000), 3_600_000);
// Claim authorizations need a signed-in account, so there is no site-wide cap: one would let a few accounts lock
// everyone out. Each account and each IP has its own budget.
export const authAccountLimiter = new RateLimiter(Number(process.env.SOCIAL_AUTH_PER_HOUR ?? 30), Infinity, 3_600_000);
export const authIpLimiter = new RateLimiter(Number(process.env.SOCIAL_AUTH_PER_HOUR ?? 30), Infinity, 3_600_000);
