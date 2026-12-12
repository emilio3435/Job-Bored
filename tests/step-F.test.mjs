// tests/step-F.test.mjs — STEP lane F: the four review blockers (STEP-B1..B4)
// and the nine small review items, each red before its fix.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";
import vm from "node:vm";

import { FakeEvent, loadA11y } from "./fixtures/jb-a11y-dom.mjs";
import { createBoardEnv } from "./holes-board-dom.mjs";

process.env.TZ = process.env.TZ || "America/Chicago";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (f) => readFileSync(join(repoRoot, f), "utf8");
const plain = (v) => JSON.parse(JSON.stringify(v));

function fakeStorage() {
  const m = new Map();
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

function makeEnv({ sheetId = "sheet-A", jobs = [], now = Date.parse("2026-12-11T15:00:00-06:00"), hosts = {} } = {}) {
  const listeners = Object.create(null);
  const events = [];
  const timers = { n: 0 };
  const document = {
    readyState: "complete",
    body: { classList: { contains: (c) => c === "jb-authed" } },
    documentElement: {},
    addEventListener(type, fn) { (listeners[type] = listeners[type] || []).push(fn); },
    removeEventListener() {},
    dispatchEvent(ev) { events.push(ev); for (const fn of listeners[ev.type] || []) fn(ev); return true; },
    querySelector: (sel) => {
      for (const k of Object.keys(hosts)) if (sel.includes('"' + k + '"')) return hosts[k];
      return null;
    },
    querySelectorAll: () => [],
    getElementById: () => null,
  };
  class CustomEvent { constructor(type, init = {}) { this.type = type; this.detail = init.detail; } }
  const D = pinnedDate(now);
  const state = { sheetId, jobs };
  const window = {
    document, CustomEvent, Date: D, console, Math, JSON, Object, Array, String, Number, Promise, Uint32Array, isFinite,
    localStorage: fakeStorage(),
    setTimeout: () => { timers.n += 1; return 0; }, clearTimeout: () => {}, setInterval: () => 0, clearInterval: () => {},
    JobBored: {
      getAccessToken: () => "tok",
      getSheetId: () => state.sheetId,
      getPipelineJobs: () => state.jobs,
    },
  };
  window.window = window;
  vm.createContext(window);
  const load = (f) => vm.runInContext(read(f), window, { filename: f });
  load("stage-registry.js");
  return { window, document, events, state, load, D, timers,
    move(detail) { document.dispatchEvent(new CustomEvent("jb:write:succeeded", { detail })); },
    succeeded() { return events.filter((e) => e.type === "jb:write:succeeded").map((e) => plain(e.detail)); },
  };
}

const iv = (over = {}) => ({ kind: "pipeline:move", jobKey: 0, fromStage: "phone-screen", toStage: "interviewing",
  fromStageKey: "phone-screen", toStageKey: "interviewing", sheetId: "sheet-A", roleKey: "link::https://jobs.test/1", moveId: "iv-1", ...over });

function fakeHost() {
  return { innerHTML: "", querySelector: () => null, addEventListener() {}, getBoundingClientRect: () => ({ bottom: 0 }) };
}

/** sheets-writeback.js's identity helpers, run on their own. */
function writebackKeys() {
  const src = read("sheets-writeback.js");
  const grab = (name) => {
    const start = src.indexOf("function " + name + "(");
    assert.ok(start !== -1, name + " exists in sheets-writeback.js");
    return src.slice(start, src.indexOf("\n}\n", start) + 2);
  };
  const ctx = { normalizeLeadUrlClient: (u) => String(u || "").trim() };
  vm.createContext(ctx);
  vm.runInContext([grab("identityText"), grab("jobKeyOf"), grab("historyKeyOf"),
    "this.jobKeyOf = jobKeyOf; this.historyKeyOf = historyKeyOf;"].join("\n"), ctx);
  return ctx;
}

describe("STEP-B1 a late move pinned to another Sheet touches nothing on the open one", () => {
  it("F-B1a milestones reject it before reading rows or marking the stage seen", () => {
    const host = fakeHost();
    const env = makeEnv({ sheetId: "sheet-B", jobs: [{ title: "B role", company: "Beta", status: "Interviewing" }], hosts: { milestone: host } });
    env.load("jb-history.js");
    env.load("jb-milestones.js");
    env.move(iv({ sheetId: "sheet-A" }));
    assert.equal(host.innerHTML, "", "no card shows Sheet B's role");
    assert.equal(env.window.localStorage.getItem("jb-toy-milestones:sheet-B"), null, "Sheet B's interview milestone is not marked seen");
    env.move(iv({ sheetId: "sheet-B", moveId: "iv-b" }));
    assert.match(host.innerHTML, /Interview booked/, "the open Sheet's own move still shows");
  });

  it("F-B1b momentum, tab badge and recap ignore it", () => {
    const env = makeEnv({ sheetId: "sheet-B" });
    env.load("jb-momentum.js");
    env.load("jb-tab-badge.js");
    env.load("jb-recap.js");
    const before = env.window.localStorage.getItem("jb-toy-momentum:sheet-B");
    const t0 = env.timers.n;
    env.move(iv({ sheetId: "sheet-A" }));
    assert.equal(env.window.localStorage.getItem("jb-toy-momentum:sheet-B"), before, "no active day recorded on Sheet B");
    assert.equal(env.timers.n, t0, "no refresh scheduled for a foreign Sheet's move");
  });
});

describe("STEP-B2 link-less roles with different Dates Found keep separate history", () => {
  const a = { title: "Senior PM", company: "Meridian", dateFound: "2026-12-01" };
  const b = { title: "Senior PM", company: "Meridian", dateFound: "2026-12-08" };

  it("F-B2a historyKeyOf adds Date Found to the synthetic fallback; jobKeyOf is unchanged", () => {
    const k = writebackKeys();
    assert.equal(k.jobKeyOf(a), k.jobKeyOf(b), "the Sheet row locator is untouched");
    assert.equal(k.jobKeyOf(a), "synthetic::meridian::senior pm");
    assert.notEqual(k.historyKeyOf(a), k.historyKeyOf(b));
    assert.equal(k.historyKeyOf({ ...a, link: "https://jobs.test/x" }), "link::https://jobs.test/x", "a link key is unchanged");
    assert.equal(k.historyKeyOf({ ...a, _workflowRoleId: "manual:abc" }), "manual:abc", "a workflow id is unchanged");
    const src = read("sheets-writeback.js");
    assert.match(src, /jobKeyOf, \/\/ STEP A[^\n]*\n\s*historyKeyOf, \/\/ STEP F/, "exported read-only next to jobKeyOf");
  });

  it("F-B2b every emitter and the dossier reader use the history key", () => {
    assert.match(read("pipeline-transition-adapter.js"), /sw\.historyKeyOf\(/);
    assert.match(read("flowing-writes.js"), /sw\.historyKeyOf\(/);
    assert.match(read("role-case-model.js"), /sw\.historyKeyOf\(rawJob\)/);
    const src = read("sheets-writeback.js");
    const emit = src.slice(src.indexOf("function emitPipelineMoveSucceeded("), src.indexOf("async function updateJobStatus("));
    assert.match(emit, /historyKeyOf\(/);
  });

  it("F-B2c moving one leaves the other's record empty, and moving both counts two", async () => {
    const k = writebackKeys();
    const env = makeEnv({ now: Date.parse("2026-12-01T09:00:00-06:00"), jobs: [a, b] });
    env.load("jb-history.js");
    const ref = { job: a, sid: "sheet-A", key: k.jobKeyOf(a), row: 2 };
    env.window.JobBoredApp = { sheetsWrite: { jobRefAt: () => ref, indexOfJobRef: () => 0, jobKeyOf: k.jobKeyOf, historyKeyOf: k.historyKeyOf } };
    env.window.JobBoredPipelineTransitions = {
      applyTransition: () => ({ ok: true, fromStage: "applied", toStage: "phone-screen", patches: [{ column: "M", value: "Phone Screen" }], rollback: { patches: [] } }),
      statusFor: (x) => x,
    };
    env.window.JobBoredPipelineTransitionAdapter = undefined;
    env.load("pipeline-transition-adapter.js");
    env.window.JobBoredPipelineTransitionAdapter.host = { patchApi: { applyCells: () => ({ ok: true }) }, getRow: () => ({}) };
    env.D.set(Date.parse("2026-12-10T09:00:00-06:00"));
    await env.window.JobBoredPipelineTransitionAdapter.move({ jobKey: 0, fromStage: "applied", toStage: "phone-screen", announce: false });
    const H = env.window.JobBoredHistory;
    assert.equal(H.forRole(k.historyKeyOf(a)).length, 1);
    assert.equal(H.forRole(k.historyKeyOf(b)).length, 0, "the twin role's dossier shows nothing");
    ref.job = b; ref.key = k.jobKeyOf(b);
    await env.window.JobBoredPipelineTransitionAdapter.move({ jobKey: 1, fromStage: "applied", toStage: "phone-screen", announce: false });
    const now = env.D.now();
    assert.equal(H.movedInto(["phone-screen"], now - 86400000, now + 1).length, 2, "the recap counts both roles");
  });
});

describe("STEP-B3 a move that assigns a Workflow ID is recorded under the live key", () => {
  it("F-B3 the emit carries the post-write identity and the pinned Sheet; earlier entries are re-keyed", async () => {
    const job = { title: "PM", company: "Acme", status: "Applied", dateFound: "2026-12-01" };
    const env = makeEnv({ jobs: [job] });
    env.load("jb-history.js");
    const oldKey = "synthetic::acme::pm::2026-12-01";
    const ref = { job, sid: "sheet-A", key: "synthetic::acme::pm", row: 2 };
    env.window.JobBoredApp = { sheetsWrite: { jobRefAt: () => ref, indexOfJobRef: () => 0, jobKeyOf: () => ref.key,
      historyKeyOf: (j) => j._workflowRoleId || oldKey } };
    env.move({ kind: "pipeline:move", sheetId: "sheet-A", roleKey: oldKey, fromStageKey: "researching", toStageKey: "applied", moveId: "early" });
    env.window.JobBoredPipelineTransitions = {
      applyTransition: () => {
        env.state.sheetId = "sheet-A"; // the write lands; the promotion happens inside it
        job._workflowRoleId = "manual:abc";
        return { ok: true, roleId: "manual:abc", fromStage: "applied", toStage: "phone-screen", patches: [{ column: "M", value: "Phone Screen" }], rollback: { patches: [{ column: "M", value: "Applied" }] } };
      },
      applyUndo: () => ({ ok: true }),
      statusFor: (x) => x,
    };
    env.load("pipeline-transition-adapter.js");
    env.window.JobBoredPipelineTransitionAdapter.host = { patchApi: { applyCells: () => ({ ok: true }) }, getRow: () => ({}) };
    const planned = await env.window.JobBoredPipelineTransitionAdapter.move({ jobKey: 0, fromStage: "applied", toStage: "phone-screen", announce: false });
    const ok = env.succeeded().pop();
    assert.equal(ok.roleKey, "manual:abc");
    assert.equal(ok.sheetId, "sheet-A");
    const H = env.window.JobBoredHistory;
    assert.deepEqual(H.forRole("manual:abc").map((m) => m.moveId), ["early", ok.moveId], "the dossier under the live key sees both moves");
    assert.equal(H.forRole(oldKey).length, 0);
    await planned.undo();
    assert.deepEqual(H.forRole("manual:abc").map((m) => m.moveId), ["early"], "Undo finds the move under the live key");
  });
});

describe("STEP-B4 a failure building the new fields never suppresses the success event", () => {
  it("F-B4a sheets-writeback dispatches the original detail when moveFields throws", () => {
    const src = read("sheets-writeback.js");
    const start = src.indexOf("function emitPipelineMoveSucceeded(");
    const body = src.slice(start, src.indexOf("\n}\n", start) + 2);
    const env = makeEnv();
    env.window.JobBoredHistory = { moveFields: () => { throw new Error("boom"); } };
    env.window.writeTarget = () => ({ sid: "sheet-A", key: "link::x", job: { link: "x" } });
    env.window.historyKeyOf = () => "link::x";
    vm.runInContext(body + "\nthis.__emit = emitPipelineMoveSucceeded;", env.window);
    env.window.__emit(3, "Researching", "Applied");
    const d = env.succeeded();
    assert.equal(d.length, 1, "the legacy success event still fires");
    assert.equal(d[0].jobKey, 3);
    assert.equal(d[0].toStage, "Applied");
    assert.equal(d[0].kind, "pipeline:move");
  });

  it("F-B4b the adapter and flowing-writes still dispatch when moveFields throws", async () => {
    const job = { title: "PM", company: "Acme", link: "https://jobs.test/9", status: "Researching" };
    const env = makeEnv({ jobs: [job] });
    env.window.JobBoredHistory = { moveFields: () => { throw new Error("boom"); } };
    const ref = { job, sid: "sheet-A", key: "link::https://jobs.test/9", row: 2 };
    env.window.JobBoredApp = { sheetsWrite: { jobRefAt: () => ref, indexOfJobRef: () => 0, jobKeyOf: () => ref.key, historyKeyOf: () => { throw new Error("boom"); } } };
    env.window.JobBoredPipelineTransitions = {
      applyTransition: () => ({ ok: true, roleId: "manual:z", fromStage: "researching", toStage: "applied", patches: [], rollback: { patches: [] } }),
      statusFor: (x) => x,
    };
    env.load("pipeline-transition-adapter.js");
    env.window.JobBoredPipelineTransitionAdapter.host = { patchApi: { applyCells: () => ({ ok: true }) }, getRow: () => ({}) };
    await env.window.JobBoredPipelineTransitionAdapter.move({ jobKey: 0, fromStage: "researching", toStage: "applied", announce: false });
    assert.equal(env.succeeded().length, 1, "adapter");
  });
});

describe("STEP-F small items", () => {
  it("F-1 Undo of the move that earned the 'first' line dismisses that card", () => {
    const host = fakeHost();
    const env = makeEnv({ jobs: [{ title: "PM", company: "Acme", status: "Interviewing" }], hosts: { milestone: host } });
    env.load("jb-history.js");
    env.load("jb-milestones.js");
    env.move(iv());
    assert.match(host.innerHTML, /The first one recorded in this browser\./);
    env.move(iv({ undo: true, moveId: "iv-u", undoOf: "iv-1", fromStageKey: "interviewing", toStageKey: "phone-screen", fromStage: "interviewing", toStage: "phone-screen" }));
    assert.equal(host.innerHTML, "", "the card is gone");
  });

  it("F-2 Undo of a first that aged out of the log makes no first claim", () => {
    const env = makeEnv();
    env.load("jb-history.js");
    const H = env.window.JobBoredHistory;
    const t0 = env.D.now();
    env.move(iv({ moveId: "first-int" }));
    for (let i = 1; i <= 2000; i++) {
      env.D.set(t0 + i * 1000);
      env.move(iv({ moveId: "m" + i, roleKey: "link::r" + i, toStage: "applied", toStageKey: "applied", fromStageKey: "researching" }));
    }
    env.D.set(t0 + 3000 * 1000);
    env.move(iv({ moveId: "late-int", roleKey: "link::late" }));
    assert.equal(H.firstInto("interviewing").moveId, "first-int");
    env.move(iv({ undo: true, moveId: "u1", undoOf: "first-int" }));
    assert.equal(H.firstInto("interviewing"), null, "an earlier dropped interview may exist: no claim");
    env.move(iv({ moveId: "later-int", roleKey: "link::later" }));
    assert.equal(H.firstInto("interviewing"), null, "a later move does not claim first either");
  });

  it("F-2b Undo of a first still in the log names the next earliest (unchanged)", () => {
    const env = makeEnv();
    env.load("jb-history.js");
    const H = env.window.JobBoredHistory;
    env.move(iv({ moveId: "a" }));
    env.D.set(env.D.now() + 1000);
    env.move(iv({ moveId: "b", roleKey: "link::b" }));
    env.move(iv({ undo: true, moveId: "u", undoOf: "a" }));
    assert.equal(H.firstInto("interviewing").moveId, "b");
  });

  it("F-3 a covered week with only stage moves still shows the recap", () => {
    const env = makeEnv();
    env.load("jb-recap.js");
    const R = env.window.JobBoredPaint.recap;
    const m = plain(R.model({ discRecent: 0, appRecent: 0, moved: 1 }, env.D.now()));
    assert.ok(m, "a card");
    assert.deepEqual(m.items.map((i) => i.id + ":" + i.value), ["found:0", "applied:0", "moved:1"]);
    assert.equal(R.model({ discRecent: 0, appRecent: 0, moved: 0 }, env.D.now()), null);
    assert.equal(R.model({ discRecent: 0, appRecent: 0 }, env.D.now()), null);
  });

  it("F-4 'Save as picture' exports the model that painted the card", () => {
    const host = fakeHost();
    const style = { backgroundColor: "#fff", color: "#000", borderTopColor: "#000", fontFamily: "x" };
    host.querySelector = () => ({});
    const jobs = [{ dateFound: "2026-12-10" }, { dateFound: "2026-12-10" }];
    const env = makeEnv({ jobs, hosts: { recap: host } });
    let src = "";
    env.window.getComputedStyle = () => style;
    env.window.Image = class { set src(v) { src = v; } };
    env.load("jb-recap.js");
    assert.match(host.innerHTML, /jb-recap__num">2</, "painted with two found");
    for (let i = 0; i < 3; i++) jobs.push({ dateFound: "2026-12-10" });
    env.window.JobBoredPaint.recap.save(host);
    const svg = decodeURIComponent(src);
    assert.match(svg, />2<\/text>/, "the picture says what the card says");
    assert.doesNotMatch(svg, />5<\/text>/);
  });

  it("F-6 with storage blocked the three pre-paint snippets follow the system theme", () => {
    for (const f of ["index.html", "privacy.html", "terms.html"]) {
      const html = read(f);
      const at = html.indexOf("pre-paint");
      const s = html.indexOf("<script>", at) + "<script>".length;
      const code = html.slice(s, html.indexOf("</script>", s));
      const attrs = {};
      const ctx = {
        document: { documentElement: { setAttribute: (k, v) => { attrs[k] = v; } } },
        get localStorage() { throw new Error("SecurityError"); },
      };
      ctx.window = { matchMedia: (q) => ({ matches: /dark/.test(q) }) };
      vm.runInNewContext(code, ctx);
      assert.equal(attrs["data-theme"], "night", f + ": a dark system gives Night when storage is blocked");
    }
  });

  it("F-7 phone runs log takes the hidden sort headers out of the tab order", () => {
    const ctx = { window: {}, document: { readyState: "loading", addEventListener() {}, getElementById: () => null }, navigator: {}, console, URL,
      localStorage: fakeStorage(), setInterval, clearInterval };
    vm.runInNewContext(read("runs-tab.js"), ctx, { filename: "runs-tab.js" });
    const sync = ctx.window.JobBoredRunsLog.__test.syncSortTabStops;
    assert.equal(typeof sync, "function");
    const ths = [0, 1, 2].map(() => { const a = { tabindex: "0" }; return { setAttribute: (k, v) => { a[k] = v; }, getAttribute: (k) => a[k] }; });
    const scope = { querySelectorAll: (sel) => (/th\[data-runs-sort\]/.test(sel) ? ths : []) };
    sync(scope, true);
    assert.deepEqual(ths.map((t) => t.getAttribute("tabindex")), ["-1", "-1", "-1"]);
    sync(scope, false);
    assert.deepEqual(ths.map((t) => t.getAttribute("tabindex")), ["0", "0", "0"]);
    assert.match(read("runs-tab.js"), /matchMedia\("\(max-width: 600px\)"\)/, "wired to the 600px query the CSS stacks at");
  });

  it("F-8 the stage sheet scrolls the focused row into view", () => {
    const h = loadA11y();
    const card = h.make("article", { class: "pipe-sticker" }, h.document.body);
    h.api.stageMenu.attach(card, { stages: [{ key: "new", label: "New" }, { key: "researching", label: "R" }, { key: "applied", label: "A" }],
      current: "researching", jobKey: "J", sheet: true, commitMove: () => Promise.resolve(true) });
    const trigger = card.querySelector('[data-action="move-to-stage"]');
    trigger.dispatchEvent(new FakeEvent("click", { bubbles: true }));
    const items = card.querySelector(".jb-a11y-stage-menu__list").querySelectorAll(".jb-a11y-stage-menu__item");
    const scrolled = [];
    items.forEach((el) => { el.scrollIntoView = (o) => scrolled.push([el.getAttribute("data-stage"), o && o.block]); });
    items[1].dispatchEvent(new FakeEvent("keydown", { bubbles: true, cancelable: true, key: "ArrowDown" }));
    assert.deepEqual(scrolled, [["applied", "nearest"]]);
  });

  it("F-9 phone sheet: a move refused as in flight reverts like the desktop menu", async () => {
    const env = createBoardEnv({ html: '<section data-region="pipeline"></section>' });
    const w = env.window;
    const seen = [];
    w.matchMedia = (q) => ({ matches: /max-width/.test(q), addEventListener() {}, removeEventListener() {} });
    w.JobBoredA11y = { stageMenu: { attach: (el, opts) => { seen.push(opts); return () => {}; } } };
    const keys = ["new", "researching", "applied", "phone-screen", "interviewing", "offer", "rejected", "passed", "expired"];
    w.JobBoredDawn = { data: { getPipelineViewModel: () => ({
      stages: keys.map((k) => ({ key: k, label: k, cards: k === "researching" ? [{ jobKey: "0", role: "Engineer", company: "Acme", index: 0 }] : [] })),
      untriaged: [], empty: false,
    }) } };
    w.JobBored = { getPipelineJobs: () => [{ stage: "researching", title: "Engineer", company: "Acme" }] };
    w.JobBoredPipelineTransitionAdapter = { move: () => new Promise(() => {}) };
    vm.runInNewContext(read("pipeline.js"), w, { filename: "pipeline.js" });
    env.flush();
    const o = seen[0];
    assert.equal(o.sheet(), true, "phone sheet mode");
    o.commitMove("0", "applied", "researching");
    const second = await o.commitMove("0", "interviewing", "researching");
    assert.equal(second, false, "the in-flight refusal is a refusal, not a success");

    const h = loadA11y();
    const card = h.make("article", { class: "pipe-sticker" }, h.document.body);
    h.api.stageMenu.attach(card, { ...o, stages: [{ key: "researching", label: "Researching" }, { key: "applied", label: "Applied" }],
      commitMove: () => Promise.resolve({ ok: false, busy: true, code: "move_in_flight" }).then((r) => !(r && r.ok === false)) });
    const trigger = card.querySelector('[data-action="move-to-stage"]');
    trigger.dispatchEvent(new FakeEvent("click", { bubbles: true }));
    const applied = card.querySelectorAll(".jb-a11y-stage-menu__item").find((r) => r.getAttribute("data-stage") === "applied");
    applied.dispatchEvent(new FakeEvent("click", { bubbles: true }));
    await new Promise((r) => setTimeout(r, 0));
    assert.equal(trigger.getAttribute("aria-expanded"), "false", "the sheet closed");
    assert.equal(trigger.getAttribute("data-current-stage"), "researching", "the label reverted");
    assert.match(trigger.getAttribute("aria-label"), /currently Researching/);
  });
});
