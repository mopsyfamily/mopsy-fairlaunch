"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useState } from "react";
import { erc20Abi, formatUnits, getAddress, isAddress, parseUnits, type Address } from "viem";
import { useAccount, useReadContracts } from "wagmi";
import { Field, Notice, PageHead, Segmented, TxButton } from "@/components/ui";
import { ConnectButton } from "@/components/Wallet";
import { launchTokenAbi, tokenLockerAbi } from "@/lib/abi";
import { FACTORY_V3, MOPSY, TOKEN_LOCKER, WHYPE, chain, explorer } from "@/lib/chain";
import { useChainNow, useWrite } from "@/lib/hooks";
import { MAX_LOCK } from "@/lib/locker";
import { fmt, short } from "@/lib/mopsy";

type Kind = "lock" | "vest";
const KINDS = [
  { value: "lock", label: "Token lock" },
  { value: "vest", label: "Linear vesting" },
] as const;
const DAY = 86_400;
const PRESETS = [
  { value: "30", label: "30d" },
  { value: "90", label: "90d" },
  { value: "180", label: "180d" },
  { value: "365", label: "1y" },
  { value: "custom", label: "Custom" },
] as const;

const utc = (t: number) =>
  new Date(t * 1000).toLocaleString("en-GB", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "UTC" }) +
  " UTC";

export default function LockerView() {
  const params = useSearchParams();
  const { address } = useAccount();
  const now = useChainNow();
  const write = useWrite();

  const [tokenIn, setTokenIn] = useState(params.get("token") ?? "");
  const [kind, setKind] = useState<Kind>("lock");
  const [amountIn, setAmountIn] = useState("");
  const [benIn, setBenIn] = useState("");
  const [preset, setPreset] = useState<(typeof PRESETS)[number]["value"]>("90");
  const [customDays, setCustomDays] = useState("");
  const [cliffDays, setCliffDays] = useState("0");
  const [done, setDone] = useState(false);

  const token = isAddress(tokenIn.trim()) ? getAddress(tokenIn.trim()) : undefined;
  const reads = useReadContracts({
    allowFailure: true,
    contracts: token
      ? [
          { address: token, abi: erc20Abi, functionName: "name" },
          { address: token, abi: erc20Abi, functionName: "symbol" },
          { address: token, abi: erc20Abi, functionName: "decimals" },
          { address: token, abi: erc20Abi, functionName: "balanceOf", args: [address ?? WHYPE] },
          { address: token, abi: erc20Abi, functionName: "allowance", args: [address ?? WHYPE, TOKEN_LOCKER ?? WHYPE] },
          { address: token, abi: launchTokenAbi, functionName: "rewardToken" },
        ]
      : [],
    query: { enabled: !!token, refetchInterval: 15_000 },
  });
  const r = reads.data;
  const name = r?.[0]?.result as string | undefined;
  const symbol = (r?.[1]?.result as string | undefined) ?? "";
  const decimals = r?.[2]?.result as number | undefined;
  const balance = address ? (r?.[3]?.result as bigint | undefined) : undefined;
  const allowance = address && TOKEN_LOCKER ? (r?.[4]?.result as bigint | undefined) : undefined;
  const rewardToken = r?.[5]?.result as Address | undefined;
  const isToken = decimals !== undefined && r?.[3]?.status === "success";
  const paysWhype = !!rewardToken && rewardToken.toLowerCase() === WHYPE.toLowerCase();
  const paysMopsy = !!FACTORY_V3 && !!rewardToken && rewardToken.toLowerCase() === MOPSY.toLowerCase();

  let amount: bigint | undefined;
  try {
    amount = isToken && amountIn ? parseUnits(amountIn, decimals!) : undefined;
  } catch {
    amount = undefined;
  }
  const beneficiary = benIn.trim() === "" ? address : isAddress(benIn.trim()) ? getAddress(benIn.trim()) : undefined;
  const days = preset === "custom" ? Number(customDays) : Number(preset);
  const duration = Math.round(days * DAY);
  const cliff = kind === "vest" ? Math.round(Number(cliffDays || "0") * DAY) : duration;
  const end = now + duration;

  const errors: Record<string, string | undefined> = {
    token: !tokenIn ? undefined : !token ? "Not an address." : reads.isLoading ? undefined : !isToken ? "This address doesn't answer as an ERC-20 token." : undefined,
    amount:
      !amountIn || !isToken
        ? undefined
        : amount === undefined || amount === 0n
          ? "Enter an amount above zero."
          : balance !== undefined && amount > balance
            ? `You hold ${fmt(balance, decimals, 6)} ${symbol}.`
            : undefined,
    beneficiary: benIn.trim() !== "" && !beneficiary ? "Not an address." : undefined,
    duration:
      !Number.isFinite(days) || duration <= 0 ? "Enter a duration in days." : duration > MAX_LOCK ? "At most 1,460 days (4 years)." : undefined,
    cliff:
      kind === "vest" && (!Number.isFinite(Number(cliffDays)) || cliff < 0 || cliff > duration)
        ? "The cliff must be between 0 and the vesting duration."
        : undefined,
  };
  const ready =
    !!TOKEN_LOCKER && !!address && isToken && !!amount && amount > 0n && !!beneficiary && Object.values(errors).every((e) => !e) && duration > 0;
  const approved = allowance !== undefined && amount !== undefined && allowance >= amount;

  const send = () => {
    if (kind === "lock")
      return write({
        chainId: chain.id,
        address: TOKEN_LOCKER!,
        abi: tokenLockerAbi,
        functionName: "lockTokens",
        // Unlock is counted from the latest block: a transaction mined later still locks for at least the shown date.
        args: [token!, beneficiary!, amount!, end],
      });
    return write({
      chainId: chain.id,
      address: TOKEN_LOCKER!,
      abi: tokenLockerAbi,
      functionName: "createVesting",
      args: [token!, beneficiary!, amount!, now, now + cliff, end],
    });
  };

  return (
    <div className="min-h-[80vh]">
      <PageHead
        kicker="Locker"
        title="Lock tokens, on your terms."
        dek={
          <>
            Lock or vest any ERC-20 on Elysium, before or after a launch. Each lock is its own contract: nobody, MOPSY included, can withdraw it early,
            shorten it or send it elsewhere. No fee, only network gas. To lock part of your creator buy at launch, use{" "}
            <Link className="link text-text" href="/create">
              Create
            </Link>
            .
          </>
        }
      />

      {!TOKEN_LOCKER && (
        <div className="mb-8">
          <Notice title="The locker is not deployed yet.">
            The contract is built and tested on a fork of Elysium mainnet, but it isn&apos;t on chain yet, so locks can&apos;t be created. You can fill in
            the form to see exactly what a lock would record.
          </Notice>
        </div>
      )}

      <div className="grid gap-6 lg:grid-cols-12">
        <section aria-labelledby="h-terms" className="glass rounded-[28px] p-6 sm:p-8 lg:col-span-7">
          <h2 id="h-terms" className="label mb-6">
            Terms
          </h2>
          <div className="grid gap-6">
            <Field
              label="Token"
              error={errors.token}
              hint={
                isToken ? (
                  <>
                    {name ?? "Unnamed token"} · {symbol || "no symbol"} · {decimals} decimals
                    {balance !== undefined && (
                      <>
                        {" "}
                        · you hold {fmt(balance, decimals, 6)} {symbol}
                      </>
                    )}
                  </>
                ) : (
                  "The token contract address. Any ERC-20, including MOPSY launches."
                )
              }
            >
              <input className="field num" aria-invalid={!!errors.token} value={tokenIn} onChange={(e) => setTokenIn(e.target.value)} placeholder="0x…" spellCheck={false} />
            </Field>

            <div>
              <p className="label mb-2">Type</p>
              <Segmented label="Lock type" value={kind} options={KINDS} onChange={setKind} touch />
              <p className="mt-2 text-[12.5px] text-text-3">
                {kind === "lock"
                  ? "Everything unlocks at once, on the unlock date."
                  : "Unlocks gradually from today to the end date. Nothing before the cliff; at the cliff, what has accrued since today."}
              </p>
            </div>

            <Field
              label="Amount"
              error={errors.amount}
              hint={isToken && balance !== undefined ? `Balance ${fmt(balance, decimals, 6)} ${symbol}` : undefined}
            >
              <div className="grid grid-cols-[minmax(0,1fr)_auto] gap-3">
                <input
                  className="field num"
                  inputMode="decimal"
                  aria-invalid={!!errors.amount}
                  value={amountIn}
                  onChange={(e) => setAmountIn(e.target.value.replace(/[^0-9.]/g, ""))}
                  placeholder="0"
                />
                <button
                  type="button"
                  className="btn btn-ghost h-11 px-4 text-[12.5px]"
                  disabled={!balance}
                  onClick={() => balance !== undefined && setAmountIn(formatUnits(balance, decimals!))}
                >
                  Max
                </button>
              </div>
            </Field>

            <Field label="Beneficiary" error={errors.beneficiary} hint="Who can claim the tokens. Leave empty for the connected wallet. Can't be changed later.">
              <input
                className="field num"
                aria-invalid={!!errors.beneficiary}
                value={benIn}
                onChange={(e) => setBenIn(e.target.value)}
                placeholder={address ?? "0x…"}
                spellCheck={false}
              />
            </Field>

            <div>
              <p className="label mb-2">{kind === "lock" ? "Lock for" : "Vest over"}</p>
              <Segmented label="Duration" value={preset} options={PRESETS} onChange={setPreset} touch />
              {preset === "custom" && (
                <div className="mt-3 max-w-[14rem]">
                  <Field label="Days" error={errors.duration}>
                    <input
                      className="field num"
                      inputMode="decimal"
                      aria-invalid={!!errors.duration}
                      value={customDays}
                      onChange={(e) => setCustomDays(e.target.value.replace(/[^0-9.]/g, ""))}
                      placeholder="1 to 1460"
                    />
                  </Field>
                </div>
              )}
              {preset !== "custom" && errors.duration && <p className="mt-1.5 text-[12.5px] text-down">{errors.duration}</p>}
            </div>

            {kind === "vest" && (
              <div className="max-w-[14rem]">
                <Field label="Cliff, in days" error={errors.cliff} hint="Optional. 0 means unlocking starts today.">
                  <input
                    className="field num"
                    inputMode="decimal"
                    aria-invalid={!!errors.cliff}
                    value={cliffDays}
                    onChange={(e) => setCliffDays(e.target.value.replace(/[^0-9.]/g, ""))}
                  />
                </Field>
              </div>
            )}
          </div>
        </section>

        <aside aria-labelledby="h-record" className="glass rounded-[28px] p-6 sm:p-8 lg:col-span-5">
          <h2 id="h-record" className="label mb-6">
            What goes on chain
          </h2>
          <dl className="grid gap-4 text-[14px]">
            <div>
              <dt className="text-text-3">Locks</dt>
              <dd className="num mt-1 text-[22px] leading-tight">
                {amount && isToken ? `${fmt(amount, decimals, 6)} ${symbol}` : "—"}
              </dd>
            </div>
            <div>
              <dt className="text-text-3">{kind === "lock" ? "Unlocks" : "Vests"}</dt>
              <dd className="num mt-1">
                {now === 0 || errors.duration
                  ? "—"
                  : kind === "lock"
                    ? utc(end)
                    : cliff > 0
                      ? `${utc(now)} → ${utc(end)}, nothing before ${utc(now + cliff)}`
                      : `${utc(now)} → ${utc(end)}`}
              </dd>
            </div>
            <div>
              <dt className="text-text-3">Claimable by</dt>
              <dd className="num mt-1">{beneficiary ? (beneficiary === address ? `You, ${short(beneficiary)}` : short(beneficiary)) : "—"}</dd>
            </div>
            {(paysWhype || paysMopsy) && (
              <div>
                <dt className="text-text-3">Holder rewards</dt>
                <dd className="mt-1 text-text-2">
                  This MOPSY launch pays holder rewards in {paysMopsy ? "MOPSY" : "WHYPE"}. Locked tokens keep earning them, and the beneficiary can collect them at any time.
                </dd>
              </div>
            )}
            <div>
              <dt className="text-text-3">Cost</dt>
              <dd className="mt-1 text-text-2">No fee. Network gas for the approval and the lock.</dd>
            </div>
          </dl>

          <div className="mt-8 grid gap-3">
            {!address ? (
              <ConnectButton />
            ) : done ? (
              <Notice title="Locked.">
                It is listed under{" "}
                <Link className="link text-text" href="/portfolio">
                  Portfolio
                </Link>{" "}
                for the beneficiary, and on the token&apos;s page.
              </Notice>
            ) : (
              <>
                {!approved && (
                  <TxButton
                    block
                    primary={ready}
                    disabled={!ready}
                    label={`1. Allow the locker to take ${amount && isToken ? fmt(amount, decimals, 4) : ""} ${symbol}`.replace(/\s+/g, " ")}
                    send={() =>
                      write({ chainId: chain.id, address: token!, abi: erc20Abi, functionName: "approve", args: [TOKEN_LOCKER!, amount!] })
                    }
                    onDone={() => reads.refetch()}
                  />
                )}
                <TxButton
                  block
                  primary={ready && approved}
                  disabled={!ready || !approved}
                  label={`${approved ? "" : "2. "}${kind === "lock" ? "Lock" : "Create vesting"}`}
                  send={send}
                  onDone={() => setDone(true)}
                />
              </>
            )}
            {TOKEN_LOCKER && (
              <p className="text-[12.5px] text-text-3">
                Locker contract{" "}
                <a className="link num" href={explorer("address", TOKEN_LOCKER)} target="_blank" rel="noopener noreferrer">
                  {short(TOKEN_LOCKER)}
                </a>
                . Tokens that take a fee on transfer are recorded at the amount that arrives.
              </p>
            )}
          </div>
        </aside>
      </div>
    </div>
  );
}
