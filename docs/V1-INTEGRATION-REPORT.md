# V1 integration: report

Branch `feat/v1-integration`, stacked on PR #13 (`feat/v1-upgrades`) → PR #12 → PR #7. **No contract changes**: `src`,
`script`, `test` and `foundry.toml` are identical to PR #13. Nothing is merged, deployed or broadcast, and the
keeper is not activated.

## Review of PR #13: confirmed issues, all fixed here

| # | Issue | Fix |
|---|---|---|
| 1 | The keeper treated **EIP-7702 delegated wallets** (code `0xef0100…`) as contracts and skipped them, so holders using 7702 smart-account wallets got no automatic payouts. Found on the fork: anvil's own test accounts are 7702-delegated on Elysium. | `isContract` treats a delegation designator as a wallet. Unit test, and the E2E now pays those holders |
| 2 | The keeper rescanned every `Transfer` from the launch block on each pass and kept no state, so restarts were slow and there was no lock, gas cap, balance guard or alerting | Production keeper (below) |
| 3 | `/api/upload` had no rate limit | Per-IP and per-instance limit, plus a documented firewall rule |
| 4 | Token images were shown straight from a gateway, unverified | The SHA-256 is recorded at launch; bytes are hashed in the browser before display |

**Checked and not a bug:** WHYPE's current implementation (`0xf098…0542`) has no blacklist or pause functions; it's
a standard bridged-WETH-style token with `transferAndCall`. A blocked recipient making `distribute` revert remains an
upgrade risk for the audit, not a present defect.

## Completed work

1. **Automatic holder payouts, end to end on the fork** (`e2e/zz-keeper.spec.ts`):
   - 23 holders, 20 of them keyless wallets that never send a transaction, receive exactly their claimable WHYPE.
   - A crash after the first payout batch recovers on the next pass with no double payment.
   - The holder index matches an independent log scan.
   - A rerun pays nothing.
   - A new holder is picked up from the saved scan position.
   - Batches stay under a 250K gas cap.
   - A low keeper balance or a gas-price spike holds all sends and raises an alert; the work goes out once cleared.
   - Failed transfers: the Foundry unit test, since WHYPE can't be made to fail on the fork.
2. **Production keeper** (`web/keeper/core.mjs`, `web/scripts/keeper.mjs`, [KEEPER.md](KEEPER.md)):
   - persistent incremental index, written atomically after each transaction;
   - single-instance lock with takeover of a stale lock;
   - batch size shrunk to fit `MAX_TX_GAS`, gas = estimate + 25% + 25,000;
   - `MAX_GAS_PRICE_GWEI` and `KEEPER_MIN_BALANCE` holds;
   - webhook alerts (Slack/Discord), `status.json` for monitoring, `--loop` with clean shutdown;
   - per-launch isolation, so one failing launch doesn't stop the rest;
   - sending refused off a local fork unless `KEEPER_MAINNET=enabled`.
   Gas comes only from the keeper wallet.
3. **Pinata uploads**:
   - Checks: same origin, rate limit, ≤ 1 MB, byte-sniffed type (SVG refused), browser hash = server hash.
   - The launch records `[CID, type, SHA-256]`.
   - `VerifiedImage` shows an image only if the fetched bytes match; tampered gateway bytes are caught (E2E).
   - Credentials you provide: listed below.
4. **Vault, protocol revenue, revenue share, conservation:**
   - On the fork: every `FeeTaken` on the test pool has `protocolFee = fee × 40 / tier`.
   - The hook's WHYPE claims equal the sum of every pool's pending fees plus the pending protocol fee.
   - The share recipient was paid by `distribute`.
   - The vault forwarded everything to the treasury (`totalForwarded` > 0, vault balance 0).
   - Foundry: four-way conservation fuzz and the stateful invariants (unchanged, passing).
5. **Wizard, presets, quote assets, LP lock and existing flows:** covered by the full browser suite (results below).
   Quote assets are unchanged: WHYPE only ([QUOTE-ASSETS.md](QUOTE-ASSETS.md)).

## Results (local)

| Suite | Result |
|---|---|
| Foundry (pinned fork) | 108/108 |
| Fee, share, payout and stream suites on current mainnet state | 38/38 |
| Browser E2E on a fork with the PR #13 contracts | 57 passed, 5 skipped by design |
| Pre-launch build | 4/4 |
| Unit (node: economics, links, supply, blockAt, image, keeper) | 35/35 |
| Types, lint, `forge fmt` | clean |
| `npm audit` | 0 vulnerabilities |

The browser suite adds 6 keeper tests and the image hash and tamper checks. It includes the launch/trade, LP lock,
vesting, presets, revenue share, phone layouts, accessibility and performance specs.

**Gas** (unchanged from PR #13):
- Repeat swaps: 193,619 without rewards, 216,963 with them.
- A swap after a sweep, or a sweep plus distribute, costs no more than before.
- Payouts: 59,738 per holder the first time, 25,322 after that.

## Credentials and inputs needed from you

| Item | Where | Notes |
|---|---|---|
| Pinata scoped key (JWT) with only `pinFileToIPFS` | Vercel Production env `PINATA_JWT` (sensitive) | Uploads stay off until it's set |
| Vercel Firewall rate-limit rule on `/api/upload` | Vercel dashboard | For example 20/min per IP; the in-app limit is per instance |
| IPFS gateway (optional) | `NEXT_PUBLIC_IPFS_GATEWAY` | For example a Pinata dedicated gateway |
| Keeper gas wallet and its HYPE | keeper host secret `KEEPER_PRIVATE_KEY` | A fresh low-value EOA, funded from the operations budget |
| Alert webhook | keeper host `ALERT_WEBHOOK_URL` | Slack or Discord |
| Keeper host | your choice | Always on, persistent disk, one instance |
| Treasury Safe, owner Safe, deployer, dedicated RPC | deployment | As before ([MAINNET-READINESS.md](MAINNET-READINESS.md)) |

## Remaining blockers before mainnet

- External audit of PR #7, F-01, PR #12 and PR #13 (contracts), plus this branch's off-chain pieces.
- The credentials above, and a decision on where the keeper runs.
- Deployment, then explicit approval to set `KEEPER_MAINNET=enabled`.
- Real-wallet QA of the new wizard fields and payouts.

## External audit scope (additions)

- **Contracts:** unchanged from PR #13's scope.
- **Keeper:** check that every call is permissionless with fixed destinations; recovery and double-payment
  reasoning; the 7702 handling; gas and balance holds.
- **`/api/upload`:** abuse limits, type sniffing, the hash protocol, and that `PINATA_JWT` never reaches the browser.
- **`VerifiedImage` / `fetchVerifiedImage`:** hash, type and size checks before display; CSP (`connect-src` and
  `img-src` limited to the gateway).
- **Metadata decoding:** untrusted on-chain JSON is re-validated (CID, type and SHA-256 formats).
