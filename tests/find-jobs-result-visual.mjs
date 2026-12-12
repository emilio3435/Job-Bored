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
 * Screenshots land in evidence/find-jobs-result/ (git-ignored by policy:
 * not committed) at 1440 and 375, Paper and Night shift.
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
      localStorage.setItem("jb-theme", theme === "night" ? "night" : "paper");
      localStorage.removeItem("command_center_discovery_run_state");
      localStorage.removeItem("jb-run-moment:baseline");
      sessionStorage.clear();
    } catch (_) {
      /* storage unavailable */
    }
  }, theme);
  await page.goto(`${app.baseUrl}/?greenfield=1`, { waitUntil: "load" });
  await page.waitForFunction(() => !!(window.JobBoredApp && window.JobBoredApp.core && window.JobBoredApp.core.setPipelineData && window.JobBoredRunMoment));
  await page.evaluate((rows) => {
    const core = window.JobBoredApp.core;
    core.setPipelineData(rows);
    const render = window.JobBoredApp.pipelineRender;
    if (render && typeof render.renderPipeline === "function") render.renderPipeline();
    if (core.host && typeof core.host.revealDashboardShell === "function") core.host.revealDashboardShell();
    document.body.classList.add("jb-v2");
    document.body.classList.add("jb-authed");
    window.JobBoredFlowing.views.show("pipeline", { focus: false });
    window.JobBoredPipeline.scheduleRender();
  }, BOARD);
  await page.locator('[data-region="pipeline"] .pipe-sticker').first().waitFor({ timeout: 15_000 });
  return { page, fence };
}

/** Start a run and report live progress, as a poll would. */
async function startRun(page, runId, { progress = PROGRESS } = {}) {
  await page.evaluate(
    ({ runId, progress }) => {
      const t = window.JobBoredDiscovery.runTracker.discoveryRunTracker;
      t.beginTracking({ runId, statusPath: `/runs/${runId}` });
      t.updateFromStatusResponse({
        runId,
        status: "running",
        terminal: false,
        message: "",
        startedAt: new Date(Date.now() - 134_000).toISOString(),
        ...(progress ? { progress } : {}),
      });
      window.JobBoredDiscovery.status.renderDiscoveryRunStatus();
    },
    { runId, progress },
  );
  await page.locator(`${CARD}[data-kind="running"]`).waitFor();
}

/** End the run, reload the board the way the poller does, then settle. */
async function finishRun(page, runId, body, rows) {
  await page.evaluate(
    ({ runId, body, rows }) => {
      const core = window.JobBoredApp.core;
      if (rows) {
        core.setPipelineData(rows);
        window.JobBoredApp.pipelineRender.renderPipeline();
        window.JobBoredPipeline.scheduleRender();
      }
      const t = window.JobBoredDiscovery.runTracker.discoveryRunTracker;
      t.updateFromStatusResponse({ runId, terminal: true, message: "", ...body });
      window.JobBoredDiscovery.status.renderDiscoveryRunStatus();
      t.acknowledgeTerminalOutcome();
    },
    { runId, body, rows },
  );
}

async function capture(page, name) {
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({ path: join(EVIDENCE, `${name}.png`) });
}

async function noToasts(page) {
  return page.evaluate(() => (document.getElementById("toastContainer") || { childElementCount: 0 }).childElementCount);
}

async function overflowX(page) {
  return page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
}

describe("Find jobs run moment in the app", () => {
  for (const theme of ["paper", "night"]) {
    for (const width of [1440, 375]) {
      const tag = `${width}${theme === "night" ? "-night" : ""}`;

      it(`running → done with results, See them lands on a new card (${tag})`, async () => {
        const { page, fence } = await boot({ width, theme });
        await startRun(page, "run_demo_results");
        const card = page.locator(CARD);
        const text = await card.innerText();
        assert.match(text, /Reading Google Jobs/);
        assert.match(text, /3 of 5/);
        assert.match(text, /214 listings found/);
        assert.match(text, /Running for 2m 1\ds/);
        assert.equal(await noToasts(page), 0, "the card carries the message; no toast repeats it");
        assert.ok((await overflowX(page)) <= 1);
        await capture(page, `running-${tag}`);

        await finishRun(
          page,
          "run_demo_results",
          { status: "completed", writeResult: { appended: 4, updated: 1, skippedDuplicates: 3 } },
          BOARD.concat(NEW_ROLES),
        );
        await page.locator(`${CARD}[data-kind="result"]`).waitFor();
        const done = await card.innerText();
        assert.match(done, /4 new roles/);
        assert.match(done, /3 show salary/);
        assert.match(done, /2 remote/);
        assert.match(done, /1 role updated/);
        assert.match(done, /3 skipped as duplicates/);
        assert.equal(await noToasts(page), 0);
        assert.ok((await overflowX(page)) <= 1);
        await capture(page, `done-results-${tag}`);

        if (theme === "paper") {
          await card.locator('[data-run-moment-action="see_them"]').click();
          await page.waitForFunction(() => !document.querySelector('[data-jb-host="run-moment"] .jb-run-moment'));
          const selected = await page.evaluate(() => {
            const el = document.querySelector('.pipe-sticker[data-selected="true"]');
            return el ? el.innerText : "";
          });
          assert.match(selected, /Principal Product Designer/);
        }
        assert.deepEqual(fence.unexpectedExternal || [], []);
        await page.close();
      });

      it(`zero new roles (${tag})`, async () => {
        const { page } = await boot({ width, theme });
        await startRun(page, "run_demo_zero");
        await finishRun(page, "run_demo_zero", { status: "empty", writeResult: { appended: 0, updated: 0, skippedDuplicates: 6 } }, null);
        await page.locator(`${CARD}[data-kind="empty"]`).waitFor();
        const text = await page.locator(CARD).innerText();
        assert.match(text, /No new roles today/);
        assert.match(text, /Your searches are up to date\./);
        assert.match(text, /6 skipped as duplicates/);
        await capture(page, `zero-${tag}`);
        await page.close();
      });

      it(`failure (${tag})`, async () => {
        const { page } = await boot({ width, theme });
        await startRun(page, "run_demo_failed", { progress: null });
        if (theme === "paper") await capture(page, `running-indeterminate-${tag}`);
        await finishRun(
          page,
          "run_demo_failed",
          { status: "failed", error: "Every job board timed out before answering" },
          null,
        );
        await page.locator(`${CARD}[data-kind="failed"]`).waitFor();
        const text = await page.locator(CARD).innerText();
        assert.match(text, /Discovery didn't finish/);
        assert.match(text, /Every job board timed out before answering\. Open Runs to see why\./);
        assert.match(text, /Open runs/);
        assert.equal(await noToasts(page), 0);
        await capture(page, `failure-${tag}`);
        await page.close();
      });
    }
  }

  it("the result entrance animates only without reduced motion", async () => {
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
