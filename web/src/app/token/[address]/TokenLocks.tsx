"use client";

import Link from "next/link";
import type { Address } from "viem";
import { Notice } from "@/components/ui";
import { TOKEN_LOCKER, explorer } from "@/lib/chain";
import { lockerVested, useLockerLocks } from "@/lib/locker";
import { date, fmt, short } from "@/lib/mopsy";

/** Locks of this token made with the standalone locker: anyone's, before or after launch. */
export function TokenLocks({ token, symbol, now }: { token: Address; symbol: string; now: number }) {
  const { locks, isLoading, error } = useLockerLocks({ token });
  const open = locks.filter((l) => l.claimed < l.total);
  const locked = open.reduce((s, l) => s + (l.total - lockerVested(l, now)), 0n);
  return (
    <section data-panel className="glass rounded-[28px] p-6 sm:p-8" aria-labelledby="h-token-locks">
      <p className="label">Token locks</p>
      <div className="mt-2 flex flex-wrap items-baseline justify-between gap-3">
        <h2 id="h-token-locks" className="display text-[34px] leading-tight">
          {locks.length === 0 ? "Nothing locked with the Locker." : `${fmt(locked, 18, 2)} ${symbol} still locked.`}
        </h2>
        <Link href={`/locker?token=${token}`} className="btn btn-ghost h-11 px-5 text-[12.5px]">
          Lock {symbol}
        </Link>
      </div>
      <div className="mt-5">
        {!TOKEN_LOCKER ? (
          <p className="text-[13.5px] text-text-3">The Locker isn&apos;t deployed yet. Locks made with it will be listed here.</p>
        ) : error ? (
          <Notice title="Locks could not be read." tone="error">
            {error.message.split("\n")[0]}. Retrying automatically.
          </Notice>
        ) : isLoading ? (
          <p className="text-[13.5px] text-text-3">Reading the locker…</p>
        ) : locks.length === 0 ? (
          <p className="text-[13.5px] text-text-3">Anyone holding {symbol} can lock or vest it, for themselves or someone else.</p>
        ) : (
          <ul className="divide-y divide-line text-[13.5px]">
            {locks.map((l) => {
              const plain = l.cliff === l.end;
              const vested = lockerVested(l, now);
              const progress = l.total > 0n ? Number((vested * 1000n) / l.total) / 10 : 0;
              return (
                <li key={l.id.toString()} className="grid gap-1 py-3 sm:grid-cols-[1fr_auto] sm:items-center sm:gap-4">
                  <p className="num">
                    <span className="text-text">
                      {fmt(l.total, 18, 2)} {symbol}
                    </span>{" "}
                    <span className="text-text-3">
                      {plain ? `until ${date(l.end)}` : `vesting ${date(l.start)} → ${date(l.end)} · ${progress}% vested`} · for{" "}
                    </span>
                    <a className="link" href={explorer("address", l.beneficiary)} target="_blank" rel="noopener noreferrer">
                      {short(l.beneficiary)}
                    </a>
                  </p>
                  <a className="link num text-[12.5px] text-text-2" href={explorer("address", l.lock)} target="_blank" rel="noopener noreferrer">
                    Lock {short(l.lock)}
                  </a>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </section>
  );
}
