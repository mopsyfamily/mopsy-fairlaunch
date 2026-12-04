// Social fee recipients, server side: sessions, OAuth failures, handle look-ups and the attester's refusals.
// Run: node --test scripts/social.test.mjs   (synthetic accounts and keys only; no network)
import { test } from "node:test";
import assert from "node:assert/strict";
import { recoverTypedDataAddress } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { claimProofMessage, enabledProviders, normalizeHandle, parseUserId, providerNames, X_ENABLED } from "../src/lib/social.ts";
import { completeOAuth, cookie, cookieName, newSessionId, newState, authorizeUrl, readCookie, resolveHandle, seal, unseal } from "../src/lib/server/social.ts";
import { cleanEnvValue, memoryStore, redisStore, storeErrorReason, storeFromEnv } from "../src/lib/server/store.ts";
import { authorizeClaim, claimDomain, CLAIM_TYPES } from "../src/lib/server/claimAuth.ts";

const SECRET = "s".repeat(32);
const cfg = { clientId: "cid", clientSecret: "csecret", redirectUri: "https://mopsy.test/api/social/oauth/x/callback" };
const res = (status, body) => new Response(body === undefined ? "" : JSON.stringify(body), { status });
/** A fetch that answers by URL prefix, and records what was asked. */
function fakeFetch(routes) {
  const calls = [];
  const f = async (url, init) => {
    calls.push({ url: String(url), init });
    for (const [prefix, answer] of routes) if (String(url).startsWith(prefix)) return typeof answer === "function" ? answer(url, init) : answer.clone();
    throw new TypeError("fetch failed");
  };
  f.calls = calls;
  return f;
}

test("X stays off unless NEXT_PUBLIC_SOCIAL_X=1: GitHub only", () => {
  assert.deepEqual(enabledProviders(false), ["github"]);
  assert.deepEqual(enabledProviders(true), ["github", "x"]);
  assert.equal(providerNames(false), "GitHub", "interface text names only what is on");
  assert.equal(providerNames(true), "GitHub or X");
  assert.equal(X_ENABLED, process.env.NEXT_PUBLIC_SOCIAL_X === "1");
  if (!process.env.NEXT_PUBLIC_SOCIAL_X) assert.deepEqual(enabledProviders(), ["github"], "the default is off");
});

test("handles: @names, bare names and profile URLs; anything else refused", () => {
  assert.equal(normalizeHandle("github", "@octo-cat"), "octo-cat");
  assert.equal(normalizeHandle("github", "https://github.com/octo-cat/repo"), "octo-cat");
  assert.equal(normalizeHandle("github", "github.com/octo-cat"), "octo-cat");
  assert.equal(normalizeHandle("x", "https://twitter.com/some_one?s=20"), "some_one");
  assert.equal(normalizeHandle("x", "x.com/some_one"), "some_one");
  assert.equal(normalizeHandle("x", "https://evil.example/some_one"), undefined);
  assert.equal(normalizeHandle("github", "-bad"), undefined);
  assert.equal(normalizeHandle("github", "a--b"), undefined);
  assert.equal(normalizeHandle("x", "toolongusername16"), undefined);
  assert.equal(normalizeHandle("x", "../users"), undefined);
});

test("user ids: positive integers that fit uint64 only", () => {
  assert.equal(parseUserId("583231"), 583231n);
  assert.equal(parseUserId("18446744073709551615"), 2n ** 64n - 1n);
  assert.equal(parseUserId("18446744073709551616"), undefined);
  for (const bad of ["0", "-1", "01", "1e3", "", "12a", null, {}]) assert.equal(parseUserId(bad), undefined, String(bad));
});

test("sessions: tampering, expiry, a wrong or short secret all fail", () => {
  const v = seal({ provider: "github", id: "1", login: "a" }, SECRET, 2000);
  assert.deepEqual(unseal(v, SECRET, 1000), { provider: "github", id: "1", login: "a", exp: 2000 });
  assert.equal(unseal(v, SECRET, 2000), undefined, "expired");
  assert.equal(unseal(v, "t".repeat(32), 1000), undefined, "other secret");
  const [body, tag] = v.split(".");
  const forged = Buffer.from(JSON.stringify({ provider: "github", id: "2", login: "a", exp: 2000 })).toString("base64url");
  assert.equal(unseal(`${forged}.${tag}`, SECRET, 1000), undefined, "swapped account");
  assert.equal(unseal(`${body}.${tag}x`, SECRET, 1000), undefined);
  assert.equal(unseal(`${body}.${tag}.x`, SECRET, 1000), undefined);
  assert.equal(unseal(v, "short", 1000), undefined);
  assert.throws(() => seal({}, "short", 2000));
  assert.equal(readCookie("a=1; mopsy_social=xyz; b=2", "mopsy_social"), "xyz");
  assert.equal(readCookie(null, "mopsy_social"), undefined);
});

test("OAuth start: X uses PKCE S256 and a fresh state; GitHub asks for no scopes", () => {
  const s = newState();
  assert.notEqual(s.state, newState().state);
  const x = new URL(authorizeUrl("x", cfg, s));
  assert.equal(x.searchParams.get("code_challenge_method"), "S256");
  assert.equal(x.searchParams.get("code_challenge"), s.challenge);
  assert.equal(x.searchParams.get("state"), s.state);
  const g = new URL(authorizeUrl("github", cfg, s));
  assert.equal(g.searchParams.get("scope"), "");
  assert.equal(g.searchParams.get("code_challenge_method"), "S256", "GitHub uses PKCE too");
  assert.equal(g.searchParams.get("code_challenge"), s.challenge);
});

test("GitHub token exchange sends the PKCE verifier; both providers' tokens are revoked after the one read", async () => {
  const g = fakeFetch([
    ["https://github.com/login/oauth/access_token", res(200, { access_token: "gt" })],
    ["https://api.github.com/user", res(200, { id: 583231, login: "octo", type: "User" })],
    ["https://api.github.com/applications/", res(200, {})],
  ]);
  assert.deepEqual(await completeOAuth("github", "code", "verif", cfg, g), { ok: true, id: "583231", login: "octo" });
  assert.equal(new URLSearchParams(g.calls[0].init.body).get("code_verifier"), "verif");
  const rg = g.calls.find((c) => c.url.startsWith("https://api.github.com/applications/cid/token"));
  assert.equal(rg?.init.method, "DELETE");
  assert.equal(JSON.parse(rg.init.body).access_token, "gt");
  const x = fakeFetch([
    ["https://api.x.com/2/oauth2/token", res(200, { access_token: "xt" })],
    ["https://api.x.com/2/users/me", res(200, { data: { id: "44196397", username: "someone" } })],
    ["https://api.x.com/2/oauth2/revoke", res(200, {})],
  ]);
  assert.equal((await completeOAuth("x", "code", "verif", cfg, x)).ok, true);
  assert.equal(new URLSearchParams(x.calls.find((c) => c.url.endsWith("/revoke")).init.body).get("token"), "xt");
  // A revocation that fails doesn't fail the sign-in (the X success test above has no revoke route at all).
});

test("cookies: __Host- prefix, Secure and HttpOnly over HTTPS; sessions carry a random id", () => {
  assert.equal(cookieName("mopsy_social", true), "__Host-mopsy_social");
  assert.equal(cookieName("mopsy_social", false), "mopsy_social");
  const c = cookie("mopsy_social", "v", 60, true, "Strict");
  assert.match(c, /^__Host-mopsy_social=v; Path=\/; HttpOnly; SameSite=Strict; Max-Age=60; Secure$/);
  assert.doesNotMatch(c, /Domain=/i, "__Host- cookies are host-only");
  assert.match(cookie("mopsy_oauth", "v", 60, true), /SameSite=Lax/, "the state cookie must survive the provider's redirect");
  assert.notEqual(newSessionId(), newSessionId());
  assert.ok(newSessionId().length >= 16);
});

test("store (memory): fixed window per key, retry-after, revocation until expiry", async () => {
  let t = 0;
  const m = memoryStore(() => t);
  assert.equal((await m.hit("a", 2, 60)).ok, true);
  assert.equal((await m.hit("a", 2, 60)).ok, true);
  const r = await m.hit("a", 2, 60);
  assert.equal(r.ok, false);
  assert.equal(r.retryAfterSec, 60);
  assert.equal((await m.hit("b", 2, 60)).ok, true, "keys are independent");
  t = 60_000;
  assert.equal((await m.hit("a", 2, 60)).ok, true, "a new window");
  await m.revoke("sid1", 30);
  assert.equal(await m.revoked("sid1"), true);
  assert.equal(await m.revoked("sid2"), false);
  t += 30_000;
  assert.equal(await m.revoked("sid1"), false, "denylist entries expire with the session");
});

test("store (Redis REST): one pipeline per check, shared counter semantics, fails closed", async () => {
  const sent = [];
  let count = 0;
  const f = async (url, init) => {
    const cmds = JSON.parse(init.body);
    sent.push({ url, auth: init.headers.Authorization, cmds });
    if (cmds[0][0] === "INCR") return res(200, [{ result: ++count }, { result: 1 }, { result: 42 }]);
    if (cmds[0][0] === "EXISTS") return res(200, [{ result: 1 }]);
    return res(200, [{ result: "OK" }]);
  };
  const r = redisStore("https://kv.example/", "tok", f);
  assert.equal((await r.hit("claim:ip:1.2.3.4", 2, 3600)).ok, true);
  assert.equal((await r.hit("claim:ip:1.2.3.4", 2, 3600)).ok, true);
  assert.deepEqual(await r.hit("claim:ip:1.2.3.4", 2, 3600), { ok: false, retryAfterSec: 42 });
  assert.equal(sent[0].url, "https://kv.example/pipeline");
  assert.equal(sent[0].auth, "Bearer tok");
  assert.deepEqual(sent[0].cmds, [["INCR", "mopsy:rl:claim:ip:1.2.3.4"], ["EXPIRE", "mopsy:rl:claim:ip:1.2.3.4", 3600, "NX"], ["TTL", "mopsy:rl:claim:ip:1.2.3.4"]]);
  await r.revoke("sid", 120.4);
  assert.deepEqual(sent.at(-1).cmds, [["SET", "mopsy:revoked:sid", "1", "EX", 121]]);
  assert.equal(await r.revoked("sid"), true);
  // Errors and outages throw, and the routes answer 503 rather than letting requests through.
  await assert.rejects(redisStore("https://kv.example", "t", async () => res(500, {})).hit("k", 1, 60));
  await assert.rejects(redisStore("https://kv.example", "t", async () => res(200, [{ error: "WRONGTYPE" }, { result: 1 }, { result: 1 }])).hit("k", 1, 60));
  await assert.rejects(redisStore("https://kv.example", "t", async () => { throw new TypeError("fetch failed"); }).revoked("s"));
});

test("store settings as pasted: quotes and whitespace ignored; failures logged without values", () => {
  assert.equal(cleanEnvValue(' "https://db.upstash.io" '), "https://db.upstash.io");
  assert.equal(cleanEnvValue("'tok'"), "tok");
  assert.equal(cleanEnvValue("tok\r\n"), "tok");
  assert.equal(cleanEnvValue('""'), undefined);
  assert.equal(cleanEnvValue(undefined), undefined);
  assert.ok(storeFromEnv({ UPSTASH_REDIS_REST_URL: '"https://u"', UPSTASH_REDIS_REST_TOKEN: " 't' ", VERCEL: "1" }), "quoted values still make a store");
  assert.equal(storeFromEnv({ UPSTASH_REDIS_REST_URL: '""', UPSTASH_REDIS_REST_TOKEN: "t", VERCEL: "1" }), undefined, "an empty URL is no store");
  const secret = "AXyzLongTokenValue1234567890abcdefGHIJ";
  const reasons = [
    new TypeError(`Headers.append: "Bearer ${secret}" is an invalid header value.`),
    new TypeError('Failed to parse URL from "https://db-name.upstash.io/pipeline"'),
    Object.assign(new TypeError("fetch failed"), { cause: new Error("getaddrinfo ENOTFOUND db-name.upstash.io") }),
    new Error("rate-limit store failed (401)"),
  ].map(storeErrorReason);
  for (const r of reasons) {
    assert.doesNotMatch(r, new RegExp(secret));
    assert.doesNotMatch(r, /db-name/);
  }
  assert.equal(reasons[3], "Error: rate-limit store failed (401)", "an HTTP status is kept: it is the useful part");
  assert.match(reasons[2], /fetch failed \(cause: Error\)/);
  assert.equal(storeErrorReason("x"), "unknown error");
});

test("store choice: Redis when configured (Upstash or Vercel KV names); on Vercel never memory", () => {
  assert.ok(storeFromEnv({ UPSTASH_REDIS_REST_URL: "https://u", UPSTASH_REDIS_REST_TOKEN: "t", VERCEL: "1" }));
  assert.ok(storeFromEnv({ KV_REST_API_URL: "https://u", KV_REST_API_TOKEN: "t", VERCEL: "1" }));
  assert.equal(storeFromEnv({ VERCEL: "1" }), undefined, "instances don't share memory, so social routes stay closed");
  assert.equal(storeFromEnv({ KV_REST_API_URL: "https://u", VERCEL: "1" }), undefined, "a URL without its token isn't a store");
  assert.ok(storeFromEnv({}), "a single process off Vercel may use memory");
});

test("OAuth failures: cancelled, token refused, network down, suspended, org, unusable id", async () => {
  assert.equal((await completeOAuth("github", "", "v", cfg, fakeFetch([]))).ok, false);
  const refused = fakeFetch([["https://github.com/login/oauth/access_token", res(200, { error: "bad_verification_code" })]]);
  assert.match((await completeOAuth("github", "c", "v", cfg, refused)).error, /refused/);
  assert.match((await completeOAuth("x", "c", "v", cfg, fakeFetch([]))).error, /reach/);
  const suspended = fakeFetch([
    ["https://api.x.com/2/oauth2/token", res(200, { access_token: "t" })],
    ["https://api.x.com/2/users/me", res(403, { title: "Forbidden" })],
  ]);
  assert.match((await completeOAuth("x", "c", "v", cfg, suspended)).error, /suspended/);
  const org = fakeFetch([
    ["https://github.com/login/oauth/access_token", res(200, { access_token: "t" })],
    ["https://api.github.com/user", res(200, { id: 9, login: "corp", type: "Organization" })],
  ]);
  assert.match((await completeOAuth("github", "c", "v", cfg, org)).error, /personal/);
  const noId = fakeFetch([
    ["https://api.x.com/2/oauth2/token", res(200, { access_token: "t" })],
    ["https://api.x.com/2/users/me", res(200, { data: { id: "abc", username: "u" } })],
  ]);
  assert.match((await completeOAuth("x", "c", "v", cfg, noId)).error, /usable id/);
});

test("OAuth success returns the numeric id; X token exchange sends the verifier", async () => {
  const f = fakeFetch([
    ["https://api.x.com/2/oauth2/token", res(200, { access_token: "t" })],
    ["https://api.x.com/2/users/me", res(200, { data: { id: "44196397", username: "someone" } })],
  ]);
  assert.deepEqual(await completeOAuth("x", "code", "verif", cfg, f), { ok: true, id: "44196397", login: "someone" });
  assert.equal(new URLSearchParams(f.calls[0].init.body).get("code_verifier"), "verif");
});

test("resolve: ids for real accounts; missing, suspended, organizations and outages said plainly", async () => {
  const gh = (status, body) => fakeFetch([["https://api.github.com/users/", res(status, body)]]);
  assert.deepEqual(await resolveHandle("github", "@dev", {}, gh(200, { id: 583231, login: "dev", type: "User" })), { ok: true, id: "583231", login: "dev", name: undefined });
  assert.equal((await resolveHandle("github", "dev", {}, gh(404, {}))).status, 404);
  assert.equal((await resolveHandle("github", "corp", {}, gh(200, { id: 5, login: "corp", type: "Organization" }))).status, 422);
  assert.equal((await resolveHandle("github", "dev", {}, gh(403, {}))).status, 503, "rate limited");
  assert.equal((await resolveHandle("github", "dev", {}, fakeFetch([]))).status, 503, "unreachable");
  assert.equal((await resolveHandle("github", "not a name", {}, gh(200, {}))).status, 400);
  assert.equal((await resolveHandle("x", "someone", {}, fakeFetch([]))).status, 503, "no X key configured");
  const x = (status, body) => fakeFetch([["https://api.x.com/2/users/by/username/", res(status, body)]]);
  const k = { xBearer: "b" };
  assert.deepEqual(await resolveHandle("x", "someone", k, x(200, { data: { id: "44196397", username: "someone", name: "S" } })), { ok: true, id: "44196397", login: "someone", name: "S" });
  assert.equal((await resolveHandle("x", "gone", k, x(200, { errors: [{ title: "Not Found Error" }] }))).status, 404);
  assert.equal((await resolveHandle("x", "banned", k, x(200, { errors: [{ title: "Forbidden", detail: "User has been suspended: [banned]." }] }))).status, 422);
  assert.equal((await resolveHandle("x", "someone", k, x(429, {}))).status, 503);
});

// ───────────── the attester ─────────────

const ATTESTER = privateKeyToAccount("0x" + "11".repeat(32));
const WALLET = privateKeyToAccount("0x" + "22".repeat(32));
const OTHER = privateKeyToAccount("0x" + "33".repeat(32));
const VAULT = "0x00000000000000000000000000000000000000aa";
const NOW = 1_800_000_000;

function deps({ state: stateOver, ...over } = {}) {
  const state = { claimable: 5n * 10n ** 17n, nonce: 3n, paused: false, attester: ATTESTER.address, chainTime: BigInt(NOW + 2), ...stateOver };
  return {
    chainId: 99901,
    now: NOW,
    vault: async () => VAULT,
    verifyWallet: async (wallet, message, signature) => {
      const { verifyMessage } = await import("viem");
      return verifyMessage({ address: wallet, message, signature });
    },
    state: async () => state,
    signer: {
      address: ATTESTER.address,
      sign: ({ domain, message }) => ATTESTER.signTypedData({ domain, types: CLAIM_TYPES, primaryType: "Claim", message }),
    },
    ...over,
  };
}
const session = { provider: "github", id: "583231" };
const proof = async (signer = WALLET, issuedAt = NOW - 10, wallet = WALLET.address) => ({
  wallet,
  issuedAt,
  signature: await signer.signMessage({
    message: claimProofMessage({ provider: "github", userId: "583231", wallet, chainId: 99901, vault: VAULT, issuedAt }),
  }),
});

test("attester: signs exactly the vault's Claim for the proven wallet, the next nonce and a short deadline", async () => {
  const r = await authorizeClaim(session, await proof(), deps());
  assert.equal(r.ok, true);
  assert.equal(r.to, WALLET.address);
  assert.equal(r.nonce, "3");
  assert.equal(r.deadline, String(NOW + 2 + 600), "chain time + 10 minutes, inside the vault's 15");
  const signer = await recoverTypedDataAddress({
    domain: claimDomain(99901, VAULT),
    types: CLAIM_TYPES,
    primaryType: "Claim",
    message: { provider: 1, userId: 583231n, to: WALLET.address, nonce: 3n, deadline: BigInt(r.deadline) },
    signature: r.signature,
  });
  assert.equal(signer, ATTESTER.address);
});

test("attester refuses: no session, wrong wallet, stale or future proof, malformed input", async () => {
  assert.equal((await authorizeClaim(undefined, await proof(), deps())).status, 401);
  assert.equal((await authorizeClaim(session, await proof(OTHER), deps())).status, 401, "signed by another wallet");
  assert.equal((await authorizeClaim(session, await proof(WALLET, NOW - 301), deps())).status, 400, "older than 5 minutes");
  assert.equal((await authorizeClaim(session, await proof(WALLET, NOW + 120), deps())).status, 400, "from the future");
  assert.equal((await authorizeClaim(session, { ...(await proof()), wallet: "0x123" }, deps())).status, 400);
  assert.equal((await authorizeClaim(session, { ...(await proof()), signature: "nope" }, deps())).status, 400);
  // A proof for one account does not authorize another account's balance.
  const p = await proof();
  assert.equal((await authorizeClaim({ provider: "github", id: "999" }, p, deps())).status, 401);
  assert.equal((await authorizeClaim({ provider: "x", id: "583231" }, p, deps())).status, 401);
});

test("attester refuses: paused, rotated key, nothing owed, chain unreadable", async () => {
  assert.equal((await authorizeClaim(session, await proof(), deps({ state: { paused: true } }))).status, 423);
  assert.equal((await authorizeClaim(session, await proof(), deps({ state: { attester: OTHER.address } }))).status, 503);
  assert.equal((await authorizeClaim(session, await proof(), deps({ state: { claimable: 0n } }))).status, 409);
  const down = deps();
  down.state = async () => {
    throw new Error("rpc down");
  };
  assert.equal((await authorizeClaim(session, await proof(), down)).status, 503);
});
