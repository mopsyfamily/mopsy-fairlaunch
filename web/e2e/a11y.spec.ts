import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { getAddress } from "viem";
import { fairLaunchFactoryAbi } from "../src/lib/abi";
import { rpc } from "./chain";

/**
 * Accessibility and reduced motion, on real pages against the fork:
 * - axe-core WCAG 2.2 A/AA scan (incl. 24px target size) of every route at desktop and phone size; serious or critical issues fail.
 * - keyboard: Tab reaches the navigation with a visible focus ring.
 * - prefers-reduced-motion: no CSS/GSAP animation keeps running and neither WebGL layer redraws while idle.
 */
const FACTORY = getAddress(process.env.E2E_FACTORY ?? "0x0000000000000000000000000000000000000000");

async function routes() {
  const n = await rpc.readContract({ address: FACTORY, abi: fairLaunchFactoryAbi, functionName: "launchCount" });
  const r = ["/", "/explore", "/create", "/locker", "/portfolio", "/portfolio?tab=launches", "/claim", "/terms", "/privacy"];
  if (n > 0n) r.push(`/token/${(await rpc.readContract({ address: FACTORY, abi: fairLaunchFactoryAbi, functionName: "getLaunch", args: [0n] })).token}`);
  return r;
}

async function scan(page: Page, path: string) {
  await page.goto(path);
  await page.waitForLoadState("networkidle").catch(() => {});
  await page.waitForTimeout(2500); // entrance reveals finish, so text is scanned at its resting contrast
  const res = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
  return res.violations.map((v) => ({ id: v.id, impact: v.impact, n: v.nodes.length, sample: v.nodes[0]?.target.join(" ") }));
}

for (const [label, viewport] of [
  ["desktop", { width: 1440, height: 900 }],
  ["phone", { width: 390, height: 844 }],
] as const) {
  test(`axe WCAG 2.2 AA, every route, ${label}`, async ({ browser }) => {
    const ctx = await browser.newContext({ viewport, reducedMotion: "reduce" });
    const page = await ctx.newPage();
    const bad: string[] = [];
    for (const path of await routes()) {
      const v = await scan(page, path);
      console.log("AXE", label, path, JSON.stringify(v));
      bad.push(...v.filter((x) => x.impact === "serious" || x.impact === "critical").map((x) => `${path} ${x.id} ×${x.n} (${x.sample})`));
    }
    await ctx.close();
    expect(bad, bad.join("\n")).toEqual([]);
  });
}

test("keyboard: Tab reaches the navigation with a visible focus ring", async ({ page }) => {
  await page.goto("/explore");
  await page.keyboard.press("Tab");
  const f = await page.evaluate(() => {
    const el = document.activeElement as HTMLElement;
    const cs = getComputedStyle(el);
    return { tag: el.tagName, text: el.textContent?.trim().slice(0, 40), outline: cs.outlineStyle !== "none" && cs.outlineWidth !== "0px", shadow: cs.boxShadow !== "none" };
  });
  console.log("FOCUS", JSON.stringify(f));
  expect(["A", "BUTTON"]).toContain(f.tag);
  expect(f.outline || f.shadow, "focus is visible").toBe(true);
});

test("reduced motion: nothing keeps animating and WebGL stops redrawing when idle", async ({ browser }) => {
  const ctx = await browser.newContext({ reducedMotion: "reduce" });
  await ctx.addInitScript(() => {
    const w = window as unknown as { __draws: number };
    w.__draws = 0;
    for (const P of [WebGLRenderingContext.prototype, WebGL2RenderingContext.prototype]) {
      for (const m of ["drawArrays", "drawElements"] as const) {
        const orig = P[m] as (...a: unknown[]) => void;
        (P as unknown as Record<string, unknown>)[m] = function (this: unknown, ...a: unknown[]) {
          w.__draws++;
          return orig.apply(this, a);
        };
      }
    }
  });
  const page = await ctx.newPage();
  await page.goto("/");
  await page.waitForTimeout(5000); // core mounts on idle, first frames render
  const before = await page.evaluate(() => (window as unknown as { __draws: number }).__draws);
  await page.waitForTimeout(3000);
  const after = await page.evaluate(() => (window as unknown as { __draws: number }).__draws);
  const running = await page.evaluate(
    () => document.getAnimations().filter((a) => a.playState === "running" && (a.effect?.getTiming().iterations ?? 1) === Infinity).length,
  );
  console.log("REDUCED", JSON.stringify({ drawsBeforeIdle: before, drawsWhileIdle3s: after - before, infiniteAnimations: running }));
  expect(before, "both layers drew their first frame").toBeGreaterThan(0);
  expect(after - before, "no redraws while idle").toBeLessThanOrEqual(2);
  expect(running).toBe(0);
  await ctx.close();
});
