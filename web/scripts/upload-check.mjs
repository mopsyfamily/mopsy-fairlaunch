// Server-side upload protections, checked against a real `next start` and a local mock of Pinata (nothing leaves
// the machine). Build first: NEXT_DIST_DIR=.next-upload npx next build, then: node scripts/upload-check.mjs
// Starts two servers (normal and pre-launch) with a dummy PINATA_JWT, runs every check, prints a summary, exits 1
// on any failure.
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";

const DIST = process.env.NEXT_DIST_DIR ?? ".next-upload";
const JWT = "test-dummy-jwt-not-a-real-secret";
const PNG = Buffer.from("89504e470d0a1a0a0000000d4948445200000001000000010806000000", "hex");
const sha = (b) => createHash("sha256").update(b).digest("hex");
const results = [];
const check = (name, ok, detail = "") => results.push({ name, ok, detail });

// Mock Pinata: records what it receives, answers like pinFileToIPFS.
const received = [];
const mock = createServer((req, res) => {
  const chunks = [];
  req.on("data", (c) => chunks.push(c)).on("end", () => {
    received.push({ auth: req.headers.authorization, body: Buffer.concat(chunks) });
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify({ IpfsHash: "bafkreigh2akiscaildcqabsyg3dfr6chu3fgpregiymsck7e7aqa4s52zy", PinSize: PNG.length, Timestamp: new Date().toISOString() }));
  });
});
await new Promise((r) => mock.listen(3290, "127.0.0.1", r));

function start(port, extra) {
  const env = { ...process.env, NEXT_DIST_DIR: DIST, PINATA_JWT: JWT, PINATA_API_URL: "http://127.0.0.1:3290/pinning/pinFileToIPFS", UPLOAD_LIMIT_PER_HOUR: "4", ...extra };
  const p = spawn(process.execPath, ["node_modules/next/dist/bin/next", "start", "--port", String(port)], { env, stdio: "ignore" });
  return p;
}
async function ready(url) {
  for (let i = 0; i < 60; i++) {
    try {
      if ((await fetch(url)).status) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error(`server at ${url} did not start`);
}
const post = (base, { file = PNG, type = "image/png", hash = sha(PNG), origin = base, ip = "203.0.113.1" } = {}) => {
  const form = new FormData();
  form.append("file", new Blob([file], { type }), "a");
  const headers = { "x-forwarded-for": ip };
  if (origin) headers.origin = origin;
  if (hash) headers["x-content-sha256"] = hash;
  return fetch(`${base}/api/upload`, { method: "POST", body: form, headers });
};

const A = "http://localhost:3213";
const B = "http://localhost:3214";
const servers = [start(3213, {}), start(3214, { MOPSY_PRELAUNCH: "1" })];
try {
  await ready(A);
  await ready(B);
  check("pre-launch site: uploads off (503)", (await post(B)).status === 503);
  check("no Origin header: 403", (await post(A, { origin: null })).status === 403);
  check("foreign Origin: 403", (await post(A, { origin: "https://evil.example" })).status === 403);
  check("missing browser hash: 400", (await post(A, { hash: null, ip: "203.0.113.2" })).status === 400);
  check("wrong browser hash: 400", (await post(A, { hash: sha(Buffer.from("x")), ip: "203.0.113.2" })).status === 400);
  const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>');
  check("SVG (scriptable): 415", (await post(A, { file: svg, type: "image/svg+xml", hash: sha(svg), ip: "203.0.113.3" })).status === 415);
  check("PNG declared as GIF: 415", (await post(A, { type: "image/gif", ip: "203.0.113.3" })).status === 415);
  const big = Buffer.concat([PNG, Buffer.alloc(1_100_000)]);
  check("over 1 MB: 413", (await post(A, { file: big, hash: sha(big), ip: "203.0.113.4" })).status === 413);
  const ok = await post(A, { ip: "203.0.113.5" });
  const body = await ok.json();
  check("valid PNG: 200 with CID, type and SHA-256", ok.status === 200 && body.cid?.startsWith("bafk") && body.mime === "image/png" && body.sha256 === sha(PNG), JSON.stringify(body));
  check("Pinata got the JWT as a Bearer header, server-side", received.at(-1)?.auth === `Bearer ${JWT}`);
  check("Pinata got the exact bytes", received.at(-1)?.body.includes(PNG));
  check("the JWT is not in the response", !JSON.stringify(body).includes(JWT));
  // Rate limit: 4 per IP per hour on this instance; the 5th from the same IP is refused.
  const statuses = [];
  for (let i = 0; i < 5; i++) statuses.push((await post(A, { ip: "198.51.100.7" })).status);
  const last = await post(A, { ip: "198.51.100.7" });
  check("rate limit: 5th upload from one IP gets 429 + Retry-After", statuses.slice(0, 4).every((s) => s === 200) && statuses[4] === 429 && Number(last.headers.get("retry-after")) > 0, statuses.join(","));
  check("another IP is not affected", (await post(A, { ip: "198.51.100.8" })).status === 200);
  // The JWT must never reach the browser: no client bundle or page contains it.
  const leaks = [];
  const walk = (d) => {
    for (const f of readdirSync(d)) {
      const p = join(d, f);
      if (statSync(p).isDirectory()) walk(p);
      else if (/\.(js|html|json|txt)$/.test(f) && readFileSync(p, "utf8").includes(JWT)) leaks.push(p);
    }
  };
  walk(join(DIST, "static"));
  const html = await (await fetch(`${A}/create`)).text();
  check("JWT absent from client bundles and pages", leaks.length === 0 && !html.includes(JWT), leaks.join(", "));
} finally {
  for (const s of servers) s.kill();
  mock.close();
}
for (const r of results) console.log(`${r.ok ? "PASS" : "FAIL"}  ${r.name}${r.ok || !r.detail ? "" : `  (${r.detail})`}`);
console.log(`\n${results.filter((r) => r.ok).length}/${results.length} passed`);
process.exit(results.every((r) => r.ok) ? 0 : 1);
