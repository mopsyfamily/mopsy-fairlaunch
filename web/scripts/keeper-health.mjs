// Keeper health check: reads the keeper's status.json and exits non-zero when it needs attention. For a systemd
// timer, cron or an uptime monitor (ops/keeper). Reads only the status file: no RPC, no key.
//   node scripts/keeper-health.mjs [--alert]
// Env: KEEPER_DIR (.keeper) or KEEPER_STATUS, KEEPER_INTERVAL_SEC (900), KEEPER_MIN_BALANCE (0.05 HYPE),
//      ALERT_WEBHOOK_URL (with --alert).
// Exit: 0 healthy, 1 warning (held or failing passes), 2 critical (stale, missing, low balance, 3+ failures).
import { existsSync, readFileSync } from "node:fs";
import { parseEther } from "viem";
import { alerter } from "./keeper.mjs";

/** Pure check, unit-tested. */
export function health(status, { now = Date.now(), intervalSec = 900, minBalanceWei = parseEther("0.05") } = {}) {
  const problems = [];
  let level = 0;
  const flag = (l, msg) => ((level = Math.max(level, l)), problems.push(msg));
  if (!status) return { level: 2, problems: ["no status file: the keeper has never completed a pass"] };
  const staleMs = 3 * intervalSec * 1000;
  const last = status.lastSuccess ? Date.parse(status.lastSuccess) : NaN;
  if (!Number.isFinite(last)) flag(2, "no successful pass recorded");
  else if (now - last > staleMs) flag(2, `last successful pass ${Math.round((now - last) / 60000)} min ago (limit ${Math.round(staleMs / 60000)})`);
  if ((status.consecutiveFailures ?? 0) >= 3) flag(2, `${status.consecutiveFailures} failed passes in a row`);
  else if ((status.consecutiveFailures ?? 0) > 0) flag(1, `${status.consecutiveFailures} failed pass(es) in a row`);
  if (status.sending && status.balanceWei != null && BigInt(status.balanceWei) < minBalanceWei) flag(2, `gas wallet low: ${status.balanceWei} wei`);
  if (status.held) flag(1, `holding sends: ${status.held}`);
  return { level, problems };
}

async function main() {
  const dir = process.env.KEEPER_DIR ?? ".keeper";
  const path = process.env.KEEPER_STATUS ?? `${dir}/status.json`;
  const status = existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : undefined;
  const r = health(status, {
    intervalSec: Number(process.env.KEEPER_INTERVAL_SEC ?? 900),
    minBalanceWei: parseEther(process.env.KEEPER_MIN_BALANCE ?? "0.05"),
  });
  const word = ["healthy", "warning", "critical"][r.level];
  console.log(`keeper ${word}${r.problems.length ? `: ${r.problems.join("; ")}` : ""}`);
  if (r.level > 0 && process.argv.includes("--alert")) {
    await alerter(process.env.ALERT_WEBHOOK_URL)(r.level === 2 ? "critical" : "warn", `health check: ${r.problems.join("; ")}`);
  }
  process.exit(r.level);
}

if (process.argv[1]?.endsWith("keeper-health.mjs")) main();
