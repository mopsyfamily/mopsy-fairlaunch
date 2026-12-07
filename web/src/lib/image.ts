import type { IMAGE_TYPES } from "./links"; // type only: keeps this module loadable by Node directly

/** Token images: 1 MB at most (GIFs included). */
export const MAX_IMAGE_BYTES = 1_000_000;

/** The image type the bytes actually are, or undefined. */
export function sniffImage(b: Uint8Array): (typeof IMAGE_TYPES)[number] | undefined {
  const ascii = (i: number, n: number) => String.fromCharCode(...b.subarray(i, i + n));
  if (b.length >= 8 && b[0] === 0x89 && ascii(1, 3) === "PNG" && b[4] === 0x0d && b[5] === 0x0a) return "image/png";
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (b.length >= 6 && (ascii(0, 6) === "GIF87a" || ascii(0, 6) === "GIF89a")) return "image/gif";
  if (b.length >= 12 && ascii(0, 4) === "RIFF" && ascii(8, 4) === "WEBP") return "image/webp";
  return undefined;
}

/** SHA-256 of the bytes, lowercase hex (Web Crypto: browsers and Node alike). */
export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const d = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes as BufferSource));
  return Array.from(d, (x) => x.toString(16).padStart(2, "0")).join("");
}

/** Server-side checks on an uploaded image: size, real type matching the declared one, and the client's hash. */
export type UploadCheck = { error: string; status: number } | { mime: (typeof IMAGE_TYPES)[number]; sha256: string };
export async function checkUpload(bytes: Uint8Array, declaredType: string, declaredSha?: string | null): Promise<UploadCheck> {
  if (bytes.length === 0 || bytes.length > MAX_IMAGE_BYTES) return { error: "Images can be 1 MB at most.", status: 413 };
  const mime = sniffImage(bytes);
  if (!mime || mime !== declaredType) return { error: "Use a PNG, JPEG, GIF or WebP image.", status: 415 };
  const sha256 = await sha256Hex(bytes);
  if (!declaredSha || declaredSha.toLowerCase() !== sha256) return { error: "The file changed on the way. Try again.", status: 400 };
  return { mime, sha256 };
}

/**
 * Fixed-window rate limit, per key and in total, in this server instance's memory. Several instances each keep their
 * own count: pair it with the host's firewall rate limiting in production (docs/DEPLOYMENT.md, "Image uploads").
 */
export class RateLimiter {
  private hits = new Map<string, { start: number; n: number }>();
  private total = { start: 0, n: 0 };
  private perKey: number;
  private overall: number;
  private windowMs: number;
  constructor(perKey: number, overall: number, windowMs: number) {
    this.perKey = perKey;
    this.overall = overall;
    this.windowMs = windowMs;
  }
  check(key: string, now = Date.now()): { ok: true } | { ok: false; retryAfterSec: number } {
    if (now - this.total.start >= this.windowMs) this.total = { start: now, n: 0 };
    let k = this.hits.get(key);
    if (!k || now - k.start >= this.windowMs) {
      k = { start: now, n: 0 };
      this.hits.set(key, k);
    }
    if (k.n >= this.perKey || this.total.n >= this.overall) {
      const until = Math.max(k.n >= this.perKey ? k.start : 0, this.total.n >= this.overall ? this.total.start : 0) + this.windowMs;
      return { ok: false, retryAfterSec: Math.max(1, Math.ceil((until - now) / 1000)) };
    }
    k.n++;
    this.total.n++;
    if (this.hits.size > 10_000) for (const [key2, v] of this.hits) if (now - v.start >= this.windowMs) this.hits.delete(key2);
    return { ok: true };
  }
}

/** Where the app fetches IPFS images from. Any gateway works: the hash recorded at launch pins the content. */
export const IPFS_GATEWAY = (process.env.NEXT_PUBLIC_IPFS_GATEWAY || "https://gateway.pinata.cloud").replace(/\/$/, "");
export const ipfsUrl = (cid: string) => `${IPFS_GATEWAY}/ipfs/${cid}`;

/**
 * Fetch an image by CID and check it is exactly what the launch recorded (size, type and SHA-256) before showing it.
 * A gateway can serve anything; only verified bytes are displayed.
 */
export async function fetchVerifiedImage(img: { cid: string; mime: string; sha256: string }): Promise<Blob> {
  const r = await fetch(ipfsUrl(img.cid));
  if (!r.ok) throw new Error(`gateway answered ${r.status}`);
  const bytes = new Uint8Array(await r.arrayBuffer());
  if (bytes.length > MAX_IMAGE_BYTES) throw new Error("too large");
  if (sniffImage(bytes) !== img.mime) throw new Error("wrong type");
  if ((await sha256Hex(bytes)) !== img.sha256) throw new Error("hash mismatch");
  return new Blob([bytes as BlobPart], { type: img.mime });
}
