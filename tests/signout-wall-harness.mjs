/* ============================================================
   SIGN-OUT WALL — one signed-in page with the REAL modules loaded together.

   Not a *.test.mjs file, so scripts/run-tests.mjs never runs it as a suite.

   One vm context holds the page's real scripts in their index.html order:
   the stage registry and planner, role-workflow.js (the outbox and its
   poll, started the way app.js starts it), sheets-writeback.js, the
   transition adapter, the Today and Dawn rules, the open-role and recents
   store (flowing-store.js), inbox-data.js,
   inbox-controls.js and auth-session.js. Only the network and the clock
   are fakes:

     Google     a fake Identity Services client (tokens per account), a
                userinfo endpoint, and the Sheets API, answered by the real
                role-workflow-fixture.js running in a SEPARATE context with
                its own storage, so the page's storage holds no Sheet copy.
                Only account A's token may read or write the Sheet.
     helper     the local JobBored API on 127.0.0.1:3847 (/api/workflow/*),
                with switches to hold or refuse answers.
     clock      setTimeout/setInterval are recorded and fire only when the
                test runs them; role-workflow's 4-second poll is `tickPoll()`.

   The page's "document" is everything it would draw: toasts and live
   announcements, every event detail it dispatches, the inbox state and the
   run-controls markup inbox-controls.js writes.
   ============================================================ */
import { randomUUID, webcrypto } from "node:crypto";
import { readFileSync } from "node:fs";
import vm from "node:vm";

export const SHEET_ID = "sheet-owner-a";
export const CLIENT_ID = "client-123.apps.googleusercontent.com";
export const HELPER = "http://127.0.0.1:3847";
const SCOPES = [
  "https://www.googleapis.com/auth/spreadsheets",
  "https://www.googleapis.com/auth/userinfo.email",
  "https://www.googleapis.com/auth/userinfo.profile",
].join(" ");

/** Every piece of role text account A's Sheet and helper hold. */
export const ROLE_TEXT = [
  /Growth Analyst/i, /Northwind/i, /preview-growth-analyst/i,
  /Revenue Operations/i, /Cedar Relay/i, /preview-revenue-operations/i,
  /Market Operations/i, /Harbor Array/i, /preview-market-operations/i,
  /Customer Analytics/i, /Fieldroom/i, /preview-customer-analytics/i,
  /secret run line/i,
];

const PAGE_SCRIPTS = [
  "owner-records.js", "stage-registry.js", "pipeline-transitions.js", "role-workflow.js", "sheets-writeback.js",
  "pipeline-transition-adapter.js", "dawn-data.js", "today-data.js", "flowing-store.js", "inbox-data.js", "auth-session.js",
];

function source(name) {
  return readFileSync(new URL("../" + name, import.meta.url), "utf8");
}

/** Web Storage with key(), as the page's own storage needs. */
export function memoryStorage() {
  const items = new Map();
  return {
    get length() { return items.size; },
    key: (i) => Array.from(items.keys())[i] ?? null,
    getItem: (k) => (items.has(String(k)) ? items.get(String(k)) : null),
    setItem: (k, v) => { items.set(String(k), String(v)); },
    removeItem: (k) => { items.delete(String(k)); },
    clear: () => items.clear(),
    entries: () => Array.from(items.entries()),
  };
}

export async function flush(rounds = 8) {
  for (let i = 0; i < rounds; i += 1) await new Promise((resolve) => setImmediate(resolve));
}

/** A promise the test resolves by hand: a network answer still on its way. */
export function gate() {
  let open;
  const promise = new Promise((resolve) => { open = resolve; });
  return { promise, open };
}

/** The Sheets API: the real fixture Sheet in its own context and storage. */
function makeGoogleSheets() {
  const storage = memoryStorage();
  const ctx = {
    console, URL, URLSearchParams, JSON, localStorage: storage,
    COMMAND_CENTER_CONFIG: { roleWorkflowFixture: true },
    JBRoleWorkflow: { enabled: () => true, roleIdFor: ({ link }) => "posting:" + link },
  };
  ctx.window = ctx;
  vm.createContext(ctx);
  vm.runInContext(source("role-workflow-fixture.js"), ctx, { filename: "role-workflow-fixture.js" });
  const fixture = ctx.JBRoleWorkflowFixture;
  const key = "jobBored:fixtureSheet:" + fixture.sheetId;
  return {
    fixture,
    rows: () => fixture.rows("Pipeline"),
    /** The owner edits the Sheet in Google's own tab (sorts it, types in it). */
    async edit(change) {
      if (!storage.getItem(key)) {
        // The fixture keeps its starting Sheet in memory until the first write.
        await fixture.fetch(`https://sheets.googleapis.com/v4/spreadsheets/${fixture.sheetId}/values/Pipeline!X1`, {
          method: "PUT", body: JSON.stringify({ values: [["Approval Status"]] }),
        });
      }
      const state = JSON.parse(storage.getItem(key));
      change(state.tabs.Pipeline);
      storage.setItem(key, JSON.stringify(state));
    },
    /** A Sheets API request for SHEET_ID, answered as Google would. */
    fetch(url, options) {
      const parsed = new URL(url);
      parsed.pathname = parsed.pathname.replace(`/v4/spreadsheets/${encodeURIComponent(SHEET_ID)}`, `/v4/spreadsheets/${fixture.sheetId}`);
      return fixture.fetch(parsed.href, options);
    },
  };
}

function element(id) {
  return {
    id, style: {}, hidden: false, textContent: "", innerHTML: "",
    classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
    setAttribute() {}, removeAttribute() {}, getAttribute: () => null, addEventListener() {}, contains: () => false,
    querySelector: () => null, querySelectorAll: () => [],
    appendChild() {}, insertBefore() {}, remove() {}, replaceChildren() {}, firstChild: null,
  };
}

/** inbox-controls.js's slot: keeps the markup it writes. */
function controlsSlot() {
  const listeners = {};
  return {
    innerHTML: "",
    addEventListener: (type, fn) => { (listeners[type] ||= []).push(fn); },
    contains: () => false,
    querySelector: () => null,
    fire(type, target) { for (const fn of listeners[type] || []) fn({ target }); },
  };
}

/**
 * One page. `from` is an earlier page of the same browser: the new page is
 * new module instances over the same localStorage, Google and helper, as a
 * new tab or an app relaunch (fresh sessionStorage), or a reload of the
 * same tab (`reload: true`, which keeps sessionStorage and its token).
 */
export function signOutWall({ controls = true, from = null, reload = false, realLoader = false, before = [], prelude = null } = {}) {
  const google = from ? from.google : makeGoogleSheets();
  const localStorage = from ? from.localStorage : memoryStorage();
  const sessionStorage = from && reload ? from.sessionStorage : memoryStorage();
  const shown = [];   // toasts and announcements: what the owner reads
  const events = [];  // every event the page dispatches, with its detail
  const timers = [];
  const intervals = [];
  const slot = controls ? controlsSlot() : null;
  const windowListeners = {};
  // The real loader draws its error state and sync bar into these; they hold no role text here.
  const loaderIds = realLoader ? ["errorState", "jobCards", "errorStateHint", "errorOpenDirect", "errorViewSheet"] : [];
  const elements = new Map(["signInBtn", "authUser", ...loaderIds].map((id) => [id, element(id)]));

  const document = new EventTarget();
  document.hidden = false;
  document.visibilityState = "visible";
  document.readyState = "complete";
  document.activeElement = null;
  document.body = element("body");
  document.getElementById = (id) => elements.get(id) || null;
  // The real loader's public-Sheet fallback adds a script tag; it never loads here.
  document.createElement = (tag) => element(tag);
  document.head = { appendChild(el) { if (typeof el.onerror === "function") el.onerror(); } };
  const gates = [];   // the access gate modes the page showed (sign-in, loading, error)
  let accessResolved = false;
  document.querySelectorAll = (sel) => (slot && sel === '[data-morning-slot="inbox-controls"]' ? [slot] : []);
  const dispatch = document.dispatchEvent.bind(document);
  document.dispatchEvent = (event) => { events.push({ type: event.type, detail: event.detail }); return dispatch(event); };

  /* ---------------- the network ---------------- */
  /* Google's userinfo per token: a stable account id (sub) and the address. */
  const tokens = {
    "tok-a": { sub: "104200000000000000001", email: "owner-a@example.com" },
    "tok-a2": { sub: "104200000000000000001", email: "owner-a@example.com" },
    "tok-b": { sub: "104200000000000000002", email: "other-b@example.com" },
  };
  const net = from ? from.net : {
    helper: "up",
    roleReads: 0, inboxGets: 0, runReads: 0,
    /** Every helper read, as "METHOD /path?query", in the order it was sent. */
    helperReads: [],
    posted: [], decisions: [], candidates: [], sheetWrites: [], sheetReads: 0,
    hold: {},          // path -> gate promise: the helper's answer waits on it
    refuse: {},        // path -> HTTP status
    items: [],
    lastRun: null,
    runEvents: [],
    roles: [],
    /** Google's Sheets answers wait on this while set (only reads whose URL matches holdSheetsMatch, when set). */
    holdSheets: null,
    holdSheetsMatch: null,
    holdSheetWrites: null,
    /** Tokens Google no longer takes: the Sheets API answers 401 (the session ended at Google). */
    expired: new Set(),
    /** userinfo: "up", "down" (network error), "no-sub" (only the address), or a gate its answer waits on. */
    userinfo: "up",
    holdUserinfo: null,
    userinfoReads: 0,
  };
  const json = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => body });

  async function helper(url, options) {
    if (net.helper === "down") throw new TypeError("Failed to fetch");
    const path = url.pathname.slice("/api/workflow".length);
    const method = options.method || "GET";
    const body = options.body ? JSON.parse(options.body) : null;
    const key = method + " " + path;
    // Counted when the request is sent, not when it is answered.
    if (path === "/roles" && method === "GET") net.roleReads += 1;
    if (path === "/inbox" && method === "GET") net.inboxGets += 1;
    if (path.startsWith("/autopilot/runs") && method === "GET") net.runReads += 1;
    if (method === "GET") net.helperReads.push(method + " " + path + url.search);
    if (path === "/actions" && method === "POST") net.posted.push(body);
    if (net.hold[key]) await net.hold[key];
    if (net.refuse[key]) return json(net.refuse[key], { error: "Refused." });
    if (path === "/roles" && method === "GET") {
      return json(200, { roles: net.roles });
    }
    if (path === "/inbox" && method === "GET") {
      return json(200, {
        contract: "job-bored-inbox.v1", generatedAt: "2026-12-11T09:00:00.000Z", sheetId: url.searchParams.get("sheetId"),
        items: net.items, run: { active: null, last: net.lastRun },
      });
    }
    if (path === "/actions" && method === "POST") {
      return json(200, { role: { roleId: body.roleId, title: body.role?.title, company: body.role?.company, jobs: {} } });
    }
    if (path === "/inbox/decisions") { net.decisions.push(body); return json(200, { decision: body }); }
    if (path === "/autopilot/candidates") { net.candidates.push(body); return json(200, { stored: body.rows.length }); }
    if (path === "/autopilot/runs" && method === "GET") {
      return json(200, { runs: net.lastRun ? [{ id: net.lastRun.id }] : [] });
    }
    if (path.startsWith("/autopilot/runs/") && method === "GET") {
      return json(200, { run: net.lastRun, roles: [], events: net.runEvents });
    }
    if (path === "/autopilot/settings") return json(200, { settings: { nightly: false } });
    return json(404, {});
  }

  async function sheets(url, options) {
    const auth = (options.headers && (options.headers.Authorization || options.headers.authorization)) || "";
    const token = auth.replace(/^Bearer /, "");
    const writes = options.method && options.method !== "GET";
    if (writes) {
      net.sheetWrites.push({ url: url.href, token });
      if (net.holdSheetWrites) await net.holdSheetWrites;
    } else {
      net.sheetReads += 1;
      if (net.holdSheets && (!net.holdSheetsMatch || net.holdSheetsMatch.test(decodeURIComponent(url.href)))) await net.holdSheets;
    }
    if (net.expired.has(token)) return json(401, { error: { message: "Request had invalid authentication credentials." } });
    /* Account B has no access to account A's Sheet; no token is no access. */
    if (token !== "tok-a") return json(token ? 403 : 401, { error: { message: "The caller does not have permission" } });
    /* Google holds only account A's one Sheet. */
    if (!url.pathname.startsWith(`/v4/spreadsheets/${encodeURIComponent(SHEET_ID)}`)) return json(404, { error: { message: "Requested entity was not found." } });
    return google.fetch(url.href, options);
  }

  async function fetch(value, options = {}) {
    const url = new URL(value);
    if (url.origin === HELPER && url.pathname.startsWith("/api/workflow")) return helper(url, options);
    if (url.origin === "https://sheets.googleapis.com") return sheets(url, options);
    if (url.hostname === "www.googleapis.com" && /userinfo/.test(url.pathname)) {
      const token = String(options.headers?.Authorization || "").replace(/^Bearer /, "");
      net.userinfoReads += 1;
      const held = net.holdUserinfo;
      if (held) await held;
      if (net.userinfo === "down") throw new TypeError("Failed to fetch");
      const who = tokens[token] || { sub: "", email: "" };
      return json(200, net.userinfo === "no-sub"
        ? { email: who.email, given_name: "Pat" }
        : { sub: who.sub, email: who.email, given_name: "Pat" });
    }
    throw new Error("unexpected request " + url.href);
  }

  /* ---------------- Google Identity Services ---------------- */
  const gis = { config: null, requests: [], revoked: [] };
  const googleGlobal = {
    accounts: {
      oauth2: {
        initTokenClient(config) {
          gis.config = config;
          return { requestAccessToken(request) { gis.requests.push(request ? { ...request } : {}); } };
        },
        revoke(token, done) { gis.revoked.push(token); if (typeof done === "function") done(); },
      },
    },
  };

  /* ---------------- the page ---------------- */
  let jobs = [];
  /** The Sheet the page is configured for (Settings can point it at another). */
  let activeSheet = SHEET_ID;
  let rawRows = null;
  const ctx = {
    console: { log() {}, info() {}, warn() {}, error() {}, debug() {} },
    document, CustomEvent, Event, EventTarget, URL, URLSearchParams, JSON, Promise, Map, Set, WeakMap,
    localStorage, sessionStorage,
    location: { hostname: "127.0.0.1", origin: "http://127.0.0.1:8080", protocol: "http:", href: "http://127.0.0.1:8080/" },
    crypto: { randomUUID, subtle: webcrypto.subtle },
    TextEncoder, Uint8Array,
    google: googleGlobal,
    fetch,
    BroadcastChannel: undefined,
    setTimeout(fn, ms, ...args) { const t = { fn, ms, args, cleared: false }; timers.push(t); return t; },
    clearTimeout(t) { if (t) t.cleared = true; },
    setInterval(fn, ms) { const t = { fn, ms, cleared: false }; intervals.push(t); return t; },
    clearInterval(t) { if (t) t.cleared = true; },
    addEventListener(type, fn) { (windowListeners[type] ||= []).push(fn); },
    removeEventListener() {},
    open: () => null,
    COMMAND_CENTER_CONFIG: { roleWorkflowEnabled: true, roleWorkflowApiBaseUrl: HELPER },
    JobBoredA11y: {
      live: { announce(message) { shown.push(String(message)); } },
      toast(message) { shown.push(String(message)); return null; },
    },
  };
  ctx.window = ctx;
  ctx.globalThis = ctx;

  const host = {
    getOAuthClientId: () => CLIENT_ID,
    getSheetId: () => activeSheet,
    getSHEET_ID: () => activeSheet,
    getActiveSheetId: () => activeSheet,
    getAccessToken: () => ctx.JobBoredApp.auth.getAccessToken(),
    // app.js hands the writer these two from auth-session.js: a 401 refreshes, then ends the session.
    refreshAccessTokenSilently: () => ctx.JobBoredApp.auth.refreshAccessTokenSilently(),
    clearSessionAuthState: () => ctx.JobBoredApp.auth.clearSessionAuthState(),
    getPipelineData: () => jobs,
    getPipelineRawRows: () => rawRows,
    setPipelineRawRows(value) { rawRows = value; },
    setPipelineData(value) { jobs = value; },
    setDashboardDataHydrated() {},
    setInitialSheetAccessResolved(value) { accessResolved = !!value; },
    getInitialSheetAccessResolved: () => accessResolved,
    // What the real loader (sheets-read-load.js) asks of the page besides.
    setDataLoadFailed() {},
    applyEnrichmentCache() {},
    renderBrief() {},
    updateLastRefresh() {},
    maybeAutoOpenExpiredReviewModal() {},
    runPostAccessBootstrapOnce() {},
    getLastSheetAccessError: () => "",
    setPendingSetupStarterSheetCreate() {},
    getPendingSetupStarterSheetCreate: () => false,
    showSheetAccessGate(mode) { gates.push(mode); },
    maybeSyncSettingsModalModeAfterAuth() {},
    renderAppsScriptDeployUi() {},
    recordSheetAccessError() {},
    revealDashboardShell() {},
    revealSetupScreenAfterAuth() {},
    renderPipeline() {},
    escapeHtml: (value) => String(value),
    isLocalDashboardOrigin: () => true,
    showToast(message) { shown.push(String(message)); },
    /** What sheets-read-load.js does after a sign-in: read the Pipeline with the token, then announce it. */
    async loadAllData() {
      const token = ctx.JobBoredApp.auth.getAccessToken();
      const sheet = activeSheet;
      const response = await fetch(`https://sheets.googleapis.com/v4/spreadsheets/${sheet}/values/Pipeline!A1:Z`, {
        headers: { Authorization: "Bearer " + token },
      });
      if (!response.ok || ctx.JobBoredApp.auth.getAccessToken() !== token) return false;
      const values = (await response.json()).values || [];
      const cell = (v) => (v == null || String(v).trim() === "" ? null : String(v));
      rawRows = values;
      const loaded = values.slice(1).map((row, index) => ({
        _rawIndex: index, dateFoundRaw: row[0], title: row[1], company: row[2], location: cell(row[3]), link: row[4],
        source: cell(row[5]), fitScore: Number(row[7]) || null, status: cell(row[12]), appliedDate: cell(row[13]),
        _rawNotes: row[14] || "", followUpDate: cell(row[15]), lastHeardFrom: cell(row[17]), responseFlag: cell(row[18]),
        favorite: row[21] === "★", dismissedAt: cell(row[22]),
      }));
      await ctx.JobBoredApp.sheetsWrite.hydrateWorkflowRoleIds(loaded, sheet);
      if (ctx.JobBoredApp.auth.getAccessToken() !== token) return false;
      jobs = loaded;
      // The loader names the Sheet it read (sheets-read-load.js recordLoadSuccess).
      document.dispatchEvent(new CustomEvent("jb:data:loaded", { detail: { sheetId: sheet } }));
      return true;
    },
  };
  ctx.JobBoredApp = {
    core: { host },
    pipelineController: {
      applyPipelineCellPatches(jobKey, patches) {
        const job = jobs[Number(jobKey)];
        const field = { M: "status", N: "appliedDate", P: "followUpDate", R: "lastHeardFrom", W: "dismissedAt" };
        for (const p of patches || []) if (job && field[p.column]) job[field[p.column]] = p.value || null;
      },
    },
  };
  ctx.JobBored = { getPipelineJobs: () => jobs, getSheetId: () => activeSheet, getAccessToken: () => host.getAccessToken() };

  vm.createContext(ctx);
  /* `realLoader`: the page's own sheets-read-load.js reads the Sheet, as index.html loads it (after
     sheets-writeback.js, before auth-session.js); without it the stand-in loadAllData above does. */
  const scripts = realLoader
    ? PAGE_SCRIPTS.flatMap((name) => (name === "auth-session.js" ? ["sheets-read-load.js", name] : [name]))
    : PAGE_SCRIPTS;
  /* `prelude` runs first (say, another script's pagehide listener); `before` names page scripts
     index.html loads ahead of these (page-leaving.js). */
  if (typeof prelude === "function") prelude(ctx);
  for (const name of [...before, ...scripts]) vm.runInContext(source(name), ctx, { filename: name });
  if (realLoader) {
    host.loadAllData = () => ctx.JobBoredApp.sheetsRead.loadAllData();
    // The real loader asks the page for the cells it parsed into rows.
    host.getPipelineRawRows = () => rawRows;
  }
  if (slot) vm.runInContext(source("inbox-controls.js"), ctx, { filename: "inbox-controls.js" });
  // app.js, after registering its bridge hosts: the workflow outbox and its poll start.
  ctx.JBRoleWorkflow.start();
  const auth = ctx.JobBoredApp.auth;
  auth.initAuth();

  const roleOf = (link) => ctx.JBRoleWorkflow.roleIdFor({ link });

  async function settle() {
    await flush();
    // A Sheet load fires jb:data:loaded; the outbox, the inbox and their reads follow.
    await flush();
  }

  return {
    ctx, window: ctx, document, auth, net, google, gis, shown, events, localStorage, sessionStorage, slot, roleOf, gates,
    windowListeners,
    jobs: () => jobs,
    writer: () => ctx.JobBoredApp.sheetsWrite,
    workflow: () => ctx.JBRoleWorkflow,
    inbox: () => ctx.JobBoredInbox,
    adapter: () => ctx.JobBoredPipelineTransitionAdapter,
    settle,
    /** A click on Sign in, answered by Google for `token`; the Sheet loads after it. */
    async signIn(token = "tok-a") {
      const attempt = auth.signIn();
      gis.config.callback({ access_token: token, expires_in: 3600, scope: SCOPES });
      await settle();
      await attempt;
      await settle();
    },
    /** Google answers the request it holds (a silent restore at boot) with `token`. */
    async answerGoogle(token = "tok-a") {
      gis.config.callback({ access_token: token, expires_in: 3600, scope: SCOPES });
      await settle();
      await settle();
    },
    /** What the page draws for wrong-row saves: the incident list and the run-controls markup. */
    incidents() {
      return ctx.JobBoredApp.sheetsWrite.listWriteIncidents();
    },
    /** The token runs out and Google's silent refreshes go unanswered: auth-session's own refresh,
     *  retry and expiry timers run, as they would over an hour, until the session ends. */
    async expireSession() {
      for (let round = 0; round < 12 && auth.getAccessToken(); round += 1) {
        await this.runTimers(Infinity);
      }
      await settle();
    },
    /** Settings point the page at another Sheet (no load is started here). */
    switchSheet(id) { activeSheet = id; },
    /** A click on Sign out (auth-session.js signOut, the real one). */
    signOut() { auth.signOut(); },
    /** role-workflow.js's poll (every 4 seconds in app.js). */
    async tickPoll() {
      for (const t of intervals) if (!t.cleared) t.fn();
      await settle();
    },
    /** A window event (online, storage), as the browser would fire it. */
    async fireWindow(type, event = {}) {
      for (const fn of windowListeners[type] || []) fn({ type, ...event });
      await settle();
    },
    /** A document event (jb:workflow:changed, jb:inbox:changed, jb:data:loaded, visibilitychange). */
    async fire(type, detail) {
      document.dispatchEvent(new CustomEvent(type, { detail }));
      await settle();
    },
    /** Every pending timer whose delay is at most `ms` (the inbox's active-run poll is 5 s). */
    async runTimers(ms = 5000) {
      const due = timers.filter((t) => !t.cleared && !t.fired && t.ms <= ms);
      for (const t of due) { t.fired = true; t.fn(...t.args); }
      await settle();
    },
    /** Everything the owner can read on the page right now. */
    pageText() {
      const inbox = ctx.JobBoredInbox;
      const wf = ctx.JBRoleWorkflow;
      return [
        shown.join("\n"),
        JSON.stringify(events.map((e) => e.detail)),
        JSON.stringify(inbox.getState()),
        slot ? slot.innerHTML : "",
        JSON.stringify(jobs.map((job) => wf.getRole(job))),
      ].join("\n");
    },
    /** Every stored value in localStorage and sessionStorage, by key. */
    stored() {
      return [...localStorage.entries(), ...sessionStorage.entries()];
    },
    outbox() {
      return localStorage.entries().filter(([k]) => k.startsWith("jobBored:workflowAction:v1:")).map(([, v]) => JSON.parse(v));
    },
    workflowEventsSince(n) {
      return events.slice(n).filter((e) => e.type === "jb:workflow:changed");
    },
  };
}

/** Role text found in `text`, as the patterns that matched. */
export function roleTextIn(text) {
  return ROLE_TEXT.filter((pattern) => pattern.test(String(text))).map(String);
}
