"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import gsap from "gsap";
import { useGSAP } from "@gsap/react";
import { isAddress, parseEventLogs, zeroAddress, type Address } from "viem";
import { usePublicClient } from "wagmi";
import { Field, NotDeployed, PageHead, Segmented, TxButton } from "@/components/ui";
import { LinksFields, linkEntries } from "@/components/TokenLinks";
import { SupplyField } from "@/components/SupplyField";
import { DEFAULT_SUPPLY_MODE, groupDigits, parseSupply, restoreSupply, supplyInput, type SupplyMode } from "@/lib/supply";
import {
  MAX_DESCRIPTION,
  MAX_JSON_BYTES,
  checkLinks,
  emptyLinksForm,
  encodeLinks,
  hasLinks,
  metaBytes,
  normalizeDescription,
  normalizeImage,
  type LinksForm,
  type TokenImage,
  type TokenLinks,
} from "@/lib/links";
import { ImageField } from "@/components/ImageField";
import { useHypeUsd } from "@/lib/price";
import { useReady } from "@/components/Wallet";
import { fairLaunchFactoryAbi } from "@/lib/abi";
import { FACTORY, HYPE_MARKET, chain } from "@/lib/chain";
import { useQuoteAssets, useWrite } from "@/lib/hooks";
import { MAX_ALLOCATIONS, fdvAtTick, fmtNum, pct, startTickFor } from "@/lib/mopsy";
import { RewardRules } from "@/components/RewardRules";
import { MarketField } from "@/components/MarketField";
import { FeeBreakdown, GraduationPanel, PoolEconomics, SupplyBreakdown } from "@/components/LaunchEconomics";
import { FEE_TIERS, VALUATION_PRESETS, isFeeTier, priceAtTick, splitSupply, vestingText, type PresetKey } from "@/lib/economics";

type Alloc = { beneficiary: string; percent: string; cliffDays: string; vestDays: string };
const DAY = 86_400;
const TIER_OPTIONS = FEE_TIERS.map((b) => ({ value: String(b / 100), label: `${b / 100}%` }));
type Valuation = PresetKey | "custom";
const VALUATION_OPTIONS: { value: Valuation; label: string }[] = [
  ...VALUATION_PRESETS.map((p) => ({ value: p.key as Valuation, label: p.label })),
  { value: "custom", label: "Custom" },
];
const kUsd = (n: number) => `$${n >= 1000 ? `${n / 1000}K` : n}`;
// Unfinished launch terms survive a reload of this tab (sessionStorage), and are cleared once the launch confirms.
const DRAFT = "mopsy:create-draft:v1";
const bps = (v: string) => Math.round(Number(v) * 100);

const STEPS = [
  { key: "token", title: "The token", hint: "Fixed supply, 18 decimals, minted once. Nothing about it can change later." },
  { key: "pool", title: "The pool", hint: "Trading opens at this valuation on Uniswap v4. The price is rounded to the pool's tick spacing." },
  { key: "fees", title: "Trading fees", hint: "Charged in HYPE (as WHYPE) on every trade: pick 1%, 2%, 3% or 5% per side, fixed at launch." },
  { key: "split", title: "Supply split", hint: "Pure Fair puts everything in the pool. Flexible keeps up to half, locked or vested." },
  { key: "review", title: "On the record", hint: "Exactly what the factory will store. None of it can be edited after launch." },
] as const;

export default function CreateWizard() {
  const router = useRouter();
  const client = usePublicClient();
  const writeContractAsync = useWrite(); // estimate + headroom (lib/hooks.ts)
  const { address } = useReady();
  const { assets } = useQuoteAssets();
  const panel = useRef<HTMLDivElement>(null);

  const [step, setStep] = useState(0);
  const [tried, setTried] = useState<Record<number, boolean>>({});
  const [name, setName] = useState("");
  const [symbol, setSymbol] = useState("");
  const [supplyMode, setSupplyMode] = useState<SupplyMode>(DEFAULT_SUPPLY_MODE);
  const [customSupply, setCustomSupply] = useState(""); // kept while presets are selected
  const [fdv, setFdv] = useState("");
  const [buyFee, setBuyFee] = useState("1");
  const [sellFee, setSellFee] = useState("1");
  const [holderShare, setHolderShare] = useState("0");
  const [recipient, setRecipient] = useState("");
  const [flexible, setFlexible] = useState(false);
  const [allocs, setAllocs] = useState<Alloc[]>([]);
  const [links, setLinks] = useState<LinksForm>(emptyLinksForm);
  const [description, setDescription] = useState("");
  const [image, setImage] = useState<TokenImage | undefined>();
  const [valuation, setValuation] = useState<Valuation>("custom");
  const [shareTo, setShareTo] = useState("");
  const [sharePct, setSharePct] = useState("0");
  const hype = useHypeUsd();
  const hypeUsd = hype.data?.ok ? hype.data.usd : undefined;
  const preset = VALUATION_PRESETS.find((p) => p.key === valuation);
  const [restored, setRestored] = useState(false);

  // Restore the draft after hydration (the server render has no sessionStorage), then keep it up to date.
  function restoreDraft() {
    try {
      const d = JSON.parse(sessionStorage.getItem(DRAFT) ?? "null");
      if (d && typeof d === "object") {
        const str = (v: unknown, fallback: string) => (typeof v === "string" ? v : fallback);
        setName(str(d.name, ""));
        setSymbol(str(d.symbol, ""));
        const sup = restoreSupply(d);
        setSupplyMode(sup.mode);
        setCustomSupply(sup.custom);
        // d.quote from older drafts is ignored: V1 launches always pair with HYPE.
        setFdv(str(d.fdv, ""));
        // Fees are one of the tiers now; a draft from before (any 0-5%) starts again at 1%.
        const tier = (v: unknown) => (typeof v === "string" && isFeeTier(bps(v)) ? v : "1");
        setBuyFee(tier(d.buyFee));
        setSellFee(tier(d.sellFee));
        setHolderShare(str(d.holderShare, "0"));
        setRecipient(str(d.recipient, ""));
        setDescription(str(d.description, ""));
        setImage(normalizeImage(d.image));
        setValuation(VALUATION_OPTIONS.some((o) => o.value === d.valuation) ? d.valuation : "custom");
        setShareTo(str(d.shareTo, ""));
        setSharePct(str(d.sharePct, "0"));
        setFlexible(d.flexible === true);
        if (Array.isArray(d.allocs)) setAllocs(d.allocs.filter((a: unknown) => a && typeof a === "object").slice(0, MAX_ALLOCATIONS) as Alloc[]);
        const l = d.links;
        if (l && typeof l === "object") {
          setLinks({
            website: str(l.website, ""),
            x: str(l.x, ""),
            telegram: str(l.telegram, ""),
            extra: Array.isArray(l.extra) ? l.extra.slice(0, 5).map((e: { label?: unknown; url?: unknown }) => ({ label: str(e?.label, ""), url: str(e?.url, "") })) : [],
          });
        }
      }
    } catch {
      sessionStorage.removeItem(DRAFT); // unreadable draft: start fresh
    }
    setRestored(true);
  }
  useEffect(() => {
    const frame = requestAnimationFrame(restoreDraft);
    return () => cancelAnimationFrame(frame);
  }, []);
  useEffect(() => {
    if (!restored) return; // never overwrite a saved draft with the initial empty form
    const draft = { name, symbol, supplyMode, customSupply, fdv, buyFee, sellFee, holderShare, recipient, flexible, allocs, links, description, image, valuation, shareTo, sharePct };
    sessionStorage.setItem(DRAFT, JSON.stringify(draft));
  }, [restored, name, symbol, supplyMode, customSupply, fdv, buyFee, sellFee, holderShare, recipient, flexible, allocs, links, description, image, valuation, shareTo, sharePct]);

  // V1: always HYPE (WHYPE in the pool). The factory's allow-list is still checked here, and enforced on chain.
  const quote = HYPE_MARKET.quote;
  const quoteAllowed = assets.find((a) => a.address === quote)?.allowed;
  const supplyCheck = parseSupply(supplyInput(supplyMode, customSupply));
  // Exact as a number (at most 10^15 tokens); used only for price estimates. The launch itself sends supplyCheck.wei.
  const supplyN = supplyCheck.ok ? Number(supplyCheck.tokens) : 0;
  // A USD preset converts at the confirmed HYPE/USD price; Custom takes HYPE directly. Either way the wallet signs a
  // start tick, shown in HYPE before sending: the price never reaches the contracts.
  const fdvHype = preset ? (hypeUsd ? preset.openUsd / hypeUsd : Number.NaN) : Number(fdv);
  const tick = startTickFor(fdvHype, supplyN, HYPE_MARKET.decimals);
  const openFdv = tick !== undefined ? fdvAtTick(tick, supplyN, HYPE_MARKET.decimals) : undefined;
  const feeTo = (recipient || address || "") as string;
  const allocBps = flexible ? allocs.reduce((s, a) => s + bps(a.percent || "0"), 0) : 0;
  const linkCheck = checkLinks(links);
  const desc = normalizeDescription(description);
  const shareBpsN = bps(sharePct || "0");
  const meta: TokenLinks = {
    ...linkCheck.links,
    ...(desc.description ? { description: desc.description } : {}),
    ...(image ? { image } : {}),
    ...(preset && hypeUsd ? { graduation: { openUsd: preset.openUsd, targetUsd: preset.targetUsd, hypeUsd } } : {}),
  };
  // Live economics, computed as the factory will: exact token amounts for the current supply and split.
  // Display uses each share clamped to a finite, non-negative bps (validation below still sees the raw input), so a
  // half-typed or invalid share never shows NaN or amounts that disagree with their percentages.
  const allocList = flexible ? allocs.map((a) => Math.max(0, bps(a.percent || "0") || 0)) : [];
  const shownBps = Math.min(allocList.reduce((s, b) => s + b, 0), 10_000);
  const split = supplyCheck.ok && shownBps <= 5_000 ? splitSupply(supplyCheck.wei, allocList) : undefined;
  const poolBps = 10_000 - shownBps;

  const errors: Record<string, string | undefined> = {
    name: !name.trim() ? "Required." : undefined,
    symbol: !symbol.trim() ? "Required." : symbol.length > 11 ? "Keep it to 11 characters." : undefined,
    supply: supplyCheck.ok ? undefined : supplyCheck.error,
    quote: quoteAllowed === false ? "HYPE isn't enabled on the factory yet, so launches can't open." : undefined,
    fdv: preset
      ? !hypeUsd
        ? "HYPE's USD price isn't confirmed right now. Pick Custom and enter the opening value in HYPE."
        : tick === undefined
          ? "Outside the range a pool can open at."
          : undefined
      : !fdv
        ? "Required."
        : tick === undefined
          ? "Outside the range a pool can open at."
          : undefined,
    description: desc.error,
    share: !(shareBpsN >= 0 && shareBpsN <= 10_000)
      ? "Between 0% and 100%."
      : shareBpsN > 0 && (!isAddress(shareTo) || /^0x0{40}$/i.test(shareTo))
        ? "Enter the wallet that receives the share."
        : bps(holderShare) + shareBpsN > 10_000
          ? "Holders and the share recipient can take at most 100% together."
          : undefined,
    buyFee: !isFeeTier(bps(buyFee)) ? "Pick 1%, 2%, 3% or 5%." : undefined,
    sellFee: !isFeeTier(bps(sellFee)) ? "Pick 1%, 2%, 3% or 5%." : undefined,
    holderShare: !(bps(holderShare) >= 0 && bps(holderShare) <= 10_000) ? "Between 0% and 100%." : undefined,
    links: !linkCheck.ok
      ? "Fix the highlighted links, or clear them."
      : metaBytes(meta) > MAX_JSON_BYTES
        ? "The description and links are too long to publish together. Shorten them."
        : undefined,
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
              : allocs.some((a) => [a.cliffDays, a.vestDays].some((d) => !(Number(d || 0) >= 0)))
                ? "Cliff and vesting must be zero or more days."
                : // Same rounding as params(): a cliff that rounds to 0 s is no lock at all.
                  allocs.some((a) => !(Math.round(Number(a.cliffDays || 0) * DAY) + Math.round(Number(a.vestDays || 0) * DAY) > 0))
                  ? "Every allocation must be locked or vested: set a cliff or a vesting period."
                  : undefined,
  };
  const stepKeys: string[][] = [["name", "symbol", "description", "supply", "links"], ["quote", "fdv"], ["buyFee", "sellFee", "holderShare", "share", "recipient"], ["allocs"], []];
  const stepOk = (i: number) => stepKeys[i].every((k) => !errors[k]);
  const allOk = stepKeys.every((_, i) => stepOk(i));
  const show = (k: string) => (tried[step] ? errors[k] : undefined);

  // Step change: the panel content slides and resolves from a slight blur, in the direction of travel.
  const dir = useRef(1);
  useGSAP(
    () => {
      if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
      gsap.from("[data-step-body]", { x: 40 * dir.current, opacity: 0, filter: "blur(6px)", duration: 0.6, ease: "expo.out" });
    },
    { scope: panel, dependencies: [step] },
  );

  const go = (to: number) => {
    if (to > step && !stepOk(step)) {
      setTried((t) => ({ ...t, [step]: true }));
      return;
    }
    dir.current = to > step ? 1 : -1;
    setStep(to);
    panel.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  };

  const params = () => ({
    name: name.trim(),
    symbol: symbol.trim(),
    totalSupply: supplyCheck.ok ? supplyCheck.wei : 0n,
    quote,
    startTick: tick!,
    buyFeeBps: bps(buyFee),
    sellFeeBps: bps(sellFee),
    rewardBps: bps(holderShare),
    feeRecipient: feeTo as Address,
    shareRecipient: shareBpsN > 0 ? (shareTo as Address) : zeroAddress,
    shareBps: shareBpsN > 0 ? shareBpsN : 0,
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
    // Links ride in the same transaction, appended after the ABI-encoded arguments (lib/links.ts).
    const dataSuffix = encodeLinks(meta);
    const call = { address: FACTORY!, abi: fairLaunchFactoryAbi, functionName: "launch", args: [params()], dataSuffix } as const;
    await client!.simulateContract({ ...call, account: address });
    return writeContractAsync({ ...call, chainId: chain.id });
  }

  const set = (i: number, k: keyof Alloc, v: string) => setAllocs((xs) => xs.map((x, j) => (j === i ? { ...x, [k]: v } : x)));

  const record: [string, string][] = [
    ["Token", name && symbol ? `${name} (${symbol})` : "—"],
    ["Supply", supplyCheck.ok ? groupDigits(supplyCheck.digits) : "—"],
    ["Paired with", `${HYPE_MARKET.symbol} (as WHYPE)`],
    ["Opening value", openFdv ? `${fmtNum(openFdv, 4)} ${HYPE_MARKET.symbol}` : "—"],
    ["Valuation", preset ? `${preset.label}: ${kUsd(preset.openUsd)} → ${kUsd(preset.targetUsd)} FDV` : "Custom, in HYPE"],
    ["Trading fee", `${pct(bps(buyFee) || 0)} buy / ${pct(bps(sellFee) || 0)} sell`],
    ["To MOPSY", "0.4% of each trade, inside the fee"],
    ["To holders", `${pct(bps(holderShare) || 0)} of your share`],
    ["Revenue share", shareBpsN > 0 && isAddress(shareTo) ? `${pct(shareBpsN)} to ${shareTo.slice(0, 6)}…${shareTo.slice(-4)}` : "None"],
    ["Liquidity", `${pct(poolBps)}, locked forever`],
    ["Mode", flexible ? `Flexible · ${allocs.length} allocation${allocs.length === 1 ? "" : "s"}` : "Pure Fair"],
    ["Links", linkEntries(linkCheck.links).length ? `${linkEntries(linkCheck.links).length} in the launch transaction` : "None"],
    ["Image", image ? "On IPFS, CID in the launch" : "None"],
    ["Description", desc.description ? `${[...desc.description].length} characters` : "None"],
  ];

  return (
    <>
      <PageHead
        kicker="Create"
        title="Write the terms once."
        dek="One transaction creates the token, opens the Uniswap v4 pool, seeds it and locks the position forever. If any step fails, nothing happens at all."
      />
      {!FACTORY && (
        <div className="mb-8">
          <NotDeployed />
          <p className="legible mt-3 text-[13.5px] text-text-3">Draft the terms below; launching unlocks once the factory exists.</p>
        </div>
      )}

      <div className="grid gap-6 lg:grid-cols-[1fr_360px]">
        <div ref={panel} className="scroll-mt-28">
          {/* Progress: every step is a real button; you can go back freely, forward once the step is valid. */}
          <ol className="legible mb-5 grid grid-cols-5 gap-2" aria-label="Steps">
            {STEPS.map((s, i) => (
              <li key={s.key}>
                <button
                  onClick={() => (i <= step ? go(i) : go(step + 1))}
                  disabled={i > step + 1}
                  aria-current={i === step ? "step" : undefined}
                  className="group block w-full py-3 text-left disabled:cursor-not-allowed sm:py-0"
                >
                  <span className={`block h-[3px] rounded-full transition-colors duration-500 ${i < step ? "bg-copper" : i === step ? "bg-text" : "bg-white/10"}`} />
                  <span className={`sr-only text-[12px] font-semibold sm:not-sr-only sm:mt-2.5 sm:block ${i === step ? "text-text" : "text-text-3 group-enabled:group-hover:text-text-2"}`}>
                    {String(i + 1).padStart(2, "0")} · {s.title}
                  </span>
                </button>
              </li>
            ))}
          </ol>

          <section className="glass overflow-hidden rounded-[28px] p-6 sm:p-10" aria-labelledby="step-title">
            <div data-step-body>
              <p className="label sm:hidden">Step {step + 1} of 5</p>
              <h2 id="step-title" className="display mt-1 text-[clamp(40px,5vw,64px)]">
                {STEPS[step].title}
              </h2>
              <p className="mt-3 max-w-[56ch] text-[14.5px] text-text-2">{STEPS[step].hint}</p>

              <div className="mt-10 grid gap-6">
                {step === 0 && (
                  <>
                    <div className="grid gap-6 sm:grid-cols-2">
                      <Field label="Name" error={show("name")}>
                        <input className="field" aria-invalid={!!show("name")} value={name} onChange={(e) => setName(e.target.value)} placeholder="Token name" maxLength={40} />
                      </Field>
                      <Field label="Symbol" error={show("symbol")} hint="Up to 11 characters.">
                        <input className="field num uppercase" aria-invalid={!!show("symbol")} value={symbol} onChange={(e) => setSymbol(e.target.value.toUpperCase())} placeholder="TICKER" />
                      </Field>
                    </div>
                    <Field label="Description" error={show("description")} hint={`Optional. Plain text, up to ${MAX_DESCRIPTION} characters; published in the launch transaction.`}>
                      <textarea className="field min-h-[88px] py-3" aria-invalid={!!show("description")} value={description} onChange={(e) => setDescription(e.target.value)} maxLength={MAX_DESCRIPTION + 40} rows={3} placeholder="What is this token about?" />
                    </Field>
                    <ImageField value={image} onChange={setImage} />
                    <SupplyField mode={supplyMode} custom={customSupply} onMode={setSupplyMode} onCustom={setCustomSupply} error={show("supply")} />
                    <LinksFields form={links} onChange={setLinks} errors={linkCheck.errors} show={!!tried[0]} />
                  </>
                )}

                {step === 1 && (
                  <>
                    <MarketField error={show("quote")} />
                    <div>
                      <p className="label mb-2">Opening valuation</p>
                      <Segmented label="Opening valuation" value={valuation} options={VALUATION_OPTIONS} onChange={setValuation} touch />
                      <p className="mt-1.5 text-[12.5px] text-text-3" aria-live="polite">
                        {preset
                          ? `${kUsd(preset.openUsd)} opening FDV, graduation milestone at ${kUsd(preset.targetUsd)} FDV.`
                          : "Enter the opening FDV in HYPE."}{" "}
                        {hype.data?.ok
                          ? `HYPE $${hype.data.usd.toFixed(2)}: Hyperliquid and CoinGecko agree.`
                          : hype.data
                            ? `${hype.data.reason} USD presets are off.`
                            : "Checking HYPE's USD price…"}
                      </p>
                    </div>
                    {preset ? (
                      <Field label={`Opening fully diluted value, in ${HYPE_MARKET.symbol}`} error={show("fdv")}>
                        <output className="field num flex items-center" aria-label={`Opening fully diluted value, in ${HYPE_MARKET.symbol}`}>
                          {hypeUsd ? fmtNum(fdvHype, 6) : "—"}
                        </output>
                      </Field>
                    ) : (
                      <Field label={`Opening fully diluted value, in ${HYPE_MARKET.symbol}`} error={show("fdv")}>
                        <input className="field num" inputMode="decimal" aria-invalid={!!show("fdv")} value={fdv} onChange={(e) => setFdv(e.target.value.replace(/[^0-9.]/g, ""))} placeholder="Amount" />
                      </Field>
                    )}
                    <PoolEconomics price={tick !== undefined ? priceAtTick(tick, HYPE_MARKET.decimals) : undefined} fdv={openFdv} tick={tick} split={split} poolBps={poolBps} />
                    {preset && hypeUsd && (
                      <GraduationPanel label={preset.label} openUsd={preset.openUsd} targetUsd={preset.targetUsd} hypeUsd={hypeUsd} openFdv={openFdv} split={split} />
                    )}
                  </>
                )}

                {step === 2 && (
                  <>
                    <div className="grid gap-6 sm:grid-cols-2">
                      {(
                        [
                          ["Buy fee", buyFee, setBuyFee, "buyFee"],
                          ["Sell fee", sellFee, setSellFee, "sellFee"],
                        ] as const
                      ).map(([label, value, set, key]) => (
                        <div key={key}>
                          <p className="label mb-2">{label}</p>
                          <Segmented label={label} value={value} options={TIER_OPTIONS} onChange={set} touch />
                          {show(key) && <p className="mt-1.5 text-[12.5px] text-down">{show(key)}</p>}
                        </div>
                      ))}
                    </div>
                    <p className="-mt-2 text-[12.5px] text-text-3">
                      Launching is free; you pay only network gas. MOPSY keeps 0.4% of each trade, inside the fee you pick.
                    </p>
                    <Field label="To holders, % of your share" error={show("holderShare")} hint="Of the fee after MOPSY's 0.4%. 0 turns rewards off.">
                      <input className="field num" inputMode="decimal" value={holderShare} onChange={(e) => setHolderShare(e.target.value)} />
                    </Field>
                    <div className="grid gap-6 sm:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
                      <Field label="Revenue share, % of your share" error={show("share")} hint="Optional second wallet, fixed forever. 0 = none.">
                        <input className="field num" inputMode="decimal" value={sharePct} onChange={(e) => setSharePct(e.target.value)} />
                      </Field>
                      <Field label="Share recipient" hint="Paid automatically with your fees; it can never be changed.">
                        <input className="field num" value={shareTo} onChange={(e) => setShareTo(e.target.value.trim())} placeholder="0x…" disabled={!(shareBpsN > 0)} />
                      </Field>
                    </div>
                    {isFeeTier(bps(buyFee)) && isFeeTier(bps(sellFee)) && (
                      <FeeBreakdown
                        buyBps={bps(buyFee)}
                        sellBps={bps(sellFee)}
                        rewardBps={bps(holderShare) >= 0 && bps(holderShare) <= 10_000 ? bps(holderShare) : 0}
                        shareBps={!errors.share && shareBpsN > 0 ? shareBpsN : 0}
                      />
                    )}
                    {bps(holderShare) > 0 && <RewardRules quote="WHYPE" />}
                    <Field label="Fee recipient" error={show("recipient")} hint="Receives trading fees, the pool's 1% LP fee, and any holder share that can't be credited. Defaults to your wallet.">
                      <input className="field num" value={recipient} onChange={(e) => setRecipient(e.target.value.trim())} placeholder={address ?? "0x…"} />
                    </Field>
                  </>
                )}

                {step === 3 && (
                  <>
                    <Segmented
                      label="Launch mode"
                      value={flexible ? "flex" : "fair"}
                      onChange={(v) => setFlexible(v === "flex")}
                      options={[
                        { value: "fair", label: "Pure Fair" },
                        { value: "flex", label: "Flexible" },
                      ]}
                    />
                    {!flexible ? (
                      <p className="max-w-[56ch] text-text-2">Every token goes into the pool. The creator buys at the same opening price as everyone else.</p>
                    ) : (
                      <div className="grid gap-4">
                        {allocs.map((a, i) => (
                          <fieldset key={i} className="grid gap-4 rounded-2xl border border-line p-4 sm:grid-cols-[1fr_6.5rem_6.5rem_6.5rem] sm:items-end">
                            <legend className="label px-1">Allocation {i + 1}</legend>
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
                            <button className="link w-fit text-[13px] text-text-2 hover:text-text sm:col-span-4" onClick={() => setAllocs((xs) => xs.filter((_, j) => j !== i))}>
                              Remove allocation
                            </button>
                          </fieldset>
                        ))}
                        {allocs.length < MAX_ALLOCATIONS && (
                          <button
                            className="btn btn-ghost w-fit"
                            onClick={() => setAllocs((xs) => [...xs, { beneficiary: address ?? "", percent: "10", cliffDays: "30", vestDays: "180" }])}
                          >
                            Add allocation
                          </button>
                        )}
                        {show("allocs") && <p className="text-[12.5px] text-down">{show("allocs")}</p>}
                      </div>
                    )}
                    {/* The split, drawn to scale: pool always at least half. */}
                    <div>
                      <div className="flex h-2 overflow-hidden rounded-full bg-white/[0.06]" aria-hidden>
                        <div className="bg-copper transition-[width] duration-500" style={{ width: `${poolBps / 100}%` }} />
                        <div className="bg-silver/60 transition-[width] duration-500" style={{ width: `${shownBps / 100}%` }} />
                      </div>
                    </div>
                    {split ? (
                      <SupplyBreakdown
                        split={split}
                        poolBps={poolBps}
                        allocations={allocs.map((a, i) => ({ beneficiary: a.beneficiary, bps: allocList[i], schedule: vestingText(Number(a.cliffDays || 0), Number(a.vestDays || 0)) }))}
                      />
                    ) : (
                      <p className="num text-[13px] text-text-2">
                        Pool {pct(poolBps)} · allocations {pct(shownBps)}
                      </p>
                    )}
                  </>
                )}

                {step === 4 && (
                  <>
                    <dl className="grid gap-x-8 gap-y-5 sm:grid-cols-2">
                      {record.map(([k, v]) => (
                        <div key={k} className="border-t border-line pt-3">
                          <dt className="label">{k}</dt>
                          <dd className="num mt-1.5 text-[15px]">{v}</dd>
                        </div>
                      ))}
                    </dl>
                    {hasLinks(linkCheck.links) && (
                      <div className="border-t border-line pt-3">
                        <p className="label">Links, published in the launch transaction</p>
                        <ul className="mt-2 grid gap-1.5 text-[14px]">
                          {linkEntries(linkCheck.links).map((e) => (
                            <li key={`${e.kind}-${e.url}`} className="flex flex-wrap gap-x-3">
                              <span className="text-text-2">{e.label}</span>
                              <span className="num break-all text-text">{e.url}</span>
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}
                    {!allOk && (
                      <p className="text-[13px] text-down">
                        Some steps still need attention:{" "}
                        {STEPS.slice(0, 4)
                          .filter((_, i) => !stepOk(i))
                          .map((s) => s.title.toLowerCase())
                          .join(", ")}
                        .
                      </p>
                    )}
                    <TxButton
                      primary
                      label="Launch on Elysium"
                      disabled={!FACTORY || !allOk}
                      send={send}
                      onDone={(receipt) => {
                        const [ev] = parseEventLogs({ abi: fairLaunchFactoryAbi, eventName: "Launched", logs: receipt.logs });
                        sessionStorage.removeItem(DRAFT); // launched: the terms are on chain now
                        if (ev) router.push(`/token/${ev.args.token}`);
                      }}
                    />
                  </>
                )}
              </div>
            </div>

            <div className="mt-10 flex items-center justify-between gap-4 border-t border-line pt-6">
              <button className="btn btn-ghost" onClick={() => go(step - 1)} disabled={step === 0}>
                Back
              </button>
              {step < 4 && (
                <button className="btn btn-primary" onClick={() => go(step + 1)}>
                  Continue
                </button>
              )}
            </div>
          </section>
        </div>

        {/* The record, filling in as you write it. */}
        <aside className="lg:sticky lg:top-28 lg:self-start">
          <div className="glass rounded-[28px] p-7">
            <p className="label">On the record</p>
            <p className="display mt-3 text-[30px] leading-tight">{name || "Untitled launch"}</p>
            <dl className="mt-6 divide-y divide-line text-[13.5px]">
              {record.slice(1).map(([k, v]) => (
                <div key={k} className="flex justify-between gap-4 py-2.5">
                  <dt className="text-text-3">{k}</dt>
                  <dd className="num text-right">{v}</dd>
                </div>
              ))}
            </dl>
            <p className="mt-5 text-[12.5px] text-text-3">Plus the Uniswap pool&apos;s 1% fee on every trade, paid to the fee recipient by the locked position. Launching is free.</p>
          </div>
        </aside>
      </div>
    </>
  );
}
