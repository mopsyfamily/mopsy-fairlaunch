# What the owner configures by hand

> Superseded for the post-deployment steps by [GO-LIVE-REMAINING.md](GO-LIVE-REMAINING.md) (2026-12-03).

Everything the code can't do for you, in order. Nothing here may be done before the step it depends on. Commands and
the reasons behind each gate are in [DEPLOYMENT.md](DEPLOYMENT.md). The rehearsed, ordered procedure is [GO-LIVE.md](GO-LIVE.md).

## 1. External audit (recommended; your decision, not a prerequisite for preparation)

- [ ] If you commission one: commit `89b3ab637a674df60b4f09ceb1cca03b6437ee03` (tag `v1-audit`) and
      [audit/README.md](audit/README.md). Slither has been run and triaged
      ([audit/STATIC-ANALYSIS.md](audit/STATIC-ANALYSIS.md)).
- [ ] If you go live without one, record that decision with the risks in `audit/README.md` §10.

## 2. Roles (addresses only; never send keys)

Step-by-step creation, checks and the rehearsal: [WALLETS.md](WALLETS.md). Safe{Wallet} does not list Elysium; the
canonical Safe 1.4.1 contracts are deployed and work, executed with `cast` and hardware wallets (`ops/safe-tx.sh`).


- [ ] **Treasury Safe** on Elysium:
  - canonical Safe, threshold ≥ 2, signers confirmed able to execute;
  - receives every protocol fee, **immutably**;
  - must differ from the owner and the deployer; the deployer must not be a signer.
- [ ] **Owner Safe**: a canonical Safe, threshold ≥ 2. It can only allow or disallow quote assets for future
      launches. It must differ from the deployer and the treasury.
- [ ] **Deployer**: a fresh key used for nothing else, in a hardware wallet or an encrypted keystore
      (`cast wallet import mopsy-deployer --interactive`). Fund it with about 0.05–0.1 HYPE. No pending
      transactions.
- [ ] Send the three addresses for the dry run with real roles (DEPLOYMENT.md B1). Then have a second person review
      `deployments/99901.plan.json` and record the `EXPECTED_DEPLOYER`, `EXPECTED_FEE_VAULT`, `EXPECTED_HOOK` and
      `EXPECTED_FACTORY` it prints.

## 3. Infrastructure

- [ ] **Dedicated Elysium RPC** (HTTPS, chain 99901), with its API key restricted at the provider to
      `https://modesenyapszn.vercel.app` (and any later domain). It is used for `NEXT_PUBLIC_RPC_URL` and the keeper's
      `RPC_URL`.
- [ ] **Pinata:**
  - a **scoped** JWT with only `pinFileToIPFS`, stored as a Vercel **Production** environment variable `PINATA_JWT`.
    Never `NEXT_PUBLIC_`, never in the repo or chat;
  - optionally `NEXT_PUBLIC_IPFS_GATEWAY`;
  - a Vercel Firewall rate-limit rule for `/api/upload` ([PINATA.md](PINATA.md)).
- [ ] **Keeper host** (a VPS, [ops/keeper/README.md](../ops/keeper/README.md)):
  - a low-value keeper wallet whose key file is readable only by the service;
  - `ALERT_WEBHOOK_URL` (Slack or Discord) and `KEEPER_MIN_BALANCE`;
  - leave `KEEPER_MAINNET` commented out until step 6.

## 4. Vercel project `modesenyapszn` (checked 2026-12-02 in the dashboard)

- [x] **Production domain:** `modesenyapszn.vercel.app`, the project's only domain, verified. The old
      `mopsy-fairlaunch.vercel.app` returns 404, and nothing in the repo depends on it.
- [x] Leftover alias `mopsy-fairlaunch-gonzlabs.vercel.app` removed (2026-12-02); it returns 404.
- [x] **Root Directory** is `web`, with "Include files outside the root directory" on (`check:env` reads
      `deployments/99901.json`). Node 24.x, Next.js.
- [x] **Environment (Production)** until launch, as checked: only `MOPSY_PRELAUNCH` (Production and Preview); no
      `NEXT_PUBLIC_*`, no `PINATA_JWT`. Keep it so:
  - `MOPSY_PRELAUNCH=1`;
  - `NEXT_PUBLIC_FACTORY` unset;
  - `NEXT_PUBLIC_RPC_URL` unset or the dedicated RPC;
  - no `NEXT_PUBLIC_` variable holds a secret.
- [x] **Deployment Protection** on for Preview deployments (Vercel Authentication; production public).
- [ ] Git integration: not connected (CLI deploys). Decide before connecting it. Once connected, every push to `main` deploys to production.

## 5. Before GO

- [ ] Accept, in writing, the WHYPE upgrade-authority risk and the other risks in `audit/README.md` §10.
- [ ] Merge decision for #7 and #12–#20, with a green CI.
- [ ] Rehearse with your real addresses: `ops/rehearse-mainnet.sh` must print `REHEARSAL PASSED` (GO-LIVE.md §1).
- [ ] Real-wallet QA on a local fork ([WALLET-QA-V1.md](WALLET-QA-V1.md), sections A–E).

## 6. Deployment day (each step needs your written GO)

- [ ] Dry run with real roles passes at the current block (B1). Same commit, clean tree.
- [ ] **GO for B4:** broadcast with `MOPSY_DEPLOY_APPROVED=99901` and the four `EXPECTED_*` values. This is the
      only step that deploys contracts.
- [ ] Verify (C): `Verify.s.sol` with `WRITE_RECORD=1`, which produces `deployments/99901.json`.
- [ ] Vercel: set `NEXT_PUBLIC_FACTORY` (from the record), set the dedicated `NEXT_PUBLIC_RPC_URL`, set
      `PINATA_JWT`, **delete `MOPSY_PRELAUNCH`**, then redeploy. `check:env` refuses any mismatch.
- [ ] Real-wallet QA part 2 on the production URL (MetaMask, Rabby, one phone wallet).
- [ ] **GO for D3** (optional small real launch; permanent, label it honestly).
- [ ] Keeper: uncomment `KEEPER_MAINNET=enabled`, set `FACTORY`, then `keeperctl.sh start`. Confirm the first pass and
      the alert channel.

## Not needed

- No custom domain (`mopsy.family` is not registered and is not required). The `www` redirect in `vercel.json`
  stays inert.
- No payments to MOPSY to launch; launching costs only gas.
