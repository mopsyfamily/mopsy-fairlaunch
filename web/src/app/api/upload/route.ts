/**
 * Token image upload: pins one image to IPFS through Pinata and returns its CID and SHA-256. The launch records both;
 * pages show the image only after checking its bytes against that hash.
 * Off unless PINATA_JWT is set (server-only; never sent to the browser) and always off on the pre-launch site.
 * Checks, in order: same origin, rate limit (per IP and per instance), size, real type matching the declared one,
 * and the browser's hash matching the bytes received.
 */
import { RateLimiter, checkUpload } from "@/lib/image";

// Overridable only to point tests at a local mock (scripts/upload-check.mjs); anything else must be https.
const PINATA = (() => {
  const u = process.env.PINATA_API_URL;
  if (!u) return "https://api.pinata.cloud/pinning/pinFileToIPFS";
  const url = new URL(u);
  return url.protocol === "https:" || ["127.0.0.1", "localhost"].includes(url.hostname) ? u : "https://api.pinata.cloud/pinning/pinFileToIPFS";
})();
const limiter = new RateLimiter(Number(process.env.UPLOAD_LIMIT_PER_HOUR ?? 10), Number(process.env.UPLOAD_LIMIT_TOTAL_PER_HOUR ?? 300), 3_600_000);

const json = (status: number, body: object, extra: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store", ...extra } });

export async function POST(request: Request) {
  const jwt = process.env.PINATA_JWT;
  if (!jwt || process.env.MOPSY_PRELAUNCH === "1") return json(503, { error: "Image upload isn't set up on this site yet." });
  const origin = request.headers.get("origin");
  if (!origin || new URL(origin).host !== new URL(request.url).host) return json(403, { error: "Uploads come from this site only." });
  const ip = (request.headers.get("x-forwarded-for")?.split(",")[0] ?? request.headers.get("x-real-ip") ?? "unknown").trim();
  const rl = limiter.check(ip);
  if (!rl.ok) return json(429, { error: "Too many uploads. Try again later." }, { "Retry-After": String(rl.retryAfterSec) });
  if (Number(request.headers.get("content-length") ?? 0) > 1_100_000) return json(413, { error: "Images can be 1 MB at most." });

  let file: File | null;
  try {
    file = (await request.formData()).get("file") as File | null;
  } catch {
    return json(400, { error: "Send the image as a file." });
  }
  if (!file || typeof file === "string") return json(400, { error: "Send the image as a file." });
  const bytes = new Uint8Array(await file.arrayBuffer());
  const checked = await checkUpload(bytes, file.type, request.headers.get("x-content-sha256"));
  if ("error" in checked) return json(checked.status, { error: checked.error });

  const form = new FormData();
  form.append("file", new Blob([bytes], { type: checked.mime }), `mopsy-${checked.sha256.slice(0, 16)}`);
  form.append("pinataOptions", JSON.stringify({ cidVersion: 1 }));
  form.append("pinataMetadata", JSON.stringify({ name: `mopsy-${checked.sha256.slice(0, 16)}`, keyvalues: { sha256: checked.sha256 } }));
  const r = await fetch(PINATA, { method: "POST", headers: { Authorization: `Bearer ${jwt}` }, body: form }).catch(() => undefined);
  if (!r?.ok) return json(502, { error: "IPFS pinning failed. Try again." });
  const { IpfsHash } = (await r.json()) as { IpfsHash?: string };
  if (!IpfsHash) return json(502, { error: "IPFS pinning failed. Try again." });
  return json(200, { cid: IpfsHash, mime: checked.mime, sha256: checked.sha256 });
}
