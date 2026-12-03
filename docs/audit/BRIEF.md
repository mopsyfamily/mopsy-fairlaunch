# Audit brief: MOPSY V1 (Uniswap v4 fair-launch protocol on Kinetiq Elysium)

**Request:** a private security review of about 954 nSLOC of Solidity, plus about 370 nSLOC of deployment and
verification scripts, before the protocol opens to the public.

## Summary

MOPSY launches fixed-supply ERC20 tokens straight into a Uniswap v4 pool on Kinetiq Elysium (EVM, chain 99901, native
HYPE). A launch is one transaction:
1. it creates the token;
2. registers the pool's configuration with the MOPSY hook;
3. initializes the pool;
4. puts the whole supply into a single-sided position whose NFT is locked forever;
5. optionally performs a creator buy capped at 10% of supply, part of which can be locked.

The hook charges a per-launch fee tier (1, 2, 3 or 5%), with a fixed 0.4% protocol share inside it. The rest goes to
up to two creator-chosen destinations: the creator wallet, a recipient wallet, or holder rewards streamed over one hour.

## Status and why now

- **Deployed and immutable** on Elysium mainnet: no proxies, no upgrades, no pause. Sources are verified on the
  explorer, and the bytecode matches the audit commit (evidence in REQUEST.md §2).
- **No launches yet.** The website is in pre-launch mode.
- **Timing:** we want an independent review **before** public use. Findings would be handled by disallowing new
  launches (the owner Safe's only power) and deploying a corrected factory if needed.

## Scope

| Contract | nSLOC | Focus |
|---|---:|---|
| `FairLaunchFactory` | 342 | atomic launch, `unlockCallback` settlement of the creator buy, caps, locks, route validation |
| `FairLaunchHook` | 301 | v4 hook deltas (exact-in/out, partial fills), fee tiers, protocol share, distribution |
| `LaunchToken` | 143 | magnified-dividend rewards streamed over 1 h, exclusions, batch `payout` |
| `VestingVault`, `PermanentLPLocker`, `ProtocolFeeVault`, `Elysium` | 168 | custody, permissionless fixed-destination payouts |
| Scripts (`Deploy.s.sol`, `DeployChecks.sol`, `Verify.s.sol`) | 370 | deployment gates, dependency pinning, bytecode verification |

- **Commit:** `89b3ab637a674df60b4f09ceb1cca03b6437ee03` (tag `v1-audit`).
- **Toolchain:** solc 0.8.26, via_ir, 200 runs, cancun.
- **External dependencies:** the Uniswap v4 PoolManager and PositionManager, Permit2 and WHYPE (an upgradeable
  proxy we don't control).

## What we provide

- A technical handoff covering architecture, custody, fee accounting, invariants, known risks, internal findings R-01
  to R-09 with fixes, the Slither triage, and questions for the auditors.
- 131 Foundry tests on an Elysium fork (unit, fuzz and invariant) and 39 Node tests.
- Browser end-to-end tests against the real deployed factory on a fork.
- The deployment record and verification script.
- A responsive point of contact.

## Specific questions

1. The hook's return deltas against the exact v4-core on Elysium: exact-output gross-up, the partial-fill check, and
   fees on the unspecified side.
2. The holder-reward stream math under adversarial ordering, multi-hop routes and pay-first routers (including the
   F-01 pause fix).
3. The creator buy's `unlockCallback` settlement: anything stranded or re-entered?
4. Fee routing and conservation across all routes; rounding; the 1 wei kept per bucket.
5. Deployment gates: hook salt mining, address prediction, `EXPECTED_*` checks, bytecode matching.
6. Elysium specifics: hook address flags, transient storage, Permit2, block timing.
7. Impact of a WHYPE upgrade on fee custody and payouts, and mitigations within an immutable deployment.

## What we ask of you

- A fixed quote and earliest start date, the team size and duration, and any preconditions such as KYC or payment
  terms.
- A report with severity-rated findings that state, for each finding, whether it affects existing launches.
- A fix review if we deploy a corrected factory.
- Your policy on publishing the report.

---

### Before sending: information only the owner can supply

- Legal entity or name for the engagement contract and invoicing, and a contact email.
- Budget range and target start date (MOPSY stays in pre-launch until the report is in).
- How auditors get the code: GitHub read access to the private repo (each firm sends GitHub handles), or a
  `git archive` of `v1-audit`.
- Whether the report may be published, and when.
- Payment method (fiat or crypto) and any NDA.
