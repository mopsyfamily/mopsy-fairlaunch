import type { Metadata } from "next";
import { Suspense } from "react";
import PortfolioView from "./PortfolioView";

export const metadata: Metadata = { title: "Portfolio" };

export default function Portfolio() {
  return (
    <Suspense fallback={<div className="min-h-[80vh]" />}>
      <PortfolioView />
    </Suspense>
  );
}
