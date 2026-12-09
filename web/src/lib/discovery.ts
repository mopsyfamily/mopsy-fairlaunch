import type { Address } from "viem";

/** QA launches kept out of public discovery (Explore, its search and count, the landing's latest launches), matched by
 * exact chain id and token address. Their token pages, holdings, trading and claims still work, and every other launch,
 * including all future ones, is listed as usual. */
const HIDDEN_FROM_DISCOVERY: Readonly<Record<number, readonly Address[]>> = {
  99901: [
    "0x896F6351482b63c566e252bddae846A49DAbC03C", // TIDE, launch 0 (bonding)
    "0x9e4a395653EA274B83A8b438Cc0aa222B0aC55F7", // QAD, launch 1 (Direct)
  ],
};

export function hiddenFromDiscovery(chainId: number): readonly Address[] {
  return HIDDEN_FROM_DISCOVERY[chainId] ?? [];
}

export function isHiddenFromDiscovery(chainId: number, token: Address): boolean {
  const t = token.toLowerCase();
  return hiddenFromDiscovery(chainId).some((a) => a.toLowerCase() === t);
}
