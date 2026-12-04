// Server-only half of social fee claims: signed cookies, OAuth with GitHub and X, and provider look-ups.
// Plain functions with the network passed in, so every failure path is unit-tested (scripts/social.test.mjs).
// Imports nothing from the app (no "@/" paths), so Node can run it directly in tests.
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { normalizeHandle, parseUserId, type ProviderName } from "../social.ts";

type Fetch = typeof fetch;
const b64u = (b: Buffer | string) => Buffer.from(b).toString("base64url");

// ───────────── signed, expiring cookie values ─────────────

/** `payload` as base64url JSON plus an HMAC-SHA256 tag. Expires at `exp` (unix seconds). */
export function seal(payload: Record<string, unknown>, secret: string, exp: number): string {
  if (!secret || secret.length < 32) throw new Error("session secret missing or shorter than 32 characters");
  const body = b64u(JSON.stringify({ ...payload, exp }));
  return `${body}.${createHmac("sha256", secret).update(body).digest("base64url")}`;
}

/** The payload, or undefined when the tag is wrong, the value is malformed or it has expired. */
export function unseal<T extends Record<string, unknown>>(value: string | undefined, secret: string, now: number): (T & { exp: number }) | undefined {
  if (!value || !secret || secret.length < 32) return undefined;
  const [body, tag, extra] = value.split(".");
  if (!body || !tag || extra !== undefined) return undefined;
  const want = createHmac("sha256", secret).update(body).digest();
  const got = Buffer.from(tag, "base64url");
  if (got.length !== want.length || !timingSafeEqual(got, want)) return undefined;
  try {
    const p = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
    return typeof p?.exp === "number" && p.exp > now ? p : undefined;
  } catch {
    return undefined;
  }
}

export function readCookie(header: string | null, name: string): string | undefined {
  for (const part of (header ?? "").split(";")) {
    const i = part.indexOf("=");
    if (i > 0 && part.slice(0, i).trim() === name) return decodeURIComponent(part.slice(i + 1).trim());
  }
  return undefined;
}

/** Over HTTPS the `__Host-` prefix makes the browser refuse the cookie unless it is Secure, host-only and Path=/. */
export const cookieName = (base: string, secure: boolean) => (secure ? `__Host-${base}` : base);

export function cookie(base: string, value: string, maxAge: number, secure: boolean, sameSite: "Lax" | "Strict" = "Lax") {
  return `${cookieName(base, secure)}=${encodeURIComponent(value)}; Path=/; HttpOnly; SameSite=${sameSite}; Max-Age=${maxAge}${secure ? "; Secure" : ""}`;
}

export const SESSION_COOKIE = "mopsy_social";
export const STATE_COOKIE = "mopsy_oauth";
export const SESSION_SECONDS = 60 * 60;
export const STATE_SECONDS = 10 * 60;

/** `sid` names the session so sign-out can revoke it server-side (the store's denylist). */
export type Session = { provider: ProviderName; id: string; login: string; sid: string };
export const newSessionId = () => b64u(randomBytes(16));

// ───────────── OAuth ─────────────

export type OAuthConfig = { clientId: string; clientSecret: string; redirectUri: string };

export function newState() {
  const verifier = b64u(randomBytes(32));
  return { state: b64u(randomBytes(24)), verifier, challenge: b64u(createHash("sha256").update(verifier).digest()) };
}

/** Where to send the browser. GitHub: web flow, no scopes (public profile only). Both use PKCE (S256). */
export function authorizeUrl(provider: ProviderName, cfg: OAuthConfig, s: { state: string; challenge: string }) {
  if (provider === "github") {
    const u = new URL("https://github.com/login/oauth/authorize");
    u.search = new URLSearchParams({
      client_id: cfg.clientId,
      redirect_uri: cfg.redirectUri,
      state: s.state,
      scope: "",
      allow_signup: "false",
      code_challenge: s.challenge,
      code_challenge_method: "S256",
    }).toString();
    return u.toString();
  }
  const u = new URL("https://x.com/i/oauth2/authorize");
  u.search = new URLSearchParams({
    response_type: "code",
    client_id: cfg.clientId,
    redirect_uri: cfg.redirectUri,
    scope: "users.read tweet.read",
    state: s.state,
    code_challenge: s.challenge,
    code_challenge_method: "S256",
  }).toString();
  return u.toString();
}

export type OAuthResult = { ok: true; id: string; login: string } | { ok: false; error: string };

async function jsonOf(res: Response) {
  try {
    return await res.json();
  } catch {
    return undefined;
  }
}

/** Code → access token → the signed-in user's immutable id and current handle. The token is used once and dropped. */
export async function completeOAuth(provider: ProviderName, code: string, verifier: string, cfg: OAuthConfig, f: Fetch = fetch): Promise<OAuthResult> {
  if (!code) return { ok: false, error: "The sign-in was cancelled or refused." };
  let token: string | undefined;
  try {
    if (provider === "github") {
      const r = await f("https://github.com/login/oauth/access_token", {
        method: "POST",
        headers: { Accept: "application/json", "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ client_id: cfg.clientId, client_secret: cfg.clientSecret, code, redirect_uri: cfg.redirectUri, code_verifier: verifier }),
      });
      const j = await jsonOf(r);
      token = r.ok && typeof j?.access_token === "string" ? j.access_token : undefined;
    } else {
      const r = await f("https://api.x.com/2/oauth2/token", {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          Authorization: `Basic ${Buffer.from(`${cfg.clientId}:${cfg.clientSecret}`).toString("base64")}`,
        },
        body: new URLSearchParams({ code, grant_type: "authorization_code", redirect_uri: cfg.redirectUri, code_verifier: verifier }),
      });
      const j = await jsonOf(r);
      token = r.ok && typeof j?.access_token === "string" ? j.access_token : undefined;
    }
    if (!token) return { ok: false, error: "The provider refused the sign-in. Try again." };

    const me =
      provider === "github"
        ? await f("https://api.github.com/user", { headers: { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json", "User-Agent": "mopsy-fairlaunch" } })
        : await f("https://api.x.com/2/users/me", { headers: { Authorization: `Bearer ${token}` } });
    const j = await jsonOf(me);
    await revokeToken(provider, token, cfg, f);
    if (!me.ok) return { ok: false, error: me.status === 403 ? "The provider says this account is restricted or suspended." : "Couldn't read your account from the provider." };
    const u = provider === "github" ? j : j?.data;
    const id = parseUserId(u?.id);
    const login = provider === "github" ? u?.login : u?.username;
    if (!id || typeof login !== "string") return { ok: false, error: "The provider returned an account without a usable id." };
    if (provider === "github" && u?.type && u.type !== "User") return { ok: false, error: "Only personal GitHub accounts can claim." };
    return { ok: true, id: id.toString(), login };
  } catch {
    return { ok: false, error: "Couldn't reach the provider. Try again." };
  }
}

/** Best effort: the token was needed for one read, so it shouldn't outlive the request at the provider. */
async function revokeToken(provider: ProviderName, token: string, cfg: OAuthConfig, f: Fetch) {
  const basic = `Basic ${Buffer.from(`${cfg.clientId}:${cfg.clientSecret}`).toString("base64")}`;
  try {
    if (provider === "github")
      await f(`https://api.github.com/applications/${encodeURIComponent(cfg.clientId)}/token`, {
        method: "DELETE",
        headers: { Authorization: basic, Accept: "application/vnd.github+json", "User-Agent": "mopsy-fairlaunch", "Content-Type": "application/json" },
        body: JSON.stringify({ access_token: token }),
      });
    else
      await f("https://api.x.com/2/oauth2/revoke", {
        method: "POST",
        headers: { Authorization: basic, "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ token, token_type_hint: "access_token" }),
      });
  } catch {
    // An unrevoked token still expires on its own, and the sign-in shouldn't fail over it.
  }
}

// ───────────── handle → id (the launch wizard) ─────────────

export type Resolved =
  | { ok: true; id: string; login: string; name?: string }
  | { ok: false; status: number; error: string };

/**
 * Looks a handle up and returns the account's numeric id: what the launch records. Refuses accounts nobody could ever
 * sign in with (GitHub organizations), and says plainly when an account is missing, suspended or the provider is down.
 */
export async function resolveHandle(provider: ProviderName, raw: string, keys: { githubToken?: string; xBearer?: string }, f: Fetch = fetch): Promise<Resolved> {
  const handle = normalizeHandle(provider, raw);
  if (!handle) return { ok: false, status: 400, error: provider === "github" ? "That isn't a GitHub username." : "That isn't an X username." };
  try {
    if (provider === "github") {
      const r = await f(`https://api.github.com/users/${encodeURIComponent(handle)}`, {
        headers: { Accept: "application/vnd.github+json", "User-Agent": "mopsy-fairlaunch", ...(keys.githubToken ? { Authorization: `Bearer ${keys.githubToken}` } : {}) },
      });
      if (r.status === 404) return { ok: false, status: 404, error: "No GitHub account has that username." };
      if (r.status === 403 || r.status === 429) return { ok: false, status: 503, error: "GitHub is limiting look-ups right now. Try again in a minute." };
      if (!r.ok) return { ok: false, status: 503, error: "GitHub is unavailable right now. Try again." };
      const j = await jsonOf(r);
      const id = parseUserId(j?.id);
      if (!id || typeof j?.login !== "string") return { ok: false, status: 502, error: "GitHub returned an account without a usable id." };
      if (j.type !== "User") return { ok: false, status: 422, error: "That's a GitHub organization. Only personal accounts can sign in to claim." };
      return { ok: true, id: id.toString(), login: j.login, name: typeof j.name === "string" ? j.name : undefined };
    }
    if (!keys.xBearer) return { ok: false, status: 503, error: "X look-ups aren't set up on this site yet." };
    const r = await f(`https://api.x.com/2/users/by/username/${encodeURIComponent(handle)}`, { headers: { Authorization: `Bearer ${keys.xBearer}` } });
    if (r.status === 429) return { ok: false, status: 503, error: "X is limiting look-ups right now. Try again in a minute." };
    if (!r.ok) return { ok: false, status: 503, error: "X is unavailable right now. Try again." };
    const j = await jsonOf(r);
    const err = Array.isArray(j?.errors) ? j.errors[0] : undefined;
    if (!j?.data) {
      const text = `${err?.title ?? ""} ${err?.detail ?? ""}`.toLowerCase();
      if (text.includes("suspend")) return { ok: false, status: 422, error: "That X account is suspended, so nobody could sign in to claim." };
      return { ok: false, status: 404, error: "No X account has that username." };
    }
    const id = parseUserId(j.data.id);
    if (!id || typeof j.data.username !== "string") return { ok: false, status: 502, error: "X returned an account without a usable id." };
    return { ok: true, id: id.toString(), login: j.data.username, name: typeof j.data.name === "string" ? j.data.name : undefined };
  } catch {
    return { ok: false, status: 503, error: "Couldn't reach the provider. Try again." };
  }
}

/** The handle an id has now (accounts get renamed). Best effort: undefined when it can't be told. */
export async function currentHandle(provider: ProviderName, id: string, keys: { githubToken?: string; xBearer?: string }, f: Fetch = fetch): Promise<string | undefined> {
  try {
    const r =
      provider === "github"
        ? await f(`https://api.github.com/user/${id}`, { headers: { Accept: "application/vnd.github+json", "User-Agent": "mopsy-fairlaunch", ...(keys.githubToken ? { Authorization: `Bearer ${keys.githubToken}` } : {}) } })
        : keys.xBearer
          ? await f(`https://api.x.com/2/users/${id}`, { headers: { Authorization: `Bearer ${keys.xBearer}` } })
          : undefined;
    if (!r?.ok) return undefined;
    const j = await jsonOf(r);
    const h = provider === "github" ? j?.login : j?.data?.username;
    return typeof h === "string" ? h : undefined;
  } catch {
    return undefined;
  }
}
