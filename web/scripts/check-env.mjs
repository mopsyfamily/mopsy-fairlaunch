// Production environment check for the MOPSY web build. Run: npm run check:env  (reads .env.production.local,
// .env.local, then the process environment, like Next.js). Fails with every problem listed; prints no values except
// public identifiers. Network checks (chain id, factory code, hook, owner) go to BUILD_RPC_URL, a server-only
// endpoint (default: the public Elysium RPC); the browser RPCs in NEXT_PUBLIC_RPC_URL are checked offline only and
// never contacted here, because an origin-restricted key rightly refuses a server without a browser Origin.
//   --offline   skip the network checks
import { existsSync, readFileSync } from "node:fs";
import { getAddress, keccak256 } from "viem";
import { privateKeyToAccount } from "viem/accounts";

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
const PUBLIC_RPC = "https://rpc.elysium.kinetiq.xyz";

const errors = [];
const notes = [];
const offline = process.argv.includes("--offline");

// Anything NEXT_PUBLIC_ is shipped to every browser: no secrets, ever.
for (const k of Object.keys(env)) {
  // By name, and by value: a JWT (such as the Pinata key) is a secret whatever the variable is called.
  const jwt = /^eyJ[\w-]+\.[\w-]+\.[\w-]+$/.test(String(env[k] ?? "").trim());
  if (k.startsWith("NEXT_PUBLIC_") && env[k] && (/SECRET|PRIVATE|MNEMONIC|PASSWORD|JWT|TOKEN|_KEY$/.test(k) || jwt)) {
    errors.push(`${k} looks like a secret and would be published to every visitor. Remove it.`);
  }
}

const factory = env.NEXT_PUBLIC_FACTORY ?? "";
// Before the contracts exist the site may ship with no factory, but only when that is said out loud: every page then
// says MOPSY is not live yet. MOPSY_PRELAUNCH is a build setting, not NEXT_PUBLIC_: it never reaches the browser.
const prelaunch = (process.env.MOPSY_PRELAUNCH ?? env.MOPSY_PRELAUNCH) === "1";
if (prelaunch && factory) errors.push("MOPSY_PRELAUNCH=1 and NEXT_PUBLIC_FACTORY are both set. After deployment, remove MOPSY_PRELAUNCH.");
else if (prelaunch) notes.push("pre-launch build: no factory, every page says MOPSY is not live yet.");
else if (!/^0x[0-9a-fA-F]{40}$/.test(factory))
  errors.push("NEXT_PUBLIC_FACTORY must be the deployed factory address (deployments/99901.json). Before deployment, set MOPSY_PRELAUNCH=1 instead.");

const rpcs = (env.NEXT_PUBLIC_RPC_URL || PUBLIC_RPC).split(",").map((s) => s.trim()).filter(Boolean);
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

// The build's own RPC: server-only (no NEXT_PUBLIC_ prefix, never referenced by app code, so never in a bundle).
// https, except a loopback address for a local fork. Only its host is ever printed.
if (env.NEXT_PUBLIC_BUILD_RPC_URL) errors.push("NEXT_PUBLIC_BUILD_RPC_URL would publish the build RPC to every visitor. Use BUILD_RPC_URL.");
const buildRpcs = [];
for (const u of (process.env.BUILD_RPC_URL || env.BUILD_RPC_URL || PUBLIC_RPC).split(",").map((s) => s.trim()).filter(Boolean)) {
  let url;
  try {
    url = new URL(u);
  } catch {
    errors.push("BUILD_RPC_URL entry is not a URL.");
    continue;
  }
  const loopback = ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
  if (url.protocol !== "https:" && !(url.protocol === "http:" && loopback)) errors.push(`BUILD_RPC_URL ${url.host} must use https.`);
  else buildRpcs.push(u);
}
notes.push(`build checks via ${buildRpcs.map((u) => new URL(u).host).join(", ") || "(none)"}; browser RPCs are not contacted at build time.`);

// Wallet connection is browser wallets only; leftover Privy/WalletConnect ids would do nothing.
for (const k of ["NEXT_PUBLIC_PRIVY_APP_ID", "NEXT_PUBLIC_PRIVY_CLIENT_ID", "NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID"]) {
  if (env[k]) notes.push(`${k} is set but unused (Privy was removed): delete it.`);
}

// Social fee claims (server-only, all optional): without them /claim says claims aren't open yet. Values are never
// printed; for the attester only its public address is.
const secretEnv = (k) => process.env[k] ?? env[k];
const sessionSecret = secretEnv("SOCIAL_SESSION_SECRET");
const attesterKey = secretEnv("ATTESTER_PRIVATE_KEY");
let attesterAddress;
if (sessionSecret && sessionSecret.length < 32) errors.push("SOCIAL_SESSION_SECRET must be at least 32 random characters.");
if (attesterKey) {
  if (!/^0x[0-9a-fA-F]{64}$/.test(attesterKey)) errors.push("ATTESTER_PRIVATE_KEY must be a 0x-prefixed 32-byte hex key.");
  else attesterAddress = privateKeyToAccount(attesterKey).address;
}
for (const [id, secret] of [["GITHUB_CLIENT_ID", "GITHUB_CLIENT_SECRET"], ["X_CLIENT_ID", "X_CLIENT_SECRET"]]) {
  if (!!secretEnv(id) !== !!secretEnv(secret)) errors.push(`${id} and ${secret} must be set together.`);
}
// SOCIAL_SIGNIN_PREVIEW=1: sign-in testing on a pre-launch preview. Never in production; it needs no attester key,
// because claims stay closed.
const signinPreview = secretEnv("SOCIAL_SIGNIN_PREVIEW") === "1";
if (signinPreview && secretEnv("VERCEL_ENV") === "production") errors.push("SOCIAL_SIGNIN_PREVIEW is for preview deployments only: remove it from Production.");
const socialAny = ["SOCIAL_SESSION_SECRET", "ATTESTER_PRIVATE_KEY", "GITHUB_CLIENT_ID", "X_CLIENT_ID"].some((k) => secretEnv(k));
if (socialAny && !(sessionSecret && (attesterKey || signinPreview)))
  errors.push("Social claims need both SOCIAL_SESSION_SECRET and ATTESTER_PRIVATE_KEY (a sign-in preview needs only the secret).");
if (!socialAny) notes.push("social fee claims are off (no SOCIAL_SESSION_SECRET / ATTESTER_PRIVATE_KEY).");
else {
  // Rate limits and the sign-out denylist must be shared by every instance; Vercel runs many.
  // Read the way the app reads them (store.ts cleanEnvValue): surrounding quotes and whitespace don't matter.
  const clean = (v) => v?.trim().replace(/^(["'])(.*)\1$/, "$2").trim() || undefined;
  const redisUrl = clean(secretEnv("UPSTASH_REDIS_REST_URL")) || clean(secretEnv("KV_REST_API_URL"));
  const redisToken = clean(secretEnv("UPSTASH_REDIS_REST_TOKEN")) || clean(secretEnv("KV_REST_API_TOKEN"));
  const redis = redisUrl && redisToken;
  if (redisUrl) {
    let ok = false;
    try {
      const u = new URL(redisUrl);
      ok = u.protocol === "https:" && !u.username && !u.password;
    } catch {}
    if (!ok) errors.push("UPSTASH_REDIS_REST_URL (or KV_REST_API_URL) must be the database's https REST URL, like https://<name>.upstash.io.");
  }
  if (redisToken && !/^[A-Za-z0-9_=-]{20,}$/.test(redisToken))
    errors.push("UPSTASH_REDIS_REST_TOKEN (or KV_REST_API_TOKEN) doesn't look like a REST token: paste the standard token, with no spaces or line breaks inside.");
  if (secretEnv("VERCEL") && !redis)
    errors.push("Social claims on Vercel need a shared store: set UPSTASH_REDIS_REST_URL and UPSTASH_REDIS_REST_TOKEN (or Vercel KV's KV_REST_API_URL and KV_REST_API_TOKEN).");
  if (!redis) notes.push("social claims: no shared store, so rate limits and sign-outs live in this one process's memory.");
  if (!secretEnv("GITHUB_CLIENT_ID") && !secretEnv("X_CLIENT_ID")) notes.push("social claims: no GitHub or X OAuth app configured, so nobody can sign in.");
  if (env.NEXT_PUBLIC_SOCIAL_X === "1" || process.env.NEXT_PUBLIC_SOCIAL_X === "1") {
    notes.push("X recipients and X sign-in are on (NEXT_PUBLIC_SOCIAL_X=1).");
    if (!secretEnv("X_BEARER_TOKEN")) notes.push("X_BEARER_TOKEN is unset: the launch form can't look up X accounts.");
  } else notes.push("X recipients and X sign-in are off (set NEXT_PUBLIC_SOCIAL_X=1 to turn them on).");
  if (attesterAddress) notes.push(`attester address ${attesterAddress}.`);
}

// The site may only point at a deployment that script/Verify.s.sol checked on chain and recorded (deployments/99901.json,
// committed after section C of docs/DEPLOYMENT.md). MOPSY_RECORD overrides the path (fork rehearsals).
let record;
if (factory && !prelaunch) {
  const path = process.env.MOPSY_RECORD ?? "../deployments/99901.json";
  if (!existsSync(path)) errors.push(`No verified deployment record at ${path}: run Verify with WRITE_RECORD=1 and commit it (DEPLOYMENT.md C).`);
  else {
    record = JSON.parse(readFileSync(path, "utf8"));
    if (record.chainId !== 99901) errors.push(`${path} is for chain ${record.chainId}, not 99901.`);
    if (/^0x[0-9a-fA-F]{40}$/.test(factory) && getAddress(record.factory) !== getAddress(factory))
      errors.push(`NEXT_PUBLIC_FACTORY is not the verified factory in ${path} (${record.factory}).`);
    if (attesterAddress && record.attester && getAddress(record.attester) !== attesterAddress)
      errors.push(`ATTESTER_PRIVATE_KEY is not the attester recorded in ${path}: the vault would refuse its signatures.`);
  }
}

// The standalone locker is optional; when set it must be the one script/VerifyTokenLocker.s.sol checked on chain and
// recorded (deployments/99901-token-locker.json). MOPSY_LOCKER_RECORD overrides the path (tests, fork rehearsals).
const lockerAddr = env.NEXT_PUBLIC_LOCKER ?? "";
let lockerRecord;
if (lockerAddr) {
  const path = process.env.MOPSY_LOCKER_RECORD ?? "../deployments/99901-token-locker.json";
  if (!/^0x[0-9a-fA-F]{40}$/.test(lockerAddr)) errors.push("NEXT_PUBLIC_LOCKER is not an address.");
  else if (!existsSync(path)) errors.push(`No verified locker record at ${path}: run VerifyTokenLocker with WRITE_RECORD=true and commit it.`);
  else {
    lockerRecord = JSON.parse(readFileSync(path, "utf8"));
    if (lockerRecord.chainId !== 99901) errors.push(`${path} is for chain ${lockerRecord.chainId}, not 99901.`);
    else if (getAddress(lockerRecord.tokenLocker) !== getAddress(lockerAddr))
      errors.push(`NEXT_PUBLIC_LOCKER is not the verified locker in ${path} (${lockerRecord.tokenLocker}).`);
  }
}

// MOPSY V3 (TOKEN/MOPSY) is optional; when set it must be the factory script/VerifyV3.s.sol checked on chain and
// recorded (deployments/99901-v3.json). MOPSY_V3_RECORD overrides the path (tests, fork rehearsals).
const factoryV3 = env.NEXT_PUBLIC_FACTORY_V3 ?? "";
let v3Record;
if (factoryV3) {
  const path = process.env.MOPSY_V3_RECORD ?? "../deployments/99901-v3.json";
  if (!/^0x[0-9a-fA-F]{40}$/.test(factoryV3)) errors.push("NEXT_PUBLIC_FACTORY_V3 is not an address.");
  else if (!existsSync(path)) errors.push(`No verified V3 record at ${path}: run VerifyV3 with WRITE_RECORD=true and commit it.`);
  else {
    v3Record = JSON.parse(readFileSync(path, "utf8"));
    if (v3Record.chainId !== 99901) errors.push(`${path} is for chain ${v3Record.chainId}, not 99901.`);
    else if (getAddress(v3Record.factory) !== getAddress(factoryV3))
      errors.push(`NEXT_PUBLIC_FACTORY_V3 is not the verified V3 factory in ${path} (${v3Record.factory}).`);
  }
}

async function rpc(url, method, params = []) {
  const r = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }), signal: AbortSignal.timeout(10_000) });
  const j = await r.json();
  if (j.error) throw new Error(j.error.message);
  return j.result;
}

if (!offline) {
  for (const u of buildRpcs) {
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
          const [hook, count, owner] = await Promise.all([call("0x7f5a7c7b"), call("0x27cca59f"), call("0x8da5cb5b")]);
          if (hook.length !== 66 || /^0x0*$/.test(hook) || count.length !== 66) {
            errors.push(`NEXT_PUBLIC_FACTORY on ${host} is not a MOPSY factory (no hook() / launchCount()).`);
          } else notes.push(`factory hook 0x${hook.slice(26)}, ${BigInt(count)} launch(es).`);
          // The code on chain must still be the code that was verified.
          if (record && keccak256(code) !== record.factoryCodehash) errors.push(`Factory code on ${host} differs from the verified record.`);
          if (record && hook.length === 66 && getAddress(`0x${hook.slice(26)}`) !== getAddress(record.hook))
            errors.push(`Factory on ${host} points at hook 0x${hook.slice(26)}, not the verified ${record.hook}.`);
          // Ownership: still the owner Safe recorded at verification.
          if (record && (owner.length !== 66 || getAddress(`0x${owner.slice(26)}`) !== getAddress(record.owner)))
            errors.push(`Factory owner on ${host} is ${owner.length === 66 ? `0x${owner.slice(26)}` : "unreadable"}, not the verified ${record.owner}.`);
        }
      }
      // The locker's code on chain must still be the code that was verified.
      if (id === 99901 && lockerRecord && getAddress(lockerRecord.tokenLocker) === getAddress(lockerAddr)) {
        const code = await rpc(u, "eth_getCode", [lockerAddr, "latest"]);
        if (!code || code === "0x" || keccak256(code) !== lockerRecord.tokenLockerCodehash)
          errors.push(`Locker code on ${host} differs from the verified record.`);
        else notes.push(`locker ${lockerAddr} matches its verified record.`);
      }
      // The V3 factory's code on chain must still be the code that was verified.
      if (id === 99901 && v3Record && getAddress(v3Record.factory) === getAddress(factoryV3)) {
        const code = await rpc(u, "eth_getCode", [factoryV3, "latest"]);
        if (!code || code === "0x" || keccak256(code) !== v3Record.factoryCodehash)
          errors.push(`V3 factory code on ${host} differs from the verified record.`);
        else notes.push(`V3 factory ${factoryV3} matches its verified record.`);
      }
    } catch (e) {
      errors.push(`RPC ${host} did not answer: ${String(e.message ?? e).slice(0, 80)}`);
    }
  }
}

for (const n of notes) console.log(`note: ${n}`);
if (errors.length) {
  for (const e of errors) console.error(`error: ${e}`);
  process.exitCode = 1; // not process.exit(): open RPC sockets would abort Node on Windows
} else console.log(`ok: ${prelaunch ? "pre-launch (no factory)" : `factory ${factory}`}, ${rpcs.length} RPC endpoint(s)${offline ? " (offline)" : ""}`);
