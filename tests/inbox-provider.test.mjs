/**
 * W1-PROV · inbox-data.js is the one provider of window.JobBoredInbox.
 *
 * Runs the real page scripts (stage registry, transition planner, workflow
 * outbox, fixture Sheet, verified save, transition adapter, Today and Dawn
 * rules) in one context, with a fake local helper answering
 * /api/workflow/*. Proves:
 *   - the provider passes the shared inbox contract (PLAN.md 4.1) in every
 *     state it can be in, including with the helper down;
 *   - Sol F10: Review on a prepared New role goes through the real adapter
 *     and outbox request path, reaches a terminal answer (no lock held
 *     twice), writes the Sheet once, and a second tap writes nothing;
 *   - D-1 / S-4: Approve on a form with no open questions records the
 *     form's permissions once and submits nothing; a form with open
 *     questions reads Review, records no permission and opens Application
 *     prep; neither opens the employer's page;
 *   - follow-ups and let-go are saved through the verified save and work
 *     with the helper down;
 *   - JBRoleWorkflow.request takes a fixed action id.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import vm from "node:vm";
import { INBOX_CHANGED_EVENT, assertInboxItem, assertInboxProvider, assertInboxState } from "./fixtures/inbox-contract.mjs";

const scripts = [
  "owner-records.js", "stage-registry.js", "pipeline-transitions.js", "role-workflow.js", "role-workflow-fixture.js",
  "sheets-writeback.js", "pipeline-transition-adapter.js", "dawn-data.js", "today-data.js", "inbox-data.js",
].map((name) => [name, readFileSync(new URL("../" + name, import.meta.url), "utf8")]);

const NORTHWIND = "https://example.invalid/jobs/preview-growth-analyst";
const CEDAR = "https://example.invalid/jobs/preview-revenue-operations";
const COLD = "https://example.invalid/jobs/preview-cold-application";
const DAY = 86400000;

function localDay(ms) {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function memory() {
  const items = new Map();
  return {
    get length() { return items.size; },
    key: (i) => Array.from(items.keys())[i] ?? null,
    getItem: (k) => (items.has(k) ? items.get(k) : null),
    setItem: (k, v) => items.set(k, String(v)),
    removeItem: (k) => items.delete(k),
  };
}

function serverItem(roleId, over = {}) {
  return {
    itemId: "application:" + roleId, roleId, title: "Growth Analyst", company: "Northwind Studio", url: NORTHWIND,
    state: "ready", phase: "checked", readiness: "application", problem: null,
    origin: "overnight", runId: "manual-1", preparedAt: "2026-12-11T08:00:00.000Z",
    fit: { backed: 4, gaps: 1, total: 5 },
    packet: { version: "pk-1", edited: false, files: [] },
    handoff: {
      status: "ready-for-review", version: "h-1", destination: NORTHWIND + "/applications/new",
      requiredGrants: ["profile", "answers", "files"], ownerDecisions: [],
    },
    approval: null, decision: null, intact: true,
    ...over,
  };
}

/** A checked form that still has a question only the owner can answer. */
function openQuestions(roleOf) {
  return [serverItem(roleOf(NORTHWIND), {
    handoff: { status: "ready-for-review", version: "h-1", destination: NORTHWIND, requiredGrants: ["profile"], ownerDecisions: [{ id: "q1" }] },
  })];
}

/** inbox-controls.js's slot: keeps the markup it writes, so a test can read what the page shows. */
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

function harness({ helper = "up", serverItems = null, controls = false } = {}) {
  const storage = memory();
  const events = [];
  const document = new EventTarget();
  document.hidden = false;
  /* The Google session: a token while signed in, "" after sign-out (auth-session.js clearSessionAuthState). */
  const auth = { token: "" };
  const slot = controls ? controlsSlot() : null;
  if (slot) {
    document.readyState = "complete";
    document.activeElement = null;
    document.querySelectorAll = (sel) => (sel === '[data-morning-slot="inbox-controls"]' ? [slot] : []);
  }
  const record = document.dispatchEvent.bind(document);
  document.dispatchEvent = (event) => { events.push({ type: event.type, detail: event.detail }); return record(event); };
  const net = { helper, actions: new Map(), posted: [], decisions: [], candidates: [], runs: [], sheetWrites: [], inboxGets: 0 };
  const opened = [];
  const windowOpens = [];
  let jobs = [];

  const host = {
    getAccessToken: () => auth.token, getPipelineData: () => jobs, showSheetAccessGate() {}, renderPipeline() {},
    showToast() {},
  };
  const json = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => body });
  const window = {
    document, CustomEvent, localStorage: storage, crypto: { randomUUID }, location: { hostname: "127.0.0.1" },
    setTimeout, clearTimeout,
    COMMAND_CENTER_CONFIG: { roleWorkflowEnabled: true, roleWorkflowFixture: true },
    JobBoredApp: {
      core: { host },
      pipelineController: {
        // What the page's controller does with a planned move: the loaded row follows the Sheet.
        applyPipelineCellPatches(jobKey, patches) {
          const job = jobs[Number(jobKey)];
          const field = { M: "status", N: "appliedDate", P: "followUpDate", R: "lastHeardFrom", W: "dismissedAt" };
          for (const p of patches || []) if (job && field[p.column]) job[field[p.column]] = p.value || null;
        },
      },
    },
    JobBored: { getPipelineJobs: () => jobs },
    JobBoredFlowing: { openRole: { set: (key) => opened.push(key) } },
    open: (...args) => { windowOpens.push(args); return null; },
    fetch: async (value, options = {}) => {
      const url = new URL(value);
      if (!url.pathname.startsWith("/api/workflow")) throw new Error("unexpected request " + url.href);
      if (net.helper === "down") throw new TypeError("Failed to fetch");
      const path = url.pathname.slice("/api/workflow".length);
      const method = options.method || "GET";
      const body = options.body ? JSON.parse(options.body) : null;
      if (path === "/inbox" && method === "GET") {
        net.inboxGets += 1;
        if (net.holdInbox) await net.holdInbox;
        if (net.helper === "broken") return json(500, { error: "The workflow store is locked.", code: "store_locked" });
        return json(200, {
          contract: "job-bored-inbox.v1", generatedAt: "2026-12-11T09:00:00.000Z", sheetId: url.searchParams.get("sheetId"),
          items: net.items, run: { active: null, last: net.lastRun || null },
        });
      }
      if (path === "/inbox/decisions") { net.decisions.push(body); return json(200, { decision: body.decision === "restored" ? null : body }); }
      if (path === "/actions") {
        net.posted.push(body);
        if (net.actionReply) {
          const custom = await net.actionReply(body);
          if (custom) return custom;
        }
        net.actions.set(body.actionId, body);
        /* Like the helper: a recorded approval shows on the inbox item. */
        if (body.type === "approval") {
          for (const entry of net.items || []) {
            if (entry.roleId === body.roleId && entry.handoff?.version === body.input?.version) {
              entry.state = "approved";
              entry.approval = { version: body.input.version, approvedAt: "2026-12-11T09:30:00.000Z" };
            }
          }
        }
        return json(200, { role: { roleId: body.roleId, jobs: {} } });
      }
      if (path.startsWith("/roles")) return json(200, { roles: [] });
      if (path === "/autopilot/runs" && method === "GET") {
        net.runReads = (net.runReads || 0) + 1;
        return json(200, { runs: net.lastRun ? [{ id: net.lastRun.id }] : [] });
      }
      if (path.startsWith("/autopilot/runs/") && method === "GET") {
        net.runReads = (net.runReads || 0) + 1;
        return json(200, { run: net.lastRun, roles: [], events: net.runEvents || [] });
      }
      if (path === "/autopilot/candidates") { net.candidates.push(body); return json(200, { stored: body.rows.length, receivedAt: "2026-12-11T09:00:00.000Z" }); }
      if (path === "/autopilot/runs" && method === "POST") {
        net.runs.push(body);
        return json(201, { run: { id: "manual-x", state: "running", found: 2, researched: 0, drafted: 0, message: "Working on 2 roles." } });
      }
      if (path === "/autopilot/settings") return json(200, { settings: { nightly: body ? !!body.nightly : false } });
      return json(404, {});
    },
  };
  const context = vm.createContext({ window, document, CustomEvent, URL, URLSearchParams, console, setTimeout, clearTimeout });
  for (const [name, source] of scripts) vm.runInContext(source, context, { filename: name });
  if (slot) vm.runInContext(readFileSync(new URL("../inbox-controls.js", import.meta.url), "utf8"), context, { filename: "inbox-controls.js" });

  const fixture = window.JBRoleWorkflowFixture;
  const writer = window.JobBoredApp.sheetsWrite;
  const sheetKey = "jobBored:fixtureSheet:" + fixture.sheetId;
  const send = fixture.fetch;
  fixture.fetch = async (url, options) => {
    const body = options?.body ? JSON.parse(options.body) : null;
    if (body?.requests?.some((r) => r.updateCells) || /values:batchUpdate$/.test(new URL(url).pathname) ||
        (options?.method === "PUT")) net.sheetWrites.push({ url, body });
    return send(url, options);
  };
  const sheet = () => JSON.parse(storage.getItem(sheetKey));
  const pipeline = () => sheet().tabs.Pipeline;

  async function load(edit) {
    fixture.rows("Pipeline");
    if (!storage.getItem(sheetKey)) {
      await send(`https://sheets.googleapis.com/v4/spreadsheets/${fixture.sheetId}/values/Pipeline!O2`, {
        method: "PUT", body: JSON.stringify({ values: [[""]] }),
      });
    }
    if (edit) {
      const state = sheet();
      edit(state.tabs.Pipeline);
      storage.setItem(sheetKey, JSON.stringify(state));
    }
    const cell = (v) => (v == null || String(v).trim() === "" ? null : String(v));
    jobs = fixture.rows("Pipeline").slice(1).map((row, index) => ({
      _rawIndex: index, dateFoundRaw: row[0], title: row[1], company: row[2], location: cell(row[3]), link: row[4],
      source: cell(row[5]), fitScore: Number(row[7]) || null, status: cell(row[12]), appliedDate: cell(row[13]),
      followUpDate: cell(row[15]), lastHeardFrom: cell(row[17]), responseFlag: cell(row[18]),
      favorite: row[21] === "★", dismissedAt: cell(row[22]),
    }));
    await writer.hydrateWorkflowRoleIds(jobs, fixture.sheetId);
    const roleOf = (link) => window.JBRoleWorkflow.roleIdFor({ link });
    net.items = serverItems ? serverItems(roleOf) : [serverItem(roleOf(NORTHWIND))];
    // The loader names the Sheet it read (sheets-read-load.js recordLoadSuccess).
    document.dispatchEvent(new CustomEvent("jb:data:loaded", { detail: { sheetId: fixture.sheetId } }));
    await window.JobBoredInbox.refresh();
    return jobs;
  }

  const outbox = () => Array.from({ length: storage.length }, (_, i) => storage.key(i))
    .filter((k) => k.startsWith("jobBored:workflowAction:v1:")).map((k) => JSON.parse(storage.getItem(k)));
  const inbox = () => window.JobBoredInbox;
  const item = (prefix) => inbox().getState().items.find((it) => it.id.startsWith(prefix));
  const moves = () => net.sheetWrites.filter((w) => w.body?.requests?.some((r) => r.updateCells));
  return {
    window, document, events, net, opened, windowOpens, writer, fixture, load, pipeline, outbox, inbox, item, moves, storage, auth, slot,
    jobs: () => jobs,
    /** What endSessionLocally (auth-session.js) does, in its order: the token goes, the rows go, the inbox resets. */
    signOut() {
      auth.token = "";
      jobs = [];
      window.JobBoredApp.sheetsWrite.endWorkflowSession();
      window.JBRoleWorkflow.endSession();
      window.JobBoredInbox.clearPrivateState();
      window.JobBoredApp.sheetsWrite.clearWriteIncidents();
    },
  };
}

/** A role gone cold: applied 40 days ago, no reply, no follow-up date. */
function addColdRow(rows) {
  const row = Array(26).fill("");
  Object.assign(row, { 0: localDay(Date.now() - 50 * DAY), 1: "Data Lead", 2: "Quiet Harbor", 4: COLD,
    5: "Preview board", 7: "7.5", 12: "Applied", 13: localDay(Date.now() - 40 * DAY) });
  rows.push(row);
}

/** Within a bounded time, or fail: a deadlock shows up as a timeout here. */
function settles(promise, ms = 4000, what = "the action") {
  let timer;
  return Promise.race([
    promise.finally(() => clearTimeout(timer)),
    new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`${what} never reached a result`)), ms); }),
  ]);
}

describe("W1-PROV · the provider passes the inbox contract", () => {
  it("registers window.JobBoredInbox and its state passes assertInboxProvider before and after loading", async () => {
    const h = harness();
    assert.ok(h.inbox(), "inbox-data.js registers the provider");
    assertInboxProvider(h.inbox());
    await h.load(addColdRow);
    assertInboxProvider(h.inbox());
    const state = h.inbox().getState();
    assert.equal(state.status, "ready");
    assert.equal(state.applications, "ok");
    const kinds = [...state.items.map((it) => it.kind)].sort();
    assert.deepEqual(kinds, ["application", "follow-up", "let-go"], "one item of each kind");
    for (const it of state.items) assert.equal(it.sends, false);
    assert.ok(h.events.some((e) => e.type === INBOX_CHANGED_EVENT), "jb:inbox:changed is fired");
  });

  it("D-1: a ready application with open questions reads Review, says what it does, and offers Edit on the drafts tab", async () => {
    const h = harness({ serverItems: openQuestions });
    await h.load();
    const app = h.item("application:");
    assert.equal(app.approveLabel, "Review");
    assert.deepEqual([...app.verbs], ["approve", "edit", "skip"]);
    assert.equal(app.editTab, "drafts");
    assert.match(app.approveEffect, /Application prep/);
    assert.match(app.approveEffect, /give permission yourself/);
    assert.match(app.approveEffect, /Nothing is sent to the employer/);
    assert.equal(app.detail, "Your résumé backs 4 of 5 requirements; 1 gap to address.");
    assert.ok(app.jobRef && app.jobRef.key, "the item carries the jobRef captured when it was built");
  });

  it("every server state maps to a contract item (working, failed, approved, skipped, documents, researched)", async () => {
    const h = harness({
      serverItems: (roleOf) => [
        serverItem(roleOf(NORTHWIND), { state: "failed", readiness: null, problem: { code: "draft_failed", message: "JobBored could not create the PDF files. Details are in the log.", step: "draft" } }),
        serverItem(roleOf(CEDAR), { title: "Revenue Operations Lead", company: "Cedar Relay", state: "skipped", decision: { decision: "skipped", basis: "", decidedAt: "2026-12-11T08:00:00.000Z" } }),
        serverItem(roleOf("https://example.invalid/jobs/preview-market-operations"), { title: "Market Operations Manager", company: "Harbor Array", readiness: "documents" }),
      ],
    });
    await h.load();
    assertInboxState(h.inbox().getState());
    const [failed, skipped, documents] = ["application:posting:" + NORTHWIND, "application:posting:" + CEDAR, "application:posting:https://example.invalid/jobs/preview-market-operations"]
      .map((id) => h.inbox().getState().items.find((it) => it.id === id));
    assert.equal(failed.state, "failed");
    assert.equal(failed.failure, "JobBored could not create the PDF files. Details are in the log.");
    assert.ok(!failed.verbs.includes("approve"), "a failed item is never approvable");
    assert.equal(skipped.state, "skipped");
    assert.deepEqual([...skipped.verbs], ["restore"]);
    assert.equal(documents.approveLabel, "Use these documents");
  });

  it("with the helper down: applications unavailable with a plain reason, people kinds still listed", async () => {
    const h = harness({ helper: "down" });
    await h.load(addColdRow);
    assertInboxProvider(h.inbox());
    const state = h.inbox().getState();
    assert.equal(state.status, "ready");
    assert.equal(state.applications, "unavailable");
    assert.match(state.reason, /local helper is not running/);
    assert.deepEqual([...state.items.map((it) => it.kind)].sort(), ["follow-up", "let-go"]);
  });

  it("a helper that answers an error is failed, not unavailable, and says why", async () => {
    const h = harness({ helper: "broken" });
    await h.load();
    assertInboxProvider(h.inbox());
    const state = h.inbox().getState();
    assert.equal(state.applications, "failed");
    assert.match(state.reason, /The workflow store is locked/);
  });

  it("sends the row list for the unattended run once per change", async () => {
    const h = harness();
    await h.load();
    assert.equal(h.net.candidates.length, 1);
    const rows = h.net.candidates[0].rows;
    assert.ok(rows.some((r) => r.url === NORTHWIND && r.stage === "New" && r.fitScore === 9.1));
    await h.inbox().refresh();
    assert.equal(h.net.candidates.length, 1, "an unchanged list is not sent again");
  });
});

describe("W1-PROV · Sol F10: one lock owner, through the real adapter and request path", () => {
  it("Review on a prepared New role reaches a terminal result, writes the Sheet once, and a second tap writes nothing", async () => {
    const h = harness();
    await h.load();
    const app = h.item("application:");
    const roleId = app.roleId;

    const first = await settles(h.inbox().act(app.id, "approve"), 4000, "Review");
    assert.equal(first.ok, true, first.reason);
    assert.equal(h.moves().length, 1, "one stage-move write");
    assert.equal(h.pipeline()[1][12], "Researching", "the Sheet row moved New -> Researching");
    const transitions = [...h.net.actions.values()].filter((a) => a.roleId === roleId && a.type === "transition");
    assert.equal(transitions.length, 1, "the workflow heard of the move once, through the outbox request path");
    assert.deepEqual(h.outbox(), [], "nothing left waiting in the outbox");

    const second = await settles(h.inbox().act(app.id, "approve"), 4000, "the second Review");
    assert.equal(second.ok, true);
    assert.equal(h.moves().length, 1, "a second tap does not repeat the write");
    assert.equal([...h.net.actions.values()].filter((a) => a.type === "transition").length, 1);
  });

  it("two taps at once, and Approve with Edit at once, write once: one flight per role", async () => {
    const h = harness();
    await h.load();
    const app = h.item("application:");
    const [a, b] = await settles(Promise.all([h.inbox().act(app.id, "approve"), h.inbox().act(app.id, "approve")]));
    assert.equal(a.ok, true);
    assert.equal(b.ok, true);
    assert.equal(h.moves().length, 1, "the repeated tap joined the first");

    const h2 = harness();
    await h2.load();
    const app2 = h2.item("application:");
    const [review, edit] = await settles(Promise.all([h2.inbox().act(app2.id, "approve"), h2.inbox().act(app2.id, "edit")]));
    assert.equal(review.ok, true);
    assert.equal(edit.ok, false);
    assert.match(edit.reason, /Still saving/);
    assert.equal(h2.moves().length, 1);
  });

  it("D-1 / S-4: Review (open questions) records no permission, opens Application prep, and never opens the employer's page", async () => {
    const h = harness({ serverItems: openQuestions });
    await h.load();
    const app = h.item("application:");
    const result = await settles(h.inbox().act(app.id, "approve"));
    assert.equal(result.ok, true);
    assert.match(result.message, /Application prep/);
    await new Promise((resolve) => setTimeout(resolve, 5));
    const types = [...h.net.actions.values()].map((a) => a.type);
    assert.ok(!types.includes("approval"), "no approval is sent while the form has open questions");
    assert.ok(!h.net.decisions.some((d) => d.decision === "approved"), "no decision is recorded either");
    assert.deepEqual(h.windowOpens, [], "no window is opened");
    assert.deepEqual(h.opened, ["0"], "the dossier opens on the role's row");
    const show = h.events.find((e) => e.type === "jb:role:action");
    assert.deepEqual({ ...show.detail }, { action: "show-tab", tab: "application", jobKey: "0" });
  });

  it("Edit opens the drafts tab after the same one move", async () => {
    const h = harness();
    await h.load();
    const app = h.item("application:");
    const result = await settles(h.inbox().act(app.id, "edit"));
    assert.equal(result.ok, true);
    await new Promise((resolve) => setTimeout(resolve, 5));
    assert.equal(h.moves().length, 1);
    assert.equal(h.events.find((e) => e.type === "jb:role:action").detail.tab, "drafts");
  });

  it("a refused move is a terminal failure with the planner's reason, and nothing is opened", async () => {
    const h = harness();
    await h.load();
    const app = h.item("application:");
    // Someone moved the row on in the Sheet after the page loaded.
    const state = JSON.parse(h.storage.getItem("jobBored:fixtureSheet:" + h.fixture.sheetId));
    state.tabs.Pipeline[1][12] = "Applied";
    h.storage.setItem("jobBored:fixtureSheet:" + h.fixture.sheetId, JSON.stringify(state));
    const result = await settles(h.inbox().act(app.id, "approve"));
    assert.equal(result.ok, false);
    assert.match(result.reason, /stage changed in the Sheet/);
    assert.deepEqual(h.opened, []);
  });

  it("Skip and Restore of an application are decisions on the helper, with no Sheet write", async () => {
    const h = harness();
    await h.load();
    const app = h.item("application:");
    const skip = await h.inbox().act(app.id, "skip");
    assert.equal(skip.ok, true);
    assert.deepEqual(h.net.decisions.map((d) => [d.itemId, d.decision]), [[app.id, "skipped"]]);
    assert.equal(h.net.sheetWrites.length, 0);
  });

  it("Use these documents records the packet version as the basis and sends no approval", async () => {
    const h = harness({ serverItems: (roleOf) => [serverItem(roleOf(NORTHWIND), { readiness: "documents" })] });
    await h.load();
    const app = h.item("application:");
    const result = await settles(h.inbox().act(app.id, "approve"));
    assert.equal(result.ok, true, result.reason);
    assert.deepEqual(h.net.decisions.map((d) => [d.decision, d.basis]), [["approved", "pk-1"]]);
    assert.ok(![...h.net.actions.values()].some((a) => a.type === "approval"));
    assert.equal(h.moves().length, 1);
  });
});

describe("W1-PROV · JBRoleWorkflow.request takes a fixed action id", () => {
  it("the outbox and the helper see one action under the caller's id, however often it is asked", async () => {
    const h = harness();
    const jobs = await h.load();
    const wf = h.window.JBRoleWorkflow;
    // Approval is only valid at Researching; the id rule does not depend on it.
    const id = "inbox-approve-0123456789abcdef0123456789abcdef";
    const a = await wf.request(jobs[2], "approval", { version: "h-1" }, { actionId: id });
    const b = await wf.request(jobs[2], "approval", { version: "h-1" }, { actionId: id });
    assert.equal(a.ok, true);
    assert.equal(b.ok, true);
    await wf.sync();
    const sent = h.net.posted.filter((x) => x.type === "approval");
    assert.ok(sent.length >= 1);
    assert.ok(sent.every((x) => x.actionId === id), "every send carries the fixed id, so the helper answers duplicate");
    assert.equal(new Set(sent.map((x) => x.actionId)).size, 1);
    const bad = await wf.request(jobs[2], "approval", { version: "h-1" }, { actionId: "../../etc" });
    assert.equal(bad.code, "bad_action_id");
  });
});

describe("W1-PROV · follow-ups and let-go through the verified save", () => {
  it("Done makes one verified save of Last contact and Follow-up Date, with the helper down", async () => {
    const h = harness({ helper: "down" });
    await h.load();
    const item = h.item("follow-up:");
    assert.equal(item.approveLabel, "Done");
    assert.match(item.approveEffect, /last contact/);
    const result = await h.inbox().act(item.id, "approve");
    assert.equal(result.ok, true, result.reason);
    const writes = h.net.sheetWrites.filter((w) => /values:batchUpdate$/.test(new URL(w.url).pathname));
    assert.equal(writes.length, 1, "one verified save");
    assert.equal(writes[0].body.includeValuesInResponse, true, "the save reads its row back");
    const row = h.pipeline()[4];
    assert.equal(row[17], localDay(Date.now()));
    assert.equal(row[15], localDay(Date.now() + 7 * DAY));
    const again = await h.inbox().act(item.id, "approve");
    assert.equal(h.net.sheetWrites.filter((w) => /values:batchUpdate$/.test(new URL(w.url).pathname)).length, 1, "no second save");
    assert.notEqual(again.ok, undefined);
  });

  it("a follow-up date changed in the Sheet refuses the save with the Sheet's reason", async () => {
    const h = harness();
    await h.load();
    const item = h.item("follow-up:");
    const key = "jobBored:fixtureSheet:" + h.fixture.sheetId;
    const state = JSON.parse(h.storage.getItem(key));
    state.tabs.Pipeline[4][15] = "2030-01-01";
    h.storage.setItem(key, JSON.stringify(state));
    const result = await h.inbox().act(item.id, "approve");
    assert.equal(result.ok, false);
    assert.match(result.reason, /changed in your Sheet/);
    assert.equal(h.pipeline()[4][15], "2030-01-01");
  });

  it("autopilot-w1-train-B9: a Last contact changed in the Sheet refuses Done, so newer contact history is kept", async () => {
    const h = harness();
    await h.load();
    const item = h.item("follow-up:");
    const key = "jobBored:fixtureSheet:" + h.fixture.sheetId;
    const state = JSON.parse(h.storage.getItem(key));
    state.tabs.Pipeline[4][17] = "2026-12-15"; // a newer Last contact, written elsewhere after the page loaded
    h.storage.setItem(key, JSON.stringify(state));
    const result = await h.inbox().act(item.id, "approve");
    assert.equal(result.ok, false);
    assert.match(result.reason, /changed in your Sheet/);
    assert.equal(h.pipeline()[4][17], "2026-12-15", "the newer Last contact is kept");
    assert.equal(h.net.sheetWrites.filter((w) => /values:batchUpdate$/.test(new URL(w.url).pathname)).length, 0, "nothing was written");
  });

  it("Skip hides a person item for today on this device and writes nothing; Restore brings it back", async () => {
    const h = harness();
    await h.load();
    const item = h.item("follow-up:");
    const skipped = await h.inbox().act(item.id, "skip");
    assert.equal(skipped.ok, true);
    assert.equal(h.item("follow-up:").state, "skipped");
    assert.deepEqual([...h.item("follow-up:").verbs], ["restore"]);
    assert.equal(h.net.sheetWrites.length, 0);
    const stored = JSON.parse(h.storage.getItem("jobBored:inbox:skip:v1:" + h.fixture.sheetId));
    assert.equal(stored.days[item.id], localDay(Date.now()));
    assert.equal(stored.owner, h.window.JobBoredOwner.current(), "kept for whoever skipped it (WAVE8)");
    await h.inbox().act(item.id, "restore");
    assert.equal(h.item("follow-up:").state, "ready");
  });

  it("Let it go moves the cold role to Passed with an Undo, and refuses when the row gained a follow-up date", async () => {
    const h = harness({ helper: "down" });
    await h.load(addColdRow);
    const item = h.item("let-go:");
    assert.equal(item.approveLabel, "Let it go");
    const result = await settles(h.inbox().act(item.id, "approve"));
    assert.equal(result.ok, true, result.reason);
    const row = h.pipeline().find((r) => r[4] === COLD);
    assert.equal(row[12], "Passed");
    assert.equal(typeof result.undo, "function");

    const h2 = harness({ helper: "down" });
    await h2.load(addColdRow);
    const item2 = h2.item("let-go:");
    const key = "jobBored:fixtureSheet:" + h2.fixture.sheetId;
    const state = JSON.parse(h2.storage.getItem(key));
    state.tabs.Pipeline.find((r) => r[4] === COLD)[15] = localDay(Date.now() + 3 * DAY);
    h2.storage.setItem(key, JSON.stringify(state));
    const refused = await h2.inbox().act(item2.id, "approve");
    assert.equal(refused.ok, false);
    assert.match(refused.reason, /follow-up date in your Sheet now/);
    assert.equal(h2.pipeline().find((r) => r[4] === COLD)[12], "Applied");
  });
});

describe("W1-PROV · run controls data", () => {
  it("Prepare now sends the rows, then starts one manual run for this Sheet", async () => {
    const h = harness();
    await h.load();
    const result = await h.inbox().runs.prepareNow();
    assert.equal(result.ok, true, result.reason);
    assert.deepEqual(h.net.runs, [{ trigger: "manual", sheetId: h.fixture.sheetId }]);
    assert.ok(h.net.candidates.length >= 2, "the rows are sent first, even if unchanged");
  });

  it("with the helper down Prepare now is refused in plain words and starts nothing", async () => {
    const h = harness({ helper: "down" });
    await h.load();
    assert.equal(h.inbox().runs.available(), false);
    const result = await h.inbox().runs.prepareNow();
    assert.equal(result.ok, false);
    assert.match(result.reason, /local helper is not running/);
    assert.deepEqual(h.net.runs, []);
  });
});

describe("W1-N · decision D-1: one-tap Approve on a form with no open questions", () => {
  const APPROVE_EFFECT = "Approve lets a helper you start fill in this form with your profile, answers and files. It stops before Submit.";
  const approvals = (h) => h.net.posted.filter((a) => a.type === "approval");
  /* Every action type that could start filling or sending a form; Approve may
     record permissions, never start one of these. */
  const SENDING = ["applying", "receipt", "recorded"];

  it("the provider holds no D-1 switch any more: the confirmed behaviour is the only one", () => {
    const source = scripts.find(([name]) => name === "inbox-data.js")[1];
    assert.ok(!/APPROVE_RECORDS_PERMISSIONS/.test(source), "the decision constant is gone");
  });

  it("the button reads Approve with the confirmed effect sentence, and the card sends nothing", async () => {
    const h = harness();
    await h.load();
    assertInboxProvider(h.inbox());
    const app = h.item("application:");
    assert.equal(app.approveLabel, "Approve");
    assert.deepEqual([...app.verbs], ["approve", "edit", "skip"]);
    assert.equal(app.editTab, "drafts");
    assert.ok(app.approveEffect.startsWith(APPROVE_EFFECT), app.approveEffect);
    assert.match(app.approveEffect, /Researching in your Sheet/);
    assert.match(app.approveEffect, /Nothing is sent to the employer/);
    assert.equal(app.sends, false);
  });

  it("Approve moves the role once, records the form's permissions once under a fixed id, and submits nothing", async () => {
    const h = harness();
    await h.load();
    const app = h.item("application:");
    const first = await settles(h.inbox().act(app.id, "approve"), 4000, "Approve");
    assert.equal(first.ok, true, first.reason);
    assert.match(first.message, /stops before Submit/);
    assert.match(first.message, /Nothing was sent/);
    await h.window.JBRoleWorkflow.sync();
    assert.equal(h.moves().length, 1, "one stage-move write");
    assert.equal(h.pipeline()[1][12], "Researching", "the role moved forward");
    const sent = approvals(h);
    assert.ok(sent.length >= 1, "the approval reached the helper");
    assert.equal(new Set(sent.map((a) => a.actionId)).size, 1, "one action id");
    assert.match(sent[0].actionId, /^inbox-approve-[0-9a-f]{32}$/);
    assert.deepEqual({ version: sent[0].input.version, grants: [...sent[0].input.grants] }, { version: "h-1", grants: ["profile", "answers", "files"] });
    /* W1 B4: the role the card showed travels with the approval. */
    assert.deepEqual({ ...sent[0].input.identity }, { title: "Growth Analyst", company: "Northwind Studio", url: NORTHWIND });

    const second = await settles(h.inbox().act(app.id, "approve"), 4000, "the second Approve");
    assert.equal(second.ok, true);
    await h.window.JBRoleWorkflow.sync();
    assert.equal(new Set(approvals(h).map((a) => a.actionId)).size, 1, "a second tap records nothing new");
    assert.equal(h.moves().length, 1);

    // Nothing is submitted to an employer: no form-filling or sending action left the page,
    // no window opened, and the only network the page touched is the local helper (the fake
    // fetch throws on any other host) and the fixture Sheet.
    const types = [...h.net.actions.values()].map((a) => a.type);
    for (const type of SENDING) assert.ok(!types.includes(type), `Approve sent no "${type}" action`);
    assert.deepEqual(h.windowOpens, [], "S-4: the employer's page is never opened");
    assert.equal(h.pipeline()[1][13] || "", "", "no Applied date was written");
    assert.notEqual(h.pipeline()[1][12], "Applied", "the role is not marked Applied");
  });

  it("a form with open questions still reads Review, opens Application prep and records nothing", async () => {
    const h = harness({ serverItems: openQuestions });
    await h.load();
    const app = h.item("application:");
    assert.equal(app.approveLabel, "Review");
    assert.ok(!app.approveEffect.includes(APPROVE_EFFECT), "the one-tap sentence is not shown when the owner must answer first");
    const result = await settles(h.inbox().act(app.id, "approve"));
    assert.equal(result.ok, true, result.reason);
    await h.window.JBRoleWorkflow.sync();
    assert.deepEqual(approvals(h), [], "no approval reaches the helper");
    await new Promise((resolve) => setTimeout(resolve, 5));
    assert.equal(h.events.find((e) => e.type === "jb:role:action").detail.tab, "application");
    assert.deepEqual(h.windowOpens, []);
  });
});

describe("autopilot-w1-train-B4 · a card is one Sheet row, and its approval is that row's", () => {
  /** Alpha and Beta: two Researching rows that share Northwind's posting link. */
  function sharedLink(rows) {
    rows[1][1] = "Alpha Analyst";
    rows[1][12] = "Researching";
    const beta = rows[1].slice();
    beta[1] = "Beta Analyst";
    beta[2] = "Beta Company";
    rows.push(beta);
  }

  it("two rows sharing a link: no one-tap action, the card says why, and nothing is posted", async () => {
    const h = harness({ serverItems: (roleOf) => [serverItem(roleOf(NORTHWIND), { title: "Beta Analyst", company: "Beta Company" })] });
    await h.load(sharedLink);
    assertInboxState(h.inbox().getState());
    const app = h.item("application:");
    assert.ok(app, "the prepared role is still listed");
    assert.ok(!app.verbs.includes("approve"), `no one-tap approval: ${app.verbs.join(", ")}`);
    assert.equal(app.state, "failed");
    assert.match(app.failure, /share this posting link/);
    assert.equal(app.jobRef, undefined, "the card holds no row it cannot tell apart");
    const result = await h.inbox().act(app.id, "approve");
    assert.equal(result.ok, false);
    await h.window.JBRoleWorkflow.sync();
    assert.deepEqual(h.net.posted.filter((a) => a.type === "approval" || a.type === "transition"), [], "nothing reached the helper");
    assert.equal(h.moves().length, 0, "nothing was written to the Sheet");
  });

  /* Sol round 2: with ONE row left on the shared link, the card paired by posting id alone: it showed Alpha
     and posted Alpha's snapshot with the handoff prepared for Beta, and answered Approved. */
  it("Sol's case: one row left on the link reads Alpha while Beta's handoff is prepared: no Approve, nothing posted", async () => {
    const h = harness({ serverItems: (roleOf) => [serverItem(roleOf(NORTHWIND), {
      title: "Beta Analyst", company: "Beta Company",
      handoff: { status: "ready-for-review", version: "h-beta", destination: NORTHWIND, requiredGrants: ["profile"], ownerDecisions: [] },
    })] });
    await h.load((rows) => { rows[1][1] = "Alpha Analyst"; rows[1][12] = "Researching"; });
    assertInboxState(h.inbox().getState());
    const app = h.item("application:");
    assert.ok(app, "the prepared role is still listed");
    assert.ok(!app.verbs.includes("approve"), `no Approve for a card whose row is another role: ${app.verbs.join(", ")}`);
    assert.equal(app.jobRef, undefined, "the card holds no row");
    assert.match(app.failure, /Alpha Analyst/);
    assert.match(app.failure, /Beta Analyst/);
    const result = await h.inbox().act(app.id, "approve");
    assert.equal(result.ok, false);
    await h.window.JBRoleWorkflow.sync();
    assert.deepEqual(h.net.posted.filter((a) => a.type === "approval"), [], "no approval reached the helper");
    assert.equal(h.moves().length, 0, "nothing was written to the Sheet");
  });

  it("a prepared role whose company differs from the row is not paired either (Link and Title alone are not enough)", async () => {
    const h = harness({ serverItems: (roleOf) => [serverItem(roleOf(NORTHWIND), { company: "Another Studio" })] });
    await h.load();
    const app = h.item("application:");
    assert.ok(!app.verbs.includes("approve"));
    assert.match(app.failure, /Another Studio/);
  });

  it("a matching row (case and edge spaces aside) carries its captured identity and the shown handoff in the approval", async () => {
    const h = harness({ serverItems: (roleOf) => [serverItem(roleOf(NORTHWIND), {
      title: " growth analyst", company: "NORTHWIND STUDIO ",
      handoff: { status: "ready-for-review", version: "h-1", attemptId: "attempt-7", destination: NORTHWIND, requiredGrants: ["profile"], ownerDecisions: [] },
    })] });
    await h.load();
    const app = h.item("application:");
    assert.equal(app.title, "Growth Analyst", "the card names the row it acts on");
    const result = await settles(h.inbox().act(app.id, "approve"), 4000, "Approve");
    assert.equal(result.ok, true, result.reason);
    await h.window.JBRoleWorkflow.sync();
    const [approval] = h.net.posted.filter((a) => a.type === "approval");
    assert.ok(approval, "the approval reached the helper");
    assert.equal(approval.role.title, "Growth Analyst");
    assert.equal(approval.role.company, "Northwind Studio");
    assert.deepEqual({ ...approval.input.identity }, { title: "Growth Analyst", company: "Northwind Studio", url: NORTHWIND });
    assert.equal(approval.input.version, "h-1");
    assert.equal(approval.input.attemptId, "attempt-7");
  });

  it("the row is renamed between drawing the card and the tap: nothing is posted for the old card", async () => {
    const h = harness();
    await h.load();
    const app = h.item("application:");
    // The Sheet changed under the card (another tab saved a new title); the inbox has not refreshed yet.
    h.jobs()[0].title = "Beta Analyst";
    const result = await settles(h.inbox().act(app.id, "approve"), 4000, "Approve");
    assert.equal(result.ok, false);
    await h.window.JBRoleWorkflow.sync();
    assert.deepEqual(h.net.posted.filter((a) => a.type === "approval"), []);
  });
});

describe("autopilot-w1-train-B8 · Approved only once the approval is recorded", () => {
  const approvals = (h) => h.net.posted.filter((a) => a.type === "approval");

  it("a queued approval reads Saving, not Approved; a later refusal replaces it with the failure, and a new tap is a new try", async () => {
    const h = harness();
    await h.load();
    const app = h.item("application:");
    /* The helper cannot be reached for the approval: it stays queued in this browser. */
    h.net.actionReply = async (body) => {
      if (body.type === "approval") throw new TypeError("Failed to fetch");
      return null;
    };
    const answer = await settles(h.inbox().act(app.id, "approve"), 4000, "Approve");
    assert.equal(answer.ok, true, answer.reason);
    assert.doesNotMatch(answer.message, /^Approved/, `not confirmed yet: ${answer.message}`);
    assert.match(answer.message, /Saving/);
    assert.equal(answer.pending, true);
    /* The helper refuses it. */
    h.net.actionReply = async (body) => (body.type === "approval"
      ? { ok: false, status: 409, json: async () => ({ error: "Review the current form and materials before approving.", code: "workflow_approval_blocked" }) }
      : null);
    await h.window.JBRoleWorkflow.sync();
    h.net.actionReply = null;
    await h.window.JBRoleWorkflow.sync();
    await h.inbox().refresh();
    const after = h.item("application:");
    assert.match(after.failure || "", /Review the current form and materials before approving/, "the refusal is shown");
    assert.ok(after.verbs.includes("approve"), "the owner can try again");
    const again = await settles(h.inbox().act(after.id, "approve"), 4000, "the second Approve");
    assert.equal(again.ok, true, again.reason);
    assert.match(again.message, /^Approved/, "the second try was recorded");
    assert.equal(approvals(h).length, 3, "the second tap posted again (the first try was posted twice: unreachable, then refused)");
  });

  it("an approval for a new Applying attempt gets a new action id, even with the same handoff version", async () => {
    let attempt = "attempt-1";
    const h = harness({ serverItems: (roleOf) => [serverItem(roleOf(NORTHWIND), {
      handoff: { status: "ready-for-review", version: "h-1", attemptId: attempt, destination: NORTHWIND, requiredGrants: ["profile"], ownerDecisions: [] },
    })] });
    await h.load();
    const first = await settles(h.inbox().act(h.item("application:").id, "approve"), 15000, "Approve");
    assert.equal(first.ok, true, first.reason);
    const [one] = approvals(h);
    /* The owner cancelled Applying; a new attempt composed the same handoff. */
    attempt = "attempt-2";
    h.net.items = [serverItem(h.window.JBRoleWorkflow.roleIdFor({ link: NORTHWIND }), {
      handoff: { status: "ready-for-review", version: "h-1", attemptId: attempt, destination: NORTHWIND, requiredGrants: ["profile"], ownerDecisions: [] },
    })];
    /* Sol round 2: a plain workflow refresh (no Sheet reload, which used to clear the cache and hide this). */
    h.document.dispatchEvent(new CustomEvent("jb:workflow:changed"));
    await h.inbox().refresh();
    assert.equal(h.item("application:").state, "ready", "the new attempt is waiting for approval");
    const second = await settles(h.inbox().act(h.item("application:").id, "approve"), 15000, "Approve again");
    assert.equal(second.ok, true, second.reason);
    const ids = approvals(h).map((a) => a.actionId);
    assert.equal(ids.length, 2, "the new attempt's approval was posted, not answered from the old success");
    assert.notEqual(ids[1], one.actionId, "bound to the attempt, not only the handoff");
    assert.equal(h.net.items[0].state, "approved", "the new attempt is recorded");
  });

  it("a new handoff version on the same attempt after a workflow refresh is a new approval too", async () => {
    const h = harness({ serverItems: (roleOf) => [serverItem(roleOf(NORTHWIND), {
      handoff: { status: "ready-for-review", version: "h-1", attemptId: "a-1", destination: NORTHWIND, requiredGrants: ["profile"], ownerDecisions: [] },
    })] });
    await h.load();
    const first = await settles(h.inbox().act(h.item("application:").id, "approve"), 15000, "Approve");
    assert.match(first.message, /^Approved/);
    h.net.items = [serverItem(h.window.JBRoleWorkflow.roleIdFor({ link: NORTHWIND }), {
      handoff: { status: "ready-for-review", version: "h-2", attemptId: "a-1", destination: NORTHWIND, requiredGrants: ["profile"], ownerDecisions: [] },
    })];
    h.document.dispatchEvent(new CustomEvent("jb:workflow:changed"));
    await h.inbox().refresh();
    const second = await settles(h.inbox().act(h.item("application:").id, "approve"), 15000, "Approve h-2");
    assert.equal(second.ok, true, second.reason);
    assert.deepEqual(approvals(h).map((a) => a.input.version), ["h-1", "h-2"]);
  });

  it("a repeated tap on the same recorded approval, after a workflow refresh, answers Approved without posting again", async () => {
    const h = harness({ serverItems: (roleOf) => [serverItem(roleOf(NORTHWIND), {
      handoff: { status: "ready-for-review", version: "h-1", attemptId: "a-1", destination: NORTHWIND, requiredGrants: ["profile"], ownerDecisions: [] },
    })] });
    await h.load();
    const id = h.item("application:").id;
    const first = await settles(h.inbox().act(id, "approve"), 15000, "Approve");
    assert.match(first.message, /^Approved/);
    h.document.dispatchEvent(new CustomEvent("jb:workflow:changed"));
    await h.inbox().refresh();
    assert.equal(h.item("application:").state, "approved");
    const again = await settles(h.inbox().act(id, "approve"), 15000, "the repeated tap");
    assert.match(again.message, /^Approved/);
    assert.equal(approvals(h).length, 1, "no second approval");
  });

  it("two taps in flight across a restart: the second attempt's tap is not answered by the first's success", async () => {
    let release;
    const h = harness({ serverItems: (roleOf) => [serverItem(roleOf(NORTHWIND), {
      handoff: { status: "ready-for-review", version: "h-1", attemptId: "a-1", destination: NORTHWIND, requiredGrants: ["profile"], ownerDecisions: [] },
    })] });
    await h.load();
    const id = h.item("application:").id;
    // The first approval is slow to reach the helper.
    const gate = new Promise((resolve) => { release = resolve; });
    h.net.actionReply = async (body) => { if (body.type === "approval" && body.input.attemptId === "a-1") await gate; return null; };
    const first = h.inbox().act(id, "approve");
    await new Promise((resolve) => setTimeout(resolve, 20));
    release();
    await settles(first, 15000, "the first Approve");
    // The owner cancelled Applying and restarted; the helper shows the new attempt.
    h.net.actionReply = null;
    h.net.items = [serverItem(h.window.JBRoleWorkflow.roleIdFor({ link: NORTHWIND }), {
      handoff: { status: "ready-for-review", version: "h-1", attemptId: "a-2", destination: NORTHWIND, requiredGrants: ["profile"], ownerDecisions: [] },
    })];
    h.document.dispatchEvent(new CustomEvent("jb:workflow:changed"));
    await h.inbox().refresh();
    const second = await settles(h.inbox().act(id, "approve"), 15000, "the second Approve");
    assert.equal(second.ok, true, second.reason);
    assert.deepEqual(approvals(h).map((a) => a.input.attemptId).filter((v, i, all) => all.indexOf(v) === i), ["a-1", "a-2"]);
    assert.equal(h.net.items[0].state, "approved");
  });
});

describe("autopilot-w1-train-B5 · nothing private survives sign-out", () => {
  it("clearPrivateState empties the inbox and its run, and a late answer from before is dropped", async () => {
    const h = harness();
    h.net.lastRun = { id: "manual-1", state: "finished", found: 1, researched: 1, drafted: 1, message: "1 ready for your approval." };
    await h.load();
    assert.ok(h.item("application:"), "a card before sign-out");
    assert.ok(h.inbox().getState().lastRun, "and a run");
    let release;
    h.net.holdInbox = new Promise((resolve) => { release = resolve; });
    const late = h.inbox().refresh();
    await new Promise((resolve) => setTimeout(resolve, 5));
    h.inbox().clearPrivateState();
    const cleared = h.inbox().getState();
    assertInboxState(cleared);
    assert.equal(cleared.items.length, 0, "no card after sign-out");
    assert.equal(cleared.lastRun, undefined, "no run after sign-out");
    assert.ok(h.events.some((e) => e.type === "jb:inbox:reset"), "the controls are told to close their log");
    h.net.holdInbox = null;
    release();
    await late;
    assert.equal(h.inbox().getState().items.length, 0, "the answer that was on its way is not shown");
    assert.equal(h.inbox().getState().lastRun, undefined);
  });

  const ROLE_TEXT = [/Growth Analyst/i, /Northwind/i, /Revenue Operations/i, /Cedar/i, /Data Lead/i, /Quiet Harbor/i,
    /preview-growth-analyst/, /preview-cold-application/, /secret run line/i];
  /** Every key this program writes in this browser: the inbox's own skips, the Sheet-save incidents, and an
   *  Approve tap the outbox is still holding (its action carries the row's Title and Company). */
  const ownedStorage = (h) => Array.from({ length: h.storage.length }, (_, i) => h.storage.key(i))
    .filter((k) => k.startsWith("jobBored:inbox:") || k.startsWith("jobBored:writeIncident:") ||
      k.startsWith("jobBored:workflowAction:v1:inbox-approve-"))
    .map((k) => k + "=" + h.storage.getItem(k)).join("\n");

  /* WAVE6 section 3: sign out with everything loaded, then fire every refresh path. */
  it("WAVE6: signed out with everything loaded, every refresh event and a late answer leave no role text on the page or in storage", async () => {
    const h = harness({ controls: true });
    h.auth.token = "signed-in-token";
    h.net.lastRun = { id: "manual-1", state: "finished", found: 1, researched: 1, drafted: 1, message: "Prepared Growth Analyst at Northwind Studio (secret run line)." };
    h.net.runEvents = [{ at: "2026-12-11T08:00:00.000Z", message: "Chose Growth Analyst at Northwind Studio (secret run line)." }];
    await h.load(addColdRow);
    await new Promise((resolve) => setTimeout(resolve, 5));
    assert.ok(h.item("application:"), "a card before sign-out");
    const letGo = h.item("let-go:");
    assert.ok(letGo, "a let-go item before sign-out");
    assert.equal((await h.inbox().act(letGo.id, "skip")).ok, true, "a skip is stored for today");
    assert.match(ownedStorage(h), /preview-cold-application/, "the skip holds the role's link before sign-out");
    // A save that landed on the wrong row, as the writer keeps it.
    h.storage.setItem("jobBored:writeIncident:v1", JSON.stringify([{ id: "wi-1", status: "open", sheetId: h.fixture.sheetId,
      intended: { title: "Growth Analyst", company: "Northwind Studio" }, landed: { row: 3, title: "Revenue Operations Lead", company: "Cedar Relay" },
      cells: [{ column: "O", wrote: "Call Friday" }] }]));
    // The owner opens the run log.
    h.slot.fire("click", { disabled: false, closest: () => ({ disabled: false, hasAttribute: (n) => n === "data-inbox-log-toggle", getAttribute: () => "" }) });
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.match(h.slot.innerHTML, /secret run line/, "the log and the run line show before sign-out");

    // A fetch is on its way when the owner signs out.
    let release;
    h.net.holdInbox = new Promise((resolve) => { release = resolve; });
    const late = h.inbox().refresh();
    await new Promise((resolve) => setTimeout(resolve, 5));
    h.signOut();
    const gets = h.net.inboxGets;
    const runReads = h.net.runReads || 0;
    for (const name of ["jb:inbox:changed", "jb:workflow:changed", "jb:data:loaded", "jb:write:succeeded"]) {
      h.document.dispatchEvent(new CustomEvent(name, { detail: { sheetId: h.fixture.sheetId } }));
    }
    h.net.holdInbox = null;
    release();
    await late;
    await h.inbox().refresh();
    await new Promise((resolve) => setTimeout(resolve, 30));

    const state = h.inbox().getState();
    assertInboxState(state);
    const shown = JSON.stringify(state) + "\n" + h.slot.innerHTML;
    for (const pattern of ROLE_TEXT) assert.doesNotMatch(shown, pattern, "the page shows no role text after sign-out");
    assert.equal(state.lastRun, undefined, "no run summary");
    const stored = ownedStorage(h);
    for (const pattern of ROLE_TEXT) assert.doesNotMatch(stored, pattern, "storage this program writes holds no role text");
    assert.equal(h.net.inboxGets, gets, "no inbox read while signed out");
    assert.equal(h.net.runReads || 0, runReads, "no run read while signed out");
    const after = h.events.slice(h.events.findIndex((e) => e.type === "jb:inbox:reset"));
    for (const pattern of ROLE_TEXT) assert.doesNotMatch(JSON.stringify(after.map((e) => e.detail)), pattern, "no event after sign-out carries role text");
  });

  /* Sol round 2's reproduction: zero loaded jobs, the configured Sheet still set, then a workflow refresh. */
  it("a jb:workflow:changed refresh after sign-out does not bring the run summary back, and run controls ask nothing", async () => {
    const h = harness();
    h.auth.token = "signed-in-token";
    h.net.lastRun = { id: "manual-1", state: "finished", found: 1, researched: 1, drafted: 1, message: "1 ready for your approval." };
    await h.load();
    assert.ok(h.inbox().getState().lastRun);
    h.signOut();
    const gets = h.net.inboxGets;
    h.document.dispatchEvent(new CustomEvent("jb:workflow:changed"));
    await new Promise((resolve) => setTimeout(resolve, 20));
    await h.inbox().refresh();
    assert.equal(h.inbox().getState().lastRun, undefined, "the private run summary stays gone");
    assert.equal(h.inbox().getState().items.length, 0);
    assert.equal(h.net.inboxGets, gets, "the configured Sheet id was not used for a read");
    const runs = h.net.runs.length;
    assert.equal((await h.inbox().runs.prepareNow()).ok, false);
    assert.equal((await h.inbox().runs.getRunLog()).ok, false);
    assert.equal((await h.inbox().runs.getSettings()).ok, false);
    assert.equal(h.net.runs.length, runs, "no run started");
    assert.equal(h.net.inboxGets, gets);
    assert.equal(h.net.runReads || 0, 0);
  });

  it("an approval answered after sign-out is not cached or shown, and signing in again loads the inbox afresh", async () => {
    const h = harness();
    h.auth.token = "signed-in-token";
    await h.load();
    const id = h.item("application:").id;
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    h.net.actionReply = async (body) => { if (body.type === "approval") await gate; return null; };
    const pending = h.inbox().act(id, "approve");
    await new Promise((resolve) => setTimeout(resolve, 20));
    h.signOut();
    release();
    await settles(pending, 15000, "the approval in flight");
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(h.inbox().getState().items.length, 0, "nothing came back after sign-out");
    // Signed in again: the next load shows the inbox, read fresh.
    h.auth.token = "new-session-token";
    h.net.actionReply = null;
    const before = h.net.inboxGets;
    await h.load();
    assert.ok(h.net.inboxGets > before, "the new session reads the inbox again");
    assert.ok(h.item("application:"), "and shows it");
  });

  /* Verify round: an Approve the helper could not take stays queued in the outbox with the row's Title and
     Company, and the next session's outbox delivered it. A tap from an ended session is dropped instead. */
  async function queuedApproval() {
    const h = harness();
    h.auth.token = "signed-in-token";
    await h.load();
    h.net.actionReply = async (body) => { if (body.type === "approval") throw new TypeError("Failed to fetch"); return null; };
    const answer = await settles(h.inbox().act(h.item("application:").id, "approve"), 4000, "Approve");
    assert.equal(answer.pending, true, "the approval is queued in this browser");
    assert.match(ownedStorage(h), /Growth Analyst/, "the queued approval holds the row's Title before sign-out");
    return h;
  }
  const approvalsPosted = (h) => h.net.posted.filter((a) => a.type === "approval").length;

  it("a queued Approve is gone after sign-out and is never sent in the next session", async () => {
    const h = await queuedApproval();
    h.signOut();
    const stored = ownedStorage(h);
    for (const pattern of ROLE_TEXT) assert.doesNotMatch(stored, pattern, "no queued approval keeps role text");
    assert.equal(h.outbox().filter((e) => e.action.actionId.startsWith("inbox-approve-")).length, 0);
    const before = approvalsPosted(h);
    h.auth.token = "new-session-token";
    h.net.actionReply = null;
    await h.load();
    await h.window.JBRoleWorkflow.sync();
    assert.equal(approvalsPosted(h), before, "the ended session's Approve was not delivered");
    assert.notEqual(h.item("application:")?.state, "approved", "nothing reads Approved without a new tap");
  });

  it("sign-out while the outbox is delivering an earlier action: the queued Approve behind it is not sent", async () => {
    const h = await queuedApproval();
    const [queued] = h.outbox().filter((e) => e.action.actionId.startsWith("inbox-approve-"));
    // An earlier action for another role sits ahead of it, and its POST is slow.
    const ahead = { ...queued.action, actionId: "outbox-ahead-1", type: "decision", roleId: "posting:https://example.invalid/other", input: { decision: "hold" } };
    h.storage.setItem("jobBored:workflowAction:v1:" + ahead.actionId, JSON.stringify({ action: ahead, status: "ready", createdAt: 0, owner: h.window.JobBoredOwner.current() }));
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    h.net.actionReply = async (body) => { if (body.actionId === ahead.actionId) await gate; return null; };
    const before = approvalsPosted(h);
    const delivering = h.window.JBRoleWorkflow.sync();
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.ok(h.net.posted.some((a) => a.actionId === ahead.actionId), "the earlier action is on its way");
    h.signOut();
    release();
    await settles(delivering, 4000, "the delivery");
    assert.equal(approvalsPosted(h), before, "the Approve queued behind it was not sent after sign-out");
  });

  it("sign-out clears the inbox: every session end (sign-out, expiry, a 401) calls it", () => {
    const source = readFileSync(new URL("../auth-session.js", import.meta.url), "utf8");
    const fn = (name) => source.slice(source.indexOf("function " + name + "("), source.indexOf("\n}\n", source.indexOf("function " + name + "(")));
    const privateState = fn("endSessionPrivateState");
    assert.match(privateState, /JobBoredInbox[\s\S]*clearPrivateState\(\)/, "the session's end clears the inbox");
    assert.match(privateState, /sheetsWrite\?\.clearWriteIncidents\?\.\(\)/, "and the Sheet-save incidents");
    const drop = fn("dropSessionAuthState");
    assert.ok(drop.indexOf("accessToken = null") >= 0 && drop.indexOf("accessToken = null") < drop.indexOf("endSessionPrivateState()"),
      "the token goes first, so nothing the inbox does on reset can read with it");
    assert.match(fn("clearSessionAuthState"), /dropSessionAuthState\(\)/, "expiry and a 401 end it this way");
    assert.match(fn("endSessionLocally"), /dropSessionAuthState\(\)/, "and so does sign-out");
  });
});

/* UX Today take A: the provider puts what it holds as data on item.facts,
   beside the sentences it already writes, which stay exactly as they were. */
describe("W1-PROV · item.facts from the helper's answer and the Sheet row (UX Today take A)", () => {
  const MONTH = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

  it("an application carries the helper's fit as requirements, and its form state", async () => {
    const MARKET = "https://example.invalid/jobs/preview-market-operations";
    const h = harness({
      serverItems: (roleOf) => [
        serverItem(roleOf(NORTHWIND)),
        serverItem(roleOf(CEDAR), { title: "Revenue Operations Lead", company: "Cedar Relay", readiness: "documents", fit: { backed: 6, gaps: 2, total: 8 } }),
        serverItem(roleOf(MARKET), { title: "Market Operations Manager", company: "Harbor Array", readiness: null, handoff: null, fit: null }),
      ],
    });
    await h.load();
    assertInboxState(h.inbox().getState());
    const byId = (link) => h.inbox().getState().items.find((it) => it.id === "application:posting:" + link);
    const checked = byId(NORTHWIND);
    assert.deepEqual({ ...checked.facts, requirements: { ...checked.facts.requirements } }, { requirements: { backed: 4, gaps: 1, total: 5 }, form: "checked", documents: true });
    assert.equal(checked.detail, "Your résumé backs 4 of 5 requirements; 1 gap to address.", "the sentence is unchanged");
    const unreadable = byId(CEDAR);
    assert.equal(unreadable.facts.form, "unreadable");
    assert.deepEqual({ ...unreadable.facts.requirements }, { backed: 6, gaps: 2, total: 8 });
    assert.equal(unreadable.summary, "Résumé and cover letter are written and checked. JobBored could not read the application form.");
    const bare = byId(MARKET);
    assert.equal(bare.facts.form, "not-checked");
    assert.equal("requirements" in bare.facts, false, "no fit from the helper: no requirements");
    assert.equal(bare.detail, undefined);
  });

  it("leaves requirements out when the helper's fit has no total, or does not add up", async () => {
    const h = harness({
      serverItems: (roleOf) => [
        serverItem(roleOf(NORTHWIND), { fit: { backed: 0, gaps: 0, total: 0 } }),
        serverItem(roleOf(CEDAR), { title: "Revenue Operations Lead", company: "Cedar Relay", fit: { backed: 6, gaps: 3, total: 8 } }),
        /* ux-today-B3: below total does not add up either. */
        serverItem(roleOf("https://example.invalid/jobs/preview-market-operations"), { title: "Market Operations Manager", company: "Harbor Array", fit: { backed: 3, gaps: 1, total: 5 } }),
      ],
    });
    await h.load();
    assertInboxState(h.inbox().getState());
    for (const it of h.inbox().getState().items.filter((x) => x.kind === "application")) {
      assert.equal(it.facts && "requirements" in it.facts, false, it.id);
      assert.equal(it.facts.form, "checked");
    }
  });

  it("a follow-up carries its next follow-up day, the same day its approveEffect names", async () => {
    const h = harness({ helper: "down" });
    await h.load();
    const item = h.item("follow-up:");
    assert.equal(item.facts.nextFollowUp, localDay(Date.now() + 7 * DAY));
    const [y, m, d] = item.facts.nextFollowUp.split("-").map(Number);
    assert.ok(item.approveEffect.includes(`sets the next follow-up for ${MONTH[m - 1]} ${d} in your Sheet`), item.approveEffect);
    assert.ok(y >= 2026);
    assertInboxItem(item);
  });

  it("a let-go carries the days since applied the Sheet row gives", async () => {
    const h = harness({ helper: "down" });
    await h.load(addColdRow);
    const item = h.item("let-go:");
    /* Counted as the provider always has: from the Applied Date to now. */
    const days = Math.max(0, Math.round((Date.now() - Date.parse(localDay(Date.now() - 40 * DAY))) / DAY));
    assert.ok(days === 40 || days === 41);
    assert.equal(item.facts.daysSinceApplied, days);
    assert.equal(item.summary, `Applied ${days} days ago. No reply.`, "the sentence is unchanged and says the same number");
    assertInboxItem(item);
  });

  /* ux-today-B5: the documents exist only when the helper holds a packet. A draft that failed wrote
     none; documents written and then failed by a later check are still there. */
  it("an application says whether its documents exist, from the helper's packet", async () => {
    const MARKET = "https://example.invalid/jobs/preview-market-operations";
    const h = harness({
      serverItems: (roleOf) => [
        serverItem(roleOf(NORTHWIND), { state: "failed", phase: "blocked", readiness: null, handoff: null, packet: null,
          problem: { code: "draft_failed", message: "The draft did not finish.", step: "draft" } }),
        serverItem(roleOf(CEDAR), { title: "Revenue Operations Lead", company: "Cedar Relay", state: "failed", phase: "blocked", readiness: null, handoff: null,
          problem: { code: "audit_not_passed", message: "The fact check found wording it could not back up.", step: "check" } }),
        serverItem(roleOf(MARKET), { title: "Market Operations Manager", company: "Harbor Array" }),
      ],
    });
    await h.load();
    assertInboxState(h.inbox().getState());
    const byId = (link) => h.inbox().getState().items.find((it) => it.id === "application:posting:" + link);
    const draftFailed = byId(NORTHWIND);
    assert.equal(draftFailed.state, "failed");
    assert.equal(draftFailed.editTab, "drafts", "Edit still opens the drafts tab");
    assert.equal(draftFailed.facts.documents, false, "no packet: no documents");
    assert.equal(byId(CEDAR).facts.documents, true, "written, then failed a later check: the documents are there");
    assert.equal(byId(MARKET).facts.documents, true);
  });
});
