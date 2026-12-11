import Link from "next/link";
import { FooterContracts } from "./FooterContracts";

// Brand marks from Simple Icons (CC0), drawn in currentColor so they follow the footer's text colours.
const SOCIALS = [
  {
    name: "X",
    href: "https://x.com/mopsyfamily",
    path: "M18.901 1.153h3.68l-8.04 9.19L24 22.846h-7.406l-5.8-7.584-6.638 7.584H.474l8.6-9.83L0 1.154h7.594l5.243 6.932ZM17.61 20.644h2.039L6.486 3.24H4.298Z",
  },
  {
    name: "Telegram",
    href: "https://t.me/mopsyfamily",
    path: "M11.944 0A12 12 0 0 0 0 12a12 12 0 0 0 12 12 12 12 0 0 0 12-12A12 12 0 0 0 12 0a12 12 0 0 0-.056 0zm4.962 7.224c.1-.002.321.023.465.14a.506.506 0 0 1 .171.325c.016.093.036.306.02.472-.18 1.898-.962 6.502-1.36 8.627-.168.9-.499 1.201-.82 1.23-.696.065-1.225-.46-1.9-.902-1.056-.693-1.653-1.124-2.678-1.8-1.185-.78-.417-1.21.258-1.91.177-.184 3.247-2.977 3.307-3.23.007-.032.014-.15-.056-.212s-.174-.041-.249-.024c-.106.024-1.793 1.14-5.061 3.345-.48.33-.913.49-1.302.48-.428-.008-1.252-.241-1.865-.44-.752-.245-1.349-.374-1.297-.789.027-.216.325-.437.893-.663 3.498-1.524 5.83-2.529 6.998-3.014 3.332-1.386 4.025-1.627 4.476-1.635z",
  },
  {
    name: "GitHub",
    href: "https://github.com/mopsyfamily",
    path: "M12 .297c-6.63 0-12 5.373-12 12 0 5.303 3.438 9.8 8.205 11.385.6.113.82-.258.82-.577 0-.285-.01-1.04-.015-2.04-3.338.724-4.042-1.61-4.042-1.61C4.422 18.07 3.633 17.7 3.633 17.7c-1.087-.744.084-.729.084-.729 1.205.084 1.838 1.236 1.838 1.236 1.07 1.835 2.809 1.305 3.495.998.108-.776.417-1.305.76-1.605-2.665-.3-5.466-1.332-5.466-5.93 0-1.31.465-2.38 1.235-3.22-.135-.303-.54-1.523.105-3.176 0 0 1.005-.322 3.3 1.23.96-.267 1.98-.399 3-.405 1.02.006 2.04.138 3 .405 2.28-1.552 3.285-1.23 3.285-1.23.645 1.653.24 2.873.12 3.176.765.84 1.23 1.91 1.23 3.22 0 4.61-2.805 5.625-5.475 5.92.42.36.81 1.096.81 2.22 0 1.606-.015 2.896-.015 3.286 0 .315.21.69.825.57C20.565 22.092 24 17.592 24 12.297c0-6.627-5.373-12-12-12",
  },
];

export default function Footer() {
  return (
    <footer className="relative z-[2] mx-auto mt-20 w-full max-w-[1360px] px-5 pb-12 sm:px-8 lg:px-12">
      <div className="grid gap-10 border-t border-line pt-10 md:grid-cols-[1.35fr_0.85fr_1fr] md:gap-12">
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
          <ul aria-label="MOPSY on social media" className="mt-6 flex gap-3">
            {SOCIALS.map((s) => (
              <li key={s.name}>
                <a
                  href={s.href}
                  target="_blank"
                  rel="noopener noreferrer"
                  aria-label={`MOPSY on ${s.name} (opens in a new tab)`}
                  title={`MOPSY on ${s.name}`}
                  className="flex size-11 items-center justify-center rounded-full border border-line bg-white/[0.03] text-text-2 transition-colors duration-200 hover:border-line-2 hover:bg-white/[0.07] hover:text-text"
                >
                  <svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor" aria-hidden="true" focusable="false">
                    <path d={s.path} />
                  </svg>
                </a>
              </li>
            ))}
          </ul>
        </div>
        <nav aria-label="Footer" className="grid content-start gap-1 text-[14px]">
          <p className="label mb-3">Navigation</p>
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
        <div>
          <p className="label mb-3">Contracts</p>
          <FooterContracts />
        </div>
      </div>
    </footer>
  );
}
