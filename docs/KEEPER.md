# Keeper: automatic payouts

Holders get their WHYPE rewards in their wallets without claiming or signing. Fee recipients, share recipients and
the treasury get theirs without anyone clicking. The keeper does this by calling permissionless functions that can
only pay destinations fixed on chain:

| Call | Pays | Who could redirect it |
|---|---|---|
| `LaunchToken.payout(holders, minAmount)` | each listed holder its own accrued rewards, to the holder | nobody |
| `FairLaunchHook.distribute(pool)` | the token (holders' part), the fee recipient, the share recipient | nobody |
| `FairLaunchHook.sweepProtocol()` | the ProtocolFeeVault | nobody |
| `ProtocolFeeVault.forward()` | the treasury Safe | nobody |

The keeper key only pays gas from its own HYPE. It never receives, holds or spends protocol or holder funds, and
losing it costs only its HYPE balance.

**Not activated.** Nothing runs on mainnet. Sending is refused on any non-local RPC unless `KEEPER_MAINNET=enabled`
is set, and that is a deliberate step for after deployment and your approval.

## Running it

```
cd web
FACTORY=0x... node scripts/keeper.mjs                                           # one dry-run pass, sends nothing
FACTORY=0x... KEEPER_PRIVATE_KEY=0x... node scripts/keeper.mjs --send            # one pass (local fork only)
FACTORY=0x... KEEPER_PRIVATE_KEY=0x... KEEPER_MAINNET=enabled node scripts/keeper.mjs --send --loop   # production
```

| Env | Default | Meaning |
|---|---|---|
| `RPC_URL` | public Elysium RPC | use the dedicated RPC in production |
| `KEEPER_PRIVATE_KEY` | — | the gas wallet; keep it in the host's secret store |
| `KEEPER_MAINNET` | unset | must be `enabled` to send anywhere but a local fork |
| `KEEPER_INTERVAL_SEC` | 900 | time between passes with `--loop` |
| `KEEPER_DIR` | `.keeper` | where `state.json` (holder index), `status.json` and `keeper.lock` live; use a persistent disk |
| `BATCH` | 200 | holders per `payout`, shrunk automatically to fit `MAX_TX_GAS` |
| `MAX_TX_GAS` | 25,000,000 | gas cap per transaction (sent with estimate + 25% + 25,000) |
| `MAX_GAS_PRICE_GWEI` | unset | above it, the pass sends nothing and alerts |
| `KEEPER_MIN_BALANCE` | 0.05 (HYPE) | below it, the pass sends nothing and raises a critical alert |
| `MIN_PAYOUT_WEI` | 10 × one holder's gas cost | holders owed less wait (they keep it, or can claim) |
| `SKIP_CONTRACTS` | on | doesn't push to contract holders. EIP-7702 delegated wallets count as wallets and are paid |
| `ALERT_WEBHOOK_URL` | unset | Slack or Discord webhook for warnings and critical alerts |
| `LOG_CHUNK` | 50,000 | blocks per `getLogs` request |

## How it stays correct

- **No double payouts.** The contracts record every payout (`claimedRewards`), and a payout pays only what is still
  owed. A pass after a crash recomputes everything from chain state. The keeper keeps no record of payments, only an
  index.
- **Restart recovery.** `state.json` holds the holder index and scan cursors. It's written atomically after every
  sent transaction and at the end of each pass, so a restart resumes scanning where it stopped. Tested by crashing
  mid-pass on the fork: the next pass paid everyone exactly once.
- **Single instance.** `keeper.lock` is created exclusively. A second keeper exits. A lock older than twice the
  interval (or 30 minutes) is treated as a crashed keeper and taken over.
- **Monitoring.** `status.json` records `lastRun`, `lastSuccess`, `sent`, `errors`, `balanceWei`, `held` and
  `consecutiveFailures`. Alert when `lastSuccess` is older than about 3 intervals. The keeper itself alerts on low
  balance, gas-price holds, failed launches and 3 failures in a row.
- **One launch failing doesn't stop the others.** Each launch, and the protocol sweep, is tried separately and
  retried next pass.
- **Time-weighting is unchanged.** A payout pays only what has streamed, so tokens bought just before a pass get
  nothing from earlier fees.

## Operations

- **Wallet:** a dedicated EOA holding only gas HYPE from MOPSY's operations budget, never from the fee vault or
  holder rewards. With about 60K gas per first payout, 25K after, and Elysium gas prices, 0.05–0.5 HYPE lasts a long
  time. Watch the alerts.
- **Host:** any always-on process with a persistent disk (a small VM, or a container with a volume). Don't run it in
  the public web app. Run one instance.
- **Scale:** measured on the fork (`e2e/stress-payouts.spec.ts`), with a crash after the third payout batch and a
  recovery pass. Every holder was paid exactly once, with one `RewardsClaimed` event per holder:

  | Holders | Payout gas, total (per holder) | HYPE at 0.5 gwei | Payout txs (largest) | RPC requests (crash + recovery + idle) |
  |---|---|---|---|---|
  | 1,000 | 59.5M (59,474) | 0.030 | 6 (11.8M gas) | 400 + 66 + 50 |
  | 10,000 | 573M (57,313) | 0.287 | 51 (11.8M gas) | 530 + 239 + 85 |

  - Later rounds cost about 25,000 gas per holder (`test_gas_batchOf200`).
  - A recovery pass sent 48 batches in 16 s on the fork.
  - Holder discovery is incremental: only new blocks are scanned.
  - Code checks for new holders run in parallel batches of 100. They were sequential before the stress test, which
    took 157 s and 1,445 requests at 1,000 holders.
  - On a fork, the first pass over fresh addresses is slow (23 minutes at 10,000) because anvil fetches each address
    from the public RPC at about 7–8 requests per second. A real node doesn't have that cost, so the request counts
    above are the meaningful load figure.
