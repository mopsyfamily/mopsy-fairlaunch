// Social fee recipients (GitHub, X): shared by the browser and the server. No secrets here; the server half
// (sessions, OAuth, the attester) lives in src/lib/server/. Accounts are always the provider's numeric user id;
// handles are only how a person names one, and can change hands.

export const PROVIDERS = { github: 1, x: 2 } as const;
export type ProviderName = keyof typeof PROVIDERS;
export type ProviderId = (typeof PROVIDERS)[ProviderName];
export const PROVIDER_LABEL: Record<ProviderName, string> = { github: "GitHub", x: "X" };
export const providerName = (id: number): ProviderName | undefined =>
  id === PROVIDERS.github ? "github" : id === PROVIDERS.x ? "x" : undefined;
export const isProvider = (v: unknown): v is ProviderName => v === "github" || v === "x";

/**
 * X recipients and X sign-in stay off until NEXT_PUBLIC_SOCIAL_X=1 (after X API credentials and a live test). The
 * contracts keep X support, so turning it on needs no redeploy.
 */
export const X_ENABLED = process.env.NEXT_PUBLIC_SOCIAL_X === "1";
export const enabledProviders = (xEnabled = X_ENABLED): ProviderName[] => (xEnabled ? ["github", "x"] : ["github"]);
/** "GitHub", or "GitHub or X" once X is on: for interface text, so it never names a provider that is off. */
export const providerNames = (xEnabled = X_ENABLED) => enabledProviders(xEnabled).map((p) => PROVIDER_LABEL[p]).join(" or ");

/** Sign-in failures the claim page may show, by code: the URL carries only the code, never text. */
export const SIGNIN_ERRORS: Record<string, string> = {
  cancelled: "The sign-in was cancelled or refused.",
  expired: "The sign-in expired or didn't start here. Try again.",
  unavailable: "Sign-in with this provider isn't set up on this site yet.",
  refused: "The provider refused the sign-in. Try again.",
  restricted: "The provider says this account is restricted or suspended.",
  organization: "Only personal GitHub accounts can claim.",
  unreachable: "Couldn't reach the provider. Try again.",
  failed: "Sign-in didn't complete. Try again.",
};

/** SocialFeeVault.MAX_AUTH_TTL is 15 minutes; the server asks for less, so clock skew never pushes it over. */
export const AUTH_TTL_SECONDS = 10 * 60;
/** A wallet proof is accepted for this long after it was signed. */
export const PROOF_MAX_AGE_SECONDS = 5 * 60;

const GITHUB_LOGIN = /^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$/;
const X_USERNAME = /^[A-Za-z0-9_]{1,15}$/;

/**
 * A handle as people paste it: "@name", "name", or a profile URL (github.com/name, x.com/name, twitter.com/name).
 * Returns the bare handle, or undefined if it cannot be one.
 */
export function normalizeHandle(provider: ProviderName, raw: string): string | undefined {
  let h = raw.trim();
  const hosts = provider === "github" ? ["github.com", "www.github.com"] : ["x.com", "www.x.com", "twitter.com", "www.twitter.com", "mobile.twitter.com"];
  if (/^https?:\/\//i.test(h) || hosts.some((d) => h.toLowerCase().startsWith(`${d}/`))) {
    try {
      const url = new URL(/^https?:\/\//i.test(h) ? h : `https://${h}`);
      if (!hosts.includes(url.hostname.toLowerCase())) return undefined;
      h = url.pathname.split("/").filter(Boolean)[0] ?? "";
    } catch {
      return undefined;
    }
  }
  h = h.replace(/^@/, "");
  return (provider === "github" ? GITHUB_LOGIN : X_USERNAME).test(h) ? h : undefined;
}

/** Numeric user ids fit SocialFeeVault's uint64; anything else is refused before it reaches a transaction. */
export function parseUserId(v: unknown): bigint | undefined {
  if (typeof v !== "string" && typeof v !== "number" && typeof v !== "bigint") return undefined;
  const s = String(v);
  if (!/^[1-9][0-9]{0,19}$/.test(s)) return undefined;
  const n = BigInt(s);
  return n < 2n ** 64n ? n : undefined;
}

/** The text a wallet signs to prove it belongs to the person signed in with the account. Exact and line-based. */
export function claimProofMessage(p: { provider: ProviderName; userId: string; wallet: string; chainId: number; vault: string; issuedAt: number }) {
  return [
    "MOPSY social fee claim",
    `Account: ${PROVIDER_LABEL[p.provider]} user ${p.userId}`,
    `Wallet: ${p.wallet.toLowerCase()}`,
    `Vault: ${p.vault.toLowerCase()}`,
    `Chain: ${p.chainId}`,
    `Issued: ${new Date(p.issuedAt * 1000).toISOString()}`,
    "Signing proves this wallet is yours. It costs nothing and moves no funds.",
  ].join("\n");
}

/** A recipient as shown on a launch: "GitHub user 583231". The current handle is looked up separately (it can change). */
export const accountLabel = (kind: number, id: bigint | string) => {
  const p = providerName(kind);
  return p ? `${PROVIDER_LABEL[p]} user ${id.toString()}` : undefined;
};
