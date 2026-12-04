# Real OAuth setup and checks (MOPSY v2, phase 3)

Social sign-in has two parts:
- **GitHub OAuth:** the real account behind a session.
- **A shared Upstash Redis store:** rate limits and the sign-out denylist, the same on every Vercel instance.

Testing these needs no contract, no factory and no trading. Production stays as it is.

| Where | Purpose | Callback URL | Claims |
|---|---|---|---|
| Local (`next start` on port 3214, fork) | the full real flow: GitHub sign-in, then a wallet proof, a claim authorization and a claim on the fork | `http://localhost:3214/api/social/oauth/github/callback` | yes, on the fork only |
| Vercel preview (pre-launch) | the real flow on Vercel: GitHub sign-in, Upstash-backed sessions and sign-out | `https://<preview alias>/api/social/oauth/github/callback` | no: `SOCIAL_SIGNIN_PREVIEW=1` opens sign-in only |

A GitHub OAuth app accepts one callback host, so each place gets its own app. Production gets a third one later.

## 1. GitHub OAuth apps (you)

Go to github.com → Settings → Developer settings → OAuth Apps → **New OAuth App**. Use the account or organization
that should own them. Create one app per row:

| Field | Local app | Preview app |
|---|---|---|
| Application name | `MOPSY (local test)` | `MOPSY (preview)` |
| Homepage URL | `http://localhost:3214` | `https://<preview alias>` |
| Authorization callback URL | `http://localhost:3214/api/social/oauth/github/callback` | `https://<preview alias>/api/social/oauth/github/callback` |
| Enable Device Flow | off | off |

Then **Generate a new client secret**, and keep the client ID and secret. Never paste them into chat, an issue or a
commit.

**Scopes: none.** The app asks for no scope (public profile only) and uses PKCE (S256). The callback reads
`GET /user` once for the numeric id, then revokes the token.

**Preview alias.** A CLI preview deployment gets a new URL each time, so it is given a fixed alias, for example
`mopsy-oauth-preview.vercel.app` (step 3). Use that alias in the preview app.

## 2. Upstash Redis (you)

Either:
- **Vercel Marketplace:** Vercel → project `modesenyapszn` → Storage → Create → **Upstash for Redis**. Pick a free
  plan and the region nearest the functions (Washington, D.C. `iad1` by default). Connect it to **Preview** only for
  now. Vercel then sets `KV_REST_API_URL` and `KV_REST_API_TOKEN` itself; the app reads either naming.
- **Upstash console** (console.upstash.com → Create database, Regional, same region): copy the REST URL and REST
  token into `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN`.

Check it from your machine without printing the token:

```powershell
cd web
node --env-file=.env.oauth-dev scripts/check-store.mjs
```

It counts against a test key until a third request is refused, then signs out a test session id and reads it back.
Both test keys expire within a minute. It prints `shared store OK at <host>` or what failed.

## 3. Preview deployment (you run these; they need your Vercel login)

Rehearsed locally with the same settings: a `VERCEL=1`, `VERCEL_ENV=preview` pre-launch build, the real GitHub app
and the real Upstash database.
- **Build:** `check:env` passed.
- **Sign-in:** GitHub sign-in worked, `/claim` showed the sign-in-only view, and claims, look-ups and uploads answered
  503.
- **Sign-out:** it wrote its record to Upstash.

Production isn't touched by any step below: none uses `--prod`, and every variable is scoped to **Preview**.

**3.1 Pick the fixed address.** For example `mopsy-oauth-preview.vercel.app`. If step 3.6 says it is taken, pick
another and update the OAuth app's two URLs to match.

**3.2 Create the preview OAuth app** (section 1, "Preview app" column, with that address). Keep its client ID and
secret ready; you'll paste each one into a prompt.

**3.3 Sign in to Vercel and link a clean copy of the branch:**

```powershell
npx vercel@latest login
```

```powershell
$d = "$env:TEMP\mopsy-preview"; Remove-Item -Recurse -Force $d -ErrorAction SilentlyContinue; New-Item -ItemType Directory $d | Out-Null; git archive --format=tar origin/feat/v2-oauth-phase3 | tar -x -C $d; cd $d
```

```powershell
npx vercel@latest link --project modesenyapszn
```

**3.4 Preview-only variables.** Run each command. When asked for a Git branch, leave it empty: the repository isn't
connected, so the value applies to all previews. Values go in at the prompt (the session secret
is generated and piped straight in), so none is shown or saved in your shell history.

```powershell
npx vercel@latest env add SOCIAL_SIGNIN_PREVIEW preview
```

(type `1` at the prompt)

```powershell
node -e "process.stdout.write(require('crypto').randomBytes(48).toString('base64'))" | npx vercel@latest env add SOCIAL_SESSION_SECRET preview
```

```powershell
npx vercel@latest env add GITHUB_CLIENT_ID preview
```

```powershell
npx vercel@latest env add GITHUB_CLIENT_SECRET preview
```

```powershell
npx vercel@latest env add UPSTASH_REDIS_REST_URL preview
```

```powershell
npx vercel@latest env add UPSTASH_REDIS_REST_TOKEN preview
```

**What to paste where:**
- The two GitHub values come from the **preview** OAuth app, not the local one.
- The two Upstash values can be the database you already tested.
  - Surrounding quotes and spaces are ignored, and `check:env` fails the build on a malformed URL or token.
  - Production should get its own database later.
- `MOPSY_PRELAUNCH=1` is already set for Preview.

Leave unset:
- `ATTESTER_PRIVATE_KEY`, because claims stay closed;
- `NEXT_PUBLIC_FACTORY`, so there's no trading;
- every `X_*` variable, because X is deferred.

Check two project settings in Vercel → `modesenyapszn` → Settings:
- **Environment Variables:** "Automatically expose System Environment Variables" must stay **on** (the default). The
  production refusal and the shared-store requirement read `VERCEL` and `VERCEL_ENV`.
- **Deployment Protection:** Vercel Authentication must cover **Preview** deployments.

**3.5 Deploy a preview** (never `--prod`):

```powershell
npx vercel@latest deploy
```

**3.6 Give it the fixed address**, using the deployment URL the last command printed:

```powershell
npx vercel@latest alias set <deployment URL> mopsy-oauth-preview.vercel.app
```

**Safety checks:**
- Deployment Protection keeps the preview behind your Vercel login.
- `check:env` fails the build if `SOCIAL_SIGNIN_PREVIEW` is ever set for Production.
- `check:env` also fails a Vercel build that has social settings but no shared store.

**3.7 Verify** (section 4, "Preview"). Sign-in is on **`/claim`** (footer link "Claim social fees"). The Create
page's GitHub/X look-up stays closed on a pre-launch site ("Social recipients open when MOPSY is live"), and that is
expected.

If `/claim` says "Sign-in can't be checked right now" after you sign in, the preview can't reach the shared store.
The server logs one line with the reason, never a value:

```powershell
npx vercel@latest logs https://mopsy-oauth-preview.vercel.app
```

Look for a line starting `[social store]`.
- `(401)`: wrong token.
- `fetch failed`: wrong URL or host.

Then re-add that variable and redeploy (3.5–3.6). Variables apply only to deployments made after they change. Afterwards, you can remove the preview variables with
`npx vercel@latest env rm NAME preview`. Nothing has to be undone in production.

## 4. Checks once a credential is in place

**Local, full flow.** Put the local app's `GITHUB_CLIENT_ID` and `GITHUB_CLIENT_SECRET` in `web/.env.oauth-dev`.
`.env*` is Git-ignored. Then:
1. Start the fork and the app on port 3214 with that file (e2e/README.md).
2. Launch on the fork a token whose creator side pays your real GitHub numeric id, trade it, and distribute.
3. On `http://localhost:3214/claim`, **Sign in with GitHub**. You type your own password at github.com.
4. Check:
   - the page shows your handle and numeric id;
   - a wallet proof from a fork test wallet gets an authorization for exactly that id and wallet;
   - the claim pays it on the fork;
   - signing out makes `/api/social/session` return no session, and `claim-auth` returns 401.

**Preview.** On `https://mopsy-oauth-preview.vercel.app/claim`, after the Vercel login:
1. Sign in with GitHub. The sign-in-only notice and your numeric id should show.
2. Sign out. `/api/social/session` should then report no session.
3. Check the site still says MOPSY isn't live.
4. Check that `/api/social/claim-auth` and `/api/social/resolve` answer 503.

**Automated (fork), `web/e2e/social-hardening.spec.ts`:**
- **OAuth start:** PKCE S256, a fresh state, and `__Host-` Lax state cookie flags.
- **Invalid callbacks:** a missing, mismatched, other-provider, expired or forged state; a cancel; an unknown
  provider. None sets a session, and each clears the state cookie and shows fixed text.
- **Sessions:** expired, tampered, missing an id, signed with another secret, unknown provider, other-site requests,
  and a revoked cookie replayed.
- **Replay:** an authorization pays once, to its wallet only, and a twin from another tab is refused.
- **Store outage:** every session and claim route answers 503 and never fails open.

## X (deferred)

The X OAuth 2.0 (PKCE) code is unchanged and unit-tested. Live X testing waits for X API credentials:
- `X_CLIENT_ID` and `X_CLIENT_SECRET` from a "Web App" (confidential client);
- callback `https://<host>/api/social/oauth/x/callback`;
- scopes `users.read tweet.read`;
- `X_BEARER_TOKEN` on a plan that allows user lookups.
