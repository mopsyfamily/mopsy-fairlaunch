import { FACTORY, V4, explorer } from "@/lib/chain";

export default function Footer() {
  const contracts = [
    ...(FACTORY ? [["SOREYA factory", FACTORY] as const] : []),
    ["Uniswap v4 PoolManager", V4.poolManager] as const,
    ["Universal Router", V4.universalRouter] as const,
  ];
  return (
    <footer className="mx-auto w-full max-w-[1280px] px-5 pb-10 sm:px-8">
      <div className="h-px bg-rule-strong" />
      <div className="grid gap-8 pt-6 text-[13px] text-ink-2 md:grid-cols-[1fr_auto]">
        <p className="max-w-[52ch]">
          SOREYA is non-custodial software. It never holds your keys or funds, and nothing here is investment advice.
          Launch tokens can lose all of their value.
        </p>
        <ul className="space-y-1">
          {contracts.map(([name, addr]) => (
            <li key={addr} className="flex justify-between gap-6">
              <span>{name}</span>
              <a className="num link" href={explorer("address", addr)} target="_blank" rel="noreferrer">
                {addr.slice(0, 10)}…
              </a>
            </li>
          ))}
        </ul>
      </div>
    </footer>
  );
}
