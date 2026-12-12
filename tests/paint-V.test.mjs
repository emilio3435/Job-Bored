// tests/paint-V.test.mjs — PAINT lane V: review r1 blockers PAINT-B1..B3
// (toys end with the authed state and are scoped per Sheet; milestones never
// claim "first"; the recap shows two figures over seven dates) plus the four
// ship-later items (+N chip, Brief lead label, theme storage clear, EOF).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";
import vm from "node:vm";
import { createBoardEnv } from "./holes-board-dom.mjs";

process.env.TZ = "America/Chicago";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const srcRoot = process.env.PAINT_V_SRC || repoRoot;
const read = (f) => readFileSync(join(srcRoot, f), "utf8");

const NOW = "2026-12-11T15:00:00-06:00"; // Friday afternoon, Chicago
const nowMs = new Date(NOW).getTime();
const DAY = 86400000;

function pinnedDate(iso) {
  const fixed = new Date(iso).getTime();
  class D extends Date {
    constructor(...a) { if (a.length) super(...a); else super(fixed); }
    static now() { return fixed; }
  }
  return D;
}

function fakeHost() {
  let html = "";
  const attrs = {};
  return {
    get innerHTML() { return html; },
    set innerHTML(v) { html = String(v); },
    get firstChild() { return html ? {} : null; },
    textContent: "",
    getAttribute: (k) => (k in attrs ? attrs[k] : null),
    setAttribute: (k, v) => { attrs[k] = String(v); },
    removeAttribute: (k) => { delete attrs[k]; },
    querySelector: () => null,
    addEventListener: () => {},
  };
}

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

/** A window whose body carries (or not) jb-authed, with a MutationObserver
 *  that fires when the test flips it, and timers the test can flush. */
function makeWindow(opts = {}) {
  const listeners = {};
  const hosts = { momentum: fakeHost(), milestone: fakeHost(), recap: fakeHost() };
  const icon = fakeHost();
  icon.setAttribute("href", "data:plain-icon");
  const classes = new Set(opts.authed === false ? [] : ["jb-authed"]);
  const observers = [];
  let tid = 0;
  const timers = new Map();
  let sheet = opts.sheetId === undefined ? "sheet-A" : opts.sheetId;
  let token = opts.authed === false ? "" : "tok";
  const body = { classList: { contains: (c) => classes.has(c) } };
  const document = {
    readyState: "complete",
    body,
    documentElement: { clientWidth: 1440 },
    addEventListener(t, fn) { (listeners[t] = listeners[t] || []).push(fn); },
    querySelector(sel) {
      const m = /data-jb-host="(\w+)"/.exec(sel);
      if (m) return hosts[m[1]] || null;
      if (/rel~="icon"/.test(sel)) return icon;
      return null;
    },
    createElement: () => ({ getContext: () => new Proxy({}, { get: () => () => {}, set: () => true }), toDataURL: () => "data:badged-icon" }),
  };
  const JobBored = Object.assign({ getSheetId: () => sheet, getAccessToken: () => token }, opts.JobBored || {});
  const win = {
    document,
    localStorage: opts.storage || fakeStorage(),
    console: { warn: () => {} },
    setTimeout: (fn) => { tid += 1; timers.set(tid, fn); return tid; },
    clearTimeout: (id) => { timers.delete(id); },
    setInterval: () => 0,
    clearInterval: () => {},
    getComputedStyle: () => ({ getPropertyValue: () => "" }),
    MutationObserver: class {
      constructor(cb) { this.cb = cb; }
      observe(target, o) { observers.push({ target, o, cb: this.cb }); }
      disconnect() {}
    },
    Image: function () {
      const img = {};
      Object.defineProperty(img, "src", { set() { if (img.onload) img.onload(); } });
      return img;
    },
    JobBored,
    JobBoredApp: opts.JobBoredApp,
  };
  return {
    win, hosts, icon, timers,
    fire(type, detail) { (listeners[type] || []).forEach((fn) => fn({ type, detail })); },
    flush() { let n = 0; while (timers.size && n++ < 50) { const [id, fn] = timers.entries().next().value; timers.delete(id); fn(); } },
    setAuthed(on) {
      token = on ? "tok" : "";
      if (on) classes.add("jb-authed"); else classes.delete("jb-authed");
      observers.filter((o) => o.target === body && o.o && o.o.attributes).forEach((o) => o.cb([{ type: "attributes", attributeName: "class" }]));
    },
    setSheet(id) { sheet = id; },
    /** Sign-out that lands on the demo board: the token goes, but the
     *  dashboard is shown again in the same task, so body.jb-authed ends
     *  where it started (seen in the hermetic app, no OAuth client id). */
    dropTokenOnly() { token = ""; },
    touchBody() { observers.filter((o) => o.target === body && o.o && o.o.attributes).forEach((o) => o.cb([{ type: "attributes", attributeName: "class" }])); },
  };
}

function load(file, env) {
  new Function("window", "Date", read(file))(env.win, env.Date || Date);
  return env.win.JobBoredPaint;
}

function pipeline(extra) {
  const jobs = [];
  for (let i = 0; i < 9; i += 1) {
    jobs.push({ title: "Role " + i, company: "Co " + i, status: "Applied", appliedDate: new Date(nowMs - (19 - i) * DAY).toISOString().slice(0, 10) });
  }
  return jobs.concat(extra || []);
}

const TOYS = ["jb-momentum.js", "jb-milestones.js", "jb-recap.js", "jb-tab-badge.js"];
const STATS = { discRecent: 9, appRecent: 4 };

function bootAll(opts = {}) {
  const jobs = opts.jobs || pipeline();
  const env = makeWindow({
    ...opts,
    JobBored: { getPipelineJobs: () => jobs, getTodayQueue: () => ({ items: [{ dueMs: nowMs - DAY }] }) },
    JobBoredApp: { brief: { getBriefStats: () => STATS } },
  });
  env.Date = pinnedDate(NOW);
  TOYS.forEach((f) => load(f, env));
  return { env, jobs };
}

/* ---------------------------- PAINT-B1 ---------------------------- */

describe("PAINT-B1: toys end with the authed state and are scoped per Sheet", () => {
  it("B1: ending the authed state with a milestone open empties every host, the live region and the tab icon", () => {
    const { env, jobs } = bootAll();
    jobs[3].status = "Interviewing";
    env.fire("jb:write:succeeded", { kind: "pipeline:move", jobKey: 3, fromStage: "applied", toStage: "interviewing" });
    env.fire("jb:data:loaded", {});
    assert.match(env.hosts.milestone.innerHTML, /Role 3 at Co 3/, "milestone open");
    assert.ok(env.timers.size > 0, "timers pending (hide, live region, refresh)");
    assert.notEqual(env.hosts.recap.innerHTML, "", "recap shown while authed");
    assert.notEqual(env.hosts.momentum.innerHTML, "", "strip shown while authed");
    assert.equal(env.icon.getAttribute("href"), "data:badged-icon", "badge drawn while authed");

    env.setAuthed(false);
    for (const k of ["milestone", "recap", "momentum"]) assert.equal(env.hosts[k].innerHTML, "", k + " host emptied");
    assert.equal(env.icon.getAttribute("href"), "data:plain-icon", "plain favicon restored");
    assert.equal(env.timers.size, 0, "pending timers cancelled");
    // Nothing comes back while signed out, whatever fires.
    env.fire("jb:write:succeeded", { kind: "pipeline:move", jobKey: 4, toStage: "offer" });
    env.fire("jb:data:loaded", {});
    env.fire("jb:pipeline:rendered", {});
    env.flush();
    for (const k of ["milestone", "recap", "momentum"]) assert.equal(env.hosts[k].innerHTML, "", k + " stays empty");
    assert.equal(env.icon.getAttribute("href"), "data:plain-icon");
  });

  it("B1: toys render nothing before the authed state, and come back when it starts", () => {
    const { env } = bootAll({ authed: false });
    env.fire("jb:write:succeeded", { kind: "pipeline:move", jobKey: 0, toStage: "applied" });
    env.fire("jb:data:loaded", {});
    env.flush();
    for (const k of ["milestone", "recap", "momentum"]) assert.equal(env.hosts[k].innerHTML, "", k);
    assert.equal(env.icon.getAttribute("href"), "data:plain-icon");
    env.setAuthed(true);
    env.flush();
    assert.match(env.hosts.recap.innerHTML, /Your week/);
  });

  it("B1: a second Sheet id sees none of the first one's history, and old unscoped keys are removed", () => {
    const storage = fakeStorage();
    storage.setItem("jb-toy-momentum", JSON.stringify({ v: 1, days: ["2026-12-10", "2026-12-11"] }));
    storage.setItem("jb-toy-milestones", JSON.stringify({ v: 1, seen: { interview: { at: 1 } } }));
    storage.setItem("jb-toy-moves", JSON.stringify({ v: 1, since: 0, moves: [] }));
    const a = bootAll({ storage, sheetId: "sheet-A" });
    for (const k of ["jb-toy-momentum", "jb-toy-milestones", "jb-toy-moves"]) assert.equal(storage.getItem(k), null, k + " removed");
    assert.equal(a.env.hosts.momentum.innerHTML, "", "unscoped history ignored");
    a.jobs[2].status = "Interviewing";
    a.env.fire("jb:write:succeeded", { kind: "pipeline:move", jobKey: 2, fromStage: "applied", toStage: "interviewing" });
    assert.match(a.env.hosts.milestone.innerHTML, /Interview booked/, "unscoped seen-state ignored");
    assert.match(a.env.hosts.momentum.innerHTML, /Active today/);

    const b = bootAll({ storage, sheetId: "sheet-B" });
    assert.equal(b.env.hosts.momentum.innerHTML, "", "sheet B has no streak from sheet A");
    b.jobs[5].status = "Interviewing";
    b.env.fire("jb:write:succeeded", { kind: "pipeline:move", jobKey: 5, fromStage: "applied", toStage: "interviewing" });
    assert.match(b.env.hosts.milestone.innerHTML, /Role 5 at Co 5/, "sheet B has its own one-time state");
    for (const key of storage.map.keys()) assert.match(key, /:(sheet-A|sheet-B)$/, "every toy key is Sheet-scoped: " + key);
  });

  it("B1: a sign-out that re-shows the dashboard (demo board) still clears every toy", () => {
    const { env, jobs } = bootAll();
    jobs[3].status = "Interviewing";
    env.fire("jb:write:succeeded", { kind: "pipeline:move", jobKey: 3, fromStage: "applied", toStage: "interviewing" });
    assert.match(env.hosts.milestone.innerHTML, /Role 3 at Co 3/);
    env.dropTokenOnly();
    // The class flipped off and on within one task: observers see it present.
    env.touchBody();
    // endSessionLocally empties the rows and re-renders the board.
    env.fire("jb:pipeline:rendered", {});
    for (const k of ["milestone", "recap", "momentum"]) assert.equal(env.hosts[k].innerHTML, "", k + " host emptied");
    assert.equal(env.icon.getAttribute("href"), "data:plain-icon");
  });

  it("B1: a Sheet switch while signed in clears the open milestone", () => {
    const { env, jobs } = bootAll();
    jobs[1].status = "Phone Screen";
    env.fire("jb:write:succeeded", { kind: "pipeline:move", jobKey: 1, fromStage: "applied", toStage: "phone-screen" });
    assert.match(env.hosts.milestone.innerHTML, /Role 1/);
    env.setSheet("sheet-Z");
    env.fire("jb:data:loaded", {});
    assert.equal(env.hosts.milestone.innerHTML, "");
  });
});

/* ---------------------------- PAINT-B2 ---------------------------- */

describe("PAINT-B2: milestones never claim a first", () => {
  it("B2: an earlier interview now Rejected, then a new role to Interviewing, gives no 'first' wording", () => {
    const jobs = pipeline([{ title: "Old Role", company: "Initech", status: "Rejected", appliedDate: "2026-11-01" }]);
    const { env } = bootAll({ jobs });
    jobs[4].status = "Interviewing";
    env.fire("jb:write:succeeded", { kind: "pipeline:move", jobKey: 4, fromStage: "applied", toStage: "interviewing" });
    const html = env.hosts.milestone.innerHTML;
    assert.match(html, /&gt;Interview booked&lt;|>Interview booked</);
    assert.match(html, /Role 4 at Co 4\. 10 roles applied in this pipeline so far\./);
    assert.doesNotMatch(html, /first/i);
    assert.doesNotMatch(html, /That took/);
  });

  it("B2: phone screen and offer use the neutral titles", () => {
    const M = load("jb-milestones.js", makeWindow()).milestones;
    const jobs = pipeline();
    jobs[0].status = "Phone Screen";
    jobs[1].status = "Offer";
    const p = M.decide({}, { kind: "pipeline:move", jobKey: 0, fromStage: "applied", toStage: "phone-screen" }, jobs, nowMs);
    assert.equal(p.show.title, "Phone screen booked");
    const o = M.decide({}, { kind: "pipeline:move", jobKey: 1, fromStage: "interviewing", toStage: "offer" }, jobs, nowMs);
    assert.equal(o.show.title, "Offer in");
    assert.equal(o.show.body, "Role 1 at Co 1. 9 roles applied in this pipeline so far.");
  });

  it("B2: an Undo, a same-stage event and a move backwards produce no card and use up nothing", () => {
    const { env, jobs } = bootAll();
    jobs[2].status = "Interviewing";
    env.fire("jb:write:succeeded", { kind: "pipeline:move", jobKey: 2, fromStage: "offer", toStage: "interviewing", undo: true });
    assert.equal(env.hosts.milestone.innerHTML, "", "undo");
    env.fire("jb:write:succeeded", { kind: "pipeline:move", jobKey: 2, fromStage: "interviewing", toStage: "interviewing" });
    assert.equal(env.hosts.milestone.innerHTML, "", "same stage");
    env.fire("jb:write:succeeded", { kind: "pipeline:move", jobKey: 2, fromStage: "offer", toStage: "interviewing" });
    assert.equal(env.hosts.milestone.innerHTML, "", "backwards");
    env.fire("jb:write:succeeded", { kind: "pipeline:move", jobKey: 2, fromStage: "phone-screen", toStage: "interviewing" });
    assert.match(env.hosts.milestone.innerHTML, /Interview booked/, "the real move still celebrates once");
  });
});

/* ---------------------------- PAINT-B3 ---------------------------- */

describe("PAINT-B3: the recap shows two figures over seven dates", () => {
  it("B3: the card and the PNG model contain exactly found and applied", () => {
    const { env } = bootAll();
    env.flush();
    const html = env.hosts.recap.innerHTML;
    assert.deepEqual([...html.matchAll(/data-stat="(\w+)"/g)].map((m) => m[1]), ["found", "applied"]);
    assert.doesNotMatch(html, /repl|offer/i);
    const R = env.win.JobBoredPaint.recap;
    const m = R.model(STATS, nowMs);
    assert.deepEqual(m.items.map((i) => [i.id, i.value]), [["found", 9], ["applied", 4]]);
    const svg = R.buildSvg(m, { bg: "a", ink: "b", accent: "c", soft: "d", edge: "e", shade: "f" }, { display: "x", body: "y" });
    assert.equal((svg.match(/font-size="44"/g) || []).length, 2, "two figures in the picture");
    assert.doesNotMatch(svg, /repl|offer/i);
  });

  it("B3: the printed range spans seven calendar dates, the same window as the figures", () => {
    const R = load("jb-recap.js", makeWindow()).recap;
    const w = R.weekWindow(nowMs);
    const dates = new Set();
    for (let t = w.start; t < w.end; t += 3600000) dates.add(new Date(t).toDateString());
    assert.equal(dates.size, 7);
    assert.equal(R.model(STATS, nowMs).range, "Dec 5 to Dec 11");
    // The brief's own window is eight dates; the eighth (Dec 4) is dropped
    // before its counter runs, so the figures cover exactly the printed range.
    const briefLike = (jobs) => {
      const s = new Date(nowMs); s.setHours(0, 0, 0, 0); s.setDate(s.getDate() - 7);
      const e = new Date(nowMs); e.setHours(0, 0, 0, 0); e.setDate(e.getDate() + 1);
      const inW = (v) => { const d = v ? new Date(v) : null; return !!d && d >= s && d < e; };
      return { discRecent: jobs.filter((j) => inW(j.dateFound)).length, appRecent: jobs.filter((j) => inW(j.appliedDate)).length };
    };
    const jobs = [
      { dateFound: "2026-12-04T10:00:00-06:00", appliedDate: "2026-12-04T11:00:00-06:00" },
      { dateFound: "2026-12-05T10:00:00-06:00", appliedDate: "2026-12-11T09:00:00-06:00" },
      { dateFound: "2026-12-11T08:00:00-06:00" },
    ];
    assert.deepEqual(R.weekStats(briefLike, jobs, nowMs), { discRecent: 2, appRecent: 1 });
  });

  it("B3: an Undo or a role seen at two row indices cannot change any figure", () => {
    const { env } = bootAll();
    env.flush();
    const before = env.hosts.recap.innerHTML;
    env.fire("jb:write:succeeded", { kind: "pipeline:move", jobKey: 3, fromStage: "applied", toStage: "interviewing" });
    env.fire("jb:write:succeeded", { kind: "pipeline:move", jobKey: 7, fromStage: "applied", toStage: "interviewing" });
    env.fire("jb:write:succeeded", { kind: "pipeline:move", jobKey: 3, fromStage: "interviewing", toStage: "applied", undo: true });
    env.flush();
    assert.equal(env.hosts.recap.innerHTML, before);
    for (const key of env.win.localStorage.map.keys()) assert.doesNotMatch(key, /moves/, "no move log is kept");
    assert.equal(env.win.JobBoredPaint.milestones.logMove, undefined, "move-log code removed");
  });
});

/* ---------------------------- ship-later ---------------------------- */

describe("PAINT V · ship-later items", () => {
  it("the Paper Brief lead label uses the amber ink token", () => {
    const css = read("dawn.css").replace(/\/\*[\s\S]*?\*\//g, "");
    const m = /body\.jb-v2 \[data-region="dawn"\] \.brief-lead__eyebrow\s*\{([^}]*)\}/.exec(css);
    assert.ok(m);
    assert.match(m[1], /color:\s*var\(--jb-amber-ink\)/);
  });

  it("the +N chip gets the board's touch target on coarse pointers", () => {
    const css = read("pipeline.css").replace(/\/\*[\s\S]*?\*\//g, "");
    const coarse = [...css.matchAll(/@media \(pointer: coarse\)\s*\{([\s\S]*?)\n\}/g)].map((x) => x[1]).join("\n");
    const rule = /([^{}]*pipe-sticker__chip-more[^{}]*)\{([^}]*)\}/.exec(coarse);
    assert.ok(rule, "a coarse-pointer rule names the chip");
    assert.match(rule[2], /min-height:\s*var\(--jb-touch-min, 44px\)/);
    assert.match(rule[2], /min-width:\s*var\(--jb-touch-min, 44px\)/);
  });

  function mountChip() {
    const env = createBoardEnv({ html: '<section data-region="pipeline"></section><button id="elsewhere">x</button>' });
    const w = env.window;
    const jobs = [{ stage: "new", title: "Senior Marketing Manager", company: "Northwind", source: "Ashby", tags: "Performance, Paid Media, FullTime", fit: 8 }];
    const keys = ["new", "researching", "applied", "phone-screen", "interviewing", "offer", "rejected", "passed", "expired"];
    w.JobBoredDawn = { data: { getPipelineViewModel: () => {
      const card = { jobKey: "0", role: jobs[0].title, company: jobs[0].company, fitScore: 8, index: 0 };
      return { stages: keys.map((key) => ({ key, label: key, cards: key === "new" ? [card] : [] })), untriaged: [card], empty: false };
    } } };
    w.JobBored = { getPipelineJobs: () => jobs };
    vm.runInNewContext(read("pipeline.js"), w, { filename: "pipeline.js" });
    env.flush();
    const region = env.document.querySelector('[data-region="pipeline"]');
    return { env, region, more: region.querySelector(".pipe-sticker__chip-more"), elsewhere: env.document.querySelector("#elsewhere") };
  }

  it("the +N disclosure closes when focus leaves it, and a later Escape leaves focus alone", () => {
    const { env, more, elsewhere } = mountChip();
    more.focus();
    env.fire(more, "keydown", { props: { key: "Enter" } });
    assert.equal(more.getAttribute("aria-expanded"), "true");
    elsewhere.focus();
    env.fire(more, "focusout", { props: { relatedTarget: elsewhere } });
    assert.equal(more.getAttribute("aria-expanded"), "false", "closed on focus leaving");
    env.fire(elsewhere, "keydown", { props: { key: "Escape" } });
    assert.ok(env.document.activeElement === elsewhere, "Escape elsewhere keeps focus where it is");
  });

  it("Escape elsewhere does not pull focus to a chip opened by tap", () => {
    const { env, more, elsewhere } = mountChip();
    env.fire(more, "pointerdown", { props: { button: 0, pointerId: 1 } });
    env.fire(more, "pointerup", { props: { button: 0, pointerId: 1 } });
    more.click();
    env.flush(200);
    assert.equal(more.getAttribute("aria-expanded"), "true");
    elsewhere.focus();
    env.fire(elsewhere, "keydown", { props: { key: "Escape" } });
    assert.equal(more.getAttribute("aria-expanded"), "false");
    assert.ok(env.document.activeElement === elsewhere, "focus stays on the other control");
  });

  it("a storage clear in another tab (key null) reapplies the default theme", () => {
    const store = new Map([["jb-theme", "night"]]);
    const attrs = {};
    const winListeners = {};
    const docListeners = {};
    const events = [];
    const html = {
      setAttribute: (k, v) => { attrs[k] = v; },
      removeAttribute: (k) => { delete attrs[k]; },
      classList: { add() {}, remove() {} },
    };
    const document = {
      documentElement: html,
      readyState: "complete",
      addEventListener: (t, fn) => { (docListeners[t] = docListeners[t] || []).push(fn); },
      dispatchEvent: (e) => { events.push(e.type); (docListeners[e.type] || []).forEach((fn) => fn(e)); },
      querySelectorAll: () => [],
    };
    const win = {
      document,
      localStorage: { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, v) },
      addEventListener: (t, fn) => { (winListeners[t] = winListeners[t] || []).push(fn); },
      matchMedia: () => ({ matches: false, addEventListener() {} }),
      setTimeout: () => 0,
      clearTimeout() {},
      CustomEvent: class { constructor(type, init) { this.type = type; this.detail = init && init.detail; } },
    };
    new Function("window", read("jb-theme.js"))(win);
    assert.equal(attrs["data-theme"], "night");
    store.clear();
    (winListeners.storage || []).forEach((fn) => fn({ key: null }));
    assert.equal(attrs["data-theme"], undefined, "back to Paper");
    assert.ok(events.includes("jb:themechange"));
  });

  it("the review prompt ends with exactly one newline", () => {
    const t = read("docs/programs/paint-20261211/review/DIFF-REVIEW-PROMPT.md");
    assert.ok(t.endsWith("\n") && !t.endsWith("\n\n"));
  });
});
