#!/usr/bin/env bash
# Installs the MOPSY keeper on a Linux VPS with systemd. It installs and checks; it does NOT enable or start the
# keeper and never touches a key. Idempotent. Run as root from a checkout of the repository:
#   sudo ops/keeper/install.sh            # installs to /opt/mopsy
# Then follow ops/keeper/README.md (key, env file, dry run, and activation only with approval).
set -euo pipefail

REPO="$(cd "$(dirname "$0")/../.." && pwd)"
DEST=/opt/mopsy
NODE_MAJOR_MIN=24

[ "$(id -u)" = 0 ] || { echo "run as root"; exit 1; }
command -v systemctl >/dev/null || { echo "systemd is required"; exit 1; }
# The units run /usr/bin/node (not whatever is first on root's PATH, e.g. an nvm install): check that binary.
[ -x /usr/bin/node ] || { echo "Node.js ${NODE_MAJOR_MIN}+ is required at /usr/bin/node (the units run it; it runs the .ts ABI module directly)"; exit 1; }
major="$(/usr/bin/node -p 'process.versions.node.split(".")[0]')"
[ "$major" -ge "$NODE_MAJOR_MIN" ] || { echo "Node.js ${NODE_MAJOR_MIN}+ required at /usr/bin/node, found $(/usr/bin/node -v)"; exit 1; }
command -v npm >/dev/null && command -v rsync >/dev/null || { echo "npm and rsync are required"; exit 1; }

# A system user with no shell and no home.
id mopsy-keeper >/dev/null 2>&1 || useradd --system --no-create-home --shell /usr/sbin/nologin mopsy-keeper

# Code: only what the keeper needs (web/keeper, web/scripts, the generated ABI, package files), owned by root.
install -d -m 0755 "$DEST/web"
rsync -a --delete --exclude node_modules --exclude .next* --exclude test-results --exclude .keeper \
  "$REPO/web/keeper" "$REPO/web/scripts" "$REPO/web/package.json" "$REPO/web/package-lock.json" "$DEST/web/"
install -d -m 0755 "$DEST/web/src/lib"
install -m 0644 "$REPO/web/src/lib/abi.ts" "$DEST/web/src/lib/abi.ts"
(cd "$DEST/web" && npm ci --omit=dev --ignore-scripts --no-audit --no-fund >/dev/null)
chown -R root:root "$DEST"

# Config: env file (no secrets) and the key file placeholder location; never overwritten.
install -d -m 0750 -o root -g mopsy-keeper /etc/mopsy-keeper
[ -f /etc/mopsy-keeper/keeper.env ] || install -m 0640 -o root -g mopsy-keeper "$REPO/ops/keeper/keeper.env.example" /etc/mopsy-keeper/keeper.env

# Units: installed, not enabled, not started.
install -m 0644 "$REPO/ops/keeper/mopsy-keeper.service" /etc/systemd/system/mopsy-keeper.service
install -m 0644 "$REPO/ops/keeper/mopsy-keeper-health.service" /etc/systemd/system/mopsy-keeper-health.service
install -m 0644 "$REPO/ops/keeper/mopsy-keeper-health.timer" /etc/systemd/system/mopsy-keeper-health.timer
systemctl daemon-reload
systemd-analyze verify /etc/systemd/system/mopsy-keeper.service /etc/systemd/system/mopsy-keeper-health.service || true

echo
echo "Installed to $DEST. Nothing is running. Next (ops/keeper/README.md):"
echo "  1. put the gas wallet key in /etc/mopsy-keeper/keeper.key (root:root 0600)"
echo "  2. edit /etc/mopsy-keeper/keeper.env (FACTORY, RPC_URL, ALERT_WEBHOOK_URL)"
echo "  3. ops/keeper/keeperctl.sh dry-run"
echo "  4. only after approval: set KEEPER_MAINNET=enabled, then keeperctl.sh start"
