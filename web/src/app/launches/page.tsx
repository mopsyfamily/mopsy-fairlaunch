import { redirect } from "next/navigation";

/** My launches now lives in Portfolio, as its own tab. Old links land there. */
export default function Launches() {
  redirect("/portfolio?tab=launches");
}
