/* Find jobs run moment (jb-run-moment.js).
 *
 * Pins: the live-progress mapping uses only what the worker reported; the
 * result counts come from the run (appended / updated / skippedDuplicates)
 * and from the new rows themselves, and salary/remote appear only when the
 * new rows match the run's appended count; zero, partial, failed and
 * cancelled runs reuse the status wording; "See them" lands on the first
 * new card; reduced motion gets no animation and no smooth scroll; and the
 * status toasts stay quiet while the card carries the message.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const plain = (v) => JSON.parse(JSON.stringify(v));
const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const momentJs = readFileSync(join(repoRoot, "jb-run-moment.js"), "utf8");
const trackerJs = readFileSync(join(repoRoot, "discovery-run-tracker.js"), "utf8");
const handoffJs = readFileSync(join(repoRoot, "discovery-status-handoff.js"), "utf8");
const momentCss = readFileSync(join(repoRoot, "css/jb-run-moment.css"), "utf8");
const indexHtml = readFileSync(join(repoRoot, "index.html"), "utf8");

function memStorage() {
  const m = new Map();
  return {
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => m.set(k, String(v)),
    removeItem: (k) => m.delete(k),
    map: m,
  };
}

/** The module's pure API, with no document (start() stays inert). */
function loadMomentPure(extra = {}) {
  const win = { console, setTimeout, clearTimeout, ...extra };
  new Function("window", momentJs)(win);
  return win.JobBoredRunMoment;
}

function loadTracker() {
  const ctx = {
    window: {},
    document: undefined,
    localStorage: memStorage(),
    setTimeout,
    clearTimeout,
    AbortController,
  };
  vm.createContext(ctx);
  vm.runInContext(trackerJs, ctx, { filename: "discovery-run-tracker.js" });
  return ctx.window.JobBoredDiscovery.runTracker;
}

function loadHandoff(trackerState, opts = {}) {
  const toasts = [];
  const els = {};
  const el = () => ({
    classList: { add() {}, remove() {}, contains: () => false },
    setAttribute() {},
    removeAttribute() {},
    getAttribute: () => null,
    click() { this.clicked = (this.clicked || 0) + 1; },
  });
  const window = { location: { search: "", pathname: "/", hash: "" }, ...(opts.window || {}) };
  const document = {
    getElementById: (id) => (els[id] = els[id] || el()),
  };
  const ctx = { window, document, console, setTimeout, clearTimeout, URL, URLSearchParams };
  vm.createContext(ctx);
  vm.runInContext(handoffJs, ctx, { filename: "discovery-status-handoff.js" });
  const status = window.JobBoredDiscovery.status;
  window.JobBoredDiscovery.runTracker = {
    discoveryRunTracker: {
      getState: () => ({ ...trackerState }),
      isActive: () => ["pending", "running", "polling_error"].includes(trackerState.status),
      isTerminal: () => ["completed", "empty", "partial", "failed", "write_failed"].includes(trackerState.status),
      resumeFromStatusPollingFailure: () => {},
      acknowledgeTerminalOutcome: () => { trackerState.terminalAcknowledged = true; },
    },
  };
  status.host = {
    showToast: (msg, tone, sticky, action) => toasts.push({ msg, tone, sticky, action }),
    isSignedIn: () => true,
    getDiscoveryWebhookUrl: () => "",
    loadAllData: async () => {},
  };
  return { status, toasts, window };
}

const M = loadMomentPure();
const RT = loadTracker();
const describeStatus = loadHandoff({ status: "idle" }).status.describeDiscoveryRunStatus;

const NOW = Date.parse("2026-12-11T15:00:00.000Z");
const STARTED = "2026-12-11T14:57:46.000Z"; // 2m 14s before NOW

function job(title, company, extra = {}) {
  return { title, company, link: `https://jobs.example.test/${encodeURIComponent(title + "-" + company)}`, status: "New", salary: null, workMode: "", ...extra };
}

/* ------------------------------------------------------------------ */

describe("run moment: progress-state mapping", () => {
  it("maps a live worker view to its headline, lanes, bar and counters only", () => {
    const state = {
      status: "running",
      runId: "run_live",
      startedAt: STARTED,
      progressObservedAt: new Date(NOW - 500).toISOString(),
      progressHeartbeatSeen: true,
      progress: {
        phase: "scout",
        sequence: 9,
        counters: { listingsSeen: 214, listingsProcessed: 42, queriesTotal: 5, queriesDone: 3 },
        current: { kind: "query", label: "Query 3 of 5" },
        sources: [{ id: "serpapi_google_jobs", state: "running", done: 3, total: 5 }],
      },
    };
    const live = RT.deriveLiveRunView(state, NOW);
    const p = plain(M.progressFromLiveView(live));
    assert.equal(p.live, true);
    assert.equal(p.title, "Running search query 3 of 5");
    assert.deepEqual(p.lanes, [{ label: "Google Jobs", text: "3 of 5", state: "running" }]);
    assert.deepEqual(p.bar, { done: 3, total: 5 });
    assert.deepEqual(p.facts, ["214 listings found", "42 checked"]);
    assert.equal(p.elapsed, "2m 14s");

    const view = M.deriveMoment({ state, live, described: describeStatus(state), settled: false });
    assert.equal(view.kind, "running");
    assert.equal(view.mood, "curious");
    assert.deepEqual(plain(view.meta), ["Running for 2m 14s", "Updated just now"]);
    assert.deepEqual(plain(view.actions), ["open_runs"]);
  });

  it("a worker with no progress object gets the honest indeterminate line and no numbers", () => {
    const state = { status: "running", runId: "run_legacy", startedAt: STARTED };
    const live = RT.deriveLiveRunView(state, NOW);
    const view = M.deriveMoment({ state, live, described: describeStatus(state), settled: false });
    assert.equal(view.kind, "running");
    assert.equal(view.title, "Searching for new roles");
    assert.deepEqual(plain(view.lanes), []);
    assert.deepEqual(plain(view.facts), []);
    assert.equal(view.bar, null);
    assert.deepEqual(plain(view.meta), [
      "Running for 2m 14s",
      "This discovery setup doesn't send step-by-step progress.",
    ]);
    assert.doesNotMatch(M.html(view), /<progress/);
  });

  it("a lane without a total draws no bar, and an absent counter is never shown as 0", () => {
    const p = plain(M.progressFromLiveView({
      mode: "live",
      headline: "Looking for jobs",
      lanes: [{ label: "Web search", state: "running", text: "Running" }],
      counters: [{ key: "listingsSeen", label: "Listings found", value: 1 }],
      health: { key: "working", text: "Updated 3s ago" },
      elapsedText: "8s",
    }));
    assert.equal(p.bar, null);
    assert.deepEqual(p.facts, ["1 listing found"]);
  });

  it("a run the browser stopped hearing about is 'watching', with the existing fix action", () => {
    const state = { status: "polling_error", runId: "run_lost", statusPath: "/runs/run_lost", pollErrorCount: 3, startedAt: STARTED };
    const view = M.deriveMoment({ state, live: RT.deriveLiveRunView(state, NOW), described: describeStatus(state), settled: true });
    assert.equal(view.kind, "watching");
    assert.equal(view.title, "We stopped getting updates");
    assert.match(view.body, /may still be running/);
    assert.deepEqual(plain(view.actions), ["retry_status"]);
  });
});

describe("run moment: count derivation", () => {
  const before = [job("Designer", "Acme"), job("Engineer", "Beta", { status: "Applied" })];
  const added = [
    job("Product Designer", "Cobalt", { salary: "$140k", workMode: "remote" }),
    job("UX Lead", "Dune", { salary: "", workMode: "hybrid" }),
    job("Design Engineer", "Ember", { salary: "$150k-$170k", workMode: "Remote" }),
  ];
  const after = before.concat(added);

  it("new rows are the first-stage rows missing from the baseline, in board order", () => {
    const rows = M.newRowsSince(after, M.baselineFrom(before));
    assert.deepEqual(rows.map((r) => r.index), [2, 3, 4]);
  });

  it("row keys ignore case, a fragment and a trailing slash; rows without a link use title + company", () => {
    assert.equal(M.rowKey({ link: "HTTPS://Jobs.Example.test/a/#apply" }), M.rowKey({ link: "https://jobs.example.test/a" }));
    assert.equal(M.rowKey({ title: "Designer ", company: "ACME" }), "t:designer|acme");
  });

  it("counts salary and remote from the new rows when they match the appended count", () => {
    const state = { status: "completed", leadsWritten: 3, leadsUpdated: 0, leadsSkippedDuplicates: 2 };
    const c = plain(M.deriveCounts(state, M.newRowsSince(after, M.baselineFrom(before)), true, 2, 5));
    assert.deepEqual(c, {
      written: 3,
      updated: 0,
      duplicates: 2,
      salary: 2,
      remote: 2,
      identified: true,
      firstKey: 2,
      milestone: null,
    });
    assert.deepEqual(plain(M.resultFacts(c)), ["2 show salary", "2 remote", "2 skipped as duplicates"]);
  });

  it("omits salary and remote when the rows it can name don't match the worker's count", () => {
    const state = { status: "completed", leadsWritten: 4 };
    const c = M.deriveCounts(state, M.newRowsSince(after, M.baselineFrom(before)), true, 2, 5);
    assert.equal(c.identified, false);
    assert.equal(c.salary, null);
    assert.equal(c.remote, null);
    assert.equal(c.firstKey, null);
    assert.equal(c.duplicates, null, "absent skippedDuplicates is no data, not zero");
  });

  it("without a baseline it keeps only the run's own counts", () => {
    const c = M.deriveCounts({ leadsWritten: 3, leadsSkippedDuplicates: 0 }, [], false, null, 5);
    assert.equal(c.identified, false);
    assert.deepEqual(plain(M.resultFacts(c)), []);
  });

  it("a good run reads as a result card with See them on the first new card", () => {
    const state = { status: "completed", runId: "run_ok", leadsWritten: 3, leadsSkippedDuplicates: 2 };
    const counts = M.deriveCounts(state, M.newRowsSince(after, M.baselineFrom(before)), true, 2, 5);
    const view = M.deriveMoment({ state, described: describeStatus(state), counts });
    assert.equal(view.kind, "result");
    assert.equal(view.title, "3 new roles");
    assert.equal(view.mood, "stoked");
    assert.equal(view.firstKey, 2);
    assert.deepEqual(plain(view.actions), ["see_them"]);
    assert.equal(M.announcement(view), "3 new roles. 2 show salary, 2 remote, 2 skipped as duplicates.");
  });

  it("one new role is singular, and crossing a Pipeline size gives the proud bean", () => {
    const state = { status: "completed", runId: "run_one", leadsWritten: 1 };
    const jobs = Array.from({ length: 49 }, (_, i) => job("Role " + i, "Co " + i, { status: "Applied" }));
    const next = jobs.concat([job("Brand Designer", "Fjord")]);
    const counts = M.deriveCounts(state, M.newRowsSince(next, M.baselineFrom(jobs)), true, 49, 50);
    const view = M.deriveMoment({ state, described: describeStatus(state), counts });
    assert.equal(view.title, "1 new role");
    assert.equal(view.mood, "proud");
    assert.equal(view.body, "Your Pipeline just passed 50 roles.");
  });

  it("zero new roles is a kind, calm message with duplicates still counted", () => {
    for (const status of ["completed", "empty"]) {
      const state = { status, runId: "run_zero", leadsWritten: 0, leadsSkippedDuplicates: 3 };
      const view = M.deriveMoment({ state, described: describeStatus(state), counts: M.deriveCounts(state, [], true, 5, 5) });
      assert.equal(view.kind, "empty");
      assert.equal(view.title, "No new roles today");
      assert.equal(view.body, "Your searches are up to date.");
      assert.equal(view.mood, "sleepy");
      assert.deepEqual(plain(view.facts), ["3 skipped as duplicates"]);
      assert.deepEqual(plain(view.actions), []);
    }
  });

  it("a failed run reuses the existing message and its Open runs fix path, without a bean", () => {
    const state = { status: "failed", runId: "run_bad", errorMessage: "Worker exploded mid-run" };
    const d = describeStatus(state);
    const view = M.deriveMoment({ state, described: d });
    assert.equal(view.kind, "failed");
    assert.equal(view.tone, "error");
    assert.equal(view.title, "Discovery didn't finish");
    assert.equal(view.body, "Worker exploded mid-run. Open Runs to see why.");
    assert.deepEqual(plain(view.actions), ["open_runs"]);
    assert.equal(view.mood, "");
    assert.doesNotMatch(M.html(view), /<jb-bean/);
  });

  it("a write failure and an expired search key keep their existing messages and actions", () => {
    const wf = { status: "write_failed", runId: "run_wf", errorMessage: "Discovery found leads, but couldn't write them to Google Sheets. Retry this run's write after fixing the connection." };
    const wfView = M.deriveMoment({ state: wf, described: describeStatus(wf) });
    assert.equal(wfView.title, "Roles found, but not saved");
    assert.match(wfView.body, /couldn't write them/);
    assert.deepEqual(plain(wfView.actions), ["open_runs"]);

    const key = { status: "failed", runId: "run_key", errorMessage: "Gemini API key expired" };
    const keyView = M.deriveMoment({ state: key, described: describeStatus(key) });
    assert.equal(keyView.title, "Your search key needs a refresh");
    assert.match(keyView.body, /Settings → AI Providers/);
    assert.deepEqual(plain(keyView.actions), ["open_settings"]);
  });

  it("a partial run with roles shows the result plus the existing warning", () => {
    const state = { status: "partial", runId: "run_part", leadsWritten: 2, errorMessage: "Greenhouse timed out" };
    const view = M.deriveMoment({ state, described: describeStatus(state), counts: M.deriveCounts(state, [], false, null, null) });
    assert.equal(view.kind, "result");
    assert.equal(view.tone, "warning");
    assert.match(view.note, /some sources didn't answer\. Greenhouse timed out\. Open Runs to see which\./i);
    assert.deepEqual(plain(view.actions), ["see_them", "open_runs"]);
  });

  it("a cancelled run says so and nothing more", () => {
    const state = { status: "failed", runId: "run_c", errorMessage: "Cancelled by user." };
    const view = M.deriveMoment({ state, described: describeStatus(state) });
    assert.equal(view.kind, "cancelled");
    assert.equal(view.title, "Discovery run cancelled");
    assert.deepEqual(plain(view.actions), []);
  });

  it("the tracker keeps writeResult.skippedDuplicates, and leaves it null when absent", () => {
    const t = new RT.DiscoveryRunTracker("k-dup");
    t.beginTracking({ runId: "run_dup", statusPath: "/runs/run_dup" });
    assert.equal(t.getState().leadsSkippedDuplicates, null);
    t.updateFromStatusResponse({ runId: "run_dup", status: "completed", terminal: true, writeResult: { appended: 4, updated: 1, skippedDuplicates: 7 } });
    const s = t.getState();
    assert.equal(s.leadsWritten, 4);
    assert.equal(s.leadsUpdated, 1);
    assert.equal(s.leadsSkippedDuplicates, 7);
  });
});

describe("run moment: markup", () => {
  it("escapes every string and keeps the card out of the live region", () => {
    const view = M.deriveMoment({
      state: { status: "failed", runId: "x", errorMessage: '<img src=x onerror="1">' },
      described: describeStatus({ status: "failed", errorMessage: '<img src=x onerror="1">' }),
    });
    const html = M.html(view);
    assert.doesNotMatch(html, /<img/);
    assert.match(html, /&lt;img/);
    assert.doesNotMatch(html, /aria-live/);
    assert.match(html, /class="jb-run-moment"/);
    assert.match(html, /aria-label="Dismiss"/);
  });

  it("buttons name their action in the product's words", () => {
    const view = { kind: "result", runId: "r", tone: "ok", mood: "stoked", title: "2 new roles", facts: [], actions: ["see_them", "open_runs"] };
    const html = M.html(view);
    assert.match(html, />See them</);
    assert.match(html, />Open runs</);
    assert.match(html, /jb-btn--primary[^>]*data-run-moment-action="see_them"/);
  });

  it("index.html mounts the host outside every region, links the stylesheet and loads the script", () => {
    const hostAt = indexHtml.indexOf('data-jb-host="run-moment"');
    assert.ok(hostAt > 0);
    assert.ok(hostAt < indexHtml.indexOf("region:today:start"));
    assert.match(indexHtml, /<link rel="stylesheet" href="css\/jb-run-moment\.css" \/>/);
    assert.match(indexHtml, /<script src="jb-run-moment\.js" defer><\/script>/);
  });
});

describe("run moment: See them", () => {
  function seeEnv({ reduced, landed = true }) {
    const calls = [];
    const timers = [];
    const card = { scrollIntoView: (o) => calls.push(["card.scroll", o]) };
    const board = { scrollIntoView: (o) => calls.push(["board.scroll", o]) };
    const win = {
      console,
      setTimeout: (fn) => { timers.push(fn); return timers.length; },
      clearTimeout() {},
      matchMedia: (q) => ({ matches: reduced && /reduce/.test(q) }),
      JobBoredFlowing: { views: { show: (id, o) => calls.push(["show", id, o]) } },
      JobBoredPipeline: { focusJob: (k) => { calls.push(["focusJob", k]); return landed; } },
      document: {
        readyState: "complete",
        querySelector: (sel) => (/pipe-sticker/.test(sel) ? card : /region="pipeline"/.test(sel) ? board : null),
      },
    };
    new Function("window", momentJs)(win);
    return { M: win.JobBoredRunMoment, calls, flush: () => { while (timers.length) timers.shift()(); } };
  }

  it("shows the Pipeline and focuses the first new card", () => {
    const env = seeEnv({ reduced: false });
    assert.equal(env.M.seeThem({ firstKey: 7 }), "card");
    env.flush();
    assert.deepEqual(plain(env.calls), [["show", "pipeline", { focus: false }], ["focusJob", "7"]]);
  });

  it("under reduced motion, puts the card in view at once", () => {
    const env = seeEnv({ reduced: true });
    env.M.seeThem({ firstKey: 0 });
    env.flush();
    assert.deepEqual(plain(env.calls.at(-1)), ["card.scroll", { behavior: "auto", block: "center" }]);
  });

  it("without a named card, scrolls to the board", () => {
    const env = seeEnv({ reduced: false });
    assert.equal(env.M.seeThem({ firstKey: null }), "board");
    assert.deepEqual(plain(env.calls.at(-1)), ["board.scroll", { behavior: "smooth", block: "start" }]);
    const still = seeEnv({ reduced: true });
    still.M.seeThem({});
    assert.deepEqual(plain(still.calls.at(-1)), ["board.scroll", { behavior: "auto", block: "start" }]);
  });
});

describe("run moment: reduced motion", () => {
  it("every animation sits behind prefers-reduced-motion: no-preference, and nothing loops", () => {
    const blocks = momentCss.split(/@media \(prefers-reduced-motion: no-preference\)/);
    const outside = blocks[0] + blocks.slice(1).map((b) => b.slice(b.indexOf("\n}\n") + 3)).join("");
    assert.doesNotMatch(outside.replace(/@keyframes[\s\S]*?\n}\n/g, ""), /animation\s*:/);
    assert.doesNotMatch(momentCss, /infinite/);
    assert.match(momentCss, /@media \(prefers-reduced-motion: no-preference\)[\s\S]*data-enter/);
  });

  it("uses tokens only: no colour literals", () => {
    assert.doesNotMatch(momentCss, /#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(/i);
  });
});

describe("run moment: one message at a time", () => {
  it("status toasts stay quiet while the run moment card is on the page", () => {
    const state = { status: "completed", runId: "r1", leadsWritten: 3 };
    const owner = { ownsRunStatus: () => true };
    const env = loadHandoff(state, { window: { JobBoredRunMoment: owner } });
    env.status.renderDiscoveryRunStatus();
    assert.equal(env.toasts.length, 0);
    assert.equal(env.status.surfaceStoredTerminalRunOutcomeOnce({ ...state }), true);
    assert.equal(env.toasts.length, 0);
  });

  it("without the card, the toasts and their actions are unchanged", () => {
    const state = { status: "completed", runId: "r1", leadsWritten: 3 };
    const env = loadHandoff(state);
    env.status.renderDiscoveryRunStatus();
    assert.equal(env.toasts.length, 1);
    assert.equal(env.toasts[0].msg, "Found 3 new roles.");
    assert.equal(env.toasts[0].action.label, "View");
    const failed = { status: "failed", runId: "r2", errorMessage: "Boom" };
    const env2 = loadHandoff(failed);
    env2.status.renderDiscoveryRunStatus();
    assert.equal(env2.toasts[0].msg, "Discovery didn't finish. Boom. Open Runs to see why.");
    assert.equal(env2.toasts[0].action.label, "Open runs");
    assert.equal(env2.toasts[0].tone, "error");
  });
});
