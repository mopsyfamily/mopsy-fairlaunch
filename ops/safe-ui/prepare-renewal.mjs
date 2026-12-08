// Prepares one bonding reference renewal (Owner Safe -> factory.setRefStartMcap) for the local signing page.
// Read-only: fetches a validated HYPE/USD price, reads the chain, computes the value, calldata, Safe tx hash and the
// three payloads, checks them against the Safe and the factory, and writes them to a local file (git-ignored).
// It never signs or sends. Then: node server.mjs and open /?safe=owner&tx=ref&step=approve1.
//   node prepare-renewal.mjs [--out renewal.local.json] [--force]      RPC_URL overrides the public Elysium RPC.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { ethers } from "ethers";
import { fetchHypeSources, validateHypeUsd, START_MCAP_USD } from "./price.mjs";
import { startMcapQuote } from "../../web/src/lib/bonding.ts"; // the website's own $ -> WHYPE wei conversion

const CHAIN_ID = 99901n;
const SAFE = "0x13734839c1EBbBe483cF725328517C3613260218"; // Owner Safe
const OWNERS = ["0x1923Cc2D10457e08584Ae7aB3fB528304Cdb6268", "0x900C4dd49334548e63F5C7Ddfb7F57D1fD97558B"]; // signers 1, 2
const FACTORY = "0xfB8DE533F6cc442803ff9C37187fc03cB15e07FF";
const FACTORY_CODEHASH = "0xf9d6579f21518940ae924e57fb7f04d4ed11483cd0ce230380cc3d4f246fc0fa"; // deployments/99901-v2.json
const MIN_REF = 10n ** 16n, MAX_REF = 10n ** 24n, COOLDOWN = 24n * 3600n; // FairLaunchFactory constants
const ZERO = ethers.ZeroAddress;

const args = process.argv.slice(2);
const out = resolve(dirname(fileURLToPath(import.meta.url)), args.includes("--out") ? args[args.indexOf("--out") + 1] : "renewal.local.json");
const fail = (msg) => { console.error("REFUSED: " + msg); process.exit(1); };

const provider = new ethers.JsonRpcProvider(process.env.RPC_URL ?? "https://rpc.elysium.kinetiq.xyz", undefined, { staticNetwork: true, batchMaxCount: 1 });
const factory = new ethers.Contract(FACTORY, [
  "function owner() view returns (address)", "function pendingOwner() view returns (address)",
  "function refStartMcap() view returns (uint256)", "function refUpdatedAt() view returns (uint64)",
  "function setRefStartMcap(uint256)"], provider);
const safe = new ethers.Contract(SAFE, [
  "function nonce() view returns (uint256)", "function getThreshold() view returns (uint256)",
  "function getOwners() view returns (address[])", "function approvedHashes(address, bytes32) view returns (uint256)",
  "function approveHash(bytes32)",
  "function getTransactionHash(address,uint256,bytes,uint8,uint256,uint256,uint256,address,address,uint256) view returns (bytes32)",
  "function execTransaction(address,uint256,bytes,uint8,uint256,uint256,uint256,address,address,bytes) payable returns (bool)"], provider);

// Chain and contracts
const { chainId } = await provider.getNetwork();
if (chainId !== CHAIN_ID) fail(`RPC chain ${chainId}, expected ${CHAIN_ID}`);
if (ethers.keccak256(await provider.getCode(FACTORY)) !== FACTORY_CODEHASH) fail("factory code hash differs from deployments/99901-v2.json");
if ((await factory.owner()) !== SAFE) fail("the factory owner is not the Owner Safe");
const [threshold, owners, nonce, old, updatedAt, block] = await Promise.all([
  safe.getThreshold(), safe.getOwners(), safe.nonce(), factory.refStartMcap(), factory.refUpdatedAt(), provider.getBlock("latest")]);
if (threshold !== 2n || !OWNERS.every((o) => owners.includes(o))) fail("Owner Safe threshold/owners changed");
const readyAt = updatedAt + COOLDOWN;
if (old !== 0n && BigInt(block.timestamp) < readyAt) fail(`cooldown: renewal allowed from ${new Date(Number(readyAt) * 1000).toISOString()}`);

// Price and value
const sources = await fetchHypeSources();
const v = validateHypeUsd(sources);
if (!v.ok) fail("price: " + v.reason);
const startMcap = startMcapQuote(v.usd, START_MCAP_USD);
if (!startMcap || startMcap < MIN_REF || startMcap > MAX_REF) fail(`value ${startMcap} outside the factory bounds`);
if (old !== 0n && (startMcap > old * 2n || startMcap < old / 2n)) fail(`value ${startMcap} is more than 2x from ${old}`);

// Transaction, hash (computed here and by the Safe), payloads
const call = factory.interface.encodeFunctionData("setRefStartMcap", [startMcap]);
const types = { SafeTx: [
  { name: "to", type: "address" }, { name: "value", type: "uint256" }, { name: "data", type: "bytes" },
  { name: "operation", type: "uint8" }, { name: "safeTxGas", type: "uint256" }, { name: "baseGas", type: "uint256" },
  { name: "gasPrice", type: "uint256" }, { name: "gasToken", type: "address" }, { name: "refundReceiver", type: "address" },
  { name: "nonce", type: "uint256" }] };
const tx = { to: FACTORY, value: 0n, data: call, operation: 0, safeTxGas: 0n, baseGas: 0n, gasPrice: 0n, gasToken: ZERO, refundReceiver: ZERO, nonce };
const safeTxHash = ethers.TypedDataEncoder.hash({ chainId: CHAIN_ID, verifyingContract: SAFE }, types, tx);
if ((await safe.getTransactionHash(FACTORY, 0n, call, 0, 0n, 0n, 0n, ZERO, ZERO, nonce)) !== safeTxHash) fail("Safe's getTransactionHash differs");
const sig = (o) => ethers.concat([ethers.zeroPadValue(o, 32), ethers.ZeroHash, "0x01"]); // approved-hash type
const signatures = ethers.concat([...OWNERS].sort((a, b) => (BigInt(a) < BigInt(b) ? -1 : 1)).map(sig));
const approveData = safe.interface.encodeFunctionData("approveHash", [safeTxHash]);
const execData = safe.interface.encodeFunctionData("execTransaction", [FACTORY, 0n, call, 0, 0n, 0n, 0n, ZERO, ZERO, signatures]);
await provider.call({ from: SAFE, to: FACTORY, data: call }).catch((e) => fail("eth_call of setRefStartMcap from the Safe reverts: " + (e.shortMessage ?? e.message)));

// An earlier file for this nonce with approvals already on chain would be orphaned: only replace it on purpose.
if (existsSync(out) && !args.includes("--force")) {
  const prev = JSON.parse(readFileSync(out, "utf8"));
  if (BigInt(prev.nonce) === nonce && prev.safeTxHash !== safeTxHash) {
    const n = (await Promise.all(OWNERS.map((o) => safe.approvedHashes(o, prev.safeTxHash)))).filter((x) => x === 1n).length;
    if (n > 0) fail(`${out} holds renewal ${prev.safeTxHash} with ${n} approval(s) on chain; finish it, or re-run with --force`);
  }
}

const renewal = {
  version: 1, chainId: Number(CHAIN_ID), safe: SAFE, factory: FACTORY, nonce: nonce.toString(),
  startMcap: startMcap.toString(), refBefore: old.toString(), refUpdatedAtBefore: updatedAt.toString(),
  price: { usdTarget: START_MCAP_USD, hyperliquid: sources.hyperliquid, coingecko: sources.coingecko, at: new Date(sources.at).toISOString() },
  preparedAt: new Date().toISOString(), preparedBlock: block.number,
  call, safeTxHash, approveData, execData,
};
writeFileSync(out, JSON.stringify(renewal, null, 2) + "\n");
const pct = (Number(startMcap - old) / Number(old)) * 100;
console.log(`Renewal prepared (nothing signed or sent): ${out}
  price        Hyperliquid $${sources.hyperliquid}, CoinGecko $${sources.coingecko} (${(v.divergence * 100).toFixed(3)}% apart), ${renewal.price.at}
  value        $${START_MCAP_USD} / ${v.usd} = ${ethers.formatEther(startMcap)} WHYPE (${startMcap} wei), ${pct >= 0 ? "+" : ""}${pct.toFixed(2)}% vs ${ethers.formatEther(old)}
  Safe nonce   ${nonce}
  safeTxHash   ${safeTxHash}
  call         ${call}
Signing page: node server.mjs, then http://127.0.0.1:8787/?safe=owner&tx=ref&step=approve1`);
