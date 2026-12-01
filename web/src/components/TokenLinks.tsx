"use client";

import type { ReactNode } from "react";
import { Field } from "@/components/ui";
import { MAX_EXTRA_LINKS, type LinksErrors, type LinksForm, type TokenLinks } from "@/lib/links";
import { explorer } from "@/lib/chain";

// Small monochrome glyphs, drawn on a 16px grid in currentColor, so they sit with the type rather than decorate it.
const Glyph = ({ children, label }: { children: ReactNode; label?: string }) => (
  <svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" aria-hidden={!label} aria-label={label} className="shrink-0">
    {children}
  </svg>
);
export const GlobeIcon = () => (
  <Glyph>
    <circle cx="8" cy="8" r="6.2" />
    <path d="M1.8 8h12.4M8 1.8c1.7 1.8 2.6 3.9 2.6 6.2S9.7 12.4 8 14.2C6.3 12.4 5.4 10.3 5.4 8S6.3 3.6 8 1.8Z" />
  </Glyph>
);
export const XIcon = () => (
  <Glyph>
    <path d="M2.5 2.5h3.2l7.8 11h-3.2zM13.3 2.5 8.9 7.2M7 8.9l-4.3 4.6" />
  </Glyph>
);
export const TelegramIcon = () => (
  <Glyph>
    <path d="M14.2 2.4 1.9 7.2c-.5.2-.5.9 0 1l3.1 1 1.2 3.7c.1.4.6.5.9.2l1.8-1.6 3.2 2.3c.4.3.9.1 1-.4l2-10.3c.1-.5-.4-.9-.9-.7Z" />
    <path d="m5 9.2 6.8-4.4L7.2 10" />
  </Glyph>
);
export const LinkIcon = () => (
  <Glyph>
    <path d="M6.6 9.4a3 3 0 0 0 4.2 0l2.2-2.2a3 3 0 0 0-4.2-4.2l-.9.9" />
    <path d="M9.4 6.6a3 3 0 0 0-4.2 0L3 8.8a3 3 0 0 0 4.2 4.2l.9-.9" />
  </Glyph>
);

function IconInput({ icon, invalid, ...rest }: { icon: ReactNode; invalid: boolean } & React.InputHTMLAttributes<HTMLInputElement>) {
  return (
    <div className="relative">
      <span className="pointer-events-none absolute left-4 top-1/2 -translate-y-1/2 text-text-3">{icon}</span>
      {/* .field sets its own padding; the inline style makes room for the icon. */}
      <input className="field" style={{ paddingLeft: 42 }} aria-invalid={invalid} inputMode="url" autoComplete="url" spellCheck={false} autoCapitalize="none" {...rest} />
    </div>
  );
}

/** Step 01 "Links & socials": every field optional; errors appear once the user tries to continue. */
export function LinksFields({ form, onChange, errors, show }: { form: LinksForm; onChange: (f: LinksForm) => void; errors: LinksErrors; show: boolean }) {
  const set = (k: "website" | "x" | "telegram", v: string) => onChange({ ...form, [k]: v });
  const setExtra = (i: number, k: "label" | "url", v: string) => onChange({ ...form, extra: form.extra.map((e, j) => (j === i ? { ...e, [k]: v } : e)) });
  const e = show ? errors : { extra: [] as LinksErrors["extra"] };
  return (
    <section aria-labelledby="links-title" className="mt-4 grid gap-6 border-t border-line pt-8">
      <div>
        <div className="flex items-baseline justify-between gap-4">
          <h3 id="links-title" className="text-[17px] font-semibold tracking-[-0.01em] text-text">
            Links &amp; socials
          </h3>
          <span className="text-[12.5px] text-text-3">Optional</span>
        </div>
        <p className="mt-2 max-w-[60ch] text-[13.5px] text-text-2">
          Saved inside the launch transaction, so anyone can read them on chain, and fixed once the token launches. Secure https://
          links only.
        </p>
      </div>

      <Field label="Website" error={e.website}>
        <IconInput icon={<GlobeIcon />} invalid={!!e.website} value={form.website} onChange={(ev) => set("website", ev.target.value)} placeholder="https://yourproject.xyz" maxLength={220} />
      </Field>
      <div className="grid gap-6 sm:grid-cols-2">
        <Field label="X (Twitter)" error={e.x}>
          <IconInput icon={<XIcon />} invalid={!!e.x} value={form.x} onChange={(ev) => set("x", ev.target.value)} placeholder="https://x.com/handle" maxLength={220} />
        </Field>
        <Field label="Telegram" error={e.telegram}>
          <IconInput icon={<TelegramIcon />} invalid={!!e.telegram} value={form.telegram} onChange={(ev) => set("telegram", ev.target.value)} placeholder="https://t.me/group" maxLength={220} />
        </Field>
      </div>

      <div className="grid gap-3">
        <p className="label">Additional links</p>
        {form.extra.map((x, i) => (
          <fieldset key={i} className="grid gap-3 rounded-2xl border border-line p-4 sm:grid-cols-[11rem_1fr_auto] sm:items-start">
            <legend className="sr-only">Additional link {i + 1}</legend>
            <Field label="Label" error={e.extra[i]?.label}>
              <input className="field" aria-invalid={!!e.extra[i]?.label} value={x.label} onChange={(ev) => setExtra(i, "label", ev.target.value)} placeholder="Discord" maxLength={30} />
            </Field>
            <Field label="Link" error={e.extra[i]?.url}>
              <IconInput icon={<LinkIcon />} invalid={!!e.extra[i]?.url} value={x.url} onChange={(ev) => setExtra(i, "url", ev.target.value)} placeholder="https://discord.gg/invite" maxLength={220} />
            </Field>
            <button
              type="button"
              className="btn btn-ghost h-11 w-fit px-4 text-[13px] sm:mt-[26px]"
              aria-label={`Remove additional link ${i + 1}${x.label ? ` (${x.label})` : ""}`}
              onClick={() => onChange({ ...form, extra: form.extra.filter((_, j) => j !== i) })}
            >
              Remove
            </button>
          </fieldset>
        ))}
        {form.extra.length < MAX_EXTRA_LINKS ? (
          <button type="button" className="btn btn-ghost w-fit" onClick={() => onChange({ ...form, extra: [...form.extra, { label: "", url: "" }] })}>
            Add a link
          </button>
        ) : (
          <p className="text-[12.5px] text-text-3">That&apos;s the maximum of {MAX_EXTRA_LINKS} additional links.</p>
        )}
        {e.size && <p className="text-[12.5px] text-down">{e.size}</p>}
      </div>
    </section>
  );
}

type Entry = { kind: "website" | "x" | "telegram" | "extra"; label: string; url: string };

export function linkEntries(l: TokenLinks): Entry[] {
  return [
    ...(l.website ? [{ kind: "website" as const, label: "Website", url: l.website }] : []),
    ...(l.x ? [{ kind: "x" as const, label: "X", url: l.x }] : []),
    ...(l.telegram ? [{ kind: "telegram" as const, label: "Telegram", url: l.telegram }] : []),
    ...l.extra.map((e) => ({ kind: "extra" as const, label: e.label, url: e.url })),
  ];
}

const ICON = { website: <GlobeIcon />, x: <XIcon />, telegram: <TelegramIcon />, extra: <LinkIcon /> };
const hostOf = (u: string) => new URL(u).hostname.replace(/^www\./, "");

/** Token Detail: the creator's links, each showing its real destination host, opened safely in a new tab. */
export function TokenLinksView({ links, tx }: { links: TokenLinks; tx?: `0x${string}` }) {
  return (
    <section data-panel className="glass rounded-[28px] p-6" aria-labelledby="links-heading">
      <h2 id="links-heading" className="label">
        Links
      </h2>
      <ul className="mt-4 grid gap-2">
        {linkEntries(links).map((e) => (
          <li key={`${e.kind}-${e.url}`}>
            <a
              href={e.url}
              target="_blank"
              rel="noopener noreferrer nofollow ugc"
              referrerPolicy="no-referrer"
              className="group flex min-h-11 items-center gap-3 rounded-xl px-3 py-2 text-[14px] text-text-2 transition-colors hover:bg-white/[0.05] hover:text-text"
            >
              <span className="text-text-3 group-hover:text-copper-hi">{ICON[e.kind]}</span>
              <span className="text-text">{e.label}</span>
              <span className="num ml-auto min-w-0 truncate text-[12.5px] text-text-3">{hostOf(e.url)}</span>
              {/* The accessible name is the visible text plus this, so it always matches what is on screen. */}
              <span className="sr-only">(opens in a new tab)</span>
            </a>
          </li>
        ))}
      </ul>
      <p className="mt-4 text-[12px] leading-relaxed text-text-3">
        Set by the creator in the{" "}
        {tx ? (
          <a className="link" href={explorer("tx", tx)} target="_blank" rel="noopener noreferrer">
            launch transaction
          </a>
        ) : (
          "launch transaction"
        )}
        . MOPSY checks the format, not the sites.
      </p>
    </section>
  );
}
