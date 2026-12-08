// MOPSY Safes on Elysium: create each Safe, then run its harmless 2-of-3 test transaction. Every value is fixed;
// server.mjs refuses to start unless every payload below equals docs/WALLET-SETUP-99901.md byte for byte.
"use strict";
const { ethers } = window;
const CHAIN_ID = 99901n;
const FACTORY = "0x4e1DCf7AD4e460CfD30791CCC4F9c8a4f820ec67";
const SINGLETON = "0x29fcB43b46531BcA003ddC8FCB67FFE91900C762";
const FALLBACK = "0xfd0732Dc9E303f09fCEf3a7388Ad10A83459Ec99";
const ZERO = ethers.ZeroAddress;
// Safe's official registry (safe-global/safe-deployments v1.4.1, canonical, lists chain 99901).
const CODEHASH = {
  [FACTORY]: "0x50c3cdc4074750a7a974204a716c999edd37482f907608d960b2b025ee0b3317",
  [SINGLETON]: "0xb1f926978a0f44a2c0ec8fe822418ae969bd8c3f18d61e5103100339894f81ff",
  [FALLBACK]: "0x7c6007a5d711cea8dfd5d91f5940ec29c7f200fe511eb1fc1397b367af3c42f9",
};
const NAMES = { [FACTORY]: "SafeProxyFactory", [SINGLETON]: "SafeL2 1.4.1", [FALLBACK]: "CompatibilityFallbackHandler" };
const EXPLORER = "https://elysium.kinetiq.xyz";
const ELYSIUM = { chainId: "0x1863d", chainName: "Elysium", rpcUrls: ["https://rpc.elysium.kinetiq.xyz"],
  nativeCurrency: { name: "HYPE", symbol: "HYPE", decimals: 18 }, blockExplorerUrls: [EXPLORER] };

// The audited payloads. Choose with ?safe=owner|treasury&step=create|approve1|approve2|execute.
const SAFES = {
  owner: {
    label: "Owner Safe", salt: 1n,
    owners: ["0x1923Cc2D10457e08584Ae7aB3fB528304Cdb6268", "0x900C4dd49334548e63F5C7Ddfb7F57D1fD97558B", "0xd0f35c420121aa22b462FF0e291BFb11bb6DC07b"],
    safe: "0x13734839c1EBbBe483cF725328517C3613260218",
    payloadHash: "0x33de27641f975591d1bb7e113dc8ee97b64a886d5dd1f4e86bf16a5952f9e3e7",
    safeTxHash: "0x604df38d27fcad776801328f57611d5b5eb9e8a26ff3ba733a85c21358303b75",
    payload:
      "0x1688f0b900000000000000000000000029fcb43b46531bca003ddc8fcb67ffe91900c7620000000000000000000000000000000000000000000000000000000000000060000000000000000000000000000000000000000000000000000000000000000100000000000000000000000000000000000000000000000000000000000001a4b63e800d0000000000000000000000000000000000000000000000000000000000000100000000000000000000000000000000000000000000000000000000000000000200000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000180000000000000000000000000fd0732dc9e303f09fcef3a7388ad10a83459ec9900000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000030000000000000000000000001923cc2d10457e08584ae7ab3fb528304cdb6268000000000000000000000000900c4dd49334548e63f5c7ddfb7f57d1fd97558b000000000000000000000000d0f35c420121aa22b462ff0e291bfb11bb6dc07b000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000",
    approveData:
      "0xd4d9bdcd604df38d27fcad776801328f57611d5b5eb9e8a26ff3ba733a85c21358303b75",
    execData:
      "0x6a76120200000000000000000000000013734839c1ebbbe483cf725328517c3613260218000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000001400000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000160000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000820000000000000000000000001923cc2d10457e08584ae7ab3fb528304cdb6268000000000000000000000000000000000000000000000000000000000000000001000000000000000000000000900c4dd49334548e63f5c7ddfb7f57d1fd97558b000000000000000000000000000000000000000000000000000000000000000001000000000000000000000000000000000000000000000000000000000000",
  },
  treasury: {
    label: "Treasury Safe", salt: 2n,
    owners: ["0xb45E91CB00fFcDe7de1242C2aB22E39258e4BB54", "0x02C91AcF61007656B09E0f2b4457FEf6a7185B19", "0x12Ade295315E1F0b5D86cf0eD4E40c5B86CEA1e6"],
    safe: "0xe6F196fB4f618eB9F951c9E60Edf8662c2Ead843",
    payloadHash: "0x09d29d060fa39527a140bca343709abed0a73ee3d04ca87240426eb727d06200",
    safeTxHash: "0xfacae9e3470755d2cc6c45eb8868208627004fe6841154e749b78997ac88874c",
    payload:
      "0x1688f0b900000000000000000000000029fcb43b46531bca003ddc8fcb67ffe91900c7620000000000000000000000000000000000000000000000000000000000000060000000000000000000000000000000000000000000000000000000000000000200000000000000000000000000000000000000000000000000000000000001a4b63e800d0000000000000000000000000000000000000000000000000000000000000100000000000000000000000000000000000000000000000000000000000000000200000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000180000000000000000000000000fd0732dc9e303f09fcef3a7388ad10a83459ec990000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000003000000000000000000000000b45e91cb00ffcde7de1242c2ab22e39258e4bb5400000000000000000000000002c91acf61007656b09e0f2b4457fef6a7185b1900000000000000000000000012ade295315e1f0b5d86cf0ed4e40c5b86cea1e6000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000",
    approveData:
      "0xd4d9bdcdfacae9e3470755d2cc6c45eb8868208627004fe6841154e749b78997ac88874c",
    execData:
      "0x6a761202000000000000000000000000e6f196fb4f618eb9f951c9e60edf8662c2ead8430000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000014000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000001600000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000008200000000000000000000000002c91acf61007656b09e0f2b4457fef6a7185b19000000000000000000000000000000000000000000000000000000000000000001000000000000000000000000b45e91cb00ffcde7de1242c2ab22e39258e4bb54000000000000000000000000000000000000000000000000000000000000000001000000000000000000000000000000000000000000000000000000000000",
  },
};
const q = new URLSearchParams(location.search);
const KIND = q.get("safe") === "treasury" ? "treasury" : "owner";
const STEP = ["approve1", "approve2", "execute"].includes(q.get("step")) ? q.get("step") : "create";
const C = SAFES[KIND];
// Ownership proof (owner Safe only, ?tx=proof): the first setRefStartMcap on the v2 MOPSY factory, $3,000 at HYPE
// $62.5485 (Hyperliquid; CoinGecko $62.50), 2026-12-06. Only the factory owner may call it, so success proves the Safe
// controls the factory. Safe nonce 1 (after the test at nonce 0). Values: docs/V2-ROLES-99901.md "Ownership proof".
const MOPSY_FACTORY = "0xfB8DE533F6cc442803ff9C37187fc03cB15e07FF";
const MOPSY_FACTORY_CODEHASH = "0xf9d6579f21518940ae924e57fb7f04d4ed11483cd0ce230380cc3d4f246fc0fa"; // deployments/99901-v2.json
// Reference renewals (?tx=ref): the values come from the local renewal.local.json (prepare-renewal.mjs), served as
// window.RENEWAL. Nothing in it is trusted: the page recomputes the value, call, hash and payloads and checks them all.
const R = window.RENEWAL ?? null;
const TXKIND = KIND === "owner" && ["proof", "ref"].includes(q.get("tx")) ? q.get("tx") : "test";
const REF = TXKIND === "ref" ? BigInt(R?.startMcap ?? 0) : 47962780882035500000n; // proof: 47.9627808820355 WHYPE
const START_MCAP_USD = 3000; // web/src/lib/bonding.ts
const MAX_DIVERGENCE = 0.02, MAX_DRIFT = 0.03, PRICE_MAX_AGE_S = 120; // sources agree; fresh price vs this value
const MIN_REF = 10n ** 16n, MAX_REF = 10n ** 24n, REF_COOLDOWN = 86400n; // FairLaunchFactory constants
const PROOF = {
  call: "0x9d8a2500000000000000000000000000000000000000000000000002999e0718319f63e0",
  safeTxHash: "0x538b8feb2aa518e1450872a07950e30a1847a8ecf7e4a4b02b977d0146f14a70",
  approveData: "0xd4d9bdcd538b8feb2aa518e1450872a07950e30a1847a8ecf7e4a4b02b977d0146f14a70",
  execData:
    "0x6a761202000000000000000000000000fb8de533f6cc442803ff9c37187fc03cb15e07ff0000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000014000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000001a000000000000000000000000000000000000000000000000000000000000000249d8a2500000000000000000000000000000000000000000000000002999e0718319f63e00000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000820000000000000000000000001923cc2d10457e08584ae7ab3fb528304cdb6268000000000000000000000000000000000000000000000000000000000000000001000000000000000000000000900c4dd49334548e63f5c7ddfb7f57d1fd97558b000000000000000000000000000000000000000000000000000000000000000001000000000000000000000000000000000000000000000000000000000000",
};
const X = TXKIND === "proof"
  ? { name: "ownership proof", to: MOPSY_FACTORY, data: PROOF.call, nonce: 1n, safeTxHash: PROOF.safeTxHash, approveData: PROOF.approveData, execData: PROOF.execData }
  : TXKIND === "ref"
  ? { name: "reference renewal", to: MOPSY_FACTORY, data: R?.call ?? "0x", nonce: BigInt(R?.nonce ?? -1), safeTxHash: R?.safeTxHash ?? ethers.ZeroHash, approveData: R?.approveData ?? "0x", execData: R?.execData ?? "0x" }
  : { name: "test", to: C.safe, data: "0x", nonce: 0n, safeTxHash: C.safeTxHash, approveData: C.approveData, execData: C.execData };
const { label: LABEL, owners: OWNERS, safe: SAFE } = C;
const kindName = KIND === "owner" ? "owner" : "treasury";

const factoryIface = new ethers.Interface([
  "function createProxyWithNonce(address _singleton, bytes initializer, uint256 saltNonce) returns (address)",
  "function proxyCreationCode() pure returns (bytes)",
]);
const safeIface = new ethers.Interface([
  "function setup(address[] _owners, uint256 _threshold, address to, bytes data, address fallbackHandler, address paymentToken, uint256 payment, address paymentReceiver)",
  "function getOwners() view returns (address[])",
  "function getThreshold() view returns (uint256)",
  "function nonce() view returns (uint256)",
  "function getModulesPaginated(address start, uint256 pageSize) view returns (address[] array, address next)",
  "function approveHash(bytes32 hashToApprove)",
  "function approvedHashes(address owner, bytes32 hash) view returns (uint256)",
  "function execTransaction(address to, uint256 value, bytes data, uint8 operation, uint256 safeTxGas, uint256 baseGas, uint256 gasPrice, address gasToken, address refundReceiver, bytes signatures) payable returns (bool success)",
  "function getTransactionHash(address to, uint256 value, bytes data, uint8 operation, uint256 safeTxGas, uint256 baseGas, uint256 _gasPrice, address gasToken, address refundReceiver, uint256 _nonce) view returns (bytes32)",
  "event ExecutionSuccess(bytes32 indexed txHash, uint256 payment)",
  "event ExecutionFailure(bytes32 indexed txHash, uint256 payment)",
]);
const mopsyIface = new ethers.Interface([
  "function setRefStartMcap(uint256 startMcap)",
  "function owner() view returns (address)",
  "function pendingOwner() view returns (address)",
  "function refStartMcap() view returns (uint256)",
  "function refUpdatedAt() view returns (uint64)",
  "function launchCount() view returns (uint256)",
  "event RefStartMcapSet(uint256 startMcap)",
]);
const GUARD_SLOT = "0x4a204f620c8c5ccdca3fd54d003badd85ba500436a431f0cbda4f558c93c34c8";
const FALLBACK_SLOT = "0x6c9a6c4a39284e37ed1cf53d337577d14212a4870fb976a4366c693b939918d5";
const SINGLETON_SLOT = "0x0000000000000000000000000000000000000000000000000000000000000000";
// The test transaction: a call from the Safe to itself with no value and no data, at Safe nonce 0.
const TEST_TX = { to: X.to, value: 0n, data: X.data, operation: 0, safeTxGas: 0n, baseGas: 0n, gasPrice: 0n, gasToken: ZERO, refundReceiver: ZERO, nonce: X.nonce };
const SAFE_TX_TYPES = { SafeTx: [
  { name: "to", type: "address" }, { name: "value", type: "uint256" }, { name: "data", type: "bytes" },
  { name: "operation", type: "uint8" }, { name: "safeTxGas", type: "uint256" }, { name: "baseGas", type: "uint256" },
  { name: "gasPrice", type: "uint256" }, { name: "gasToken", type: "address" }, { name: "refundReceiver", type: "address" },
  { name: "nonce", type: "uint256" }] };

const $ = (id) => document.getElementById(id);
const same = (a, b) => ethers.getAddress(a) === ethers.getAddress(b);
// Approved-hash signature for an owner: r = owner, s = 0, v = 1; sorted by owner address ascending.
const approvedSig = (o) => ethers.concat([ethers.zeroPadValue(o, 32), ethers.ZeroHash, "0x01"]);
const SIGNERS2 = [OWNERS[0], OWNERS[1]];
const EXPECTED_SIGS = ethers.concat([...SIGNERS2].sort((a, b) => (BigInt(a) < BigInt(b) ? -1 : 1)).map(approvedSig));

const STEPS = {
  create: { title: "Create the " + LABEL, signer: OWNERS[0], signerLabel: kindName + " signer 1", to: FACTORY, data: C.payload },
  approve1: { title: LABEL + " " + X.name + ", step 1 of 3: signer 1 approves", signer: OWNERS[0], signerLabel: kindName + " signer 1", to: SAFE, data: X.approveData },
  approve2: { title: LABEL + " " + X.name + ", step 2 of 3: signer 2 approves", signer: OWNERS[1], signerLabel: kindName + " signer 2", to: SAFE, data: X.approveData },
  execute: { title: LABEL + " " + X.name + ", step 3 of 3: signer 1 executes", signer: OWNERS[0], signerLabel: kindName + " signer 1", to: SAFE, data: X.execData },
};
const S = STEPS[STEP];
const SIGNER = S.signer;

let provider, account, simulated = null, sent = false;

function rows(table, list) {
  table.replaceChildren(...list.map(([k, v, ok]) => {
    const tr = document.createElement("tr");
    const a = document.createElement("td"); a.textContent = k;
    const b = document.createElement("td"); b.className = "mono";
    if (ok !== undefined) { const s = document.createElement("span"); s.className = ok === null ? "wait" : ok ? "pass" : "fail"; s.textContent = ok === null ? "… " : ok ? "PASS " : "FAIL "; b.append(s); }
    if (v instanceof Node) b.append(v); else b.append(String(v));
    tr.append(a, b); return tr;
  }));
}
const link = (path, text) => { const a = document.createElement("a"); a.href = EXPLORER + path; a.target = "_blank"; a.rel = "noopener noreferrer"; a.textContent = text; return a; };
// $ -> WHYPE wei exactly as web/src/lib/bonding.ts startMcapQuote (15 significant digits of one float division).
function startMcapQuote(quoteUsd) {
  const [mantissa, e] = (START_MCAP_USD / quoteUsd).toExponential(14).split("e");
  const digits = BigInt(mantissa.replace(".", "")), exp = Number(e) - 14 + 18;
  return exp >= 0 ? digits * 10n ** BigInt(exp) : digits / 10n ** BigInt(-exp);
}
// web/src/lib/price.ts validateHypeUsd: both sources present and within 2%; Hyperliquid is the price used.
function validatePrice(p) {
  const good = (n) => typeof n === "number" && Number.isFinite(n) && n > 0;
  if (!good(p?.hyperliquid) || !good(p?.coingecko)) return { ok: false };
  const divergence = Math.abs(p.hyperliquid - p.coingecko) / Math.min(p.hyperliquid, p.coingecko);
  return { ok: divergence <= MAX_DIVERGENCE, usd: p.hyperliquid, divergence };
}
// A fresh price from both sources (this server fetches it), and how far it has moved from the price in this renewal.
async function priceRows() {
  const p = await fetch("/price", { cache: "no-store" }).then((r) => r.json());
  const v = validatePrice(p), age = (Date.now() - p.at) / 1000;
  const implied = START_MCAP_USD / Number(ethers.formatEther(REF));
  const drift = Math.abs(v.usd - implied) / implied;
  return [
    ["Fresh HYPE/USD: Hyperliquid / CoinGecko", "$" + p.hyperliquid + " / $" + p.coingecko + (v.divergence !== undefined ? " (" + (v.divergence * 100).toFixed(2) + "% apart, max 2%)" : ""), v.ok],
    ["Fresh price age (max " + PRICE_MAX_AGE_S + " s)", age.toFixed(0) + " s", age >= -5 && age <= PRICE_MAX_AGE_S],
    ["HYPE price this renewal uses ($3,000 / value)", "$" + implied.toFixed(4)],
    ["Drift from the fresh price (max " + MAX_DRIFT * 100 + "%)", v.ok ? (drift * 100).toFixed(2) + "%" : "no valid fresh price", v.ok && drift <= MAX_DRIFT],
  ];
}
// The renewal file against the fixed addresses, its own prepared price, and the value it claims.
function checkRenewal() {
  if (!R) return [["Renewal file (renewal.local.json)", "missing: run node prepare-renewal.mjs first", false]];
  const v = validatePrice(R.price);
  return [
    ["Renewal file: chain / Safe / factory", R.chainId + " / " + R.safe + " / " + R.factory, BigInt(R.chainId) === CHAIN_ID && same(R.safe, SAFE) && same(R.factory, MOPSY_FACTORY)],
    ["Prepared price: Hyperliquid / CoinGecko", "$" + R.price.hyperliquid + " / $" + R.price.coingecko + " at " + R.price.at + (v.divergence !== undefined ? " (" + (v.divergence * 100).toFixed(2) + "% apart)" : ""), v.ok && R.price.usdTarget === START_MCAP_USD],
    ["Value = $3,000 / prepared price (recomputed here)", REF + " wei = " + ethers.formatEther(REF) + " WHYPE", v.ok && startMcapQuote(v.usd) === REF],
    ["Within the factory bounds and 2x of the value it replaces", ethers.formatEther(BigInt(R.refBefore)) + " -> " + ethers.formatEther(REF) + " WHYPE",
      REF >= MIN_REF && REF <= MAX_REF && REF <= BigInt(R.refBefore) * 2n && REF >= BigInt(R.refBefore) / 2n],
  ];
}
const localSafeTxHash = () => ethers.TypedDataEncoder.hash({ chainId: CHAIN_ID, verifyingContract: SAFE }, SAFE_TX_TYPES, TEST_TX);

// 1. Offline: decode the transaction data, check every field, re-encode and compare byte for byte.
function checkCreate() {
  const c = factoryIface.decodeFunctionData("createProxyWithNonce", C.payload);
  const s = safeIface.decodeFunctionData("setup", c.initializer);
  const reenc = factoryIface.encodeFunctionData("createProxyWithNonce", [SINGLETON,
    safeIface.encodeFunctionData("setup", [OWNERS, 2n, ZERO, "0x", FALLBACK, ZERO, 0n, ZERO]), C.salt]);
  return [
    ["Payload keccak256", C.payloadHash, ethers.keccak256(C.payload) === C.payloadHash],
    ["Function", "createProxyWithNonce (0x1688f0b9)", C.payload.startsWith("0x1688f0b9")],
    ["Singleton", c._singleton, same(c._singleton, SINGLETON)],
    ["Salt nonce", c.saltNonce.toString(), c.saltNonce === C.salt],
    ["setup: owners", s._owners.join("\n"), s._owners.length === 3 && s._owners.every((o, i) => same(o, OWNERS[i]))],
    ["setup: threshold", s._threshold.toString() + " of " + s._owners.length, s._threshold === 2n],
    ["setup: delegate call to / data", s.to + " / " + s.data + " (none)", s.to === ZERO && s.data === "0x"],
    ["setup: fallback handler", s.fallbackHandler, same(s.fallbackHandler, FALLBACK)],
    ["setup: payment token / amount / receiver", s.paymentToken + " / " + s.payment + " / " + s.paymentReceiver + " (none)", s.paymentToken === ZERO && s.payment === 0n && s.paymentReceiver === ZERO],
    ["Re-encoded from the expected values", "byte-identical: " + (reenc === C.payload), reenc === C.payload],
    ["Expected " + LABEL, SAFE],
  ];
}
function checkTestTx() {
  const h = localSafeTxHash();
  const out = [
    ...(TXKIND === "ref" ? checkRenewal() : []),
    TXKIND !== "test"
      ? ["Safe transaction", "call " + TEST_TX.to + " (the MOPSY factory), value 0, operation 0 = CALL (not delegatecall)", same(TEST_TX.to, MOPSY_FACTORY)]
      : ["Safe transaction", "call " + TEST_TX.to + " (the Safe itself), value 0, data 0x (empty), operation 0 = CALL (not delegatecall)"],
    ["Gas / refund fields", "safeTxGas 0, baseGas 0, gasPrice 0, gasToken none, refundReceiver none (no refund)"],
    ["Safe nonce of this transaction", X.nonce.toString()],
    ["Safe transaction hash (EIP-712, computed here)", h, h === X.safeTxHash],
  ];
  if (TXKIND !== "test") {
    const inner = mopsyIface.decodeFunctionData("setRefStartMcap", X.data);
    const reInner = mopsyIface.encodeFunctionData("setRefStartMcap", [REF]);
    out.push(["Call inside the Safe transaction", "setRefStartMcap(" + inner.startMcap + ") = " + ethers.formatEther(inner.startMcap) + " WHYPE", inner.startMcap === REF && reInner === X.data]);
  }
  if (STEP === "execute") {
    const d = safeIface.decodeFunctionData("execTransaction", X.execData);
    const reenc = safeIface.encodeFunctionData("execTransaction", [TEST_TX.to, 0n, X.data, 0, 0n, 0n, 0n, ZERO, ZERO, EXPECTED_SIGS]);
    out.push(
      ["Function", "execTransaction (0x6a761202)", X.execData.startsWith("0x6a761202")],
      ["to / value / data", d.to + " / " + d.value + " / " + d.data, same(d.to, X.to) && d.value === 0n && d.data === X.data],
      ["operation", d.operation + " (CALL)", d.operation === 0n],
      ["safeTxGas / baseGas / gasPrice", d.safeTxGas + " / " + d.baseGas + " / " + d.gasPrice, d.safeTxGas === 0n && d.baseGas === 0n && d.gasPrice === 0n],
      ["gasToken / refundReceiver", d.gasToken + " / " + d.refundReceiver, d.gasToken === ZERO && d.refundReceiver === ZERO],
      ["Signatures (2, approved-hash type v = 1, sorted)", d.signatures.slice(2).match(/.{1,130}/g).map((x) => "0x" + x).join("\n"), d.signatures === EXPECTED_SIGS],
      ["Re-encoded from the expected values", "byte-identical: " + (reenc === X.execData), reenc === X.execData]);
  } else {
    const d = safeIface.decodeFunctionData("approveHash", X.approveData);
    const reenc = safeIface.encodeFunctionData("approveHash", [X.safeTxHash]);
    out.push(
      ["Function", "approveHash (0xd4d9bdcd)", X.approveData.startsWith("0xd4d9bdcd")],
      ["Hash being approved", d.hashToApprove, d.hashToApprove === X.safeTxHash],
      ["Re-encoded from the expected values", "byte-identical: " + (reenc === X.approveData), reenc === X.approveData]);
  }
  return out;
}

function resetSimulation(reason) {
  simulated = null;
  $("ok1").checked = $("ok2").checked = $("ok3").checked = false;
  $("ok1").disabled = $("ok2").disabled = $("ok3").disabled = true;
  $("send").disabled = true;
  if (reason) rows($("checks"), [["Checks", reason, null]]);
}

async function walletState() {
  const chain = BigInt(await window.ethereum.request({ method: "eth_chainId" }));
  const accts = await window.ethereum.request({ method: "eth_accounts" });
  account = accts[0];
  provider = new ethers.BrowserProvider(window.ethereum, "any");
  const chainOk = chain === CHAIN_ID, acctOk = !!account && same(account, SIGNER);
  rows($("wallet"), [
    ["Network (chain ID)", chain.toString() + (chainOk ? " (Elysium)" : " (wrong network: need 99901)"), chainOk],
    ["Selected account", account ?? "(none)", acctOk],
    ["Required signer", SIGNER + " (" + S.signerLabel + ")", acctOk],
  ]);
  $("switch").disabled = chainOk;
  $("simulate").disabled = !(chainOk && acctOk) || sent;
  return chainOk && acctOk;
}

const safeCall = (fn, args = []) => provider.call({ to: SAFE, data: safeIface.encodeFunctionData(fn, args) }).then((d) => safeIface.decodeFunctionResult(fn, d)[0]);
const approved = (o) => safeCall("approvedHashes", [o, X.safeTxHash]);
// The Safe's configuration; used before every test step and after every transaction (it must never change).
async function safeState(expectNonce) {
  const slot = async (s) => ethers.getAddress(ethers.dataSlice(await provider.getStorage(SAFE, s), 12));
  const owners = await safeCall("getOwners");
  const threshold = await safeCall("getThreshold");
  const modules = (await provider.call({ to: SAFE, data: safeIface.encodeFunctionData("getModulesPaginated", ["0x0000000000000000000000000000000000000001", 10n]) }).then((d) => safeIface.decodeFunctionResult("getModulesPaginated", d)))[0];
  const nonce = await safeCall("nonce");
  const singleton = await slot(SINGLETON_SLOT), guard = await slot(GUARD_SLOT), fallback = await slot(FALLBACK_SLOT);
  return [
    [LABEL + " has code", link("/address/" + SAFE, SAFE), (await provider.getCode(SAFE)) !== "0x"],
    ["Singleton", singleton, same(singleton, SINGLETON)],
    ["Owners", owners.join("\n"), owners.length === 3 && OWNERS.every((o) => owners.some((x) => same(x, o)))],
    ["Threshold", threshold + " of " + owners.length, threshold === 2n],
    ["Modules", modules.length ? modules.join("\n") : "none", modules.length === 0],
    ["Guard", guard, guard === ZERO],
    ["Fallback handler", fallback, same(fallback, FALLBACK)],
    ["Safe nonce", nonce.toString(), nonce === expectNonce],
    ["Safe HYPE balance", ethers.formatEther(await provider.getBalance(SAFE))],
  ];
}

// The MOPSY factory's ownership and settings; the proof requires them before and must leave them unchanged.
async function factoryState(after = false) {
  const f = (fn, args = []) => provider.call({ to: MOPSY_FACTORY, data: mopsyIface.encodeFunctionData(fn, args) }).then((d) => mopsyIface.decodeFunctionResult(fn, d)[0]);
  const code = ethers.keccak256(await provider.getCode(MOPSY_FACTORY));
  const owner = await f("owner"), pending = await f("pendingOwner"), ref = await f("refStartMcap");
  const out = [
    ["MOPSY v2 factory code hash = deployments/99901-v2.json", code, code === MOPSY_FACTORY_CODEHASH],
    ["Factory owner", owner + " (the Owner Safe)", same(owner, SAFE)],
    ["Factory pending owner", pending + " (none)", pending === ZERO],
  ];
  if (after) out.push(["refStartMcap now", ref.toString(), ref === REF]);
  else if (TXKIND === "proof") out.push(["refStartMcap before (first set: no cooldown or 2x limit)", ref.toString(), ref === 0n]);
  else {
    const updated = await f("refUpdatedAt"), now = BigInt((await provider.getBlock("latest")).timestamp);
    out.push(
      ["refStartMcap now = the value this renewal replaces", ref + " = " + ethers.formatEther(ref) + " WHYPE", ref.toString() === R.refBefore],
      ["24 h cooldown over (latest block time)", "last set " + new Date(Number(updated) * 1000).toISOString() + ", ready " + new Date(Number(updated + REF_COOLDOWN) * 1000).toISOString() + ", block " + new Date(Number(now) * 1000).toISOString(), now >= updated + REF_COOLDOWN],
      ["New value within 2x of the current one", ethers.formatEther(ref) + " -> " + ethers.formatEther(REF) + " WHYPE", REF <= ref * 2n && REF >= ref / 2n]);
  }
  return [...out,
    ["Factory launches", (await f("launchCount")).toString()],
  ];
}

// 3. Read-only checks through MetaMask's connection to Elysium, ending in an eth_call of the exact transaction.
async function simulate() {
  resetSimulation("running…");
  if (!(await walletState())) return resetSimulation("Connect " + S.signerLabel + " on Elysium first.");
  const out = [];
  try {
    for (const a of [FACTORY, SINGLETON, FALLBACK]) {
      const h = ethers.keccak256(await provider.getCode(a));
      out.push([NAMES[a] + " code hash = Safe registry", a + "\n" + h, h === CODEHASH[a]]);
    }
    if (STEP === "create") {
      const existing = await provider.getCode(SAFE);
      out.push([LABEL + " address is still empty", SAFE + " code: " + (existing === "0x" ? "none" : existing.length / 2 - 1 + " bytes"), existing === "0x"]);
      const creation = await provider.call({ to: FACTORY, data: factoryIface.encodeFunctionData("proxyCreationCode") }).then((d) => factoryIface.decodeFunctionResult("proxyCreationCode", d)[0]);
      const { initializer } = factoryIface.decodeFunctionData("createProxyWithNonce", C.payload);
      const salt = ethers.solidityPackedKeccak256(["bytes32", "uint256"], [ethers.keccak256(initializer), C.salt]);
      const create2 = ethers.getCreate2Address(FACTORY, salt, ethers.keccak256(ethers.concat([creation, ethers.zeroPadValue(SINGLETON, 32)])));
      out.push(["Predicted address (own CREATE2 calculation)", create2, same(create2, SAFE)]);
      const ret = await provider.call({ from: SIGNER, to: FACTORY, data: C.payload, value: 0n });
      const simAddr = factoryIface.decodeFunctionResult("createProxyWithNonce", ret)[0];
      out.push(["Simulation (eth_call from " + S.signerLabel + ") creates", simAddr, same(simAddr, SAFE)]);
    } else {
      out.push(...(await safeState(X.nonce)));
      const onchain = await safeCall("getTransactionHash", [TEST_TX.to, 0n, X.data, 0, 0n, 0n, 0n, ZERO, ZERO, X.nonce]);
      out.push(["Safe transaction hash (from the Safe itself)", onchain, onchain === X.safeTxHash]);
      if (TXKIND !== "test") out.push(...(await factoryState()));
      if (TXKIND === "ref") out.push(...(await priceRows()));
      const a1 = await approved(OWNERS[0]), a2 = await approved(OWNERS[1]);
      const mine = STEP === "approve2" ? a2 : a1;
      if (STEP === "execute") {
        out.push(["Approved by signer 1 " + OWNERS[0], a1.toString(), a1 === 1n], ["Approved by signer 2 " + OWNERS[1], a2.toString(), a2 === 1n]);
      } else {
        out.push(["Not yet approved by " + S.signerLabel, mine === 1n ? "already approved: nothing to do" : "not yet", mine === 0n]);
        out.push(["Approvals so far", "signer 1: " + a1 + ", signer 2: " + a2]);
      }
      const ret = await provider.call({ from: SIGNER, to: SAFE, data: S.data, value: 0n });
      if (STEP === "execute") {
        const ok = safeIface.decodeFunctionResult("execTransaction", ret)[0];
        out.push(["Simulation (eth_call from " + S.signerLabel + ") returns", String(ok), ok === true]);
      } else out.push(["Simulation (eth_call from " + S.signerLabel + ")", "succeeds", true]);
    }
    const gas = await provider.estimateGas({ from: SIGNER, to: S.to, data: S.data, value: 0n });
    const fee = await provider.getFeeData();
    const price = fee.maxFeePerGas ?? fee.gasPrice;
    const limit = (gas * 12n) / 10n;
    const maxCost = limit * price;
    const bal = await provider.getBalance(SIGNER);
    out.push(["Estimated gas (limit sent: +20%)", gas + " (limit " + limit + ")", gas < 400000n]);
    out.push(["Max fee at current price", ethers.formatEther(maxCost) + " HYPE at " + ethers.formatUnits(price, "gwei") + " gwei"]);
    out.push(["Signer balance covers it", ethers.formatEther(bal) + " HYPE", bal > maxCost]);
    rows($("checks"), out);
    if (out.every((r) => r[2] !== false)) {
      simulated = { limit };
      $("ok1").disabled = $("ok2").disabled = $("ok3").disabled = false;
    }
  } catch (e) {
    out.push(["Error", e.shortMessage ?? e.message, false]);
    rows($("checks"), out);
  }
}

function updateSend() { $("send").disabled = !(simulated && $("ok1").checked && $("ok2").checked && (TXKIND !== "ref" || $("ok3").checked)) || sent; }

// 4. One transaction, exactly the audited bytes. MetaMask shows its own confirmation; nothing is sent without it.
async function send() {
  if (!simulated || sent) return;
  if (!(await walletState())) return resetSimulation("Wallet changed. Run the checks again.");
  if (STEP === "create" && (await provider.getCode(SAFE)) !== "0x") return resetSimulation("The " + LABEL + " already exists. Nothing sent.");
  if (STEP !== "create" && (await safeCall("nonce")) !== X.nonce) return resetSimulation("The Safe nonce is no longer " + X.nonce + ". Nothing sent.");
  if (TXKIND === "ref") { // immediately before MetaMask opens: the price, cooldown and current value once more
    const again = [...(await factoryState()), ...(await priceRows())];
    if (!again.every((r) => r[2] !== false)) { resetSimulation(); return rows($("checks"), [["Rechecked before signing: NOTHING SENT", "a check no longer passes; prepare a new renewal if the price moved", false], ...again]); }
  }
  sent = true; $("send").disabled = true; $("simulate").disabled = true;
  rows($("result"), [["Status", "Waiting for your approval in MetaMask…", null]]);
  let hash;
  try {
    hash = await window.ethereum.request({ method: "eth_sendTransaction", params: [{
      from: SIGNER, to: S.to, value: "0x0", data: S.data, gas: ethers.toQuantity(simulated.limit) }] });
  } catch (e) {
    sent = false; resetSimulation("Not sent (" + (e.message ?? e) + "). Run the checks again to retry.");
    return rows($("result"), [["Status", "Not sent: " + (e.message ?? e), false]]);
  }
  rows($("result"), [["Transaction hash", link("/tx/" + hash, hash), null], ["Status", "Waiting for confirmation…", null]]);
  const r = await provider.waitForTransaction(hash);
  const out = [["Transaction hash", link("/tx/" + hash, hash), true], ["Receipt status", r.status === 1 ? "success, block " + r.blockNumber + ", gas " + r.gasUsed : "REVERTED", r.status === 1]];
  if (r.status === 1) {
    if (STEP === "approve1" || STEP === "approve2") {
      const who = STEP === "approve1" ? OWNERS[0] : OWNERS[1];
      out.push(["approvedHashes(" + S.signerLabel + ", Safe tx hash)", (await approved(who)).toString(), (await approved(who)) === 1n]);
    }
    if (STEP === "execute") {
      const events = r.logs.filter((l) => same(l.address, SAFE)).map((l) => { try { return safeIface.parseLog(l); } catch { return null; } }).filter(Boolean);
      const success = events.find((e) => e.name === "ExecutionSuccess");
      out.push(["ExecutionSuccess event for the Safe tx hash", success ? success.args.txHash : "missing", !!success && success.args.txHash === X.safeTxHash && success.args.payment === 0n]);
      if (TXKIND !== "test") {
        const set = r.logs.filter((l) => same(l.address, MOPSY_FACTORY)).map((l) => { try { return mopsyIface.parseLog(l); } catch { return null; } }).filter(Boolean);
        out.push(["Factory event RefStartMcapSet: only the owner can cause it", set.map((e) => e.name + "(" + e.args.startMcap + ")").join("\n") || "missing",
          set.length === 1 && set[0].name === "RefStartMcapSet" && set[0].args.startMcap === REF]);
      }
      out.push(["No ExecutionFailure event", events.some((e) => e.name === "ExecutionFailure") ? "FAILURE EVENT FOUND" : "none", !events.some((e) => e.name === "ExecutionFailure")]);
    }
    out.push(...(await safeState(STEP === "execute" ? X.nonce + 1n : X.nonce)));
    if (TXKIND !== "test") out.push(...(await factoryState(STEP === "execute")));
  }
  rows($("result"), out);
}

document.title = "MOPSY: " + S.title + " (Elysium 99901)";
$("title").textContent = S.title;
for (const el of document.querySelectorAll("[data-signer]")) el.textContent = S.signerLabel;
$("action").textContent = S.title.toLowerCase();
for (const a of document.querySelectorAll("[data-pick]")) if (a.dataset.pick === KIND + ":" + STEP + (TXKIND === "test" ? "" : ":" + TXKIND)) a.setAttribute("aria-current", "page");
let offline;
try { offline = TXKIND === "ref" && !R ? checkRenewal() : STEP === "create" ? checkCreate() : checkTestTx(); } catch (e) { offline = [["Decode", e.message, false]]; }
offline.push(["Transaction: from", SIGNER + " (" + S.signerLabel + ")"], ["Transaction: to", S.to + (S.to === FACTORY ? " (SafeProxyFactory)" : " (the " + LABEL + ")")], ["Transaction: value", "0 HYPE"]);
if (TXKIND !== "test" && STEP === "create") offline.push(["Step", "the " + X.name + " has no create step", false]);
$("ok3wrap").hidden = TXKIND !== "ref" || !R;
if (TXKIND === "ref" && R) $("ok3text").textContent = "I approve this renewal: refStartMcap " + ethers.formatEther(REF) + " WHYPE ($3,000 at HYPE $" + R.price.hyperliquid + ", " + R.price.at + "), Safe nonce " + R.nonce + ", Safe transaction hash " + R.safeTxHash + ".";
rows($("decoded"), offline);
$("payload").value = S.data;
$("bytes").textContent = String((S.data.length - 2) / 2);
if (!offline.every((r) => r[2] !== false)) { document.body.prepend(Object.assign(document.createElement("h2"), { className: "fail", textContent: "PAYLOAD CHECK FAILED: do not use this page." })); }
else {
  $("connect").onclick = async () => {
    if (!window.ethereum) return rows($("wallet"), [["MetaMask", "not found in this browser", false]]);
    await window.ethereum.request({ method: "eth_requestAccounts" });
    await walletState();
  };
  $("switch").onclick = async () => {
    try { await window.ethereum.request({ method: "wallet_switchEthereumChain", params: [{ chainId: ELYSIUM.chainId }] }); }
    catch (e) { if (e.code === 4902) await window.ethereum.request({ method: "wallet_addEthereumChain", params: [ELYSIUM] }); else throw e; }
    await walletState();
  };
  $("simulate").onclick = simulate;
  $("ok1").onchange = $("ok2").onchange = $("ok3").onchange = updateSend;
  $("send").onclick = send;
  if (window.ethereum?.on) {
    window.ethereum.on("accountsChanged", () => { resetSimulation("Account changed. Run the checks again."); walletState(); });
    window.ethereum.on("chainChanged", () => { resetSimulation("Network changed. Run the checks again."); walletState(); });
  }
}
