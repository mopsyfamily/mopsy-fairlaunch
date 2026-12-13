# MOPSY V3 (TOKEN/MOPSY) mainnet deployment: plan and commands (Elysium 99901)

**Deployed 2026-12-13 (steps 0–3 done; see "Deployed" at the end). Not activated: no website, keeper or indexer
reads it.** History: Re-planned 2026-12-13 against mainnet at block 24,092,465, after the V2 bonding reference renewal
(Owner Safe nonce 3 → 4, block 24,089,566). The first plan (block 23,966,112, Safe nonce 3) is superseded: same
addresses and code hashes, different plan hash. Nothing in this file
has been sent. Every step marked **SENDS** or **CHANGES** waits for the owner's explicit GO. Decisions and review:
[V3-BLUEPRINT.md](V3-BLUEPRINT.md); general procedure: [DEPLOYMENT.md](DEPLOYMENT.md) section I.

## Roles (unchanged from V2, checked by the script on mainnet)

| Role | Address |
|---|---|
| Deployer (keystore `mopsy-deployer`) | `0x104CEbB648F7Ad8620e17C9Ee06804694a3e79Bc`: nonce 7, 0.0872 HYPE, no role in any contract |
| Owner Safe | `0x13734839c1EBbBe483cF725328517C3613260218` (V3 locker owner, social vault owner), nonce 4 |
| Treasury Safe | `0xe6F196fB4f618eB9F951c9E60Edf8662c2Ead843` (V3 LP fee recipient, social vault guardian, fee vault treasury) |
| LP collector (hot) | `0x31c238f2498F210d7b7f5D98172c8E6632839f4b` |
| Attester (hot) | `0x7A1D27B222e43b71651BC4AfA85165AcD7FB126E` |
| Shared, reused | MOPSY `0xaFe6A9a6a55Bc0E8712d77414892422cB16DAC0F`, ProtocolFeeVault `0x2c354090d175b35871d32545E629306D95240E7b` |

## Addresses the deployment will create (deployer nonce 7)

| Contract | Address | Runtime code hash |
|---|---|---|
| SocialFeeVaultV3 (nonce 7, CREATE) | `0xA28008B42F2E75F5B9890F3508fB07178a1fFAFC` | `0xda33c7ef…b41218` |
| FairLaunchHook, MOPSY quote (CREATE2, salt `0x…a1fc`) | `0x3dBAA25b7f6c179C37a411daC2f58402EFA6A0Cc` | `0xac86224b…3b3849` |
| FairLaunchFactoryV3 (nonce 8, CREATE) | `0xDF3125c47629c3C1c3523eC8918899891C3F6F0D` | `0x878111d4…370355` |
| ProtocolLPLocker (created by the factory) | `0xB27c604afA53fb48e82F7781bC696d05D1E4Dd55` | |
| VestingVault (created by the factory) | `0xdeebFA7983c1edcc7A2d781b49B1B4b794cA3eaa` | |
| BondingCurveV3 (created by the factory) | `0xB0267a5fD47fAea30a63EbE13AAA6E0d653D85EF` | `0x6ce8378e…0c1fef` |

Plan hash `0xddf71060e5154302849a0f9aee440cedb555c5a1d7c6c1a9664196fb373c4bf2`. Full values: the gitignored
`deployments/99901-v3.plan.json` that step 1 writes.

**When to re-plan.** The addresses hold while the deployer's nonce is 7 and the contracts' bytecode is unchanged. The
plan hash also covers both Safes' nonces, so **any Safe transaction changes it**. The V2 bonding reference renewal
(Owner Safe; the next is due before 2026-12-20 19:50 UTC) is one. After any of these, run step 1 again and use its new values.
The gate refuses stale ones.

## Gas

| Transaction | Gas limit (forge estimate) |
|---|---|
| SocialFeeVaultV3 | 2,672,920 |
| FairLaunchHook (through the CREATE2 deployer `0x4e59…956C`) | 3,210,998 |
| FairLaunchFactoryV3 (deploys the locker, vault and curve) | 10,103,589 |
| **Total** | **15,987,507** |

At the plan's 0.5002 gwei base fee this is about 0.008 HYPE. Forge's worst case at a 1 gwei max fee is 0.016 HYPE. The
deployer holds 0.0872 HYPE, so no funding is needed unless gas passes about 5 gwei.

## 0. Check the keystore address (local, no network)

```powershell
cast wallet address --account mopsy-deployer
```

It must print `0x104CEbB648F7Ad8620e17C9Ee06804694a3e79Bc`.

## 1. Plan (read-only; repeat right before step 2)

```powershell
$env:OWNER="0x13734839c1EBbBe483cF725328517C3613260218"; $env:TREASURY="0xe6F196fB4f618eB9F951c9E60Edf8662c2Ead843"; $env:LP_COLLECTOR="0x31c238f2498F210d7b7f5D98172c8E6632839f4b"; $env:ATTESTER="0x7A1D27B222e43b71651BC4AfA85165AcD7FB126E"
forge script script/DeployV3.s.sol --rpc-url https://rpc.elysium.kinetiq.xyz --sender 0x104CEbB648F7Ad8620e17C9Ee06804694a3e79Bc
```

It must end with `post-deploy checks passed` and print the addresses above, or new ones after a re-plan. A second
person compares them with `deployments/99901-v3.plan.json`.

## 2. Deploy (SENDS 3 transactions from the deployer; GO #1)

Use the values printed by step 1 (shown here: today's plan).

```powershell
$env:MOPSY_V3_DEPLOY_APPROVED="99901"
$env:EXPECTED_DEPLOYER="0x104CEbB648F7Ad8620e17C9Ee06804694a3e79Bc"; $env:EXPECTED_SOCIAL_VAULT="0xA28008B42F2E75F5B9890F3508fB07178a1fFAFC"; $env:EXPECTED_HOOK="0x3dBAA25b7f6c179C37a411daC2f58402EFA6A0Cc"; $env:EXPECTED_FACTORY="0xDF3125c47629c3C1c3523eC8918899891C3F6F0D"; $env:EXPECTED_PLAN_HASH="0xddf71060e5154302849a0f9aee440cedb555c5a1d7c6c1a9664196fb373c4bf2"
forge script script/DeployV3.s.sol --rpc-url https://rpc.elysium.kinetiq.xyz --account mopsy-deployer --sender 0x104CEbB648F7Ad8620e17C9Ee06804694a3e79Bc --broadcast --slow
Remove-Item Env:MOPSY_V3_DEPLOY_APPROVED
```

The script repeats every pre-check, refuses on any difference from the plan, deploys, then re-checks bytecode,
wiring, roles and limits on chain. `broadcast/` and `cache/` stay uncommitted.

## 3. Verify and record (read-only, then a commit)

```powershell
$env:FACTORY_V3="<factory>"
forge script script/VerifyV3.s.sol --rpc-url https://rpc.elysium.kinetiq.xyz
$env:WRITE_RECORD="true"; $env:V3_BLOCK="<block of the first deployment transaction>"
forge script script/VerifyV3.s.sol --rpc-url https://rpc.elysium.kinetiq.xyz
```

Commit `deployments/99901-v3.json` on a branch, then open a PR. V3 is now live on chain, but **nothing links to it**:
no website, keeper or indexer reads it yet. Optionally, make a small test launch from a team wallet with a MOPSY
creator buy, through the contracts directly.

## 4. Activation (each line is its own GO)

1. **Keeper (VPS, CHANGES):** add `FACTORY_V3=<factory>` to the keeper's environment and restart it. Check the
   status file's `v3` section after one pass. Without this, V3 fees still wait in the hook, and anyone can send them.
2. **Indexer (CHANGES):** set `V3_FACTORY=<factory>` and `V3_BLOCK=<block>`. It indexes V3 next to V2 and upgrades its
   database in place. `/health` shows `v3Factory`.
3. **Ecosystem PRs:** fill the recorded addresses into mopsy-integrations `deployment.json` (`v3`), the SDK's V3
   defaults and the docs addresses page; their CI checks them against mainnet. Fast-forward each `main` after review.
4. **Website (Vercel Production setting, CHANGES):** set `NEXT_PUBLIC_FACTORY_V3=<factory>`; `npm run check:env`
   must pass against the record. Then a production deploy of the merged `main` (separate GO). Check: Create shows
   HYPE | MOPSY, Explore lists both pairs, a V3 token page quotes in MOPSY and HYPE.
5. **Announce:** only after 1–4. Say plainly that prices and fees are in MOPSY, follow MOPSY, and that HYPE routes pay
   both pools' fees.

Order matters only for step 5. Steps 1–3 are invisible to users, so a problem found there costs nothing public.

## Rollback and incident limits

The V3 contracts are immutable and permissionless, as in V2. **Nothing can undo the deployment or stop launches and
trades on chain**, and no step needs to: V2 is untouched by every step above.

| Situation | Action | Who |
|---|---|---|
| Deployed, a problem before activation | Do not activate. The contracts sit unused; nothing links to them. | owner |
| Website problem after step 4 | Remove `NEXT_PUBLIC_FACTORY_V3` and promote the previous production deployment in Vercel (instant). The site is V2-only again; V3 pools keep trading on chain. | owner (GO) |
| Keeper problem | Remove `FACTORY_V3` and restart; V2 passes continue. V3 fees accumulate in the hook until fixed. | owner (GO) |
| Indexer problem | Unset `V3_FACTORY`; V3 rows stay but stop updating. V2 rows are keyed separately. | owner (GO) |
| Social claim abuse, or attester key at risk | Pause claims at once (Owner Safe or guardian); credits are kept. Replace the attester (Owner Safe proposal, 48 h, guardian can veto). | Safes |
| LP collector key at risk | Owner Safe sets a new collector on the V3 locker. The collector can only trigger collection; fees go to the recipient (the Treasury Safe), which only the Owner Safe can change. | Owner Safe |
| Contract bug found after launches | Hide V3 from the site (row 2), publish what is affected, and do not deploy a fix over it: a fixed V3 is a new deployment with a new plan and review. | owner |

The keystore stays offline between steps. The deployer has no role after step 2, so its key no longer matters to
V3.

## Deployed

Broadcast on the owner's GO from commit `d934a67` with the `mopsy-deployer` keystore (password entered by the owner).
Every gate passed: approval variable, reviewed deployer, addresses and plan hash `0xddf71060…3c4bf2`; the approval
variable was cleared afterwards. Deployer nonce 7 → 10; 12,023,640 gas, 0.00601718 HYPE.

| Transaction | Hash | Block | Gas |
|---|---|---|---|
| SocialFeeVaultV3 (CREATE) | `0x66e62eeac6510302f616363414873327c1dc4654a4515ba194cb4f87daef4506` | 24,118,052 | 2,056,093 |
| FairLaunchHook (CREATE2 through `0x4e59…956C`) | `0x05abba2856dd8eb98d1f0ec693e94f7e61a3a4d998450a6dfcc6dd55093d39d8` | 24,118,057 | 2,195,555 |
| FairLaunchFactoryV3 (CREATE; deploys locker, vault, curve) | `0x99655f9adbdb6282d22c83ff59476405e851d5c955a1f01aa522d0ed9c1e738e` | 24,118,062 | 7,771,992 |

| Contract | Address |
|---|---|
| FairLaunchFactoryV3 | `0xDF3125c47629c3C1c3523eC8918899891C3F6F0D` |
| FairLaunchHook (MOPSY quote) | `0x3dBAA25b7f6c179C37a411daC2f58402EFA6A0Cc` |
| SocialFeeVaultV3 | `0xA28008B42F2E75F5B9890F3508fB07178a1fFAFC` |
| ProtocolLPLocker | `0xB27c604afA53fb48e82F7781bC696d05D1E4Dd55` |
| VestingVault | `0xdeebFA7983c1edcc7A2d781b49B1B4b794cA3eaa` |
| BondingCurveV3 | `0xB0267a5fD47fAea30a63EbE13AAA6E0d653D85EF` |

`script/VerifyV3.s.sol` on mainnet: bytecode of every contract against this build, wiring, quote, limits and owners
OK; record `deployments/99901-v3.json` (factory code from block 24,118,062, verified at block 24,118,450). Launches: 0.

Not done (each needs its own GO, section 4): keeper `FACTORY_V3`, indexer `V3_FACTORY` / `V3_BLOCK=24118062`,
ecosystem addresses, `NEXT_PUBLIC_FACTORY_V3` in Production, announcement. V2 and the production site are unchanged.
