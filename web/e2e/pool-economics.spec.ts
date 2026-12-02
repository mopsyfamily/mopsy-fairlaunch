import { expect, test, type Locator, type Page } from "@playwright/test";
import { getAddress, parseEther, type Address } from "viem";
import { fairLaunchFactoryAbi, vestingVaultAbi } from "../src/lib/abi";
import { quoterAbi } from "../src/lib/external";
import { V4 } from "../src/lib/chain";
import { buyCost, initialBuyEstimate, priceAtTick, withBuyFees } from "../src/lib/economics";
import { erc20Abi } from "../src/lib/external";
import { fmtTokens } from "../src/components/LaunchEconomics";
import { fmtNum } from "../src/lib/mopsy";
import { TRADER, rpc } from "./chain";
import { injectWallet } from "./wallet";

/**
 * Launch economics in Create: the pool step's preview and the split step's distribution update with every input
 * (presets, custom supply, the creator launch buy), and match what the factory and the v4 pool really do once launched.
 * Named to run after launch-trade.spec.ts, which expects its own launches to be ids 0 and 1 on the fresh fork.
 */
const FACTORY = getAddress(process.env.E2E_FACTORY ?? "0x0000000000000000000000000000000000000000");
const WHYPE: Address = "0xbA876237B0F021A6c6D852d6c26E107997cC5E81";
const E18 = 10n ** 18n;
const PM: Address = "0xE2e105d3F7209A9DA11f83cCf3E7398a753823F1";
const DEAD: Address = "0x000000000000000000000000000000000000dEaD";

const econ = (p: Page) => p.locator('section[aria-labelledby="economics-title"]');
const item = (s: Locator, label: string) => s.locator("div").filter({ has: s.page().getByText(label, { exact: true }) }).last();
const value = (s: Locator, label: string) => item(s, label).locator("dd").first();
const continueBtn = (p: Page) => p.getByRole("button", { name: "Continue" });

async function start(p: Page, symbol: string) {
  await p.goto("/create");
  await expect(p.getByRole("heading", { name: "The token", level: 2 })).toBeVisible();
  await p.getByLabel("Name").fill(`Econ ${symbol}`);
  await p.getByLabel("Symbol").fill(symbol);
}
async function tickOf(p: Page) {
  const note = await item(econ(p), "Opening price").innerText();
  return Number(/start tick (-?\d+)/.exec(note)![1]);
}

/** On chain: what the pool really returns for the preview's "1% of supply" cost, after the 1% buy fee and the 1% LP fee. */
async function checkCurve(token: Address, supplyTokens: number, poolTokens: number, price: number) {
  const hook = await rpc.readContract({ address: FACTORY, abi: fairLaunchFactoryAbi, functionName: "hook" });
  const tokenIs0 = token.toLowerCase() < WHYPE.toLowerCase();
  const key = { currency0: tokenIs0 ? token : WHYPE, currency1: tokenIs0 ? WHYPE : token, fee: 10_000, tickSpacing: 200, hooks: hook };
  const want = 0.01 * supplyTokens;
  const gross = withBuyFees(buyCost(poolTokens, price, want)!, 100); // the lowest tier, the wizard's default
  const { result } = await rpc.simulateContract({
    address: V4.quoter,
    abi: quoterAbi,
    functionName: "quoteExactInputSingle",
    args: [{ poolKey: key, zeroForOne: !tokenIs0, exactAmount: parseEther(gross.toFixed(18)), hookData: "0x" }],
  });
  const got = Number(result[0]) / 1e18;
  expect(Math.abs(got / want - 1)).toBeLessThan(0.002); // within 0.2%: tick rounding of the spot price only
}

test.describe.serial("launch economics", () => {
  test("pool step: live preview follows presets, custom supply and FDV; 0 HYPE in, 0 deposit, 0 market cap", async ({ page: p }) => {
    await start(p, "ECON");
    await continueBtn(p).click();
    // Before an FDV: the facts that don't depend on it are already there.
    await expect(value(econ(p), "HYPE in the pool at launch")).toHaveText("0 HYPE");
    await expect(value(econ(p), "You deposit")).toHaveText("0 HYPE");
    await expect(value(econ(p), "Market cap at launch")).toHaveText("0 HYPE");
    await expect(value(econ(p), "Tokens in the pool")).toHaveText("1,000,000,000");
    await expect(value(econ(p), "Opening FDV")).toHaveText("—");

    for (const [preset, supply] of [
      ["1B", 1e9],
      ["10B", 1e10],
      ["100B", 1e11],
    ] as const) {
      await p.getByRole("button", { name: "Back" }).click();
      await p.getByRole("radiogroup", { name: "Total supply" }).getByRole("radio", { name: preset, exact: true }).click();
      await continueBtn(p).click();
      await p.getByLabel(/Opening fully diluted value/).fill("10");
      const tick = await tickOf(p);
      const price = priceAtTick(tick);
      await expect(value(econ(p), "Opening price")).toHaveText(`${fmtNum(price, 6)} HYPE`);
      await expect(value(econ(p), "Opening FDV")).toHaveText(`${fmtNum(price * supply, 4)} HYPE`);
      await expect(value(econ(p), "Tokens in the pool")).toHaveText(fmtTokens(BigInt(supply) * E18));
      const c1 = buyCost(supply, price, 0.01 * supply)!;
      const c10 = buyCost(supply, price, 0.1 * supply)!;
      await expect(value(econ(p), "Buying from the pool, before fees")).toHaveText(`1% ≈ ${fmtNum(c1, 4)} HYPE · 10% ≈ ${fmtNum(c10, 4)} HYPE`);
      // The FDV is not money in the pool: buying 10% costs ~11.1% of FDV, buying all of it is impossible.
      expect(c10 / (price * supply)).toBeCloseTo(0.1 / 0.9, 6);
    }

    // Custom supply, and an FDV the pool can't open at.
    await p.getByRole("button", { name: "Back" }).click();
    await p.getByRole("radiogroup", { name: "Total supply" }).getByRole("radio", { name: "Custom", exact: true }).click();
    await p.getByRole("textbox", { name: "Custom supply" }).fill("123456789012345");
    await continueBtn(p).click();
    await expect(value(econ(p), "Tokens in the pool")).toHaveText("123,456,789,012,345");
    await p.getByLabel(/Opening fully diluted value/).fill("1e400".replace(/\D/g, "") + "0".repeat(400));
    await expect(value(econ(p), "Opening price")).toHaveText("—");
    await expect(value(econ(p), "You deposit")).toHaveText("0 HYPE");
  });

  test("no launch buy: the whole supply in the locked pool; launch matches on chain", async ({ browser }) => {
    const ctx = await browser.newContext();
    await injectWallet(ctx, TRADER);
    const p = await ctx.newPage();
    await start(p, "EPF");
    await p.getByRole("button", { name: "Connect wallet" }).first().click();
    await p.getByRole("radiogroup", { name: "Total supply" }).getByRole("radio", { name: "10B", exact: true }).click();
    await continueBtn(p).click();
    await p.getByLabel(/Opening fully diluted value/).fill("10");
    const price = priceAtTick(await tickOf(p));
    await continueBtn(p).click();
    await expect(p.getByRole("radiogroup", { name: "Buy fee" }).getByRole("radio", { name: "1%" })).toHaveAttribute("aria-checked", "true");
    await continueBtn(p).click();
    // No launch buy: the whole supply stays in the pool.
    await expect(p.getByText("No launch buy: every token stays in the pool")).toBeVisible();
    await continueBtn(p).click();
    await p.getByRole("button", { name: "Launch on Elysium" }).click();
    await p.waitForURL(/\/token\/0x[0-9a-fA-F]{40}$/);
    const token = getAddress(p.url().split("/token/")[1]);

    const n = await rpc.readContract({ address: FACTORY, abi: fairLaunchFactoryAbi, functionName: "launchCount" });
    const l = await rpc.readContract({ address: FACTORY, abi: fairLaunchFactoryAbi, functionName: "getLaunch", args: [n - 1n] });
    expect(l.token).toBe(token);
    expect(l.pureFair).toBe(true);
    expect(l.liquidityTokens + l.burnedDust).toBe(10_000_000_000n * E18);
    expect(l.burnedDust).toBeLessThan(10n ** 6n); // LP rounding: 20,736 wei on 10B here, i.e. ~2e-14 tokens
    await checkCurve(token, 1e10, 1e10, price);
    await ctx.close();
  });

  test("creator buy with an awkward supply: estimate ~ simulated exact = on chain; lock; every token accounted for", async ({ browser }) => {
    const ctx = await browser.newContext();
    await injectWallet(ctx, TRADER);
    const p = await ctx.newPage();
    await start(p, "EFX");
    await p.getByRole("button", { name: "Connect wallet" }).first().click();
    await p.getByRole("radiogroup", { name: "Total supply" }).getByRole("radio", { name: "Custom", exact: true }).click();
    await p.getByRole("textbox", { name: "Custom supply" }).fill("987654321987653");
    await continueBtn(p).click();
    await p.getByLabel(/Opening fully diluted value/).fill("10");
    const price = priceAtTick(await tickOf(p));
    await continueBtn(p).click();
    await continueBtn(p).click();
    await p.getByLabel("HYPE to spend at launch").fill("0.3");
    await p.locator("#lock-pct").fill("25");
    await p.getByRole("radiogroup", { name: "Lock for" }).getByRole("radio", { name: "1 year" }).click();
    const buy = p.locator('section[aria-labelledby="buy-title"]');
    await expect(buy).toContainText("simulated on chain just now");
    const S = 987_654_321_987_653;
    const est = initialBuyEstimate(0.3, 100, S, S, price)!;
    const shownText = (await value(buy, "You receive").innerText()).trim();
    await expect(buy).toContainText("0.3 HYPE");
    await expect(value(buy, "Fees on this buy")).toHaveText(`${fmtNum(est.hookFee + est.lpFee, 4)} HYPE`);
    await continueBtn(p).click();
    await p.getByRole("button", { name: "Launch on Elysium" }).click();
    await p.waitForURL(/\/token\/0x[0-9a-fA-F]{40}$/);
    const token = getAddress(p.url().split("/token/")[1]);

    const n = await rpc.readContract({ address: FACTORY, abi: fairLaunchFactoryAbi, functionName: "launchCount" });
    const l = await rpc.readContract({ address: FACTORY, abi: fairLaunchFactoryAbi, functionName: "getLaunch", args: [n - 1n] });
    expect(l.token).toBe(token);
    const bought = Number(l.initialBuyTokens) / 1e18;
    expect(shownText).toBe(`${fmtNum(bought, 4)} tokens`); // what was shown (simulated) is what was bought
    expect(Math.abs(bought / est.tokens - 1)).toBeLessThan(0.002); // and the curve estimate agrees, within tick rounding
    expect(l.lockedTokens).toBe((l.initialBuyTokens * 2_500n) / 10_000n);
    expect(Number(l.lockUntil - l.launchedAt)).toBe(365 * 86_400);
    const vault = await rpc.readContract({ address: FACTORY, abi: fairLaunchFactoryAbi, functionName: "vault" });
    const s = await rpc.readContract({ address: vault, abi: vestingVaultAbi, functionName: "getSchedule", args: [l.lockScheduleId] });
    expect(s.total).toBe(l.lockedTokens);
    expect(s.cliff).toBe(s.end); // a plain lock
    // Every token: pool + creator + vault + burned dust = supply.
    const bal = (a: Address) => rpc.readContract({ address: token, abi: erc20Abi, functionName: "balanceOf", args: [a] });
    const total = BigInt(S) * E18;
    expect((await bal(PM)) + (await bal(TRADER)) + (await bal(vault)) + (await bal(DEAD))).toBe(total);
    expect((await bal(TRADER)) + (await bal(vault))).toBe(l.initialBuyTokens);
    await ctx.close();
  });

  test("invalid launch-buy input never passes or shows NaN", async ({ page: p }) => {
    await start(p, "EBAD");
    await continueBtn(p).click();
    await p.getByLabel(/Opening fully diluted value/).fill("10");
    await continueBtn(p).click();
    await p.getByLabel("Creator wallet address").fill(TRADER);
    await continueBtn(p).click();
    const step = p.locator('section[aria-labelledby="step-title"]');
    // Over the 10% cap (10 HYPE FDV on 1B: 10% costs ~1.13 HYPE).
    await p.getByLabel("HYPE to spend at launch").fill("5");
    await continueBtn(p).click();
    await expect(p.getByText(/A launch buy can take at most 10% of supply: up to about 1\.1\d+ HYPE here\./)).toBeVisible();
    await expect(p.getByRole("heading", { name: "Your launch buy", level: 2 })).toBeVisible();
    // Lock days out of range.
    await p.getByLabel("HYPE to spend at launch").fill("0.5");
    await p.locator("#lock-pct").fill("40");
    await p.getByLabel("Or days").fill("0");
    await continueBtn(p).click();
    await expect(p.getByText("Lock for 1 to 1460 days.")).toBeVisible();
    await p.getByLabel("Or days").fill("5000");
    await expect(p.getByText("Lock for 1 to 1460 days.")).toBeVisible();
    await p.getByLabel("Or days").fill("30");
    await expect(p.getByText("Lock for 1 to 1460 days.")).toHaveCount(0);
    // Letters can't be typed; nothing on the step reads NaN.
    await p.getByLabel("HYPE to spend at launch").fill("abc");
    expect(await p.getByLabel("HYPE to spend at launch").inputValue()).toBe("");
    expect(await step.innerText()).not.toContain("NaN");
    // Zero buy: allowed, and the lock controls disappear.
    await expect(p.getByText("No launch buy: every token stays in the pool")).toBeVisible();
    await continueBtn(p).click();
    await expect(p.getByRole("heading", { name: "On the record", level: 2 })).toBeVisible();
  });

  test("phone width: both panels fit without horizontal scrolling", async ({ browser }) => {
    const ctx = await browser.newContext({ viewport: { width: 375, height: 812 }, hasTouch: true });
    const p = await ctx.newPage();
    await start(p, "EPH");
    await p.getByRole("radiogroup", { name: "Total supply" }).getByRole("radio", { name: "Custom", exact: true }).click();
    await p.getByRole("textbox", { name: "Custom supply" }).fill("1000000000000000");
    await continueBtn(p).click();
    await p.getByLabel(/Opening fully diluted value/).fill("1000000");
    await expect(value(econ(p), "Tokens in the pool")).toHaveText("1,000,000,000,000,000");
    expect(await p.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
    // Extreme values: a ~1e-35 HYPE price and a 1e18-HYPE FDV still wrap inside the panel.
    for (const fdv of ["0.00000000000000000001", "1000000000000000000"]) {
      await p.getByLabel(/Opening fully diluted value/).fill(fdv);
      await expect(value(econ(p), "Opening price")).not.toHaveText("—");
      expect(await p.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
      const box = (await econ(p).boundingBox())!;
      for (const dd of await econ(p).locator("dd").all()) {
        const b = (await dd.boundingBox())!;
        expect(b.x + b.width).toBeLessThanOrEqual(box.x + box.width + 0.5);
      }
    }
    await p.getByLabel(/Opening fully diluted value/).fill("1000000");
    await continueBtn(p).click();
    await p.getByLabel("Creator wallet address").fill(TRADER);
    await continueBtn(p).click();
    await p.getByLabel("HYPE to spend at launch").fill("0.0000001");
    await p.locator("#lock-pct").fill("50");
    await expect(p.locator('section[aria-labelledby="buy-title"]')).toContainText("You receive, estimated");
    expect(await p.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
  });
});
