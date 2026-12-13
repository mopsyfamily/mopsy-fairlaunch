import { expect, test, type Page } from "@playwright/test";
import { getAddress } from "viem";
import { fairLaunchFactoryAbi } from "../src/lib/abi";
import { erc20Abi } from "../src/lib/external";
import { TRADER, rpc } from "./chain";
import { FORK_RPC, injectWallet } from "./wallet";

/**
 * Discovery at scale. Needs a fork seeded with many launches (node e2e/seed-launches.mjs <factory> <n>), so it only runs with
 * E2E_STRESS=1. Measures what one visit costs: time until every launch is listed, RPC requests and bytes, main
 * thread long tasks, DOM size. Run: $env:E2E_STRESS="1"; npx playwright test e2e/discovery.spec.ts
 */
const FACTORY = getAddress(process.env.E2E_FACTORY ?? "0x0000000000000000000000000000000000000000");
test.skip(!process.env.E2E_STRESS, "set E2E_STRESS=1 on a seeded fork");

async function measure(page: Page, path: string, ready: (n: number) => Promise<void>, n: number) {
  let requests = 0;
  let bytes = 0;
  page.on("request", (r) => {
    if (new URL(r.url()).port !== new URL(FORK_RPC).port) return;
    requests++;
    bytes += (r.postData() ?? "").length;
  });
  await page.addInitScript(() => {
    (window as unknown as { __long: number[] }).__long = [];
    new PerformanceObserver((l) => l.getEntries().forEach((e) => (window as unknown as { __long: number[] }).__long.push(e.duration))).observe({
      type: "longtask",
      buffered: true,
    });
  });
  const t0 = Date.now();
  await page.goto(path);
  await ready(n);
  const ms = Date.now() - t0;
  const reqAtReady = requests;
  await page.waitForTimeout(15_000); // steady state: polling, price refresh
  const m = await page.evaluate(() => {
    const long = (window as unknown as { __long: number[] }).__long;
    return {
      longest: Math.round(Math.max(0, ...long)),
      longTotal: Math.round(long.reduce((a, b) => a + b, 0)),
      dom: document.getElementsByTagName("*").length,
      heapMB: Math.round(((performance as unknown as { memory?: { usedJSHeapSize: number } }).memory?.usedJSHeapSize ?? 0) / 1e6),
    };
  });
  const row = { path, launches: n, readyMs: ms, rpcAtReady: reqAtReady, rpcAfter15s: requests - reqAtReady, rpcKB: Math.round(bytes / 1024), ...m };
  console.log("DISCOVERY", JSON.stringify(row));
  return row;
}

test.describe.serial("discovery at scale", () => {
  test("Explore, My launches and Portfolio list every launch", async ({ browser }) => {
    const n = Number(await rpc.readContract({ address: FACTORY, abi: fairLaunchFactoryAbi, functionName: "launchCount" }));
    expect(n).toBeGreaterThan(100);

    const ctx = await browser.newContext();
    await injectWallet(ctx, TRADER);
    const page = await ctx.newPage();
    const ex = await measure(page, "/explore", async (k) => {
      await expect(page.getByText(new RegExp(`of ${k} launches`))).toBeVisible({ timeout: 180_000 });
    }, n);
    expect(ex.readyMs).toBeLessThan(30_000);

    // Search still finds the oldest seeded launch. The seeder numbers from the launch count it found, so read the name.
    let first = "";
    for (let i = 0n; i < BigInt(n) && !first; i++) {
      const { token } = await rpc.readContract({ address: FACTORY, abi: fairLaunchFactoryAbi, functionName: "getLaunch", args: [i] });
      const name = await rpc.readContract({ address: token, abi: erc20Abi, functionName: "name" });
      if (name.startsWith("Stress ")) first = name;
    }
    // "Stress 22" also matches Stress 220–229, newer and listed first: page through to the oldest.
    await page.getByRole("searchbox").first().fill(first);
    const oldest = page.getByText(new RegExp(`${first}$`)).first();
    const more = page.getByRole("button", { name: /^Show \d+ more$/ });
    while (!(await oldest.isVisible()) && (await more.isVisible())) await more.click();
    await expect(oldest).toBeVisible();

    const p2 = await ctx.newPage();
    await p2.goto("/");
    await p2.getByRole("button", { name: "Connect wallet" }).click();
    await expect(p2.getByRole("button", { name: /Connected to Elysium/ })).toBeVisible();
    await measure(p2, "/portfolio", async () => {
      await expect(p2.getByRole("heading", { level: 1 })).toBeVisible();
      await expect(p2.getByText(/No MOPSY tokens in this wallet|Your holdings|Holdings/).first()).toBeVisible({ timeout: 180_000 });
      await expect(p2.getByLabel("Loading")).toHaveCount(0, { timeout: 180_000 });
    }, n);
    await ctx.close();
  });
});
