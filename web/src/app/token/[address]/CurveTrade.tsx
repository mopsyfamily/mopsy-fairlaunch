"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { formatUnits, parseUnits, type Address } from "viem";
import { useAccount, useBalance, useGasPrice, useReadContract, useReadContracts } from "wagmi";
import { Segmented, TxButton, errorText, isRevert } from "@/components/ui";
import { bondingCurveAbi, bondingCurveV3Abi } from "@/lib/abi";
import { MOPSY, PAIR, WHYPE, chain } from "@/lib/chain";
import { PENDING, salePrice } from "@/lib/bonding";
import { erc20Abi } from "@/lib/external";
import { strictReads, useChainNow, type LaunchRow, useWrite } from "@/lib/hooks";
import { fmt, fmtNum, gasReserve, pct, SWAP_GAS } from "@/lib/mopsy";

const SLIPPAGES = ["50", "100", "200"] as const; // bps
/** A buy that completes the curve also opens and locks the pool: BondingCurve needs 1.5M gas left for it. */
const GRADUATION_GAS = 2_000_000n;

function useDebounced<T>(v: T, ms = 300) {
  const [d, setD] = useState(v);
  useEffect(() => {
    const t = setTimeout(() => setD(v), ms);
    return () => clearTimeout(t);
  }, [v, ms]);
  return d;
}

/**
 * Trading on the bonding curve, before graduation: BondingCurve.buy / sell, in native HYPE (wrapped and unwrapped in
 * the same transaction) or WHYPE. Quotes come from the contract's own quoteBuy / quoteSell, re-read every few seconds,
 * and the signed minimum is the quote less the slippage limit. While graduation is pending, anyone can finish it here.
 * A MOPSY pair (V3) trades in MOPSY only: its curve can't be reached from inside a Uniswap swap, so HYPE buys MOPSY
 * first, on MOPSY's own page.
 */
export default function CurveTrade({ row, bonding, onTraded }: { row: LaunchRow; bonding: Address; onTraded: () => void }) {
  const { launch: l, symbol, sale } = row;
  const { address } = useAccount();
  const write = useWrite();
  const now = useChainNow();
  const [side, setSide] = useState<"buy" | "sell">("buy");
  const [asset, setAsset] = useState<"HYPE" | "WHYPE">("HYPE");
  const [amount, setAmount] = useState("");
  const [slip, setSlip] = useState<string>("100");
  const v3 = row.market === "v3";
  const native = !v3 && asset === "HYPE";
  const buying = side === "buy";
  const quoteToken = v3 ? l.quote : WHYPE;
  const pair = PAIR[row.market];

  let amountIn = 0n;
  try {
    amountIn = amount ? parseUnits(amount, 18) : 0n;
  } catch {}
  const debounced = useDebounced(amountIn);
  const tokenIn = buying ? quoteToken : l.token;

  const quote = useReadContract({
    address: bonding,
    abi: bondingCurveAbi,
    functionName: buying ? "quoteBuy" : "quoteSell",
    args: [l.token, debounced],
    // The curve moves with every trade: re-quote while the form is open, so the minimum signed tracks it.
    query: { enabled: debounced > 0n && sale?.state !== PENDING, refetchInterval: 4_000, retry: (n, e) => n < 2 && !isRevert(e) },
  });
  // Never sign a minimum from a stale or failed quote.
  const fresh = debounced === amountIn && !quote.isError ? quote.data : undefined;
  const out = fresh === undefined ? undefined : typeof fresh === "bigint" ? fresh : (fresh as readonly [bigint, bigint])[0];
  const spent = buying && fresh !== undefined && typeof fresh !== "bigint" ? (fresh as readonly [bigint, bigint])[1] : undefined;
  const graduates = spent !== undefined && spent < amountIn; // capped at graduation: the rest is refunded
  const minOut = out !== undefined ? (out * BigInt(10_000 - Number(slip))) / 10_000n : undefined;

  const bal = useReadContracts({
    contracts: address
      ? [
          { address: quoteToken, abi: erc20Abi, functionName: "balanceOf", args: [address] },
          { address: l.token, abi: erc20Abi, functionName: "balanceOf", args: [address] },
          { address: tokenIn, abi: erc20Abi, functionName: "allowance", args: [address, bonding] },
        ]
      : [],
    query: { enabled: !!address, select: strictReads },
  });
  const [wBal, tBal, allowance] = (bal.data?.map((r) => r.result) ?? []) as (bigint | undefined)[];
  const hype = useBalance({ address, chainId: chain.id, query: { enabled: !!address } });
  const gasPrice = useGasPrice({ chainId: chain.id, query: { enabled: native && buying } });
  const nativeIn = native && buying;
  const reserve = nativeIn ? gasReserve(gasPrice.data, graduates ? GRADUATION_GAS : SWAP_GAS) : 0n;
  const balIn = nativeIn ? (hype.data ? (hype.data.value > reserve ? hype.data.value - reserve : 0n) : undefined) : buying ? wBal : tBal;
  const short = balIn !== undefined && amountIn > balIn;
  const needApprove = !nativeIn && amountIn > 0n && (allowance ?? 0n) < amountIn;

  const execPrice =
    out !== undefined && out > 0n && amountIn > 0n
      ? buying
        ? Number(formatUnits(spent ?? amountIn, 18)) / Number(formatUnits(out, 18))
        : Number(formatUnits(out, 18)) / Number(formatUnits(amountIn, 18))
      : undefined;
  const curvePrice = sale ? salePrice(sale) : undefined;
  const impact = execPrice !== undefined && curvePrice ? (buying ? execPrice / curvePrice - 1 : 1 - execPrice / curvePrice) * 100 : undefined;
  const deadline = BigInt(now + 20 * 60);

  const send = needApprove
    ? // Exactly this trade's amount: the curve pulls exactly amountIn, so no allowance outlives the trade.
      () => write({ chainId: chain.id, address: tokenIn, abi: erc20Abi, functionName: "approve", args: [bonding, amountIn] })
    : v3
      ? buying
        ? () => write({ chainId: chain.id, address: bonding, abi: bondingCurveV3Abi, functionName: "buy", args: [l.token, amountIn, minOut!, deadline] })
        : () => write({ chainId: chain.id, address: bonding, abi: bondingCurveV3Abi, functionName: "sell", args: [l.token, amountIn, minOut!, deadline] })
      : buying
      ? () =>
          write({
            chainId: chain.id,
            address: bonding,
            abi: bondingCurveAbi,
            functionName: "buy",
            args: [l.token, nativeIn ? 0n : amountIn, minOut!, deadline],
            value: nativeIn ? amountIn : undefined,
          })
      : () => write({ chainId: chain.id, address: bonding, abi: bondingCurveAbi, functionName: "sell", args: [l.token, amountIn, minOut!, deadline, native] });

  if (sale?.state === PENDING)
    return (
      <section className="glass rounded-[28px] p-6" aria-labelledby="trade-title">
        <h2 id="trade-title" className="display text-[32px] leading-none">
          Graduating
        </h2>
        <p className="mt-4 text-[14px] text-text-2">
          The curve sold its last token, but opening the pool didn&apos;t finish in that transaction. Every reserve is still held for this
          launch, and the curve can&apos;t trade until it graduates. Anyone can finish it: it moves only this launch&apos;s own reserves into
          its locked pool.
        </p>
        <TxButton
          className="mt-5"
          primary
          block
          label="Finish graduation"
          send={() => write({ chainId: chain.id, address: bonding, abi: bondingCurveAbi, functionName: "graduate", args: [l.token] })}
          onDone={onTraded}
        />
      </section>
    );

  const row2 = (k: string, v: React.ReactNode) => (
    <div className="flex items-baseline justify-between gap-4 py-1.5">
      <dt className="text-text-3">{k}</dt>
      <dd className="num text-right">{v}</dd>
    </div>
  );
  const quoteLabel = v3 ? pair : asset;
  const symIn = buying ? quoteLabel : symbol;
  const symOut = buying ? symbol : quoteLabel;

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
      <p className="mt-3 text-[12.5px] text-text-3">On the bonding curve until it graduates into its Uniswap v4 pool.</p>

      {v3 ? (
        <p className="mt-2 text-[12.5px] text-text-3">
          Paired with MOPSY: you pay and receive MOPSY.{" "}
          <Link className="link text-text-2 hover:text-text" href={`/token/${MOPSY}`}>
            Get MOPSY with HYPE
          </Link>
          , then come back.
        </p>
      ) : (
      <div className="mt-4 flex items-center justify-between gap-3 text-[12.5px] text-text-3">
        <span>{buying ? "Pay with" : "Receive as"}</span>
        <Segmented
          label={buying ? "Pay with" : "Receive as"}
          value={asset}
          onChange={(a) => {
            setAsset(a);
            if (buying) setAmount("");
          }}
          options={[
            { value: "HYPE", label: "HYPE" },
            { value: "WHYPE", label: "WHYPE" },
          ]}
        />
      </div>
      )}

      <div className="mt-3 rounded-2xl border border-line bg-white/[0.025] p-4 transition-colors focus-within:border-copper">
        <label htmlFor="curve-pay" className="flex items-baseline justify-between text-[12.5px] text-text-3">
          <span>You pay</span>
          {balIn !== undefined && (
            <button type="button" className="link num text-text-2 hover:text-text" onClick={() => setAmount(formatUnits(balIn, 18))}>
              Balance {fmt(balIn, 18)}
            </button>
          )}
        </label>
        <div className="mt-2 flex items-baseline gap-3">
          <input
            id="curve-pay"
            className="num w-full min-w-0 bg-transparent text-[30px] leading-none outline-none placeholder:text-text-3"
            inputMode="decimal"
            placeholder="0.0"
            value={amount}
            onChange={(e) => setAmount(e.target.value.replace(/[^0-9.]/g, ""))}
            aria-describedby="curve-summary"
          />
          <span className="num shrink-0 text-[14px] text-text-2">{symIn}</span>
        </div>
        {balIn !== undefined && balIn > 0n && (
          <div className="mt-3 flex flex-wrap gap-1.5">
            {([25, 50, 75, 100] as const).map((p) => (
              <button
                key={p}
                type="button"
                onClick={() => setAmount(formatUnits((balIn * BigInt(p)) / 100n, 18))}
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
        <p className="text-[12.5px] text-text-3">You receive, at least</p>
        <p className="num mt-2 text-[24px] leading-none" aria-live="polite">
          {quote.isFetching && minOut === undefined ? <span className="text-text-3">quoting…</span> : minOut !== undefined ? fmt(minOut, 18, 6) : "—"}{" "}
          <span className="text-[14px] text-text-2">{symOut}</span>
        </p>
      </div>

      <div className="mt-5">
        <p className="label">Slippage limit</p>
        <div className="mt-2">
          <Segmented label="Slippage" value={slip} onChange={setSlip} options={SLIPPAGES.map((s) => ({ value: s, label: `${Number(s) / 100}%` }))} />
        </div>
      </div>

      <dl id="curve-summary" className="mt-5 border-t border-line pt-3 text-[13px]">
        {row2("Execution price", execPrice !== undefined ? `${fmtNum(execPrice, 8)} ${pair}` : "—")}
        {row2("Versus curve price", impact !== undefined ? <span className={impact > 3 ? "text-down" : ""}>{impact > 0 ? "+" : ""}{impact.toFixed(2)}%</span> : "—")}
        {row2(`MOPSY ${side} fee`, `${pct(buying ? l.buyFeeBps : l.sellFeeBps)} in ${pair}, incl. 0.4% protocol`)}
        {row2("Uniswap pool fee", "none on the curve: 1% after graduation")}
        {row2("Route", native ? `MOPSY bonding curve · ${buying ? "wraps" : "unwraps"} HYPE in the same transaction` : "MOPSY bonding curve")}
      </dl>
      {graduates && spent !== undefined && (
        <p className="mt-2 rounded-xl border border-copper/40 p-3 text-[12.5px] text-text-2" role="status">
          This buy completes the curve. It takes the last {fmt(out, 18, 2)} {symbol}, spends {fmt(spent, 18, 6)} {quoteLabel} and refunds the other{" "}
          {fmt(amountIn - spent, 18, 6)}. In the same transaction it opens the Uniswap v4 pool and locks its liquidity forever, so it needs at least
          1.5M more gas.
        </p>
      )}
      {quote.error && (
        <p className="mt-2 text-[12.5px] text-down">
          {isRevert(quote.error) ? "No quote: the curve can't fill this amount on this side." : `Could not reach Elysium for a quote (${errorText(quote.error)}). Retrying.`}
        </p>
      )}
      {short && (
        <p className="mt-2 text-[12.5px] text-down">
          {nativeIn && hype.data && amountIn <= hype.data.value ? `That leaves too little HYPE for gas: keep about ${fmt(reserve, 18, 6)} HYPE.` : "That is more than your balance."}
        </p>
      )}
      {bal.error && <p className="mt-2 text-[12.5px] text-down">Your balances could not be read from Elysium. Retrying automatically.</p>}

      <TxButton
        className="mt-5"
        primary
        block
        label={needApprove ? `Allow the curve to take ${symIn ?? ""}` : buying ? `Buy ${symbol ?? ""}` : `Sell ${symbol ?? ""}`}
        send={send}
        disabled={
          now === 0 || !bal.data || amountIn === 0n || short || (nativeIn && (!hype.data || gasPrice.data === undefined)) || (!needApprove && (minOut === undefined || minOut === 0n))
        }
        onDone={() => {
          bal.refetch();
          hype.refetch();
          if (!needApprove) {
            setAmount((a) => (a === amount ? "" : a));
            onTraded();
          }
        }}
      />
    </section>
  );
}
