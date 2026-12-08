# MOPSY v2 (Dual Launch) go-live checklist

v2 is a **new deployment**: fee vault reused, new social vault, hook, factory (with its bonding curve) and LP locker.
The live v1 factory keeps running unchanged. Every **GO** step needs the owner's explicit written approval; nothing
here has been done. Procedure details: [GO-LIVE.md](GO-LIVE.md) (order and commands), [V2.md](V2.md#deployment)
(v2 inputs and checks), [OAUTH-SETUP.md](OAUTH-SETUP.md), [GO-LIVE-REMAINING.md](GO-LIVE-REMAINING.md) (legal, QA).

## 1. Decisions before anything is sent

- [x] **Audit (decided 2026-12-05 by the owner: go live without one, Direct and Bonding together):** go live without an external audit of the v2 contracts (deferred by the owner), with the residual
      risks below accepted in writing. v2 adds new custody: curve reserves in `BondingCurve` and social balances in
      `SocialFeeVault`. Contracts can't be paused or upgraded.
- [x] **Role wallets (done 2026-12-06, [V2-ROLES-99901.md](V2-ROLES-99901.md); LP_RECIPIENT Safe live and tested)**, each distinct, and who holds each (`DeployChecks` refuses zero, duplicate, deployer, owner,
      treasury and MOPSY addresses):
  - Owner Safe (existing, 2 of 3) and Treasury Safe (existing);
  - `LP_COLLECTOR` (admin wallet that triggers LP-fee collection);
  - `LP_RECIPIENT` (wallet that receives the LP fees);
  - `ATTESTER` (address of the server's attester key).
- [x] **v1 factory (decided 2026-12-06 by the owner: keep it open):** keep it open, or close it to new launches later (a separate GO; not part of this release).

## 2. Deployment (GO #1, SENDS)

- [x] Rehearse on a fork with the real role addresses (`ops/rehearse-mainnet.sh`): must end `REHEARSAL PASSED`
      (passed again 2026-12-06 after the second round of security fixes, with GUARDIAN = Treasury Safe).
- [x] Plan read-only (`Deploy.s.sol` without `--broadcast`): redone 2026-12-06 at commit 0d3d796,
      [V2-ROLES-99901.md](V2-ROLES-99901.md#v2-deployment-plan-read-only-2026-12-06-mainnet-block-18299359-commit-0d3d796).
- [x] Plan review: on 2026-12-06 the owner accepted an independent **agent** review in place of the human review for
      this gate (not a human review, not an external audit): [V2-AGENT-REVIEW-99901.md](V2-AGENT-REVIEW-99901.md).
      The first review was NO-GO (fixes in 32df2c7); the second found no Critical or High, and its fixes are in
      0d3d796, checked by a targeted agent review (no material findings; one Low accepted by the owner). On
      2026-12-06 the owner confirmed all 11 role and signer addresses from their own wallets, and all three backup
      signers passed the offline message check
      ([V2-ROLES-99901.md](V2-ROLES-99901.md#third-backup-signers-prove-each-one-still-opens-offline-r2-5)).
- [x] Right before the broadcast: `R=$R EXPECT_NONCE=1 bash ops/safe-check.sh` on all three Safes exactly as in Check 3 of [V2-PLAN-REVIEW-99901.md](V2-PLAN-REVIEW-99901.md), each ending `PASS`, `exit 0`. Required by the accepted Low (Owner Safe as a guardian
      signer is not refused by the deploy script itself).
- [x] **GO (done 2026-12-06):** deploy from a fresh deployer, then `Verify.s.sol` (`bytecode, wiring and ownership: OK`), commit the
      record, publish sources on the explorer. Factory `0xfB8DE533F6cc442803ff9C37187fc03cB15e07FF`; details in
      [V2-ROLES-99901.md](V2-ROLES-99901.md#v2-deployed-on-mainnet-go-1-2026-12-06).
- [x] Factory runtime size at the deployed commit: 24,091 B (limit 24,576 B).

## 3. Owner reference pricing (bonding launches only)

- [x] **GO (Safe tx, done 2026-12-07, tx `0x002fd295…545b`, expires 2026-12-14 07:54 UTC):** `setRefStartMcap` = $3,000 in WHYPE wei from a validated HYPE/USD price. Until then bonding
      launches revert; Direct launches work. Sent as the Owner Safe ownership proof (replaces the
      no-op C3): values and page in [V2-ROLES-99901.md](V2-ROLES-99901.md#ownership-proof-the-first-setrefstartmcap-prepared-and-simulated-not-sent).
- [ ] Weekly Safe transaction (2 of 3) while bonding is offered: refused when older than 7 days, at most 2x per update,
      at least 24 h between updates. Put it on a calendar with a named signer quorum.
- [ ] Every update reverts launches signed at the old value (the creator loses gas only), so update only when needed.

**Weekly renewal on the local Safe page** (no code change per renewal; the renewal file stays local and git-ignored):

1. `cd ops/safe-ui; npm ci; node prepare-renewal.mjs`. It reads the chain (chain ID, factory code hash and owner,
   Safe owners/threshold/nonce, 24 h cooldown), takes a HYPE/USD price only when Hyperliquid and CoinGecko agree within
   2%, converts $3,000 with the website's `startMcapQuote`, checks the bounds and the 2x limit, and has the Safe confirm
   the transaction hash. It writes `renewal.local.json` and signs or sends nothing. The owner approves the printed value
   and hash before anyone signs.
2. `node server.mjs`, then `http://127.0.0.1:8787/?safe=owner&tx=ref&step=approve1` (signer 1), `approve2` (signer 2),
   `execute` (signer 1). The page trusts nothing in the file: it recomputes the value from the file's price, the call,
   the Safe transaction hash and the payloads, then checks the chain, the factory, the cooldown, the Safe nonce and a
   fresh price (at most 120 s old, sources within 2%, at most 3% from the renewal's price). It checks the price, the
   cooldown and the nonce again right before MetaMask opens, and asks each signer to approve the exact value and hash.
3. If the price has moved more than 3%, rerun step 1 (a new hash, new approvals).

## 4. Website: production OAuth, Upstash, attester (GO #2, production change)

Done 2026-12-07: live on `https://modesenyapszn.vercel.app`; record in [GO2-RUNBOOK-99901.md](GO2-RUNBOOK-99901.md).
The same day the production domain moved to `https://mopsy.family` (section 4b).

- [x] **GitHub OAuth app** for the production origin, callback `https://<site>/api/social/oauth/github/callback`.
      X stays off (deferred).
- [x] **Upstash Redis** (or Vercel KV) connected to Production: `UPSTASH_REDIS_REST_URL` / `_TOKEN`. Without it the
      build fails on Vercel; if it is unreachable, social routes answer 503 (fail closed).
- [x] **Secrets, Production only, never `NEXT_PUBLIC_`:** `SOCIAL_SESSION_SECRET` (48+ random bytes),
      `ATTESTER_PRIVATE_KEY` (its address = the vault's `ATTESTER`), `GITHUB_CLIENT_ID` / `_SECRET`, `PINATA_JWT`.
      The attester key is a hot key that decides who may claim: generate it fresh, store only in Vercel, plan rotation
      (`proposeAttester` + `acceptAttester` after 48 h, Owner Safe; the Treasury Safe can veto) and the emergency
      brake (`pauseClaims`, either Safe; only the Treasury Safe resumes).
- [x] `NEXT_PUBLIC_FACTORY` = the v2 factory; `NEXT_PUBLIC_RPC_URL` = the dedicated RPC.
- [x] `MOPSY_RECORD=../deployments/99901-v2.json` in Production (not secret): `check:env` defaults to the v1 record
      `deployments/99901.json` and refuses the v2 factory without it (checked 2026-12-07: with it, `ok: factory 0xfB8D…07FF`).
- [x] Deploy source: the v2 code is on PR #31 (`prep/v2-go-live`); `main` still has v1. Export the merged `main` (after
      the merge GO) or that branch, never the working copy.
- [ ] Round-trip on a preview with its own callback first (sign in, cancel, sign out then reuse cookie, one claim).
- [x] **GO:** remove `MOPSY_PRELAUNCH` from Production only, then `vercel deploy --prod` from a clean export;
      `check:env` must pass. Rollback: put `MOPSY_PRELAUNCH` back and redeploy.
- [x] Vercel Firewall rate limit on `/api/upload`; check security headers.

## 4b. Production domain `mopsy.family` (done 2026-12-07, owner's GO)

Why: MetaMask's site scanner (`dapp-scanning.api.cx.metamask.io`) rates every subdomain of `vercel.app`,
`netlify.app`, `pages.dev` and `github.io` as `DRAINER` / `CRITICAL` / `BLOCK`, including subdomains that do not
exist, so connecting a wallet on `modesenyapszn.vercel.app` showed "This site shows signs of phishing or
wallet-draining activity". `mopsy.family` is rated `NONE`. The site's content was not the cause: same-origin scripts
only, CSP `connect-src` limited to the RPCs and ipfs.io, and the live deployment was the reviewed one.

- [x] DNS at Namecheap (owner): `A @ 64.29.17.1`, `CNAME www` to Vercel; email forwarding (MX, SPF) kept. No CAA.
- [x] Vercel: `mopsy.family` and `www.mopsy.family` on project `modesenyapszn`; Let's Encrypt certificates for both
      (issued 2026-12-07 10:52 UTC, valid to 2027-03-07).
- [x] Code (PR #33, `d846875`): `vercel.json` redirects `modesenyapszn.vercel.app/*` and `www.mopsy.family/*` to
      `https://mopsy.family/*` (308); metadata base falls back to `mopsy.family`.
- [x] GitHub OAuth app `Ov23liEpWBYZGSsqCkGj` (owner): homepage `https://mopsy.family`, callback
      `https://mopsy.family/api/social/oauth/github/callback`.
- [x] Alchemy allowlist (owner): `mopsy.family` added. Remove `modesenyapszn.vercel.app` (it only redirects now).
- [x] Production: `dpl_3jwsvxvNZ29DC5gkxb5aXfWgHaz2` (staged with `--skip-domain`, then promoted); rollback target
      `dpl_9Bznx6UT5WzpD75RDE9U1pVKPbHy`.
- [x] Smoke checks on `mopsy.family`: every page 200 (unknown 404); 308 from `http://`, `www` and the vercel.app
      domain (path and query kept); HSTS, CSP, X-Frame-Options and the other headers sent; chain reads through Alchemy
      (no fallback); GitHub sign-in as `@mopsyfamily`, sign-out (DELETE 200, session gone, one `mopsy:revoked:*`
      record in Upstash); MetaMask scanner `NONE` for both names.
- Note: Vercel's bot check answers scripted requests to `www.mopsy.family` with a 403 challenge; browsers pass it and
  are redirected.

## 5. Real-wallet smoke tests on production (GO #3, small amounts, SENDS)

MetaMask, Rabby and one phone wallet; the first launches are permanent, so name them honestly.
- [ ] Direct launch: buy and sell in native HYPE and WHYPE; fees and locked position shown.
- [ ] Bonding launch at the shown start market cap; curve buy and sell; the wallet shows an **exact** approval amount
      (not unlimited) and no allowance remains after.
- [ ] Graduation of a small test curve: pool opens, position owned by the locker, trading continues in the pool.
- [ ] GitHub fee recipient: sign in, claim to a wallet; sign out.
- [ ] Keeper (GO #4, [GO-LIVE.md](GO-LIVE.md) §7): fund, enable, first pass in `status.json`.

## 6. Legal (operator only; not legal advice)

- [ ] Operator identity and contact (`NEXT_PUBLIC_LEGAL_CONTACT`), governing law and disputes, eligibility (age,
      restricted countries), privacy rights and retention: see [GO-LIVE-REMAINING.md](GO-LIVE-REMAINING.md) §2.
- [ ] v2 sets session cookies and stores provider account ids: the "no cookies" statement there is v1 only. Review
      `/terms` and `/privacy` for v2 (social sign-in, Upstash, GitHub as a data source) with counsel.

## Residual risks (accepted by going live without an audit)

- **No external audit** of v2; internal reviews only ([FINAL-SECURITY-REVIEW.md](FINAL-SECURITY-REVIEW.md),
  [V2.md](V2.md#security-review-independent-read-only)). After launch the only lever is disallowing WHYPE for new
  launches and deploying a new factory.
- **Attester hot key:** whoever holds it can authorize claims of social balances, at most 20% of what is owed (10
  WHYPE minimum) per rolling 24 h, until paused. The limits bound the loss; they don't remove the trust.
- **Owner Safe trust:** it can make itself attester only after 48 h and only if the Treasury Safe doesn't veto; it sets the bonding reference (bounded: 2x per update, 24 h
  cooldown, creator-side bounds on every launch).
- **Reference freshness:** if the weekly update is missed, bonding launches stop (Direct continues).
- **WHYPE** is an upgradeable external token.
- **Low/informational:** tokens or WHYPE sent to the factory before graduation are burned or go to the protocol vault
  (sender's loss); a pre-graduation pool on another venue skips curve fees; wallets that estimate gas at latest may
  send a launch that then reverts on a repricing (gas only); the start value shown can refresh just before the click;
  Direct-pool trading uses the standard unlimited Permit2 approval.
