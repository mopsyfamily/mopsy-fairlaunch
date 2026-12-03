import { createPublicClient, createTestClient, defineChain, getAddress, http, parseAbi, type Address } from "viem";
import { FORK_RPC } from "./wallet";

const chain = defineChain({
  id: 99901,
  name: "Elysium (local fork)",
  nativeCurrency: { name: "HYPE", symbol: "HYPE", decimals: 18 },
  rpcUrls: { default: { http: [FORK_RPC] } },
});

// Node-side reads and anvil cheats against the same local fork the browser uses. Assertions read the chain
// directly, so a test passes only when the contracts actually changed state, never because the UI says so.
/** Transport for every Node-side client. anvil loads forked state lazily from the public Elysium RPC (rate-limited,
 *  ~7-8 calls/s), so one call can stall for more than viem's default 10 s while it fetches; that once failed a test
 *  with a bare timeout. 60 s rides that out. Only the timeout changes: reverts and RPC errors still surface at
 *  once, and a hung node still fails well inside the 240 s test timeout. */
export const forkTransport = () => http(FORK_RPC, { timeout: 60_000 });

export const rpc = createPublicClient({ chain, transport: forkTransport() });
export const anvil = createTestClient({ chain, mode: "anvil", transport: forkTransport() });

/**
 * Keeper state for a fresh pass on a fork of mainnet: the factory scan starts at its deployment block (15,923,190),
 * as a real keeper's saved state would, not at block 0, which would relay ~16M blocks of log queries to the public
 * RPC. Factories deployed later (DeployLocal) are found too: the scan just starts earlier than needed.
 */
export const FACTORY_DEPLOY_BLOCK = 15_923_190n;
export const keeperState = () => ({ version: 1, factoryScannedTo: FACTORY_DEPLOY_BLOCK - 1n, launchBlocks: {}, tokens: {} });

// anvil's public test accounts (unlocked on the fork).
export const TRADER: Address = getAddress("0x3c44cdddb6a900fa2b585dd299e03d12fa4293bc"); // #2
export const HOLDER: Address = getAddress("0x90f79bf6eb2c4f870365e785982e1f101e93b906"); // #3

export const erc20 = parseAbi([
  "function balanceOf(address) view returns (uint256)",
  "function totalSupply() view returns (uint256)",
]);

export async function warp(seconds: number) {
  await anvil.increaseTime({ seconds });
  await anvil.mine({ blocks: 1 });
}

/** On-chain facts about a set of sent transactions, for failure reports: receipt, revert reason, mempool, nonces. */
export async function txDiagnostics(hashes: string[], account: string) {
  const raw = (method: string, params: unknown[]) =>
    fetch(FORK_RPC, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) })
      .then((r) => r.json())
      .then((j) => j.result ?? { error: j.error });
  const head = await raw("eth_getBlockByNumber", ["latest", false]);
  const txs = [];
  for (const hash of hashes) {
    const tx = await raw("eth_getTransactionByHash", [hash]);
    const receipt = await raw("eth_getTransactionReceipt", [hash]);
    let revert: unknown;
    if (receipt && receipt.status === "0x0") revert = await raw("debug_traceTransaction", [hash, { tracer: "callTracer" }]);
    txs.push({ hash, nonce: tx?.nonce, blockNumber: tx?.blockNumber, to: tx?.to, receipt: receipt && { status: receipt.status, blockNumber: receipt.blockNumber, gasUsed: receipt.gasUsed }, revert });
  }
  return {
    head: { number: head?.number, timestamp: head?.timestamp, wall: Math.floor(Date.now() / 1000) },
    nonce: { latest: await raw("eth_getTransactionCount", [account, "latest"]), pending: await raw("eth_getTransactionCount", [account, "pending"]) },
    txpool: await raw("txpool_inspect", []),
    txs,
  };
}
