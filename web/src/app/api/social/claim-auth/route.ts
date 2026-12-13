/**
 * POST { wallet, issuedAt, signature, market? }: the signed-in account's owner asks for a claim authorization for a wallet
 * they proved is theirs. Returns the attester's EIP-712 signature; the wallet then sends SocialFeeVault.claim itself.
 * ATTESTER_PRIVATE_KEY is server-only and never leaves this process. `market: "v3"` claims from the MOPSY-pairs vault
 * (FairLaunchFactoryV3.socialVault, paid in MOPSY); anything else from the V2 vault, as before.
 */
import { privateKeyToAccount } from "viem/accounts";
import { isHex, type Address, type Hex } from "viem";
import { FACTORY_V3, chain } from "@/lib/chain";
import { fairLaunchFactoryAbi, socialFeeVaultAbi } from "@/lib/abi";
import { authorizeClaim, CLAIM_TYPES } from "@/lib/server/claimAuth";
import { clientIp, factoryAddress, json, limit, LIMITS, logStoreError, now, sameOrigin, server, session, socialReady } from "@/lib/server/http";

export async function POST(request: Request) {
  const ready = socialReady();
  if (!ready.ok) return json(503, { error: ready.error });
  if (!sameOrigin(request)) return json(403, { error: "Claims come from this site only." });
  const key = process.env.ATTESTER_PRIVATE_KEY;
  if (!key || !isHex(key) || key.length !== 66) return json(503, { error: "Claims aren't set up on this site yet." });
  // Only signed-in accounts spend the budget, keyed by account and by IP, so anonymous floods can't lock claims.
  let who;
  try {
    who = await session(request);
  } catch (e) {
    logStoreError("session check", e);
    return json(503, { error: "Sign-in can't be checked right now. Try again in a moment." });
  }
  if (!who) return json(401, { error: "Sign in with the account first." });
  const limited = await limit(LIMITS.claim(`${who.provider}:${who.id}`, clientIp(request)), "Too many attempts. Try again later.");
  if (limited) return limited;
  let body: Record<string, unknown>;
  try {
    body = await request.json();
  } catch {
    return json(400, { error: "Send JSON." });
  }

  const account = privateKeyToAccount(key as Hex);
  const v3 = body.market === "v3";
  if (v3 && !FACTORY_V3) return json(400, { error: "MOPSY pairs are not live yet." });
  const factory = v3 ? FACTORY_V3! : factoryAddress!;
  const r = await authorizeClaim(who, body, {
    chainId: chain.id,
    now: now(),
    vault: () => server.readContract({ address: factory, abi: fairLaunchFactoryAbi, functionName: "socialVault" }),
    verifyWallet: (wallet, message, signature) => server.verifyMessage({ address: wallet, message, signature }),
    state: async (vault: Address, provider: number, userId: bigint) => {
      const c = { address: vault, abi: socialFeeVaultAbi } as const;
      const [claimable, acct, paused, attester, block] = await Promise.all([
        server.readContract({ ...c, functionName: "claimable", args: [provider, userId] }),
        server.readContract({ ...c, functionName: "account", args: [provider, userId] }),
        server.readContract({ ...c, functionName: "claimsPaused" }),
        server.readContract({ ...c, functionName: "attester" }),
        server.getBlock(),
      ]);
      return { claimable, nonce: BigInt(acct[2]), paused, attester, chainTime: block.timestamp };
    },
    signer: {
      address: account.address,
      sign: ({ domain, message }) => account.signTypedData({ domain, types: CLAIM_TYPES, primaryType: "Claim", message: message as never }),
    },
  });
  return r.ok ? json(200, r) : json(r.status, { error: r.error });
}
