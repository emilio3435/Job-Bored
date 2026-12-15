/**
 * header-fit.spec.mjs — the signed-in top bar fits its window.
 *
 * Between the phone layout (760px) and a laptop the one-row bar was wider than
 * the window, by up to 290px at 761px, so the whole page scrolled sideways.
 * flowing-chrome.js now gives up room a step at a time (data-squeeze). How wide
 * the bar is depends on what it holds, so the sweep runs with the least a
 * signed-in bar shows and with the most: the momentum strip, the expired
 * postings count and a live-run dot. Only a real engine can measure this.
 *
 * Run:
 *   npm run test:e2e-smoke
 */

import { test, expect } from "@playwright/test";
import {
  installHermeticNetworkFence,
  stageSignedInDisposableAuth,
  startHermeticApp,
} from "../e2e-fixtures/hermetic-harness.mjs";

const FIRST = 320;
const LAST = 1450;
const STEP = 10;
/* Both sides of every breakpoint, plus common tablet and laptop widths. */
const EDGES = [375, 393, 430, 431, 600, 601, 760, 761, 768, 820, 834, 1024, 1100, 1101, 1280, 1281, 1366];
const WIDTHS = [...new Set([...EDGES, ...Array.from({ length: (LAST - FIRST) / STEP + 1 }, (_, i) => FIRST + i * STEP)])]
  .sort((a, b) => a - b);

/* What a signed-in bar offers at every width. On a phone the middle ones sit
   in the More menu, so there the menu button stands in for them. */
const ALWAYS = ["#discoveryBtn", "#settingsBtn", "#authMenuToggle", ".page-top__action--add", ".jb-theme-switch__toggle",
  ".page-top__brand", '[data-region-target="today"]', '[data-region-target="pipeline"]', '[data-region-target="leads"]'];
const SECONDARY = ["#sheetLink", "#materialsBtn", "#runsBtn"];
const PHONE = 600;

let app = null;

test.beforeAll(async () => {
  app = await startHermeticApp();
});

test.afterAll(async () => {
  if (app) await app.close();
});

async function openSignedIn(page, { theme, full, motion = "reduce" }) {
  await installHermeticNetworkFence(page, { baseUrl: app.baseUrl });
  await stageSignedInDisposableAuth(page);
  await page.emulateMedia({ reducedMotion: motion });
  await page.goto(`${app.baseUrl}/?jb-v2=1`, { waitUntil: "load" });
  await page.evaluate(async () => {
    await globalThis.CommandCenterUserContent.completeInfraSetup();
    await globalThis.CommandCenterUserContent.completeOnboarding();
  });
  await page.reload({ waitUntil: "load" });
  await expect(page.locator("#authMenuToggle")).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  if (theme === "night") await page.evaluate(() => document.documentElement.setAttribute("data-theme", "night"));
  if (!full) return;
  await page.evaluate(() => {
    const m = window.JobBoredPaint.momentum;
    let days = { v: 1, days: [] };
    for (let i = 0; i < 12; i += 1) days = m.record(days, Date.now() - i * 864e5);
    localStorage.setItem(m.storeKey(), JSON.stringify(days));
    m.render();
    const found = "2026-01-02";
    window.JobBoredApp.core.setPipelineData(Array.from({ length: 120 }, (_, n) => ({
      title: `Role ${n}`, company: `Company ${n}`, status: "New", link: `https://jobs.example.test/${n}`,
      dateFound: found, dateFoundRaw: found, location: "", source: "", salary: "", priority: "", tags: "", notes: "", fitScore: 7,
    })));
    window.JobBoredApp.pipelineRender.renderPipeline();
    document.getElementById("discoveryBtn").classList.add("run-running");
  });
  await expect(page.locator(".page-top .jb-momentum")).toHaveCount(1);
  await expect(page.locator("#expiredReviewBtn")).toBeVisible();
}

/** What is wrong with the bar at this width; [] when it fits. */
function faults(page, controls) {
  return page.evaluate((sels) => {
    const root = document.documentElement;
    const out = [];
    const over = root.scrollWidth - root.clientWidth;
    if (over > 0) out.push(`page scrolls sideways by ${over}px`);
    for (const sel of sels) {
      const el = document.querySelector(`.page-top ${sel}`);
      const r = el && el.getBoundingClientRect();
      if (!r || !r.width || !r.height) out.push(`${sel} is hidden`);
      else if (r.left < 0 || r.right > root.clientWidth) out.push(`${sel} is off the screen (${Math.round(r.left)}-${Math.round(r.right)})`);
    }
    return out;
  }, controls);
}

for (const theme of ["day", "night"]) {
  for (const full of [false, true]) {
    test(`the top bar fits from ${FIRST}px to ${LAST}px (${theme}, ${full ? "everything showing" : "plain"})`, async ({ page }) => {
      await page.setViewportSize({ width: LAST, height: 900 });
      await openSignedIn(page, { theme, full });
      const found = {};
      for (const width of WIDTHS) {
        await page.setViewportSize({ width, height: 900 });
        const secondary = full ? [...SECONDARY, "#expiredReviewBtn"] : SECONDARY;
        const controls = [...ALWAYS, ...(width <= PHONE ? [".page-top__menu-btn"] : secondary)];
        /* jb-momentum.js settles 120ms after a resize; poll past that. */
        let seen = [];
        await expect.poll(async () => { seen = await faults(page, controls); return seen.length; }, { timeout: 1500, intervals: [20, 60, 120, 200] })
          .toBe(0).catch(() => { found[width] = seen; });
      }
      expect(found, "widths where the bar does not fit").toEqual({});
    });
  }
}

test("the top bar gives up labels only as far as the window needs, on one row", async ({ page }) => {
  await page.setViewportSize({ width: LAST, height: 900 });
  await openSignedIn(page, { theme: "day", full: true });
  const bar = page.locator(".page-top");
  const add = page.locator(".page-top__add-label");
  const height = (await bar.boundingBox()).height;

  await expect(bar).not.toHaveAttribute("data-squeeze");
  await expect(add).toBeVisible();

  await page.setViewportSize({ width: 1024, height: 900 });
  await expect(bar).toHaveAttribute("data-squeeze", "1");
  await expect(add).toBeVisible();

  await page.setViewportSize({ width: 761, height: 900 });
  await expect(bar).toHaveAttribute("data-squeeze", "3");
  /* The sticky rails below the bar assume its one-row height. */
  expect((await bar.boundingBox()).height).toBeLessThanOrEqual(height);
  await expect(bar.getByRole("button", { name: "Add job" })).toBeVisible();

  /* The phone layout wraps on its own; growing back restores every label. */
  await page.setViewportSize({ width: 760, height: 900 });
  await expect(bar).not.toHaveAttribute("data-squeeze");
  await page.setViewportSize({ width: LAST, height: 900 });
  await expect(bar).not.toHaveAttribute("data-squeeze");
  await expect(add).toBeVisible();
});

test("the top bar refits when a control appears without a resize", async ({ page }) => {
  const loops = [];
  page.on("console", (m) => { if (/ResizeObserver loop/.test(m.text())) loops.push(m.text()); });
  await page.addInitScript(() => window.addEventListener("error", (e) => {
    if (/ResizeObserver loop/.test(e.message || "")) console.log(e.message);
  }));
  await page.setViewportSize({ width: 1080, height: 900 });
  await openSignedIn(page, { theme: "day", full: false });
  await expect(page.locator(".page-top")).not.toHaveAttribute("data-squeeze");
  await page.evaluate(() => { document.getElementById("expiredReviewBtn").hidden = false; });
  await expect(page.locator(".page-top")).toHaveAttribute("data-squeeze", "1");
  expect(await faults(page, [...ALWAYS, ...SECONDARY, "#expiredReviewBtn"])).toEqual([]);
  expect(loops).toEqual([]);
});

test("the momentum strip makes room when a control appears and no label has to go", async ({ page }) => {
  await page.setViewportSize({ width: LAST, height: 900 });
  await openSignedIn(page, { theme: "day", full: true });
  const review = (hidden) => page.evaluate((h) => { document.getElementById("expiredReviewBtn").hidden = h; }, hidden);
  const squeeze = () => page.locator(".page-top").getAttribute("data-squeeze");
  const found = {};
  let unchanged = 0;
  for (let width = 1010; width <= 1250; width += 10) {
    await review(true);
    await page.setViewportSize({ width, height: 900 });
    /* Past the strip's own 120ms resize timer, so only the new control can move it. */
    await page.waitForTimeout(200);
    const before = await squeeze();
    await review(false);
    await page.waitForTimeout(100);
    if (before === await squeeze()) unchanged += 1;
    const seen = await faults(page, [...ALWAYS, ...SECONDARY, "#expiredReviewBtn"]);
    if (seen.length) found[width] = seen;
  }
  expect(unchanged, "widths that kept their labels").toBeGreaterThan(0);
  expect(found, "widths where the new control pushed the bar out").toEqual({});
});

/* The reduced-motion reset gives every element a 0.01ms transition on every
   property, so a width read right after a change was still the old one. The bar
   then refitted on every frame for good, and only for readers who ask for less
   motion. */
for (const motion of ["reduce", "no-preference"]) {
  test(`the top bar settles on one step and stays there (motion: ${motion})`, async ({ page }) => {
    await page.setViewportSize({ width: LAST, height: 900 });
    await openSignedIn(page, { theme: "day", full: true, motion });
    const restless = {};
    for (let width = 761; width <= 1261; width += 20) {
      await page.setViewportSize({ width, height: 900 });
      await page.waitForTimeout(200);
      const changes = await page.evaluate(async () => {
        const bar = document.querySelector(".page-top");
        const seen = new Set();
        for (let i = 0; i < 12; i += 1) {
          await new Promise((done) => requestAnimationFrame(done));
          const strip = bar.querySelector(".jb-momentum");
          seen.add(`${bar.getAttribute("data-squeeze")}/${strip && strip.getAttribute("data-fit")}/${bar.querySelector(".page-top__actions").getBoundingClientRect().width}`);
        }
        return [...seen];
      });
      if (changes.length > 1) restless[width] = changes;
    }
    expect(restless, "widths where the bar keeps changing").toEqual({});
  });
}
