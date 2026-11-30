import { expect, test, type Page } from "@playwright/test";

// Performance on the production build: Core Web Vitals, main-thread long tasks, JS transferred, and WebGL frame
// rate on the landing page. Numbers are printed; thresholds are loose guards against regressions.
// Frame rate depends on the GPU: the renderer string is printed so software rendering is never mistaken for real.

async function observe(page: Page) {
  await page.addInitScript(() => {
    const w = window as unknown as { __perf: { lcp: number; cls: number; long: number[] } };
    w.__perf = { lcp: 0, cls: 0, long: [] };
    new PerformanceObserver((l) => l.getEntries().forEach((e) => (w.__perf.lcp = e.startTime))).observe({ type: "largest-contentful-paint", buffered: true });
    new PerformanceObserver((l) =>
      l.getEntries().forEach((e) => {
        const s = e as PerformanceEntry & { value: number; hadRecentInput: boolean };
        if (!s.hadRecentInput) w.__perf.cls += s.value;
      }),
    ).observe({ type: "layout-shift", buffered: true });
    new PerformanceObserver((l) => l.getEntries().forEach((e) => w.__perf.long.push(e.duration))).observe({ type: "longtask", buffered: true });
  });
}

async function fps(page: Page, ms = 5000) {
  return page.evaluate(async (ms) => {
    const times: number[] = [];
    await new Promise<void>((r) => {
      const t0 = performance.now();
      const f = (t: number) => {
        times.push(t);
        if (t - t0 < ms) requestAnimationFrame(f);
        else r();
      };
      requestAnimationFrame(f);
    });
    const gaps = times.slice(1).map((t, i) => t - times[i]).sort((a, b) => a - b);
    return { fps: +((times.length - 1) / (ms / 1000)).toFixed(1), p95FrameMs: +gaps[Math.floor(gaps.length * 0.95)].toFixed(1) };
  }, ms);
}

async function renderer(page: Page) {
  return page.evaluate(() => {
    const gl = document.createElement("canvas").getContext("webgl");
    const d = gl?.getExtension("WEBGL_debug_renderer_info");
    return gl ? String(d ? gl.getParameter(d.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER)) : "no WebGL";
  });
}

const ROUTES = ["/", "/explore", "/create", "/portfolio"];

for (const [label, viewport, mobile] of [
  ["desktop 1440x900", { width: 1440, height: 900 }, false],
  ["phone 375x812", { width: 375, height: 812 }, true],
] as const) {
  test(`performance: ${label}`, async ({ browser }) => {
    const ctx = await browser.newContext({ viewport, isMobile: mobile, hasTouch: mobile, deviceScaleFactor: mobile ? 3 : 1 });
    const page = await ctx.newPage();
    await observe(page);
    const rows: string[] = [];
    for (const path of ROUTES) {
      await page.goto(path, { waitUntil: "networkidle" });
      await page.waitForTimeout(1500);
      const v = await page.evaluate(() => {
        const w = window as unknown as { __perf: { lcp: number; cls: number; long: number[] } };
        const js = performance
          .getEntriesByType("resource")
          .filter((e) => (e as PerformanceResourceTiming).initiatorType === "script")
          .reduce((s, e) => s + (e as PerformanceResourceTiming).encodedBodySize, 0);
        return { lcp: Math.round(w.__perf.lcp), cls: +w.__perf.cls.toFixed(3), longTasks: w.__perf.long.length, longestTask: Math.round(Math.max(0, ...w.__perf.long)), jsKB: Math.round(js / 1024) };
      });
      rows.push(`${path.padEnd(11)} LCP ${v.lcp} ms · CLS ${v.cls} · long tasks ${v.longTasks} (max ${v.longestTask} ms) · JS ${v.jsKB} KB`);
      expect(v.cls, `${path} layout shift`).toBeLessThan(0.1);
    }
    await page.goto("/", { waitUntil: "networkidle" });
    await page.waitForTimeout(3000); // past the intro
    const top = await fps(page);
    await page.mouse.wheel(0, 2400);
    await page.waitForTimeout(500);
    const scrolled = await fps(page);
    console.log(`\n── ${label} · WebGL renderer: ${await renderer(page)}`);
    rows.forEach((r) => console.log(r));
    console.log(`landing fps: hero ${top.fps} (p95 frame ${top.p95FrameMs} ms) · mid-page ${scrolled.fps} (p95 ${scrolled.p95FrameMs} ms)`);
    await ctx.close();
  });
}
