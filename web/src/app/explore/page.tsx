import type { Metadata } from "next";
import ExploreList from "./ExploreList";

export const metadata: Metadata = { title: "Explore" };

export default function Explore() {
  return <ExploreList />;
}
