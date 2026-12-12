// tests/paint-W.test.mjs — PAINT lane W: the recap and the milestone sentence
// count only real dates, by local calendar date, in every time zone.
// W1 (review PAINT-B3): date-only Sheet values are local dates, not UTC midnight.
// W2: the milestone "N roles applied" counts only Applied Dates that parse.
// The body runs once per zone in a child process with TZ set (no jsdom here).
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";

const here = fileURLToPath(import.meta.url);
const repoRoot = join(dirname(here), "..");
const srcRoot = process.env.PAINT_W_SRC || repoRoot;
const ZONES = ["America/Chicago", "UTC", "Asia/Tokyo"];

/* ---------------- child: runs the checks in one zone ---------------- */

function fakeHost() {
  let html = "";
  return {
    get innerHTML() { return html; },
    set innerHTML(v) { html = String(v); },
    get firstChild() { return html ? {} : null; },
    querySelector: () => null,
    addEventListener: () => {},
  };
}

function makeWindow(jobs) {
  const hosts = { recap: fakeHost(), milestone: fakeHost() };
  const document = {
    readyState: "complete",
    body: { classList: { contains: (c) => c === "jb-authed" } },
    addEventListener() {},
    querySelector(sel) { const m = /data-jb-host="(\w+)"/.exec(sel); return m ? hosts[m[1]] || null : null; },
  };
  const win = {
    document,
    console: { warn: () => {} },
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    setTimeout: () => 0, clearTimeout() {}, setInterval: () => 0, clearInterval() {},
    JobBored: { getAccessToken: () => "tok", getSheetId: () => "sheet-W", getPipelineJobs: () => jobs },
  };
  return { win, hosts };
}

function pinnedDate(fixed) {
  return class extends Date {
    constructor(...a) { if (a.length) super(...a); else super(fixed); }
    static now() { return fixed; }
  };
}

function load(file, env, nowMs) {
  new Function("window", "Date", readFileSync(join(srcRoot, file), "utf8"))(env.win, pinnedDate(nowMs));
  return env.win.JobBoredPaint;
}

function runChecks() {
  const failures = [];
  const check = (name, fn) => { try { fn(); } catch (e) { failures.push(name + ": " + e.message); } };
  // Friday Dec 11 2026, 15:00 local in whatever zone this process runs in.
  const nowMs = new Date(2026, 11, 11, 15, 0, 0).getTime();
  const lateLocal = new Date(2026, 11, 5, 23, 30, 0); // late evening, first day of the window
  const lateIso = lateLocal.toISOString(); // a UTC instant; its local date is Dec 5

  const jobs = [
    { dateFound: "2026-12-05", appliedDate: "2026-12-05" }, // first day
    { dateFound: "2026-12-11", appliedDate: "2026-12-11" }, // last day (today)
    { dateFound: "2026-12-04", appliedDate: "2026-12-04" }, // one day before
    { dateFound: "2026-12-12", appliedDate: "2026-12-12" }, // tomorrow
    { dateFound: "TBD", appliedDate: "soon" }, // not dates
    { dateFound: "", appliedDate: null },
  ];

  check("W1 first and last day count, the day before and tomorrow do not", () => {
    const R = load("jb-recap.js", makeWindow(jobs), nowMs).recap;
    assert.deepEqual(R.weekStats(jobs, nowMs), { discRecent: 2, appRecent: 2 });
  });

  check("W1 a late-evening date-time lands on its local date", () => {
    const R = load("jb-recap.js", makeWindow([]), nowMs).recap;
    const late = [{ dateFound: lateIso, appliedDate: lateLocal }];
    assert.deepEqual(R.weekStats(late, nowMs), { discRecent: 1, appRecent: 1 });
    const dayBeforeLate = new Date(2026, 11, 4, 23, 30, 0);
    assert.deepEqual(R.weekStats([{ dateFound: dayBeforeLate.toISOString(), appliedDate: dayBeforeLate }], nowMs), { discRecent: 0, appRecent: 0 });
  });

  check("W1 the printed range is the seven dates that are counted", () => {
    const R = load("jb-recap.js", makeWindow([]), nowMs).recap;
    const m = R.model(R.weekStats(jobs, nowMs), nowMs);
    assert.equal(m.range, "Dec 5 to Dec 11");
    assert.equal(m.file, "jobbored-week-2026-12-11.png");
  });

  check("W1 the card and the PNG model agree", () => {
    const env = makeWindow(jobs);
    const R = load("jb-recap.js", env, nowMs).recap;
    const html = env.hosts.recap.innerHTML;
    assert.match(html, /data-stat="found"[^]*?>2<[^]*?data-stat="applied"[^]*?>2</, "card shows 2 / 2");
    assert.match(html, /Dec 5 to Dec 11/);
    const svg = R.buildSvg(R.model(R.weekStats(jobs, nowMs), nowMs), {}, {});
    const nums = [...svg.matchAll(/font-size="44"[^>]*>([^<]*)</g)].map((x) => x[1]);
    assert.deepEqual(nums, ["2", "2"], "picture shows 2 / 2");
    assert.match(svg, /Dec 5 to Dec 11/);
  });

  check("W2 one valid Applied Date plus TBD reports 1", () => {
    const M = load("jb-milestones.js", makeWindow([]), nowMs).milestones;
    const rows = [{ appliedDate: "2026-12-05", status: "Interviewing" }, { appliedDate: "TBD", status: "Applied" }];
    assert.equal(M.countsFrom(rows, "interview").applications, 1);
    const out = M.decide({}, { kind: "pipeline:move", jobKey: 0, fromStage: "applied", toStage: "interviewing" }, rows, nowMs);
    assert.match(out.show.body, /\b1 role applied in this pipeline so far\./);
  });

  check("W2 no valid dates leaves the count sentence out", () => {
    const M = load("jb-milestones.js", makeWindow([]), nowMs).milestones;
    const rows = [{ title: "Designer", company: "Acme", appliedDate: "TBD", status: "Interviewing" }, { appliedDate: " ", status: "Applied" }];
    const out = M.decide({}, { kind: "pipeline:move", jobKey: 0, fromStage: "applied", toStage: "interviewing" }, rows, nowMs);
    assert.equal(out.show.body, "Designer at Acme.");
    assert.doesNotMatch(M.html(out.show), /applied in this pipeline/);
  });

  return failures;
}

if (process.env.PAINT_W_CHILD) {
  process.stdout.write(JSON.stringify({ tz: process.env.TZ, failures: runChecks() }));
} else {
  describe("PAINT W: recap and milestone count real dates in every time zone", () => {
    for (const tz of ZONES) {
      it("TZ=" + tz, () => {
        const r = spawnSync(process.execPath, [here], { env: { ...process.env, TZ: tz, PAINT_W_CHILD: "1" }, encoding: "utf8" });
        assert.equal(r.status, 0, r.stderr);
        const out = JSON.parse(r.stdout);
        assert.equal(out.tz, tz);
        assert.deepEqual(out.failures, [], tz + " failures:\n" + out.failures.join("\n"));
      });
    }
  });
}
