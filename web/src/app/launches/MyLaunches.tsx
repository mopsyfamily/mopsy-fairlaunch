"use client";

import Link from "next/link";
import { useAccount } from "wagmi";
import { LaunchTable } from "@/components/LaunchTable";
import { NotDeployed, Notice } from "@/components/ui";
import { ConnectButton } from "@/components/Wallet";
import { useAllLaunches } from "@/lib/hooks";

export default function MyLaunches() {
  const { address } = useAccount();
  const { rows, deployed, isLoading, error } = useAllLaunches();

  if (!deployed) return <NotDeployed />;
  if (!address)
    return (
      <Notice title="Connect a wallet to see your launches.">
        <div className="mt-4">
          <ConnectButton />
        </div>
      </Notice>
    );
  if (error)
    return (
      <Notice title="The ledger could not be read." tone="error">
        {error.message.split("\n")[0]}. Reload to try again.
      </Notice>
    );
  if (isLoading) return <p className="py-8 text-ink-3">Reading launches from Elysium…</p>;

  const me = address.toLowerCase();
  const created = rows.filter((r) => r.launch.creator.toLowerCase() === me);
  const paying = rows.filter((r) => r.launch.feeRecipient.toLowerCase() === me && r.launch.creator.toLowerCase() !== me);

  return (
    <div className="space-y-16">
      <section>
        <h2 className="label mb-3 border-t border-rule-strong pt-4">Created by you · {created.length}</h2>
        {created.length ? (
          <LaunchTable rows={created} caption="Launches you created" />
        ) : (
          <Notice title="You have not launched anything yet.">
            <Link className="link" href="/create">
              Create a launch
            </Link>{" "}
            and it will be listed here as soon as the transaction confirms.
          </Notice>
        )}
      </section>
      {paying.length > 0 && (
        <section>
          <h2 className="label mb-3 border-t border-rule-strong pt-4">Paying fees to you · {paying.length}</h2>
          <LaunchTable rows={paying} caption="Launches that pay fees to you" />
        </section>
      )}
      {created.length > 0 && (
        <p className="max-w-[62ch] text-[13.5px] text-ink-3">
          Trading fees and LP fees are collected from each token&apos;s page. Both actions are open to anyone and always pay
          the fee recipient recorded at launch.
        </p>
      )}
    </div>
  );
}
