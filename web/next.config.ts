import type { NextConfig } from "next";

// Content-Security-Policy, built at build/start time from the same NEXT_PUBLIC_ values the app uses.
const dev = process.env.NODE_ENV === "development";
const PUBLIC_RPC = "https://rpc.elysium.kinetiq.xyz"; // same as PUBLIC_RPCS in src/lib/chain.ts
const PUBLIC_RPCS = [PUBLIC_RPC, "https://rpc-elysium-mainnet.t.conduit.xyz"];
const configured = (process.env.NEXT_PUBLIC_RPC_URL || PUBLIC_RPC)
  .split(",")
  .map((u) => u.trim())
  .filter(Boolean)
  .map((u) => {
    try {
      return new URL(u).origin;
    } catch {
      return "";
    }
  })
  .filter(Boolean);
// chain.ts falls back to the public RPCs when every configured endpoint is https, so the policy must allow them too.
const rpcOrigins = configured.every((o) => o.startsWith("https:")) ? [...configured, ...PUBLIC_RPCS.map((u) => new URL(u).origin)] : configured;
// Token images come from an IPFS gateway. (HYPE/USD is read server-side by /api/hype-usd: no browser origin.)
const ipfsGateway = (() => {
  try {
    return new URL(process.env.NEXT_PUBLIC_IPFS_GATEWAY || "https://gateway.pinata.cloud").origin;
  } catch {
    return "https://gateway.pinata.cloud";
  }
})();
const csp = [
  "default-src 'self'",
  // Next.js inlines its bootstrap scripts; no third-party script origin is allowed.
  `script-src 'self' 'unsafe-inline'${dev ? " 'unsafe-eval'" : ""}`,
  "style-src 'self' 'unsafe-inline'",
  `img-src 'self' data: blob: ${ipfsGateway}`, // wallet icons arrive as data: URIs (EIP-6963)
  "font-src 'self'",
  // Reads go only to the configured RPCs. Wallet extensions talk to the page through window.ethereum, not the network.
  // The IPFS gateway: token images are fetched as bytes and hash-checked before display (src/lib/image.ts).
  `connect-src 'self' ${[...new Set([...rpcOrigins, ipfsGateway])].join(" ")}${dev ? " ws:" : ""}`,
  "frame-src 'none'",
  "worker-src 'self' blob:",
  "manifest-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
  // Only when every RPC is https: a local fork RPC (http://127.0.0.1) would otherwise be upgraded and break.
  ...(rpcOrigins.every((o) => o.startsWith("https:")) && !dev ? ["upgrade-insecure-requests"] : []),
]
  .map((d) => d.replace(/\s+/g, " ").trim())
  .join("; ");

const nextConfig: NextConfig = {
  // E2E builds against a local Elysium fork use their own output folder (see e2e/README.md).
  distDir: process.env.NEXT_DIST_DIR || ".next",
  cacheComponents: true,
  partialPrefetching: true,
  // A wallet app must never be framed (clickjacking a signing button).
  async headers() {
    return [
      {
        source: "/(.*)",
        headers: [
          { key: "Content-Security-Policy", value: csp },
          { key: "X-Frame-Options", value: "DENY" },
          // No wallet popup needs this window as its opener (extensions inject window.ethereum).
          { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
          { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=()" },
        ],
      },
    ];
  },
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
