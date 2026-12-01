import { expect, test, type Page } from "@playwright/test";
import { erc20Abi, getAddress } from "viem";
import { TRADER, rpc } from "./chain";
import { injectWallet } from "./wallet";

/**
 * Total supply in step 01: 1B / 10B / 100B presets and a custom amount. Presets set the exact supply, the custom
 * value survives switching and reloads, validation follows the factory's limits, and the launch mints exactly the
 * supply shown, down to the last wei.
 */
const toStep1 = async (p: Page) => {
  await p.goto("/create");
  await expect(p.getByRole("heading", { name: "The token", level: 2 })).toBeVisible();
};
const group = (p: Page) => p.getByRole("radiogroup", { name: "Total supply" });
const option = (p: Page, name: string) => group(p).getByRole("radio", { name, exact: true });
const custom = (p: Page) => p.getByRole("textbox", { name: "Custom supply" });
const exact = (p: Page) => p.locator("#supply-exact");
const stepPanel = (p: Page) => p.locator('section[aria-labelledby="step-title"]');

test.describe.serial("total supply", () => {
  test("presets, custom entry with separators, preserved custom value, validation and draft restore", async ({ browser }) => {
    const ctx = await browser.newContext();
    const p = await ctx.newPage();
    await toStep1(p);

    // Default 1B; each preset sets its exact amount and hides the custom input.
    await expect(option(p, "1B")).toHaveAttribute("aria-checked", "true");
    await expect(exact(p)).toHaveText("1,000,000,000 tokens, 18 decimals. Minted once, never again.");
    await expect(custom(p)).toHaveCount(0);
    await option(p, "10B").click();
    await expect(exact(p)).toContainText("10,000,000,000 tokens");
    await option(p, "100B").click();
    await expect(exact(p)).toContainText("100,000,000,000 tokens");

    // Custom: focused, grouped while typing.
    await option(p, "Custom").click();
    await expect(custom(p)).toBeFocused();
    await expect(custom(p)).toHaveValue("");
    await p.keyboard.type("21000000");
    await expect(custom(p)).toHaveValue("21,000,000");
    await expect(exact(p)).toContainText("21,000,000 tokens");

    // Editing mid-number keeps the caret beside the digit just typed.
    await p.keyboard.press("ArrowLeft");
    await p.keyboard.press("ArrowLeft");
    await p.keyboard.press("ArrowLeft");
    await p.keyboard.type("5");
    await expect(custom(p)).toHaveValue("210,005,000");
    expect(await custom(p).evaluate((el: HTMLInputElement) => el.selectionStart)).toBe(7);
    await p.keyboard.press("Backspace");
    await expect(custom(p)).toHaveValue("21,000,000");

    // Pasted separators of other styles are accepted.
    await custom(p).fill("42 000_000");
    await expect(custom(p)).toHaveValue("42,000,000");

    // Switching to a preset and back keeps the custom value.
    await option(p, "10B").click();
    await expect(custom(p)).toHaveCount(0);
    await option(p, "Custom").click();
    await expect(custom(p)).toHaveValue("42,000,000");

    // Validation against the factory: whole tokens, 1 to 10^15.
    await p.getByLabel("Name").fill("Supply Check");
    await p.getByLabel("Symbol").fill("SUPC");
    const blocked = async (value: string, message: RegExp) => {
      await custom(p).fill(value);
      await p.getByRole("button", { name: "Continue" }).click();
      await expect(p.getByRole("heading", { name: "The token", level: 2 })).toBeVisible();
      await expect(p.getByText(message)).toBeVisible();
      await expect(custom(p)).toHaveAttribute("aria-invalid", "true");
    };
    await blocked("", /Enter a total supply/);
    await blocked("1.5", /Whole tokens only/);
    await blocked("0", /At least 1 token/);
    await blocked("1000000000000001", /At most 1,000,000,000,000,000 tokens/);
    await blocked("9007199254740993", /At most/);
    await custom(p).fill("1000000000000000");
    await expect(custom(p)).toHaveValue("1,000,000,000,000,000");
    await expect(custom(p)).toHaveAttribute("aria-invalid", "false");

    // Draft: mode and custom value survive reloads, including while a preset is selected.
    await custom(p).fill("21000000");
    await p.reload();
    await expect(option(p, "Custom")).toHaveAttribute("aria-checked", "true");
    await expect(custom(p)).toHaveValue("21,000,000");
    await option(p, "100B").click();
    await p.reload();
    await expect(option(p, "100B")).toHaveAttribute("aria-checked", "true");
    await expect(exact(p)).toContainText("100,000,000,000 tokens");
    await option(p, "Custom").click();
    await expect(custom(p)).toHaveValue("21,000,000");

    // Review shows the exact supply, not a rounded "21M".
    await p.getByRole("button", { name: "Continue" }).click();
    await p.getByLabel(/Opening fully diluted value/).fill("10");
    await p.getByRole("button", { name: "Continue" }).click();
    await p.getByLabel("Fee recipient").fill(TRADER); // no wallet in this context
    for (let i = 0; i < 2; i++) await p.getByRole("button", { name: "Continue" }).click();
    await expect(p.getByRole("heading", { name: "On the record", level: 2 })).toBeVisible();
    await expect(stepPanel(p).getByText("21,000,000", { exact: true })).toBeVisible();
    await ctx.close();
  });

  test("an older draft with a plain supply string restores as Custom", async ({ browser }) => {
    const ctx = await browser.newContext();
    const p = await ctx.newPage();
    await p.goto("/create");
    await p.evaluate(() => sessionStorage.setItem("mopsy:create-draft:v1", JSON.stringify({ name: "Old", symbol: "OLD", supply: "777777" })));
    await p.reload();
    await expect(option(p, "Custom")).toHaveAttribute("aria-checked", "true");
    await expect(custom(p)).toHaveValue("777,777");
    await ctx.close();
  });

  test("a custom supply beyond float precision launches with exactly that supply on chain", async ({ browser }) => {
    const ctx = await browser.newContext();
    await injectWallet(ctx, TRADER);
    const p = await ctx.newPage();
    await toStep1(p);
    await p.getByRole("button", { name: "Connect wallet" }).first().click();
    await p.getByLabel("Name").fill("Exact Supply");
    await p.getByLabel("Symbol").fill("EXACT");
    await option(p, "Custom").click();
    // 123,456,789,012,345 tokens = 123456789012345 × 10^18 wei, far past 2^53: any float step would change it.
    await custom(p).fill("123456789012345");
    await p.getByRole("button", { name: "Continue" }).click();
    await p.getByLabel(/Opening fully diluted value/).fill("10");
    for (let i = 0; i < 3; i++) await p.getByRole("button", { name: "Continue" }).click();
    await expect(stepPanel(p).getByText("123,456,789,012,345", { exact: true })).toBeVisible();
    await p.getByRole("button", { name: "Launch on Elysium" }).click();
    await p.waitForURL(/\/token\/0x[0-9a-fA-F]{40}$/);
    const token = getAddress(p.url().split("/token/")[1]);
    const supply = await rpc.readContract({ address: token, abi: erc20Abi, functionName: "totalSupply" });
    expect(supply).toBe(123_456_789_012_345n * 10n ** 18n);
    await ctx.close();
  });

  test("phone width: the supply options and custom input fit without overflow", async ({ browser }) => {
    const ctx = await browser.newContext({ viewport: { width: 375, height: 812 }, hasTouch: true });
    const p = await ctx.newPage();
    await toStep1(p);
    await option(p, "Custom").click();
    await custom(p).fill("1000000000000000");
    const box = await group(p).boundingBox();
    expect(box!.x + box!.width).toBeLessThanOrEqual(375);
    expect(await p.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
    await ctx.close();
  });
});
