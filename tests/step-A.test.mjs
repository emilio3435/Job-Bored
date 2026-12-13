// tests/step-A.test.mjs — STEP lane A: a dated, Sheet-scoped stage history
// (jb-history.js), the move contract its emitters carry, and what it unlocks:
// the dossier's record, the milestone "first" line and the recap's third figure.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";
import vm from "node:vm";

process.env.TZ = process.env.TZ || "America/Chicago";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const srcRoot = process.env.STEP_A_SRC || repoRoot;
const read = (f) => readFileSync(join(srcRoot, f), "utf8");
const plain = (v) => JSON.parse(JSON.stringify(v));
const DAY = 86400000;

function fakeStorage(seed) {
  const m = seed || new Map();
  return {
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => m.set(k, String(v)),
    removeItem: (k) => m.delete(k),
    key: (i) => [...m.keys()][i] ?? null,
    get length() { return m.size; },
    map: m,
  };
}

function pinnedDate(ms) {
  let fixed = ms;
  class D extends Date {
    constructor(...a) { if (a.length) super(...a); else super(fixed); }
    static now() { return fixed; }
  }
  D.set = (v) => { fixed = v; };
  return D;
}

/** A browser-ish window: document with listeners, jb-authed body, storage,
 *  JobBored API. Scripts are evaluated with the window as their global. */
function makeEnv({ authed = true, sheetId = "sheet-A", jobs = [], storage, now = Date.parse("2026-12-11T15:00:00-06:00") } = {}) {
  const listeners = Object.create(null);
  const classes = new Set(authed ? ["jb-authed"] : []);
  const events = [];
  const document = {
    readyState: "complete",
    body: { classList: { contains: (c) => classes.has(c), add: (c) => classes.add(c), remove: (c) => classes.delete(c) } },
    addEventListener(type, fn) { (listeners[type] = listeners[type] || []).push(fn); },
    removeEventListener() {},
    dispatchEvent(ev) { events.push(ev); for (const fn of listeners[ev.type] || []) fn(ev); return true; },
    querySelector: () => null,
    querySelectorAll: () => [],
    getElementById: () => null,
  };
  class CustomEvent { constructor(type, init = {}) { this.type = type; this.detail = init.detail; } }
  const D = pinnedDate(now);
  const state = { sheetId, token: authed ? "tok" : "", jobs };
  const window = {
    document, CustomEvent, Date: D, console, Math, JSON, Object, Array, String, Number, Promise, Uint32Array, isFinite,
    localStorage: storage || fakeStorage(),
    setTimeout: () => 0, clearTimeout: () => {}, setInterval: () => 0, clearInterval: () => {},
    JobBored: {
      getAccessToken: () => state.token,
      getSheetId: () => state.sheetId,
      getPipelineJobs: () => state.jobs,
    },
  };
  window.window = window;
  vm.createContext(window);
  const load = (f) => vm.runInContext(read(f), window, { filename: f });
  load("stage-registry.js");
  return { window, document, events, state, load, classes, D,
    move(detail) { document.dispatchEvent(new CustomEvent("jb:write:succeeded", { detail })); },
    signOut() { classes.delete("jb-authed"); state.token = ""; },
  };
}

function moveDetail(over = {}) {
  return { kind: "pipeline:move", jobKey: 0, fromStage: "researching", toStage: "applied", sheetId: "sheet-A",
    roleKey: "link::https://jobs.test/1", fromStageKey: "researching", toStageKey: "applied", moveId: "mv-1", ...over };
}

describe("STEP-A history: a dated, Sheet-scoped log of confirmed moves", () => {
  it("A-H1 a confirmed move writes one dated entry; the same moveId twice is still one", () => {
    const env = makeEnv();
    env.load("jb-history.js");
    env.move(moveDetail());
    env.move(moveDetail());
    const moves = plain(env.window.JobBoredHistory.forRole("link::https://jobs.test/1"));
    assert.equal(moves.length, 1);
    assert.equal(moves[0].to, "applied");
    assert.equal(moves[0].day, "2026-12-11");
    assert.equal(moves[0].moveId, "mv-1");
  });

  it("A-H2 an Undo removes the move its undoOf names", () => {
    const env = makeEnv();
    env.load("jb-history.js");
    env.move(moveDetail());
    env.move(moveDetail({ undo: true, fromStage: "applied", toStage: "researching", fromStageKey: "applied", toStageKey: "researching", moveId: "mv-2", undoOf: "mv-1" }));
    assert.deepEqual(plain(env.window.JobBoredHistory.forRole("link::https://jobs.test/1")), []);
  });

  it("A-H3 a reload keeps it; a second Sheet sees none of it; nothing stored names the role", () => {
    const storage = fakeStorage();
    const a = makeEnv({ storage });
    a.load("jb-history.js");
    a.move(moveDetail({ roleKey: "synthetic::meridian labs::senior pm" }));
    const b = makeEnv({ storage });
    b.load("jb-history.js");
    assert.equal(b.window.JobBoredHistory.forRole("synthetic::meridian labs::senior pm").length, 1);
    const c = makeEnv({ storage, sheetId: "sheet-B" });
    c.load("jb-history.js");
    assert.equal(c.window.JobBoredHistory.forRole("synthetic::meridian labs::senior pm").length, 0);
    assert.equal(c.window.JobBoredHistory.firstInto("applied"), null);
    const raw = [...storage.map.values()].join(" ");
    assert.doesNotMatch(raw, /meridian|senior pm|jobs\.test/i);
    assert.ok(storage.map.has("jb-history:sheet-A"));
  });

  it("A-H4 signed out: nothing records and nothing reads", () => {
    const storage = fakeStorage();
    const env = makeEnv({ storage });
    env.load("jb-history.js");
    env.move(moveDetail());
    env.signOut();
    const H = env.window.JobBoredHistory;
    assert.deepEqual(plain(H.forRole("link::https://jobs.test/1")), []);
    assert.equal(H.startedAt(), null);
    assert.equal(H.coversSince(0), false);
    env.move(moveDetail({ moveId: "mv-9" }));
    assert.doesNotMatch(storage.map.get("jb-history:sheet-A"), /mv-9/);
  });

  it("A-H5 a move with no roleKey or no sheetId is not recorded", () => {
    const storage = fakeStorage();
    const env = makeEnv({ storage });
    env.load("jb-history.js");
    env.move(moveDetail({ roleKey: "" }));
    env.move(moveDetail({ sheetId: "", moveId: "mv-x" }));
    env.move(moveDetail({ moveId: "mv-ok" }));
    const s = JSON.parse(storage.map.get("jb-history:sheet-A") || '{"log":[]}');
    assert.deepEqual(s.log.map((e) => e.id), ["mv-ok"], "only the move with both keys is recorded");
  });

  it("A-H6 capped at 2,000; firsts survive the cap; coverage moves past what was dropped", () => {
    const env = makeEnv();
    env.load("jb-history.js");
    const H = env.window.JobBoredHistory;
    const t0 = env.D.now();
    env.move(moveDetail({ moveId: "first-int", toStage: "interviewing", toStageKey: "interviewing", fromStageKey: "phone-screen" }));
    for (let i = 1; i <= 2000; i++) {
      env.D.set(t0 + i * 1000);
      env.move(moveDetail({ moveId: "m" + i, roleKey: "link::r" + i }));
    }
    assert.equal(H.firstInto("interviewing").moveId, "first-int");
    assert.equal(H.firstInto("interviewing").day, "2026-12-11");
    assert.equal(H.coversSince(t0), false, "the dropped move's instant is no longer covered");
    assert.equal(H.coversSince(t0 + 1000), true);
    assert.equal(H.forRole("link::r2000").length, 1);
    assert.equal(H.startedAt(), t0);
  });

  it("A-H7 coversSince is false before the log began; movedInto counts forward moves only, distinct roles", () => {
    const env = makeEnv();
    env.load("jb-history.js");
    const H = env.window.JobBoredHistory;
    const t0 = env.D.now();
    assert.equal(H.coversSince(t0 - 1), false);
    assert.equal(H.coversSince(t0), true);
    env.move(moveDetail({ moveId: "a", roleKey: "k1", fromStageKey: "applied", toStageKey: "phone-screen" }));
    env.move(moveDetail({ moveId: "b", roleKey: "k1", fromStageKey: "phone-screen", toStageKey: "interviewing" }));
    env.move(moveDetail({ moveId: "c", roleKey: "k2", fromStageKey: "offer", toStageKey: "interviewing" }));
    env.move(moveDetail({ moveId: "d", roleKey: "k3", fromStageKey: "rejected", toStageKey: "interviewing" }));
    assert.equal(H.movedInto(["phone-screen", "interviewing"], t0 - DAY, t0 + DAY).length, 1);
  });

  it("A-H8 one exported moveId function; moveFields canonicalises stages", () => {
    const env = makeEnv();
    env.load("jb-history.js");
    const H = env.window.JobBoredHistory;
    const a = H.newMoveId(), b = H.newMoveId();
    assert.match(a, /^mv-/);
    assert.notEqual(a, b);
    const f = plain(H.moveFields({ sheetId: "s", roleKey: "link::x", fromStage: "Phone Screen", toStage: "Interviewing", undoOf: "mv-0" }));
    assert.equal(f.fromStageKey, "phone-screen");
    assert.equal(f.toStageKey, "interviewing");
    assert.equal(f.undoOf, "mv-0");
    assert.equal(f.sheetId, "s");
    assert.equal(f.roleKey, "link::x");
    assert.match(f.moveId, /^mv-/);
  });
});

describe("STEP-A history: a Passed written as a Status cell", () => {
  const passed = (over = {}) => moveDetail({ kind: "passed", toStage: "passed", toStageKey: "passed", moveId: "mv-p1", ...over });

  it("A-H9 kind \"passed\" with a moveId and a toStageKey is recorded like a move, once", () => {
    const env = makeEnv();
    env.load("jb-history.js");
    env.move(passed());
    env.move(passed());
    const moves = plain(env.window.JobBoredHistory.forRole("link::https://jobs.test/1"));
    assert.equal(moves.length, 1);
    assert.equal(moves[0].to, "passed");
    assert.equal(moves[0].moveId, "mv-p1");
  });

  it("A-H10 kind \"passed\" without a moveId or without a toStageKey is not a move; other kinds never are", () => {
    const env = makeEnv();
    env.load("jb-history.js");
    env.move(passed({ moveId: undefined }));
    env.move(passed({ toStageKey: undefined }));
    env.move(passed({ kind: "heardBack" }));
    env.move(passed({ kind: "followupAt" }));
    assert.deepEqual(plain(env.window.JobBoredHistory.forRole("link::https://jobs.test/1")), []);
  });

  it("A-H11 the same guards hold: signed out, no sheetId and no roleKey record nothing", () => {
    const out = makeEnv({ authed: false });
    out.load("jb-history.js");
    out.move(passed());
    assert.equal(out.window.localStorage.getItem("jb-history:sheet-A"), null);
    const env = makeEnv();
    env.load("jb-history.js");
    env.move(passed({ sheetId: "" }));
    env.move(passed({ roleKey: "" }));
    assert.deepEqual(plain(env.window.JobBoredHistory.forRole("link::https://jobs.test/1")), []);
  });
});

describe("STEP-A move contract at every confirmed stage move", () => {
  function adapterEnv() {
    const job = { title: "PM", company: "Acme", link: "https://jobs.test/9", status: "Researching" };
    const env = makeEnv({ jobs: [job] });
    env.load("jb-history.js");
    const ref = { job, sid: "sheet-A", key: "link::https://jobs.test/9", row: 2 };
    env.window.JobBoredApp = { sheetsWrite: { jobRefAt: () => ref, indexOfJobRef: () => 0, jobKeyOf: () => ref.key } };
    env.window.JobBoredPipelineTransitions = {
      applyTransition: () => ({ ok: true, fromStage: "researching", toStage: "applied", patches: [{ column: "M", value: "Applied" }], rollback: { patches: [{ column: "M", value: "Researching" }] } }),
      applyUndo: () => ({ ok: true }),
      statusFor: (k) => k,
    };
    env.load("pipeline-transition-adapter.js");
    return env;
  }

  it("A-C1 adapter success carries sheetId, roleKey (jobKeyOf), stage keys and moveId; Undo carries undoOf", async () => {
    const env = adapterEnv();
    env.window.JobBoredPipelineTransitionAdapter.host = { patchApi: { applyCells: () => ({ ok: true }) }, getRow: () => ({}) };
    const planned = await env.window.JobBoredPipelineTransitionAdapter.move({ jobKey: 0, fromStage: "researching", toStage: "applied", announce: false });
    const ok = env.events.filter((e) => e.type === "jb:write:succeeded").map((e) => plain(e.detail));
    assert.equal(ok.length, 1);
    assert.equal(ok[0].sheetId, "sheet-A");
    assert.equal(ok[0].roleKey, "link::https://jobs.test/9");
    assert.equal(ok[0].fromStageKey, "researching");
    assert.equal(ok[0].toStageKey, "applied");
    assert.match(ok[0].moveId, /^mv-/);
    assert.equal(ok[0].jobKey, 0);
    assert.equal(ok[0].toStage, "applied", "existing fields unchanged");
    await planned.undo();
    const undo = env.events.filter((e) => e.type === "jb:write:succeeded").map((e) => plain(e.detail))[1];
    assert.equal(undo.undo, true);
    assert.equal(undo.undoOf, ok[0].moveId);
    assert.equal(env.window.JobBoredHistory.forRole("link::https://jobs.test/9").length, 0, "Undo removed the entry");
  });

  it("A-C2 flowing-writes fallback carries the contract, fromStageKey read before the write", async () => {
    const job = { title: "PM", company: "Acme", link: "https://jobs.test/5", status: "Applied" };
    const env = makeEnv({ jobs: [job] });
    env.load("jb-history.js");
    env.window.JobBoredApp = { sheetsWrite: { jobKeyOf: (j) => "link::" + j.link } };
    env.window.JobBored.getPipelineSheetRow = () => 2;
    env.window.JobBored.applyPipelineStageWrite = (k, label) => { job.status = label; };
    env.window.fetch = async () => ({ ok: true, json: async () => ({}) });
    env.window.URLSearchParams = URLSearchParams;
    env.window.encodeURIComponent = encodeURIComponent;
    env.window.parseInt = parseInt;
    env.load("flowing-writes.js");
    await env.window.JobBoredFlowing.writes.moveStage({ jobKey: 0, toStage: "phone-screen" });
    const ok = env.events.filter((e) => e.type === "jb:write:succeeded").map((e) => plain(e.detail));
    assert.equal(ok.length, 1, JSON.stringify(env.events.map((e) => e.type)));
    assert.equal(ok[0].sheetId, "sheet-A");
    assert.equal(ok[0].roleKey, "link::https://jobs.test/5");
    assert.equal(ok[0].fromStageKey, "applied");
    assert.equal(ok[0].toStageKey, "phone-screen");
    assert.match(ok[0].moveId, /^mv-/);
    assert.equal(ok[0].fromStage, undefined, "existing field untouched");
  });

  it("A-C3 sheets-writeback exposes jobKeyOf read-only and its emit carries the contract", () => {
    const src = read("sheets-writeback.js");
    assert.match(src, /indexOfJobRef: liveIndex,\s*\n\s*jobKeyOf,/);
    const start = src.indexOf("function emitPipelineMoveSucceeded(");
    const end = src.indexOf("\n}\n", start);
    const body = src.slice(start, end + 2);
    const env = makeEnv();
    env.load("jb-history.js");
    env.window.writeTarget = () => ({ sid: "sheet-A", key: "link::https://jobs.test/7" });
    vm.runInContext(body + "\nthis.__emit = emitPipelineMoveSucceeded;", env.window);
    env.window.__emit(3, "Researching", "Applied");
    const d = plain(env.events.find((e) => e.type === "jb:write:succeeded").detail);
    assert.equal(d.sheetId, "sheet-A");
    assert.equal(d.roleKey, "link::https://jobs.test/7");
    assert.equal(d.fromStageKey, "researching");
    assert.equal(d.toStageKey, "applied");
    assert.match(d.moveId, /^mv-/);
    assert.equal(d.status, "Applied");
  });

  it("A-C4 never records from jb:write:incident", () => {
    const storage = fakeStorage();
    const env = makeEnv({ storage });
    env.load("jb-history.js");
    env.document.dispatchEvent(new env.window.CustomEvent("jb:write:incident", { detail: moveDetail() }));
    env.move(moveDetail({ moveId: "mv-ok" }));
    const s = JSON.parse(storage.map.get("jb-history:sheet-A") || '{"log":[]}');
    assert.deepEqual(s.log.map((e) => e.id), ["mv-ok"], "the incident is not recorded; the succeeded move is");
  });
});

describe("STEP-A dossier: The record shows the role's dated moves", () => {
  function model(stageMoves) {
    const sandbox = { window: {} };
    for (const f of ["jb-text.js", "recruiter-strip.js", "role-case-model.js"]) vm.runInNewContext(read(f), sandbox, { filename: f });
    const deps = {
      vm: { job: { jobKey: "j", role: "PM", company: "Acme", foundAt: "2026-12-01", appliedAt: "2026-12-12", stage: "applied", links: [] } },
      stages: { toLabel: (k) => ({ applied: "Applied", "phone-screen": "Phone Screen" })[k] || null, pairs: () => [], toKey: (v) => v, isClosed: () => false, isArchived: () => false },
      nowMs: Date.parse("2026-12-12T18:00:00Z"),
      parseDate: (s) => { const t = Date.parse(String(s || "")); return Number.isFinite(t) ? t : null; },
    };
    if (stageMoves) deps.stageMoves = stageMoves;
    return plain(sandbox.window.JobBoredCase.model.buildCaseModel("j", deps).record);
  }

  it("A-D1 'Moved to <stage>' with its date, in date order among the entries", () => {
    const at1 = Date.parse("2026-12-05T15:00:00Z"), at2 = Date.parse("2026-12-14T15:00:00Z");
    const rec = model([{ from: "researching", to: "applied", at: at1, day: "2026-12-05", moveId: "a" },
      { from: "applied", to: "phone-screen", at: at2, day: "2026-12-14", moveId: "b" }]);
    const labels = rec.map((e) => e.label);
    assert.deepEqual(labels, ["Found", "Moved to Applied", "Applied", "Moved to Phone Screen"]);
    assert.equal(rec[1].at, "2026-12-05");
    assert.equal(rec[1].state, "done");
  });

  it("A-D2 no recorded moves: the record is exactly as before", () => {
    assert.deepEqual(model([]), model(undefined));
  });

  it("A-D3 collectDeps reads forRole with historyKeyOf(rawJob)", () => {
    const src = read("role-case-model.js");
    // STEP F (STEP-B2): the dossier reads under the history key.
    assert.match(src, /sw\.historyKeyOf\(rawJob\)/);
    assert.match(src, /hist\.forRole\(roleKey\)/);
    assert.match(src, /stageMoves: stageMoves/);
  });
});

describe("STEP-A milestone: a 'first' only when the history proves it, scoped to this browser", () => {
  function setup(jobs, priorMoves = []) {
    const env = makeEnv({ jobs });
    env.load("jb-history.js");
    env.load("jb-milestones.js");
    for (const d of priorMoves) env.move(d);
    return env;
  }
  const iv = (over) => moveDetail({ fromStage: "phone-screen", toStage: "interviewing", fromStageKey: "phone-screen", toStageKey: "interviewing", ...over });

  it("A-M1 proven case: neutral title plus 'The first one recorded in this browser.'", () => {
    const jobs = [{ title: "PM", company: "Acme", status: "Interviewing", appliedDate: "2026-12-01" }, { title: "X", company: "Y", status: "Applied" }];
    const env = setup(jobs);
    const detail = iv({ moveId: "iv-1" });
    env.move(detail);
    const out = plain(env.window.JobBoredPaint.milestones.decide(null, detail, jobs, env.D.now(), env.window.JobBoredHistory));
    assert.equal(out.show.title, "Interview booked");
    assert.equal(out.show.note, "The first one recorded in this browser.");
    assert.doesNotMatch(env.window.JobBoredPaint.milestones.html(out.show), /First interview/);
    assert.match(env.window.JobBoredPaint.milestones.html(out.show), /jb-milestone__note/);
  });

  it("A-M2 another row at or past the stage (an offer): neutral title, no line", () => {
    const jobs = [{ title: "PM", company: "Acme", status: "Interviewing" }, { title: "X", company: "Y", status: "Offer" }];
    const env = setup(jobs);
    const detail = iv({ moveId: "iv-1" });
    env.move(detail);
    const out = plain(env.window.JobBoredPaint.milestones.decide(null, detail, jobs, env.D.now(), env.window.JobBoredHistory));
    assert.equal(out.show.title, "Interview booked");
    assert.equal(out.show.note, "");
  });

  it("A-M3 an earlier recorded interview (since rejected): no line", () => {
    const jobs = [{ title: "PM", company: "Acme", status: "Interviewing" }, { title: "X", company: "Y", status: "Rejected" }];
    const env = setup(jobs, [iv({ moveId: "old", roleKey: "link::other" })]);
    const detail = iv({ moveId: "iv-2" });
    env.move(detail);
    const out = plain(env.window.JobBoredPaint.milestones.decide(null, detail, jobs, env.D.now(), env.window.JobBoredHistory));
    assert.equal(out.show.title, "Interview booked");
    assert.equal(out.show.note, "");
  });

  it("A-M4 no history at all: neutral, no line (as before)", () => {
    const jobs = [{ title: "PM", company: "Acme", status: "Interviewing" }];
    const env = setup(jobs);
    const out = plain(env.window.JobBoredPaint.milestones.decide(null, iv({ moveId: "z" }), jobs, env.D.now(), null));
    assert.equal(out.show.title, "Interview booked");
    assert.equal(out.show.note, "");
  });
});

describe("STEP-A recap: a third figure only when the log covers the whole window", () => {
  it("A-R1 covered: three figures; card and picture agree", () => {
    const now = Date.parse("2026-12-11T15:00:00-06:00");
    const env = makeEnv({ now: now - 8 * DAY });
    env.load("jb-history.js");
    env.D.set(now - DAY);
    env.move(moveDetail({ moveId: "s1", roleKey: "k1", fromStageKey: "applied", toStageKey: "phone-screen" }));
    env.D.set(now);
    env.load("jb-recap.js");
    const R = env.window.JobBoredPaint.recap;
    const jobs = [{ dateFound: "2026-12-10", appliedDate: "2026-12-10" }];
    const m = plain(R.model(R.weekStats(jobs, now, env.window.JobBoredHistory), now));
    assert.deepEqual(m.items.map((i) => i.id + ":" + i.value), ["found:1", "applied:1", "moved:1"]);
    assert.equal(m.items[2].label, "moved to a screen or interview");
    assert.doesNotMatch(JSON.stringify(m), /repl/i);
    const svg = R.buildSvg(m, {}, {}, "");
    assert.match(svg, /moved to a screen or interview/);
    assert.match(R.html(m), /data-stat="moved"/);
  });

  it("A-R2 log younger than the window: two figures", () => {
    const now = Date.parse("2026-12-11T15:00:00-06:00");
    const env = makeEnv({ now: now - 2 * DAY });
    env.load("jb-history.js");
    env.move(moveDetail({ moveId: "s1", roleKey: "k1", fromStageKey: "applied", toStageKey: "phone-screen" }));
    env.D.set(now);
    env.load("jb-recap.js");
    const R = env.window.JobBoredPaint.recap;
    const m = plain(R.model(R.weekStats([{ dateFound: "2026-12-10" }], now, env.window.JobBoredHistory), now));
    assert.deepEqual(m.items.map((i) => i.id), ["found", "applied"]);
    assert.equal(env.window.JobBoredHistory.coversSince(R.weekWindow(now).start), false, "the history itself says it does not cover the window");
    assert.equal(env.window.JobBoredHistory.movedInto(["phone-screen"], 0, now + 1).length, 1, "the move is recorded; it is the coverage that hides it");
  });

  it("A-R3 the window edge is local midnight under Chicago, UTC and Tokyo", () => {
    const script = String.raw`
      const vm = require("node:vm"); const fs = require("node:fs"); const path = require("node:path");
      const src = (f) => fs.readFileSync(path.join(process.env.STEP_A_SRC_DIR, f), "utf8");
      const now = new Date(2026, 11, 11, 15).getTime();
      const start = new Date(2026, 11, 5).getTime();
      const out = [];
      for (const begin of [start, start + 1]) {
        let fixed = begin;
        class D extends Date { constructor(...a) { if (a.length) super(...a); else super(fixed); } static now() { return fixed; } }
        const m = new Map();
        const ls = { getItem: (k) => m.has(k) ? m.get(k) : null, setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) };
        const L = {}; const doc = { body: { classList: { contains: () => true } }, readyState: "complete",
          addEventListener: (t, f) => (L[t] = L[t] || []).push(f), dispatchEvent: (e) => (L[e.type] || []).forEach((f) => f(e)), querySelector: () => null };
        const w = { document: doc, Date: D, localStorage: ls, console, Uint32Array, JobBored: { getAccessToken: () => "t", getSheetId: () => "s", getPipelineJobs: () => [] }, setTimeout: () => 0, clearTimeout() {} };
        w.window = w; vm.createContext(w);
        vm.runInContext(src("jb-history.js"), w); vm.runInContext(src("jb-recap.js"), w);
        fixed = now;
        const st = w.JobBoredPaint.recap.weekStats([{ dateFound: new Date(2026, 11, 10).toISOString() }], now, w.JobBoredHistory);
        out.push("moved" in st);
      }
      process.stdout.write(JSON.stringify(out));
    `;
    for (const tz of ["America/Chicago", "UTC", "Asia/Tokyo"]) {
      const res = execFileSync(process.execPath, ["-e", script], { env: { ...process.env, TZ: tz, STEP_A_SRC_DIR: srcRoot }, encoding: "utf8" });
      assert.deepEqual(JSON.parse(res), [true, false], tz + ": a log begun at local midnight of the first date covers; one ms later it does not");
    }
  });
});
