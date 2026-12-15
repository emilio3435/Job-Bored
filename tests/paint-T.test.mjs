// tests/paint-T.test.mjs — PAINT lane T toys (SPEC §3.5):
// momentum streak maths, one-time milestones, the recap's honest numbers,
// the tab badge count, and off-by-failure for every toy.
// No jsdom here: each toy runs against a small fake window/document.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";

process.env.TZ = "America/Chicago";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const srcRoot = process.env.PAINT_T_SRC || repoRoot;

function fakeHost() {
  let html = "";
  const attrs = {};
  const listeners = {};
  return {
    get innerHTML() { return html; },
    set innerHTML(v) { html = String(v); },
    get firstChild() { return html ? {} : null; },
    textContent: "",
    getAttribute: (k) => (k in attrs ? attrs[k] : null),
    setAttribute: (k, v) => { attrs[k] = String(v); },
    querySelector: () => null,
    addEventListener: (t, fn) => { (listeners[t] = listeners[t] || []).push(fn); },
    listeners,
  };
}

function fakeStorage(throws) {
  const m = new Map();
  if (throws) {
    return {
      getItem() { throw new Error("storage blocked"); },
      setItem() { throw new Error("storage blocked"); },
    };
  }
  return {
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => m.set(k, String(v)),
    removeItem: (k) => m.delete(k),
    map: m,
  };
}

/** A window with hosts and a document that records listeners. */
function makeWindow(opts = {}) {
  const listeners = {};
  const hosts = {
    momentum: fakeHost(),
    milestone: fakeHost(),
    recap: fakeHost(),
  };
  const icon = fakeHost();
  icon.setAttribute("href", "data:plain-icon");
  const timers = [];
  const warnings = [];
  const document = {
    readyState: "complete",
    // Signed in (PAINT V: toys render only under body.jb-authed).
    body: { classList: { contains: (c) => c === "jb-authed" } },
    addEventListener(t, fn) {
      if (opts.brokenDocument) throw new Error("document broken");
      (listeners[t] = listeners[t] || []).push(fn);
    },
    querySelector(sel) {
      if (opts.brokenDocument) throw new Error("document broken");
      const m = /data-jb-host="(\w+)"/.exec(sel);
      if (m) return hosts[m[1]] || null;
      if (/rel~="icon"/.test(sel)) return icon;
      return null;
    },
  };
  const win = {
    document,
    localStorage: opts.storage || fakeStorage(opts.brokenStorage),
    console: { warn: (...a) => warnings.push(a) },
    setTimeout: (fn) => { timers.push(fn); return timers.length; },
    clearTimeout: () => {},
    setInterval: () => 0,
    // PAINT V: toy storage is scoped to the open Sheet.
    JobBored: Object.assign({ getSheetId: () => "sheet-T", getAccessToken: () => "tok" }, opts.JobBored || {}),
    JobBoredApp: opts.JobBoredApp,
  };
  return {
    win,
    hosts,
    icon,
    warnings,
    fire(type, detail) {
      (listeners[type] || []).forEach((fn) => fn({ type, detail }));
    },
    flush() { while (timers.length) timers.shift()(); },
  };
}

function load(file, env) {
  const src = readFileSync(join(srcRoot, file), "utf8");
  // Run in this realm with the fake window injected as the module's root.
  new Function("window", "Date", src)(env.win, env.Date || Date);
  return env.win.JobBoredPaint;
}

/** A Date whose now() is pinned (everything else is the real Date). */
function pinnedDate(iso) {
  const fixed = new Date(iso).getTime();
  class D extends Date {
    constructor(...a) { if (a.length) super(...a); else super(fixed); }
    static now() { return fixed; }
  }
  return D;
}

const NOW = "2026-12-11T15:00:00-06:00"; // a Friday afternoon, Chicago
const nowMs = new Date(NOW).getTime();
const DAY = 86400000;

/* ------------------------------------------------------------------ */

describe("momentum: streak maths", () => {
  const env = makeWindow();
  const P = load("jb-momentum.js", env);
  const M = P && P.momentum;

  it("counts consecutive local days ending today and fills this week's dots", () => {
    const days = ["2026-12-07", "2026-12-08", "2026-12-09", "2026-12-10", "2026-12-11"];
    assert.equal(M.streak(days, "2026-12-11"), 5);
    const v = M.view({ days }, nowMs);
    assert.equal(v.text, "5 days in a row");
    assert.deepEqual(v.dots.map((d) => d.key), ["2026-12-07", "2026-12-08", "2026-12-09", "2026-12-10", "2026-12-11", "2026-12-12", "2026-12-13"]);
    assert.deepEqual(v.dots.map((d) => d.active), [true, true, true, true, true, false, false]);
    assert.deepEqual(v.dots.map((d) => d.future), [false, false, false, false, false, true, true]);
    assert.equal(v.dots[4].today, true);
    const html = M.html(v);
    assert.equal((html.match(/data-state="on"/g) || []).length, 5);
    // Compact: the sentence is the accessible name and tooltip, the visible text is the count.
    assert.match(html, /title="5 days in a row\. Active 5 of 7 days this week\."/);
    assert.match(html, /class="jb-toy-sr">5 days in a row/);
    assert.match(html, /class="jb-momentum__count" aria-hidden="true">5</);
    assert.doesNotMatch(html.replace(/title="[^"]*"|<span class="jb-toy-sr">[^<]*<\/span>/g, ""), /days in a row/);
  });

  it("keeps a streak alive until today ends, and counts across a DST change", () => {
    assert.equal(M.streak(["2026-12-09", "2026-12-10"], "2026-12-11"), 2);
    // US clocks fell back on 2026-11-01.
    assert.equal(M.streak(["2026-10-31", "2026-11-01", "2026-11-02"], "2026-11-02"), 3);
    assert.equal(M.addDays("2026-11-01", 1), "2026-11-02");
    assert.equal(M.dayKey(new Date("2026-12-11T23:30:00-06:00").getTime()), "2026-12-11");
  });

  it("resets silently: a broken streak shows no streak and no copy about the break", () => {
    assert.equal(M.streak(["2026-12-01", "2026-12-02"], "2026-12-11"), 0);
    assert.equal(M.view({ days: ["2026-12-01", "2026-12-02"] }, nowMs), null, "nothing true this week: render nothing");
    const v = M.view({ days: ["2026-12-01", "2026-12-08"] }, nowMs);
    assert.equal(v.streak, 0);
    assert.equal(v.text, "");
    const html = M.html(v);
    assert.doesNotMatch(html, /in a row|missed|broke|lost|again/i);
    assert.equal((html.match(/data-state="on"/g) || []).length, 1);
  });

  it("records today from jb:write:succeeded and shows it in the host", () => {
    const e2 = makeWindow();
    e2.Date = pinnedDate(NOW);
    load("jb-momentum.js", e2);
    assert.equal(e2.hosts.momentum.innerHTML, "", "hidden before any active day");
    e2.fire("jb:write:succeeded", { kind: "pipeline:move", toStage: "applied" });
    const stored = JSON.parse(e2.win.localStorage.getItem("jb-toy-momentum:sheet-T"));
    assert.deepEqual(stored.days, ["2026-12-11"]);
    assert.match(e2.hosts.momentum.innerHTML, /Active today/);
    assert.match(e2.hosts.momentum.innerHTML, /data-just/);
  });
});

/* ------------------------------------------------------------------ */

function pipeline(extra) {
  const jobs = [];
  for (let i = 0; i < 14; i += 1) {
    jobs.push({ title: "Role " + i, company: "Co " + i, status: "Applied", appliedDate: new Date(nowMs - (19 - i) * DAY).toISOString().slice(0, 10) });
  }
  return jobs.concat(extra || []);
}

describe("milestones: once per stage kind", () => {
  it("fires the first time a role reaches interviewing, with a sentence from real counts, then never again", () => {
    const jobs = pipeline();
    jobs[3].status = "Interviewing";
    jobs[3].title = "Senior UI Engineer";
    jobs[3].company = "Globex";
    const env = makeWindow({ JobBored: { getPipelineJobs: () => jobs } });
    env.Date = pinnedDate(NOW);
    load("jb-milestones.js", env);
    env.fire("jb:write:succeeded", { kind: "pipeline:move", jobKey: 3, fromStage: "applied", toStage: "interviewing" });
    const html = env.hosts.milestone.innerHTML;
    // PAINT V (review B2): never a "first"; one true sentence from rows visible now.
    assert.match(html, /Interview booked/);
    assert.doesNotMatch(html, /first/i);
    assert.match(html, /Senior UI Engineer at Globex\. 14 roles applied in this pipeline so far\./);
    assert.match(html, /mood="proud"/);
    assert.match(html, /role="status"/);
    assert.match(html, /aria-live="polite"/);
    assert.match(html, /aria-label="Dismiss"/);
    assert.doesNotMatch(html, /!/);
    env.win.JobBoredPaint.milestones.dismiss();
    assert.equal(env.hosts.milestone.innerHTML, "");
    // A second role to interviewing, and the same role again: nothing.
    env.fire("jb:write:succeeded", { kind: "pipeline:move", jobKey: 4, toStage: "interviewing" });
    env.fire("jb:write:succeeded", { kind: "pipeline:move", jobKey: 3, toStage: "interviewing" });
    assert.equal(env.hosts.milestone.innerHTML, "");
  });

  it("remembers across reloads, and phone screen and offer each fire once on their own", () => {
    const storage = fakeStorage();
    const jobs = pipeline();
    const boot = () => {
      const env = makeWindow({ storage, JobBored: { getPipelineJobs: () => jobs } });
      env.Date = pinnedDate(NOW);
      load("jb-milestones.js", env);
      return env;
    };
    jobs[0].status = "Phone Screen";
    let env = boot();
    env.fire("jb:write:succeeded", { kind: "pipeline:move", jobKey: 0, toStage: "phone-screen" });
    assert.match(env.hosts.milestone.innerHTML, /Phone screen booked/);
    env = boot(); // reload
    env.fire("jb:write:succeeded", { kind: "pipeline:move", jobKey: 0, toStage: "phone-screen" });
    assert.equal(env.hosts.milestone.innerHTML, "", "phone screen does not repeat after reload");
    jobs[1].status = "Offer";
    env.fire("jb:write:succeeded", { kind: "pipeline:move", jobKey: 1, toStage: "offer" });
    assert.match(env.hosts.milestone.innerHTML, /Offer in/);
  });

  it("stays quiet when another role already sits in that stage, and ignores other writes", () => {
    const M = load("jb-milestones.js", makeWindow()).milestones;
    const jobs = pipeline([{ status: "Interviewing" }, { status: "Interviewing" }]);
    const out = M.decide({}, { kind: "pipeline:move", jobKey: 14, toStage: "interviewing" }, jobs, nowMs);
    assert.equal(out.show, null);
    assert.ok(out.state.seen.interview, "remembered so it never fires later");
    assert.equal(M.decide({}, { kind: "notes", toStage: "offer" }, jobs, nowMs).show, null);
    assert.equal(M.decide({}, { kind: "pipeline:move", toStage: "applied" }, jobs, nowMs).show, null);
  });
});

/* ------------------------------------------------------------------ */

describe("recap: real weekly numbers or nothing", () => {
  it("keeps one recap in the page: when the Brief adds its own host, the page's host is emptied", () => {
    /* The page's host is painted first (the dashboard showed before the Brief drew); the Brief then
       adds a host ahead of it. Later paints go to the Brief's host, so the page's must not keep a
       stale copy. */
    const rows = [];
    for (let i = 0; i < 3; i += 1) rows.push({ dateFound: "2026-12-07", status: "New", appliedDate: "" });
    const env = makeWindow({ JobBored: { getPipelineJobs: () => rows }, JobBoredApp: { brief: { getBriefStats: () => ({}) } } });
    env.Date = pinnedDate(NOW);
    const pageHost = env.hosts.recap;
    const all = [pageHost];
    const find = env.win.document.querySelector;
    env.win.document.querySelector = (sel) => (/data-jb-host="recap"/.test(sel) ? all[0] : find(sel));
    env.win.document.querySelectorAll = (sel) => (/data-jb-host="recap"/.test(sel) ? all.slice() : []);
    load("jb-recap.js", env);
    assert.match(pageHost.innerHTML, /data-stat="found"[^]*>3</, "painted into the page's host while it is the only one");
    const briefHost = fakeHost();
    all.unshift(briefHost);
    rows.push({ dateFound: "2026-12-08", status: "New", appliedDate: "" });
    env.fire("jb:brief:rendered");
    env.flush();
    assert.match(briefHost.innerHTML, /data-stat="found"[^]*>4</, "the Brief's host holds the current recap");
    assert.equal(pageHost.innerHTML, "", "the page's host is emptied, not left with last paint's numbers");
    /* The Brief's host goes away again (a repaint without the week tile): the page's host takes over. */
    all.shift();
    env.fire("jb:brief:rendered");
    env.flush();
    assert.match(pageHost.innerHTML, /data-stat="found"[^]*>4</);
  });

  it("renders nothing without found and applied", () => {
    for (const app of [undefined, { brief: {} }, { brief: { getBriefStats: () => ({}) } }, { brief: { getBriefStats: () => { throw new Error("no rows"); } } }]) {
      const env = makeWindow({ JobBoredApp: app });
      const R = load("jb-recap.js", env).recap;
      assert.equal(env.hosts.recap.innerHTML, "");
      assert.equal(R.model(null, null, nowMs), null);
    }
  });

  it("shows this week's found and applied, and no replies or offers without a whole-week log", () => {
    // PAINT W: the recap counts the rows itself by local date (the brief's
    // getBriefStats read date-only cells as UTC midnight).
    const rows = [];
    for (let i = 0; i < 9; i += 1) rows.push({ dateFound: "2026-12-0" + (5 + (i % 5)), status: "Offer", appliedDate: i < 4 ? "2026-12-11" : "" });
    const env = makeWindow({ JobBored: { getPipelineJobs: () => rows }, JobBoredApp: { brief: { getBriefStats: () => ({ discRecent: 1, appRecent: 1, inLoop: 3, offers: 1 }) } } });
    env.Date = pinnedDate(NOW);
    load("jb-recap.js", env);
    const html = env.hosts.recap.innerHTML;
    assert.match(html, /data-stat="found"[^]*>9<[^]*found/);
    assert.match(html, /data-stat="applied"[^]*>4<[^]*applied/);
    assert.doesNotMatch(html, /replies|offer/, "all-time inLoop/offers never shown as weekly");
    assert.match(html, /Save as picture/);
    assert.match(html, /Dec 5 to Dec 11/, "PAINT V (review B3): seven calendar dates");
  });

  it("never adds replies or offers, whatever moves were seen (PAINT V, review B3)", () => {
    const R = load("jb-recap.js", makeWindow()).recap;
    const full = R.model({ discRecent: 9, appRecent: 4, inLoop: 3, offers: 1 }, nowMs);
    assert.deepEqual(full.items.map((i) => [i.id, i.value, i.label]), [["found", 9, "found"], ["applied", 4, "applied"]]);
    const svg = R.buildSvg(full, { bg: "navy", ink: "cream", accent: "mint", soft: "cream", edge: "navy", shade: "navy" }, { display: "Caveat", body: "Geist" });
    assert.match(svg, /^<svg[^>]*xmlns="http:\/\/www.w3.org\/2000\/svg"/);
    for (const t of ["Your week", ">9<", ">4<", "found", "applied"]) assert.ok(svg.includes(t), t);
    assert.doesNotMatch(svg, /repl|offer/i);
  });

  it("draws the picture in the recap's own colours, not the flattened card's", () => {
    /* In the This week tile the on-screen card has no fill or border and dark labels (morning.css).
       The picture is a card of its own, so none of that may reach it. */
    const vars = {
      ".jb-recap": { "--jb-recap-bg": "#101010", "--jb-recap-ink": "#f0f0f0", "--jb-recap-accent": "#20c020" },
      root: { "--jb-paper-2": "#e0e0d0", "--jb-edge": "#304050", "--jb-shade": "0, 56, 81" },
    };
    const flat = { backgroundColor: "rgba(0, 0, 0, 0)", borderTopColor: "rgb(1, 2, 3)", color: "rgb(1, 2, 3)", fontFamily: "Geist" };
    const env = makeWindow({ JobBored: { getPipelineJobs: () => [{ dateFound: "2026-12-10", appliedDate: "2026-12-11" }] } });
    env.Date = pinnedDate(NOW);
    const host = env.hosts.recap;
    host.querySelector = (sel) => ({ sel });
    env.win.document.documentElement = { sel: "root" };
    env.win.getComputedStyle = (el) => ({ ...flat, getPropertyValue: (name) => (vars[el.sel] || {})[name] || "" });
    let src = "";
    env.win.Image = class { set src(v) { src = v; } };
    load("jb-recap.js", env).recap.save(host);
    assert.deepEqual(env.warnings, []);

    const svg = decodeURIComponent(src);
    const rects = [...svg.matchAll(/<rect [^>]*fill="([^"]*)"(?: stroke="([^"]*)")?/g)].map((m) => [m[1], m[2]]);
    assert.deepEqual(rects, [["#e0e0d0", undefined], ["rgba(0, 56, 81, 0.18)", undefined], ["#101010", "#304050"]], "page, shadow, card");
    const texts = [...svg.matchAll(/<text [^>]*fill="([^"]*)">([^<]*)</g)].map((m) => [m[2], m[1]]);
    assert.deepEqual(texts, [
      ["Your week", "#20c020"], ["Dec 5 to Dec 11", "#f0f0f0"],
      ["1", "#f0f0f0"], ["found", "#f0f0f0"], ["1", "#f0f0f0"], ["applied", "#f0f0f0"],
    ]);
  });
});

/* ------------------------------------------------------------------ */

describe("tab badge: due-today count", () => {
  const today23 = new Date("2026-12-11T23:00:00-06:00").getTime();
  const tomorrow0 = new Date("2026-12-12T00:00:00-06:00").getTime();
  const queue = {
    items: [
      { reason: "follow-up", dueMs: nowMs - 2 * DAY },
      { reason: "prep", dueMs: today23 },
      { reason: "due", dueMs: tomorrow0 },
      { reason: "reply", dueMs: null },
      { reason: "stale" },
    ],
  };

  it("counts dated items due today or earlier and skips undated ones", () => {
    const env = makeWindow({ JobBored: { getTodayQueue: () => queue } });
    env.Date = pinnedDate(NOW);
    const B = load("jb-tab-badge.js", env).tabBadge;
    assert.equal(B.dueCount(queue, nowMs), 2);
    assert.equal(B.count(), 2);
    assert.equal(B.badgeText(12), "9+");
  });

  it("restores the plain icon at zero", () => {
    let q = queue;
    const env = makeWindow({ JobBored: { getTodayQueue: () => q } });
    env.Date = pinnedDate(NOW);
    env.win.Image = function () {}; // never loads in the test: keeps the plain href
    const B = load("jb-tab-badge.js", env).tabBadge;
    assert.equal(B.current(), 2);
    q = { items: [] };
    B.update();
    assert.equal(B.current(), 0);
    assert.equal(env.icon.getAttribute("href"), "data:plain-icon");
  });
});

/* ------------------------------------------------------------------ */

describe("off-by-failure: a toy's error never reaches the page", () => {
  const files = ["jb-momentum.js", "jb-milestones.js", "jb-recap.js", "jb-tab-badge.js"];
  const angry = () => { throw new Error("app exploded"); };

  for (const file of files) {
    it(file + " survives broken storage, broken app globals and a broken document", () => {
      const env = makeWindow({
        brokenStorage: true,
        JobBored: { getPipelineJobs: angry, getTodayQueue: angry },
        JobBoredApp: { brief: { getBriefStats: angry } },
      });
      assert.doesNotThrow(() => load(file, env));
      assert.doesNotThrow(() => {
        env.fire("jb:write:succeeded", { kind: "pipeline:move", jobKey: 0, toStage: "offer" });
        env.fire("jb:data:loaded", {});
        env.flush();
      });
      const broken = makeWindow({ brokenDocument: true });
      assert.doesNotThrow(() => load(file, broken));
      const name = { "jb-momentum.js": "momentum", "jb-milestones.js": "milestones", "jb-recap.js": "recap", "jb-tab-badge.js": "tabBadge" }[file];
      assert.equal(broken.win.JobBoredPaint[name].ready, true, "the toy still registers");
      assert.ok(broken.warnings.length > 0, "the error was caught and noted, not thrown");
    });
  }
});
