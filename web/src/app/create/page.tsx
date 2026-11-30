import type { Metadata } from "next";
import CreateWizard from "./CreateWizard";

export const metadata: Metadata = { title: "Create a launch" };

export default function Create() {
  return <CreateWizard />;
}
