import type { Metadata } from "next";
import MyLaunches from "./MyLaunches";

export const metadata: Metadata = { title: "My launches" };

export default function Launches() {
  return <MyLaunches />;
}
