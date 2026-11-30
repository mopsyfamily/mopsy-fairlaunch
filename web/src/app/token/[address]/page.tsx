import type { Metadata } from "next";
import { Suspense } from "react";
import { Skeleton } from "@/components/ui";
import TokenView from "./TokenView";

export const metadata: Metadata = { title: "Token" };

export default function TokenPage() {
  return (
    <Suspense
      fallback={
        <div className="pt-36 md:pt-44">
          <Skeleton rows={4} />
        </div>
      }
    >
      <TokenView />
    </Suspense>
  );
}
