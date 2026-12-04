// Fork-only load generator for e2e/discovery.spec.ts: N launches sent straight to the local anvil fork from an
// unlocked anvil test account. Refuses any chain but the local fork (chain 99901 on 127.0.0.1).
// Run: node e2e/seed-launches.mjs <factory> <n>
import { createPublicClient, createWalletClient, defineChain, http, parseEther } from "viem";

const RPC = "http://127.0.0.1:8545";
const [factory, nArg] = process.argv.slice(2);
const n = Number(nArg ?? 10);
const chain = defineChain({ id: 99901, name: "Elysium fork", nativeCurrency: { name: "HYPE", symbol: "HYPE", decimals: 18 }, rpcUrls: { default: { http: [RPC] } } });
const pub = createPublicClient({ chain, transport: http(RPC, { timeout: 180_000 }) });
const account = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8"; // anvil #1
if ((await pub.getChainId()) !== 99901 || (await pub.getBalance({ address: account })) < parseEther("1000")) throw new Error("local fork only");
const wallet = createWalletClient({ chain, transport: http(RPC, { timeout: 180_000 }), account }); // anvil can stall while it fetches fork state

const abi = [{
  type: "function", name: "launch", stateMutability: "nonpayable", outputs: [{ type: "uint256" }, { type: "address" }, { type: "uint256" }],
  inputs: [{ type: "tuple", components: [
    { name: "name", type: "string" }, { name: "symbol", type: "string" }, { name: "totalSupply", type: "uint256" },
    { name: "quote", type: "address" }, { name: "startTick", type: "int24" }, { name: "buyFeeBps", type: "uint16" },
    { name: "sellFeeBps", type: "uint16" }, { name: "rewardBps", type: "uint16" }, { name: "feeRecipient", type: "address" },
    { name: "shareRecipient", type: "address" }, { name: "shareBps", type: "uint16" },
    { name: "shareKind", type: "uint8" }, { name: "shareSocialId", type: "uint64" },
    { name: "lockBps", type: "uint16" }, { name: "lockDuration", type: "uint32" }, { name: "minTokensOut", type: "uint256" },
  ] }],
}, { type: "function", name: "launchCount", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] }];

const WHYPE = "0xbA876237B0F021A6c6D852d6c26E107997cC5E81";
const start = Number(await pub.readContract({ address: factory, abi, functionName: "launchCount" }));
const t0 = Date.now();
const hashes = [];
for (let i = 0; i < n; i++) {
  const k = start + i;
  hashes.push(await wallet.writeContract({
    address: factory, abi, functionName: "launch", gas: 5_000_000n,
    args: [{ name: `Stress ${k}`, symbol: `S${k}`, totalSupply: parseEther("1000000000"), quote: WHYPE,
      startTick: -184200, buyFeeBps: 100, sellFeeBps: 100, rewardBps: i % 2 ? 5000 : 0, feeRecipient: account, shareRecipient: "0x0000000000000000000000000000000000000000", shareBps: 0, shareKind: 0, shareSocialId: 0n, lockBps: 0, lockDuration: 0, minTokensOut: 0n }],
  }));
  if (i % 50 === 49) console.log(`sent ${i + 1} in ${((Date.now() - t0) / 1000).toFixed(0)} s`);
}
const last = await pub.waitForTransactionReceipt({ hash: hashes.at(-1), timeout: 3_600_000 });
const count = await pub.readContract({ address: factory, abi, functionName: "launchCount" });
console.log(`last status ${last.status}; launches now ${count}; ${((Date.now() - t0) / 1000).toFixed(0)} s`);
