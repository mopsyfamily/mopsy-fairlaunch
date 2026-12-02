/**
 * Token links (website, X, Telegram, extra labelled links), published without any contract change: the JSON is
 * appended to the launch transaction's calldata, after the ABI-encoded `launch(params)` arguments, which Solidity
 * ignores (proven in test/LaunchMetadata.t.sol). The links are therefore on chain, in the transaction that emitted
 * `Launched`, sent by the token's creator; they are fixed at launch and cannot be edited.
 *
 * Suffix layout: utf8 JSON ‖ uint16 JSON length (big-endian) ‖ "MOPSY" 0x01.
 * Anything decoded from chain is untrusted (anyone can append bytes to their own launch) and is re-validated with
 * the same rules as the form before it is shown.
 */

export type ExtraLink = { label: string; url: string };
/** An image pinned on IPFS, with the SHA-256 of its bytes: pages show it only if the fetched bytes hash to this. */
export type TokenImage = { cid: string; mime: string; sha256: string };
/** The USD valuation preset chosen at launch: opening and graduation FDV, and the HYPE/USD price used. */
export type Graduation = { openUsd: number; targetUsd: number; hypeUsd: number };
export type TokenLinks = {
  website?: string;
  x?: string;
  telegram?: string;
  extra: ExtraLink[];
  description?: string;
  image?: TokenImage;
  graduation?: Graduation;
};
export type LinkKind = "any" | "x" | "telegram";

export const MAX_EXTRA_LINKS = 5;
export const MAX_LABEL = 24;
export const MAX_URL = 200;
export const MAX_JSON_BYTES = 2048;
export const MAX_DESCRIPTION = 280;
export const IMAGE_TYPES = ["image/png", "image/jpeg", "image/gif", "image/webp"] as const;
// CIDv0 (Qm…, base58btc) or CIDv1 in base32 (b…), the two forms Pinata returns.
const CID = /^(Qm[1-9A-HJ-NP-Za-km-z]{44}|b[a-z2-7]{58,})$/;
const MARKER = "4d4f50535901"; // "MOPSY" 0x01

// Shorteners hide the destination; links must point where they say.
const SHORTENERS = new Set(["bit.ly", "t.co", "tinyurl.com", "goo.gl", "ow.ly", "is.gd", "buff.ly", "cutt.ly", "rebrand.ly", "shorturl.at", "tiny.cc", "rb.gy"]);
const X_HOSTS = new Set(["x.com", "www.x.com", "twitter.com", "www.twitter.com", "mobile.twitter.com", "mobile.x.com"]);
const TELEGRAM_HOSTS = new Set(["t.me", "www.t.me", "telegram.me", "www.telegram.me"]);

type Checked = { url?: string; error?: string };

/** Validates and normalises one link. Empty input is valid (every field is optional). */
export function normalizeUrl(raw: string, kind: LinkKind = "any"): Checked {
  const s = raw.trim();
  if (!s) return {};
  if (s.length > MAX_URL) return { error: `Keep links under ${MAX_URL} characters.` };
  if (/[\s\u0000-\u001f\u007f\\]/.test(s)) return { error: "Links can't contain spaces, backslashes or control characters." };

  let candidate = s;
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(s)?.[1]?.toLowerCase();
  if (scheme === "http") return { error: "Use a secure https:// link." };
  if (scheme && scheme !== "https" && !scheme.includes(".")) return { error: "Only https:// links are allowed." };
  if (!scheme || scheme.includes(".")) {
    if (s.startsWith("/")) return { error: "Enter a full link, like https://example.com." };
    candidate = `https://${s}`; // "example.com/path" -> https://example.com/path
  }

  let url: URL;
  try {
    url = new URL(candidate);
  } catch {
    return { error: "That isn't a valid link." };
  }
  if (url.protocol !== "https:") return { error: "Only https:// links are allowed." };
  if (url.username || url.password) return { error: "Links can't contain a username or password." };
  if (url.port) return { error: "Links can't use a custom port." };
  const host = url.hostname; // lowercased; internationalised names come back as punycode (xn--), so look-alikes show
  if (host === "localhost" || /^\d+(\.\d+){3}$/.test(host) || host.startsWith("[") || !/\.(xn--[a-z0-9-]+|[a-z]{2,})$/.test(host)) {
    return { error: "Use a public domain name." };
  }
  if (SHORTENERS.has(host)) return { error: "Use the final link, not a link shortener." };
  // A link that carries another link is a redirect waiting to happen (open redirects, tracking hops).
  let tail = url.search + url.hash;
  try {
    tail = decodeURIComponent(tail);
  } catch {
    return { error: "That isn't a valid link." };
  }
  if (/[a-z][a-z0-9+.-]*:\/\//i.test(tail) || /(^|[?&#=])\/\//.test(tail)) return { error: "Links can't contain another link (no redirects)." };

  if (kind === "x") {
    if (!X_HOSTS.has(host)) return { error: "Use your X profile link, like https://x.com/handle." };
    if (url.pathname.length < 2) return { error: "Add your handle, like https://x.com/handle." };
    return { url: `https://x.com${url.pathname}${url.search}` };
  }
  if (kind === "telegram") {
    if (!TELEGRAM_HOSTS.has(host)) return { error: "Use a Telegram link, like https://t.me/group." };
    if (url.pathname.length < 2) return { error: "Add the group or channel, like https://t.me/group." };
    return { url: `https://t.me${url.pathname}${url.search}` };
  }
  return url.href.length > MAX_URL ? { error: `Keep links under ${MAX_URL} characters.` } : { url: url.href };
}

/** Labels for extra links: short plain text, no markup or links. */
export function normalizeLabel(raw: string): { label?: string; error?: string } {
  const s = raw.trim().replace(/\s+/g, " ");
  if (!s) return { error: "Add a label, like Discord or Docs." };
  if (s.length > MAX_LABEL) return { error: `Keep labels to ${MAX_LABEL} characters.` };
  if (!/^[\p{L}\p{N} .&+'()_-]+$/u.test(s)) return { error: "Letters, numbers, spaces and . & + ' ( ) _ - only." };
  return { label: s };
}

/** Plain-text description: at most MAX_DESCRIPTION characters and 4 lines, no control characters or markup. */
export function normalizeDescription(raw: string): { description?: string; error?: string } {
  const s = raw
    .replace(/\r\n?/g, "\n")
    .replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, "")
    .trim();
  if (!s) return {};
  if ([...s].length > MAX_DESCRIPTION) return { error: `Keep it to ${MAX_DESCRIPTION} characters.` };
  if (s.split("\n").length > 4) return { error: "Keep it to 4 lines." };
  if (/<[a-z/!]/i.test(s)) return { error: "Plain text only, no HTML." };
  return { description: s };
}

export function normalizeImage(v: unknown): TokenImage | undefined {
  if (!v || typeof v !== "object") return undefined;
  const { cid, mime, sha256 } = v as { cid?: unknown; mime?: unknown; sha256?: unknown };
  if (typeof cid !== "string" || !CID.test(cid)) return undefined;
  if (typeof mime !== "string" || !(IMAGE_TYPES as readonly string[]).includes(mime)) return undefined;
  if (typeof sha256 !== "string" || !/^[0-9a-f]{64}$/.test(sha256)) return undefined;
  return { cid, mime, sha256 };
}

export function normalizeGraduation(v: unknown): Graduation | undefined {
  if (!v || typeof v !== "object") return undefined;
  const { openUsd, targetUsd, hypeUsd } = v as Record<string, unknown>;
  const ok = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n) && n > 0 && n < 1e12;
  if (!ok(openUsd) || !ok(targetUsd) || !ok(hypeUsd) || targetUsd <= openUsd) return undefined;
  return { openUsd, targetUsd, hypeUsd };
}

export type LinksForm = { website: string; x: string; telegram: string; extra: { label: string; url: string }[] };
export type LinksErrors = { website?: string; x?: string; telegram?: string; extra: { label?: string; url?: string }[]; size?: string };

export const emptyLinksForm = (): LinksForm => ({ website: "", x: "", telegram: "", extra: [] });

/** Validates the whole form. `ok` is true when every populated field is valid (empty fields are fine). */
export function checkLinks(f: LinksForm): { ok: boolean; links: TokenLinks; errors: LinksErrors } {
  const website = normalizeUrl(f.website, "any");
  const x = normalizeUrl(f.x, "x");
  const telegram = normalizeUrl(f.telegram, "telegram");
  const extra = f.extra.slice(0, MAX_EXTRA_LINKS).map((e) => {
    // A row with neither label nor URL is ignored; a half-filled row is an error.
    if (!e.label.trim() && !e.url.trim()) return { skip: true as const };
    const l = normalizeLabel(e.label);
    const u = e.url.trim() ? normalizeUrl(e.url, "any") : { error: "Add the link." };
    return { skip: false as const, l, u };
  });
  const links: TokenLinks = {
    website: website.url,
    x: x.url,
    telegram: telegram.url,
    extra: extra.flatMap((e) => (!e.skip && e.l.label && e.u.url ? [{ label: e.l.label, url: e.u.url }] : [])),
  };
  const errors: LinksErrors = {
    website: website.error,
    x: x.error,
    telegram: telegram.error,
    extra: extra.map((e) => (e.skip ? {} : { label: e.l.error, url: e.u.error })),
  };
  if (f.extra.length > MAX_EXTRA_LINKS) errors.size = `At most ${MAX_EXTRA_LINKS} additional links.`;
  else if (byteLength(toJson(links)) > MAX_JSON_BYTES) errors.size = "These links are too long to publish together. Shorten or remove some.";
  const ok = !errors.website && !errors.x && !errors.telegram && !errors.size && errors.extra.every((e) => !e.label && !e.url);
  return { ok, links, errors };
}

export const hasLinks = (l: TokenLinks) =>
  !!(l.website || l.x || l.telegram || l.extra.length || l.description || l.image || l.graduation);

/** Bytes the metadata takes in the launch transaction (at most MAX_JSON_BYTES). */
export const metaBytes = (l: TokenLinks) => byteLength(toJson(l));

// Compact on-chain form: short keys, extra links as [label, url] pairs.
function toJson(l: TokenLinks): string {
  const o: Record<string, unknown> = { v: 1 };
  if (l.website) o.w = l.website;
  if (l.x) o.x = l.x;
  if (l.telegram) o.t = l.telegram;
  if (l.extra.length) o.l = l.extra.map((e) => [e.label, e.url]);
  if (l.description) o.d = l.description;
  if (l.image) o.i = [l.image.cid, l.image.mime, l.image.sha256];
  if (l.graduation) o.g = [l.graduation.openUsd, l.graduation.targetUsd, l.graduation.hypeUsd];
  return JSON.stringify(o);
}

const byteLength = (s: string) => new TextEncoder().encode(s).length;
const toHex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");

/** Calldata suffix for a launch, or undefined when there are no links (the transaction is then unchanged). */
export function encodeLinks(l: TokenLinks): `0x${string}` | undefined {
  if (!hasLinks(l)) return undefined;
  const json = new TextEncoder().encode(toJson(l));
  if (json.length > MAX_JSON_BYTES) throw new Error("links too long");
  return `0x${toHex(json)}${json.length.toString(16).padStart(4, "0")}${MARKER}`;
}

/** Links from a launch transaction's input, re-validated; invalid entries are dropped. Undefined if none. */
export function decodeLinks(input: string): TokenLinks | undefined {
  const hex = input.toLowerCase().replace(/^0x/, "");
  if (!hex.endsWith(MARKER) || hex.length < MARKER.length + 4) return undefined;
  const len = parseInt(hex.slice(-MARKER.length - 4, -MARKER.length), 16);
  if (!len || len > MAX_JSON_BYTES) return undefined;
  const end = hex.length - MARKER.length - 4;
  const start = end - len * 2;
  if (start < 0) return undefined;
  let o: unknown;
  try {
    const bytes = new Uint8Array(len);
    for (let i = 0; i < len; i++) bytes[i] = parseInt(hex.slice(start + i * 2, start + i * 2 + 2), 16);
    o = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    return undefined;
  }
  if (!o || typeof o !== "object" || (o as { v?: unknown }).v !== 1) return undefined;
  const r = o as { w?: unknown; x?: unknown; t?: unknown; l?: unknown; d?: unknown; i?: unknown; g?: unknown };
  const str = (v: unknown) => (typeof v === "string" ? v : "");
  const extra = Array.isArray(r.l)
    ? r.l.slice(0, MAX_EXTRA_LINKS).flatMap((p) => {
        if (!Array.isArray(p)) return [];
        const label = normalizeLabel(str(p[0])).label;
        const url = normalizeUrl(str(p[1]), "any").url;
        return label && url ? [{ label, url }] : [];
      })
    : [];
  const links: TokenLinks = {
    website: normalizeUrl(str(r.w), "any").url,
    x: normalizeUrl(str(r.x), "x").url,
    telegram: normalizeUrl(str(r.t), "telegram").url,
    extra,
  };
  // Optional v1 additions: present only when valid (older launches carry none of them).
  const description = normalizeDescription(str(r.d)).description;
  const image = Array.isArray(r.i) ? normalizeImage({ cid: r.i[0], mime: r.i[1], sha256: r.i[2] }) : undefined;
  const graduation = Array.isArray(r.g) ? normalizeGraduation({ openUsd: r.g[0], targetUsd: r.g[1], hypeUsd: r.g[2] }) : undefined;
  if (description) links.description = description;
  if (image) links.image = image;
  if (graduation) links.graduation = graduation;
  return hasLinks(links) ? links : undefined;
}
