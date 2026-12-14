/* global document, window, CustomEvent, getComputedStyle -- evaluated in the browser page */
/**
 * W2-S6 — the morning page in a real browser: its page states (ready,
 * first-run, loading, failed), the narrow layout, and the keyboard and
 * heading checks of W2 3.12. Also the wave-2 screenshot fixes: the sync bar
 * heads the page instead of sitting between Ready and Needs, the Brief's
 * goals card is "This week" (UX Today take A), and every button group has at most
 * one solid primary.
 *
 * Hermetic: the harness fence answers Google, Sheets and every host path;
 * the Sheet GET is served per test with fictional rows. The inbox is a
 * small provider shaped like W1's, registered in the page after boot.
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

function row(fields) {
  const byHeader = {
    "Date Found": fields.found || localIso(-3),
    Title: fields.title,
    Company: fields.company,
    Location: "Remote",
    Link: `https://jobs.example.test/${fields.company.toLowerCase()}`,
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

/* Every section has something: a follow-up (Ready), a reply (needs), two
   fresh roles, a cold application (let go). */
const ROWS = [
  row({ title: "Product Engineer", company: "Juniper", status: "Applied", applied: localIso(-9), followUp: localIso(-2) }),
  row({ title: "Frontend Engineer", company: "Tidewater", status: "Phone Screen", replied: "Yes", lastContact: localIso(-3) }),
  row({ title: "Platform Engineer", company: "Lumen", status: "New", fit: 9 }),
  row({ title: "Data Engineer", company: "Corvid", status: "New", fit: 8 }),
  row({ title: "Support Lead", company: "Halcyon", status: "Applied", applied: localIso(-70) }),
];

async function serveSheet(page, rows) {
  await page.route("https://sheets.googleapis.com/**", async (route) => {
    if (route.request().method() !== "GET") {
      await route.fulfill({ status: 200, contentType: "application/json", headers: { "access-control-allow-origin": "*" }, body: "{}" });
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      headers: { "access-control-allow-origin": "*" },
      body: JSON.stringify({ range: "Pipeline!A:ZZ", majorDimension: "ROWS", values: [PIPELINE_HEADERS, ...rows] }),
    });
  });
}

async function bootSignedIn(page, rows = ROWS) {
  const fence = await installHermeticNetworkFence(page, { baseUrl: app.baseUrl });
  await serveSheet(page, rows);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await stageSignedInDisposableAuth(page, DISPOSABLE_AUTH);
  await page.goto(`${app.baseUrl}/?jb-v2=1`, { waitUntil: "load" });
  await page.evaluate(async () => {
    await globalThis.CommandCenterUserContent.completeInfraSetup();
    await globalThis.CommandCenterUserContent.completeOnboarding();
  });
  await page.reload({ waitUntil: "load" });
  await expect(page.locator("#dashboard")).toBeVisible();
  return { fence };
}

/**
 * A provider shaped like W1's (PLAN 4.1): one application ready to review
 * (on Lumen) and one follow-up (on Juniper). Edit opens the role the way
 * W1's provider does. Nothing is written anywhere.
 */
async function registerInbox(page) {
  await page.evaluate(() => {
    const rows = window.JobBored.getPipelineJobs();
    const sid = window.JobBored.getSheetId();
    const wf = window.JBRoleWorkflow;
    const idOf = (i) => (wf && typeof wf.roleIdFor === "function" ? wf.roleIdFor(rows[i]) : "") || `r${i}`;
    const indexOf = (company) => rows.findIndex((r) => r.company === company);
    const now = new Date().toISOString();
    const items = [
      { id: "app-lumen", kind: "application", state: "ready", sheetId: sid, roleId: idOf(indexOf("Lumen")),
        title: "Platform Engineer", company: "Lumen", summary: "Résumé and cover letter are drafted.", createdAt: now,
        verbs: ["approve", "edit", "skip"], approveLabel: "Review",
        approveEffect: "Opens Application prep, where you check the form yourself. Nothing is sent to the employer.",
        editTab: "drafts", sends: false },
      { id: "fu-juniper", kind: "follow-up", state: "ready", sheetId: sid, roleId: idOf(indexOf("Juniper")),
        title: "Product Engineer", company: "Juniper", summary: "Your follow-up is two days late.", createdAt: now,
        verbs: ["approve", "skip"], approveLabel: "Done",
        approveEffect: "Saves today as your last contact in your Sheet. Nothing is sent.", sends: false },
    ];
    window.JobBoredInbox = {
      version: 1,
      getState: () => ({ status: "ready", updatedAt: now, items: items.map((x) => ({ ...x })) }),
      refresh: () => Promise.resolve(),
      act: (id, verb) => {
        if (verb === "edit") {
          const key = String(indexOf(id === "app-lumen" ? "Lumen" : "Juniper"));
          window.JobBoredFlowing.openRole.set(key);
        }
        return Promise.resolve({ ok: true });
      },
    };
    document.dispatchEvent(new CustomEvent("jb:inbox:changed"));
  });
  await expect(page.locator('[data-morning-section="ready"] [data-morning-card]')).toHaveCount(2);
}

const MORNING = '[data-region="morning"]';
const TODAY = '[data-region="today"]';
const DAWN = '[data-region="dawn"]';
const ROLE = '[data-region="role"]';

/** Visible headings in DOM order, as levels. */
function headingLevels(page) {
  return page.evaluate(() => [...document.querySelectorAll("h1, h2, h3, h4, h5, h6")]
    .filter((h) => h.getClientRects().length > 0)
    .map((h) => ({ level: Number(h.tagName.slice(1)), text: h.textContent.trim().slice(0, 40) })));
}

function expectNoSkippedLevel(levels) {
  expect(levels.filter((h) => h.level === 1)).toHaveLength(1);
  expect(levels[0].level).toBe(1);
  for (let i = 1; i < levels.length; i++) {
    expect(levels[i].level, `${levels[i - 1].text} (h${levels[i - 1].level}) then ${levels[i].text}`)
      .toBeLessThanOrEqual(levels[i - 1].level + 1);
  }
}

test("should render a seeded pipeline as page state ready, six sections in order, no role twice, head counts true", async ({ page }) => {
  const { fence } = await bootSignedIn(page);
  await registerInbox(page);
  await expect(page.locator(MORNING)).toHaveAttribute("data-morning-page-state", "ready");

  expect(await page.$$eval("[data-morning-section]", (els) => els.map((e) => e.getAttribute("data-morning-section"))))
    .toEqual(["changed", "ready", "needs", "fresh", "week", "letgo"]);

  const roles = await page.$$eval("[data-morning-card]", (els) => els.map((e) => e.getAttribute("data-morning-role")).filter(Boolean));
  expect(roles.length).toBeGreaterThan(3);
  expect(new Set(roles).size, `roles drawn: ${roles.join(",")}`).toBe(roles.length);

  const jumps = await page.$$eval(".morning-head [data-morning-jump]", (els) => els.map((e) => ({
    section: e.getAttribute("data-morning-jump"),
    n: (e.textContent.match(/\d+/) || [""])[0],
    count: document.querySelector(`[data-morning-section="${e.getAttribute("data-morning-jump")}"]`).getAttribute("data-morning-count"),
  })));
  expect(jumps.map((j) => j.section)).toEqual(["ready", "needs", "fresh"]);
  for (const j of jumps) expect(j.n, j.section).toBe(j.count);
  expect(fence.unexpectedExternal).toEqual([]);
});

test("should draw a follow-up card's headline once and give every card its own verbs with one solid primary", async ({ page }) => {
  await bootSignedIn(page);
  await registerInbox(page);
  const followUp = page.locator('[data-morning-card][data-morning-item="fu-juniper"]');
  await expect(followUp.getByText("Your follow-up is two days late.")).toHaveCount(1);
  await expect(followUp.locator("[data-morning-urgent]")).toHaveCount(0);
  /* Nor anywhere else on the home page (the board in Pipeline keeps its own). */
  await expect(page.locator(`${MORNING}, ${TODAY}, ${DAWN}`).getByText(/Follow-up slipped/)).toHaveCount(0);
  const app = page.locator('[data-morning-card][data-morning-item="app-lumen"] .morning-card__acts button');
  await expect(app).toHaveText(["Review", "Edit", "Skip"]);
  for (const card of await page.locator('[data-morning-section="ready"] [data-morning-card]').all()) {
    await expect(card.locator(".jb-btn--primary")).toHaveCount(1);
  }
});

test("should head the page with the sync bar, not put it between Ready and Needs", async ({ page }) => {
  await bootSignedIn(page);
  await registerInbox(page);
  await expect(page.locator("#jbSyncBar")).toBeVisible();
  const order = await page.evaluate(() => [...document.querySelectorAll("#jbSyncBar, [data-region='morning'], [data-region='today'], [data-region='dawn']")]
    .map((n) => n.id || n.getAttribute("data-region")));
  expect(order).toEqual(["jbSyncBar", "region-morning", "region-today", "region-dawn"]);
  /* Above the date, and nothing of Ready or Needs between them. */
  const boxes = await page.evaluate(() => ({
    bar: document.querySelector("#jbSyncBar").getBoundingClientRect().bottom,
    h1: document.querySelector("#jb-view-morning-title").getBoundingClientRect().top,
  }));
  expect(boxes.bar).toBeLessThanOrEqual(boxes.h1);
  await expect(page.locator("#jbSyncBar").getByRole("button", { name: "Refresh from your Google Sheet" })).toBeVisible();
});

/* UX Today take A: the goals and the week's counts are one "This week" tile. */
test("should title the Brief's goals card \"This week\" and keep one solid primary per group", async ({ page }) => {
  await bootSignedIn(page);
  await registerInbox(page);
  await expect(page.locator("#morning-section-week-title")).toHaveText("This week");
  await expect(page.locator(DAWN).getByRole("heading", { name: "Your week", exact: true })).toHaveCount(0);

  /* "Solid" is what the owner sees: a filled background in the action
     colour. Measured, so a class rename cannot hide a second one. */
  const groups = await page.evaluate(() => {
    const addJob = document.querySelector('.page-top [data-v2-action="add-job"]');
    const solid = addJob ? getComputedStyle(addJob).backgroundColor : "";
    const sel = ".page-top__actions, .morning-head, .morning-changed, .morning-card__acts, [data-region='today'] .today-item, .brief-lead__actions-primary, .brief-letgo__acts";
    return {
      solid,
      groups: [...document.querySelectorAll(sel)].filter((g) => g.getClientRects().length).map((g) => ({
        group: g.className.split(" ")[0],
        solids: [...g.querySelectorAll("button, a")]
          .filter((b) => b.getClientRects().length && getComputedStyle(b).backgroundColor === solid)
          .map((b) => b.textContent.trim()),
      })),
    };
  });
  expect(groups.solid, "the top bar's Add job is the solid reference").not.toBe("");
  expect(groups.groups.length).toBeGreaterThan(4);
  for (const g of groups.groups) expect(g.solids.length, `${g.group}: ${g.solids.join(", ")}`).toBeLessThanOrEqual(1);
  const head = groups.groups.filter((g) => g.group === "morning-head" || g.group === "morning-changed");
  for (const g of head) expect(g.solids, "the head's jumps are quiet").toEqual([]);
});

test("should make an empty pipeline first-run, with exactly three add-a-role buttons on the page", async ({ page }) => {
  await bootSignedIn(page, []);
  await expect(page.locator(MORNING)).toHaveAttribute("data-morning-page-state", "first-run");
  await expect(page.locator("[data-morning-summary]")).toHaveText("Your pipeline is empty.");
  const adds = page.locator(`${MORNING}, ${TODAY}, ${DAWN}`).locator("[data-today-empty], [data-brief-empty]");
  await expect(adds).toHaveCount(3);
  await expect(page.locator(TODAY).getByRole("button", { name: "Paste a link" })).toBeVisible();
  await expect(page.locator(TODAY).getByRole("button", { name: "Add by hand" })).toBeVisible();
  await expect(page.locator(TODAY).getByRole("button", { name: "Find jobs" })).toBeVisible();
  for (const id of ["changed", "fresh", "week"]) {
    await expect(page.locator(`[data-morning-section="${id}"]`)).toBeHidden();
  }
  await expect(page.locator('[data-morning-section="letgo"]')).toHaveCount(0);
  await expect(page.locator(DAWN)).toBeHidden();
  expectNoSkippedLevel(await headingLevels(page));
});

test("should follow loading and a failed read with no rows: no empty claims, no digits in the head", async ({ page }) => {
  await bootSignedIn(page, []);
  const summary = page.locator("[data-morning-summary]");

  await page.evaluate(() => document.dispatchEvent(new CustomEvent("jb:data:loading")));
  await expect(page.locator(MORNING)).toHaveAttribute("data-morning-page-state", "loading");
  await expect(summary).toHaveText("Loading your pipeline…");
  await expect(page.locator(DAWN)).toContainText("Loading your pipeline");
  await expect(page.locator(DAWN).locator("[data-brief-empty]")).toHaveCount(0);
  await expect(page.locator("body")).not.toContainText("No untouched roles waiting.");
  await expect(page.locator("body")).not.toContainText("Nothing is waiting on you today.");
  await expect(summary).not.toHaveText(/\d/);

  await page.evaluate(() => document.dispatchEvent(new CustomEvent("jb:data:load-failed")));
  await expect(page.locator(MORNING)).toHaveAttribute("data-morning-page-state", "failed");
  await expect(summary).toHaveText("Your pipeline didn't load.");
  await expect(page.locator(DAWN)).toContainText("didn't load");
  await expect(page.locator(DAWN).locator("[data-brief-empty]")).toHaveCount(0);
  await expect(page.locator("body")).not.toContainText("No untouched roles waiting.");
  await expect(page.locator("body")).not.toContainText("Nothing is waiting on you today.");
  await expect(summary).not.toHaveText(/\d/);
  await expect(page.locator('[data-morning-section="changed"]')).toBeHidden();

  /* A later good read of the same empty Sheet is first-run again. */
  await page.evaluate(() => document.dispatchEvent(new CustomEvent("jb:data:loaded")));
  await expect(page.locator(MORNING)).toHaveAttribute("data-morning-page-state", "first-run");
});

for (const vp of [{ width: 375, height: 812 }, { width: 360, height: 740 }]) {
  test(`should fit ${vp.width} by ${vp.height} with no sideways scroll and every button at least 44px tall`, async ({ page }) => {
    await page.setViewportSize(vp);
    await bootSignedIn(page);
    await registerInbox(page);
    await expect(page.locator(MORNING)).toHaveAttribute("data-morning-page-state", "ready");
    const facts = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
      short: [...document.querySelectorAll("[data-region='morning'] button, [data-region='today'] button, [data-region='dawn'] button")]
        .filter((b) => b.getClientRects().length && b.getBoundingClientRect().height < 44)
        .map((b) => `${(b.textContent.trim() || b.getAttribute("aria-label") || "?").slice(0, 30)} ${Math.round(b.getBoundingClientRect().height)}px`),
    }));
    expect(facts.scrollWidth).toBeLessThanOrEqual(facts.innerWidth);
    expect(facts.short).toEqual([]);
  });
}

test("should reach the first card action by keyboard from the skip link, and return focus after a role closes", async ({ page }) => {
  await bootSignedIn(page);
  await registerInbox(page);
  await page.evaluate(() => document.activeElement && document.activeElement.blur());
  await page.keyboard.press("Tab");
  await expect(page.locator(":focus")).toHaveText("Skip to content");
  await page.keyboard.press("Enter");

  const firstAction = page.locator('[data-morning-section="ready"] [data-morning-card]').first().locator("[data-morning-action]").first();
  let reached = false;
  const path = [];
  for (let i = 0; i < 25 && !reached; i++) {
    await page.keyboard.press("Tab");
    path.push(await page.evaluate(() => (document.activeElement.textContent || "").trim().slice(0, 24)));
    reached = await firstAction.evaluate((b) => b === document.activeElement);
  }
  expect(reached, `Tab path: ${path.join(" | ")}`).toBe(true);
  await expect(firstAction).toHaveText("Review");

  /* Edit, by keyboard: the dossier takes focus; Escape from its heading
     brings focus back to the same Edit button. */
  await page.keyboard.press("Tab");
  const edit = page.locator('[data-morning-action="edit"][data-morning-item="app-lumen"]');
  await expect(edit).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.locator(ROLE)).toBeVisible();
  await expect(page.locator("body")).toHaveAttribute("data-jb-view-origin", "today");
  await expect.poll(() => page.evaluate(() => document.activeElement.className)).toContain("case__title-h");
  await page.keyboard.press("Escape");
  await expect(page.locator(ROLE)).toBeHidden();
  await expect(edit).toBeFocused();
});

test("should have one h1 and skip no heading level on a seeded page", async ({ page }) => {
  await bootSignedIn(page);
  await registerInbox(page);
  await expect(page.locator(MORNING)).toHaveAttribute("data-morning-page-state", "ready");
  const levels = await headingLevels(page);
  expectNoSkippedLevel(levels);
  /* Every section is a region landmark named by its h2. */
  const unnamed = await page.$$eval("[data-morning-section]:not([hidden])", (els) => els
    .filter((s) => !document.getElementById(s.getAttribute("aria-labelledby") || "")).map((s) => s.getAttribute("data-morning-section")));
  expect(unnamed).toEqual([]);
});

/* ux-today-B4 (UX Today take A review): on a phone the desktop queue is
   hidden while a decision waits, and the strip leaves skipped items out.
   The skipped disclosure and its Restore must stay reachable there. */
test("should keep Restore reachable at 390px while another decision waits", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await bootSignedIn(page);
  await page.evaluate(() => {
    const rows = window.JobBored.getPipelineJobs();
    const sid = window.JobBored.getSheetId();
    const wf = window.JBRoleWorkflow;
    const lumen = rows.findIndex((r) => r.company === "Lumen");
    const lumenId = (wf && typeof wf.roleIdFor === "function" ? wf.roleIdFor(rows[lumen]) : "") || `r${lumen}`;
    const now = new Date().toISOString();
    const items = [
      { id: "app-lumen", kind: "application", state: "ready", sheetId: sid, roleId: lumenId,
        title: "Platform Engineer", company: "Lumen", summary: "Résumé and cover letter are drafted.", createdAt: now,
        verbs: ["approve", "edit", "skip"], approveLabel: "Review",
        approveEffect: "Opens Application prep, where you check the form yourself. Nothing is sent to the employer.",
        editTab: "drafts", sends: false },
      { id: "app-wrenfield", kind: "application", state: "skipped", sheetId: sid, roleId: "posting:https://jobs.example.test/wrenfield",
        title: "Analytics Engineer", company: "Wrenfield", summary: "Skipped. Its documents are kept.", createdAt: now,
        verbs: ["restore"], approveEffect: "Nothing to approve while it is skipped. Restore brings it back.", sends: false },
    ];
    window.__restored = [];
    window.JobBoredInbox = {
      version: 1,
      getState: () => ({ status: "ready", updatedAt: now, items: items.map((x) => ({ ...x })) }),
      refresh: () => Promise.resolve(),
      act: (id, verb) => {
        window.__restored.push(`${id}:${verb}`);
        if (verb === "restore") {
          const it = items.find((x) => x.id === id);
          Object.assign(it, { state: "ready", summary: "Résumé and cover letter are drafted.", verbs: ["approve", "edit", "skip"], approveLabel: "Review",
            approveEffect: "Opens Application prep, where you check the form yourself. Nothing is sent to the employer.", editTab: "drafts" });
          setTimeout(() => document.dispatchEvent(new CustomEvent("jb:inbox:changed")), 0);
        }
        return Promise.resolve({ ok: true });
      },
    };
    document.dispatchEvent(new CustomEvent("jb:inbox:changed"));
  });
  const ready = page.locator('[data-morning-section="ready"]');
  await expect(ready.locator('.ms-stage [data-morning-card][data-morning-item="app-lumen"]')).toBeVisible();
  const disclosure = ready.locator(".morning-ready__skipped > summary");
  await expect(disclosure).toBeVisible();
  await expect(disclosure).toHaveText("Done today (1)");
  /* Not the whole desktop queue: no Up next list or progress bar. */
  await expect(ready.locator(".ms-q__head")).toBeHidden();
  await expect(ready.locator(".ms-progress")).toBeHidden();
  await disclosure.click();
  const restore = ready.locator('[data-morning-action="restore"][data-morning-item="app-wrenfield"]');
  await expect(restore).toBeVisible();
  const box = await restore.boundingBox();
  expect(box.height).toBeGreaterThanOrEqual(44);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await restore.scrollIntoViewIfNeeded();
  await page.screenshot({ path: ".lane-evidence/shots/ux-today-B4-restore-390.png" });
  await restore.click();
  await expect.poll(() => page.evaluate(() => window.__restored)).toEqual(["app-wrenfield:restore"]);
  await expect(ready.locator('.ms-strip [data-morning-stage-go="app-wrenfield"]')).toBeVisible();
  await expect(ready.locator(".morning-ready__skipped")).toHaveCount(0);
});
