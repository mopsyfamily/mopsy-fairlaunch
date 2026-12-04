import { expect, test } from "@playwright/test";
import { createWalletClient, getAddress, parseEther, type Address, type Hex } from "viem";
import { fairLaunchFactoryAbi, fairLaunchHookAbi, socialFeeVaultAbi } from "../src/lib/abi";
import { claimProofMessage } from "../src/lib/social";
import { cookieName, newSessionId, seal, SESSION_COOKIE, STATE_COOKIE } from "../src/lib/server/social";
import { HOLDER, TRADER, erc20, forkTransport, rpc } from "./chain";
import { trade } from "./swap";

/**
 * Social sign-in and claim authorization under attack, on the fork: forged or stale OAuth callbacks, expired, tampered
 * and revoked sessions, requests from elsewhere, a replayed authorization, and (with E2E_STORE_DOWN_BASE) the shared
 * store being unreachable. The real GitHub round-trip is a manual check (docs/OAUTH-SETUP.md).
 */
const FACTORY = getAddress(process.env.E2E_FACTORY ?? "0x0000000000000000000000000000000000000000");
const SECRET = process.env.E2E_SOCIAL_SECRET ?? "";
const STORE_DOWN = process.env.E2E_STORE_DOWN_BASE; // a second server whose Upstash URL points nowhere
const WHYPE: Address = "0xbA876237B0F021A6c6D852d6c26E107997cC5E81";
const CREATOR: Address = "0x15d34AAf54267DB7D7c367839AAf71A00a2C6A65"; // anvil #4
const GH_ID = 777001n; // synthetic GitHub user id
const SESSION = cookieName(SESSION_COOKIE, true); // `next start` serves production: __Host- cookies
const STATE = cookieName(STATE_COOKIE, true);
const nowS = () => Math.floor(Date.now() / 1000);
const sealed = (p: Record<string, unknown>, exp = nowS() + 600) => encodeURIComponent(seal(p, SECRET, exp));
/** The same cookie with its signed payload altered (one character of the JSON's base64url), tag unchanged. */
const tamper = (cookie: string) => {
  const [body, tag] = decodeURIComponent(cookie).split(".");
  return encodeURIComponent(`${body[0] === "e" ? "f" : "e"}${body.slice(1)}.${tag}`);
};
const sessionFor = (id: string, extra: Record<string, unknown> = {}) => sealed({ provider: "github", id, login: "hardening", sid: newSessionId(), ...extra });

test.describe.serial("social sign-in and claims under attack", () => {
  test.skip(!SECRET, "E2E_SOCIAL_SECRET not set (e2e/README.md)");

  test("OAuth start: GitHub with PKCE S256 and a fresh state, in a __Host- Lax cookie", async ({ request }) => {
    const r = await request.get("/api/social/oauth/github", { maxRedirects: 0 });
    expect(r.status()).toBe(302);
    const to = new URL(r.headers()["location"]);
    expect(to.origin + to.pathname).toBe("https://github.com/login/oauth/authorize");
    expect(to.searchParams.get("code_challenge_method")).toBe("S256");
    expect(to.searchParams.get("code_challenge")).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(to.searchParams.get("scope")).toBe("");
    expect(to.searchParams.get("redirect_uri")).toMatch(/\/api\/social\/oauth\/github\/callback$/);
    const cookie = r.headers()["set-cookie"];
    expect(cookie).toContain(`${STATE}=`);
    for (const flag of ["HttpOnly", "Secure", "SameSite=Lax", "Path=/"]) expect(cookie).toContain(flag);
    const again = new URL((await request.get("/api/social/oauth/github", { maxRedirects: 0 })).headers()["location"]);
    expect(again.searchParams.get("state")).not.toBe(to.searchParams.get("state"));
    expect((await request.get("/api/social/oauth/gitlab", { maxRedirects: 0 })).status()).toBe(404);
  });

  test("invalid callbacks: no session is ever set, the state cookie is cleared, the page shows fixed text", async ({ request, page }) => {
    const cb = (q: string, state?: string, provider = "github") =>
      request.get(`/api/social/oauth/${provider}/callback?${q}`, { maxRedirects: 0, headers: state ? { Cookie: `${STATE}=${state}` } : {} });
    const good = { provider: "github", state: "s".repeat(32), verifier: "v".repeat(43) };
    const cases: [string, Promise<Awaited<ReturnType<typeof cb>>>, string][] = [
      ["no state cookie", cb("code=c&state=" + good.state), "expired"],
      ["state differs", cb("code=c&state=other", sealed(good)), "expired"],
      ["state for another provider", cb("code=c&state=" + good.state, sealed({ ...good, provider: "x" })), "expired"],
      ["expired state", cb("code=c&state=" + good.state, sealed(good, nowS() - 1)), "expired"],
      ["forged state cookie", cb("code=c&state=" + good.state, tamper(sealed(good))), "expired"],
      ["cancelled at the provider", cb("error=access_denied&state=" + good.state, sealed(good)), "cancelled"],
      ["unknown provider", cb("code=c&state=" + good.state, sealed(good), "gitlab"), "unavailable"],
    ];
    for (const [name, pending, code] of cases) {
      const r = await pending;
      expect(r.status(), name).toBe(302);
      const to = new URL(r.headers()["location"]);
      expect(to.pathname, name).toBe("/claim");
      expect(to.searchParams.get("error"), name).toBe(code);
      const set = r.headers()["set-cookie"] ?? "";
      expect(set, name).not.toContain(`${SESSION}=`);
      expect(set, name).toContain(`${STATE}=;`); // one use only
    }
    // The page maps codes to fixed text; anything else, including prototype keys, gets the generic message.
    for (const [q, text] of [
      ["expired", "The sign-in expired or didn't start here. Try again."],
      ["<script>alert(1)</script>", "Sign-in didn't complete. Try again."],
      ["__proto__", "Sign-in didn't complete. Try again."],
    ]) {
      await page.goto(`/claim?error=${encodeURIComponent(q)}`);
      await expect(page.getByText(text).first()).toBeVisible();
    }
  });

  test("sessions: expired, tampered, missing an id or revoked ones sign nobody in; other sites are refused", async ({ request, baseURL }) => {
    const as = (cookie: string) => ({ Cookie: `${SESSION}=${cookie}`, Origin: baseURL! });
    const who = async (cookie: string) => (await (await request.get("/api/social/session", { headers: as(cookie) })).json()).session;
    const auth = (cookie: string, origin = baseURL!) => request.post("/api/social/claim-auth", { headers: { ...as(cookie), Origin: origin }, data: {} });

    const valid = sessionFor(GH_ID.toString());
    expect((await who(valid))?.id).toBe(GH_ID.toString());
    for (const [name, cookie] of [
      ["expired", sealed({ provider: "github", id: "1", login: "a", sid: newSessionId() }, nowS() - 1)],
      ["tampered", tamper(valid)],
      ["no session id", sealed({ provider: "github", id: "1", login: "a" })],
      ["signed with another secret", encodeURIComponent(seal({ provider: "github", id: "1", login: "a", sid: newSessionId() }, "o".repeat(40), nowS() + 600))],
      ["unknown provider", sealed({ provider: "gitlab", id: "1", login: "a", sid: newSessionId() })],
    ] as const) {
      expect(await who(cookie), name).toBeNull();
      expect((await auth(cookie)).status(), name).toBe(401);
    }
    // From another site: refused before anything else, signed in or not.
    expect((await auth(valid, "https://evil.example")).status()).toBe(403);
    expect((await request.delete("/api/social/session", { headers: { ...as(valid), Origin: "https://evil.example" } })).status()).toBe(403);
    // Sign-out revokes on the server: the same cookie, replayed, signs nobody in.
    expect((await request.delete("/api/social/session", { headers: as(valid) })).status()).toBe(200);
    expect(await who(valid)).toBeNull();
    expect((await auth(valid)).status()).toBe(401);
  });

  test("replay: an authorization pays once, only to its wallet; afterwards there is nothing to authorize", async ({ request, baseURL }) => {
    // A launch whose whole creator side pays GitHub user 777001, traded and distributed.
    const w = createWalletClient({ account: CREATOR, transport: forkTransport() });
    const params = {
      name: "Hardening", symbol: "HRD", totalSupply: 10n ** 27n, quote: WHYPE, startTick: -184_200, buyFeeBps: 200, sellFeeBps: 200, rewardBps: 0,
      feeRecipient: CREATOR, shareRecipient: "0x0000000000000000000000000000000000000000", shareBps: 10_000, shareKind: 1, shareSocialId: GH_ID, lockBps: 0, lockDuration: 0, minTokensOut: 0n,
    } as const;
    const { request: launch } = await rpc.simulateContract({ account: CREATOR, address: FACTORY, abi: fairLaunchFactoryAbi, functionName: "launch", args: [params] });
    await rpc.waitForTransactionReceipt({ hash: await w.writeContract({ ...launch, chain: null }) });
    const id = (await rpc.readContract({ address: FACTORY, abi: fairLaunchFactoryAbi, functionName: "launchCount" })) - 1n;
    await trade(FACTORY, id, TRADER, "buy", parseEther("3"));
    const l = await rpc.readContract({ address: FACTORY, abi: fairLaunchFactoryAbi, functionName: "getLaunch", args: [id] });
    const hook = await rpc.readContract({ address: FACTORY, abi: fairLaunchFactoryAbi, functionName: "hook" });
    const holder = createWalletClient({ account: HOLDER, transport: forkTransport() });
    await rpc.waitForTransactionReceipt({ hash: await holder.writeContract({ chain: null, address: hook, abi: fairLaunchHookAbi, functionName: "distribute", args: [l.poolId] }) });
    const vault = await rpc.readContract({ address: FACTORY, abi: fairLaunchFactoryAbi, functionName: "socialVault" });
    const owed = await rpc.readContract({ address: vault, abi: socialFeeVaultAbi, functionName: "claimable", args: [1, GH_ID] });
    expect(owed).toBeGreaterThan(0n);

    // The account's owner proves HOLDER's wallet and asks twice (two tabs): both answers carry the same nonce.
    const cookie = { Cookie: `${SESSION}=${sessionFor(GH_ID.toString())}`, Origin: baseURL! };
    const issuedAt = nowS();
    const signature = await holder.signMessage({ message: claimProofMessage({ provider: "github", userId: GH_ID.toString(), wallet: HOLDER, chainId: 99901, vault, issuedAt }) });
    const ask = () => request.post("/api/social/claim-auth", { headers: cookie, data: { wallet: HOLDER, issuedAt, signature } });
    const [a, b] = await Promise.all([ask(), ask()]);
    expect(a.status()).toBe(200);
    expect(b.status()).toBe(200);
    const [ja, jb] = [await a.json(), await b.json()];
    expect(ja.nonce).toBe(jb.nonce);
    expect(getAddress(ja.to)).toBe(HOLDER);
    // A wallet proof for HOLDER can't be turned into an authorization for another wallet.
    expect((await request.post("/api/social/claim-auth", { headers: cookie, data: { wallet: TRADER, issuedAt, signature } })).status()).toBe(401);

    const claim = (auth: { deadline: string; signature: Hex }, from: Address) =>
      rpc.simulateContract({ account: from, address: vault, abi: socialFeeVaultAbi, functionName: "claim", args: [1, GH_ID, BigInt(auth.deadline), auth.signature] });
    await expect(claim(ja, TRADER)).rejects.toThrow(); // someone else submitting it: the authorization names HOLDER
    const w0 = await rpc.readContract({ address: WHYPE, abi: erc20, functionName: "balanceOf", args: [HOLDER] });
    const { request: tx } = await claim(ja, HOLDER);
    await rpc.waitForTransactionReceipt({ hash: await holder.writeContract({ ...tx, chain: null }) });
    expect((await rpc.readContract({ address: WHYPE, abi: erc20, functionName: "balanceOf", args: [HOLDER] })) - w0).toBe(owed);
    await expect(claim(ja, HOLDER)).rejects.toThrow(); // the same authorization again: its nonce is spent
    await expect(claim(jb, HOLDER)).rejects.toThrow(); // the twin from the other tab: same nonce, spent
    expect((await ask()).status()).toBe(409); // nothing left to authorize
  });

  test("shared store down: sessions and claims fail closed (503), never open", async ({ request }) => {
    test.skip(!STORE_DOWN, "E2E_STORE_DOWN_BASE not set: a second server with an unreachable Upstash URL (e2e/README.md)");
    const cookie = `${SESSION}=${sessionFor(GH_ID.toString())}`;
    const headers = { Cookie: cookie, Origin: STORE_DOWN! };
    expect((await request.get(`${STORE_DOWN}/api/social/session`, { headers })).status()).toBe(503);
    expect((await request.post(`${STORE_DOWN}/api/social/claim-auth`, { headers, data: {} })).status()).toBe(503);
    const out = await request.delete(`${STORE_DOWN}/api/social/session`, { headers });
    expect(out.status()).toBe(503); // not revoked everywhere, and it says so
    expect(out.headers()["set-cookie"]).toContain(`${SESSION}=;`); // but this browser is signed out
    expect((await request.get(`${STORE_DOWN}/api/social/resolve?provider=github&handle=octocat`, { headers })).status()).toBe(503);
  });
});
