import { expect, test, type BrowserContext } from "@playwright/test";
import { createWalletClient, getAddress, parseEther, type Address } from "viem";
import { fairLaunchFactoryAbi, fairLaunchHookAbi, socialFeeVaultAbi } from "../src/lib/abi";
import { V4 } from "../src/lib/chain";
import { positionManagerAbi, stateViewAbi } from "../src/lib/external";
import { collectibleFees, positionSalt, positionTicks } from "../src/lib/lp";
import { claimProofMessage } from "../src/lib/social";
import { cookieName, newSessionId, seal, SESSION_COOKIE } from "../src/lib/server/social";
import { HOLDER, TRADER, erc20, forkTransport, rpc } from "./chain";
import { trade } from "./swap";
import { injectWallet } from "./wallet";

/**
 * v2 on the fork: the protocol collects LP fees from /admin (Phase 1), and a launch pays a GitHub account that claims
 * on /claim (Phase 2). The OAuth round-trip with GitHub itself is unit-tested (scripts/social.test.mjs); here the
 * session cookie is minted with the server's test secret (E2E_SOCIAL_SECRET), and the handle look-up is stubbed.
 * Everything else is real: the wallet proof is a real personal_sign, the attester signs on the server, and the claim
 * is a real transaction.
 */
const FACTORY = getAddress(process.env.E2E_FACTORY ?? "0x0000000000000000000000000000000000000000");
const SECRET = process.env.E2E_SOCIAL_SECRET ?? "";
const WHYPE: Address = "0xbA876237B0F021A6c6D852d6c26E107997cC5E81";
const CREATOR: Address = "0x15d34AAf54267DB7D7c367839AAf71A00a2C6A65"; // anvil #4
const COLLECTOR: Address = "0x14dC79964da2C08b23698B3D3cc7Ca32193d9955"; // anvil #7, DeployLocal's placeholder admin wallet
const RECIPIENT: Address = "0x23618e81E3f5cdF7f54C3d65f7FBc0aBf5B21E8f"; // anvil #8, placeholder recipient wallet
const GH_ID = 583231n; // synthetic GitHub user id
/** A session cookie as the callback sets it. `next start` serves production, so the cookie is `__Host-` and Secure. */
const sessionCookie = (id: string, login: string, value?: string) => ({
  name: cookieName(SESSION_COOKIE, true),
  value: value ?? seal({ provider: "github", id, login, sid: newSessionId() }, SECRET, Math.floor(Date.now() / 1000) + 600),
  domain: "localhost",
  path: "/",
  secure: true,
  httpOnly: true,
  sameSite: "Strict" as const,
});
const bal = (t: Address, a: Address) => rpc.readContract({ address: t, abi: erc20, functionName: "balanceOf", args: [a] });
const launchCount = () => rpc.readContract({ address: FACTORY, abi: fairLaunchFactoryAbi, functionName: "launchCount" });
const getLaunch = (id: bigint) => rpc.readContract({ address: FACTORY, abi: fairLaunchFactoryAbi, functionName: "getLaunch", args: [id] });

async function prices(ctx: BrowserContext) {
  await ctx.route("**/api/hype-usd", (r) => r.fulfill({ json: { hyperliquid: 50, coingecko: 50, at: Date.now() } }));
}

/** v4's own fee formula, read from chain: what a collection of this position pays right now (quote side). */
async function owedQuote(l: Awaited<ReturnType<typeof getLaunch>>) {
  const [key, info] = await rpc.readContract({ address: V4.positionManager, abi: positionManagerAbi, functionName: "getPoolAndPositionInfo", args: [l.positionId] });
  const t = positionTicks(info);
  const [liq, last0, last1] = await rpc.readContract({
    address: V4.stateView,
    abi: stateViewAbi,
    functionName: "getPositionInfo",
    args: [l.poolId, V4.positionManager, t.tickLower, t.tickUpper, positionSalt(l.positionId)],
  });
  const [now0, now1] = await rpc.readContract({ address: V4.stateView, abi: stateViewAbi, functionName: "getFeeGrowthInside", args: [l.poolId, t.tickLower, t.tickUpper] });
  const quoteIs0 = getAddress(key.currency0) === getAddress(l.quote);
  return quoteIs0 ? collectibleFees(now0, last0, liq) : collectibleFees(now1, last1, liq);
}

test.describe.serial("v2: protocol LP fees and social recipients", () => {
  test.setTimeout(240_000);
  let socialId: bigint;

  test("/admin: only the collector can collect; the recipient gets exactly the preview, the caller nothing", async ({ browser }) => {
    test.skip(!SECRET, "E2E_SOCIAL_SECRET not set (e2e/README.md)");
    // A plain launch with some trading.
    const w = createWalletClient({ account: CREATOR, transport: forkTransport() });
    const params = {
      name: "Admin Check", symbol: "ADM", totalSupply: 10n ** 27n, quote: WHYPE, startTick: -184_200, buyFeeBps: 200, sellFeeBps: 200, rewardBps: 0,
      feeRecipient: CREATOR, shareRecipient: "0x0000000000000000000000000000000000000000", shareBps: 0, shareKind: 0, shareSocialId: 0n, lockBps: 0, lockDuration: 0, minTokensOut: 0n,
    } as const;
    const { request } = await rpc.simulateContract({ account: CREATOR, address: FACTORY, abi: fairLaunchFactoryAbi, functionName: "launch", args: [params] });
    await rpc.waitForTransactionReceipt({ hash: await w.writeContract({ ...request, chain: null }) });
    const id = (await launchCount()) - 1n;
    await trade(FACTORY, id, TRADER, "buy", parseEther("3"));
    const l = await getLaunch(id);

    // The token page has no creator-facing collect control and says where the pool fee goes.
    const viewer = await browser.newContext();
    await prices(viewer);
    await injectWallet(viewer, TRADER);
    const v = await viewer.newPage();
    await v.goto(`/token/${l.token}`);
    await expect(v.getByText(/belongs to the MOPSY protocol/)).toBeVisible();
    await expect(v.getByRole("button", { name: "Collect LP fees" })).toHaveCount(0);
    // Anyone else on /admin is told it is not for them.
    await v.goto("/admin");
    await v.getByRole("button", { name: "Connect wallet" }).first().click();
    await expect(v.getByText("This page is for the MOPSY admin wallet.")).toBeVisible();
    await viewer.close();

    // The admin wallet sees the preview and collects it.
    const ctx = await browser.newContext();
    await prices(ctx);
    await injectWallet(ctx, COLLECTOR);
    const p = await ctx.newPage();
    await p.goto("/admin");
    await p.getByRole("button", { name: "Connect wallet" }).first().click();
    const row = p.getByRole("row", { name: /ADM/ });
    await expect(row).toBeVisible();
    const want = await owedQuote(l);
    expect(want).toBeGreaterThan(0n);
    const [r0, c0, cr0] = [await bal(WHYPE, RECIPIENT), await bal(WHYPE, COLLECTOR), await bal(WHYPE, CREATOR)];
    await row.getByRole("checkbox").check();
    await p.getByRole("button", { name: /Collect 1 to the recipient/ }).click();
    await expect.poll(() => bal(WHYPE, RECIPIENT), { timeout: 30_000 }).toBeGreaterThan(r0);
    expect((await bal(WHYPE, RECIPIENT)) - r0).toBe(want);
    expect(await bal(WHYPE, COLLECTOR)).toBe(c0);
    expect(await bal(WHYPE, CREATOR)).toBe(cr0);
    expect(await rpc.readContract({ address: V4.positionManager, abi: positionManagerAbi, functionName: "getPositionLiquidity", args: [l.positionId] })).toBe(l.liquidity);
    await ctx.close();
  });

  test("wizard: a GitHub recipient is recorded by numeric id; its share accrues in the social vault", async ({ browser }) => {
    test.skip(!SECRET, "E2E_SOCIAL_SECRET not set (e2e/README.md)");
    const ctx = await browser.newContext();
    await prices(ctx);
    await ctx.route("**/api/social/resolve**", (r) => r.fulfill({ json: { provider: "github", id: GH_ID.toString(), login: "octo-test", name: "Octo Test" } }));
    await injectWallet(ctx, CREATOR);
    const p = await ctx.newPage();
    const cont = () => p.getByRole("button", { name: "Continue" }).click();
    await p.goto("/create");
    await p.getByRole("button", { name: "Connect wallet" }).first().click();
    await p.getByLabel("Name").fill("Social Launch");
    await p.getByLabel("Symbol").fill("SOCL");
    await cont();
    await p.getByRole("radiogroup", { name: "Opening valuation" }).getByRole("radio", { name: "Standard" }).click();
    await cont();
    await p.getByRole("radiogroup", { name: "Buy fee" }).getByRole("radio", { name: "2%" }).click();
    await p.getByRole("checkbox", { name: "Recipient", exact: true }).check(); // creator wallet + recipient, 50/50
    await p.getByRole("radiogroup", { name: "Recipient type" }).getByRole("radio", { name: "GitHub" }).click();
    await p.getByLabel("GitHub username").fill("@octo-test");
    await expect(p.getByText(/Found GitHub @octo-test/)).toBeVisible();
    await cont();
    await cont(); // no launch buy
    await expect(p.getByText("GitHub @octo-test (user id 583231)").first()).toBeVisible();
    await p.getByRole("button", { name: "Launch on Elysium" }).click();
    await p.waitForURL(/\/token\/0x[0-9a-fA-F]{40}$/);

    socialId = (await launchCount()) - 1n;
    const l = await getLaunch(socialId);
    const vault = await rpc.readContract({ address: FACTORY, abi: fairLaunchFactoryAbi, functionName: "socialVault" });
    expect(l.shareKind).toBe(1);
    expect(l.shareSocialId).toBe(GH_ID);
    expect(getAddress(l.shareRecipient)).toBe(getAddress(vault));
    await expect(p.getByText("GitHub user 583231, paid through the MOPSY social vault.")).toBeVisible();

    // Trading, then anyone distributes: the account is credited, backed by the vault's WHYPE.
    await trade(FACTORY, socialId, TRADER, "buy", parseEther("5"));
    const hook = await rpc.readContract({ address: FACTORY, abi: fairLaunchFactoryAbi, functionName: "hook" });
    const anyone = createWalletClient({ account: HOLDER, transport: forkTransport() });
    await rpc.waitForTransactionReceipt({ hash: await anyone.writeContract({ chain: null, address: hook, abi: fairLaunchHookAbi, functionName: "distribute", args: [l.poolId] }) });
    const owed = await rpc.readContract({ address: vault, abi: socialFeeVaultAbi, functionName: "claimable", args: [1, GH_ID] });
    expect(owed).toBeGreaterThan(0n);
    expect(await bal(WHYPE, vault)).toBeGreaterThanOrEqual(owed);
    await ctx.close();
  });

  test("/claim: the signed-in account's owner proves a wallet and claims exactly the balance, once", async ({ browser, baseURL }) => {
    test.skip(!SECRET, "E2E_SOCIAL_SECRET not set (e2e/README.md)");
    const vault = await rpc.readContract({ address: FACTORY, abi: fairLaunchFactoryAbi, functionName: "socialVault" });
    const owed = await rpc.readContract({ address: vault, abi: socialFeeVaultAbi, functionName: "claimable", args: [1, GH_ID] });
    expect(owed).toBeGreaterThan(0n);

    // Without a session the server refuses to authorize anything.
    const anon = await browser.newContext();
    const refused = await anon.request.post("/api/social/claim-auth", { headers: { Origin: baseURL! }, data: { wallet: HOLDER, issuedAt: 0, signature: "0x" } });
    expect(refused.status()).toBe(401);
    // A cross-site request is refused before anything else.
    expect((await anon.request.post("/api/social/claim-auth", { headers: { Origin: "https://evil.example" }, data: {} })).status()).toBe(403);
    const a = await anon.newPage();
    await a.goto("/claim");
    await expect(a.getByRole("link", { name: "Sign in with GitHub" })).toBeVisible();
    await anon.close();

    // Signed in as another GitHub account: nothing to claim, and this account's balance is untouched.
    const other = await browser.newContext();
    await other.addCookies([sessionCookie("999", "someone-else")]);
    await injectWallet(other, TRADER);
    const o = await other.newPage();
    await o.goto("/claim");
    await expect(o.getByText("GitHub @someone-else")).toBeVisible();
    await o.getByRole("button", { name: "Connect wallet" }).first().click();
    await expect(o.getByRole("button", { name: "Claim to this wallet" })).toBeDisabled();
    await other.close();

    // The real owner claims to a wallet of their choice.
    const ctx = await browser.newContext();
    const owner = sessionCookie(GH_ID.toString(), "octo-test");
    await ctx.addCookies([owner]);
    await injectWallet(ctx, HOLDER);
    const p = await ctx.newPage();
    await p.goto("/claim");
    await expect(p.getByText("GitHub @octo-test")).toBeVisible();
    await expect(p.getByRole("link", { name: "Social Launch" })).toBeVisible();
    await p.getByRole("button", { name: "Connect wallet" }).first().click();
    const w0 = await bal(WHYPE, HOLDER);
    await p.getByRole("button", { name: "Claim to this wallet" }).click();
    await expect.poll(() => bal(WHYPE, HOLDER), { timeout: 30_000 }).toBeGreaterThan(w0);
    expect((await bal(WHYPE, HOLDER)) - w0).toBe(owed);
    expect(await rpc.readContract({ address: vault, abi: socialFeeVaultAbi, functionName: "claimable", args: [1, GH_ID] })).toBe(0n);
    const [, , nonce] = await rpc.readContract({ address: vault, abi: socialFeeVaultAbi, functionName: "account", args: [1, GH_ID] });
    expect(nonce).toBe(1n);
    await p.reload();
    await expect(p.getByRole("link", { name: "transaction" })).toHaveCount(1); // the claim history
    await expect(p.getByRole("button", { name: "Claim to this wallet" })).toBeDisabled();

    // Sign-out revokes the session on the server: a copy of the cookie no longer signs anyone in.
    await p.getByRole("button", { name: "Sign out" }).click();
    await expect(p.getByRole("link", { name: "Sign in with GitHub" })).toBeVisible();
    await ctx.close();
    const copy = await browser.newContext();
    await copy.addCookies([owner]);
    const after = await copy.request.get("/api/social/session");
    expect((await after.json()).session).toBeNull();
    expect((await copy.request.post("/api/social/claim-auth", { headers: { Origin: baseURL! }, data: {} })).status()).toBe(401);
    await copy.close();
  });

  test("dual launch: 100% of the creator side to a GitHub account; X isn't offered; only its owner claims, to a wallet they choose", async ({ browser, baseURL, request }) => {
    test.skip(!SECRET, "E2E_SOCIAL_SECRET not set (e2e/README.md)");
    const GH2 = 583232n; // synthetic GitHub user id
    // X stays off: the server treats it as an unknown provider.
    expect((await request.get("/api/social/oauth/x", { maxRedirects: 0 })).status()).toBe(404);
    expect((await request.get("/api/social/resolve?provider=x&handle=someone", { headers: { Origin: baseURL! } })).status()).toBe(400);

    const ctx = await browser.newContext();
    await prices(ctx);
    await ctx.route("**/api/social/resolve**", (r) => r.fulfill({ json: { provider: "github", id: GH2.toString(), login: "dual-test" } }));
    await injectWallet(ctx, CREATOR);
    const p = await ctx.newPage();
    const cont = () => p.getByRole("button", { name: "Continue" }).click();
    await p.goto("/create");
    await p.getByRole("button", { name: "Connect wallet" }).first().click();
    await p.getByLabel("Name").fill("Dual Launch");
    await p.getByLabel("Symbol").fill("DUAL");
    await cont();
    await p.getByRole("radiogroup", { name: "Opening valuation" }).getByRole("radio", { name: "Standard" }).click();
    await cont();
    await p.getByRole("radiogroup", { name: "Buy fee" }).getByRole("radio", { name: "2%" }).click();
    await p.getByRole("checkbox", { name: "Recipient", exact: true }).check();
    await p.getByRole("checkbox", { name: "Creator wallet", exact: true }).uncheck(); // the GitHub account takes 100%
    const kinds = p.getByRole("radiogroup", { name: "Recipient type" });
    await expect(kinds.getByRole("radio")).toHaveCount(2); // Wallet and GitHub: no X
    await expect(kinds.getByRole("radio", { name: "X" })).toHaveCount(0);
    await kinds.getByRole("radio", { name: "GitHub" }).click();
    await p.getByLabel("GitHub username").fill("dual-test");
    await expect(p.getByText(/Found GitHub @dual-test/)).toBeVisible();
    await cont();
    await cont(); // no launch buy
    await expect(p.getByText("GitHub @dual-test (user id 583232)").first()).toBeVisible();
    await p.getByRole("button", { name: "Launch on Elysium" }).click();
    await p.waitForURL(/\/token\/0x[0-9a-fA-F]{40}$/);
    await ctx.close();

    // On chain: bound to the numeric id, 100% of the creator side, nothing to holders or the creator wallet.
    const id = (await launchCount()) - 1n;
    const l = await getLaunch(id);
    const vault = await rpc.readContract({ address: FACTORY, abi: fairLaunchFactoryAbi, functionName: "socialVault" });
    expect([l.shareKind, l.shareSocialId, l.shareBps, l.rewardBps]).toEqual([1, GH2, 10_000, 0]);
    expect(getAddress(l.shareRecipient)).toBe(getAddress(vault));
    await trade(FACTORY, id, TRADER, "buy", parseEther("4"));
    const hook = await rpc.readContract({ address: FACTORY, abi: fairLaunchFactoryAbi, functionName: "hook" });
    const anyone = createWalletClient({ account: HOLDER, transport: forkTransport() });
    await rpc.waitForTransactionReceipt({ hash: await anyone.writeContract({ chain: null, address: hook, abi: fairLaunchHookAbi, functionName: "distribute", args: [l.poolId] }) });
    const owed = await rpc.readContract({ address: vault, abi: socialFeeVaultAbi, functionName: "claimable", args: [1, GH2] });
    expect(owed).toBeGreaterThan(0n);

    // Another GitHub account can't reach this balance. A wallet proof naming the owner's account is refused (the
    // server builds the proof from the session's own id), and its own account has nothing to claim.
    const intruder = sessionCookie("999999", "intruder");
    const asIntruder = { Origin: baseURL!, Cookie: `${intruder.name}=${intruder.value}` };
    const issuedAt = Math.floor(Date.now() / 1000);
    const proofFor = (userId: string) => anyone.signMessage({ message: claimProofMessage({ provider: "github", userId, wallet: HOLDER, chainId: 99901, vault, issuedAt }) });
    expect((await request.post("/api/social/claim-auth", { headers: asIntruder, data: { wallet: HOLDER, issuedAt, signature: await proofFor(GH2.toString()) } })).status()).toBe(401);
    expect((await request.post("/api/social/claim-auth", { headers: asIntruder, data: { wallet: HOLDER, issuedAt, signature: await proofFor("999999") } })).status()).toBe(409);

    // The owner claims to a wallet of their choice (TRADER here), exactly the balance, once.
    const owner = await browser.newContext();
    await owner.addCookies([sessionCookie(GH2.toString(), "dual-test")]);
    await injectWallet(owner, TRADER);
    const c = await owner.newPage();
    await c.goto("/claim");
    await expect(c.getByText("GitHub @dual-test")).toBeVisible();
    await expect(c.getByRole("link", { name: "Dual Launch" })).toBeVisible();
    await c.getByRole("button", { name: "Connect wallet" }).first().click();
    const w0 = await bal(WHYPE, TRADER);
    await c.getByRole("button", { name: "Claim to this wallet" }).click();
    await expect.poll(() => bal(WHYPE, TRADER), { timeout: 30_000 }).toBeGreaterThan(w0);
    expect((await bal(WHYPE, TRADER)) - w0).toBe(owed);
    expect(await rpc.readContract({ address: vault, abi: socialFeeVaultAbi, functionName: "claimable", args: [1, GH2] })).toBe(0n);
    await c.reload();
    await expect(c.getByRole("button", { name: "Claim to this wallet" })).toBeDisabled();
    await owner.close();
  });
});
