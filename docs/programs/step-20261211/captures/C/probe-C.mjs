#!/usr/bin/env node
/* global document, window -- referenced only inside page.evaluate callbacks */
/**
 * paint-capture.mjs — one deterministic screenshot set of every JobBored surface.
 *
 *   node tools/paint-capture.mjs --out <dir> [--only <id,id>] [--theme <name>]
 *                                [--widths 1440,390] [--browser <path>] [--list]
 *
 * Writes `<out>/<id>-<width>.png` (full page unless noted) and
 * `<out>/manifest.json` ({ head, timestamp, theme, widths, shots: [...] }).
 * `--only` takes exact ids or prefixes ending in "-" (e.g. `settings-`).
 * `--list` prints the surface ids and exits.
 *
 * Hermetic: the dashboard runs in-process through tests/e2e-fixtures/
 * hermetic-harness.mjs. No Google account, no network, no config.js. Every
 * off-origin request is answered by the fence or a stub below, or aborted.
 *
 * Determinism: one headless Chromium, a fresh context per shot, reduced
 * motion, fixed locale/timezone, a fixed clock (FIXED_NOW) that also anchors
 * every fixture date, fonts awaited and running animations settled.
 *
 * A surface that cannot be reached records ok:false with the reason and the
 * run continues. Exit 0 when every CORE surface succeeded at every width.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { chromium } from "@playwright/test";
import { cachedChromiumCandidates } from "../../../../../tools/paint-chromium.mjs";
import {
  DISPOSABLE_AUTH,
  HERMETIC_APPLICATION_SLUG,
  PIPELINE_HEADERS,
  REPO_ROOT,
  installHermeticNetworkFence,
  installScribeEditApi,
  stageSignedInDisposableAuth,
  startHermeticApp,
} from "../../../../../tests/e2e-fixtures/hermetic-harness.mjs";
import {
  detailLegacy,
  detailRunA,
  listPage1,
  listPage2,
  sheetValues as runsSheetValues,
} from "../../../../../tests/runhist-fe-fixtures.mjs";
import { renderDocument, retargetModel } from "../../../../../server/materials-render.mjs";
import { resolveFamily } from "../../../../../server/materials-templates.mjs";
import { applyOps, deriveNodes } from "../../../../../server/materials-nodes.mjs";

/* ------------------------------------------------------------------ */
/* CLI                                                                  */
/* ------------------------------------------------------------------ */

function parseArgs(argv) {
  const out = { out: "", only: [], theme: "", widths: [1440, 390], list: false, focusAudit: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const next = () => {
      const v = argv[i + 1];
      if (v == null) throw new Error(`${arg} needs a value`);
      i += 1;
      return v;
    };
    if (arg === "--out") out.out = next();
    else if (arg === "--only") out.only = next().split(",").map((s) => s.trim()).filter(Boolean);
    else if (arg === "--theme") out.theme = next().trim();
    else if (arg === "--widths") {
      out.widths = next().split(",").map((s) => Number.parseInt(s, 10)).filter((n) => n > 0);
    } else if (arg === "--list") out.list = true;
    else if (arg === "--focus-audit") out.focusAudit = true;
    else if (arg === "--shadow-audit") out.shadowAudit = true;
    else if (arg === "--button-audit") out.buttonAudit = true;
    else if (arg === "--help" || arg === "-h") out.help = true;
    else throw new Error(`unknown argument: ${arg}`);
  }
  return out;
}

const USAGE =
  "usage: node tools/paint-capture.mjs --out <dir> [--only <id,id|prefix->] [--theme <name>] [--widths 1440,390] [--browser <path>] [--list]";

/* Heights paired with the two canonical widths; any other width gets 900. */
const HEIGHTS = { 1440: 900, 390: 844 };

/* ------------------------------------------------------------------ */
/* Fixed clock and fixtures                                             */
/* ------------------------------------------------------------------ */

const TIMEZONE = "America/Chicago";
const FIXED_NOW = new Date("2026-12-11T15:00:00.000Z"); // 09:00 in Chicago
const BASE_DAY = Date.UTC(2026, 11, 11, 12);

/** YYYY-MM-DD, `offset` days from the fixed "today". */
function day(offset) {
  return new Date(BASE_DAY + offset * 86_400_000).toISOString().slice(0, 10);
}
function hoursAgoIso(h) {
  return new Date(FIXED_NOW.getTime() - h * 3_600_000).toISOString();
}

/** One Sheet row in PIPELINE_HEADERS order. */
function row(f) {
  const byHeader = {
    "Date Found": f.found ?? day(-3),
    Title: f.title,
    Company: f.company,
    Location: f.location || "Remote",
    Link: f.link || `https://jobs.${f.company.toLowerCase().replace(/[^a-z0-9]+/g, "-")}.test/${f.title.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`,
    Source: f.source || "Greenhouse",
    Salary: f.salary || "",
    "Fit Score": f.fit == null ? "" : String(f.fit),
    Priority: f.priority || "",
    Tags: f.tags || "",
    "Fit Assessment": f.assessment || "",
    Contact: f.contact || "",
    Status: f.status || "New",
    "Applied Date": f.applied || "",
    Notes: f.notes || "",
    "Follow-up Date": f.followUp || "",
    "Talking Points": f.talking || "",
    "Last contact": f.lastContact || "",
    "Did they reply?": f.replied || "",
    "Match Score": f.fit == null ? "" : String(f.fit * 10),
    Favorite: f.favorite ? "TRUE" : "",
  };
  return PIPELINE_HEADERS.map((h) => byHeader[h] ?? "");
}

/* Fictional companies only. The Acme / Platform Engineer row is the harness's
   HERMETIC_APPLICATION_SLUG, so the Scribe stub answers for it. */
const PIPELINE_ROWS = [
  row({ title: "Platform Engineer", company: "Acme", status: "New", fit: 9, priority: "🔥",
    salary: "$150k–$180k", tags: "Node.js, distributed systems", found: day(-1),
    assessment: "Strong fit for a platform background: owns developer tooling and reliability.",
    talking: "Discuss reliability ownership and developer tooling.", source: "Journey worker" }),
  row({ title: "Staff Product Designer", company: "Northwind Analytics", status: "New", fit: 8,
    priority: "⚡", salary: "$185k–$215k", location: "Remote - US", tags: "Design systems", found: day(0) }),
  row({ title: "Senior Frontend Engineer", company: "Kestrel Health", status: "New", fit: 6,
    salary: "$160k–$180k", location: "Hybrid - Austin, TX", found: day(-2) }),
  row({ title: "Design Systems Lead", company: "Meridian Labs", status: "Researching", fit: 9,
    priority: "🔥", salary: "$190k–$230k", location: "Austin, TX", favorite: true,
    contact: "Dana Whitfield (Talent Partner)", notes: "Recruiter: Dana", followUp: day(2), found: day(-5) }),
  row({ title: "Product Engineer, Growth", company: "Chronicle", status: "Researching", fit: 7,
    priority: "⚡", salary: "$170k–$200k", found: day(-4) }),
  row({ title: "Senior Software Engineer", company: "Juniper Labs", status: "Applied", fit: 8,
    priority: "⚡", salary: "$175k–$205k", applied: day(-9), followUp: day(-2), found: day(-12) }),
  row({ title: "Frontend Platform Engineer", company: "Lumen Robotics", status: "Applied", fit: 5,
    salary: "$140k–$160k", location: "On-site - Denver, CO", applied: day(-4), found: day(-8) }),
  row({ title: "Full-Stack Engineer", company: "Umbrella Retail", status: "Applied", fit: 4,
    priority: "↓", salary: "$120k–$140k", applied: day(-15), found: day(-20) }),
  row({ title: "Frontend Engineer", company: "Tidewater", status: "Phone Screen", fit: 7,
    salary: "$155k–$175k", replied: "Yes", lastContact: day(-3), applied: day(-14), found: day(-18) }),
  row({ title: "Engineering Manager, Web", company: "Vandelay Industries", status: "Phone Screen",
    fit: 6, salary: "$200k–$230k", location: "New York, NY", applied: day(-10), found: day(-16) }),
  row({ title: "Senior UI Engineer", company: "Globex", status: "Interviewing", fit: 8, priority: "🔥",
    salary: "$180k–$210k", replied: "Yes", lastContact: day(-1), followUp: day(1), applied: day(-21), found: day(-25) }),
  row({ title: "Staff Engineer, Design Infrastructure", company: "Initech", status: "Interviewing",
    fit: 9, priority: "⚡", salary: "$220k–$260k", applied: day(-24), found: day(-30) }),
  row({ title: "Principal Frontend Engineer", company: "Hooli", status: "Offer", fit: 8, priority: "🔥",
    salary: "$240k–$280k", replied: "Yes", lastContact: day(0), applied: day(-35), found: day(-40) }),
  row({ title: "Web Engineer", company: "Soylent Systems", status: "Rejected", fit: 5,
    salary: "$130k–$150k", applied: day(-30), found: day(-38) }),
];

const PROFILE = {
  version: 1,
  identity: {
    targetRoles: ["Frontend Engineer", "Design Systems"],
    targetSeniority: "senior",
    primaryNarrative: "I build design systems and fast web platforms for product teams.",
  },
  strengths: [{ name: "Design systems", evidence: "Shipped a token pipeline used by 40 engineers." }],
  hardConstraints: {
    workMode: "any",
    acceptableLocations: [],
    salaryFloor: 140000,
    salaryRequired: false,
    skipTitles: [],
    workAuth: "us_citizen",
  },
  wants: ["Owning a platform end to end"],
  avoids: [],
};

const DISCOVERY = {
  targetRoles: "Frontend Engineer, Design Systems Engineer",
  seniority: "senior",
  keywordsInclude: "design systems, React",
  keywordsExclude: "",
  maxLeadsPerRun: "15",
  groundedWebEnabled: true,
  sourcePreset: "browser_plus_ats",
  companyBlocklist: [],
};

const QUEUE = [
  { slug: HERMETIC_APPLICATION_SLUG, company: "Acme", title: "Platform Engineer", feature: "cover_letter",
    requestedAt: hoursAgoIso(0.1), progress: { phase: "drafting", message: "Drafting the cover letter.", attempt: 1 } },
  { slug: "meridian-labs-design-systems-lead", company: "Meridian Labs", title: "Design Systems Lead",
    feature: "resume", requestedAt: hoursAgoIso(0.05), progress: { phase: "queued" } },
];

const SEARCH_PLAN = {
  planVersion: 1,
  generatedAt: hoursAgoIso(30),
  seed: "a1",
  selected: { skill: "React", industry: "SaaS", companyType: "startup", adjacentTitle: "UI Engineer" },
  facets: { roles: ["Frontend engineer"], locations: ["Remote", "Austin"], seniority: ["Senior"] },
  query: {
    targetRoles: "Frontend engineer, UI Engineer",
    locations: "Remote",
    seniority: "Senior",
    remotePolicy: "Remote only",
    keywordsInclude: "React, design systems",
    keywordsExclude: "agency",
  },
};
const HUNT_CLUSTERS = [
  { key: "sk_frontend_remote", label: "frontend engineer · remote, austin · senior", searchPlan: SEARCH_PLAN,
    runCount: 4, repeating: true, leadsWritten: 14, leadsUpdated: 6, meanFit: 7, lastRunAt: hoursAgoIso(7),
    lastRunId: "run_a3", score: 3, huntId: "hunt_frontend",
    trend: [3, 2, 1, 0].map((n) => ({ runId: `run_a${n}`, at: hoursAgoIso(7 + (3 - n) * 24), written: 2 + n * 2, updated: n })) },
  { key: "sk_design_systems", label: "design systems engineer · remote", searchPlan: SEARCH_PLAN,
    runCount: 2, repeating: true, leadsWritten: 5, leadsUpdated: 1, meanFit: 8, lastRunAt: hoursAgoIso(31),
    lastRunId: "run_b1", score: 2, huntId: null,
    trend: [1, 0].map((n) => ({ runId: `run_b${n}`, at: hoursAgoIso(31 + (1 - n) * 24), written: 2 + n, updated: 0 })) },
  { key: "sk_once", label: "staff ui engineer · new york", searchPlan: SEARCH_PLAN, runCount: 1,
    repeating: false, leadsWritten: 2, leadsUpdated: 0, meanFit: 6, lastRunAt: hoursAgoIso(80),
    lastRunId: "run_c0", score: 1, huntId: null, trend: [] },
];
const HUNTS = [
  { id: "hunt_frontend", name: "Frontend engineer · remote", status: "active", searchPlan: SEARCH_PLAN,
    effectivePlan: SEARCH_PLAN, tweaks: {}, searchKey: "sk_frontend_remote", explorationShare: 0.3,
    schedule: { kind: "daily", hour: 8, minute: 0 }, timezone: TIMEZONE, nextRunAt: hoursAgoIso(-23),
    lastRunAt: hoursAgoIso(1), queuedAt: null, lastError: null,
    runs: [
      { runId: "run_h2", trigger: "scheduled-hunt", dispatchedAt: hoursAgoIso(1), written: 5, updated: 2, fitAvg: 7.4 },
      { runId: "run_h1", trigger: "scheduled-hunt", dispatchedAt: hoursAgoIso(25), written: 1, updated: 4 },
    ] },
];

/* Scribe: the editor fixture model, as scribe-v2.spec.mjs loads it. */
const SCRIBE_FAMILY = "dossier";
function scribeModel() {
  return retargetModel(
    JSON.parse(readFileSync(join(REPO_ROOT, "docs/programs/editor-20260927/fixtures/model.json"), "utf8")),
    resolveFamily(SCRIBE_FAMILY),
  );
}
function scribeManifest() {
  const at = hoursAgoIso(26);
  const doc = (type, label, stem) => ({
    type, label, status: "ready", primary: `${stem}.pdf`, lastModifiedAt: at,
    files: [
      { filename: `${stem}.pdf`, format: "pdf", size: 120000, modifiedAt: at },
      { filename: `${stem}.html`, format: "html", size: 40000, modifiedAt: at },
    ],
  });
  return {
    slug: HERMETIC_APPLICATION_SLUG, company: "Acme", title: "Platform Engineer", derived: false,
    updatedAt: at, template: { family: SCRIBE_FAMILY, source: "draft" },
    documents: [doc("resume", "Tailored Resume", "resume"), doc("cover_letter", "Cover Letter", "cover-letter")],
  };
}

/* ------------------------------------------------------------------ */
/* Page helpers                                                         */
/* ------------------------------------------------------------------ */

const json = (body, status = 200) => ({
  status,
  contentType: "application/json",
  headers: { "access-control-allow-origin": "*" },
  body: JSON.stringify(body),
});

/** Wait for fonts, then let every running animation finish (settleLayout). */
async function settle(page, extraMs = 250) {
  await page.evaluate(async () => {
    await document.fonts.ready;
    const running = document.getAnimations().filter((a) => a.playState === "running");
    await Promise.all(running.map((a) => a.finished.catch(() => {})));
    await new Promise((done) => window.requestAnimationFrame(() => done()));
  });
  await page.waitForLoadState("networkidle", { timeout: 2_500 }).catch(() => {});
  if (extraMs) await page.waitForTimeout(extraMs);
  await page.mouse.move(0, 0);
}

/** Serve PIPELINE_ROWS for Sheet GETs (the DiscoveryRuns tab gets the runs
 *  fixture, any other non-Pipeline tab an empty range); accept writes. */
async function serveSheet(page, rows = PIPELINE_ROWS) {
  await page.route("https://sheets.googleapis.com/**", async (route) => {
    if (route.request().method() !== "GET") {
      await route.fulfill(json({ updatedCells: 1 }));
      return;
    }
    const url = decodeURIComponent(route.request().url());
    if (url.includes("DiscoveryRuns")) {
      await route.fulfill(json({ range: "DiscoveryRuns!A1:K", majorDimension: "ROWS", values: runsSheetValues() }));
      return;
    }
    await route.fulfill(json({ range: "Pipeline!A:ZZ", majorDimension: "ROWS", values: [PIPELINE_HEADERS, ...rows] }));
  });
}

/** Worker stubs on the disposable discovery origin: runs history and hunts. */
async function serveWorker(page) {
  const origin = DISPOSABLE_AUTH.discoveryOrigin;
  await page.route(`${origin}/runs**`, async (route) => {
    const url = new URL(route.request().url());
    if (route.request().method() === "OPTIONS") return route.fulfill({ status: 204, headers: { "access-control-allow-origin": "*", "access-control-allow-headers": "*" } });
    if (url.pathname === "/runs") {
      return route.fulfill(json(url.searchParams.get("before") === "cursor_1" ? listPage2() : listPage1()));
    }
    const m = /^\/runs\/([^/]+)$/.exec(url.pathname);
    if (m) return route.fulfill(json(m[1] === "run_a" ? detailRunA() : { ...detailLegacy(), runId: m[1] }));
    return route.fallback();
  });
  await page.route(`${origin}/hunts**`, async (route) => {
    const url = new URL(route.request().url());
    if (route.request().method() === "OPTIONS") return route.fulfill({ status: 204, headers: { "access-control-allow-origin": "*", "access-control-allow-headers": "*" } });
    if (url.pathname === "/hunts") return route.fulfill(json({ ok: true, hunts: HUNTS }));
    if (url.pathname === "/hunts/hitlist") return route.fulfill(json({ ok: true, clusters: HUNT_CLUSTERS }));
    return route.fulfill(json({ ok: true }));
  });
}

/** Same-origin /profile answers with a fictional fit profile. */
async function serveProfile(page, baseUrl) {
  await page.route(`${baseUrl}/profile`, (route) =>
    route.request().method() === "GET" ? route.fulfill(json({ ok: true, profile: PROFILE })) : route.fallback(),
  );
}

async function serveQueue(page) {
  await page.route(`${DISPOSABLE_AUTH.materialsOrigin}/api/applications/queue`, (route) =>
    route.fulfill(json({ queue: QUEUE })),
  );
}

/** Signed-in, set up, onboarded dashboard with a populated Sheet (shell-today pattern). */
async function bootSignedIn(page, ctx, opts = {}) {
  await installHermeticNetworkFence(page, { baseUrl: ctx.baseUrl, pipelineStartsWithJob: true });
  await serveSheet(page);
  await serveWorker(page);
  await serveProfile(page, ctx.baseUrl);
  if (opts.queue) await serveQueue(page);
  if (opts.beforeBoot) await opts.beforeBoot(page);
  await stageSignedInDisposableAuth(page, DISPOSABLE_AUTH);
  // The Daily Brief recap compares against a "last visit" snapshot that the
  // setup load may or may not have written before the reload. Drop it on
  // every document so each shot is a first visit ("in the last day").
  await page.addInitScript(() => {
    try { window.localStorage.removeItem("jb-brief-seen"); } catch { /* storage blocked */ }
  });
  await page.goto(`${ctx.baseUrl}/?jb-v2=1`, { waitUntil: "load" });
  await page.evaluate(async (discovery) => {
    await window.CommandCenterUserContent.completeInfraSetup();
    await window.CommandCenterUserContent.completeOnboarding();
    await window.CommandCenterUserContent.saveDiscoveryProfile?.(discovery);
  }, DISCOVERY);
  await page.reload({ waitUntil: "load" });
  await page.locator("#dashboard").waitFor({ state: "visible", timeout: 15_000 });
  await page.waitForFunction(() => !!window.JobBoredFlowing?.views?.show, null, { timeout: 15_000 });
  await page.locator(".pipe-sticker").first().waitFor({ state: "attached", timeout: 15_000 });
  await settle(page);
}

async function showView(page, view) {
  await page.evaluate((v) => window.JobBoredFlowing.views.show(v, { focus: false }), view);
  await settle(page);
}

/** Open the dossier for a pipeline card, by clicking it like a person would. */
async function openCard(page, title) {
  await showView(page, "pipeline");
  const card = page.locator(".pipe-sticker", { hasText: title }).first();
  if (!(await card.isVisible())) {
    const expand = page.getByRole("button", { name: /^Expand / });
    const n = await expand.count();
    for (let i = 0; i < n; i += 1) await expand.nth(0).click().catch(() => {});
  }
  await card.click();
  await page.locator('[data-region="role"] .case').waitFor({ state: "visible", timeout: 10_000 });
  await settle(page, 600);
}

async function bootColdStart(page, ctx) {
  await installHermeticNetworkFence(page, { baseUrl: ctx.baseUrl });
  await page.goto(`${ctx.baseUrl}/?greenfield=1`, { waitUntil: "load" });
  await page.waitForSelector("#oneFlowDemoBoard .oneflow-demo__invite", { timeout: 15_000 });
  await settle(page);
}

async function goToBeat(page, beatId) {
  await page.evaluate(async (id) => {
    const prereqs = { resume: ["ai"], discovery: ["fit"], payoff: ["google"] }[id] || [];
    const flow = window.JobBoredOneFlow;
    const done = new Set(flow.getState().completedBeats || []);
    for (const p of prereqs) if (!done.has(p)) await flow.completeBeat(p);
  }, beatId);
  await page.evaluate((id) => window.JobBoredOneFlow.goToBeat(id), beatId);
  await page.waitForFunction(
    (id) => document.querySelector("#oneFlowMount .oneflow-beat")?.dataset.beatId === id,
    beatId,
    { timeout: 10_000 },
  );
  await settle(page);
}

async function openSettings(page, tabId) {
  await page.locator("#settingsBtn").click();
  await page.locator("#settingsModal").waitFor({ state: "visible", timeout: 10_000 });
  await page.locator(`#settings-tab-${tabId}`).click();
  await page.locator(`#settings-panel-${tabId}`).waitFor({ state: "visible", timeout: 10_000 });
  await settle(page, 400);
}

async function openDrawer(page, subtab) {
  await page.evaluate(() => window.openDiscoveryDrawer());
  await page.locator("#discoveryDrawer").waitFor({ state: "visible", timeout: 10_000 });
  if (subtab) {
    await page.locator(`#dd-tab-${subtab}`).click();
    await page.locator(`#dd-panel-${subtab}`).waitFor({ state: "visible", timeout: 10_000 });
  }
  await settle(page, 600);
}

/* ------------------------------------------------------------------ */
/* Surfaces                                                             */
/* Each run(page, ctx) leaves the page in the state to capture and may  */
/* return { element: <selector>, note } for an element shot.            */
/* ------------------------------------------------------------------ */

const BEATS = ["google", "ai", "resume", "details", "voice", "fit", "discovery", "payoff"];
const SETTINGS_TABS = ["google", "ai", "fit-profile", "scraping", "ats-scoring", "upgrades"];

const SURFACES = [
  {
    id: "login-gate",
    core: true,
    async run(page, ctx) {
      // Signed out with a configured Sheet: the gate asks for Google sign-in.
      await installHermeticNetworkFence(page, { baseUrl: ctx.baseUrl });
      await page.addInitScript(({ sheetId, clientId }) => {
        window.localStorage.setItem(
          "command_center_config_overrides",
          JSON.stringify({ sheetId, oauthClientId: clientId }),
        );
      }, { sheetId: DISPOSABLE_AUTH.sheetId, clientId: DISPOSABLE_AUTH.oauthClientId });
      await page.goto(`${ctx.baseUrl}/?jb-v2=1`, { waitUntil: "load" });
      await page.locator("#sheetAccessGateScreen").waitFor({ state: "visible", timeout: 15_000 });
      await page.locator("#sheetAccessGateSignInBtn").waitFor({ state: "visible", timeout: 15_000 });
      await settle(page, 500);
    },
  },
  {
    id: "demo-board",
    core: true,
    async run(page, ctx) {
      await bootColdStart(page, ctx);
    },
  },
  ...BEATS.map((beat) => ({
    id: `onboarding-${beat}`,
    async run(page, ctx) {
      await bootColdStart(page, ctx);
      await page.getByRole("button", { name: "Make it mine", exact: true }).click();
      await page.waitForSelector("#oneFlowMount .oneflow-beat", { timeout: 10_000 });
      await settle(page);
      await goToBeat(page, beat);
    },
  })),
  {
    id: "today",
    core: true,
    async run(page, ctx) {
      await bootSignedIn(page, ctx);
      await showView(page, "today");
      await page.locator('[data-region="today"]').waitFor({ state: "visible" });
    },
  },
  {
    id: "dawn",
    core: true,
    async run(page, ctx) {
      await bootSignedIn(page, ctx);
      await showView(page, "today");
      const dawn = page.locator('[data-region="dawn"]');
      await dawn.waitFor({ state: "visible", timeout: 10_000 });
      await dawn.scrollIntoViewIfNeeded();
      await settle(page);
      return { element: '[data-region="dawn"]', note: "element shot of the Daily Brief region" };
    },
  },
  {
    id: "pipeline",
    core: true,
    async run(page, ctx) {
      await bootSignedIn(page, ctx);
      await showView(page, "pipeline");
      await page.locator('[data-region="pipeline"] .pipe-sticker').first().waitFor({ state: "visible" });
      await settle(page);
    },
  },
  {
    id: "dossier",
    core: true,
    async run(page, ctx) {
      await bootSignedIn(page, ctx);
      await openCard(page, "Design Systems Lead");
    },
  },
  {
    id: "leads",
    core: true,
    async run(page, ctx) {
      await bootSignedIn(page, ctx);
      await page.waitForFunction(() => !!window.JobBoredLeads?.controller?.(), null, { timeout: 10_000 });
      await page.evaluate(({ profile, discovery }) => {
        window.JobBoredLeads.setProfile?.({ ...profile, discoveryProfile: discovery });
      }, { profile: PROFILE, discovery: DISCOVERY });
      await showView(page, "leads");
      await page.locator('[data-region="leads"] .jbl-row').first().waitFor({ state: "visible", timeout: 10_000 });
      await settle(page);
    },
  },
  {
    id: "scribe",
    async run(page, ctx) {
      const runs = [
        { runId: "run-00", createdAt: hoursAgoIso(70), source: "draft", label: "Drafted", model: ctx.scribeModel },
        { runId: "run-01", createdAt: hoursAgoIso(26), source: "edit", prompt: "Shorter summary", model: ctx.scribeModel },
      ];
      await bootSignedIn(page, ctx, {
        async beforeBoot(p) {
          ctx.cleanups.push(await installScribeEditApi(p, {
            slug: HERMETIC_APPLICATION_SLUG, render: renderDocument, applyOps, nodesOf: deriveNodes,
            manifest: scribeManifest, runs,
          }));
        },
      });
      await openCard(page, "Platform Engineer");
      await page.locator('[data-region="role"] .brief-materials [data-doc="resume"]')
        .getByRole("button", { name: "Edit" }).click({ timeout: 10_000 });
      await page.getByRole("dialog", { name: "Scribe" }).waitFor({ state: "visible", timeout: 10_000 });
      await page.frameLocator("jb-scribe .scribe__docscroll iframe")
        .locator(`[data-family="${SCRIBE_FAMILY}"]`).first().waitFor({ timeout: 15_000 });
      await settle(page, 600);
      return { fullPage: false, note: "viewport shot: Scribe is a fixed full-height sheet" };
    },
  },
  {
    id: "materials-queue",
    async run(page, ctx) {
      const seen = [];
      page.on("response", (r) => {
        if (r.url().includes("/api/applications/queue")) seen.push(r.status());
      });
      await bootSignedIn(page, ctx, { queue: true });
      // The strip polls every 30 s when idle; ask it to refresh now.
      await page.evaluate(() => document.dispatchEvent(new window.Event("jb:materials:changed")));
      const region = page.locator('[data-region="materials-queue"]');
      await region.waitFor({ state: "visible", timeout: 10_000 }).catch(async (err) => {
        const state = await page.evaluate(() => {
          const el = document.querySelector('[data-region="materials-queue"]');
          return { hidden: el?.hidden, html: (el?.innerHTML || "").slice(0, 120), display: el ? window.getComputedStyle(el).display : null };
        });
        throw new Error(`${err.message.split("\n")[0]} queue responses=${JSON.stringify(seen)} region=${JSON.stringify(state)}`);
      });
      await settle(page);
      return { element: '[data-region="materials-queue"]', note: "element shot of the queue strip (2 fixture requests)" };
    },
  },
  ...SETTINGS_TABS.map((tab) => ({
    id: `settings-${tab}`,
    core: tab === "google",
    async run(page, ctx) {
      await bootSignedIn(page, ctx);
      await openSettings(page, tab);
      return { fullPage: false, note: "viewport shot: settings is a fixed modal" };
    },
  })),
  {
    id: "discovery-drawer",
    core: true,
    async run(page, ctx) {
      await bootSignedIn(page, ctx);
      await openDrawer(page, null);
      return { fullPage: false, note: "viewport shot: the drawer is a fixed overlay" };
    },
  },
  {
    id: "hunts",
    async run(page, ctx) {
      await bootSignedIn(page, ctx);
      await openDrawer(page, "hunts");
      await page.locator("#dd-panel-hunts [data-hunts-saved] *").first().waitFor({ timeout: 10_000 });
      await settle(page, 400);
      return { fullPage: false, note: "viewport shot: Hunts sub-tab of the drawer" };
    },
  },
  {
    id: "runs-log",
    core: true,
    async run(page, ctx) {
      await bootSignedIn(page, ctx);
      await page.evaluate(() => document.getElementById("runsBtn")?.click());
      await page.locator("#runsTableBody .runs-row").first().waitFor({ state: "visible", timeout: 10_000 });
      await settle(page, 400);
      return { fullPage: false, note: "viewport shot: Runs is a fixed modal" };
    },
  },
  {
    id: "fit-profile",
    async run(page, ctx) {
      await bootSignedIn(page, ctx);
      await page.evaluate(() => window.openFitProfileWizard());
      await page.locator('[role="dialog"]:visible').last().waitFor({ state: "visible", timeout: 10_000 });
      await settle(page, 400);
      return { fullPage: false, note: "viewport shot: fit profile wizard dialog" };
    },
  },
  {
    // Opt-in (extra): not part of the default set, run with --only linkedin-capture.
    id: "linkedin-capture",
    extra: true,
    async run(page, ctx) {
      await bootSignedIn(page, ctx);
      await page.evaluate(() => {
        const modal = document.getElementById("linkedInCaptureModal");
        if (modal) modal.style.display = "flex";
      });
      await page.locator("#linkedInCaptureModal .profile-modal--capture").waitFor({ state: "visible" });
      await settle(page);
      return { fullPage: false };
    },
  },
  {
    id: "legal-privacy",
    async run(page, ctx) {
      await installHermeticNetworkFence(page, { baseUrl: ctx.baseUrl });
      const res = await page.goto(`${ctx.baseUrl}/privacy.html`, { waitUntil: "load" });
      if (!res || !res.ok()) throw new Error(`privacy.html answered ${res?.status()}`);
      await settle(page);
    },
  },
  {
    id: "legal-terms",
    async run(page, ctx) {
      await installHermeticNetworkFence(page, { baseUrl: ctx.baseUrl });
      const res = await page.goto(`${ctx.baseUrl}/terms.html`, { waitUntil: "load" });
      if (!res || !res.ok()) throw new Error(`terms.html answered ${res?.status()}`);
      await settle(page);
    },
  },
  {
    id: "kit",
    async run(page, ctx) {
      await installHermeticNetworkFence(page, { baseUrl: ctx.baseUrl });
      const res = await page.goto(`${ctx.baseUrl}/jb-ui.demo.html`, { waitUntil: "load" });
      if (!res || !res.ok()) throw new Error(`jb-ui.demo.html answered ${res?.status()} (dev server does not serve it)`);
      await settle(page);
    },
  },
];

/* ------------------------------------------------------------------ */
/* Runner                                                               */
/* ------------------------------------------------------------------ */

function selected(id, only) {
  if (!only.length) return true;
  return only.some((o) => (o.endsWith("-") ? id.startsWith(o) : id === o));
}

function gitHead() {
  try {
    return execFileSync("git", ["rev-parse", "HEAD"], { cwd: REPO_ROOT, encoding: "utf8" }).trim();
  } catch {
    return "unknown";
  }
}

/**
 * Launch Playwright's pinned Chromium. When that build is not downloaded
 * (offline machine), fall back to --browser / PAINT_CHROMIUM, then to the
 * newest headless shell already in the Playwright cache. The manifest records
 * the version actually used, so before/after pairs can be checked for drift.
 */
async function launchBrowser(explicit) {
  const tryPath = explicit || process.env.PAINT_CHROMIUM || "";
  if (tryPath) return chromium.launch({ headless: true, executablePath: tryPath });
  try {
    return await chromium.launch({ headless: true });
  } catch (err) {
    if (!/Executable doesn't exist/.test(String(err && err.message))) throw err;
    const candidates = cachedChromiumCandidates();
    if (!candidates.length) throw err;
    console.warn(`pinned Chromium missing; falling back to ${candidates[0]}`);
    return chromium.launch({ headless: true, executablePath: candidates[0] });
  }
}

function withTimeout(promise, ms, label) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

/**
 * --focus-audit: after the shot, give every visible control keyboard focus
 * and report the ones whose :focus-visible state draws no ring (no outline of
 * 2px or more and no box-shadow that differs from the resting one).
 */
async function auditFocusRings(page) {
  await page.keyboard.press("Tab").catch(() => {});
  return page.evaluate(() => {
    const sel = 'button, [role="button"], [role="tab"], [role="switch"], a[href], summary, input[type="checkbox"], input[type="radio"], select';
    const seen = new Set();
    const misses = [];
    let checked = 0;
    for (const el of document.querySelectorAll(sel)) {
      if (!el.getClientRects().length || el.closest("[hidden], [inert]")) continue;
      if (document.activeElement === el) el.blur();
      const cs0 = window.getComputedStyle(el);
      if (cs0.visibility === "hidden" || cs0.display === "none") continue;
      if (el.disabled || el.tabIndex < 0 && !el.matches("[role=tab]")) continue;
      const rest = { shadow: cs0.boxShadow };
      el.focus({ preventScroll: true });
      if (document.activeElement !== el) continue;
      const cs = window.getComputedStyle(el);
      const fv = el.matches(":focus-visible");
      const outline = cs.outlineStyle !== "none" && parseFloat(cs.outlineWidth) >= 2;
      const shadow = cs.boxShadow !== "none" && cs.boxShadow !== rest.shadow;
      checked += 1;
      if (fv && (outline || shadow)) continue;
      const cls = typeof el.className === "string" ? el.className.trim().split(/\s+/).slice(0, 3).join(".") : "";
      const key = el.tagName.toLowerCase() + (cls ? "." + cls : "");
      if (seen.has(key)) continue;
      seen.add(key);
      misses.push({ key, text: (el.textContent || el.getAttribute("aria-label") || "").trim().slice(0, 40), fv });
    }
    document.activeElement?.blur?.();
    return { checked, misses };
  });
}

/**
 * --shadow-audit: list the visible elements that rest with the solid pop
 * shadow (a hard 3px offset at .95 alpha), grouped by their nearest
 * container, so a group with two main actions stands out.
 */
async function auditPopShadows(page) {
  return page.evaluate(() => {
    const out = [];
    for (const el of document.querySelectorAll("body *")) {
      if (!el.getClientRects().length) continue;
      const cs = window.getComputedStyle(el);
      if (cs.visibility === "hidden") continue;
      if (!/0\.95\)\s+[35]px\s+[35]px\s+0px/.test(cs.boxShadow)) continue;
      const r = el.getBoundingClientRect();
      if (r.width < 4 || r.height < 4) continue;
      const cls = typeof el.className === "string" ? el.className.trim().split(/\s+/).slice(0, 3).join(".") : "";
      const parent = el.parentElement;
      const pcls = parent && typeof parent.className === "string" ? parent.className.trim().split(/\s+/)[0] : "";
      out.push({ key: el.tagName.toLowerCase() + (cls ? "." + cls : ""), text: (el.textContent || "").trim().replace(/\s+/g, " ").slice(0, 30), group: (parent ? parent.tagName.toLowerCase() : "") + (pcls ? "." + pcls : "") });
    }
    return out;
  });
}

/**
 * --button-audit: the height, corner radius and font of every visible
 * button, so a button that drifted off the kit's sizes stands out.
 */
async function auditButtons(page) {
  return page.evaluate(() => {
    const out = [];
    const sel = "button, [role='button'], a.jb-btn, .btn, input[type='button'], input[type='submit']";
    for (const el of document.querySelectorAll(sel)) {
      if (!el.getClientRects().length) continue;
      const cs = window.getComputedStyle(el);
      if (cs.visibility === "hidden" || cs.display === "none") continue;
      const r = el.getBoundingClientRect();
      if (r.width < 4 || r.height < 4) continue;
      const cls = typeof el.className === "string" ? el.className.trim().split(/\s+/).slice(0, 2).join(".") : "";
      out.push({
        key: el.tagName.toLowerCase() + (cls ? "." + cls : ""),
        text: (el.textContent || el.getAttribute("aria-label") || "").trim().replace(/\s+/g, " ").slice(0, 24),
        h: Math.round(r.height),
        radius: cs.borderTopLeftRadius,
        font: cs.fontSize + " " + cs.fontWeight + " " + cs.fontFamily.split(",")[0].replace(/"/g, ""),
      });
    }
    return out;
  });
}

async function captureOne(browser, surface, width, opts) {
  const viewport = { width, height: HEIGHTS[width] || 900 };
  const context = await browser.newContext({
    viewport,
    deviceScaleFactor: 1,
    reducedMotion: "reduce",
    colorScheme: opts.theme === "night" ? "dark" : "light",
    locale: "en-US",
    timezoneId: TIMEZONE,
  });
  const page = await context.newPage();
  const ctx = { ...opts.ctx, cleanups: [] };
  const pageErrors = [];
  page.on("pageerror", (e) => pageErrors.push(String(e.message || e).slice(0, 160)));
  try {
    await page.clock.setFixedTime(FIXED_NOW);
    if (opts.theme) {
      await page.addInitScript((theme) => {
        try { window.localStorage.setItem("jb-theme", theme); } catch { /* storage blocked */ }
        // Same attribute the pre-paint snippet and jb-theme.js set: only
        // Night shift writes it; Paper is the attribute's absence.
        if (theme === "night" && document.documentElement) document.documentElement.dataset.theme = "night";
      }, opts.theme);
    }
    const result = (await withTimeout(surface.run(page, ctx), 60_000, surface.id)) || {};
    const file = `${surface.id}-${width}.png`;
    const path = join(opts.out, file);
    const shotOpts = { path, animations: "disabled", caret: "hide" };
    // Drop incidental focus (skip links, focus rings left by a scripted open)
    // so before/after pairs differ only by paint.
    await page.evaluate(() => document.activeElement?.blur?.());
    if (result.element) {
      // Clip a full-page capture to the element. An element screenshot
      // scrolls and stitches, which paints sticky chrome into the middle.
      await page.evaluate(() => window.scrollTo(0, 0));
      await settle(page, 100);
      const box = await page.locator(result.element).first().evaluate((el) => {
        const r = el.getBoundingClientRect();
        return { x: r.left + window.scrollX, y: r.top + window.scrollY, width: r.width, height: r.height };
      });
      if (!box.width || !box.height) throw new Error(`${result.element} has no box`);
      await page.screenshot({ ...shotOpts, fullPage: true, clip: box });
    } else {
      await page.screenshot({ ...shotOpts, fullPage: result.fullPage !== false });
    }
    const notes = [result.note, pageErrors.length ? `page errors: ${pageErrors.join(" | ")}` : ""].filter(Boolean);
    const focus = opts.focusAudit ? await auditFocusRings(page) : undefined;
    const pops = opts.shadowAudit ? await auditPopShadows(page) : undefined;
    const buttons = opts.buttonAudit ? await auditButtons(page) : undefined;
    return { id: surface.id, width, file, ok: true, note: notes.join("; "), ...(focus ? { focus } : {}), ...(pops ? { pops } : {}), ...(buttons ? { buttons } : {}) };
  } catch (err) {
    const msg = String(err && err.message ? err.message : err).split("\n")[0].slice(0, 300);
    return { id: surface.id, width, file: null, ok: false, note: msg };
  } finally {
    for (const c of ctx.cleanups) await c?.close?.().catch(() => {});
    await context.close().catch(() => {});
  }
}

async function main() {
  let args;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (err) {
    console.error(`${err.message}\n${USAGE}`);
    process.exit(2);
  }
  if (args.help) {
    console.log(USAGE);
    return;
  }
  if (args.list) {
    for (const s of SURFACES) console.log(`${s.core ? "*" : " "} ${s.id}`);
    return;
  }
  if (!args.out) {
    console.error(USAGE);
    process.exit(2);
  }
  const out = resolve(process.cwd(), args.out);
  mkdirSync(out, { recursive: true });
  const surfaces = SURFACES.filter((s) => selected(s.id, args.only) && (!s.extra || args.only.includes(s.id)));
  if (!surfaces.length) {
    console.error(`no surface matches --only ${args.only.join(",")} (try --list)`);
    process.exit(2);
  }

  const app = await startHermeticApp();
  const browser = await launchBrowser(args.browser);
  const browserVersion = browser.version();
  const shots = [];
  try {
    const ctx = { baseUrl: app.baseUrl, scribeModel: scribeModel() };
    for (const width of args.widths) {
      for (const surface of surfaces) {
        const shot = await captureOne(browser, surface, width, { out, theme: args.theme, ctx, focusAudit: args.focusAudit, shadowAudit: args.shadowAudit, buttonAudit: args.buttonAudit });
        shots.push(shot);
        console.log(`${shot.ok ? "ok  " : "FAIL"} ${String(width).padStart(4)} ${surface.id}${shot.ok ? "" : `  ${shot.note}`}`);
      }
    }
  } finally {
    await browser.close().catch(() => {});
    await app.close().catch(() => {});
  }

  const manifest = {
    head: gitHead(),
    timestamp: new Date().toISOString(),
    clock: FIXED_NOW.toISOString(),
    timezone: TIMEZONE,
    browser: `chromium ${browserVersion}`,
    theme: args.theme || null,
    widths: args.widths,
    only: args.only,
    shots,
  };
  writeFileSync(join(out, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);

  console.log("\nsurface".padEnd(26) + args.widths.map((w) => String(w).padStart(6)).join(""));
  for (const s of surfaces) {
    const cells = args.widths.map((w) => {
      const shot = shots.find((x) => x.id === s.id && x.width === w);
      return (shot?.ok ? "ok" : "FAIL").padStart(6);
    });
    console.log(`${s.core ? "*" : " "} ${s.id}`.padEnd(25) + cells.join(""));
  }
  const okCount = shots.filter((s) => s.ok).length;
  console.log(`\n${okCount}/${shots.length} shots ok -> ${out}/manifest.json (* = core)`);

  const coreFailed = shots.filter((s) => !s.ok && SURFACES.find((x) => x.id === s.id)?.core);
  if (coreFailed.length) {
    console.error(`core surfaces failed: ${[...new Set(coreFailed.map((s) => `${s.id}@${s.width}`))].join(", ")}`);
    process.exitCode = 1;
  }
}


/* ---- STEP C probe (generated from tools/paint-capture.mjs + this tail) ---- */
const PIPE = SURFACES.find((s) => s.id === "pipeline");
const RUNS = SURFACES.find((s) => s.id === "runs-log");
async function geometry(page, scope) {
  return page.evaluate((scope) => {
    const vw = document.documentElement.clientWidth;
    const clipped = [];
    const offscreen = [];
    for (const root of document.querySelectorAll(scope)) {
      for (const el of [root, ...root.querySelectorAll("*")]) {
        const r = el.getBoundingClientRect();
        if (!r.width || !r.height) continue;
        const cs = getComputedStyle(el);
        if (cs.visibility === "hidden" || cs.opacity === "0") continue;
        if (r.right > vw + 1 || r.left < -1) offscreen.push((el.className && el.className.baseVal === undefined ? el.className : el.tagName) + " " + Math.round(r.left) + ".." + Math.round(r.right));
        const hasText = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim());
        if (hasText && el.scrollWidth > el.clientWidth + 1 && cs.overflowX !== "visible") clipped.push(String(el.className || el.tagName) + ' "' + el.textContent.trim().slice(0, 30) + '"');
      }
    }
    return { docOverflow: document.documentElement.scrollWidth - vw, offscreen: offscreen.slice(0, 12), clipped: clipped.slice(0, 12) };
  }, scope);
}
async function probePipeline(browser, ctx, width, theme) {
  const context = await browser.newContext({ viewport: { width, height: 844 }, deviceScaleFactor: 1, reducedMotion: "reduce", colorScheme: theme === "night" ? "dark" : "light", locale: "en-US", timezoneId: TIMEZONE, hasTouch: width < 500 });
  const page = await context.newPage();
  const out = { surface: "pipeline", width, theme };
  try {
    await page.clock.setFixedTime(FIXED_NOW);
    await page.addInitScript((t) => { try { localStorage.setItem("jb-theme", t); localStorage.removeItem("jb-board-density"); } catch {} if (t === "night") document.documentElement.dataset.theme = "night"; }, theme);
    const writes = [];
    await PIPE.run(page, { ...ctx, cleanups: [] });
    page.on("request", (r) => { if (r.url().includes("sheets.googleapis.com") && r.method() !== "GET") writes.push(r.method()); });
    const region = page.locator('[data-region="pipeline"]');
    out.density = await region.getAttribute("data-density");
    out.view = await region.getAttribute("data-view");
    Object.assign(out, await geometry(page, '[data-region="pipeline"] .pipe-toolbar, [data-region="pipeline"] .pipe-col__head, [data-region="pipeline"] .pipe-sticker'));
    await page.evaluate(() => { window.__w = []; for (const t of ["jb:write:succeeded", "jb:write:failed"]) document.addEventListener(t, (e) => window.__w.push(t + " " + JSON.stringify(e.detail || null).slice(0, 300))); });
    const card = page.locator('[data-region="pipeline"] .pipe-sticker').first();
    const move = card.locator('[data-action="move-to-stage"]');
    await card.scrollIntoViewIfNeeded();
    if (width >= 500) await card.hover();
    if (width >= 500 && process.env.DESK_MOVE) {
      await move.click();
      const l0 = page.locator('[id="' + (await move.getAttribute("aria-controls")) + '"]');
      await l0.locator('[data-stage="researching"]').click();
      await page.waitForTimeout(1500);
      out.deskEvents = await page.evaluate(() => window.__w);
      await context.close();
      return out;
    }
    const mb = await move.boundingBox();
    out.moveTarget = mb && { w: Math.round(mb.width), h: Math.round(mb.height), visible: await move.evaluate((el) => getComputedStyle(el.closest(".jb-a11y-stage-menu")).opacity) };
    await move.click();
    const list = page.locator('[id="' + (await move.getAttribute("aria-controls")) + '"]');
    await list.waitFor({ state: "visible" });
    out.menu = await list.evaluate((el) => {
      const r = el.getBoundingClientRect();
      const rows = [...el.querySelectorAll(".jb-a11y-stage-menu__item")].map((i) => ({ s: i.dataset.stage, h: Math.round(i.getBoundingClientRect().height), cur: i.getAttribute("aria-current") === "true" }));
      return { mode: el.getAttribute("data-mode"), bottomGap: Math.round(innerHeight - r.bottom), left: Math.round(r.left), width: Math.round(r.width), rows, focusIn: el.contains(document.activeElement) };
    });
    if (width < 500) {
      await page.keyboard.press("Tab");
      out.tabStaysIn = await list.evaluate((el) => el.contains(document.activeElement));
    }
    await page.keyboard.press("Escape");
    out.escape = { expanded: await move.getAttribute("aria-expanded"), focusBack: await move.evaluate((el) => document.activeElement === el) };
    if (width < 500) {
      await move.click();
      await list.waitFor({ state: "visible" });
      await page.mouse.click(Math.round(width / 2), 60);
      out.outside = { expanded: await move.getAttribute("aria-expanded"), focusBack: await move.evaluate((el) => document.activeElement === el) };
      await move.click();
      await list.waitFor({ state: "visible" });
      const fromStage = await move.getAttribute("data-current-stage");
      const target = list.locator('.jb-a11y-stage-menu__item:not([aria-current="true"])').filter({ hasNotText: /Applied|Applying/ }).first();
      out.chose = await target.getAttribute("data-stage");
      out.from = fromStage;
      await target.click();
      await page.waitForTimeout(1200);
      out.writes = writes.length;
      out.writeEvents = await page.evaluate(() => window.__w);
      if (theme === "paper" && width === 390) {
        await page.evaluate(() => window.scrollTo(0, 0));
        const c2 = page.locator('[data-region="pipeline"] .pipe-sticker').nth(1);
        await c2.scrollIntoViewIfNeeded();
        await c2.locator('[data-action="move-to-stage"]').click();
        await page.waitForTimeout(200);
        await page.screenshot({ path: OUT + "/sheet-open-" + width + "-" + theme + ".png" });
        await page.keyboard.press("Escape");
      }
    }
    if (width < 500 && theme === "night") {
      await move.click().catch(() => {});
      await page.waitForTimeout(200);
      await page.screenshot({ path: OUT + "/sheet-open-" + width + "-" + theme + ".png" });
    }
  } catch (e) { out.error = String(e.message).split("\n")[0]; }
  await context.close();
  return out;
}
async function probeRuns(browser, ctx, width, theme) {
  const context = await browser.newContext({ viewport: { width, height: 844 }, deviceScaleFactor: 1, reducedMotion: "reduce", colorScheme: theme === "night" ? "dark" : "light", locale: "en-US", timezoneId: TIMEZONE });
  const page = await context.newPage();
  const out = { surface: "runs-log", width, theme };
  try {
    await page.clock.setFixedTime(FIXED_NOW);
    await page.addInitScript((t) => { try { localStorage.setItem("jb-theme", t); } catch {} if (t === "night") document.documentElement.dataset.theme = "night"; }, theme);
    await RUNS.run(page, { ...ctx, cleanups: [] });
    out.table = await page.evaluate(() => {
      const wrap = document.querySelector(".runs-table-wrap");
      const rows = [...document.querySelectorAll("#runsTableBody tr.runs-row")];
      const first = rows[0];
      const cells = first ? [...first.cells] : [];
      const hunt = document.querySelector("#runsTableBody .hunts-switch--row");
      const why = hunt && hunt.closest("td");
      return {
        wrapOverflow: wrap.scrollWidth - wrap.clientWidth,
        docOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        theadDisplay: getComputedStyle(document.querySelector("#runsTable thead")).display,
        theadHeight: Math.round(document.querySelector("#runsTable thead").getBoundingClientRect().height),
        rowDisplay: first && getComputedStyle(first).display,
        labels: cells.map((c) => getComputedStyle(c, "::before").content),
        dbg: cells.map((c) => { const s = getComputedStyle(c); const b = getComputedStyle(c, "::before"); return [s.display, s.textAlign, s.justifyContent, s.paddingLeft, b.width, b.flexBasis, b.textAlign, c.innerHTML.slice(0, 80)].join(" | "); }),
        cellWidths: cells.map((c) => Math.round(c.getBoundingClientRect().width)),
        hunt: hunt && { left: Math.round(hunt.getBoundingClientRect().left - why.getBoundingClientRect().left), top: Math.round(hunt.getBoundingClientRect().top), whyTextTop: Math.round(why.getBoundingClientRect().top), lines: Math.round(hunt.getBoundingClientRect().height) },
      };
    });
    Object.assign(out, await geometry(page, "#runsModal .runs-table-wrap"));
  } catch (e) { out.error = String(e.message).split("\n")[0]; }
  await context.close();
  return out;
}
const OUT = process.argv[2] || ".";
const app = await startHermeticApp();
const browser = await launchBrowser();
const ctx = { baseUrl: app.baseUrl, scribeModel: scribeModel() };
const results = [];
try {
  for (const theme of (process.env.ONLY_THEME ? [process.env.ONLY_THEME] : ["paper", "night"])) for (const width of (process.env.ONLY_W ? process.env.ONLY_W.split(",").map(Number) : [390, 375, 1440])) {
    results.push(await probePipeline(browser, ctx, width, theme));
    if (!process.env.NO_RUNS) results.push(await probeRuns(browser, ctx, width, theme));
  }
} finally { await browser.close(); await app.close(); }
console.log(JSON.stringify({ browser: "see manifest", results }, null, 1));
