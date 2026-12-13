// check-env.mjs against local mock RPCs: the build checks go to BUILD_RPC_URL only, never to the browser RPC.
// Run: node --test scripts/check-env.test.mjs
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { createServer as createTcpServer } from "node:net";
import { spawn } from "node:child_process";
import { mkdtempSync, writeFileSync, readFileSync, readdirSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { keccak256 } from "viem";

const here = dirname(fileURLToPath(import.meta.url));
const SCRIPT = join(here, "check-env.mjs");
const FACTORY = "0xbBc63EC1fd469FFa18551B68Ce5B876297013C8B";
const HOOK = "0x438FbA355c589619391D17d5d32E2Dc54b93A0Cc";
const OWNER = "0x13734839c1EBbBe483cF725328517C3613260218";
const CODE = "0x6080604052deadbeef";
const word = (a) => "0x" + a.slice(2).toLowerCase().padStart(64, "0");

const dir = mkdtempSync(join(tmpdir(), "check-env-test-"));
const RECORD = join(dir, "99901.json");
writeFileSync(RECORD, JSON.stringify({ chainId: 99901, factory: FACTORY, factoryCodehash: keccak256(CODE), hook: HOOK, owner: OWNER }));
const LOCKER = "0x4189914ddb43e4C8377742aBF400ff7F2818C321";
const LOCKER_CODE = "0x6080604052feedface";
const LOCKER_RECORD = join(dir, "99901-token-locker.json");
writeFileSync(LOCKER_RECORD, JSON.stringify({ chainId: 99901, tokenLocker: LOCKER, tokenLockerCodehash: keccak256(LOCKER_CODE) }));

// The build RPC: answers like Elysium unless a test changes `chain`.
const V3 = "0x00000000000000000000000000000000000000f3";
const V3_CODE = "0x6080604052f3f3";
const V3_RECORD = join(dir, "99901-v3.json");
writeFileSync(V3_RECORD, JSON.stringify({ chainId: 99901, factory: V3, factoryCodehash: keccak256(V3_CODE) }));
const chain = { id: "0x1863d", code: CODE, hook: HOOK, owner: OWNER, refuse: false, lockerCode: LOCKER_CODE, v3Code: V3_CODE };
const build = createServer((req, res) => {
  let body = "";
  req.on("data", (d) => (body += d)).on("end", () => {
    const { id, method, params } = JSON.parse(body);
    const reply = (x) => res.end(JSON.stringify({ jsonrpc: "2.0", id, ...x }));
    if (chain.refuse) return reply({ error: { code: -32600, message: "Unspecified origin not on whitelist." } });
    if (method === "eth_chainId") return reply({ result: chain.id });
    if (method === "eth_getCode") {
      const a = params[0].toLowerCase();
      return reply({ result: a === LOCKER.toLowerCase() ? chain.lockerCode : a === V3 ? chain.v3Code : chain.code });
    }
    const sel = params?.[0]?.data;
    if (sel === "0x7f5a7c7b") return reply({ result: word(chain.hook) });
    if (sel === "0x27cca59f") return reply({ result: word("0x0") });
    if (sel === "0x8da5cb5b") return reply({ result: word(chain.owner) });
    reply({ error: { code: -32601, message: "unexpected" } });
  });
});
// The browser RPC: any connection at all is a failure (it would refuse a server anyway, and must not be needed).
let browserHits = 0;
const browser = createTcpServer((s) => {
  browserHits++;
  s.destroy();
});
let BUILD, BROWSER;

before(async () => {
  await new Promise((r) => build.listen(0, "127.0.0.1", r));
  await new Promise((r) => browser.listen(0, "127.0.0.1", r));
  BUILD = `http://127.0.0.1:${build.address().port}/v2/secretbuildkey`;
  BROWSER = `https://127.0.0.1:${browser.address().port}/v2/secretbrowserkey`;
});
after(() => {
  build.close();
  browser.close();
});

/** Run check-env in an empty directory with only the given variables (nothing inherited but PATH and the like).
 *  Asynchronous: the mock RPCs live in this process and must keep answering while it runs. */
function run(vars, args = []) {
  const base = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(NEXT_PUBLIC_|BUILD_RPC_URL|MOPSY_|PINATA|SOCIAL_|ATTESTER_|GITHUB_|X_CLIENT|X_BEARER|UPSTASH_|KV_|VERCEL)/.test(k)));
  const child = spawn(process.execPath, [SCRIPT, ...args], { cwd: dir, env: { ...base, MOPSY_RECORD: RECORD, MOPSY_LOCKER_RECORD: LOCKER_RECORD, MOPSY_V3_RECORD: V3_RECORD, ...vars } });
  let out = "";
  child.stdout.on("data", (d) => (out += d));
  child.stderr.on("data", (d) => (out += d));
  return new Promise((resolve) => child.on("close", (code) => resolve({ code, out })));
}
const prod = (extra = {}) => ({ NEXT_PUBLIC_FACTORY: FACTORY, NEXT_PUBLIC_RPC_URL: BROWSER, BUILD_RPC_URL: BUILD, ...extra });
const reset = () => Object.assign(chain, { id: "0x1863d", code: CODE, hook: HOOK, owner: OWNER, refuse: false, lockerCode: LOCKER_CODE, v3Code: V3_CODE });

test("passes using the build RPC only; the origin-restricted browser RPC is never contacted; no key is printed", async () => {
  reset();
  browserHits = 0;
  const r = await run(prod());
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /build checks via 127\.0\.0\.1:\d+; browser RPCs are not contacted/);
  assert.match(r.out, /ok: factory/);
  assert.equal(browserHits, 0);
  assert.doesNotMatch(r.out, /secretbuildkey|secretbrowserkey/);
});

test("a build RPC that refuses (an origin-restricted key used by mistake) fails the build", async () => {
  reset();
  chain.refuse = true;
  const r = await run(prod());
  assert.equal(r.code, 1);
  assert.match(r.out, /did not answer: Unspecified origin not on whitelist/);
});

test("wrong chain, changed factory code, another hook or another owner each fail", async () => {
  for (const [k, v, msg] of [
    ["id", "0x1", /serves chain 1, not Elysium/],
    ["code", "0x60806040", /Factory code .* differs from the verified record/],
    ["hook", "0x0000000000000000000000000000000000000abc", /points at hook 0x0+abc, not the verified/],
    ["owner", "0x0000000000000000000000000000000000000bad", /Factory owner .* is 0x0+bad, not the verified/],
  ]) {
    reset();
    chain[k] = v;
    const r = await run(prod());
    assert.equal(r.code, 1, `${k}: ${r.out}`);
    assert.match(r.out, msg);
  }
});

test("the locker: only the verified one, with its verified code; not a secret despite the name", async () => {
  reset();
  const ok = await run(prod({ NEXT_PUBLIC_LOCKER: LOCKER }));
  assert.equal(ok.code, 0, ok.out);
  assert.match(ok.out, /locker 0x4189\w+ matches its verified record/);
  const other = await run(prod({ NEXT_PUBLIC_LOCKER: "0x0000000000000000000000000000000000000bad" }));
  assert.equal(other.code, 1);
  assert.match(other.out, /NEXT_PUBLIC_LOCKER is not the verified locker/);
  chain.lockerCode = "0x60806040";
  const changed = await run(prod({ NEXT_PUBLIC_LOCKER: LOCKER }));
  assert.equal(changed.code, 1);
  assert.match(changed.out, /Locker code on .* differs from the verified record/);
  reset();
  const missing = await run(prod({ NEXT_PUBLIC_LOCKER: LOCKER, MOPSY_LOCKER_RECORD: join(dir, "none.json") }));
  assert.equal(missing.code, 1);
  assert.match(missing.out, /No verified locker record/);
});

test("V3: only the verified V3 factory, with its verified code; optional", async () => {
  reset();
  const ok = await run(prod({ NEXT_PUBLIC_FACTORY_V3: V3 }));
  assert.equal(ok.code, 0, ok.out);
  assert.match(ok.out, /V3 factory 0x0+f3 matches its verified record/);
  const other = await run(prod({ NEXT_PUBLIC_FACTORY_V3: "0x0000000000000000000000000000000000000bad" }));
  assert.equal(other.code, 1);
  assert.match(other.out, /NEXT_PUBLIC_FACTORY_V3 is not the verified V3 factory/);
  chain.v3Code = "0x60806040";
  const changed = await run(prod({ NEXT_PUBLIC_FACTORY_V3: V3 }));
  assert.equal(changed.code, 1);
  assert.match(changed.out, /V3 factory code on .* differs from the verified record/);
  reset();
  const missing = await run(prod({ NEXT_PUBLIC_FACTORY_V3: V3, MOPSY_V3_RECORD: join(dir, "none.json") }));
  assert.equal(missing.code, 1);
  assert.match(missing.out, /No verified V3 record/);
});

test("BUILD_RPC_URL defaults to the public Elysium RPC", async () => {
  const r = await run(prod({ BUILD_RPC_URL: "" }), ["--offline"]);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /build checks via rpc\.elysium\.kinetiq\.xyz;/);
});

test("BUILD_RPC_URL must be https unless it is a loopback fork", async () => {
  const r = await run(prod({ BUILD_RPC_URL: "http://rpc.example.com/key" }), ["--offline"]);
  assert.equal(r.code, 1);
  assert.match(r.out, /BUILD_RPC_URL rpc\.example\.com must use https/);
});

test("the build RPC can never be published: NEXT_PUBLIC_BUILD_RPC_URL is refused", async () => {
  const r = await run(prod({ NEXT_PUBLIC_BUILD_RPC_URL: BUILD }), ["--offline"]);
  assert.equal(r.code, 1);
  assert.match(r.out, /NEXT_PUBLIC_BUILD_RPC_URL would publish the build RPC/);
});

test("public secrets stay refused (Pinata JWT under NEXT_PUBLIC_)", async () => {
  const jwt = "eyJhbGciOiJIUzI1NiJ9.eyJ0ZXN0IjoxfQ.c2ln";
  for (const vars of [{ NEXT_PUBLIC_PINATA_JWT: jwt }, { NEXT_PUBLIC_ANYTHING: jwt }]) {
    const r = await run(prod(vars), ["--offline"]);
    assert.equal(r.code, 1, JSON.stringify(Object.keys(vars)));
    assert.match(r.out, /looks like a secret/);
  }
});

test("no app code or Next config reads BUILD_RPC_URL, so it cannot reach a client bundle", () => {
  const web = join(here, "..");
  const files = [join(web, "next.config.ts")];
  const walk = (d) => readdirSync(d).forEach((f) => (statSync(join(d, f)).isDirectory() ? walk(join(d, f)) : files.push(join(d, f))));
  walk(join(web, "src"));
  const users = files.filter((f) => /\.(ts|tsx|js|mjs)$/.test(f) && readFileSync(f, "utf8").includes("BUILD_RPC_URL"));
  assert.deepEqual(users, []);
});

test("social claims: a short session secret, a malformed attester key or half an OAuth app each fail; no secret is printed", async () => {
  const key = "0x" + "ab".repeat(32);
  const ok = { SOCIAL_SESSION_SECRET: "q".repeat(40), ATTESTER_PRIVATE_KEY: key, GITHUB_CLIENT_ID: "gh-id", GITHUB_CLIENT_SECRET: "gh-secret-value" };
  const good = await run(prod(ok), ["--offline"]);
  assert.equal(good.code, 0, good.out);
  assert.match(good.out, /attester address 0x[0-9a-fA-F]{40}/);
  assert.doesNotMatch(good.out, /qqqq|abababab|gh-secret-value/);
  for (const [vars, msg] of [
    [{ ...ok, SOCIAL_SESSION_SECRET: "short" }, /SOCIAL_SESSION_SECRET must be at least 32/],
    [{ ...ok, ATTESTER_PRIVATE_KEY: "0x1234" }, /ATTESTER_PRIVATE_KEY must be a 0x-prefixed 32-byte hex key/],
    [{ ...ok, GITHUB_CLIENT_SECRET: "" }, /GITHUB_CLIENT_ID and GITHUB_CLIENT_SECRET must be set together/],
    [{ GITHUB_CLIENT_ID: "a", GITHUB_CLIENT_SECRET: "b" }, /need both SOCIAL_SESSION_SECRET and ATTESTER_PRIVATE_KEY/],
    [{ ...ok, NEXT_PUBLIC_ATTESTER_PRIVATE_KEY: key }, /looks like a secret/],
    [{ ...ok, VERCEL: "1" }, /on Vercel need a shared store/],
    [{ ...ok, VERCEL: "1", UPSTASH_REDIS_REST_URL: "https://u" }, /on Vercel need a shared store/],
  ]) {
    const r = await run(prod(vars), ["--offline"]);
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, msg);
  }
  // A sign-in preview: no attester key needed, refused on Vercel production.
  const preview = { SOCIAL_SESSION_SECRET: "q".repeat(40), GITHUB_CLIENT_ID: "gh-id", GITHUB_CLIENT_SECRET: "gh-secret-value", SOCIAL_SIGNIN_PREVIEW: "1", VERCEL: "1", VERCEL_ENV: "preview", UPSTASH_REDIS_REST_URL: "https://u.upstash.io", UPSTASH_REDIS_REST_TOKEN: "AXpreviewFixtureToken000000" };
  const pv = await run({ MOPSY_PRELAUNCH: "1", ...preview }, ["--offline"]);
  assert.equal(pv.code, 0, pv.out);
  const pvProd = await run({ MOPSY_PRELAUNCH: "1", ...preview, VERCEL_ENV: "production" }, ["--offline"]);
  assert.equal(pvProd.code, 1, pvProd.out);
  assert.match(pvProd.out, /SOCIAL_SIGNIN_PREVIEW is for preview deployments only/);
  // Store settings: quotes are fine (the app ignores them); a wrong URL or a token with a line break fails, unprinted.
  const tok = "AXyzLongTokenValue1234567890abcdef";
  const quoted = await run({ MOPSY_PRELAUNCH: "1", ...preview, UPSTASH_REDIS_REST_URL: '"https://db.upstash.io"', UPSTASH_REDIS_REST_TOKEN: `"${tok}"` }, ["--offline"]);
  assert.equal(quoted.code, 0, quoted.out);
  for (const [vars, msg] of [
    [{ UPSTASH_REDIS_REST_URL: "db.upstash.io" }, /must be the database's https REST URL/],
    [{ UPSTASH_REDIS_REST_URL: "http://db.upstash.io" }, /must be the database's https REST URL/],
    [{ UPSTASH_REDIS_REST_TOKEN: `${tok}
second-line` }, /doesn't look like a REST token/],
    [{ UPSTASH_REDIS_REST_TOKEN: "short" }, /doesn't look like a REST token/],
  ]) {
    const r = await run({ MOPSY_PRELAUNCH: "1", ...preview, UPSTASH_REDIS_REST_TOKEN: tok, ...vars }, ["--offline"]);
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, msg);
    assert.doesNotMatch(r.out, new RegExp(tok));
  }
  const shared = await run(prod({ ...ok, VERCEL: "1", KV_REST_API_URL: "https://kv.example", KV_REST_API_TOKEN: "kvTokenValue000000000000" }), ["--offline"]);
  assert.equal(shared.code, 0, shared.out);
  assert.doesNotMatch(shared.out, /kvTokenValue000000000000/);
  const off = await run(prod(), ["--offline"]);
  assert.match(off.out, /social fee claims are off/);
});
