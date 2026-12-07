import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { createHash } from "node:crypto";
import { getAddress } from "viem";
import { fairLaunchFactoryAbi } from "../src/lib/abi";
import { graduation } from "../src/lib/economics";
import { decodeLinks } from "../src/lib/links";
import { TRADER, rpc } from "./chain";
import { injectWallet } from "./wallet";

/**
 * Phase 4 wizard: description, IPFS image, USD valuation presets with the graduation milestone, and the revenue
 * share; then a launch that carries them on chain and a token page that shows them. Runs after the other launch
 * specs (alphabetical order), so earlier launch ids are untouched.
 * External services are stubbed: HYPE/USD (/api/hype-usd, which reads Hyperliquid and CoinGecko) and the Pinata
 * upload behind /api/upload.
 */
const FACTORY = getAddress(process.env.E2E_FACTORY ?? "0x0000000000000000000000000000000000000000");
const PARTNER = "0x15d34AAf54267DB7D7c367839AAf71A00a2C6A65"; // anvil #4
const CID = "bafkreigh2akiscaildcqabsyg3dfr6chu3fgpregiymsck7e7aqa4s52zy";
const PNG = Buffer.from("89504e470d0a1a0a0000000d4948445200000001000000010806000000", "hex");
const SHA = createHash("sha256").update(PNG).digest("hex");
const pinned = { cid: CID, mime: "image/png", sha256: SHA };

async function prices(ctx: BrowserContext, hyperliquid: number, coingecko: number) {
  // The app reads both sources through its own /api/hype-usd route (server-side); stub that answer.
  await ctx.route("**/api/hype-usd", (r) => r.fulfill({ json: { hyperliquid, coingecko, at: Date.now() } }));
}
const cont = (p: Page) => p.getByRole("button", { name: "Continue" });

test.describe.serial("wizard metadata, presets and revenue share", () => {
  test("USD presets need two agreeing prices; otherwise Custom in HYPE", async ({ browser }) => {
    const ctx = await browser.newContext();
    await prices(ctx, 50, 58); // 16% apart
    const p = await ctx.newPage();
    await p.goto("/create");
    await p.getByLabel("Name").fill("Price Check");
    await p.getByLabel("Symbol").fill("PRC");
    await cont(p).click();
    await expect(p.getByText(/HYPE prices disagree by 16\.0% between sources\. USD presets are off\./)).toBeVisible();
    await p.getByRole("radiogroup", { name: "Opening valuation" }).getByRole("radio", { name: "Starter" }).click();
    await cont(p).click();
    await expect(p.getByText("HYPE's USD price isn't confirmed right now. Pick Custom and enter the opening value in HYPE.")).toBeVisible();
    await expect(p.getByRole("heading", { name: "The launch", level: 2 })).toBeVisible();
    await ctx.close();
  });

  test("Starter at HYPE $50: 60 HYPE opening FDV, milestone at 1,000 HYPE, and the pool holds far less", async ({ browser }) => {
    const ctx = await browser.newContext();
    await prices(ctx, 50, 50.2);
    const p = await ctx.newPage();
    await p.goto("/create");
    await p.getByLabel("Name").fill("Preset Check");
    await p.getByLabel("Symbol").fill("PST");
    await cont(p).click();
    await expect(p.getByText("HYPE $50.00: Hyperliquid and CoinGecko agree.")).toBeVisible();
    await p.getByRole("radiogroup", { name: "Opening valuation" }).getByRole("radio", { name: "Starter" }).click();
    await expect(p.getByLabel("Opening fully diluted value, in HYPE")).toHaveText("60");
    const panel = p.locator('section[aria-labelledby="graduation-title"]');
    await expect(panel).toContainText("$50,000 · 1,000 HYPE");
    const opening = await p.locator('section[aria-labelledby="economics-title"]').getByText(/start tick -?\d+/).innerText();
    const tick = Number(/start tick (-?\d+)/.exec(opening)![1]);
    const openFdv = 1.0001 ** tick * 1e9; // snapped to the pool's price steps
    const g = graduation(openFdv, 1000, 1e9, 1e9)!;
    expect(Math.abs(openFdv / 60 - 1)).toBeLessThan(0.011);
    await expect(panel).toContainText(`${g.priceMultiple.toLocaleString("en-US", { maximumFractionDigits: 3 })}x the opening price`);
    // FDV milestone vs real liquidity: about 185 HYPE in the pool against a 1,000 HYPE FDV.
    expect(g.quoteInPool).toBeGreaterThan(180);
    expect(g.quoteInPool).toBeLessThan(190);
    await expect(panel).toContainText("A milestone, nothing moves");
    await ctx.close();
  });

  test("image upload: off without a Pinata key, pinned when the server answers", async ({ browser }) => {
    const ctx = await browser.newContext();
    const p = await ctx.newPage();
    await p.goto("/create");
    const png = Buffer.from("89504e470d0a1a0a0000000d4948445200000001000000010806000000", "hex");
    await p.getByLabel(/Image or GIF/).setInputFiles({ name: "a.png", mimeType: "image/png", buffer: png });
    await expect(p.getByText("Image upload isn't set up on this site yet.")).toBeVisible(); // the real route, no key
    await p.route("**/api/upload", (r) => r.fulfill({ json: pinned }));
    await p.getByLabel(/Image or GIF/).setInputFiles({ name: "a.png", mimeType: "image/png", buffer: png });
    await expect(p.getByText(/On IPFS: bafkreigh2…4s52zy/)).toBeVisible();
    // A file that isn't what it claims never leaves the browser.
    await p.getByLabel(/Image or GIF/).setInputFiles({ name: "x.txt", mimeType: "text/plain", buffer: Buffer.from("hi") });
    await expect(p.getByText("Use a PNG, JPEG, GIF or WebP image.")).toBeVisible();
    await ctx.close();
  });

  test("launch with description, image, Standard preset, holder rewards 70% and a 30% recipient wallet; all of it on chain and shown", async ({ browser }) => {
    const ctx = await browser.newContext();
    await prices(ctx, 50, 50);
    await injectWallet(ctx, TRADER);
    const p = await ctx.newPage();
    await p.route("**/api/upload", (r) => r.fulfill({ json: pinned }));
    await p.goto("/create");
    await p.getByRole("button", { name: "Connect wallet" }).first().click();
    await p.getByLabel("Name").fill("Meta Launch");
    await p.getByLabel("Symbol").fill("META");
    await p.getByLabel("Description").fill("A test of the launch metadata.\nSecond line.");
    const png = Buffer.from("89504e470d0a1a0a0000000d4948445200000001000000010806000000", "hex");
    await p.getByLabel(/Image or GIF/).setInputFiles({ name: "a.png", mimeType: "image/png", buffer: png });
    await expect(p.getByText(/On IPFS:/)).toBeVisible();
    await cont(p).click();
    await p.getByRole("radiogroup", { name: "Opening valuation" }).getByRole("radio", { name: "Standard" }).click();
    await expect(p.getByLabel("Opening fully diluted value, in HYPE")).toHaveText("100");
    await cont(p).click();
    await p.getByRole("radiogroup", { name: "Buy fee" }).getByRole("radio", { name: "2%" }).click();
    // Holder rewards 70% + recipient wallet 30%: no creator-wallet part. Never three at once.
    await p.getByRole("checkbox", { name: "Holder rewards" }).check();
    await expect(p.getByRole("checkbox", { name: "Recipient", exact: true })).toBeDisabled();
    await p.getByRole("checkbox", { name: "Creator wallet" }).uncheck();
    await p.getByRole("checkbox", { name: "Recipient", exact: true }).check();
    await p.getByLabel("Holder rewards, % of your share").fill("70");
    await cont(p).click();
    await expect(p.getByText("Enter the recipient wallet.")).toBeVisible();
    await p.getByLabel("Recipient wallet address").fill(TRADER);
    await expect(p.getByText("Must differ from the creator wallet.")).toBeVisible();
    await p.getByLabel("Recipient wallet address").fill(PARTNER);
    const fees = p.locator('section[aria-labelledby="fees-title"]');
    // 2% buy: creator side 1.6%, 70% to holders = 1.12%, 30% to the recipient wallet = 0.48%, nothing else.
    await expect(fees.getByRole("row", { name: /To holder rewards/ })).toContainText("1.12%");
    await expect(fees.getByRole("row", { name: /To the recipient/ })).toContainText("0.48%");
    await expect(fees.getByRole("row", { name: /^To the creator wallet/ })).toHaveCount(0);
    await cont(p).click();
    await cont(p).click(); // Pure Fair
    await expect(p.getByText("Standard: $5K → $80K FDV").first()).toBeVisible();
    await p.getByRole("button", { name: "Launch on Elysium" }).click();
    await p.waitForURL(/\/token\/0x[0-9a-fA-F]{40}$/);

    const n = await rpc.readContract({ address: FACTORY, abi: fairLaunchFactoryAbi, functionName: "launchCount" });
    const l = await rpc.readContract({ address: FACTORY, abi: fairLaunchFactoryAbi, functionName: "getLaunch", args: [n - 1n] });
    expect(l.shareBps).toBe(3000);
    expect(getAddress(l.shareRecipient)).toBe(getAddress(PARTNER));
    expect(l.rewardBps).toBe(7000);
    // The metadata rides in the launch transaction itself.
    const [ev] = await rpc.getContractEvents({ address: FACTORY, abi: fairLaunchFactoryAbi, eventName: "Launched", args: { id: n - 1n }, fromBlock: (await rpc.getBlockNumber()) - 5_000n });
    const tx = await rpc.getTransaction({ hash: ev.transactionHash });
    const meta = decodeLinks(tx.input)!;
    expect(meta.description).toBe("A test of the launch metadata.\nSecond line.");
    expect(meta.image).toEqual(pinned);
    expect(meta.graduation).toEqual({ openUsd: 5000, targetUsd: 80000, hypeUsd: 50 });

    await expect(p.getByText("A test of the launch metadata.")).toBeVisible();
    // The page shows the image only after its bytes hash to what the launch recorded.
    await ctx.route(`https://gateway.pinata.cloud/ipfs/${CID}`, (r) => r.fulfill({ body: PNG, contentType: "image/png" }));
    await p.reload();
    await expect(p.getByRole("img", { name: "META image" })).toHaveAttribute("src", /^blob:/);
    await expect(p.getByRole("img", { name: "META image" })).toHaveAttribute("title", "Verified against the hash recorded at launch");
    // A gateway serving anything else is caught.
    await ctx.unroute(`https://gateway.pinata.cloud/ipfs/${CID}`);
    await ctx.route(`https://gateway.pinata.cloud/ipfs/${CID}`, (r) => r.fulfill({ body: Buffer.concat([PNG, Buffer.from([0])]), contentType: "image/png" }));
    const q = await ctx.newPage();
    await q.goto(p.url());
    await expect(q.getByText("Image failed verification")).toBeVisible();
    await expect(q.getByRole("img", { name: "META image" })).toHaveCount(0);
    await expect(p.getByText(/of the \$80,000 FDV milestone/)).toBeVisible();
    await expect(p.getByText("Holder rewards 70% · Recipient 30%")).toBeVisible();
    await ctx.close();
  });

  test("phone width: the new fields and panels fit", async ({ browser }) => {
    const ctx = await browser.newContext({ viewport: { width: 375, height: 812 }, hasTouch: true });
    await prices(ctx, 50, 50);
    const p = await ctx.newPage();
    await p.goto("/create");
    await p.getByLabel("Name").fill("Phone");
    await p.getByLabel("Symbol").fill("PHN");
    await p.getByLabel("Description").fill("x".repeat(280));
    expect(await p.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
    await cont(p).click();
    await p.getByRole("radiogroup", { name: "Opening valuation" }).getByRole("radio", { name: "Premium" }).click();
    await expect(p.locator('section[aria-labelledby="graduation-title"]')).toBeVisible();
    expect(await p.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
    for (const r of await p.getByRole("radiogroup", { name: "Opening valuation" }).getByRole("radio").all()) {
      expect((await r.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    }
    await cont(p).click();
    await p.getByRole("checkbox", { name: "Recipient", exact: true }).check();
    await p.getByLabel("Creator wallet, % of your share").fill("90");
    for (const c of await p.getByRole("checkbox").all()) {
      expect((await c.locator("xpath=ancestor::label").boundingBox())!.height).toBeGreaterThanOrEqual(44);
    }
    expect(await p.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
    await ctx.close();
  });
});
