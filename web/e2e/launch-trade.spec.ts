import { expect, test, type BrowserContext, type Page, type Request } from "@playwright/test";
import { createWalletClient, decodeAbiParameters, decodeFunctionData, formatEther, getAddress, parseEther, parseAbi, type Address, type Hex } from "viem";
import { fairLaunchFactoryAbi, fairLaunchHookAbi, launchTokenAbi, protocolFeeVaultAbi, protocolLPLockerAbi, vestingVaultAbi } from "../src/lib/abi";
import { HOLDER, TRADER, anvil, erc20, forkTransport, keeperState, rpc, txDiagnostics, warp } from "./chain";
import { V4 } from "../src/lib/chain";
import { universalRouterAbi } from "../src/lib/external";
import { fmt } from "../src/lib/mopsy";
import { FORK_RPC, injectWallet, permissionRequests, rejectNextTx, sendLog, sentCount, unauthorizeSends } from "./wallet";
import { runKeeper } from "../scripts/keeper.mjs";

const FACTORY = getAddress(process.env.E2E_FACTORY ?? "0x0000000000000000000000000000000000000000");
const WHYPE: Address = "0xbA876237B0F021A6c6D852d6c26E107997cC5E81";
const POSM: Address = "0x1d1C51b9d07fD27d36412A2b66CC23D19Eb3E518";
const KEEPER: Address = "0x976EA74026E726554dB657fA54763abd0C3a0aa9"; // anvil #6, unlocked
const posmAbi = parseAbi([
  "function ownerOf(uint256) view returns (address)",
  "function getPositionLiquidity(uint256) view returns (uint128)",
  "function transferFrom(address from, address to, uint256 id)",
]);

const bal = (token: Address, who: Address) => rpc.readContract({ address: token, abi: erc20, functionName: "balanceOf", args: [who] });
const launchCount = () => rpc.readContract({ address: FACTORY, abi: fairLaunchFactoryAbi, functionName: "launchCount" });
const getLaunch = (id: bigint) => rpc.readContract({ address: FACTORY, abi: fairLaunchFactoryAbi, functionName: "getLaunch", args: [id] });

test.describe.serial("MOPSY on a local Elysium mainnet fork", () => {
  let ctxA: BrowserContext;
  let A: Page; // TRADER: creator, trader, holder
  const errorsA: string[] = [];
  let fair: Address;
  let fairId: bigint; // not 0 on a fork of mainnet once real launches exist
  let flex: Address;

  test.beforeAll(async ({ browser }) => {
    expect(FACTORY, "set E2E_FACTORY").not.toBe("0x0000000000000000000000000000000000000000");
    ctxA = await browser.newContext();
    await injectWallet(ctxA, TRADER, 1); // the wallet starts on Ethereum mainnet: the app must ask to switch
    A = await ctxA.newPage();
    A.on("console", (m) => m.type() === "error" && errorsA.push(m.text()));
    A.on("pageerror", (e) => errorsA.push(e.message));
  });

  // On failure: every transaction A sent, with receipts, revert traces, mempool and nonces (attached to the report).
  test.afterEach(async ({}, info) => {
    if (info.status === info.expectedStatus || !A) return;
    const log = await sendLog(A).catch(() => []);
    const diag = { log: log.slice(-12), chain: await txDiagnostics(log.slice(-12).flatMap((l) => (l.hash ? [l.hash] : [])), TRADER) };
    await info.attach("tx-diagnostics.json", { body: JSON.stringify(diag, null, 2), contentType: "application/json" });
    console.log("TX DIAGNOSTICS", JSON.stringify(diag));
  });

  test.afterAll(async () => {
    await ctxA?.close();
  });

  test("wallet on the wrong network is asked to switch, then connects on Elysium", async () => {
    await A.goto("/");
    await expect(A.getByRole("heading", { level: 1 })).toContainText("Liquidity");
    await A.getByRole("button", { name: "Connect wallet" }).click();
    const sw = A.getByRole("button", { name: "Switch to Elysium" });
    await expect(sw).toBeVisible();
    await sw.click();
    await expect(A.getByRole("button", { name: /Connected to Elysium/ })).toBeVisible();
    expect(errorsA, errorsA.join("\n")).toEqual([]);
  });

  test("Pure Fair launch: a wallet rejection changes nothing, then the launch lands on chain", async () => {
    const before = await launchCount();
    await A.getByRole("link", { name: "Create" }).first().click();
    await A.getByLabel("Name").fill("Fork Fair");
    await A.getByLabel("Symbol").fill("FFAIR");
    await A.getByRole("button", { name: "Continue" }).click();
    await A.getByLabel(/Opening fully diluted value/).fill("10");
    await expect(A.getByText("Start tick")).toBeVisible();
    await A.getByRole("button", { name: "Continue" }).click();
    await A.getByRole("radiogroup", { name: "Buy fee" }).getByRole("radio", { name: "2%" }).click();
    await A.getByRole("radiogroup", { name: "Sell fee" }).getByRole("radio", { name: "3%" }).click();
    // Creator wallet + holder rewards, split 50/50 (the creator wallet is preselected).
    await A.getByRole("checkbox", { name: "Holder rewards" }).check();
    await A.getByLabel("Creator wallet, % of your share").fill("50");
    // Where the fees go: 0.4% protocol inside each tier, the rest split 50/50, and the 1% pool fee on top.
    const fees = A.locator('section[aria-labelledby="fees-title"]');
    await expect(fees.getByRole("row", { name: /MOPSY protocol/ })).toContainText("0.4%0.4%");
    await expect(fees.getByRole("row", { name: /→ Holder rewards/ })).toContainText("0.8%1.3%");
    await expect(fees.getByRole("row", { name: /^→ Creator wallet/ })).toContainText("0.8%1.3%");
    await expect(fees.getByRole("row", { name: /Trader pays in total/ })).toContainText("≈ 2.98%≈ 3.97%");
    await A.getByRole("button", { name: "Continue" }).click();
    await A.getByRole("button", { name: "Continue" }).click(); // Pure Fair is the default
    const launch = A.getByRole("button", { name: "Launch on Elysium" });
    await expect(launch).toBeEnabled();

    await rejectNextTx(A);
    await launch.click();
    await expect(A.getByText("Cancelled in your wallet. Nothing was sent.")).toBeVisible();
    expect(await launchCount()).toBe(before);

    // Real MetaMask 13 (found in real-wallet QA): a network added after connecting refuses sends with 4100 until the
    // site asks for account access again. The app asks once and retries: one launch, no second transaction.
    await unauthorizeSends(A);
    const asked = await permissionRequests(A); // wagmi's connect already asked once
    await launch.click();
    await A.waitForURL(/\/token\/0x[0-9a-fA-F]{40}$/);
    expect(await permissionRequests(A)).toBe(asked + 1);
    fair = getAddress(A.url().split("/token/")[1]);
    fairId = before;
    expect(await launchCount()).toBe(before + 1n);
    const l = await getLaunch(before);
    expect(l.token).toBe(fair);
    expect(l.pureFair).toBe(true);
    expect(l.liquidityBps).toBe(10_000);
    expect([l.buyFeeBps, l.sellFeeBps, l.rewardBps]).toEqual([200, 300, 5_000]);
    expect(l.creator).toBe(TRADER);
    const locker = await rpc.readContract({ address: FACTORY, abi: fairLaunchFactoryAbi, functionName: "locker" });
    expect(await rpc.readContract({ address: POSM, abi: posmAbi, functionName: "ownerOf", args: [l.positionId] })).toBe(locker);
    await expect(A.getByRole("heading", { level: 1 })).toContainText("Fork Fair");
  });

  test("buy with native HYPE: one transaction, no wrap, no approvals; stray router balances untouched", async () => {
    await expect(A.getByRole("radio", { name: "HYPE", exact: true })).toBeChecked(); // the default
    // Someone else's HYPE and WHYPE left in the router: the buy must not hand them to the buyer.
    const other = createWalletClient({ account: HOLDER, transport: forkTransport() });
    await rpc.waitForTransactionReceipt({
      hash: await other.writeContract({ chain: null, address: WHYPE, abi: parseAbi(["function deposit() payable"]), functionName: "deposit", value: parseEther("2") }),
    });
    await rpc.waitForTransactionReceipt({
      hash: await other.writeContract({ chain: null, address: WHYPE, abi: parseAbi(["function transfer(address,uint256) returns (bool)"]), functionName: "transfer", args: [V4.universalRouter, parseEther("2")] }),
    });
    await anvil.setBalance({ address: V4.universalRouter, value: parseEther("3") });
    const h0 = await rpc.getBalance({ address: TRADER });
    const sent = await sentCount(A);
    await A.getByLabel("You pay").fill("1");
    await expect(A.getByRole("list", { name: "Transaction steps" })).toHaveCount(0); // nothing to approve
    const buy = A.getByRole("button", { name: "Buy FFAIR" });
    await expect(buy).toBeEnabled();
    await buy.click();
    await expect.poll(() => bal(fair, TRADER)).toBeGreaterThan(0n);
    expect(await sentCount(A)).toBe(sent + 1);
    const spent = h0 - (await rpc.getBalance({ address: TRADER }));
    expect(spent).toBeGreaterThanOrEqual(parseEther("1")); // 1 HYPE plus gas, nothing refunded
    expect(spent).toBeLessThan(parseEther("1.05"));
    expect(await bal(WHYPE, TRADER)).toBe(0n);
    expect(await bal(WHYPE, V4.universalRouter)).toBe(parseEther("2"));
    expect(await rpc.getBalance({ address: V4.universalRouter })).toBe(parseEther("3"));
    await anvil.setBalance({ address: V4.universalRouter, value: 0n }); // keep the 2 stray WHYPE for the sell test
  });

  test("WHYPE still trades as before: Permit2 approvals, then the swap", async () => {
    const w = createWalletClient({ account: TRADER, transport: forkTransport() });
    await rpc.waitForTransactionReceipt({
      hash: await w.writeContract({ chain: null, address: WHYPE, abi: parseAbi(["function deposit() payable"]), functionName: "deposit", value: parseEther("40") }),
    });
    await A.reload();
    await A.getByRole("radio", { name: "WHYPE", exact: true }).click();
    const t0 = await bal(fair, TRADER);
    await A.getByLabel("You pay").fill("1");
    const step1 = A.getByRole("button", { name: "Allow Permit2 to move WHYPE" });
    await expect(step1).toBeEnabled();
    await step1.click();
    const step2 = A.getByRole("button", { name: /Allow the Uniswap router/ });
    await expect(step2).toBeEnabled();
    await step2.click();
    const buy = A.getByRole("button", { name: "Buy FFAIR" });
    await expect(buy).toBeEnabled();
    await buy.click();
    await expect.poll(() => bal(fair, TRADER)).toBeGreaterThan(t0);
    expect(await bal(WHYPE, TRADER)).toBe(parseEther("39"));
  });

  test("sell for exactly the HYPE shown (exact-out, stray router WHYPE untouched), and for WHYPE", async () => {
    const t0 = await bal(fair, TRADER);
    const w0 = await bal(WHYPE, TRADER);
    await A.getByRole("radio", { name: "Sell" }).click();
    await A.getByRole("radio", { name: "HYPE", exact: true }).click();
    const half = (Number(t0 / 2n) / 1e18).toFixed(2);
    const pay = A.getByLabel("You pay");
    await expect(pay).toHaveValue(""); // switching side clears the amount
    await pay.fill(half);
    await expect(pay).toHaveValue(half);
    const p1 = A.getByRole("button", { name: "Allow Permit2 to move FFAIR" });
    await expect(p1).toBeEnabled();
    await p1.click();
    const p2 = A.getByRole("button", { name: /Allow the Uniswap router/ });
    await expect(p2).toBeEnabled();
    await p2.click();
    const sell = A.getByRole("button", { name: "Sell FFAIR" });
    await expect(sell).toBeEnabled();
    const shown = await A.getByText("You receive, exactly").locator("xpath=following-sibling::p").innerText();
    expect(shown).toContain("HYPE");
    await expect(A.getByText("Tokens sold")).toBeVisible();
    const strayBefore = (await bal(WHYPE, V4.universalRouter)) + (await rpc.getBalance({ address: V4.universalRouter }));
    expect(strayBefore).toBe(parseEther("2")); // left by the buy test
    const h0 = await rpc.getBalance({ address: TRADER });
    await sell.click();
    await expect.poll(() => rpc.getBalance({ address: TRADER })).toBeGreaterThan(h0);
    // The HYPE received is exactly the TRANSFER the transaction named (plus the gas it paid), nothing more.
    const hash = (await sendLog(A)).at(-1)!.hash as Hex;
    const [tx, receipt] = await Promise.all([rpc.getTransaction({ hash }), rpc.waitForTransactionReceipt({ hash })]);
    const { args } = decodeFunctionData({ abi: universalRouterAbi, data: tx.input });
    const [, , paid] = decodeAbiParameters([{ type: "address" }, { type: "address" }, { type: "uint256" }], (args[1] as Hex[])[2]);
    const got = (await rpc.getBalance({ address: TRADER })) - h0 + receipt.gasUsed * receipt.effectiveGasPrice;
    expect(got).toBe(paid);
    expect(shown).toContain(fmt(paid, 18, 6)); // and it is the figure the form showed
    const sold = t0 - (await bal(fair, TRADER));
    expect(sold).toBeGreaterThan(0n);
    expect(sold).toBeLessThanOrEqual(parseEther(half)); // never more than entered
    expect(await bal(WHYPE, TRADER)).toBe(w0); // paid out as HYPE, not WHYPE
    const strayAfter = (await bal(WHYPE, V4.universalRouter)) + (await rpc.getBalance({ address: V4.universalRouter }));
    expect(strayAfter).toBe(strayBefore); // the stray value stays in the router (as HYPE now)

    // Receive as WHYPE: the approvals above cover it, so it is one transaction.
    await A.getByRole("radio", { name: "WHYPE", exact: true }).click();
    const t1 = await bal(fair, TRADER);
    await pay.fill("1000");
    await expect(sell).toBeEnabled();
    await sell.click();
    await expect.poll(() => bal(WHYPE, TRADER)).toBeGreaterThan(w0);
    expect(await bal(fair, TRADER)).toBe(t1 - parseEther("1000"));
    await A.getByRole("radio", { name: "Buy" }).click();
    await A.getByRole("radio", { name: "HYPE", exact: true }).click();
  });

  test("native HYPE buy keeps a gas reserve: Max leaves enough to pay for the transaction", async () => {
    await A.getByRole("radio", { name: "Buy" }).click();
    await A.getByRole("radio", { name: "HYPE", exact: true }).click();
    const h = await rpc.getBalance({ address: TRADER });
    await A.getByRole("button", { name: /^Balance / }).click();
    const max = parseEther(await A.getByLabel("You pay").inputValue());
    expect(max).toBeLessThan(h);
    expect(max).toBeGreaterThan(0n);
    // Exactly everything in the wallet is refused for the gas it would leave; one wei more is simply over the balance.
    await A.getByLabel("You pay").fill(formatEther(h));
    await expect(A.getByText(/leaves too little HYPE for gas/)).toBeVisible();
    await expect(A.getByRole("button", { name: "Buy FFAIR" })).toBeDisabled();
    await A.getByLabel("You pay").fill(formatEther(h + 1n));
    await expect(A.getByText("That is more than your balance.")).toBeVisible();
    await expect(A.getByRole("button", { name: "Buy FFAIR" })).toBeDisabled();
    await A.getByLabel("You pay").fill("");
  });

  test("transaction lifecycle: one send per click, dropped RPC, reload recovery, quote outage", async () => {
    const nErr = errorsA.length;
    const isRpc = (u: URL) => u.port === new URL(FORK_RPC).port;
    const method = (r: Request) => (JSON.parse(r.postData() ?? "{}") as { method?: string }).method;
    await A.getByRole("radio", { name: "Buy" }).click();
    const pay = A.getByLabel("You pay");
    const buy = A.getByRole("button", { name: "Buy FFAIR" });

    // Double click: exactly one transaction.
    let sent = await sentCount(A);
    await pay.fill("0.5");
    await expect(buy).toBeEnabled();
    const tA = await bal(fair, TRADER);
    await buy.dblclick();
    await expect.poll(() => bal(fair, TRADER)).toBeGreaterThan(tA);
    await expect(pay).toHaveValue(""); // cleared once confirmed
    expect(await sentCount(A)).toBe(sent + 1);

    // The RPC drops while waiting for the receipt: the button turns into "Check status", never a second send.
    sent = await sentCount(A);
    const t0 = await bal(fair, TRADER);
    await A.route(isRpc, (route) => (method(route.request()) === "eth_getTransactionReceipt" ? route.abort() : route.continue()));
    await pay.fill("0.5");
    await expect(buy).toBeEnabled();
    await buy.click();
    const check = A.getByRole("button", { name: "Check status" });
    await expect(check).toBeVisible();
    await expect(A.getByText(/Check status before sending again/)).toBeVisible();
    await expect.poll(() => bal(fair, TRADER)).toBeGreaterThan(t0); // it did land
    expect(await sentCount(A)).toBe(sent + 1);
    await A.unroute(isRpc);
    await check.click();
    await expect(check).toHaveCount(0); // resolved: the receipt was found
    await expect(pay).toHaveValue(""); // and handled as a confirmed trade
    expect(await sentCount(A)).toBe(sent + 1);

    // Reload while a transaction is unresolved: it is picked up again and resolved after the reload.
    const t1 = await bal(fair, TRADER);
    await A.route(isRpc, (route) => (method(route.request()) === "eth_getTransactionReceipt" ? route.abort() : route.continue()));
    await pay.fill("0.5");
    await expect(buy).toBeEnabled();
    await buy.click();
    await expect(A.getByRole("button", { name: "Check status" })).toBeVisible();
    await expect.poll(() => bal(fair, TRADER)).toBeGreaterThan(t1);
    await A.unroute(isRpc);
    await A.reload();
    const panel = A.getByRole("complementary").filter({ hasText: "Sent before you reloaded" });
    await expect(panel).toContainText("Buy FFAIR");
    await expect(panel).toContainText("Confirmed");
    await panel.getByRole("button", { name: "Dismiss" }).click();
    await expect(panel).toHaveCount(0);

    // Quote outage: a network failure is reported as such and the trade cannot be sent without a live quote.
    await A.getByRole("radio", { name: "Buy" }).click();
    const quoter = "379f556c5a748bd7cc9baf0f7a344094ac1814f5";
    const quoteCall = (r: Request) => method(r) === "eth_call" && (r.postData() ?? "").toLowerCase().includes(quoter);
    await A.route(isRpc, (route) => (quoteCall(route.request()) ? route.abort() : route.continue()));
    await A.getByLabel("You pay").fill("0.25");
    await expect(A.getByText(/Could not reach Elysium for a quote/)).toBeVisible();
    await expect(A.getByRole("button", { name: "Buy FFAIR" })).toBeDisabled();
    await A.unroute(isRpc);
    await expect(A.getByRole("button", { name: "Buy FFAIR" })).toBeEnabled({ timeout: 20_000 }); // next refresh
    await A.getByLabel("You pay").fill("");

    // The deliberate aborts above log network errors; nothing else may.
    const mine = errorsA.splice(nErr);
    expect(mine.filter((e) => !/Failed to load resource|ERR_FAILED|Failed to fetch|HTTP request failed/i.test(e)), mine.join("\n")).toEqual([]);
  });

  test("slippage protection: a quote made stale by another trade reverts instead of filling worse", async ({ browser }) => {
    // B gets ready to buy 20 HYPE of FFAIR.
    const ctxB = await browser.newContext();
    await injectWallet(ctxB, HOLDER);
    const B = await ctxB.newPage();
    await B.goto(`/token/${fair}`);
    await B.getByRole("button", { name: "Connect wallet" }).click();
    await expect(B.getByRole("button", { name: /Connected to Elysium/ })).toBeVisible();
    await B.getByLabel("You pay").fill("20"); // native HYPE: no approvals
    const buyB = B.getByRole("button", { name: "Buy FFAIR" });
    await expect(buyB).toBeEnabled();

    // A quotes 1 HYPE at 0.5% slippage.
    await A.getByRole("radio", { name: "Buy" }).click();
    await A.getByRole("radio", { name: "0.5%" }).click();
    await A.getByLabel("You pay").fill("1");
    const buy = A.getByRole("button", { name: "Buy FFAIR" });
    await expect(buy).toBeEnabled();

    // B's trade goes first; A sends a moment later, before any re-quote can see it.
    const t0 = await bal(fair, TRADER);
    const w0 = await bal(WHYPE, TRADER);
    const h0 = await rpc.getBalance({ address: TRADER });
    await buyB.click();
    await buy.click();
    await expect.poll(() => bal(fair, HOLDER)).toBeGreaterThan(0n);
    await expect(A.getByText(/reverted|TooLittleReceived|execution/i).first()).toBeVisible();
    expect(await bal(fair, TRADER)).toBe(t0);
    expect(await bal(WHYPE, TRADER)).toBe(w0);
    expect(h0 - (await rpc.getBalance({ address: TRADER }))).toBeLessThan(parseEther("0.05")); // the reverted 1 HYPE came back; only gas spent
    await ctxB.close();
  });

  test("holder rewards: the other wallet's trade credited A, and A claims it from Portfolio", async () => {
    // Holder shares stream over REWARD_DURATION (1 h): let them run out so the claimable amount stops growing.
    const duration = await rpc.readContract({ address: fair, abi: launchTokenAbi, functionName: "REWARD_DURATION" });
    await warp(Number(duration) + 5);
    const owed = await rpc.readContract({ address: fair, abi: launchTokenAbi, functionName: "claimable", args: [TRADER] });
    expect(owed).toBeGreaterThan(0n);
    // Claiming pulls pending fees out of the PoolManager (hook.distribute), which also pays the fee recipient's
    // share. A is this launch's fee recipient, so A gains its holder rewards plus that pending recipient share.
    const l = await getLaunch(fairId);
    const hook = await rpc.readContract({ address: FACTORY, abi: fairLaunchFactoryAbi, functionName: "hook" });
    const pending = await rpc.readContract({ address: hook, abi: fairLaunchHookAbi, functionName: "pendingFees", args: [l.poolId] });
    const toHolders = await rpc.readContract({ address: hook, abi: fairLaunchHookAbi, functionName: "pendingHolderFees", args: [l.poolId] });
    const tokenHeld = await bal(WHYPE, fair);
    const pulls = tokenHeld < owed; // the token only pulls from the hook when it holds too little to pay
    const w0 = await bal(WHYPE, TRADER);
    await A.getByRole("link", { name: "Portfolio" }).first().click();
    await expect(A.getByText("Fork Fair").first()).toBeVisible();
    await A.getByRole("button", { name: "Claim", exact: true }).first().click();
    // distribute keeps 1 wei of the recipient's part in the hook.
    await expect.poll(() => bal(WHYPE, TRADER)).toBe(w0 + owed + (pulls ? pending - toHolders - (pending > toHolders ? 1n : 0n) : 0n));
    expect(await rpc.readContract({ address: fair, abi: launchTokenAbi, functionName: "claimedRewards", args: [TRADER] })).toBe(owed);
    expect(await rpc.readContract({ address: fair, abi: launchTokenAbi, functionName: "claimable", args: [TRADER] })).toBe(0n);
  });

  test("fees move out and the LP lock holds: distribute, collect, principal unchanged", async () => {
    const l = await getLaunch(fairId);
    const hook = await rpc.readContract({ address: FACTORY, abi: fairLaunchFactoryAbi, functionName: "hook" });
    const liq0 = await rpc.readContract({ address: POSM, abi: posmAbi, functionName: "getPositionLiquidity", args: [l.positionId] });
    await A.goto(`/token/${fair}`);
    const pending = await rpc.readContract({ address: hook, abi: fairLaunchHookAbi, functionName: "pendingFees", args: [l.poolId] });
    if (pending > 1n) {
      // (1 wei stays after every distribute, so a pool already distributed shows 1 and nothing to send.)
      await A.getByRole("button", { name: "Send trading fees" }).click();
      await expect.poll(() => rpc.readContract({ address: hook, abi: fairLaunchHookAbi, functionName: "pendingFees", args: [l.poolId] })).toBeLessThanOrEqual(1n);
    }
    // The page previews the position's LP fees read-only. They belong to the protocol: the creator's page has no
    // collect control, and only the locker's collector can collect, to the protocol's recipient, exactly the preview.
    await A.reload();
    await expect(A.getByRole("button", { name: "Collect LP fees" })).toHaveCount(0);
    const exact = async (sym: string) =>
      (await A.getByRole("button", { name: new RegExp(`^Copy exact collectible ${sym}: `) }).getAttribute("aria-label"))!.split(": ")[1];
    const [wantToken, wantQuote] = [await exact("FFAIR"), await exact("WHYPE")];
    expect(parseEther(wantToken) + parseEther(wantQuote)).toBeGreaterThan(0n);
    const lockerAddr = await rpc.readContract({ address: FACTORY, abi: fairLaunchFactoryAbi, functionName: "locker" });
    const [collector, lpRecipient] = await Promise.all([
      rpc.readContract({ address: lockerAddr, abi: protocolLPLockerAbi, functionName: "collector" }),
      rpc.readContract({ address: lockerAddr, abi: protocolLPLockerAbi, functionName: "feeRecipient" }),
    ]);
    const [w0, f0, c0] = [await bal(WHYPE, lpRecipient), await bal(fair, lpRecipient), await bal(WHYPE, TRADER)];
    // The creator (fee recipient) cannot collect.
    await expect(
      rpc.simulateContract({ account: TRADER, address: lockerAddr, abi: protocolLPLockerAbi, functionName: "collectFees", args: [[l.positionId]] }),
    ).rejects.toThrow(/OnlyCollector/);
    const admin = createWalletClient({ account: collector, transport: forkTransport() });
    await rpc.waitForTransactionReceipt({
      hash: await admin.writeContract({ chain: null, address: lockerAddr, abi: protocolLPLockerAbi, functionName: "collectFees", args: [[l.positionId]] }),
    });
    expect((await bal(WHYPE, lpRecipient)) - w0).toBe(parseEther(wantQuote)); // exactly the preview, to the wei
    expect((await bal(fair, lpRecipient)) - f0).toBe(parseEther(wantToken));
    expect(await bal(WHYPE, TRADER)).toBe(c0); // the creator gets none of it
    expect(await rpc.readContract({ address: POSM, abi: posmAbi, functionName: "getPositionLiquidity", args: [l.positionId] })).toBe(liq0);
    // Nothing left: the preview reads 0 for both tokens.
    await expect.poll(() => exact("WHYPE")).toBe("0");
    expect(await exact("FFAIR")).toBe("0");
    // The protocol's 0.4% waited apart from the creator's fees. Anyone can sweep it to the fee vault, and anyone can
    // forward the vault's balance, which only ever goes to the treasury Safe, in WHYPE.
    const vault = await rpc.readContract({ address: hook, abi: fairLaunchHookAbi, functionName: "protocolVault" });
    const treasury = await rpc.readContract({ address: vault, abi: protocolFeeVaultAbi, functionName: "treasury" });
    const owed = await rpc.readContract({ address: hook, abi: fairLaunchHookAbi, functionName: "pendingProtocol" });
    expect(owed).toBeGreaterThan(0n);
    const t0 = await bal(WHYPE, treasury);
    // The vault may already hold WHYPE from other launches (a bonding graduation's rounding leftover): forward sends it all.
    const v0 = await bal(WHYPE, vault);
    const stranger = createWalletClient({ account: HOLDER, transport: forkTransport() });
    await rpc.waitForTransactionReceipt({ hash: await stranger.writeContract({ chain: null, address: hook, abi: fairLaunchHookAbi, functionName: "sweepProtocol" }) });
    expect(await rpc.readContract({ address: hook, abi: fairLaunchHookAbi, functionName: "pendingProtocol" })).toBe(1n); // 1 wei stays, keeping the slot warm
    await rpc.waitForTransactionReceipt({ hash: await stranger.writeContract({ chain: null, address: vault, abi: protocolFeeVaultAbi, functionName: "forward" }) });
    expect(await bal(WHYPE, treasury)).toBe(t0 + v0 + owed - 1n);
    expect(await bal(WHYPE, vault)).toBe(0n);
    expect(await rpc.readContract({ address: vault, abi: protocolFeeVaultAbi, functionName: "totalForwarded", args: [WHYPE] })).toBeGreaterThanOrEqual(owed - 1n);
    // Nobody, creator included, can move the position out of the locker.
    const locker = await rpc.readContract({ address: FACTORY, abi: fairLaunchFactoryAbi, functionName: "locker" });
    await expect(
      rpc.simulateContract({ account: TRADER, address: POSM, abi: posmAbi, functionName: "transferFrom", args: [locker, TRADER, l.positionId] }),
    ).rejects.toThrow();
    await expect(A.getByText("intact, read live from the PositionManager")).toBeVisible();
  });

  test("keeper: a holder is paid automatically, without claiming or signing anything", async () => {
    // B bought earlier and never claimed: its streamed share of later fees is waiting.
    const owed = await rpc.readContract({ address: fair, abi: launchTokenAbi, functionName: "claimable", args: [HOLDER] });
    expect(owed).toBeGreaterThan(0n);
    const w0 = await bal(WHYPE, HOLDER);
    const keeper = KEEPER; // an unlocked anvil account; it only pays gas
    const k0 = await bal(WHYPE, keeper);
    const { plan, sent } = await runKeeper({ client: rpc, factory: FACTORY, account: keeper, transport: forkTransport(), state: keeperState(), minPayout: 1n, log: () => {} });
    expect(sent.some((s) => s.fn === "payout")).toBe(true);
    expect(plan.launches.find((e: { id: bigint }) => e.id === fairId)!.payable).toBeGreaterThan(0); // mainnet's own launches come first on a fork
    expect(await bal(WHYPE, HOLDER)).toBeGreaterThanOrEqual(w0 + owed); // straight into B's wallet
    expect(await rpc.readContract({ address: fair, abi: launchTokenAbi, functionName: "claimable", args: [HOLDER] })).toBe(0n);
    expect(await bal(WHYPE, keeper)).toBe(k0); // the keeper receives nothing
    // A second pass right away finds nothing left to push.
    const again = await runKeeper({ client: rpc, factory: FACTORY, account: keeper, transport: forkTransport(), state: keeperState(), minPayout: 1n, log: () => {} });
    expect(again.sent.filter((s) => s.fn === "payout")).toHaveLength(0);
  });

  test("launch with a creator buy, half of it locked: exact amount shown, locked until expiry, then released", async () => {
    await A.getByRole("link", { name: "Create" }).first().click();
    await A.getByLabel("Name").fill("Fork Flex");
    await A.getByLabel("Symbol").fill("FFLEX");
    await A.getByRole("button", { name: "Continue" }).click();
    await A.getByLabel(/Opening fully diluted value/).fill("20");
    await A.getByRole("button", { name: "Continue" }).click();
    await A.getByRole("button", { name: "Continue" }).click();
    // Your launch buy: 0.5 HYPE, lock 50% for 2 days.
    await A.getByLabel("HYPE to spend at launch").fill("0.5");
    await A.locator("#lock-pct").fill("50");
    await A.getByLabel("Or days").fill("2");
    const buy = A.locator('section[aria-labelledby="buy-title"]');
    await expect(buy).toContainText("simulated on chain just now");
    await expect(buy).toContainText("0.5 HYPE");
    await expect(buy).toContainText("(50%) until");
    await expect(A.getByText("The vault releases locked tokens only to the wallet that sends the launch")).toBeVisible();
    await A.getByRole("button", { name: "Continue" }).click();
    await expect(A.getByText(/0\.5 HYPE → ≈/).first()).toBeVisible();
    await expect(A.getByText(`${TRADER.slice(0, 6)}…${TRADER.slice(-4)} (the launching wallet)`).first()).toBeVisible();
    await A.getByRole("button", { name: "Launch on Elysium" }).click();
    await A.waitForURL(/\/token\/0x[0-9a-fA-F]{40}$/);
    flex = getAddress(A.url().split("/token/")[1]);
    // Its id from the token (a mainnet fork already holds real launches before the test's own).
    const l = await getLaunch((await rpc.readContract({ address: FACTORY, abi: fairLaunchFactoryAbi, functionName: "launchIdOf", args: [flex] })) - 1n);
    expect(l.pureFair).toBe(true);
    expect(l.liquidityBps).toBe(10_000);
    expect(l.initialBuyQuote).toBe(parseEther("0.5"));
    expect(l.initialBuyTokens).toBeGreaterThan(0n);
    expect(l.lockedTokens).toBe((l.initialBuyTokens * 5_000n) / 10_000n);
    const vault = await rpc.readContract({ address: FACTORY, abi: fairLaunchFactoryAbi, functionName: "vault" });
    expect(await bal(flex, vault)).toBe(l.lockedTokens);
    expect(await bal(flex, TRADER)).toBe(l.initialBuyTokens - l.lockedTokens);
    await expect(A.getByRole("heading", { name: "The creator's launch buy." })).toBeVisible();
    const release = A.getByRole("button", { name: "Release locked tokens" });
    await expect(release).toBeDisabled(); // not withdrawable before expiry

    const tokenPage = A.url();

    // Portfolio, My locks: the lock with its amount, beneficiary, unlock time, countdown and creating transaction.
    await A.goto("/portfolio");
    const card = A.locator('section[aria-labelledby="h-vest"] li').filter({ hasText: "Fork Flex" });
    await expect(card).toContainText("Locked");
    await expect(card).toContainText(`${TRADER.slice(0, 6)}…${TRADER.slice(-4)}`);
    await expect(card).toContainText(/Time left\s*1d 23h/);
    await expect(card).toContainText("UTC");
    await expect(card.getByRole("list", { name: "Transactions" })).toContainText("Locked");
    const unlock = card.getByRole("button", { name: "Unlock tokens" });
    await expect(unlock).toBeDisabled(); // not withdrawable before expiry

    await warp(2 * 86_400 + 60);
    await A.goto(tokenPage);
    await expect(release).toBeEnabled();
    await A.goto("/portfolio");
    await expect(card).toContainText("Unlockable");
    await unlock.click();
    await expect.poll(() => bal(flex, TRADER)).toBe(l.initialBuyTokens);
    await expect(card).toContainText("Released");
    await expect(card.getByRole("list", { name: "Transactions" })).toContainText("Released");
    const s = await rpc.readContract({ address: vault, abi: vestingVaultAbi, functionName: "getSchedule", args: [l.lockScheduleId] });
    expect(s.released).toBe(l.lockedTokens);
  });

  test("discovery reads both launches: Explore search and My launches", async () => {
    const n = await launchCount(); // ours plus any real launches already on the forked chain
    await A.getByRole("link", { name: "Explore" }).first().click();
    await expect(A.getByText(`${n} of ${n} launches`)).toBeVisible();
    await A.getByLabel("Search").fill("FFLEX");
    await expect(A.getByText(`1 of ${n} launches`)).toBeVisible();
    await expect(A.getByText("Fork Flex").first()).toBeVisible();
    await A.getByRole("link", { name: "Portfolio" }).first().click();
    await A.getByRole("link", { name: "My launches" }).first().click();
    await expect(A.getByText("Created by you · 2")).toBeVisible();
    expect(errorsA.filter((e) => !/reverted|TooLittleReceived|User rejected|ContractFunctionExecutionError/i.test(e)), errorsA.join("\n")).toEqual([]);
  });

  test("every route fits a phone screen with no horizontal overflow", async ({ browser }) => {
    const ctx = await browser.newContext({ viewport: { width: 375, height: 812 }, isMobile: true, hasTouch: true });
    const p = await ctx.newPage();
    for (const path of ["/", "/explore", "/create", "/portfolio", "/portfolio?tab=launches", "/claim", "/terms", "/privacy", `/token/${fair}`]) {
      await p.goto(path);
      await p.waitForLoadState("networkidle");
      const overflow = await p.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      expect(overflow, path).toBeLessThanOrEqual(0);
    }
    await ctx.close();
  });
});
