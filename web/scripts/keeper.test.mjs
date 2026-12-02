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

test("EIP-7702 delegated wallets are people, not contracts", async () => {
  const { isContract } = await import("../keeper/core.mjs");
  assert.equal(isContract(undefined), false);
  assert.equal(isContract("0x"), false);
  assert.equal(isContract("0xef010039dd11c243ac4ac250980fa3aea016f73c509f37"), false, "7702 delegation designator");
  assert.equal(isContract("0x6080604052"), true);
});
