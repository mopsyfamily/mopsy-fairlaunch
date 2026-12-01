// node --test scripts/links.test.mjs   (Node 24 loads the .ts module directly)
import { test } from "node:test";
import assert from "node:assert/strict";
import { checkLinks, decodeLinks, encodeLinks, emptyLinksForm, normalizeLabel, normalizeUrl } from "../src/lib/links.ts";

const ok = (raw, kind) => normalizeUrl(raw, kind).url;
const err = (raw, kind) => normalizeUrl(raw, kind).error;

test("https links are accepted and normalised", () => {
  assert.equal(ok("https://Example.COM/a?b=1#c"), "https://example.com/a?b=1#c");
  assert.equal(ok("  example.com/docs  "), "https://example.com/docs");
  assert.equal(ok("sub.example.co.uk"), "https://sub.example.co.uk/");
  assert.equal(ok("https://münchen.de/x"), "https://xn--mnchen-3ya.de/x", "IDN shown as punycode");
  assert.deepEqual(normalizeUrl("   "), {});
  assert.deepEqual(normalizeUrl(""), {}, "empty is valid: every field is optional");
});

test("unsafe schemes and hosts are rejected", () => {
  for (const bad of [
    "javascript:alert(1)",
    "JavaScript:alert(1)",
    "data:text/html,<script>alert(1)</script>",
    "vbscript:msgbox(1)",
    "file:///etc/passwd",
    "ftp://example.com",
    "ws://example.com",
    "blob:https://example.com/x",
  ]) {
    assert.ok(err(bad), `rejects ${bad}`);
    assert.equal(ok(bad), undefined);
  }
  assert.match(err("http://example.com"), /https/);
  assert.ok(err("https://user:pass@example.com"), "credentials");
  assert.ok(err("https://example.com@evil.com"), "user@host phishing");
  assert.ok(err("https://example.com:8443/x"), "custom port");
  assert.ok(err("https://localhost/x"));
  assert.ok(err("https://127.0.0.1/x"));
  assert.ok(err("https://[::1]/x"));
  assert.ok(err("https://intranet/x"), "no public TLD");
  assert.ok(err("https://exa mple.com"), "whitespace");
  assert.ok(err("https://example.com\\@evil.com"), "backslash trick");
  assert.ok(err("https://example.com/\u0000"), "control char");
  assert.ok(err("//example.com"));
  assert.ok(err("/relative"));
  assert.ok(err("https://" + "a".repeat(200) + ".com"));
});

test("redirect and shortener links are rejected", () => {
  assert.ok(err("https://bit.ly/abc"));
  assert.ok(err("https://t.co/abc"));
  assert.ok(err("https://example.com/out?url=https://evil.com"));
  assert.ok(err("https://example.com/out?url=https%3A%2F%2Fevil.com"), "encoded");
  assert.ok(err("https://example.com/out?next=//evil.com"), "protocol-relative");
  assert.ok(err("https://example.com/#https://evil.com"));
  assert.equal(ok("https://example.com/search?q=mopsy"), "https://example.com/search?q=mopsy");
});

test("X and Telegram fields accept only their own sites, normalised", () => {
  assert.equal(ok("https://twitter.com/mopsy", "x"), "https://x.com/mopsy");
  assert.equal(ok("x.com/mopsy", "x"), "https://x.com/mopsy");
  assert.equal(ok("https://mobile.twitter.com/mopsy", "x"), "https://x.com/mopsy");
  assert.ok(err("https://x.com", "x"), "needs a handle");
  assert.ok(err("https://x.com.evil.com/mopsy", "x"), "look-alike host");
  assert.ok(err("https://example.com/mopsy", "x"));
  assert.equal(ok("https://telegram.me/mopsy", "telegram"), "https://t.me/mopsy");
  assert.equal(ok("t.me/mopsy", "telegram"), "https://t.me/mopsy");
  assert.ok(err("https://t.me", "telegram"));
  assert.ok(err("https://t.me.evil.com/x", "telegram"));
});

test("labels are short plain text", () => {
  assert.equal(normalizeLabel("  Discord  ").label, "Discord");
  assert.equal(normalizeLabel("Docs & FAQ").label, "Docs & FAQ");
  assert.ok(normalizeLabel("").error);
  assert.ok(normalizeLabel("<img src=x onerror=alert(1)>").error);
  assert.ok(normalizeLabel("a".repeat(25)).error);
  assert.ok(normalizeLabel("https://evil.com").error, "no links in labels");
});

test("form: optional fields, half-filled rows and limits", () => {
  assert.equal(checkLinks(emptyLinksForm()).ok, true, "everything empty is fine");
  const f = { ...emptyLinksForm(), website: "example.com", extra: [{ label: "", url: "" }, { label: "Discord", url: "" }] };
  const r = checkLinks(f);
  assert.equal(r.ok, false);
  assert.equal(r.errors.extra[0].url, undefined, "a fully empty row is ignored");
  assert.ok(r.errors.extra[1].url, "a label without a link is an error");
  const six = { ...emptyLinksForm(), extra: Array.from({ length: 6 }, (_, i) => ({ label: `L${i}`, url: `https://e${i}.com` })) };
  assert.ok(checkLinks(six).errors.size);
  // Every field at its maximum length still fits the 2,048-byte on-chain cap (launch proven in LaunchMetadata.t.sol).
  const url = (h) => `https://${h}.example/` + "p".repeat(178); // 199-200 characters
  const max = {
    website: url("site"),
    x: "https://x.com/" + "h".repeat(180),
    telegram: "https://t.me/" + "g".repeat(180),
    extra: Array.from({ length: 5 }, (_, i) => ({ label: "Ä".repeat(23) + i, url: url(`e${i}`) })),
  };
  const r2 = checkLinks(max);
  assert.equal(r2.ok, true, JSON.stringify(r2.errors));
  const hexLen = (encodeLinks(r2.links).length - 2) / 2;
  assert.ok(hexLen <= 2048 + 8, `suffix ${hexLen} bytes`);
});

test("encode and decode round trip; no links means no suffix", () => {
  assert.equal(encodeLinks(checkLinks(emptyLinksForm()).links), undefined);
  const { links } = checkLinks({ website: "mopsy.example", x: "twitter.com/mopsy", telegram: "t.me/mopsy", extra: [{ label: "Docs", url: "docs.example/start" }] });
  const suffix = encodeLinks(links);
  assert.match(suffix, /4d4f50535901$/);
  const launchCall = "0x1234abcd" + "00".repeat(64); // stands in for the ABI-encoded launch(params)
  assert.deepEqual(decodeLinks(launchCall + suffix.slice(2)), links);
  assert.equal(decodeLinks(launchCall), undefined, "plain launch: no links");
});

test("decoding never trusts chain data", () => {
  const raw = (obj) => {
    const json = new TextEncoder().encode(JSON.stringify(obj));
    return "0xabcdef" + Buffer.from(json).toString("hex") + json.length.toString(16).padStart(4, "0") + "4d4f50535901";
  };
  const d = decodeLinks(raw({ v: 1, w: "javascript:alert(1)", x: "https://x.com/ok", t: "http://t.me/x", l: [["<b>", "https://e.com"], ["Docs", "data:text/html,x"], ["Fine", "https://fine.example"]] }));
  assert.deepEqual(d, { website: undefined, x: "https://x.com/ok", telegram: undefined, extra: [{ label: "Fine", url: "https://fine.example/" }] });
  assert.equal(decodeLinks(raw({ v: 2, w: "https://e.com" })), undefined, "unknown version");
  assert.equal(decodeLinks(raw({ v: 1, w: "javascript:x" })), undefined, "nothing valid left");
  assert.equal(decodeLinks("0xffff" + "4d4f50535901"), undefined, "length beyond the input");
  assert.equal(decodeLinks("0x" + "7b7b" + "0002" + "4d4f50535901"), undefined, "malformed JSON");
});
