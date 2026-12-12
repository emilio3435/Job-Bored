/* global window, document -- evaluated in the browser page */
/**
 * The release check's browser journey (W4 3.4): RC-1 to RC-7 against a stack
 * the driver (scripts/desktop-release-check.mjs) already started on the check
 * ports. Run it through the driver, never alone.
 *
 * Every check is its own test on a fresh page (finding F7): a failure in one
 * never skips another, so a canary can require the exact check it breaks to
 * run and fail. Each failure message starts with its check id and a reason
 * tag, e.g. "[RC-5:tabs]"; canary.mjs matches on those tags.
 */
import { mkdirSync, readFileSync, readdirSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { test as base, expect } from "@playwright/test";
import { installReleaseFence, FORBIDDEN_LISTS, BREAK_ENV } from "./fence.mjs";
import { SEAMS } from "./seams.mjs";
import { DOSSIER_COMPANY, SAMPLE_COMPANIES, bootSignedIn } from "./fixtures.mjs";
import { describeAnswers, isRolesAnswer } from "./answers.mjs";

const ENV = process.env;
const PORTS = {
  dashboard: Number(ENV.JOBBORED_RELEASE_CHECK_DASHBOARD_PORT),
  api: Number(ENV.JOBBORED_RELEASE_CHECK_API_PORT),
  worker: Number(ENV.JOBBORED_RELEASE_CHECK_WORKER_PORT),
};
const DASHBOARD = `http://127.0.0.1:${PORTS.dashboard}`;
const VERSION = ENV.JOBBORED_RELEASE_CHECK_VERSION || "";
const BUILD = ENV.JOBBORED_RELEASE_CHECK_BUILD || "";
const OUT = ENV.JOBBORED_RELEASE_CHECK_OUT || "";
const EGRESS_LOG = ENV.JOBBORED_RELEASE_CHECK_EGRESS_LOG || "";
const BREAK = ENV.JOBBORED_RELEASE_CHECK_MODE === "source" ? ENV[BREAK_ENV] || "" : "";
const JOURNAL = OUT ? join(OUT, "journal") : "";
const DESKTOP = { width: 1440, height: 900 };
const NARROW = { width: 390, height: 844 };

if (!PORTS.dashboard || !PORTS.api || !PORTS.worker || !OUT) {
  throw new Error("release-check.spec.mjs runs under scripts/desktop-release-check.mjs (JOBBORED_RELEASE_CHECK_* missing)");
}

const test = base.extend({
  rc: async ({ page }, use, testInfo) => {
    const records = await installReleaseFence(page, PORTS, { breakName: BREAK });
    const pageErrors = [];
    const consoleErrors = [];
    const assetFailures = [];
    const rolesStatuses = [];
    /** @type {Array<{ status: number, body: any }>} */
    const rolesAnswers = [];
    page.on("pageerror", (err) => pageErrors.push(String(err && err.message ? err.message : err)));
    page.on("console", (msg) => {
      if (msg.type() === "error") consoleErrors.push(msg.text().slice(0, 300));
    });
    page.on("response", (res) => {
      const url = new URL(res.url());
      const type = res.request().resourceType();
      if (url.origin === DASHBOARD && (type === "script" || type === "stylesheet") && res.status() >= 400) {
        assetFailures.push(`${res.status()} ${url.pathname}`);
      }
      if (url.pathname === "/api/workflow/roles") {
        const status = res.status();
        rolesStatuses.push(status);
        // The body too (Sol W4-S1): RC-6 needs the roles list, not just a 200.
        res.json().then(
          (body) => rolesAnswers.push({ status, body }),
          () => rolesAnswers.push({ status, body: null }),
        );
      }
    });
    await page.setViewportSize(DESKTOP);
    await page.emulateMedia({ reducedMotion: "reduce" });
    await use({ records, pageErrors, consoleErrors, assetFailures, rolesStatuses, rolesAnswers });
    const id = testInfo.title.split(" ")[0];
    mkdirSync(JOURNAL, { recursive: true });
    writeFileSync(
      join(JOURNAL, `${id}-try${testInfo.retry}.json`),
      JSON.stringify({ id, status: testInfo.status, records, pageErrors, consoleErrors, assetFailures, rolesStatuses }, null, 2),
    );
  },
});

/** @param {import("@playwright/test").Page} page @param {string} name */
async function shot(page, name) {
  await page.evaluate(() => document.fonts.ready.then(() => true));
  await page.screenshot({ path: join(OUT, name), fullPage: true });
}

/** @param {import("@playwright/test").Page} page */
async function boot(page) {
  await bootSignedIn(page, `${DASHBOARD}/`);
  await expect(page.locator(SEAMS.today), "[RC-boot] the Today region never appeared").toBeVisible({ timeout: 30_000 });
}

/**
 * The open-dossier control on the sample interview row, from Today. The rows
 * load after Today first draws, so the row index is polled until the sample
 * is there, never read once (Sol W4-S1).
 */
async function openDossier(page) {
  let key = -1;
  await expect
    .poll(
      async () =>
        (key = await page.evaluate(
          (company) => (window.JobBored.getPipelineJobs() || []).findIndex((j) => j && j.company === company),
          DOSSIER_COMPANY,
        )),
      { message: `[RC-5:row] ${DOSSIER_COMPANY} is not in the page's pipeline`, timeout: 20_000 },
    )
    .toBeGreaterThanOrEqual(0);
  const open = page.locator(SEAMS.today).locator(`${SEAMS.openDossier}[${SEAMS.todayKey}="${key}"]`);
  await expect(open, `[RC-5:open] no open-dossier control on the ${DOSSIER_COMPANY} row in Today`).toBeVisible();
  await open.click();
  await expect(page.locator(SEAMS.role), "[RC-5:open] the dossier view did not open").toBeVisible();
  return key;
}

/** @param {import("@playwright/test").Page} page */
async function tabIds(page) {
  return page.locator(SEAMS.dossierTabs).evaluateAll((els, attr) => els.map((e) => e.getAttribute(attr)), SEAMS.dossierTabAttr);
}

/** @param {import("@playwright/test").Page} page @param {string} id */
async function showTab(page, id) {
  await page.locator(`${SEAMS.dossierTabs}[${SEAMS.dossierTabAttr}="${id}"]`).click();
  const panel = page.locator(SEAMS.dossierPage(id));
  await expect(panel, `[RC-5:tabs] the ${id} panel is hidden after its tab was clicked`).toBeVisible();
  await expect(
    page.locator(`${SEAMS.dossierTabs}[${SEAMS.dossierTabAttr}="${id}"]`),
    `[RC-5:tabs] the ${id} tab is not marked current`,
  ).toHaveAttribute("aria-current", "page");
  const text = (await panel.innerText()).trim();
  expect(text.length, `[RC-5:tabs] the ${id} panel has no text`).toBeGreaterThan(0);
  const others = await page
    .locator("[data-case-page]")
    .evaluateAll((els, keep) => els.filter((e) => e.getAttribute("data-case-page") !== keep && !e.hidden && e.offsetParent !== null).map((e) => e.getAttribute("data-case-page")), id);
  expect(others, `[RC-5:tabs] other panels are visible next to ${id}`).toEqual([]);
}

test("RC-1 Config as shipped", async ({ page, rc }) => {
  void rc;
  await boot(page);
  const seen = await page.evaluate(() => {
    const cfg = window.COMMAND_CENTER_CONFIG || {};
    return {
      runtime: window.jobBoredRuntime ?? cfg.jobBoredRuntime,
      roleWorkflowEnabled: cfg.roleWorkflowEnabled,
      roleWorkflowFixture: cfg.roleWorkflowFixture,
      enabled: !!(window.JBRoleWorkflow && window.JBRoleWorkflow.enabled()),
    };
  });
  expect(seen.runtime, "[RC-1:runtime] jobBoredRuntime is not desktop").toBe("desktop");
  expect(seen.roleWorkflowEnabled, "[RC-1:switch] roleWorkflowEnabled is not true in the served config").toBe(true);
  expect(seen.roleWorkflowFixture, "[RC-1:fixture] the page is in workflow fixture mode").not.toBe(true);
  expect(seen.enabled, "[RC-1:switch] JBRoleWorkflow.enabled() is false").toBe(true);
});

test("RC-2 Identity", async ({ page, rc }) => {
  void rc;
  await boot(page);
  const ping = await page.evaluate(async () => {
    const res = await fetch("/__proxy/ping", { cache: "no-store" });
    return { status: res.status, body: await res.json().catch(() => null) };
  });
  expect(ping.status, "[RC-2:ping] /__proxy/ping did not answer 200").toBe(200);
  expect(ping.body && ping.body.runtime, "[RC-2:runtime] the page's server is not the desktop runtime").toBe("desktop");
  expect(ping.body && ping.body.desktopVersion, "[RC-2:version] the page's server is another build").toBe(VERSION);
  expect(BUILD, "[RC-2:build] the driver passed no build fingerprint").not.toBe("");
  expect(ping.body && ping.body.desktopBuild, "[RC-2:build] the page's server echoes another build's fingerprint").toBe(BUILD);
});

test("RC-3 Morning page", async ({ page, rc }) => {
  void rc;
  await boot(page);
  await expect(page.locator("body"), "[RC-3:view] the app did not open on the morning view").toHaveAttribute(SEAMS.viewAttr, SEAMS.morningView);
  const today = page.locator(SEAMS.today);
  const brief = page.locator(SEAMS.brief);
  await expect(today, "[RC-3:today] Today is not visible").toBeVisible();
  await expect(brief, "[RC-3:brief] the Daily Brief is not visible").toBeVisible();
  await expect(today.locator(SEAMS.todayBand).first(), "[RC-3:today] Today has no band").toBeVisible();
  for (const company of ["Fieldroom", "Cedar Relay", DOSSIER_COMPANY]) {
    await expect(today, `[RC-3:today] Today does not show ${company}`).toContainText(company);
  }
  await expect(brief, "[RC-3:brief] the Brief does not show Harbor Array").toContainText("Harbor Array");
  await expect(page.locator(SEAMS.pipeline), "[RC-3:view] Pipeline is visible on the morning page").toBeHidden();
  await expect(page.locator(SEAMS.role), "[RC-3:view] the dossier is visible on the morning page").toBeHidden();
  const nav = page.getByRole("navigation", { name: SEAMS.viewsNav });
  await expect(nav.getByRole("button", { name: /Today/ }), "[RC-3:nav] Today is not the current view").toHaveAttribute("aria-current", "page");
  for (const name of SEAMS.viewNames) {
    await expect(nav.getByRole("button", { name: new RegExp(name) }), `[RC-3:nav] the ${name} view is missing from the top bar`).toBeVisible();
  }
  await shot(page, "release-check-01-morning-desktop.png");

  await page.setViewportSize(NARROW);
  await expect(today, "[RC-3:narrow] Today is not visible at 390 px").toBeVisible();
  await expect(brief, "[RC-3:narrow] the Brief is not visible at 390 px").toBeVisible();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow, "[RC-3:narrow] the page scrolls sideways at 390 px").toBeLessThanOrEqual(1);
  await shot(page, "release-check-02-morning-narrow.png");
});

test("RC-4 Only sample data", async ({ page, rc }) => {
  void rc;
  await boot(page);
  await expect
    .poll(() => page.evaluate(() => (window.JobBored.getPipelineJobs() || []).length), { message: "[RC-4:rows] the sample rows never loaded" })
    .toBe(SAMPLE_COMPANIES.length);
  const companies = await page.evaluate(() => (window.JobBored.getPipelineJobs() || []).map((j) => j.company));
  expect([...companies].sort(), "[RC-4:rows] the page holds rows other than the samples").toEqual([...SAMPLE_COMPANIES].sort());
});

test("RC-5 Tabbed dossier", async ({ page, rc }) => {
  void rc;
  await boot(page);
  await openDossier(page);
  await expect(page.locator(`${SEAMS.role} ${SEAMS.dossier}`), "[RC-5:tabs] the tabbed dossier did not render").toHaveCount(1);
  await expect(page.locator(`${SEAMS.role} ${SEAMS.dossier}`), "[RC-5:tabs] the tabbed dossier is not visible").toBeVisible();
  const ids = await tabIds(page);
  for (const id of SEAMS.requiredTabs) {
    expect(ids, `[RC-5:tabs] the ${id} tab is missing (tabs seen: ${ids.join(", ") || "none"})`).toContain(id);
  }
  const pictures = { posting: "release-check-03-dossier-posting-desktop.png", fit: "release-check-04-dossier-fit-desktop.png", drafts: "release-check-05-dossier-drafts-desktop.png" };
  for (const id of ids) {
    await showTab(page, id);
    if (pictures[id]) await shot(page, pictures[id]);
  }
  await showTab(page, "posting");
  await page.setViewportSize(NARROW);
  await expect(page.locator(SEAMS.dossier), "[RC-5:narrow] the dossier is not visible at 390 px").toBeVisible();
  await shot(page, "release-check-06-dossier-narrow.png");
});

test("RC-6 Workflow service live", async ({ page, rc }) => {
  await boot(page);
  const key = await openDossier(page);
  await expect
    .poll(() => rc.rolesAnswers.some(isRolesAnswer), {
      message: `[RC-6:roles] no 200 with a roles list from /api/workflow/roles (saw ${describeAnswers(rc.rolesAnswers)})`,
      timeout: 20_000,
    })
    .toBe(true);
  // Settled, not just answered (Sol W4-S1): offline starts false before any
  // answer, so read it only after the page's sync has consumed one. sync()
  // joins the run in flight (or makes one) and resolves after the page applied
  // the answer; two frames let the dossier redraw from it.
  const offline = await page.evaluate(async (k) => {
    await window.JBRoleWorkflow.sync();
    await new Promise((done) => window.requestAnimationFrame(() => window.requestAnimationFrame(done)));
    return window.JBRoleWorkflow.statusFor(window.JobBored.getPipelineJobs()[k]).offline;
  }, key);
  expect(offline, "[RC-6:offline] the page reports the workflow API as offline").toBe(false);
  await expect(page.locator(SEAMS.role), "[RC-6:offline] the dossier says the workflow API is offline").not.toContainText(SEAMS.offlineNotice);
});

/** Records every earlier test wrote, plus the stack's own egress log. */
function earlierRecords() {
  const out = { forbidden: /** @type {string[]} */ ([]), pageErrors: /** @type {string[]} */ ([]), assetFailures: /** @type {string[]} */ ([]) };
  if (JOURNAL && existsSync(JOURNAL)) {
    for (const file of readdirSync(JOURNAL)) {
      const j = JSON.parse(readFileSync(join(JOURNAL, file), "utf8"));
      for (const list of FORBIDDEN_LISTS) out.forbidden.push(...j.records[list].map((r) => `${j.id} ${list}: ${r}`));
      out.pageErrors.push(...j.pageErrors.map((e) => `${j.id}: ${e}`));
      out.assetFailures.push(...j.assetFailures.map((e) => `${j.id}: ${e}`));
    }
  }
  return out;
}

test("RC-7 Clean run", async ({ page, rc }) => {
  await boot(page);
  await openDossier(page);
  for (const id of await tabIds(page)) await showTab(page, id).catch(() => {});
  const earlier = earlierRecords();
  const own = FORBIDDEN_LISTS.flatMap((list) => rc.records[list].map((r) => `RC-7 ${list}: ${r}`));
  const egress = EGRESS_LOG && existsSync(EGRESS_LOG) ? readFileSync(EGRESS_LOG, "utf8").trim().split("\n").filter(Boolean) : [];
  // Soft, so each reason reports for itself: a page that touches a live port
  // must not hide a server that reached the outside, and the report names
  // the first offenders of each.
  /** @param {string} tag @param {string} what @param {string[]} seen */
  const clean = (tag, what, seen) => expect.soft(seen, `[RC-7:${tag}] ${what}${seen.length ? `: ${seen.slice(0, 3).join(", ")}` : ""}`).toEqual([]);
  clean("errors", "uncaught page errors", [...rc.pageErrors, ...earlier.pageErrors]);
  clean("assets", "a script or stylesheet failed to load from the dashboard", [...rc.assetFailures, ...earlier.assetFailures]);
  clean("network", "the page touched a live port or tried to send something", [...own, ...earlier.forbidden]);
  clean("server-egress", "the check stack tried to reach the outside", egress);
});
