import type { Metadata, Viewport } from "next";
import { DM_Mono, Newsreader, Schibsted_Grotesk } from "next/font/google";
import Providers from "@/components/Providers";
import Masthead from "@/components/Masthead";
import Footer from "@/components/Footer";
import "./globals.css";

// Display: an editorial serif with optical sizes; headlines read like a broadsheet, not a dashboard.
const newsreader = Newsreader({ variable: "--font-newsreader", subsets: ["latin"], style: ["normal", "italic"], display: "swap" });
// Interface: a grotesk drawn for a newspaper group; compact and clear at 13–15px in forms and tables.
const schibsted = Schibsted_Grotesk({ variable: "--font-schibsted", subsets: ["latin"], display: "swap" });
// Figures and addresses: tabular, slashed zero.
const dmMono = DM_Mono({ variable: "--font-dm-mono", subsets: ["latin"], weight: ["400", "500"], display: "swap" });

export const metadata: Metadata = {
  metadataBase: new URL("https://soreya.family"),
  title: { default: "SOREYA · Launches on Elysium", template: "%s · SOREYA" },
  description:
    "Launch a fixed-supply token straight into Uniswap v4 on Elysium. Liquidity locked forever, fees capped at 5%, every rule on chain.",
};

export const viewport: Viewport = { themeColor: "#f2eee5" };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${newsreader.variable} ${schibsted.variable} ${dmMono.variable}`}>
      <body className="min-h-dvh antialiased">
        <Providers>
          <Masthead />
          <main className="mx-auto w-full max-w-[1280px] px-5 pb-24 sm:px-8">{children}</main>
          <Footer />
        </Providers>
      </body>
    </html>
  );
}
