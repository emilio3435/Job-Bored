/**
 * Riders on the W2 train (docs/programs/autopilot-20261211/RIDERS.md):
 *
 *   R-1  sign-out empties the hidden legacy Daily Brief, so no role title or
 *        company from the signed-out session stays in the document.
 *   R-2  "last 7 days" is seven calendar dates (today and the six before),
 *        and the prior window is the seven dates before those, including
 *        across a daylight-saving change.
 *
 * Dates are local calendar dates. The zone is pinned to one with daylight
 * saving so the DST cases mean something on any machine.
 */
process.env.TZ = "America/Chicago";

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { createBoardEnv } from "./holes-board-dom.mjs";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (name) => readFileSync(join(repoRoot, name), "utf8");

const pad = (n) => String(n).padStart(2, "0");
const dateKey = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

function loadBrief(rows = []) {
  const win = { JobBoredApp: {} };
  const ctx = vm.createContext({
    window: win,
    document: { getElementById: () => null },
    console,
    Date, Number, Math, JSON, Object, String, Array, RegExp, isNaN, parseInt,
  });
  vm.runInContext(read("daily-brief.js"), ctx, { filename: "daily-brief.js" });
  win.JobBoredApp.brief.host = {
    escapeHtml: (s) => String(s),
    getPipelineData: () => rows,
    normalizeResponseFlag: (v) => String(v || "").toLowerCase(),
  };
  return win.JobBoredApp.brief;
}

/** The calendar dates in [start, end), stepping by calendar date. */
function datesIn(start, end) {
  const out = [];
  const d = new Date(start.getTime());
  while (d < end) {
    out.push(dateKey(d));
    d.setDate(d.getDate() + 1);
  }
  return out;
}

describe("R-2 · the brief's weekly windows are seven calendar dates", () => {
  const brief = loadBrief();

  it("should span today and the six dates before it, then the seven before those", () => {
    const w = brief.getInsightDateWindows(new Date(2026, 4, 20, 15, 30)); // Wed May 20 2026
    assert.deepEqual(datesIn(w.recentStart, w.recentEnd), [
      "2026-05-14", "2026-05-15", "2026-05-16", "2026-05-17", "2026-05-18", "2026-05-19", "2026-05-20",
    ]);
    assert.deepEqual(datesIn(w.priorStart, w.priorEnd), [
      "2026-05-07", "2026-05-08", "2026-05-09", "2026-05-10", "2026-05-11", "2026-05-12", "2026-05-13",
    ]);
    assert.equal(w.priorEnd.getTime(), w.recentStart.getTime(), "the windows touch without overlapping");
  });

  it("should still be seven dates in a week with a daylight-saving change", () => {
    // US clocks spring forward on Sun Mar 8 2026 and fall back on Sun Nov 1 2026.
    for (const now of [new Date(2026, 2, 10, 9, 0), new Date(2026, 10, 3, 23, 0), new Date(2026, 2, 8, 12, 0)]) {
      const w = brief.getInsightDateWindows(now);
      const recent = datesIn(w.recentStart, w.recentEnd);
      const prior = datesIn(w.priorStart, w.priorEnd);
      assert.equal(recent.length, 7, `recent window at ${dateKey(now)}`);
      assert.equal(recent[6], dateKey(now), "the window ends with today");
      assert.equal(prior.length, 7, `prior window at ${dateKey(now)}`);
      assert.equal(w.recentStart.getHours(), 0, "windows start at local midnight");
      assert.equal(w.priorStart.getHours(), 0);
    }
  });

  it("should count a role found six days ago as this week and seven days ago as last week", () => {
    const rows = [
      { status: "New", dateFound: "2026-05-20" },                              // today
      { status: "New", dateFound: "2026-05-14" },                              // six days ago: this week
      { status: "New", dateFound: "2026-05-13" },                              // seven days ago: last week
      { status: "New", dateFound: "2026-05-06" },                              // fourteen: neither
      { status: "Applied", dateFound: "2026-05-01", appliedDate: "2026-05-14" },
      { status: "Applied", dateFound: "2026-05-01", appliedDate: "2026-05-13" },
    ];
    const stats = loadBrief(rows).getBriefStats(rows, new Date(2026, 4, 20, 8, 0));
    assert.equal(stats.discRecent, 2, "May 20 and May 14");
    assert.equal(stats.discPrior, 1, "May 13 only; May 6 and May 1 are older than both windows");
    assert.equal(stats.appRecent, 1, "applied May 14");
    assert.equal(stats.appPrior, 1, "applied May 13");
  });
});

describe("R-1 · sign-out leaves no role text in the legacy brief", () => {
  const BRIEF_HTML = [
    '<div id="toastContainer"></div>',
    '<button id="signInBtn"></button><div id="authUser"></div>',
    '<span id="briefDate"></span>',
    '<p id="briefHeadline"></p>',
    '<div id="briefMainGrid">',
    '  <div id="briefStats"></div><div id="briefPipeline"></div><div id="briefInsights"></div>',
    '  <div id="briefFollowupPanel"><div id="briefAction"></div></div>',
    '  <div id="briefSources"></div>',
    "</div>",
  ].join("");

  function signedInPage() {
    const env = createBoardEnv({ bodyClass: "jb-v2", html: BRIEF_HTML });
    const w = env.window;
    const day = 86400000;
    const ago = (n) => dateKey(new w.Date(w.Date.now() - n * day));
    let rows = [
      { title: "Staff Cartographer", company: "Zebulon Maps", status: "Applied", appliedDate: ago(20), followUpDate: ago(3), dateFound: ago(30), source: "Greenhouse" },
      { title: "Principal Wayfinder", company: "Quillon Labs", status: "Applied", appliedDate: ago(9), dateFound: ago(12), source: "Lever" },
      { title: "Lead Surveyor", company: "Marrow & Finch", status: "New", dateFound: ago(0), source: "Lever" },
    ];
    const hostCalls = [];
    w.JobBoredApp = {
      core: {
        host: {
          setPipelineRawRows: () => hostCalls.push("raw"),
          setPipelineData: (v) => { rows = v; hostCalls.push("data"); },
          setDashboardDataHydrated: () => {},
          renderPipeline: () => hostCalls.push("renderPipeline"), // the real one never touches the legacy brief
          maybeSyncSettingsModalModeAfterAuth: () => {},
          setInitialSheetAccessResolved: () => {},
          getOAuthClientId: () => "client",
          showSheetAccessGate: () => {},
          setPendingSetupStarterSheetCreate: () => {},
          getPendingSetupStarterSheetCreate: () => null,
          getSHEET_ID: () => "",
          escapeHtml: (s) => String(s),
        },
      },
    };
    vm.runInNewContext(read("daily-brief.js"), w, { filename: "daily-brief.js" });
    w.JobBoredApp.brief.host = {
      escapeHtml: (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;"),
      getPipelineData: () => rows,
      normalizeResponseFlag: (v) => String(v || "").toLowerCase(),
    };
    vm.runInNewContext(read("auth-session.js"), w, { filename: "auth-session.js" });
    w.JobBoredApp.brief.renderBrief();
    return { env, w, hostCalls };
  }

  const PRIVATE = ["Staff Cartographer", "Zebulon Maps", "Principal Wayfinder", "Quillon Labs", "Lead Surveyor", "Marrow"];

  it("should hold the signed-in roles in the legacy feed before sign-out (the leak R-1 closes)", () => {
    const { env } = signedInPage();
    const text = env.document.body.textContent;
    assert.ok(PRIVATE.some((s) => text.includes(s)), "the fixture must put role text in the brief first");
  });

  it("should empty every legacy brief container on sign-out", () => {
    const { env, w, hostCalls } = signedInPage();
    w.JobBoredApp.auth.signOut();
    env.flush();
    assert.ok(hostCalls.includes("data"), "sign-out ran endSessionLocally");
    const text = env.document.body.textContent;
    for (const s of PRIVATE) assert.equal(text.includes(s), false, `"${s}" is still in the document`);
    assert.equal(env.document.getElementById("briefAction").textContent, "");
    assert.equal(env.document.getElementById("briefHeadline").textContent, "");
  });

  it("should publish the clear as JobBoredApp.brief.clear", () => {
    const brief = loadBrief();
    assert.equal(typeof brief.clear, "function");
  });
});
