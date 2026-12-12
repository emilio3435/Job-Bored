/**
 * autopilot-w1-train-B5 (WAVE7 item 3, adversary's fidelity note) · the REAL Sheet loader at sign-out.
 *
 * The sign-out wall harness (signout-wall-harness.mjs) stands in for sheets-read-load.js with a loader
 * that drops an answer whose token changed. The real loader had no such guard: sign-out did not end the
 * load on its way, and a sign-in for the same Sheet reused it. A Sheet read made with account A's token
 * that answered after account B signed in set A's rows and fired jb:data:loaded in B's session, which
 * also opened the inbox's helper reads. Here the real sheets-read-load.js runs; only the network and the
 * page around it are fakes.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import vm from "node:vm";

const SHEET_ID = "1234567890abcdefghijklmnopqrstuvwxyzABCDEF12";
const ROWS = [
  ["Date Found", "Title", "Company", "Location", "Link"],
  ["2026-12-01", "Growth Analyst", "Northwind Studio", "Remote", "https://example.invalid/jobs/growth"],
];

function source(name) {
  return readFileSync(new URL("../" + name, import.meta.url), "utf8");
}

function gate() {
  let open;
  const promise = new Promise((resolve) => { open = resolve; });
  return { promise, open };
}

function loader() {
  const state = { token: "tok-a", accessResolved: true, rows: null, data: [], hydrated: false };
  const events = [];
  const reads = [];
  const held = {};
  const json = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => body, text: async () => "" });
  const host = {
    getOAuthClientId: () => "client-id",
    getAccessToken: () => state.token,
    getActiveSheetId: () => SHEET_ID,
    getInitialSheetAccessResolved: () => state.accessResolved,
    setInitialSheetAccessResolved(value) { state.accessResolved = !!value; },
    refreshAccessTokenSilently: async () => false,
    clearSessionAuthState() { state.token = null; },
    showToast() {},
    showSheetAccessGate() {},
    recordSheetAccessError() {},
    getLastSheetAccessError: () => "",
    setPipelineRawRows(value) { state.rows = value; },
    setPipelineData(value) { state.data = value; },
    setDashboardDataHydrated(value) { state.hydrated = !!value; },
    setDataLoadFailed() {},
    applyEnrichmentCache() {},
    renderPipeline() {},
    renderBrief() {},
    updateLastRefresh() {},
    maybeAutoOpenExpiredReviewModal() {},
    revealDashboardShell() {},
    revealSetupScreenAfterAuth() {},
    runPostAccessBootstrapOnce() {},
  };
  const record = (event) => { events.push({ type: event.type, detail: event.detail }); return true; };
  const window = {
    setInterval: () => 0, clearInterval() {},
    JobBoredApp: { core: { host } },
    location: { href: "http://127.0.0.1:8080/" },
    dispatchEvent: record,
  };
  const document = {
    getElementById: (id) => (id === "errorState" ? { style: {} } : null),
    createElement: () => ({ remove() {}, set src(_) {} }),
    head: { appendChild(el) { if (typeof el.onerror === "function") el.onerror(); } },
    dispatchEvent: () => true,
  };
  const context = vm.createContext({
    console: { log() {}, warn() {}, error() {}, info() {} },
    window, document, CustomEvent,
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    // The sync bar's ticker would keep the test process open; it is not under test.
    setTimeout, clearTimeout, setInterval: () => 0, clearInterval() {},
    async fetch(url, options = {}) {
      const token = String(options.headers?.Authorization || "").replace(/^Bearer /, "");
      reads.push(token);
      if (held[token]) await held[token];
      if (token !== "tok-a") return json(403, { error: { message: "The caller does not have permission" } });
      return json(200, { values: ROWS });
    },
  });
  vm.runInContext(source("sheets-read-load.js"), context, { filename: "sheets-read-load.js" });
  return { state, events, reads, held, read: window.JobBoredApp.sheetsRead };
}

/** What auth-session.js's endSessionLocally does to the loader at sign-out. */
function signOut(h) {
  h.state.token = null;
  h.state.rows = null;
  h.state.data = [];
  h.state.hydrated = false;
  h.state.accessResolved = false;
  h.read.endSession?.();
}

const roleText = (value) => /Growth Analyst|Northwind/.test(JSON.stringify(value));

describe("autopilot-w1-train-B5 · the real Sheet loader drops a read of the ended session", () => {
  it("adversary: A's read on its way at sign-out answers after B signs in; B sees none of A's rows", async () => {
    const h = loader();
    const slow = gate();
    h.held["tok-a"] = slow.promise;
    const loadA = h.read.loadAllData();
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(h.reads, ["tok-a"], "A's read is on its way");

    signOut(h);
    h.state.token = "tok-b"; // B signs in; auth-session starts a load for the same Sheet
    const loadB = h.read.loadAllData();
    // Before the fix B's sign-in joined A's load still on its way, so it waited on A's answer.
    const waited = await Promise.race([loadB, new Promise((resolve) => setTimeout(() => resolve("waiting on A's read"), 200))]);
    assert.equal(waited, false, "B's own read answers: B cannot read A's Sheet");
    assert.ok(h.reads.includes("tok-b"), "B's sign-in made its own read, not A's on its way");

    slow.open();
    await loadA;
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(roleText(h.state.data) || roleText(h.state.rows), false, "A's rows are not on B's board");
    assert.deepEqual(h.events.filter((e) => e.type === "jb:data:loaded"), [], "no jb:data:loaded for A's late answer");
  });

  it("the other order: A's read answers before anyone signs in again; nothing is shown signed out", async () => {
    const h = loader();
    const slow = gate();
    h.held["tok-a"] = slow.promise;
    const loadA = h.read.loadAllData();
    await new Promise((resolve) => setImmediate(resolve));
    signOut(h);
    slow.open();
    assert.equal(await loadA, false, "the ended session's load reports no board");
    assert.equal(roleText(h.state.data) || roleText(h.state.rows), false);
    assert.deepEqual(h.events.filter((e) => e.type === "jb:data:loaded"), []);
  });

  it("signed in, a read for the same account still loads as before", async () => {
    const h = loader();
    assert.equal(await h.read.loadAllData(), true);
    assert.equal(h.state.data.length, 1);
    assert.equal(h.events.filter((e) => e.type === "jb:data:loaded").length, 1);
  });

  it("auth-session ends the loader's read on its way however the session ends (sign-out, expiry, a 401; WAVE8 item 2)", () => {
    const auth = source("auth-session.js");
    const fn = (name) => auth.slice(auth.indexOf("function " + name + "("), auth.indexOf("\n}\n", auth.indexOf("function " + name + "(")));
    assert.match(fn("endSessionPrivateState"), /sheetsRead\?\.endSession\?\.\(\)/);
    assert.match(fn("dropSessionAuthState"), /endSessionPrivateState\(\)/, "which every session end runs");
  });
});
