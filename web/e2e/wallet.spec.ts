import { expect, test, type ConsoleMessage, type Page } from "@playwright/test";
import { HOLDER, TRADER } from "./chain";
import { FORK_RPC, addedChains, injectWallet, rejectNextConnect, walletSetAccount, walletSetChain } from "./wallet";

/**
 * Wallet connection lifecycle with browser wallets (the only path):
 * no wallet, refused connection, choosing between EIP-6963 wallets, session restore, disconnect that sticks,
 * account and network switches made in the wallet, RPC outage recovery, and the security headers.
 */
const head = (a: string) => new RegExp(a.slice(0, 6), "i"); // the header shows 0x1234…abcd
const connected = (p: Page) => p.getByRole("button", { name: /Connected to Elysium/ }).first();
const cspErrors: string[] = [];
const watch = (p: Page) => p.on("console", (m: ConsoleMessage) => /Content.Security.Policy/i.test(m.text()) && cspErrors.push(m.text()));

test("no wallet installed: official install links and a reload, until closed", async ({ browser }) => {
  const ctx = await browser.newContext();
  await injectWallet(ctx, TRADER, 99901, { none: true });
  const p = await ctx.newPage();
  watch(p);
  await p.goto("/explore");
  await p.getByRole("button", { name: "Connect wallet" }).first().click();
  const help = p.getByRole("dialog", { name: "No browser wallet found" });
  await expect(help).toBeVisible();
  await expect(help.getByRole("link", { name: /MetaMask/ })).toHaveAttribute("href", "https://metamask.io/download/");
  await expect(help.getByRole("link", { name: /Rabby/ })).toHaveAttribute("href", "https://rabby.io/");
  await expect(help.getByRole("button", { name: /reload/ })).toBeVisible();
  await p.waitForTimeout(9000); // unlike a short note, the panel does not close by itself
  await expect(help).toBeVisible();
  await p.keyboard.press("Escape");
  await expect(help).toHaveCount(0);
  await ctx.close();
});

test("phone without a wallet: open MOPSY in MetaMask's browser, or copy the link for Rabby", async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 375, height: 812 }, isMobile: true, hasTouch: true });
  await injectWallet(ctx, TRADER, 99901, { none: true });
  const p = await ctx.newPage();
  await p.goto("/portfolio");
  await p.getByRole("button", { name: "Connect wallet" }).last().click();
  const help = p.getByRole("dialog", { name: "Open in a wallet app" });
  await expect(help).toBeVisible();
  const host = new URL(p.url()).host;
  await expect(help.getByRole("link", { name: "Open in MetaMask" })).toHaveAttribute("href", `https://link.metamask.io/dapp/${host}/portfolio`);
  await expect(help.getByRole("button", { name: "Copy this page's link" })).toBeVisible();
  await expect(help.getByRole("link", { name: /Rabby/ })).toHaveAttribute("href", "https://rabby.io/");
  const box = (await help.boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(375);
  await ctx.close();
});

test("Elysium network details on demand, and shown when the wallet can't add the network itself", async ({ browser }) => {
  const ctx = await browser.newContext();
  await injectWallet(ctx, TRADER, 1, { unknownChain: true });
  const p = await ctx.newPage();
  watch(p);
  await p.goto("/explore");
  await p.getByRole("button", { name: "Connect wallet" }).first().click();
  await p.getByRole("button", { name: "Elysium network details" }).first().click();
  const details = p.getByRole("dialog", { name: "Elysium network" });
  await expect(details).toContainText("99901");
  await expect(details).toContainText(FORK_RPC); // a fork build gives the fork's RPC, never mainnet's
  await expect(details.getByRole("button", { name: "Copy Chain ID" })).toBeVisible();
  await details.getByRole("button", { name: "Close" }).click();
  await expect(details).toHaveCount(0);

  await p.evaluate(() => ((window as unknown as { __wallet: { failAdd: boolean } }).__wallet.failAdd = true));
  await p.getByRole("button", { name: "Switch to Elysium" }).first().click();
  await expect(details).toBeVisible();
  await ctx.close();
});

test("refused connection, then connect; session restores on reload; disconnect sticks", async ({ browser }) => {
  const ctx = await browser.newContext();
  await injectWallet(ctx, TRADER);
  const p = await ctx.newPage();
  watch(p);
  await p.goto("/explore");
  await p.evaluate(() => 0); // wallet hooks are installed
  await rejectNextConnect(p);
  await p.getByRole("button", { name: "Connect wallet" }).first().click();
  await expect(p.getByRole("alert").filter({ hasText: "Cancelled in your wallet" })).toBeVisible();
  await p.getByRole("button", { name: "Connect wallet" }).first().click();
  await expect(connected(p)).toBeVisible();
  await expect(connected(p)).toContainText(head(TRADER));

  await p.reload();
  await expect(connected(p)).toBeVisible(); // restored without a click

  await connected(p).click();
  await p.getByRole("menuitem", { name: "Disconnect" }).click();
  await expect(p.getByRole("button", { name: "Connect wallet" }).first()).toBeVisible();
  await p.reload();
  await expect(p.getByRole("button", { name: "Connect wallet" }).first()).toBeVisible();
  await p.waitForTimeout(1500);
  await expect(connected(p)).toHaveCount(0); // stays disconnected after reload
  await ctx.close();
});

test("several installed wallets: the user chooses; Escape closes the list", async ({ browser }) => {
  const ctx = await browser.newContext();
  await injectWallet(ctx, TRADER, 99901, { announce: ["Alpha Wallet", "Beta Wallet"] });
  const p = await ctx.newPage();
  watch(p);
  await p.goto("/explore");
  const btn = p.getByRole("button", { name: "Connect wallet" }).first();
  await btn.click();
  const menu = p.getByRole("menu", { name: "Choose a wallet" });
  await expect(menu.getByRole("menuitem")).toHaveText(["Alpha Wallet", "Beta Wallet"]);
  await p.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  await btn.click();
  await menu.getByRole("menuitem", { name: "Beta Wallet" }).click();
  await expect(connected(p)).toBeVisible();
  await ctx.close();
});

test("account and network switched in the wallet are followed", async ({ browser }) => {
  const ctx = await browser.newContext();
  await injectWallet(ctx, TRADER);
  const p = await ctx.newPage();
  watch(p);
  await p.goto("/portfolio");
  await p.getByRole("button", { name: "Connect wallet" }).first().click();
  await expect(connected(p)).toContainText(head(TRADER));

  await walletSetAccount(p, HOLDER);
  await expect(connected(p)).toContainText(head(HOLDER));

  await walletSetChain(p, 1);
  const sw = p.getByRole("button", { name: "Switch to Elysium" }).first();
  await expect(sw).toBeVisible();
  await sw.click();
  await expect(connected(p)).toContainText(head(HOLDER));
  await ctx.close();
});

test("a wallet that doesn't know Elysium is offered this build's RPC: the fork on a fork build, never mainnet", async ({ browser }) => {
  // Found with real MetaMask: the fork build suggested the mainnet RPC, so the wallet would have signed on mainnet.
  const ctx = await browser.newContext();
  await injectWallet(ctx, TRADER, 1, { unknownChain: true });
  const p = await ctx.newPage();
  watch(p);
  await p.goto("/explore");
  await p.getByRole("button", { name: "Connect wallet" }).first().click();
  await p.getByRole("button", { name: "Switch to Elysium" }).first().click();
  await expect(connected(p)).toContainText(head(TRADER));
  const added = await addedChains(p);
  expect(added).toHaveLength(1);
  expect(added[0].chainId).toBe("0x1863d");
  expect(added[0].rpcUrls).toEqual([FORK_RPC]);
  await ctx.close();
});

test("RPC outage: the page says so, then recovers by itself", async ({ browser }) => {
  const ctx = await browser.newContext();
  const p = await ctx.newPage();
  watch(p);
  const rpc = (u: URL) => u.port === "8545";
  await p.route(rpc, (r) => r.abort());
  await p.goto("/explore");
  await expect(p.getByText("The ledger could not be read.")).toBeVisible({ timeout: 90_000 });
  await expect(p.getByText(/Retrying automatically/)).toBeVisible();
  await p.unroute(rpc);
  await expect(p.getByText("The ledger could not be read.")).toHaveCount(0, { timeout: 60_000 });
  await expect(p.getByText(/of \d+ launches|No launches yet/).first()).toBeVisible({ timeout: 60_000 });
  await ctx.close();
});

test("security headers are sent and nothing above broke the content security policy", async ({ request }) => {
  const res = await request.get("/");
  const h = res.headers();
  const csp = h["content-security-policy"] ?? "";
  expect(csp).toContain("default-src 'self'");
  expect(csp).toContain("frame-ancestors 'none'");
  expect(csp).toContain("object-src 'none'");
  expect(csp).toMatch(/connect-src [^;]*127\.0\.0\.1:8545/);
  expect(h["x-frame-options"]).toBe("DENY");
  expect(csp).toContain("frame-src 'none'");
  expect(h["cross-origin-opener-policy"]).toBe("same-origin");
  expect(h["strict-transport-security"]).toContain("max-age=");
  expect(cspErrors, cspErrors.join("\n")).toEqual([]);
});
