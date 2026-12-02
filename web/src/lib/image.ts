import { IMAGE_TYPES } from "./links";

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

/** Where the app shows IPFS images from. Any gateway works: the CID pins the content. */
export const IPFS_GATEWAY = (process.env.NEXT_PUBLIC_IPFS_GATEWAY || "https://ipfs.io").replace(/\/$/, "");
export const ipfsUrl = (cid: string) => `${IPFS_GATEWAY}/ipfs/${cid}`;
