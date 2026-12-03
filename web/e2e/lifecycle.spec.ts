import { expect, test } from "@playwright/test";
import { getAddress, parseEther, type Address } from "viem";
import { fairLaunchFactoryAbi, fairLaunchHookAbi, launchTokenAbi } from "../src/lib/abi";
import { HOLDER, TRADER, erc20, forkTransport, keeperState, rpc, warp } from "./chain";
import { trade } from "./swap";
import { injectWallet } from "./wallet";
import { runKeeper } from "../scripts/keeper.mjs";

/**
 * One launch through every stage, as a user meets it: the wizard (Starter preset, creator wallet + holder rewards,
 * a creator buy with half locked) → other wallets trade → anyone sends the trading fees from the token page → the
 * keeper pays holders → enough buying to pass the FDV milestone, shown as graduated. Each stage is asserted on chain.
 */
const FACTORY = getAddress(process.env.E2E_FACTORY ?? "0x0000000000000000000000000000000000000000");
const WHYPE: Address = "0xbA876237B0F021A6c6D852d6c26E107997cC5E81";
const BUYER: Address = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8"; // anvil #1 (not a trader in any other spec)
const KEEPER: Address = "0x976EA74026E726554dB657fA54763abd0C3a0aa9"; // anvil #6, pays gas only
const bal = (t: Address, a: Address) => rpc.readContract({ address: t, abi: erc20, functionName: "balanceOf", args: [a] });

test.describe.serial("lifecycle", () => {
  test.setTimeout(240_000);

  test("launch → creator buy → trading → fee distribution → holder rewards → graduation", async ({ browser }) => {
    const ctx = await browser.newContext();
    await ctx.route("**/api/hype-usd", (r) => r.fulfill({ json: { hyperliquid: 50, coingecko: 50, at: Date.now() } }));
    await injectWallet(ctx, TRADER);
    const p = await ctx.newPage();
    const cont = () => p.getByRole("button", { name: "Continue" }).click();

    // 1. Launch with the wizard: Starter ($3K → $50K FDV at HYPE $50), 2% fees, creator wallet + holders 50/50, a
    //    1 HYPE creator buy with half locked for 30 days.
    await p.goto("/create");
    await p.getByRole("button", { name: "Connect wallet" }).first().click();
    await p.getByLabel("Name").fill("Lifecycle");
    await p.getByLabel("Symbol").fill("LIFE");
    await cont();
    await p.getByRole("radiogroup", { name: "Opening valuation" }).getByRole("radio", { name: "Starter" }).click();
    await expect(p.getByLabel("Opening fully diluted value, in HYPE")).toHaveText("60");
    await cont();
    await p.getByRole("radiogroup", { name: "Buy fee" }).getByRole("radio", { name: "2%" }).click();
    await p.getByRole("radiogroup", { name: "Sell fee" }).getByRole("radio", { name: "2%" }).click();
    await p.getByRole("checkbox", { name: "Holder rewards" }).check();
    await p.getByLabel("Creator wallet, % of your share").fill("50");
    await cont();
    await p.getByLabel("HYPE to spend at launch").fill("1");
    await p.locator("#lock-pct").fill("50");
    await p.getByLabel("Or days").fill("30");
    await expect(p.locator('section[aria-labelledby="buy-title"]')).toContainText("simulated on chain just now");
    await cont();
    await p.getByRole("button", { name: "Launch on Elysium" }).click();
    await p.waitForURL(/\/token\/0x[0-9a-fA-F]{40}$/);
    const token = getAddress(p.url().split("/token/")[1]);
    const id = (await rpc.readContract({ address: FACTORY, abi: fairLaunchFactoryAbi, functionName: "launchCount" })) - 1n;
    const l = await rpc.readContract({ address: FACTORY, abi: fairLaunchFactoryAbi, functionName: "getLaunch", args: [id] });
    expect(l.token).toBe(token);
    expect(l.initialBuyQuote).toBe(parseEther("1"));
    expect(l.initialBuyTokens).toBeLessThanOrEqual(l.liquidityTokens / 10n); // the 10% cap
    expect(l.lockedTokens).toBe(l.initialBuyTokens / 2n);
    expect([l.rewardBps, l.shareBps]).toEqual([5_000, 0]);
    expect(getAddress(l.feeRecipient)).toBe(TRADER);
    const vault = await rpc.readContract({ address: FACTORY, abi: fairLaunchFactoryAbi, functionName: "vault" });
    expect(await bal(token, vault)).toBe(l.lockedTokens);
    await expect(p.getByText(/of the \$50,000 FDV milestone/)).toBeVisible();
    const startPct = Number((await p.getByText(/^\d+\.\d%$/).first().textContent())!.replace("%", ""));
    expect(startPct).toBeLessThan(100);

    // 2. Trading by other wallets.
    const hook = await rpc.readContract({ address: FACTORY, abi: fairLaunchFactoryAbi, functionName: "hook" });
    await trade(FACTORY, id, HOLDER, "buy", parseEther("3"));
    await trade(FACTORY, id, BUYER, "buy", parseEther("2"));
    await trade(FACTORY, id, BUYER, "sell", (await bal(token, BUYER)) / 2n);
    await warp(3_605); // the holder streams run out
    expect(await rpc.readContract({ address: hook, abi: fairLaunchHookAbi, functionName: "pendingFees", args: [l.poolId] })).toBeGreaterThan(2n);

    // 3. Fee distribution from the token page: the creator wallet receives its WHYPE.
    await p.reload();
    const c0 = await bal(WHYPE, TRADER);
    await p.getByRole("button", { name: "Send trading fees" }).click();
    await expect.poll(() => rpc.readContract({ address: hook, abi: fairLaunchHookAbi, functionName: "pendingFees", args: [l.poolId] })).toBeLessThanOrEqual(2n);
    expect(await bal(WHYPE, TRADER)).toBeGreaterThan(c0);

    // 4. Holder rewards, pushed by the keeper: every holder paid without signing; the lock vault earns nothing.
    const owed = await Promise.all([HOLDER, BUYER, TRADER].map((h) => rpc.readContract({ address: token, abi: launchTokenAbi, functionName: "claimable", args: [h] })));
    expect(owed.every((o) => o > 0n)).toBe(true);
    expect(await rpc.readContract({ address: token, abi: launchTokenAbi, functionName: "claimable", args: [vault] })).toBe(0n);
    const before = await Promise.all([HOLDER, BUYER].map((h) => bal(WHYPE, h)));
    const run = await runKeeper({ client: rpc, factory: FACTORY, account: KEEPER, transport: forkTransport(), state: keeperState(), minPayout: 1n, log: () => {} });
    expect(run.errors).toEqual([]);
    expect(await bal(WHYPE, HOLDER)).toBe(before[0] + owed[0]);
    expect(await bal(WHYPE, BUYER)).toBe(before[1] + owed[1]);
    for (const h of [HOLDER, BUYER, TRADER]) expect(await rpc.readContract({ address: token, abi: launchTokenAbi, functionName: "claimable", args: [h] })).toBe(0n);

    // 5. Graduation: buying past 1,000 HYPE FDV ($50K at $50) shows the milestone reached; nothing else changes.
    await trade(FACTORY, id, HOLDER, "buy", parseEther("260"));
    await p.reload();
    await expect(p.getByText("100.0%")).toBeVisible();
    const liq = await rpc.readContract({ address: FACTORY, abi: fairLaunchFactoryAbi, functionName: "getLaunch", args: [id] });
    expect(liq.liquidity).toBe(l.liquidity); // the position (and its locker) never move on graduation
    await ctx.close();
  });
});
