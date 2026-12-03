import { expect, test } from "@playwright/test";
import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createWalletClient, getAddress, parseEther, type Address } from "viem";
import { fairLaunchFactoryAbi, fairLaunchHookAbi, launchTokenAbi, protocolFeeVaultAbi } from "../src/lib/abi";
import { WHYPE } from "../src/lib/chain";
import { erc20Abi } from "../src/lib/external";
import { anvil, forkTransport, keeperState, rpc, warp } from "./chain";
import { trade } from "./swap";
import { loadState, runKeeper, saveState } from "../scripts/keeper.mjs";

/**
 * The production keeper on the fork: holders who never send a transaction receive their WHYPE; a crash mid-pass
 * recovers without paying anyone twice; the holder index is incremental; gas caps and a low keeper balance hold sends
 * back with an alert; fees are conserved and routed to the recipient wallet and, through the vault, the treasury; holders who leave are
 * pruned; launches without holder rewards are never indexed.
 * Named zz- so it runs after the specs that expect launch ids 0 and 1.
 */
const FACTORY = getAddress(process.env.E2E_FACTORY ?? "0x0000000000000000000000000000000000000000");
const CREATOR: Address = "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC"; // anvil #2
const PARTNER: Address = "0x15d34AAf54267DB7D7c367839AAf71A00a2C6A65"; // anvil #4, revenue share
const KEEPER: Address = "0x976EA74026E726554dB657fA54763abd0C3a0aa9"; // anvil #6, pays gas only
const BUYERS: Address[] = ["0x9965507D1a55bcC2695C58ba16FB37d819B0A4dc", "0x14dC79964da2C08b23698B3D3cc7Ca32193d9955", "0x23618e81E3f5cdF7f54C3d65f7FBc0aBf5B21E8f"];
const fresh = (i: number) => getAddress(`0x${(0xa11ce000 + i).toString(16).padStart(40, "0")}`); // no key: they never sign
const bal = (t: Address, a: Address) => rpc.readContract({ address: t, abi: erc20Abi, functionName: "balanceOf", args: [a] });

let id: bigint;
let token: Address;
let poolId: `0x${string}`;
let hook: Address;
const dir = mkdtempSync(join(tmpdir(), "mopsy-keeper-e2e-"));
const statePath = join(dir, "state.json");
const alerts: { level: string; msg: string }[] = [];
const run = (extra: Record<string, unknown> = {}) => {
  // Every pass starts from what the last one saved, as after a restart; the first from the factory's deploy block.
  const state = existsSync(statePath) ? loadState(statePath) : keeperState();
  return runKeeper({
    client: rpc,
    factory: FACTORY,
    account: KEEPER,
    transport: forkTransport(),
    state,
    minPayout: 1n,
    skipContracts: true,
    log: () => {},
    alert: (level: string, msg: string) => void alerts.push({ level, msg }),
    onSent: () => saveState(statePath, state),
    ...extra,
  }).then((r: Awaited<ReturnType<typeof runKeeper>>) => (saveState(statePath, r.state), r));
};
const holders = () => [...BUYERS, ...Array.from({ length: 21 }, (_, i) => fresh(i))];
const owedAll = (list: Address[]) => Promise.all(list.map((h) => rpc.readContract({ address: token, abi: launchTokenAbi, functionName: "claimable", args: [h] })));

test.describe.serial("keeper on the fork", () => {
  test.setTimeout(240_000);

  test("setup: holder rewards 70% + recipient wallet 30%; trades; 20 holders by transfer", async () => {
    const w = createWalletClient({ account: CREATOR, transport: forkTransport() });
    const params = {
      name: "Keeper Check",
      symbol: "KPR",
      totalSupply: 10n ** 27n,
      quote: WHYPE,
      startTick: -184_200,
      buyFeeBps: 300,
      sellFeeBps: 200,
      rewardBps: 7_000,
      feeRecipient: CREATOR,
      shareRecipient: PARTNER,
      shareBps: 3_000,
      shareKind: 0,
      shareSocialId: 0n,
      lockBps: 0,
      lockDuration: 0,
      minTokensOut: 0n,
    } as const;
    const { request, result } = await rpc.simulateContract({ account: CREATOR, address: FACTORY, abi: fairLaunchFactoryAbi, functionName: "launch", args: [params] });
    await rpc.waitForTransactionReceipt({ hash: await w.writeContract({ ...request, chain: null }) });
    [id, token] = result;
    const l = await rpc.readContract({ address: FACTORY, abi: fairLaunchFactoryAbi, functionName: "getLaunch", args: [id] });
    poolId = l.poolId;
    hook = await rpc.readContract({ address: FACTORY, abi: fairLaunchFactoryAbi, functionName: "hook" });
    for (const b of BUYERS) await trade(FACTORY, id, b, "buy", parseEther("3"));
    const each = (await bal(token, BUYERS[0])) / 30n;
    const w0 = createWalletClient({ account: BUYERS[0], transport: forkTransport() });
    for (let i = 0; i < 20; i++) {
      await rpc.waitForTransactionReceipt({ hash: await w0.writeContract({ chain: null, address: token, abi: launchTokenAbi, functionName: "transfer", args: [fresh(i), each] }) });
    }
    // More fees while everyone holds, then let the hour-long streams finish.
    await trade(FACTORY, id, BUYERS[1], "sell", (await bal(token, BUYERS[1])) / 2n);
    await trade(FACTORY, id, BUYERS[2], "buy", parseEther("2"));
    await warp(3_605);
  });

  test("a crash mid-pass recovers on restart: every holder paid exactly once, without signing anything", async () => {
    const list = holders().slice(0, 23); // buyers + the 20 transfer recipients
    const owed = await owedAll(list);
    const before = await Promise.all(list.map((h) => bal(WHYPE, h)));
    expect(owed.filter((o) => o > 0n).length).toBeGreaterThanOrEqual(22);
    let payouts = 0;
    const crashed = await run({
      batch: 8,
      // Crash on this token's first payout batch: earlier specs' launches may also be owed, and the keeper isolates a
      // failure per launch, so a crash on another launch would let this token be paid in full in the same pass.
      onSent: async (tx: { fn: string; hash: `0x${string}` }) => {
        if (tx.fn !== "payout" || getAddress((await rpc.getTransaction({ hash: tx.hash })).to!) !== getAddress(token)) return;
        if (++payouts === 1) throw new Error("simulated crash after the first payout batch");
      },
    });
    expect(crashed.errors.length).toBeGreaterThan(0);
    const mid = await Promise.all(list.map((h) => bal(WHYPE, h)));
    const paidMid = list.filter((_, i) => mid[i] > before[i]).length;
    expect(paidMid).toBeGreaterThan(0);
    expect(paidMid).toBeLessThan(list.length);

    const after = await run({ batch: 8 });
    expect(after.errors).toEqual([]);
    for (let i = 0; i < list.length; i++) {
      expect(await bal(WHYPE, list[i]), `holder ${i}`).toBe(before[i] + owed[i]); // exactly once, straight to the wallet
    }
    expect(await bal(WHYPE, KEEPER)).toBe(0n);
    // The index holds every address that ever received the token and still holds or is owed anything, read
    // independently from the logs (addresses holding and owed nothing may have been pruned).
    const logs = await rpc.getContractEvents({ address: token, abi: launchTokenAbi, eventName: "Transfer", fromBlock: (await rpc.getBlockNumber()) - 20_000n });
    const recipients = [...new Set(logs.map((l) => getAddress(l.args.to!)))];
    const indexed = new Set(loadState(statePath).tokens[token].holders);
    for (const r of recipients) {
      const live = (await bal(token, r)) > 0n || (await rpc.readContract({ address: token, abi: launchTokenAbi, functionName: "claimable", args: [r] })) > 0n;
      if (live) expect(indexed.has(r), r).toBe(true);
    }
  });

  test("no double payouts on a rerun; the index grows incrementally from its cursor", async () => {
    const again = await run();
    expect(again.sent.filter((s: { fn: string }) => s.fn === "payout")).toHaveLength(0);
    const cursor = loadState(statePath).tokens[token].scannedTo;
    const w0 = createWalletClient({ account: BUYERS[0], transport: forkTransport() });
    await rpc.waitForTransactionReceipt({
      hash: await w0.writeContract({ chain: null, address: token, abi: launchTokenAbi, functionName: "transfer", args: [fresh(20), (await bal(token, BUYERS[0])) / 4n] }),
    });
    await trade(FACTORY, id, BUYERS[1], "buy", parseEther("1"));
    await warp(3_605);
    const owedNew = await rpc.readContract({ address: token, abi: launchTokenAbi, functionName: "claimable", args: [fresh(20)] });
    expect(owedNew).toBeGreaterThan(0n);
    await run();
    expect(await bal(WHYPE, fresh(20))).toBe(owedNew);
    const s = loadState(statePath).tokens[token];
    expect(s.scannedTo).toBeGreaterThan(cursor);
    expect(s.holders).toContain(fresh(20));
  });

  test("batches stay under the per-transaction gas cap", async () => {
    await trade(FACTORY, id, BUYERS[2], "sell", (await bal(token, BUYERS[2])) / 2n);
    await warp(3_605);
    const r = await run({ maxTxGas: 250_000n }); // a repeat payout of ~24 holders needs ~600k: forces several batches
    const payouts = r.sent.filter((s: { fn: string }) => s.fn === "payout");
    expect(payouts.length).toBeGreaterThan(1);
    for (const p of payouts) expect(p.gasUsed).toBeLessThan(250_000n);
  });

  test("a low keeper balance or a gas-price spike holds every send back, with an alert", async () => {
    await trade(FACTORY, id, BUYERS[0], "buy", parseEther("1"));
    await warp(3_605);
    const real = await rpc.getBalance({ address: KEEPER });
    await anvil.setBalance({ address: KEEPER, value: 1000n });
    alerts.length = 0;
    const low = await run({ minBalance: parseEther("0.05") });
    expect(low.sent).toHaveLength(0);
    expect(low.plan.held).toMatch(/below/);
    expect(alerts.some((a) => a.level === "critical" && /low/i.test(a.msg))).toBe(true);
    await anvil.setBalance({ address: KEEPER, value: real });

    alerts.length = 0;
    const spike = await run({ maxGasPrice: 1n });
    expect(spike.sent).toHaveLength(0);
    expect(alerts.some((a) => a.level === "warn" && /gas price/.test(a.msg))).toBe(true);
    // Back to normal: the held work goes out.
    expect((await run({ minBalance: parseEther("0.05") })).sent.length).toBeGreaterThan(0);
  });

  test("fees are conserved and routed: 0.4% to the vault and treasury, the share to its recipient", async () => {
    // Every FeeTaken on this pool: the protocol part is exactly fee x 40 / tier.
    const events = await rpc.getContractEvents({ address: hook, abi: fairLaunchHookAbi, eventName: "FeeTaken", args: { id: poolId }, fromBlock: (await rpc.getBlockNumber()) - 20_000n });
    expect(events.length).toBeGreaterThan(5);
    for (const e of events) expect(e.args.protocolFee).toBe((e.args.amount! * 40n) / (e.args.isBuy ? 300n : 200n));
    // The hook holds exactly what it still owes, across every pool.
    const n = await rpc.readContract({ address: FACTORY, abi: fairLaunchFactoryAbi, functionName: "launchCount" });
    let owed = await rpc.readContract({ address: hook, abi: fairLaunchHookAbi, functionName: "pendingProtocol" });
    for (let i = 0n; i < n; i++) {
      const l = await rpc.readContract({ address: FACTORY, abi: fairLaunchFactoryAbi, functionName: "getLaunch", args: [i] });
      owed += await rpc.readContract({ address: hook, abi: fairLaunchHookAbi, functionName: "pendingFees", args: [l.poolId] });
    }
    const pm = "0xE2e105d3F7209A9DA11f83cCf3E7398a753823F1" as const;
    const claims = await rpc.readContract({
      address: pm,
      abi: [{ type: "function", name: "balanceOf", stateMutability: "view", inputs: [{ type: "address" }, { type: "uint256" }], outputs: [{ type: "uint256" }] }] as const,
      functionName: "balanceOf",
      args: [hook, BigInt(WHYPE)],
    });
    expect(claims).toBe(owed);
    // The keeper distributed: the share recipient was paid; the vault forwarded everything to the treasury.
    expect(await bal(WHYPE, PARTNER)).toBeGreaterThan(0n);
    const vault = await rpc.readContract({ address: hook, abi: fairLaunchHookAbi, functionName: "protocolVault" });
    const treasury = await rpc.readContract({ address: vault, abi: protocolFeeVaultAbi, functionName: "treasury" });
    expect(await bal(WHYPE, vault)).toBe(0n);
    const forwarded = await rpc.readContract({ address: vault, abi: protocolFeeVaultAbi, functionName: "totalForwarded", args: [WHYPE] });
    expect(forwarded).toBeGreaterThan(0n);
    expect(await bal(WHYPE, treasury)).toBeGreaterThanOrEqual(forwarded);
  });

  test("holders who leave are pruned, and come back when they receive tokens again", async () => {
    const leaver = fresh(5);
    await anvil.impersonateAccount({ address: leaver });
    await anvil.setBalance({ address: leaver, value: parseEther("1") });
    const wl = createWalletClient({ account: leaver, transport: forkTransport() });
    await rpc.waitForTransactionReceipt({ hash: await wl.writeContract({ chain: null, address: token, abi: launchTokenAbi, functionName: "transfer", args: [BUYERS[0], await bal(token, leaver)] }) });
    await run(); // pays what it was still owed
    await run(); // now nothing held, nothing owed: pruned
    expect(loadState(statePath).tokens[token].holders).not.toContain(leaver);
    const w0 = createWalletClient({ account: BUYERS[0], transport: forkTransport() });
    await rpc.waitForTransactionReceipt({ hash: await w0.writeContract({ chain: null, address: token, abi: launchTokenAbi, functionName: "transfer", args: [leaver, (await bal(token, BUYERS[0])) / 100n] }) });
    await run();
    expect(loadState(statePath).tokens[token].holders).toContain(leaver);
    await anvil.stopImpersonatingAccount({ address: leaver });
  });

  test("a launch with no holder allocation: fees distributed, nothing indexed, no payout transactions", async () => {
    const w = createWalletClient({ account: CREATOR, transport: forkTransport() });
    const params = { name: "NoHolders", symbol: "NOH", totalSupply: 10n ** 27n, quote: WHYPE, startTick: -184_200, buyFeeBps: 200, sellFeeBps: 200, rewardBps: 0, feeRecipient: CREATOR, shareRecipient: PARTNER, shareBps: 5_000, shareKind: 0, shareSocialId: 0n, lockBps: 0, lockDuration: 0, minTokensOut: 0n } as const;
    const { request, result } = await rpc.simulateContract({ account: CREATOR, address: FACTORY, abi: fairLaunchFactoryAbi, functionName: "launch", args: [params] });
    await rpc.waitForTransactionReceipt({ hash: await w.writeContract({ ...request, chain: null }) });
    const [nid, ntoken] = result;
    await trade(FACTORY, nid, BUYERS[1], "buy", parseEther("2"));
    await trade(FACTORY, nid, BUYERS[2], "buy", parseEther("1"));
    await warp(3_605);
    const partner0 = await bal(WHYPE, PARTNER);
    const r = await run();
    expect(r.errors).toEqual([]);
    const mine = r.plan.launches.find((e: { id: bigint }) => e.id === nid)!;
    expect(mine.distribute).toBe(true);
    expect(mine.holders).toBe(0);
    expect(loadState(statePath).tokens[ntoken]).toBeUndefined();
    expect(r.sent.filter((s: { fn: string }) => s.fn === "payout")).toHaveLength(0);
    expect(await bal(WHYPE, PARTNER)).toBeGreaterThan(partner0);
    // Nothing more to do: the next pass sends nothing for it.
    const again = await run();
    expect(again.plan.launches.find((e: { id: bigint }) => e.id === nid)!.distribute).toBe(false);
  });
});
