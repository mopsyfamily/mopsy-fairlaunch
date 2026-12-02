# Keeper: automatic payouts

Holders get their WHYPE rewards in their wallets without claiming or signing. Fee recipients, share recipients and
the treasury get theirs without anyone clicking. A keeper does this by calling permissionless functions that can only
pay destinations fixed on chain:

| Call | Pays | Who could redirect it |
|---|---|---|
| `LaunchToken.payout(holders, minAmount)` | each listed holder its own accrued rewards, to the holder | nobody |
| `FairLaunchHook.distribute(pool)` | the token (holders' part), the fee recipient, the share recipient | nobody |
| `FairLaunchHook.sweepProtocol()` | the ProtocolFeeVault | nobody |
| `ProtocolFeeVault.forward()` | the treasury Safe | nobody |

The keeper key only pays gas. It never receives funds, and losing it costs only its HYPE balance.

## Running it

```
cd web
FACTORY=0x... node scripts/keeper.mjs                                   # dry run: prints the plan, sends nothing
FACTORY=0x... KEEPER_PRIVATE_KEY=0x... node scripts/keeper.mjs --send   # sends
```

| Env | Default | Meaning |
|---|---|---|
| `RPC_URL` | public Elysium RPC | use the dedicated RPC in production |
| `BATCH` | 200 | holders per `payout` transaction (about 12M gas for first payouts) |
| `MIN_PAYOUT_WEI` | 10 × the gas cost of one holder at the current gas price | skips holders owed less than their payout costs; they keep the amount |
| `SKIP_CONTRACTS` | on | doesn't push to contract holders, which may not be able to use WHYPE; they can still claim |
| `LOG_CHUNK` | 50,000 | blocks per `getLogs` request when discovering holders |

## Funding and operation (decided: MOPSY ops keeper)

- **Wallet:** a dedicated low-value EOA, funded with HYPE from MOPSY's operations budget, never from the protocol fee
  vault or holder rewards.
- **Schedule:** run every 15–60 minutes. Holder rewards stream over an hour, so more often gains little.
- **Where it runs:** not decided, and not deployed. Any scheduler that can hold the key works, for example a small VM
  or a scheduled CI job with the key as a secret. Don't run it on the public web app.
- **Monitoring:** watch the wallet's balance and `PayoutFailed` events. A failed holder keeps their amount and is
  retried on the next pass.

## Scale and limits

- **Gas:** a holder's first payout costs about 60,000 (two storage slots go from zero to non-zero); later payouts about
  25,000. So 10,000 holders cost about 600M gas the first time, then about 250M per round.
- **Holder discovery** reads `Transfer` logs from the launch block on every pass. For large holder counts, keep an
  index (a database or an indexer such as Bitquery) instead of rescanning.
- **Dust:** below `MIN_PAYOUT_WEI` nothing is pushed. Holders can still claim it themselves in Portfolio.
- **Time-weighting is unchanged:** a payout pays only what has streamed. Tokens bought just before a pass get nothing
  from earlier fees.
