import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { mnemonicToAccount } from "viem/accounts";
import { anvil, rpc } from "./chain";

/**
 * On Elysium mainnet, anvil's ten public test accounts carry EIP-7702 delegations (code 0xef0100…) to a contract that
 * forwards any HYPE they receive. A fork copies that, so native HYPE paid to a test wallet (a sell, a refund) would
 * vanish. Test wallets must be plain accounts: drop the delegation on the fork.
 */
async function plainTestAccounts() {
  const mnemonic = "test test test test test test test test test test test junk"; // anvil's public default
  for (let i = 0; i < 10; i++) {
    const address = mnemonicToAccount(mnemonic, { addressIndex: i }).address;
    const code = await rpc.getCode({ address });
    if (code?.startsWith("0xef0100")) await anvil.setCode({ address, bytecode: "0x" });
  }
}

/**
 * Every run starts from the same fork state: right after MOPSY was deployed, before any launch.
 * The first run records an anvil snapshot; later runs revert to it and record a fresh one
 * (anvil consumes a snapshot on revert).
 */
export default async function globalSetup() {
  if (process.env.E2E_PRELAUNCH) return; // pre-launch build: no factory, no fork state to reset
  const factory = process.env.E2E_FACTORY as `0x${string}` | undefined;
  if (!factory) throw new Error("Set E2E_FACTORY to the factory deployed on the local fork (e2e/README.md).");
  const code = await rpc.getCode({ address: factory });
  if (!code || code === "0x") throw new Error(`No factory at ${factory} on the local fork. Deploy it first (e2e/README.md).`);
  // MOPSY V3 (optional, v3.spec.ts): deployed onto the same fork with script/DeployV3.s.sol before the first snapshot.
  const v3 = process.env.E2E_FACTORY_V3 as `0x${string}` | undefined;
  if (v3) {
    const c = await rpc.getCode({ address: v3 });
    if (!c || c === "0x") throw new Error(`No V3 factory at ${v3} on the local fork. Deploy it with script/DeployV3.s.sol first (e2e/README.md).`);
  }

  // The discovery stress run reads a fork seeded after the snapshot: leave that state alone.
  if (process.env.E2E_STRESS) return;

  // A second fork (E2E_FORK_RPC) keeps its own snapshot: a snapshot id only means something on the fork that took it.
  const file = join(__dirname, process.env.E2E_FORK_RPC ? `.snapshot-${new URL(process.env.E2E_FORK_RPC).port}` : ".snapshot");
  if (existsSync(file)) {
    const id = readFileSync(file, "utf8").trim() as `0x${string}`;
    await anvil.revert({ id });
  }
  await plainTestAccounts();
  writeFileSync(file, await anvil.snapshot());
}
