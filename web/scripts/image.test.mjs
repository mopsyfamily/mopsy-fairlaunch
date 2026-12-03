// node --test scripts/image.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { RateLimiter, checkUpload, sha256Hex, sniffImage } from "../src/lib/image.ts";
import { decodeLinks, encodeLinks, normalizeImage } from "../src/lib/links.ts";

const PNG = Uint8Array.from(Buffer.from("89504e470d0a1a0a0000000d4948445200000001000000010806000000", "hex"));
const GIF = Uint8Array.from(Buffer.from("GIF89a\x01\x00\x01\x00", "latin1"));
const sha = (b) => createHash("sha256").update(b).digest("hex");

test("type sniffing reads the bytes, not the name", () => {
  assert.equal(sniffImage(PNG), "image/png");
  assert.equal(sniffImage(GIF), "image/gif");
  assert.equal(sniffImage(Uint8Array.from(Buffer.from("RIFF\0\0\0\0WEBPVP8 ", "latin1"))), "image/webp");
  assert.equal(sniffImage(Uint8Array.from([0xff, 0xd8, 0xff, 0xe0])), "image/jpeg");
  assert.equal(sniffImage(Uint8Array.from(Buffer.from("<svg onload=alert(1)>"))), undefined, "SVG (scriptable) refused");
});

test("server check: size, declared type, and the browser's hash must all agree", async () => {
  assert.equal(await sha256Hex(PNG), sha(PNG));
  assert.deepEqual(await checkUpload(PNG, "image/png", sha(PNG)), { mime: "image/png", sha256: sha(PNG) });
  assert.equal((await checkUpload(PNG, "image/gif", sha(PNG))).status, 415, "declared type must match");
  assert.equal((await checkUpload(PNG, "image/png", sha(GIF))).status, 400, "hash must match");
  assert.equal((await checkUpload(PNG, "image/png", undefined)).status, 400, "hash is required");
  assert.equal((await checkUpload(new Uint8Array(1_000_001), "image/png", "x")).status, 413);
  assert.equal((await checkUpload(new Uint8Array(0), "image/png", "x")).status, 413);
});

test("rate limit: per IP and in total, reset each window", () => {
  const rl = new RateLimiter(2, 3, 1000);
  assert.equal(rl.check("a", 0).ok, true);
  assert.equal(rl.check("a", 10).ok, true);
  const third = rl.check("a", 20);
  assert.equal(third.ok, false, "third from the same IP");
  assert.equal(third.retryAfterSec, 1);
  assert.equal(rl.check("b", 30).ok, true);
  assert.equal(rl.check("c", 40).ok, false, "instance total reached");
  assert.equal(rl.check("a", 1001).ok, true, "new window");
});

test("on-chain image record needs CID, type and SHA-256; it round-trips", () => {
  const cid = "bafkreigh2akiscaildcqabsyg3dfr6chu3fgpregiymsck7e7aqa4s52zy";
  assert.equal(normalizeImage({ cid, mime: "image/png" }), undefined, "no hash: not shown");
  assert.equal(normalizeImage({ cid, mime: "image/svg+xml", sha256: sha(PNG) }), undefined);
  assert.equal(normalizeImage({ cid: "not-a-cid", mime: "image/png", sha256: sha(PNG) }), undefined);
  const image = { cid, mime: "image/png", sha256: sha(PNG) };
  const suffix = encodeLinks({ extra: [], image });
  assert.deepEqual(decodeLinks(`0xdeadbeef${suffix.slice(2)}`), { website: undefined, x: undefined, telegram: undefined, extra: [], image });
});
