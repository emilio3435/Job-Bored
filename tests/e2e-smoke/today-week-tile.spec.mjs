/**
 * today-week-tile.spec.mjs — the week's found and applied counts stay inside
 * the Today page's "This week" tile.
 *
 * jb-recap.js draws into the first [data-jb-host="recap"]. The page's own host
 * is a full-width strip that paints its colour out to the page edges; the tile
 * carries the same attribute, and once inherited that paint, which laid an
 * opaque band across the two tiles beside it. The recap needs a live session,
 * so a signed-out preview never showed it. Only a real engine can see this:
 * the spec measures the recap's paint and where its parts land.
 *
 * Run:
 *   npm run test:e2e-smoke
 */

import { test, expect } from "@playwright/test";
import {
  installHermeticNetworkFence,
  startHermeticApp,
} from "../e2e-fixtures/hermetic-harness.mjs";

const TILE = '[data-region="dawn"] .brief-momentum-card';
const HOST = `${TILE} .brief-week__recap`;
const SIZES = [
  { width: 1450, height: 1000 },
  { width: 1100, height: 900 },
  { width: 768, height: 1024 },
  { width: 390, height: 844 },
  { width: 320, height: 700 },
];

let app = null;

test.beforeAll(async () => {
  app = await startHermeticApp();
});

test.afterAll(async () => {
  if (app) await app.close();
});

async function openToday(page, theme) {
  await installHermeticNetworkFence(page, { baseUrl: app.baseUrl });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto(`${app.baseUrl}/?greenfield=1`, { waitUntil: "load" });
  await page.waitForFunction(
    () => !!(window.JobBoredApp && window.JobBoredApp.core && window.JobBoredApp.pipelineRender && window.JobBored),
  );
  await page.evaluate((t) => {
    if (t === "night") document.documentElement.setAttribute("data-theme", "night");
    // The recap shows only to a live session; nothing here reaches Google.
    window.JobBored.getAccessToken = () => "hermetic-access-token";
    const d = new Date();
    const two = (n) => String(n).padStart(2, "0");
    const today = `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
    const rows = Array.from({ length: 132 }, (_, n) => ({
      title: `Growth Marketing Manager ${n + 1}`,
      company: `Company ${n + 1}`,
      status: n < 12 ? "Applied" : "New",
      appliedDate: n < 12 ? today : "",
      link: `https://jobs.example.test/${n}`,
      location: "Remote",
      source: "Lever",
      salary: "",
      priority: "",
      tags: "",
      notes: "",
      followUpDate: "",
      responseFlag: "",
      favorite: false,
      fitScore: 7,
      dateFound: today,
      dateFoundRaw: today,
    }));
    const a = window.JobBoredApp;
    if (typeof a.core.host.revealDashboardShell === "function") a.core.host.revealDashboardShell();
    a.core.setPipelineData(rows);
    a.pipelineRender.renderPipeline();
  }, theme);
  await expect(page.locator(`${HOST} .jb-recap__save`)).toBeVisible();
}

for (const theme of ["day", "night"]) {
  for (const size of SIZES) {
    test(`the week's counts stay inside the This week tile (${theme}, ${size.width}px)`, async ({ page }) => {
      await page.setViewportSize(size);
      await openToday(page, theme);
      await expect(page.locator(`${HOST} [data-stat="found"] .jb-recap__num`)).toHaveText("132");
      await expect(page.locator(`${HOST} [data-stat="applied"] .jb-recap__num`)).toHaveText("12");

      const seen = await page.evaluate(({ tileSel, hostSel }) => {
        const tile = document.querySelector(tileSel);
        const host = document.querySelector(hostSel);
        const style = getComputedStyle(host);
        const t = tile.getBoundingClientRect();
        const outside = [host, ...host.querySelectorAll(".jb-recap__num, .jb-recap__label, .jb-recap__save")]
          .filter((el) => {
            const r = el.getBoundingClientRect();
            return r.width > 0 && (r.left < t.left || r.right > t.right || r.top < t.top || r.bottom > t.bottom);
          })
          .map((el) => el.className);
        return {
          background: style.backgroundColor,
          shadow: style.boxShadow,
          clip: style.clipPath,
          bean: getComputedStyle(host.querySelector(".jb-recap__bean")).display,
          outside,
        };
      }, { tileSel: TILE, hostSel: HOST });

      expect(seen.background, "the tile's recap has no fill of its own").toBe("rgba(0, 0, 0, 0)");
      expect(seen.shadow, "the tile's recap paints nothing past its box").toBe("none");
      expect(seen.clip).toBe("none");
      expect(seen.bean, "the bean belongs to the page-wide recap only").toBe("none");
      expect(seen.outside, "counts and Save as picture sit inside the tile").toEqual([]);
    });
  }
}
