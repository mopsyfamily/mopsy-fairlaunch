/** Who is signed in for claiming (provider, numeric id, current handle), and sign-out (revoked server-side). */
import { cookie, SESSION_COOKIE } from "@/lib/server/social";
import { isHttps, json, logStoreError, now, oauthConfig, sameOrigin, sealedSession, session, signinReady, socialReady, store } from "@/lib/server/http";

export async function GET(request: Request) {
  const ready = signinReady();
  const origin = new URL(request.url).origin;
  const providers = ready.ok ? { github: !!oauthConfig("github", origin), x: !!oauthConfig("x", origin) } : { github: false, x: false };
  let s;
  try {
    s = ready.ok ? await session(request) : undefined;
  } catch (e) {
    logStoreError("session check", e);
    return json(503, { error: "Sign-in can't be checked right now. Try again in a moment." });
  }
  return json(200, {
    ready: ready.ok,
    claims: socialReady().ok, // false on a sign-in preview: sign-in works, claims don't
    notice: ready.ok ? undefined : ready.error,
    providers,
    session: s ? { provider: s.provider, id: s.id, login: s.login } : null,
  });
}

/** Clears the cookie and puts the session on the denylist until it would have expired, so a copy stops working too. */
export async function DELETE(request: Request) {
  if (!sameOrigin(request)) return json(403, { error: "Sign-out comes from this site only." });
  const clear = { "Set-Cookie": cookie(SESSION_COOKIE, "", 0, isHttps(request), "Strict") };
  const s = sealedSession(request);
  if (!s) return json(200, { ok: true }, clear);
  try {
    if (!store) throw new Error("no store");
    await store.revoke(s.sid, s.exp - now());
    return json(200, { ok: true }, clear);
  } catch (e) {
    logStoreError("sign-out", e);
    return json(503, { error: "Signed out in this browser, but the session couldn't be revoked everywhere. Try again." }, clear);
  }
}
