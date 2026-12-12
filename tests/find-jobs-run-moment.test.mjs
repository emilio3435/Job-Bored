/* Find jobs run moment (jb-run-moment.js).
 *
 * Pins: live progress uses only what the worker reported; result counts
 * come only from the run's own write report; a run shows only to the
 * account that started it, on its own Sheet, while signed in (the full
 * cross-surface probes live in find-jobs-run-privacy.test.mjs); dismissals
 * are per dispatch and state;
 * a write failure keeps its saved count and recovery action; Open Pipeline
 * appears once the board has reloaded and moves focus without a smooth
 * scroll under reduced motion; and the status toasts stay quiet only
 * while the card shows that state.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const plain = (v) => JSON.parse(JSON.stringify(v));
const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const momentJs = readFileSync(process.env.RUN_MOMENT_SRC || join(repoRoot, "jb-run-moment.js"), "utf8");
const trackerJs = readFileSync(process.env.RUN_TRACKER_SRC || join(repoRoot, "discovery-run-tracker.js"), "utf8");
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

function loadTracker() {
  const ctx = { window: {}, document: undefined, localStorage: memStorage(), setTimeout, clearTimeout, AbortController };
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
  const document = { getElementById: (id) => (els[id] = els[id] || el()) };
  const ctx = { window, document, console, setTimeout, clearTimeout, URL, URLSearchParams };
  vm.createContext(ctx);
  vm.runInContext(handoffJs, ctx, { filename: "discovery-status-handoff.js" });
  const status = window.JobBoredDiscovery.status;
  window.JobBoredDiscovery.runTracker = {
    // Copy tests: the viewer owns the run (gate pinned in find-jobs-run-privacy.test.mjs).
    canPresentRun: () => true,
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

const RT = loadTracker();
const describeStatus = loadHandoff({ status: "idle" }).status.describeDiscoveryRunStatus;
const NOW = Date.parse("2026-12-11T15:00:00.000Z");
const STARTED = "2026-12-11T14:57:46.000Z"; // 2m 14s before NOW

/** The module's pure API, with no document (start() stays inert). */
function loadPure(extra = {}) {
  const win = { console, setTimeout, clearTimeout, ...extra };
  new Function("window", momentJs)(win);
  return win.JobBoredRunMoment;
}
const M = loadPure();

const OWNER_EMAIL = "owner-a@example.test";
const OWNER_ACCOUNT = RT.runAccountKey(OWNER_EMAIL);

/**
 * A run as the tracker stamps it at dispatch: sent to `sheet` by the
 * signed-in owner. A state that already says who owns it (or that the test
 * marks unstamped with ownerSheetId: "") is left as it is.
 */
function owned(state, sheet = "sheet-A") {
  if (!state || state.status === "idle" || "ownerSheetId" in state) return state;
  return { ...state, ownerSheetId: sheet, ownerAccount: OWNER_ACCOUNT };
}

/**
 * The module mounted on a small fake page: a host, body classes, the open
 * Sheet and signed-in account, a tracker whose state the test sets (stamped
 * as the owner's dispatch on sheet-A unless it says otherwise), the real
 * canPresentRun gate, and a recording live region. `shared` lets two
 * "tabs" share localStorage (a mirrored tab).
 */
function mount({ sheet = "sheet-A", state = { status: "idle" }, shared = memStorage(), session = memStorage() } = {}) {
  const listeners = {};
  const classes = new Set(["jb-v2", "jb-authed"]);
  const announced = [];
  const runsBtn = { clicks: 0, click() { this.clicks += 1; } };
  const host = {
    html: "",
    get innerHTML() { return this.html; },
    set innerHTML(v) { this.html = String(v); },
    querySelector: () => null,
    addEventListener: (t, fn) => { host.click = fn; },
  };
  const env = { sheet, state: owned(state), settled: false, acked: false, token: "tok", email: OWNER_EMAIL };
  const viewer = () => ({
    signedIn: !!env.token,
    sheetId: env.token ? env.sheet : "",
    account: env.token ? RT.runAccountKey(env.email) : "",
  });
  const tracker = {
    getState: () => ({ ...env.state }),
    isSettled: () => env.settled,
  };
  const document = {
    readyState: "complete",
    body: { classList: { contains: (c) => classes.has(c) } },
    activeElement: null,
    addEventListener: (t, fn) => { (listeners[t] = listeners[t] || []).push(fn); },
    querySelector: (sel) => (/run-moment/.test(sel) ? host : null),
    getElementById: (id) => (id === "runsBtn" ? runsBtn : null),
  };
  const win = {
    console,
    document,
    localStorage: shared,
    sessionStorage: session,
    setTimeout,
    clearTimeout,
    setInterval: () => 1,
    clearInterval: () => {},
    JobBored: { getSheetId: () => env.sheet, getAccessToken: () => env.token },
    JobBoredA11y: { live: { announce: (t) => announced.push(t) } },
    JobBoredDiscovery: {
      runTracker: {
        discoveryRunTracker: tracker,
        deriveLiveRunView: (s, n) => RT.deriveLiveRunView(s, n || NOW),
        readRunViewer: viewer,
        canPresentRun: (s) => RT.canPresentRun(s, viewer()),
      },
      status: { describeDiscoveryRunStatus: describeStatus, retryDiscoveryStatusConnection() { env.retried = true; } },
    },
  };
  new Function("window", momentJs)(win);
  const api = win.JobBoredRunMoment;
  return {
    api,
    env,
    host,
    classes,
    announced,
    runsBtn,
    set(state) { env.state = owned(state); api.render(); },
    fire(type) { (listeners[type] || []).forEach((fn) => fn({ type })); },
    clickAction(action) {
      host.click({ target: { closest: () => ({ getAttribute: () => action }) } });
    },
    text() {
      return host.html
        .replace(/<[^>]+>/g, " ")
        .replace(/&#39;/g, "'")
        .replace(/&quot;/g, '"')
        .replace(/&lt;/g, "<")
        .replace(/&gt;/g, ">")
        .replace(/&amp;/g, "&")
        .replace(/\s+/g, " ")
        .trim();
    },
  };
}

const FAILED_A = { status: "failed", runId: "run_a", sheetId: "sheet-A", errorMessage: "Sheet A private fixture detail" };

/* ------------------------------------------------------------------ */

describe("B1 — a run shows only to its owner, on its own Sheet, while signed in", () => {
  it("a Sheet A failure renders on A; on Sheet B nothing renders, is announced or claimed", () => {
    const page = mount({ sheet: "sheet-A", state: FAILED_A });
    assert.match(page.text(), /Sheet A private fixture detail/);
    assert.equal(page.announced.length, 1);

    page.env.sheet = "sheet-B";
    page.fire("jobbored:run-viewer-changed");
    assert.equal(page.host.html, "", "an in-place Sheet switch unmounts the card at once");
    assert.equal(page.announced.length, 1, "nothing announced on Sheet B");
    assert.equal(page.api.ownsRunStatus(), false, "the handoff's own gate keeps the toast quiet");
  });

  it("a reload on Sheet B with the same tab storage stays silent", () => {
    const shared = memStorage();
    const session = memStorage();
    mount({ sheet: "sheet-A", state: FAILED_A, shared, session });
    const reloaded = mount({ sheet: "sheet-B", state: { ...FAILED_A, terminalAcknowledged: true }, shared, session });
    assert.equal(reloaded.host.html, "");
    assert.deepEqual(reloaded.announced, []);
  });

  it("a run with no dispatch stamp is never shown, even on the Sheet open when it started", () => {
    const pending = { status: "pending", runId: "run_m", statusPath: "/runs/run_m", initiatedAt: STARTED, ownerSheetId: "" };
    const page = mount({ sheet: "sheet-A", state: pending });
    assert.equal(page.host.html, "");
    assert.deepEqual(page.announced, []);
    assert.equal(page.api.ownsRunStatus(), false);
  });

  it("another account on the same Sheet sees nothing", () => {
    const page = mount({ sheet: "sheet-A", state: FAILED_A });
    page.env.email = "someone-else@example.test";
    page.fire("jobbored:run-viewer-changed");
    assert.equal(page.host.html, "");
    assert.equal(page.announced.length, 1);
  });

  it("sign-out hides the card and forgets it, even while the dashboard class lingers", () => {
    const session = memStorage();
    const page = mount({ sheet: "sheet-A", state: FAILED_A, session });
    assert.notEqual(page.host.html, "");
    page.env.state = { ...page.env.state, terminalAcknowledged: true };
    page.env.token = null;
    page.fire("jobbored:run-viewer-changed");
    assert.equal(page.host.html, "");
    assert.equal(session.map.size, 0, "seen and dismissed flags are cleared on sign-out");
    page.env.token = "tok";
    page.api.render();
    assert.equal(page.host.html, "", "signing back in does not replay a shown outcome");
    assert.equal(page.announced.length, 1);
  });
});

describe("B2 — no breakdown or target the run can't prove", () => {
  it("a result shows the run's counts only, with Open Pipeline and no card target", () => {
    const state = { status: "completed", runId: "r", sheetId: "sheet-A", writeResultReported: true, leadsWritten: 3, leadsUpdated: 1 };
    const view = M.deriveMoment({ state, described: describeStatus(state), boardReady: true });
    assert.equal(view.title, "3 new roles");
    assert.deepEqual(plain(view.facts), ["1 role updated"]);
    assert.deepEqual(plain(view.actions), ["open_pipeline"]);
    const html = M.html(view);
    assert.doesNotMatch(html, /salary|remote|See them|firstKey/i);
    assert.match(html, />Open Pipeline</);
  });
});

describe("B3 — Open Pipeline waits for the board, and never consumes the result", () => {
  it("appears only after the board reloads following completion, and pressing it keeps the card", () => {
    const page = mount({ state: { status: "running", runId: "r3", sheetId: "sheet-A", startedAt: STARTED } });
    page.set({ status: "completed", runId: "r3", sheetId: "sheet-A", writeResultReported: true, leadsWritten: 2 });
    assert.match(page.text(), /2 new roles/);
    assert.doesNotMatch(page.host.html, /open_pipeline/, "completion arrives before the rows");
    page.fire("jb:data:loaded");
    assert.match(page.host.html, /data-run-moment-action="open_pipeline"/);
    page.clickAction("open_pipeline");
    assert.match(page.text(), /2 new roles/, "the result stays after navigation");
  });

  it("a board load from before the run ended does not count", () => {
    const page = mount({ state: { status: "running", runId: "r4", sheetId: "sheet-A" } });
    page.fire("jb:data:loaded");
    page.set({ status: "completed", runId: "r4", sheetId: "sheet-A", writeResultReported: true, leadsWritten: 1 });
    assert.doesNotMatch(page.host.html, /open_pipeline/);
  });
});

describe("B4 — dismissals are per dispatch and state; toasts speak when the card doesn't", () => {
  it("dismissing progress does not hide a later Retry status, and the toast is claimed only while shown", () => {
    const run = { status: "running", runId: "r5", sheetId: "sheet-A", statusPath: "/runs/r5", startedAt: STARTED };
    const page = mount({ state: run });
    page.clickAction("dismiss");
    assert.equal(page.host.html, "");
    assert.equal(page.api.ownsRunStatus(), false, "dismissed progress: the toast speaks");

    page.env.settled = true;
    page.set({ ...run, status: "polling_error", pollErrorCount: 3 });
    assert.match(page.host.html, /data-run-moment-action="retry_status"/);
    assert.equal(page.api.ownsRunStatus(), true);

    page.clickAction("dismiss");
    assert.equal(page.host.html, "");
    assert.equal(page.api.ownsRunStatus(), false);
  });

  it("a second unconfirmed dispatch does not inherit the first one's dismissal", () => {
    const first = { status: "pending", runId: "", sheetId: "", statusUnavailable: true, dispatchUnconfirmed: true, requestedAt: "2026-12-11T14:00:00.000Z" };
    const page = mount({ state: first });
    page.env.settled = true;
    page.api.render();
    assert.notEqual(page.host.html, "");
    page.clickAction("dismiss");
    assert.equal(page.host.html, "");
    page.set({ ...first, requestedAt: "2026-12-11T14:05:00.000Z" });
    assert.notEqual(page.host.html, "");
  });
});

describe("B5 — a write failure keeps what was saved, and a retry is announced", () => {
  it("write_failed with appended rows says how many were saved and keeps Open runs; the retry result is announced", () => {
    const wf = {
      status: "write_failed",
      runId: "r6",
      sheetId: "sheet-A",
      writeResultReported: true,
      leadsWritten: 1,
      errorMessage: "Discovery found leads, but couldn't write them to Google Sheets. Retry this run's write after fixing the connection.",
    };
    const page = mount({ state: wf });
    assert.match(page.text(), /1 new role saved/);
    assert.match(page.text(), /couldn't write them/);
    assert.match(page.host.html, /data-run-moment-action="open_runs"/);
    assert.equal(page.announced.length, 1);

    page.set({ ...wf, status: "completed", errorMessage: "", leadsWritten: 3 });
    assert.match(page.text(), /3 new roles/);
    assert.equal(page.announced.length, 2);
    assert.match(page.announced[1], /^3 new roles\./);
  });

  it("write_failed with nothing appended still says the roles weren't saved", () => {
    const state = { status: "write_failed", runId: "r7", writeResultReported: true, leadsWritten: 0, errorMessage: "" };
    const view = M.deriveMoment({ state, described: describeStatus(state) });
    assert.equal(view.title, "Roles found, but not saved");
    assert.deepEqual(plain(view.actions), ["open_runs"]);
  });
});

describe("B6 — no blended duplicate count", () => {
  it("the tracker no longer keeps skippedDuplicates, and no card mentions duplicates", () => {
    const t = new RT.DiscoveryRunTracker("k-dup");
    t.beginTracking({ runId: "run_dup", statusPath: "/runs/run_dup" });
    t.updateFromStatusResponse({ runId: "run_dup", status: "completed", terminal: true, request: { sheetId: "sheet-A" }, writeResult: { appended: 0, updated: 0, skippedDuplicates: 7 } });
    const s = t.getState();
    assert.equal("leadsSkippedDuplicates" in s, false);
    assert.equal(s.sheetId, "sheet-A");
    const view = M.deriveMoment({ state: s, described: describeStatus(s) });
    assert.doesNotMatch(JSON.stringify(view), /duplicate/i);
  });
});

describe("#7 — missing measurements stay unknown", () => {
  it("a lane with a total but no done shows its state, not 0 of N, and draws no bar", () => {
    const state = {
      status: "running",
      runId: "r8",
      startedAt: STARTED,
      progressObservedAt: new Date(NOW - 500).toISOString(),
      progress: { phase: "scout", sequence: 2, sources: [{ id: "serpapi_google_jobs", state: "running", total: 5 }] },
    };
    const p = plain(M.progressFromLiveView(RT.deriveLiveRunView(state, NOW)));
    assert.deepEqual(p.lanes, [{ label: "Google Jobs", text: "Running", state: "running" }]);
    assert.equal(p.bar, null);
  });

  it("a completed run without a write report is not called a zero", () => {
    const t = new RT.DiscoveryRunTracker("k-nowrite");
    t.beginTracking({ runId: "r9", statusPath: "/runs/r9" });
    t.updateFromStatusResponse({ runId: "r9", status: "completed", terminal: true });
    const s = t.getState();
    assert.equal(s.writeResultReported, false);
    const view = M.deriveMoment({ state: s, described: describeStatus(s) });
    assert.equal(view.kind, "finished");
    assert.equal(view.title, "Discovery finished");
    assert.doesNotMatch(M.announcement(view), /No new roles/);
  });

  it("a confirmed zero (empty, or appended: 0 reported) is the calm empty card", () => {
    for (const state of [
      { status: "empty", runId: "z1" },
      { status: "completed", runId: "z2", writeResultReported: true, leadsWritten: 0 },
    ]) {
      const view = M.deriveMoment({ state, described: describeStatus(state) });
      assert.equal(view.kind, "empty");
      assert.equal(M.announcement(view), "No new roles today. Your searches are up to date.");
    }
  });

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
    const view = M.deriveMoment({ state, live: RT.deriveLiveRunView(state, NOW), described: describeStatus(state) });
    assert.equal(view.title, "Running search query 3 of 5");
    assert.deepEqual(plain(view.lanes), [{ label: "Google Jobs", text: "3 of 5", state: "running" }]);
    assert.deepEqual(plain(view.bar), { done: 3, total: 5 });
    assert.deepEqual(plain(view.facts), ["214 listings found", "42 checked"]);
    assert.deepEqual(plain(view.meta), ["Running for 2m 14s", "Updated just now"]);
  });

  it("a worker with no progress object gets the indeterminate line and no numbers", () => {
    const state = { status: "running", runId: "run_legacy", startedAt: STARTED };
    const view = M.deriveMoment({ state, live: RT.deriveLiveRunView(state, NOW), described: describeStatus(state) });
    assert.equal(view.title, "Searching for new roles");
    assert.deepEqual(plain(view.facts), []);
    assert.equal(view.bar, null);
    assert.deepEqual(plain(view.meta), ["Running for 2m 14s", "This discovery setup doesn't send step-by-step progress."]);
  });
});

describe("#9 — Open Pipeline moves focus and honours reduced motion", () => {
  function navEnv({ reduced, flowing }) {
    const calls = [];
    const doc = { activeElement: null, documentElement: { style: { scrollBehavior: "" } } };
    const region = {
      scrollIntoView: (o) => calls.push(["scroll", o]),
      focus: (o) => { calls.push(["focus", o]); doc.activeElement = region; },
      contains: (el) => el === region,
    };
    doc.querySelector = (sel) => (/region="pipeline"/.test(sel) ? region : null);
    doc.readyState = "complete";
    const win = {
      console,
      document: doc,
      matchMedia: (q) => ({ matches: reduced && /reduce/.test(q) }),
      ...(flowing
        ? {
            JobBoredFlowing: {
              views: {
                show: (id, o) => {
                  calls.push(["show", id, o, doc.documentElement.style.scrollBehavior]);
                  region.focus({ preventScroll: true });
                },
              },
            },
          }
        : {}),
    };
    new Function("window", momentJs)(win);
    return { M: win.JobBoredRunMoment, calls, doc };
  }

  it("with the view API: shows the Pipeline with focus, and starts no scroll of its own", () => {
    const env = navEnv({ reduced: false, flowing: true });
    assert.equal(env.M.openPipeline(), true);
    assert.deepEqual(plain(env.calls), [["show", "pipeline", { focus: true }, ""], ["focus", { preventScroll: true }]]);
  });

  it("Sol #8: under reduced motion the view switch jumps instantly, overriding the page's smooth scroll", () => {
    const env = navEnv({ reduced: true, flowing: true });
    assert.equal(env.M.openPipeline(), true);
    assert.deepEqual(plain(env.calls[0]), ["show", "pipeline", { focus: true }, "auto"]);
    assert.equal(env.doc.documentElement.style.scrollBehavior, "", "the page's own setting comes back");
  });

  it("without it, reduced motion jumps (instant, which a smooth page stylesheet can't override) and focuses; otherwise it scrolls smoothly", () => {
    const still = navEnv({ reduced: true, flowing: false });
    assert.equal(still.M.openPipeline(), true);
    assert.deepEqual(plain(still.calls), [["scroll", { behavior: "instant", block: "start" }], ["focus", { preventScroll: true }]]);
    const moving = navEnv({ reduced: false, flowing: false });
    moving.M.openPipeline();
    assert.deepEqual(plain(moving.calls[0]), ["scroll", { behavior: "smooth", block: "start" }]);
  });
});

describe("failures reuse the status wording", () => {
  it("failed, expired key, partial and cancelled keep their existing messages and fix actions", () => {
    const failed = { status: "failed", runId: "f", errorMessage: "Worker exploded mid-run" };
    const fv = M.deriveMoment({ state: failed, described: describeStatus(failed) });
    assert.equal(fv.title, "Discovery didn't finish");
    assert.equal(fv.body, "Worker exploded mid-run. Open Runs to see why.");
    assert.deepEqual(plain(fv.actions), ["open_runs"]);
    assert.doesNotMatch(M.html(fv), /<jb-bean/);

    const key = { status: "failed", runId: "k", errorMessage: "Gemini API key expired" };
    const kv = M.deriveMoment({ state: key, described: describeStatus(key) });
    assert.equal(kv.title, "Your search key needs a refresh");
    assert.deepEqual(plain(kv.actions), ["open_settings"]);

    const partial = { status: "partial", runId: "p", writeResultReported: true, leadsWritten: 2, errorMessage: "Greenhouse timed out" };
    const pv = M.deriveMoment({ state: partial, described: describeStatus(partial), boardReady: true });
    assert.equal(pv.tone, "warning");
    assert.match(pv.note, /Greenhouse timed out\. Open Runs to see which\./);
    assert.deepEqual(plain(pv.actions), ["open_pipeline", "open_runs"]);

    const cancelled = { status: "failed", runId: "c", errorMessage: "Cancelled by user." };
    assert.equal(M.deriveMoment({ state: cancelled, described: describeStatus(cancelled) }).title, "Discovery run cancelled");
  });

  it("escapes every string and keeps the card out of the live region", () => {
    const state = { status: "failed", runId: "x", errorMessage: '<img src=x onerror="1">' };
    const html = M.html(M.deriveMoment({ state, described: describeStatus(state) }));
    assert.doesNotMatch(html, /<img/);
    assert.doesNotMatch(html, /aria-live/);
  });

  it("index.html mounts the host outside every region, links the stylesheet and loads the script", () => {
    const hostAt = indexHtml.indexOf('data-jb-host="run-moment"');
    assert.ok(hostAt > 0 && hostAt < indexHtml.indexOf("region:today:start"));
    assert.match(indexHtml, /<link rel="stylesheet" href="css\/jb-run-moment\.css" \/>/);
    assert.match(indexHtml, /<script src="jb-run-moment\.js" defer><\/script>/);
  });
});

describe("reduced motion and tokens in the stylesheet", () => {
  it("every animation sits behind prefers-reduced-motion: no-preference, and nothing loops", () => {
    const blocks = momentCss.split(/@media \(prefers-reduced-motion: no-preference\)/);
    const outside = blocks[0] + blocks.slice(1).map((b) => b.slice(b.indexOf("\n}\n") + 3)).join("");
    assert.doesNotMatch(outside.replace(/@keyframes[\s\S]*?\n}\n/g, ""), /animation\s*:/);
    assert.doesNotMatch(momentCss, /infinite/);
  });

  it("uses tokens only: no colour literals", () => {
    assert.doesNotMatch(momentCss, /#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(/i);
  });
});

describe("status toasts", () => {
  it("stay quiet while the run moment card claims the state", () => {
    const state = { status: "completed", runId: "r1", leadsWritten: 3 };
    const env = loadHandoff(state, { window: { JobBoredRunMoment: { ownsRunStatus: () => true } } });
    env.status.renderDiscoveryRunStatus();
    assert.equal(env.toasts.length, 0);
    assert.equal(env.status.surfaceStoredTerminalRunOutcomeOnce({ ...state }), true);
    assert.equal(env.toasts.length, 0);
  });

  it("are unchanged without the card", () => {
    const env = loadHandoff({ status: "completed", runId: "r1", leadsWritten: 3 });
    env.status.renderDiscoveryRunStatus();
    assert.equal(env.toasts[0].msg, "Found 3 new roles.");
    assert.equal(env.toasts[0].action.label, "View");
    const env2 = loadHandoff({ status: "failed", runId: "r2", errorMessage: "Boom" });
    env2.status.renderDiscoveryRunStatus();
    assert.equal(env2.toasts[0].msg, "Discovery didn't finish. Boom. Open Runs to see why.");
    assert.equal(env2.toasts[0].action.label, "Open runs");
  });
});
