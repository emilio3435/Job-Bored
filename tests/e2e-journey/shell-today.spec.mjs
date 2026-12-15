/* global document, window, matchMedia, getComputedStyle, location -- evaluated in the browser page */
/**
 * UX01 lane C — the shell and Today, in a real browser.
 *
 *   C18  Today, Pipeline and Leads are views on the same anchors: one
 *        visible at a time, focus moves to the view you pick, a skip link
 *        is the first Tab stop, the dossier takes focus and gives it back,
 *        and the bar fits a 375 px phone.
 *   C5   "Add job" sits in the top bar, and an empty pipeline shows the
 *        three ways in with real buttons.
 *   C20  Today's rows carry the action that clears them, and each write
 *        reaches the Sheet exactly once.
 *
 * Hermetic: the harness fence answers Google, Sheets and every host path.
 * The Sheet GET is overridden per test with fictional rows.
 */

import { test, expect } from "@playwright/test";
import {
  DISPOSABLE_AUTH,
  PIPELINE_HEADERS,
  installHermeticNetworkFence,
  stageSignedInDisposableAuth,
  startHermeticApp,
} from "../e2e-fixtures/hermetic-harness.mjs";

let app;

test.beforeAll(async () => {
  app = await startHermeticApp();
});

test.afterAll(async () => {
  await app?.close();
});

function localIso(offsetDays) {
  const d = new Date();
  d.setHours(12, 0, 0, 0);
  d.setDate(d.getDate() + offsetDays);
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${d.getFullYear()}-${m}-${day}`;
}

/** One Sheet row in PIPELINE_HEADERS order, from a small field bag. */
function row(fields) {
  const byHeader = {
    "Date Found": fields.found || localIso(-3),
    Title: fields.title,
    Company: fields.company,
    Location: fields.location || "Remote",
    Link: fields.link || `https://jobs.example.test/${fields.company.toLowerCase()}`,
    Source: "Fixture",
    "Fit Score": fields.fit == null ? "" : String(fields.fit),
    Status: fields.status || "New",
    "Applied Date": fields.applied || "",
    "Follow-up Date": fields.followUp || "",
    "Last contact": fields.lastContact || "",
    "Did they reply?": fields.replied || "",
  };
  return PIPELINE_HEADERS.map((h) => byHeader[h] ?? "");
}

const ROWS = [
  row({ title: "Product Engineer", company: "Juniper", status: "Applied",
    applied: localIso(-9), followUp: localIso(-2) }),
  row({ title: "Frontend Engineer", company: "Tidewater", status: "Phone Screen",
    replied: "Yes", lastContact: localIso(-3) }),
  row({ title: "Platform Engineer", company: "Lumen", status: "New", fit: 9 }),
];

/** "R" -> 17: a Sheet column letter as a zero-based index. */
function columnIndex(letters) {
  let n = 0;
  for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

/**
 * Serve `rows` for every Sheet GET and apply every Sheet write, as Sheets
 * does: the verified save (sheets-writeback.js commitRows) reads the row the
 * write echoes back (includeValuesInResponse), or re-reads the Sheet, and
 * keeps what landed. A fake that answered writes but kept serving the old
 * rows would hand the page its own stale values back. Each write is recorded
 * with the cells it set ("R4", "P4"). Registered after the fence, so it
 * takes precedence for sheets.googleapis.com only.
 */
async function serveSheet(page, rows) {
  const writes = [];
  const sheet = [PIPELINE_HEADERS.slice(), ...rows.map((r) => r.slice())];
  /* Write one range's values (null leaves a cell as is); answer the row(s). */
  const apply = (range, values, cells) => {
    const m = /^Pipeline!([A-Z]+)(\d+)(?::([A-Z]+)(\d+))?$/.exec(range);
    if (!m) throw new Error(`unexpected write range ${range}`);
    const col0 = columnIndex(m[1]);
    const row0 = Number(m[2]) - 1;
    const echoed = [];
    (values || []).forEach((vals, dr) => {
      const r = row0 + dr;
      while (sheet.length <= r) sheet.push([]);
      vals.forEach((v, dc) => {
        if (v == null) return;
        const c = col0 + dc;
        while (sheet[r].length <= c) sheet[r].push("");
        sheet[r][c] = String(v);
        cells.push(`${String.fromCharCode(65 + c)}${r + 1}`);
      });
      const last = m[3] ? columnIndex(m[3]) : col0 + vals.length - 1;
      echoed.push(Array.from({ length: last - col0 + 1 }, (_, i) => sheet[r][col0 + i] ?? ""));
    });
    return { range, majorDimension: "ROWS", values: echoed };
  };
  await page.route("https://sheets.googleapis.com/**", async (route) => {
    const req = route.request();
    const url = decodeURIComponent(req.url());
    if (req.method() !== "GET") {
      const cells = [];
      const body = req.postDataJSON() || {};
      let reply;
      if (/values:batchUpdate/.test(url)) {
        const responses = (body.data || []).map((d) => {
          const updatedData = apply(d.range, d.values, cells);
          return { updatedRange: d.range, ...(body.includeValuesInResponse ? { updatedData } : {}) };
        });
        reply = { totalUpdatedCells: cells.length, responses };
      } else {
        const range = body.range || /\/values\/([^?:]+)/.exec(url)[1];
        const updatedData = apply(range, body.values, cells);
        reply = { updatedRange: range, updatedCells: cells.length,
          ...(/includeValuesInResponse=true/.test(url) ? { updatedData } : {}) };
      }
      writes.push({ method: req.method(), url, cells });
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        headers: { "access-control-allow-origin": "*" },
        body: JSON.stringify(reply),
      });
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      headers: { "access-control-allow-origin": "*" },
      body: JSON.stringify({
        range: "Pipeline!A:ZZ",
        majorDimension: "ROWS",
        values: sheet,
      }),
    });
  });
  return writes;
}

/** Every cell the page wrote in `column` ("R"), one entry per write. */
function cellsWritten(writes, column) {
  return writes.flatMap((w) => w.cells).filter((c) => new RegExp(`^${column}\\d+$`).test(c));
}

async function bootSignedIn(page, rows = ROWS) {
  const fence = await installHermeticNetworkFence(page, { baseUrl: app.baseUrl });
  const writes = await serveSheet(page, rows);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await stageSignedInDisposableAuth(page, DISPOSABLE_AUTH);
  await page.goto(`${app.baseUrl}/?jb-v2=1`, { waitUntil: "load" });
  await page.evaluate(async () => {
    await globalThis.CommandCenterUserContent.completeInfraSetup();
    await globalThis.CommandCenterUserContent.completeOnboarding();
  });
  await page.reload({ waitUntil: "load" });
  await expect(page.locator("#dashboard")).toBeVisible();
  expect(await page.evaluate(() => matchMedia("(prefers-reduced-motion: reduce)").matches)).toBe(true);
  return { fence, writes };
}

const MORNING = '[data-region="morning"]';
const TODAY = '[data-region="today"]';
const DAWN = '[data-region="dawn"]';
const PIPELINE = '[data-region="pipeline"]';
const ROLE = '[data-region="role"]';
const READY = '[data-region="morning"] [data-morning-section="ready"]';

test("should open on Today and show one view at a time, moving focus to the view picked", async ({ page }) => {
  const { fence } = await bootSignedIn(page);

  await expect(page.locator(MORNING)).toBeVisible();
  await expect(page.locator(TODAY)).toBeVisible();
  await expect(page.locator(PIPELINE)).toBeHidden();
  await expect(page.locator(ROLE)).toBeHidden();

  /* W2-S4: the six section roots, in reading order. W1-INT registers the
     inbox on the page, so Ready shows in the browser too: it holds Juniper's
     slipped follow-up, which the provider builds from the Sheet rows. */
  await expect(page.locator(MORNING)).toHaveAttribute("data-morning-page-state", "ready");
  expect(await page.$$eval("[data-morning-section]", (els) => els.map((e) => e.getAttribute("data-morning-section"))))
    .toEqual(["changed", "ready", "needs", "fresh", "week", "letgo"]);
  await expect(page.locator(READY)).toBeVisible();
  await expect(page.locator(READY)).toHaveAttribute("data-morning-count", "1");
  await expect(page.locator("h1:visible")).toHaveCount(1);
  await expect(page.locator("h1:visible")).toHaveId("jb-view-morning-title");

  const nav = page.getByRole("navigation", { name: "Views" });
  await expect(nav.getByRole("button", { name: /Today/ })).toHaveAttribute("aria-current", "page");

  await nav.getByRole("button", { name: /Pipeline/ }).click();
  await expect(page.locator(PIPELINE)).toBeVisible();
  await expect(page.locator(TODAY)).toBeHidden();
  await expect(nav.getByRole("button", { name: /Pipeline/ })).toHaveAttribute("aria-current", "page");
  expect(await page.evaluate(() => !!document.activeElement.closest('[data-region="pipeline"]'))).toBe(true);

  await nav.getByRole("button", { name: /Today/ }).click();
  await expect(page.locator(MORNING)).toBeVisible();
  expect(await page.evaluate(() => document.activeElement && document.activeElement.id)).toBe("jb-view-morning-title");
  await nav.getByRole("button", { name: /Pipeline/ }).click();

  /* AX-23: no build tag in any landmark name. */
  const labels = await page.$$eval("[data-region][aria-label]", (els) => els.map((e) => e.getAttribute("aria-label")));
  expect(labels.filter((l) => /\(v2\)/.test(l))).toEqual([]);
  expect(fence.unexpectedExternal).toEqual([]);
});

test("should make Skip to content the first Tab stop, focusing the view without changing it", async ({ page }) => {
  await bootSignedIn(page);
  await page.evaluate(() => document.activeElement && document.activeElement.blur());
  await page.keyboard.press("Tab");
  const focused = page.locator(":focus");
  await expect(focused).toHaveText("Skip to content");
  await page.keyboard.press("Enter");
  await expect(page.locator(TODAY)).toBeVisible();
  await expect(page.locator(PIPELINE)).toBeHidden();
  await expect(page.locator("body")).toHaveAttribute("data-jb-view", "today");
  expect(await page.evaluate(() => !!document.activeElement.closest('[data-region="today"], [data-region="morning"]'))).toBe(true);
});

test("should show Today, Pipeline and Leads as the only tabs, Today first", async ({ page }) => {
  await bootSignedIn(page);
  const pills = page.getByRole("navigation", { name: "Views" }).getByRole("button");
  await expect(pills).toHaveText(["Today", "Pipeline", "Leads"]);
  await expect(pills.first()).toHaveAttribute("data-nav-rank", "primary");
  await expect(pills.nth(1)).toHaveAttribute("data-nav-rank", "secondary");
  await expect(pills.nth(2)).toHaveAttribute("data-nav-rank", "secondary");
});

test("should open the dossier as a view, focus its heading, and hand focus back on close", async ({ page }) => {
  await bootSignedIn(page);
  await page.getByRole("navigation", { name: "Views" }).getByRole("button", { name: /Pipeline/ }).click();

  /* The board may start with the Discovered column collapsed (C19 is lane
     D's); open it the way a user would when it is. */
  const expand = page.getByRole("button", { name: "Expand Discovered" });
  if (await expand.count()) await expand.click();
  const card = page.locator('.pipe-sticker[data-stable-key="2"]');
  await expect(card).toBeVisible();
  await card.click();

  await expect(page.locator(ROLE)).toBeVisible();
  await expect(page.locator(PIPELINE)).toBeHidden();
  await expect.poll(() => page.evaluate(() => document.activeElement.className)).toContain("case__title-h");
  /* W2-S3: the dossier is shown over the view it came from. */
  await expect(page.locator("body")).toHaveAttribute("data-jb-view-origin", "pipeline");
  await expect(page.getByRole("navigation", { name: "Views" }).getByRole("button", { name: /Pipeline/ }))
    .toHaveAttribute("aria-current", "page");

  await page.locator(ROLE).getByRole("button", { name: "Close this role" }).click();
  await expect(page.locator(PIPELINE)).toBeVisible();
  await expect(page.locator(ROLE)).toBeHidden();
  await expect
    .poll(() => page.evaluate(() => {
      const sticker = document.activeElement.closest(".pipe-sticker");
      return sticker ? sticker.getAttribute("data-stable-key") : null;
    }))
    .toBe("2");
});

test("should put Add job in the top bar and open the link intake from any view", async ({ page }) => {
  await bootSignedIn(page);
  await expect(page.locator(TODAY)).toBeVisible();
  const add = page.locator(".page-top").getByRole("button", { name: "Add job" });
  await expect(add).toBeVisible();
  await add.click();
  await expect(page.locator(PIPELINE)).toBeVisible();
  await expect(page.locator("[data-pipeline-url-modal]")).toBeVisible();
});

test("should open the manual entry, warned, when the top-bar link intake cannot open (C5)", async ({ page }) => {
  await bootSignedIn(page);
  /* The link path fails: the pipeline's URL dialog is not in the page. Wait for the board to have
     drawn it first; removed before that, it is drawn afterwards and the link path works. */
  await expect(page.locator(`${PIPELINE} [data-pipeline-url-modal]`)).toBeAttached();
  await page.evaluate(() => {
    document.querySelectorAll("[data-pipeline-url-modal]").forEach((n) => n.remove());
  });
  await page.locator(".page-top").getByRole("button", { name: "Add job" }).click();
  await expect(page.locator("#ingestManualModal")).toBeVisible();
  await expect(page.locator("#ingestManualModalBanner")).toBeVisible();
  await expect(page.locator("#ingestManualModalBannerText")).not.toHaveText("");
});

test("should give an empty pipeline the three ways in, each a real button", async ({ page }) => {
  await bootSignedIn(page, []);
  const today = page.locator(TODAY);
  await expect(today.getByRole("button", { name: "Paste a link" })).toBeVisible();
  await expect(today.getByRole("button", { name: "Add by hand" })).toBeVisible();
  await expect(today.getByRole("button", { name: "Find jobs" })).toBeVisible();
  await expect(today).not.toContainText("Nothing is waiting on you today.");

  await today.getByRole("button", { name: "Paste a link" }).click();
  await expect(page.locator("[data-pipeline-url-modal]")).toBeVisible();
});

test("should hand a slipped follow-up to Ready and clear it with one Done, writing each cell once", async ({ page }) => {
  const { writes } = await bootSignedIn(page);
  const today = page.locator(TODAY);
  const ready = page.locator(READY);
  await expect(today.getByRole("heading", { name: "You owe an answer" })).toBeVisible();
  /* W1-INT (PLAN C-4): the inbox owns a slipped follow-up. It is drawn once,
     in Ready, and Today points there instead of banding it again. */
  await expect(today.getByRole("heading", { name: "Follow-up slipped" })).toHaveCount(0);
  await expect(today.locator('[data-morning-pointer="follow-up"]')).toHaveText("1 follow-up in Ready for your approval");
  // W2-S2: an untouched role is the Brief's fresh card, not a Today band.
  await expect(today.getByRole("heading", { name: "Worth a look" })).toHaveCount(0);
  const fresh = page.locator(DAWN).locator('[data-morning-section="fresh"]');
  await expect(fresh.getByRole("heading", { name: /Apply while it.s fresh/ })).toBeVisible();
  await expect(fresh.locator('[data-morning-owner="fresh"]', { hasText: "Lumen" })).toHaveCount(1);

  const juniper = ready.locator('[data-morning-owner="ready"]', { hasText: "Juniper" });
  await expect(juniper).toContainText("Follow-up slipped");
  await expect(juniper).toContainText("Nothing is sent.");
  await juniper.getByRole("button", { name: "Done" }).click();

  await expect(ready.locator('[data-morning-owner="ready"]', { hasText: "Juniper" })).toHaveCount(0);
  const rWrites = cellsWritten(writes, "R");
  const pWrites = cellsWritten(writes, "P");
  expect(rWrites.length, "Last contact is written once").toBe(1);
  expect(pWrites.length, "Follow-up Date is written once").toBe(1);

  const tidewater = today.locator('[data-today-reason="reply"]', { hasText: "Tidewater" });
  await expect(tidewater.getByRole("button", { name: "Mark answered" })).toBeVisible();
  await tidewater.getByRole("button", { name: "Mark answered" }).click();
  await expect(today.locator('[data-today-reason="reply"]', { hasText: "Tidewater" })).toHaveCount(0);
});

test("should reach every quiet application from the home page and draw no role twice", async ({ page }) => {
  const quiet = Array.from({ length: 9 }, (_, i) => row({
    title: `Quiet role ${i}`, company: `Quietco ${i}`, status: "Applied", applied: localIso(-(10 + i)),
  }));
  await bootSignedIn(page, [...quiet, ...ROWS]);
  const today = page.locator(TODAY);
  /* Nine quiet roles and Tidewater's reply; Juniper's slipped follow-up is
     Ready's (W1-INT), so it is counted there and not here. */
  await expect(today).toHaveAttribute("data-morning-count", "10");
  await expect(page.locator(READY)).toHaveAttribute("data-morning-count", "1");
  await today.locator('[data-morning-more="needs"]').click();
  for (let i = 0; i < 9; i += 1) {
    await expect(today.locator('[data-morning-owner="needs"]', { hasText: `Quietco ${i}` })).toHaveCount(1);
  }
  const roles = await page.locator(`${READY} [data-morning-card], ${TODAY} [data-morning-card], ${DAWN} [data-morning-card]`)
    .evaluateAll((els) => els.map((el) => el.getAttribute("data-morning-role")).filter(Boolean));
  expect(roles.length).toBeGreaterThan(9);
  expect(roles.filter((k, i) => roles.indexOf(k) !== i), "no data-morning-role occurs twice").toEqual([]);
});

test("should keep the bar usable at 375: views on screen, account whole, More menu closes on Escape", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await bootSignedIn(page);

  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow, "no sideways page scroll").toBeLessThanOrEqual(0);

  const nav = page.getByRole("navigation", { name: "Views" });
  await expect(nav.getByRole("button", { name: /Pipeline/ })).toBeVisible();

  const account = page.locator("#authSection");
  const box = await account.boundingBox();
  expect(box, "the account control is on screen").not.toBeNull();
  expect(box.x + box.width).toBeLessThanOrEqual(375);

  const more = page.getByRole("button", { name: "More actions" });
  await more.click();
  await expect(more).toHaveAttribute("aria-expanded", "true");
  await expect(page.locator("#jb-page-top-more #sheetLink")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(more).toHaveAttribute("aria-expanded", "false");
  await expect(more).toBeFocused();

  /* TR-21: no "0" badge — a hidden expired-review button is not drawn. */
  const expiredDisplay = await page.evaluate(() => {
    const b = document.getElementById("expiredReviewBtn");
    return b && b.hidden ? getComputedStyle(b).display : "n/a";
  });
  expect(["none", "n/a"]).toContain(expiredDisplay);
});

/* ---- fix round 1: review findings ---- */

async function openPipelineCard(page, key) {
  await page.getByRole("navigation", { name: "Views" }).getByRole("button", { name: /Pipeline/ }).click();
  const expand = page.getByRole("button", { name: "Expand Discovered" });
  if (await expand.count()) await expand.click();
  const card = page.locator(`.pipe-sticker[data-stable-key="${key}"]`);
  await expect(card).toBeVisible();
  return card;
}

test("should keep focus in the title input when the card pencil opens the dossier", async ({ page }) => {
  await bootSignedIn(page);
  const card = await openPipelineCard(page, "2");
  await card.hover();
  await card.locator('[data-card-action="edit-open"]').click();
  await expect(page.locator(ROLE)).toBeVisible();
  const title = page.locator(`${ROLE} [data-action="edit-field"][data-field="title"]`);
  await expect(title).toBeFocused();
  /* focusHeading used to run a tick later and steal focus; wait past it. */
  await page.evaluate(() => new Promise((r) => setTimeout(r, 50)));
  await expect(title).toBeFocused();
});

test("should close the role when a tab leaves the dossier, and show it again when reopened", async ({ page }) => {
  await bootSignedIn(page);
  const nav = page.getByRole("navigation", { name: "Views" });
  const card = await openPipelineCard(page, "2");
  await card.click();
  await expect(page.locator(ROLE)).toBeVisible();

  /* Leaving by a tab closes the role: the hash no longer names it. */
  await nav.getByRole("button", { name: /Pipeline/ }).click();
  await expect(page.locator(ROLE)).toBeHidden();
  await expect.poll(() => page.evaluate(() => location.hash)).not.toContain("role=");
  await card.click();
  await expect(page.locator(ROLE)).toBeVisible();
  await expect(page.locator(PIPELINE)).toBeHidden();
  await expect(nav.getByRole("button", { name: /Pipeline/ })).toHaveAttribute("aria-current", "page");

  /* Another tab closes it too and opens that view; opening from code there
     makes that view the origin. */
  await nav.getByRole("button", { name: /Today/ }).click();
  await expect(page.locator(ROLE)).toBeHidden();
  await expect.poll(() => page.evaluate(() => location.hash)).not.toContain("role=");
  await page.evaluate(() => window.JobBoredFlowing.openRole.set("2"));
  await expect(page.locator(ROLE)).toBeVisible();
  await expect(nav.getByRole("button", { name: /Today/ })).toHaveAttribute("aria-current", "page");
  await expect(page.locator("body")).toHaveAttribute("data-jb-view-origin", "today");
  await expect(nav.getByRole("button", { name: /Dossier/ })).toHaveCount(0);
});

/* The Brief's loading and failed case moved to morning-page.spec.mjs (W2-S6),
   where it asserts the page states: an empty, loaded pipeline is first-run
   now and the Brief draws nothing of its own there. */

test("should move a snoozed reply with no Last contact out of You owe an answer", async ({ page }) => {
  const { writes } = await bootSignedIn(page, [
    row({ title: "Frontend Engineer", company: "Tidewater", status: "Applied", replied: "Yes" }),
  ]);
  const today = page.locator(TODAY);
  const tidewater = today.locator('[data-today-reason="reply"]', { hasText: "Tidewater" });
  await expect(tidewater).toBeVisible();
  await tidewater.getByRole("button", { name: "Snooze" }).click();
  await today.getByRole("button", { name: /In 2 days/ }).click();
  await expect.poll(() => writes.filter((w) => /Pipeline!P\d+/.test(w.url)).length).toBe(1);
  await expect(today.locator('[data-today-reason="reply"]', { hasText: "Tidewater" })).toHaveCount(0);
});

test("should focus the pipeline search on Cmd/Ctrl+K from the Today and Dossier views", async ({ page }) => {
  await bootSignedIn(page);
  const search = page.locator(`${PIPELINE} [data-pipeline-search]`);
  const nav = page.getByRole("navigation", { name: "Views" });

  /* From Today, where the dashboard opens. */
  await expect(page.locator(TODAY)).toBeVisible();
  await page.keyboard.press("ControlOrMeta+k");
  await expect(page.locator(PIPELINE)).toBeVisible();
  await expect(page.locator(TODAY)).toBeHidden();
  await expect(nav.getByRole("button", { name: /Pipeline/ })).toHaveAttribute("aria-current", "page");
  await expect(search).toBeFocused();

  /* From the Dossier view. */
  const card = await openPipelineCard(page, "2");
  await card.click();
  await expect(page.locator(ROLE)).toBeVisible();
  await page.keyboard.press("ControlOrMeta+k");
  await expect(page.locator(PIPELINE)).toBeVisible();
  await expect(page.locator(ROLE)).toBeHidden();
  await expect(search).toBeFocused();
});

/* ---- W2-S3: the dossier opens in place ---- */

/** Seven roles waiting on a reply, so Today is taller than a short window. */
const MANY_REPLIES = ["Alder", "Birch", "Cedar", "Dogwood", "Elm", "Fir", "Ginkgo"].map((company) =>
  row({ title: "Support Engineer", company, status: "Phone Screen", replied: "Yes", lastContact: localIso(-2) }));

test("should return from a Today-opened dossier to the same scroll position and button", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 520 });
  await bootSignedIn(page, MANY_REPLIES);
  const today = page.locator(TODAY);
  await expect(today.getByRole("button", { name: "Open and reply" })).toHaveCount(7);
  await page.evaluate(() => window.scrollTo({ top: 600, behavior: "instant" }));
  const y0 = await page.evaluate(() => window.scrollY);
  expect(y0, "Today is tall enough to scroll 600px").toBeGreaterThan(590);

  /* The first "Open and reply" fully on screen below the bar. */
  const key = await page.evaluate(() => {
    const top = document.querySelector(".page-top").getBoundingClientRect().bottom;
    const btns = [...document.querySelectorAll('[data-region="today"] [data-today-action="open-role"]')];
    const btn = btns.find((b) => { const r = b.getBoundingClientRect(); return r.top >= top && r.bottom <= window.innerHeight; });
    return btn ? btn.getAttribute("data-today-key") : null;
  });
  expect(key, "a visible Open and reply").not.toBeNull();
  const opener = today.locator(`[data-today-action="open-role"][data-today-key="${key}"]`);
  /* Playwright may nudge the page a few pixels to click; the position to
     come back to is the one the owner pressed at. */
  await page.evaluate(() => {
    document.addEventListener("pointerdown", () => { window.__jbYAtPress = window.scrollY; }, { capture: true, once: true });
  });
  await opener.click();
  await expect(page.locator(ROLE)).toBeVisible();
  await expect(page.locator("body")).toHaveAttribute("data-jb-view-origin", "today");
  const yAtPress = await page.evaluate(() => window.__jbYAtPress);
  expect(yAtPress, "opened from well down the page").toBeGreaterThan(500);

  await page.locator(ROLE).getByRole("button", { name: "Close this role" }).click();
  await expect(today).toBeVisible();
  await expect(opener).toBeFocused();
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThanOrEqual(yAtPress - 2);
  expect(Math.abs((await page.evaluate(() => window.scrollY)) - yAtPress)).toBeLessThanOrEqual(2);
});

test("should close the dossier on Escape from its heading, but not from a text field", async ({ page }) => {
  await bootSignedIn(page);
  const card = await openPipelineCard(page, "2");
  await card.click();
  await expect(page.locator(ROLE)).toBeVisible();

  const title = page.locator(`${ROLE} [data-action="edit-field"][data-field="title"]`);
  await title.focus();
  await page.keyboard.press("Escape");
  await expect(page.locator(ROLE)).toBeVisible();

  await page.locator(`${ROLE} .case__title-h`).focus();
  await page.keyboard.press("Escape");
  await expect(page.locator(ROLE)).toBeHidden();
  await expect(page.locator(PIPELINE)).toBeVisible();
  await expect.poll(() => page.evaluate(() => location.hash)).not.toContain("role=");
  await expect
    .poll(() => page.evaluate(() => document.activeElement.closest(".pipe-sticker")?.getAttribute("data-stable-key") ?? null))
    .toBe("2");
});

test("should close the dossier on browser Back and restore the view and focus", async ({ page }) => {
  await bootSignedIn(page);
  const card = await openPipelineCard(page, "2");
  await card.click();
  await expect(page.locator(ROLE)).toBeVisible();
  await page.goBack();
  await expect(page.locator(ROLE)).toBeHidden();
  await expect(page.locator(PIPELINE)).toBeVisible();
  await expect(page.locator("#dashboard")).toBeVisible();
  await expect
    .poll(() => page.evaluate(() => document.activeElement.closest(".pipe-sticker")?.getAttribute("data-stable-key") ?? null))
    .toBe("2");
});

test("should land a closed deep-linked dossier on the top of Today", async ({ page }) => {
  await bootSignedIn(page);
  await page.goto(`${app.baseUrl}/?jb-v2=1#role=2`, { waitUntil: "load" });
  await page.reload({ waitUntil: "load" });
  await expect(page.locator(ROLE)).toBeVisible();
  await expect(page.locator("body")).toHaveAttribute("data-jb-view-origin", "today");
  await page.locator(ROLE).getByRole("button", { name: "Close this role" }).click();
  await expect(page.locator(TODAY)).toBeVisible();
  await expect(page.locator(PIPELINE)).toBeHidden();
  expect(await page.evaluate(() => window.scrollY)).toBe(0);
  await expect
    .poll(() => page.evaluate(() => !!document.activeElement.closest('[data-region="today"], [data-region="morning"]')))
    .toBe(true);
});
