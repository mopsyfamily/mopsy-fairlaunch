// Local-only server for the Owner/Treasury Safe creation page. Binds to 127.0.0.1 and serves exactly three files.
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const here = (p) => fileURLToPath(new URL(p, import.meta.url));
const PORT = Number(process.env.PORT ?? 8787);

// Refuse to start unless each payload in app.js is byte-identical to the audited one in the runbook.
const doc = readFileSync(here("../../docs/WALLET-SETUP-99901.md"), "utf8").replace(/\r/g, "");
const app = readFileSync(here("app.js"), "utf8").replace(/\r/g, "");
for (const kind of ["owner", "treasury"]) {
  const section = doc.split(new RegExp(`^## ${kind} Safe `, "m"))[1]?.split(/^## /m)[0] ?? "";
  const docPayload = section.match(/^```\n(0x1688f0b9[0-9a-f]+)\n```/m)?.[1];
  const appPayload = app.split(`\n  ${kind}: {`)[1]?.match(/payload:\s*"(0x[0-9a-f]+)"/)?.[1];
  if (!docPayload || docPayload !== appPayload) {
    console.error(`REFUSING TO START: app.js ${kind} payload differs from docs/WALLET-SETUP-99901.md (${kind} Safe CREATE).`);
    process.exit(1);
  }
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
  console.log(`Safe creation page (both payloads match the runbook): http://127.0.0.1:${PORT}/?safe=treasury`);
});
