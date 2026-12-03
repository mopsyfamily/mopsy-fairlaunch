/** Who is signed in for claiming (provider, numeric id, current handle), and sign-out. */
import { cookie, SESSION_COOKIE } from "@/lib/server/social";
import { isHttps, json, oauthConfig, sameOrigin, session, socialReady } from "@/lib/server/http";

export async function GET(request: Request) {
  const ready = socialReady();
  const origin = new URL(request.url).origin;
  const providers = ready.ok ? { github: !!oauthConfig("github", origin), x: !!oauthConfig("x", origin) } : { github: false, x: false };
  const s = ready.ok ? session(request) : undefined;
  return json(200, { ready: ready.ok, notice: ready.ok ? undefined : ready.error, providers, session: s ?? null });
}

export async function DELETE(request: Request) {
  if (!sameOrigin(request)) return json(403, { error: "Sign-out comes from this site only." });
  return json(200, { ok: true }, { "Set-Cookie": cookie(SESSION_COOKIE, "", 0, isHttps(request)) });
}
