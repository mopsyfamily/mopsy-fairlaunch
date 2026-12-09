import type { Metadata, Viewport } from "next";
import { Cormorant_Garamond, IBM_Plex_Mono, Manrope } from "next/font/google";
import Providers from "@/components/Providers";
import Atmosphere from "@/components/Atmosphere";
import Nav from "@/components/Nav";
import Footer from "@/components/Footer";
import { RecoverReads, RecoveredTxs } from "@/components/ui";
import "./globals.css";

// Display: a thin, high-contrast Garamond light; reads as chiselled metal at oversized sizes.
const cormorant = Cormorant_Garamond({
  variable: "--font-cormorant",
  subsets: ["latin"],
  weight: ["300", "400"],
  style: ["normal", "italic"],
  display: "swap",
});
// Interface: an open, quiet grotesk that stays crisp at 13–15px on dark glass.
const manrope = Manrope({ variable: "--font-manrope", subsets: ["latin"], weight: ["400", "500", "600"], display: "swap" });
// Figures and addresses: tabular, slashed zero.
const plexMono = IBM_Plex_Mono({ variable: "--font-plex-mono", subsets: ["latin"], weight: ["400", "500"], display: "swap" });

export const metadata: Metadata = {
  // Vercel's production domain at build time (its shortest custom domain, mopsy.family).
  metadataBase: new URL(`https://${process.env.VERCEL_PROJECT_PRODUCTION_URL ?? "mopsy.family"}`),
  title: { default: "MOPSY · Liquidity cast in metal", template: "%s · MOPSY" },
  description:
    "Launch a fixed-supply token on Elysium, straight into a Uniswap v4 pool or on a bonding curve that graduates into one. Liquidity locked forever, fees fixed at launch, every rule on chain.",
};

export const viewport: Viewport = { themeColor: "#050506" };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${cormorant.variable} ${manrope.variable} ${plexMono.variable}`}>
      <body className="min-h-dvh">
        <Atmosphere />
        <Providers>
          <Nav />
          <main className="relative z-[3] mx-auto w-full max-w-[1360px] px-5 sm:px-8 lg:px-12">{children}</main>
          <Footer />
          <RecoveredTxs />
          <RecoverReads />
        </Providers>
      </body>
    </html>
  );
}
