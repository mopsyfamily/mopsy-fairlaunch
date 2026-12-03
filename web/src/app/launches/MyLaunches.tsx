"use client";

import Link from "next/link";
import { useAccount } from "wagmi";
import { LaunchCard } from "@/components/LaunchCard";
import { NotDeployed, Notice, PageHead, Skeleton } from "@/components/ui";
import { ConnectButton } from "@/components/Wallet";
import { useAllLaunches } from "@/lib/hooks";

export default function MyLaunches() {
  const { address } = useAccount();
  const { rows, deployed, isLoading, error } = useAllLaunches();

  const head = (
    <PageHead kicker="My launches" title="What you started." dek="Launches created by the connected wallet, and launches that send their fees to it.">
      <Link href="/create" className="btn btn-primary">
        Create a launch
      </Link>
    </PageHead>
  );

  let body: React.ReactNode;
  if (!deployed) body = <NotDeployed />;
  else if (!address)
    body = (
      <Notice title="Connect a wallet to see your launches.">
        <div className="mt-5">
          <ConnectButton />
        </div>
      </Notice>
    );
  else if (error)
    body = (
      <Notice title="The ledger could not be read." tone="error">
        {error.message.split("\n")[0]}. Retrying automatically.
      </Notice>
    );
  else if (isLoading) body = <Skeleton rows={3} />;
  else {
    const me = address.toLowerCase();
    const created = rows.filter((r) => r.launch.creator.toLowerCase() === me);
    const paying = rows.filter((r) => r.launch.feeRecipient.toLowerCase() === me && r.launch.creator.toLowerCase() !== me);
    body = (
      <div className="space-y-14">
        <section aria-labelledby="h-created">
          <h2 id="h-created" className="label mb-4">
            Created by you · {created.length}
          </h2>
          {created.length ? (
            <div className="grid gap-5 md:grid-cols-2 xl:grid-cols-3">
              {created.map((r) => (
                <LaunchCard key={r.id} r={r} />
              ))}
            </div>
          ) : (
            <Notice title="You have not launched anything yet.">
              <Link className="link text-text" href="/create">
                Create a launch
              </Link>{" "}
              and it is listed here as soon as the transaction confirms.
            </Notice>
          )}
        </section>
        {paying.length > 0 && (
          <section aria-labelledby="h-paying">
            <h2 id="h-paying" className="label mb-4">
              Paying fees to you · {paying.length}
            </h2>
            <div className="grid gap-5 md:grid-cols-2 xl:grid-cols-3">
              {paying.map((r) => (
                <LaunchCard key={r.id} r={r} />
              ))}
            </div>
          </section>
        )}
        {created.length > 0 && (
          <p className="max-w-[62ch] text-[13.5px] text-text-3">
            Trading fees are sent on from each token&apos;s page: anyone can do it, and it always pays the destinations recorded at
            launch. The 1% pool fee is MOPSY&apos;s and is not paid to creators.
          </p>
        )}
      </div>
    );
  }

  return (
    <>
      {head}
      {body}
    </>
  );
}
