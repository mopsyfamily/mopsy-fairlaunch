import type { Metadata } from "next";
import Holdings from "./Holdings";

export const metadata: Metadata = { title: "Portfolio" };

export default function Portfolio() {
  return <Holdings />;
}
