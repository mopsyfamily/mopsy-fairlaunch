# Keeper on a VPS

How to install the MOPSY keeper on an existing Linux VPS with systemd. Installing never starts it. It runs on mainnet
only after deployment **and** your explicit activation (`KEEPER_MAINNET=enabled`, then `keeperctl.sh start`). What
the keeper does is in [docs/KEEPER.md](../../docs/KEEPER.md).

## Requirements

- Linux with systemd 250 or newer (for `LoadCredential` and `%d`), Node.js 24+, `rsync`, `git`.
- About 300 MB of disk for the code and dependencies; the state is a few MB even at 10,000 holders per launch.
- Outbound HTTPS to the Elysium RPC and the alert webhook. No inbound ports.

## Files

| File | Installed to | Purpose |
|---|---|---|
| `mopsy-keeper.service` | `/etc/systemd/system/` | the keeper: `node scripts/keeper.mjs --send --loop`, hardened, one process |
| `mopsy-keeper-health.service` + `.timer` | `/etc/systemd/system/` | health check every 5 minutes, alerts on warning or critical |
| `keeper.env.example` | `/etc/mopsy-keeper/keeper.env` (0640) | configuration, no secrets |
| *(you create)* | `/etc/mopsy-keeper/keeper.key` (root, 0600) | the gas wallet private key, given to the service as a systemd credential |
| `keeperctl.sh` | run from the checkout | dry run, start (with guards), stop, status, logs |

State lives in `/var/lib/mopsy-keeper` (`state.json` holder index, `status.json`, `keeper.lock`). systemd creates it
with mode 0700, owned by the service user.

## Install (no keeper runs)

```
git clone https://github.com/mopsyfamily/mopsy-fairlaunch.git mopsy-src && cd mopsy-src
git checkout <the reviewed release commit>
sudo ops/keeper/install.sh
```

## Configure

1. **Gas wallet:** a fresh EOA used only for keeper gas. Never reuse the deployer, owner, treasury or any wallet that
   holds funds. Put its private key on one line:
   ```
   sudo install -m 600 -o root -g root /dev/null /etc/mopsy-keeper/keeper.key
   sudo nano /etc/mopsy-keeper/keeper.key        # paste 0x..., save
   ```
2. **Configuration:** edit `/etc/mopsy-keeper/keeper.env`: `FACTORY` (from the deployment record), `RPC_URL` (the
   dedicated RPC) and `ALERT_WEBHOOK_URL`. Leave `KEEPER_MAINNET` commented out.
3. **Dry run** (no key used, nothing sent): `sudo ops/keeper/keeperctl.sh dry-run`. It prints what would be paid.

## Activate (only with approval, after deployment)

1. Fund the gas wallet (for example 0.5 HYPE; see the cost table in docs/KEEPER.md).
2. Uncomment `KEEPER_MAINNET=enabled` in `/etc/mopsy-keeper/keeper.env`.
3. `sudo ops/keeper/keeperctl.sh start`. It refuses unless the flag is set and the key file is root-owned with mode 0600.
   It then enables the service and the health timer.

## Operate

| Need | Command |
|---|---|
| State, health and the last pass | `sudo ops/keeper/keeperctl.sh status` |
| Logs | `sudo ops/keeper/keeperctl.sh logs` (journald) |
| Stop safely | `sudo ops/keeper/keeperctl.sh stop`: SIGTERM, the current pass finishes (up to 300 s), the lock is released, state is kept |
| Pause for a gas spike | nothing to do: above `MAX_GAS_PRICE_GWEI` it holds and alerts by itself |
| Rotate the gas key | stop, replace `keeper.key`, move any remaining HYPE, start |
| Upgrade | stop, `git pull` the reviewed commit, rerun `install.sh`, `dry-run`, start |

**Restart recovery:** systemd restarts the keeper after a crash (60 s delay, at most 5 times an hour). Payouts are
recorded on chain, so a restarted pass pays only what is still owed. The holder index resumes from `state.json`,
which is written atomically after every transaction.

**One instance only:** systemd runs one process, and `keeper.lock` refuses a second keeper even if one is started by
hand. A lock left by a crashed keeper is taken over after 30 minutes.

**Monitoring:** the health timer alerts to `ALERT_WEBHOOK_URL` when:
- the last successful pass is older than 3 intervals;
- 3 passes in a row failed;
- the gas wallet is below `KEEPER_MIN_BALANCE`;
- sends are being held (gas price).

The keeper alerts on the same conditions itself, during each pass. For an external monitor, run
`node scripts/keeper-health.mjs` (exit 0, 1 or 2).

## Not verified here

`install.sh` and the unit files were written and syntax-checked on Windows. `systemd-analyze verify` runs on the VPS
during install. Do a first install and dry run on the VPS before activation.
