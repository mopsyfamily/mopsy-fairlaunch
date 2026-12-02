/**
 * Token image upload: pins one image to IPFS through Pinata and returns its CID. The CID is content-addressed, and
 * the launch transaction records it, so anyone can check the image is the one the creator launched with.
 * Off unless PINATA_JWT is set (server-only; never sent to the browser). Same-origin requests only, 1 MB at most,
 * and the file's own bytes must be a PNG, JPEG, GIF or WebP matching its declared type.
 */
import { MAX_IMAGE_BYTES, sniffImage } from "@/lib/image";

const PINATA = "https://api.pinata.cloud/pinning/pinFileToIPFS";

const json = (status: number, body: object) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });

export async function POST(request: Request) {
  const jwt = process.env.PINATA_JWT;
  // The pre-launch site has nothing to launch, so it pins nothing.
  if (!jwt || process.env.MOPSY_PRELAUNCH === "1") return json(503, { error: "Image upload isn't set up on this site yet." });
  const origin = request.headers.get("origin");
  if (!origin || new URL(origin).host !== new URL(request.url).host) return json(403, { error: "Uploads come from this site only." });
  const length = Number(request.headers.get("content-length") ?? 0);
  if (length > MAX_IMAGE_BYTES + 64_000) return json(413, { error: "Images can be 1 MB at most." });

  let file: File | null;
  try {
    file = (await request.formData()).get("file") as File | null;
  } catch {
    return json(400, { error: "Send the image as a file." });
  }
  if (!file || typeof file === "string") return json(400, { error: "Send the image as a file." });
  if (file.size > MAX_IMAGE_BYTES) return json(413, { error: "Images can be 1 MB at most." });
  const bytes = new Uint8Array(await file.arrayBuffer());
  const mime = sniffImage(bytes);
  if (!mime || mime !== file.type) return json(415, { error: "Use a PNG, JPEG, GIF or WebP image." });

  const form = new FormData();
  form.append("file", new Blob([bytes], { type: mime }), "token-image");
  form.append("pinataOptions", JSON.stringify({ cidVersion: 1 }));
  const r = await fetch(PINATA, { method: "POST", headers: { Authorization: `Bearer ${jwt}` }, body: form });
  if (!r.ok) return json(502, { error: "IPFS pinning failed. Try again." });
  const { IpfsHash } = (await r.json()) as { IpfsHash?: string };
  if (!IpfsHash) return json(502, { error: "IPFS pinning failed. Try again." });
  return json(200, { cid: IpfsHash, mime });
}
