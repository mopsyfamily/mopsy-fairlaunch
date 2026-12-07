# GO #2 runbook: MOPSY v2 website on Production (prepared 2026-12-07; not run)

Nothing here runs before the owner's explicit GO #2. Every command is typed by the owner in their own PowerShell;
secrets go only into Vercel's own prompts (or a pipe), never into chat, files or Git.

## State before GO #2 (read-only checks, 2026-12-07)

| | |
|---|---|
| Vercel project | `modesenyapszn`, `prj_Z9gtEr5tgJkWg4V14QT9QlbHAwW5`, team `gonzlabs`, root `web`, not connected to Git |
| Production domain | `https://modesenyapszn.vercel.app` (serves the pre-launch build) |
| Source | `main` at `d2f26ee` (PR #31 merged; same tree as `51775c8`; Verify against mainnet: OK, matches the plan) |
| Production env today | `NEXT_PUBLIC_FACTORY` (v1 value), `NEXT_PUBLIC_RPC_URL`, `PINATA_JWT`, `MOPSY_PRELAUNCH` |
| Preview env today | `SOCIAL_SESSION_SECRET`, `SOCIAL_SIGNIN_PREVIEW`, `GITHUB_CLIENT_ID/_SECRET` (preview app), `UPSTASH_REDIS_REST_URL/_TOKEN` (deleted `mopsy-sessions-preview`), `MOPSY_PRELAUNCH` |
| GitHub OAuth (production) | app under `mopsyfamily`, client id `Ov23liEpWBYZGSsqCkGj`, callback `https://modesenyapszn.vercel.app/api/social/oauth/github/callback`, no scopes; secret not generated yet |
| Upstash (production) | `mopsy-prod`, Free, AWS us-east-1, TLS, REST endpoint in the Vercel environment (not recorded here); `check:store` PASS 2026-12-07 |
| Bonding reference | set 2026-12-07 07:54:32 UTC; must be renewed before 2026-12-14 07:54:32 UTC |

Free tier has one Upstash database, so the preview database was deleted. The production store is never given to
Preview (a preview deployment could otherwise reset live rate limits or clear sign-outs). The preview round-trip was
done earlier; the production flow is tested on the unaliased production deployment and then right after promotion.

## The batch (GO #2)

From a clean export of `main` (never the working copy):

```powershell
Remove-Item -Recurse -Force $env:TEMP\mopsy-release -ErrorAction SilentlyContinue; New-Item -ItemType Directory $env:TEMP\mopsy-release | Out-Null
git -C D:\MOPSY-FAIRLAUNCH archive --format=tar -o $env:TEMP\mopsy-release.tar d2f26ee; tar -xf $env:TEMP\mopsy-release.tar -C $env:TEMP\mopsy-release; Set-Location $env:TEMP\mopsy-release
npx vercel@latest link --yes --project modesenyapszn --scope gonzlabs
```

1. Preview: drop the dead store (sign-in on old previews then stays closed):
   `npx vercel@latest env rm UPSTASH_REDIS_REST_URL preview --yes` and `... UPSTASH_REDIS_REST_TOKEN preview --yes`.
2. Production, plain values:
   - `npx vercel@latest env rm NEXT_PUBLIC_FACTORY production --yes`, then
     `npx vercel@latest env add NEXT_PUBLIC_FACTORY production --no-sensitive` = `0xfB8DE533F6cc442803ff9C37187fc03cB15e07FF`
   - `npx vercel@latest env add MOPSY_RECORD production --no-sensitive` = `../deployments/99901-v2.json`
   - `npx vercel@latest env add GITHUB_CLIENT_ID production --sensitive` = `Ov23liEpWBYZGSsqCkGj`
   - `npx vercel@latest env add UPSTASH_REDIS_REST_URL production --sensitive` = the database's REST URL from the Upstash console
3. Production, secrets (typed or pasted only at Vercel's prompt):
   - GitHub: generate the client secret on the OAuth app page, then `npx vercel@latest env add GITHUB_CLIENT_SECRET production --sensitive`.
   - `npx vercel@latest env add UPSTASH_REDIS_REST_TOKEN production --sensitive` (standard token of `mopsy-prod`).
   - Session secret, generated and piped, never shown:
     `node -e "process.stdout.write(require('crypto').randomBytes(48).toString('base64url'))" | npx vercel@latest env add SOCIAL_SESSION_SECRET production --sensitive`
   - Attester (keystore password at the hidden prompt):
     `powershell -NoProfile -ExecutionPolicy Bypass -File D:\MOPSY-FAIRLAUNCH\ops\vercel-attester.ps1`
4. `npx vercel@latest env rm MOPSY_PRELAUNCH production --yes`, then `npx vercel@latest env ls` shows the names only.
5. Build on Production settings **without** the domain: `npx vercel@latest deploy --prod --skip-domain`.
   The build runs `check:env`: it must print `ok: factory 0xfB8D…07FF` and `attester address 0x7A1D…126E`; it also
   proves `../deployments/99901-v2.json` is in the upload. On that deployment URL: home, explore, create (bonding start
   shown in HYPE), token pages load; `/api/hype-usd` answers. (OAuth cannot finish there: its callback is the domain.)
6. **Go live:** `npx vercel@latest promote <deployment URL from step 5>`. Then on `https://modesenyapszn.vercel.app`:
   GitHub sign-in, cancel, sign-out, reuse of the old cookie refused; `curl -sI` shows CSP and HSTS.
7. Vercel Firewall: rate-limit rule on `/api/upload` ([PINATA.md](PINATA.md) section 3).

**Rollback:** `npx vercel@latest rollback` (back to the pre-launch deployment), or `env add MOPSY_PRELAUNCH production`
= `1`, remove `NEXT_PUBLIC_FACTORY`, redeploy. Emergency for claims: `pauseClaims` from either Safe.

Not in GO #2: real-wallet smoke tests and the keeper (GO #3), the public announcement, X sign-in (deferred).
