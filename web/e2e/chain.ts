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
export const rpc = createPublicClient({ chain, transport: http(FORK_RPC) });
export const anvil = createTestClient({ chain, mode: "anvil", transport: http(FORK_RPC) });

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
