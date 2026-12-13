/** The exact holder-reward rules, as LaunchToken and FairLaunchHook enforce them (docs/REWARDS.md has the detail). */
export function RewardRules({ quote = "the quote asset", upgradeable = true }: { quote?: string; upgradeable?: boolean }) {
  return (
    <details className="group mt-5 rounded-2xl border border-line px-4 py-3 text-[13.5px] text-text-2">
      <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-3 text-text">
        How holder rewards work
        <span aria-hidden className="text-text-3 transition-transform group-open:rotate-45">
          +
        </span>
      </summary>
      <ul className="mt-2 mb-1 list-disc space-y-2 pl-5 marker:text-text-3">
        <li>
          On every fee-paying trade, the holder share of the fee is paid out in {quote} over the next hour, to everyone
          holding during that hour, pro rata to balance and time held. A new fee extends the payout with what is still
          left. Holding briefly earns briefly; tokens borrowed for a single trade earn nothing.
        </li>
        <li>
          Pool reserves, locked liquidity, tokens the creator locked at launch, the burn address and the token contract itself never earn. Any other address does,
          including contracts that may never claim, such as other trading pools or exchange wallets. Their share stays in
          the token contract; it is not passed on to other holders.
        </li>
        <li>
          The holder share goes to the creator wallet instead when almost nothing is held outside the pool (under 0.0001%
          of supply) at the time of the trade. If holders later drop below that, the payout pauses and resumes once
          someone holds again; nothing is lost.
        </li>
        <li>
          Rewards already paid out stay with the address that earned them; selling or moving tokens stops further
          earning but does not move what was earned. Claiming is yours to do, any time.
        </li>
        {upgradeable && (
        <li>
          {quote} is an upgradeable proxy: its issuer&apos;s upgrade admin, not MOPSY, can replace its code. If an upgrade ever
          blocks or changes transfers, claims and fee payouts can stop working, and MOPSY cannot override that.
        </li>
        )}
      </ul>
    </details>
  );
}
