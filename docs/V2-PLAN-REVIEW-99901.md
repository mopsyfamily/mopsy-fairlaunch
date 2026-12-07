# MOPSY v2 deployment plan: reviewer's checks (Elysium mainnet, chain 99901)

You are the second party who confirms the v2 deployment plan before the owner gives GO #1. Everything below is
**read-only**: no wallet, no key, no password, nothing is sent. If any result differs from the expected one, stop and
report it; the deployment stays blocked.

**Review commit:** `0d3d796acf4becf0a8482c83a4208b0a43698f08` (PR #31, branch `prep/v2-go-live`). Later commits on the branch may only change docs.

**Never** add `--broadcast`, `--account`, `--private-key`, `--ledger` or `--unlocked`, never set
`MOPSY_DEPLOY_APPROVED` or any `EXPECTED_*` variable, and never run `cast send`.

## Setup (about 10 minutes)

Needs git, Node 20+ and Foundry 1.x (`foundryup`). Bash (Linux, macOS or Git Bash on Windows).

```bash
git clone https://github.com/mopsyfamily/mopsy-fairlaunch.git mopsy-review && cd mopsy-review
git fetch origin prep/v2-go-live && git checkout 0d3d796acf4becf0a8482c83a4208b0a43698f08
git diff --stat 0d3d796 FETCH_HEAD -- . ':!docs'   # expected: empty (only docs may change after the review commit)
git show FETCH_HEAD:docs/V2-PLAN-REVIEW-99901.md > ../checklist.md   # follow this copy: the checked-out one can be older
git submodule update --init --recursive          # 3 nested test-only submodules may fail on Windows (path length): harmless
R=https://rpc.elysium.kinetiq.xyz
cast chain-id --rpc-url $R                       # expected: 99901
D=0x104CEbB648F7Ad8620e17C9Ee06804694a3e79Bc; O=0x13734839c1EBbBe483cF725328517C3613260218; T=0xe6F196fB4f618eB9F951c9E60Edf8662c2Ead843
L=0xeDDE9Eaa7C26CBe36E5d8290a0BE968552B3a60e; C=0x31c238f2498F210d7b7f5D98172c8E6632839f4b; A=0x7A1D27B222e43b71651BC4AfA85165AcD7FB126E
OS="0x1923Cc2D10457e08584Ae7aB3fB528304Cdb6268 0x900C4dd49334548e63F5C7Ddfb7F57D1fD97558B 0xd0f35c420121aa22b462FF0e291BFb11bb6DC07b"
TS="0xb45E91CB00fFcDe7de1242C2aB22E39258e4BB54 0x02C91AcF61007656B09E0f2b4457FEf6a7185B19 0x12Ade295315E1F0b5D86cf0eD4E40c5B86CEA1e6"
LS="0xc72866356D12F78123cf43405192e2454Ca98bBA 0x6c2a1C49277c033A1224a99c6F9DB14116A21b4B 0x2c4436BfC292e67DFf0F3C64C78D834089482728"
```

Before you start, ask the owner, by a channel other than this repository, to read you the nine Safe signer addresses,
the LP_COLLECTOR and the ATTESTER address from their own wallets. They must equal the addresses above; this is the one
thing no command here can prove. (An agent reviewer cannot do this step; the owner must.)

## Check 1: rebuild the plan; it must match exactly

```bash
forge build --force
OWNER=$O TREASURY=$T FEE_VAULT=0x2c354090d175b35871d32545E629306D95240E7b LP_COLLECTOR=$C LP_RECIPIENT=$L ATTESTER=$A GUARDIAN=$T DEPLOY_PLAN=deployments/review.plan.json forge script script/Deploy.s.sol --rpc-url $R --sender $D
node -e 'const p=require("./deployments/review.plan.json"); delete p.planBlock; console.log(JSON.stringify(p,null,1))'
```

Expected: the log ends with `post-deploy checks passed`, the `plan hash` below, and `SIMULATION COMPLETE` (no
transaction is sent), gas about 16.5M, and the JSON is exactly (every field, every character):

| Field | Expected |
|---|---|
| chainId / broadcastRequested | `99901` / `false` |
| deployer | `0x104CEbB648F7Ad8620e17C9Ee06804694a3e79Bc` |
| owner | `0x13734839c1EBbBe483cF725328517C3613260218` |
| treasury | `0xe6F196fB4f618eB9F951c9E60Edf8662c2Ead843` |
| guardian | `0xe6F196fB4f618eB9F951c9E60Edf8662c2Ead843` (the Treasury Safe, by the owner's decision) |
| protocolFeeVault | `0x2c354090d175b35871d32545E629306D95240E7b` |
| lpCollector | `0x31c238f2498F210d7b7f5D98172c8E6632839f4b` |
| lpRecipient | `0xeDDE9Eaa7C26CBe36E5d8290a0BE968552B3a60e` |
| attester | `0x7A1D27B222e43b71651BC4AfA85165AcD7FB126E` |
| ownerSafeNonce / treasurySafeNonce / lpRecipientSafeNonce / guardianSafeNonce | `1` / `1` / `1` / `1` |
| socialVault | `0x501DF02868F7264c6f7Bd15c3BDBdd3ed64dB7F7` |
| hook | `0x957ce558D0A73CfbbDF928f1f75EFA45b303a0Cc` |
| hookSalt | `0x0000000000000000000000000000000000000000000000000000000000001824` |
| hookInitCodeHash | `0x92098a558e6e89c0c17ff0fd88cbef4d2d3ea161fd67a0c8f282987f3be2e383` |
| factory | `0xfB8DE533F6cc442803ff9C37187fc03cB15e07FF` |
| locker | `0x7f2a563Cfc263EFC5e8dF416F4782544E5445231` |
| vault | `0x8B13421b6312C43Ba018fddFc3f0e779CA5Fc751` |
| bonding | `0x82Dfaf0230C7519cC3E956A77B1E43a252F35Af6` |
| hookCodehash | `0x78d18f896b1482eb30ce202bd71b9e0cdfa29ab8ffe5786ebba5ef905dcf691f` |
| factoryCodehash | `0xf9d6579f21518940ae924e57fb7f04d4ed11483cd0ce230380cc3d4f246fc0fa` |
| socialVaultCodehash | `0xeb296b071c0000b2c5d891a2288dae4f21268d9d1bef61138f39be3da736c0b5` |
| lockerCodehash | `0x72ff2c86671afde04411cac00799550da068c26674c6f4cdeb53cd3b34d8fbff` |
| vaultCodehash | `0x1aee94492a436de4b278e80860b21d401d18d5085f634082fd729e6ffdde3c2f` |
| bondingCodehash | `0x799a86ca71fdd5698bf3016e50c74d0a1e8cd49c72362b4376cb73721b66a081` |
| feeVaultCodehash | `0xaf0bf5e87594adcebf05a49aa7b2adc608ced21a7677ad4a4f1e6a5b2d75813e` |
| quoteAssets | `["0xbA876237B0F021A6c6D852d6c26E107997cC5E81"]` (WHYPE) |
| quoteUpgradeAuthority | `0xce4Ceced412aA9359840C7D52bbD99827a5d42b9` |
| planHash | `0x0cc0456995ebce06d32f11bdd93436aa5a454e5bc1d6128db35c6c24282142bd` |

`planBlock` is the block you ran at and is expected to differ. Hashes depend only on the source and `foundry.toml`
(solc 0.8.26, cancun, via-IR, 200 runs), not on the block. The plan hash also covers the Safe nonces (owner, treasury, LP_RECIPIENT and guardian): any Safe
transaction since the review changes it, and GO #1 then refuses to broadcast.

## Check 2: roles are the intended wallets, distinct, and not the deployer

```bash
for a in $C $A; do echo "$a code=$(cast code $a --rpc-url $R) nonce=$(cast nonce $a --rpc-url $R)"; done
for s in $O $T $L; do echo "$s v=$(cast call $s 'VERSION()(string)' --rpc-url $R) t=$(cast call $s 'getThreshold()(uint256)' --rpc-url $R) owners=$(cast call $s 'getOwners()(address[])' --rpc-url $R)"; done
```

Expected:
- LP_COLLECTOR and ATTESTER: `code=0x` (plain wallets, no EIP-7702 delegation), nonce `0`.
- Owner Safe: `"1.4.1"`, `t=2`, owners = `$OS`. Treasury Safe (also the guardian): `"1.4.1"`, `t=2`, owners = `$TS`.
  LP_RECIPIENT Safe: `"1.4.1"`, `t=2`, owners = `$LS` (the addresses the owner read you).
- No role in check 1 equals the deployer; the owner, LP_COLLECTOR, LP_RECIPIENT, ATTESTER and guardian all differ
  (the guardian equals the treasury by design).

## Check 3: all three Safes are canonical, 2 of 3, unchanged since the review, and separate

```bash
R=$R EXPECT_NONCE=1 bash ops/safe-check.sh $L $D $O $T $OS $TS $C $A; echo "exit $?"
R=$R EXPECT_NONCE=1 bash ops/safe-check.sh $O $D $T $L $TS $LS $C $A; echo "exit $?"
R=$R EXPECT_NONCE=1 bash ops/safe-check.sh $T $D $O $L $OS $LS $C $A; echo "exit $?"
```

Expected for each: `ok` lines for `singleton SafeL2 1.4.1 (canonical)`, `threshold 2 of 3`, `a signer can be lost
without locking the Safe`, `no modules`, `no guard`, `fallback handler canonical 1.4.1`, `nonce 1 (expected)`, 11
lines `… is not a signer`, then `PASS` and `exit 0`. No Safe's signer is the deployer, a role wallet or a signer of
another Safe.

## Check 4: the deployer is untouched and funded

```bash
cast nonce $D --rpc-url $R
cast balance $D --rpc-url $R -e
for a in 0x501DF02868F7264c6f7Bd15c3BDBdd3ed64dB7F7 0x957ce558D0A73CfbbDF928f1f75EFA45b303a0Cc 0xfB8DE533F6cc442803ff9C37187fc03cB15e07FF; do echo "$a $(cast code $a --rpc-url $R)"; done
```

Expected: nonce `3`; balance at least `0.067` HYPE (0.0942 on 2026-12-06; the plan needs at most 0.0165 and the
script keeps a 0.05 minimum); each planned address prints `0x` (not deployed yet). Any other nonce means the planned
addresses have moved: stop.

## Report

Send the owner: who you are (a person, or "independent agent review", never presented as a human review or audit),
the date, `git rev-parse HEAD` (expected `0d3d796acf4becf0a8482c83a4208b0a43698f08`), the block (`cast block-number --rpc-url $R`), and PASS or
FAIL for each check with any difference copied verbatim. Then `rm deployments/review.plan.json`. Approval to deploy
(GO #1) is the owner's alone and is not part of this review.
