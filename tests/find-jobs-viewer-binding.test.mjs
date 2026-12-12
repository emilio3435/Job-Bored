/* Find jobs run privacy, round 3: who is looking is bound to one sign-in.
 *
 * Sol's round 3 review (FIND-JOBS-B1 follow-up) found identity and the Runs
 * log could outlive the viewer they were fetched for:
 *
 *   #1  a slow Google userinfo answer for account A, arriving after B signed
 *       in, named B's session as A — and the run gate opened A's run for B;
 *   #4  the Runs log kept A's rows mounted after a switch to B, and painted
 *       a history answer fetched for A onto B.
 *
 * #1 runs the real auth-session.js (tests/holes-auth-harness.mjs) with the
 * real run tracker on the same window; #4 runs the real runs-tab.js inside a
 * discovery tab (tests/holes-disco-harness.mjs).
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import vm from "node:vm";

import { flush, loadAuthTab, makeOrigin, signInInteractively } from "./holes-auth-harness.mjs";
import { flush as flushTab, loadDiscoveryTab, readRepoFile } from "./holes-disco-harness.mjs";

const A = "owner-a@example.test";
const B = "someone-b@example.test";

/** Google's userinfo endpoint, answered by hand per access token. */
function userinfoByHand() {
  const waiting = new Map();
  const fetchImpl = (_url, init) =>
    new Promise((resolve) => {
      const token = String((init && init.headers && init.headers.Authorization) || "").replace(/^Bearer /, "");
      waiting.set(token, (email) =>
        resolve({ ok: true, status: 200, json: async () => ({ email, given_name: "Pat" }) }),
      );
    });
  return {
    fetchImpl,
    async answer(token, email) {
      const reply = waiting.get(token);
      assert.ok(reply, `a userinfo request went out for ${token}`);
      waiting.delete(token);
      reply(email);
      await flush();
    },
  };
}

/** auth-session.js plus the real run tracker, on one window over one shared Sheet. */
function authTabWithTracker(userinfo) {
  const tab = loadAuthTab(makeOrigin(), { sheetId: "shared-sheet", fetchImpl: userinfo.fetchImpl });
  const w = tab.window;
  w.JobBored = { getSheetId: () => "shared-sheet" };
  w.CustomEvent = class CustomEvent {
    constructor(type, init = {}) {
      this.type = type;
      this.detail = init.detail;
    }
  };
  w.document.dispatchEvent = () => true;
  vm.runInContext(readRepoFile("discovery-run-tracker.js"), w, { filename: "discovery-run-tracker.js" });
  const rt = w.JobBoredDiscovery.runTracker;
  const runOfA = { status: "failed", runId: "run_a", ownerSheetId: "shared-sheet", ownerAccount: rt.runAccountKey(A) };
  return { tab, rt, runOfA };
}

describe("#1 · identity belongs to the sign-in that asked for it", () => {
  it("A's late userinfo answer after B signs in is dropped: B is never named A, and A's run stays closed", async () => {
    const userinfo = userinfoByHand();
    const { tab, rt, runOfA } = authTabWithTracker(userinfo);
    tab.auth.initAuth();
    await signInInteractively(tab, "tok-a"); // A's userinfo request is slow
    tab.auth.signOut();
    await flush();
    await signInInteractively(tab, "tok-b");
    assert.equal(tab.auth.getAccessToken(), "tok-b");
    assert.equal(tab.auth.getUserEmail(), null, "B's identity is unknown until Google answers for B");
    assert.equal(rt.canPresentRun(runOfA), false, "the gate stays closed while identity is unverified");

    await userinfo.answer("tok-a", A); // A's answer arrives first, late
    assert.equal(tab.auth.getUserEmail(), null, "A's answer does not name B's session");
    assert.equal(rt.canPresentRun(runOfA), false, "A's run stays closed on B's token");

    await userinfo.answer("tok-b", B);
    assert.equal(tab.auth.getUserEmail(), B);
    assert.equal(rt.canPresentRun(runOfA), false);
  });

  it("A's answer arriving after B's cannot overwrite B", async () => {
    const userinfo = userinfoByHand();
    const { tab, rt, runOfA } = authTabWithTracker(userinfo);
    tab.auth.initAuth();
    await signInInteractively(tab, "tok-a");
    tab.auth.signOut();
    await flush();
    await signInInteractively(tab, "tok-b");
    await userinfo.answer("tok-b", B);
    await userinfo.answer("tok-a", A);
    assert.equal(tab.auth.getUserEmail(), B);
    assert.equal(rt.canPresentRun(runOfA), false);
  });

  it("a second sign-in over a verified one forgets the old account until the new one is verified", async () => {
    const userinfo = userinfoByHand();
    const { tab, rt, runOfA } = authTabWithTracker(userinfo);
    tab.auth.initAuth();
    await signInInteractively(tab, "tok-a");
    await userinfo.answer("tok-a", A);
    assert.equal(rt.canPresentRun(runOfA), true, "A sees A's run");
    const before = tab.auth.getAuthSessionGeneration?.();

    await signInInteractively(tab, "tok-b"); // the account picker chose B
    assert.equal(tab.auth.getUserEmail(), null);
    assert.equal(rt.canPresentRun(runOfA), false, "closed until B is verified");
    assert.notEqual(tab.auth.getAuthSessionGeneration?.(), before, "a new sign-in is a new session");
    await userinfo.answer("tok-b", B);
    assert.equal(rt.canPresentRun(runOfA), false);
  });

  it("a silent refresh keeps the sign-in (and the owner's run) as it was", async () => {
    const userinfo = userinfoByHand();
    const { tab, rt, runOfA } = authTabWithTracker(userinfo);
    tab.auth.initAuth();
    await signInInteractively(tab, "tok-a");
    await userinfo.answer("tok-a", A);
    const before = tab.auth.getAuthSessionGeneration?.();
    const refreshed = tab.auth.refreshAccessTokenSilently();
    tab.gis.reply({ access_token: "tok-a2" });
    assert.equal(await refreshed, true);
    await flush();
    assert.equal(tab.auth.getUserEmail(), A, "still A while A's refreshed userinfo is out");
    assert.equal(rt.canPresentRun(runOfA), true);
    assert.equal(tab.auth.getAuthSessionGeneration?.(), before);
  });
});

/* ------------------------------------------------------------------ */

function fakeEl(id) {
  const listeners = new Map();
  return {
    id,
    innerHTML: "",
    className: "",
    style: {},
    hidden: false,
    disabled: false,
    _attrs: {},
    setAttribute(n, v) {
      this._attrs[n] = String(v);
    },
    getAttribute(n) {
      return n in this._attrs ? this._attrs[n] : null;
    },
    removeAttribute(n) {
      delete this._attrs[n];
    },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    dispatch(type, event) {
      for (const fn of listeners.get(type) || []) fn(event);
    },
    querySelector: () => null,
    querySelectorAll: () => [],
    closest: () => null,
    classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
  };
}

const A_HISTORY_MARK = "A-only-history-fixture";

/**
 * The Runs modal in a discovery tab whose viewer the test moves. DiscoveryRuns
 * reads are answered by hand, per Sheet.
 */
async function openRunsOn(tab) {
  const els = new Map();
  for (const id of ["runsModal", "runsBtn", "runsModalClose", "runsRefreshBtn", "runsStatus"]) {
    els.set(id, fakeEl(id));
  }
  const tbody = fakeEl("runsTableBody");
  const table = fakeEl("runsTable");
  const tableWrap = fakeEl("tableWrap");
  tableWrap.innerHTML = '<table id="runsTable"><tbody id="runsTableBody"></tbody></table>';
  tableWrap.querySelector = (sel) => (sel === "#runsTable" ? table : sel === "#runsTableBody" ? tbody : null);
  els.get("runsModal").querySelector = (sel) => (sel === ".runs-table-wrap" ? tableWrap : null);
  els.set("runsTableBody", tbody);
  els.set("runsTable", table);

  const { ctx, document } = tab;
  ctx.Element = class Element {};
  ctx.navigator = { userAgent: "test" };
  document.readyState = "complete";
  const realGet = document.getElementById;
  document.getElementById = (id) => els.get(id) || realGet(id);
  const reads = [];
  ctx.fetch = (url) => {
    const u = String(url);
    if (!u.includes("sheets.googleapis.com")) {
      return Promise.resolve({ ok: false, status: 404, json: async () => ({}), text: async () => "" });
    }
    return new Promise((resolve) => {
      reads.push({
        url: u,
        answer(values) {
          resolve({
            ok: true,
            status: 200,
            json: async () => ({ values }),
            text: async () => JSON.stringify({ values }),
          });
        },
      });
    });
  };
  vm.runInContext(readRepoFile("runs-tab.js"), ctx, { filename: "runs-tab.js" });
  els.get("runsBtn").dispatch("click", {});
  await flushTab();
  return {
    tbody,
    reads,
    viewerChanged(next) {
      Object.assign(tab.viewer, next);
      tab.runTracker.noteRunViewerChanged();
    },
  };
}

const A_ROW = ["2026-10-02T12:04:00.000Z", "manual", "failed", 12, 3, 0, "worker", "vk-a", A_HISTORY_MARK];

describe("#4 · the Runs log belongs to the viewer who loaded it", () => {
  it("a switch to B while A's history loads unmounts A's live row, and A's late history never paints on B", async () => {
    const tab = loadDiscoveryTab({ viewer: { sheetId: "sheet-A", email: A } });
    tab.tracker.beginTracking({ runId: "run_live_a", statusPath: "/runs/run_live_a", webhookUrl: tab.webhookUrl });
    tab.tracker.markRunning();
    const runs = await openRunsOn(tab);
    assert.match(runs.tbody.innerHTML, /run_live_a/, "A sees A's live run");
    assert.equal(runs.reads.length, 1, "A's history is loading");
    const aRead = runs.reads[0];
    assert.match(aRead.url, /sheet-A/);

    runs.viewerChanged({ sheetId: "sheet-B", email: B });
    await flushTab();
    assert.doesNotMatch(runs.tbody.innerHTML, /run_live_a/, "A's live row is gone at once");

    aRead.answer([A_ROW]); // A's history answers late, on B
    await flushTab();
    assert.doesNotMatch(runs.tbody.innerHTML, new RegExp(A_HISTORY_MARK), "A's history is not painted on B");
    assert.doesNotMatch(runs.tbody.innerHTML, /run_live_a/);

    const bRead = runs.reads.find((r) => /sheet-B/.test(r.url));
    assert.ok(bRead, "B's own history is loaded");
    bRead.answer([]);
    await flushTab();
    assert.doesNotMatch(runs.tbody.innerHTML, new RegExp(A_HISTORY_MARK));
  });

  it("rows loaded for A are cleared on a switch to B (no stale table under B's load)", async () => {
    const tab = loadDiscoveryTab({ viewer: { sheetId: "sheet-A", email: A } });
    const runs = await openRunsOn(tab);
    runs.reads[0].answer([A_ROW]);
    await flushTab();
    assert.match(runs.tbody.innerHTML, new RegExp(A_HISTORY_MARK), "A sees A's history");

    runs.viewerChanged({ sheetId: "sheet-B", email: B });
    await flushTab();
    assert.doesNotMatch(runs.tbody.innerHTML, new RegExp(A_HISTORY_MARK), "cleared before B's load answers");
  });

  it("the owner's own reload is unchanged: A's history shows for A", async () => {
    const tab = loadDiscoveryTab({ viewer: { sheetId: "sheet-A", email: A } });
    const runs = await openRunsOn(tab);
    runs.reads[0].answer([A_ROW]);
    await flushTab();
    assert.match(runs.tbody.innerHTML, new RegExp(A_HISTORY_MARK));
  });
});
