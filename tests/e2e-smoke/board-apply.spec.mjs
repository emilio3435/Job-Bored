/**
 * board-apply.spec.mjs — UX01 lane D (C17, C19) in a real browser.
 *
 * Seeds three fictional rows through the app's own setter (the case-dossier
 * recipe) and pins what the audit measured as broken on feat/ux-zero-to-one:
 *   - TR-09  only Researching was open; Discovered hid behind a 56 px rail.
 *   - TR-08  at 375 px the open column was 22 px wide (AX-01).
 *   - TR-07  the stage menu painted under the next card (AX-02).
 *   - AX-04  a keyboard-focused card showed no focus ring.
 *   - AX-13  each card was a role=button around eleven buttons.
 * Nothing here clicks a stage move, so no Sheet write is attempted.
 */

import { test, expect } from "@playwright/test";
import {
  installHermeticNetworkFence,
  startHermeticApp,
} from "../e2e-fixtures/hermetic-harness.mjs";

const REGION = '[data-region="pipeline"]';

let app = null;

test.beforeAll(async () => {
  app = await startHermeticApp();
});

test.afterAll(async () => {
  if (app) await app.close();
});

function jobs() {
  const base = {
    location: "Remote",
    source: "Ashby",
    salary: "$150–180k",
    priority: "⚡",
    tags: "Platform",
    notes: "",
    followUpDate: "",
    responseFlag: "No",
    favorite: false,
    dateFoundRaw: "2026-09-20",
  };
  return [
    { ...base, title: "Staff Platform Engineer", company: "Chronicle", link: "https://jobs.example.test/a", fitScore: 8, status: "Researching" },
    { ...base, title: "Design Systems Lead", company: "Meridian Labs", link: "https://jobs.example.test/b", fitScore: 7, status: "Researching" },
    { ...base, title: "Product Engineer", company: "Kestrel", link: "https://jobs.example.test/c", fitScore: 6, status: "New" },
  ];
}

async function bootBoard(page, { width, height, rows = jobs() }) {
  await page.setViewportSize({ width, height });
  const fence = await installHermeticNetworkFence(page, { baseUrl: app.baseUrl });
  await page.emulateMedia({ reducedMotion: "reduce" });
  expect(await page.evaluate(() => matchMedia("(prefers-reduced-motion: reduce)").matches)).toBe(true);
  await page.addInitScript(() => {
    try {
      localStorage.removeItem("jb_pipelineColumns.v2");
      localStorage.removeItem("jb_pipelineView");
    } catch (_) {
      /* storage unavailable */
    }
  });
  await page.goto(`${app.baseUrl}/?greenfield=1`, { waitUntil: "load" });
  await page.waitForFunction(() => !!(window.JobBoredApp && window.JobBoredApp.core && window.JobBoredApp.core.setPipelineData));
  const seeded = await page.evaluate((rows) => {
    const core = window.JobBoredApp.core;
    const render = window.JobBoredApp.pipelineRender;
    core.setPipelineData(rows);
    if (render && typeof render.renderPipeline === "function") render.renderPipeline();
    const host = core.host;
    if (host && typeof host.revealDashboardShell === "function") host.revealDashboardShell();
    document.body.classList.add("jb-v2");
    // C18 makes Today the default view; these specs exercise the board.
    const flowing = window.JobBoredFlowing;
    if (flowing && flowing.views && typeof flowing.views.show === "function") {
      flowing.views.show("pipeline", { focus: false });
    }
    if (window.JobBoredPipeline && typeof window.JobBoredPipeline.scheduleRender === "function") {
      window.JobBoredPipeline.scheduleRender();
    }
    return core.getPipelineData().length;
  }, rows);
  expect(seeded).toBe(rows.length);
  await expect(page.locator(`${REGION} .pipe-sticker`).first()).toBeVisible({ timeout: 15_000 });
  await page.locator(REGION).scrollIntoViewIfNeeded();
  return fence;
}

test("should open every stage that holds a role at 1440 (TR-09)", async ({ page }) => {
  const fence = await bootBoard(page, { width: 1440, height: 900 });
  const col = (stage) => page.locator(`${REGION} .pipe-col[data-stage="${stage}"]`);
  await expect(col("new")).toHaveAttribute("data-collapsed", "false");
  await expect(col("researching")).toHaveAttribute("data-collapsed", "false");
  await expect(col("applied")).toHaveAttribute("data-collapsed", "true");
  await expect(page.locator(REGION)).toHaveAttribute("data-view", "board");
  expect(fence.unexpectedExternal).toEqual([]);
});

test("should show a readable list under 760 px with a Board toggle (TR-08, MP-09)", async ({ page }) => {
  await bootBoard(page, { width: 375, height: 812 });
  await expect(page.locator(REGION)).toHaveAttribute("data-view", "list");
  const card = page.locator(`${REGION} .pipe-sticker`).first();
  await expect(card).toBeVisible();
  const box = await card.boundingBox();
  expect(box.width, "a phone card must be readable, not 26 px").toBeGreaterThan(280);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow, "no horizontal page scroll at 375").toBeLessThanOrEqual(1);

  // AX-19: the list keeps its 44 px Move target, on a fine pointer too.
  await card.hover();
  const move = await card.locator('[data-action="move-to-stage"]').boundingBox();
  expect(Math.min(move.width, move.height), "the list's Move target is at least 44 px").toBeGreaterThanOrEqual(44);

  await page.locator(`${REGION} [data-pipeline-view="board"]`).click();
  await expect(page.locator(REGION)).toHaveAttribute("data-view", "board");
});

test("should keep the list's 44 px Move target clear of a long title at 375 (AX-19)", async ({ page }) => {
  const rows = jobs();
  rows[0].title = "Senior Staff Platform Reliability and Developer Experience Engineer";
  await bootBoard(page, { width: 375, height: 812, rows });
  await expect(page.locator(REGION)).toHaveAttribute("data-view", "list");
  const card = page.locator(`${REGION} .pipe-sticker`).filter({ hasText: "Senior Staff Platform" }).first();
  await card.scrollIntoViewIfNeeded();
  await card.hover();
  const open = card.locator(".pipe-sticker__open");
  const move = card.locator('[data-action="move-to-stage"]');
  await expect(move).toBeVisible();
  const title = await open.boundingBox();
  const target = await move.boundingBox();
  expect(Math.min(target.width, target.height), "the list's Move target is at least 44 px").toBeGreaterThanOrEqual(44);
  const apart =
    title.x + title.width <= target.x || target.x + target.width <= title.x ||
    title.y + title.height <= target.y || target.y + target.height <= title.y;
  expect(apart, "the Move target must not cover the Open dossier button").toBe(true);

  // Each control is the element under its own centre, and the title is still
  // the element under the end of its last line.
  const under = (locator, fx, fy) => locator.evaluate((el, [x, y]) => {
    const r = el.getBoundingClientRect();
    const top = document.elementFromPoint(r.left + r.width * x, r.top + r.height * y);
    return !!top && (top === el || el.contains(top));
  }, [fx, fy]);
  expect(await under(open, 0.5, 0.5), "Open dossier receives a click at its centre").toBe(true);
  expect(await under(open, 0.97, 0.8), "Open dossier receives a click at the end of its last line").toBe(true);
  expect(await under(move, 0.5, 0.5), "Move receives a click at its centre").toBe(true);

  // The 44 px star sits beside the pencil, not over it: a click anywhere on
  // the pencil edits the role and never toggles the favorite.
  const edit = card.locator(".pipe-sticker__edit");
  const star = card.locator(".pipe-sticker__favorite");
  const pencil = await edit.boundingBox();
  const fav = await star.boundingBox();
  const beside = pencil.x + pencil.width <= fav.x || fav.x + fav.width <= pencil.x;
  expect(beside, "the star must not cover the pencil").toBe(true);
  expect(pencil.x, "the pencil sits right of the Move target").toBeGreaterThanOrEqual(target.x + target.width);
  expect(await under(edit, 0.5, 0.5), "the pencil receives a click at its centre").toBe(true);
  expect(await under(edit, 0.93, 0.5), "the pencil receives a click at its right edge").toBe(true);
  expect(await under(star, 0.07, 0.5), "the star receives a click at its left edge").toBe(true);

  // The stage menu opens from the target; nothing is moved.
  await move.click();
  await expect(move).toHaveAttribute("aria-expanded", "true");
  await page.keyboard.press("Escape");
  await expect(move).toHaveAttribute("aria-expanded", "false");
});

test("should paint the stage menu above the next card (TR-07, AX-02)", async ({ page }) => {
  await bootBoard(page, { width: 1440, height: 900 });
  const first = page.locator(`${REGION} .pipe-col[data-stage="researching"] .pipe-sticker`).first();
  const trigger = first.locator('[data-action="move-to-stage"]');
  await trigger.scrollIntoViewIfNeeded();
  await trigger.click();
  const items = page.locator('.jb-a11y-stage-menu__list:not([hidden]) [role="menuitem"]');
  await expect(items.first()).toBeVisible();
  const count = await items.count();
  for (let i = 0; i < count; i++) {
    const hit = await items.nth(i).evaluate((el) => {
      const r = el.getBoundingClientRect();
      const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      return !!top && (top === el || el.contains(top));
    });
    expect(hit, `menu item ${i} must be the element under its own centre`).toBe(true);
  }
  await page.keyboard.press("Escape");
  await expect(trigger).toHaveAttribute("aria-expanded", "false");
});

test("should give a keyboard-focused card a ring and a real Open dossier button (AX-04, AX-13)", async ({ page }) => {
  await bootBoard(page, { width: 1440, height: 900 });
  const card = page.locator(`${REGION} .pipe-sticker`).first();
  expect(await card.getAttribute("role")).toBeNull();
  const open = card.locator('[data-card-action="open"]');
  await expect(open).toHaveAttribute("aria-label", /^Open dossier: /);
  await open.focus();
  await page.keyboard.press("Shift+Tab");
  await page.keyboard.press("Tab");
  const ring = await open.evaluate((el) => getComputedStyle(el).boxShadow);
  expect(ring, "focus-visible must paint the focus ring").not.toBe("none");
});

/* Conformance pass (mockup frame "The Pipeline view"): a full pipeline. */
function fullPipeline() {
  const base = jobs()[0];
  const row = (title, company, status, extra = {}) => ({
    ...base,
    title,
    company,
    status,
    link: `https://jobs.example.test/${encodeURIComponent(company)}`,
    ...extra,
  });
  return [
    row("Senior Product Designer", "Lumen Labs", "New", {
      location: "Remote (US)", salary: "$170–210k", tags: "Design, Systems, Figma",
      summary: "Shape the <b>design system</b> behind Lumen's scheduling tools, from research to shipped components.",
      fitAssessment: "Strong fit (score: 8/10). Matches: Figma · U.S. design systems. Concerns: none. Application: Easy.",
    }),
    row("Staff Frontend Engineer", "Kestrel", "Researching", { location: "Remote", salary: "$190–240k" }),
    row("Product Engineer", "Juniper Bank", "Applied", { location: "Brooklyn", salary: "$160–200k", appliedDate: "2026-09-19" }),
    row("Frontend Engineer", "Tidewater", "Phone Screen", { location: "Boston, hybrid", salary: "" }),
    row("Design Engineer", "Orbital", "Interviewing", { location: "Remote", salary: "$175–215k" }),
    row("Software Engineer, Payments UI", "Brightline", "Offer", { location: "Seattle", salary: "$175k" }),
    row("Platform Engineer", "Quarry", "Rejected"),
    row("UI Engineer", "Fathom", "Passed"),
    row("Web Engineer", "Ledger", "Expired"),
  ];
}

test("should open all six active stages, scroll them inside the board shell at 1440 and collapse the closed ones into a chip row (C19)", async ({ page }) => {
  await bootBoard(page, { width: 1440, height: 900, rows: fullPipeline() });
  const active = ["new", "researching", "applied", "phone-screen", "interviewing", "offer"];
  for (const stage of active) {
    const col = page.locator(`${REGION} .pipe-board .pipe-col[data-stage="${stage}"]`);
    await expect(col).toHaveAttribute("data-collapsed", "false");
    const box = await col.boundingBox();
    expect(box, `${stage} column renders`).not.toBeNull();
    expect(box.width, `${stage} column keeps its 220 px minimum`).toBeGreaterThanOrEqual(219);
  }
  // Six 220 px tracks are wider than the content area: the board shell
  // scrolls sideways, the page does not, and Offer is reachable in the shell.
  const shell = page.locator(`${REGION} .pipe-shell`);
  const shellBox = await shell.boundingBox();
  expect(shellBox.x + shellBox.width, "the board shell stays inside 1440").toBeLessThanOrEqual(1440);
  await shell.evaluate((el) => { el.scrollLeft = el.scrollWidth; });
  const offer = await page.locator(`${REGION} .pipe-board .pipe-col[data-stage="offer"]`).boundingBox();
  expect(offer.x, "Offer scrolls into the shell").toBeGreaterThanOrEqual(shellBox.x - 1);
  expect(offer.x + offer.width, "Offer ends inside the shell once scrolled").toBeLessThanOrEqual(shellBox.x + shellBox.width + 1);
  await shell.evaluate((el) => { el.scrollLeft = 0; });
  for (const stage of ["rejected", "passed", "expired"]) {
    await expect(page.locator(`${REGION} .pipe-board .pipe-col[data-stage="${stage}"]`)).toHaveCount(0);
  }
  const closed = page.locator(`${REGION} .pipe-closed`);
  await expect(closed).toBeVisible();
  await expect(closed).toContainText("Closed");
  await expect(closed.locator('[data-stage-toggle="rejected"]')).toContainText(/Rejected\s*1/);
  await expect(closed.locator('[data-stage-toggle="passed"]')).toContainText(/Passed\s*1/);
  await expect(closed.locator('[data-stage-toggle="expired"]')).toContainText(/Expired\s*1/);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow, "no horizontal page scroll at 1440").toBeLessThanOrEqual(1);

  // A closed chip opens its roles in place.
  await closed.locator('[data-stage-toggle="rejected"]').click();
  await expect(closed.locator('.pipe-col[data-stage="rejected"] .pipe-sticker')).toBeVisible();
});

test("should rest a card at company, fit, title and one place · pay line (TR-16)", async ({ page }) => {
  for (const size of [{ width: 1440, height: 900 }, { width: 375, height: 812 }]) {
    await bootBoard(page, { ...size, rows: fullPipeline() });
    const card = page.locator(`${REGION} .pipe-sticker[data-stage="applied"]`).first();
    await expect(card).toBeVisible();
    await expect(card.locator(".pipe-sticker__meta")).toHaveText("Brooklyn · $160–200k");
    await expect(card.locator(".pipe-sticker__detail")).toBeHidden();
    await expect(card.locator(".pipe-sticker__salary")).toBeHidden();
    const chips = await card.locator(".pipe-sticker__flag:visible, .jb-applied-age:visible").count();
    expect(chips, "at most one status chip").toBeLessThanOrEqual(1);
    const box = await card.boundingBox();
    // Measured 2026-12-11 (pipeline-card-scan): 135 px at 1440 and 115 px at
    // 375. The old 130 px cap predates the 44 px foot strip that keeps the
    // hover tools off the text; 140 px leaves room for font metrics only.
    expect(box.height, `a resting card is compact at ${size.width}`).toBeLessThanOrEqual(140);
  }
});

test("should keep the hover tools clear of a card's title and facts (pipeline-card-scan)", async ({ page }) => {
  await bootBoard(page, { width: 1440, height: 900, rows: fullPipeline() });
  expect(await page.evaluate(() => matchMedia("(pointer: fine)").matches), "desktop smoke runs on a fine pointer").toBe(true);
  for (const stage of ["new", "applied"]) {
    const card = page.locator(`${REGION} .pipe-sticker[data-stage="${stage}"]`).first();
    await card.scrollIntoViewIfNeeded();
    await card.hover();
    const boxes = await card.evaluate((el) => {
      const rect = (n) => { const r = n.getBoundingClientRect(); return { l: r.left, t: r.top, r: r.right, b: r.bottom, w: r.width, h: r.height }; };
      const visible = (n) => { const r = n.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(n).visibility !== "hidden"; };
      const pick = (sel) => [...el.querySelectorAll(sel)].filter(visible).map((n) => ({ sel, ...rect(n) }));
      return {
        content: pick(".pipe-sticker__role, .pipe-sticker__meta, .pipe-sticker__summary, .pipe-sticker__why, .pipe-sticker__detail > span, .pipe-sticker__triage .jb-btn, .jb-applied-age"),
        tools: pick('.pipe-sticker__edit, .pipe-sticker__favorite, [data-action="move-to-stage"]'),
      };
    });
    expect(boxes.content.length, `${stage} card shows its title and facts`).toBeGreaterThanOrEqual(2);
    expect(boxes.tools.length, `${stage} card shows its tools on hover`).toBeGreaterThanOrEqual(3);
    for (const tool of boxes.tools) {
      for (const c of boxes.content) {
        const overlap = tool.l < c.r && c.l < tool.r && tool.t < c.b && c.t < tool.b;
        expect(overlap, `${stage}: ${tool.sel} must not sit on ${c.sel}`).toBe(false);
      }
    }
  }
});

test("should show a Discovered card's summary as text, why it matched, and Keep / Skip in a 220 px column", async ({ page }) => {
  await bootBoard(page, { width: 1440, height: 900, rows: fullPipeline() });
  const card = page.locator(`${REGION} .pipe-sticker[data-stage="new"]`).first();
  await card.scrollIntoViewIfNeeded();
  const summary = card.locator(".pipe-sticker__summary");
  await expect(summary).toHaveText("Shape the <b>design system</b> behind Lumen's scheduling tools, from research to shipped components.");
  await expect(summary.locator("b")).toHaveCount(0);
  const lines = await summary.evaluate((el) => Math.round(el.getBoundingClientRect().height / parseFloat(getComputedStyle(el).lineHeight)));
  expect(lines, "the summary clamps at two lines").toBeLessThanOrEqual(2);
  await expect(card.locator(".pipe-sticker__why")).toHaveText("Why it matched: Fit 8 · matches Figma, U.S. design systems");
  const keep = card.getByRole("button", { name: /^Keep: Senior Product Designer at Lumen Labs$/ });
  const skip = card.getByRole("button", { name: /^Skip: Senior Product Designer at Lumen Labs$/ });
  await expect(keep).toBeVisible();
  await expect(skip).toBeVisible();
  await expect(keep).toHaveAttribute("aria-keyshortcuts", "K");
  await expect(skip).toHaveAttribute("aria-keyshortcuts", "X");
  const [k, x] = [await keep.boundingBox(), await skip.boundingBox()];
  expect(Math.abs(k.y - x.y), "Keep and Skip stay on one line in a 220 px column").toBeLessThanOrEqual(1);
  await expect(page.locator(`${REGION} .pipe-sticker[data-stage="researching"] .pipe-sticker__triage`)).toHaveCount(0);
});
