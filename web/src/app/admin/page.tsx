import type { Metadata } from "next";
import AdminView from "./AdminView";

export const metadata: Metadata = { title: "LP fee collection", robots: { index: false, follow: false } };

export default function Admin() {
  return <AdminView />;
}
