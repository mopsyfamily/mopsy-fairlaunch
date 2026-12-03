# Remaining before go-live (as of 2026-12-03)

Status:
- **Contracts:** deployed, verified and owned by the Owner Safe ([MAINNET-DEPLOY-99901.md](MAINNET-DEPLOY-99901.md)).
- **Production:** configured but still in pre-launch mode (`MOPSY_PRELAUNCH`), and the build refuses to run in that
  mode.
- **Code:** `main` at `37b22ce`, CI green.

This list replaces the pre-deployment items in [LAUNCH-CHECKLIST.md](LAUNCH-CHECKLIST.md). Every step marked **GO**
needs the owner's explicit written approval.

## 1. Security decision (before any public launch)

The deployed source is tag `v1-audit` (`89b3ab6`); `src/` is unchanged since. The contracts can't be paused or
patched. If a finding turns up after launches start, the only lever is the Owner Safe disallowing WHYPE for **new**
launches, then deploying a new factory. Existing launches stay as they are.

- [ ] **External audit** of `v1-audit` with [audit/README.md](audit/README.md) (scope, invariants, questions,
      internal findings, Slither triage), finished **before the site goes public**.
- [ ] **Or** the decision to go live without one, recorded in `audit/README.md` §10.
- [ ] Written acceptance of the §10 risks, in particular WHYPE's upgrade authority.

## 2. Legal (only the operator can supply these; not legal advice)

The `/terms` and `/privacy` pages describe the site's actual behaviour. They still lack:
- [ ] **The operator's identity:** legal name or entity and address. The pages call the operator "MOPSY". A privacy
      policy normally names the data controller.
- [ ] **A contact:** set `NEXT_PUBLIC_LEGAL_CONTACT` in Vercel Production. Nothing is shown while it's unset. This is a
      production change and needs approval.
- [ ] **Governing law, jurisdiction and dispute resolution:** not included.
- [ ] **Eligibility:** minimum age, and any restricted countries or persons. The Terms only say "where it is lawful
      for you".
- [ ] **Privacy rights and retention:** how to request access or deletion, how long hosting logs are kept, the legal
      basis, and international transfers. Data protection law may require these.
- [ ] Review of both pages by a lawyer in the operator's jurisdiction.

Checked against the code and the live site (2026-12-03):
- **No cookies:** builds and the live site send no `Set-Cookie`.
- **No analytics** package or tracker.
- **Storage:** the stated browser storage, and the 24-hour lifetime of pending transactions.
- **Server functions:** the upload path through the server to Pinata, the per-IP limit held in memory, and the
  server-side price fetch.
- **Fees:** 0.4% of each trade goes to an immutable treasury, plus the 1% pool fee.
- **Locks:** liquidity is locked permanently.
- **Launch terms can't be changed:** the owner's only power is allowing quote assets for **future** launches.

Re-check if any of these change:
- **Cookies:** turning on Vercel Firewall challenges or bot protection can set cookies, so re-check after adding the
  `/api/upload` rule.
- **Providers:** the Privacy page names Alchemy as the dedicated RPC and ipfs.io as the image gateway. Update it if
  `NEXT_PUBLIC_RPC_URL` or `NEXT_PUBLIC_IPFS_GATEWAY` changes.
- **Liability and warranty clauses:** whether they are enforceable depends on the jurisdiction.

## 3. Real-wallet QA

- [x] **Fork run with the real extensions** (MetaMask 13.59, Rabby 0.94.18): the full lifecycle passes. Results
      are in [GO3-CHECKLIST.md](GO3-CHECKLIST.md).
- [ ] **Not yet covered on the fork:**
  - the unlock prompt;
  - an account switch made in the wallet;
  - an RPC outage with a real wallet;
  - a MetaMask launch with links;
  - hardware wallets.
- [ ] **New onboarding panels** in real MetaMask and Rabby:
  - no-wallet help;
  - network details;
  - a failed network add;
  - **Open in MetaMask** on a real phone.
- [ ] **GO: small-value mainnet QA** ([GO3-CHECKLIST.md](GO3-CHECKLIST.md) Part 2) on the local mainnet build
      `localhost:3213`:
  - wallets C, H and T, funded by the owner with 0.06 HYPE each;
  - a test token clearly named as a test;
  - check Rabby's simulation and its decoding of the new token on mainnet.
- [ ] **GO, separate approval: B5.** The Treasury Safe signers move a tiny amount (2 of 3).

## 4. Production release (final GO)

- [ ] Vercel Firewall rate-limit rule for `/api/upload` ([PINATA.md](PINATA.md)). Then re-check cookies.
- [ ] Optional: `NEXT_PUBLIC_LEGAL_CONTACT` (section 2).
- [ ] Re-read Production variables. Expected now:
  - `NEXT_PUBLIC_FACTORY` (as recorded);
  - `NEXT_PUBLIC_RPC_URL` (Alchemy, allow-listed for the site);
  - `PINATA_JWT` (sensitive);
  - `MOPSY_PRELAUNCH`.
- [ ] **GO:** remove `MOPSY_PRELAUNCH` from **Production only**. Preview keeps it. The Vercel CLI asks a human to
      confirm.
- [ ] **GO:** `vercel deploy --prod` from the export root ([GO-LIVE.md](GO-LIVE.md)). `check:env` refuses any
      mismatch.
- [ ] Straight after the deploy:
  - security headers;
  - WALLET-QA Part 2 on the production URL (desktop MetaMask and Rabby, phones, a normal phone browser);
  - A1 and A2: a real Pinata upload is accepted, and refused files pin nothing;
  - A3: live HYPE price.
- [ ] Rollback ready: put `MOPSY_PRELAUNCH` back and redeploy, which returns the site to pre-launch pages. On-chain
      launches stay on chain.

## 5. Keeper (GO #4, after the site is live)

- [x] **VPS** (the keeper host): installed from `e8850e8`, `systemd-analyze verify` clean, mainnet dry run
      as the service user passed, sandbox check 4.3 "OK" (2026-12-03). Disabled and inactive.
- [x] **Keeper gas wallet** `0x066CC352CcD16388744C70DAB2315a9a3034560f`: created on the VPS, root-only key file,
      unused (0 HYPE, nonce 0). `KEEPER_MIN_BALANCE=0.05`.
- [ ] **GO:** fund it with about 0.5 HYPE.
- [x] **RPC:** the public Kinetiq RPC (no key). Optional later: an Alchemy pay-as-you-go app restricted to the VPS IP.
      Alchemy's free tier is too small: 10 blocks per `eth_getLogs` (ops/keeper/GO4-PLAN.md).
- [x] `ALERT_WEBHOOK_URL`: Discord #keeper-alerts, test alert delivered (HTTP 204, received).
- [x] `keeper.env`: `FACTORY` and `RPC_URL` (public Kinetiq RPC), with `KEEPER_MAINNET` still commented out.
- [ ] **GO:** set `KEEPER_MAINNET=enabled`, run `keeperctl.sh start`, and confirm the first pass and `status.json`.

## 6. Repository and housekeeping

- [ ] **PR #22** (pins `ws` 8.23.1 for `ops/safe-ui`, a Dependabot alert): merge decision.
- [ ] **Dependabot PRs #1–#6:** TypeScript 7 and ESLint 10 are major bumps. Leave them until after launch, or test
      them on their own.
- [ ] **Branch protection** on `main` (needs GitHub Pro or Team), and a decision on connecting Vercel's Git
      integration. If connected, every push to `main` deploys.
- [ ] **Optional:** move the deployer's remaining ~0.094 HYPE.
