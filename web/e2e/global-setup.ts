import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { anvil, rpc } from "./chain";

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

  // The discovery stress run reads a fork seeded after the snapshot: leave that state alone.
  if (process.env.E2E_STRESS) return;

  const file = join(__dirname, ".snapshot");
  if (existsSync(file)) {
    const id = readFileSync(file, "utf8").trim() as `0x${string}`;
    await anvil.revert({ id });
  }
  writeFileSync(file, await anvil.snapshot());
}
