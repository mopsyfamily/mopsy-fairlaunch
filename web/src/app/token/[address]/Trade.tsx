"use client";

import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { formatUnits, maxUint160, maxUint256, parseUnits, type Address } from "viem";
import { useAccount, useBalance, usePublicClient, useReadContracts } from "wagmi";
import { Segmented, TxButton, errorText, isRevert } from "@/components/ui";
import { V4, WHYPE, chain } from "@/lib/chain";
import { totalCostBps } from "@/lib/economics";
import { erc20Abi, permit2Abi, quoterAbi, universalRouterAbi, whypeAbi } from "@/lib/external";
import { strictReads, useChainNow, type LaunchRow, useWrite } from "@/lib/hooks";
import { exactInSwap, fmt, fmtNum, pct, poolKey } from "@/lib/mopsy";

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
  const [wrapAmt, setWrapAmt] = useState("");

  const key = poolKey(l, hook);
  const quoteIs0 = l.quote.toLowerCase() < l.token.toLowerCase();
  const tokenIn = side === "buy" ? l.quote : l.token;
  const decIn = side === "buy" ? quoteDecimals : 18;
  const decOut = side === "buy" ? 18 : quoteDecimals;
  const symIn = side === "buy" ? quoteSymbol : symbol;
  const symOut = side === "buy" ? symbol : quoteSymbol;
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
  const balIn = (side === "buy" ? qBal : tBal) as bigint | undefined;
  const p2a = p2 as readonly [bigint, number, number] | undefined;
  const native = useBalance({ address, query: { enabled: !!address && l.quote === WHYPE } });

  // The real V4Quoter runs the swap through the hook: the figure already includes the MOPSY fee and the LP fee.
  const quote = useQuery({
    queryKey: ["quote", l.poolId, zeroForOne, debounced.toString()],
    enabled: debounced > 0n && !!client,
    queryFn: async () => {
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
  const execPrice =
    out !== undefined && amountIn > 0n
      ? side === "buy"
        ? Number(formatUnits(amountIn, decIn)) / Number(formatUnits(out, decOut))
        : Number(formatUnits(out, decOut)) / Number(formatUnits(amountIn, decIn))
      : undefined;
  const impact = execPrice !== undefined && row.price ? (side === "buy" ? execPrice / row.price - 1 : 1 - execPrice / row.price) * 100 : undefined;

  // Chain time, not this computer's clock: the router deadline and Permit2 expiry are checked against blocks.
  const now = useChainNow();
  const needErc20 = amountIn > 0n && ((erc20Allow as bigint | undefined) ?? 0n) < amountIn;
  const needP2 = amountIn > 0n && (!p2a || p2a[0] < amountIn || p2a[1] <= now + 60);
  const short = balIn !== undefined && amountIn > balIn;

  const refresh = () => {
    state.refetch();
    native.refetch();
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
        const { commands, inputs } = exactInSwap(key, zeroForOne, amountIn, minOut!);
        return writeContractAsync({
          chainId: chain.id,
          address: V4.universalRouter,
          abi: universalRouterAbi,
          functionName: "execute",
          args: [commands, inputs, BigInt(now + 20 * 60)],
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

      <div className="mt-6 rounded-2xl border border-line bg-white/[0.025] p-4 transition-colors focus-within:border-copper">
        <label htmlFor="pay" className="flex items-baseline justify-between text-[12.5px] text-text-3">
          <span>You pay</span>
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
      </div>

      <div className="mt-2 rounded-2xl border border-line p-4">
        <p className="text-[12.5px] text-text-3">You receive, at least</p>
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
        {row2("Execution price", execPrice !== undefined ? `${fmtNum(execPrice, 6)} ${quoteSymbol}` : "—")}
        {row2(
          "Versus pool price",
          impact !== undefined ? <span className={impact > 3 ? "text-down" : ""}>{impact > 0 ? "+" : ""}{impact.toFixed(2)}%</span> : "—",
        )}
        {row2(`MOPSY ${side} fee`, `${pct(tierBps)} in ${quoteSymbol}, incl. 0.4% protocol`)}
        {row2("Uniswap pool fee", side === "buy" ? "1%, to the locked position" : "1% of the tokens, to the locked position")}
        {row2("Fees in total", `≈ ${pct(totalCostBps(tierBps))} before price impact`)}
        {row2("Route", "Universal Router 2.2.0 · Uniswap v4")}
      </dl>
      {quote.error && (
        <p className="mt-2 text-[12.5px] text-down">
          {isRevert(quote.error)
            ? "No quote: the pool cannot fill this amount on this side."
            : `Could not reach Elysium for a quote (${errorText(quote.error)}). Retrying.`}
        </p>
      )}
      {short && <p className="mt-2 text-[12.5px] text-down">That is more than your balance.</p>}
      {state.error && <p className="mt-2 text-[12.5px] text-down">Your balances could not be read from Elysium. Retrying automatically.</p>}

      {amountIn > 0n && (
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
        disabled={now === 0 || !state.data || amountIn === 0n || short || slipBps === undefined || (!needErc20 && !needP2 && minOut === undefined)}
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

      {l.quote === WHYPE && address && (
        <div className="mt-2 border-t border-line pt-5">
          <p className="label">Need WHYPE? Wrap HYPE 1:1</p>
          <div className="mt-3 flex items-start gap-2">
            <input
              className="field num"
              inputMode="decimal"
              placeholder="HYPE"
              aria-label="HYPE to wrap"
              value={wrapAmt}
              onChange={(e) => setWrapAmt(e.target.value.replace(/[^0-9.]/g, ""))}
            />
            <TxButton
              label="Wrap"
              disabled={!wrapAmt || Number(wrapAmt) <= 0}
              send={() => writeContractAsync({ chainId: chain.id, address: WHYPE, abi: whypeAbi, functionName: "deposit", value: parseUnits(wrapAmt || "0", 18) })}
              onDone={() => {
                setWrapAmt("");
                refresh();
              }}
            />
          </div>
          <p className="num text-[12px] text-text-3">HYPE balance {fmt(native.data?.value)}</p>
        </div>
      )}
    </section>
  );
}
