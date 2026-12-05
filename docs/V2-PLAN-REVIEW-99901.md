# MOPSY v2 deployment plan: human reviewer's checks (Elysium mainnet, chain 99901)

You are the second person who confirms the v2 deployment plan before the owner gives GO #1. Everything below is
**read-only**: no wallet, no key, no password, nothing is sent. If any result differs from the expected one, stop and
report it; the deployment stays blocked.

**Review commit:** `83d5546e5f07380c166136570e9a59096fd0040b` (PR #31, branch `prep/v2-go-live`). Later commits on the
branch may only change docs.

**Never** add `--broadcast`, `--account`, `--private-key`, `--ledger` or `--unlocked`, never set
`MOPSY_DEPLOY_APPROVED` or any `EXPECTED_*` variable, and never run `cast send`.

## Setup (about 10 minutes)

Needs git, Node 20+ and Foundry 1.x (`foundryup`). Bash (Linux, macOS or Git Bash on Windows).

```bash
git clone https://github.com/mopsyfamily/mopsy-fairlaunch.git mopsy-review && cd mopsy-review
git fetch origin prep/v2-go-live && git checkout 83d5546e5f07380c166136570e9a59096fd0040b
git diff --stat 83d5546 FETCH_HEAD                # expected: only docs/*.md, if anything
git submodule update --init --recursive
R=https://rpc.elysium.kinetiq.xyz
cast chain-id --rpc-url $R                       # expected: 99901
git diff origin/main -- src script foundry.toml lib | wc -c   # expected: 0 (no contract or deploy-script change vs main)
```

Before you start, ask the owner, by a channel other than this repository, to read you the three LP_RECIPIENT signer
addresses, the LP_COLLECTOR and the ATTESTER address from their own wallets. They must equal the addresses below; this
is the one thing no command here can prove.

## Check 1: rebuild the plan; it must match exactly

```bash
forge build --force
OWNER=0x13734839c1EBbBe483cF725328517C3613260218 TREASURY=0xe6F196fB4f618eB9F951c9E60Edf8662c2Ead843 FEE_VAULT=0x2c354090d175b35871d32545E629306D95240E7b LP_COLLECTOR=0x31c238f2498F210d7b7f5D98172c8E6632839f4b LP_RECIPIENT=0xeDDE9Eaa7C26CBe36E5d8290a0BE968552B3a60e ATTESTER=0x7A1D27B222e43b71651BC4AfA85165AcD7FB126E DEPLOY_PLAN=deployments/review.plan.json forge script script/Deploy.s.sol --rpc-url $R --sender 0x104CEbB648F7Ad8620e17C9Ee06804694a3e79Bc
node -e 'const p=require("./deployments/review.plan.json"); delete p.planBlock; console.log(JSON.stringify(p,null,1))'
```

Expected: the log ends with `post-deploy checks passed` and `SIMULATION COMPLETE` (no transaction is sent), gas about
15.4M, and the JSON is exactly (every field, every character):

| Field | Expected |
|---|---|
| chainId / broadcastRequested | `99901` / `false` |
| deployer | `0x104CEbB648F7Ad8620e17C9Ee06804694a3e79Bc` |
| owner | `0x13734839c1EBbBe483cF725328517C3613260218` |
| treasury | `0xe6F196fB4f618eB9F951c9E60Edf8662c2Ead843` |
| protocolFeeVault | `0x2c354090d175b35871d32545E629306D95240E7b` |
| lpCollector | `0x31c238f2498F210d7b7f5D98172c8E6632839f4b` |
| lpRecipient | `0xeDDE9Eaa7C26CBe36E5d8290a0BE968552B3a60e` |
| attester | `0x7A1D27B222e43b71651BC4AfA85165AcD7FB126E` |
| socialVault | `0x501DF02868F7264c6f7Bd15c3BDBdd3ed64dB7F7` |
| hook | `0x957ce558D0A73CfbbDF928f1f75EFA45b303a0Cc` |
| hookSalt | `0x0000000000000000000000000000000000000000000000000000000000001824` |
| hookInitCodeHash | `0x92098a558e6e89c0c17ff0fd88cbef4d2d3ea161fd67a0c8f282987f3be2e383` |
| hookCodehash | `0x78d18f896b1482eb30ce202bd71b9e0cdfa29ab8ffe5786ebba5ef905dcf691f` |
| factory | `0xfB8DE533F6cc442803ff9C37187fc03cB15e07FF` |
| factoryCodehash | `0xe2adce6b00a02cdcb5f39a0fe2f572841a70b7300593ff9df76f2ad75de4aca9` |
| locker | `0x7f2a563Cfc263EFC5e8dF416F4782544E5445231` |
| vault | `0x8B13421b6312C43Ba018fddFc3f0e779CA5Fc751` |
| quoteAssets | `["0xbA876237B0F021A6c6D852d6c26E107997cC5E81"]` (WHYPE) |
| quoteUpgradeAuthority | `0xce4Ceced412aA9359840C7D52bbD99827a5d42b9` |

`planBlock` is the block you ran at and is expected to differ. Hashes depend only on the source and `foundry.toml`
(solc 0.8.26, cancun, via-IR, 200 runs), not on the block.

## Check 2: roles are the intended wallets, distinct, and not the deployer

```bash
for a in 0x31c238f2498F210d7b7f5D98172c8E6632839f4b 0x7A1D27B222e43b71651BC4AfA85165AcD7FB126E; do echo "$a code=$(cast code $a --rpc-url $R) nonce=$(cast nonce $a --rpc-url $R)"; done
for s in 0x13734839c1EBbBe483cF725328517C3613260218 0xe6F196fB4f618eB9F951c9E60Edf8662c2Ead843 0xeDDE9Eaa7C26CBe36E5d8290a0BE968552B3a60e; do echo "$s v=$(cast call $s 'VERSION()(string)' --rpc-url $R) t=$(cast call $s 'getThreshold()(uint256)' --rpc-url $R) owners=$(cast call $s 'getOwners()(address[])' --rpc-url $R)"; done
```

Expected:
- LP_COLLECTOR and ATTESTER: `code=0x` (plain wallets), nonce `0`.
- Owner Safe `0x1373…0218`: `"1.4.1"`, `t=2`, owners `[0x1923Cc2D10457e08584Ae7aB3fB528304Cdb6268, 0x900C4dd49334548e63F5C7Ddfb7F57D1fD97558B, 0xd0f35c420121aa22b462FF0e291BFb11bb6DC07b]`.
- Treasury Safe `0xe6F1…d843`: `"1.4.1"`, `t=2`, owners `[0xb45E91CB00fFcDe7de1242C2aB22E39258e4BB54, 0x02C91AcF61007656B09E0f2b4457FEf6a7185B19, 0x12Ade295315E1F0b5D86cf0eD4E40c5B86CEA1e6]`.
- LP_RECIPIENT Safe `0xeDDE…a60e`: `"1.4.1"`, `t=2`, owners `[0xc72866356D12F78123cf43405192e2454Ca98bBA, 0x6c2a1C49277c033A1224a99c6F9DB14116A21b4B, 0x2c4436BfC292e67DFf0F3C64C78D834089482728]`
  (the addresses the owner read you).
- No address in check 1's role fields equals the deployer `0x104C…79Bc`, and no two role fields are equal.

## Check 3: the LP_RECIPIENT Safe is safe to receive fees

```bash
R=$R bash ops/safe-check.sh 0xeDDE9Eaa7C26CBe36E5d8290a0BE968552B3a60e 0x104CEbB648F7Ad8620e17C9Ee06804694a3e79Bc 0x13734839c1EBbBe483cF725328517C3613260218 0xe6F196fB4f618eB9F951c9E60Edf8662c2Ead843 0x1923Cc2D10457e08584Ae7aB3fB528304Cdb6268 0x900C4dd49334548e63F5C7Ddfb7F57D1fD97558B 0xd0f35c420121aa22b462FF0e291BFb11bb6DC07b 0xb45E91CB00fFcDe7de1242C2aB22E39258e4BB54 0x02C91AcF61007656B09E0f2b4457FEf6a7185B19 0x12Ade295315E1F0b5D86cf0eD4E40c5B86CEA1e6 0x31c238f2498F210d7b7f5D98172c8E6632839f4b 0x7A1D27B222e43b71651BC4AfA85165AcD7FB126E; echo "exit $?"
```

The 11 exclusions are: deployer; Owner Safe; Treasury Safe; the Owner Safe's 3 signers and the Treasury Safe's 3
signers (compare them with check 2's `getOwners()` output); LP_COLLECTOR; ATTESTER.

Expected: `ok` lines for `singleton SafeL2 1.4.1 (canonical)`, `threshold 2 of 3`, `a signer can be lost without
locking the Safe`, `no modules`, `no guard`, `fallback handler canonical 1.4.1`, `nonce 1` (one 2-of-3 test
transaction on 2026-12-06), 11 lines `… is not a signer`, then `PASS` and `exit 0`.

## Check 4: the deployer is untouched and funded

```bash
cast nonce 0x104CEbB648F7Ad8620e17C9Ee06804694a3e79Bc --rpc-url $R
cast balance 0x104CEbB648F7Ad8620e17C9Ee06804694a3e79Bc --rpc-url $R -e
for a in 0x501DF02868F7264c6f7Bd15c3BDBdd3ed64dB7F7 0x957ce558D0A73CfbbDF928f1f75EFA45b303a0Cc 0xfB8DE533F6cc442803ff9C37187fc03cB15e07FF; do echo "$a $(cast code $a --rpc-url $R)"; done
```

Expected: nonce `3`; balance at least `0.066` HYPE (0.0942 on 2026-12-06; the plan needs at most 0.0154 and the script
keeps a 0.05 minimum); each planned address prints `0x` (not deployed yet). Any other nonce means the planned
addresses have moved: stop.

## Report

Send the owner: your name, the date, `git rev-parse HEAD` (expected `83d5546e…40b`), the block (`cast block-number --rpc-url $R`), and PASS or
FAIL for each check with any difference copied verbatim. Then `rm deployments/review.plan.json`. Approval to deploy
(GO #1) is the owner's alone and is not part of this review.
