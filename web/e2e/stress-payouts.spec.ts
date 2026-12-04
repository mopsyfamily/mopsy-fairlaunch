import { expect, test } from "@playwright/test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createPublicClient, createWalletClient, defineChain, getAddress, http, parseAbi, parseEther, type Address } from "viem";
import { fairLaunchFactoryAbi, launchTokenAbi } from "../src/lib/abi";
import { WHYPE } from "../src/lib/chain";
import { erc20Abi } from "../src/lib/external";
import { anvil, forkTransport, rpc, warp } from "./chain";
import { FORK_RPC } from "./wallet";
import { trade } from "./swap";
import { runKeeper } from "../scripts/keeper.mjs";

/**
 * Keeper stress test: E2E_STRESS=<holders> (1000, 10000) on the local fork, run on its own:
 *   E2E_STRESS=10000 E2E_FACTORY=0x... npx playwright test stress-payouts
 * Seeds keyless holders, generates fees, then runs the keeper with a crash after 3 payout batches and a recovery
 * pass. Measures gas, HYPE cost at Elysium's gas price, wall time and RPC requests; checks every holder is paid
 * exactly what it was owed, once. Mines instantly (automine) so timings reflect processing, not anvil's 1 s blocks.
 */
const N = Number(process.env.E2E_STRESS ?? 0);
test.skip(!N, "stress run only (E2E_STRESS=<holders>)");
test.setTimeout(3 * 60 * 60_000);

const FACTORY = getAddress(process.env.E2E_FACTORY ?? "0x0000000000000000000000000000000000000000");
const CREATOR: Address = "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC";
const SEEDER: Address = "0x14dC79964da2C08b23698B3D3cc7Ca32193d9955";
const TRADERS: Address[] = ["0x9965507D1a55bcC2695C58ba16FB37d819B0A4dc", "0x23618e81E3f5cdF7f54C3d65f7FBc0aBf5B21E8f"];
const KEEPER: Address = "0x976EA74026E726554dB657fA54763abd0C3a0aa9";
const BASE = 0xb0b0000000000000000000000000000000000000n; // holder i = BASE + i, keyless
const ELYSIUM_GAS_PRICE = 500_250_000n; // eth_gasPrice on Elysium mainnet, 2026-12-02
const holder = (i: number) => getAddress(`0x${(BASE + BigInt(i)).toString(16).padStart(40, "0")}`);
const chain = defineChain({
  id: 99901,
  name: "fork",
  nativeCurrency: { name: "HYPE", symbol: "HYPE", decimals: 18 },
  rpcUrls: { default: { http: [FORK_RPC] } },
  contracts: { multicall3: { address: "0xcA11bde05977b3631167028862bE2a173976CA11" } },
});

async function readAll<T>(fn: (i: number) => object, n: number): Promise<T[]> {
  const out: T[] = [];
  for (let i = 0; i < n; i += 500) {
    const calls = Array.from({ length: Math.min(500, n - i) }, (_, k) => fn(i + k));
    out.push(...((await rpc.multicall({ contracts: calls as never, allowFailure: false, multicallAddress: "0xcA11bde05977b3631167028862bE2a173976CA11" })) as T[]));
  }
  return out;
}

test(`keeper pays ${N} holders exactly once, through a crash`, async () => {
  // The crash is simulated after the keeper's 3rd payout transaction, at 200 holders each.
  expect(N, "E2E_STRESS must be at least 600 holders for the simulated crash to happen").toBeGreaterThanOrEqual(600);
  await anvil.setAutomine(true);
  try {
    const done = async (hash: `0x${string}`) => expect((await rpc.waitForTransactionReceipt({ hash })).status).toBe("success");
    // A launch where holders take the whole creator side, so every holder is owed something.
    const params = {
      name: `Stress ${N}`,
      symbol: "STR",
      totalSupply: 10n ** 27n,
      quote: WHYPE,
      startTick: -184_200,
      buyFeeBps: 500,
      sellFeeBps: 500,
      rewardBps: 10_000,
      feeRecipient: CREATOR,
      shareRecipient: "0x0000000000000000000000000000000000000000",
      shareBps: 0,
      shareKind: 0,
      shareSocialId: 0n,
      lockBps: 0,
      lockDuration: 0,
      minTokensOut: 0n,
    } as const;
    const { request, result } = await rpc.simulateContract({ account: CREATOR, address: FACTORY, abi: fairLaunchFactoryAbi, functionName: "launch", args: [params] });
    await done(await createWalletClient({ account: CREATOR, transport: forkTransport() }).writeContract({ ...request, chain: null }));
    const [id, token] = result;

    // Seed N holders from one buyer through the spray helper (400 transfers per transaction).
    await trade(FACTORY, id, SEEDER, "buy", parseEther("20"));
    const art = JSON.parse(readFileSync("../out/Spray.sol/Spray.json", "utf8"));
    const seeder = createWalletClient({ account: SEEDER, transport: forkTransport() });
    const deployHash = await seeder.deployContract({ chain: null, abi: art.abi, bytecode: art.bytecode.object });
    const spray = (await rpc.waitForTransactionReceipt({ hash: deployHash })).contractAddress!;
    await done(await seeder.writeContract({ chain: null, address: token, abi: launchTokenAbi, functionName: "approve", args: [spray, 2n ** 255n] }));
    const each = (await rpc.readContract({ address: token, abi: launchTokenAbi, functionName: "balanceOf", args: [SEEDER] })) / BigInt(N * 4);
    const sprayAbi = parseAbi(["function spray(address token, uint160 base, uint256 from, uint256 n, uint256 each)"]);
    const tSeed = Date.now();
    for (let i = 0; i < N; i += 400) {
      await done(await seeder.writeContract({ chain: null, address: spray, abi: sprayAbi, functionName: "spray", args: [token, BASE, BigInt(i), BigInt(Math.min(400, N - i)), each], gas: 30_000_000n }));
    }
    const seedMs = Date.now() - tSeed;

    // Fees while everyone holds, then let the hour-long streams finish.
    for (const t of TRADERS) {
      await trade(FACTORY, id, t, "buy", parseEther("5"));
      await trade(FACTORY, id, t, "sell", (await rpc.readContract({ address: token, abi: launchTokenAbi, functionName: "balanceOf", args: [t] })) / 2n);
    }
    await warp(3_605);

    const holders = Array.from({ length: N }, (_, i) => holder(i));
    const owed = await readAll<bigint>((i) => ({ address: token, abi: launchTokenAbi, functionName: "claimable", args: [holders[i]] }), N);
    const before = await readAll<bigint>((i) => ({ address: WHYPE, abi: erc20Abi, functionName: "balanceOf", args: [holders[i]] }), N);
    expect(owed.every((o) => o > 0n)).toBe(true);
    const totalOwed = owed.reduce((s, o) => s + o, 0n);

    await anvil.setBalance({ address: KEEPER, value: parseEther("100") });
    let requests = 0;
    const counted = createPublicClient({ chain, transport: http(FORK_RPC, { timeout: 120_000, batch: { batchSize: 100 }, onFetchRequest: () => void requests++ }) }); // as keeper.mjs
    const state = { version: 1, factoryScannedTo: -1n, launchBlocks: {}, tokens: {} };
    const pass = async (extra: object) => {
      requests = 0;
      const t0 = Date.now();
      const r = await runKeeper({ client: counted, factory: FACTORY, account: KEEPER, transport: forkTransport(), state, minPayout: 1n, skipContracts: true, log: () => {}, alert: () => {}, ...extra });
      const gas = r.sent.reduce((s: bigint, x: { gasUsed: bigint }) => s + x.gasUsed, 0n);
      const payouts = r.sent.filter((x: { fn: string }) => x.fn === "payout");
      return { r, ms: Date.now() - t0, requests, gas, payouts: payouts.length, maxBatchGas: payouts.reduce((m: bigint, x: { gasUsed: bigint }) => (x.gasUsed > m ? x.gasUsed : m), 0n) };
    };
    const fromBlock = await rpc.getBlockNumber();

    // Pass 1 crashes after its 3rd payout transaction.
    let n = 0;
    const crash = await pass({
      onSent: (tx: { fn: string }) => {
        if (tx.fn === "payout" && ++n === 3) throw new Error("simulated crash");
      },
    });
    expect(crash.r.errors.length).toBeGreaterThan(0);
    // Pass 2 resumes from the saved index and pays the rest.
    const recover = await pass({});
    expect(recover.r.errors).toEqual([]);
    // Pass 3: nothing left.
    const idle = await pass({});
    expect(idle.payouts).toBe(0);

    const after = await readAll<bigint>((i) => ({ address: WHYPE, abi: erc20Abi, functionName: "balanceOf", args: [holders[i]] }), N);
    for (let i = 0; i < N; i++) if (after[i] - before[i] !== owed[i]) throw new Error(`holder ${i}: paid ${after[i] - before[i]}, owed ${owed[i]}`);
    // Exactly one payout event per seeded holder across all passes: no duplicates.
    const events = await rpc.getContractEvents({ address: token, abi: launchTokenAbi, eventName: "RewardsClaimed", fromBlock });
    const per = new Map<string, number>();
    for (const e of events) per.set(e.args.holder!, (per.get(e.args.holder!) ?? 0) + 1);
    expect(holders.every((h) => per.get(h) === 1)).toBe(true);
    expect([...per.values()].every((c) => c === 1)).toBe(true);

    const hype = (g: bigint) => Number(g * ELYSIUM_GAS_PRICE) / 1e18;
    const report = {
      holders: N,
      seedMs,
      totalOwedWei: totalOwed.toString(),
      crashPass: { ms: crash.ms, rpcRequests: crash.requests, payoutTxs: crash.payouts, gas: crash.gas.toString() },
      recoveryPass: { ms: recover.ms, rpcRequests: recover.requests, payoutTxs: recover.payouts, gas: recover.gas.toString(), maxBatchGas: recover.maxBatchGas.toString() },
      idlePass: { ms: idle.ms, rpcRequests: idle.requests },
      totalPayoutGas: (crash.gas + recover.gas).toString(),
      gasPerHolder: Number((crash.gas + recover.gas) / BigInt(N)),
      hypeCostAtElysiumGasPrice: hype(crash.gas + recover.gas),
      payoutEvents: events.length,
    };
    mkdirSync("test-results", { recursive: true });
    writeFileSync(`test-results/stress-${N}.json`, JSON.stringify(report, null, 2));
    console.log(`STRESS ${JSON.stringify(report)}`);
  } finally {
    await anvil.setAutomine(false);
    await anvil.setIntervalMining({ interval: 1 });
  }
});
