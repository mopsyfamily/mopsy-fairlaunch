import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { createWalletClient, formatEther, getAddress, parseAbi, parseEther, type Address, type Hex } from "viem";
import { bondingCurveV3Abi, fairLaunchFactoryV3Abi } from "../src/lib/abi";
import { MOPSY, V4, WHYPE } from "../src/lib/chain";
import { anvil, erc20, forkTransport, rpc } from "./chain";
import { injectWallet } from "./wallet";

/**
 * MOPSY V3 (TOKEN/MOPSY pairs) on the fork, with the V3 factory from script/DeployV3.s.sol beside V2: the wizard
 * launches Direct with a MOPSY creator buy (approve, then launch), the token page buys with MOPSY (Permit2 and the
 * Universal Router) and with HYPE through the MOPSY/HYPE pool, and a bonding launch opens at the fixed 10M MOPSY and
 * buys on its curve in MOPSY. Every assertion reads the chain. Skipped unless E2E_FACTORY_V3 is set (e2e/README.md).
 */
const V3 = getAddress(process.env.E2E_FACTORY_V3 ?? "0x0000000000000000000000000000000000000000");
// The page's wallet: anvil #8 (other specs pay it rewards, so balances are compared before and after).
const ME: Address = "0x23618e81E3f5cdF7f54C3d65f7FBc0aBf5B21E8f";
const E18 = 10n ** 18n;

const bal = (t: Address, a: Address) => rpc.readContract({ address: t, abi: erc20, functionName: "balanceOf", args: [a] });
const getLaunch = (id: bigint) => rpc.readContract({ address: V3, abi: fairLaunchFactoryV3Abi, functionName: "getLaunch", args: [id] });
const launchCount = () => rpc.readContract({ address: V3, abi: fairLaunchFactoryV3Abi, functionName: "launchCount" });
async function done(hash: Hex) {
  const r = await rpc.waitForTransactionReceipt({ hash });
  if (r.status !== "success") throw new Error(`reverted ${hash}`);
}

test.describe.serial("MOPSY V3: launches paired with MOPSY", () => {
  test.skip(!process.env.E2E_FACTORY_V3, "set E2E_FACTORY_V3 to the V3 factory on the fork");
  test.setTimeout(240_000);
  let ctx: BrowserContext;
  let A: Page;
  let direct: Address;

  test.beforeAll(async () => {
    // MOPSY for the page's wallet, from the PoolManager's MOPSY (the live MOPSY/WHYPE pool's reserves on the fork).
    await anvil.impersonateAccount({ address: V4.poolManager });
    await anvil.setBalance({ address: V4.poolManager, value: parseEther("1") });
    const pm = createWalletClient({ account: V4.poolManager, transport: forkTransport() });
    await done(await pm.writeContract({ chain: null, address: MOPSY, abi: parseAbi(["function transfer(address,uint256) returns (bool)"]), functionName: "transfer", args: [ME, 5_000_000n * E18] }));
    await anvil.stopImpersonatingAccount({ address: V4.poolManager });
    await anvil.setBalance({ address: ME, value: parseEther("100") });
  });

  test.beforeEach(async ({ browser }) => {
    if (ctx) return;
    ctx = await browser.newContext();
    await ctx.route("**/api/hype-usd", (r) => r.fulfill({ json: { hyperliquid: 50, coingecko: 50, at: Date.now() } }));
    await injectWallet(ctx, ME);
    A = await ctx.newPage();
  });

  test.afterAll(async () => {
    await ctx?.close();
  });

  test("Direct launch paired with MOPSY at the 10M preset, with a MOPSY creator buy: approve, then launch", async () => {
    const before = await launchCount();
    const m0 = await bal(MOPSY, ME);
    await A.goto("/create");
    await A.getByRole("button", { name: "Connect wallet" }).first().click();
    await A.getByLabel("Name").fill("Fork Mopsy Pair");
    await A.getByLabel("Symbol").fill("FMP");
    await A.getByRole("button", { name: "Continue" }).click();
    await A.getByRole("radiogroup", { name: "Paired with" }).getByRole("radio", { name: "MOPSY" }).click();
    await expect(A.getByRole("radiogroup", { name: "Opening market cap" }).getByRole("radio", { name: "10M" })).toBeChecked();
    await expect(A.getByText("Start tick")).toBeVisible();
    await A.getByRole("button", { name: "Continue" }).click();
    await expect(A.getByText("Charged by the MOPSY hook, in MOPSY")).toBeVisible();
    await A.getByRole("button", { name: "Continue" }).click();
    await A.getByLabel("MOPSY to spend at launch").fill("100000");
    await A.getByRole("button", { name: "Continue" }).click();

    const allow = A.getByRole("button", { name: "Allow the factory to take 100,000 MOPSY" });
    await expect(allow).toBeEnabled();
    await allow.click();
    await expect.poll(() => rpc.readContract({ address: MOPSY, abi: parseAbi(["function allowance(address,address) view returns (uint256)"]), functionName: "allowance", args: [ME, V3] })).toBe(100_000n * E18);
    const launch = A.getByRole("button", { name: "Launch on Elysium" });
    await expect(launch).toBeEnabled({ timeout: 30_000 });
    await launch.click();
    await A.waitForURL(/\/token\/0x[0-9a-fA-F]{40}$/);
    direct = getAddress(A.url().split("/token/")[1]);

    expect(await launchCount()).toBe(before + 1n);
    const l = await getLaunch(before);
    expect(l.token).toBe(direct);
    expect(l.quote).toBe(MOPSY);
    expect(l.bonding).toBe(false);
    expect(l.initialBuyQuote).toBe(100_000n * E18);
    expect(l.initialBuyTokens).toBeGreaterThan(0n);
    expect(await bal(direct, ME)).toBe(l.initialBuyTokens);
    expect(m0 - (await bal(MOPSY, ME))).toBe(100_000n * E18);
    await expect(A.getByRole("heading", { level: 1 })).toContainText("Fork Mopsy Pair");
    await expect(A.getByText("Price · MOPSY")).toBeVisible();
  });

  test("buy with MOPSY: Permit2, the router, then the swap through the TOKEN/MOPSY pool", async () => {
    const t0 = await bal(direct, ME);
    const m0 = await bal(MOPSY, ME);
    await expect(A.getByRole("radiogroup", { name: "Pay with" }).getByRole("radio", { name: "MOPSY" })).toBeChecked();
    await A.getByLabel("You pay").fill("1000");
    await A.getByRole("button", { name: "Allow Permit2 to move MOPSY" }).click();
    await A.getByRole("button", { name: "Allow the Uniswap router · 30 days" }).click();
    const buy = A.getByRole("button", { name: "Buy FMP" });
    await expect(buy).toBeEnabled({ timeout: 30_000 });
    await buy.click();
    await expect.poll(() => bal(direct, ME), { timeout: 30_000 }).toBeGreaterThan(t0);
    expect(m0 - (await bal(MOPSY, ME))).toBe(1000n * E18);
  });

  test("buy with HYPE through MOPSY: one transaction, both pools' fees shown before signing, no MOPSY left over", async () => {
    const t0 = await bal(direct, ME);
    const m0 = await bal(MOPSY, ME);
    const h0 = await rpc.getBalance({ address: ME });
    await A.getByRole("radiogroup", { name: "Pay with" }).getByRole("radio", { name: "HYPE" }).click();
    await A.getByLabel("You pay").fill("0.5");
    await expect(A.getByText(/over both pools, before price impact/)).toBeVisible({ timeout: 30_000 });
    await expect(A.getByText(/HYPE → MOPSY → FMP/)).toBeVisible();
    const buy = A.getByRole("button", { name: "Buy FMP" });
    await expect(buy).toBeEnabled({ timeout: 30_000 });
    await buy.click();
    await expect.poll(() => bal(direct, ME), { timeout: 30_000 }).toBeGreaterThan(t0);
    expect(await bal(MOPSY, ME)).toBe(m0);
    const spent = h0 - (await rpc.getBalance({ address: ME }));
    expect(spent).toBeGreaterThanOrEqual(parseEther("0.5"));
    expect(spent).toBeLessThan(parseEther("0.55"));
  });

  test("sell for HYPE through MOPSY: exact-out, at most the tokens entered, HYPE back, no MOPSY or WHYPE left over", async () => {
    const t0 = await bal(direct, ME);
    const m0 = await bal(MOPSY, ME);
    const w0 = await bal(WHYPE, ME);
    await A.getByRole("radiogroup", { name: "Side" }).getByRole("radio", { name: "Sell" }).click();
    await expect(A.getByRole("radiogroup", { name: "Receive as" }).getByRole("radio", { name: "HYPE" })).toBeChecked();
    const sold = t0 / 10n;
    await A.getByLabel("You pay").fill(formatEther(sold));
    await expect(A.getByText(/FMP → MOPSY → HYPE/)).toBeVisible({ timeout: 30_000 });
    await A.getByRole("button", { name: "Allow Permit2 to move FMP" }).click();
    await A.getByRole("button", { name: "Allow the Uniswap router · 30 days" }).click();
    const sell = A.getByRole("button", { name: "Sell FMP" });
    await expect(sell).toBeEnabled({ timeout: 30_000 });
    const h0 = await rpc.getBalance({ address: ME });
    await sell.click();
    await expect.poll(() => bal(direct, ME), { timeout: 30_000 }).toBeLessThan(t0);
    expect(await bal(direct, ME)).toBeGreaterThanOrEqual(t0 - sold); // exact-out: never more than the tokens entered
    expect(await rpc.getBalance({ address: ME })).toBeGreaterThan(h0); // the HYPE received outweighs the gas (fork gas is ~0.01 gwei)
    expect(await bal(MOPSY, ME)).toBe(m0);
    expect(await bal(WHYPE, ME)).toBe(w0);
  });

  test("bonding launch paired with MOPSY opens at the fixed 10M MOPSY, and its curve trades in MOPSY", async () => {
    const before = await launchCount();
    await A.goto("/create");
    await A.getByLabel("Name").fill("Fork Mopsy Curve");
    await A.getByLabel("Symbol").fill("FMC");
    await A.getByRole("button", { name: "Continue" }).click();
    await A.getByRole("radiogroup", { name: "Paired with" }).getByRole("radio", { name: "MOPSY" }).click();
    await A.getByRole("radiogroup", { name: "How it launches" }).getByRole("radio", { name: "Bonding curve" }).click();
    await expect(A.getByText("10M MOPSY", { exact: true }).first()).toBeVisible();
    await expect(A.getByText("166.67M MOPSY", { exact: true }).first()).toBeVisible();
    await A.getByRole("button", { name: "Continue" }).click();
    await A.getByRole("button", { name: "Continue" }).click();
    await A.getByRole("button", { name: "Continue" }).click(); // no launch buy
    await A.getByRole("button", { name: "Launch on Elysium" }).click();
    await A.waitForURL(/\/token\/0x[0-9a-fA-F]{40}$/);
    const token = getAddress(A.url().split("/token/")[1]);
    const l = await getLaunch(before);
    expect(l.token).toBe(token);
    expect(l.bonding).toBe(true);
    expect(l.quote).toBe(MOPSY);
    const bonding = await rpc.readContract({ address: V3, abi: fairLaunchFactoryV3Abi, functionName: "bonding" });
    const sale = await rpc.readContract({ address: bonding, abi: bondingCurveV3Abi, functionName: "saleOf", args: [token] });
    expect(sale.state).toBe(1);
    const startMcap = (sale.curve.q0 * sale.supply) / sale.curve.t0; // the curve's opening price x supply
    expect(startMcap > 10_000_000n * E18 - E18 && startMcap <= 10_000_000n * E18).toBe(true);
    await expect(A.getByRole("heading", { name: "Trading on the curve." })).toBeVisible();

    await A.getByLabel("You pay").fill("5000");
    await A.getByRole("button", { name: "Allow the curve to take MOPSY" }).click();
    const buy = A.getByRole("button", { name: "Buy FMC" });
    await expect(buy).toBeEnabled({ timeout: 30_000 });
    const m0 = await bal(MOPSY, ME);
    await buy.click();
    await expect.poll(() => bal(token, ME), { timeout: 30_000 }).toBeGreaterThan(0n);
    expect(m0 - (await bal(MOPSY, ME))).toBe(5000n * E18);
  });

  test("Explore lists both pairs, each with its quote", async () => {
    await A.goto("/explore");
    await expect(A.getByText("FMP/MOPSY").first()).toBeVisible({ timeout: 60_000 });
    await expect(A.getByText("FMC/MOPSY").first()).toBeVisible();
  });
});
