/**
 * The home page for Sol round 2 on the morning page train (autopilot-w2-train, SOL-ROUND2.md),
 * under WAVE6.md section 3 ("Operation ids", "Sign-out").
 *
 *   B1  sign-out ends the session: the page asks the provider to reset and
 *       draws nothing from the inbox, whatever the provider still holds or
 *       says afterwards
 *   B3  two Snoozes in flight across a reorder, through the real write
 *       bridge (flowing-writes.js): each role ends showing what the Sheet holds
 *   B4  two Fresh moves in flight across a reorder, through the real bridge,
 *       transition adapter and planner: each card hears its own result
 *
 * The round-1 tests covered one action at a time, often against a fake of
 * the module that misbehaved. Here every module the reviewer named is the
 * real file: auth-session.js, sheets-writeback.js (job refs),
 * flowing-writes.js, pipeline-transitions.js, pipeline-transition-adapter.js
 * and the renderers. Only the network (fetch, applyCells), Google and the
 * clock are fakes.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { createBoardEnv } from "../holes-board-dom.mjs";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const read = (name) => readFileSync(join(repoRoot, name), "utf8");

const REGIONS = '<div id="toastContainer"></div><button id="signInBtn"></button><div id="authUser"></div>' +
  '<section data-region="morning" id="region-morning" aria-label="This morning"></section>' +
  '<section data-region="today" id="region-today" aria-label="Today"></section>' +
  '<section data-region="dawn" id="region-dawn" aria-label="Daily Brief"></section>';

const roleIdFor = (row) => (row && row.link ? `posting:${row.link}` : "");

export function emit(env, type, detail) {
  env.fire(env.document, type, { detail });
  env.flush();
}

export async function settle(env) {
  for (let i = 0; i < 12; i++) await Promise.resolve();
  env.flush();
}

function listableStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
    key: (i) => [...map.keys()][i] ?? null,
    get length() { return map.size; },
    dump: () => [...map.entries()],
  };
}

/* The Sheets API, faked at fetch: every request waits until the test
   answers it, so two writes can be in flight and land in either order. */
function fakeSheetsNetwork() {
  const calls = [];
  function fetch(url, opts = {}) {
    return new Promise((resolve) => {
      calls.push({ url: String(url), method: opts.method || "GET", body: opts.body ? JSON.parse(opts.body) : null, auth: (opts.headers || {}).Authorization || "", resolve });
    });
  }
  const rangeOf = (c) => decodeURIComponent(c.url.split("/values/")[1].split("?")[0]);
  return {
    fetch,
    calls,
    puts: () => calls.filter((c) => c.method === "PUT").map((c) => ({ range: rangeOf(c), value: c.body.values[0][0] })),
    ok(n) { calls[n].resolve({ ok: true, status: 200, json: async () => ({}) }); },
    fail(n, message = "The service is currently unavailable.") {
      calls[n].resolve({ ok: false, status: 503, json: async () => ({ error: { message } }) });
    },
    /* The n-th PUT to a range, by its place among PUTs. */
    putIndex(range) { return calls.findIndex((c) => c.method === "PUT" && rangeOf(c) === range); },
  };
}

/* The Pipeline's applyCells, faked the same way (the network under the
   transition adapter: sheets-writeback.js would batchUpdate here). */
function fakeApplyCells() {
  const calls = [];
  return {
    calls,
    applyCells(patches, opts) {
      return new Promise((resolve) => calls.push({ patches, jobRef: opts && opts.jobRef, resolve }));
    },
    answer(n, ok) { calls[n].resolve(ok); },
  };
}

/**
 * The home page with the real renderers, the real job refs
 * (sheets-writeback.js) and, on request, the real write path.
 *   rows     (w) => rows, each with _rawIndex (its Sheet row is _rawIndex + 2)
 *   inbox    createInboxProvider() result, or null
 *   auth     the real auth-session.js
 *   bridge   the real flowing-writes.js over a faked fetch
 *   adapter  the real pipeline-transitions.js + pipeline-transition-adapter.js
 *            over a faked applyCells, hosted as bridge-registry.js hosts it
 */
export function mountPage({ rows, inbox = null, auth = false, bridge = false, adapter = false } = {}) {
  const env = createBoardEnv({ html: REGIONS });
  const w = env.window;
  w.URLSearchParams = URLSearchParams;
  const storage = listableStorage();
  w.localStorage = storage;
  const box = { rows: rows(w), sheet: "sheet-1", token: "test-token-not-real" };
  const toasts = [];
  w.COMMAND_CENTER_CONFIG = {};
  w.JobBored = {
    getPipelineJobs: () => box.rows,
    getSheetId: () => box.sheet,
    getAccessToken: () => box.token,
    getPipelineSheetRow: (i) => {
      const r = box.rows[Number(i)];
      return r && r._rawIndex != null ? r._rawIndex + 2 : null;
    },
    /* app.js -> pipeline-controller.js: the bridge's local sync after its
       own Status write, by index, as the real one does. */
    applyPipelineStageWrite: (key, label) => {
      const r = box.rows[Number(key)];
      if (!r) return false;
      r.status = String(label);
      return true;
    },
  };
  w.JBRoleWorkflow = { roleIdFor, enabled: () => false };
  const announced = [];
  w.JobBoredA11y = { live: { announce: (text) => announced.push(text) } };
  w.JobBoredFlowing = { openRole: { set() {}, clear() {} }, views: { show() {} } };
  const host = {
    getPipelineData: () => box.rows,
    getSheetId: () => box.sheet,
    getActiveSheetId: () => box.sheet,
    getAccessToken: () => box.token,
    showToast: (m) => toasts.push(String(m)),
    setPipelineRawRows: () => {},
    setPipelineData: (v) => { box.rows = v; },
    setDashboardDataHydrated: () => {},
    renderPipeline: () => env.fire(env.document, "jb:pipeline:rendered", {}),
    maybeSyncSettingsModalModeAfterAuth: () => {},
    setInitialSheetAccessResolved: () => {},
    getOAuthClientId: () => "client",
    showSheetAccessGate: () => {},
    setPendingSetupStarterSheetCreate: () => {},
    getPendingSetupStarterSheetCreate: () => null,
    getSHEET_ID: () => box.sheet,
    escapeHtml: (s) => String(s),
  };
  w.JobBoredApp = { core: { host } };
  /* The real job refs: jobRefAt / indexOfJobRef, pinned to the Sheet. */
  vm.runInNewContext(read("sheets-writeback.js"), w, { filename: "sheets-writeback.js" });
  let net = null;
  if (bridge) {
    net = fakeSheetsNetwork();
    w.fetch = net.fetch;
    w.showToast = (m) => toasts.push(String(m));
    vm.runInNewContext(read("flowing-writes.js"), w, { filename: "flowing-writes.js" });
  }
  let cells = null;
  if (adapter) {
    cells = fakeApplyCells();
    vm.runInNewContext(read("pipeline-transitions.js"), w, { filename: "pipeline-transitions.js" });
    vm.runInNewContext(read("pipeline-transition-adapter.js"), w, { filename: "pipeline-transition-adapter.js" });
    w.JobBoredApp.pipelineController = {
      applyPipelineCellPatches(key, patches) {
        const row = box.rows[Number(key)];
        for (const p of patches) if (p.column === "M") row.status = p.value;
      },
    };
    w.JobBoredPipelineTransitionAdapter.host = {
      getRow(jobKey) {
        const job = box.rows[Number(jobKey)];
        const sheetRow = w.JobBoredApp.sheetsWrite.getSheetRow(Number(jobKey));
        if (!job || !sheetRow) return null;
        return { sheetRow, status: job.status || "", notes: "", appliedDate: job.appliedDate || "", followUpDate: job.followUpDate || "", lastContact: job.lastHeardFrom || "", dismissedAt: "" };
      },
      patchApi: { applyCells: cells.applyCells },
    };
  }
  if (auth) vm.runInNewContext(read("auth-session.js"), w, { filename: "auth-session.js" });
  if (inbox) w.JobBoredInbox = inbox.provider;
  for (const f of ["dawn-data.js", "dawn.js", "today-data.js", "today.js", "morning-data.js", "morning.js"]) {
    vm.runInNewContext(read(f), w, { filename: f });
  }
  env.flush();
  emit(env, "jb:data:loaded", { generation: 1 });
  emit(env, "jb:pipeline:rendered");
  const q = (sel) => env.document.querySelector(sel);
  const qa = (sel) => env.document.querySelectorAll(sel);
  const reorder = (next) => { box.rows = next; };
  const repaint = () => emit(env, "jb:pipeline:rendered");
  return { ...env, w, q, qa, box, storage, announced, toasts, net, cells, reorder, repaint };
}

