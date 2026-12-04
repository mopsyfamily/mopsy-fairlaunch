import type { Metadata } from "next";
import { Suspense } from "react";
import ClaimView from "./ClaimView";

export const metadata: Metadata = { title: "Claim social fees" };

export default function Claim() {
  return (
    <Suspense>
      <ClaimView />
    </Suspense>
  );
}
