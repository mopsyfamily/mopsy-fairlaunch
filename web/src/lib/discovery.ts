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

/** MOPSY's own token, tagged "Official" wherever launches are listed. Matched by exact chain id and token address, so a
 * copycat with the same name or symbol never gets the tag. */
const OFFICIAL: Readonly<Record<number, readonly Address[]>> = {
  99901: ["0xaFe6A9a6a55Bc0E8712d77414892422cB16DAC0F"], // MOPSY, launch 2 (Direct)
};

export function isOfficial(chainId: number, token: Address): boolean {
  const t = token.toLowerCase();
  return (OFFICIAL[chainId] ?? []).some((a) => a.toLowerCase() === t);
}
