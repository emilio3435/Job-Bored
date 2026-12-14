/**
 * W1-INT · the approvals inbox is on the page (WAVE3.md section 4, lane W1-I).
 *
 * Proves, against the real scripts:
 *   - index.html registers inbox.css, inbox-data.js (after role-workflow.js)
 *     and inbox-controls.js, and typecheck:repo checks both scripts;
 *   - loaded in index.html's order inside the Mac app's config, the
 *     provider exists after load and the Ready section no longer says
 *     "Approvals did not load" once the (faked) local helper answers;
 *     without inbox-data.js the same page says it (the check can fail);
 *   - follow-ups flow through the provider: a follow-up the provider holds
 *     is drawn in Ready and not again in "Needs you today";
 *   - Sol F2: Today's Done captures the role when the card is drawn and
 *     sends ONE combined fields intent, so a reload that puts another role
 *     at the same index never redirects the save;
 *   - contract change 6: stage-move successes from flowing-writes.js carry
 *     window.JobBoredHistory.moveFields(...) when it exists, and a missing
 *     or throwing history script never breaks the save.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { createBoardEnv } from "./holes-board-dom.mjs";
import { COL, HEADERS, createFakeSheets, pipelineRow, rowByLink } from "./holes-sheets-fake.mjs";
import { assertInboxProvider } from "./fixtures/inbox-contract.mjs";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (name) => readFileSync(join(repoRoot, name), "utf8");
const indexHtml = read("index.html");

/** Local script and stylesheet paths in document order, query strings dropped. */
function scriptOrder(html) {
  return Array.from(html.matchAll(/<script\b[^>]*\bsrc="([^"]+)"/g), (m) => m[1].split("?")[0]);
}
function stylesheetOrder(html) {
  return Array.from(html.matchAll(/<link\b[^>]*rel="stylesheet"[^>]*href="([^"]+)"/g), (m) => m[1].split("?")[0]);
}

const REGIONS = '<section data-region="morning" id="region-morning" aria-label="This morning"></section>' +
  '<section data-region="today" id="region-today" aria-label="Today"></section>' +
  '<section data-region="dawn" id="region-dawn" aria-label="Daily Brief"></section>';

/* The page scripts this check runs, loaded in the order index.html gives them. */
const PAGE_SCRIPTS = new Set([
  "stage-registry.js", "dawn-data.js", "dawn.js", "today-data.js", "today.js", "morning-data.js", "morning.js",
  "pipeline-transitions.js", "role-workflow.js", "inbox-data.js", "inbox-controls.js", "flowing-writes.js",
  "pipeline-transition-adapter.js", "sheets-read-load.js", "sheets-writeback.js",
]);

const day = (ms) => {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

/** A page host for sheets-writeback.js, with the rows the Sheet holds. */
function hostFor(state) {
  return {
    getActiveSheetId: () => "sheet-int",
    getSheetId: () => "sheet-int",
    getAccessToken: () => "test-token",
    refreshAccessTokenSilently: async () => false,
    clearSessionAuthState() {},
    getPipelineData: () => state.data,
    setPipelineData: (v) => { state.data = v; },
    renderPipeline() {}, renderStats() {}, renderBrief() {}, renderExpiredReviewButton() {},
    refreshDrawerIfOpen() {}, showSheetAccessGate() {},
    showToast: () => () => {},
  };
}

/** Real microtasks, then the env's queued frames and timers, a few times over. */
async function settle(env, rounds = 8) {
  for (let i = 0; i < rounds; i++) {
    await new Promise((resolve) => setImmediate(resolve));
    env.flush();
  }
}

/**
 * Mount the home page with the Mac app's config and a faked local helper.
 *   skip     script names to leave out (to prove the check can fail)
 *   rows     Pipeline rows (pipelineRow shapes)
 *   helper   "up" (answers /api/workflow/*) or "down"
 */
async function mountApp({ skip = [], rows = [], helper = "up", config = {} } = {}) {
  const env = createBoardEnv({ html: REGIONS, hostname: "localhost" });
  const w = env.window;
  const fake = createFakeSheets({ Pipeline: [HEADERS.slice(), ...rows] });
  const state = { data: [] };
  const net = { inboxGets: 0, other: [] };
  w.URLSearchParams = URLSearchParams;
  w.TextEncoder = TextEncoder;
  w.crypto = globalThis.crypto;
  w.COMMAND_CENTER_CONFIG = { jobBoredRuntime: "desktop", roleWorkflowEnabled: true, ...config };
  w.JobBoredApp = { core: { host: hostFor(state) } };
  w.JobBored = {
    getPipelineJobs: () => state.data,
    getSheetId: () => "sheet-int",
    getAccessToken: () => "test-token",
  };
  w.JobBoredFlowing = { openRole: { set() {} } };
  w.fetch = async (value, init = {}) => {
    const url = new URL(String(value));
    if (url.hostname === "sheets.googleapis.com") return fake.fetch(String(value), init);
    if (url.origin !== "http://127.0.0.1:3847") throw new Error("unexpected request " + url.href);
    if (helper === "down") throw new TypeError("Failed to fetch");
    const json = (status, body) => ({ ok: status < 300, status, json: async () => body });
    if (url.pathname === "/api/workflow/inbox") {
      net.inboxGets += 1;
      return json(200, { contract: "job-bored-inbox.v1", generatedAt: "2026-12-11T07:00:00.000Z", sheetId: "sheet-int", items: [], run: { active: null, last: null } });
    }
    net.other.push(url.pathname);
    if (url.pathname === "/api/workflow/autopilot/candidates") return json(200, { stored: 0, receivedAt: "2026-12-11T07:00:00.000Z" });
    if (url.pathname.startsWith("/api/workflow/roles")) return json(200, { roles: [] });
    return json(404, {});
  };
  const loaded = [];
  for (const name of scriptOrder(indexHtml)) {
    if (!PAGE_SCRIPTS.has(name) || skip.includes(name)) continue;
    vm.runInNewContext(read(name), w, { filename: name });
    loaded.push(name);
  }
  env.flush();
  state.data = w.JobBoredApp.sheetsRead.parsePipelineCSV(fake.rows("Pipeline").map((r) => r.slice()));
  env.fire(env.document, "jb:data:loaded", { detail: { generation: 1, sheetId: "sheet-int", rowCount: state.data.length } });
  env.fire(env.document, "jb:pipeline:rendered");
  await settle(env);
  const q = (sel) => env.document.querySelector(sel);
  return { env, w, fake, state, net, loaded, q, ready: () => q('[data-morning-section="ready"]') };
}

describe("W1-INT · index.html registers the inbox", () => {
  it("loads inbox-data.js after role-workflow.js, then inbox-controls.js, and inbox.css with the page's sheets", () => {
    const scripts = scriptOrder(indexHtml);
    for (const name of ["inbox-data.js", "inbox-controls.js"]) {
      assert.equal(scripts.filter((s) => s === name).length, 1, `${name} is registered once`);
    }
    assert.ok(scripts.indexOf("inbox-data.js") > scripts.indexOf("role-workflow.js"), "inbox-data.js after role-workflow.js");
    assert.ok(scripts.indexOf("inbox-controls.js") > scripts.indexOf("inbox-data.js"));
    assert.match(indexHtml, /<script src="inbox-data\.js" defer><\/script>/);
    assert.match(indexHtml, /<script src="inbox-controls\.js" defer><\/script>/);
    const sheets = stylesheetOrder(indexHtml);
    assert.equal(sheets.filter((s) => s === "inbox.css").length, 1, "inbox.css is linked once");
    assert.ok(sheets.indexOf("inbox.css") > sheets.indexOf("tokens-v2.css"), "after the tokens it reads");
  });

  it("typecheck:repo syntax-checks both scripts", () => {
    const pkg = JSON.parse(read("package.json"));
    // main's typecheck:repo passes root scripts to check-syntax-parallel.mjs as one list.
    const checked = pkg.scripts["typecheck:repo"].split(/\s+/);
    assert.ok(checked.includes("inbox-data.js"));
    assert.ok(checked.includes("inbox-controls.js"));
  });
});

describe("W1-INT · in the Mac app the Ready section has its provider", () => {
  it("window.JobBoredInbox exists after load and Ready no longer says Approvals did not load", async () => {
    const t = await mountApp();
    assert.ok(t.loaded.indexOf("inbox-data.js") > t.loaded.indexOf("role-workflow.js"));
    assert.ok(t.w.JobBoredInbox, "the provider is registered");
    assertInboxProvider(t.w.JobBoredInbox);
    assert.ok(t.net.inboxGets >= 1, "the provider asked the local helper");
    const ready = t.ready();
    assert.ok(ready, "the morning page drew its Ready section");
    assert.doesNotMatch(ready.textContent, /Approvals did not load/);
    assert.notEqual(ready.getAttribute("data-morning-state"), "failed");
    assert.equal(ready.hasAttribute("hidden"), false);
    /* UX Today take A: the run controls moved to Settings > Overnight
       preparation; Today keeps the Sheet-save problems' slot. */
    assert.ok(ready.querySelector('[data-inbox-slot="incidents"]'), "the Sheet-save problems' slot is in Ready");
    assert.equal(ready.querySelector('[data-morning-slot="inbox-controls"]'), null, "no run controls on Today");
  });

  it("without inbox-data.js the same page says Approvals did not load (the check can fail)", async () => {
    const t = await mountApp({ skip: ["inbox-data.js"] });
    assert.equal(t.w.JobBoredInbox, undefined);
    assert.match(t.ready().textContent, /Approvals did not load/);
    assert.equal(t.ready().getAttribute("data-morning-state"), "failed");
  });

  it("a follow-up flows through the provider: one card, in Ready, not again in Needs you today", async () => {
    const env = createBoardEnv({ html: "" });
    const now = env.window.Date.now();
    const rows = [
      pipelineRow({ title: "Late Follow-up", company: "Acme", link: "https://jobs.example/acme-late", status: "Applied",
        appliedDate: day(now - 12 * 86400000), followUpDate: day(now - 2 * 86400000) }),
    ];
    /* "off": a browser tab where the dossier workflow is not on. The item
       must still carry the posting id the morning page matches rows by. */
    for (const helper of ["up", "down", "off"]) {
      const t = await mountApp({ rows, helper, config: helper === "off" ? { jobBoredRuntime: "", roleWorkflowEnabled: false } : {} });
      const items = t.w.JobBoredInbox.getState().items;
      assert.deepEqual(Array.from(items, (i) => i.kind), ["follow-up"], `helper ${helper}: the provider holds the follow-up`);
      assert.deepEqual({ ...t.w.JobBoredMorning.readyKeys() }, { 0: true }, `helper ${helper}: the row is matched and owned by Ready`);
      const cards = t.env.document.querySelectorAll('[data-morning-card][data-morning-role="0"]');
      assert.equal(cards.length, 1, `helper ${helper}: drawn once on the page`);
      assert.equal(cards[0].getAttribute("data-morning-owner"), "ready");
      assert.equal(t.q('[data-region="today"] [data-today-key="0"]'), null, `helper ${helper}: not in Needs you today`);
    }
  });
});

describe("W1-INT · Sol F2: Today's Done saves the role it was drawn for", () => {
  const A = "https://jobs.example/alpha";
  const B = "https://jobs.example/beta";

  async function mountToday() {
    const env = createBoardEnv({ html: "" });
    const now = env.window.Date.now();
    const due = (link, title, company) => pipelineRow({ title, company, link, status: "Applied",
      appliedDate: day(now - 12 * 86400000), followUpDate: day(now - 2 * 86400000) });
    // No inbox: Today owns its follow-ups, as in a browser without the scripts.
    const t = await mountApp({ rows: [due(A, "Alpha Engineer", "Acme"), due(B, "Beta Engineer", "Globex")], skip: ["inbox-data.js", "inbox-controls.js"] });
    const done = () => t.q('[data-region="today"] [data-today-action="done"][data-today-key="0"]');
    return { ...t, done, due, now };
  }

  function writeRequests(fake) {
    return fake.requests.filter((r) => r.method !== "GET");
  }

  it("one tap is ONE intent with both cells and the drawn role's jobRef, and one verified save", async () => {
    const t = await mountToday();
    const seen = [];
    t.w.addEventListener("jb:role:writeback", (e) => seen.push(e.detail));
    t.done().click();
    await settle(t.env);
    assert.equal(seen.length, 1, "one intent");
    assert.deepEqual(Object.keys(seen[0].fields).sort(), ["followupAt", "heardBack"]);
    assert.equal(seen[0].jobRef.key, "link::" + A, "the role the card was drawn for");
    assert.equal(writeRequests(t.fake).length, 1, "one write request for both cells");
    assert.equal(rowByLink(t.fake, A)[COL.lastHeardFrom], day(t.now));
    assert.equal(rowByLink(t.fake, A)[COL.followUpDate], day(t.now + 7 * 86400000));
  });

  it("a replacement row at the same index after a reload is never written: the drawn role gets the save", async () => {
    const t = await mountToday();
    const button = t.done();
    assert.ok(button, "Alpha's Done is drawn at index 0");
    // The Sheet is re-sorted and the rows reload before the tap lands: Beta now sits at index 0.
    const sheet = t.fake.rows("Pipeline");
    const [header, alpha, beta] = sheet;
    sheet.splice(0, sheet.length, header, beta, alpha);
    t.state.data = t.w.JobBoredApp.sheetsRead.parsePipelineCSV(sheet.map((r) => r.slice()));
    assert.equal(t.state.data[0].link, B, "index 0 names another role now");
    const betaBefore = rowByLink(t.fake, B).slice();
    button.click();
    await settle(t.env);
    assert.deepEqual(rowByLink(t.fake, B), betaBefore, "the replacement role is untouched");
    assert.equal(rowByLink(t.fake, A)[COL.followUpDate], day(t.now + 7 * 86400000), "the clicked role got the save");
    assert.equal(writeRequests(t.fake).length, 1, "one save");
  });

  it("when the drawn role left the Sheet, the tap is refused and nothing is written", async () => {
    const t = await mountToday();
    const button = t.done();
    const sheet = t.fake.rows("Pipeline");
    const [header, , beta] = sheet;
    sheet.splice(0, sheet.length, header, beta);
    t.state.data = t.w.JobBoredApp.sheetsRead.parsePipelineCSV(sheet.map((r) => r.slice()));
    /* Since W2 Sol B3 the page refuses at click time, before any intent:
       the drawn role's ref no longer resolves, so nothing reaches the writer. */
    const seen = [];
    t.w.addEventListener("jb:role:writeback", (e) => seen.push(e.detail));
    const betaBefore = rowByLink(t.fake, B).slice();
    button.click();
    await settle(t.env);
    assert.equal(seen.length, 0, "no write intent for a role that left the Sheet");
    assert.equal(writeRequests(t.fake).length, 0, "nothing written");
    assert.deepEqual(rowByLink(t.fake, B), betaBefore);
  });
});

describe("W1-INT · contract change 6: stage-move history fields", () => {
  const A = "https://jobs.example/alpha";

  /* workflow off: Pass is a verified Status save (writeColumn); on: it is a
     stage move that, with no adapter in the page, takes the Status-only fallback. */
  async function mountWrites({ history, workflow = false } = {}) {
    const t = await mountApp({
      rows: [pipelineRow({ title: "Alpha Engineer", company: "Acme", link: A, status: "Applied" })],
      skip: ["inbox-data.js", "inbox-controls.js", "pipeline-transition-adapter.js"],
      config: { roleWorkflowEnabled: workflow },
    });
    const calls = [];
    if (history === "present") {
      t.w.JobBoredHistory = {
        moveFields(o) {
          calls.push({ ...o });
          return { sheetId: o.sheetId, roleKey: o.roleKey, fromStageKey: o.fromStage, toStageKey: o.toStage, moveId: "mv-1", fromStage: "IGNORED" };
        },
      };
    } else if (history === "throws") {
      t.w.JobBoredHistory = { moveFields() { throw new Error("history broke"); } };
    }
    const succeeded = [];
    t.env.document.addEventListener("jb:write:succeeded", (e) => succeeded.push({ ...e.detail }));
    return { ...t, calls, succeeded };
  }

  it("Pass through the verified save carries moveFields, and the detail keeps its own fromStage/toStage", async () => {
    const t = await mountWrites({ history: "present" });
    const jobRef = t.w.JobBoredApp.sheetsWrite.jobRefAt(0);
    await t.w.JobBoredFlowing.writes.writePassed("0", true, jobRef);
    await settle(t.env);
    assert.equal(rowByLink(t.fake, A)[COL.status], "Passed");
    assert.equal(t.calls.length, 1);
    assert.deepEqual(t.calls[0], { sheetId: "sheet-int", roleKey: "link::" + A, fromStage: "applied", toStage: "passed", undoOf: undefined });
    const move = t.succeeded.find((d) => d.kind === "passed");
    assert.equal(move.moveId, "mv-1");
    assert.equal(move.roleKey, "link::" + A);
    assert.equal(move.toStageKey, "passed");
    assert.equal(move.fromStage, "applied", "the detail's own value wins over the extra");
  });

  it("the Status-only fallback move carries moveFields too", async () => {
    const t = await mountWrites({ history: "present", workflow: true });
    await t.w.JobBoredFlowing.writes.writePassed("0", true);
    await settle(t.env);
    assert.equal(rowByLink(t.fake, A)[COL.status], "Passed");
    const move = t.succeeded.find((d) => d.kind === "pipeline:move");
    assert.ok(move, "the fallback move succeeded");
    assert.equal(move.moveId, "mv-1");
    assert.equal(move.fromStage, undefined, "the detail keeps its own (absent) fromStage");
    assert.deepEqual(t.calls[0], { sheetId: "sheet-int", roleKey: "link::" + A, fromStage: "applied", toStage: "passed", undoOf: undefined });
  });

  it("with no history script, or one that throws, the save still lands and the event is unchanged", async () => {
    for (const history of ["absent", "throws"]) {
      const t = await mountWrites({ history });
      const jobRef = t.w.JobBoredApp.sheetsWrite.jobRefAt(0);
      await t.w.JobBoredFlowing.writes.writePassed("0", true, jobRef);
      await settle(t.env);
      assert.equal(rowByLink(t.fake, A)[COL.status], "Passed", history);
      const move = t.succeeded.find((d) => d.kind === "passed");
      assert.ok(move, history);
      assert.equal(move.moveId, undefined, history);
    }
  });

  it("a People save is not a stage move and carries no history fields", async () => {
    const t = await mountWrites({ history: "present" });
    const jobRef = t.w.JobBoredApp.sheetsWrite.jobRefAt(0);
    await t.w.JobBoredFlowing.writes.writeFields("0", { heardBack: "2026-12-11" }, jobRef);
    await settle(t.env);
    assert.equal(t.calls.length, 0);
    assert.equal(t.succeeded.find((d) => d.kind === "heardBack").moveId, undefined);
  });
});
