# V1 production readiness: report

Branch `feat/v1-production`, stacked on PR #14 → #13 → #12 → #7. **No contract changes** (`src`, `script` and
`foundry.toml` are identical to #13). The only Solidity added is the test helper `test/helpers/Spray.sol`. Nothing is
deployed or broadcast, no wallet is funded, and the keeper is not activated.

## Confirmed issue, fixed

**Keeper holder indexing didn't scale.** It checked each new holder's code with one RPC request at a time. The stress
test measured 157 s and 1,445 requests for the first pass at 1,000 holders. Now:
- code checks run in parallel batches of 100;
- the CLI's client uses JSON-RPC batching (100 calls per HTTP request).

After the fix: 11 s and 400 requests at 1,000 holders; 530 requests at 10,000.

## Measured: automatic payouts at scale

Run on the local Elysium fork with the PR #13 contracts (`E2E_STRESS=<n> npx playwright test stress-payouts`).
- **Setup:** n keyless holders, fees from trading, the one-hour streams run out.
- **Pass 1:** crashes after its 3rd payout transaction.
- **Pass 2:** recovers.
- **Pass 3:** must find nothing.

| | 1,000 holders | 10,000 holders |
|---|---|---|
| Every holder paid exactly its claimable amount | yes | yes |
| `RewardsClaimed` events (one per holder; plus seeding and trading wallets) | 1,003, none repeated | 10,003, none repeated |
| Payout gas, total | 59.5M | 573M |
| Gas per holder (first payout) | 59,474 | 57,313 |
| Keeper HYPE cost at Elysium's 0.50 gwei | 0.030 HYPE | 0.287 HYPE |
| Payout transactions (largest) | 6 (11.8M gas) | 51 (11.8M gas) |
| RPC HTTP requests: crash / recovery / idle pass | 400 / 66 / 50 | 530 / 239 / 85 |
| Recovery pass wall time (fork, instant mining) | 2.0 s | 16.3 s (48 batches) |
| Idle pass (nothing to pay) | 1.3 s | 2.2 s |

- **Later rounds:** cost about 25,300 gas per holder (Foundry `test_gas_batchOf200`), so 10,000 holders is about 0.13 HYPE per round.
- **Batch size:** the 200-holder default keeps batches at about 12M gas, under the keeper's 25M cap and Arbitrum
  Orbit's per-transaction limit.
- **Fork wall time:** the first pass over 10,000 fresh addresses took 23 minutes on the fork, because anvil fetches
  each new address from the public RPC at about 7–8 requests per second. That's a fork artifact; the request counts
  above are the real load.
- **Variance:** a repeat 1,000-holder run measured 42K gas per holder, because the holders already held WHYPE from
  the earlier run (no zero-to-non-zero writes). The first-run figures above are the ones to budget with.

## Keeper hosting (VPS), ready but not started

`ops/keeper/` and [ops/keeper/README.md](../ops/keeper/README.md):
- **Service:** a hardened systemd service that writes only to `/var/lib/mopsy-keeper`, with restart on failure and
  SIGTERM letting the current pass finish.
- **Key:** the gas wallet key is passed as a systemd credential (`LoadCredential`), never placed in the environment
  file.
- **Health:** a health check on a timer (stale passes, repeated failures, low balance, held sends, with webhook
  alerts), plus `scripts/keeper-health.mjs` for external monitors (exit 0, 1 or 2).
- **`install.sh`:** installs only; it never enables or starts anything.
- **`keeperctl.sh start`:** refuses unless `KEEPER_MAINNET=enabled` is set and the key file is root-owned with mode
  0600.
- **One instance only:** systemd plus the keeper's own lock file.
- **Restart recovery:** the state is saved atomically after every transaction, and payouts are recorded on chain.
- **Not verified on Linux:** written on Windows; the shell scripts pass `bash -n`, and `install.sh` runs
  `systemd-analyze verify` on the VPS.

## Pinata and the upload firewall

[PINATA.md](PINATA.md) covers:
- the exact steps for a key restricted to `pinFileToIPFS`;
- storing `PINATA_JWT` as a sensitive Vercel secret (dashboard or CLI);
- the Vercel Firewall rate-limit rule (dashboard steps and CLI);
- what to do if the key leaks.

It follows the Pinata and Vercel docs as of 2026-12-02; labels those pages don't state are marked.

**Server-side protections, verified** with `node scripts/upload-check.mjs` against a real `next start` and a mock
Pinata (15/15 pass):
- pre-launch 503, origin 403, size 413, type 415 (SVG refused), hash 400, rate limit 429 with `Retry-After`;
- the JWT is sent only server-to-Pinata;
- the JWT is absent from responses, pages and every client bundle, even when set at build time.

**Code change:** the Pinata URL can be overridden only by a local test (`PINATA_API_URL`, HTTPS or localhost).

## Real-wallet QA and audit package

- [WALLET-QA-V1.md](WALLET-QA-V1.md): wizard, image uploads, fees, vault, treasury Safe and automatic payouts, for a
  fork run and a mainnet run.
- [audit/README.md](audit/README.md): scope by PR and commit, dependencies with addresses and pinned codehashes,
  trust assumptions, threat model, invariants with their tests, known limitations, reproducible commands.

## Results at this branch's head

See the PR description for the final numbers of the full regression run.
