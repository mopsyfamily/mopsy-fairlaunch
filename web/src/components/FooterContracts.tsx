"use client";

import type { Address } from "viem";
import { useReadContract } from "wagmi";
import { fairLaunchFactoryAbi } from "@/lib/abi";
import { FACTORY, FACTORY_V3, TOKEN_LOCKER, V4, explorer } from "@/lib/chain";
import { useHydrated, useProtocol } from "@/lib/hooks";

/** The contracts a reader needs to check the site's claims: read from the factory, so they can't drift from it. */
export function FooterContracts() {
  const p = useProtocol();
  const hydrated = useHydrated();
  const [bonding, locker] = hydrated ? [p.bonding, p.locker] : [];
  const social = useReadContract({ address: FACTORY, abi: fairLaunchFactoryAbi, functionName: "socialVault", query: { enabled: !!FACTORY, staleTime: Infinity } });
  // MOPSY pairs (V3), once configured: their own factory, curve, LP locker and social vault.
  const p3 = useProtocol("v3");
  const social3 = useReadContract({ address: FACTORY_V3, abi: fairLaunchFactoryAbi, functionName: "socialVault", query: { enabled: !!FACTORY_V3, staleTime: Infinity } });
  const contracts = [
    ["MOPSY factory", FACTORY],
    ["Bonding curve", bonding],
    ["LP locker", locker],
    ["Social fee vault", hydrated ? (social.data as Address | undefined) : undefined],
    ["MOPSY pairs factory", FACTORY_V3],
    ["MOPSY pairs curve", hydrated ? p3.bonding : undefined],
    ["MOPSY pairs LP locker", hydrated ? p3.locker : undefined],
    ["MOPSY pairs social vault", hydrated ? (social3.data as Address | undefined) : undefined],
    ["Token locker", TOKEN_LOCKER],
    ["Uniswap v4 PoolManager", V4.poolManager],
    ["Universal Router", V4.universalRouter],
  ].filter((c): c is [string, Address] => !!c[1]);
  return (
    <ul className="grid content-start gap-3 text-[13px]">
      {contracts.map(([name, addr]) => (
        <li key={name} className="flex justify-between gap-6">
          <span className="text-text-3">{name}</span>
          <a className="num link text-text-2 hover:text-text" href={explorer("address", addr)} target="_blank" rel="noreferrer">
            {addr.slice(0, 8)}…{addr.slice(-4)}
          </a>
        </li>
      ))}
    </ul>
  );
}
