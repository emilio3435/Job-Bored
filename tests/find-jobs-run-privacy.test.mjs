/* Find jobs run privacy (Sol round 2, B1 and B2).
 *
 * A discovery run's details are shown only to the account that started it,
 * on the Sheet it was sent to. The tracker stamps that owner at dispatch
 * (discovery-run-tracker.js captureRunOwner / beginTracking({ owner })), and
 * one gate, runTracker.canPresentRun(state), guards every run-specific word:
 * the run moment card, status toasts, the Find Jobs button's label, the Fit
 * Profile toast, stored-outcome replay, announcements, the drawer card, the
 * Runs live row and the first-results telemetry. A Sheet switch, sign-out or
 * account change clears that UI at once ("jobbored:run-viewer-changed"), and
 * an outcome is acknowledged only once it was delivered to its owner.
 *
 * Every probe runs the real tracker, status handoff, orchestration and card
 * together (tests/holes-disco-harness.mjs) and checks everything the page
 * can say: toasts, the live region, the card, and the button's label/title.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import vm from "node:vm";

import {
  RUN_FILES,
  createBroadcastHub,
  createClock,
  createDocument,
  createElement,
  createStorage,
  flush,
  jsonResponse,
  loadDiscoveryTab,
  readRepoFile,
  repoRoot,
  runStatusBody,
} from "./holes-disco-harness.mjs";
import { loadPayoff } from "./oneflow-l4-harness.mjs";

const FILES = [...RUN_FILES, "jb-run-moment.js"];
const SECRET = "Worksheet-A-only fixture";
const OWNER = "owner-a@example.test";
const OTHER = "someone-b@example.test";
const RUN_KEY = "command_center_discovery_run_state";

const FAILED_BODY = (runId) =>
  runStatusBody(runId, { status: "failed", terminal: true, error: SECRET });

/**
 * One browser tab with the run moment card mounted (unless host: false),
 * a recording live region, toasts that can be taken down, and a worker
 * whose GET /runs/:id answer the test sets.
 */
function openPage({
  storage = createStorage(),
  hub = createBroadcastHub(),
  clock = createClock(),
  sheet = "sheet-A",
  email = OWNER,
  host = true,
  files = FILES,
  fetch: fetchImpl,
  globals = {},
} = {}) {
  const document = createDocument();
  const mount = createElement("div");
  if (host) document.querySelector = (sel) => (/run-moment/.test(String(sel)) ? mount : null);
  document.body.classList.add("jb-v2", "jb-authed");
  document.elements.set("runsBtn", createElement("button"));
  const announced = [];
  // The shared polite region (jb-a11y.js): it keeps its last sentence.
  const live = createElement("div", { "data-jb-a11y-live": "polite" });
  document.querySelectorAll = (sel) => (/data-jb-a11y-live/.test(String(sel)) ? [live] : []);
  const shown = [];
  const worker = { body: null };
  let tab = null;
  tab = loadDiscoveryTab({
    storage,
    hub,
    clock,
    document,
    autoOwner: false,
    files,
    viewer: { sheetId: sheet, email },
    globals: {
      JobBoredA11y: {
        live: {
          announce: (t) => {
            announced.push(String(t));
            live.textContent = String(t);
          },
        },
      },
      ...globals,
    },
    fetch: fetchImpl || (async () => jsonResponse(200, worker.body)),
    statusHost: {
      isSignedIn: () => !!(tab && tab.viewer.token),
      showToast: (message, tone, sticky, action) => {
        const toast = { message: String(message), tone, sticky: !!sticky, action, open: true };
        shown.push(toast);
        return () => {
          toast.open = false;
        };
      },
    },
  });
  const btn = document.elements.get("discoveryBtn");
  const page = {
    tab,
    mount,
    announced,
    shown,
    worker,
    btn,
    /** The owner stamp a dispatch from this tab would carry right now. */
    owner() {
      return typeof tab.runTracker.captureRunOwner === "function"
        ? tab.runTracker.captureRunOwner()
        : undefined;
    },
    start(runId, owner = page.owner()) {
      tab.tracker.beginTracking({
        runId,
        statusPath: `/runs/${runId}`,
        pollAfterMs: 2000,
        webhookUrl: tab.webhookUrl,
        owner,
      });
      tab.status.renderDiscoveryRunStatus();
      void tab.status.startDiscoveryStatusPolling(tab.webhookUrl);
    },
    async finish(runId) {
      worker.body = FAILED_BODY(runId);
      await clock.advance(2000);
      await flush();
    },
    viewerChanged() {
      if (typeof tab.runTracker.noteRunViewerChanged === "function") tab.runTracker.noteRunViewerChanged();
    },
    switchSheet(id) {
      tab.viewer.sheetId = id;
      page.viewerChanged();
    },
    signOut() {
      tab.viewer.token = null;
      tab.viewer.email = null;
      page.viewerChanged();
    },
    signIn(as = OWNER) {
      tab.viewer.token = "test-token";
      tab.viewer.email = as;
      page.viewerChanged();
    },
    /** Everything the page shows or says about a run, from `since` on. */
    said(since = { toasts: 0, announced: 0 }) {
      return [
        ...shown.slice(since.toasts).map((t) => "toast: " + t.message),
        ...announced.slice(since.announced).map((t) => "announced: " + t),
        "card: " + mount.innerHTML,
        "live region: " + live.textContent,
        "label: " + (btn.getAttribute("aria-label") || ""),
        "title: " + (btn.getAttribute("title") || ""),
      ].join("\n");
    },
    mark() {
      return { toasts: shown.length, announced: announced.length };
    },
    openToasts() {
      return shown.filter((t) => t.open).map((t) => t.message);
    },
    state() {
      return tab.tracker.getState();
    },
  };
  return page;
}

function assertPrivate(page, since, where) {
  const said = page.said(since);
  assert.doesNotMatch(said, new RegExp(SECRET), `${where}: the run's detail leaked:\n${said}`);
  assert.equal(page.mount.innerHTML, "", `${where}: no card`);
  assert.equal(page.btn.getAttribute("aria-label"), null, `${where}: the button label stays neutral`);
  assert.equal(page.btn.classList.contains("run-failed"), false, `${where}: no run-* class`);
}

/** Orchestration host for a real dispatch (as in holes-disco-trigger.test.mjs). */
function wireDispatch(page, verify) {
  const { tab } = page;
  let seq = 0;
  tab.orchestration.host = {
    isLocalDashboardOrigin: () => false,
    getDiscoveryReadinessSnapshot: () => ({}),
    refreshDiscoveryReadinessSnapshot: async () => ({}),
    getDiscoveryTransportSetupState: () => ({}),
    getCloudflareRelayTargetInfo: () => null,
    buildDiscoveryTunnelTargetUrl: () => "",
    getDiscoveryWebhookUrl: () => tab.webhookUrl,
    normalizeDiscoveryWebhookIdentity: (u) => String(u || "").trim(),
    getDiscoveryWizardVerifyApi: () => null,
    isLikelyCloudflareWorkerUrl: () => false,
    isLikelyAppsScriptWebAppUrl: () => false,
    isLikelyNgrokWebhookUrl: () => false,
    sameDiscoveryUrlOrigin: () => false,
    writeDiscoveryTransportSetupState: () => {},
    setDiscoveryWizardMessage: () => {},
    showToast: () => {},
    warnDiscoverySourceReadinessBeforeRun: async () => ({ required: [], optional: [] }),
    requestDiscoverySetup: async () => ({}),
    // The payload targets the Sheet open when it is built.
    buildDiscoveryWebhookPayload: async (_sheetId, o) => {
      seq += 1;
      return {
        event: "command-center.discovery",
        schemaVersion: 1,
        sheetId: tab.viewer.sheetId,
        trigger: (o && o.trigger) || "manual",
        variationKey: `vk${seq}`,
        requestedAt: new tab.ctx.Date().toISOString(),
        discoveryProfile: { targetRoles: "Staff Engineer" },
      };
    },
    getSHEET_ID: () => tab.viewer.sheetId,
    verifyDiscoveryWebhookWithSharedModel: verify,
    getDiscoveryEngineStateFromVerificationResult: (r) => (r && r.ok ? "unverified" : ""),
    recordDiscoveryEngineState: async () => {},
    showDiscoveryVerificationToast: () => {},
    handleAppsScriptBrowserCorsFailure: async () => false,
  };
}

const ACCEPTED = (runId) => ({
  ok: true,
  kind: "accepted_async",
  engineState: "unverified",
  runId,
  statusPath: `/runs/${runId}`,
  pollAfterMs: 2000,
});

/* ------------------------------------------------------------------ */

describe("B1 — ownership is stamped at dispatch and never inferred", () => {
  it("delayed Sheet A acceptance after an A→B switch: B sees nothing; A gets the outcome when it returns", async () => {
    const page = openPage({ sheet: "sheet-A" });
    let accept;
    wireDispatch(page, () => new Promise((resolve) => (accept = () => resolve(ACCEPTED("run_a")))));
    const dispatched = page.tab.orchestration.triggerDiscoveryRun({ trigger: "manual" });
    await flush();
    page.switchSheet("sheet-B"); // the user moves on while the worker is slow
    const since = page.mark();
    accept();
    const result = await dispatched;
    assert.equal(result.ok, true);
    await page.finish("run_a"); // the worker never names a Sheet
    assertPrivate(page, since, "Sheet B");
    assert.equal(page.state().terminalAcknowledged, false, "B does not consume A's outcome");

    page.switchSheet("sheet-A");
    assert.match(page.mount.innerHTML, new RegExp(SECRET), "back on A, the card shows the outcome");
    assert.equal(page.state().terminalAcknowledged, true, "acknowledged once delivered to its owner");
  });

  it("a timed-out Sheet A dispatch's identity is re-sent only from Sheet A, never from B", async () => {
    const page = openPage({ sheet: "sheet-A", host: false });
    const sent = [];
    let answer = async () => ({ ok: false, kind: "network_error", engineState: "none", timedOut: true });
    wireDispatch(page, async (_hook, payload) => {
      sent.push(payload);
      return answer();
    });
    await page.tab.orchestration.triggerDiscoveryRun({ trigger: "manual" });
    assert.equal(page.state().dispatchUnconfirmed, true);
    const first = sent[0];

    page.switchSheet("sheet-B");
    answer = async () => ACCEPTED("run_b");
    await page.tab.orchestration.triggerDiscoveryRun({ trigger: "manual" });
    assert.notEqual(sent[1].variationKey, first.variationKey, "B's run is not answered with A's");
    assert.equal(sent[1].sheetId, "sheet-B");
  });

  it("an older active run (no dispatch stamp) reloaded on B stays private", async () => {
    const storage = createStorage();
    storage.setItem(
      RUN_KEY,
      JSON.stringify({ status: "running", runId: "run_old", statusPath: "/runs/run_old", initiatedAt: "2026-10-02T11:59:00.000Z" }),
    );
    const page = openPage({ storage, sheet: "sheet-B" });
    page.tab.status.resumeDiscoveryStatusPollingIfNeeded();
    await page.finish("run_old");
    assertPrivate(page, undefined, "Sheet B");
  });

  it("a stale owner entry from the old card store cannot re-own a run", async () => {
    const storage = createStorage();
    const ownerTab = openPage({ storage, sheet: "sheet-A", host: false });
    ownerTab.start("run_s");
    storage.setItem("jb-run-moment:owners", JSON.stringify({ run_s: "sheet-B" }));
    const page = openPage({ storage, sheet: "sheet-B", clock: ownerTab.tab.clock });
    page.tab.status.resumeDiscoveryStatusPollingIfNeeded();
    await page.finish("run_s");
    assertPrivate(page, undefined, "Sheet B");
  });

  it("the worker omitting sheetId: the dispatch stamp alone keeps the run on its Sheet", async () => {
    const storage = createStorage();
    const hub = createBroadcastHub();
    const clock = createClock();
    // The run starts in a tab with no card (nothing renders there to "see" it).
    const owner = openPage({ storage, hub, clock, sheet: "sheet-A", host: false });
    const other = openPage({ storage, hub, clock, sheet: "sheet-B" });
    wireDispatch(owner, async () => ACCEPTED("run_w"));
    await owner.tab.orchestration.triggerDiscoveryRun({ trigger: "manual" });
    await flush();
    assertPrivate(other, undefined, "the Sheet B tab, while running");
    await owner.finish("run_w");
    await flush();
    assertPrivate(other, undefined, "the Sheet B tab");
    assert.match(owner.said(), new RegExp(SECRET), "the owner's tab on A is told");
    assert.equal(owner.state().ownerSheetId, "sheet-A", "stamped at dispatch");
  });

  it("account B on the same shared Sheet sees nothing of account A's run", async () => {
    const storage = createStorage();
    const hub = createBroadcastHub();
    const clock = createClock();
    const a = openPage({ storage, hub, clock, sheet: "shared-sheet", email: OWNER, host: false });
    const b = openPage({ storage, hub, clock, sheet: "shared-sheet", email: OTHER });
    a.start("run_ab");
    await flush();
    assertPrivate(b, undefined, "account B, while running");
    await a.finish("run_ab");
    await flush();
    assertPrivate(b, undefined, "account B, after the run");
    const bReload = openPage({ storage, hub, clock, sheet: "shared-sheet", email: OTHER });
    bReload.tab.status.resumeDiscoveryStatusPollingIfNeeded();
    assertPrivate(bReload, undefined, "account B, after a reload");
    assert.match(a.said(), new RegExp(SECRET), "account A was told");
  });
});

describe("B1 — sign-out and Sheet switches clear run UI at once", () => {
  it("sign-out with a run in flight, then a late completion: nothing shows, nothing is consumed", async () => {
    const page = openPage({ sheet: "sheet-A" });
    page.start("run_so");
    await flush();
    assert.notEqual(page.mount.innerHTML, "", "the owner sees the run while signed in");
    page.signOut(); // body.jb-authed is left on: the gate reads the session
    assert.equal(page.mount.innerHTML, "", "the card unmounts at sign-out");
    const since = page.mark();
    await page.finish("run_so"); // the worker answers after sign-out
    assertPrivate(page, since, "signed out");
    assert.equal(page.state().terminalAcknowledged, false);

    page.signIn(OWNER);
    assert.match(page.said(since), new RegExp(SECRET), "the owner is told once they're back");
    assert.equal(page.state().terminalAcknowledged, true);
  });

  it("an in-place Sheet change unmounts a terminal card and resets the button", async () => {
    const page = openPage({ sheet: "sheet-A" });
    page.start("run_ip");
    await page.finish("run_ip");
    assert.match(page.mount.innerHTML, new RegExp(SECRET));
    page.switchSheet("sheet-B"); // no tracker event, only the Sheet change
    assertPrivate(page, page.mark(), "after the switch");
  });

  it("a Sheet switch takes down the run's open toasts (no card on the page)", async () => {
    const page = openPage({ sheet: "sheet-A", host: false });
    page.start("run_t");
    await page.finish("run_t");
    assert.ok(page.openToasts().some((m) => m.includes(SECRET)), "the owner got the failure toast");
    page.switchSheet("sheet-B");
    assert.deepEqual(page.openToasts().filter((m) => m.includes(SECRET)), []);
    assert.equal(page.btn.getAttribute("aria-label"), null);
  });
});

describe("B2 — every run surface goes through the one gate", () => {
  function storedFailure(storage, extra = {}) {
    storage.setItem(
      RUN_KEY,
      JSON.stringify({
        status: "failed",
        runId: "run_x",
        terminalKind: "failed",
        errorMessage: SECRET,
        terminalAcknowledged: false,
        ...extra,
      }),
    );
  }

  it("the Find Jobs button's label and title never carry another Sheet's run", () => {
    const storage = createStorage();
    const ownerPage = openPage({ storage, sheet: "sheet-A", host: false });
    storedFailure(storage, { ownerSheetId: "sheet-A", ownerAccount: (ownerPage.owner() || {}).account || "" });
    const page = openPage({ storage, sheet: "sheet-B" });
    page.tab.status.renderDiscoveryRunStatus();
    page.tab.status.syncDiscoveryLiveProgress();
    assertPrivate(page, undefined, "Sheet B");
  });

  it("the Fit Profile toast stays with its run's owner", () => {
    const statusData = {
      sources: [{ rejectionSummary: { rejectionReasons: { work_auth_mismatch: 4 } } }],
    };
    const ownerOnA = openPage({ sheet: "sheet-A", host: false });
    const stampA = ownerOnA.owner();
    const onB = openPage({ sheet: "sheet-B", host: false });
    onB.tab.tracker.beginTracking({ runId: "run_fp", statusPath: "/runs/run_fp", owner: stampA });
    onB.tab.status.surfacePreFilterRejectionsFromStatus(statusData);
    assert.deepEqual(onB.shown.filter((t) => /Fit Profile/.test(t.message)), []);

    ownerOnA.tab.tracker.beginTracking({ runId: "run_fp", statusPath: "/runs/run_fp", owner: stampA });
    ownerOnA.tab.status.surfacePreFilterRejectionsFromStatus(statusData);
    assert.equal(
      ownerOnA.shown.at(-1).message,
      "4 listings filtered by your Fit Profile: 4 by work-auth",
      "unchanged for the owner",
    );
  });

  it("a legacy ownerless stored outcome is not replayed, and stays unconsumed", () => {
    const storage = createStorage();
    storedFailure(storage);
    const page = openPage({ storage, sheet: "sheet-A" });
    page.tab.status.resumeDiscoveryStatusPollingIfNeeded();
    assertPrivate(page, undefined, "a reload");
    assert.equal(page.state().terminalAcknowledged, false);
  });

  it("Sol #4: a visit on Sheet B cannot swallow Sheet A's recovery notice", () => {
    const storage = createStorage();
    const ownerPage = openPage({ storage, sheet: "sheet-A", host: false });
    storedFailure(storage, { ownerSheetId: "sheet-A", ownerAccount: (ownerPage.owner() || {}).account || "" });
    const onB = openPage({ storage, sheet: "sheet-B" });
    onB.tab.status.resumeDiscoveryStatusPollingIfNeeded();
    assertPrivate(onB, undefined, "Sheet B");
    const onA = openPage({ storage, sheet: "sheet-A" });
    onA.tab.status.resumeDiscoveryStatusPollingIfNeeded();
    assert.match(onA.said(), new RegExp(SECRET), "a fresh tab on A still delivers it");
    assert.equal(onA.state().terminalAcknowledged, true);
  });

  it("the Runs log live row reads through the gate", () => {
    const page = openPage({ sheet: "sheet-B", host: false });
    const stamp = openPage({ sheet: "sheet-A", host: false }).owner() || {};
    const win = { JobBoredDiscovery: { runTracker: page.tab.runTracker } };
    const ctx = {
      window: win,
      document: { readyState: "loading", addEventListener() {}, getElementById: () => null },
      navigator: { userAgent: "test" },
      console,
      URL,
      localStorage: createStorage(),
      setInterval,
      clearInterval,
    };
    vm.runInNewContext(readFileSync(join(repoRoot, "runs-tab.js"), "utf8"), ctx, { filename: "runs-tab.js" });
    const normalize = win.JobBoredRunsLog.__test.normalizeJobDiscoveryRunState;
    const run = { status: "running", runId: "run_rl", initiatedAt: "2026-10-02T12:00:00.000Z", ownerSheetId: stamp.sheetId, ownerAccount: stamp.account };
    assert.equal(normalize(run), null, "Sheet B gets no live row for Sheet A's run");
    page.switchSheet("sheet-A");
    assert.equal(normalize(run).runId, "run_rl", "the owner on Sheet A does");
  });

  it("first-results telemetry counts only a run the viewer owns", () => {
    const env = loadPayoff();
    const seen = [];
    env.window.JobBoredDiscovery.runTracker.canPresentRun = () => false;
    env.payoff._armFirstResults((detail) => seen.push(detail));
    env.payoff._onRunUpdate({ leadsWritten: 4 });
    assert.deepEqual(seen, []);
  });

  it("the drawer's live card asks the gate before deriving the run's view", () => {
    const src = readRepoFile("discovery-drawer.js");
    const at = src.indexOf("function syncDiscoveryDrawerLiveRun");
    const body = src.slice(at, src.indexOf("\n}\n", at));
    assert.match(body, /rt\.canPresentRun\(runState\)\s*\n?\s*\?\s*rt\.deriveLiveRunView\(runState/);
    assert.match(src, /"jobbored:run-viewer-changed"/);
  });
});

describe("the viewer-change signal is wired at its sources", () => {
  it("app.js setSHEET_ID and auth-session.js updateAuthUI both announce a viewer change", () => {
    const app = readRepoFile("app.js");
    const setter = app.slice(app.indexOf("setSHEET_ID(value) {"), app.indexOf("getDashboardDataHydrated()"));
    assert.match(setter, /SHEET_ID = value;[\s\S]*noteRunViewerChanged/);
    const auth = readRepoFile("auth-session.js");
    const ui = auth.slice(auth.indexOf("function updateAuthUI() {"));
    assert.match(ui.slice(0, 400), /noteRunViewerChanged/);
  });

  it("the dispatch reads its owner before its first await, and hunts before Run now", () => {
    const orch = readRepoFile("discovery-run-orchestration.js");
    const fn = orch.slice(orch.indexOf("async function dispatchDiscoveryRun("));
    const firstAwait = fn.indexOf("await ");
    assert.ok(fn.indexOf("captureDispatchViewer()") > 0 && fn.indexOf("captureDispatchViewer()") < firstAwait);
    const hunts = readRepoFile("hunts-ui.js");
    assert.ok(hunts.indexOf("var runOwner = captureRunOwner();") < hunts.indexOf("return store.runHunt(id);"));
  });

  it("the stored account key is a hash, never the email", () => {
    const page = openPage({ sheet: "sheet-A", host: false });
    page.start("run_h");
    const raw = page.tab.storage.getItem(RUN_KEY);
    assert.doesNotMatch(raw, /example\.test/);
    assert.match(page.state().ownerAccount, /^acct-[0-9a-f]{16}$/);
  });
});

/* ------------------------------------------------------------------ */
/* Sol round 3: dispatch feedback, every run toast, the automatic write
   retry and a dispatch pending across a sign-in all stay with the viewer
   and sign-in that started them. */

const REFUSAL = "A-only dispatch failure fixture";
const REFUSED = {
  ok: false,
  kind: "rejected",
  engineState: "none",
  httpStatus: 403,
  message: "Run refused.",
  detail: REFUSAL,
};

/**
 * A page whose dispatch answers go through the real formatter
 * (discovery-readiness.js showDiscoveryVerificationToast) onto the page's
 * toasts, as app.js wires it.
 */
function openDispatchPage(opts, verify) {
  const page = openPage({ ...opts, files: [...FILES, "discovery-readiness.js"] });
  wireDispatch(page, verify);
  const { tab } = page;
  const readiness = tab.discovery.readiness;
  readiness.host = {
    showToast: (...args) => tab.status.host.showToast(...args),
    isLocalDashboardOrigin: () => false,
  };
  Object.assign(tab.orchestration.host, {
    showToast: (...args) => tab.status.host.showToast(...args),
    showDiscoveryVerificationToast: (r, o) => readiness.showDiscoveryVerificationToast(r, o),
  });
  return page;
}

describe("round 3 #2 — dispatch feedback stays with the viewer who clicked", () => {
  it("a Sheet A refusal answered after an A→B switch is not said on B", async () => {
    let refuse;
    const page = openDispatchPage({ sheet: "sheet-A", host: false }, () => new Promise((r) => (refuse = () => r(REFUSED))));
    const dispatched = page.tab.orchestration.triggerDiscoveryRun({ trigger: "manual" });
    await flush();
    page.switchSheet("sheet-B");
    const since = page.mark();
    refuse();
    await dispatched;
    await flush();
    assert.doesNotMatch(page.said(since), new RegExp(REFUSAL), "B hears nothing of A's dispatch");
  });

  it("an account switch on the same Sheet hides the refusal too", async () => {
    let refuse;
    const page = openDispatchPage({ sheet: "shared-sheet", host: false }, () => new Promise((r) => (refuse = () => r(REFUSED))));
    const dispatched = page.tab.orchestration.triggerDiscoveryRun({ trigger: "manual" });
    await flush();
    page.signOut();
    page.signIn(OTHER);
    const since = page.mark();
    refuse();
    await dispatched;
    await flush();
    assert.doesNotMatch(page.said(since), new RegExp(REFUSAL));
  });

  it("a refusal shown on A comes down at once when the viewer changes; the owner still sees it on A", async () => {
    const page = openDispatchPage({ sheet: "sheet-A", host: false }, async () => REFUSED);
    await page.tab.orchestration.triggerDiscoveryRun({ trigger: "manual" });
    assert.ok(
      page.openToasts().some((m) => m === `Run refused. ${REFUSAL}`),
      "the owner gets the same refusal toast as before",
    );
    page.switchSheet("sheet-B");
    assert.deepEqual(page.openToasts().filter((m) => m.includes(REFUSAL)), []);
  });
});

describe("round 3 #3 — a viewer change revokes every run toast", () => {
  it("A's open failure toast comes down even after another tab replaced the tracked run with a B run", async () => {
    const storage = createStorage();
    const hub = createBroadcastHub();
    const clock = createClock();
    const onA = openPage({ storage, hub, clock, sheet: "sheet-A", host: false });
    onA.start("run_a");
    await onA.finish("run_a");
    assert.ok(onA.openToasts().some((m) => m.includes(SECRET)), "A got its failure toast");

    // A second tab, same account, starts a run on Sheet B.
    const onB = openPage({ storage, hub, clock, sheet: "sheet-B", host: false });
    onB.start("run_b");
    await flush();
    assert.equal(onA.state().runId, "run_b", "the first tab now follows the B run");

    onA.switchSheet("sheet-B");
    assert.deepEqual(onA.openToasts().filter((m) => m.includes(SECRET)), [], "A's toast is revoked on B");
  });
});

/** Worker answers by route: the run's status, and a recorded retry-write. */
function retryWorker(owner) {
  const posts = [];
  const status = {
    body: null,
  };
  const fetchImpl = async (url, init) => {
    const u = String(url);
    if (/\/retry-write/.test(u)) {
      posts.push({ url: u, body: init && init.body ? JSON.parse(init.body) : null });
      return jsonResponse(200, { ok: true, run: runStatusBody("run_m", { status: "completed", terminal: true }) });
    }
    return jsonResponse(200, status.body);
  };
  return { posts, status, fetchImpl, owner };
}

const EXPIRED_WRITE = (runId) =>
  runStatusBody(runId, {
    status: "write_failed",
    terminal: true,
    error: "Discovery found roles, but the Google sign-in from the dashboard expired before they were saved.",
  });

describe("round 3 #5 — the automatic write retry uses only the owner's own sign-in", () => {
  function pageWithRefresh(opts, worker, refresh) {
    return openPage({
      ...opts,
      host: false,
      fetch: worker.fetchImpl,
      globals: {
        JobBoredDiscovery: { readiness: { getFreshDiscoveryRequestGoogleAccessToken: refresh } },
      },
    });
  }

  it("a run mirrored from another account's tab is never retried with this tab's credential", async () => {
    const stampA = openPage({ sheet: "shared-sheet", host: false }).owner();
    const worker = retryWorker();
    let refreshed = 0;
    const onB = pageWithRefresh({ sheet: "shared-sheet", email: OTHER }, worker, async () => {
      refreshed += 1;
      return "tok-B";
    });
    onB.start("run_m", stampA); // B follows A's run while A's tab is hidden
    worker.status.body = EXPIRED_WRITE("run_m");
    await onB.tab.clock.advance(2000);
    await flush();
    assert.equal(onB.state().status, "write_failed");
    assert.equal(refreshed, 0, "B's sign-in is not even refreshed for A's run");
    assert.deepEqual(worker.posts, [], "no retry-write goes out with B's token");
  });

  it("the owner's viewer changing while the sign-in refreshes stops the retry before it posts", async () => {
    const worker = retryWorker();
    let release;
    const page = pageWithRefresh({ sheet: "sheet-A" }, worker, () => new Promise((r) => (release = () => r("tok-A"))));
    page.start("run_m");
    worker.status.body = EXPIRED_WRITE("run_m");
    await page.tab.clock.advance(2000);
    await flush();
    assert.equal(typeof release, "function", "the owner's tab refreshes its sign-in");
    page.switchSheet("sheet-B");
    release();
    await flush();
    assert.deepEqual(worker.posts, [], "the refreshed token is not sent after the switch");
  });

  it("parity: the owner's own run is still retried once with a fresh sign-in", async () => {
    const worker = retryWorker();
    const page = pageWithRefresh({ sheet: "sheet-A" }, worker, async () => "tok-A");
    page.start("run_m");
    worker.status.body = EXPIRED_WRITE("run_m");
    await page.tab.clock.advance(2000);
    await flush();
    assert.equal(worker.posts.length, 1);
    assert.equal(worker.posts[0].body.googleAccessToken, "tok-A");
    assert.equal(page.state().status, "completed");
  });
});

describe("round 3 #6 — a dispatch is bound to the sign-in that clicked", () => {
  it("sign-out and another sign-in while the payload builds: the dispatch is abandoned unsent", async () => {
    const page = openPage({ sheet: "shared-sheet", host: false });
    const sent = [];
    wireDispatch(page, async (_hook, payload) => {
      sent.push(payload);
      return ACCEPTED("run_x");
    });
    let profileLoaded;
    const realBuild = page.tab.orchestration.host.buildDiscoveryWebhookPayload;
    page.tab.orchestration.host.buildDiscoveryWebhookPayload = async (...args) => {
      await new Promise((r) => (profileLoaded = r)); // the profile is slow to load
      return realBuild(...args);
    };
    const since = page.mark();
    const dispatched = page.tab.orchestration.triggerDiscoveryRun({ trigger: "manual" });
    await flush();
    page.signOut();
    page.signIn(OTHER);
    page.tab.viewer.token = "tok-B";
    profileLoaded();
    const result = await dispatched;
    assert.equal(result.ok, false);
    assert.deepEqual(sent, [], "nothing went out with B's credential");
    assert.equal(page.state().runId, "", "no run is stamped as A's");
    assert.equal(page.state().ownerAccount || "", "");
    assertPrivate(page, since, "after the abandoned dispatch");
  });

  it("the real payload builder marks a credential read after another sign-in as superseded", async () => {
    const page = openPage({ sheet: "shared-sheet", host: false, files: [...FILES, "discovery-readiness.js"] });
    const { tab } = page;
    let profileLoaded;
    tab.ctx.CommandCenterUserContent = {
      getDiscoveryProfile: () => new Promise((r) => (profileLoaded = () => r({ targetRoles: "Staff Engineer" }))),
    };
    tab.discovery.drawer = { getDiscoveryRunProfileState: () => ({ baseProfile: null }) };
    tab.discovery.readiness.host = {
      parseGoogleSheetId: (s) => s,
      getSHEET_ID: () => tab.viewer.sheetId,
      getAccessToken: () => tab.viewer.token,
      getTokenExpiresAt: () => tab.ctx.Date.now() + 3600 * 1000,
      generateDiscoveryVariationKey: () => "vk-real",
    };
    const sent = [];
    wireDispatch(page, async (_hook, payload) => {
      sent.push(payload);
      return ACCEPTED("run_y");
    });
    tab.orchestration.host.buildDiscoveryWebhookPayload = (...args) =>
      tab.discovery.readiness.buildDiscoveryWebhookPayload(...args);

    // The owner's own build is unchanged and sends its own token.
    page.tab.viewer.token = "tok-A";
    const own = tab.orchestration.triggerDiscoveryRun({ trigger: "manual" });
    await flush();
    profileLoaded();
    assert.equal((await own).ok, true);
    assert.equal(sent.length, 1);
    assert.equal(sent[0].googleAccessToken, "tok-A");
    assert.equal(JSON.stringify(sent[0]).includes("__jbRunSession"), false, "the binding never goes on the wire");

    tab.tracker.clear();
    const built = tab.discovery.readiness.buildDiscoveryWebhookPayload("shared-sheet", { trigger: "manual" });
    await flush();
    page.signOut();
    page.signIn(OTHER);
    page.tab.viewer.token = "tok-B";
    profileLoaded();
    const payload = await built;
    assert.equal(payload.__jbRunSession && payload.__jbRunSession.superseded, true);
  });
});

describe("round 3 #10/#11 — reduced motion and a late cancel", () => {
  it("#10: the legacy View action jumps instantly under reduced motion", () => {
    for (const reduced of [true, false]) {
      const page = openPage({
        sheet: "sheet-A",
        host: false,
        globals: { matchMedia: () => ({ matches: reduced }) },
      });
      const calls = [];
      const board = { scrollIntoView: (o) => calls.push(o) };
      const prev = page.tab.document.querySelector;
      page.tab.document.querySelector = (sel) => (/pipeline/.test(String(sel)) ? board : prev(sel));
      page.tab.status.viewFoundRoles();
      assert.deepEqual({ ...calls[0] }, { behavior: reduced ? "instant" : "smooth", block: "start" });
    }
  });

  it("#11: a cancel answered after an A→B switch leaves A's outcome unacknowledged", async () => {
    const page = openPage({
      sheet: "sheet-A",
      host: false,
      fetch: async (url) =>
        /\/cancel/.test(String(url))
          ? jsonResponse(200, { ok: true, cancelled: true, run: runStatusBody("run_c", { status: "failed", terminal: true, error: SECRET }) })
          : jsonResponse(200, runStatusBody("run_c")),
    });
    page.start("run_c");
    const cancelling = page.tab.status.cancelDiscoveryRun("run_c");
    page.switchSheet("sheet-B");
    await cancelling;
    await flush();
    assert.equal(page.state().terminalAcknowledged, false, "B did not consume A's outcome");
    page.switchSheet("sheet-A");
    assert.equal(page.state().terminalAcknowledged, true, "delivered to A on return");
  });
});

/* ------------------------------------------------------------------ */
/* Parity: for the run's own account on its own Sheet, every status toast,
   button label and stored-outcome toast matches origin/main (generated from
   99f07f4d with the same inputs). */

const MAIN_PARITY = {
  pending: [["Discovery started — searching for new roles…", "info", false, ""], "Discovery started — searching for new roles…", null],
  pending_unwatched: [["Discovery started. This setup can't send live updates — new roles will land in your Pipeline; check Runs in a few minutes.", "info", true, "Open runs"], "Discovery started. This setup can't send live updates — new roles will land in your Pipeline; check Runs in a few minutes.", null],
  pending_unconfirmed: [["Discovery may have started — the worker didn't answer within a minute. Check Runs before you run it again; running it again won't start a duplicate.", "info", true, "Open runs"], "Discovery may have started — the worker didn't answer within a minute. Check Runs before you run it again; running it again won't start a duplicate.", null],
  running: [["Searching for new roles…", "info", false, ""], "Searching for new roles…", null],
  reconnecting: [["Reconnecting to the search…", "warning", false, ""], "Reconnecting to the search…", null],
  lost: [["Discovery started — we stopped getting updates. The search may still be running; new roles may land in your Pipeline. Check Runs in a few minutes.", "warning", true, "Retry status"], "Discovery started — we stopped getting updates. The search may still be running; new roles may land in your Pipeline. Check Runs in a few minutes.", null],
  endpoint_terminal: [["Discovery can't report this run. Run not found. Open Runs for details.", "warning", false, "Open runs"], "Discovery can't report this run. Run not found. Open Runs for details.", null],
  deadline: [["Discovery stopped watching this run: it went past its time limit without reporting an end. Check Runs for the outcome.", "warning", false, "Open runs"], "Discovery stopped watching this run: it went past its time limit without reporting an end. Check Runs for the outcome.", null],
  completed_3_2: [["Found 3 new roles · 2 updated.", "success", false, "View"], "Found 3 new roles · 2 updated.", ["Last discovery run finished — 3 new roles · 2 updated.", "success", false, "Open runs"]],
  completed_1_0: [["Found 1 new role.", "success", false, "View"], "Found 1 new role.", ["Last discovery run finished — 1 new role.", "success", false, "Open runs"]],
  completed_0_2: [["No new roles this run · 2 updated.", "success", false, "View"], "No new roles this run · 2 updated.", ["Last discovery run finished — no new roles · 2 updated.", "success", false, "Open runs"]],
  completed_0_0: [["Discovery finished — no new roles this run.", "success", false, "View"], "Discovery finished — no new roles this run.", ["Last discovery run finished — no new roles.", "success", false, "Open runs"]],
  empty: [["Discovery finished — no new roles found this run.", "info", false, ""], "Discovery finished — no new roles found this run.", ["Last discovery run finished — no new roles were found.", "info", false, "Open runs"]],
  partial: [["Discovery finished, but some sources didn't answer. Greenhouse timed out. Open Runs to see which.", "warning", false, "Open runs"], "Discovery finished, but some sources didn't answer. Greenhouse timed out. Open Runs to see which.", ["Last discovery run finished with partial results. Greenhouse timed out", "warning", true, "Open runs"]],
  partial_key: [["Discovery is set up, but your grounded-search key looks expired or invalid. Refresh it in Settings → AI Providers to start getting results.", "warning", true, "Open settings"], "Discovery is set up, but your grounded-search key looks expired or invalid. Refresh it in Settings → AI Providers to start getting results.", ["Last discovery run finished with partial results. Gemini API key expired", "warning", true, "Open runs"]],
  failed: [["Discovery didn't finish. Worker exploded. Open Runs to see why.", "error", false, "Open runs"], "Discovery didn't finish. Worker exploded. Open Runs to see why.", ["Last discovery run failed. Worker exploded", "error", true, "Open runs"]],
  cancelled: [["Discovery run cancelled.", "info", false, "Open runs"], "Discovery run cancelled.", ["Last discovery run failed. Cancelled by user.", "error", true, "Open runs"]],
  failed_key: [["Discovery is set up, but your grounded-search key looks expired or invalid. Refresh it in Settings → AI Providers to start getting results.", "warning", true, "Open settings"], "Discovery is set up, but your grounded-search key looks expired or invalid. Refresh it in Settings → AI Providers to start getting results.", ["Last discovery run failed. Gemini API key expired", "error", true, "Open runs"]],
  write_failed: [["Couldn't write to Google Sheets", "error", true, "Open runs"], "Couldn't write to Google Sheets", ["Couldn't write to Google Sheets", "error", true, "Open runs"]],
  write_failed_bare: [["Discovery found roles but couldn't write them. Open Runs and press Retry write.", "error", true, "Open runs"], "Discovery found roles but couldn't write them. Open Runs and press Retry write.", ["Discovery found roles but couldn't write them. Open Runs and press Retry write.", "error", true, "Open runs"]],
};

const PARITY_STATES = {
  pending: { status: "pending", runId: "r", statusPath: "/runs/r" },
  pending_unwatched: { status: "pending", runId: "r", statusUnavailable: true },
  pending_unconfirmed: { status: "pending", runId: "", statusUnavailable: true, dispatchUnconfirmed: true, requestedAt: "2026-10-02T12:00:00.000Z" },
  running: { status: "running", runId: "r", statusPath: "/runs/r" },
  reconnecting: { status: "polling_error", runId: "r", statusPath: "/runs/r", pollErrorCount: 1 },
  lost: { status: "polling_error", runId: "r", statusPath: "/runs/r", pollErrorCount: 3 },
  endpoint_terminal: { status: "polling_error", runId: "r", statusPath: "/runs/r", statusEndpointTerminal: true, errorMessage: "Run not found" },
  deadline: { status: "polling_error", runId: "r", statusPath: "/runs/r", deadlineExceeded: true },
  completed_3_2: { status: "completed", runId: "r", writeResultReported: true, leadsWritten: 3, leadsUpdated: 2 },
  completed_1_0: { status: "completed", runId: "r", writeResultReported: true, leadsWritten: 1, leadsUpdated: 0 },
  completed_0_2: { status: "completed", runId: "r", writeResultReported: true, leadsWritten: 0, leadsUpdated: 2 },
  completed_0_0: { status: "completed", runId: "r", writeResultReported: true, leadsWritten: 0, leadsUpdated: 0 },
  empty: { status: "empty", runId: "r" },
  partial: { status: "partial", runId: "r", writeResultReported: true, leadsWritten: 2, errorMessage: "Greenhouse timed out" },
  partial_key: { status: "partial", runId: "r", errorMessage: "Gemini API key expired" },
  failed: { status: "failed", runId: "r", errorMessage: "Worker exploded" },
  cancelled: { status: "failed", runId: "r", errorMessage: "Cancelled by user." },
  failed_key: { status: "failed", runId: "r", errorMessage: "Gemini API key expired" },
  write_failed: { status: "write_failed", runId: "r", errorMessage: "Couldn't write to Google Sheets" },
  write_failed_bare: { status: "write_failed", runId: "r", errorMessage: "" },
};

/** Status toast, button label and stored-outcome toast for one owned state. */
function statusSurfaces(base) {
  const page = openPage({ sheet: "sheet-A", host: false });
  const { tab } = page;
  const stamp = page.owner() || {};
  tab.tracker._state = {
    ...tab.tracker._idle(),
    ...base,
    ownerSheetId: stamp.sheetId || "",
    ownerAccount: stamp.account || "",
  };
  tab.status.renderDiscoveryRunStatus();
  const live = page.shown.map((t) => [t.message, t.tone, t.sticky, t.action ? t.action.label : ""]);
  const label = page.btn.getAttribute("aria-label") || "";
  page.shown.length = 0;
  tab.status.surfaceStoredTerminalRunOutcomeOnce(tab.tracker.getState());
  const stored = page.shown.map((t) => [t.message, t.tone, t.sticky, t.action ? t.action.label : ""]);
  return [live[0] || null, label, stored[0] || null];
}

describe("parity — the owner's own toasts are unchanged from main", () => {
  for (const [name, state] of Object.entries(PARITY_STATES)) {
    it(name, () => {
      assert.deepEqual(statusSurfaces(state), MAIN_PARITY[name]);
    });
  }

  it("Sol #6 (intended change): a completion with no write count no longer says \"no new roles\"", () => {
    const [live, label, stored] = statusSurfaces({ status: "completed", runId: "r", writeResultReported: false });
    assert.equal(live[0], "Discovery finished. This run didn't report how many roles it added.");
    assert.equal(label, "Discovery finished. This run didn't report how many roles it added.");
    assert.equal(stored[0], "Last discovery run finished.");
  });
});
