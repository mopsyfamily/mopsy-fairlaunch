import { expect, test, type Page } from "@playwright/test";
import { injectWallet } from "./wallet";

/**
 * The production build before any contract exists (MOPSY_PRELAUNCH=1, no NEXT_PUBLIC_FACTORY), as Vercel would
 * serve it. Run against that build only:
 *   E2E_PRELAUNCH=1 E2E_BASE_URL=http://localhost:3212 npx playwright test prelaunch
 * Every public page must load, say plainly that MOPSY is not live, offer nothing to launch, trade or claim, fit
 * every screen width, send the security headers, and break no content security policy rule.
 */
test.skip(!process.env.E2E_PRELAUNCH, "only against a pre-launch build (E2E_PRELAUNCH=1)");

const LEGAL = ["/terms", "/privacy"];
const ROUTES = ["/", "/explore", "/create", "/portfolio", "/portfolio?tab=launches", "/claim", "/terms", "/privacy", "/token/0xbA876237B0F021A6c6D852d6c26E107997cC5E81"];
const SIZES = [
  { name: "phone", width: 375, height: 812 },
  { name: "tablet", width: 768, height: 1024 },
  { name: "desktop", width: 1440, height: 900 },
];

async function problems(p: Page) {
  const out: string[] = [];
  p.on("console", (m) => /Content.Security.Policy|Refused to/i.test(m.text()) && out.push(m.text()));
  p.on("pageerror", (e) => out.push(`pageerror: ${e.message}`));
  return out;
}

for (const size of SIZES) {
  test(`${size.name} ${size.width}px: every page is honest about being pre-launch`, async ({ browser }) => {
    const ctx = await browser.newContext({ viewport: { width: size.width, height: size.height }, hasTouch: size.name === "phone" });
    // A connected wallet must not unlock anything either.
    await injectWallet(ctx, "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC");
    const p = await ctx.newPage();
    const errs = await problems(p);
    for (const path of ROUTES) {
      const res = await p.goto(path);
      expect(res?.status(), path).toBe(200);
      // The legal pages are plain text; every app page says plainly that MOPSY isn't live.
      if (!LEGAL.includes(path)) {
        await expect(p.getByText("MOPSY is not live on Elysium yet.").first(), path).toBeVisible();
        await expect(p.getByText("Nothing here is simulated", { exact: false }).first(), path).toBeVisible();
      }
      // Every transaction in the app is sent by a TxButton (marked data-tx). Create lets visitors draft terms, so it
      // has inputs, but its launch button stays disabled; every other page has no transaction button and no input.
      const tx = p.locator("[data-tx]");
      if (path === "/create") {
        await expect(p.getByText("launching unlocks once the factory exists")).toBeVisible();
        for (const b of await tx.all()) await expect(b, `${path} enables a transaction`).toBeDisabled();
      } else {
        expect(await tx.count(), `${path} offers a transaction`).toBe(0);
        expect(await p.locator("input, textarea, select").count(), `${path} renders an input`).toBe(0);
      }
      const overflow = await p.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      expect(overflow, `${path} overflows horizontally`).toBeLessThanOrEqual(0);
    }
    await p.goto("/");
    await p.waitForTimeout(3000); // let the hero's intro animation finish
    await p.screenshot({ path: `test-results/prelaunch-${size.name}.png` });
    expect(errs, errs.join("\n")).toEqual([]);
    await ctx.close();
  });
}

test("headers on every route; unknown routes are a real 404", async ({ request }) => {
  for (const path of ROUTES) {
    const h = (await request.get(path)).headers();
    expect(h["content-security-policy"], path).toContain("connect-src 'self' https://rpc.elysium.kinetiq.xyz");
    expect(h["content-security-policy"], path).toContain("frame-ancestors 'none'");
    expect(h["content-security-policy"], path).toContain("upgrade-insecure-requests");
    expect(h["x-frame-options"], path).toBe("DENY");
    expect(h["cross-origin-opener-policy"], path).toBe("same-origin");
    expect(h["strict-transport-security"], path).toBe("max-age=63072000; includeSubDomains");
    expect(h["x-content-type-options"], path).toBe("nosniff");
  }
  const missing = await request.get("/no-such-page");
  expect(missing.status()).toBe(404);
});
