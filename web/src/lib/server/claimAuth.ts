// The attester: decides whether to authorize a social fee claim and signs the EIP-712 message SocialFeeVault checks.
// Chain reads and the signer are passed in, so every refusal is unit-tested (scripts/social.test.mjs).
// What the signature binds (and the vault enforces): chain id and vault (domain), provider, user id, the wallet that
// must send the claim, the account's next nonce (single use) and a deadline at most 15 minutes ahead.
import { getAddress, isAddress, isHex, type Address, type Hex } from "viem";
import { AUTH_TTL_SECONDS, claimProofMessage, PROOF_MAX_AGE_SECONDS, PROVIDERS, type ProviderName } from "../social.ts";

export const CLAIM_TYPES = {
  Claim: [
    { name: "provider", type: "uint8" },
    { name: "userId", type: "uint64" },
    { name: "to", type: "address" },
    { name: "nonce", type: "uint64" },
    { name: "deadline", type: "uint64" },
  ],
} as const;

export const claimDomain = (chainId: number, vault: Address) => ({ name: "MOPSY Social Fees", version: "1", chainId, verifyingContract: vault }) as const;

export type ClaimDeps = {
  chainId: number;
  vault: () => Promise<Address>;
  /** EOA, ERC-1271 or ERC-6492: viem's publicClient.verifyMessage. */
  verifyWallet: (wallet: Address, message: string, signature: Hex) => Promise<boolean>;
  state: (vault: Address, provider: number, userId: bigint) => Promise<{ claimable: bigint; nonce: bigint; paused: boolean; attester: Address; chainTime: bigint }>;
  signer: { address: Address; sign: (typed: { domain: ReturnType<typeof claimDomain>; message: Record<string, unknown> }) => Promise<Hex> };
  now: number;
};

export type ClaimAuth =
  | { ok: true; provider: number; userId: string; to: Address; nonce: string; deadline: string; amount: string; signature: Hex }
  | { ok: false; status: number; error: string };

export async function authorizeClaim(
  session: { provider: ProviderName; id: string } | undefined,
  body: { wallet?: unknown; issuedAt?: unknown; signature?: unknown },
  d: ClaimDeps,
): Promise<ClaimAuth> {
  if (!session) return { ok: false, status: 401, error: "Sign in with the account first." };
  const { wallet, issuedAt, signature } = body;
  if (typeof wallet !== "string" || !isAddress(wallet)) return { ok: false, status: 400, error: "Connect the wallet to be paid." };
  if (typeof issuedAt !== "number" || !Number.isInteger(issuedAt)) return { ok: false, status: 400, error: "The wallet proof is malformed." };
  if (issuedAt > d.now + 60 || d.now - issuedAt > PROOF_MAX_AGE_SECONDS) return { ok: false, status: 400, error: "The wallet proof expired. Sign again." };
  if (typeof signature !== "string" || !isHex(signature)) return { ok: false, status: 400, error: "The wallet proof is malformed." };
  const to = getAddress(wallet);
  const provider = PROVIDERS[session.provider];
  const userId = BigInt(session.id);

  let vault: Address;
  try {
    vault = await d.vault();
  } catch {
    return { ok: false, status: 503, error: "Couldn't read the chain. Try again." };
  }
  const message = claimProofMessage({ provider: session.provider, userId: session.id, wallet: to, chainId: d.chainId, vault, issuedAt });
  let walletOk = false;
  try {
    walletOk = await d.verifyWallet(to, message, signature);
  } catch {
    walletOk = false;
  }
  if (!walletOk) return { ok: false, status: 401, error: "That signature isn't from the connected wallet." };

  let s: Awaited<ReturnType<ClaimDeps["state"]>>;
  try {
    s = await d.state(vault, provider, userId);
  } catch {
    return { ok: false, status: 503, error: "Couldn't read the chain. Try again." };
  }
  if (s.paused) return { ok: false, status: 423, error: "Claims are paused for now. Your balance stays yours and claimable once they resume." };
  if (getAddress(s.attester) !== getAddress(d.signer.address)) return { ok: false, status: 503, error: "Claims are being reconfigured. Try again later." };
  if (s.claimable === 0n) return { ok: false, status: 409, error: "Nothing to claim for this account yet." };

  const deadline = s.chainTime + BigInt(AUTH_TTL_SECONDS); // chain time, not this server's clock
  const msg = { provider, userId, to, nonce: s.nonce, deadline };
  const sig = await d.signer.sign({ domain: claimDomain(d.chainId, vault), message: msg });
  return { ok: true, provider, userId: session.id, to, nonce: s.nonce.toString(), deadline: deadline.toString(), amount: s.claimable.toString(), signature: sig };
}
