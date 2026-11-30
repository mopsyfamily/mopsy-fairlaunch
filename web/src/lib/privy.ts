import type { PrivyClientConfig } from "@privy-io/react-auth";
import { PUBLIC_RPC, chain } from "./chain";

/**
 * Privy is only the wallet-connection layer: external wallets, no embedded wallets, no social login.
 * Every transaction is signed in the user's own wallet. Only public identifiers are read here; a Privy
 * App Secret is a server credential and must never be put in a NEXT_PUBLIC_ variable.
 */
const appId = process.env.NEXT_PUBLIC_PRIVY_APP_ID?.trim() ?? "";
const clientId = process.env.NEXT_PUBLIC_PRIVY_CLIENT_ID?.trim() || undefined;
const wcProjectId = process.env.NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID?.trim() || undefined;

export const PRIVY_ENABLED = /^c[a-z0-9]{24}$/.test(appId) && (!clientId || /^client-[A-Za-z0-9]+$/.test(clientId));
export const PRIVY_APP_ID = appId;
export const PRIVY_CLIENT_ID = clientId;

// Wallets keep the RPC they are handed when adding a network: give them the keyless public endpoint.
const walletChain = { ...chain, rpcUrls: { default: { http: [PUBLIC_RPC] } } };

export const privyConfig: PrivyClientConfig = {
  loginMethods: ["wallet"],
  embeddedWallets: { ethereum: { createOnLogin: "off" }, solana: { createOnLogin: "off" } },
  defaultChain: walletChain,
  supportedChains: [walletChain],
  walletConnectCloudProjectId: wcProjectId,
  appearance: {
    theme: "light",
    accentColor: "#b0361a",
    landingHeader: "Connect a wallet",
    loginMessage: "Your wallet signs every transaction. SOREYA never holds keys or funds.",
    walletChainType: "ethereum-only",
    walletList: ["metamask", "rabby_wallet", "detected_ethereum_wallets", "wallet_connect_qr"],
    showWalletLoginFirst: true,
  },
};
