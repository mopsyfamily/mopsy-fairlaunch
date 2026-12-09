import Link from "next/link";
import { FooterContracts } from "./FooterContracts";

export default function Footer() {
  return (
    <footer className="relative z-[2] mx-auto mt-32 w-full max-w-[1360px] px-5 pb-10 sm:px-8 lg:px-12">
      <div className="grid gap-10 border-t border-line pt-10 md:grid-cols-[1.2fr_1fr_1fr]">
        <div>
          <p className="text-[13px] font-semibold tracking-[0.42em]">MOPSY</p>
          <p className="mt-4 max-w-[46ch] text-[13.5px] text-text-2">
            Non-custodial software on Elysium. It never holds your keys or funds, and nothing here is investment advice.
            Launch tokens can lose all of their value.
          </p>
          <p className="mt-3 max-w-[46ch] text-[12px] text-text-3">
            HYPE and HYPERLIQUID are trademarks of Hyper Foundation. MOPSY is not affiliated with or endorsed by Hyper
            Foundation.
          </p>
        </div>
        <nav aria-label="Footer" className="grid content-start gap-1 text-[14px]">
          {[
            ["/explore", "Explore launches"],
            ["/create", "Create a launch"],
            ["/portfolio", "Portfolio"],
            ["/claim", "Claim social fees"],
            ["/terms", "Terms"],
            ["/privacy", "Privacy"],
          ].map(([href, label]) => (
            <Link key={href} href={href} className="link w-fit py-1.5 text-text-2 hover:text-text">
              {label}
            </Link>
          ))}
        </nav>
        <FooterContracts />
      </div>
    </footer>
  );
}
