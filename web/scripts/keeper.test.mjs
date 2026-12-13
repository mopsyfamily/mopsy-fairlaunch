// node --test scripts/keeper.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtempSync, utimesSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { acquireLock, alerter, isLocalRpc, loadState, saveState, sendAllowed } from "./keeper.mjs";
import { emptyState } from "../keeper/core.mjs";

const dir = () => mkdtempSync(join(tmpdir(), "mopsy-keeper-"));

test("mainnet guard: sending needs a key, --send, and an explicit flag off a local fork", () => {
  assert.equal(isLocalRpc("http://127.0.0.1:8545"), true);
  assert.equal(isLocalRpc("http://localhost:8545"), true);
  assert.equal(isLocalRpc("https://rpc.elysium.kinetiq.xyz"), false);
  assert.equal(isLocalRpc("https://127.0.0.1.evil.example"), false);
  assert.equal(sendAllowed({ rpcUrl: "http://127.0.0.1:8545", send: false, key: "0x1" }).ok, false);
  assert.equal(sendAllowed({ rpcUrl: "http://127.0.0.1:8545", send: true }).ok, false);
  assert.equal(sendAllowed({ rpcUrl: "http://127.0.0.1:8545", send: true, key: "0x1" }).ok, true);
  assert.equal(sendAllowed({ rpcUrl: "https://rpc.elysium.kinetiq.xyz", send: true, key: "0x1" }).ok, false);
  assert.equal(sendAllowed({ rpcUrl: "https://rpc.elysium.kinetiq.xyz", send: true, key: "0x1", mainnetFlag: "yes" }).ok, false);
  assert.equal(sendAllowed({ rpcUrl: "https://rpc.elysium.kinetiq.xyz", send: true, key: "0x1", mainnetFlag: "enabled" }).ok, true);
});

test("state survives a restart, bigints intact; unknown versions are refused", () => {
  const p = join(dir(), "state.json");
  assert.deepEqual(loadState(p), emptyState(), "no file: a fresh index");
  const s = emptyState();
  s.factoryScannedTo = 15_000_000n;
  s.launchBlocks["0"] = 14_999_000n;
  s.tokens["0xabc"] = { scannedTo: 15_000_000n, holders: ["0x1", "0x2"], contracts: ["0x2"] };
  saveState(p, s);
  assert.deepEqual(loadState(p), s);
  writeFileSync(p, JSON.stringify({ version: 2 }));
  assert.throws(() => loadState(p), /unknown keeper state version/);
});

test("single instance: a live lock blocks a second keeper; a stale one is taken over", () => {
  const p = join(dir(), "keeper.lock");
  const release = acquireLock(p, 60_000);
  assert.ok(release);
  assert.equal(acquireLock(p, 60_000), undefined, "second instance refused");
  const old = (Date.now() - 120_000) / 1000;
  utimesSync(p, old, old); // the first keeper "crashed" two minutes ago
  const again = acquireLock(p, 60_000);
  assert.ok(again, "stale lock taken over");
  again();
  assert.equal(existsSync(p), false);
  // A killed keeper (SIGKILL, OOM) leaves its lock behind: a dead pid's lock is taken over at once, a live one's is not.
  writeFileSync(p, "2147483646");
  const afterKill = acquireLock(p, 60_000);
  assert.ok(afterKill, "dead pid's lock taken over without waiting");
  afterKill();
  writeFileSync(p, String(process.pid));
  assert.equal(acquireLock(p, 60_000), undefined, "live pid keeps its lock");
});

test("alerts reach the webhook", async () => {
  const got = [];
  const server = createServer((req, res) => {
    let b = "";
    req.on("data", (c) => (b += c)).on("end", () => (got.push(JSON.parse(b)), res.end("ok")));
  });
  await new Promise((r) => server.listen(0, r));
  const url = `http://127.0.0.1:${server.address().port}/hook`;
  await alerter(url, () => {})("critical", "Keeper wallet low", { balance: "1" });
  server.close();
  assert.equal(got.length, 1);
  assert.equal(got[0].level, "critical");
  assert.match(got[0].text, /MOPSY keeper CRITICAL: Keeper wallet low/);
  assert.equal(got[0].content, got[0].text, "Discord reads `content`, Slack reads `text`");
});

test("a webhook that refuses the alert is logged, not silent", async () => {
  const server = createServer((req, res) => req.on("data", () => {}).on("end", () => ((res.statusCode = 404), res.end())));
  await new Promise((r) => server.listen(0, r));
  const lines = [];
  await alerter(`http://127.0.0.1:${server.address().port}/hook`, (l) => lines.push(l))("warn", "test");
  server.close();
  assert.ok(lines.some((l) => /alert webhook refused: HTTP 404/.test(l)), lines.join(" | "));
});

test("EIP-7702 delegated wallets are people, not contracts", async () => {
  const { isContract } = await import("../keeper/core.mjs");
  assert.equal(isContract(undefined), false);
  assert.equal(isContract("0x"), false);
  assert.equal(isContract("0xef010039dd11c243ac4ac250980fa3aea016f73c509f37"), false, "7702 delegation designator");
  assert.equal(isContract("0x6080604052"), true);
});

test("health check: healthy, held, failing, stale, low balance, missing", async () => {
  const { health } = await import("./keeper-health.mjs");
  const now = Date.parse("2026-12-02T12:00:00Z");
  const ok = { lastSuccess: "2026-12-02T11:50:00Z", consecutiveFailures: 0, sending: true, balanceWei: "100000000000000000", held: null };
  assert.equal(health(ok, { now }).level, 0);
  assert.equal(health({ ...ok, held: "gas price above cap" }, { now }).level, 1);
  assert.equal(health({ ...ok, consecutiveFailures: 1 }, { now }).level, 1);
  assert.equal(health({ ...ok, consecutiveFailures: 3 }, { now }).level, 2);
  assert.equal(health({ ...ok, lastSuccess: "2026-12-02T10:00:00Z" }, { now }).level, 2, "older than 3 intervals");
  assert.equal(health({ ...ok, balanceWei: "1000" }, { now }).level, 2, "gas wallet low");
  assert.equal(health({ ...ok, sending: false, balanceWei: null }, { now }).level, 0, "dry run: no balance to check");
  assert.equal(health(undefined, { now }).level, 2);
});

test("V3: the MOPSY/WHYPE pool id and the HYPE -> MOPSY minimum payout", async () => {
  const { MOPSY_POOL_ID, hypeToMopsy } = await import("../keeper/core.mjs");
  assert.equal(MOPSY_POOL_ID, "0x6acebb991f9c0512d0a381905c5b9d9e104bccac56cd0516db8cefffe5984e7e", "the official pool");
  const Q96 = 1n << 96n;
  assert.equal(hypeToMopsy(10n ** 18n, Q96), 10n ** 18n, "price 1: same amount");
  // MOPSY at 1.5585e-7 WHYPE: 0.0001 HYPE is ~641.6 MOPSY.
  const sqrt = BigInt(Math.round(Math.sqrt(1.5585e-7) * 2 ** 48)) << 48n;
  const m = Number(hypeToMopsy(10n ** 14n, sqrt)) / 1e18;
  assert.ok(Math.abs(m - 641.6) < 1, `got ${m}`);
});
