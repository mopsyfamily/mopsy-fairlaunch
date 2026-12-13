"use client";

import { useQuery } from "@tanstack/react-query";
import { parseAbiItem, type Log } from "viem";
import { usePublicClient } from "wagmi";
import { FACTORIES, V4 } from "./chain";
import { fairLaunchFactoryAbi } from "./abi";
import type { LaunchRow } from "./hooks";
import { priceFromSqrt } from "./mopsy";
import { blockAt } from "./blockAt";
import { decodeLinks, type TokenLinks } from "./links";

const SWAP = parseAbiItem(
  "event Swap(bytes32 indexed id, address indexed sender, int128 amount0, int128 amount1, uint160 sqrtPriceX96, uint128 liquidity, int24 tick, uint24 fee)",
);
// BondingCurve.Trade: a bonding launch's trades before graduation, with the curve's reserves after each one.
const CURVE_TRADE = parseAbiItem(
  "event Trade(address indexed token, address indexed trader, bool isBuy, uint256 quote, uint256 tokens, uint256 fee, uint256 q, uint256 t)",
);
const LAUNCHED = parseAbiItem(
  "event Launched(uint256 indexed id, address indexed token, address indexed creator, address quote, bytes32 poolId, uint256 positionId, uint256 totalSupply, uint256 liquidityTokens, int24 startTick, bool pureFair)",
);

export type PricePoint = {
  block: bigint;
  /** unix seconds; interpolated between two real block timestamps (Elysium produces ~9 blocks a second) */
  t: number;
  price: number;
  side?: "buy" | "sell";
  /** quote moved by the trade, human units */
  volume?: number;
  kind: "open" | "swap" | "now";
};

// A launch's block never changes: find it once per pool, not on every 30 s refresh.
const launchBlocks = new Map<string, Promise<bigint>>();

/** The block of a launch, found once per pool (cached). */
function launchBlockOf(client: NonNullable<ReturnType<typeof usePublicClient>>, l: LaunchRow["launch"], head: { number: bigint; timestamp: bigint }) {
  let found = launchBlocks.get(l.poolId);
  if (!found) {
    found = blockAt(async (n) => (await client.getBlock({ blockNumber: n })).timestamp, l.launchedAt, head.number, head.timestamp);
    launchBlocks.set(l.poolId, found);
    found.catch(() => launchBlocks.delete(l.poolId)); // a failed search is retried on the next refresh
  }
  return found;
}

/** getLogs, splitting the range in half whenever the RPC's 10,000-log cap is hit. */
export async function logsIn<T extends Log>(get: (from: bigint, to: bigint) => Promise<T[]>, from: bigint, to: bigint, depth = 0): Promise<T[]> {
  try {
    return await get(from, to);
  } catch (e) {
    if (depth > 12 || to - from < 2n) throw e;
    const mid = (from + to) / 2n;
    return [...(await logsIn(get, from, mid, depth + 1)), ...(await logsIn(get, mid + 1n, to, depth + 1))];
  }
}

export function usePriceHistory(row: LaunchRow | undefined) {
  const client = usePublicClient();
  return useQuery({
    queryKey: ["history", row?.launch.poolId, row?.quoteDecimals, !!row?.sale],
    enabled: !!client && !!row && row.quoteDecimals !== undefined && !!FACTORIES[row.market] && (!row.launch.bonding || !!row.sale),
    staleTime: 30_000,
    refetchInterval: 30_000,
    queryFn: async (): Promise<PricePoint[]> => {
      const l = row!.launch;
      const qd = row!.quoteDecimals!;
      const tokenIs0 = l.token.toLowerCase() < l.quote.toLowerCase();
      const head = await client!.getBlock();
      const launchBlock = await launchBlockOf(client!, l, head);
      const launchTs = Number(l.launchedAt);
      const span = Number(head.number - launchBlock) || 1;
      const timeOf = (b: bigint) => launchTs + (Number(b - launchBlock) / span) * (Number(head.timestamp) - launchTs);

      const [opened] = await client!.getLogs({
        address: FACTORIES[row!.market]!,
        event: LAUNCHED,
        args: { id: BigInt(row!.id) },
        // Several Elysium blocks share a timestamp (~9 a second): the launch is within a few blocks after launchBlock.
        fromBlock: launchBlock,
        toBlock: launchBlock + 64n < head.number ? launchBlock + 64n : head.number,
      });
      const swaps = await logsIn(
        (from, to) => client!.getLogs({ address: V4.poolManager, event: SWAP, args: { id: l.poolId }, fromBlock: from, toBlock: to }),
        launchBlock,
        head.number,
      );

      // A bonding launch opens on its curve (startTick 0 means nothing there) and trades there until it graduates.
      const curveTrades = l.bonding
        ? await (async () => {
            const bonding = await client!.readContract({ address: FACTORIES[row!.market]!, abi: fairLaunchFactoryAbi, functionName: "bonding" });
            return logsIn(
              (from, to) => client!.getLogs({ address: bonding, event: CURVE_TRADE, args: { token: l.token }, fromBlock: from, toBlock: to }),
              launchBlock,
              head.number,
            );
          })()
        : [];

      const points: PricePoint[] = [];
      if (opened && !l.bonding) {
        const open = 1.0001 ** opened.args.startTick! * 10 ** (18 - qd);
        points.push({ block: launchBlock, t: launchTs, price: open, kind: "open" });
      }
      if (l.bonding && row!.sale) points.push({ block: launchBlock, t: launchTs, price: Number(row!.sale.curve.q0) / Number(row!.sale.curve.t0), kind: "open" });
      for (const c of curveTrades) {
        points.push({
          block: c.blockNumber!,
          t: timeOf(c.blockNumber!),
          price: Number(c.args.q!) / Number(c.args.t!),
          side: c.args.isBuy ? "buy" : "sell",
          volume: Number(c.args.quote!) / 1e18,
          kind: "swap",
        });
      }
      for (const s of swaps) {
        const quoteDelta = tokenIs0 ? s.args.amount1! : s.args.amount0!;
        points.push({
          block: s.blockNumber!,
          t: timeOf(s.blockNumber!),
          price: priceFromSqrt(s.args.sqrtPriceX96!, tokenIs0, qd),
          // Swap deltas are from the swapper's side: paying quote in (negative) is a buy.
          side: quoteDelta < 0n ? "buy" : "sell",
          volume: Math.abs(Number(quoteDelta)) / 10 ** qd,
          kind: "swap",
        });
      }
      if (row!.price !== undefined) points.push({ block: head.number, t: Number(head.timestamp), price: row!.price, kind: "now" });
      return points;
    },
  });
}

/**
 * The token's links, read from its launch transaction (lib/links.ts). Only a launch the recorded creator sent to the
 * factory itself counts; everything decoded is re-validated. Immutable once found.
 */
export function useTokenLinks(row: LaunchRow | undefined) {
  const client = usePublicClient();
  return useQuery({
    queryKey: ["token-links", row?.launch.poolId],
    enabled: !!client && !!row && !!FACTORIES[row.market],
    staleTime: Infinity,
    meta: { immutable: true },
    queryFn: async (): Promise<{ links?: TokenLinks; tx?: `0x${string}` }> => {
      const l = row!.launch;
      const head = await client!.getBlock();
      const launchBlock = await launchBlockOf(client!, l, head);
      const [opened] = await client!.getLogs({
        address: FACTORIES[row!.market]!,
        event: LAUNCHED,
        args: { id: BigInt(row!.id) },
        fromBlock: launchBlock,
        toBlock: launchBlock + 64n < head.number ? launchBlock + 64n : head.number,
      });
      if (!opened) return {};
      const tx = await client!.getTransaction({ hash: opened.transactionHash });
      const direct = tx.to?.toLowerCase() === FACTORIES[row!.market]!.toLowerCase() && tx.from.toLowerCase() === l.creator.toLowerCase();
      return { links: direct ? decodeLinks(tx.input) : undefined, tx: opened.transactionHash };
    },
  });
}
