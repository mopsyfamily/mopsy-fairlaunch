import { expect, test, type Locator, type Page } from "@playwright/test";
import { getAddress, parseEther, type Address } from "viem";
import { fairLaunchFactoryAbi, vestingVaultAbi } from "../src/lib/abi";
import { quoterAbi } from "../src/lib/external";
import { V4 } from "../src/lib/chain";
import { buyCost, priceAtTick, splitSupply, withBuyFees } from "../src/lib/economics";
import { fmtTokens } from "../src/components/LaunchEconomics";
import { fmtNum } from "../src/lib/mopsy";
import { TRADER, rpc } from "./chain";
import { injectWallet } from "./wallet";

/**
 * Launch economics in Create: the pool step's preview and the split step's distribution update with every input
 * (presets, custom supply, allocations), and match what the factory and the v4 pool really do once launched.
 * Named to run after launch-trade.spec.ts, which expects its own launches to be ids 0 and 1 on the fresh fork.
 */
const FACTORY = getAddress(process.env.E2E_FACTORY ?? "0x0000000000000000000000000000000000000000");
const WHYPE: Address = "0xbA876237B0F021A6c6D852d6c26E107997cC5E81";
const E18 = 10n ** 18n;

const econ = (p: Page) => p.locator('section[aria-labelledby="economics-title"]');
const dist = (p: Page) => p.locator('section[aria-labelledby="distribution-title"]');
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

  test("split step: exact amounts, vesting and the locked LP; Pure Fair launch matches on chain", async ({ browser }) => {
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
    // Pure Fair: one row, the whole supply, locked forever.
    await expect(dist(p)).toContainText("Liquidity pool");
    await expect(dist(p)).toContainText("Permanently locked LP");
    await expect(dist(p).locator("li").first()).toContainText("10,000,000,000");
    await expect(dist(p).locator("li").first()).toContainText("100%");
    await expect(dist(p)).not.toContainText("Allocation");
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

  test("Flexible with an awkward supply and two schedules: preview = factory, to the wei", async ({ browser }) => {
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
    await expect(p.getByRole("radiogroup", { name: "Buy fee" }).getByRole("radio", { name: "1%" })).toHaveAttribute("aria-checked", "true");
    await continueBtn(p).click();
    await p.getByRole("radio", { name: "Flexible" }).click();
    await p.getByRole("button", { name: "Add allocation" }).click();
    await p.getByRole("button", { name: "Add allocation" }).click();
    await p.getByLabel("% supply").nth(0).fill("12.5");
    await p.getByLabel("% supply").nth(1).fill("7.33");
    await p.getByLabel("Cliff, days").nth(1).fill("0");
    await p.getByLabel("Vest, days").nth(1).fill("365");

    const S = 987_654_321_987_653n * E18;
    const split = splitSupply(S, [1250, 733]);
    const rows = dist(p).locator("li");
    await expect(rows.nth(0)).toContainText(fmtTokens(split.pool));
    await expect(rows.nth(0)).toContainText("80.17%");
    await expect(rows.nth(1)).toContainText(fmtTokens(split.allocations[0]));
    await expect(rows.nth(1)).toContainText("12.5%");
    await expect(rows.nth(1)).toContainText("Locked 30 days, then vests linearly over 180 days (all released at day 210)");
    await expect(rows.nth(2)).toContainText(fmtTokens(split.allocations[1]));
    await expect(rows.nth(2)).toContainText("Vests linearly over 365 days");
    await expect(dist(p)).toContainText(fmtTokens(S));

    // Live: changing a share updates the amounts at once.
    await p.getByLabel("% supply").nth(1).fill("10");
    await expect(rows.nth(2)).toContainText(fmtTokens((S * 1000n) / 10_000n));
    const final = splitSupply(S, [1250, 1000]);
    await expect(rows.nth(0)).toContainText(fmtTokens(final.pool));

    await continueBtn(p).click();
    await p.getByRole("button", { name: "Launch on Elysium" }).click();
    await p.waitForURL(/\/token\/0x[0-9a-fA-F]{40}$/);
    const token = getAddress(p.url().split("/token/")[1]);

    const n = await rpc.readContract({ address: FACTORY, abi: fairLaunchFactoryAbi, functionName: "launchCount" });
    const l = await rpc.readContract({ address: FACTORY, abi: fairLaunchFactoryAbi, functionName: "getLaunch", args: [n - 1n] });
    expect(l.token).toBe(token);
    expect(l.pureFair).toBe(false);
    expect(l.liquidityBps).toBe(7_750);
    expect(l.liquidityTokens + l.burnedDust).toBe(final.pool + final.dust);
    const vault = await rpc.readContract({ address: FACTORY, abi: fairLaunchFactoryAbi, functionName: "vault" });
    const count = await rpc.readContract({ address: vault, abi: vestingVaultAbi, functionName: "scheduleCount" });
    const s0 = await rpc.readContract({ address: vault, abi: vestingVaultAbi, functionName: "getSchedule", args: [count - 2n] });
    const s1 = await rpc.readContract({ address: vault, abi: vestingVaultAbi, functionName: "getSchedule", args: [count - 1n] });
    expect([s0.total, s1.total]).toEqual(final.allocations);
    expect(Number(s0.cliff - s0.start)).toBe(30 * 86_400);
    expect(Number(s0.end - s0.cliff)).toBe(180 * 86_400);
    expect(Number(s1.cliff - s1.start)).toBe(0);
    expect(Number(s1.end - s1.cliff)).toBe(365 * 86_400);
    await checkCurve(token, 987654321987653, Number(final.pool / E18), price);
    await ctx.close();
  });

  test("invalid allocation input never shows NaN or amounts that disagree with their share", async ({ page: p }) => {
    await start(p, "EBAD");
    await continueBtn(p).click();
    await p.getByLabel(/Opening fully diluted value/).fill("10");
    await continueBtn(p).click();
    await p.getByLabel("Fee recipient").fill(TRADER);
    await continueBtn(p).click();
    await p.getByRole("radio", { name: "Flexible" }).click();
    await p.getByRole("button", { name: "Add allocation" }).click();
    await p.getByRole("button", { name: "Add allocation" }).click();
    for (const i of [0, 1]) await p.getByLabel("Beneficiary").nth(i).fill(TRADER); // no wallet here, so no default
    const share = p.getByLabel("% supply");
    const rows = dist(p).locator("li");

    // 30% and -20%: the negative share counts as 0 in the preview (and blocks Continue), so pool = 70% of 1B.
    await share.nth(0).fill("30");
    await share.nth(1).fill("-20");
    await expect(rows.nth(0)).toContainText("700,000,000 70%");
    await expect(rows.nth(1)).toContainText("300,000,000 30%");

    // A share that isn't a number: no NaN anywhere on the step.
    await share.nth(1).fill("abc");
    await expect(rows.nth(0)).toContainText("700,000,000 70%");
    const step = p.locator('section[aria-labelledby="step-title"]');
    expect(await step.innerText()).not.toContain("NaN");

    // Days that aren't numbers, or no lock at all (the factory rejects that).
    await share.nth(1).fill("10");
    await p.getByLabel("Cliff, days").nth(1).fill("abc");
    await expect(rows.nth(2)).toContainText("Schedule incomplete");
    await p.getByLabel("Cliff, days").nth(1).fill("0");
    await p.getByLabel("Vest, days").nth(1).fill("0");
    await expect(rows.nth(2)).toContainText("Needs a cliff or a vesting period");
    await continueBtn(p).click();
    await expect(p.getByText("Every allocation must be locked or vested")).toBeVisible();

    // A cliff that rounds to 0 s when sent is no lock either (the factory would revert BadAllocations).
    await p.getByLabel("Cliff, days").nth(1).fill("0.000001");
    await expect(p.getByText("Every allocation must be locked or vested")).toBeVisible();

    // A negative cliff used to pass (-30 + 180 days > 0) and then fail to encode as uint32 in the wallet step.
    await p.getByLabel("Cliff, days").nth(1).fill("-30");
    await p.getByLabel("Vest, days").nth(1).fill("180");
    await expect(rows.nth(2)).toContainText("Schedule incomplete");
    await expect(p.getByText("Cliff and vesting must be zero or more days.")).toBeVisible();
    await continueBtn(p).click();
    await expect(p.getByRole("heading", { name: "Supply split", level: 2 })).toBeVisible();
    expect(await step.innerText()).not.toContain("NaN");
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
    await p.getByLabel("Fee recipient").fill(TRADER);
    await continueBtn(p).click();
    await p.getByRole("radio", { name: "Flexible" }).click();
    await p.getByRole("button", { name: "Add allocation" }).click();
    await p.getByLabel("Beneficiary").fill(TRADER);
    await expect(dist(p)).toContainText("Allocation 1");
    expect(await p.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
  });
});
