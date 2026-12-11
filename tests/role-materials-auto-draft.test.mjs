/** Legacy research events and snapshots cannot queue a materials request. */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const source = readFileSync(join(repoRoot, "role-materials.js"), "utf8");

class TestCustomEvent {
  constructor(type, options = {}) {
    this.type = type;
    this.detail = options ? options.detail : undefined;
    this.bubbles = !!(options && options.bubbles);
  }
}

function makeEventTarget(events) {
  const listeners = new Map();
  return {
    addEventListener(type, fn) {
      const arr = listeners.get(type) || [];
      arr.push(fn);
      listeners.set(type, arr);
    },
    removeEventListener(type, fn) {
      const arr = listeners.get(type) || [];
      listeners.set(type, arr.filter((h) => h !== fn));
    },
    dispatchEvent(event) {
      events.push(event);
      const arr = listeners.get(event.type) || [];
      for (const fn of arr.slice()) fn(event);
      return true;
    },
    _listeners: listeners,
  };
}

function jsonResponse(body, { ok = true, status = 200 } = {}) {
  return {
    ok,
    status,
    json: async () => body,
    text: async () => JSON.stringify(body),
  };
}

/* Minimal DOM node so the open-dossier render path (renderManifest ->
   appendSection -> firstElementChild) can be exercised in the VM without
   a full jsdom. innerHTML is stored verbatim and surfaced as a single
   synthetic firstElementChild, which is all appendSection consumes. */
function makeNode(tagName) {
  let html = "";
  const childNodes = [];
  const node = {
    tagName,
    childNodes,
    parentNode: null,
    classList: {
      _set: new Set(),
      add(c) { this._set.add(c); },
      remove(c) { this._set.delete(c); },
      contains(c) { return this._set.has(c); },
      toggle() {},
    },
    setAttribute() {},
    getAttribute() { return null; },
    addEventListener() {},
    removeEventListener() {},
    appendChild(child) { child.parentNode = node; childNodes.push(child); return child; },
    removeChild(child) {
      const i = childNodes.indexOf(child);
      if (i >= 0) childNodes.splice(i, 1);
      child.parentNode = null;
      return child;
    },
    querySelector() { return null; },
    querySelectorAll() { return []; },
    get innerHTML() { return html; },
    set innerHTML(v) { html = String(v == null ? "" : v); },
    get firstElementChild() {
      if (!html) return null;
      const child = makeNode("section");
      child.innerHTML = html;
      child.parentNode = node;
      return child;
    },
    scrollIntoView() {},
    focus() {},
  };
  return node;
}

function loadAutoDraftHarness({
  job,
  manifestResponse,
  manifestAfterRequest,
  applications,
  pipelineJobs,
  localStorageState,
  jobDescriptionExists = true,
  scrapeResponse,
  openRoleKey,
} = {}) {
  const events = [];
  const fetchCalls = [];
  const documentBus = makeEventTarget(events);
  const windowBus = makeEventTarget(events);
  /* UX01 C12 (TA-03): auto-draft is opt-in now. This suite covers the
     opted-in bridge, so the harness opts in unless a test says otherwise. */
  const storage = new Map(Object.entries({ "jobBored:autoDraft:v1": "on", ...(localStorageState || {}) }));
  const body = {
    classList: {
      contains(name) { return name === "jb-v2"; },
    },
  };
  const resolvedJob = job || {
    company: "321 The Agency",
    role: "Director of Digital Marketing",
    links: [{ href: "https://dynamitejobs.com/company/321theagency/remote-job/director-of-digital-marketing" }],
  };
  /* When a role is open we expose a real-ish dossier brief so the
     materials render path can run; otherwise querySelector returns null
     exactly as before, keeping every prior test untouched. */
  const briefEl = openRoleKey != null ? makeNode("article") : null;
  const regionEl = openRoleKey != null ? makeNode("section") : null;
  if (regionEl) {
    regionEl.querySelector = (sel) =>
      sel === '[data-mount="brief"]' ? briefEl : null;
  }
  const documentEl = {
    ...documentBus,
    body,
    readyState: "complete",
    createElement() {
      return makeNode("div");
    },
    querySelector(sel) {
      if (regionEl && sel === '[data-region="role"]') return regionEl;
      return null;
    },
    querySelectorAll() { return []; },
  };
  const windowEl = {
    ...windowBus,
    document: documentEl,
    CustomEvent: TestCustomEvent,
    location: { hostname: "localhost", hash: "" },
    localStorage: {
      getItem(key) {
        return storage.has(key) ? storage.get(key) : null;
      },
      setItem(key, value) {
        storage.set(key, String(value));
      },
      removeItem(key) {
        storage.delete(key);
      },
    },
    queueMicrotask: (fn) => fn(),
    getJobPostingScrapeUrl: () => "http://127.0.0.1:3847",
    JobBoredDawn: {
      data: {
        getRoleViewModel: () => ({ job: resolvedJob }),
      },
    },
    JobBored: {
      getSheetId: () => "test-sheet",
      getPipelineJobs: () => pipelineJobs || [],
    },
    getPipelineJobByIndex: (idx) => (pipelineJobs || [])[Number(idx)] || null,
    JobBoredFlowing:
      openRoleKey != null
        ? { openRole: { get: () => openRoleKey } }
        : {},
  };

  const manifest =
    manifestResponse === undefined
      ? jsonResponse({ error: "not found" }, { ok: false, status: 404 })
      : manifestResponse;
  /* Mirrors the server writing pending.json: before the auto-request the
     manifest reports no pending; once the request POST lands, later
     manifest reads can return the in-progress manifest. */
  let requestSucceeded = false;

  const ctx = vm.createContext({
    window: windowEl,
    document: documentEl,
    CustomEvent: TestCustomEvent,
    console: { log() {}, info() {}, warn() {}, error() {} },
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    encodeURIComponent,
    fetch: async (url, options = {}) => {
      fetchCalls.push({ url, options });
      if (/\/manifest$/.test(url)) {
        if (requestSucceeded && manifestAfterRequest !== undefined) {
          return manifestAfterRequest;
        }
        return manifest;
      }
      if (/\/job-description$/.test(url) && !options.method) {
        return jsonResponse({ exists: jobDescriptionExists });
      }
      if (/\/scrape-job-description$/.test(url) && options.method === "POST") {
        return jsonResponse(
          scrapeResponse || {
            ok: true,
            text: "Long scraped job description for this posting. ".repeat(3),
            source: "serpapi-google-jobs",
          },
        );
      }
      if (/\/request$/.test(url) && options.method === "POST") {
        requestSucceeded = true;
        return jsonResponse({
          ok: true,
          slug: "321-the-agency-director-of-digital-marketing",
          requested_at: "2026-05-28T12:00:00Z",
        });
      }
      if (/\/api\/applications$/.test(url)) {
        return jsonResponse({ applications: applications || [] });
      }
      return jsonResponse({ ok: true });
    },
    Promise,
    Date,
    Number,
    Math,
    Array,
    Object,
    String,
    JSON,
  });
  vm.runInContext(source, ctx, { filename: "role-materials.js" });
  return {
    api: windowEl.JobBoredRoleMaterials,
    documentEl,
    briefEl,
    events,
    fetchCalls,
    storage,
  };
}

async function flushMicrotasks() {
  for (let i = 0; i < 80; i++) await Promise.resolve();
}

function dispatchMove(documentEl, detail = {}) {
  documentEl.dispatchEvent(
    new TestCustomEvent("jb:write:succeeded", {
      detail: {
        kind: "pipeline:move",
        jobKey: "4",
        fromStage: "new",
        toStage: "researching",
        status: "Researching",
        ...detail,
      },
    }),
  );
}

function dispatchPipelineRendered(documentEl) {
  documentEl.dispatchEvent(new TestCustomEvent("jb:pipeline:rendered"));
}

describe("research and the legacy materials listener", () => {
  it("ignores a successful Discovery move even with the previous opt-in enabled", async () => {
    const { documentEl, fetchCalls } = loadAutoDraftHarness();
    dispatchMove(documentEl);
    await flushMicrotasks();
    assert.equal(fetchCalls.some((call) => /\/request$/.test(call.url)), false);
  });

  it("ignores a persisted legacy stage snapshot during startup and later renders", async () => {
    const { documentEl, fetchCalls } = loadAutoDraftHarness({
      pipelineJobs: [{ title: "Analyst", company: "Northwind Studio", status: "Researching" }],
      localStorageState: {
        "jobBored:autoDraftStageSnapshot:v1:test-sheet": JSON.stringify({ 0: "new" }),
      },
    });
    dispatchPipelineRendered(documentEl);
    dispatchPipelineRendered(documentEl);
    await flushMicrotasks();
    assert.equal(fetchCalls.some((call) => /\/request$/.test(call.url)), false);
  });
});

describe("legacy manual materials context", () => {
  it("refreshes stale dossier context to the existing Acxiom materials slug", async () => {
    const { api, fetchCalls } = loadAutoDraftHarness({
      applications: [
        {
          slug: "acxiom-principal-solution-consultant",
          company: "Acxiom",
          title: "Principal Solution Consultant",
        },
      ],
    });
    const ctx = {
      base: "http://127.0.0.1:3847",
      slug: "acxiom-llc-principal-solution-consultant-remote",
      company: "Acxiom LLC",
      title: "Principal Solution Consultant (Remote)",
    };

    await api._refreshContextApplication(ctx);

    assert.equal(ctx.slug, "acxiom-principal-solution-consultant");
    assert.ok(
      fetchCalls.some((call) => /\/api\/applications$/.test(call.url)),
      "manual request context should refresh the applications list before JD fallback",
    );
  });

  it("matches Acxiomllc to the existing Acxiom materials slug", async () => {
    const { api, fetchCalls } = loadAutoDraftHarness({
      applications: [
        {
          slug: "acxiom-principal-solution-consultant",
          company: "Acxiom",
          title: "Principal Solution Consultant",
        },
      ],
    });
    const ctx = {
      base: "http://127.0.0.1:3847",
      slug: "acxiomllc-principal-solution-consultant-remote",
      company: "Acxiomllc",
      title: "Principal Solution Consultant (Remote)",
    };

    await api._refreshContextApplication(ctx);

    assert.equal(ctx.slug, "acxiom-principal-solution-consultant");
    assert.ok(
      fetchCalls.some((call) => /\/api\/applications$/.test(call.url)),
      "fused corporate suffixes should not prevent matching an existing folder",
    );
  });

  it("picks Acxiom folder when company suffix is fused into the company token", async () => {
    const { api } = loadAutoDraftHarness();
    const picked = api.pickApplication(
      { company: "Acxiomllc", role: "Principal Solution Consultant (Remote)" },
      [{ slug: "acxiom-principal-solution-consultant" }],
    );

    assert.equal(picked?.slug, "acxiom-principal-solution-consultant");
  });

  it("does not strip unsafe short suffixes from real company names", async () => {
    const { api } = loadAutoDraftHarness();
    assert.equal(
      api.pickApplication(
        { company: "Cisco", role: "Solutions Engineer" },
        [{ slug: "cisco-solutions-engineer" }],
      )?.slug,
      "cisco-solutions-engineer",
    );
    assert.equal(
      api.pickApplication(
        { company: "Visa", role: "Marketing Manager" },
        [{ slug: "visa-marketing-manager" }],
      )?.slug,
      "visa-marketing-manager",
    );
  });

  it("falls back to local materials server when scraper settings point elsewhere", async () => {
    const { api, fetchCalls } = loadAutoDraftHarness({
      applications: [
        {
          slug: "acxiom-principal-solution-consultant",
          company: "Acxiom",
          title: "Principal Solution Consultant",
        },
      ],
    });
    const ctx = {
      base: "https://scraper.example.test",
      slug: "acxiom-llc-principal-solution-consultant-remote",
      company: "Acxiom LLC",
      title: "Principal Solution Consultant (Remote)",
    };

    await api._refreshContextFromLocalMaterials(ctx);

    assert.equal(ctx.base, "http://127.0.0.1:3847");
    assert.equal(ctx.slug, "acxiom-principal-solution-consultant");
    assert.ok(
      fetchCalls.some(
        (call) => call.url === "http://127.0.0.1:3847/api/applications",
      ),
      "manual request context should check the local materials server before falling back to paste",
    );
  });

});
