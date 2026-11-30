import type { Metadata } from "next";
import { PageHead } from "@/components/ui";
import MyLaunches from "./MyLaunches";

export const metadata: Metadata = { title: "My launches" };

export default function Launches() {
  return (
    <>
      <PageHead
        kicker="Your launches"
        title="What you started, and what pays you."
        dek="Launches created by the connected wallet, and launches that send their fees to it."
      />
      <MyLaunches />
    </>
  );
}
