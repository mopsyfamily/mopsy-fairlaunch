"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import gsap from "gsap";
import { useGSAP } from "@gsap/react";
import { BaseError, ContractFunctionRevertedError, formatEther, isAddress, parseEther, parseEventLogs, zeroAddress, type Address } from "viem";
import { useBalance, useGasPrice, usePublicClient, useReadContracts } from "wagmi";
import { useQuery } from "@tanstack/react-query";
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
import { VerifiedImage } from "@/components/VerifiedImage";
import { useHypeUsd } from "@/lib/price";
import { useReady } from "@/components/Wallet";
import { fairLaunchFactoryAbi, fairLaunchFactoryV3Abi } from "@/lib/abi";
import { FACTORY, FACTORY_V3, HYPE_MARKET, MOPSY_MARKET, chain } from "@/lib/chain";
import { erc20Abi } from "@/lib/external";
import { strictReads, useMopsyHype, useNow, useProtocol, useQuoteAssets, useWrite } from "@/lib/hooks";
import { BONDING_SUPPLY, GRADUATION_MCAP_USD, REF_MAX_AGE, START_MCAP_USD, TRADING, init as curveInit, quoteBuy, startMcapQuote, type Sale } from "@/lib/bonding";
import { fdvAtTick, fmtNum, gasReserve, LAUNCH_GAS, pct, short, startTickFor } from "@/lib/mopsy";
import { RewardRules } from "@/components/RewardRules";
import { enabledProviders, normalizeHandle, PROVIDER_LABEL, PROVIDERS, type ProviderName } from "@/lib/social";
import { MarketField } from "@/components/MarketField";
import { FeeBreakdown, InitialBuyPanel, PoolEconomics } from "@/components/LaunchEconomics";
import {
  DESTINATIONS,
  DESTINATION_LABEL,
  FEE_TIERS,
  MAX_LOCK_DAYS,
  MIN_LOCK_DAYS,
  MOPSY_MCAP_PRESETS,
  VALUATION_PRESETS,
  initialBuyEstimate,
  isFeeTier,
  maxInitialBuy,
  isValidRoute,
  priceAtTick,
  routeBps,
  routeOf,
  splitSupply,
  type Destination,
  type PresetKey,
} from "@/lib/economics";

const LOCK_OPTIONS = [
  { value: "30", label: "30 days" },
  { value: "90", label: "90 days" },
  { value: "180", label: "180 days" },
  { value: "365", label: "1 year" },
] as const;
const SLIPPAGE = [
  { value: "50", label: "0.5%" },
  { value: "100", label: "1%" },
] as const;
const toHype = (v: string) => {
  try {
    return v.trim() ? parseEther(v.trim()) : 0n;
  } catch {
    return -1n;
  }
};
const DAY = 86_400;
const TIER_OPTIONS = FEE_TIERS.map((b) => ({ value: String(b / 100), label: `${b / 100}%` }));
type Valuation = PresetKey | "custom";
const VALUATION_OPTIONS: { value: Valuation; label: string }[] = [
  ...VALUATION_PRESETS.map((p) => ({ value: p.key as Valuation, label: p.label })),
  { value: "custom", label: "Custom" },
];
const kUsd = (n: number) => `$${n >= 1000 ? `${n / 1000}K` : n}`;
// MOPSY pairs (V3): opening market caps in MOPSY.
const MCAP_OPTIONS: { value: string; label: string }[] = [
  ...MOPSY_MCAP_PRESETS.map((m) => ({ value: String(m), label: `${m / 1e6}M` })),
  { value: "custom", label: "Custom" },
];
type Pair = "HYPE" | "MOPSY";
const PAIR_OPTIONS: { value: Pair; label: string }[] = [
  { value: "HYPE", label: "HYPE" },
  { value: "MOPSY", label: "MOPSY" },
];
// Unfinished launch terms survive a reload of this tab (sessionStorage), and are cleared once the launch confirms.
const DRAFT = "mopsy:create-draft:v1";
type ShareKind = "wallet" | ProviderName;
// Only the providers this site has turned on (X is off until NEXT_PUBLIC_SOCIAL_X=1); a draft naming another falls back.
const SHARE_KIND_OPTIONS: { value: ShareKind; label: string }[] = [
  { value: "wallet", label: "Wallet" },
  ...enabledProviders().map((p) => ({ value: p, label: PROVIDER_LABEL[p] })),
];
type Resolved = { provider: ProviderName; id: string; login: string; name?: string };
const bps = (v: string) => Math.round(Number(v) * 100);

type Mode = "direct" | "bonding";
const MODE_OPTIONS: { value: Mode; label: string }[] = [
  { value: "direct", label: "Direct" },
  { value: "bonding", label: "Bonding curve" },
];
/** How far MOPSY's on-chain reference start market cap may sit from $3,000 at the live price before the wizard warns. */
const REF_DRIFT_WARN = 0.1;

const DEST_HINT: Record<Destination, string> = {
  creator: "Direct to your wallet",
  holders: "Streamed to token holders",
  recipient: "Wallet or GitHub account",
};

const STEPS = [
  { key: "token", title: "The token", hint: "Fixed supply, 18 decimals, minted once. Nothing about it can change later." },
  { key: "pool", title: "The launch", hint: "Direct opens a Uniswap v4 pool at once. Bonding starts on a curve and graduates into the pool at 50/3 of the start." },
  { key: "fees", title: "Trading fees", hint: "Charged in HYPE (as WHYPE) on every trade: pick 1%, 2%, 3% or 5% per side, fixed at launch." },
  { key: "buy", title: "Your launch buy", hint: "Optional. Buy with HYPE in the launch transaction itself, priced by the pool with the same fees as anyone. Creators get no free tokens." },
  { key: "review", title: "On the record", hint: "Exactly what the factory will store. None of it can be edited after launch." },
] as const;

/** MOPSY pairs: the steps whose hint names the quote. */
const V3_HINT: Partial<Record<(typeof STEPS)[number]["key"], string>> = {
  fees: "Charged in MOPSY on every trade: pick 1%, 2%, 3% or 5% per side, fixed at launch.",
  buy: "Optional. Buy with MOPSY in the launch transaction itself, priced by the pool with the same fees as anyone. Creators get no free tokens.",
};

export default function CreateWizard() {
  const router = useRouter();
  const client = usePublicClient();
  const writeContractAsync = useWrite(); // estimate + headroom (lib/hooks.ts)
  const { address } = useReady();
  const { assets } = useQuoteAssets();
  const panel = useRef<HTMLDivElement>(null);

  const [step, setStep] = useState(0);
  const [mode, setMode] = useState<Mode>("direct");
  const bondingMode = mode === "bonding";
  // The pair: HYPE (V2 factory) or, once the V3 factory is configured, MOPSY. Each pair has its own factory.
  const [pairChoice, setPairChoice] = useState<Pair>("HYPE");
  const v3 = !!FACTORY_V3 && pairChoice === "MOPSY";
  const market = v3 ? MOPSY_MARKET : HYPE_MARKET;
  const factory = v3 ? FACTORY_V3 : FACTORY;
  const [mcap, setMcap] = useState("10000000");
  // V2: the owner's reference start (refStartMcap); V3: the fixed BONDING_START_MCAP, read the same way.
  const protocol = useProtocol(v3 ? "v3" : "v2");
  const mopsyHype = useMopsyHype(v3).data?.price;
  const wallNow = useNow();
  const [tried, setTried] = useState<Record<number, boolean>>({});
  const [name, setName] = useState("");
  const [symbol, setSymbol] = useState("");
  const [supplyMode, setSupplyMode] = useState<SupplyMode>(DEFAULT_SUPPLY_MODE);
  const [customSupply, setCustomSupply] = useState(""); // kept while presets are selected
  const [fdv, setFdv] = useState("");
  const [buyFee, setBuyFee] = useState("1");
  const [sellFee, setSellFee] = useState("1");
  // Where the creator side of the fee goes: one destination (100%) or two, split by `splitPct` to the first.
  const [dests, setDests] = useState<Destination[]>(["creator"]);
  const [splitPct, setSplitPct] = useState("50");
  const [recipient, setRecipient] = useState("");
  const [buyHype, setBuyHype] = useState("");
  const [lockPct, setLockPct] = useState("0");
  const [lockDays, setLockDays] = useState("90");
  const [slip, setSlip] = useState<string>("50");
  const [links, setLinks] = useState<LinksForm>(emptyLinksForm);
  const [description, setDescription] = useState("");
  const [image, setImage] = useState<TokenImage | undefined>();
  const [valuation, setValuation] = useState<Valuation>("custom");
  const [shareTo, setShareTo] = useState("");
  const [shareKind, setShareKind] = useState<ShareKind>("wallet");
  const [socialHandle, setSocialHandle] = useState("");
  const [lookup, setLookup] = useState(""); // the handle, once typing pauses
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
        setMode(d.mode === "bonding" ? "bonding" : "direct");
        setPairChoice(FACTORY_V3 && d.pair === "MOPSY" ? "MOPSY" : "HYPE");
        setMcap(MCAP_OPTIONS.some((o) => o.value === d.mcap) ? d.mcap : "10000000");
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
        const saved = Array.isArray(d.dests) ? DESTINATIONS.filter((x) => d.dests.includes(x)) : undefined;
        if (saved && saved.length >= 1 && saved.length <= 2) {
          setDests(saved);
          setSplitPct(str(d.splitPct, "50"));
        } else {
          // Older drafts: holder and revenue-share percentages. A valid split carries over; three ways starts again.
          const r = bps(str(d.holderShare, "0"));
          const sh = bps(str(d.sharePct, "0"));
          const old = isValidRoute(r, sh) ? routeOf(r, sh) : [];
          setDests(old.length ? old.map((x) => x.destination) : ["creator"]);
          setSplitPct(old.length === 2 ? String(old[0].bps / 100) : "50");
        }
        setRecipient(str(d.recipient, ""));
        setDescription(str(d.description, ""));
        setImage(normalizeImage(d.image));
        setValuation(VALUATION_OPTIONS.some((o) => o.value === d.valuation) ? d.valuation : "custom");
        setShareTo(str(d.shareTo, ""));
        setShareKind(SHARE_KIND_OPTIONS.some((o) => o.value === d.shareKind) ? d.shareKind : "wallet");
        setSocialHandle(str(d.socialHandle, ""));
        // d.flexible / d.allocs from older drafts are ignored: creators get no free allocation.
        setBuyHype(str(d.buyHype, ""));
        setLockPct(str(d.lockPct, "0"));
        setLockDays(str(d.lockDays, "90"));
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
    const draft = { pair: pairChoice, mcap, mode, name, symbol, supplyMode, customSupply, fdv, buyFee, sellFee, dests, splitPct, recipient, buyHype, lockPct, lockDays, links, description, image, valuation, shareTo, shareKind, socialHandle };
    sessionStorage.setItem(DRAFT, JSON.stringify(draft));
  }, [restored, pairChoice, mcap, mode, name, symbol, supplyMode, customSupply, fdv, buyFee, sellFee, dests, splitPct, recipient, buyHype, lockPct, lockDays, links, description, image, valuation, shareTo, shareKind, socialHandle]);

  // A GitHub or X recipient: the handle is looked up (after typing pauses) to the account's numeric id, which is what
  // the launch records. Renames never move the fees; a handle that later changes hands does not take them either.
  const social = shareKind !== "wallet" ? shareKind : undefined;
  const handle = social ? normalizeHandle(social, socialHandle) : undefined;
  useEffect(() => {
    const t = setTimeout(() => setLookup(handle ?? ""), 400);
    return () => clearTimeout(t);
  }, [handle]);
  const resolved = useQuery({
    queryKey: ["social-resolve", social, lookup],
    enabled: !!social && !!lookup && lookup === handle,
    staleTime: 5 * 60_000,
    retry: false,
    queryFn: async (): Promise<Resolved> => {
      const r = await fetch(`/api/social/resolve?provider=${social}&handle=${encodeURIComponent(lookup)}`);
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error ?? "Couldn't look the account up. Try again.");
      return j;
    },
  });
  const account = social && resolved.data?.provider === social && lookup === handle ? resolved.data : undefined;

  // V1: always HYPE (WHYPE in the pool). The factory's allow-list is still checked here, and enforced on chain.
  const quote = market.quote;
  // V3 has one fixed quote (MOPSY), checked by the factory itself; V2 asks its allow-list.
  const quoteAllowed = v3 ? undefined : assets.find((a) => a.address === quote)?.allowed;
  // Bonding launches have a fixed supply of 1,000,000,000 (FairLaunchFactory.BONDING_SUPPLY).
  const supplyCheck = bondingMode ? parseSupply("1000000000") : parseSupply(supplyInput(supplyMode, customSupply));
  // Exact as a number (at most 10^15 tokens); used only for price estimates. The launch itself sends supplyCheck.wei.
  const supplyN = supplyCheck.ok ? Number(supplyCheck.tokens) : 0;
  // A USD preset converts at the confirmed HYPE/USD price; Custom takes HYPE directly. Either way the wallet signs a
  // start tick, shown in HYPE before sending: the price never reaches the contracts.
  // MOPSY pairs: a MOPSY market cap preset, or Custom in MOPSY. No USD price ever reaches the signed tick.
  const mcapPreset = v3 && mcap !== "custom" ? Number(mcap) : undefined;
  const fdvHype = v3 ? (mcapPreset ?? Number(fdv)) : preset ? (hypeUsd ? preset.openUsd / hypeUsd : Number.NaN) : Number(fdv);
  const tick = startTickFor(fdvHype, supplyN, market.decimals);
  const openFdv = tick !== undefined ? fdvAtTick(tick, supplyN, market.decimals) : undefined;
  // USD per MOPSY, for estimates shown beside MOPSY amounts (live MOPSY/HYPE pool × HYPE/USD). Information only.
  const mopsyUsd = hypeUsd && mopsyHype ? hypeUsd * mopsyHype : undefined;
  const usdOf = (mopsy: number | undefined) => (mopsyUsd && mopsy !== undefined ? `≈ $${Math.round(mopsy * mopsyUsd).toLocaleString("en-US")}` : undefined);
  const feeTo = (recipient || address || "") as string;

  // Bonding: the start market cap is MOPSY's on-chain reference, exactly (the creator never sets a price). Refused
  // when unset or older than 7 days; flagged when it has drifted from $3,000 at the validated HYPE/USD price.
  const ref = protocol.refStartMcap;
  const refAge = protocol.refUpdatedAt !== undefined && wallNow > 0 ? wallNow - Number(protocol.refUpdatedAt) : undefined;
  const refStale = !v3 && (ref === 0n || (refAge !== undefined && refAge > REF_MAX_AGE));
  const refHype = ref ? Number(formatEther(ref)) : undefined;
  const liveStart = startMcapQuote(hypeUsd);
  const refDrift = !v3 && ref && liveStart ? Number(ref) / Number(liveStart) - 1 : undefined;
  // The curve as it opens, to estimate the launch buy (the exact amount comes from simulating the launch).
  const openSale: Sale | undefined = ref
    ? (() => {
        try {
          const c = curveInit(BONDING_SUPPLY, ref);
          return { curve: c, q: c.q0, t: c.t0, supply: BONDING_SUPPLY, launchId: 0n, poolId: "0x", buyFeeBps: bps(buyFee) || 0, sellFeeBps: bps(sellFee) || 0, state: TRADING };
        } catch {
          return undefined;
        }
      })()
    : undefined;
  const linkCheck = checkLinks(links);
  const desc = normalizeDescription(description);
  const route = routeBps(dests, Number(splitPct));
  const rewardBpsN = route?.rewardBps ?? 0;
  const shareBpsN = route?.shareBps ?? 0;
  const routeMap: Record<Destination, number> | undefined = route ? { creator: route.creatorBps, holders: route.rewardBps, recipient: route.shareBps } : undefined;
  const pair = dests.length === 2 ? DESTINATIONS.filter((x) => dests.includes(x)) : undefined;
  const splitN = Number(splitPct);
  const meta: TokenLinks = {
    ...linkCheck.links,
    ...(desc.description ? { description: desc.description } : {}),
    ...(image ? { image } : {}),
  };
  // Live economics, as the factory builds the pool: the whole supply, single-sided from the opening price.
  const split = supplyCheck.ok ? splitSupply(supplyCheck.wei, []) : undefined;
  const poolBps = 10_000;

  // The creator's launch buy: an estimate from the curve, replaced by the exact amount from a simulation.
  const buyWei = toHype(buyHype);
  const buyN = buyWei > 0n ? Number(formatEther(buyWei)) : 0;
  const lockPctN = Number(lockPct);
  const lockDaysN = Number(lockDays);
  const { data: hypeWallet } = useBalance({ address: address as Address | undefined, chainId: chain.id, query: { enabled: !!address } });
  // MOPSY pairs: the launch buy is MOPSY, pulled by the factory: the creator's balance and the factory's allowance.
  const mopsyState = useReadContracts({
    contracts: v3 && address ? ([
      { address: MOPSY_MARKET.quote, abi: erc20Abi, functionName: "balanceOf", args: [address as Address] },
      { address: MOPSY_MARKET.quote, abi: erc20Abi, functionName: "allowance", args: [address as Address, FACTORY_V3!] },
    ] as const) : [],
    query: { enabled: v3 && !!address, select: strictReads },
  });
  const [mopsyBal, mopsyAllowance] = (mopsyState.data?.map((r) => r.result) ?? []) as (bigint | undefined)[];
  const wallet = v3 ? (mopsyBal !== undefined ? { value: mopsyBal } : undefined) : hypeWallet;
  const needAllowance = v3 && buyWei > 0n && (mopsyAllowance ?? 0n) < buyWei;
  // The launch buy is paid in native HYPE with the launch itself: keep enough back for the launch's gas.
  const { data: gasPrice } = useGasPrice({ chainId: chain.id, query: { enabled: buyWei > 0n && !v3 } });
  const launchReserve = v3 ? 0n : gasReserve(gasPrice, LAUNCH_GAS);
  const openPrice = tick !== undefined ? priceAtTick(tick, market.decimals) : undefined;
  const curveBuy = bondingMode && openSale && buyWei > 0n ? (() => { try { return quoteBuy(openSale, buyWei); } catch { return undefined; } })() : undefined;
  const capTokens = (BONDING_SUPPLY * 1_000n) / 10_000n;
  const estimate = bondingMode
    ? curveBuy
      ? (() => {
          // Same fields as the Direct estimate; the curve charges no pool fee.
          const tokens = Number(formatEther(curveBuy.out));
          const hookFee = Number(formatEther(curveBuy.fee));
          const feeBps = bps(buyFee) || 0;
          return {
            tokens,
            shareOfSupplyBps: (tokens / 1e9) * 10_000,
            hookFee,
            protocolFee: feeBps ? (hookFee * 40) / feeBps : 0,
            lpFee: 0,
            net: Number(formatEther(curveBuy.spent - curveBuy.fee)),
            avgPrice: buyN / tokens,
            priceAfter: openSale ? Number(openSale.q + curveBuy.spent - curveBuy.fee) / Number(openSale.t - curveBuy.out) : 0,
            overCap: curveBuy.out > capTokens,
          };
        })()
      : undefined
    : openPrice && supplyN
      ? initialBuyEstimate(buyN, bps(buyFee) || 0, supplyN, supplyN, openPrice)
      : undefined;
  // Bonding: the HYPE that buys exactly 10% of supply off the opening curve, plus its fee.
  const curveMax = openSale
    ? Number(formatEther((openSale.curve.q0 * openSale.curve.t0) / (openSale.curve.t0 - capTokens) - openSale.curve.q0)) / (1 - (bps(buyFee) || 0) / 10_000)
    : undefined;
  const maxBuy = bondingMode ? curveMax : openPrice && supplyN ? maxInitialBuy(bps(buyFee) || 0, supplyN, supplyN, openPrice) : undefined;

  const errors: Record<string, string | undefined> = {
    name: !name.trim() ? "Required." : undefined,
    symbol: !symbol.trim() ? "Required." : symbol.length > 11 ? "Keep it to 11 characters." : undefined,
    supply: supplyCheck.ok ? undefined : supplyCheck.error,
    quote:
      quoteAllowed === false
        ? "HYPE isn't enabled on the factory yet, so launches can't open."
        : pairChoice === "MOPSY" && !FACTORY_V3
          ? "MOPSY pairs are not live yet."
          : undefined,
    fdv: bondingMode
      ? ref === undefined
        ? v3
          ? "Reading the MOPSY start market cap…"
          : "Reading MOPSY's reference start price…"
        : refStale
          ? "MOPSY's reference start price is out of date, so bonding launches are paused until it's refreshed. Direct launches still work."
          : undefined
      : v3
        ? (mcapPreset === undefined && !fdv)
          ? "Required."
          : tick === undefined
            ? "Outside the range a pool can open at."
            : undefined
      : preset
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
    route: !route
      ? dests.length === 0
        ? "Pick where your share goes: one destination, or two to split it."
        : "Enter a split between 0% and 100%."
      : undefined,
    shareTo:
      shareBpsN > 0 && social
        ? !handle
          ? `Enter the ${PROVIDER_LABEL[social]} username.`
          : resolved.error
            ? resolved.error.message
            : !account
              ? "Looking the account up…"
              : undefined
        : shareBpsN > 0 && (!isAddress(shareTo) || /^0x0{40}$/i.test(shareTo))
        ? "Enter the recipient wallet."
        : shareBpsN > 0 && isAddress(feeTo) && shareTo.toLowerCase() === feeTo.toLowerCase()
          ? "Must differ from the creator wallet."
          : undefined,
    buyFee: !isFeeTier(bps(buyFee)) ? "Pick 1%, 2%, 3% or 5%." : undefined,
    sellFee: !isFeeTier(bps(sellFee)) ? "Pick 1%, 2%, 3% or 5%." : undefined,
    links: !linkCheck.ok
      ? "Fix the highlighted links, or clear them."
      : metaBytes(meta) > MAX_JSON_BYTES
        ? "The description and links are too long to publish together. Shorten them."
        : undefined,
    recipient: !isAddress(feeTo) ? "Connect a wallet or enter an address." : undefined,
    buy:
      buyWei < 0n
        ? `Enter an amount of ${market.symbol}, or leave it empty.`
        : buyWei > 0n && wallet && buyWei > wallet.value
          ? v3
            ? "That is more MOPSY than your wallet holds."
            : "That is more than your wallet holds."
          : buyWei > 0n && wallet && !v3 && buyWei + launchReserve > wallet.value
            ? `That leaves too little HYPE for the launch's gas: keep about ${fmtNum(Number(formatEther(launchReserve)), 4)} HYPE.`
          : estimate?.overCap
            ? `A launch buy can take at most 10% of supply: up to about ${fmtNum(maxBuy ?? 0, 4)} ${market.symbol} here.`
            : !(Number.isInteger(lockPctN) && lockPctN >= 0 && lockPctN <= 100)
              ? "Lock between 0% and 100%."
              : buyWei > 0n && lockPctN > 0 && !(lockDaysN >= MIN_LOCK_DAYS && lockDaysN <= MAX_LOCK_DAYS)
                ? `Lock for ${MIN_LOCK_DAYS} to ${MAX_LOCK_DAYS} days.`
                : undefined,
  };
  const stepKeys: string[][] = [["name", "symbol", "description", "supply", "links"], ["quote", "fdv"], ["buyFee", "sellFee", "route", "shareTo", "recipient"], ["buy"], []];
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

  const launchFn = bondingMode ? ("launchBonding" as const) : ("launch" as const);
  const params = (minTokensOut = 0n) => ({
    name: name.trim(),
    symbol: symbol.trim(),
    totalSupply: bondingMode ? BONDING_SUPPLY : supplyCheck.ok ? supplyCheck.wei : 0n,
    quote,
    startTick: bondingMode ? 0 : tick!,
    buyFeeBps: bps(buyFee),
    sellFeeBps: bps(sellFee),
    rewardBps: rewardBpsN,
    feeRecipient: feeTo as Address,
    shareRecipient: shareBpsN > 0 && !social ? (shareTo as Address) : zeroAddress,
    shareBps: shareBpsN > 0 ? shareBpsN : 0,
    shareKind: shareBpsN > 0 && social ? PROVIDERS[social] : 0,
    shareSocialId: shareBpsN > 0 && social && account ? BigInt(account.id) : 0n,
    // V3 only: the MOPSY the factory pulls for the launch buy (V2 sends HYPE as the transaction's value instead).
    ...(v3 ? { buyAmount: buyWei > 0n ? buyWei : 0n } : {}),
    lockBps: buyWei > 0n ? Math.round(lockPctN * 100) : 0,
    lockDuration: buyWei > 0n && lockPctN > 0 ? Math.round(lockDaysN * DAY) : 0,
    minTokensOut,
  });
  // Bonding: the creator accepts exactly the reference start market cap shown here. If MOPSY's owner changes it before
  // the launch executes, the factory reverts (RefOutOfBounds) instead of opening at a price the creator didn't see.
  // V3 bonding takes no bounds: its start is the fixed BONDING_START_MCAP.
  const args = (minTokensOut = 0n) =>
    (bondingMode && !v3 ? [params(minTokensOut), ref ?? 0n, ref ?? 0n] : [params(minTokensOut)]) as unknown as readonly [ReturnType<typeof params>];
  // The pair's factory. Both launch functions share V2's argument layout apart from V3's buyAmount; V3 is not payable.
  const abi = (v3 ? fairLaunchFactoryV3Abi : fairLaunchFactoryAbi) as unknown as typeof fairLaunchFactoryAbi;

  async function send() {
    // Simulate first: contract errors (BadTick, FeeTooHigh, …) surface by name before the wallet opens.
    // Links ride in the same transaction, appended after the ABI-encoded arguments (lib/links.ts).
    const dataSuffix = encodeLinks(meta);
    const value = buyWei > 0n && !v3 ? buyWei : 0n;
    let minOut = 0n;
    if (buyWei > 0n) {
      // The exact amount first, then the guard below it: the pool is created in this same transaction, so the
      // simulated amount is what the buy returns unless the transaction itself changes.
      const sim = await refChanged(client!.simulateContract({ address: factory!, abi, functionName: launchFn, args: args(0n), value: v3 ? undefined : value, account: address }));
      minOut = (sim.result[2] * BigInt(10_000 - Number(slip))) / 10_000n;
    }
    const call = { address: factory!, abi, functionName: launchFn, args: args(minOut), dataSuffix, value: v3 ? undefined : value } as const;
    await refChanged(client!.simulateContract({ ...call, account: address }));
    // A wallet that estimates gas against pending state catches a repricing still waiting to land the same way. One that
    // estimates at latest sends the launch, and the contract's bounds revert it on chain: only gas is lost.
    return refChanged(writeContractAsync({ ...call, chainId: chain.id }));
  }

  /** A simulation or gas estimate refused because the reference start market cap changed: say so plainly, and show the new value. */
  async function refChanged<T>(sim: Promise<T>): Promise<T> {
    try {
      return await sim;
    } catch (e) {
      if (e instanceof BaseError && e.walk((x) => x instanceof ContractFunctionRevertedError && x.data?.errorName === "RefOutOfBounds")) {
        protocol.refetch();
        throw new Error("MOPSY's start market cap changed since this page loaded. Check the new value, then launch again. Nothing was sent.");
      }
      throw e;
    }
  }

  // Exact tokens for the buy as configured, from simulating the launch (a connected wallet is needed to send value).
  // MOPSY pairs simulate once the factory may take the MOPSY (the launch pulls it).
  const readyToSimulate = !!address && !!client && !!factory && buyWei > 0n && [0, 1, 2].every(stepOk) && !errors.buy && !needAllowance && (!v3 || !!mopsyState.data);
  const exact = useQuery({
    queryKey: ["launch-buy", pairChoice, mode, JSON.stringify(params(0n), (_, v) => (typeof v === "bigint" ? v.toString() : v)), buyWei.toString(), address, String(ref)],
    enabled: readyToSimulate && step >= 3,
    retry: false,
    queryFn: async () =>
      (await client!.simulateContract({ address: factory!, abi, functionName: launchFn, args: args(0n), value: v3 ? undefined : buyWei, account: address })).result[2],
  });
  const exactOut = readyToSimulate ? exact.data : undefined;


  const record: [string, string][] = [
    ["Token", name && symbol ? `${name} (${symbol})` : "—"],
    ["Supply", supplyCheck.ok ? groupDigits(supplyCheck.digits) : "—"],
    ["Launch", bondingMode ? "Bonding curve, then a locked Uniswap v4 pool" : "Direct: Uniswap v4 pool at once"],
    ["Paired with", v3 ? MOPSY_MARKET.symbol : `${HYPE_MARKET.symbol} (as WHYPE)`],
    [
      "Opening value",
      bondingMode ? (refHype !== undefined ? `${fmtNum(refHype, 4)} ${market.symbol}` : "—") : openFdv ? `${fmtNum(openFdv, 4)} ${market.symbol}` : "—",
    ],
    [
      "Valuation",
      v3
        ? bondingMode
          ? `${refHype !== undefined ? fmtNum(refHype, 4) : "…"} MOPSY start → graduates at 50/3 of it (≈ ${refHype !== undefined ? fmtNum((refHype * 50) / 3, 4) : "…"} MOPSY)`
          : mcapPreset !== undefined
            ? `${fmtNum(mcapPreset, 4)} MOPSY opening FDV`
            : "Custom, in MOPSY"
        : bondingMode
        ? `${kUsd(START_MCAP_USD)} start → graduates at 50/3 of it (≈ ${kUsd(GRADUATION_MCAP_USD)})`
        : preset
          ? `${preset.label}: ${kUsd(preset.openUsd)} opening FDV`
          : "Custom, in HYPE",
    ],
    ["Trading fee", `${pct(bps(buyFee) || 0)} buy / ${pct(bps(sellFee) || 0)} sell`],
    ["To MOPSY", "0.4% of each trade, inside the fee"],
    ["Your share goes to", route ? routeOf(rewardBpsN, shareBpsN).map((x) => `${DESTINATION_LABEL[x.destination]} ${pct(x.bps)}`).join(" · ") : "—"],
    ["Creator wallet", isAddress(feeTo) ? `${feeTo.slice(0, 6)}…${feeTo.slice(-4)}` : "—"],
    [
      "Recipient",
      shareBpsN === 0
        ? "None"
        : social
          ? account
            ? `${PROVIDER_LABEL[social]} @${account.login} (user id ${account.id})`
            : "—"
          : isAddress(shareTo)
            ? `${shareTo.slice(0, 6)}…${shareTo.slice(-4)}`
            : "—",
    ],
    [
      "Liquidity",
      bondingMode ? `On the curve; at graduation, the ${market.symbol} raised plus the rest of the supply, locked forever` : "100% of supply, locked forever",
    ],
    ["Your launch buy", buyWei > 0n && estimate ? `${fmtNum(buyN, 6)} ${market.symbol} → ≈ ${fmtNum(exactOut !== undefined ? Number(formatEther(exactOut)) : estimate.tokens, 4)} tokens` : "None"],
    ["Locked", buyWei > 0n && lockPctN > 0 ? `${lockPctN}% for ${lockDaysN} ${lockDaysN === 1 ? "day" : "days"}` : "Nothing"],
    ...(buyWei > 0n && lockPctN > 0 ? [["Lock beneficiary", address ? `${short(address)} (the launching wallet)` : "The launching wallet"] as [string, string]] : []),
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

      <div className="grid gap-8 lg:grid-cols-[minmax(0,1fr)_380px]">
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
                  <span className={`sr-only flex items-center gap-1.5 text-[12px] font-semibold sm:not-sr-only sm:mt-2.5 sm:flex ${i === step ? "text-text" : "text-text-3 group-enabled:group-hover:text-text-2"}`}>
                    <span>
                      {String(i + 1).padStart(2, "0")} · {s.title}
                    </span>
                    {i < step && (stepOk(i) ? <span className="text-copper-hi" aria-hidden="true">✓</span> : <span className="h-1.5 w-1.5 rounded-full bg-down" aria-hidden="true" />)}
                  </span>
                </button>
              </li>
            ))}
          </ol>

          <section className="glass overflow-hidden rounded-[28px] p-6 sm:p-8" aria-labelledby="step-title">
            <div data-step-body>
              <p className="label sm:hidden">Step {step + 1} of 5</p>
              <h2 id="step-title" className="display mt-1 text-[clamp(32px,3.6vw,46px)] leading-[1.05]">
                {STEPS[step].title}
              </h2>
              <p className="mt-2.5 max-w-[56ch] text-[14.5px] leading-[1.6] text-text-2">{(v3 && V3_HINT[STEPS[step].key]) || STEPS[step].hint}</p>

              <div className="mt-7 grid gap-5">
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
                    {bondingMode ? (
                      <p className="text-[13.5px] text-text-2">
                        Supply: <span className="num text-text">1,000,000,000</span>, fixed for bonding launches.
                      </p>
                    ) : (
                      <SupplyField mode={supplyMode} custom={customSupply} onMode={setSupplyMode} onCustom={setCustomSupply} error={show("supply")} />
                    )}
                    <LinksFields form={links} onChange={setLinks} errors={linkCheck.errors} show={!!tried[0]} />
                  </>
                )}

                {step === 1 && (
                  <>
                    <div>
                      <p className="label mb-2">How it launches</p>
                      <Segmented label="How it launches" value={mode} options={MODE_OPTIONS} onChange={setMode} touch />
                      <p className="mt-1.5 text-[12.5px] text-text-3">
                        {bondingMode
                          ? "The whole supply starts on the MOPSY bonding curve. At 50/3 of the start market cap it graduates into a Uniswap v4 pool, locked forever."
                          : "The whole supply goes into a Uniswap v4 pool at once, single-sided from the opening price, locked forever."}
                      </p>
                    </div>
                    {FACTORY_V3 ? (
                      <div>
                        <p className="label mb-2">Paired with</p>
                        <Segmented
                          label="Paired with"
                          value={pairChoice}
                          options={PAIR_OPTIONS}
                          onChange={(p) => {
                            // Amounts are in the pair's units: never carry one over to the other pair.
                            if (p !== pairChoice) {
                              setFdv("");
                              setBuyHype("");
                            }
                            setPairChoice(p);
                          }}
                          touch
                        />
                        <p className={`mt-1.5 text-[12.5px] ${show("quote") ? "text-down" : "text-text-3"}`}>
                          {show("quote") ??
                            (v3
                              ? "A TOKEN/MOPSY pool: prices, fees and rewards are in MOPSY. HYPE buyers go through the MOPSY/HYPE pool first, and pay both pools' fees."
                              : "A TOKEN/HYPE pool. The pool holds HYPE as WHYPE, wrapped 1:1.")}
                        </p>
                      </div>
                    ) : (
                      <MarketField error={show("quote")} />
                    )}
                  </>
                )}
                {step === 1 && bondingMode && v3 && (
                  <div className="grid gap-4">
                    <dl className="grid gap-6 sm:grid-cols-3">
                      <div>
                        <dt className="label">Start market cap</dt>
                        <dd className="num mt-1.5 text-[18px]">{refHype !== undefined ? `${fmtNum(refHype, 4)} MOPSY` : "…"}</dd>
                        <dd className="mt-1 text-[12.5px] text-text-3">{usdOf(refHype) ?? "Fixed in the contract"}</dd>
                      </div>
                      <div>
                        <dt className="label">Graduates at</dt>
                        <dd className="num mt-1.5 text-[18px]">{refHype !== undefined ? `${fmtNum((refHype * 50) / 3, 4)} MOPSY` : "…"}</dd>
                        <dd className="mt-1 text-[12.5px] text-text-3">{refHype !== undefined && usdOf((refHype * 50) / 3) ? `${usdOf((refHype * 50) / 3)} market cap` : "50/3 of the start"}</dd>
                      </div>
                      <div>
                        <dt className="label">Sold on the curve</dt>
                        <dd className="num mt-1.5 text-[18px]">80.3%</dd>
                        <dd className="mt-1 text-[12.5px] text-text-3">the other 19.7% opens the pool with all the MOPSY raised</dd>
                      </div>
                    </dl>
                    <p className="text-[12.5px] text-text-3" aria-live="polite">
                      Fixed in MOPSY by the contract, the same for every MOPSY bonding launch: no reference to renew and no USD price involved. USD
                      figures are estimates from the MOPSY/HYPE pool and HYPE&apos;s USD price, and move with MOPSY.
                    </p>
                    {show("fdv") && <p className="text-[12.5px] text-down">{show("fdv")}</p>}
                  </div>
                )}
                {step === 1 && !bondingMode && v3 && (
                  <>
                    <div>
                      <p className="label mb-2">Opening market cap</p>
                      <Segmented label="Opening market cap" value={mcap} options={MCAP_OPTIONS} onChange={setMcap} touch />
                      <p className="mt-1.5 text-[12.5px] text-text-3" aria-live="polite">
                        {mcapPreset !== undefined ? `${fmtNum(mcapPreset, 4)} MOPSY opening FDV.` : "Enter the opening FDV in MOPSY."}{" "}
                        {mopsyUsd ? `${usdOf(fdvHype > 0 ? fdvHype : undefined) ?? ""} at today's MOPSY price, an estimate: the launch signs MOPSY, not USD.` : "USD estimate unavailable right now."}
                      </p>
                    </div>
                    {mcapPreset !== undefined ? (
                      <Field label="Opening fully diluted value, in MOPSY" error={show("fdv")}>
                        <output className="field num flex items-center" aria-label="Opening fully diluted value, in MOPSY">
                          {fmtNum(mcapPreset, 6)}
                        </output>
                      </Field>
                    ) : (
                      <Field label="Opening fully diluted value, in MOPSY" error={show("fdv")}>
                        <input className="field num" inputMode="decimal" aria-invalid={!!show("fdv")} value={fdv} onChange={(e) => setFdv(e.target.value.replace(/[^0-9.]/g, ""))} placeholder="Amount" />
                      </Field>
                    )}
                    <PoolEconomics price={tick !== undefined ? priceAtTick(tick, market.decimals) : undefined} fdv={openFdv} tick={tick} split={split} poolBps={poolBps} quote="MOPSY" />
                  </>
                )}
                {step === 1 && bondingMode && !v3 && (
                  <div className="grid gap-4">
                    <dl className="grid gap-6 sm:grid-cols-3">
                      <div>
                        <dt className="label">Start market cap</dt>
                        <dd className="num mt-1.5 text-[18px]">{refHype !== undefined ? `${fmtNum(refHype, 4)} HYPE` : "…"}</dd>
                        <dd className="mt-1 text-[12.5px] text-text-3">{hypeUsd && refHype !== undefined ? `≈ $${Math.round(refHype * hypeUsd).toLocaleString("en-US")}` : "Set by MOPSY on chain"}</dd>
                      </div>
                      <div>
                        <dt className="label">Graduates at</dt>
                        <dd className="num mt-1.5 text-[18px]">{refHype !== undefined ? `${fmtNum((refHype * 50) / 3, 4)} HYPE` : "…"}</dd>
                        <dd className="mt-1 text-[12.5px] text-text-3">{hypeUsd && refHype !== undefined ? `≈ $${Math.round((refHype * 50 * hypeUsd) / 3).toLocaleString("en-US")} market cap` : "50/3 of the start"}</dd>
                      </div>
                      <div>
                        <dt className="label">Sold on the curve</dt>
                        <dd className="num mt-1.5 text-[18px]">80.3%</dd>
                        <dd className="mt-1 text-[12.5px] text-text-3">the other 19.7% opens the pool with all the HYPE raised</dd>
                      </div>
                    </dl>
                    <p className="text-[12.5px] text-text-3" aria-live="polite">
                      Prices are fixed by MOPSY: the start is its on-chain reference for {kUsd(START_MCAP_USD)}, the same for every bonding launch.{" "}
                      {hype.data?.ok ? `HYPE $${hype.data.usd.toFixed(2)}: Hyperliquid and CoinGecko agree.` : hype.data ? `${hype.data.reason}` : "Checking HYPE's USD price…"}
                    </p>
                    {refDrift !== undefined && Math.abs(refDrift) > REF_DRIFT_WARN && !refStale && (
                      <p className="text-[12.5px] text-down" role="status">
                        At today&apos;s HYPE price the reference is {refDrift > 0 ? "above" : "below"} {kUsd(START_MCAP_USD)} by {Math.abs(refDrift * 100).toFixed(0)}%. Launches
                        still open at the reference shown.
                      </p>
                    )}
                    {show("fdv") && <p className="text-[12.5px] text-down">{show("fdv")}</p>}
                  </div>
                )}
                {step === 1 && !bondingMode && !v3 && (
                  <>
                    <div>
                      <p className="label mb-2">Opening valuation</p>
                      <Segmented label="Opening valuation" value={valuation} options={VALUATION_OPTIONS} onChange={setValuation} touch />
                      <p className="mt-1.5 text-[12.5px] text-text-3" aria-live="polite">
                        {preset
                          ? `${kUsd(preset.openUsd)} opening FDV.`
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
                    <fieldset className="grid gap-2">
                      <legend className="label mb-2">Where your share goes</legend>
                      <p className="text-[12.5px] text-text-3">
                        Your share is the fee after MOPSY&apos;s 0.4%. Send all of it to one destination, or split it between two. Fixed forever at
                        launch.
                      </p>
                      <div className="grid gap-3 sm:grid-cols-3">
                        {DESTINATIONS.map((d) => {
                          const on = dests.includes(d);
                          const full = !on && dests.length >= 2;
                          return (
                            <label
                              key={d}
                              className={`flex min-h-11 items-start gap-3 rounded-2xl border p-4 text-[14px] transition-colors duration-200 ${
                                on ? "border-copper/60 bg-copper/[0.08] text-text" : "border-line bg-white/[0.02] text-text-2 hover:border-line-2 hover:bg-white/[0.04]"
                              } ${full ? "opacity-50" : "cursor-pointer"}`}
                            >
                              <input
                                type="checkbox"
                                className="mt-0.5 size-4 shrink-0 accent-[var(--color-copper,#c08457)]"
                                checked={on}
                                disabled={full}
                                onChange={() => setDests(on ? dests.filter((x) => x !== d) : [...dests, d])}
                              />
                              <span className="min-w-0">
                                <span className="block font-medium">{DESTINATION_LABEL[d]}</span>
                                <span className="mt-0.5 block text-[12px] text-text-3">{DEST_HINT[d]}</span>
                              </span>
                            </label>
                          );
                        })}
                      </div>
                      <p className="text-[12.5px] text-text-3">At most two. Uncheck one to choose another.</p>
                      {show("route") && <p className="text-[12.5px] text-down">{show("route")}</p>}
                    </fieldset>
                    {pair && (
                      <div>
                        <label htmlFor="fee-split" className="label">
                          {DESTINATION_LABEL[pair[0]]} / {DESTINATION_LABEL[pair[1]]} split
                        </label>
                        <div className="mt-2 grid grid-cols-[minmax(0,1fr)_6.5rem] items-center gap-4">
                          <input
                            id="fee-split"
                            type="range"
                            min={0}
                            max={100}
                            step={1}
                            value={Number.isFinite(splitN) ? Math.min(100, Math.max(0, splitN)) : 50}
                            onChange={(e) => setSplitPct(e.target.value)}
                            className="range h-11 sm:h-6"
                            aria-valuetext={routeMap ? `${pct(routeMap[pair[0]])} to ${DESTINATION_LABEL[pair[0]]}, ${pct(routeMap[pair[1]])} to ${DESTINATION_LABEL[pair[1]]}` : undefined}
                          />
                          <input
                            className="field num"
                            inputMode="decimal"
                            aria-label={`${DESTINATION_LABEL[pair[0]]}, % of your share`}
                            value={splitPct}
                            onChange={(e) => setSplitPct(e.target.value.replace(/[^0-9.]/g, ""))}
                          />
                        </div>
                        {routeMap && (
                          <p className="num mt-1.5 text-[12.5px] text-text-3" aria-live="polite">
                            {pct(routeMap[pair[0]])} to {DESTINATION_LABEL[pair[0]]} · {pct(routeMap[pair[1]])} to {DESTINATION_LABEL[pair[1]]}
                          </p>
                        )}
                      </div>
                    )}
                    {dests.includes("recipient") && (
                      <div className="grid gap-4">
                        <div>
                          <p className="label mb-2">Recipient type</p>
                          <Segmented label="Recipient type" value={shareKind} options={SHARE_KIND_OPTIONS} onChange={setShareKind} touch />
                        </div>
                        {social ? (
                          <Field
                            label={`${PROVIDER_LABEL[social]} username`}
                            error={show("shareTo")}
                            hint={
                              account ? (
                                <span aria-live="polite">
                                  Found {PROVIDER_LABEL[social]} @{account.login}
                                  {account.name ? ` (${account.name})` : ""}, user id <span className="num">{account.id}</span>. The launch records the id: a
                                  rename keeps the fees with this account. They wait in the MOPSY social vault until its owner signs in with{" "}
                                  {PROVIDER_LABEL[social]} and claims; nobody needs to register first. Fixed forever at launch.
                                </span>
                              ) : resolved.isFetching ? (
                                "Looking the account up…"
                              ) : (
                                `The fees wait in the MOPSY social vault until the account's owner signs in with ${PROVIDER_LABEL[social]} to claim them.`
                              )
                            }
                          >
                            <input
                              className="field"
                              value={socialHandle}
                              onChange={(e) => setSocialHandle(e.target.value.trim())}
                              placeholder={social === "github" ? "octocat or github.com/octocat" : "@name or x.com/name"}
                              autoComplete="off"
                              spellCheck={false}
                            />
                          </Field>
                        ) : (
                          <Field label="Recipient wallet address" error={show("shareTo")} hint="Paid automatically with your fees; it can never be changed. Not the creator wallet.">
                            <input className="field num" value={shareTo} onChange={(e) => setShareTo(e.target.value.trim())} placeholder="0x…" />
                          </Field>
                        )}
                      </div>
                    )}
                    <Field
                      label="Creator wallet address"
                      error={show("recipient")}
                      hint="Always needed: it receives any holder part that can't be credited (as on your launch buy), plus the creator-wallet part of trading fees if you chose it. Defaults to your wallet. The 1% Uniswap pool fee goes to MOPSY, not to this wallet."
                    >
                      <input className="field num" value={recipient} onChange={(e) => setRecipient(e.target.value.trim())} placeholder={address ?? "0x…"} />
                    </Field>
                    {isFeeTier(bps(buyFee)) && isFeeTier(bps(sellFee)) && route && (
                      <FeeBreakdown buyBps={bps(buyFee)} sellBps={bps(sellFee)} rewardBps={rewardBpsN} shareBps={shareBpsN} shareKind={social ? PROVIDERS[social] : 0} bonding={bondingMode} quote={market.symbol} />
                    )}
                    {rewardBpsN > 0 && (v3 ? <RewardRules quote="MOPSY" upgradeable={false} /> : <RewardRules quote="WHYPE" />)}
                  </>
                )}

                {step === 3 && (
                  <>
                    <Field
                      label={`${market.symbol} to spend at launch`}
                      error={show("buy")}
                      hint={`Optional; leave empty for no buy. ${wallet ? `Wallet: ${fmtNum(Number(formatEther(wallet.value)), 4)} ${market.symbol}. ` : ""}${maxBuy ? `Up to about ${fmtNum(maxBuy, 4)} ${market.symbol} (10% of supply).` : ""}${v3 ? " The factory takes it from your wallet in the launch transaction, once you allow it." : ""}`}
                    >
                      <input className="field num" inputMode="decimal" aria-invalid={!!show("buy")} value={buyHype} onChange={(e) => setBuyHype(e.target.value.replace(/[^0-9.]/g, ""))} placeholder="0" />
                    </Field>
                    {buyWei > 0n && (
                      <>
                        <div>
                          <label htmlFor="lock-pct" className="label">
                            Lock {lockPctN}% of the tokens you buy
                          </label>
                          <input
                            id="lock-pct"
                            type="range"
                            min={0}
                            max={100}
                            step={1}
                            value={lockPct}
                            onChange={(e) => setLockPct(e.target.value)}
                            className="range mt-3 h-11 sm:h-6"
                            aria-valuetext={`${lockPctN}% locked`}
                          />
                        </div>
                        {lockPctN > 0 && (
                          <div className="grid gap-4 sm:grid-cols-[auto_minmax(0,10rem)] sm:items-end">
                            <div>
                              <p className="label mb-2">Lock for</p>
                              <Segmented label="Lock for" value={LOCK_OPTIONS.some((o) => o.value === lockDays) ? lockDays : ""} options={LOCK_OPTIONS} onChange={setLockDays} touch />
                            </div>
                            <Field label="Or days" hint={`${MIN_LOCK_DAYS} to ${MAX_LOCK_DAYS}`}>
                              <input className="field num" inputMode="numeric" value={lockDays} onChange={(e) => setLockDays(e.target.value.replace(/[^0-9]/g, ""))} />
                            </Field>
                            <p className="text-[12.5px] text-text-3 sm:col-span-2">
                              The vault releases locked tokens only to the wallet that sends the launch
                              {address ? (
                                <>
                                  : <span className="num text-text-2">{short(address)}</span>
                                </>
                              ) : null}
                              . To lock for another wallet, launch from that wallet. Track and unlock it under Portfolio, My locks.
                            </p>
                          </div>
                        )}
                        <div>
                          <p className="label mb-2">Slippage guard</p>
                          <Segmented label="Slippage guard" value={slip} options={SLIPPAGE} onChange={setSlip} touch />
                        </div>
                        <InitialBuyPanel
                          hypeIn={buyN}
                          estimate={estimate}
                          exactTokens={exactOut}
                          supply={supplyN}
                          buyFeeBps={bps(buyFee) || 0}
                          lockPct={Number.isFinite(lockPctN) ? lockPctN : 0}
                          lockDays={Number.isFinite(lockDaysN) ? lockDaysN : 0}
                          curve={bondingMode}
                          quote={market.symbol}
                          minTokensOut={exactOut !== undefined ? (exactOut * BigInt(10_000 - Number(slip))) / 10_000n : undefined}
                        />
                      </>
                    )}
                    {buyWei === 0n && (
                      <p className="max-w-[56ch] text-text-2">
                        No launch buy: every token stays in the pool, and you can buy right after launch like anyone else.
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
                      label={needAllowance ? `Allow the factory to take ${fmtNum(buyN, 6)} MOPSY` : "Launch on Elysium"}
                      disabled={!factory || !allOk || (v3 && buyWei > 0n && !mopsyState.data)}
                      send={
                        needAllowance
                          ? // Exactly the launch buy: the factory pulls exactly buyAmount, so no allowance outlives the launch.
                            () => writeContractAsync({ chainId: chain.id, address: MOPSY_MARKET.quote, abi: erc20Abi, functionName: "approve", args: [FACTORY_V3!, buyWei] })
                          : send
                      }
                      onDone={(receipt) => {
                        if (needAllowance) return void mopsyState.refetch();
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
          <div className="glass rounded-[28px] p-6">
            <p className="label">On the record</p>
            <div className="mt-4 flex items-center gap-3.5">
              {image ? (
                <VerifiedImage image={image} alt={`${symbol || name || "Token"} preview`} className="size-10 shrink-0 rounded-xl border border-line object-cover" />
              ) : (
                <span
                  aria-hidden="true"
                  className="num flex size-10 shrink-0 items-center justify-center rounded-xl border border-line bg-white/[0.04] text-[12px] text-copper-hi"
                >
                  {(symbol || name || "M").slice(0, 2).toUpperCase()}
                </span>
              )}
              <div className="min-w-0">
                <p className="display truncate text-[28px] leading-none">{name || "Untitled launch"}</p>
                <p className="num mt-1.5 truncate text-[12px] text-text-3">
                  {symbol || "TICKER"} · {bondingMode ? "Bonding curve" : "Direct"}
                </p>
              </div>
            </div>
            <dl className="mt-5 divide-y divide-line text-[13px]">
              {record.slice(1).map(([k, v]) => (
                <div key={k} className="flex justify-between gap-4 py-2">
                  <dt className="shrink-0 text-text-3">{k}</dt>
                  <dd className="num text-right">{v}</dd>
                </div>
              ))}
            </dl>
            <p className="mt-5 text-[12.5px] text-text-3">
              {bondingMode
                ? "No pool fee on the curve. After graduation, the Uniswap pool's 1% fee on every trade goes to MOPSY through the locked position, not to the creator. Launching is free."
                : "Plus the Uniswap pool's 1% fee on every trade, earned by the locked position and paid to MOPSY, not to the creator. Launching is free."}
            </p>
          </div>
        </aside>
      </div>
    </>
  );
}
