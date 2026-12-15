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
 * "Save as picture" draws a card of its own. The tile flattens the card on
 * screen, so the spec also reads the pixels of the downloaded PNG.
 *
 * Run:
 *   npm run test:e2e-smoke
 */

import { readFileSync } from "node:fs";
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

/* What the picture must be painted with: the recap's own tokens per theme. */
const PICTURE = {
  day: { page: [248, 243, 230], card: [0, 56, 81], edge: [0, 56, 81], ink: [255, 253, 246], title: [89, 203, 137] },
  night: { page: [10, 33, 45], card: [14, 42, 56], edge: [90, 127, 147], ink: [246, 241, 226], title: [89, 203, 137] },
};

for (const theme of ["day", "night"]) {
  test(`Save as picture downloads a filled, readable card (${theme})`, async ({ page }, testInfo) => {
    await openToday(page, theme);
    const [download] = await Promise.all([
      page.waitForEvent("download"),
      page.locator(`${HOST} .jb-recap__save`).click(),
    ]);
    expect(download.suggestedFilename()).toMatch(/^jobbored-week-\d{4}-\d{2}-\d{2}\.png$/);
    const file = testInfo.outputPath(`week-${theme}.png`);
    await download.saveAs(file);

    const seen = await page.evaluate(async ({ b64, want }) => {
      const img = new Image();
      img.src = `data:image/png;base64,${b64}`;
      await img.decode();
      const canvas = document.createElement("canvas");
      canvas.width = img.naturalWidth;
      canvas.height = img.naturalHeight;
      const ctx = canvas.getContext("2d");
      ctx.drawImage(img, 0, 0);
      // The PNG is drawn at twice buildSvg's units; these take those units.
      const W = canvas.width / 2;
      const H = canvas.height / 2;
      const at = (x, y) => Array.from(ctx.getImageData(x * 2, y * 2, 1, 1).data.slice(0, 3));
      const count = (x, y, w, h, [r, g, b]) => {
        const d = ctx.getImageData(x * 2, y * 2, w * 2, h * 2).data;
        let n = 0;
        for (let i = 0; i < d.length; i += 4) {
          if (Math.abs(d[i] - r) + Math.abs(d[i + 1] - g) + Math.abs(d[i + 2] - b) < 12) n += 1;
        }
        return n;
      };
      return {
        page: at(8, 8),
        card: at(40, 40),
        edges: [at(20, H / 2), at(W - 28, H / 2), at(W / 2, 20), at(W / 2, H - 28)],
        shadow: [at(W - 24, H / 2), at(W / 2, H - 24)],
        title: count(48, 40, 200, 40, want.title),
        numbers: count(48, 138, 200, 36, want.ink),
        labels: count(48, 184, 200, 20, want.ink),
      };
    }, { b64: readFileSync(file).toString("base64"), want: PICTURE[theme] });

    const want = PICTURE[theme];
    expect(seen.page).toEqual(want.page);
    expect(seen.card, "the card is filled").toEqual(want.card);
    expect(seen.edges, "the outline runs around the card").toEqual([want.edge, want.edge, want.edge, want.edge]);
    expect(seen.shadow[0], "the shadow shows past the card's right side").not.toEqual(want.page);
    expect(seen.shadow[0]).not.toEqual(want.card);
    expect(seen.shadow[1], "and the same below it").toEqual(seen.shadow[0]);
    expect(seen.title, "title in the accent colour").toBeGreaterThan(200);
    expect(seen.numbers, "numbers in the card's ink").toBeGreaterThan(400);
    expect(seen.labels, "labels in the card's ink").toBeGreaterThan(40);
  });
}
