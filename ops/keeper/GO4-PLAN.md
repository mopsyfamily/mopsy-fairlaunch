# GO #4: keeper on the existing VPS

This is the plan for installing the keeper on a VPS that already runs other services, and for activating it only
with approval. What the keeper does is in [docs/KEEPER.md](../../docs/KEEPER.md). The files and commands are in
[README.md](README.md).

## Verified so far (2026-12-03, no transaction sent)

| Check | Result |
|---|---|
| Keeper unit tests (`node --test scripts/keeper.test.mjs`) | 6/6: config gate, atomic state, single-instance lock, webhook alerts, health states, EIP-7702 wallets |
| Fork e2e (`zz-keeper.spec.ts`, real contracts) | 8/8: crash recovery with each holder paid once, no double payouts, batches under the gas cap, low-balance and gas-spike holds with alerts, fee routing, pruning |
| Real-wallet fork run | keeper paid MetaMask and Rabby holders exactly what each was owed; an immediate rerun sent 0 transactions |
| **Mainnet dry run** (public RPC, no key, no `--send`) | factory `0xbBc6…3C8B`; 0 launches; nothing sent; `status.json` written; first full scan took 53 s |
| Mainnet send guard | with a key and `--send` but no `KEEPER_MAINNET`, it refuses ("refusing to send on a non-local RPC…") |
| Health check on that status | "keeper healthy", exit 0 |
| `install.sh`, `keeperctl.sh` | `bash -n` passes. `install.sh` now checks `/usr/bin/node`, the binary the units run |
| Elysium (mainnet) | about 9.6 blocks/s, gas about 0.5 gwei, block gas limit about 1.1e15 (the keeper's own 25M per-transaction cap applies) |

Still to verify, on the VPS itself:
- `systemd-analyze verify`;
- that the hardened unit actually starts;
- a dry run as the service user.

## VPS preflight (2026-12-03, read-only)

The VPS was reached over SSH with key authentication, and its host key matched the operator's `known_hosts` entry.
Host address, provider, login and key details are kept out of this repository.

| Check | Result |
|---|---|
| OS, systemd | Ubuntu LTS with systemd |
| Node | 24.22.1 at `/usr/bin/node`; npm, rsync, git and curl present. The other projects use the same Node, so don't upgrade it as part of MOPSY |
| Resources | 4 vCPU, 8 GB RAM (6.7 GB available), no swap, disk 81% used with 31 GB free |
| Clock | NTP synced |
| Name and path conflicts | none: no `mopsy-keeper` user, `/opt/mopsy`, `/etc/mopsy-keeper` or `mopsy*` units |
| Elysium RPC from the VPS | reachable (`eth_chainId` = `0x1863d`) |
| Other projects | Other services share the host (Node, nginx, database). Don't change them as part of MOPSY |

**Getting the code there:** the repository is private, so the VPS gets no GitHub credentials. Copy a `git archive` of
the reviewed commit over SSH:

```
git archive --format=tar <commit> | ssh <admin>@<keeper-host> 'mkdir -p <src-dir> && tar -x -C <src-dir>'
```

`install.sh` then runs from `<src-dir>`. It fetches the npm packages itself, which needs outbound HTTPS to the
npm registry.

## Blockers and decisions

1. **VPS access:** resolved. The preflight passed (above).
2. **The keeper's RPC:**
   - **Alchemy's free tier can't serve the keeper.** It allows 10 blocks per `eth_getLogs`, and a 15-minute pass on
     Elysium covers about 8,600 blocks per scanned contract.
   - The site's Alchemy key is also restricted by Origin, so a server can't use it.
   - Options:

     | Option | Range per `eth_getLogs` | Cost | Notes |
     |---|---|---|---|
     | **A. Public Kinetiq RPC** `https://rpc.elysium.kinetiq.xyz` (recommended to start) | wide; limit of 10,000 logs per call, which the keeper splits around | $0 | no key, no SLA, rate-limited (about 7–8 requests/s measured) |
     | **B. Alchemy pay-as-you-go**, app `mopsy-keeper` restricted to the VPS IP | 10,000 blocks | about $0.52 per million compute units; roughly a few dollars a month (estimate below) | needs billing |

   - The keeper takes one `RPC_URL` and has no failover. Payouts aren't time-critical: a failed pass retries next
     interval and alerts after 3 failures in a row.
3. **Order:** activate only after the website is live (GO-LIVE-REMAINING §4). Payouts to holders of launches
   created before activation are still correct: the keeper pays whatever is owed on chain.

## Exact configuration

Put this in `/etc/mopsy-keeper/keeper.env` (root:mopsy-keeper, 0640, **no secrets**):

```
FACTORY=0xbBc63EC1fd469FFa18551B68Ce5B876297013C8B
RPC_URL=https://rpc.elysium.kinetiq.xyz        # option A; option B: the mopsy-keeper Alchemy URL (keep it on the VPS)
# KEEPER_MAINNET=enabled                        # stays commented until the activation GO
KEEPER_INTERVAL_SEC=900
KEEPER_MIN_BALANCE=0.05
MAX_GAS_PRICE_GWEI=5                            # ~10x today's 0.5 gwei; above it the pass sends nothing and alerts
MAX_TX_GAS=25000000
BATCH=200
SKIP_CONTRACTS=1
ALERT_WEBHOOK_URL=                               # Slack or Discord incoming webhook; you paste it on the VPS
```

Put the gas wallet key in `/etc/mopsy-keeper/keeper.key` (root:root, 0600):
- one line, `0x…`;
- a **new** key used only for keeper gas;
- you create it and paste it on the VPS yourself; it never goes in chat, git or the env file.

Leave `MIN_PAYOUT_WEI` unset. It then defaults to 10× one holder's gas, about 0.000325 HYPE at 0.5 gwei.

## Steps

| # | Step | Who | Approval |
|---|---|---|---|
| 1 | **Read-only preflight** (below): OS, systemd version, `/usr/bin/node` ≥ 24, npm, rsync, disk, memory, running services, existing `/opt/mopsy` or `mopsy-keeper` user, clock sync, outbound HTTPS to the RPC | me, over SSH | **yes** (SSH access) |
| 2 | Copy a `git archive` of the reviewed commit to `<src-dir>` (no credentials on the VPS) | me | **yes** |
| 3 | `sudo ops/keeper/install.sh`. It creates the system user `mopsy-keeper`, `/opt/mopsy` (code and production dependencies, about 300 MB), `/etc/mopsy-keeper` (env from the example) and 3 unit files, then runs `systemctl daemon-reload` and `systemd-analyze verify`. It **doesn't** enable or start anything, and touches no other service | me | **yes** (root changes) |
| 4 | Fill `keeper.env` as above, without `KEEPER_MAINNET` | me (no secrets) | with 3 |
| 5 | `sudo ops/keeper/keeperctl.sh dry-run` as the service user: a mainnet read with nothing sent | me | with 3 |
| 6 | Create the webhook and paste `ALERT_WEBHOOK_URL` on the VPS; trigger a test alert | you | yours |
| 7 | Create the keeper gas wallet and write `keeper.key` (0600 root) | you | yours |
| 8 | **Fund** the gas wallet: 0.5 HYPE recommended | you | **GO** |
| 9 | Uncomment `KEEPER_MAINNET=enabled`, then `keeperctl.sh start` (it refuses without the flag and a 0600 root key). It enables the service and the health timer | me or you | **GO (activation)** |
| 10 | Watch the first pass: `keeperctl.sh status` and `logs`; check `status.json`, `sent`, `errors` and the alerts | me | after 9 |

The read-only preflight for step 1 doesn't write anything:

```
uname -a; head -3 /etc/os-release; systemctl --version | head -1
ls -l /usr/bin/node && /usr/bin/node -v; command -v npm rsync git
df -h / /opt /var/lib; free -m; timedatectl | grep -i synchronized
systemctl list-units --type=service --state=running --no-pager
id mopsy-keeper; ls -d /opt/mopsy /etc/mopsy-keeper /var/lib/mopsy-keeper
curl -s -X POST https://rpc.elysium.kinetiq.xyz -H 'content-type: application/json' \
  --data '{"jsonrpc":"2.0","id":1,"method":"eth_chainId","params":[]}'
```

Other services: the keeper has its own user, its own paths (`/opt/mopsy`, `/etc/mopsy-keeper`, `/var/lib/mopsy-keeper`)
and its own unit names. It opens no ports, and its memory is capped at 1 GB (`MemoryMax`). If step 1 finds anything
already using those names, stop and decide before step 3.

## Estimated operating costs

| Item | Estimate |
|---|---|
| Gas, first payout to a holder | about 60k gas; 1,000 holders ≈ 0.030 HYPE at 0.5 gwei (measured on the fork) |
| Gas, later rounds | about 25k gas per holder; 1,000 holders ≈ 0.0125 HYPE per round |
| Gas, fees | `distribute` about 0.10–0.15M gas per launch with pending fees; `sweepProtocol` + `forward` about 0.17M gas; each under 0.0001 HYPE |
| Payouts only when worth it | a holder is paid once owed at least 10× their gas (about 0.000325 HYPE); smaller amounts wait or can be claimed |
| Rough gas per day | quiet: under 0.01 HYPE; busy (10 launches × 1,000 holders paid daily): about 0.13 HYPE. **Fund 0.5 HYPE**; alert below 0.05 |
| RPC, option A | $0 |
| RPC, option B | idle, about 2 `eth_getLogs` + a few calls per pass (96 passes/day); 10 active launches, roughly 30 requests per pass ≈ 90k requests/month ≈ a few million compute units ≈ **$1–4/month** (estimate) |
| VPS | existing; about 300 MB of disk, idle CPU between passes, at most 1 GB of memory |
| Alerts | free (Slack or Discord webhook) |

The HYPE costs are in HYPE; the dollar amount depends on its price (about $61 on 2026-12-03).

## Stop or roll back

- **Stop:** `keeperctl.sh stop`. The current pass finishes and the state is kept.
- **Remove:** `systemctl disable --now mopsy-keeper.service mopsy-keeper-health.timer`, remove the 3 unit files and
  `/opt/mopsy`, then move the remaining HYPE out of the gas wallet.

Funds at risk are only the gas wallet's HYPE. The keeper never holds protocol or holder funds.
