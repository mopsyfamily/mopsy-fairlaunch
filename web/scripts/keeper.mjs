// MOPSY keeper CLI: runs keeper passes (web/keeper/core.mjs) with a persistent holder index, a single-instance lock,
// gas and balance guards, alerts and a status file for monitoring. See docs/KEEPER.md.
//
//   node scripts/keeper.mjs                    one dry-run pass (sends nothing)
//   node scripts/keeper.mjs --send             one pass that sends (needs KEEPER_PRIVATE_KEY)
//   node scripts/keeper.mjs --send --loop      keeps running every KEEPER_INTERVAL_SEC
//
// Sending is refused on any RPC that is not local (a fork) unless KEEPER_MAINNET=enabled: activating the keeper on
// mainnet is a deliberate, separate step.
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { createPublicClient, getAddress, http, parseEther, parseGwei } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { GAS_PER_HOLDER, emptyState, mopsyMinPayout, runKeeper } from "../keeper/core.mjs";

export { runKeeper, emptyState };

/** True for a local fork RPC (localhost, 127.0.0.1, ::1). */
export function isLocalRpc(url) {
  try {
    const h = new URL(url).hostname;
    return h === "localhost" || h === "127.0.0.1" || h === "[::1]" || h === "::1";
  } catch {
    return false;
  }
}

/** Whether this configuration may send transactions at all. */
export function sendAllowed({ rpcUrl, send, key, mainnetFlag }) {
  if (!send) return { ok: false, why: "dry run (no --send)" };
  if (!key) return { ok: false, why: "--send needs KEEPER_PRIVATE_KEY" };
  if (!isLocalRpc(rpcUrl) && mainnetFlag !== "enabled") {
    return { ok: false, why: "refusing to send on a non-local RPC without KEEPER_MAINNET=enabled" };
  }
  return { ok: true };
}

// ── persistence: bigints as strings, atomic writes (a crash never leaves a half-written file) ──
const toJson = (v) => JSON.stringify(v, (_, x) => (typeof x === "bigint" ? x.toString() : x), 2);
export function writeAtomic(path, data) {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, data);
  renameSync(tmp, path);
}
export function loadState(path) {
  if (!existsSync(path)) return emptyState();
  const s = JSON.parse(readFileSync(path, "utf8"));
  if (s.version !== 1) throw new Error(`unknown keeper state version in ${path}`);
  s.factoryScannedTo = BigInt(s.factoryScannedTo);
  for (const k of Object.keys(s.launchBlocks)) s.launchBlocks[k] = BigInt(s.launchBlocks[k]);
  for (const t of Object.values(s.tokens)) t.scannedTo = BigInt(t.scannedTo);
  return s;
}
export const saveState = (path, state) => writeAtomic(path, toJson(state));

/** A process with this pid exists (EPERM: it exists but belongs to another user). */
const alive = (pid) => {
  try {
    return process.kill(pid, 0);
  } catch (e) {
    return e.code === "EPERM";
  }
};

/**
 * Single-instance lock: a file created exclusively, holding the pid. Taken over when that pid is gone (a crashed or
 * killed keeper: systemd's restarts must not wait out the age) or when older than `staleMs` (the running keeper
 * refreshes it every pass, so only a hung one, or one whose pid was reused, gets that old).
 */
export function acquireLock(path, staleMs) {
  mkdirSync(dirname(path), { recursive: true });
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const fd = openSync(path, "wx");
      writeFileSync(fd, String(process.pid));
      closeSync(fd);
      return () => rmSync(path, { force: true });
    } catch (e) {
      if (e.code !== "EEXIST") throw e;
      const age = Date.now() - statSync(path).mtimeMs;
      const pid = Number(readFileSync(path, "utf8"));
      if (age < staleMs && !(pid > 0 && !alive(pid))) return undefined;
      rmSync(path, { force: true }); // stale: the previous keeper died without releasing it
    }
  }
  return undefined;
}

/** Alerts go to the console and, when configured, to a webhook (Slack- and Discord-compatible `text`/`content`). */
export function alerter(webhook, log = console.error) {
  return async (level, msg, data = {}) => {
    log(`[keeper ${level}] ${msg}`);
    if (!webhook) return;
    const text = `MOPSY keeper ${level.toUpperCase()}: ${msg}`;
    // A refused webhook (wrong or deleted URL, rate limit) must show in the journal, not fail silently.
    await fetch(webhook, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text, content: text, level, data }) }).then(
      (r) => r.ok || log(`[keeper] alert webhook refused: HTTP ${r.status}`),
      (e) => log(`[keeper] alert webhook failed: ${e.message}`),
    );
  };
}

async function main() {
  const env = process.env;
  const factory = env.FACTORY;
  if (!factory) throw new Error("FACTORY is required");
  const rpcUrl = env.RPC_URL ?? "https://rpc.elysium.kinetiq.xyz";
  const loop = process.argv.includes("--loop");
  // The key: KEEPER_PRIVATE_KEY_FILE (a systemd credential, ops/keeper) or KEEPER_PRIVATE_KEY. Never logged.
  const key = env.KEEPER_PRIVATE_KEY_FILE ? readFileSync(env.KEEPER_PRIVATE_KEY_FILE, "utf8").trim() : env.KEEPER_PRIVATE_KEY;
  const gate = sendAllowed({ rpcUrl, send: process.argv.includes("--send"), key, mainnetFlag: env.KEEPER_MAINNET });
  if (process.argv.includes("--send") && !gate.ok) throw new Error(gate.why);
  const interval = Number(env.KEEPER_INTERVAL_SEC ?? 900) * 1000;
  const dir = env.KEEPER_DIR ?? ".keeper";
  const statePath = env.KEEPER_STATE ?? `${dir}/state.json`;
  // V3 (TOKEN/MOPSY), once deployed: a second factory with its own index, paid in MOPSY.
  const factoryV3 = env.FACTORY_V3 ? getAddress(env.FACTORY_V3) : undefined;
  const statePathV3 = env.KEEPER_STATE_V3 ?? `${dir}/state-v3.json`;
  const statusPath = env.KEEPER_STATUS ?? `${dir}/status.json`;
  const lockPath = env.KEEPER_LOCK ?? `${dir}/keeper.lock`;
  const release = acquireLock(lockPath, Math.max(interval * 2, 30 * 60_000));
  if (!release) throw new Error("another keeper holds the lock; exiting");
  const alert = alerter(env.ALERT_WEBHOOK_URL);
  // JSON-RPC batching: parallel reads (holder code checks) go out as one HTTP request per batch.
  const client = createPublicClient({ transport: http(rpcUrl, { timeout: 60_000, retryCount: 3, batch: { batchSize: 100 } }) });
  const account = gate.ok ? privateKeyToAccount(/** @type {`0x${string}`} */ (key)) : undefined;
  let stop = false;
  for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => ((stop = true), console.log(`[keeper] ${sig}: finishing this pass`)));

  const status = existsSync(statusPath) ? JSON.parse(readFileSync(statusPath, "utf8")) : {};
  try {
    do {
      const started = new Date().toISOString();
      utimesSync(lockPath, new Date(), new Date()); // still alive: keeps the lock from looking stale
      const markets = [{ name: "v2", factory: getAddress(factory), path: statePath }];
      if (factoryV3) markets.push({ name: "v3", factory: factoryV3, path: statePathV3 });
      for (const m of markets) {
        // v2 keeps the status fields at the top level, as before; v3 reports under status.v3.
        const out = m.name === "v2" ? status : (status.v3 ??= {});
        const state = loadState(m.path);
        try {
          const minPayout = env.MIN_PAYOUT_WEI ? BigInt(env.MIN_PAYOUT_WEI) : undefined;
          const r = await runKeeper({
            client,
            factory: m.factory,
            account,
            allowSend: gate.ok,
            state,
            batch: Number(env.BATCH ?? 200),
            minPayout,
            // The same threshold in MOPSY at the MOPSY/WHYPE spot price (sizes payouts only, never amounts paid).
            minPayoutQuote:
              m.name === "v3"
                ? await mopsyMinPayout(client, minPayout ?? (await client.getGasPrice()) * GAS_PER_HOLDER * 10n)
                : undefined,
            maxTxGas: env.MAX_TX_GAS ? BigInt(env.MAX_TX_GAS) : undefined,
            maxGasPrice: env.MAX_GAS_PRICE_GWEI ? parseGwei(env.MAX_GAS_PRICE_GWEI) : undefined,
            minBalance: parseEther(env.KEEPER_MIN_BALANCE ?? "0.05"),
            skipContracts: env.SKIP_CONTRACTS !== "0",
            logChunk: env.LOG_CHUNK,
            alert,
            onSent: () => saveState(m.path, state), // the index survives a crash between transactions
          });
          saveState(m.path, r.state);
          Object.assign(out, {
            lastRun: started,
            ...(r.errors.length ? {} : { lastSuccess: started }),
            sending: !!account,
            held: r.plan.held ?? null,
            sent: r.sent.length,
            errors: r.errors,
            balanceWei: r.plan.balance?.toString() ?? null,
            consecutiveFailures: r.errors.length ? (out.consecutiveFailures ?? 0) + 1 : 0,
          });
        } catch (e) {
          out.lastRun = started;
          out.consecutiveFailures = (out.consecutiveFailures ?? 0) + 1;
          out.lastError = String(e?.shortMessage ?? e?.message ?? e);
          await alert("error", `Keeper ${m.name} pass failed: ${out.lastError}`);
        }
      }
      writeAtomic(statusPath, toJson(status));
      for (const [name, st] of [["v2", status], ["v3", status.v3]]) {
        if (st?.consecutiveFailures >= 3) await alert("critical", `Keeper ${name} has failed ${st.consecutiveFailures} passes in a row.`);
      }
      // Sleep in short steps so SIGINT/SIGTERM stops the loop promptly.
      for (let waited = 0; loop && !stop && waited < interval; waited += 1000) await new Promise((r) => setTimeout(r, 1000));
    } while (loop && !stop);
  } finally {
    release();
  }
}

if (process.argv[1]?.endsWith("keeper.mjs")) {
  main().catch((e) => {
    console.error(e.message ?? e);
    process.exit(1);
  });
}
