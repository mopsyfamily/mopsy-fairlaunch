// MOPSY keeper: pushes holder rewards, creator-side fees and protocol fees, so nobody has to claim or click.
// Every call it makes is permissionless and can only pay the fixed destinations written on chain: each holder its own
// accrued WHYPE (LaunchToken.payout), each launch's fee and share recipients (hook.distribute), and the protocol fee
// vault and treasury Safe (hook.sweepProtocol, vault.forward). The keeper key only pays gas; it never receives funds.
//
// Dry run (default, sends nothing):   node scripts/keeper.mjs
// Send:                               KEEPER_PRIVATE_KEY=0x... node scripts/keeper.mjs --send
// Env: RPC_URL (default public Elysium), FACTORY (required), BATCH (200), MIN_PAYOUT_WEI (default: 10x the gas
// cost of paying one holder at the current gas price), SKIP_CONTRACTS (1: don't push to contract holders, which may
// not be able to use WHYPE; they can still claim), LOG_CHUNK (blocks per getLogs, default 50,000).
import { createPublicClient, createWalletClient, getAddress, http, parseAbi, parseAbiItem } from "viem";
import { privateKeyToAccount } from "viem/accounts";
// The ABIs the app uses, generated from the Foundry build (Node 24 loads the .ts module directly).
import {
  fairLaunchFactoryAbi as factoryAbi,
  fairLaunchHookAbi as hookAbi,
  launchTokenAbi as tokenAbi,
  protocolFeeVaultAbi as vaultAbi,
} from "../src/lib/abi.ts";

export const CHAIN_ID = 99901;
const LAUNCHED = parseAbiItem(
  "event Launched(uint256 indexed id, address indexed token, address indexed creator, address quote, bytes32 poolId, uint256 positionId, uint256 totalSupply, uint256 liquidityTokens, int24 startTick, bool pureFair)",
);
const TRANSFER = parseAbiItem("event Transfer(address indexed from, address indexed to, uint256 value)");
const erc20Abi = parseAbi(["function balanceOf(address) view returns (uint256)"]);

/** Gas a single holder's payout costs at most (first payout: two fresh slots; test_gas_batchOf200). */
export const GAS_PER_HOLDER = 65_000n;

/** getLogs over [from, to] in chunks, halving a chunk whenever the RPC refuses it. */
async function logs(client, args, from, to, chunk) {
  const out = [];
  for (let a = from; a <= to; a += chunk) {
    const b = a + chunk - 1n > to ? to : a + chunk - 1n;
    out.push(...(await split(client, args, a, b)));
  }
  return out;
}
async function split(client, args, a, b, depth = 0) {
  try {
    return await client.getLogs({ ...args, fromBlock: a, toBlock: b });
  } catch (e) {
    if (depth > 12 || b - a < 2n) throw e;
    const m = (a + b) / 2n;
    return [...(await split(client, args, a, m, depth + 1)), ...(await split(client, args, m + 1n, b, depth + 1))];
  }
}

/**
 * One keeper pass. Returns the plan and, when `account` is given, the transactions sent. Never sends without one.
 * opts: { client, factory, account?, transport?, minPayout?, batch?, skipContracts?, logChunk?, log? }
 */
export async function runKeeper(opts) {
  const { client, factory } = opts;
  const log = opts.log ?? console.log;
  const batch = opts.batch ?? 200;
  const chunk = BigInt(opts.logChunk ?? 50_000);
  const chainId = await client.getChainId();
  if (chainId !== CHAIN_ID) throw new Error(`not Elysium (chain ${chainId})`);
  const gasPrice = await client.getGasPrice();
  const minPayout = opts.minPayout ?? gasPrice * GAS_PER_HOLDER * 10n; // a payout is worth at least 10x its gas
  const wallet = opts.account
    ? createWalletClient({ account: opts.account, transport: opts.transport ?? http(client.transport.url) })
    : undefined;
  const sent = [];
  const send = async (req) => {
    if (!wallet) return;
    const { request } = await client.simulateContract({ ...req, account: opts.account });
    const hash = await wallet.writeContract({ ...request, chain: null });
    const r = await client.waitForTransactionReceipt({ hash });
    if (r.status !== "success") throw new Error(`reverted: ${hash}`);
    sent.push({ fn: req.functionName, hash, gasUsed: r.gasUsed });
  };

  const hook = await client.readContract({ address: factory, abi: factoryAbi, functionName: "hook" });
  const n = await client.readContract({ address: factory, abi: factoryAbi, functionName: "launchCount" });
  const head = await client.getBlockNumber();
  const launchedLogs = await logs(client, { address: factory, event: LAUNCHED }, 0n, head, chunk).catch(() => []);
  const launchBlock = new Map(launchedLogs.map((l) => [l.args.id, l.blockNumber]));
  /** @type {{ minPayout: bigint, launches: { id: bigint, token: string, holders: number, payable: number, toPay: bigint, distribute: boolean }[], protocol?: bigint, vault?: bigint }} */
  const plan = { minPayout, launches: [] };

  for (let id = 0n; id < n; id++) {
    const l = await client.readContract({ address: factory, abi: factoryAbi, functionName: "getLaunch", args: [id] });
    const entry = { id, token: l.token, holders: 0, payable: 0, toPay: 0n, distribute: false };
    plan.launches.push(entry);

    // 1. Creator-side fees: pay the fee recipient, share recipient and holders' token balance.
    const pending = await client.readContract({ address: hook, abi: hookAbi, functionName: "pendingFees", args: [l.poolId] });
    if (pending > minPayout) {
      entry.distribute = true;
      await send({ address: hook, abi: hookAbi, functionName: "distribute", args: [l.poolId] });
    }
    if (l.rewardBps === 0) continue;

    // 2. Holder rewards: every address that ever received the token, less excluded ones (and contracts if asked).
    const from = launchBlock.get(id) ?? 0n;
    const transfers = await logs(client, { address: l.token, event: TRANSFER }, from, head, chunk);
    const seen = [...new Set(transfers.map((t) => getAddress(t.args.to)))];
    const owed = [];
    for (const h of seen) {
      const [excluded, amount] = await Promise.all([
        client.readContract({ address: l.token, abi: tokenAbi, functionName: "isExcluded", args: [h] }),
        client.readContract({ address: l.token, abi: tokenAbi, functionName: "claimable", args: [h] }),
      ]);
      if (excluded || amount < minPayout || amount === 0n) continue;
      if (opts.skipContracts && (await client.getCode({ address: h }))?.length > 2) continue;
      owed.push([h, amount]);
    }
    entry.holders = seen.length;
    entry.payable = owed.length;
    entry.toPay = owed.reduce((s, [, a]) => s + a, 0n);
    for (let i = 0; i < owed.length; i += batch) {
      const list = owed.slice(i, i + batch).map(([h]) => h);
      await send({ address: l.token, abi: tokenAbi, functionName: "payout", args: [list, minPayout] });
    }
  }

  // 3. Protocol fees: hook -> vault -> treasury Safe.
  const vault = await client.readContract({ address: hook, abi: hookAbi, functionName: "protocolVault" });
  const owedProtocol = await client.readContract({ address: hook, abi: hookAbi, functionName: "pendingProtocol" });
  plan.protocol = owedProtocol;
  if (owedProtocol > minPayout) await send({ address: hook, abi: hookAbi, functionName: "sweepProtocol" });
  const whype = await client.readContract({ address: vault, abi: vaultAbi, functionName: "whype" });
  const inVault = await client.readContract({ address: whype, abi: erc20Abi, functionName: "balanceOf", args: [vault] });
  plan.vault = inVault;
  if (inVault > 0n) await send({ address: vault, abi: vaultAbi, functionName: "forward" });

  for (const e of plan.launches) {
    log(`launch ${e.id} ${e.token}: ${e.holders} holders seen, ${e.payable} owed >= min (${e.toPay} wei)${e.distribute ? ", distribute" : ""}`);
  }
  log(`protocol: ${owedProtocol} wei pending in the hook, ${inVault} in the vault; min payout ${minPayout} wei`);
  log(wallet ? `sent ${sent.length} transaction(s)` : "dry run: nothing sent (pass --send with KEEPER_PRIVATE_KEY)");
  return { plan, sent };
}

// CLI
async function main() {
  const factory = process.env.FACTORY;
  if (!factory) throw new Error("FACTORY is required");
  const url = process.env.RPC_URL ?? "https://rpc.elysium.kinetiq.xyz";
  const client = createPublicClient({ transport: http(url, { timeout: 60_000 }) });
  const sendFlag = process.argv.includes("--send");
  const key = process.env.KEEPER_PRIVATE_KEY;
  if (sendFlag && !key) throw new Error("--send needs KEEPER_PRIVATE_KEY");
  await runKeeper({
    client,
    factory: getAddress(factory),
    account: sendFlag ? privateKeyToAccount(key) : undefined,
    batch: Number(process.env.BATCH ?? 200),
    minPayout: process.env.MIN_PAYOUT_WEI ? BigInt(process.env.MIN_PAYOUT_WEI) : undefined,
    skipContracts: process.env.SKIP_CONTRACTS !== "0",
    logChunk: process.env.LOG_CHUNK,
  });
}

if (process.argv[1]?.endsWith("keeper.mjs")) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
