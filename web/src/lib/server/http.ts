// Shared plumbing for the social API routes. Server-only: reads secrets from the environment, never exports them.
import { createPublicClient, fallback, http, type Address } from "viem";
import { chain, FACTORY, RPCS } from "@/lib/chain";
import { enabledProviders, isProvider, type ProviderName } from "@/lib/social";
import { cookieName, readCookie, SESSION_COOKIE, unseal, type OAuthConfig, type Session } from "./social";
import { storeErrorReason, storeFromEnv } from "./store";

export const json = (status: number, body: object, extra: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store", ...extra } });

export const now = () => Math.floor(Date.now() / 1000);

type Ready = { ok: true } | { ok: false; error: string };
const live = () => process.env.MOPSY_PRELAUNCH !== "1" && !!FACTORY;

/**
 * Sign-in testing on a pre-launch preview: SOCIAL_SIGNIN_PREVIEW=1 opens sign-in, session and sign-out only. Never on
 * Vercel production (check:env refuses it there too); claims stay closed until MOPSY is live.
 */
export const signinPreview = () => process.env.SOCIAL_SIGNIN_PREVIEW === "1" && process.env.VERCEL_ENV !== "production";

function configured(): Ready {
  if ((process.env.SOCIAL_SESSION_SECRET ?? "").length < 32) return { ok: false, error: "Social sign-in isn't set up on this site yet." };
  if (!store) return { ok: false, error: "Social sign-in isn't set up on this site yet." }; // on Vercel: no shared store
  return { ok: true };
}

/** Claims (and everything else social): off on the pre-launch site and until the server has what it needs. */
export function socialReady(): Ready {
  return live() ? configured() : { ok: false, error: "Social fee claims open when MOPSY is live." };
}

/** Sign-in, session and sign-out: when claims are open, or on a sign-in preview. */
export function signinReady(): Ready {
  return live() || signinPreview() ? configured() : { ok: false, error: "Social fee claims open when MOPSY is live." };
}

export function oauthConfig(provider: ProviderName, origin: string): OAuthConfig | undefined {
  if (!enabledProviders().includes(provider)) return undefined;
  const [id, secret] = provider === "github" ? [process.env.GITHUB_CLIENT_ID, process.env.GITHUB_CLIENT_SECRET] : [process.env.X_CLIENT_ID, process.env.X_CLIENT_SECRET];
  if (!id || !secret) return undefined;
  return { clientId: id, clientSecret: secret, redirectUri: `${origin}/api/social/oauth/${provider}/callback` };
}

export const providerKeys = () => ({ githubToken: process.env.GITHUB_TOKEN || undefined, xBearer: process.env.X_BEARER_TOKEN || undefined });

/** A provider named in a request, if it is one this site has turned on (X is off by default). */
export function providerParam(v: string | null | undefined): ProviderName | undefined {
  return isProvider(v) && enabledProviders().includes(v) ? v : undefined;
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

/** The signed session cookie's contents, unless it is forged, expired or malformed. Doesn't consult the denylist. */
export function sealedSession(request: Request): (Session & { exp: number }) | undefined {
  const s = unseal<Session>(readCookie(request.headers.get("cookie"), cookieName(SESSION_COOKIE, isHttps(request))), process.env.SOCIAL_SESSION_SECRET ?? "", now());
  return s && isProvider(s.provider) && typeof s.id === "string" && typeof s.login === "string" && typeof s.sid === "string" && s.sid.length >= 16
    ? { provider: s.provider, id: s.id, login: s.login, sid: s.sid, exp: s.exp }
    : undefined;
}

/** The signed-in account, unless the session was signed out. Throws when the store can't be read (callers answer 503). */
export async function session(request: Request): Promise<Session | undefined> {
  const s = sealedSession(request);
  if (!s || !store || (await store.revoked(s.sid))) return undefined;
  return { provider: s.provider, id: s.id, login: s.login, sid: s.sid };
}

/** Secure cookies always in production, even if TLS ends at a proxy and the request reaches us as http. */
export const isHttps = (request: Request) => process.env.NODE_ENV === "production" || new URL(request.url).protocol === "https:";

/** Chain reads for the server: the same endpoints and failover as the site. */
export const server = createPublicClient({
  chain,
  transport: fallback(RPCS.map((u) => http(u, { timeout: 10_000, retryCount: 1 }))),
});

export const factoryAddress = FACTORY as Address | undefined;

/** One server log line when the shared store fails: where, and a reason with no values in it (storeErrorReason). */
export const logStoreError = (where: string, e: unknown) => console.error(`[social store] ${where} failed: ${storeErrorReason(e)}`);

/** Shared by every instance on Vercel (Upstash / KV); undefined there without one. */
export const store = storeFromEnv();

const HOUR = 3_600;
const n = (v: string | undefined, d: number) => Number(v ?? d);
export const LIMITS = {
  // Handle look-ups spend the provider's API quota, so they also have a site-wide cap.
  lookup: (ip: string): [string, number][] => [
    [`lookup:ip:${ip}`, n(process.env.SOCIAL_RESOLVE_PER_HOUR, 120)],
    ["lookup:all", n(process.env.SOCIAL_RESOLVE_TOTAL_PER_HOUR, 3_000)],
  ],
  // Claim authorizations need a signed-in account, so there is no site-wide cap: one would let a few accounts lock
  // everyone out. Each account and each IP has its own budget.
  claim: (account: string, ip: string): [string, number][] => [
    [`claim:acct:${account}`, n(process.env.SOCIAL_AUTH_PER_HOUR, 30)],
    [`claim:ip:${ip}`, n(process.env.SOCIAL_AUTH_PER_HOUR, 30)],
  ],
};

/** A 429 (or a 503 when the store is missing or down), or undefined when every budget still has room. */
export async function limit(keys: [string, number][], message: string): Promise<Response | undefined> {
  if (!store) return json(503, { error: "This site's rate limiting isn't set up yet." });
  try {
    for (const [key, max] of keys) {
      const r = await store.hit(key, max, HOUR);
      if (!r.ok) return json(429, { error: message }, { "Retry-After": String(r.retryAfterSec) });
    }
    return undefined;
  } catch (e) {
    logStoreError("rate limit", e);
    return json(503, { error: "This site's rate limiting is unavailable. Try again in a moment." });
  }
}
