# MOPSY mainnet go-live

The exact order of operations, rehearsed end to end on a fork of Elysium mainnet on 2026-12-02 (`ops/rehearse-mainnet.sh`:
real 2-of-3 Safes, every deploy gate enforced, the Safe incident lever, Verify, `check:env`, keeper guard), with the
browser suite (including the full lifecycle test) run against that rehearsed deployment. Code: tag `v1-audit`
(`89b3ab6`). **SENDS** marks the only steps that spend real HYPE; each needs your written GO. Details and reasons:
[DEPLOYMENT.md](DEPLOYMENT.md).

## 0. Inputs (from you)

How to create the Safes and the deployer, step by step: [WALLETS.md](WALLETS.md).

- Owner Safe and treasury Safe on Elysium: canonical Safe, threshold ≥ 2, different from each other. The deployer must
  not be a signer of either.
- A fresh deployer address with its key in a keystore or on a hardware wallet. Fund it with 0.05 HYPE (the run uses
  about 0.004).
- A dedicated RPC URL (HTTPS, chain 99901), with its key restricted to `https://modesenyapszn.vercel.app`.
- A Pinata scoped JWT (`pinFileToIPFS` only).
- A keeper host (Linux with systemd, Node 24), a keeper gas wallet (0.1–0.5 HYPE), and an alert webhook URL.

## 1. Rehearse with your real addresses (no keys, nothing sent)

```
anvil --fork-url https://rpc.elysium.kinetiq.xyz --port 8546 --chain-id 99901 &
OWNER=0x<owner Safe> TREASURY=0x<treasury Safe> DEPLOYER=0x<deployer> bash ops/rehearse-mainnet.sh
```

It must end with `REHEARSAL PASSED`. Any failed gate (Safe threshold, signer overlap, balance) stops it with the reason.

## 2. Plan (read-only, mainnet)

```powershell
$env:OWNER="0x<owner Safe>"; $env:TREASURY="0x<treasury Safe>"
forge script script/Deploy.s.sol --rpc-url $env:ELYSIUM_RPC_URL --sender 0x<deployer>
```

- **Second-person review:** a second person reviews `deployments/99901.plan.json` (deployer, nonce, owner, treasury,
  fee vault, hook, salt, factory).
- **No other transactions:** the deployer sends nothing else until step 3.

## 3. Deploy (SENDS 3 transactions; GO #1)

```powershell
$env:MOPSY_DEPLOY_APPROVED="99901"
$env:EXPECTED_DEPLOYER="0x<deployer>"; $env:EXPECTED_FEE_VAULT="0x<plan>"; $env:EXPECTED_HOOK="0x<plan>"; $env:EXPECTED_FACTORY="0x<plan>"
forge script script/Deploy.s.sol --rpc-url $env:ELYSIUM_RPC_URL --account mopsy-deployer --sender 0x<deployer> --broadcast --slow
Remove-Item Env:MOPSY_DEPLOY_APPROVED
```

## 4. Verify and record (read-only)

```powershell
$env:FACTORY="0x<factory>"; $env:WRITE_RECORD="1"   # OWNER and TREASURY still set
forge script script/Verify.s.sol --tc Verify --rpc-url $env:ELYSIUM_RPC_URL
```

- **Expected output:** `bytecode, wiring and ownership: OK` and `quote assets: as reviewed`.
- **Commit the record:** commit `deployments/99901.json` (the site refuses any other factory).
- **Explorer verification:** publish the sources on the explorer with the commands in DEPLOYMENT.md C2. Their
  constructor arguments were checked against the rehearsal transactions.

## 5. Website (Vercel project `modesenyapszn`; production change; GO #2)

**Environment variables, Production:**
- set `NEXT_PUBLIC_FACTORY` to the factory from the record;
- set `NEXT_PUBLIC_RPC_URL` to the dedicated RPC;
- set `PINATA_JWT` (server only, never `NEXT_PUBLIC_`);
- **delete `MOPSY_PRELAUNCH`**.

**Deploy the build:** from the commit that contains the record:

From a clean export of that commit, so that no local files are uploaded:

```powershell
New-Item -ItemType Directory -Force $env:TEMP\mopsy-release | Out-Null
git archive --format=tar -o $env:TEMP\mopsy-release.tar <commit>; tar -xf $env:TEMP\mopsy-release.tar -C $env:TEMP\mopsy-release; cd $env:TEMP\mopsy-release
vercel link --project modesenyapszn --scope gonzlabs; vercel deploy --prod   # the build runs check:env and refuses any mismatch
```

**After the deploy:**
- add the Vercel Firewall rate-limit rule for `/api/upload` ([PINATA.md](PINATA.md));
- check the headers:

```
curl -sI https://modesenyapszn.vercel.app/ | grep -iE "content-security-policy|strict-transport"
```

## 6. Real-wallet QA on production

Run [WALLET-QA-V1.md](WALLET-QA-V1.md) sections A–E with MetaMask, Rabby and one phone wallet. Section E is the
full lifecycle with small amounts.

**The first real launch is permanent** (its liquidity can never be removed). Label it honestly. **SENDS; GO #3.**

## 7. Keeper (GO #4)

On the host (see [ops/keeper/README.md](../ops/keeper/README.md)):

```
sudo ops/keeper/install.sh                        # user, units, /etc/mopsy-keeper/keeper.env; never starts anything
sudo nano /etc/mopsy-keeper/keeper.env            # FACTORY, RPC_URL (dedicated), ALERT_WEBHOOK_URL
sudo install -m 600 -o root -g root /dev/null /etc/mopsy-keeper/keeper.key && sudo nano /etc/mopsy-keeper/keeper.key
sudo ops/keeper/keeperctl.sh dry-run              # what it would pay; sends nothing
# GO: uncomment KEEPER_MAINNET=enabled in keeper.env
sudo ops/keeper/keeperctl.sh start                # refuses unless the flag is set and the key file is root, 0600
```

- **First pass:** confirm it in `status.json` (`lastSuccess`), and that a test alert reaches the webhook.
- **Without `KEEPER_MAINNET=enabled`:** it refuses to send on any non-local RPC. The rehearsal checks this.

## If something goes wrong

- **Before step 3:** nothing is on chain; fix and rehearse again.
- **Step 3 partly lands** (hook but no factory): harmless. Plan again from step 2, because the nonce moved.
- **After launch:** the only lever is the owner Safe disabling WHYPE for new launches
  (`setQuoteAsset(WHYPE, false)`, a 2-of-3 Safe transaction, rehearsed). Existing pools keep trading.
- **Website:** redeploy the previous build, or put `MOPSY_PRELAUNCH=1` back and unset the factory.
