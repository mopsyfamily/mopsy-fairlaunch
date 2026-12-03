// Owner or Treasury Safe creation only. Every value is fixed; server.mjs refuses to start unless both payloads equal the runbook's.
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
// The two audited CREATE payloads (server.mjs checks both against the runbook). Choose with ?safe=owner|treasury.
const SAFES = {
  owner: {
    label: "Owner Safe", signerLabel: "owner signer 1", salt: 1n,
    signer: "0x1923Cc2D10457e08584Ae7aB3fB528304Cdb6268",
    owners: ["0x1923Cc2D10457e08584Ae7aB3fB528304Cdb6268", "0x900C4dd49334548e63F5C7Ddfb7F57D1fD97558B", "0xd0f35c420121aa22b462FF0e291BFb11bb6DC07b"],
    safe: "0x13734839c1EBbBe483cF725328517C3613260218",
    payloadHash: "0x33de27641f975591d1bb7e113dc8ee97b64a886d5dd1f4e86bf16a5952f9e3e7",
    payload:
      "0x1688f0b900000000000000000000000029fcb43b46531bca003ddc8fcb67ffe91900c7620000000000000000000000000000000000000000000000000000000000000060000000000000000000000000000000000000000000000000000000000000000100000000000000000000000000000000000000000000000000000000000001a4b63e800d0000000000000000000000000000000000000000000000000000000000000100000000000000000000000000000000000000000000000000000000000000000200000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000180000000000000000000000000fd0732dc9e303f09fcef3a7388ad10a83459ec9900000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000030000000000000000000000001923cc2d10457e08584ae7ab3fb528304cdb6268000000000000000000000000900c4dd49334548e63f5c7ddfb7f57d1fd97558b000000000000000000000000d0f35c420121aa22b462ff0e291bfb11bb6dc07b000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000",
  },
  treasury: {
    label: "Treasury Safe", signerLabel: "treasury signer 1", salt: 2n,
    signer: "0xb45E91CB00fFcDe7de1242C2aB22E39258e4BB54",
    owners: ["0xb45E91CB00fFcDe7de1242C2aB22E39258e4BB54", "0x02C91AcF61007656B09E0f2b4457FEf6a7185B19", "0x12Ade295315E1F0b5D86cf0eD4E40c5B86CEA1e6"],
    safe: "0xe6F196fB4f618eB9F951c9E60Edf8662c2Ead843",
    payloadHash: "0x09d29d060fa39527a140bca343709abed0a73ee3d04ca87240426eb727d06200",
    payload:
      "0x1688f0b900000000000000000000000029fcb43b46531bca003ddc8fcb67ffe91900c7620000000000000000000000000000000000000000000000000000000000000060000000000000000000000000000000000000000000000000000000000000000200000000000000000000000000000000000000000000000000000000000001a4b63e800d0000000000000000000000000000000000000000000000000000000000000100000000000000000000000000000000000000000000000000000000000000000200000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000180000000000000000000000000fd0732dc9e303f09fcef3a7388ad10a83459ec990000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000003000000000000000000000000b45e91cb00ffcde7de1242c2ab22e39258e4bb5400000000000000000000000002c91acf61007656b09e0f2b4457fef6a7185b1900000000000000000000000012ade295315e1f0b5d86cf0ed4e40c5b86cea1e6000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000",
  },
};
const KIND = new URLSearchParams(location.search).get("safe") === "treasury" ? "treasury" : "owner";
const { label: LABEL, signerLabel: SIGNER_LABEL, salt: SALT, signer: SIGNER, owners: OWNERS, safe: SAFE, payloadHash: PAYLOAD_HASH, payload: PAYLOAD } = SAFES[KIND];
const EXPLORER = "https://elysium.kinetiq.xyz";
const ELYSIUM = { chainId: "0x1863d", chainName: "Elysium", rpcUrls: ["https://rpc.elysium.kinetiq.xyz"],
  nativeCurrency: { name: "HYPE", symbol: "HYPE", decimals: 18 }, blockExplorerUrls: [EXPLORER] };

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
]);
const GUARD_SLOT = "0x4a204f620c8c5ccdca3fd54d003badd85ba500436a431f0cbda4f558c93c34c8";
const FALLBACK_SLOT = "0x6c9a6c4a39284e37ed1cf53d337577d14212a4870fb976a4366c693b939918d5";
const SINGLETON_SLOT = "0x0000000000000000000000000000000000000000000000000000000000000000";

const $ = (id) => document.getElementById(id);
const same = (a, b) => ethers.getAddress(a) === ethers.getAddress(b);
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

// 1. Offline: decode the payload and check every field; re-encode and compare byte for byte.
function checkPayload() {
  const out = [];
  const hashOk = ethers.keccak256(PAYLOAD) === PAYLOAD_HASH;
  out.push(["Payload keccak256", PAYLOAD_HASH, hashOk]);
  const c = factoryIface.decodeFunctionData("createProxyWithNonce", PAYLOAD);
  const s = safeIface.decodeFunctionData("setup", c.initializer);
  const checks = [
    ["Function", "createProxyWithNonce (0x1688f0b9)", PAYLOAD.startsWith("0x1688f0b9")],
    ["Singleton", c._singleton, same(c._singleton, SINGLETON)],
    ["Salt nonce", c.saltNonce.toString(), c.saltNonce === SALT],
    ["setup: owners", s._owners.join("\n"), s._owners.length === 3 && s._owners.every((o, i) => same(o, OWNERS[i]))],
    ["setup: threshold", s._threshold.toString() + " of " + s._owners.length, s._threshold === 2n],
    ["setup: delegate call to / data", s.to + " / " + s.data + " (none)", s.to === ZERO && s.data === "0x"],
    ["setup: fallback handler", s.fallbackHandler, same(s.fallbackHandler, FALLBACK)],
    ["setup: payment token / amount / receiver", s.paymentToken + " / " + s.payment + " / " + s.paymentReceiver + " (none)", s.paymentToken === ZERO && s.payment === 0n && s.paymentReceiver === ZERO],
  ];
  const reenc = factoryIface.encodeFunctionData("createProxyWithNonce", [SINGLETON,
    safeIface.encodeFunctionData("setup", [OWNERS, 2n, ZERO, "0x", FALLBACK, ZERO, 0n, ZERO]), SALT]);
  checks.push(["Re-encoded from the expected values", "byte-identical: " + (reenc === PAYLOAD), reenc === PAYLOAD]);
  out.push(...checks,
    ["Transaction: to", FACTORY + " (SafeProxyFactory)"],
    ["Transaction: value", "0 HYPE"],
    ["Expected " + LABEL, SAFE]);
  rows($("decoded"), out);
  $("payload").value = PAYLOAD;
  return out.every((r) => r[2] !== false);
}

function resetSimulation(reason) {
  simulated = null;
  $("ok1").checked = $("ok2").checked = false;
  $("ok1").disabled = $("ok2").disabled = true;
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
    ["Required signer", SIGNER + " (" + SIGNER_LABEL + ")", acctOk],
  ]);
  $("switch").disabled = chainOk;
  $("simulate").disabled = !(chainOk && acctOk) || sent;
  return chainOk && acctOk;
}

// 3. Read-only checks through MetaMask's connection to Elysium, ending in an eth_call of the exact transaction.
async function simulate() {
  resetSimulation("running…");
  if (!(await walletState())) return resetSimulation("Connect " + SIGNER_LABEL + " on Elysium first.");
  const out = [];
  try {
    for (const a of [FACTORY, SINGLETON, FALLBACK]) {
      const h = ethers.keccak256(await provider.getCode(a));
      out.push([NAMES[a] + " code hash = Safe registry", a + "\n" + h, h === CODEHASH[a]]);
    }
    const existing = await provider.getCode(SAFE);
    out.push([LABEL + " address is still empty", SAFE + " code: " + (existing === "0x" ? "none" : existing.length / 2 - 1 + " bytes"), existing === "0x"]);
    const creation = factoryIface.decodeFunctionResult("proxyCreationCode", await provider.call({ to: FACTORY, data: factoryIface.encodeFunctionData("proxyCreationCode") }))[0];
    const { initializer } = factoryIface.decodeFunctionData("createProxyWithNonce", PAYLOAD);
    const salt = ethers.solidityPackedKeccak256(["bytes32", "uint256"], [ethers.keccak256(initializer), SALT]);
    const create2 = ethers.getCreate2Address(FACTORY, salt, ethers.keccak256(ethers.concat([creation, ethers.zeroPadValue(SINGLETON, 32)])));
    out.push(["Predicted address (own CREATE2 calculation)", create2, same(create2, SAFE)]);
    const ret = await provider.call({ from: SIGNER, to: FACTORY, data: PAYLOAD, value: 0n });
    const simAddr = factoryIface.decodeFunctionResult("createProxyWithNonce", ret)[0];
    out.push(["Simulation (eth_call from " + SIGNER_LABEL + ") creates", simAddr, same(simAddr, SAFE)]);
    const gas = await provider.estimateGas({ from: SIGNER, to: FACTORY, data: PAYLOAD, value: 0n });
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
      $("ok1").disabled = $("ok2").disabled = false;
    }
  } catch (e) {
    out.push(["Error", e.shortMessage ?? e.message, false]);
    rows($("checks"), out);
  }
}

function updateSend() { $("send").disabled = !(simulated && $("ok1").checked && $("ok2").checked) || sent; }

// 4. One transaction, exactly the audited bytes. MetaMask shows its own confirmation; nothing is sent without it.
async function send() {
  if (!simulated || sent) return;
  if (!(await walletState())) return resetSimulation("Wallet changed. Run the checks again.");
  if ((await provider.getCode(SAFE)) !== "0x") return resetSimulation("The " + LABEL + " already exists. Nothing sent.");
  sent = true; $("send").disabled = true; $("simulate").disabled = true;
  rows($("result"), [["Status", "Waiting for your approval in MetaMask…", null]]);
  let hash;
  try {
    hash = await window.ethereum.request({ method: "eth_sendTransaction", params: [{
      from: SIGNER, to: FACTORY, value: "0x0", data: PAYLOAD, gas: ethers.toQuantity(simulated.limit) }] });
  } catch (e) {
    sent = false; resetSimulation("Not sent (" + (e.message ?? e) + "). Run the checks again to retry.");
    return rows($("result"), [["Status", "Not sent: " + (e.message ?? e), false]]);
  }
  rows($("result"), [["Transaction hash", link("/tx/" + hash, hash), null], ["Status", "Waiting for confirmation…", null]]);
  const r = await provider.waitForTransaction(hash);
  const safe = (fn, args = []) => provider.call({ to: SAFE, data: safeIface.encodeFunctionData(fn, args) }).then((d) => safeIface.decodeFunctionResult(fn, d));
  const out = [["Transaction hash", link("/tx/" + hash, hash), true], ["Receipt status", r.status === 1 ? "success, block " + r.blockNumber : "REVERTED", r.status === 1]];
  if (r.status === 1) {
    const owners = (await safe("getOwners"))[0];
    const threshold = (await safe("getThreshold"))[0];
    const [modules] = await safe("getModulesPaginated", ["0x0000000000000000000000000000000000000001", 10n]);
    const slot = async (s) => ethers.getAddress(ethers.dataSlice(await provider.getStorage(SAFE, s), 12));
    out.push(
      [LABEL + " has code", link("/address/" + SAFE, SAFE), (await provider.getCode(SAFE)) !== "0x"],
      ["Singleton", await slot(SINGLETON_SLOT), same(await slot(SINGLETON_SLOT), SINGLETON)],
      ["Owners", owners.join("\n"), owners.length === 3 && OWNERS.every((o) => owners.some((x) => same(x, o)))],
      ["Threshold", threshold + " of " + owners.length, threshold === 2n],
      ["Modules", modules.length ? modules.join("\n") : "none", modules.length === 0],
      ["Guard", await slot(GUARD_SLOT), (await slot(GUARD_SLOT)) === ZERO],
      ["Fallback handler", await slot(FALLBACK_SLOT), same(await slot(FALLBACK_SLOT), FALLBACK)],
      ["Safe nonce", (await safe("nonce"))[0].toString(), (await safe("nonce"))[0] === 0n]);
  }
  rows($("result"), out);
}

document.title = "MOPSY: create the " + LABEL + " (Elysium 99901)";
for (const el of document.querySelectorAll("[data-label]")) el.textContent = LABEL;
for (const el of document.querySelectorAll("[data-signer]")) el.textContent = SIGNER_LABEL;
document.querySelector(`[data-pick="${KIND}"]`).setAttribute("aria-current", "page");
if (!checkPayload()) { document.body.prepend(Object.assign(document.createElement("h2"), { className: "fail", textContent: "PAYLOAD CHECK FAILED: do not use this page." })); }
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
  $("ok1").onchange = $("ok2").onchange = updateSend;
  $("send").onclick = send;
  if (window.ethereum?.on) {
    window.ethereum.on("accountsChanged", () => { resetSimulation("Account changed. Run the checks again."); walletState(); });
    window.ethereum.on("chainChanged", () => { resetSimulation("Network changed. Run the checks again."); walletState(); });
  }
}
