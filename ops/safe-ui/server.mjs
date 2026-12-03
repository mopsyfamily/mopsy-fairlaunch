// Local-only server for the MOPSY Safe page (create + 2-of-3 test). Binds to 127.0.0.1 and serves exactly three files.
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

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

// The ownership proof (owner Safe, nonce 1) must equal docs/MAINNET-DEPLOY-99901.md too.
{
  const deploy = readFileSync(here("../../docs/MAINNET-DEPLOY-99901.md"), "utf8").replace(/\r/g, "");
  const section = deploy.split(/^## Ownership proof/m)[1] ?? "";
  const docBlocks = [...section.matchAll(/^```\n(0x[0-9a-f]+)\n```/gm)].map((m) => m[1]); // call, approveHash, execTransaction
  const appProof = app.split("\nconst PROOF = {")[1] ?? "";
  ["call", "approveData", "execData"].forEach((field, i) => {
    const appValue = appProof.match(new RegExp(`${field}:\\s*"(0x[0-9a-f]+)"`))?.[1];
    if (docBlocks.length !== 3 || !appValue || docBlocks[i] !== appValue) {
      console.error(`REFUSING TO START: app.js PROOF ${field} differs from docs/MAINNET-DEPLOY-99901.md.`);
      process.exit(1);
    }
  });
}

const files = {
  "/": ["index.html", "text/html; charset=utf-8"],
  "/app.js": ["app.js", "text/javascript; charset=utf-8"],
  "/ethers.umd.min.js": ["node_modules/ethers/dist/ethers.umd.min.js", "text/javascript; charset=utf-8"],
};
const headers = {
  // The page makes no network requests itself (MetaMask does). TEST_RPC only opens a local fork for testing.
  "Content-Security-Policy": `default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src ${/^http:\/\/127\.0\.0\.1:\d+$/.test(process.env.TEST_RPC ?? "") ? process.env.TEST_RPC : "'none'"}; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
  "X-Content-Type-Options": "nosniff",
  "Cache-Control": "no-store",
};

createServer((req, res) => {
  const f = files[new URL(req.url, "http://x").pathname];
  if (!f || req.method !== "GET") return res.writeHead(404, headers).end("not found");
  res.writeHead(200, { ...headers, "Content-Type": f[1] }).end(readFileSync(here(f[0])));
}).listen(PORT, "127.0.0.1", () => {
  console.log(`Safe creation page (all 9 payloads match the runbooks): http://127.0.0.1:${PORT}/?safe=owner&step=approve1`);
});
