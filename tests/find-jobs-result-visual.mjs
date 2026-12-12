/* Find jobs run moment — the card in the real app, in a real browser.
 *
 * Run explicitly: `node --test tests/find-jobs-result-visual.mjs`. Not a
 * *.test.mjs file on purpose: `npm test` collects those, and CI's `test`
 * job installs no Chromium.
 *
 * The real dashboard boots from the hermetic port-0 dev-server behind the
 * network fence, seeded with fictional rows through the app's own setter
 * (the board-apply recipe). Run states are driven through the real run
 * tracker, the same calls a status poll makes. Nothing touches
 * :8080/:8644/:3847 or a real Sheet.
 *
 * Screenshots land in evidence/find-jobs-result/ (not committed) at 1440 and 375, Paper and Night shift.
 */
/* global document, window, getComputedStyle -- evaluated in the browser page */
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { chromium } from "playwright";
import {
  REPO_ROOT,
  installHermeticNetworkFence,
  startHermeticApp,
} from "./e2e-fixtures/hermetic-harness.mjs";

const EVIDENCE = join(REPO_ROOT, "evidence", "find-jobs-result");
const SHEET_A = "fixture-sheet-a";
const SHEET_B = "fixture-sheet-b";
const OWNER = "owner-a@example.test";
const OTHER = "someone-b@example.test";
const PRIVATE = "Sheet A private fixture detail";
const CARD = '[data-jb-host="run-moment"] .jb-run-moment';

function row(title, company, extra = {}) {
  return {
    title,
    company,
    location: "Chicago, IL",
    link: `https://jobs.example.test/${title.toLowerCase().replace(/\W+/g, "-")}-${company.toLowerCase().replace(/\W+/g, "-")}`,
    source: "Greenhouse",
    salary: "",
    fitScore: 7,
    priority: "",
    tags: "",
    notes: "",
    followUpDate: "",
    responseFlag: "No",
    favorite: false,
    dateFoundRaw: "2026-12-04",
    status: "Researching",
    workMode: "",
    ...extra,
  };
}

const BOARD = [
  row("Staff Product Designer", "Northwind Atlas", { status: "Applied" }),
  row("Design Systems Lead", "Meridian Labs"),
  row("Senior UX Researcher", "Kestrel Health", { status: "New" }),
];

const NEW_ROLES = [
  row("Principal Product Designer", "Fjord Freight", { status: "New", salary: "$165k–$190k", workMode: "remote", dateFoundRaw: "2026-12-11" }),
  row("Product Design Manager", "Lumen Grid", { status: "New", salary: "$150k–$175k", workMode: "hybrid", dateFoundRaw: "2026-12-11" }),
  row("Senior Interaction Designer", "Tessellate", { status: "New", workMode: "remote", dateFoundRaw: "2026-12-11" }),
  row("Design Lead, Payments", "Harbor & Pine", { status: "New", salary: "$170k", workMode: "onsite", dateFoundRaw: "2026-12-11" }),
];

const PROGRESS = {
  phase: "scout",
  sequence: 9,
  checkpointedAt: "2026-12-11T15:00:00.000Z",
  heartbeatAt: "2026-12-11T15:00:00.000Z",
  counters: { listingsSeen: 214, listingsProcessed: 42, queriesTotal: 5, queriesDone: 3 },
  current: { kind: "source", label: "serpapi_google_jobs" },
  sources: [
    { id: "serpapi_google_jobs", state: "running", done: 3, total: 5 },
    { id: "ats", state: "done", done: 12, total: 12 },
  ],
};

let app;
let browser;

before(async () => {
  mkdirSync(EVIDENCE, { recursive: true });
  app = await startHermeticApp();
  // JB_CHROMIUM: a local Chromium when the pinned download is unavailable.
  browser = await chromium.launch(process.env.JB_CHROMIUM ? { executablePath: process.env.JB_CHROMIUM } : {});
});

after(async () => {
  await browser?.close();
  await app?.close();
});

async function boot({ width, theme = "paper", reducedMotion = "reduce" }) {
  const page = await browser.newPage({ viewport: { width, height: width < 600 ? 812 : 900 } });
  const fence = await installHermeticNetworkFence(page, { baseUrl: app.baseUrl });
  await page.emulateMedia({ reducedMotion });
  await page.addInitScript((theme) => {
    try {
      // A fresh tab once; a reload keeps the tab storage (run state, flags).
      if (!sessionStorage.getItem("__rmFixtureBooted")) {
        localStorage.removeItem("command_center_discovery_run_state");
        sessionStorage.clear();
        sessionStorage.setItem("__rmFixtureBooted", "1");
      }
      localStorage.setItem("jb-theme", theme === "night" ? "night" : "paper");
    } catch (_) {
      /* storage unavailable */
    }
  }, theme);
  await page.goto(`${app.baseUrl}/?greenfield=1`, { waitUntil: "load" });
  await page.waitForFunction(() => !!(window.JobBoredApp && window.JobBoredApp.core && window.JobBoredApp.core.setPipelineData && window.JobBoredRunMoment));
  await signInFixture(page, { sheet: SHEET_A, email: OWNER });
  await page.evaluate(({ rows }) => {
    const core = window.JobBoredApp.core;
    core.setPipelineData(rows);
    const render = window.JobBoredApp.pipelineRender;
    if (render && typeof render.renderPipeline === "function") render.renderPipeline();
    if (core.host && typeof core.host.revealDashboardShell === "function") core.host.revealDashboardShell();
    document.body.classList.add("jb-v2");
    document.body.classList.add("jb-authed");
    window.JobBoredFlowing.views.show("pipeline", { focus: false });
    window.JobBoredPipeline.scheduleRender();
  }, { rows: BOARD });
  await page.locator('[data-region="pipeline"] .pipe-sticker').first().waitFor({ timeout: 15_000 });
  return { page, fence };
}

/**
 * The fixture's signed-in session (fictional): the account the auth module
 * reports, and the open Sheet set through the app's own setSHEET_ID, so a
 * change goes through the same hooks a real switch does.
 */
async function signInFixture(page, { sheet, email }) {
  await page.evaluate(({ sheet, email }) => {
    const auth = window.JobBoredApp.auth;
    window.__fixtureToken = "fixture-token";
    window.__fixtureEmail = email;
    auth.getAccessToken = () => window.__fixtureToken;
    auth.getUserEmail = () => window.__fixtureEmail;
    window.JobBoredApp.core.host.setSHEET_ID(sheet);
  }, { sheet, email });
}

/** An in-place Sheet switch, through the app's own setter. */
async function switchSheet(page, sheet) {
  await page.evaluate((sheet) => window.JobBoredApp.core.host.setSHEET_ID(sheet), sheet);
}

/** An account change (or sign-out with email: null), through updateAuthUI. */
async function switchAccount(page, email) {
  await page.evaluate((email) => {
    window.__fixtureEmail = email;
    if (!email) window.__fixtureToken = null;
    window.JobBoredApp.auth.updateAuthUI();
  }, email);
}

/** Everything a run could leave on the page: text, the button's label and title. */
async function pageSays(page) {
  return page.evaluate(() => {
    const btn = document.getElementById("discoveryBtn");
    return [
      document.body.innerText,
      btn ? btn.getAttribute("aria-label") || "" : "",
      btn ? btn.getAttribute("title") || "" : "",
    ].join("\n");
  });
}

/** Start a run and report live progress, as a poll would. */
async function startRun(page, runId, { progress = PROGRESS } = {}) {
  await page.evaluate(
    ({ runId, progress, sheet }) => {
      const rt = window.JobBoredDiscovery.runTracker;
      const t = rt.discoveryRunTracker;
      // As a dispatch does: the owner is read before the run is tracked.
      t.beginTracking({ runId, statusPath: `/runs/${runId}`, owner: rt.captureRunOwner() });
      t.updateFromStatusResponse({
        runId,
        status: "running",
        terminal: false,
        message: "",
        request: { sheetId: sheet },
        startedAt: new Date(Date.now() - 134_000).toISOString(),
        ...(progress ? { progress } : {}),
      });
      window.JobBoredDiscovery.status.renderDiscoveryRunStatus();
    },
    { runId, progress, sheet: SHEET_A },
  );
  await page.locator(`${CARD}[data-kind="running"]`).waitFor();
}

/**
 * End the run in the real order: the tracker reports the terminal state
 * first, then the board reload lands (jb:data:loaded), then the outcome
 * is rendered and acknowledged.
 */
async function endRun(page, runId, body) {
  await page.evaluate(
    ({ runId, body, sheet }) => {
      const t = window.JobBoredDiscovery.runTracker.discoveryRunTracker;
      t.updateFromStatusResponse({ runId, terminal: true, message: "", request: { sheetId: sheet }, ...body });
    },
    { runId, body, sheet: SHEET_A },
  );
}

async function loadBoard(page, rows) {
  await page.evaluate((rows) => {
    if (rows) {
      window.JobBoredApp.core.setPipelineData(rows);
      window.JobBoredApp.pipelineRender.renderPipeline();
      window.JobBoredPipeline.scheduleRender();
    }
    document.dispatchEvent(new CustomEvent("jb:data:loaded", { detail: {} }));
    window.JobBoredDiscovery.status.renderDiscoveryRunStatus();
    window.JobBoredDiscovery.runTracker.discoveryRunTracker.acknowledgeTerminalOutcome();
  }, rows);
}

async function capture(page, name) {
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({ path: join(EVIDENCE, `${name}.png`) });
}

async function toastCount(page) {
  return page.evaluate(() => (document.getElementById("toastContainer") || { childElementCount: 0 }).childElementCount);
}

async function overflowX(page) {
  return page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
}

describe("Find jobs run moment in the app", () => {
  for (const theme of ["paper", "night"]) {
    for (const width of [1440, 375]) {
      const tag = `${width}${theme === "night" ? "-night" : ""}`;

      it(`running → done with results; Open Pipeline only after the board reloads (${tag})`, async () => {
        const { page, fence } = await boot({ width, theme });
        await startRun(page, "run_demo_results");
        const card = page.locator(CARD);
        const text = await card.innerText();
        assert.match(text, /Reading Google Jobs/);
        assert.match(text, /3 of 5/);
        assert.match(text, /214 listings found/);
        assert.match(text, /Running for 2m 1\ds/);
        assert.equal(await toastCount(page), 0, "the card carries the message; no toast repeats it");
        assert.ok((await overflowX(page)) <= 1);
        await capture(page, `running-${tag}`);

        await endRun(page, "run_demo_results", { status: "completed", writeResult: { appended: 4, updated: 1, skippedDuplicates: 3 } });
        await page.locator(`${CARD}[data-kind="result"]`).waitFor();
        assert.equal(await card.locator('[data-run-moment-action="open_pipeline"]').count(), 0, "no button before the rows land");

        await loadBoard(page, BOARD.concat(NEW_ROLES));
        const open = card.locator('[data-run-moment-action="open_pipeline"]');
        await open.waitFor();
        const done = await card.innerText();
        assert.match(done, /4 new roles/);
        assert.match(done, /1 role updated/);
        assert.doesNotMatch(done, /salary|remote|duplicate/i);
        assert.equal(await toastCount(page), 0);
        assert.ok((await overflowX(page)) <= 1);
        await capture(page, `done-results-${tag}`);

        if (theme === "paper") {
          await open.focus();
          await page.keyboard.press("Enter");
          const focus = await page.evaluate(() => {
            const a = document.activeElement;
            return a ? a.getAttribute("data-region") || a.closest("[data-region]")?.getAttribute("data-region") || a.tagName : "";
          });
          assert.equal(focus, "pipeline", "focus moves to the Pipeline");
          assert.equal(await card.count(), 1, "the result stays until dismissed");
        }
        assert.deepEqual(fence.unexpectedExternal || [], []);
        await page.close();
      });

      it(`zero new roles (${tag})`, async () => {
        const { page } = await boot({ width, theme });
        await startRun(page, "run_demo_zero");
        await endRun(page, "run_demo_zero", { status: "empty", writeResult: { appended: 0, updated: 0, skippedDuplicates: 6 } });
        await loadBoard(page, null);
        await page.locator(`${CARD}[data-kind="empty"]`).waitFor();
        const text = await page.locator(CARD).innerText();
        assert.match(text, /No new roles today/);
        assert.match(text, /Your searches are up to date\./);
        assert.doesNotMatch(text, /duplicate/i);
        await capture(page, `zero-${tag}`);
        await page.close();
      });

      it(`failure (${tag})`, async () => {
        const { page } = await boot({ width, theme });
        await startRun(page, "run_demo_failed", { progress: null });
        if (theme === "paper") await capture(page, `running-indeterminate-${tag}`);
        await endRun(page, "run_demo_failed", { status: "failed", error: "Every job board timed out before answering" });
        await loadBoard(page, null);
        await page.locator(`${CARD}[data-kind="failed"]`).waitFor();
        const text = await page.locator(CARD).innerText();
        assert.match(text, /Discovery didn't finish/);
        assert.match(text, /Every job board timed out before answering\. Open Runs to see why\./);
        assert.match(text, /Open runs/);
        assert.equal(await toastCount(page), 0);
        await capture(page, `failure-${tag}`);
        await page.close();
      });
    }
  }

  it("an in-place Sheet switch unmounts a Sheet A outcome at once; a reload on B stays quiet", async () => {
    const { page } = await boot({ width: 1440 });
    await startRun(page, "run_sheet_a");
    await endRun(page, "run_sheet_a", { status: "failed", error: PRIVATE });
    await loadBoard(page, null);
    await page.locator(`${CARD}[data-kind="failed"]`).waitFor();
    await switchSheet(page, SHEET_B); // the app's setter, nothing else
    assert.equal(await page.locator(CARD).count(), 0, "unmounted without any run event");
    assert.doesNotMatch(await pageSays(page), new RegExp(PRIVATE), "no card, toast, label or announcement on B");
    await capture(page, "sheet-switch-in-place-B");
    await page.evaluate(() => window.JobBoredDiscovery.status.renderDiscoveryRunStatus());
    assert.equal(await toastCount(page), 0, "no toast about Sheet A on Sheet B");
    await page.reload({ waitUntil: "load" });
    await page.waitForFunction(() => !!(window.JobBoredRunMoment && window.JobBoredApp && window.JobBoredApp.auth));
    await signInFixture(page, { sheet: SHEET_B, email: OWNER });
    await page.evaluate(() => {
      document.body.classList.add("jb-v2", "jb-authed");
      window.JobBoredDiscovery.status.resumeDiscoveryStatusPollingIfNeeded();
      window.JobBoredDiscovery.status.renderDiscoveryRunStatus();
    });
    assert.equal(await page.locator(CARD).count(), 0);
    assert.doesNotMatch(await pageSays(page), new RegExp(PRIVATE));
    await switchSheet(page, SHEET_A);
    assert.equal(await page.locator(CARD).count(), 1, "the reload kept the run: back on Sheet A it shows");
    await page.close();
  });

  it("another account on the same Sheet, and a sign-out, see nothing of the run", async () => {
    const { page } = await boot({ width: 1440 });
    await startRun(page, "run_account_a");
    await endRun(page, "run_account_a", { status: "failed", error: PRIVATE });
    await loadBoard(page, null);
    await page.locator(`${CARD}[data-kind="failed"]`).waitFor();
    await switchAccount(page, OTHER);
    assert.equal(await page.locator(CARD).count(), 0, "account B: no card");
    assert.doesNotMatch(await pageSays(page), new RegExp(PRIVATE), "account B: nothing said");
    await capture(page, "account-switch-B");
    await switchAccount(page, OWNER);
    assert.equal(await page.locator(CARD).count(), 1, "the owner gets it back");
    await switchAccount(page, null);
    assert.equal(await page.locator(CARD).count(), 0, "signed out: no card");
    assert.doesNotMatch(await pageSays(page), new RegExp(PRIVATE));
    await page.close();
  });

  it("the entrance animates only without reduced motion", async () => {
    const { page } = await boot({ width: 1440, reducedMotion: "no-preference" });
    await startRun(page, "run_motion");
    const moving = await page.evaluate(() => getComputedStyle(document.querySelector('[data-jb-host="run-moment"] .jb-run-moment')).animationName);
    assert.equal(moving, "jb-run-moment-rise");
    await page.close();
    const still = await boot({ width: 1440, reducedMotion: "reduce" });
    await startRun(still.page, "run_still");
    const none = await still.page.evaluate(() => getComputedStyle(document.querySelector('[data-jb-host="run-moment"] .jb-run-moment')).animationName);
    assert.equal(none, "none");
    await still.page.close();
  });
});
