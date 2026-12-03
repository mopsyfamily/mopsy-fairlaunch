# MOPSY V1: external audit request package

This page indexes everything an audit firm needs for MOPSY V1. The technical handoff is [README.md](README.md); the
two-page brief to send to firms is [BRIEF.md](BRIEF.md); the firm shortlist is [FIRMS.md](FIRMS.md).

## Status (2026-12-03)

- **Deployed and immutable.** The contracts are live on Kinetiq Elysium mainnet (chain 99901). They are immutable:
  no proxies, no upgrade path, no pause.
- **Not yet public.** The website is in pre-launch mode, no launches exist, and the keeper is not active.
- **The owner Safe's only power** is allowing or disallowing quote assets for **future** launches.
- **Purpose of the audit:** an independent review **before public use**. A finding after launches start could only be
  handled by disallowing WHYPE for new launches and deploying a new factory. Existing launches would stay as they are.

## 1. Exact code under review

| | |
|---|---|
| Repository | `github.com/mopsyfamily/mopsy-fairlaunch` (private; read access granted per firm, or a `git archive` of the tag) |
| Tag / commit | `v1-audit` = `89b3ab637a674df60b4f09ceb1cca03b6437ee03` |
| Deployed = tag | `git diff v1-audit <deploy commit> -- src script lib foundry.toml foundry.lock` is empty. Re-checked on 2026-12-03 against `main` |
| Toolchain | solc 0.8.26, `via_ir`, optimizer 200 runs, EVM `cancun`, Foundry 1.10 |

**In scope:**

| File | nSLOC | SHA-256 (first 16 hex) | Role |
|---|---:|---|---|
| `src/FairLaunchFactory.sol` | 342 | `849ad9795d7eb70f` | One-transaction launch: token, hook registration, pool, single-sided LP, creator buy, lock |
| `src/FairLaunchHook.sol` | 301 | `e3da3ff85b05aa62` | Uniswap v4 hook: fee tiers, 0.4% protocol share, creator-side routing, distribution |
| `src/LaunchToken.sol` | 143 | `028025a41d043bd0` | Fixed-supply ERC20; holder rewards streamed over 1 h (magnified dividends); batch `payout` |
| `src/VestingVault.sol` | 62 | `be87b1698c7b862c` | The creator's optional lock (cliff = end) |
| `src/PermanentLPLocker.sol` | 43 | `b230ac89a6d2be6a` | Owns every LP position forever; `collectFees` only |
| `src/ProtocolFeeVault.sol` | 32 | `7de0ae2525a7903c` | Holds protocol WHYPE; `forward()` only to the immutable treasury |
| `src/Elysium.sol` | 31 | `5c87aa7f3e328508` | Chain constants |
| **Contracts total** | **954** | | |
| `script/DeployChecks.sol` | 205 | `b46eeeb09fd181e0` | Dependency pinning, address prediction, post-deploy bytecode and wiring checks |
| `script/Deploy.s.sol` | 115 | `1f62d4714d3544f1` | Gated mainnet deployment (`EXPECTED_*`, Safe checks) |
| `script/Verify.s.sol` | 50 | `9578cdc42d35e68f` | Read-only post-deploy verification |

nSLOC counts non-blank, non-comment lines, measured at the tag.

**Out of scope, but relevant as trust assumptions:**
- the keeper (`web/keeper/core.mjs`, `web/scripts/keeper.mjs`), which calls only permissionless functions;
- the website's upload and price routes, and its CSP.

## 2. Deployment evidence (Elysium mainnet)

| Contract | Address | Runtime code hash | Explorer |
|---|---|---|---|
| FairLaunchFactory | `0xbBc63EC1fd469FFa18551B68Ce5B876297013C8B` | `0xaebcc3e5f7973e4a3c130f46375d4a4a7f94e3bf7362ccab9a672affbae9388e` | source verified, solc 0.8.26 |
| FairLaunchHook | `0x438FbA355c589619391D17d5d32E2Dc54b93A0Cc` | `0xbf1aeb60f7fe6006b082496515563a17c744737a87624c953528c33f8a9182df` | source verified |
| ProtocolFeeVault | `0x2c354090d175b35871d32545E629306D95240E7b` | `0xaf0bf5e87594adcebf05a49aa7b2adc608ced21a7677ad4a4f1e6a5b2d75813e` | source verified |
| PermanentLPLocker | `0xBD6Cfe977F3C39d9Ef8035498f04089D246e454f` | `0xf367311dc7a8b1adef74b851c9f4503ce6656bc46768a10115074d68d1cdc36f` | source verified |
| VestingVault | `0x45d25D736F040b41bbc7b0564623aC951998B0e2` | `0x6e968f9453e2be0d9f90af57bc15664e60e8ad73112ca6aea04fd6bcd3c05a17` | source verified |

Explorer: `https://elysium.kinetiq.xyz/address/<address>`. The deploy transactions and blocks are in
[MAINNET-DEPLOY-99901.md](../MAINNET-DEPLOY-99901.md), and the machine-readable record in
[deployments/99901.json](../../deployments/99901.json).

**Bytecode match:**
- `forge script script/Verify.s.sol --tc Verify --rpc-url https://rpc.elysium.kinetiq.xyz` with `FACTORY`, `OWNER`
  and `TREASURY` set (read-only, no broadcast) printed `bytecode, wiring and ownership: OK` and
  `quote assets: as reviewed`:
  - first at block 15,923,773 (written to the record);
  - again on 2026-12-03 at block ≈16,326,500.
- `DeployChecks.postDeploy` compares the factory's and the hook's deployed runtime code with the code compiled from
  the tag.
- The locker and both vaults are created inside the factory's deployment, so their code follows from it.
- The factory and hook code hashes read directly from chain on 2026-12-03 equal the recorded ones.

**Roles:**
- **Owner:** Safe `0x13734839c1EBbBe483cF725328517C3613260218` (2-of-3). It can only call `setQuoteAsset`.
- **Treasury:** Safe `0xe6F196fB4f618eB9F951c9E60Edf8662c2Ead843` (2-of-3). It is immutable in `ProtocolFeeVault`.
- **Deployer:** EOA `0x104CEbB648F7Ad8620e17C9Ee06804694a3e79Bc`. It has no remaining role.

## 3. Where each topic is documented

| Topic | Document |
|---|---|
| Architecture and call flow | [README.md §2](README.md) |
| Liquidity custody (permanent LP lock) | README §3 |
| **Fee accounting** (tiers, 0.4% protocol, routes, kept wei) | README §4, [FEES.md](../FEES.md), [FEE-CONFIG-REPORT.md](../FEE-CONFIG-REPORT.md) |
| Creator initial buy (atomic, ≤ 10%, unlock callback) | README §5, [CREATOR-BUY.md](../CREATOR-BUY.md) |
| Token locks | README §6 |
| Holder rewards (1-hour stream, F-01) | README §7, [REWARDS.md](../REWARDS.md) |
| Keeper trust assumptions | README §8, [KEEPER.md](../KEEPER.md) |
| **Invariants** and their tests | README §9 |
| **Known risks and accepted limitations**, including **WHYPE's upgrade authority** | README §10 (summary in §4 below) |
| Questions for the auditors | README §11 |
| **Test reproduction** | README §12 |
| External dependencies, pinned by code hash | README §13 |
| **Internal findings** (fixed or accepted, with tests) | README §14, [FINAL-SECURITY-REVIEW.md](../FINAL-SECURITY-REVIEW.md) (R-01 to R-09), [MAINNET-READINESS.md](../MAINNET-READINESS.md) (findings 1–3, D-1 to D-3, F-01) |
| Static analysis (Slither 0.11.6: 42 findings, none a true vulnerability) | [STATIC-ANALYSIS.md](STATIC-ANALYSIS.md) |
| Quote assets | [QUOTE-ASSETS.md](../QUOTE-ASSETS.md) |
| Deployment procedure and gates | [DEPLOYMENT.md](../DEPLOYMENT.md), [MAINNET-DEPLOY-99901.md](../MAINNET-DEPLOY-99901.md), [WALLET-SETUP-99901.md](../WALLET-SETUP-99901.md) |

## 4. WHYPE upgrade risk (for the auditors to assess)

- WHYPE (`0xbA876237B0F021A6c6D852d6c26E107997cC5E81`) is an EIP-1967 proxy.
  - Its implementation (`0xf098387f303B6bBfE9dA7CB16F70639b76430542`) is pinned in `DeployChecks`.
  - Its upgrade authority is `0xce4Ceced412aA9359840C7D52bbD99827a5d42b9`. Neither MOPSY nor the owner Safe controls it.
- MOPSY holds fees as WHYPE ERC-6909 claims in the PoolManager, and pays out in WHYPE.
- If an upgrade blocked WHYPE transfers:
  - `distribute` and `sweepProtocol` would revert, and fees would stay recorded;
  - `payout` would skip the affected holder;
  - swaps would depend on PoolManager settlement.
- This risk is recorded as accepted by design in README §10. The owner has **not** yet signed a written risk
  acceptance. Please assess the impact and any mitigation within the immutable deployment.

## 5. Expected deliverables

- A report with severity-rated findings, each with location, impact, likelihood and a recommendation.
- Because the code is immutable, recommendations should say whether a finding:
  - affects existing launches;
  - can be mitigated by disallowing WHYPE for new launches (the owner Safe's only lever);
  - or requires a new factory deployment.
- A fix-review round if new contracts are deployed.
- A public report is preferred after resolution. The owner decides on publication timing.

## 6. Reproduction (summary of README §12)

```
git checkout v1-audit && git submodule update --init --recursive
forge build --sizes
forge test                      # pinned fork block: 131/131 at the tag
FORK_LATEST=true forge test     # against current Elysium state
cd web && npm ci && node --test scripts/*.test.mjs
```

The browser suite runs on a local fork with the real deployed factory (`web/e2e/README.md`): 63 passed, 0 failed, 6
opt-in skipped on `main` (2026-12-03). The real-wallet fork run (MetaMask, Rabby) is in
[GO3-CHECKLIST.md](../GO3-CHECKLIST.md).

## 7. Information the owner must supply before sending

See the list at the end of [BRIEF.md](BRIEF.md).
