/**
 * Autopilot x STEP: every stage move the autopilot emits carries
 * window.JobBoredHistory.moveFields({ sheetId, roleKey, fromStage, toStage, undoOf })
 * (jb-history.js, STEP's history contract), against the real scripts:
 *   - pipeline-transition-adapter.js settleSuccess and undo (the path the
 *     board, Today, the Daily Brief and the approvals inbox all take);
 *   - flowing-writes.js moveStage (Status-only fallback) and writeColumn
 *     (Passed written as a Status cell);
 *   - roleKey is sheetsWrite.historyKeyOf(job), never jobKeyOf;
 *   - a throwing moveFields never suppresses the event: the original detail
 *     is dispatched;
 *   - undoOf is the undone move's detail.moveId, and absent when that move
 *     had none;
 *   - the autopilot's opId and STEP's moveId ride in the same detail;
 *   - a write that promotes a role to a manual: id records the post-write
 *     identity on the Sheet pinned before the write.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";
import vm from "node:vm";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (f) => readFileSync(join(repoRoot, f), "utf8");
const plain = (v) => JSON.parse(JSON.stringify(v));

/* A link-less role: jobKeyOf and historyKeyOf differ (STEP F adds Date Found). */
const JOB_KEY = "synthetic::Acme::PM";
const HISTORY_KEY = "synthetic::Acme::PM::2026-12-01";

function makeEnv({ history = "real", jobs } = {}) {
  const listeners = Object.create(null);
  const events = [];
  const document = {
    readyState: "complete",
    body: { classList: { contains: (c) => c === "jb-authed", add() {}, remove() {} } },
    addEventListener(type, fn) { (listeners[type] = listeners[type] || []).push(fn); },
    removeEventListener() {},
    dispatchEvent(ev) { events.push(ev); for (const fn of listeners[ev.type] || []) fn(ev); return true; },
    querySelector: () => null,
    querySelectorAll: () => [],
    getElementById: () => null,
  };
  class CustomEvent { constructor(type, init = {}) { this.type = type; this.detail = init.detail; } }
  const store = new Map();
  const job = { title: "PM", company: "Acme", dateFound: "2026-12-01", status: "Researching" };
  const state = { jobs: jobs || [job] };
  const window = {
    document, CustomEvent, console, Math, JSON, Object, Array, String, Number, Promise, Uint32Array, isFinite, Date,
    URLSearchParams, encodeURIComponent, parseInt,
    localStorage: { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) },
    setTimeout: () => 0, clearTimeout: () => {}, setInterval: () => 0, clearInterval: () => {},
    JobBored: {
      getAccessToken: () => "tok",
      getSheetId: () => "sheet-A",
      getPipelineJobs: () => state.jobs,
      getPipelineSheetRow: () => 2,
      applyPipelineStageWrite: (k, label) => { state.jobs[Number(k)].status = label; },
    },
    fetch: async () => ({ ok: true, status: 200, json: async () => ({}) }),
  };
  window.window = window;
  vm.createContext(window);
  const load = (f) => vm.runInContext(read(f), window, { filename: f });
  load("stage-registry.js");
  const calls = [];
  if (history === "real") {
    load("jb-history.js");
    const real = window.JobBoredHistory.moveFields;
    window.JobBoredHistory.moveFields = (input) => { calls.push(plain(input || {})); return real(input); };
  } else if (history === "throws") {
    window.JobBoredHistory = { moveFields(input) { calls.push(plain(input || {})); throw new Error("history broke"); } };
  } else if (history === "first-throws") {
    load("jb-history.js");
    const real = window.JobBoredHistory.moveFields;
    window.JobBoredHistory.moveFields = (input) => {
      calls.push(plain(input || {}));
      if (calls.length === 1) throw new Error("history broke once");
      return real(input);
    };
  }
  const ref = { job: state.jobs[0], sid: "sheet-A", key: JOB_KEY, row: 2 };
  window.JobBoredApp = {
    sheetsWrite: {
      jobRefAt: () => ref,
      indexOfJobRef: () => 0,
      jobKeyOf: () => JOB_KEY,
      historyKeyOf: (j) => (j && j.dateFound ? JOB_KEY + "::" + j.dateFound : JOB_KEY),
    },
  };
  const succeeded = () => events.filter((e) => e.type === "jb:write:succeeded").map((e) => plain(e.detail));
  return { window, events, calls, state, ref, load, succeeded };
}

function withAdapter(env, { roleId } = {}) {
  env.window.JobBoredPipelineTransitions = {
    applyTransition: () => ({ ok: true, ...(roleId ? { roleId } : {}), fromStage: "researching", toStage: "applied", patches: [{ column: "M", value: "Applied" }], rollback: { patches: [{ column: "M", value: "Researching" }] } }),
    applyUndo: () => ({ ok: true }),
    statusFor: (k) => k,
  };
  env.load("pipeline-transition-adapter.js");
  env.window.JobBoredPipelineTransitionAdapter.host = {
    patchApi: { applyCells: () => ({ ok: true }) },
    getRow: () => ({}),
  };
  return env.window.JobBoredPipelineTransitionAdapter;
}

describe("autopilot x STEP: pipeline-transition-adapter.js settleSuccess and undo", () => {
  it("success spreads moveFields, keys the role by historyKeyOf, and carries opId and moveId together", async () => {
    const env = makeEnv();
    const adapter = withAdapter(env);
    await adapter.move({ jobKey: 0, fromStage: "researching", toStage: "applied", announce: false, opId: "op-7" });
    const [ok] = env.succeeded();
    assert.equal(ok.kind, "pipeline:move");
    assert.equal(ok.opId, "op-7", "the autopilot's operation id");
    assert.match(ok.moveId, /^mv-/, "STEP's move id");
    assert.equal(ok.sheetId, "sheet-A");
    assert.equal(ok.roleKey, HISTORY_KEY, "historyKeyOf, not jobKeyOf");
    assert.notEqual(ok.roleKey, JOB_KEY);
    assert.equal(ok.fromStageKey, "researching");
    assert.equal(ok.toStageKey, "applied");
    assert.equal(ok.toStage, "applied", "the detail's own fields stay");
    assert.equal(env.calls[0].roleKey, HISTORY_KEY);
    assert.equal(env.window.JobBoredHistory.forRole(HISTORY_KEY).length, 1, "STEP recorded it");
  });

  it("Undo carries undoOf = the undone move's detail.moveId", async () => {
    const env = makeEnv();
    const adapter = withAdapter(env);
    const planned = await adapter.move({ jobKey: 0, fromStage: "researching", toStage: "applied", announce: false, opId: "op-8" });
    await planned.undo();
    const [ok, undo] = env.succeeded();
    assert.equal(undo.undo, true);
    assert.equal(undo.undoOf, ok.moveId);
    assert.match(undo.moveId, /^mv-/);
    assert.notEqual(undo.moveId, ok.moveId);
    assert.equal(undo.roleKey, HISTORY_KEY);
    assert.equal(env.window.JobBoredHistory.forRole(HISTORY_KEY).length, 0, "the Undo removed the entry");
  });

  it("Undo leaves undoOf out when the undone move had no moveId", async () => {
    const env = makeEnv({ history: "first-throws" });
    const adapter = withAdapter(env);
    const planned = await adapter.move({ jobKey: 0, fromStage: "researching", toStage: "applied", announce: false, opId: "op-9" });
    await planned.undo();
    const [ok, undo] = env.succeeded();
    assert.equal(ok.moveId, undefined, "the first move's history fields failed");
    assert.equal(ok.opId, "op-9", "the original detail was still dispatched");
    assert.equal(undo.undo, true);
    assert.equal("undoOf" in undo, false);
    assert.equal(env.calls[1].undoOf, undefined);
  });

  it("a throwing moveFields still dispatches the original detail with its opId", async () => {
    const env = makeEnv({ history: "throws" });
    const adapter = withAdapter(env);
    const planned = await adapter.move({ jobKey: 0, fromStage: "researching", toStage: "applied", announce: false, opId: "op-10" });
    assert.ok(planned && planned.ok);
    const [ok] = env.succeeded();
    assert.ok(ok, "the success event fired");
    assert.equal(ok.opId, "op-10");
    assert.equal(ok.toStage, "applied");
    assert.equal(ok.moveId, undefined);
    assert.ok(env.calls.length >= 1, "moveFields was asked");
  });

  it("a write that promotes the role to a manual: id records the post-write identity on the pinned Sheet", async () => {
    const env = makeEnv();
    const adapter = withAdapter(env, { roleId: "manual:abc" });
    await adapter.move({ jobKey: 0, fromStage: "researching", toStage: "applied", announce: false, opId: "op-11" });
    const [ok] = env.succeeded();
    assert.equal(ok.roleKey, "manual:abc");
    assert.equal(ok.rekeyFrom, HISTORY_KEY);
    assert.equal(ok.sheetId, "sheet-A");
    assert.equal(ok.opId, "op-11");
  });
});

describe("autopilot x STEP: flowing-writes.js stage moves", () => {
  it("moveStage's Status-only fallback spreads moveFields once (historyKeyOf) and keeps opId", async () => {
    const env = makeEnv();
    env.load("flowing-writes.js");
    await env.window.JobBoredFlowing.writes.moveStage({ jobKey: "0", toStage: "phone-screen", opId: "op-20" });
    const ok = env.succeeded();
    assert.equal(ok.length, 1);
    assert.equal(ok[0].kind, "pipeline:move");
    assert.equal(ok[0].opId, "op-20");
    assert.match(ok[0].moveId, /^mv-/);
    assert.equal(ok[0].roleKey, HISTORY_KEY);
    assert.equal(ok[0].sheetId, "sheet-A");
    assert.equal(ok[0].fromStageKey, "researching");
    assert.equal(ok[0].toStageKey, "phone-screen");
    assert.equal(env.calls.length, 1, "one move, one moveFields call, one moveId");
  });

  it("moveStage's fallback still dispatches the original detail when moveFields throws", async () => {
    const env = makeEnv({ history: "throws" });
    env.load("flowing-writes.js");
    await env.window.JobBoredFlowing.writes.moveStage({ jobKey: "0", toStage: "phone-screen", opId: "op-21" });
    const ok = env.succeeded();
    assert.equal(ok.length, 1);
    assert.equal(ok[0].opId, "op-21");
    assert.equal(ok[0].toStage, "phone-screen");
    assert.equal(ok[0].moveId, undefined);
    assert.equal(env.events.filter((e) => e.type === "jb:write:failed").length, 0);
  });

  it("Passed written as a Status cell spreads moveFields with historyKeyOf and keeps opId", async () => {
    const env = makeEnv();
    env.load("flowing-writes.js");
    await env.window.JobBoredFlowing.writes.writePassed("0", true, { jobRef: env.ref, opId: "op-22" });
    const ok = env.succeeded();
    assert.equal(ok.length, 1);
    assert.equal(ok[0].kind, "passed");
    assert.equal(ok[0].opId, "op-22");
    assert.match(ok[0].moveId, /^mv-/);
    assert.equal(ok[0].roleKey, HISTORY_KEY, "the ref's job through historyKeyOf, not the ref's jobKeyOf key");
    assert.equal(ok[0].sheetId, "sheet-A");
    assert.equal(ok[0].toStageKey, "passed");
  });

  it("Passed still dispatches when moveFields throws", async () => {
    const env = makeEnv({ history: "throws" });
    env.load("flowing-writes.js");
    await env.window.JobBoredFlowing.writes.writePassed("0", true, { jobRef: env.ref, opId: "op-23" });
    const ok = env.succeeded();
    assert.equal(ok.length, 1);
    assert.equal(ok[0].opId, "op-23");
    assert.equal(ok[0].moveId, undefined);
  });
});

describe("autopilot x STEP: no emit site is missed", () => {
  it("every jb:write:succeeded stage-move emitter in the page scripts builds moveFields", () => {
    const adapter = read("pipeline-transition-adapter.js");
    const settle = adapter.slice(adapter.indexOf("function settleSuccess("), adapter.indexOf("function confirmAppliedMove("));
    assert.match(settle, /dispatch\(SUCCEEDED_EVENT, withOpId\(Object\.assign\(\{[\s\S]*?\}, contract\), payload\)\)/);
    const undo = adapter.slice(adapter.indexOf("function undo("), adapter.indexOf("function settleSuccess("));
    assert.match(undo, /contractFields\(.*planned\.moveId\)\)\);/);
    const sw = read("sheets-writeback.js");
    const emit = sw.slice(sw.indexOf("function emitPipelineMoveSucceeded("), sw.indexOf("\n}\n", sw.indexOf("function emitPipelineMoveSucceeded(")));
    assert.match(emit, /historyKeyOf\(ref\.job\)/);
    assert.match(emit, /moveFields\(/);
    /* The autopilot's own pages never dispatch a stage move themselves:
       they hand it to the adapter or flowing-writes.js. */
    for (const f of ["today.js", "dawn.js", "morning.js", "inbox-controls.js", "inbox-data.js", "role-workflow.js"]) {
      const text = read(f);
      const stageMove = /"jb:write:succeeded"\s*,\s*\{[^}]*kind:\s*"pipeline:move"/.test(text);
      assert.equal(stageMove, false, f + " emits no stage move of its own");
    }
  });
});
