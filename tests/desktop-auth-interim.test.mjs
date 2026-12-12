import assert from "node:assert/strict";
import { describe, it } from "node:test";
import vm from "node:vm";
import { makeFakeDocument, readRepoFile } from "./oneflow-l0-harness.mjs";

/* ============================================================
   W3-S2 interim sign-in (spec 3.6.6, defect W3-6).

   The JobBored app window blocks Google's embedded sign-in script, and
   sign-in inside the window arrives with W3-S3. Until then the page must
   not sit on the gate's spinner waiting for a script that never loads: with
   the bridge present and Google's script absent, the sign-in gate shows the
   browser notice at once, and Continue sends the owner to the browser.

   The real auth-session.js and sheet-access-setup.js run together over a
   fake DOM holding the gate's elements from index.html.
   ============================================================ */

const NOTICE = "Google sign-in opens in your browser for now. JobBored is open there.";
const GATE_IDS = [
  "dashboard",
  "sheetAccessGateScreen",
  "sheetAccessGateTitle",
  "sheetAccessGateDetail",
  "sheetAccessGateStepTitle",
  "sheetAccessGateStepBody",
  "sheetAccessGateStatusBlock",
  "sheetAccessGateSignInBtn",
  "sheetAccessGateOpenSettingsBtn",
  "sheetAccessGateReloadBtn",
  "sheetAccessGateSpinner",
  "sheetAccessGateFoot",
  "sheetAccessGateSecondaryRow",
  "signInBtn",
  "authSection",
];

function storage() {
  const data = new Map();
  return {
    getItem: (k) => (data.has(k) ? data.get(k) : null),
    setItem: (k, v) => data.set(k, String(v)),
    removeItem: (k) => data.delete(k),
  };
}

/**
 * @param {{ bridge?: object | null, google?: object }} options
 */
function loadPage({ bridge = null, google } = {}) {
  const doc = makeFakeDocument();
  for (const id of GATE_IDS) doc.register(id);
  doc.documentElement = { classList: { contains: () => false, remove() {} } };
  doc.addEventListener = () => {};
  doc.visibilityState = "visible";
  const timers = [];
  const toasts = [];
  const ctx = {
    document: doc,
    console: { log() {}, info() {}, warn() {}, error() {} },
    localStorage: storage(),
    sessionStorage: storage(),
    setTimeout: (fn, ms) => {
      timers.push({ fn, ms });
      return timers.length;
    },
    clearTimeout() {},
    setInterval: () => 1,
    clearInterval() {},
    fetch: async () => ({ ok: false, status: 500, json: async () => ({}) }),
    URLSearchParams,
    JobBoredA11y: { live: { announce: (message) => toasts.push(String(message)) } },
  };
  if (google) ctx.google = google;
  if (bridge) ctx.jobboredDesktop = bridge;
  ctx.window = ctx;
  vm.createContext(ctx);
  vm.runInContext(readRepoFile("sheet-access-setup.js"), ctx, { filename: "sheet-access-setup.js" });
  vm.runInContext(readRepoFile("auth-session.js"), ctx, { filename: "auth-session.js" });
  const app = ctx.JobBoredApp;
  app.core = {
    getSHEET_ID: () => "sheet-abc",
    setSHEET_ID() {},
    host: {
      getOAuthClientId: () => "client-123.apps.googleusercontent.com",
      getSheetId: () => "sheet-abc",
      getSHEET_ID: () => "sheet-abc",
      getAccessToken: () => null,
      signIn: (...args) => app.auth.signIn(...args),
      showSheetAccessGate: (...args) => app.setup.showSheetAccessGate(...args),
      renderAppsScriptDeployUi() {},
      maybeSyncSettingsModalModeAfterAuth() {},
    },
  };
  const el = (id) => doc.getElementById(id);
  return { ctx, app, el, timers, toasts };
}

function makeBridge(capabilities = { googleSignIn: false, handoff: false }) {
  const calls = [];
  return {
    calls,
    bridge: {
      info: { version: "0.2.0", build: "b", platform: "mac", googleClientId: null, capabilities },
      openInBrowser: () => {
        calls.push("openInBrowser");
        return Promise.resolve();
      },
    },
  };
}

describe("W3-6: in the app window without Google's script, the gate says where to sign in", () => {
  it("shows the sign-in gate with the browser notice within one tick, and does not wait for Google", () => {
    const { bridge } = makeBridge();
    const page = loadPage({ bridge });
    page.app.auth.initAuth();
    // Synchronously: no timer has run.
    assert.equal(page.el("sheetAccessGateScreen").style.display, "flex");
    assert.equal(page.el("dashboard").style.display, "none");
    assert.equal(page.el("sheetAccessGateDetail").textContent, NOTICE);
    assert.equal(page.el("sheetAccessGateTitle").textContent, "Finish signing in in your browser");
    assert.equal(page.el("sheetAccessGateSignInBtn").hidden, false, "Continue is there to press");
    assert.equal(page.el("sheetAccessGateSpinner").hidden, true, "no spinner waiting on a blocked script");
    assert.equal(page.el("sheetAccessGateScreen").dataset.gateMode, "signin");
    assert.equal(page.timers.filter((t) => t.ms === 200).length, 0, "no polling for Google's script");
    assert.equal(page.el("sheetAccessGateFixSignInBtn"), null, "no 'Fix sign-in': nothing is broken");
  });

  it("Continue opens JobBored in the browser through the bridge and says so", async () => {
    const { bridge, calls } = makeBridge();
    const page = loadPage({ bridge });
    page.app.auth.initAuth();
    const outcome = await page.app.auth.signIn();
    assert.deepEqual(calls, ["openInBrowser"]);
    assert.equal(outcome.ok, false);
    assert.equal(outcome.reason, "browser");
    assert.ok(page.toasts.includes(NOTICE));
  });

  it("a bridge that can sign in (W3-S3) takes the normal path", () => {
    const { bridge, calls } = makeBridge({ googleSignIn: true, handoff: false });
    const page = loadPage({ bridge });
    page.app.auth.initAuth();
    assert.notEqual(page.el("sheetAccessGateDetail").textContent, NOTICE);
    assert.equal(page.timers.filter((t) => t.ms === 200).length, 1, "waits for the sign-in client as before");
    assert.deepEqual(calls, []);
  });

  it("a browser tab (no bridge) is unchanged: it waits for Google's script", () => {
    const page = loadPage();
    page.app.auth.initAuth();
    assert.notEqual(page.el("sheetAccessGateDetail").textContent, NOTICE);
    assert.equal(page.timers.filter((t) => t.ms === 200).length, 1);
  });
});
