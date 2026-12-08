// Local-only server for the MOPSY Safe page (create + 2-of-3 test, ownership proof, reference renewals). Binds to
// 127.0.0.1 and serves three files, the local renewal (renewal.js) and a fresh HYPE/USD price (/price).
import { createServer } from "node:http";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { fetchHypeSources } from "./price.mjs";

const here = (p) => fileURLToPath(new URL(p, import.meta.url));
const PORT = Number(process.env.PORT ?? 8787);

// Refuse to start unless each of the 6 payloads in app.js is byte-identical to the audited one in the runbook.
const doc = readFileSync(here("../../docs/WALLET-SETUP-99901.md"), "utf8").replace(/\r/g, "");
const app = readFileSync(here("app.js"), "utf8").replace(/\r/g, "");
for (const kind of ["owner", "treasury"]) {
  const section = doc.split(new RegExp(`^## ${kind} Safe `, "m"))[1]?.split(/^## /m)[0] ?? "";
  const docBlocks = [...section.matchAll(/^```\n(0x[0-9a-f]+)\n```/gm)].map((m) => m[1]); // CREATE, approveHash, execTransaction
  const appSection = app.split(`\n  ${kind}: {`)[1] ?? "";
  ["payload", "approveData", "execData"].forEach((field, i) => {
    const appValue = appSection.match(new RegExp(`${field}:\\s*"(0x[0-9a-f]+)"`))?.[1];
    if (docBlocks.length !== 3 || !appValue || docBlocks[i] !== appValue) {
      console.error(`REFUSING TO START: app.js ${kind} ${field} differs from docs/WALLET-SETUP-99901.md.`);
      process.exit(1);
    }
  });
}

// The ownership proof (owner Safe, nonce 1) must equal docs/V2-ROLES-99901.md too.
{
  const deploy = readFileSync(here("../../docs/V2-ROLES-99901.md"), "utf8").replace(/\r/g, "");
  const section = deploy.split(/^## Ownership proof/m)[1] ?? "";
  const docBlocks = [...section.matchAll(/^```\n(0x[0-9a-f]+)\n```/gm)].map((m) => m[1]); // call, approveHash, execTransaction
  const appProof = app.split("\nconst PROOF = {")[1] ?? "";
  ["call", "approveData", "execData"].forEach((field, i) => {
    const appValue = appProof.match(new RegExp(`${field}:\\s*"(0x[0-9a-f]+)"`))?.[1];
    if (docBlocks.length !== 3 || !appValue || docBlocks[i] !== appValue) {
      console.error(`REFUSING TO START: app.js PROOF ${field} differs from docs/V2-ROLES-99901.md.`);
      process.exit(1);
    }
  });
}

const files = {
  "/": ["index.html", "text/html; charset=utf-8"],
  "/app.js": ["app.js", "text/javascript; charset=utf-8"],
  "/ethers.umd.min.js": ["node_modules/ethers/dist/ethers.umd.min.js", "text/javascript; charset=utf-8"],
};
// The renewal prepared by prepare-renewal.mjs (git-ignored, one per renewal). The page recomputes and checks it all.
const RENEWAL = resolve(here("."), process.env.RENEWAL_FILE ?? "renewal.local.json");
const TEST = /^http:\/\/127\.0\.0\.1:\d+$/.test(process.env.TEST_RPC ?? "");
// Fresh at every request (the page rechecks just before each signature); 10 s cache spares CoinGecko's rate limit.
// TEST_PRICE="hl,cg" replaces the sources, and only next to a local TEST_RPC fork.
let priceCache;
async function price() {
  if (TEST && process.env.TEST_PRICE) {
    const [hyperliquid, coingecko] = process.env.TEST_PRICE.split(",").map(Number);
    return { hyperliquid, coingecko, at: Date.now() };
  }
  if (!priceCache || Date.now() - priceCache.at > 10_000) priceCache = await fetchHypeSources();
  return priceCache;
}
const headers = {
  // The page's own requests: /price on this server only (MetaMask reads the chain). TEST_RPC opens a local fork for tests.
  "Content-Security-Policy": `default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'${TEST ? " " + process.env.TEST_RPC : ""}; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
  "X-Content-Type-Options": "nosniff",
  "Cache-Control": "no-store",
};

createServer(async (req, res) => {
  const path = new URL(req.url, "http://x").pathname;
  if (req.method !== "GET") return res.writeHead(404, headers).end("not found");
  if (path === "/price") {
    return res.writeHead(200, { ...headers, "Content-Type": "application/json" }).end(JSON.stringify(await price()));
  }
  if (path === "/renewal.js") {
    const r = existsSync(RENEWAL) ? JSON.parse(readFileSync(RENEWAL, "utf8")) : null; // JSON.stringify: data, never code
    return res.writeHead(200, { ...headers, "Content-Type": "text/javascript; charset=utf-8" }).end(`window.RENEWAL = ${JSON.stringify(r)};`);
  }
  const f = files[path];
  if (!f) return res.writeHead(404, headers).end("not found");
  res.writeHead(200, { ...headers, "Content-Type": f[1] }).end(readFileSync(here(f[0])));
}).listen(PORT, "127.0.0.1", () => {
  console.log(`Safe creation page (all 9 payloads match the runbooks): http://127.0.0.1:${PORT}/?safe=owner&step=approve1`);
  const r = existsSync(RENEWAL) && JSON.parse(readFileSync(RENEWAL, "utf8"));
  if (r) console.log(`Reference renewal ${r.startMcap} wei at Safe nonce ${r.nonce} (${r.safeTxHash}): http://127.0.0.1:${PORT}/?safe=owner&tx=ref&step=approve1`);
});
