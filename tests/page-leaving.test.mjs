/**
 * C6 · a page that is leaving sends nothing on the strength of a failure.
 *
 * A reload or navigation cancels the page's own fetches; a cancelled fetch
 * rejects like an offline one. Code that answers a failed request with
 * another request (a fallback read, a retry, a host action) would send it on
 * the page's way out, where no route or fence of the page sees it (CI run
 * 49019775793: the Sheet read's public fallback reached docs.google.com).
 *
 * page-leaving.js is the one shared answer. These checks reproduce
 * Chromium's order (measured): a window's pagehide listeners run in the
 * order they were added, and a cancelled fetch's rejection runs in the
 * microtask checkpoint between two of them, so a listener another script
 * added first runs before the helper's mark is set.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import vm from "node:vm";
import { loadReader, valuesOk } from "./holes-sheets-fake.mjs";

const repoRoot = join(import.meta.dirname, "..");
const read = (name) => readFileSync(join(repoRoot, name), "utf8");

async function drainMicrotasks() {
  for (let i = 0; i < 200; i += 1) await Promise.resolve();
}

/**
 * Dispatch pagehide the way Chromium does: each window listener in the
 * order added, a microtask checkpoint after each. `cancel` rejects the
 * page's open fetches right after the first listener.
 */
async function leavePage(win, cancel) {
  const listeners = [...(win.listeners.pagehide || [])];
  for (let i = 0; i < listeners.length; i += 1) {
    listeners[i]({ type: "pagehide", persisted: false });
    if (i === 0 && cancel) cancel();
    await drainMicrotasks();
  }
}

function showPage(win, persisted = true) {
  for (const fn of win.listeners.pageshow || []) fn({ type: "pageshow", persisted });
}

/** Another script's pagehide listener, added before page-leaving.js's. */
function addEarlierListener(win) {
  (win.listeners.pagehide || (win.listeners.pagehide = [])).unshift(() => {});
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

/** Page scripts that act on a failed request and ask the helper first. */
const HELPER_USERS = [
  "settings-profile-tab.js",
  "sheets-read-load.js",
  "discovery-wizard-relay.js",
  "posting-enrichment.js",
  "role-workflow.js",
  "role-materials.js",
  "sheets-writeback.js",
  "discovery-wizard-ui.js",
  "auth-session.js",
  "discovery-run-orchestration.js",
  "discovery-drawer.js",
  "discovery-wizard-probes.js",
  "ingest-url-flow.js",
  "hunts-store.js",
];

function loadHelper() {
  const listeners = {};
  const win = {
    listeners,
    addEventListener(type, fn) { (listeners[type] || (listeners[type] = [])).push(fn); },
    setTimeout,
    clearTimeout,
  };
  win.window = win;
  vm.runInContext(read("page-leaving.js"), vm.createContext(win), { filename: "page-leaving.js" });
  return win;
}

describe("page-leaving.js", () => {
  it("answers staying on a page that stays, within one task", async () => {
    const win = loadHelper();
    assert.equal(win.JobBoredPageLeaving.isLeaving(), false);
    assert.equal(await win.JobBoredPageLeaving.stillHere(), true);
  });

  for (const earlier of [false, true]) {
    it(`answers leaving to a failure handler that runs during pagehide${earlier ? ", after another script's earlier listener" : ""}`, async () => {
      const win = loadHelper();
      if (earlier) addEarlierListener(win);
      let answer = null;
      let marked = null;
      await leavePage(win, () => {
        // What a cancelled fetch's catch block sees, and asks.
        marked = win.JobBoredPageLeaving.isLeaving();
        win.JobBoredPageLeaving.stillHere().then((v) => { answer = v; });
      });
      await settle();
      // With an earlier listener the mark is not set yet when the failure
      // runs; the one-task wait is what makes the answer right.
      assert.equal(marked, !earlier);
      assert.equal(answer, false);
    });
  }

  it("clears when the page comes back from the back/forward cache", async () => {
    const win = loadHelper();
    await leavePage(win);
    assert.equal(await win.JobBoredPageLeaving.stillHere(), false);
    showPage(win, true);
    assert.equal(win.JobBoredPageLeaving.isLeaving(), false);
    assert.equal(await win.JobBoredPageLeaving.stillHere(), true);
  });

  it("is loaded by index.html before every page script that asks it", () => {
    const html = read("index.html").replace(/<!--[\s\S]*?-->/g, "");
    const scripts = [...html.matchAll(/<script\b[^>]*\bsrc="([^"]+)"/g)].map((m) => m[1].split("?")[0]);
    const local = scripts.filter((src) => !/^(?:https?:)?\/\//.test(src));
    assert.equal(local[0], "page-leaving.js", "page-leaving.js is the first page script");
    for (const file of HELPER_USERS) {
      assert.ok(read(file).includes("JobBoredPageLeaving"), `${file} asks page-leaving.js`);
      assert.ok(local.indexOf(file) > 0, `${file} loads after page-leaving.js`);
    }
  });
});

/* ---------------- the Sheet read (sheets-read-load.js) ---------------- */

/** The reader with the helper, and a Sheets API read the test holds open. */
function readerWithHeldRead() {
  const outside = [];
  let rejectRead = null;
  const r = loadReader({
    before: ["page-leaving.js"],
    fetch: (url) => {
      if (url.startsWith("https://sheets.googleapis.com/")) {
        return new Promise((_, reject) => { rejectRead = reject; });
      }
      outside.push(`fetch ${url}`);
      return Promise.resolve({ ok: false, status: 404, text: async () => "" });
    },
  });
  // The JSONP fallback is a <script> on docs.google.com.
  const append = r.doc.head.appendChild;
  r.doc.head.appendChild = (el) => {
    if (el && el.src) outside.push(`script ${el.src}`);
    return append(el);
  };
  return { ...r, outside, cancelRead: () => rejectRead(new TypeError("Failed to fetch")) };
}

describe("sheets-read-load.js on a page that is leaving", () => {
  for (const earlier of [false, true]) {
    it(`sends no public fallback read to docs.google.com when a reload cancels the signed-in read${earlier ? " (earlier pagehide listener)" : ""}`, async () => {
      const r = readerWithHeldRead();
      if (earlier) addEarlierListener(r.win);
      const load = r.sr.loadAllData();
      await drainMicrotasks();
      await leavePage(r.win, r.cancelRead);
      await settle();
      assert.deepEqual(r.outside, [], "a leaving page asked Google for the Sheet without the session");
      assert.equal(await load, false);
    });
  }

  it("still falls back to the public read when the signed-in read really fails on a page that stays", async () => {
    const r = readerWithHeldRead();
    const load = r.sr.loadAllData();
    await drainMicrotasks();
    r.cancelRead();
    await load;
    assert.ok(r.outside.some((x) => x.startsWith("script https://docs.google.com/spreadsheets/d/sheet-123/gviz/tq")), r.outside.join("\n"));
    assert.ok(r.outside.some((x) => x.startsWith("fetch https://docs.google.com/spreadsheets/d/sheet-123/gviz/tq?tqx=out:csv")), r.outside.join("\n"));
  });

  it("reads the Sheet as before when the signed-in read answers", async () => {
    const outside = [];
    const r = loadReader({
      before: ["page-leaving.js"],
      fetch: async (url) => {
        if (url.startsWith("https://sheets.googleapis.com/")) {
          return valuesOk([["Date Found", "Title", "Company"], ["2026-12-01", "Engineer", "Acme"]]);
        }
        outside.push(url);
        return { ok: false, status: 404, json: async () => ({}) };
      },
    });
    assert.equal(await r.sr.loadAllData(), true);
    assert.equal(r.state.data.length, 1);
    assert.deepEqual(outside, []);
  });
});

/* ---------------- the relay (discovery-wizard-relay.js) ---------------- */

const RELAY = "https://jobbored-relay.example.workers.dev";

/** The relay module with the helper; the dashboard's token read is held open. */
function relayWithHeldTokenRead() {
  const store = new Map();
  const sent = [];
  let rejectTokenRead = null;
  const listeners = {};
  const win = {
    listeners,
    addEventListener(type, fn) { (listeners[type] || (listeners[type] = [])).push(fn); },
    setTimeout,
    clearTimeout,
    location: { hostname: "localhost", origin: "http://localhost:8080" },
    localStorage: {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: (k) => store.delete(k),
    },
    fetch: (url) => {
      if (String(url) === "/__proxy/discovery-relay-token") {
        return new Promise((_, reject) => { rejectTokenRead = reject; });
      }
      sent.push(String(url));
      return Promise.resolve({ ok: true, status: 200, json: async () => ({ ok: true }) });
    },
  };
  const ctx = { window: win, URL, console, setTimeout, clearTimeout, Promise, AbortController, DOMException };
  ctx.fetch = win.fetch;
  ctx.localStorage = win.localStorage;
  vm.createContext(ctx);
  for (const file of ["page-leaving.js", "discovery-wizard-relay.js"]) {
    vm.runInContext(read(file), ctx, { filename: file });
  }
  return { win, sent, cancelTokenRead: () => rejectTokenRead(new TypeError("Failed to fetch")) };
}

describe("discovery-wizard-relay.js on a page that is leaving", () => {
  for (const earlier of [false, true]) {
    it(`sends no relay request when a reload cancels the token read${earlier ? " (earlier pagehide listener)" : ""}`, async () => {
      const r = relayWithHeldTokenRead();
      if (earlier) addEarlierListener(r.win);
      const call = r.win.JobBoredRelayAuth.fetch(`${RELAY}/webhook`, { method: "POST", body: "{}" });
      const outcome = call.then(() => "sent", (err) => (err && err.pageLeaving ? "not sent" : String(err)));
      await drainMicrotasks();
      await leavePage(r.win, r.cancelTokenRead);
      await settle();
      assert.deepEqual(r.sent, [], "a leaving page POSTed to the relay without its token");
      assert.equal(await outcome, "not sent");
    });
  }

  it("still sends the request when the token read fails on a page that stays", async () => {
    const r = relayWithHeldTokenRead();
    const call = r.win.JobBoredRelayAuth.fetch(`${RELAY}/runs`, { method: "GET" });
    await drainMicrotasks();
    r.cancelTokenRead();
    const res = await call;
    assert.equal(res.ok, true);
    assert.deepEqual(r.sent, [`${RELAY}/runs`]);
  });
});

/* ---------------- posting enrichment (posting-enrichment.js) ---------------- */

/** posting-enrichment.js with the helper; the local scrape is held open. */
function enrichmentWithHeldScrape() {
  const jobs = [{ title: "Senior Media Strategist", company: "Acme Media", location: "Remote", link: "https://jobs.example/roles/123" }];
  const modelCalls = [];
  let rejectScrape = null;
  const listeners = {};
  const host = {
    getJobPostingScrapeUrl: () => "http://127.0.0.1:3999",
    isScraperUrlBlockedOnThisPage: () => false,
    getUserContent: () => null,
    refreshDrawerIfOpen() {},
    renderPipeline() {},
    showToast() {},
  };
  const win = {
    listeners,
    addEventListener(type, fn) { (listeners[type] || (listeners[type] = [])).push(fn); },
    dispatchEvent() {},
    setTimeout,
    clearTimeout,
    JobBoredApp: { core: { getPipelineData: () => jobs, host } },
    CommandCenterJobPostingInsights: {
      canEnrichWithLLM: () => true,
      fetchViaGeminiUrlContext: async (url) => { modelCalls.push(`gemini url context ${url}`); return null; },
      enrichFromScrape: async () => { modelCalls.push("model enrich"); return {}; },
    },
  };
  const storage = new Map();
  const ctx = {
    window: win,
    document: { dispatchEvent() {} },
    navigator: { onLine: true },
    localStorage: { getItem: (k) => storage.get(k) ?? null, setItem: (k, v) => storage.set(k, v) },
    CustomEvent: class CustomEvent { constructor(type, init = {}) { this.type = type; this.detail = init.detail; } },
    AbortController,
    URL,
    setTimeout,
    clearTimeout,
    console: { log() {}, warn() {}, error() {} },
    fetch: () => new Promise((_, reject) => { rejectScrape = reject; }),
  };
  vm.createContext(ctx);
  for (const file of ["page-leaving.js", "llm-output-budget.js", "posting-enrichment.js"]) {
    vm.runInContext(read(file), ctx, { filename: file });
  }
  return { win, jobs, modelCalls, api: win.JobBoredApp.postingEnrichment, cancelScrape: () => rejectScrape(new TypeError("Failed to fetch")) };
}

describe("posting-enrichment.js on a page that is leaving", () => {
  for (const earlier of [false, true]) {
    it(`calls no model when a reload cancels the local scrape${earlier ? " (earlier pagehide listener)" : ""}`, async () => {
      const r = enrichmentWithHeldScrape();
      if (earlier) addEarlierListener(r.win);
      const run = r.api.fetchJobPostingEnrichment(0);
      await drainMicrotasks();
      await leavePage(r.win, r.cancelScrape);
      await settle();
      await run;
      assert.deepEqual(r.modelCalls, [], "a leaving page went on to the model lanes");
      assert.equal(r.jobs[0]._enrichmentLoading, undefined);
    });
  }

  it("still falls through to the model lanes when the scrape fails on a page that stays", async () => {
    const r = enrichmentWithHeldScrape();
    const run = r.api.fetchJobPostingEnrichment(0);
    await drainMicrotasks();
    r.cancelScrape();
    await run;
    assert.deepEqual(r.modelCalls, ["gemini url context https://jobs.example/roles/123", "model enrich"]);
  });
});

/* ---------------- "Set it up for me" (discovery-wizard-ui.js) ---------------- */

/** The wizard with the helper; the worker probe of the auto-setup is held open. */
function tailscaleSetupWithHeldWorkerProbe() {
  const listeners = {};
  const win = {
    listeners,
    addEventListener(type, fn) { (listeners[type] || (listeners[type] = [])).push(fn); },
    setTimeout,
    clearTimeout,
  };
  const runtime = { drafts: {}, snapshot: {}, state: {} };
  const ctx = {
    getDiscoveryWizardDefaultDrafts: () => ({}),
    getDiscoveryWizardRuntime: () => runtime,
    window: win,
    document: {
      createElement: () => ({ appendChild() {}, setAttribute() {}, addEventListener() {}, style: {} }),
      createTextNode: () => ({}),
      body: { appendChild() {}, removeChild() {} },
      getElementById: () => null,
    },
    console: { warn() {}, error() {}, log() {} },
    setTimeout,
    clearTimeout,
    URL,
  };
  vm.createContext(ctx);
  for (const file of ["page-leaving.js", "local-server.js", "discovery-wizard-ui.js"]) {
    vm.runInContext(read(file), ctx, { filename: file });
  }
  win.JobBoredDiscoveryWizard.ui.host = new Proxy({
    getDiscoveryWizardRuntime: () => runtime,
    updateDiscoveryWizardRuntime: (patch) => Object.assign(runtime, patch || {}),
    isLocalDashboardOrigin: () => true,
  }, { get: (t, p) => (p in t ? t[p] : typeof p === "symbol" ? undefined : () => ({})) });
  const sent = [];
  let rejectProbe = null;
  const fetchImpl = (url, opts = {}) => {
    const u = String(url);
    if (u.includes("discovery-state")) return new Promise((_, reject) => { rejectProbe = reject; });
    sent.push(`${opts.method || "GET"} ${u}`);
    if (u.includes("tailscale-state")) return Promise.resolve({ ok: true, json: async () => ({ installed: true, loggedIn: true }) });
    if (u.includes("full-boot")) return Promise.resolve({ ok: true, json: async () => ({ ok: true }) });
    if (u.includes("tailscale-serve")) return Promise.resolve({ ok: true, json: async () => ({ ok: true, url: "https://mac.tailnet.ts.net" }) });
    return Promise.resolve({ ok: false, json: async () => ({}) });
  };
  const deps = {
    fetchImpl,
    confirmHostChange: () => true,
    verify: async () => ({ ok: true }),
    render: () => null,
    onStage: () => {},
  };
  return { win, sent, deps, ui: win.JobBoredDiscoveryWizard.ui, cancelProbe: () => rejectProbe(new TypeError("Failed to fetch")) };
}

describe("discovery-wizard-ui.js on a page that is leaving", () => {
  for (const earlier of [false, true]) {
    it(`does not boot the worker when a reload cancels the worker probe${earlier ? " (earlier pagehide listener)" : ""}`, async () => {
      const r = tailscaleSetupWithHeldWorkerProbe();
      if (earlier) addEarlierListener(r.win);
      const run = r.ui._internal.runDiscoveryTailscaleAutoSetup(r.deps);
      await settle();
      await leavePage(r.win, r.cancelProbe);
      await settle();
      await run;
      assert.deepEqual(r.sent.filter((s) => /full-boot|tailscale-serve/.test(s)), [], r.sent.join("\n"));
    });
  }

  it("still boots the worker when the probe fails on a page that stays", async () => {
    const r = tailscaleSetupWithHeldWorkerProbe();
    const run = r.ui._internal.runDiscoveryTailscaleAutoSetup(r.deps);
    await settle();
    r.cancelProbe();
    await run;
    assert.ok(r.sent.some((s) => s.startsWith("POST /__proxy/full-boot")), r.sent.join("\n"));
  });
});

/* ---------------- the account check (auth-session.js) ---------------- */

/* Google's userinfo did not answer: auth-session.js tells owner-records.js
   (failed), which deletes every record no session of this account kept:
   queued moves, skips, recents, write incidents. A reload cancels userinfo
   too, and the leaving page must not delete what the next load would keep. */
const OWNER_A = "a:104200000000000000001";
const SKIP_KEY = "jobBored:inbox:skip:v1:probe";

async function signInWithHeldUserinfo({ earlier = false } = {}) {
  const { signOutWall, gate } = await import("./signout-wall-harness.mjs");
  const held = gate();
  let cancel = () => {};
  const h = signOutWall({
    controls: false,
    before: ["page-leaving.js"],
    // Another script's pagehide listener, added before page-leaving.js's;
    // the reload cancels userinfo while it runs.
    prelude: earlier
      ? (ctx) => ctx.addEventListener("pagehide", () => cancel())
      : null,
  });
  // A record the account kept in an earlier session.
  h.localStorage.setItem(SKIP_KEY, JSON.stringify({ owner: OWNER_A, skips: ["x"] }));
  h.net.holdUserinfo = held.promise;
  const attempt = h.auth.signIn();
  h.gis.config.callback({ access_token: "tok-a", expires_in: 3600, scope: "https://www.googleapis.com/auth/spreadsheets https://www.googleapis.com/auth/userinfo.email" });
  await drainMicrotasks();
  // userinfo is out and held; failing it is what a cancelled request does.
  const fail = () => { h.net.userinfo = "down"; held.open(); };
  cancel = fail;
  return { h, attempt, fail };
}

async function leaveSignOutWall(h, cancel) {
  const listeners = [...(h.windowListeners.pagehide || [])];
  for (let i = 0; i < listeners.length; i += 1) {
    listeners[i]({ type: "pagehide", persisted: false });
    if (i === 0 && cancel) cancel();
    await drainMicrotasks();
  }
}

describe("auth-session.js on a page that is leaving", () => {
  for (const earlier of [false, true]) {
    it(`keeps the account's records when a reload cancels userinfo${earlier ? " (earlier pagehide listener)" : ""}`, async () => {
      const r = await signInWithHeldUserinfo({ earlier });
      assert.equal(r.h.net.userinfoReads, 1, "userinfo was asked");
      await leaveSignOutWall(r.h, earlier ? null : r.fail);
      await r.h.runTimers(0);
      await r.h.settle();
      assert.ok(r.h.localStorage.getItem(SKIP_KEY), "a leaving page deleted the account's records");
    });
  }

  it("still deletes an earlier session's records when userinfo really fails on a page that stays", async () => {
    const r = await signInWithHeldUserinfo();
    r.fail();
    await r.h.settle();
    await r.h.runTimers(0);
    await r.h.settle();
    assert.equal(r.h.localStorage.getItem(SKIP_KEY), null);
  });
});

/* ---------------- a discovery run (discovery-run-orchestration.js) ---------------- */

/* Each step of a run swallows a failed request and goes on: the bootstrap
   read (hydrate), the readiness probes (/__proxy/ngrok-tunnels), the worker
   state read, the webhook POST. A reload that cancels one step must end the
   run (CI-class leak: the auto-refresh run's readiness probe reached
   /__proxy/ngrok-tunnels from a leaving page). */
async function runWithHeldStep({ held }) {
  const { loadDiscoveryTab, RUN_FILES, jsonResponse } = await import("./holes-disco-harness.mjs");
  const listeners = {};
  const sent = [];
  const calls = [];
  let release = null;
  const heldPromise = new Promise((resolve, reject) => { release = { resolve, reject }; });
  const fetchImpl = (url, init = {}) => {
    const u = String(url);
    if (held === "state" && u === "/__proxy/discovery-state" && !sent.includes(`GET ${u}`)) {
      sent.push(`GET ${u}`);
      return heldPromise;
    }
    sent.push(`${(init && init.method) || "GET"} ${u}`);
    return Promise.resolve(jsonResponse(200, { ok: true, recommendation: "ready", worker: { up: false } }));
  };
  const tab = loadDiscoveryTab({
    fetch: fetchImpl,
    files: ["page-leaving.js", ...RUN_FILES],
    globals: {
      setTimeout,
      clearTimeout,
      addEventListener(type, fn) { (listeners[type] || (listeners[type] = [])).push(fn); },
      removeEventListener() {},
      confirm: () => { calls.push("confirm"); return false; },
    },
  });
  const win = tab.ctx;
  win.listeners = listeners;
  const hostFns = {
    isLocalDashboardOrigin: () => true,
    warnDiscoverySourceReadinessBeforeRun: async () => ({ required: [], optional: [] }),
    hydrateDiscoveryTransportSetupFromLocalBootstrap: () => {
      calls.push("hydrate");
      // hydrate swallows its own failure and resolves either way.
      return held === "hydrate" ? heldPromise.catch(() => ({})) : Promise.resolve({});
    },
    refreshDiscoveryReadinessSnapshot: async () => { calls.push("refreshReadiness"); return {}; },
    getDiscoveryReadinessSnapshot: () => ({}),
    getDiscoveryTransportSetupState: () => ({}),
    getDiscoveryWebhookUrl: () => "https://worker.example.com/webhook",
    getSHEET_ID: () => "sheet-1",
    buildDiscoveryWebhookPayload: async () => ({ discoveryProfile: { targetRoles: "Engineer" } }),
    verifyDiscoveryWebhookWithSharedModel: async (hook) => { calls.push(`verify ${hook}`); return { ok: false, kind: "network_error" }; },
    showToast: () => {},
    requestDiscoverySetup: () => { calls.push("requestDiscoverySetup"); },
  };
  tab.orchestration.host = new Proxy(hostFns, {
    get: (t, p) => (p in t ? t[p] : typeof p === "symbol" ? undefined : () => undefined),
  });
  return {
    win,
    sent,
    calls,
    run: () => tab.orchestration.triggerDiscoveryRun({ trigger: "scheduled-browser" }),
    cancel: () => release.reject(new TypeError("Failed to fetch")),
  };
}

describe("discovery-run-orchestration.js on a page that is leaving", () => {
  for (const held of ["hydrate", "state"]) {
    for (const earlier of [false, true]) {
      it(`ends the run when a reload cancels the ${held === "hydrate" ? "bootstrap read" : "worker state read"}${earlier ? " (earlier pagehide listener)" : ""}`, async () => {
        const r = await runWithHeldStep({ held });
        if (earlier) addEarlierListener(r.win);
        const run = r.run();
        await settle();
        const before = r.sent.length;
        await leavePage(r.win, r.cancel);
        await settle();
        const result = await run;
        assert.deepEqual(r.sent.slice(before), [], "a leaving page sent: " + r.sent.slice(before).join(", "));
        assert.deepEqual(r.calls.filter((c) => /refreshReadiness|verify|confirm|requestDiscoverySetup/.test(c)), []);
        assert.equal(result.reason, "page_leaving");
      });
    }
  }

  it("goes on to the readiness probes when the bootstrap read really fails on a page that stays", async () => {
    const r = await runWithHeldStep({ held: "hydrate" });
    const run = r.run();
    await settle();
    r.cancel();
    const result = await run;
    assert.ok(r.calls.includes("refreshReadiness"), r.calls.join(", "));
    assert.ok(r.sent.includes("GET /__proxy/discovery-state"), r.sent.join(", "));
    assert.notEqual(result.reason, "page_leaving");
  });

  it("still offers local setup when the worker state read really fails on a page that stays", async () => {
    const r = await runWithHeldStep({ held: "state" });
    const run = r.run();
    await settle();
    r.cancel();
    const result = await run;
    assert.ok(r.calls.includes("confirm"), r.calls.join(", "));
    assert.ok(r.calls.includes("refreshReadiness"), r.calls.join(", "));
    assert.notEqual(result.reason, "page_leaving");
  });
});

/* ---------------- manual entry (ingest-url-flow.js) ---------------- */

/* Add manually sends the row through the worker's /ingest-url; when that
   fails like the network is down, it appends the row to the Sheet itself.
   A reload cancels the POST too (which may have reached the worker), and a
   leaving page must not append to the owner's Sheet on its way out. */
function manualEntryWithHeldIngest() {
  const listeners = {};
  const appended = [];
  let rejectIngest = null;
  const elements = new Map();
  const el = (id, value = "") => {
    const handlers = {};
    const node = {
      id, value, textContent: "", style: {}, dataset: {}, disabled: false,
      addEventListener(type, fn) { (handlers[type] || (handlers[type] = [])).push(fn); },
      fire(type) { for (const fn of handlers[type] || []) fn({ type, preventDefault() {} }); },
      focus() {},
    };
    elements.set(id, node);
    return node;
  };
  el("ingestManualForm");
  el("ingestManualUrl", "https://jobs.example.com/role/7");
  el("ingestManualTitle", "Staff Platform Engineer");
  el("ingestManualCompany", "Acme Labs");
  el("ingestManualLocation", "Remote");
  el("ingestManualDescription", "");
  el("ingestManualError");
  el("ingestManualSubmit");
  const win = {
    listeners,
    addEventListener(type, fn) { (listeners[type] || (listeners[type] = [])).push(fn); },
    setTimeout,
    clearTimeout,
    JobBoredDiscovery: { status: {}, ingestUrlFlow: {} },
  };
  const ctx = {
    window: win,
    document: {
      getElementById: (id) => elements.get(id) || null,
      querySelector: () => null,
      querySelectorAll: () => [],
    },
    console: { log() {}, info() {}, warn() {}, error() {} },
    setTimeout,
    clearTimeout,
    AbortController,
    Date,
    URL,
    fetch: (url) => {
      if (String(url).endsWith("/ingest-url")) {
        return new Promise((_, reject) => { rejectIngest = reject; });
      }
      return Promise.resolve({ ok: false, status: 404, text: async () => "", json: async () => ({}) });
    },
  };
  vm.createContext(ctx);
  for (const file of ["page-leaving.js", "ingest-url-flow.js"]) {
    vm.runInContext(read(file), ctx, { filename: file });
  }
  const host = {
    resolveDiscoveryRunWebhookUrl: async () => "https://worker.example.com/webhook",
    getDiscoveryWebhookSecret: () => "s",
    getSHEET_ID: () => "sheet_123",
    getSheetId: () => "sheet_123",
    getAccessToken: () => "token",
    getPipelineData: () => [],
    isFetchNetworkError: (err) => err instanceof TypeError,
    sheetsValuesAppend: async (range, values) => { appended.push({ range, values }); return true; },
  };
  win.JobBoredDiscovery.ingestUrlFlow.host = new Proxy(host, {
    get: (t, p) => (p in t ? t[p] : typeof p === "symbol" ? undefined : () => undefined),
  });
  win.JobBoredDiscovery.ingestUrlFlow.initIngestUrlFlow();
  return {
    win,
    appended,
    submit: () => elements.get("ingestManualForm").fire("submit"),
    cancelIngest: () => rejectIngest(new TypeError("Failed to fetch")),
    ingestSent: () => rejectIngest !== null,
  };
}

describe("ingest-url-flow.js on a page that is leaving", () => {
  for (const earlier of [false, true]) {
    it(`does not append the row to the Sheet when a reload cancels the ingest POST${earlier ? " (earlier pagehide listener)" : ""}`, async () => {
      const r = manualEntryWithHeldIngest();
      if (earlier) addEarlierListener(r.win);
      r.submit();
      await settle();
      assert.ok(r.ingestSent(), "the row went to the worker first");
      await leavePage(r.win, r.cancelIngest);
      await settle();
      assert.deepEqual(r.appended, [], "a leaving page appended the row to the Sheet");
    });
  }

  it("still appends the row to the Sheet when the worker really cannot be reached on a page that stays", async () => {
    const r = manualEntryWithHeldIngest();
    r.submit();
    await settle();
    r.cancelIngest();
    await settle();
    assert.equal(r.appended.length, 1);
  });
});
