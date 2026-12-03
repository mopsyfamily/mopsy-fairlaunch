/**
 * Starts sign-in with GitHub or X: a fresh state (and PKCE verifier for X) goes into a short-lived signed cookie,
 * then the browser goes to the provider. Only the public profile is requested; MOPSY never posts or reads messages.
 */
import { authorizeUrl, cookie, newState, seal, STATE_COOKIE, STATE_SECONDS } from "@/lib/server/social";
import { isHttps, json, now, oauthConfig, providerParam, socialReady } from "@/lib/server/http";

export async function GET(request: Request, ctx: { params: Promise<{ provider: string }> }) {
  const ready = socialReady();
  if (!ready.ok) return json(503, { error: ready.error });
  const provider = providerParam((await ctx.params).provider);
  if (!provider) return json(404, { error: "Unknown provider." });
  const origin = new URL(request.url).origin;
  const cfg = oauthConfig(provider, origin);
  if (!cfg) return json(503, { error: "Sign-in with this provider isn't set up on this site yet." });
  const s = newState();
  const value = seal({ provider, state: s.state, verifier: s.verifier }, process.env.SOCIAL_SESSION_SECRET!, now() + STATE_SECONDS);
  return new Response(null, {
    status: 302,
    headers: { Location: authorizeUrl(provider, cfg, s), "Set-Cookie": cookie(STATE_COOKIE, value, STATE_SECONDS, isHttps(request)), "Cache-Control": "no-store" },
  });
}
