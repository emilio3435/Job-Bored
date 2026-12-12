/* global window, document, location -- evaluated in the browser page */
/**
 * The release check's browser journey (W4 3.4): RC-1 to RC-7 against a stack
 * the driver (scripts/desktop-release-check.mjs) already started on the check
 * ports. Run it through the driver, never alone.
 *
 * RC-8 (W4-S6b) looks for the application the driver's inbox pass prepared
 * with a real research and drafting run before the journey started.
 *
 * Every check is its own test on a fresh page (finding F7): a failure in one
 * never skips another, so a canary can require the exact check it breaks to
 * run and fail. Each failure message starts with its check id and a reason
 * tag, e.g. "[RC-5:tabs]"; canary.mjs matches on those tags.
 */
import { mkdirSync, readFileSync, readdirSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { test as base, expect, chromium } from "@playwright/test";
import { installReleaseFence, FORBIDDEN_LISTS, BREAK_ENV, PACKAGED_BREAKS } from "./fence.mjs";
import { SEAMS, morningHead } from "./seams.mjs";
import { CONFIG_OVERRIDES_KEY, DISPOSABLE_AUTH, DOSSIER_COMPANY, SAMPLE_COMPANIES, bootSignedIn } from "./fixtures.mjs";
import { WINDOW_SHEETS_LOG, installWindowFence } from "./window-fence.mjs";
import { describeAnswers, isRolesAnswer } from "./answers.mjs";
import { INBOX_ITEM_ID, INBOX_ROLE_ID, INBOX_SAMPLE, INBOX_SHEET_ID } from "./inbox-pass.mjs";

const ENV = process.env;
const PORTS = {
  dashboard: Number(ENV.JOBBORED_RELEASE_CHECK_DASHBOARD_PORT),
  api: Number(ENV.JOBBORED_RELEASE_CHECK_API_PORT),
  worker: Number(ENV.JOBBORED_RELEASE_CHECK_WORKER_PORT),
};
const DASHBOARD = `http://127.0.0.1:${PORTS.dashboard}`;
const API = `http://127.0.0.1:${PORTS.api}`;
/** The driver's inbox pass (inbox-pass.mjs prepareInboxSample), or null when it never ran. */
const INBOX_PASS = (() => {
  try {
    return JSON.parse(ENV.JOBBORED_RELEASE_CHECK_INBOX || "null");
  } catch {
    return null;
  }
})();
const VERSION = ENV.JOBBORED_RELEASE_CHECK_VERSION || "";
const BUILD = ENV.JOBBORED_RELEASE_CHECK_BUILD || "";
const OUT = ENV.JOBBORED_RELEASE_CHECK_OUT || "";
const EGRESS_LOG = ENV.JOBBORED_RELEASE_CHECK_EGRESS_LOG || "";
const MODE = ENV.JOBBORED_RELEASE_CHECK_MODE || "";
// Source breaks act on the checkout; the one packaged break acts only on what
// this spec does in the app window, never on the app (canary.mjs).
const BREAK = MODE === "source" || PACKAGED_BREAKS.includes(ENV[BREAK_ENV] || "") ? ENV[BREAK_ENV] || "" : "";
/** RC-9: the app window's debugging port (packaged hold mode only) and the origin it must show (Sol B1: the address the app probes). */
const CDP_PORT = Number(ENV.JOBBORED_RELEASE_CHECK_CDP_PORT) || 0;
const APP_ORIGIN = `http://127.0.0.1:${PORTS.dashboard}`;
const JOURNAL = OUT ? join(OUT, "journal") : "";
const DESKTOP = { width: 1440, height: 900 };
/** The seventh picture: the morning page inside the app window (RC-9, packaged only). */
const WINDOW_SCREENSHOT = "release-check-07-app-window.png";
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
 * The open-dossier control on the sample interview-tomorrow row, from the
 * morning page (any of its three hosts). `check` labels the failure. The
 * rows load after the page first draws, so the row index is polled until
 * the sample is there, never read once (Sol W4-S1).
 * @param {import("@playwright/test").Page} page
 * @param {{ check?: string, click?: boolean }} [opts]
 */
async function openDossier(page, { check = "RC-5", click = true } = {}) {
  let key = -1;
  await expect
    .poll(
      async () =>
        (key = await page.evaluate(
          (company) => (window.JobBored.getPipelineJobs() || []).findIndex((j) => j && j.company === company),
          DOSSIER_COMPANY,
        )),
      { message: `[${check}:row] ${DOSSIER_COMPANY} is not in the page's pipeline`, timeout: 20_000 },
    )
    .toBeGreaterThanOrEqual(0);
  const open = page.locator(SEAMS.homeRegions.join(", ")).locator(`${SEAMS.openDossier}[${SEAMS.todayKey}="${key}"]`);
  await expect(open, `[${check}:open] no open-dossier control on the ${DOSSIER_COMPANY} row on the morning page`).toHaveCount(1);
  await expect(open, `[${check}:open] the open-dossier control on the ${DOSSIER_COMPANY} row is not visible`).toBeVisible();
  if (!click) return key;
  await open.click();
  await expect(page.locator(SEAMS.role), `[${check}:open] the dossier view did not open`).toBeVisible();
  return key;
}

/**
 * Where each sample role is drawn on the morning page: every card carrying
 * its key in the three hosts, the section around each, and the owner
 * JobBoredToday.data.getOwnership gives it (with the inbox's ready roles).
 * @param {import("@playwright/test").Page} page
 */
async function sampleRolePlaces(page) {
  return page.evaluate(({ companies, seams }) => {
    const jobs = window.JobBored.getPipelineJobs() || [];
    const cards = seams.homeRegions.flatMap((sel) => [...document.querySelectorAll(`${sel} ${seams.morningCard}`)]);
    const readyKeys = {};
    for (const card of cards) {
      const section = card.closest(`[${seams.morningSectionAttr}]`);
      const role = card.getAttribute(seams.morningRoleAttr);
      if (role && section && section.getAttribute(seams.morningSectionAttr) === "ready") readyKeys[role] = true;
    }
    const today = window.JobBoredToday && window.JobBoredToday.data;
    const own = today && typeof today.getOwnership === "function" ? today.getOwnership({ readyKeys }) : null;
    return companies.map((company) => {
      const key = String(jobs.findIndex((j) => j && j.company === company));
      const mine = cards.filter((c) => c.getAttribute(seams.morningRoleAttr) === key);
      return {
        company,
        key,
        owner: own && own.byKey ? own.byKey[key] || null : undefined,
        places: mine.map((c) => {
          const section = c.closest(`[${seams.morningSectionAttr}]`);
          return {
            section: section ? section.getAttribute(seams.morningSectionAttr) : null,
            owner: c.getAttribute(seams.morningOwnerAttr),
            shows: (c.textContent || "").includes(company),
          };
        }),
      };
    });
  }, {
    companies: [...SAMPLE_COMPANIES],
    seams: {
      homeRegions: [...SEAMS.homeRegions],
      morningCard: SEAMS.morningCard,
      morningSectionAttr: SEAMS.morningSectionAttr,
      morningRoleAttr: SEAMS.morningRoleAttr,
      morningOwnerAttr: SEAMS.morningOwnerAttr,
    },
  });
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
  await expect(page.locator(SEAMS.morningReady), "[RC-3:morning] the morning page never reached its ready state").toBeVisible({ timeout: 30_000 });
  await expect(page.locator(SEAMS.morningHead), "[RC-3:head] the morning head has no title").toBeVisible();
  expect((await page.locator(SEAMS.morningHead).innerText()).trim().length, "[RC-3:head] the morning head title is empty").toBeGreaterThan(0);
  for (const sel of SEAMS.homeRegions) {
    await expect(page.locator(sel), `[RC-3:hosts] ${sel} is not visible on the morning page`).toBeVisible();
  }
  // A section root may be a host itself ("needs" is the Today region).
  const sectionOnHome = (/** @type {string} */ id) =>
    page.locator(SEAMS.homeRegions.flatMap((r) => [`${r}${SEAMS.morningSection(id)}`, `${r} ${SEAMS.morningSection(id)}`]).join(", "));
  for (const id of SEAMS.morningSections) {
    await expect(sectionOnHome(id), `[RC-3:sections] the ${id} section is not on the morning page exactly once`).toHaveCount(1);
  }
  for (const id of SEAMS.morningVisibleSections) {
    await expect(sectionOnHome(id), `[RC-3:sections] the ${id} section is not visible`).toBeVisible();
  }

  // Each sample role is drawn once, by the section getOwnership gives it.
  await expect
    .poll(async () => (await sampleRolePlaces(page)).filter((r) => r.places.length !== 1).map((r) => r.company), {
      message: "[RC-3:roles] a sample role is not drawn exactly once across the morning, today and brief sections",
      timeout: 15_000,
    })
    .toEqual([]);
  const places = await sampleRolePlaces(page);
  for (const r of places) {
    const [where] = r.places;
    expect(r.owner, `[RC-3:owner] getOwnership gives ${r.company} no owner`).toBeTruthy();
    expect(where.section, `[RC-3:owner] ${r.company} is drawn in "${where.section}", but getOwnership gives it to "${r.owner}"`).toBe(r.owner);
    expect(where.owner, `[RC-3:owner] ${r.company}'s card names owner "${where.owner}", not "${r.owner}"`).toBe(r.owner);
    expect(where.shows, `[RC-3:roles] ${r.company}'s card does not show its company`).toBe(true);
  }
  // The interview-tomorrow row keeps its open-dossier control (C-13).
  await openDossier(page, { check: "RC-3", click: false });
  await expect(page.locator(SEAMS.pipeline), "[RC-3:view] Pipeline is visible on the morning page").toBeHidden();
  await expect(page.locator(SEAMS.role), "[RC-3:view] the dossier is visible on the morning page").toBeHidden();
  const nav = page.getByRole("navigation", { name: SEAMS.viewsNav });
  await expect(nav.getByRole("button", { name: /Today/ }), "[RC-3:nav] Today is not the current view").toHaveAttribute("aria-current", "page");
  for (const name of SEAMS.viewNames) {
    await expect(nav.getByRole("button", { name: new RegExp(name) }), `[RC-3:nav] the ${name} view is missing from the top bar`).toBeVisible();
  }
  await shot(page, "release-check-01-morning-desktop.png");

  await page.setViewportSize(NARROW);
  for (const sel of SEAMS.homeRegions) {
    await expect(page.locator(sel), `[RC-3:narrow] ${sel} is not visible at 390 px`).toBeVisible();
  }
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow, "[RC-3:narrow] the page scrolls sideways at 390 px").toBeLessThanOrEqual(1);
  await shot(page, "release-check-02-morning-narrow.png");

  // ...and that control still opens the dossier.
  await page.setViewportSize(DESKTOP);
  await openDossier(page, { check: "RC-3" });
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

/** @param {string} url */
async function apiJson(url) {
  const res = await fetch(url, { signal: AbortSignal.timeout(10_000) });
  return { status: res.status, body: await res.json().catch(() => null) };
}

test("RC-8 Ready for your approval", async ({ page, rc }) => {
  await boot(page);
  // The real provider, registered by the page as shipped (not the fixture one).
  const provider = await page.evaluate((name) => {
    const p = window[name];
    const cfg = window.COMMAND_CENTER_CONFIG || {};
    return p
      ? { version: p.version, getState: typeof p.getState === "function", act: typeof p.act === "function", fixture: cfg.roleWorkflowFixture === true }
      : null;
  }, SEAMS.inbox.provider);
  expect(provider, "[RC-8:provider] window.JobBoredInbox is not registered").not.toBeNull();
  expect(provider && provider.getState && provider.act && provider.version === 1, "[RC-8:provider] window.JobBoredInbox does not have the inbox contract (version 1, getState, act)").toBe(true);
  expect(provider && provider.fixture, "[RC-8:provider] the page is in fixture mode, so its inbox is sample data").toBe(false);

  // The driver's prepare run made real documents, or RC-8 says why not.
  expect(INBOX_PASS, "[RC-8:documents] the driver's inbox pass did not run").not.toBeNull();
  expect(INBOX_PASS && INBOX_PASS.ok, `[RC-8:documents] ${INBOX_PASS ? INBOX_PASS.detail : "no inbox pass"}`).toBe(true);
  // C4, source mode: the browser that printed those PDFs reached nothing outside, by its own network log
  // (pdf-netlog-hook.mjs). Chrome on macOS ignores the refusing proxy, so the proxy log alone is blind.
  // C5: and each launch's log shows the wall in force (its dead proxy, no direct route, the resolver
  // rule), from the hook's probe request; a quiet browser without the wall fails here too.
  if (MODE === "source") {
    const pdfNetwork = INBOX_PASS.pdfNetwork;
    expect.soft(pdfNetwork ? pdfNetwork.problems : ["no network log of the PDF browser was read"], `[RC-8:pdf-egress] ${pdfNetwork ? pdfNetwork.detail : "the driver read no PDF browser network log"}`).toEqual([]);
  }
  const run = await apiJson(`${API}/api/workflow/autopilot/runs/${encodeURIComponent(INBOX_PASS.runId)}`);
  const byRun = (run.body?.roles || []).find((r) => r.roleId === INBOX_ROLE_ID);
  expect(byRun && ["ready", "documents_ready"].includes(byRun.outcome), `[RC-8:run] the prepare run did not make ${INBOX_SAMPLE.company} ready (${byRun ? byRun.outcome : "not chosen"})`).toBe(true);
  const inbox = await apiJson(`${API}/api/workflow/inbox?sheetId=${encodeURIComponent(INBOX_SHEET_ID)}`);
  const served = (inbox.body?.items || []).find((i) => i.itemId === INBOX_ITEM_ID);
  const pdf = served && served.packet ? served.packet.files.find((f) => f.format === "pdf") : null;
  expect(pdf, "[RC-8:pdf] the prepared application has no PDF file").toBeTruthy();
  const pdfUrl = new URL(pdf.url, API);
  expect(pdfUrl.origin, "[RC-8:pdf] the PDF is not served by the check API").toBe(API);
  const bytes = Buffer.from(await (await fetch(pdfUrl, { signal: AbortSignal.timeout(10_000) })).arrayBuffer());
  expect(bytes.subarray(0, 5).toString("latin1"), "[RC-8:pdf] the PDF file is not a PDF").toBe("%PDF-");

  // The card, in "Ready for your approval", for that role.
  const card = page.locator(`${SEAMS.inbox.section} ${SEAMS.inbox.card(INBOX_ITEM_ID)}`);
  await expect(card, `[RC-8:card] no card for ${INBOX_SAMPLE.company} in Ready for your approval`).toBeVisible({ timeout: 30_000 });
  await expect(card, "[RC-8:card] the card is not in the ready state").toHaveAttribute(SEAMS.inbox.stateAttr, "ready");
  await expect(card, "[RC-8:card] the card does not name the company").toContainText(INBOX_SAMPLE.company);
  const item = await page.evaluate(
    ({ name, id }) => (window[name].getState().items || []).find((i) => i.id === id) || null,
    { name: SEAMS.inbox.provider, id: INBOX_ITEM_ID },
  );
  expect(item && item.kind, "[RC-8:card] the provider does not list the prepared application").toBe("application");
  expect(item && item.sends, "[RC-8:card] the item says it sends something").toBe(false);
  expect(item && item.verbs, "[RC-8:card] the card offers no Edit").toContain("edit");

  // Edit opens the tabbed dossier on the documents tab.
  await card.locator(SEAMS.inbox.action(INBOX_ITEM_ID, "edit")).click();
  await expect(page.locator(SEAMS.role), "[RC-8:edit] Edit did not open the dossier").toBeVisible({ timeout: 15_000 });
  await expect(page.locator(`${SEAMS.role} ${SEAMS.dossier}`), "[RC-8:edit] the tabbed dossier did not render").toHaveCount(1);
  const tab = page.locator(`${SEAMS.dossierTabs}[${SEAMS.dossierTabAttr}="${SEAMS.inbox.documentsTab}"]`);
  await expect(tab, "[RC-8:edit] Edit did not open the documents tab").toHaveAttribute("aria-current", "page", { timeout: 15_000 });
  await expect(page.locator(SEAMS.dossierPage(SEAMS.inbox.documentsTab)), "[RC-8:edit] the documents panel is hidden").toBeVisible();

  // Nothing left the Mac: no outside sends from the page, no server attempt.
  const egress = EGRESS_LOG && existsSync(EGRESS_LOG) ? readFileSync(EGRESS_LOG, "utf8").trim().split("\n").filter(Boolean) : [];
  expect.soft(rc.records.externalWritesBlocked, "[RC-8:fence] the page tried to send something outside").toEqual([]);
  expect.soft(egress, "[RC-8:fence] the check stack tried to reach the outside").toEqual([]);
});

/**
 * RC-9 (W4-S5): the journey's opening inside the packaged app's own hidden
 * window, reached over the debugging port the app opens in hold mode. The
 * page is signed in only by the bridge's smoke sign-in (google-auth.mjs):
 * no browser-staged session, so passing the gate proves the window's own
 * sign-in path. Source mode has no app window: the driver reports this
 * check as not applicable there, never as passed.
 */
test("RC-9 App window", async ({ browserName }, testInfo) => {
  void browserName;
  test.skip(!CDP_PORT, "not applicable in source mode: the checkout runs under Node, with no app window");
  const browser = await chromium.connectOverCDP(`http://127.0.0.1:${CDP_PORT}`, { timeout: 20_000 });
  const pageErrors = [];
  let records = null;
  let sheets = { reads: [], writes: [] };
  try {
    const context = browser.contexts()[0];
    // The app leaves its window on the starting page in this mode: nothing
    // from the dashboard has loaded yet, so the fence below precedes it all.
    const page = context?.pages().find((p) => p.url().startsWith("file:") && p.url().endsWith("/starting.html"));
    expect(page, `[RC-9:window] the app window is not waiting on its starting page (windows: ${(context?.pages() || []).map((p) => p.url()).join(", ") || "none"})`).toBeTruthy();
    page.on("pageerror", (err) => pageErrors.push(String(err && err.message ? err.message : err)));
    // The fence goes on before the window's first load of the dashboard.
    records = await installWindowFence(context, page, PORTS);
    await page.addInitScript(
      ({ key, sheetId }) => {
        // Only the sample Sheet's id: the sign-in comes from the bridge.
        const saved = JSON.parse(globalThis.localStorage.getItem(key) || "{}");
        saved.sheetId = sheetId;
        delete saved.jobPostingScrapeUrl;
        globalThis.localStorage.setItem(key, JSON.stringify(saved));
      },
      { key: CONFIG_OVERRIDES_KEY, sheetId: DISPOSABLE_AUTH.sheetId },
    );
    // Canary: the same dashboard under another host name, where the app's
    // preload withholds the bridge (it is exposed on the app origin only).
    const target = BREAK === "window-bridge-missing" ? `http://localhost:${PORTS.dashboard}/` : `${APP_ORIGIN}/`;
    await page.goto(target, { waitUntil: "load" });
    await page.evaluate(async () => {
      await globalThis.CommandCenterUserContent.completeInfraSetup();
      await globalThis.CommandCenterUserContent.completeOnboarding();
    });
    await page.reload({ waitUntil: "load" });

    const seen = await page.evaluate((name) => {
      const bridge = window[name];
      const caps = bridge && bridge.info && bridge.info.capabilities;
      return {
        origin: String(location.origin),
        bridge: typeof bridge,
        googleSignIn: caps ? caps.googleSignIn : undefined,
        hasGoogle: !!(bridge && bridge.google),
      };
    }, SEAMS.bridge);
    // Soft, so a canary sees every reason at once (as RC-7 does).
    expect.soft(seen.origin, "[RC-9:origin] the app window does not show the check dashboard").toBe(APP_ORIGIN);
    expect.soft(seen.bridge, "[RC-9:bridge] window.jobboredDesktop is missing in the app window").toBe("object");
    expect.soft(seen.googleSignIn, "[RC-9:sign-in] the bridge does not offer Google sign-in (info.capabilities.googleSignIn)").toBe(true);
    expect.soft(seen.hasGoogle, "[RC-9:sign-in] the bridge has no google.* methods").toBe(true);

    const gate = page.locator(SEAMS.signInGate);
    await expect(gate, "[RC-9:gate] the sign-in gate still covers the page after the smoke sign-in").toBeHidden({ timeout: 30_000 });
    await expect(page.locator("body"), "[RC-9:morning] the window did not open on the morning view").toHaveAttribute(SEAMS.viewAttr, SEAMS.morningView);
    await expect(page.locator(morningHead()), "[RC-9:morning] the morning page did not render in the app window").toBeVisible({ timeout: 30_000 });
    await expect(page.locator(SEAMS.today), `[RC-9:morning] the sample rows did not reach the app window (${DOSSIER_COMPANY} missing)`).toContainText(DOSSIER_COMPANY);
    sheets = await page.evaluate((key) => globalThis[key] || { reads: [], writes: [] }, WINDOW_SHEETS_LOG);
    expect.soft(sheets.writes, "[RC-9:network] the app window tried to write to the Sheet").toEqual([]);
    const forbidden = FORBIDDEN_LISTS.flatMap((list) => records[list].map((r) => `${list}: ${r}`));
    expect.soft(forbidden, "[RC-9:network] the app window touched a live port or tried to send something").toEqual([]);
    expect.soft(pageErrors, "[RC-9:errors] uncaught page errors in the app window").toEqual([]);
    await page.evaluate(() => document.fonts.ready.then(() => true));
    await page.screenshot({ path: join(OUT, WINDOW_SCREENSHOT), fullPage: true });
  } finally {
    if (records) {
      mkdirSync(JOURNAL, { recursive: true });
      writeFileSync(
        join(JOURNAL, `RC-9-try${testInfo.retry}.json`),
        JSON.stringify(
          { id: "RC-9", status: testInfo.status, records: { ...records, sheetWrites: [...records.sheetWrites, ...sheets.writes] }, pageErrors, consoleErrors: [], assetFailures: [], rolesStatuses: [] },
          null,
          2,
        ),
      );
    }
    // Disconnects only: the app keeps its window and servers until the driver lets go.
    await browser.close().catch(() => {});
  }
});
