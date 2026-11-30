// Production environment check for the MOPSY web build. Run: npm run check:env  (reads .env.production.local,
// .env.local, then the process environment, like Next.js). Fails with every problem listed; prints no values except
// public identifiers. Network checks (chain id, factory code) need the RPCs to answer.
//   --offline   skip the network checks
import { existsSync, readFileSync } from "node:fs";

const files = [".env.production.local", ".env.local", ".env.production", ".env"];
const env = {};
for (const f of files.slice().reverse()) {
  if (!existsSync(f)) continue;
  for (const line of readFileSync(f, "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (m) env[m[1]] = m[2].replace(/^["']|["']$/g, "");
  }
}
Object.assign(env, Object.fromEntries(Object.entries(process.env).filter(([k]) => k.startsWith("NEXT_PUBLIC_"))));

const errors = [];
const notes = [];
const offline = process.argv.includes("--offline");

// Anything NEXT_PUBLIC_ is shipped to every browser: no secrets, ever.
for (const k of Object.keys(env)) {
  if (k.startsWith("NEXT_PUBLIC_") && /SECRET|PRIVATE|MNEMONIC|PASSWORD|_KEY$/.test(k) && env[k]) {
    errors.push(`${k} looks like a secret and would be published to every visitor. Remove it.`);
  }
}

const factory = env.NEXT_PUBLIC_FACTORY ?? "";
if (!/^0x[0-9a-fA-F]{40}$/.test(factory)) errors.push("NEXT_PUBLIC_FACTORY must be the deployed factory address (deployments/99901.json).");

const rpcs = (env.NEXT_PUBLIC_RPC_URL || "https://rpc.elysium.kinetiq.xyz").split(",").map((s) => s.trim()).filter(Boolean);
for (const u of rpcs) {
  let url;
  try {
    url = new URL(u);
  } catch {
    errors.push(`NEXT_PUBLIC_RPC_URL entry is not a URL: ${u.slice(0, 40)}…`);
    continue;
  }
  if (url.protocol !== "https:") errors.push(`RPC ${url.host} must use https in production.`);
  if (url.pathname.length > 12 || url.search) {
    notes.push(`RPC ${url.host} carries a path or query (likely an API key). It is visible to every visitor: restrict it by origin at the provider, or proxy it.`);
  }
}
if (!env.NEXT_PUBLIC_RPC_URL) notes.push("NEXT_PUBLIC_RPC_URL is unset: the public, rate-limited Elysium RPC will serve every visitor.");

const privy = env.NEXT_PUBLIC_PRIVY_APP_ID ?? "";
if (privy) {
  if (!/^c[a-z0-9]{24}$/.test(privy)) errors.push("NEXT_PUBLIC_PRIVY_APP_ID is set but malformed (expected c + 24 lowercase letters/digits): the app would silently fall back to the browser wallet.");
  const client = env.NEXT_PUBLIC_PRIVY_CLIENT_ID ?? "";
  if (client && !/^client-[A-Za-z0-9]+$/.test(client)) errors.push("NEXT_PUBLIC_PRIVY_CLIENT_ID is malformed (expected client-…).");
  if (!client) notes.push("NEXT_PUBLIC_PRIVY_CLIENT_ID is unset: create a production app client in the Privy dashboard.");
  const wc = env.NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID ?? "";
  if (wc && !/^[0-9a-f]{32}$/.test(wc)) errors.push("NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID is malformed (expected 32 hex characters).");
  if (!wc) notes.push("NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID is unset: mobile wallets via QR code will not be offered.");
} else {
  notes.push("Privy is off: wallets connect through the browser extension only.");
}

async function rpc(url, method, params = []) {
  const r = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }), signal: AbortSignal.timeout(10_000) });
  const j = await r.json();
  if (j.error) throw new Error(j.error.message);
  return j.result;
}

if (!offline) {
  for (const u of rpcs) {
    const host = (() => {
      try {
        return new URL(u).host;
      } catch {
        return u;
      }
    })();
    try {
      const id = parseInt(await rpc(u, "eth_chainId"), 16);
      if (id !== 99901) errors.push(`RPC ${host} serves chain ${id}, not Elysium (99901).`);
      else if (/^0x[0-9a-fA-F]{40}$/.test(factory)) {
        const code = await rpc(u, "eth_getCode", [factory, "latest"]);
        if (!code || code === "0x") errors.push(`No contract at NEXT_PUBLIC_FACTORY on ${host}.`);
        else {
          // A MOPSY factory answers hook() with a non-zero address and launchCount() with a number.
          const call = (data) => rpc(u, "eth_call", [{ to: factory, data }, "latest"]).catch(() => "0x");
          const [hook, count] = await Promise.all([call("0x7f5a7c7b"), call("0x27cca59f")]);
          if (hook.length !== 66 || /^0x0*$/.test(hook) || count.length !== 66) {
            errors.push(`NEXT_PUBLIC_FACTORY on ${host} is not a MOPSY factory (no hook() / launchCount()).`);
          } else notes.push(`factory hook 0x${hook.slice(26)}, ${BigInt(count)} launch(es).`);
        }
      }
    } catch (e) {
      errors.push(`RPC ${host} did not answer: ${String(e.message ?? e).slice(0, 80)}`);
    }
  }
}

for (const n of notes) console.log(`note: ${n}`);
if (errors.length) {
  for (const e of errors) console.error(`error: ${e}`);
  process.exit(1);
}
console.log(`ok: factory ${factory}, ${rpcs.length} RPC endpoint(s)${privy ? ", Privy on" : ", Privy off"}${offline ? " (offline)" : ""}`);
