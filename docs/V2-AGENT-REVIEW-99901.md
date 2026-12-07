# MOPSY v2: independent agent review before GO #1 (2026-12-06)

**This is not a human review and not an external audit.** On 2026-12-06 the owner decided that an independent
AI-agent review replaces the human second-person review for the deployment-plan gate in
[GO-LIVE-V2.md](GO-LIVE-V2.md). Two fresh agents were started with no earlier review conclusions and told to try to
disprove readiness. Both worked read-only on mainnet (no keys, no `--broadcast`, no `cast send`), each in its own
clone, and neither changed the repository. GO #1 still needs the owner's explicit approval.

- Code reviewed: commit `3c839a714e99a100d2cd7644452396482db6aad6` (review commit `83d5546`; only docs differ after it).
- Contracts, the deploy script and `foundry.toml` are identical to `main`.

## Reviewer 1: smart contracts

**Scope:**
- all of `src/` and the deploy scripts;
- the existing suite: 30 suites, 213 tests passed, 0 failed;
- 6 new regression tests on a local Elysium fork, all passing. The owner's session reran them and they passed again.

**Results by area:**

| Area | Result |
|---|---|
| Curve math, slippage and deadlines | PASS |
| Fee accounting | PASS |
| Graduation (pre-initialise and donations; refund re-entry) | PASS |
| Permanent LP lock | PASS |
| Vesting | PASS |
| Reentrancy, DoS and donations | PASS |
| Hook permissions | PASS |
| Access control | CONCERN |
| Social claims | FAIL against the documented guarantee |

The social-claims replay, malleability and cross-chain protections are sound.

| ID | Severity | Finding | Where |
|---|---|---|---|
| F-01 | Medium | The Owner Safe can take every unclaimed social balance. It calls `setAttester(own key)`, signs claims, and claims everything. No timelock. The NatSpec claim that "nobody can move an account's balance anywhere but to a claim authorized for that account" is misleading, and `test_ownerHasNoPathToBalances` only probes for function names. | `src/SocialFeeVault.sol:24-25, 131-166`; `test/SocialFeeVault.t.sol:400` |
| F-02 | Medium | A leaked attester key drains every social account. There is no per-claim cap and no delay; the only brake is a manual `setClaimsPaused`. | `src/SocialFeeVault.sol:131-151` |
| F-03 | Low | `FairLaunchFactory.renounceOwnership` is not disabled (the locker and social vault disable it). Renouncing would end bonding launches after 7 days (`StaleRef`). Existing funds are not affected. | `src/FairLaunchFactory.sol` |
| F-04 | Low/Info | `feeRecipient`/`shareRecipient` can be set to the token's own predictable address. Those fees are then stuck. | `src/FairLaunchFactory.sol:322-340` |
| F-05 | Info | WHYPE, the only quote asset, is an upgradeable proxy controlled by the chain owner. This is an accepted external trust assumption. | `src/Elysium.sol:339` |
| F-06 | Info | Outside liquidity providers can share the 1% LP fee. Principal is not at risk. | design |
| F-07 | Info | Unchecked ERC20 `transfer` returns. They are safe with OpenZeppelin tokens and WETH-style WHYPE. | `src/FairLaunchFactory.sol` |

## Reviewer 2: deployment plan

Run from a fresh GitHub clone with `forge build --force` (no prior `out/`), blocks 18,186,016 to 18,189,507.

| Check | Result |
|---|---|
| Setup: HEAD `83d5546`, only docs differ to `3c839a7`, chain 99901, no src/script/lib diff with `main` | PASS |
| Owner reads signer, collector and attester addresses out of band | **NOT VERIFIABLE BY AGENT** (owner must do this) |
| 1: plan rebuilt; all 20 fields equal the expected values, gas 15,426,961 | PASS |
| 2: roles are plain wallets with nonce 0; the 3 Safes are 1.4.1 with threshold 2 and the listed owners; all 21 addresses distinct | PASS |
| 3: `safe-check.sh` PASS, exit 0 (the nonce is printed, not checked: I-1) | PASS |
| 4: deployer nonce 3, balance 0.0942 HYPE, planned addresses empty | PASS |
| Extra: second RPC agrees (likely the same operator); hook CREATE2 and permission bits recomputed; CREATE addresses recomputed; Safe singleton and fallback handler codehashes equal Ethereum's; no EIP-7702 delegations; external codehashes as pinned; `npm audit` clean | PASS |

| ID | Severity | Finding | Where |
|---|---|---|---|
| M-1 | Medium | The broadcast gates bind only addresses that depend on the deployer nonce and the hook inputs. They do not bind OWNER, LP_COLLECTOR, LP_RECIPIENT, ATTESTER, the `ALLOW_*` flags, `MIN_DEPLOYER_BALANCE`, or any bytecode except the hook's. A simulation with OWNER and LP_RECIPIENT swapped gives the same addresses and `post-deploy checks passed`; the owner's session reproduced this. The header claim "any difference … stops it" is false. | `script/Deploy.s.sol:26-28, 88-101` |
| L-1 | Low | Anyone can front-run the hook's CREATE2 deployment (the salt is public). `preDeploy` then reverts. This blocks the plan only; no funds or control are at risk. | `script/DeployChecks.sol:114` |
| L-2 | Low | The broadcast steps in DEPLOYMENT.md are stale for v2: `EXPECTED_SOCIAL_VAULT` and `forge build --force` are missing. | `docs/DEPLOYMENT.md:73-79` |
| L-3 | Low | Bytecode checks trust the local `out/` directory. | `script/DeployChecks.sol:249-251` |
| I-1 | Info | The checklist expects an `ok nonce 1` line; `safe-check.sh` only prints the nonce. | `ops/safe-check.sh:466` |
| I-2 | Info | The deploy-time checks on the Owner and Treasury Safes are weaker than on LP_RECIPIENT. Reviewer 2 checked them manually: no modules, no guard, canonical handler. | `script/DeployChecks.sol:285-324` |
| I-3 | Info | The WHYPE upgrade authority `0xce4C…42b9` is the sole chain owner. Its executor `0xee56…2552` is of unknown type. | n/a |
| I-4 to I-6 | Info | v4-periphery is pinned to an untagged commit. A partial deployment fails closed. The fee vault is shared with v1. | n/a |

## Cross-check

- **The deploy script.** Reviewer 1 rated it PASS for wiring with correct inputs; reviewer 2 found M-1 in the gates. Both hold: the wiring is right, but the gates do not stop wrong inputs.
- **Hook-salt squatting (L-1).** Both agree it cannot steal funds or take control, because the squatted code is identical and bound to the planned factory. It only forces a new plan.
- **F-01 and F-02.** These sit outside reviewer 2's scope; the owner's session confirmed both by rerunning the tests.
- **No conflict remains.**

## Recommendation (2026-12-06): NO-GO until the owner decides on the following

1. **M-1:** pin the owner, the roles and the factory codehash in the broadcast gates (script-only change, then CI and a re-run of the plan checks), **or** accept it with a procedural control: run `forge build --force` right before broadcasting, paste the reviewed command verbatim with no `ALLOW_*` or `MIN_DEPLOYER_BALANCE`, then run `Verify.s.sol` and compare `owner`, `collector`, `feeRecipient` and `attester` with the plan before anything else.
2. **F-01 and F-02:** accept in writing that the Owner Safe and the attester key are fully trusted for unclaimed social balances, and correct the documentation, **or** change the code (a timelock on `setAttester`, a claim cap). Changing the contract NatSpec also changes the bytecode metadata, and with it the reviewed codehashes.
3. **F-03, F-05, L-1:** accept or fix.
4. **The out-of-band address confirmation is still the owner's to do.**

## Resolution (2026-12-06, owner-approved fixes)

The owner accepted the NO-GO and reopened the freeze for these security fixes only:

| Finding | Status | Change |
|---|---|---|
| M-1 | Fixed | The broadcast now also needs `EXPECTED_OWNER`, `EXPECTED_TREASURY`, `EXPECTED_LP_COLLECTOR`, `EXPECTED_LP_RECIPIENT`, `EXPECTED_ATTESTER`, `EXPECTED_GUARDIAN` and `EXPECTED_PLAN_HASH`. The plan hash covers every address, role, salt and all seven code hashes, plus the three Safes' nonces, so it also catches a stale or tampered `out/` (L-3). Any `ALLOW_*` override or a lower `MIN_DEPLOYER_BALANCE` is refused. The fork rehearsal checks that each wrong input stops at its own gate with nothing sent. |
| F-01, F-02 | Mitigated, not removed | The attester is rotated in two steps, 48 hours apart; the Treasury Safe (guardian) can veto in between. Claims are paused instantly by either Safe and resumed only by the guardian. All claims together are limited to 20% of what is owed (minimum 10 WHYPE, never more than is owed) in any rolling 24 hours; amounts above that are paid in parts. The misleading NatSpec and test were corrected. Residual theft and denial-of-service risks are listed in [V2.md](V2.md#trust-assumption-to-accept-explicitly). |
| F-03 | Fixed | `FairLaunchFactory.renounceOwnership` reverts. |
| L-2 | Fixed | The v2 broadcast steps in `docs/DEPLOYMENT.md` were rewritten, including `forge build --force` before the plan and before the broadcast. |
| I-1 | Fixed | `ops/safe-check.sh` checks the nonce when `EXPECT_NONCE` is set, and the review packet sets it. |

**Accepted risks (owner, 2026-12-06):**

| ID | Severity | Risk |
|---|---|---|
| F-04 | Low | A creator can point fees at the token's own address, which strands them. Only the creator's own fees are affected. |
| F-05, I-3 | Info | WHYPE can be upgraded by the chain owner. External; it cannot be fixed here. |
| F-06 | Info | Outside liquidity providers share the 1% LP fee. Revenue only; principal is not at risk. |
| F-07 | Info | Unchecked `transfer` returns; safe with the current tokens. |
| L-1 | Low | Anyone can deploy the hook at its planned address first. That only forces a new plan: nothing is sent and no funds or control are at risk. |
| I-2 | Info | The deploy-time checks on the Owner and Treasury Safes are lighter than on LP_RECIPIENT. The review packet runs `safe-check.sh` on all three. |
| I-4, I-6 | Info | v4-periphery is pinned to an untagged upstream commit, and the fee vault is shared with v1. |

## Second review (2026-12-06, commit `485a383`, code `32df2c7`)

Again two fresh agents (contracts; deployment plan), read-only, no keys, **not a human review and not an audit**.
No Critical or High finding. The deployment reviewer rebuilt the plan (all fields equal), ran the Safe checks and 12
gate-bypass attempts (all refused, nothing sent).

| ID | Severity | Finding | Status (owner-approved, commit `0d3d796`) |
|---|---|---|---|
| S2-01, R2-1 | Medium (deploy gate) | The deploy script's own Safe check would accept a fake Safe or one with a module, and did not check that LP_RECIPIENT is a Safe (the real Safes pass the manual checks). | Fixed: Owner, Treasury (guardian) and LP_RECIPIENT must each be a canonical Safe 1.4.1 proxy on SafeL2 1.4.1, threshold at least 2 with a spare signer, no module, no guard, canonical fallback handler, deployer not a signer. |
| S2-02 | Low/Medium | The script never checked that the Owner Safe and the guardian Safe have different signers. | Fixed: they may share no signer. |
| S2-03 | Low | With the guardian's help, owner and guardian could become one address through a pending ownership transfer, removing the veto. | Fixed: `transferOwnership` to the guardian, `acceptOwnership` by the guardian and `setGuardian` to the owner or pending owner all revert. |
| S2-04 | Low/Medium | One very large claimant can use up the shared daily budget, so others wait. Nothing is lost. | Accepted ([V2.md](V2.md)). |
| S2-05, R2-6 | Info | The guardian Safe's nonce was not in the plan hash (covered only because guardian = treasury). | Fixed: `guardianSafeNonce` is in the plan and its hash. |
| S2-06 | Info | Two budgets can fall within 24 h + 1 s: the rolling window is half-open. | Accepted ([V2.md](V2.md)). |
| R2-2 | Low | A reviewer who reads the checklist from the checked-out review commit sees an older copy. | Fixed: the packet saves the branch's copy with `git show FETCH_HEAD:…`. |
| R2-3 | Low | The explorer verification command for the social vault lacked the guardian argument. | Fixed in [DEPLOYMENT.md](DEPLOYMENT.md) C2. |
| R2-4 | Info | `Verify.s.sol` did not compare roles, addresses or code hashes with the reviewed plan. | Fixed: with `PLAN` set it requires every one to match; the rehearsal also checks that a different plan is refused. |
| R2-5 | Info | The third signer of every Safe has never acted on chain. | Owner's step before GO #1: an offline message signature per backup signer, nothing sent ([V2-ROLES-99901.md](V2-ROLES-99901.md#third-backup-signers-prove-each-one-still-opens-offline-r2-5)). |

L-1 (hook address squatting) stays accepted as above.

After the fixes: 232 Foundry tests pass; the fork rehearsal passed with 11 refusals; the plan was regenerated (same
addresses, new factory and social vault code hashes, new plan hash; see
[V2-PLAN-REVIEW-99901.md](V2-PLAN-REVIEW-99901.md)). A targeted agent review of this round is recorded below.

## Targeted review of the fix round (2026-12-06, code `0d3d796`, docs `d13023e`)

One fresh agent, own clone, read-only, scope limited to `485a383..d13023e`. **Not a human review and not an audit.**

- S2-01/R2-1, S2-02, S2-03, S2-05/R2-6, R2-2, R2-3, R2-4: **fixed** (each checked against the code; no live-mode
  bypass: every `ALLOW_*` path is refused when broadcasting). S2-04 and S2-06 are documented without over-claiming.
  The backup-signer procedure cannot produce a transaction approval and sends nothing.
- 232 Foundry tests pass. The plan rebuilt from mainnet matches every field, including the plan hash
  `0x0cc0456995ebce06d32f11bdd93436aa5a454e5bc1d6128db35c6c24282142bd`. `safe-check.sh`: all three Safes PASS, nonce 1.
- New, **Low (accepted by the owner on 2026-12-06 for the current verified Safe configuration; condition: `R=$R EXPECT_NONCE=1 bash ops/safe-check.sh` on all three Safes exactly as in Check 3 of [V2-PLAN-REVIEW-99901.md](V2-PLAN-REVIEW-99901.md), each ending `PASS`, `exit 0`, right before the broadcast):** the deploy check compares the Owner and guardian Safes' signer lists but
  does not refuse the Owner Safe itself being a guardian signer (or the reverse). It does not apply to the real
  Safes: their signers are plain wallets, and `safe-check.sh` in the review packet refuses any role or Safe as a
  signer. A fix would touch only the deploy script (not the contracts or the plan), but needs another review round.
- Info: stale comments in `script/DeployChecks.sol` about removed helpers (cosmetic).
- Verdict: **no material findings.**
