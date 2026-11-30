import type { NextConfig } from "next";

// Content-Security-Policy, built at build/start time from the same NEXT_PUBLIC_ values the app uses.
const dev = process.env.NODE_ENV === "development";
const rpcOrigins = (process.env.NEXT_PUBLIC_RPC_URL || "https://rpc.elysium.kinetiq.xyz")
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
const privy = !!process.env.NEXT_PUBLIC_PRIVY_APP_ID;
// Privy's documented origins: its auth iframe, WalletConnect relay and verify iframes, Coinbase Wallet's relay,
// Privy's RPC proxy and Cloudflare Turnstile. Only allowed when Privy is configured.
const privySrc = privy
  ? {
      script: ["https://challenges.cloudflare.com"],
      frame: ["https://auth.privy.io", "https://verify.walletconnect.com", "https://verify.walletconnect.org", "https://challenges.cloudflare.com"],
      connect: [
        "https://auth.privy.io",
        "wss://relay.walletconnect.com",
        "wss://relay.walletconnect.org",
        "wss://www.walletlink.org",
        "https://*.rpc.privy.systems",
        "https://explorer-api.walletconnect.com",
        "https://api.web3modal.org",
        "https://pulse.walletconnect.org",
      ],
      img: ["https:"], // wallet logos from WalletConnect's registry
    }
  : { script: [], frame: [], connect: [], img: [] };
const csp = [
  "default-src 'self'",
  // Next.js inlines its bootstrap scripts; no third-party script origin is allowed except Privy's captcha.
  `script-src 'self' 'unsafe-inline'${dev ? " 'unsafe-eval'" : ""} ${privySrc.script.join(" ")}`,
  "style-src 'self' 'unsafe-inline'",
  `img-src 'self' data: blob: ${privySrc.img.join(" ")}`,
  "font-src 'self'",
  `connect-src 'self' ${[...new Set(rpcOrigins)].join(" ")} ${privySrc.connect.join(" ")}${dev ? " ws:" : ""}`,
  `frame-src ${privySrc.frame.length ? privySrc.frame.join(" ") : "'none'"}`,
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
          // Wallet popups (Coinbase, Privy) need their opener; nothing else may share this window.
          { key: "Cross-Origin-Opener-Policy", value: "same-origin-allow-popups" },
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
