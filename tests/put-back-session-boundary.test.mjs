/**
 * Put back and the verified Sheet save across a sign-out (session boundary).
 *
 * A save or Put back started in one Google session must never read, write,
 * sign out or show anything in a later one. Each case starts work as
 * synthetic account A, holds one Sheets answer, signs out, signs in as
 * synthetic account B on the same Sheet, then releases the held answer.
 *
 *   1  no Sheets request of any kind (row check, write, 401 retry, read-back)
 *      goes out for a target whose session ended; the answer is signed_out
 *   2  a late 401 from the ended session starts no refresh, sends no retry
 *      and never signs out account B
 *   3  a late answer draws nothing: no toast, no renderPipeline, no saved
 *      cells, no incident record or event (also inbox-controls.js's note)
 *   4  an ended session's wrong-row landing shows nothing on the page;
 *      only console.error keeps the row number and the columns
 *   5  sign-out and expiry remove every toast already on screen, so the
 *      "Signed out" / "Session expired" notice is the only one left
 *
 * Real modules: auth-session.js, sheets-writeback.js, inbox-controls.js,
 * owner-records.js and jb-a11y.js (live regions). Only Google (fetch, the
 * silent refresh) and the clock are fakes. Every person, company and
 * Sheet id here is fictional.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { createBoardEnv } from "./holes-board-dom.mjs";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (name) => readFileSync(join(repoRoot, name), "utf8");

const SHEET = "sheet-fictional-boundary-1";
const TOKEN_A = "token-account-a-not-real";
const TOKEN_B = "token-account-b-not-real";
const ROLE = { title: "Harbor Analyst", company: "Quillfeather Labs", link: "https://jobs.example.invalid/quillfeather/101" };
const OTHER = { title: "Kiln Planner", company: "Mossbank Works", link: "https://jobs.example.invalid/mossbank/202" };
const WROTE = "Wrote By Mistake";
const BEFORE = "Pell Example (original)";
const NEWER = "Ines Example (newer)";
const PRIVATE = [ROLE.title, ROLE.company, OTHER.title, OTHER.company, WROTE, BEFORE, NEWER];
const COL = { title: 1, company: 2, link: 4, contact: 11, status: 12, lastHeardFrom: 17 };
const INCIDENT_KEY = "jobBored:writeIncident:v1";

function storage() {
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

function sheetRow(role, extra = {}) {
  const cells = new Array(26).fill("");
  cells[COL.title] = role.title;
  cells[COL.company] = role.company;
  cells[COL.link] = role.link;
  for (const [i, v] of Object.entries(extra)) cells[Number(i)] = v;
  return cells;
}

const json = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => body });

/* The Sheets API at fetch. Requests are answered at once from `grid` unless
   a hold matches: then the test releases it, with Google's normal answer
   (computed and applied at release, as the server would) or its own. */
function fakeSheets(grid) {
  const requests = [];
  const holds = [];
  const rangeOf = (req) => (req.method === "POST" || !req.url.includes("/values/")
    ? ""
    : decodeURIComponent(req.url.split("/values/")[1].split("?")[0]));
  function normal(req) {
    if (req.method === "GET" && !req.url.includes("/values/")) {
      return json(200, { sheets: [{ properties: { sheetId: 0, title: "Pipeline" } }, { properties: { sheetId: 7, title: "Blacklist" } }] });
    }
    if (req.method === "GET") return json(200, { range: rangeOf(req), values: grid.map((r) => r.slice()) });
    if (req.method === "PUT") {
      const m = /^Pipeline!([A-Z])(\d+)$/.exec(rangeOf(req));
      const value = req.body.values[0][0];
      if (m && grid[Number(m[2]) - 1]) grid[Number(m[2]) - 1][m[1].charCodeAt(0) - 65] = String(value);
      return json(200, { updatedData: { range: rangeOf(req), values: [[value]] } });
    }
    if (!req.body || !Array.isArray(req.body.data)) return json(200, {}); // an append or a batchUpdate
    return json(200, {
      responses: req.body.data.map((d) => {
        const row = Number(/^Pipeline!A(\d+):Z\1$/.exec(d.range)[1]);
        const cells = grid[row - 1];
        d.values[0].forEach((v, i) => { if (v != null) cells[i] = String(v); });
        return { updatedData: { range: d.range, values: [cells.slice()] } };
      }),
    });
  }
  function fetch(url, opts = {}) {
    const req = {
      url: String(url),
      method: opts.method || "GET",
      auth: (opts.headers || {}).Authorization || "",
      body: opts.body ? JSON.parse(opts.body) : null,
    };
    requests.push(req);
    if (api.failReads && req.method === "GET") return Promise.resolve(json(503, { error: { message: "The service is currently unavailable." } }));
    const at = holds.findIndex((h) => !h.req && h.match(req));
    if (at < 0) return Promise.resolve(normal(req));
    const hold = holds[at];
    hold.req = req;
    return new Promise((resolve) => {
      hold.release = (answer) => resolve(answer ? answer(req) : normal(req));
    });
  }
  const api = {
    failReads: false,
    fetch,
    requests,
    grid,
    /** Hold the next request `match` accepts; .release(answer?) answers it. */
    hold(match) {
      const hold = { match };
      holds.push(hold);
      return hold;
    },
    writes: () => requests.filter((r) => r.method !== "GET"),
  };
  return api;
}

const isGet = (req) => req.method === "GET";
const isWrite = (req) => req.method !== "GET";

async function settle() {
  for (let round = 0; round < 6; round++) {
    for (let i = 0; i < 12; i++) await Promise.resolve();
    await new Promise((resolve) => setImmediate(resolve));
  }
}

/**
 * The page: the real auth session, writer, owner records, live regions and
 * run controls, signed in as account A with ROLE on Sheet row 2 and OTHER
 * on row 3.
 */
function mountPage({ grid, role = {}, scripts = [] } = {}) {
  const env = createBoardEnv({
    html: '<div id="toastContainer"></div><button id="signInBtn"></button><div id="authUser"></div>' +
      '<div data-morning-slot="inbox-controls"></div>',
  });
  const w = env.window;
  /* The small DOM has before() but not after(); showToast places its action button with after(). */
  const proto = Object.getPrototypeOf(env.document.createElement("span"));
  if (!proto.after) {
    proto.after = function after(...nodes) {
      const next = this.parentNode.childNodes[this.parentNode.childNodes.indexOf(this) + 1] || null;
      for (const n of nodes) this.parentNode.insertBefore(n, next);
    };
  }
  w.URLSearchParams = URLSearchParams;
  w.localStorage = storage();
  w.sessionStorage = storage();
  w.COMMAND_CENTER_CONFIG = {};
  const errors = [];
  w.console = { ...console, log() {}, info() {}, warn() {}, error: (...args) => errors.push(args) };
  const net = fakeSheets(grid || [new Array(26).fill(""), sheetRow(ROLE, { [COL.contact]: WROTE }), sheetRow(OTHER)]);
  w.fetch = net.fetch;
  const jobs = () => [
    { ...ROLE, contact: WROTE, status: "", _rawIndex: 0, ...role },
    { ...OTHER, contact: "", status: "", _rawIndex: 1 },
  ];
  const box = { rows: jobs() };
  const counts = { render: 0, refresh: 0, gate: 0 };
  const incidentEvents = [];
  const host = {
    getPipelineData: () => box.rows,
    setPipelineData: (v) => { box.rows = v; },
    setPipelineRawRows: () => {},
    setDashboardDataHydrated: () => {},
    getSheetId: () => SHEET,
    getActiveSheetId: () => SHEET,
    getSHEET_ID: () => SHEET,
    getAccessToken: () => w.JobBoredApp.auth.getAccessToken(),
    /* Google's silent refresh: counted; it never finds a token here. */
    refreshAccessTokenSilently: () => { counts.refresh += 1; return Promise.resolve(false); },
    clearSessionAuthState: () => w.JobBoredApp.auth.clearSessionAuthState(),
    showToast: (...args) => w.JobBoredApp.auth.showToast(...args),
    renderPipeline: () => { counts.render += 1; },
    showSheetAccessGate: () => { counts.gate += 1; },
    maybeSyncSettingsModalModeAfterAuth: () => {},
    setInitialSheetAccessResolved: () => {},
    getOAuthClientId: () => "client-fictional",
    setPendingSetupStarterSheetCreate: () => {},
    getPendingSetupStarterSheetCreate: () => null,
    escapeHtml: (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;"),
  };
  w.JobBoredApp = {
    core: { host },
    /* The loader's pending-favorite cache (sheets-read-load.js): toggleFavorite asks it. */
    sheetsRead: { favoriteCacheKeyForJob: () => "", setPendingFavorite() {}, clearPendingFavorite() {} },
  };
  /* inbox-data.js's sign-out hook, as it fires it: the run controls reset. */
  w.JobBoredInbox = { clearPrivateState: () => env.fire(env.document, "jb:inbox:reset", {}) };
  /* flowing-writes.js and the transition adapter toast through the page's showToast. */
  w.showToast = (...args) => w.JobBoredApp.auth.showToast(...args);
  w.JobBoredApp.pipelineController = {
    applyPipelineCellPatches(key, patches) {
      const job = box.rows[Number(key)];
      for (const p of patches || []) if (job && p.column === "M") job.status = p.value;
    },
  };
  for (const f of ["jb-a11y.js", "owner-records.js", "sheets-writeback.js", "auth-session.js", "inbox-controls.js", ...scripts]) {
    vm.runInNewContext(read(f), w, { filename: f });
  }
  if (w.JobBoredPipelineTransitionAdapter) {
    /* bridge-registry.js's adapter host: the row as the page holds it, and the writer's applyCells. */
    w.JobBoredPipelineTransitionAdapter.host = {
      getRow(jobKey) {
        const job = box.rows[Number(jobKey)];
        const sheetRow = w.JobBoredApp.sheetsWrite.getSheetRow(Number(jobKey));
        if (!job || !sheetRow) return null;
        return { sheetRow, status: job.status || "", notes: "", appliedDate: "", followUpDate: "", lastContact: "", dismissedAt: job.dismissedAt || "" };
      },
      patchApi: { applyCells: (patches, opts) => w.JobBoredApp.sheetsWrite.applyCells(patches, opts) },
    };
  }
  env.document.addEventListener("jb:write:incident", (e) => incidentEvents.push(e.detail));
  const writeEvents = [];
  for (const type of ["jb:write:succeeded", "jb:write:failed"]) {
    env.document.addEventListener(type, (e) => writeEvents.push({ type, detail: e.detail }));
  }
  const auth = w.JobBoredApp.auth;
  const sw = w.JobBoredApp.sheetsWrite;
  function signIn(token, account) {
    auth.setAccessToken(token);
    w.JobBoredOwner.begin(account);
    box.rows = jobs();
  }
  signIn(TOKEN_A, "a:account-a-fictional");
  const toastTexts = () => [...env.document.querySelectorAll("#toastContainer .toast-message")].map((n) => n.textContent.trim());
  const liveText = () => [...env.document.querySelectorAll("[data-jb-a11y-live]")].map((n) => n.textContent).join("\n");
  const slot = () => env.document.querySelector('[data-morning-slot="inbox-controls"]');
  /** Role text or cell values from the Sheet anywhere the owner can read or the browser keeps. */
  function leaks({ live = true } = {}) {
    const out = [];
    const places = {
      toasts: toastTexts().join("\n") + [...env.document.querySelectorAll("#toastContainer")].map((n) => n.textContent).join(""),
      live: live ? liveText() : "",
      slot: slot() ? slot().textContent : "",
      storage: JSON.stringify(w.localStorage.dump()),
    };
    for (const [where, text] of Object.entries(places)) for (const s of PRIVATE) if (text.includes(s)) out.push(`${where}: ${s}`);
    return out;
  }
  return {
    env, w, net, box, counts, auth, sw, errors, incidentEvents, writeEvents, toastTexts, liveText, slot, leaks,
    signIn,
    /** A's session ends and B signs in to the same Sheet. */
    switchToB() {
      auth.signOut();
      env.flush();
      signIn(TOKEN_B, "a:account-b-fictional");
    },
    /** An open, exactly-known wrong-row incident on ROLE's row (row 2), kept for account A. */
    seedIncident(extra = {}) {
      const incident = {
        id: "wi-fictional-1", at: "2026-12-11T08:00:00.000Z", sheetId: SHEET, valueInputOption: "RAW",
        intended: { title: OTHER.title, company: OTHER.company },
        landed: { row: 2, ...ROLE },
        cells: [{ column: "L", wrote: WROTE, shown: WROTE, lastSeen: "" }],
        status: "open", before: { L: BEFORE }, beforeExact: true, canPutBack: true, ...extra,
      };
      w.JobBoredOwner.write(INCIDENT_KEY, { incidents: [incident] }, w.localStorage);
      return incident;
    },
  };
}

/** Everything the page shows after `mark`: only the session notice may be there. */
function assertOnlyNotice(t, notice, why) {
  assert.deepEqual(t.toastTexts(), [notice], why || "the session notice is the only toast");
}

/* ------------------------------ 1 ------------------------------ */

describe("1 · no Sheets request goes out for a target whose session ended", () => {
  it("Put back's own row check held across sign-out and B's sign-in: no write, nothing read again, signed_out", async () => {
    const t = mountPage();
    const incident = t.seedIncident();
    const check = t.net.hold(isGet);
    const pending = t.sw.putBackWriteIncident(incident.id);
    await settle();
    assert.ok(check.req, "Put back's row check went out under A");
    t.switchToB();
    const sentBefore = t.net.requests.length;
    check.release();
    const result = await pending;
    await settle();
    assert.deepEqual(t.net.requests.slice(sentBefore).map((r) => `${r.method} ${r.auth}`), [], "no request after the release");
    assert.equal(t.net.writes().length, 0, "nothing was written");
    assert.ok(t.net.requests.every((r) => r.auth === `Bearer ${TOKEN_A}`), "every request carried A's token");
    assert.equal(t.net.grid[1][COL.contact], WROTE, "the Sheet cell is untouched");
    assert.deepEqual({ ...result }, { ok: false, code: "signed_out", message: "Your Google session ended.", ended: true });
    assert.equal(t.auth.getAccessToken(), TOKEN_B, "B is still signed in");
    assertOnlyNotice(t, "Signed out");
    assert.deepEqual(t.leaks(), []);
  });

  it("the save's row check (the second read) held across B's sign-in: the old value is not written with B's token", async () => {
    const t = mountPage();
    const incident = t.seedIncident();
    let gets = 0;
    const check = t.net.hold((req) => isGet(req) && ++gets === 2);
    const pending = t.sw.putBackWriteIncident(incident.id);
    await settle();
    assert.ok(check.req, "the save's own row check went out under A");
    t.switchToB();
    const sentBefore = t.net.requests.length;
    check.release();
    const result = await pending;
    await settle();
    assert.equal(t.net.requests.length, sentBefore, "no request after the release");
    assert.equal(t.net.writes().length, 0, "no write under any token");
    assert.ok(t.net.requests.every((r) => r.auth === `Bearer ${TOKEN_A}`), "only A's two reads went out");
    assert.equal(t.net.grid[1][COL.contact], WROTE);
    assert.equal(result.code, "signed_out");
    assert.equal(t.auth.getAccessToken(), TOKEN_B);
    assertOnlyNotice(t, "Signed out");
    assert.deepEqual(t.leaks(), []);
  });

  it("commitRow's one-cell write answered after B's sign-in: no read-back, the page's copy keeps B's value", async () => {
    const t = mountPage();
    const ref = t.sw.jobRefAt(0);
    const write = t.net.hold(isWrite);
    const pending = t.sw.commitRow(ref, { set: { R: "2026-12-11" } });
    await settle();
    assert.ok(write.req, "A's write went out");
    assert.equal(write.req.auth, `Bearer ${TOKEN_A}`);
    t.switchToB();
    const sentBefore = t.net.requests.length;
    write.release();
    const result = await pending;
    await settle();
    assert.equal(t.net.requests.length, sentBefore, "no read-back went out after the session ended");
    assert.equal(result.code, "signed_out");
    assert.equal(t.box.rows[0].lastHeardFrom, undefined, "B's copy of the role was not changed by A's save");
    assert.equal(t.auth.getAccessToken(), TOKEN_B);
    assertOnlyNotice(t, "Signed out");
  });

  it("a target from the ended session sends nothing at all when the save starts after B signed in", async () => {
    const t = mountPage();
    const ref = t.sw.jobRefAt(0);
    t.switchToB();
    const gates = t.counts.gate;
    const result = await t.sw.commitRow(ref, { set: { L: BEFORE, R: "2026-12-11" } });
    await settle();
    assert.equal(t.net.requests.length, 0, "no row check, no write");
    assert.equal(result.code, "signed_out");
    assert.equal(t.counts.gate, gates, "no sign-in gate is opened for B");
    assertOnlyNotice(t, "Signed out");
  });

  it("control: the same Put back in a live session reads, writes once with A's token and says so", async () => {
    const t = mountPage();
    const incident = t.seedIncident();
    const result = await t.sw.putBackWriteIncident(incident.id);
    await settle();
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.equal(t.net.writes().length, 1);
    assert.equal(t.net.writes()[0].auth, `Bearer ${TOKEN_A}`);
    assert.equal(t.net.grid[1][COL.contact], BEFORE);
    assert.match(t.toastTexts().join("\n"), /^Put back row 2 \(Quillfeather Labs, Harbor Analyst\)\.$/);
  });
});

/* ------------------------------ 2 ------------------------------ */

describe("2 · a late 401 from the ended session never touches B's session", () => {
  const unauthorized = () => json(401, { error: { message: "Request had invalid authentication credentials." } });

  it("Put back's write answered 401 after B's sign-in: no refresh, no retry, B stays signed in", async () => {
    const t = mountPage();
    const incident = t.seedIncident();
    const write = t.net.hold(isWrite);
    const pending = t.sw.putBackWriteIncident(incident.id);
    await settle();
    assert.ok(write.req, "A's write is out");
    t.switchToB();
    const sentBefore = t.net.requests.length;
    write.release(unauthorized);
    const result = await pending;
    await settle();
    assert.equal(t.counts.refresh, 0, "no silent refresh started");
    assert.equal(t.net.requests.length, sentBefore, "no retry was sent");
    assert.equal(t.auth.getAccessToken(), TOKEN_B, "B is still signed in");
    assert.equal(result.code, "signed_out");
    assertOnlyNotice(t, "Signed out", "no 'session ended' notice for B");
    assert.deepEqual(t.leaks(), []);
  });

  it("the save's row check answered 401 after B's sign-in: no refresh, no retry, B stays signed in", async () => {
    const t = mountPage();
    const ref = t.sw.jobRefAt(0);
    const check = t.net.hold(isGet);
    const pending = t.sw.commitRow(ref, { set: { L: BEFORE, R: "2026-12-11" } });
    await settle();
    assert.ok(check.req);
    t.switchToB();
    const sentBefore = t.net.requests.length;
    check.release(unauthorized);
    const result = await pending;
    await settle();
    assert.equal(t.counts.refresh, 0);
    assert.equal(t.net.requests.length, sentBefore);
    assert.equal(t.auth.getAccessToken(), TOKEN_B);
    assert.equal(result.code, "signed_out");
    assertOnlyNotice(t, "Signed out");
  });

  it("control: a 401 in a live session still refreshes once and ends that session", async () => {
    const t = mountPage();
    const ref = t.sw.jobRefAt(0);
    const write = t.net.hold(isWrite);
    const pending = t.sw.commitRow(ref, { set: { L: BEFORE, R: "2026-12-11" } });
    await settle();
    write.release(unauthorized);
    const result = await pending;
    await settle();
    assert.equal(t.counts.refresh, 1);
    assert.equal(result.code, "signed_out");
    assert.equal(t.auth.getAccessToken(), null, "the live session that got the 401 ends");
    assert.ok(t.toastTexts().includes("Your Google session ended — sign in again"));
  });
});

/* ------------------------------ 3 ------------------------------ */

describe("3 · a late answer from the ended session draws nothing", () => {
  function startPutBack(t, match) {
    const incident = t.seedIncident();
    const held = t.net.hold(match);
    const pending = t.sw.putBackWriteIncident(incident.id);
    return { held, pending };
  }

  async function finish(t, held, pending, answer, { toB = true } = {}) {
    await settle();
    assert.ok(held.req, "the held request went out");
    if (toB) t.switchToB();
    else { t.auth.signOut(); t.env.flush(); }
    const marks = { render: t.counts.render, events: t.incidentEvents.length, live: t.liveText() };
    held.release(answer);
    const result = await pending;
    await settle();
    assert.equal(t.counts.render, marks.render, "no renderPipeline after the session ended");
    assert.equal(t.incidentEvents.length, marks.events, "no incident event");
    assert.equal(t.liveText(), marks.live, "nothing more is announced");
    assertOnlyNotice(t, "Signed out");
    assert.deepEqual(t.leaks(), []);
    assert.equal(t.w.localStorage.getItem(INCIDENT_KEY), null, "no incident record is kept");
    return result;
  }

  it("the success path: no 'Put back row 2 (…)' toast", async () => {
    const t = mountPage();
    const { held, pending } = startPutBack(t, isWrite);
    const result = await finish(t, held, pending);
    assert.equal(result.code, "signed_out");
  });

  it("the success path while still signed out (B never signs in)", async () => {
    const t = mountPage();
    const { held, pending } = startPutBack(t, isWrite);
    const result = await finish(t, held, pending, undefined, { toB: false });
    assert.equal(result.code, "signed_out");
  });

  it("'did not restore … exactly': no toast naming the role or values", async () => {
    const t = mountPage();
    const { held, pending } = startPutBack(t, isWrite);
    const reformatted = (req) => {
      const cells = t.net.grid[1].slice();
      cells[COL.contact] = BEFORE.toUpperCase();
      return json(200, { responses: [{ updatedData: { range: req.body.data[0].range, values: [cells] } }] });
    };
    const result = await finish(t, held, pending, reformatted);
    assert.equal(result.code, "signed_out");
  });

  it("'Nothing was put back … changed again': no toast naming the role or the newer value", async () => {
    const t = mountPage();
    const { held, pending } = startPutBack(t, isGet);
    const changedAgain = () => {
      const grid = t.net.grid.map((r) => r.slice());
      grid[1][COL.contact] = NEWER;
      return json(200, { values: grid });
    };
    const result = await finish(t, held, pending, changedAgain);
    assert.equal(result.code, "signed_out");
  });

  const second = () => { let n = 0; return (req) => isGet(req) && ++n === 2; };
  const failures = [
    ["read_failed (the save's row check fails)", second, () => json(503, { error: { message: "The service is currently unavailable." } })],
    ["missing (the role left its row)", second, () => json(200, { values: [new Array(26).fill(""), sheetRow(OTHER)] })],
    ["changed (the cell changed before the write)", second, () => {
      const grid = [new Array(26).fill(""), sheetRow(ROLE, { [COL.contact]: NEWER }), sheetRow(OTHER)];
      return json(200, { values: grid });
    }],
    ["write_failed (the write is refused)", () => isWrite, () => json(503, { error: { message: "The service is currently unavailable." } })],
  ];
  for (const [name, match, answer] of failures) {
    it(`fail(): ${name} shows no toast`, async () => {
      const t = mountPage();
      const { held, pending } = startPutBack(t, match());
      const result = await finish(t, held, pending, answer);
      assert.equal(result.code, "signed_out");
    });
  }

  it("fail(): unverified (commitRow's read-back fails) shows no toast", async () => {
    const t = mountPage();
    const write = t.net.hold(isWrite);
    const pending = t.sw.commitRow(t.sw.jobRefAt(0), { set: { R: "2026-12-11" } });
    await settle();
    t.switchToB();
    t.net.failReads = true; // a read-back, if one went out, would fail
    write.release();
    const result = await pending;
    await settle();
    assert.equal(result.code, "signed_out");
    assertOnlyNotice(t, "Signed out");
  });

  it("inbox-controls.js: a Put back answered after the inbox reset leaves no note in B's run controls", async () => {
    const t = mountPage();
    t.seedIncident();
    t.env.fire(t.env.document, "jb:write:incident", {});
    t.env.flush();
    const button = t.slot().querySelector("[data-inbox-incident-put-back]");
    assert.ok(button, "A sees the incident with Put back");
    const check = t.net.hold(isGet);
    button.click();
    await settle();
    assert.ok(check.req, "Put back's row check is out");
    t.switchToB();
    t.env.fire(t.env.document, "jb:owner:changed", {});
    t.env.flush();
    check.release(() => {
      const grid = t.net.grid.map((r) => r.slice());
      grid[1][COL.contact] = NEWER;
      return json(200, { values: grid });
    });
    await settle();
    t.env.flush();
    assert.equal(t.slot().querySelector("[data-inbox-note]"), null, "no note from A's Put back");
    assert.deepEqual(t.leaks(), []);
  });
});

/* ----------------------- caller audit ----------------------- */

describe("callers of commitRows in sheets-writeback.js show nothing from the ended session", () => {
  it("toggleFavorite answered after B's sign-in: no toast at all, and none naming the role", async () => {
    const t = mountPage();
    const write = t.net.hold(isWrite);
    const pending = t.sw.toggleFavorite(0);
    await settle();
    assert.ok(write.req, "A's star write is out");
    t.switchToB();
    write.release();
    await pending;
    await settle();
    assertOnlyNotice(t, "Signed out");
    assert.deepEqual(t.leaks(), []);
  });
});

/* ------------------------------ 4 ------------------------------ */

describe("4 · an ended session's wrong-row landing shows nothing on the page", () => {
  async function wrongRow(t, { toB }) {
    const ref = t.sw.jobRefAt(0);
    const write = t.net.hold(isWrite);
    const pending = t.sw.commitRow(ref, { set: { L: BEFORE, R: "2026-12-11" } });
    await settle();
    assert.ok(write.req, "A's write is out");
    /* The owner sorts the Sheet meanwhile: row 2 now holds the other role. */
    [t.net.grid[1], t.net.grid[2]] = [t.net.grid[2], t.net.grid[1]];
    if (toB) t.switchToB();
    else { t.auth.signOut(); t.env.flush(); }
    const errorsBefore = t.errors.length;
    const live = t.liveText();
    write.release();
    const result = await pending;
    await settle();
    assertOnlyNotice(t, "Signed out", "no wrong-row toast");
    assert.equal(t.liveText(), live, "no assertive announcement of row 2");
    assert.doesNotMatch(t.toastTexts().join("\n") + t.liveText(), /row 2|landed/);
    assert.equal(t.w.localStorage.getItem(INCIDENT_KEY), null, "no incident is stored");
    assert.deepEqual(t.leaks(), []);
    const logged = t.errors.slice(errorsBefore).find((args) => /ended session landed on another row/.test(String(args[0])));
    assert.ok(logged, "console.error keeps the row");
    assert.deepEqual(JSON.parse(JSON.stringify(logged[1])), { row: 2, columns: ["L", "R"] });
    assert.equal(result.code, "signed_out");
    return result;
  }

  it("after B signed in", async () => {
    const t = mountPage();
    await wrongRow(t, { toB: true });
    assert.equal(t.auth.getAccessToken(), TOKEN_B);
  });

  it("while signed out", async () => {
    const t = mountPage();
    await wrongRow(t, { toB: false });
  });
});

/* ------------------------------ 5 ------------------------------ */

/* Toasts only: on main the assertive live region still holds the last error
   sentence after sign-out (clearing the live regions is a separate fix). */
describe("5 · sign-out and expiry leave no earlier toast on screen", () => {
  async function changedAgainToast(t) {
    const incident = t.seedIncident();
    t.net.grid[1][COL.contact] = NEWER;
    const result = await t.sw.putBackWriteIncident(incident.id);
    await settle();
    assert.equal(result.code, "changed");
    assert.ok(t.toastTexts().some((s) => s.includes(ROLE.company) && s.includes(NEWER)), "the live session's lasting toast names the role and value");
  }

  it("Sign out removes the 'Nothing was put back … Kept the newer Contact' toast; 'Signed out' is the only one left", async () => {
    const t = mountPage();
    await changedAgainToast(t);
    t.auth.signOut();
    t.env.flush();
    assertOnlyNotice(t, "Signed out");
    assert.deepEqual(t.leaks({ live: false }), []);
  });

  it("Sign out removes the live wrong-row incident toast and its Put back button", async () => {
    const t = mountPage();
    const write = t.net.hold(isWrite);
    const pending = t.sw.commitRow(t.sw.jobRefAt(0), { set: { L: BEFORE, R: "2026-12-11" } });
    await settle();
    [t.net.grid[1], t.net.grid[2]] = [t.net.grid[2], t.net.grid[1]];
    write.release();
    assert.equal((await pending).code, "wrong_row");
    assert.ok(t.env.document.querySelector("#toastContainer .toast-action-btn"), "the incident toast offers Put back");
    t.auth.signOut();
    t.env.flush();
    assertOnlyNotice(t, "Signed out");
    assert.equal(t.env.document.querySelector("#toastContainer .toast-action-btn"), null);
    assert.deepEqual(t.leaks({ live: false }), []);
  });

  it("an expiry (clearSessionAuthState) removes it too, and its notice still shows", async () => {
    const t = mountPage();
    await changedAgainToast(t);
    t.auth.clearSessionAuthState();
    t.auth.showToast("Session expired — please sign in again", "error", true);
    t.env.flush();
    assertOnlyNotice(t, "Session expired — please sign in again");
    assert.deepEqual(t.leaks({ live: false }), []);
  });
});

/* =================== second pass: the rest of the writer =================== */

const unauthorized = () => json(401, { error: { message: "Request had invalid authentication credentials." } });
const unavailable = () => json(503, { error: { message: "The service is currently unavailable." } });
const isAppend = (req) => req.method === "POST" && /:append\?/.test(req.url);

/** Start `start` under A with the request `match` held, switch to B, release with `answer`. */
async function acrossSignOut(t, match, start, answer) {
  const held = t.net.hold(match);
  const pending = Promise.resolve().then(start).catch((err) => ({ thrown: err }));
  await settle();
  assert.ok(held.req, "the held request went out under A");
  assert.equal(held.req.auth, `Bearer ${TOKEN_A}`);
  t.switchToB();
  const marks = { sent: t.net.requests.length, render: t.counts.render, events: t.writeEvents.length, live: t.liveText(), rows: JSON.stringify(t.box.rows) };
  held.release(answer);
  const result = await pending;
  await settle();
  return { result, marks };
}

/** After the release: nothing sent, nothing shown, nothing redrawn, B's copy untouched, B signed in. */
function assertUntouched(t, marks, what) {
  assert.equal(t.net.requests.length, marks.sent, `${what}: no request after the release`);
  assert.equal(t.counts.refresh, 0, `${what}: no silent refresh`);
  assert.equal(t.auth.getAccessToken(), TOKEN_B, `${what}: B is still signed in`);
  assertOnlyNotice(t, "Signed out", `${what}: no toast`);
  assert.equal(t.liveText(), marks.live, `${what}: nothing announced`);
  assert.equal(t.counts.render, marks.render, `${what}: no redraw`);
  assert.equal(t.writeEvents.length, marks.events, `${what}: no write event`);
  assert.equal(JSON.stringify(t.box.rows), marks.rows, `${what}: B's copy of the roles is unchanged`);
  assert.deepEqual(t.leaks(), []);
}

describe("2nd pass · item 1: every 401 path in sheets-writeback.js leaves B's session alone", () => {
  const calls = {
    sheetsBatchUpdate: (sw) => sw.sheetsBatchUpdate({ requests: [] }, SHEET),
    sheetsValuesAppend: (sw) => sw.sheetsValuesAppend("Blacklist!A:F", [["x"]], SHEET),
    sheetsValuesUpdate: (sw) => sw.sheetsValuesUpdate("Pipeline!R2", [["2026-12-11"]], SHEET),
    "updateSheetCell (unguarded)": (sw) => sw.updateSheetCell("Pipeline!R2", "2026-12-11"),
    "updateMultipleCells (unguarded)": (sw) => sw.updateMultipleCells([{ range: "Pipeline!R2", value: "2026-12-11" }], false),
  };
  for (const [name, call] of Object.entries(calls)) {
    it(`${name}: a late 401 starts no refresh, sends no retry, ends nothing, shows nothing`, async () => {
      const t = mountPage();
      const { marks } = await acrossSignOut(t, isWrite, () => call(t.sw), unauthorized);
      assertUntouched(t, marks, name);
    });
  }

  it("control: updateSheetCell's live 401 still refreshes once and ends that session", async () => {
    const t = mountPage();
    const held = t.net.hold(isWrite);
    const pending = t.sw.updateSheetCell("Pipeline!R2", "2026-12-11");
    await settle();
    held.release(unauthorized);
    assert.equal(await pending, false);
    assert.equal(t.counts.refresh, 1);
    assert.equal(t.auth.getAccessToken(), null);
    assert.ok(t.toastTexts().includes("Your Google session ended — sign in again"));
  });

  it("control: sheetsBatchUpdate's live 401 still refreshes once", async () => {
    const t = mountPage();
    const held = t.net.hold(isWrite);
    const pending = t.sw.sheetsBatchUpdate({ requests: [] }, SHEET).catch((err) => err);
    await settle();
    held.release(unauthorized);
    assert.equal((await pending).status, 401);
    assert.equal(t.counts.refresh, 1);
  });
});

describe("2nd pass · item 2: callers that draw or revert show and change nothing after the session ended", () => {
  const DISMISSED = { dismissedAt: "2026-12-01T09:00:00.000Z" };

  it("dismissJob: the W write answered after B signed in", async () => {
    const t = mountPage();
    const { marks } = await acrossSignOut(t, isWrite, () => t.sw.dismissJob(0));
    assertUntouched(t, marks, "dismissJob");
  });

  it("dismissJob: the Blacklist append answered after B signed in (no change to B's copy)", async () => {
    const t = mountPage();
    const { marks } = await acrossSignOut(t, isAppend, () => t.sw.dismissJob(0));
    assertUntouched(t, marks, "dismissJob append");
  });

  it("dismissJob: the Blacklist append fails after B signed in: no rollback, no 'Couldn’t undo' toast", async () => {
    const t = mountPage();
    const { marks } = await acrossSignOut(t, isAppend, () => t.sw.dismissJob(0), unavailable);
    assertUntouched(t, marks, "dismissJob rollback");
  });

  it("undoDismiss (the toast's Undo): its restore answered after B signed in", async () => {
    const t = mountPage();
    assert.equal(await t.sw.dismissJob(0), true, "the dismiss lands while A is signed in");
    await settle();
    const undo = t.env.document.querySelector("#toastContainer .toast-action-btn");
    assert.ok(undo, "the Dismissed toast offers Undo");
    const { marks } = await acrossSignOut(t, isWrite, () => undo.click());
    assertUntouched(t, marks, "undoDismiss");
  });

  it("restoreJob: the W write answered after B signed in", async () => {
    const t = mountPage({ role: DISMISSED });
    const { marks } = await acrossSignOut(t, isWrite, () => t.sw.restoreJob(0));
    assertUntouched(t, marks, "restoreJob");
  });

  it("restoreJob: the Blacklist read answered after B signed in (no 'Restored', B's role stays dismissed)", async () => {
    const t = mountPage({ role: DISMISSED });
    const { marks } = await acrossSignOut(t, (req) => isGet(req) && /Blacklist/.test(decodeURIComponent(req.url)), () => t.sw.restoreJob(0));
    assertUntouched(t, marks, "restoreJob Blacklist");
    assert.equal(t.box.rows[0].dismissedAt, DISMISSED.dismissedAt);
  });

  it("markStatusExpired: answered after B signed in", async () => {
    const t = mountPage({ role: { status: "Applied" } });
    const { marks } = await acrossSignOut(t, isWrite, () => t.sw.markStatusExpired(0));
    assertUntouched(t, marks, "markStatusExpired");
  });

  it("editJobField: answered after B signed in", async () => {
    const t = mountPage();
    const { marks } = await acrossSignOut(t, isWrite, () => t.sw.editJobField(0, "title", "Renamed Analyst"));
    assertUntouched(t, marks, "editJobField");
  });

  it("control: a live dismiss whose W write fails still says so and reverts", async () => {
    const t = mountPage();
    const held = t.net.hold(isWrite);
    const pending = t.sw.dismissJob(0);
    await settle();
    held.release(unavailable);
    assert.equal(await pending, false);
    assert.ok(t.toastTexts().includes("Couldn't save dismiss — reverted"));
    assert.equal(t.box.rows[0].dismissedAt, null);
  });

  it("control: a live markStatusExpired still saves and says so", async () => {
    const t = mountPage({ role: { status: "Applied" } });
    await t.sw.markStatusExpired(0);
    await settle();
    assert.ok(t.toastTexts().includes("Marked Expired"));
    assert.equal(t.box.rows[0].status, "Expired");
  });
});

describe("2nd pass · item 4: modules that pass the writer's answer on show nothing for an ended session", () => {
  it("the ended-session answer is marked ended: true", async () => {
    const t = mountPage();
    const ref = t.sw.jobRefAt(0);
    t.switchToB();
    assert.deepEqual({ ...(await t.sw.commitRow(ref, { set: { R: "2026-12-11" } })) },
      { ok: false, code: "signed_out", message: "Your Google session ended.", ended: true });
  });

  it("flowing-writes.js commitColumns: no jb:write:failed event and no toast", async () => {
    const t = mountPage({ scripts: ["flowing-writes.js"] });
    const ref = t.sw.jobRefAt(0);
    const { marks } = await acrossSignOut(t, isWrite, () => t.w.JobBoredFlowing.writes.writeHeardBack("0", "2026-12-11", { jobRef: ref }));
    assertUntouched(t, marks, "flowing-writes");
  });

  it("control: flowing-writes.js still reports a live failure", async () => {
    const t = mountPage({ scripts: ["flowing-writes.js"] });
    const ref = t.sw.jobRefAt(0);
    const held = t.net.hold(isWrite);
    const pending = t.w.JobBoredFlowing.writes.writeHeardBack("0", "2026-12-11", { jobRef: ref });
    await settle();
    held.release(unavailable);
    await pending;
    await settle();
    assert.equal(t.writeEvents.filter((e) => e.type === "jb:write:failed").length, 1);
    assert.match(t.toastTexts().join("\n"), /Couldn't save last contact/);
  });

  it("pipeline-transition-adapter.js (planner path): no 'Couldn't move …' toast naming B's role, no event", async () => {
    const t = mountPage({ scripts: ["stage-registry.js", "pipeline-transitions.js", "pipeline-transition-adapter.js"] });
    const ref = t.sw.jobRefAt(0);
    const { result, marks } = await acrossSignOut(t, isWrite,
      () => t.w.JobBoredPipelineTransitionAdapter.move({ jobKey: "0", jobRef: ref, fromStage: "new", toStage: "researching", source: "test" }));
    assertUntouched(t, marks, "adapter");
    assert.equal(result.ended, true);
  });

  it("control: the adapter still reports a live failed move", async () => {
    const t = mountPage({ scripts: ["stage-registry.js", "pipeline-transitions.js", "pipeline-transition-adapter.js"] });
    const ref = t.sw.jobRefAt(0);
    const held = t.net.hold(isWrite);
    const pending = t.w.JobBoredPipelineTransitionAdapter.move({ jobKey: "0", jobRef: ref, fromStage: "new", toStage: "researching", source: "test" });
    await settle();
    held.release(unavailable);
    const result = await pending;
    await settle();
    assert.equal(result.ok, false);
    assert.equal(t.writeEvents.filter((e) => e.type === "jb:write:failed").length, 1);
  });
});

/* ============ third pass · session-B5: the live regions end with the session ============ */

describe("3rd pass · session-B5: jb-a11y.js live regions hold nothing of an ended session", () => {
  /** A live wrong-row save: its incident toast is announced assertively, naming both roles. */
  async function announcedIncident(t) {
    const write = t.net.hold(isWrite);
    const pending = t.sw.commitRow(t.sw.jobRefAt(0), { set: { L: BEFORE, R: "2026-12-11" } });
    await settle();
    [t.net.grid[1], t.net.grid[2]] = [t.net.grid[2], t.net.grid[1]];
    write.release();
    assert.equal((await pending).code, "wrong_row");
    const assertive = t.env.document.querySelector('[data-jb-a11y-live="assertive"]');
    assert.ok(assertive && assertive.textContent.includes(OTHER.company), "the incident was announced, naming a role");
  }
  const region = (t, kind) => {
    const node = t.env.document.querySelector(`[data-jb-a11y-live="${kind}"]`);
    return node ? node.textContent : "";
  };

  it("Sign out: neither region keeps the incident; 'Signed out' is still announced", async () => {
    const t = mountPage();
    await announcedIncident(t);
    t.auth.signOut();
    t.env.flush();
    assert.deepEqual(t.leaks(), [], "no role text in toasts, live regions or storage");
    assert.equal(region(t, "assertive"), "", "the assertive region is empty");
    assert.equal(region(t, "polite"), "Signed out", "the sign-out notice is announced");
  });

  it("…and after B signs in, still nothing of A in either region", async () => {
    const t = mountPage();
    await announcedIncident(t);
    t.switchToB();
    assert.deepEqual(t.leaks(), []);
    assert.doesNotMatch(region(t, "assertive") + region(t, "polite"), /row 2|landed|Quillfeather|Mossbank/);
  });

  it("Expiry: neither region keeps the incident; 'Session expired' is still announced", async () => {
    const t = mountPage();
    await announcedIncident(t);
    t.auth.clearSessionAuthState();
    t.env.flush();
    assert.equal(region(t, "assertive") + region(t, "polite"), "", "teardown empties both regions");
    t.auth.showToast("Session expired — please sign in again", "error", true);
    t.env.flush();
    assert.deepEqual(t.leaks(), []);
    assert.equal(region(t, "assertive"), "Session expired — please sign in again");
  });

  it("control: while signed in, the incident stays announced", async () => {
    const t = mountPage();
    await announcedIncident(t);
    assert.match(region(t, "assertive"), /landed on row/);
  });
});

/* ============ third pass · session-B4: pending stars belong to their account and Sheet ============ */

import { HEADERS, createFakeSheets, loadWriteback, pipelineRow } from "./holes-sheets-fake.mjs";

describe("3rd pass · session-B4: a pending star is applied and flushed only for its account, on its Sheet", () => {
  const SHEET_2 = "sheet-fictional-boundary-2";
  const V = 21; // Pipeline column V (Favorite)

  /** The real loader helpers and writer over a fake Sheet; nobody signed in yet. */
  function starPage() {
    const fake = createFakeSheets({
      Pipeline: [HEADERS.slice(), pipelineRow({ ...ROLE, status: "New" }), pipelineRow({ ...OTHER, status: "New" })],
    });
    const box = { sheet: SHEET };
    const env = loadWriteback(fake, { signedIn: false, host: { getActiveSheetId: () => box.sheet, getSheetId: () => box.sheet } });
    const sent = [];
    // The writer reads the token when it sends: record which session each request went out under.
    fake.intercept(async (entry) => { sent.push({ method: entry.method, token: env.state.token }); return null; });
    return {
      fake, env, box, sent,
      /** A sign-in (a new page or a relaunch: owner-records' begin), then the Sheet loads as runLoad does. */
      signIn(token, account) {
        env.state.token = token;
        env.window.JobBoredOwner.begin(account);
        this.load();
      },
      load() {
        env.load();
        env.sr.applyFavoriteCache(env.state.data);
      },
      job: () => env.state.data.find((j) => j.link === ROLE.link),
      cellV: () => fake.rows("Pipeline").find((r) => r[4] === ROLE.link)[V],
    };
  }

  /** A stars ROLE while the Sheet refuses the write: the star stays pending for A. */
  async function pendingStarForA(p) {
    p.signIn("token-a-1", "a:account-a-fictional");
    p.fake.failWhen((e) => e.method !== "GET", 503, "The service is currently unavailable.");
    assert.equal(p.job().favorite, false);
    await p.env.sw.toggleFavorite(p.env.state.data.indexOf(p.job()));
    assert.equal(p.cellV(), "", "the star did not reach the Sheet");
  }

  it("A's pending star is not applied to B's page, and B's flush sends nothing", async () => {
    const p = starPage();
    await pendingStarForA(p);
    p.signIn(TOKEN_B, "a:account-b-fictional");
    assert.equal(p.job().favorite, false, "B's copy is not starred by A's pending pick");
    const before = p.sent.length;
    assert.equal(await p.env.sw.flushPendingFavorites(), 0);
    assert.deepEqual(p.sent.slice(before), [], "no request under B's token");
    assert.equal(p.cellV(), "");
  });

  it("A returns on the same Sheet: the pending star is applied and flushed with A's new token", async () => {
    const p = starPage();
    await pendingStarForA(p);
    p.signIn("token-a-2", "a:account-a-fictional");
    assert.equal(p.job().favorite, true, "A sees the pick again");
    const before = p.sent.length;
    assert.equal(await p.env.sw.flushPendingFavorites(), 1);
    assert.ok(p.sent.slice(before).length > 0 && p.sent.slice(before).every((r) => r.token === "token-a-2"));
    assert.equal(p.cellV(), "★", "A's star reached the Sheet");
    assert.equal(await p.env.sw.flushPendingFavorites(), 0, "and is no longer pending");
  });

  it("A on a different Sheet: the pending star is not applied or flushed there", async () => {
    const p = starPage();
    await pendingStarForA(p);
    p.box.sheet = SHEET_2;
    p.signIn("token-a-2", "a:account-a-fictional");
    assert.equal(p.job().favorite, false, "a role with the same link on another Sheet is not starred");
    const before = p.sent.length;
    assert.equal(await p.env.sw.flushPendingFavorites(), 0);
    assert.deepEqual(p.sent.slice(before), []);
  });

  it("a legacy ownerless entry (written before this change) is not replayed for whoever signs in", async () => {
    const p = starPage();
    p.env.context.localStorage.setItem("jobbored.favorites.pending", JSON.stringify({ [ROLE.link]: true }));
    p.signIn("token-a-1", "a:account-a-fictional");
    assert.equal(p.job().favorite, false, "the ownerless pick is not applied");
    const before = p.sent.length;
    assert.equal(await p.env.sw.flushPendingFavorites(), 0);
    assert.deepEqual(p.sent.slice(before), [], "nothing is written for it");
  });

  it("control: a live star that saves is not left pending", async () => {
    const p = starPage();
    p.signIn("token-a-1", "a:account-a-fictional");
    await p.env.sw.toggleFavorite(p.env.state.data.indexOf(p.job()));
    assert.equal(p.cellV(), "★");
    assert.equal(await p.env.sw.flushPendingFavorites(), 0);
  });
});
