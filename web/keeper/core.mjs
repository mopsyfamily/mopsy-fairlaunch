// MOPSY keeper, one pass. Pushes holder rewards, creator-side fees and protocol fees so nobody has to claim or click.
// Every call is permissionless and can only pay destinations fixed on chain:
//   LaunchToken.payout       -> each listed holder its own accrued WHYPE, to the holder
//   FairLaunchHook.distribute -> the token (holders' part), the fee recipient, the share recipient
//   FairLaunchHook.sweepProtocol -> the ProtocolFeeVault;  ProtocolFeeVault.forward -> the treasury Safe
// The keeper key only pays gas from its own HYPE; it never receives or holds protocol or holder funds.
// Recovery needs no bookkeeping of what was paid: the contracts record every payout (claimedRewards), so a pass after a
// crash recomputes what is still owed and pays only that. The saved state is only an index (holders, scan cursors).
import { createWalletClient, encodeAbiParameters, getAddress, http, keccak256, parseAbi, parseAbiItem } from "viem";
// The ABIs the app uses, generated from the Foundry build (Node 24 loads the .ts module directly).
import {
  fairLaunchFactoryAbi as factoryAbi,
  fairLaunchHookAbi as hookAbi,
  launchTokenAbi as tokenAbi,
  protocolFeeVaultAbi as vaultAbi,
} from "../src/lib/abi.ts";

export const CHAIN_ID = 99901;
export const MULTICALL3 = "0xcA11bde05977b3631167028862bE2a173976CA11"; // deployed on Elysium (block 1,343)
/** Gas one holder's payout costs at most (first payout: two fresh slots; test_gas_batchOf200). */
export const GAS_PER_HOLDER = 65_000n;
export const DEFAULT_MAX_TX_GAS = 25_000_000n;
const LAUNCHED = parseAbiItem(
  "event Launched(uint256 indexed id, address indexed token, address indexed creator, address quote, bytes32 poolId, uint256 positionId, uint256 totalSupply, uint256 liquidityTokens, int24 startTick, bool pureFair)",
);
const TRANSFER = parseAbiItem("event Transfer(address indexed from, address indexed to, uint256 value)");
const erc20Abi = parseAbi(["function balanceOf(address) view returns (uint256)"]);
const stateViewAbi = parseAbi(["function getSlot0(bytes32) view returns (uint160, int24, uint24, uint24)"]);

export const WHYPE = "0xbA876237B0F021A6c6D852d6c26E107997cC5E81";
export const MOPSY = "0xaFe6A9a6a55Bc0E8712d77414892422cB16DAC0F";
export const STATE_VIEW = "0x27eD73aE0652fdCf71d6793412A7525f32bE9dfE";
/** The official MOPSY/WHYPE pool (V2 hook): MOPSY is currency0. V3 prices MOPSY in HYPE from it. */
export const MOPSY_POOL_ID = keccak256(
  encodeAbiParameters(
    [{ type: "address" }, { type: "address" }, { type: "uint24" }, { type: "int24" }, { type: "address" }],
    [MOPSY, WHYPE, 10_000, 200, "0x957ce558D0A73CfbbDF928f1f75EFA45b303a0Cc"],
  ),
);

/** A HYPE amount (wei) in MOPSY wei at the pool's spot price: WHYPE per MOPSY = (sqrtP / 2^96)^2. Only sizes the
 *  keeper's minimum payout (what a transaction must be worth), never an amount paid. */
export const hypeToMopsy = (hypeWei, sqrtPriceX96) => (hypeWei << 192n) / (sqrtPriceX96 * sqrtPriceX96);

export async function mopsyMinPayout(client, minPayoutHypeWei) {
  const [sqrt] = await client.readContract({ address: STATE_VIEW, abi: stateViewAbi, functionName: "getSlot0", args: [MOPSY_POOL_ID] });
  if (sqrt === 0n) throw new Error("MOPSY/WHYPE pool has no price");
  return hypeToMopsy(minPayoutHypeWei, sqrt);
}

/**
 * Whether code belongs to a contract rather than a person's wallet. An EIP-7702 delegation designator (0xef0100 ||
 * address) is a wallet: an EOA that signs its own transactions and can use WHYPE like any other.
 */
export const isContract = (code) => !!code && code.length > 2 && !code.toLowerCase().startsWith("0xef0100");

/** A fresh index. JSON-safe once bigints are written as strings (see keeper.mjs). */
export const emptyState = () => ({ version: 1, factoryScannedTo: -1n, launchBlocks: {}, tokens: {} });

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

async function reads(client, contracts) {
  const out = [];
  for (let i = 0; i < contracts.length; i += 400) {
    out.push(...(await client.multicall({ contracts: contracts.slice(i, i + 400), allowFailure: false, multicallAddress: MULTICALL3 })));
  }
  return out;
}

/**
 * One keeper pass. Never sends unless `account` is given and `allowSend` is true.
 * opts: { client, factory, account?, transport?, allowSend?, state?, minPayout?, minPayoutQuote?, batch?, maxTxGas?,
 *         maxGasPrice?, minBalance?, skipContracts?, logChunk?, log?, alert?, onSent? }
 * minPayout is in HYPE wei. Payouts are in the factory's quote: for a WHYPE factory (V2) that is the same unit; any
 * other quote (V3: MOPSY) needs minPayoutQuote, the same threshold in that quote's wei (see mopsyMinPayout).
 * `state` is mutated in place (holder index and scan cursors); persist it between passes.
 */
export async function runKeeper(opts) {
  const { client, factory } = opts;
  const log = opts.log ?? console.log;
  const alert = opts.alert ?? ((level, msg) => log(`[${level}] ${msg}`));
  const state = opts.state ?? emptyState();
  const chunk = BigInt(opts.logChunk ?? 50_000);
  const maxTxGas = opts.maxTxGas ?? DEFAULT_MAX_TX_GAS;
  const chainId = await client.getChainId();
  if (chainId !== CHAIN_ID) throw new Error(`not Elysium (chain ${chainId})`);

  const gasPrice = await client.getGasPrice();
  const minPayout = opts.minPayout ?? gasPrice * GAS_PER_HOLDER * 10n; // a payout is worth at least 10x its gas
  const account = opts.account;
  const keeperAddress = account ? (typeof account === "string" ? account : account.address) : undefined;
  const balance = keeperAddress ? await client.getBalance({ address: keeperAddress }) : undefined;
  let sending = !!account && opts.allowSend !== false;
  /** @type {string | undefined} */
  let held;
  if (sending && opts.maxGasPrice !== undefined && gasPrice > opts.maxGasPrice) {
    held = `gas price ${gasPrice} wei is above the cap ${opts.maxGasPrice}`;
    alert("warn", `Keeper holding: ${held}. Nothing sent this pass.`, { gasPrice: String(gasPrice) });
    sending = false;
  }
  if (sending && opts.minBalance !== undefined && balance < opts.minBalance) {
    held = `keeper balance ${balance} wei is below ${opts.minBalance}`;
    alert("critical", `Keeper wallet low: ${held}. Top it up with HYPE; nothing sent this pass.`, { balance: String(balance) });
    sending = false;
  }

  const wallet = sending ? createWalletClient({ account, transport: opts.transport ?? http(client.transport.url) }) : undefined;
  const sent = [];
  const errors = [];
  const send = async (req, gasLimit) => {
    if (!wallet) return;
    const { request } = await client.simulateContract({ ...req, account });
    const hash = await wallet.writeContract({ ...request, chain: null, ...(gasLimit ? { gas: gasLimit } : {}) });
    const r = await client.waitForTransactionReceipt({ hash });
    if (r.status !== "success") throw new Error(`reverted: ${hash}`);
    const tx = { fn: req.functionName, hash, gasUsed: r.gasUsed };
    sent.push(tx);
    await opts.onSent?.(tx);
  };
  /** Estimate, then send with the app's headroom; shrink the batch while one transaction would exceed maxTxGas. */
  const sendPayouts = async (token, list) => {
    let size = opts.batch ?? 200;
    for (let i = 0; i < list.length; ) {
      const part = list.slice(i, i + size);
      const req = { address: token, abi: tokenAbi, functionName: "payout", args: [part, minQ] };
      const est = await client.estimateContractGas({ ...req, account: keeperAddress ?? factory });
      if (est > maxTxGas && size > 1) {
        size = Math.max(1, Math.floor(size / 2));
        continue;
      }
      await send(req, est + est / 4n + 25_000n);
      i += part.length;
    }
  };

  const hook = await client.readContract({ address: factory, abi: factoryAbi, functionName: "hook" });
  // The hook's quote (its getter is named whype in every version): every fee and payout of this factory is in it.
  const quote = getAddress(await client.readContract({ address: hook, abi: hookAbi, functionName: "whype" }));
  const minQ = quote === getAddress(WHYPE) ? minPayout : opts.minPayoutQuote;
  if (minQ === undefined) throw new Error(`minPayoutQuote is required for a factory quoted in ${quote}`);
  const n = await client.readContract({ address: factory, abi: factoryAbi, functionName: "launchCount" });
  const head = await client.getBlockNumber();
  // Launch blocks: incremental from the last scanned block.
  const from = BigInt(state.factoryScannedTo) + 1n;
  if (from <= head) {
    for (const l of await logs(client, { address: factory, event: LAUNCHED }, from, head, chunk)) {
      state.launchBlocks[String(l.args.id)] = l.blockNumber;
    }
    state.factoryScannedTo = head;
  }

  /** @type {{ minPayout: bigint, minPayoutQuote: bigint, quote: string, gasPrice: bigint, balance: bigint | undefined, held: string | undefined, launches: { id: bigint, token: string, holders: number, pruned: number, payable: number, toPay: bigint, distribute: boolean }[], protocol: bigint, vault: bigint }} */
  const plan = { minPayout, minPayoutQuote: minQ, quote, gasPrice, balance, held, launches: [], protocol: 0n, vault: 0n };
  for (let id = 0n; id < n; id++) {
    const entry = { id, token: "", holders: 0, pruned: 0, payable: 0, toPay: 0n, distribute: false };
    plan.launches.push(entry);
    try {
      const l = await client.readContract({ address: factory, abi: factoryAbi, functionName: "getLaunch", args: [id] });
      entry.token = l.token;
      // 1. Creator-side fees: fee recipient, share recipient, holders' part to the token.
      const pending = await client.readContract({ address: hook, abi: hookAbi, functionName: "pendingFees", args: [l.poolId] });
      // A distribute leaves up to 2 wei behind (1 per paid wallet bucket): compare only what it can pay, or a pool
      // with nothing new would get a no-op transaction every pass.
      if (pending > 2n && pending - 2n >= minQ) {
        entry.distribute = true;
        await send({ address: hook, abi: hookAbi, functionName: "distribute", args: [l.poolId] });
      }
      // No holder allocation: the token has no reward path, so there is nothing to index or pay (no reads, no sends).
      if (l.rewardBps === 0) continue;

      // 2. Holder index: every address that ever received the token, scanned incrementally.
      const t = (state.tokens[l.token] ??= { scannedTo: -1n, holders: [], contracts: [] });
      const start = BigInt(t.scannedTo) + 1n > 0n ? BigInt(t.scannedTo) + 1n : BigInt(state.launchBlocks[String(id)] ?? 0n);
      if (start <= head) {
        const seen = new Set(t.holders);
        const fresh = [];
        for (const ev of await logs(client, { address: l.token, event: TRANSFER }, start, head, chunk)) {
          const to = getAddress(ev.args.to);
          if (!seen.has(to)) {
            seen.add(to);
            fresh.push(to);
          }
        }
        // In parallel chunks: one request per holder, sequentially, took minutes at 10k holders (stress test).
        // With a batching transport (keeper.mjs) each chunk is a single HTTP request.
        for (let i = 0; i < fresh.length; i += 100) {
          const part = fresh.slice(i, i + 100);
          const codes = await Promise.all(part.map((h) => client.getCode({ address: h })));
          part.forEach((h, k) => {
            if (isContract(codes[k])) t.contracts.push(h);
          });
        }
        t.holders.push(...fresh);
        t.scannedTo = head;
      }

      // 3. Who is owed at least minPayout (excluded addresses read 0; contracts skipped if asked).
      const skip = new Set(opts.skipContracts ? t.contracts : []);
      const candidates = t.holders.filter((h) => !skip.has(h));
      const owed = await reads(
        client,
        candidates.map((h) => ({ address: l.token, abi: tokenAbi, functionName: "claimable", args: [h] })),
      );
      const due = candidates.filter((_, i) => owed[i] >= minQ && owed[i] > 0n);
      // Prune addresses owed nothing that hold nothing: they can't earn until they receive tokens again, and that
      // transfer re-indexes them (the scan is incremental from the cursor). Keeps the index from growing with churn.
      const idle = candidates.filter((_, i) => owed[i] === 0n);
      const balances = await reads(client, idle.map((h) => ({ address: l.token, abi: erc20Abi, functionName: "balanceOf", args: [h] })));
      const gone = new Set(idle.filter((_, i) => balances[i] === 0n));
      if (gone.size) {
        t.holders = t.holders.filter((h) => !gone.has(h));
        t.contracts = t.contracts.filter((h) => !gone.has(h));
      }
      entry.pruned = gone.size;
      entry.holders = t.holders.length;
      entry.payable = due.length;
      entry.toPay = owed.reduce((s, a) => (a >= minQ ? s + a : s), 0n);
      if (due.length && wallet) await sendPayouts(l.token, due);
    } catch (e) {
      errors.push({ id, error: String(e?.shortMessage ?? e?.message ?? e) });
      alert("error", `Keeper: launch ${id} failed this pass (${errors.at(-1).error}). It is retried next pass.`, { id: String(id) });
    }
  }

  // 4. Protocol fees: hook -> vault -> treasury Safe.
  try {
    const vault = await client.readContract({ address: hook, abi: hookAbi, functionName: "protocolVault" });
    plan.protocol = await client.readContract({ address: hook, abi: hookAbi, functionName: "pendingProtocol" });
    if (plan.protocol > 1n && plan.protocol - 1n >= minQ) await send({ address: hook, abi: hookAbi, functionName: "sweepProtocol" });
    const vaultWhype = getAddress(await client.readContract({ address: vault, abi: vaultAbi, functionName: "whype" }));
    plan.vault = await client.readContract({ address: quote, abi: erc20Abi, functionName: "balanceOf", args: [vault] });
    // Only when worth a transaction: dust sent to the vault must not cost the keeper a send every pass. The shared
    // vault forwards any token to its one treasury: WHYPE with forward(), another quote (MOPSY) with forwardToken.
    if (plan.vault >= minQ && plan.vault > 0n) {
      await send(
        quote === vaultWhype
          ? { address: vault, abi: vaultAbi, functionName: "forward" }
          : { address: vault, abi: vaultAbi, functionName: "forwardToken", args: [quote] },
      );
    }
  } catch (e) {
    errors.push({ id: "protocol", error: String(e?.shortMessage ?? e?.message ?? e) });
    alert("error", `Keeper: protocol sweep/forward failed (${errors.at(-1).error}).`, {});
  }

  if (keeperAddress && opts.minBalance !== undefined && !held) {
    const after = await client.getBalance({ address: keeperAddress });
    if (after < opts.minBalance) alert("critical", `Keeper wallet low after this pass: ${after} wei. Top it up with HYPE.`, { balance: String(after) });
  }
  for (const e of plan.launches) {
    log(`launch ${e.id} ${e.token}: ${e.holders} holders indexed${e.pruned ? ` (${e.pruned} pruned)` : ""}, ${e.payable} owed >= min (${e.toPay} wei)${e.distribute ? ", distribute" : ""}`);
  }
  log(`protocol: ${plan.protocol} wei pending in the hook, ${plan.vault} in the vault; min payout ${minQ} wei of ${quote}`);
  log(wallet ? `sent ${sent.length} transaction(s), ${errors.length} error(s)` : `dry run${held ? ` (held: ${held})` : ""}: nothing sent`);
  return { plan, sent, errors, state };
}
