import type { Metadata } from "next";
import { PageHead } from "@/components/ui";
import Holdings from "./Holdings";

export const metadata: Metadata = { title: "Portfolio" };

export default function Portfolio() {
  return (
    <>
      <PageHead
        kicker="Portfolio"
        title="Your positions in SOREYA launches."
        dek="Balances, holder rewards waiting to be claimed, and anything vesting to you. Values use each pool's current price."
      />
      <Holdings />
    </>
  );
}
