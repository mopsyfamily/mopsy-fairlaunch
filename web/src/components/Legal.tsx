import type { ReactNode } from "react";

// Shown only when set (operator's public contact for legal and privacy questions); no placeholder is ever rendered.
const CONTACT = process.env.NEXT_PUBLIC_LEGAL_CONTACT?.trim();

/** A plain, readable legal page: title, date, then numbered sections. */
export function LegalPage({ kicker, title, updated, children }: { kicker: string; title: string; updated: string; children: ReactNode }) {
  return (
    <article className="legible mx-auto max-w-[72ch] pb-10 pt-36 md:pt-44">
      <p className="label">{kicker}</p>
      <h1 className="display mt-5 text-[clamp(44px,7vw,96px)]">{title}</h1>
      <p className="mt-5 text-[13px] text-text-2">Last updated {updated}</p>
      <div className="mt-10 grid gap-9 text-[15px] leading-relaxed text-text-2 [&_a]:text-text [&_a]:underline [&_a]:underline-offset-4 [&_h2]:text-[19px] [&_h2]:font-semibold [&_h2]:text-text [&_h2+*]:mt-3 [&_li]:mt-2 [&_p+p]:mt-3 [&_ul]:mt-3 [&_ul]:list-disc [&_ul]:pl-5">
        {children}
        {CONTACT && (
          <section>
            <h2>Contact</h2>
            <p className="mt-3">Questions about this page: {CONTACT}</p>
          </section>
        )}
      </div>
    </article>
  );
}
