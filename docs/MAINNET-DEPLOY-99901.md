# MOPSY mainnet deployment: your exact commands (Elysium 99901)

Prepared 2026-12-03 at mainnet block ~15,917,000. Code: tag `v1-audit` (`89b3ab6`); `src/` and `script/` are
unchanged since. **Deployed 2026-12-03; see "Deployed" at the end.** The general procedure and reasons: [GO-LIVE.md](GO-LIVE.md),
[DEPLOYMENT.md](DEPLOYMENT.md).

## Roles (checked on mainnet)

| Role | Address | State |
|---|---|---|
| Owner Safe | `0x13734839c1EBbBe483cF725328517C3613260218` | SafeL2 1.4.1, 2 of 3, no modules or guard, canonical fallback handler, nonce 1 (2-of-3 test executed) |
| Treasury Safe | `0xe6F196fB4f618eB9F951c9E60Edf8662c2Ead843` | same; shares no signer with the owner Safe |
| Deployer (keystore `mopsy-deployer`) | `0x104CEbB648F7Ad8620e17C9Ee06804694a3e79Bc` | nonce 0, 0 HYPE, signs neither Safe |

## Addresses the deployment will create (deployer nonce 0)

| Contract | Address | Runtime code hash |
|---|---|---|
| ProtocolFeeVault (nonce 0, CREATE) | `0x2c354090d175b35871d32545E629306D95240E7b` | |
| FairLaunchHook (CREATE2, salt `0x…13a1`) | `0x438FbA355c589619391D17d5d32E2Dc54b93A0Cc` | `0xbf1aeb60f7fe6006b082496515563a17c744737a87624c953528c33f8a9182df` |
| FairLaunchFactory (nonce 2, CREATE) | `0xbBc63EC1fd469FFa18551B68Ce5B876297013C8B` | `0xaebcc3e5f7973e4a3c130f46375d4a4a7f94e3bf7362ccab9a672affbae9388e` |
| LiquidityLocker (created by the factory) | `0xBD6Cfe977F3C39d9Ef8035498f04089D246e454f` | |
| VestingVault (created by the factory) | `0x45d25D736F040b41bbc7b0564623aC951998B0e2` | |

The read-only plan against mainnet and the fork rehearsal produce exactly these values. The deployer must send
**nothing else** before step 3: any other transaction moves every address, and the deploy gate then refuses.

## 0. Check the keystore address (local; no network, no key shown)

```powershell
cast wallet address --account mopsy-deployer
```

It asks for the keystore password and must print `0x104CEbB648F7Ad8620e17C9Ee06804694a3e79Bc`. If it prints
anything else, stop. (Forge also refuses to broadcast when the keystore does not match `--sender`; rehearsed.)

## 1. Fund the deployer (SENDS, from your own wallet; needs your GO)

Send **0.06 HYPE** to `0x104CEbB648F7Ad8620e17C9Ee06804694a3e79Bc`. The gate requires at least 0.05 HYPE. The
deployment uses 7,643,576 gas: about 0.004 HYPE at 0.5 gwei, 0.015 HYPE at 2 gwei. Receiving HYPE does not change
the deployer's nonce.

## 2. Plan (read-only)

```powershell
$env:OWNER="0x13734839c1EBbBe483cF725328517C3613260218"; $env:TREASURY="0xe6F196fB4f618eB9F951c9E60Edf8662c2Ead843"
forge script script/Deploy.s.sol --rpc-url https://rpc.elysium.kinetiq.xyz --sender 0x104CEbB648F7Ad8620e17C9Ee06804694a3e79Bc
```

`deployments/99901.plan.json` must show the five addresses and two code hashes above, the owner and treasury
Safes, and `quoteAssets` = WHYPE only. A second person checks it.

## 3. Deploy (SENDS 3 transactions from the deployer; GO #1)

```powershell
$env:MOPSY_DEPLOY_APPROVED="99901"
$env:EXPECTED_DEPLOYER="0x104CEbB648F7Ad8620e17C9Ee06804694a3e79Bc"; $env:EXPECTED_FEE_VAULT="0x2c354090d175b35871d32545E629306D95240E7b"; $env:EXPECTED_HOOK="0x438FbA355c589619391D17d5d32E2Dc54b93A0Cc"; $env:EXPECTED_FACTORY="0xbBc63EC1fd469FFa18551B68Ce5B876297013C8B"
forge script script/Deploy.s.sol --rpc-url https://rpc.elysium.kinetiq.xyz --account mopsy-deployer --sender 0x104CEbB648F7Ad8620e17C9Ee06804694a3e79Bc --broadcast --slow
Remove-Item Env:MOPSY_DEPLOY_APPROVED
```

Forge asks for the keystore password once. The output must end with `post-deploy checks passed` and
`ONCHAIN EXECUTION COMPLETE & SUCCESSFUL`.

## 4. Verify and record (read-only)

```powershell
$env:FACTORY="0xbBc63EC1fd469FFa18551B68Ce5B876297013C8B"; $env:WRITE_RECORD="1"
forge script script/Verify.s.sol --tc Verify --rpc-url https://rpc.elysium.kinetiq.xyz
```

It must print `bytecode, wiring and ownership: OK` and `quote assets: as reviewed`. Then commit
`deployments/99901.json`, and publish the sources on the explorer (DEPLOYMENT.md C2). The website (GO #2) and the
keeper (GO #4) follow [GO-LIVE.md](GO-LIVE.md) steps 5 and 7.

## Deployed (2026-12-03, Elysium 99901)

Sent by the deployer `0x104CEbB648F7Ad8620e17C9Ee06804694a3e79Bc` with `--account mopsy-deployer`, exactly as planned
(deployer nonce 0 to 3; 7,643,576 gas, 0.0038 HYPE). Each address and code hash equals the reviewed plan.

| Contract | Address | Transaction | Block | Gas |
|---|---|---|---|---|
| ProtocolFeeVault | `0x2c354090d175b35871d32545E629306D95240E7b` | `0x5af72a43d0a65fa2e8faa4f4a0715e2b0192a7d85269618a132dde35e5ed1773` | 15,923,179 | 330,488 |
| FairLaunchHook | `0x438FbA355c589619391D17d5d32E2Dc54b93A0Cc` | `0xdfd7437ffcae49bc52c8fb4f595d87892dcb94ebab4c92af4b5f575673677909` | 15,923,185 | 1,972,129 |
| FairLaunchFactory | `0xbBc63EC1fd469FFa18551B68Ce5B876297013C8B` | `0xdb42c2579e52a6d418f10c9a29d6a89a678ef196bd5a0a30a37cfb5d3599b7fe` | 15,923,190 | 5,340,959 |
| PermanentLPLocker | `0xBD6Cfe977F3C39d9Ef8035498f04089D246e454f` | created by the factory transaction | 15,923,190 | |
| VestingVault | `0x45d25D736F040b41bbc7b0564623aC951998B0e2` | created by the factory transaction | 15,923,190 | |

- **Verify.s.sol against mainnet** (block 15,923,773): `bytecode, wiring and ownership: OK`, `quote assets: as
  reviewed`; record written to [deployments/99901.json](../deployments/99901.json).
- **Read directly from mainnet:**
  - factory owner = owner Safe, no pending owner; hook, locker and vault as above; PoolManager, PositionManager and
    Permit2 are the Elysium ones; WHYPE is a quote asset; 0 launches;
  - hook: factory, PoolManager, WHYPE, protocol vault = the fee vault, protocol fee 40 bps (0.4%), fee cap 500 bps;
  - fee vault: treasury = treasury Safe, WHYPE; locker and vesting vault: factory = the factory, 0 schedules.
- **Explorer:** all five sources are published and verified on `elysium.kinetiq.xyz` (solc 0.8.26, optimizer 200 runs,
  cancun, via-IR), with the constructor arguments above.

## v1 ownership proof (never sent; replaced by the v2 proof in V2-ROLES-99901.md)

The factory has no dedicated no-op. The smallest owner-only call that changes nothing is
`setQuoteAsset(WHYPE, true)` while WHYPE is already enabled: `onlyOwner`, it stores the value already stored, and
emits `QuoteAssetSet(WHYPE, true)`. A Safe transaction with `safeTxGas = 0` reverts as a whole if the inner call
reverts, so a successful execution plus that factory event proves the Owner Safe controls the factory.

| | |
|---|---|
| Chain | Elysium, 99901 |
| Safe transaction | Owner Safe `0x13734839c1EBbBe483cF725328517C3613260218` calls the factory `0xbBc63EC1fd469FFa18551B68Ce5B876297013C8B`, value 0, operation CALL, no gas refund, **Safe nonce 1** |
| Safe transaction hash | `0xcd76d30eba92e2b2bd9282bfba9a0b18ebdeef0ec81b534fdaafc47c7bc7bafe` |
| Signers | owner signer 1 `0x1923…6268` and owner signer 2 `0x900C…558B` approve; owner signer 1 executes |
| Changes | the Safe nonce (1 to 2) and three events; no stored factory value changes |

Inner call (`setQuoteAsset(0xbA876237B0F021A6c6D852d6c26E107997cC5E81, true)`):

```
0x26347c04000000000000000000000000ba876237b0f021a6c6d852d6c26e107997cc5e810000000000000000000000000000000000000000000000000000000000000001
```

PROOF-1 and PROOF-2 (`approveHash`), to the Owner Safe, from owner signer 1 then owner signer 2:

```
0xd4d9bdcdcd76d30eba92e2b2bd9282bfba9a0b18ebdeef0ec81b534fdaafc47c7bc7bafe
```

PROOF-3 (`execTransaction`), to the Owner Safe, from owner signer 1:

```
0x6a761202000000000000000000000000bbc63ec1fd469ffa18551b68ce5b876297013c8b0000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000014000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000001c0000000000000000000000000000000000000000000000000000000000000004426347c04000000000000000000000000ba876237b0f021a6c6d852d6c26e107997cc5e8100000000000000000000000000000000000000000000000000000000000000010000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000820000000000000000000000001923cc2d10457e08584ae7ab3fb528304cdb6268000000000000000000000000000000000000000000000000000000000000000001000000000000000000000000900c4dd49334548e63f5c7ddfb7f57d1fd97558b000000000000000000000000000000000000000000000000000000000000000001000000000000000000000000000000000000000000000000000000000000
```

## Website on Elysium mainnet (prepared; GO #2 not given)

Vercel project `modesenyapszn` (team `gonzlabs`, root directory `web`). It is **not connected to git**: merging to
`main` deploys nothing; production changes only through `vercel deploy --prod`. Today Production and Preview hold only
`MOPSY_PRELAUNCH`, so the live site is the "not live yet" build.

| Production variable | Value | Notes |
|---|---|---|
| `NEXT_PUBLIC_FACTORY` | `0xbBc63EC1fd469FFa18551B68Ce5B876297013C8B` | must equal `deployments/99901.json`; the build refuses anything else |
| `NEXT_PUBLIC_RPC_URL` | your dedicated `https://` Elysium endpoint | public by design; restrict its key to `https://modesenyapszn.vercel.app` at the provider. The build never contacts it |
| `BUILD_RPC_URL` | leave unset (default `https://rpc.elysium.kinetiq.xyz`) | server-only; the build's chain, factory code, hook and owner checks use it. Only set it to an endpoint that answers servers |
| `PINATA_JWT` | Pinata scoped JWT, `pinFileToIPFS` only ([PINATA.md](PINATA.md)) | **server only, sensitive**; never `NEXT_PUBLIC_` (the build refuses it) |
| `MOPSY_PRELAUNCH` | **delete from Production** | keep it on Preview so previews stay "not live" |
| `NEXT_PUBLIC_IPFS_GATEWAY`, `UPLOAD_LIMIT_PER_HOUR`, `UPLOAD_LIMIT_TOTAL_PER_HOUR` | optional | defaults: `https://gateway.pinata.cloud`, 10, 300 |

Commands (run by you, after GO #2). Each `env add` prompts for the value, so no secret lands in shell history.

```powershell
New-Item -ItemType Directory -Force $env:TEMP\mopsy-release | Out-Null
git archive --format=tar -o $env:TEMP\mopsy-release.tar main; tar -xf $env:TEMP\mopsy-release.tar -C $env:TEMP\mopsy-release; cd $env:TEMP\mopsy-release   # repo root: the projects Root Directory is web
npx vercel link --yes --project modesenyapszn --scope gonzlabs
npx vercel env add NEXT_PUBLIC_FACTORY --environment production --no-sensitive
npx vercel env add NEXT_PUBLIC_RPC_URL --environment production --no-sensitive
npx vercel env add PINATA_JWT --environment production --sensitive
npx vercel env rm MOPSY_PRELAUNCH production --yes
npx vercel deploy --prod
```

`vercel.json` builds with `npm run build:production`, so `check:env` runs on Vercel and refuses the deploy on any
mismatch (factory, RPC, a public secret, or `MOPSY_PRELAUNCH` left next to the factory). After it is live:
- add the `/api/upload` rate-limit rule ([PINATA.md](PINATA.md) section 3);
- `curl -sI https://modesenyapszn.vercel.app/` must show `content-security-policy` and `strict-transport-security`;
- then real-wallet QA ([WALLET-QA-V1.md](WALLET-QA-V1.md) A–E, GO #3) before any public announcement.

**Rollback:** `npx vercel rollback` to the previous (pre-launch) deployment, or set `MOPSY_PRELAUNCH=1`, remove
`NEXT_PUBLIC_FACTORY` and redeploy.
