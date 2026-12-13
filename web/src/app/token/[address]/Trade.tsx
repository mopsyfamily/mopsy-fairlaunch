"use client";

import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { formatUnits, maxUint160, maxUint256, parseUnits, type Address } from "viem";
import { useAccount, useBalance, useGasPrice, usePublicClient, useReadContracts } from "wagmi";
import { Segmented, TxButton, errorText, isRevert } from "@/components/ui";
import { MOPSY, MOPSY_HYPE_POOL, V4, WHYPE, chain } from "@/lib/chain";
import { routeCostBps, totalCostBps } from "@/lib/economics";
import { erc20Abi, permit2Abi, quoterAbi, universalRouterAbi } from "@/lib/external";
import { strictReads, useChainNow, useMopsyHype, type LaunchRow, useWrite } from "@/lib/hooks";
import {
  buyPath,
  exactInSwap,
  fmt,
  fmtNum,
  gasReserve,
  nativeBuyRoute,
  nativeBuySwap,
  nativeSellRoute,
  exactOutPath,
  nativeSellSwap,
  pct,
  poolKey,
  sellPath,
  SWAP_GAS,
} from "@/lib/mopsy";

const SLIPPAGES = ["50", "100", "200"] as const; // bps

function useDebounced<T>(v: T, ms = 350) {
  const [d, setD] = useState(v);
  useEffect(() => {
    const t = setTimeout(() => setD(v), ms);
    return () => clearTimeout(t);
  }, [v, ms]);
  return d;
}

export default function Trade({ row, hook, onTraded }: { row: LaunchRow; hook: Address; onTraded: () => void }) {
  const { launch: l, symbol, quoteSymbol, quoteDecimals = 18 } = row;
  const { address } = useAccount();
  const client = usePublicClient();
  const writeContractAsync = useWrite(); // estimate + headroom (lib/hooks.ts)
  const [side, setSide] = useState<"buy" | "sell">("buy");
  const [amount, setAmount] = useState("");
  const [slip, setSlip] = useState<string>("100");
  const [custom, setCustom] = useState("");
  // WHYPE pools trade in native HYPE by default: the router wraps on buys and unwraps on sells, in the same
  // transaction. WHYPE stays available for wallets that already hold it.
  const canNative = l.quote === WHYPE;
  const [asset, setAsset] = useState<"HYPE" | "WHYPE">("HYPE");
  // MOPSY pools (V3) trade in MOPSY, or in native HYPE through two pools in one transaction: HYPE → MOPSY in the
  // MOPSY/WHYPE pool, then MOPSY → token here (and back for sells). Each pool charges its own fees.
  const v3 = row.market === "v3";
  const [via, setVia] = useState<"MOPSY" | "HYPE">("MOPSY");
  const routed = v3 && via === "HYPE";
  const mopsyPool = useMopsyHype(v3);
  const native = (canNative && asset === "HYPE") || routed;
  const quoteLabel = native ? "HYPE" : quoteSymbol;

  const key = poolKey(l, hook);
  const path = routed ? (side === "buy" ? buyPath(MOPSY_HYPE_POOL, l.quote, key, l.token) : sellPath(MOPSY_HYPE_POOL, l.quote, key, WHYPE)) : undefined;
  const quoteIs0 = l.quote.toLowerCase() < l.token.toLowerCase();
  const tokenIn = side === "buy" ? l.quote : l.token;
  const decIn = side === "buy" ? quoteDecimals : 18;
  const decOut = side === "buy" ? 18 : quoteDecimals;
  const symIn = side === "buy" ? quoteLabel : symbol;
  const symOut = side === "buy" ? symbol : quoteLabel;
  const zeroForOne = (side === "buy") === quoteIs0;

  let amountIn = 0n;
  try {
    amountIn = amount ? parseUnits(amount, decIn) : 0n;
  } catch {}
  const debounced = useDebounced(amountIn);

  // Slippage in bps: presets or a custom value, clamped to 0.01%–15% (beyond that a trade is a gift to MEV).
  const customBps = Math.round(Number(custom) * 100);
  const slipBps = slip === "custom" ? (customBps >= 1 && customBps <= 1500 ? customBps : undefined) : Number(slip);

  const state = useReadContracts({
    contracts: address
      ? [
          { address: l.quote, abi: erc20Abi, functionName: "balanceOf", args: [address] },
          { address: l.token, abi: erc20Abi, functionName: "balanceOf", args: [address] },
          { address: tokenIn, abi: erc20Abi, functionName: "allowance", args: [address, V4.permit2] },
          { address: V4.permit2, abi: permit2Abi, functionName: "allowance", args: [address, tokenIn, V4.universalRouter] },
        ]
      : [],
    query: { enabled: !!address, select: strictReads },
  });
  const [qBal, tBal, erc20Allow, p2] = state.data?.map((r) => r.result) ?? [];
  const p2a = p2 as readonly [bigint, number, number] | undefined;
  const hype = useBalance({ address, chainId: chain.id, query: { enabled: !!address && (canNative || v3) } });
  const gasPrice = useGasPrice({ chainId: chain.id, query: { enabled: native && side === "buy" } });
  // Spending HYPE: keep enough back to pay for the transaction itself.
  const reserve = native && side === "buy" ? gasReserve(gasPrice.data, SWAP_GAS) : 0n;
  const nativeIn = native && side === "buy";
  // A HYPE sell is exact-out, also through MOPSY: the seller receives exactly the minimum below and sells at most the
  // tokens entered.
  const nativeOut = native && side === "sell";
  const balIn = (nativeIn ? (hype.data ? (hype.data.value > reserve ? hype.data.value - reserve : 0n) : undefined) : side === "buy" ? qBal : tBal) as
    | bigint
    | undefined;

  // The real V4Quoter runs the swap through the hook: the figure already includes the MOPSY fee and the LP fee.
  const quote = useQuery({
    queryKey: ["quote", l.poolId, zeroForOne, debounced.toString(), routed],
    enabled: debounced > 0n && !!client,
    queryFn: async () => {
      if (path) {
        const { result } = await client!.simulateContract({
          address: V4.quoter,
          abi: quoterAbi,
          functionName: "quoteExactInput",
          args: [{ exactCurrency: side === "buy" ? WHYPE : l.token, path, exactAmount: debounced }],
        });
        return result[0];
      }
      const { result } = await client!.simulateContract({
        address: V4.quoter,
        abi: quoterAbi,
        functionName: "quoteExactInputSingle",
        args: [{ poolKey: key, zeroForOne, exactAmount: debounced, hookData: "0x" }],
      });
      return result[0];
    },
    // A revert means the pool can't fill this size: final. A network error is worth retrying.
    retry: (n, e) => n < 2 && !isRevert(e),
    // Re-quote while the form is open, so the minimum shown (and signed) tracks the live pool.
    staleTime: 0,
    refetchInterval: 8_000,
  });
  // Never sign a minimum from a failed refresh: an errored query keeps its old data.
  const out = debounced === amountIn && !quote.isError ? quote.data : undefined;
  const minOut = out !== undefined && slipBps !== undefined ? (out * BigInt(10_000 - slipBps)) / 10_000n : undefined;

  // HYPE sells: the tokens that exactly `minOut` HYPE takes at the live pool (display only; the cap is the amount entered).
  const sold = useQuery({
    queryKey: ["quote-out", l.poolId, zeroForOne, minOut?.toString(), routed],
    enabled: nativeOut && minOut !== undefined && minOut > 0n && !!client,
    queryFn: async () => {
      if (path) {
        const { result } = await client!.simulateContract({
          address: V4.quoter,
          abi: quoterAbi,
          functionName: "quoteExactOutput",
          args: [{ exactCurrency: WHYPE, path: exactOutPath(l.token, path), exactAmount: minOut! }],
        });
        return result[0];
      }
      const { result } = await client!.simulateContract({
        address: V4.quoter,
        abi: quoterAbi,
        functionName: "quoteExactOutputSingle",
        args: [{ poolKey: key, zeroForOne, exactAmount: minOut!, hookData: "0x" }],
      });
      return result[0];
    },
    retry: (n, e) => n < 2 && !isRevert(e),
  });
  // A HYPE sell trades exactly `minOut` for about `sold.data` tokens: price that trade, not the exact-in quote.
  const [pxIn, pxOut] = nativeOut ? [sold.data, minOut] : [amountIn, out];
  const execPrice =
    pxOut !== undefined && pxIn !== undefined && pxIn > 0n && pxOut > 0n
      ? side === "buy"
        ? Number(formatUnits(pxIn, decIn)) / Number(formatUnits(pxOut, decOut))
        : Number(formatUnits(pxOut, decOut)) / Number(formatUnits(pxIn, decIn))
      : undefined;
  // Through MOPSY the reference is the pool price in HYPE: token/MOPSY times MOPSY/HYPE, so the impact covers both pools.
  const refPrice = routed ? (row.price && mopsyPool.data ? row.price * mopsyPool.data.price : undefined) : row.price;
  const impact = execPrice !== undefined && refPrice ? (side === "buy" ? execPrice / refPrice - 1 : 1 - execPrice / refPrice) * 100 : undefined;

  // Chain time, not this computer's clock: the router deadline and Permit2 expiry are checked against blocks.
  const now = useChainNow();
  // A HYPE buy pays with the transaction's value: nothing to approve.
  const needErc20 = !nativeIn && amountIn > 0n && ((erc20Allow as bigint | undefined) ?? 0n) < amountIn;
  const needP2 = !nativeIn && amountIn > 0n && (!p2a || p2a[0] < amountIn || p2a[1] <= now + 60);
  const short = balIn !== undefined && amountIn > balIn;

  const refresh = () => {
    state.refetch();
    hype.refetch();
  };

  let step: { label: string; n: number; send: () => Promise<`0x${string}`> };
  if (needErc20)
    step = {
      n: 1,
      label: `Allow Permit2 to move ${symIn ?? ""}`,
      send: () => writeContractAsync({ chainId: chain.id, address: tokenIn, abi: erc20Abi, functionName: "approve", args: [V4.permit2, maxUint256] }),
    };
  else if (needP2)
    step = {
      n: 2,
      label: "Allow the Uniswap router · 30 days",
      send: () =>
        writeContractAsync({
          chainId: chain.id,
          address: V4.permit2,
          abi: permit2Abi,
          functionName: "approve",
          args: [tokenIn, V4.universalRouter, maxUint160, now + 30 * 86_400],
        }),
    };
  else
    step = {
      n: 3,
      label: side === "buy" ? `Buy ${symbol ?? ""}` : `Sell ${symbol ?? ""}`,
      send: () => {
        const swap = path
          ? side === "buy"
            ? nativeBuyRoute(WHYPE, path, amountIn, minOut!)
            : nativeSellRoute(l.token, path, minOut!, amountIn)
          : !native
          ? exactInSwap(key, zeroForOne, amountIn, minOut!)
          : side === "buy"
            ? nativeBuySwap(key, zeroForOne, WHYPE, amountIn, minOut!)
            : nativeSellSwap(key, zeroForOne, WHYPE, minOut!, amountIn);
        return writeContractAsync({
          chainId: chain.id,
          address: V4.universalRouter,
          abi: universalRouterAbi,
          functionName: "execute",
          args: [swap.commands, swap.inputs, BigInt(now + 20 * 60)],
          value: nativeIn ? amountIn : undefined, // exactly the amount the router wraps and swaps
        });
      },
    };

  const row2 = (k: string, v: React.ReactNode) => (
    <div className="flex items-baseline justify-between gap-4 py-1.5">
      <dt className="text-text-3">{k}</dt>
      <dd className="num text-right">{v}</dd>
    </div>
  );

  const tierBps = side === "buy" ? l.buyFeeBps : l.sellFeeBps;
  const mopsyTierBps = mopsyPool.data ? (side === "buy" ? mopsyPool.data.buyFeeBps : mopsyPool.data.sellFeeBps) : undefined;
  return (
    <section className="glass rounded-[28px] p-6" aria-labelledby="trade-title">
      <div className="flex items-center justify-between gap-4">
        <h2 id="trade-title" className="display text-[32px] leading-none">
          Trade
        </h2>
        <Segmented
          label="Side"
          value={side}
          onChange={(s) => {
            setSide(s);
            setAmount("");
          }}
          options={[
            { value: "buy", label: "Buy" },
            { value: "sell", label: "Sell" },
          ]}
        />
      </div>

      {canNative && (
        <div className="mt-5 flex items-center justify-between gap-3 text-[12.5px] text-text-3">
          <span>{side === "buy" ? "Pay with" : "Receive as"}</span>
          <Segmented
            label={side === "buy" ? "Pay with" : "Receive as"}
            value={asset}
            onChange={(a) => {
              setAsset(a);
              if (side === "buy") setAmount("");
            }}
            options={[
              { value: "HYPE", label: "HYPE" },
              { value: "WHYPE", label: "WHYPE" },
            ]}
          />
        </div>
      )}

      {v3 && (
        <div className="mt-5 text-[12.5px] text-text-3">
          <div className="flex items-center justify-between gap-3">
            <span>{side === "buy" ? "Pay with" : "Receive as"}</span>
            <Segmented
              label={side === "buy" ? "Pay with" : "Receive as"}
              value={via}
              onChange={(a) => {
                setVia(a);
                if (side === "buy") setAmount("");
              }}
              options={[
                { value: "MOPSY", label: "MOPSY" },
                { value: "HYPE", label: "HYPE" },
              ]}
            />
          </div>
          <p className="mt-2">
            {routed ? (
              "HYPE goes through the MOPSY/HYPE pool and this pool in one transaction: both pools' fees apply."
            ) : (
              <>
                Paired with MOPSY.{" "}
                <Link className="link text-text-2 hover:text-text" href={`/token/${MOPSY}`}>
                  Get MOPSY with HYPE
                </Link>
                , or pay with HYPE above.
              </>
            )}
          </p>
        </div>
      )}

      <div className={`${canNative || v3 ? "mt-3" : "mt-6"} rounded-2xl border border-line bg-white/[0.025] p-4 transition-colors focus-within:border-copper`}>
        <label htmlFor="pay" className="flex items-baseline justify-between text-[12.5px] text-text-3">
          <span>{nativeOut ? "You pay, at most" : "You pay"}</span>
          {balIn !== undefined && (
            <button type="button" className="link num text-text-2 hover:text-text" onClick={() => setAmount(formatUnits(balIn, decIn))}>
              Balance {fmt(balIn, decIn)}
            </button>
          )}
        </label>
        <div className="mt-2 flex items-baseline gap-3">
          <input
            id="pay"
            className="num w-full min-w-0 bg-transparent text-[30px] leading-none outline-none placeholder:text-text-3"
            inputMode="decimal"
            placeholder="0.0"
            value={amount}
            onChange={(e) => setAmount(e.target.value.replace(/[^0-9.]/g, ""))}
            aria-describedby="trade-summary"
          />
          <span className="num shrink-0 text-[14px] text-text-2">{symIn}</span>
        </div>
        {balIn !== undefined && balIn > 0n && (
          <div className="mt-3 flex flex-wrap gap-1.5">
            {([25, 50, 75, 100] as const).map((p) => (
              <button
                key={p}
                type="button"
                onClick={() => setAmount(formatUnits((balIn * BigInt(p)) / 100n, decIn))}
                className="num h-7 min-w-6 rounded-full border border-line bg-white/[0.03] px-2.5 text-[11.5px] text-text-2 transition-colors hover:border-line-2 hover:bg-white/[0.06] hover:text-text"
              >
                {p === 100 ? "Max" : `${p}%`}
              </button>
            ))}
          </div>
        )}
      </div>

      <div className="relative z-10 -my-3 flex justify-center">
        <button
          type="button"
          aria-label={`Switch to ${side === "buy" ? "sell" : "buy"}`}
          onClick={() => {
            setSide(side === "buy" ? "sell" : "buy");
            setAmount("");
          }}
          className="flex h-8 w-8 items-center justify-center rounded-full border border-line-2 bg-[#0e0c0b] text-text-2 transition-colors hover:border-copper hover:text-text"
        >
          <svg aria-hidden="true" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M12 5v14M6 13l6 6 6-6" />
          </svg>
        </button>
      </div>

      <div className="rounded-2xl border border-line p-4">
        <p className="text-[12.5px] text-text-3">{nativeOut ? "You receive, exactly" : "You receive, at least"}</p>
        <p className="num mt-2 text-[24px] leading-none" aria-live="polite">
          {quote.isFetching && minOut === undefined ? <span className="text-text-3">quoting…</span> : minOut !== undefined ? fmt(minOut, decOut, 6) : "—"}{" "}
          <span className="text-[14px] text-text-2">{symOut}</span>
        </p>
      </div>

      <div className="mt-5">
        <p className="label">Slippage limit</p>
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <Segmented
            label="Slippage"
            value={slip}
            onChange={setSlip}
            options={[...SLIPPAGES.map((s) => ({ value: s, label: `${Number(s) / 100}%` })), { value: "custom", label: "Custom" }]}
          />
          {slip === "custom" && (
            <input
              className="field num h-10 w-24"
              inputMode="decimal"
              placeholder="%"
              aria-label="Custom slippage, percent"
              aria-invalid={slipBps === undefined && custom !== ""}
              value={custom}
              onChange={(e) => setCustom(e.target.value.replace(/[^0-9.]/g, ""))}
            />
          )}
        </div>
        {slip === "custom" && custom !== "" && slipBps === undefined && <p className="mt-1.5 text-[12.5px] text-down">Between 0.01% and 15%.</p>}
      </div>

      <dl id="trade-summary" className="mt-5 border-t border-line pt-3 text-[13px]">
        {row2("Execution price", execPrice !== undefined ? `${fmtNum(execPrice, 6)} ${quoteLabel}` : "—")}
        {row2(
          "Versus pool price",
          impact !== undefined ? <span className={impact > 3 ? "text-down" : ""}>{impact > 0 ? "+" : ""}{impact.toFixed(2)}%</span> : "—",
        )}
        {nativeOut &&
          row2(
            "Tokens sold",
            sold.data !== undefined ? `≈ ${fmt(sold.data, 18, 4)} ${symbol ?? ""} now, at most ${fmt(amountIn, 18, 4)}` : `at most ${fmt(amountIn, 18, 4)} ${symbol ?? ""}`,
          )}
        {row2(`MOPSY ${side} fee`, `${pct(tierBps)} in ${quoteSymbol}, incl. 0.4% protocol`)}
        {row2("Uniswap pool fee", side === "buy" ? "1%, to the locked position" : "1% of the tokens, to the locked position")}
        {routed && row2(`MOPSY/HYPE pool`, mopsyTierBps !== undefined ? `${pct(mopsyTierBps)} in WHYPE + 1% pool fee` : "…")}
        {row2(
          "Fees in total",
          routed
            ? mopsyTierBps !== undefined
              ? `≈ ${pct(Math.round(routeCostBps(mopsyTierBps, tierBps)))} over both pools, before price impact`
              : "…"
            : `≈ ${pct(totalCostBps(tierBps))} before price impact`,
        )}
        {row2("Route", routed ? `Universal Router 2.2.0 · Uniswap v4 · ${side === "buy" ? `HYPE → MOPSY → ${symbol ?? ""}` : `${symbol ?? ""} → MOPSY → HYPE`}` : native ? `Universal Router 2.2.0 · Uniswap v4 · ${side === "buy" ? "wraps" : "unwraps"} HYPE in the same transaction` : "Universal Router 2.2.0 · Uniswap v4")}
      </dl>
      {quote.error && (
        <p className="mt-2 text-[12.5px] text-down">
          {isRevert(quote.error)
            ? "No quote: the pool cannot fill this amount on this side."
            : `Could not reach Elysium for a quote (${errorText(quote.error)}). Retrying.`}
        </p>
      )}
      {nativeOut && amountIn > 0n && (
        <p className="mt-2 text-[12.5px] text-text-3">
          You get exactly the HYPE shown and sell only the tokens it takes, never more than you entered. To sell an exact amount or your
          whole balance, receive WHYPE.
        </p>
      )}
      {short && (
        <p className="mt-2 text-[12.5px] text-down">
          {nativeIn && hype.data && amountIn <= hype.data.value
            ? `That leaves too little HYPE for gas: keep about ${fmt(reserve, 18, 6)} HYPE.`
            : "That is more than your balance."}
        </p>
      )}
      {state.error && <p className="mt-2 text-[12.5px] text-down">Your balances could not be read from Elysium. Retrying automatically.</p>}

      {amountIn > 0n && !nativeIn && (
        <ol className="mt-5 flex gap-2 text-[11.5px]" aria-label="Transaction steps">
          {["Permit2", "Router", side === "buy" ? "Buy" : "Sell"].map((s, i) => (
            <li
              key={s}
              aria-current={step.n === i + 1 ? "step" : undefined}
              className={`flex-1 rounded-full border px-3 py-1.5 text-center ${
                step.n > i + 1 ? "border-copper/50 text-copper-hi" : step.n === i + 1 ? "border-line-2 text-text" : "border-line text-text-3"
              }`}
            >
              {step.n > i + 1 ? `${s} done` : s}
            </li>
          ))}
        </ol>
      )}

      <TxButton
        className="mt-5"
        primary
        block
        label={step.label}
        send={step.send}
        // Balances and allowances must be known: never offer an approval (or a swap) on a failed read.
        disabled={
          now === 0 ||
          !state.data ||
          // Paying in HYPE needs the balance and the gas price (for the reserve); a HYPE sell needs a non-zero amount out.
          (nativeIn && (!hype.data || gasPrice.data === undefined)) ||
          // Through MOPSY the stacked fees must be on screen before signing.
          (routed && mopsyTierBps === undefined) ||
          (nativeOut && minOut === 0n) ||
          amountIn === 0n ||
          short ||
          slipBps === undefined ||
          (!needErc20 && !needP2 && minOut === undefined)
        }
        onDone={() => {
          refresh();
          if (!needErc20 && !needP2) {
            // This handler belongs to the render where the swap was sent, so `amount` is the traded amount:
            // clear only that, never a newer amount typed while the receipt was pending.
            setAmount((a) => (a === amount ? "" : a));
            onTraded();
          }
        }}
      />

    </section>
  );
}
