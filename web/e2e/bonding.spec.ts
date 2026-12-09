import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { createWalletClient, getAddress, parseAbi, parseEther, zeroAddress, type Address, type Hex } from "viem";
import { bondingCurveAbi, fairLaunchFactoryAbi, fairLaunchHookAbi, socialFeeVaultAbi } from "../src/lib/abi";
import { V4 } from "../src/lib/chain";
import { erc20Abi, positionManagerAbi, stateViewAbi } from "../src/lib/external";
import { collectibleFees, positionSalt, positionTicks } from "../src/lib/lp";
import { cookieName, newSessionId, seal, SESSION_COOKIE } from "../src/lib/server/social";
import { anvil, erc20, forkTransport, rpc, warp } from "./chain";
import { injectWallet, rejectNextTx, sentCount } from "./wallet";

/**
 * Dual Launch, bonding mode, on the fork: the wizard launches on the curve at MOPSY's reference start market cap, the
 * token page trades the curve in native HYPE (buy and sell), quotes refresh and slippage holds, a graduation that
 * failed is finished by anyone from the page, and the graduated launch trades in its locked Uniswap v4 pool, where
 * the 1% pool fee starts. Fees are distributed from the page, and a GitHub recipient of a bonding launch claims.
 * Every assertion reads the chain.
 */
const FACTORY = getAddress(process.env.E2E_FACTORY ?? "0x0000000000000000000000000000000000000000");
const SECRET = process.env.E2E_SOCIAL_SECRET ?? "";
const WHYPE: Address = "0xbA876237B0F021A6c6D852d6c26E107997cC5E81";
const OWNER: Address = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8"; // anvil #1, DeployLocal's factory owner
// Other traders and the social launch's creator: fresh impersonated addresses, used by no other spec.
const HOLDER = getAddress("0x00000000000000000000000000000000000b0d01");
const CREATOR = getAddress("0x00000000000000000000000000000000000b0d02");
// The page's wallet: anvil #0 (the local deployer), so this spec's fees and balances never touch the wallets other
// specs assert on.
const TRADER: Address = "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266";
const REF = parseEther("60"); // $3,000 at the stubbed $50 HYPE
const GH_ID = 583232n; // synthetic GitHub user id, distinct from v2-protocol-social's

const bal = (t: Address, a: Address) => rpc.readContract({ address: t, abi: erc20, functionName: "balanceOf", args: [a] });
const getLaunch = (id: bigint) => rpc.readContract({ address: FACTORY, abi: fairLaunchFactoryAbi, functionName: "getLaunch", args: [id] });
const launchCount = () => rpc.readContract({ address: FACTORY, abi: fairLaunchFactoryAbi, functionName: "launchCount" });
// Chain time: this spec warps the fork ahead of the wall clock.
const chainDeadline = async () => (await rpc.getBlock()).timestamp + 600n;
const sendAs = (who: Address) => createWalletClient({ account: who, transport: forkTransport() });
async function done(hash: Hex) {
  const r = await rpc.waitForTransactionReceipt({ hash });
  if (r.status !== "success") throw new Error(`reverted ${hash}`);
  return r;
}
async function prices(ctx: BrowserContext) {
  await ctx.route("**/api/hype-usd", (r) => r.fulfill({ json: { hyperliquid: 50, coingecko: 50, at: Date.now() } }));
}
const sessionCookie = (id: string, login: string) => ({
  name: cookieName(SESSION_COOKIE, true),
  value: seal({ provider: "github", id, login, sid: newSessionId() }, SECRET, Math.floor(Date.now() / 1000) + 600),
  domain: "localhost",
  path: "/",
  secure: true,
  httpOnly: true,
  sameSite: "Strict" as const,
});

/** The pool fee the locked position has earned, quote side (v4's own formula, read from chain). */
async function lpFeesQuote(id: bigint) {
  const l = await getLaunch(id);
  const [key, info] = await rpc.readContract({ address: V4.positionManager, abi: positionManagerAbi, functionName: "getPoolAndPositionInfo", args: [l.positionId] });
  const t = positionTicks(info);
  const [liq, last0, last1] = await rpc.readContract({
    address: V4.stateView,
    abi: stateViewAbi,
    functionName: "getPositionInfo",
    args: [l.poolId, V4.positionManager, t.tickLower, t.tickUpper, positionSalt(l.positionId)],
  });
  const [now0, now1] = await rpc.readContract({ address: V4.stateView, abi: stateViewAbi, functionName: "getFeeGrowthInside", args: [l.poolId, t.tickLower, t.tickUpper] });
  return getAddress(key.currency0) === WHYPE ? collectibleFees(now0, last0, liq) : collectibleFees(now1, last1, liq);
}

test.describe.serial("Dual Launch: bonding curve to locked pool", () => {
  test.setTimeout(240_000);
  let ctx: BrowserContext;
  let A: Page;
  let bonding: Address;
  let hook: Address;
  let token: Address;
  let id: bigint;
  const sale = () => rpc.readContract({ address: bonding, abi: bondingCurveAbi, functionName: "saleOf", args: [token] });

  test.beforeAll(async ({ browser }) => {
    bonding = await rpc.readContract({ address: FACTORY, abi: fairLaunchFactoryAbi, functionName: "bonding" });
    hook = await rpc.readContract({ address: FACTORY, abi: fairLaunchFactoryAbi, functionName: "hook" });
    for (const a of [HOLDER, CREATOR]) await anvil.impersonateAccount({ address: a });
    // The owner sets the reference start market cap (DeployLocal leaves it unset, as a real deployment does).
    await done(await sendAs(OWNER).writeContract({ chain: null, address: FACTORY, abi: fairLaunchFactoryAbi, functionName: "setRefStartMcap", args: [REF] }));
    ctx = await browser.newContext();
    await prices(ctx);
    await injectWallet(ctx, TRADER);
    A = await ctx.newPage();
  });

  test.afterAll(async () => {
    await ctx?.close();
  });

  test("wizard: a bonding launch opens on the curve at MOPSY's reference, with a fixed supply", async () => {
    const before = await launchCount();
    await A.goto("/create");
    await A.getByRole("button", { name: "Connect wallet" }).first().click();
    await A.getByLabel("Name").fill("Fork Curve");
    await A.getByLabel("Symbol").fill("FCURVE");
    await A.getByRole("button", { name: "Continue" }).click();
    await A.getByRole("radiogroup", { name: "How it launches" }).getByRole("radio", { name: "Bonding curve" }).click();
    await expect(A.getByText("Start market cap", { exact: true })).toBeVisible();
    await expect(A.getByText("60 HYPE", { exact: true }).first()).toBeVisible(); // the on-chain reference, not an input
    await expect(A.getByText("≈ $3,000", { exact: true }).first()).toBeVisible();
    await expect(A.getByText(/Opening fully diluted value/)).toHaveCount(0);
    await A.getByRole("button", { name: "Continue" }).click();
    await A.getByRole("button", { name: "Continue" }).click(); // fees: 1% / 1%, creator wallet
    await A.getByRole("button", { name: "Continue" }).click(); // no launch buy

    // Front-run: a day after the last update, the owner reprices while this launch is about to be sent. The repricing
    // waits in the mempool (mining paused): the page still shows 60 HYPE, but the launch is checked against it, so the
    // app refuses before anything is sent, and the factory would revert it anyway (RefOutOfBounds).
    await warp(86_400);
    const sent0 = await sentCount(A);
    await anvil.setAutomine(false);
    await anvil.setIntervalMining({ interval: 0 });
    try {
      await sendAs(OWNER).writeContract({
        chain: null,
        address: FACTORY,
        abi: fairLaunchFactoryAbi,
        functionName: "setRefStartMcap",
        args: [REF * 2n],
        gas: 200_000n,
        maxFeePerGas: parseEther("0.00001"),
        maxPriorityFeePerGas: parseEther("0.000001"),
      });
      await A.getByRole("button", { name: "Launch on Elysium" }).click();
      await expect(A.getByText(/start market cap changed since this page loaded/)).toBeVisible({ timeout: 20_000 });
      expect(await sentCount(A)).toBe(sent0);
      await anvil.mine({ blocks: 1 });
    } finally {
      await anvil.setIntervalMining({ interval: 1 });
    }
    expect(await launchCount()).toBe(before);
    await expect(A.getByText("120 HYPE", { exact: true }).first()).toBeVisible({ timeout: 20_000 }); // the new value, shown
    // A day later the owner restores the reference this spec uses; the page follows, and the launch goes through.
    await warp(86_400);
    await done(await sendAs(OWNER).writeContract({ chain: null, address: FACTORY, abi: fairLaunchFactoryAbi, functionName: "setRefStartMcap", args: [REF] }));
    await expect(A.getByText("60 HYPE", { exact: true }).first()).toBeVisible({ timeout: 30_000 });
    await A.getByRole("button", { name: "Launch on Elysium" }).click();
    await A.waitForURL(/\/token\/0x[0-9a-fA-F]{40}$/);
    token = getAddress(A.url().split("/token/")[1]);
    id = before;
    const l = await getLaunch(id);
    expect(l.token).toBe(token);
    expect(l.bonding).toBe(true);
    expect(l.positionId).toBe(0n);
    const s = await sale();
    expect(s.state).toBe(1);
    expect(s.supply).toBe(10n ** 27n);
    expect(await bal(token, bonding)).toBe(10n ** 27n);
    await expect(A.getByRole("heading", { name: "Trading on the curve." })).toBeVisible();
    await expect(A.getByRole("progressbar", { name: "Progress to graduation" }).first()).toBeVisible();
  });

  test("curve buy in native HYPE: the fee goes to the hook, the rest to the curve's reserves", async () => {
    const pid = (await getLaunch(id)).poolId;
    const fees0 = (await rpc.readContract({ address: hook, abi: fairLaunchHookAbi, functionName: "pendingFees", args: [pid] })) + (await rpc.readContract({ address: hook, abi: fairLaunchHookAbi, functionName: "pendingProtocol" }));
    await A.getByLabel("You pay").fill("1");
    const buy = A.getByRole("button", { name: "Buy FCURVE" });
    await expect(buy).toBeEnabled();
    // A buy cancelled in the wallet sends nothing and leaves the form ready to retry.
    const sent0 = await sentCount(A);
    await rejectNextTx(A);
    await buy.click();
    await expect(A.getByText("Cancelled in your wallet. Nothing was sent.")).toBeVisible();
    expect(await sentCount(A)).toBe(sent0);
    expect(await bal(token, TRADER)).toBe(0n);
    await expect(buy).toBeEnabled();
    await buy.click();
    await expect.poll(() => bal(token, TRADER), { timeout: 30_000 }).toBeGreaterThan(0n);
    await expect(A.getByLabel("You pay")).toHaveValue(""); // the page saw the receipt and reset the form
    const fees1 = (await rpc.readContract({ address: hook, abi: fairLaunchHookAbi, functionName: "pendingFees", args: [pid] })) + (await rpc.readContract({ address: hook, abi: fairLaunchHookAbi, functionName: "pendingProtocol" }));
    expect(fees1 - fees0).toBe(parseEther("0.01")); // the 1% tier, and no pool fee on the curve
    const reserves = await rpc.readContract({ address: bonding, abi: bondingCurveAbi, functionName: "totalReserves" });
    expect(reserves).toBe(parseEther("0.99"));
    expect(await bal(WHYPE, bonding)).toBe(reserves); // no fee stays with the reserves
  });

  test("quotes refresh as the curve moves, and a stale minimum is refused before anything is sent", async () => {
    await A.getByLabel("You pay").fill("1");
    const out = A.getByText("You receive, at least").locator("xpath=following-sibling::p");
    await expect(out).not.toHaveText(/—|quoting/);
    const first = await out.textContent();
    // Someone else buys 10 HYPE: the next refresh quotes fewer tokens for the same HYPE.
    await anvil.setBalance({ address: HOLDER, value: parseEther("100") });
    const deadline = await chainDeadline();
    await done(await sendAs(HOLDER).writeContract({ chain: null, address: bonding, abi: bondingCurveAbi, functionName: "buy", args: [token, 0n, 0n, deadline], value: parseEther("10") }));
    await expect(out).not.toHaveText(first!, { timeout: 15_000 });

    // A front-run waits in the mempool (mining paused) when the buyer presses Buy: the app's gas estimate runs against
    // the pending state, the minimum it would sign no longer holds there, so it says so and sends nothing.
    await A.getByRole("radiogroup", { name: "Slippage" }).getByRole("radio", { name: "0.5%" }).click();
    await expect(out).not.toHaveText(/—|quoting/);
    const t0 = await bal(token, TRADER);
    const sent = await sentCount(A);
    let stale = "";
    await anvil.setAutomine(false);
    await anvil.setIntervalMining({ interval: 0 });
    try {
      await sendAs(HOLDER).writeContract({
        chain: null,
        address: bonding,
        abi: bondingCurveAbi,
        functionName: "buy",
        args: [token, 0n, 0n, deadline],
        value: parseEther("10"),
        gas: 3_000_000n,
        maxFeePerGas: parseEther("0.00001"),
        maxPriorityFeePerGas: parseEther("0.000001"),
      });
      await A.getByRole("button", { name: "Buy FCURVE" }).click();
      await expect(A.getByText(/Slippage/).first()).toBeVisible({ timeout: 20_000 });
      expect(await sentCount(A)).toBe(sent);
      stale = (await out.textContent())!;
      await anvil.mine({ blocks: 1 });
    } finally {
      await anvil.setIntervalMining({ interval: 1 });
    }
    expect(await bal(token, TRADER)).toBe(t0);
    // Once the quote refreshes to the new price, the same buy goes through.
    await expect(out).not.toHaveText(stale, { timeout: 20_000 });
    await expect(A.getByRole("button", { name: "Buy FCURVE" })).toBeEnabled({ timeout: 20_000 });
    await A.getByRole("button", { name: "Buy FCURVE" }).click();
    await expect.poll(() => bal(token, TRADER), { timeout: 30_000 }).toBeGreaterThan(t0);
    await expect(A.getByLabel("You pay")).toHaveValue("");
  });

  test("curve sell for native HYPE: approve exactly the amount, then sell", async () => {
    await A.getByRole("radiogroup", { name: "Side" }).getByRole("radio", { name: "Sell" }).click();
    await expect(A.getByRole("radiogroup", { name: "Receive as" }).getByRole("radio", { name: "HYPE", exact: true })).toBeChecked();
    const t0 = await bal(token, TRADER);
    const half = t0 / 2n;
    await A.getByLabel("You pay").fill((Number(half) / 1e18).toFixed(6));
    await A.getByRole("button", { name: /Allow the curve/ }).click();
    const sell = A.getByRole("button", { name: "Sell FCURVE" });
    await expect(sell).toBeEnabled({ timeout: 30_000 });
    const allowed = () => rpc.readContract({ address: token, abi: erc20Abi, functionName: "allowance", args: [TRADER, bonding] });
    const amount = await allowed();
    expect(amount).toBeGreaterThan(0n);
    expect(amount).toBeLessThanOrEqual(half); // the amount typed (rounded to 6 decimals), never unlimited
    const h0 = await rpc.getBalance({ address: TRADER });
    await sell.click();
    await expect.poll(() => bal(token, TRADER), { timeout: 30_000 }).toBeLessThan(t0);
    expect(await rpc.getBalance({ address: TRADER })).toBeGreaterThan(h0); // paid in HYPE, net of gas
    expect(await allowed()).toBe(0n); // nothing left approved after the trade
    const s = await sale();
    expect(await rpc.readContract({ address: bonding, abi: bondingCurveAbi, functionName: "totalReserves" })).toBe(s.q - s.curve.q0);
  });

  test("a graduation that failed in its buy leaves the launch pending, and anyone finishes it from the page", async () => {
    // Fault injection: the PositionManager reverts during the graduating buy, then is restored.
    const posmCode = await rpc.getCode({ address: V4.positionManager });
    await anvil.setCode({ address: V4.positionManager, bytecode: "0x60006000fd" });
    await anvil.setBalance({ address: HOLDER, value: parseEther("2000") });
    const deadline = await chainDeadline();
    await done(
      await sendAs(HOLDER).writeContract({ chain: null, address: bonding, abi: bondingCurveAbi, functionName: "buy", args: [token, 0n, 0n, deadline], value: parseEther("1000"), gas: 5_000_000n }),
    );
    await anvil.setCode({ address: V4.positionManager, bytecode: posmCode! });
    let s = await sale();
    expect(s.state).toBe(2); // pending
    expect(s.t).toBe(s.curve.tGrad);
    const reserves = await rpc.readContract({ address: bonding, abi: bondingCurveAbi, functionName: "totalReserves" });
    expect(reserves).toBe(s.q - s.curve.q0); // still held for this launch, nothing lost
    expect(await bal(WHYPE, bonding)).toBe(reserves);

    await A.reload();
    await expect(A.getByRole("heading", { name: "Sold out. Graduating." })).toBeVisible();
    await A.getByRole("button", { name: "Finish graduation" }).click();
    await expect.poll(async () => (await sale()).state, { timeout: 30_000 }).toBe(3);
    s = await sale();
    const l = await getLaunch(id);
    expect(l.positionId).toBeGreaterThan(0n);
    const locker = await rpc.readContract({ address: FACTORY, abi: fairLaunchFactoryAbi, functionName: "locker" });
    expect(await rpc.readContract({ address: V4.positionManager, abi: parseAbi(["function ownerOf(uint256) view returns (address)"]), functionName: "ownerOf", args: [l.positionId] })).toBe(locker);
    expect(await rpc.readContract({ address: bonding, abi: bondingCurveAbi, functionName: "totalReserves" })).toBe(0n);
    expect(await bal(token, bonding)).toBe(0n);
  });

  test("graduated: the page trades the locked pool through the Universal Router, and the 1% pool fee starts", async () => {
    await A.reload();
    await expect(A.getByRole("heading", { name: "The liquidity cannot leave." })).toBeVisible();
    await expect(A.getByText(/Universal Router 2\.2\.0/)).toBeVisible();
    const lp0 = await lpFeesQuote(id);
    expect(lp0).toBe(0n); // nothing earned on the curve
    const t0 = await bal(token, TRADER);
    await A.getByRole("radiogroup", { name: "Side" }).getByRole("radio", { name: "Buy" }).click();
    await A.getByLabel("You pay").fill("1");
    await A.getByRole("button", { name: "Buy FCURVE" }).click();
    await expect.poll(() => bal(token, TRADER), { timeout: 30_000 }).toBeGreaterThan(t0);
    const lp1 = await lpFeesQuote(id);
    // 1% of what reaches the pool after the 1% hook fee, less v4's rounding.
    expect(lp1).toBeGreaterThan(parseEther("0.0098"));
    expect(lp1).toBeLessThanOrEqual(parseEther("0.0099"));
  });

  test("fees from the curve and the pool are sent on from the page", async () => {
    const pid = (await getLaunch(id)).poolId;
    const pending = await rpc.readContract({ address: hook, abi: fairLaunchHookAbi, functionName: "pendingFees", args: [pid] });
    expect(pending).toBeGreaterThan(parseEther("0.01"));
    const w0 = await bal(WHYPE, TRADER); // the creator wallet
    await A.getByRole("button", { name: "Send trading fees" }).click();
    await expect.poll(() => bal(WHYPE, TRADER), { timeout: 30_000 }).toBeGreaterThan(w0);
    expect(await rpc.readContract({ address: hook, abi: fairLaunchHookAbi, functionName: "pendingFees", args: [pid] })).toBeLessThanOrEqual(1n);
  });

  test("a GitHub recipient of a bonding launch is credited from curve fees and claims", async ({ browser }) => {
    test.skip(!SECRET, "E2E_SOCIAL_SECRET not set (e2e/README.md)");
    await anvil.setBalance({ address: CREATOR, value: parseEther("10") });
    const n = await launchCount();
    const ref = await rpc.readContract({ address: FACTORY, abi: fairLaunchFactoryAbi, functionName: "refStartMcap" });
    await done(
      await sendAs(CREATOR).writeContract({
        chain: null,
        address: FACTORY,
        abi: fairLaunchFactoryAbi,
        functionName: "launchBonding",
        args: [
          {
            name: "Curve Social",
            symbol: "CSOC",
            totalSupply: 10n ** 27n,
            quote: WHYPE,
            startTick: 0,
            buyFeeBps: 300,
            sellFeeBps: 300,
            rewardBps: 0,
            feeRecipient: CREATOR,
            shareRecipient: zeroAddress,
            shareBps: 10_000,
            shareKind: 1,
            shareSocialId: GH_ID,
            lockBps: 0,
            lockDuration: 0,
            minTokensOut: 0n,
          },
          ref,
          ref,
        ],
      }),
    );
    const l = await getLaunch(n);
    const deadline = await chainDeadline();
    await anvil.setBalance({ address: HOLDER, value: parseEther("100") });
    await done(await sendAs(HOLDER).writeContract({ chain: null, address: bonding, abi: bondingCurveAbi, functionName: "buy", args: [l.token, 0n, 0n, deadline], value: parseEther("5") }));
    await done(await sendAs(HOLDER).writeContract({ chain: null, address: hook, abi: fairLaunchHookAbi, functionName: "distribute", args: [l.poolId] }));
    const vault = await rpc.readContract({ address: FACTORY, abi: fairLaunchFactoryAbi, functionName: "socialVault" });
    const owed = await rpc.readContract({ address: vault, abi: socialFeeVaultAbi, functionName: "claimable", args: [1, GH_ID] });
    // 3% of 5 HYPE, less 0.4% protocol, less the 1 wei the hook keeps.
    expect(owed).toBe(parseEther("0.15") - parseEther("0.02") - 1n);

    const c = await browser.newContext();
    await c.addCookies([sessionCookie(GH_ID.toString(), "curve-octo")]);
    await injectWallet(c, TRADER); // the claim's wallet proof needs a real signature: this spec's own wallet
    const p = await c.newPage();
    await p.goto("/claim");
    await expect(p.getByText("GitHub @curve-octo")).toBeVisible();
    await p.getByRole("button", { name: "Connect wallet" }).first().click();
    const w0 = await bal(WHYPE, TRADER);
    await p.getByRole("button", { name: "Claim to this wallet" }).click();
    await expect.poll(() => bal(WHYPE, TRADER), { timeout: 30_000 }).toBeGreaterThan(w0);
    expect((await bal(WHYPE, TRADER)) - w0).toBe(owed);
    await c.close();
  });
});
