import { expect, test, type Page } from "@playwright/test";
import { createWalletClient, encodeFunctionData, getAddress, parseEther, parseEventLogs, parseUnits, zeroAddress, type Address } from "viem";
import { fairLaunchFactoryAbi } from "../src/lib/abi";
import { HOLDER, TRADER, forkTransport, rpc } from "./chain";
import { injectWallet } from "./wallet";

/**
 * Token links: validation in the Create wizard, draft persistence across reloads, publication in the launch
 * transaction's calldata, and safe display on Token Detail, including links a hostile creator hand-crafted.
 */
const FACTORY = getAddress(process.env.E2E_FACTORY ?? "0x0000000000000000000000000000000000000000");
const WHYPE: Address = "0xbA876237B0F021A6c6D852d6c26E107997cC5E81";
const MARKER = "4d4f50535901";

const toStep1 = async (p: Page) => {
  await p.goto("/create");
  await expect(p.getByRole("heading", { name: "The token", level: 2 })).toBeVisible();
};
const linksSection = (p: Page) => p.getByRole("region", { name: "Links & socials" });

test.describe.serial("token links", () => {
  test("invalid links block step 01 with clear errors; empty links are fine; the draft survives a reload", async ({ browser }) => {
    const ctx = await browser.newContext();
    const p = await ctx.newPage();
    await toStep1(p);
    await p.getByLabel("Name").fill("Linked Token");
    await p.getByLabel("Symbol").fill("LINKD");
    await expect(linksSection(p)).toContainText("Optional");

    // Unsafe or wrong values: progression is blocked and each field says why.
    await p.getByLabel("Website").fill("javascript:alert(1)");
    await p.getByLabel("X (Twitter)").fill("https://example.com/handle");
    await p.getByRole("textbox", { name: "Telegram" }).fill("http://t.me/linked");
    await p.getByRole("button", { name: "Add a link" }).click();
    await p.getByLabel("Label").fill("Discord");
    await p.getByRole("button", { name: "Continue" }).click();
    await expect(p.getByRole("heading", { name: "The token", level: 2 })).toBeVisible();
    await expect(linksSection(p)).toContainText("Only https:// links are allowed.");
    await expect(linksSection(p)).toContainText("Use your X profile link, like https://x.com/handle.");
    await expect(linksSection(p)).toContainText("Use a secure https:// link.");
    await expect(linksSection(p)).toContainText("Add the link.");
    await expect(p.getByLabel("Website")).toHaveAttribute("aria-invalid", "true");

    // Shorteners and embedded redirects are refused too.
    await p.getByLabel("Website").fill("https://bit.ly/abc");
    await expect(linksSection(p)).toContainText("not a link shortener");
    await p.getByLabel("Website").fill("https://example.com/out?to=https://evil.example");
    await expect(linksSection(p)).toContainText("no redirects");

    // Fix everything; bare domains are normalised to https.
    await p.getByLabel("Website").fill("linked.example");
    await p.getByLabel("X (Twitter)").fill("twitter.com/linkedtoken");
    await p.getByRole("textbox", { name: "Telegram" }).fill("t.me/linkedtoken");
    await p.getByRole("textbox", { name: /^Link( |$)/ }).fill("https://discord.gg/linked");

    // Reload: everything typed so far comes back (sessionStorage draft).
    await p.reload();
    await expect(p.getByLabel("Name")).toHaveValue("Linked Token");
    await expect(p.getByLabel("Website")).toHaveValue("linked.example");
    await expect(p.getByLabel("Label")).toHaveValue("Discord");
    await expect(p.getByRole("textbox", { name: /^Link( |$)/ })).toHaveValue("https://discord.gg/linked");

    await p.getByRole("button", { name: "Continue" }).click();
    await expect(p.getByRole("heading", { name: "The launch", level: 2 })).toBeVisible();

    // Removing a link and clearing the rest is allowed: every field is optional.
    await p.getByRole("button", { name: "Back" }).click();
    await p.getByRole("button", { name: /Remove additional link 1/ }).click();
    for (const l of ["Website", "X (Twitter)", "Telegram"]) await p.getByRole("textbox", { name: l }).fill("");
    await p.getByRole("button", { name: "Continue" }).click();
    await expect(p.getByRole("heading", { name: "The launch", level: 2 })).toBeVisible();
    await ctx.close();
  });

  test("links are published in the launch transaction and shown safely on Token Detail", async ({ browser }) => {
    const ctx = await browser.newContext();
    await injectWallet(ctx, TRADER);
    const p = await ctx.newPage();
    await toStep1(p);
    await p.getByRole("button", { name: "Connect wallet" }).first().click();
    await p.getByLabel("Name").fill("Linked Fair");
    await p.getByLabel("Symbol").fill("LFAIR");
    await p.getByLabel("Website").fill("linkedfair.example");
    await p.getByLabel("X (Twitter)").fill("https://x.com/linkedfair");
    await p.getByRole("textbox", { name: "Telegram" }).fill("https://t.me/linkedfair");
    await p.getByRole("button", { name: "Add a link" }).click();
    await p.getByLabel("Label").fill("Docs");
    await p.getByRole("textbox", { name: /^Link( |$)/ }).fill("https://docs.linkedfair.example/start");
    await p.getByRole("button", { name: "Continue" }).click();
    await p.getByLabel(/Opening fully diluted value/).fill("10");
    await p.getByRole("button", { name: "Continue" }).click();
    await p.getByRole("button", { name: "Continue" }).click();
    await p.getByRole("button", { name: "Continue" }).click();
    await expect(p.getByText("Links, published in the launch transaction")).toBeVisible();
    await expect(p.getByText("https://linkedfair.example/")).toBeVisible();
    await p.getByRole("button", { name: "Launch on Elysium" }).click();
    await p.waitForURL(/\/token\/0x[0-9a-fA-F]{40}$/);
    const token = getAddress(p.url().split("/token/")[1]);

    // On chain: the launch transaction carries the links after the ABI-encoded arguments.
    const hash = (await p.evaluate(() => (window as unknown as { __wallet: { sent: string[] } }).__wallet.sent.at(-1))) as `0x${string}`;
    const tx = await rpc.getTransaction({ hash });
    expect(tx.input.toLowerCase().endsWith(MARKER)).toBe(true);
    const receipt = await rpc.getTransactionReceipt({ hash });
    const [ev] = parseEventLogs({ abi: fairLaunchFactoryAbi, eventName: "Launched", logs: receipt.logs });
    expect(ev.args.token).toBe(token);

    // Token Detail: four links, each with its icon, destination host, accessible name and safe target.
    const panel = p.getByRole("region", { name: "Links" });
    await expect(panel).toBeVisible({ timeout: 60_000 });
    const expectLink = async (name: RegExp, href: string) => {
      const a = panel.getByRole("link", { name });
      await expect(a).toHaveAttribute("href", href);
      await expect(a).toHaveAttribute("target", "_blank");
      await expect(a).toHaveAttribute("rel", /noopener/);
      await expect(a).toHaveAttribute("rel", /noreferrer/);
    };
    await expectLink(/^Website linkedfair\.example \(opens in a new tab\)$/, "https://linkedfair.example/");
    await expectLink(/^X x\.com/, "https://x.com/linkedfair");
    await expectLink(/^Telegram t\.me/, "https://t.me/linkedfair");
    await expectLink(/^Docs docs\.linkedfair\.example/, "https://docs.linkedfair.example/start");
    await expect(panel.getByRole("link", { name: "launch transaction" })).toHaveAttribute("href", new RegExp(`/tx/${hash}$`, "i"));

    // The draft was cleared after the launch confirmed.
    await toStep1(p);
    await expect(p.getByLabel("Name")).toHaveValue("");
    await ctx.close();
  });

  test("launch with links and a creator buy, through a wallet chosen from several installed (EIP-6963)", async ({ browser }) => {
    const ctx = await browser.newContext();
    await injectWallet(ctx, HOLDER, 99901, { announce: ["MetaMask", "Rabby Wallet"] });
    const p = await ctx.newPage();
    await toStep1(p);
    await p.getByRole("button", { name: "Connect wallet" }).first().click();
    await p.getByRole("menu", { name: "Choose a wallet" }).getByRole("menuitem", { name: "Rabby Wallet" }).click();
    await expect(p.getByRole("button", { name: /Connected to Elysium/ }).first()).toBeVisible();
    await p.getByLabel("Name").fill("Linked Flex");
    await p.getByLabel("Symbol").fill("LFLEX");
    await p.getByRole("textbox", { name: "Telegram" }).fill("t.me/linkedflex");
    await p.getByRole("button", { name: "Add a link" }).click();
    await p.getByLabel("Label").fill("GitHub");
    await p.getByRole("textbox", { name: /^Link( |$)/ }).fill("github.com/linkedflex");
    await p.getByRole("button", { name: "Continue" }).click();
    await p.getByLabel(/Opening fully diluted value/).fill("20");
    await p.getByRole("button", { name: "Continue" }).click();
    await p.getByRole("button", { name: "Continue" }).click();
    await p.getByLabel("HYPE to spend at launch").fill("0.2"); // links and the buy's value ride in one transaction
    await expect(p.locator('section[aria-labelledby="buy-title"]')).toContainText("simulated on chain just now");
    await p.getByRole("button", { name: "Continue" }).click();
    await expect(p.getByText("Links, published in the launch transaction")).toBeVisible();
    await p.getByRole("button", { name: "Launch on Elysium" }).click();
    await p.waitForURL(/\/token\/0x[0-9a-fA-F]{40}$/);
    const token = getAddress(p.url().split("/token/")[1]);

    const hash = (await p.evaluate(() => (window as unknown as { __wallet: { sent: string[] } }).__wallet.sent.at(-1))) as `0x${string}`;
    const tx = await rpc.getTransaction({ hash });
    expect(getAddress(tx.from)).toBe(HOLDER);
    expect(tx.input.toLowerCase().endsWith(MARKER)).toBe(true);
    const receipt = await rpc.getTransactionReceipt({ hash });
    const [ev] = parseEventLogs({ abi: fairLaunchFactoryAbi, eventName: "Launched", logs: receipt.logs });
    expect(ev.args.token).toBe(token);
    expect(ev.args.pureFair).toBe(true);
    expect(tx.value).toBe(parseEther("0.2"));
    const [buy] = parseEventLogs({ abi: fairLaunchFactoryAbi, eventName: "InitialBuy", logs: receipt.logs });
    expect(getAddress(buy.args.creator!)).toBe(HOLDER);
    expect(buy.args.tokensOut).toBeGreaterThan(0n);

    const panel = p.getByRole("region", { name: "Links" });
    await expect(panel).toBeVisible({ timeout: 60_000 });
    await expect(panel.getByRole("link", { name: /^Telegram t\.me/ })).toHaveAttribute("href", "https://t.me/linkedflex");
    await expect(panel.getByRole("link", { name: /^GitHub github\.com/ })).toHaveAttribute("href", "https://github.com/linkedflex");
    await expect(p.getByRole("heading", { name: "The creator's launch buy." })).toBeVisible();
    await ctx.close();
  });

  test("links a creator hand-crafts into calldata are re-validated: only safe ones render", async ({ browser }) => {
    // A hostile creator bypasses the app and sends its own launch with a forged suffix.
    const json = JSON.stringify({
      v: 1,
      w: "javascript:alert(document.cookie)",
      x: "https://x.com/real",
      t: "http://t.me/insecure",
      l: [
        ["<img src=x onerror=alert(1)>", "https://evil.example"],
        ["Data", "data:text/html,<script>alert(1)</script>"],
        ["Docs", "https://docs.real.example"],
      ],
    });
    const bytes = new TextEncoder().encode(json);
    const suffix = Buffer.from(bytes).toString("hex") + bytes.length.toString(16).padStart(4, "0") + MARKER;
    const data = encodeFunctionData({
      abi: fairLaunchFactoryAbi,
      functionName: "launch",
      args: [
        {
          name: "Crafted",
          symbol: "CRFT",
          totalSupply: parseUnits("1000000000", 18),
          quote: WHYPE,
          startTick: -184_200,
          buyFeeBps: 100,
          sellFeeBps: 100,
          rewardBps: 0,
          feeRecipient: HOLDER,
          shareRecipient: zeroAddress,
          shareBps: 0,
          shareKind: 0,
          shareSocialId: 0n,
          lockBps: 0,
          lockDuration: 0,
          minTokensOut: 0n,
        },
      ],
    });
    const wallet = createWalletClient({ account: HOLDER, chain: { ...rpc.chain! }, transport: forkTransport() });
    const hash = await wallet.sendTransaction({ to: FACTORY, data: `${data}${suffix}` as `0x${string}`, chain: null });
    const receipt = await rpc.waitForTransactionReceipt({ hash });
    expect(receipt.status).toBe("success");
    const [ev] = parseEventLogs({ abi: fairLaunchFactoryAbi, eventName: "Launched", logs: receipt.logs });

    const ctx = await browser.newContext();
    const p = await ctx.newPage();
    await p.goto(`/token/${ev.args.token}`);
    const panel = p.getByRole("region", { name: "Links" });
    await expect(panel).toBeVisible({ timeout: 60_000 });
    await expect(panel.getByRole("link")).toHaveCount(3); // X, Docs, and the launch transaction
    await expect(panel.getByRole("link", { name: /^X x\.com/ })).toHaveAttribute("href", "https://x.com/real");
    await expect(panel.getByRole("link", { name: /^Docs docs\.real\.example/ })).toHaveAttribute("href", "https://docs.real.example/");
    const hrefs = await p.locator("a[href]").evaluateAll((as) => as.map((a) => a.getAttribute("href") ?? ""));
    expect(hrefs.filter((h) => /^(javascript|data|http):/i.test(h))).toEqual([]);
    expect(await p.locator("img[src='x']").count()).toBe(0);
    await ctx.close();
  });

  test("phone width: the links section and the links panel fit without overflow", async ({ browser }) => {
    const ctx = await browser.newContext({ viewport: { width: 375, height: 812 }, hasTouch: true });
    const p = await ctx.newPage();
    await toStep1(p);
    for (let i = 0; i < 5; i++) await p.getByRole("button", { name: "Add a link" }).click();
    await expect(p.getByText("That's the maximum of 5 additional links.")).toBeVisible();
    expect(await p.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
    const count = await rpc.readContract({ address: FACTORY, abi: fairLaunchFactoryAbi, functionName: "launchCount" });
    const l = await rpc.readContract({ address: FACTORY, abi: fairLaunchFactoryAbi, functionName: "getLaunch", args: [count - 1n] });
    await p.goto(`/token/${l.token}`);
    await expect(p.getByRole("region", { name: "Links" })).toBeVisible({ timeout: 60_000 });
    expect(await p.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
    await ctx.close();
  });
});
