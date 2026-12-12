import { expect, test } from "@playwright/test";
import { createWalletClient, getAddress, parseAbi, parseEther, type Address } from "viem";
import { fairLaunchFactoryAbi, fairLaunchHookAbi, launchTokenAbi, tokenLockAbi, tokenLockerAbi } from "../src/lib/abi";
import { HOLDER, anvil, erc20, forkTransport, rpc, warp } from "./chain";
import { trade } from "./swap";
import { injectWallet } from "./wallet";

/**
 * The standalone Locker, through the app: a MOPSY token locked after its launch (its WHYPE holder rewards collected
 * while locked, then the unlock) and an existing ERC-20 vested with a cliff to another wallet. Asserted on chain.
 * Needs the locker on the fork (script/DeployTokenLocker.s.sol) and the app built with NEXT_PUBLIC_TOKEN_LOCKER.
 */
const FACTORY = getAddress(process.env.E2E_FACTORY ?? "0x0000000000000000000000000000000000000000");
const LOCKER = process.env.E2E_TOKEN_LOCKER ? getAddress(process.env.E2E_TOKEN_LOCKER) : undefined;
const WHYPE: Address = "0xbA876237B0F021A6c6D852d6c26E107997cC5E81";
const USER: Address = "0xa0Ee7A142d267C1f36714E4a8F75612F20a79720"; // anvil #9, used by no other spec
const FRIEND: Address = "0x15d34AAf54267DB7D7c367839AAf71A00a2C6A65"; // anvil #4
const DAY = 86_400;
const bal = (t: Address, a: Address) => rpc.readContract({ address: t, abi: erc20, functionName: "balanceOf", args: [a] });
const lockCount = () => rpc.readContract({ address: LOCKER!, abi: tokenLockerAbi, functionName: "lockCount" });
const getLock = (id: bigint) => rpc.readContract({ address: LOCKER!, abi: tokenLockerAbi, functionName: "getLock", args: [id] });

test.describe.serial("locker", () => {
  test.skip(!LOCKER, "Set E2E_TOKEN_LOCKER to the locker deployed on the fork (e2e/README.md).");
  test.setTimeout(240_000);

  test("lock a MOPSY token after launch → rewards while locked → unlock", async ({ browser }) => {
    // A launch with WHYPE holder rewards, then USER buys in.
    const w = createWalletClient({ account: USER, transport: forkTransport() });
    await anvil.setBalance({ address: USER, value: parseEther("1000") });
    const hash = await w.writeContract({
      chain: null,
      address: FACTORY,
      abi: fairLaunchFactoryAbi,
      functionName: "launch",
      gas: 5_000_000n,
      args: [
        {
          name: "Lockable",
          symbol: "LOCKA",
          totalSupply: parseEther("1000000000"),
          quote: WHYPE,
          startTick: -184200,
          buyFeeBps: 200,
          sellFeeBps: 200,
          rewardBps: 10_000,
          feeRecipient: USER,
          shareRecipient: "0x0000000000000000000000000000000000000000",
          shareBps: 0,
          shareKind: 0,
          shareSocialId: 0n,
          lockBps: 0,
          lockDuration: 0,
          minTokensOut: 0n,
        },
      ],
    });
    expect((await rpc.waitForTransactionReceipt({ hash })).status).toBe("success");
    const id = (await rpc.readContract({ address: FACTORY, abi: fairLaunchFactoryAbi, functionName: "launchCount" })) - 1n;
    const l = await rpc.readContract({ address: FACTORY, abi: fairLaunchFactoryAbi, functionName: "getLaunch", args: [id] });
    const held = await trade(FACTORY, id, USER, "buy", parseEther("5"));
    expect(held).toBeGreaterThan(0n);

    // 1. Lock half of it for 30 days from the Locker page, opened from the token's own page.
    const ctx = await browser.newContext();
    await ctx.route("**/api/hype-usd", (r) => r.fulfill({ json: { hyperliquid: 50, coingecko: 50, at: Date.now() } }));
    await injectWallet(ctx, USER);
    const p = await ctx.newPage();
    await p.goto(`/token/${l.token}`);
    await expect(p.getByRole("heading", { name: "Nothing locked with the Locker." })).toBeVisible();
    await p.getByRole("link", { name: "Lock LOCKA" }).click();
    await p.waitForURL(/\/locker\?token=/);
    await p.getByRole("button", { name: "Connect wallet" }).first().click();
    await expect(p.getByText("Lockable · LOCKA · 18 decimals")).toBeVisible();
    const amount = held / 2n;
    await p.getByLabel("Amount").fill(String(Number(amount / 10n ** 12n) / 1e6));
    await p.getByRole("radiogroup", { name: "Duration" }).getByRole("radio", { name: "30d" }).click();
    await expect(p.getByText("Locked tokens keep earning them")).toBeVisible(); // a WHYPE-rewards launch
    const n0 = await lockCount();
    await p.getByRole("button", { name: /^1\. Allow the locker/ }).click();
    await p.getByRole("button", { name: "Lock", exact: true }).click();
    await expect(p.getByText("Locked.", { exact: true })).toBeVisible();
    expect(await lockCount()).toBe(n0 + 1n);
    const lock = await getLock(n0);
    expect(getAddress(lock.token)).toBe(l.token);
    expect(getAddress(lock.beneficiary)).toBe(USER);
    expect(lock.cliff).toBe(lock.end);
    expect(lock.end - lock.start).toBeGreaterThanOrEqual(30 * DAY - 120);
    expect(await bal(l.token, lock.lock)).toBe(lock.total);
    expect(lock.total).toBeGreaterThan(0n);

    // 2. Trading fees reach holders, the lock included, and the beneficiary collects the lock's share from My locks.
    await trade(FACTORY, id, HOLDER, "buy", parseEther("20"));
    await warp(3_605);
    const hook = await rpc.readContract({ address: FACTORY, abi: fairLaunchFactoryAbi, functionName: "hook" });
    await anvil.setBalance({ address: HOLDER, value: parseEther("100") });
    const dist = await createWalletClient({ account: HOLDER, transport: forkTransport() }).writeContract({
      chain: null,
      address: hook,
      abi: fairLaunchHookAbi,
      functionName: "distribute",
      args: [l.poolId],
    });
    await rpc.waitForTransactionReceipt({ hash: dist });
    await warp(3_605); // holder streams run out
    const owed = await rpc.readContract({ address: l.token, abi: launchTokenAbi, functionName: "claimable", args: [lock.lock] });
    expect(owed).toBeGreaterThan(0n);
    await p.goto("/portfolio");
    const card = p.locator("li", { has: p.getByText("Lockable") }).filter({ has: p.getByText("Locker", { exact: true }) });
    await expect(card.getByText("Locked", { exact: true })).toBeVisible();
    await expect(card.getByText(/Holder rewards earned while locked/)).toBeVisible();
    const w0 = await bal(WHYPE, USER);
    await card.getByRole("button", { name: "Collect rewards" }).click();
    await expect.poll(() => bal(WHYPE, USER)).toBeGreaterThanOrEqual(w0 + owed);
    expect(await rpc.readContract({ address: l.token, abi: launchTokenAbi, functionName: "claimable", args: [lock.lock] })).toBe(0n);
    expect(await bal(l.token, lock.lock)).toBe(lock.total); // principal untouched

    // 3. Not before the date; then all of it, to the beneficiary.
    await expect(card.getByRole("button", { name: "Unlock tokens" })).toBeDisabled();
    await warp(30 * DAY + 60);
    await p.reload();
    const t0 = await bal(l.token, USER);
    await card.getByRole("button", { name: "Unlock tokens" }).click();
    await expect.poll(() => bal(l.token, USER)).toBe(t0 + lock.total);
    expect(await bal(l.token, lock.lock)).toBe(0n);
    await expect(card.getByText("Released", { exact: true }).first()).toBeVisible();

    // 4. The token page lists it.
    await p.goto(`/token/${l.token}`);
    await expect(p.getByRole("heading", { name: "0 LOCKA still locked." })).toBeVisible();
    await expect(p.getByText(`Lock ${lock.lock.slice(0, 6)}`)).toBeVisible();
    await ctx.close();
  });

  test("vest an existing ERC-20 to another wallet, with a cliff", async ({ browser }) => {
    // USER holds WHYPE, a token that has nothing to do with MOPSY launches.
    const w = createWalletClient({ account: USER, transport: forkTransport() });
    await anvil.setBalance({ address: USER, value: parseEther("1000") });
    const dep = await w.writeContract({ chain: null, address: WHYPE, abi: parseAbi(["function deposit() payable"]), functionName: "deposit", value: parseEther("10") });
    await rpc.waitForTransactionReceipt({ hash: dep });

    const ctx = await browser.newContext();
    await ctx.route("**/api/hype-usd", (r) => r.fulfill({ json: { hyperliquid: 50, coingecko: 50, at: Date.now() } }));
    await injectWallet(ctx, USER);
    const p = await ctx.newPage();
    await p.goto("/locker");
    await p.getByRole("button", { name: "Connect wallet" }).first().click();
    await p.getByRole("textbox", { name: /^Token / }).fill(WHYPE);
    await expect(p.getByText(/· WHYPE · 18 decimals/)).toBeVisible();
    await p.getByRole("radiogroup", { name: "Lock type" }).getByRole("radio", { name: "Linear vesting" }).click();
    await p.getByLabel("Amount").fill("10");
    await p.getByLabel("Beneficiary").fill(FRIEND);
    await p.getByRole("radiogroup", { name: "Duration" }).getByRole("radio", { name: "90d" }).click();
    await p.getByLabel("Cliff, in days").fill("30");
    // Invalid input is caught before anything is sent.
    await p.getByLabel("Beneficiary").fill("0x1234");
    await expect(p.getByText("Not an address.")).toBeVisible();
    await expect(p.getByRole("button", { name: /^1\. Allow the locker/ })).toBeDisabled();
    await p.getByLabel("Beneficiary").fill(FRIEND);

    const n0 = await lockCount();
    await p.getByRole("button", { name: /^1\. Allow the locker/ }).click();
    await p.getByRole("button", { name: "Create vesting", exact: true }).click();
    await expect(p.getByText("Locked.", { exact: true })).toBeVisible();
    const lock = await getLock(n0);
    expect(getAddress(lock.token)).toBe(WHYPE);
    expect(getAddress(lock.beneficiary)).toBe(FRIEND);
    expect(getAddress(lock.creator)).toBe(USER);
    expect(lock.total).toBe(parseEther("10"));
    expect(lock.cliff - lock.start).toBe(30 * DAY);
    expect(lock.end - lock.start).toBe(90 * DAY);
    await ctx.close();

    // The beneficiary sees it in My locks: nothing before the cliff, then the linear share.
    const fctx = await browser.newContext();
    await fctx.route("**/api/hype-usd", (r) => r.fulfill({ json: { hyperliquid: 50, coingecko: 50, at: Date.now() } }));
    await injectWallet(fctx, FRIEND);
    const f = await fctx.newPage();
    await f.goto("/portfolio");
    await f.getByRole("button", { name: "Connect wallet" }).first().click();
    const card = f.locator("li", { has: f.getByText("Locker", { exact: true }) }).filter({ has: f.getByText(/WHYPE/) }).first();
    await expect(card.getByText("Time left")).toBeVisible();
    await expect(card.getByRole("button", { name: "Claim vested" })).toBeDisabled();
    await warp(45 * DAY - (Number((await rpc.getBlock()).timestamp) - lock.start));
    await f.reload();
    const b0 = await bal(WHYPE, FRIEND);
    await card.getByRole("button", { name: "Claim vested" }).click();
    await expect.poll(async () => (await rpc.readContract({ address: lock.lock, abi: tokenLockAbi, functionName: "claimed" })) > 0n).toBe(true);
    const claimed = await rpc.readContract({ address: lock.lock, abi: tokenLockAbi, functionName: "claimed" });
    expect(await bal(WHYPE, FRIEND)).toBe(b0 + claimed);
    // About half, after 45 of 90 days (plus the blocks the claim took).
    expect(claimed).toBeGreaterThanOrEqual(parseEther("5"));
    expect(claimed).toBeLessThan(parseEther("5.01"));
    await fctx.close();
  });
});
