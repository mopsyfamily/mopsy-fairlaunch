import type { Metadata } from "next";
import { PageHead } from "@/components/ui";
import ExploreList from "./ExploreList";

export const metadata: Metadata = { title: "Explore" };

export default function Explore() {
  return (
    <>
      <PageHead
        kicker="The ledger"
        title="Every launch, newest first."
        dek="Read straight from the SOREYA factory on Elysium. Prices come from each pool's current state; nothing is cached or curated."
      />
      <ExploreList />
    </>
  );
}
