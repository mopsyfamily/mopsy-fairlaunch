import type { Metadata } from "next";
import { PageHead } from "@/components/ui";
import CreateForm from "./CreateForm";

export const metadata: Metadata = { title: "Create a launch" };

export default function Create() {
  return (
    <>
      <PageHead
        kicker="New launch"
        title={
          <>
            Write the terms <em>once.</em>
          </>
        }
        dek="One transaction creates the token, opens the Uniswap v4 pool, seeds it and locks the position forever. If any step fails, nothing happens at all."
      />
      <CreateForm />
    </>
  );
}
