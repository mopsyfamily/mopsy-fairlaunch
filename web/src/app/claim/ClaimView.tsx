"use client";

import { useSearchParams } from "next/navigation";
import Link from "next/link";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { encodeAbiParameters, keccak256, type Address, type Hash } from "viem";
import { useAccount, usePublicClient, useReadContract, useReadContracts, useSignMessage } from "wagmi";
import { Addr, Figure, Notice, NotDeployed, PageHead, Skeleton, TxButton } from "@/components/ui";
import { ConnectButton } from "@/components/Wallet";
import { fairLaunchFactoryAbi, socialFeeVaultAbi, socialFeeVaultV3Abi } from "@/lib/abi";
import { blockAt } from "@/lib/blockAt";
import { chain, explorer, FACTORIES, FACTORY, FACTORY_V3, type Market } from "@/lib/chain";
import { strictReads, useAllLaunches, useWrite } from "@/lib/hooks";
import { date, fmt } from "@/lib/mopsy";
import { claimProofMessage, PROVIDER_LABEL, providerNames, PROVIDERS, SIGNIN_ERRORS, type ProviderName } from "@/lib/social";

type SessionInfo = {
  ready: boolean;
  claims?: boolean; // false on a sign-in preview: sign-in works, claims don't
  notice?: string;
  providers: Record<ProviderName, boolean>;
  session: { provider: ProviderName; id: string; login: string } | null;
};

const accountKey = (provider: number, id: bigint) => keccak256(encodeAbiParameters([{ type: "uint8" }, { type: "uint64" }], [provider, id]));

export default function ClaimView() {
  const code = useSearchParams().get("error");
  const error = code ? (Object.hasOwn(SIGNIN_ERRORS, code) ? SIGNIN_ERRORS[code] : SIGNIN_ERRORS.failed) : undefined;
  const queries = useQueryClient();
  const info = useQuery({
    queryKey: ["social-session"],
    queryFn: async (): Promise<SessionInfo> => {
      const r = await fetch("/api/social/session", { cache: "no-store" });
      if (!r.ok) throw new Error("Couldn't reach this site's server.");
      return r.json();
    },
  });
  const s = info.data?.session ?? undefined;

  const head = (
    <PageHead
      kicker="Social fees"
      title="Claim what a launch sent you."
      dek={`Creators can send part of their trading fees to a ${providerNames()} account. The fees wait in the MOPSY social vault until the account's owner signs in and claims them to a wallet.`}
    />
  );

  const signOut = async () => {
    await fetch("/api/social/session", { method: "DELETE" });
    queries.invalidateQueries({ queryKey: ["social-session"] });
  };
  let body: React.ReactNode;
  if (info.isLoading) body = <Skeleton rows={2} />;
  else if (info.error || !info.data) body = <Notice title="This site's server couldn't be reached." tone="error">Try again in a moment.</Notice>;
  else if (!info.data.ready) body = FACTORY ? <Notice title="Claims aren't open on this site yet.">{info.data.notice}</Notice> : <NotDeployed />;
  else if (!s) body = <SignIn providers={info.data.providers} />;
  else if (!info.data.claims || !FACTORY) body = <SignedInOnly session={s} onSignOut={signOut} />;
  else
    body = (
      <>
        <Account session={s} onSignOut={signOut} market="v2" />
        {/* MOPSY pairs pay their social share from their own vault, in MOPSY. */}
        {FACTORY_V3 && <Account session={s} onSignOut={signOut} market="v3" />}
      </>
    );

  return (
    <>
      {head}
      {error && (
        <div className="mb-8">
          <Notice title="Sign-in didn't complete." tone="error">
            {error}
          </Notice>
        </div>
      )}
      {body}
      <EdgeCases />
    </>
  );
}

function SignIn({ providers }: { providers: Record<ProviderName, boolean> }) {
  return (
    <section className="glass max-w-2xl rounded-3xl p-6 md:p-8">
      <h2 className="display text-[30px]">Sign in with the account that was named.</h2>
      <p className="mt-3 text-[14.5px] text-text-2">
        MOPSY asks only for your public profile, to read the account&apos;s numeric id. It never posts, reads messages or keeps a token. Then you prove a
        wallet with a free signature and claim to it.
      </p>
      <div className="mt-6 flex flex-wrap gap-3">
        {(["github", "x"] as const).map((p) =>
          providers[p] ? (
            <a key={p} className="btn btn-primary" href={`/api/social/oauth/${p}`}>
              Sign in with {PROVIDER_LABEL[p]}
            </a>
          ) : (
            <span key={p} className="btn btn-ghost" aria-disabled="true" title={`${PROVIDER_LABEL[p]} sign-in isn't set up on this site yet.`}>
              {PROVIDER_LABEL[p]} isn&apos;t available yet
            </span>
          ),
        )}
      </div>
    </section>
  );
}

/** A sign-in preview: the account is real, but this site has no claims open. */
function SignedInOnly({ session, onSignOut }: { session: NonNullable<SessionInfo["session"]>; onSignOut: () => void }) {
  return (
    <section className="glass max-w-2xl rounded-3xl p-6 md:p-8">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <p className="label">Signed in</p>
          <p className="mt-2 text-[18px]">
            {PROVIDER_LABEL[session.provider]} @{session.login} <span className="num text-[14px] text-text-3">· user id {session.id}</span>
          </p>
        </div>
        <button type="button" className="btn btn-ghost" onClick={onSignOut}>
          Sign out
        </button>
      </div>
      <div className="mt-6">
        <Notice title="Sign-in check only.">Claims aren&apos;t open on this site, so there is nothing to claim here.</Notice>
      </div>
    </section>
  );
}

function Account({ session, onSignOut, market }: { session: NonNullable<SessionInfo["session"]>; onSignOut: () => void; market: Market }) {
  const v3 = market === "v3";
  const sym = v3 ? "MOPSY" : "WHYPE";
  const { address } = useAccount();
  const client = usePublicClient();
  const write = useWrite();
  const { signMessageAsync } = useSignMessage();
  const provider = PROVIDERS[session.provider];
  const userId = BigInt(session.id);
  const key = accountKey(provider, userId);

  const vaultQ = useReadContract({ address: FACTORIES[market], abi: fairLaunchFactoryAbi, functionName: "socialVault", query: { enabled: !!FACTORIES[market], staleTime: Infinity } });
  const vault = vaultQ.data as Address | undefined;
  const reads = useReadContracts({
    contracts: vault
      ? ([
          { address: vault, abi: socialFeeVaultAbi, functionName: "account", args: [provider, userId] },
          { address: vault, abi: socialFeeVaultAbi, functionName: "claimsPaused" },
          { address: vault, abi: socialFeeVaultAbi, functionName: "claimableNow", args: [provider, userId] },
        ] as const)
      : [],
    query: { enabled: !!vault, select: strictReads, refetchInterval: 15_000 },
  });
  const [acct, paused, payableNow] = (reads.data?.map((r) => r.result) ?? []) as [
    readonly [bigint, bigint, bigint] | undefined,
    boolean | undefined,
    bigint | undefined,
  ];
  // V3's claim-window floor is set at deployment (V2's is a fixed 10 WHYPE).
  const { data: windowFloor } = useReadContract({ address: vault, abi: socialFeeVaultV3Abi, functionName: "windowFloor", query: { enabled: v3 && !!vault, staleTime: Infinity } });
  const floorText = v3 ? (windowFloor !== undefined ? `${fmt(windowFloor, 18, 0)} MOPSY` : "its MOPSY floor") : "10 WHYPE";
  const claimable = acct ? acct[0] - acct[1] : undefined;
  // The vault's outflow limit: all claims together pay at most 20% of what it owes per rolling 24 hours (10 WHYPE minimum).
  const limited = claimable !== undefined && payableNow !== undefined && payableNow < claimable;

  const all = useAllLaunches();
  const rows = all.rows.filter((r) => r.market === market);
  const paying = rows.filter((r) => r.launch.shareKind === provider && r.launch.shareSocialId === userId);
  const first = rows.length ? rows[rows.length - 1] : undefined;

  const history = useQuery({
    queryKey: ["social-history", vault, key, acct?.[0].toString(), acct?.[1].toString()],
    enabled: !!client && !!vault && !!first,
    queryFn: async () => {
      const head = await client!.getBlock();
      // The vault can have no events before the first launch.
      const from = await blockAt(async (n) => (await client!.getBlock({ blockNumber: n })).timestamp, first!.launch.launchedAt, head.number, head.timestamp);
      const [claims, credits] = await Promise.all([
        client!.getContractEvents({ address: vault!, abi: socialFeeVaultAbi, eventName: "Claimed", args: { account: key }, fromBlock: from, toBlock: head.number }),
        client!.getContractEvents({ address: vault!, abi: socialFeeVaultAbi, eventName: "Credited", args: { account: key }, fromBlock: from, toBlock: head.number }),
      ]);
      return { claims: claims.reverse(), credits: credits.length, creditedTotal: credits.reduce((t, c) => t + (c.args.amount ?? 0n), 0n) };
    },
  });

  async function claim(): Promise<Hash> {
    const issuedAt = Math.floor(Date.now() / 1000);
    const message = claimProofMessage({ provider: session.provider, userId: session.id, wallet: address!, chainId: chain.id, vault: vault!, issuedAt });
    const signature = await signMessageAsync({ message });
    const r = await fetch("/api/social/claim-auth", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ wallet: address, issuedAt, signature, market }),
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error ?? "The claim couldn't be authorized. Try again.");
    return write({ chainId: chain.id, address: vault!, abi: socialFeeVaultAbi, functionName: "claim", args: [j.provider, BigInt(j.userId), BigInt(j.deadline), j.signature] });
  }

  return (
    <div className={`space-y-8${v3 ? " mt-10" : ""}`}>
      <section className="glass rounded-3xl p-6 md:p-8">
        {v3 ? (
          <div>
            <p className="label">MOPSY pairs</p>
            <p className="mt-2 text-[18px]">Fees from launches paired with MOPSY, paid in MOPSY from their own vault.</p>
          </div>
        ) : (
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <p className="label">Signed in</p>
            <p className="mt-2 text-[18px]">
              {PROVIDER_LABEL[session.provider]} @{session.login} <span className="num text-[14px] text-text-3">· user id {session.id}</span>
            </p>
          </div>
          <button type="button" className="btn" onClick={onSignOut}>
            Sign out
          </button>
        </div>
        )}
        {reads.error || vaultQ.error ? (
          <p className="mt-6 text-[13px] text-down">Couldn&apos;t read the vault right now. Retrying.</p>
        ) : (
          <dl className="mt-6 grid gap-6 sm:grid-cols-3">
            <Figure label={`Claimable · ${sym}`} value={claimable === undefined ? "…" : fmt(claimable, 18, 6)} tone="copper" />
            <Figure label="Received in total" value={acct ? fmt(acct[0], 18, 6) : "…"} note={`from ${paying.length} ${paying.length === 1 ? "launch" : "launches"}`} />
            <Figure label="Claimed so far" value={acct ? fmt(acct[1], 18, 6) : "…"} note={acct ? `${acct[2].toString()} ${acct[2] === 1n ? "claim" : "claims"}` : undefined} />
          </dl>
        )}
        <div className="mt-6 grid gap-3">
          {paused ? (
            <Notice title="Claims are paused.">Claims are on hold for now. Balances keep accruing and stay yours; claim once they resume.</Notice>
          ) : !address ? (
            <div>
              <p className="mb-3 text-[13.5px] text-text-2">Connect the wallet the fees should go to.</p>
              <ConnectButton />
            </div>
          ) : (
            <>
              <p className="text-[13.5px] text-text-2">
                Pays to <Addr a={address} />. You sign a free message proving the wallet is yours, then send the claim from it. The authorization works
                once, for this wallet only, and expires within 10 minutes.
              </p>
              {limited && (
                <Notice title={payableNow === 0n ? "The 24-hour payout limit is reached." : "This claim pays part of your balance."}>
                  To limit the damage of a leaked signing key, the vault pays out at most 20% of what it owes all accounts in any 24 hours (or {floorText}, if that is more).{" "}
                  {payableNow === 0n
                    ? "Your balance stays yours; claim again later."
                    : `A claim now pays ${fmt(payableNow!, 18, 6)} ${sym}; the rest stays yours to claim in a later transaction.`}
                </Notice>
              )}
              <TxButton primary label="Claim to this wallet" disabled={!claimable || payableNow === 0n || !vault} send={claim} onDone={() => reads.refetch()} />
            </>
          )}
        </div>
      </section>

      {paying.length > 0 && (
        <section>
          <h2 className="label mb-4">
            {v3 ? "MOPSY pairs · " : ""}Launches paying this account · {paying.length}
          </h2>
          <ul className="grid gap-2 text-[14px]">
            {paying.map((r) => (
              <li key={r.key}>
                <Link className="link" href={`/token/${r.launch.token}`}>
                  {r.name ?? r.symbol ?? r.launch.token}
                </Link>{" "}
                <span className="text-text-3">· {r.launch.shareBps / 100}% of the creator side · since {date(r.launch.launchedAt)}</span>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section>
        <h2 className="label mb-4">{v3 ? "MOPSY pairs · claim history" : "Claim history"}</h2>
        {history.isLoading ? (
          <Skeleton rows={2} />
        ) : history.error ? (
          <p className="text-[13px] text-text-3">The history couldn&apos;t be read right now; balances above are live.</p>
        ) : !history.data?.claims.length ? (
          <p className="text-[13.5px] text-text-3">No claims yet.</p>
        ) : (
          <ul className="grid gap-2 text-[13.5px]">
            {history.data.claims.map((c) => (
              <li key={c.transactionHash} className="num flex flex-wrap gap-x-4">
                <span>
                  {fmt(c.args.amount, 18, 6)} {sym}
                </span>
                <span className="text-text-3">to</span> <Addr a={c.args.to!} />
                <a className="link text-text-2" href={explorer("tx", c.transactionHash!)} target="_blank" rel="noreferrer">
                  transaction
                </a>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

function EdgeCases() {
  return (
    <section className="mt-16 max-w-[68ch] border-t border-line pt-8 text-[14px] text-text-2">
      <h2 className="label mb-4">If the account changed</h2>
      <dl className="grid gap-4">
        <div>
          <dt className="text-text">Renamed</dt>
          <dd>Fees follow the account&apos;s numeric id, not its name. Sign in as you normally do and claim.</dd>
        </div>
        <div>
          <dt className="text-text">Your old name now belongs to someone else</dt>
          <dd>They can&apos;t claim your fees: their account has a different id.</dd>
        </div>
        <div>
          <dt className="text-text">Suspended, locked or deleted</dt>
          <dd>
            Claiming needs a working sign-in with the provider. Until then the balance stays in the vault: it doesn&apos;t expire, and nobody, MOPSY
            included, can move it anywhere else. If the provider restores the account, you can claim.
          </dd>
        </div>
        <div>
          <dt className="text-text">{providerNames()} is down</dt>
          <dd>Try again later. Nothing is lost while you wait.</dd>
        </div>
      </dl>
    </section>
  );
}
