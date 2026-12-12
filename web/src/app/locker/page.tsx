import type { Metadata } from "next";
import { Suspense } from "react";
import LockerView from "./LockerView";

export const metadata: Metadata = {
  title: "Locker",
  description: "Lock or vest any ERC-20 on Elysium, before or after a launch. Ownerless, no fees.",
};

export default function Locker() {
  return (
    <Suspense>
      <LockerView />
    </Suspense>
  );
}
