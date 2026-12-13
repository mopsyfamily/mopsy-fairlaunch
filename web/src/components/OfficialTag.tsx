import { chain } from "@/lib/chain";
import { isOfficial } from "@/lib/discovery";
import type { Address } from "viem";

/** "Official" on MOPSY's own token only (lib/discovery.ts), so a token with the same name can't pass for it. */
export function OfficialTag({ token, className = "" }: { token: Address; className?: string }) {
  if (!isOfficial(chain.id, token)) return null;
  return (
    <span
      title="MOPSY's own token, launched by the MOPSY team"
      className={`inline-flex shrink-0 items-center rounded-full border border-copper/60 bg-copper/10 px-2.5 py-1 font-sans text-[10.5px] font-semibold not-italic uppercase leading-none tracking-[0.14em] text-copper-hi ${className}`}
    >
      Official
    </span>
  );
}
