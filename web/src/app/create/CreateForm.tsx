"use client";

import { useRouter } from "next/navigation";
import { useState, type ReactNode } from "react";
import { isAddress, parseEventLogs, parseUnits, type Address } from "viem";
import { usePublicClient, useWriteContract } from "wagmi";
import { NotDeployed, TxButton } from "@/components/ui";
import { useReady } from "@/components/Wallet";
import { fairLaunchFactoryAbi } from "@/lib/abi";
import { FACTORY } from "@/lib/chain";
import { useQuoteAssets } from "@/lib/hooks";
import { MAX_ALLOCATIONS, MAX_FEE_BPS, fdvAtTick, fmtNum, pct, startTickFor } from "@/lib/soreya";

type Alloc = { beneficiary: string; percent: string; cliffDays: string; vestDays: string };
const DAY = 86_400;

function Row({ n, title, hint, children }: { n: string; title: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <section className="grid gap-4 border-t border-rule-strong py-7 md:grid-cols-12">
      <div className="md:col-span-4">
        <p className="display text-[22px] italic text-ink-3">{n}</p>
        <h2 className="display text-[30px] leading-tight">{title}</h2>
        {hint && <p className="mt-2 max-w-[38ch] text-[13.5px] text-ink-3">{hint}</p>}
      </div>
      <div className="grid gap-5 md:col-span-8">{children}</div>
    </section>
  );
}

function Field({ label, error, children }: { label: string; error?: string; children: ReactNode }) {
  return (
    <label className="block">
      <span className="label">{label}</span>
      <div className="mt-1">{children}</div>
      {error && <span className="mt-1 block text-[12.5px] text-brick">{error}</span>}
    </label>
  );
}

const bps = (v: string) => Math.round(Number(v) * 100);

const LABELS: Record<string, string> = {
  name: "name",
  symbol: "symbol",
  supply: "supply",
  quote: "quote asset",
  fdv: "opening value",
  buyFee: "buy fee",
  sellFee: "sell fee",
  holderShare: "holder share",
  recipient: "fee recipient",
  allocs: "allocations",
};

export default function CreateForm() {
  const router = useRouter();
  const client = usePublicClient();
  const { writeContractAsync } = useWriteContract();
  const { address } = useReady();
  const { assets } = useQuoteAssets();

  const [name, setName] = useState("");
  const [symbol, setSymbol] = useState("");
  const [supply, setSupply] = useState("1000000000");
  const [quote, setQuote] = useState<Address>(assets[0].address);
  const [fdv, setFdv] = useState("");
  const [buyFee, setBuyFee] = useState("1");
  const [sellFee, setSellFee] = useState("1");
  const [holderShare, setHolderShare] = useState("0");
  const [recipient, setRecipient] = useState("");
  const [flexible, setFlexible] = useState(false);
  const [allocs, setAllocs] = useState<Alloc[]>([]);

  const q = assets.find((a) => a.address === quote) ?? assets[0];
  const usable = assets.filter((a) => a.allowed);
  const supplyN = Number(supply);
  const tick = q.decimals !== undefined ? startTickFor(Number(fdv), supplyN, q.decimals) : undefined;
  const openFdv = tick !== undefined && q.decimals !== undefined ? fdvAtTick(tick, supplyN, q.decimals) : undefined;
  const feeTo = (recipient || address || "") as string;
  const allocBps = flexible ? allocs.reduce((s, a) => s + bps(a.percent || "0"), 0) : 0;

  const errors: Record<string, string | undefined> = {
    name: !name.trim() ? "Required." : undefined,
    symbol: !symbol.trim() ? "Required." : symbol.length > 11 ? "Keep it to 11 characters." : undefined,
    supply: !(supplyN >= 1 && supplyN <= 1e15) || !Number.isInteger(supplyN) ? "A whole number from 1 to 1,000,000,000,000,000." : undefined,
    quote: q.allowed === false ? "The factory does not accept this quote asset." : undefined,
    fdv: !fdv ? "Required." : tick === undefined ? "Outside the range a pool can open at." : undefined,
    buyFee: !(bps(buyFee) >= 0 && bps(buyFee) <= MAX_FEE_BPS) ? "Between 0% and 5%." : undefined,
    sellFee: !(bps(sellFee) >= 0 && bps(sellFee) <= MAX_FEE_BPS) ? "Between 0% and 5%." : undefined,
    holderShare: !(bps(holderShare) >= 0 && bps(holderShare) <= 10_000) ? "Between 0% and 100%." : undefined,
    recipient: !isAddress(feeTo) ? "Connect a wallet or enter an address." : undefined,
    allocs: !flexible
      ? undefined
      : allocs.length === 0
        ? "Add an allocation or switch to Pure Fair."
        : allocBps > 5_000
          ? "Allocations can total at most 50% of supply."
          : allocs.some((a) => !isAddress(a.beneficiary))
            ? "Every allocation needs a valid address."
            : allocs.some((a) => !(bps(a.percent) > 0))
              ? "Every allocation needs a share above 0%."
              : allocs.some((a) => !(Number(a.cliffDays || 0) * DAY + Number(a.vestDays || 0) * DAY > 0))
                ? "Every allocation must be locked or vested: set a cliff or a vesting period."
                : undefined,
  };
  const valid = !!FACTORY && Object.values(errors).every((e) => !e);

  const params = () => ({
    name: name.trim(),
    symbol: symbol.trim(),
    totalSupply: parseUnits(String(supplyN), 18),
    quote,
    startTick: tick!,
    buyFeeBps: bps(buyFee),
    sellFeeBps: bps(sellFee),
    rewardBps: bps(holderShare),
    feeRecipient: feeTo as Address,
    allocations: flexible
      ? allocs.map((a) => ({
          beneficiary: a.beneficiary as Address,
          bps: bps(a.percent),
          cliff: Math.round(Number(a.cliffDays || 0) * DAY),
          vesting: Math.round(Number(a.vestDays || 0) * DAY),
        }))
      : [],
  });

  async function send() {
    // Simulate first: contract errors (BadTick, FeeTooHigh, …) surface by name before the wallet opens.
    const call = { address: FACTORY!, abi: fairLaunchFactoryAbi, functionName: "launch", args: [params()] } as const;
    await client!.simulateContract({ ...call, account: address });
    return writeContractAsync(call);
  }

  const set = (i: number, k: keyof Alloc, v: string) => setAllocs((xs) => xs.map((x, j) => (j === i ? { ...x, [k]: v } : x)));

  return (
    <div>
      {!FACTORY && (
        <div className="mb-10">
          <NotDeployed />
          <p className="mt-3 text-[13.5px] text-ink-3">You can draft the terms below; launching unlocks once the factory exists.</p>
        </div>
      )}
      <Row n="i." title="The token" hint="Fixed supply, 18 decimals, minted once. Nothing about it can change later.">
        <div className="grid gap-5 sm:grid-cols-2">
          <Field label="Name" error={name ? errors.name : undefined}>
            <input className="field" value={name} onChange={(e) => setName(e.target.value)} placeholder="Token name" maxLength={40} />
          </Field>
          <Field label="Symbol" error={symbol ? errors.symbol : undefined}>
            <input className="field num uppercase" value={symbol} onChange={(e) => setSymbol(e.target.value.toUpperCase())} placeholder="TICKER" />
          </Field>
        </div>
        <Field label="Total supply" error={errors.supply}>
          <input className="field num" inputMode="numeric" value={supply} onChange={(e) => setSupply(e.target.value.replace(/[^0-9]/g, ""))} />
        </Field>
      </Row>

      <Row n="ii." title="The pool" hint="Trading opens at this valuation, straight on Uniswap v4. The price is rounded to the pool's tick spacing.">
        <Field label="Quote asset" error={errors.quote}>
          <select className="field" value={quote} onChange={(e) => setQuote(e.target.value as Address)}>
            {(usable.length ? usable : assets).map((a) => (
              <option key={a.address} value={a.address}>
                {a.symbol ?? a.address}
              </option>
            ))}
          </select>
        </Field>
        <Field label={`Opening fully diluted value, in ${q.symbol ?? "quote"}`} error={fdv ? errors.fdv : undefined}>
          <input className="field num" inputMode="decimal" value={fdv} onChange={(e) => setFdv(e.target.value.replace(/[^0-9.]/g, ""))} placeholder="Amount" />
        </Field>
        {openFdv !== undefined && (
          <p className="text-[13.5px] text-ink-2">
            Opens at <span className="num">{fmtNum(openFdv / supplyN, 6)}</span> {q.symbol} per token, a fully diluted value of{" "}
            <span className="num">{fmtNum(openFdv, 4)}</span> {q.symbol} (start tick <span className="num">{tick}</span>).
          </p>
        )}
      </Row>

      <Row n="iii." title="Trading fees" hint="Charged in the quote asset on every trade, fixed at launch, never above 5%. On top of the pool's 1% LP fee, which goes to the fee recipient.">
        <div className="grid gap-5 sm:grid-cols-3">
          <Field label="Buy fee, %" error={errors.buyFee}>
            <input className="field num" inputMode="decimal" value={buyFee} onChange={(e) => setBuyFee(e.target.value)} />
          </Field>
          <Field label="Sell fee, %" error={errors.sellFee}>
            <input className="field num" inputMode="decimal" value={sellFee} onChange={(e) => setSellFee(e.target.value)} />
          </Field>
          <Field label="Share to holders, % of fees" error={errors.holderShare}>
            <input className="field num" inputMode="decimal" value={holderShare} onChange={(e) => setHolderShare(e.target.value)} />
          </Field>
        </div>
        <Field label="Fee recipient" error={errors.recipient}>
          <input className="field num" value={recipient} onChange={(e) => setRecipient(e.target.value.trim())} placeholder={address ?? "0x…"} />
        </Field>
      </Row>

      <Row n="iv." title="Supply split" hint="Pure Fair: everything goes to the pool. Flexible: keep up to half, locked or vested in the SOREYA vault.">
        <div className="flex w-fit border border-ink text-[14px]">
          {[false, true].map((f) => (
            <button key={String(f)} onClick={() => setFlexible(f)} aria-pressed={flexible === f} className={`px-4 py-2 ${flexible === f ? "bg-ink text-paper" : ""}`}>
              {f ? "Flexible" : "Pure Fair"}
            </button>
          ))}
        </div>
        {flexible && (
          <div className="grid gap-4">
            {allocs.map((a, i) => (
              <fieldset key={i} className="grid gap-3 border-b border-rule pb-4 sm:grid-cols-[1fr_6rem_6rem_6rem_auto] sm:items-end">
                <legend className="sr-only">Allocation {i + 1}</legend>
                <Field label="Beneficiary">
                  <input className="field num" value={a.beneficiary} onChange={(e) => set(i, "beneficiary", e.target.value.trim())} placeholder="0x…" />
                </Field>
                <Field label="% supply">
                  <input className="field num" inputMode="decimal" value={a.percent} onChange={(e) => set(i, "percent", e.target.value)} />
                </Field>
                <Field label="Cliff, days">
                  <input className="field num" inputMode="numeric" value={a.cliffDays} onChange={(e) => set(i, "cliffDays", e.target.value)} />
                </Field>
                <Field label="Vest, days">
                  <input className="field num" inputMode="numeric" value={a.vestDays} onChange={(e) => set(i, "vestDays", e.target.value)} />
                </Field>
                <button className="link h-10 text-[13px] text-ink-2" onClick={() => setAllocs((xs) => xs.filter((_, j) => j !== i))}>
                  Remove
                </button>
              </fieldset>
            ))}
            {allocs.length < MAX_ALLOCATIONS && (
              <button
                className="w-fit border border-ink px-4 py-2 text-[14px] hover:bg-ink hover:text-paper"
                onClick={() => setAllocs((xs) => [...xs, { beneficiary: address ?? "", percent: "10", cliffDays: "30", vestDays: "180" }])}
              >
                Add allocation
              </button>
            )}
            {errors.allocs && <p className="text-[12.5px] text-brick">{errors.allocs}</p>}
          </div>
        )}
        <p className="num text-[14px]">
          Pool {pct(10_000 - allocBps)} · allocations {pct(allocBps)}
        </p>
      </Row>

      <section className="grid gap-6 border-t-2 border-ink py-8 md:grid-cols-12">
        <div className="md:col-span-4">
          <h2 className="display text-[30px]">On the record</h2>
          <p className="mt-2 text-[13.5px] text-ink-3">Exactly what the factory will store. None of it can be edited after launch.</p>
        </div>
        <div className="md:col-span-8">
          <dl className="grid grid-cols-2 gap-x-8 gap-y-3 text-[14px] sm:grid-cols-3">
            {[
              ["Token", name && symbol ? `${name} (${symbol})` : "—"],
              ["Supply", supplyN ? fmtNum(supplyN, 0) : "—"],
              ["Quote", q.symbol ?? "—"],
              ["Opening value", openFdv ? `${fmtNum(openFdv, 4)} ${q.symbol}` : "—"],
              ["Buy / sell fee", `${pct(bps(buyFee) || 0)} / ${pct(bps(sellFee) || 0)}`],
              ["To holders", `${pct(bps(holderShare) || 0)} of fees`],
              ["Liquidity", `${pct(10_000 - allocBps)}, locked forever`],
              ["Mode", flexible ? `Flexible, ${allocs.length} allocation${allocs.length === 1 ? "" : "s"}` : "Pure Fair"],
            ].map(([k, v]) => (
              <div key={k}>
                <dt className="label">{k}</dt>
                <dd className="num mt-0.5">{v}</dd>
              </div>
            ))}
          </dl>
          <TxButton
            className="mt-8"
            primary
            label="Launch on Elysium"
            disabled={!valid}
            send={send}
            onDone={(receipt) => {
              const [ev] = parseEventLogs({ abi: fairLaunchFactoryAbi, eventName: "Launched", logs: receipt.logs });
              if (ev) router.push(`/token/${ev.args.token}`);
            }}
          />
          {!valid && (
            <p className="text-[12.5px] text-ink-3">
              Still to fill in or fix:{" "}
              {Object.entries(errors)
                .filter(([, e]) => e)
                .map(([k]) => LABELS[k])
                .join(", ")}
              .
            </p>
          )}
        </div>
      </section>
    </div>
  );
}
