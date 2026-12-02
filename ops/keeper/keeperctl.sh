#!/usr/bin/env bash
# Safe start/stop for the MOPSY keeper on the VPS (run as root).
#   keeperctl.sh dry-run   one pass that sends nothing (as the service user, with the real config)
#   keeperctl.sh start     refuses unless KEEPER_MAINNET=enabled is set and the key file exists; enables the health timer
#   keeperctl.sh stop      SIGTERM: the current pass finishes, the lock is released
#   keeperctl.sh status    service state, health check and the last status file
#   keeperctl.sh logs      follow the journal
set -euo pipefail
ENV=/etc/mopsy-keeper/keeper.env
KEY=/etc/mopsy-keeper/keeper.key
STATE=/var/lib/mopsy-keeper
cd /opt/mopsy/web

run_as() { runuser -u mopsy-keeper -- env $(grep -v '^#' "$ENV" | grep . | xargs) KEEPER_DIR="$STATE" "$@"; }

case "${1:-}" in
  dry-run)
    install -d -m 0700 -o mopsy-keeper -g mopsy-keeper "$STATE"
    # No key and no --send: the keeper reports what it would do and sends nothing.
    run_as node scripts/keeper.mjs
    ;;
  start)
    grep -q '^KEEPER_MAINNET=enabled' "$ENV" || { echo "refusing: KEEPER_MAINNET=enabled is not set in $ENV (activation needs approval)"; exit 1; }
    [ -f "$KEY" ] || { echo "refusing: $KEY is missing"; exit 1; }
    [ "$(stat -c '%a %U' "$KEY")" = "600 root" ] || { echo "refusing: $KEY must be mode 600, owned by root"; exit 1; }
    systemctl enable --now mopsy-keeper.service mopsy-keeper-health.timer
    systemctl --no-pager status mopsy-keeper.service | head -5
    ;;
  stop)
    systemctl disable --now mopsy-keeper-health.timer || true
    systemctl stop mopsy-keeper.service
    echo "stopped; state kept in $STATE"
    ;;
  status)
    systemctl --no-pager status mopsy-keeper.service | head -5 || true
    run_as node scripts/keeper-health.mjs || true
    [ -f "$STATE/status.json" ] && cat "$STATE/status.json"
    ;;
  logs)
    journalctl -u mopsy-keeper.service -f
    ;;
  *)
    echo "usage: $0 dry-run|start|stop|status|logs"; exit 2
    ;;
esac
