/**
 * The provider sends the browser back here. The state must match the signed cookie set at the start (same provider,
 * not expired), else the sign-in is refused. On success the session cookie names the account by its numeric id.
 * Either way the browser lands on /claim, with a plain-language error when something failed.
 */
import { completeOAuth, cookie, cookieName, newSessionId, readCookie, seal, SESSION_COOKIE, SESSION_SECONDS, STATE_COOKIE, unseal } from "@/lib/server/social";
import { isHttps, now, oauthConfig, providerParam, socialReady } from "@/lib/server/http";
import { SIGNIN_ERRORS } from "@/lib/social";

/** A known message → its code; anything else → "failed". The page maps codes back to fixed text. */
const codeOf = (message: string) => Object.entries(SIGNIN_ERRORS).find(([, m]) => m === message)?.[0] ?? "failed";

type State = { provider: string; state: string; verifier: string };

export async function GET(request: Request, ctx: { params: Promise<{ provider: string }> }) {
  const url = new URL(request.url);
  const secure = isHttps(request);
  const back = (error?: string, session?: string) => {
    const to = new URL("/claim", url.origin);
    if (error) to.searchParams.set("error", codeOf(error));
    const headers = new Headers({ Location: to.toString(), "Cache-Control": "no-store" });
    headers.append("Set-Cookie", cookie(STATE_COOKIE, "", 0, secure)); // one use only
    // Strict: only this site's own requests carry the session (the claim page reads it with a same-site fetch).
    if (session) headers.append("Set-Cookie", cookie(SESSION_COOKIE, session, SESSION_SECONDS, secure, "Strict"));
    return new Response(null, { status: 302, headers });
  };

  const ready = socialReady();
  if (!ready.ok) return back(SIGNIN_ERRORS.unavailable);
  const provider = providerParam((await ctx.params).provider);
  const cfg = provider && oauthConfig(provider, url.origin);
  if (!provider || !cfg) return back("Sign-in with this provider isn't set up on this site yet.");
  if (url.searchParams.get("error")) return back("The sign-in was cancelled or refused.");

  const secret = process.env.SOCIAL_SESSION_SECRET!;
  const st = unseal<State>(readCookie(request.headers.get("cookie"), cookieName(STATE_COOKIE, secure)), secret, now());
  const given = url.searchParams.get("state");
  if (!st || st.provider !== provider || !given || given !== st.state) return back("The sign-in expired or didn't start here. Try again.");

  const r = await completeOAuth(provider, url.searchParams.get("code") ?? "", st.verifier, cfg);
  if (!r.ok) return back(r.error);
  return back(undefined, seal({ provider, id: r.id, login: r.login, sid: newSessionId() }, secret, now() + SESSION_SECONDS));
}
