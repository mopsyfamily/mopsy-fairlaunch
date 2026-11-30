/** The exact holder-reward rules, as LaunchToken and FairLaunchHook enforce them (docs/REWARDS.md has the detail). */
export function RewardRules({ quote = "the quote asset" }: { quote?: string }) {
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
          On every fee-paying trade, the holder share of the fee is credited in {quote} to whoever holds the token at that
          moment, pro rata to balance. Buyers never earn from their own buy.
        </li>
        <li>
          Pool reserves, locked liquidity, vesting allocations and the burn address never earn. Any other address does,
          including contracts that may never claim, such as other trading pools or exchange wallets. Their share stays in
          the token contract; it is not passed on to other holders.
        </li>
        <li>
          The holder share goes to the fee recipient instead when almost nothing is held outside the pool (under 0.0001%
          of supply), and for trades routed so that the PoolManager is mid-settlement (some multi-hop or aggregator
          routes). That stops a trader from borrowing the pool&apos;s own reserves to collect their own fee. It does not stop
          tokens borrowed elsewhere (another trading pool or a lending market): for one transaction, a large borrower counts
          as a large holder and can win back most of the holder share of their own fee.
        </li>
        <li>
          Rewards stay with the address that held when they were credited; selling or moving tokens later does not move
          them. Claiming is yours to do, any time.
        </li>
        <li>
          {quote} is an upgradeable token controlled by its issuer. If it ever blocks or changes transfers, claims and fee
          payouts can stop working, and MOPSY cannot override that.
        </li>
      </ul>
    </details>
  );
}
