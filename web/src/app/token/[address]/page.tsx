import type { Metadata } from "next";
import { Suspense } from "react";
import TokenView from "./TokenView";

export const metadata: Metadata = { title: "Token" };

export default function TokenPage() {
  return (
    <Suspense fallback={<p className="py-16 text-ink-3">Reading the launch from Elysium…</p>}>
      <TokenView />
    </Suspense>
  );
}
