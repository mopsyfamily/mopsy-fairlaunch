"use client";

import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { formatUnits, maxUint160, maxUint256, parseUnits, type Address } from "viem";
import { useAccount, useBalance, usePublicClient, useReadContracts, useWriteContract } from "wagmi";
import { TxButton, errorText } from "@/components/ui";
import { V4, WHYPE } from "@/lib/chain";
import { erc20Abi, permit2Abi, quoterAbi, universalRouterAbi, whypeAbi } from "@/lib/external";
import { useNow, type LaunchRow } from "@/lib/hooks";
import { exactInSwap, fmt, pct, poolKey } from "@/lib/soreya";

const SLIPPAGE_BPS = 100n; // 1% below the quoter's figure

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
  const { writeContractAsync } = useWriteContract();
  const [side, setSide] = useState<"buy" | "sell">("buy");
  const [amount, setAmount] = useState("");
  const [wrapAmt, setWrapAmt] = useState("");

  const key = poolKey(l, hook);
  const quoteIs0 = l.quote.toLowerCase() < l.token.toLowerCase();
  const tokenIn = side === "buy" ? l.quote : l.token;
  const decIn = side === "buy" ? quoteDecimals : 18;
  const decOut = side === "buy" ? 18 : quoteDecimals;
  const zeroForOne = (side === "buy") === quoteIs0;

  let amountIn = 0n;
  try {
    amountIn = amount ? parseUnits(amount, decIn) : 0n;
  } catch {}
  const debounced = useDebounced(amountIn);

  const state = useReadContracts({
    contracts: address
      ? [
          { address: l.quote, abi: erc20Abi, functionName: "balanceOf", args: [address] },
          { address: l.token, abi: erc20Abi, functionName: "balanceOf", args: [address] },
          { address: tokenIn, abi: erc20Abi, functionName: "allowance", args: [address, V4.permit2] },
          { address: V4.permit2, abi: permit2Abi, functionName: "allowance", args: [address, tokenIn, V4.universalRouter] },
        ]
      : [],
    query: { enabled: !!address },
  });
  const [qBal, tBal, erc20Allow, p2] = state.data?.map((r) => r.result) ?? [];
  const balIn = (side === "buy" ? qBal : tBal) as bigint | undefined;
  const p2a = p2 as readonly [bigint, number, number] | undefined;
  const native = useBalance({ address, query: { enabled: !!address && l.quote === WHYPE } });

  // The real V4Quoter, which runs the swap through the hook: the figure already includes SOREYA's fee.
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
    retry: false,
  });
  const out = debounced === amountIn ? quote.data : undefined;
  const minOut = out !== undefined ? (out * (10_000n - SLIPPAGE_BPS)) / 10_000n : undefined;

  const now = useNow();
  const needErc20 = amountIn > 0n && (erc20Allow as bigint | undefined ?? 0n) < amountIn;
  const needP2 = amountIn > 0n && (!p2a || p2a[0] < amountIn || p2a[1] <= now + 60);
  const short = balIn !== undefined && amountIn > balIn;

  const refresh = () => {
    state.refetch();
    native.refetch();
  };

  let step: { label: string; send: () => Promise<`0x${string}`> };
  if (needErc20)
    step = {
      label: `Allow Permit2 to move ${side === "buy" ? quoteSymbol : symbol}`,
      send: () => writeContractAsync({ address: tokenIn, abi: erc20Abi, functionName: "approve", args: [V4.permit2, maxUint256] }),
    };
  else if (needP2)
    step = {
      label: "Allow the Uniswap router (30 days)",
      send: () =>
        writeContractAsync({
          address: V4.permit2,
          abi: permit2Abi,
          functionName: "approve",
          args: [tokenIn, V4.universalRouter, maxUint160, Math.floor(Date.now() / 1000) + 30 * 86_400],
        }),
    };
  else
    step = {
      label: side === "buy" ? `Buy ${symbol ?? ""}` : `Sell ${symbol ?? ""}`,
      send: () => {
        const { commands, inputs } = exactInSwap(key, zeroForOne, amountIn, minOut!);
        return writeContractAsync({
          address: V4.universalRouter,
          abi: universalRouterAbi,
          functionName: "execute",
          args: [commands, inputs, BigInt(Math.floor(Date.now() / 1000) + 20 * 60)],
        });
      },
    };

  return (
    <div className="border-t-2 border-ink pt-4">
      <div className="flex items-baseline justify-between">
        <h2 className="display text-[30px]">Trade</h2>
        <div className="flex border border-ink text-[13px]">
          {(["buy", "sell"] as const).map((s) => (
            <button
              key={s}
              onClick={() => {
                setSide(s);
                setAmount("");
              }}
              aria-pressed={side === s}
              className={`px-3 py-1.5 ${side === s ? "bg-ink text-paper" : ""}`}
            >
              {s === "buy" ? "Buy" : "Sell"}
            </button>
          ))}
        </div>
      </div>

      <label className="mt-5 block">
        <span className="label flex justify-between">
          <span>You pay, {side === "buy" ? quoteSymbol : symbol}</span>
          {balIn !== undefined && (
            <button className="link normal-case tracking-normal" onClick={() => setAmount(formatUnits(balIn, decIn))}>
              Balance {fmt(balIn, decIn)}
            </button>
          )}
        </span>
        <input className="field num mt-1 text-[20px]" inputMode="decimal" placeholder="0.0" value={amount} onChange={(e) => setAmount(e.target.value.replace(/[^0-9.]/g, ""))} />
      </label>

      <dl className="mt-4 space-y-1.5 text-[13.5px]">
        <div className="flex justify-between">
          <dt className="text-ink-3">You receive, at least</dt>
          <dd className="num">
            {quote.isFetching ? "quoting…" : minOut !== undefined ? `${fmt(minOut, decOut)} ${side === "buy" ? symbol : quoteSymbol}` : "—"}
          </dd>
        </div>
        <div className="flex justify-between">
          <dt className="text-ink-3">SOREYA {side} fee</dt>
          <dd className="num">{pct(side === "buy" ? l.buyFeeBps : l.sellFeeBps)} + 1% LP fee, already in the quote</dd>
        </div>
        <div className="flex justify-between">
          <dt className="text-ink-3">Slippage limit</dt>
          <dd className="num">1%</dd>
        </div>
      </dl>
      {quote.error && <p className="mt-2 text-[12.5px] text-brick">No quote: {errorText(quote.error)}. The pool may not hold enough on this side.</p>}
      {short && <p className="mt-2 text-[12.5px] text-brick">That is more than your balance.</p>}

      <TxButton
        className="mt-5"
        primary
        label={step.label}
        send={step.send}
        disabled={amountIn === 0n || short || (!needErc20 && !needP2 && minOut === undefined)}
        onDone={() => {
          refresh();
          if (!needErc20 && !needP2) {
            setAmount("");
            onTraded();
          }
        }}
      />
      <p className="text-[12px] text-ink-3">
        Routed through Uniswap&apos;s Universal Router on Elysium. Approvals go to Permit2, the standard Uniswap allowance
        contract.
      </p>

      {l.quote === WHYPE && address && (
        <div className="mt-6 border-t border-rule pt-4">
          <p className="label">Need WHYPE? Wrap HYPE 1:1</p>
          <div className="mt-2 flex items-start gap-3">
            <input className="field num" inputMode="decimal" placeholder="HYPE" value={wrapAmt} onChange={(e) => setWrapAmt(e.target.value.replace(/[^0-9.]/g, ""))} />
            <TxButton
              label="Wrap"
              disabled={!wrapAmt || Number(wrapAmt) <= 0}
              send={() => writeContractAsync({ address: WHYPE, abi: whypeAbi, functionName: "deposit", value: parseUnits(wrapAmt || "0", 18) })}
              onDone={() => {
                setWrapAmt("");
                refresh();
              }}
            />
          </div>
          <p className="text-[12px] text-ink-3">HYPE balance {fmt(native.data?.value)}</p>
        </div>
      )}
    </div>
  );
}
