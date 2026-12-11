/**
 * HOLES BOARD — Today (today.js) and the Daily Brief (dawn.js) mounted in a
 * small DOM (tests/holes-board-dom.mjs), with their data seams stubbed:
 * JobBoredToday.data.getTodayQueue(), JobBoredDawn.data.getDawnViewModel()
 * and JobBored.getPipelineJobs().
 *
 * Each describe block names the finding it pins. DOM nodes are compared with
 * assert.ok(a === b): strict deepEqual walks the circular node graph.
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
const todayJs = read("today.js");
const dawnJs = read("dawn.js");
const companyCapJs = read("company-cap.js");

/** Fire the body-class observers the way a browser would after a class flip. */
function flipBody(env, cls) {
  env.document.body.className = cls;
  for (const mo of env.observers.slice()) {
    if (mo.targets.some((t) => t.target === env.document.body)) mo.cb([]);
  }
  env.flush();
}

function emit(env, type, detail) {
  env.fire(env.document, type, { detail });
  env.flush();
}

/* ------------------------------- Today -------------------------------- */

function mountToday({ bodyClass = "jb-v2", jobs = [] } = {}) {
  const env = createBoardEnv({ bodyClass, html: '<section data-region="today"></section>' });
  const w = env.window;
  w.JobBoredToday = { data: { getTodayQueue: () => ({ items: [], counts: {}, empty: true }) } };
  w.JobBored = { getPipelineJobs: () => jobs };
  vm.runInNewContext(todayJs, w, { filename: "today.js" });
  env.flush();
  const region = env.document.querySelector('[data-region="today"]');
  return { ...env, region };
}

const todayText = (t) => t.region.textContent;

describe("B2 · Today reads SHEETS' jb:data:* events", () => {
  it("should keep a loading signal sent before body.jb-v2 and show loading, not the first-run card", () => {
    const t = mountToday({ bodyClass: "" });
    emit(t, "jb:data:loading", { generation: 1 });
    flipBody(t, "jb-v2");
    assert.match(todayText(t), /Loading your pipeline/);
    assert.doesNotMatch(todayText(t), /Your pipeline is empty/);
  });

  it("should say the read failed on jb:data:failed", () => {
    const t = mountToday();
    emit(t, "jb:data:loading", { generation: 1 });
    emit(t, "jb:data:failed", { generation: 1, status: 500, message: "boom" });
    assert.match(todayText(t), /didn't load/);
  });

  it("should still accept today's jb:data:load-failed name", () => {
    const t = mountToday();
    emit(t, "jb:data:load-failed", {});
    assert.match(todayText(t), /didn't load/);
  });

  it("should ignore a loaded event from a generation older than the newest loading", () => {
    const t = mountToday();
    emit(t, "jb:data:loading", { generation: 2 });
    emit(t, "jb:data:loaded", { generation: 1, rowCount: 0 });
    assert.match(todayText(t), /Loading your pipeline/, "generation 1 is stale once 2 started");
    emit(t, "jb:data:loaded", { generation: 2, rowCount: 0 });
    assert.match(todayText(t), /Your pipeline is empty/);
  });
});

/* ------------------------------- Dawn --------------------------------- */

function lead(key, over = {}) {
  return { key, index: Number(key), title: `Role ${key}`, company: "Acme", stage: "researching", fitScore: 5, jobUrl: "", facts: [], nextStep: null, ...over };
}

function mountDawn({ bodyClass = "jb-v2", leads = [], jobs = null, withCap = false, html = "", letGo = null } = {}) {
  const env = createBoardEnv({ bodyClass, html: `${html}<section data-region="dawn"></section>` });
  const w = env.window;
  const state = { leads, letGo, vmCalls: 0 };
  w.JobBoredDawn = {
    data: {
      getDawnViewModel() {
        state.vmCalls += 1;
        return { leads: state.leads, letGo: state.letGo, snapshot: state.snapshot };
      },
    },
  };
  w.JobBored = { getPipelineJobs: () => jobs || state.leads };
  if (withCap) vm.runInNewContext(companyCapJs, w, { filename: "company-cap.js" });
  vm.runInNewContext(dawnJs, w, { filename: "dawn.js" });
  env.flush();
  const region = env.document.querySelector('[data-region="dawn"]');
  return { ...env, region, state };
}

const leadKeys = (d) => d.region.querySelectorAll("[data-leads-stepper] [data-lead-key]").map((n) => n.getAttribute("data-lead-key"));
const activeKey = (d) => {
  const a = d.region.querySelector('[data-leads-stepper] [data-stepper-active="true"]');
  return a ? a.getAttribute("data-lead-key") : null;
};
const rerender = (d) => emit(d, "jb:pipeline:rendered");

describe("B2 · the Daily Brief reads SHEETS' jb:data:* events", () => {
  it("should say the read failed on jb:data:failed", () => {
    const d = mountDawn({ jobs: [] });
    emit(d, "jb:data:failed", { generation: 1, status: 500, message: "boom" });
    assert.match(d.region.textContent, /pipeline didn't load/);
  });

  it("should ignore a loaded event from a generation older than the newest loading", () => {
    const d = mountDawn({ jobs: [] });
    emit(d, "jb:data:loading", { generation: 3 });
    emit(d, "jb:data:loaded", { generation: 2, rowCount: 0 });
    assert.match(d.region.textContent, /Loading your pipeline/);
    emit(d, "jb:data:loaded", { generation: 3, rowCount: 0 });
    assert.match(d.region.textContent, /No untouched roles waiting/);
  });
});

describe("B7 · the Daily Brief keeps the active lead and focus across a rebuild", () => {
  it("should keep the stepped-to lead active and focus on the chevron after new data", () => {
    const d = mountDawn({ leads: [lead("1"), lead("2"), lead("3")] });
    const next = d.region.querySelector('[data-leads-step="next"]');
    next.focus();
    d.fire(next, "click");
    assert.equal(activeKey(d), "2");
    d.state.leads = [lead("1", { title: "Renamed" }), lead("2"), lead("3")];
    rerender(d);
    const nextAfter = d.region.querySelector('[data-leads-step="next"]');
    assert.ok(nextAfter !== next, "the rebuild replaced the node");
    assert.equal(activeKey(d), "2", "the active lead is the same role");
    assert.ok(d.document.activeElement === nextAfter, "focus is on the new chevron");
  });

  it("should put focus back on the same lead's action button", () => {
    const d = mountDawn({ leads: [lead("1"), lead("2")] });
    d.region.querySelector('[data-lead-action="mark-expired"][data-key="2"]').focus();
    d.state.leads = [lead("0"), lead("1"), lead("2")];
    rerender(d);
    const f = d.document.activeElement;
    assert.equal(f.getAttribute("data-lead-action"), "mark-expired");
    assert.equal(f.getAttribute("data-key"), "2");
  });

  it("should follow a focused queue row to its lead's new position", () => {
    const d = mountDawn({ leads: [lead("1"), lead("2"), lead("3")] });
    d.region.querySelector('[data-leads-jump="2"]').focus(); // lead 3
    d.state.leads = [lead("3"), lead("1"), lead("2")];
    rerender(d);
    assert.equal(d.document.activeElement.getAttribute("data-leads-jump"), "0");
  });
});

describe("B9 · the Daily Brief re-renders on state signals, not legacy mutations", () => {
  it("should not observe #briefStats or #briefHeadline", () => {
    const d = mountDawn({ leads: [lead("1")], html: '<div id="briefStats"></div><p id="briefHeadline"></p>' });
    const watched = d.observers.flatMap((mo) => mo.targets.map((t) => t.target));
    assert.ok(!watched.includes(d.document.getElementById("briefStats")), "#briefStats is not observed");
    assert.ok(!watched.includes(d.document.getElementById("briefHeadline")), "#briefHeadline is not observed");
  });

  it("should re-read the view model on jb:write:succeeded", () => {
    const d = mountDawn({ leads: [lead("1")] });
    const before = d.state.vmCalls;
    emit(d, "jb:write:succeeded", { jobKey: "1" });
    assert.ok(d.state.vmCalls > before);
  });
});

describe("R5 · the Daily Brief caps only New and Researching leads, with a Show all toggle", () => {
  it("should never hide a later-stage lead behind the company cap", () => {
    const leads = ["1", "2", "3", "4", "5"].map((k) => lead(k, { stage: "applied" }));
    const d = mountDawn({ leads, withCap: true });
    assert.deepEqual(leadKeys(d), ["1", "2", "3", "4", "5"]);
    assert.equal(d.region.querySelector("[data-leads-show-all]"), null);
  });

  it("should cap triage leads and toggle Show all / Show fewer, keeping focus on the toggle", () => {
    const leads = [
      lead("1", { fitScore: 9 }), lead("2", { fitScore: 8 }), lead("3", { fitScore: 7, stage: "new" }),
      lead("4", { fitScore: 6 }), lead("5", { fitScore: 5, stage: "interviewing" }),
    ];
    const d = mountDawn({ leads, withCap: true });
    assert.deepEqual(leadKeys(d), ["1", "2", "3", "5"], "the fourth triage Acme lead is capped; the interviewing one is not");
    const toggle = d.region.querySelector("[data-leads-show-all]");
    assert.ok(toggle && toggle.tagName.toLowerCase() === "button", "the note is a button");
    assert.equal(toggle.getAttribute("aria-expanded"), "false");
    assert.match(toggle.textContent, /Show all \(\+1 from Acme hidden\)/);
    toggle.focus();
    d.fire(toggle, "click");
    d.flush();
    assert.deepEqual(leadKeys(d), ["1", "2", "3", "4", "5"]);
    const after = d.region.querySelector("[data-leads-show-all]");
    assert.equal(after.getAttribute("aria-expanded"), "true");
    assert.equal(after.textContent, "Show fewer");
    assert.ok(d.document.activeElement === after, "focus stays on the toggle");
    d.fire(after, "click");
    d.flush();
    assert.deepEqual(leadKeys(d), ["1", "2", "3", "5"]);
  });
});

describe("Grok nit · Draft cover letter brings the dossier into view", () => {
  it("should open the role, ask for the cover letter and scroll to the role region", () => {
    const d = mountDawn({ leads: [lead("1")], html: '<section data-region="role"></section>' });
    const opened = [];
    const actions = [];
    d.window.JobBoredFlowing = { openRole: { set: (k) => opened.push(k) } };
    d.document.addEventListener("jb:role:action", (e) => actions.push(e.detail));
    const role = d.document.querySelector('[data-region="role"]');
    let scrolled = 0;
    role.scrollIntoView = () => { scrolled += 1; };
    d.fire(d.region.querySelector('[data-lead-action="draft-cover"]'), "click");
    assert.deepEqual(opened, ["1"]);
    assert.equal(actions.length, 1);
    assert.equal(actions[0].action, "resume-cover");
    assert.equal(scrolled, 1, "the role region is scrolled into view");
  });
});

describe("BRIEF-MOVES · Let these go writes to the job it rendered, settled by result", () => {
  /* A tiny pipeline + sheets-writeback stand-in: refs are job objects, and
     indexOfJobRef follows the object through a reorder (as liveJob does). */
  /* The live Sheet the read-before-write check sees; null = same as the
     loaded rows. Cells: B title, C company, E link, M status, P follow-up. */
  function cellsOf(r) {
    const c = new Array(16).fill("");
    c[1] = r.title; c[2] = r.company; c[4] = r.link; c[12] = r.status; c[15] = r.followUpDate || "";
    return c;
  }

  function pipeline(d, rows) {
    const state = { rows, sheet: null, cellWrites: [], applyOk: true };
    d.window.JobBored = { getPipelineJobs: () => state.rows };
    d.window.JobBoredApp = {
      sheetsWrite: {
        jobRefAt: (i) => {
          const r = state.rows[i];
          if (!r) return null;
          // sheets-writeback's target: a dossier role id wins the key, link/title/company ride along.
          return { job: r, key: r.roleId || `link::${r.link}`, sid: "s1", link: r.link, title: r.title.toLowerCase(), company: r.company.toLowerCase() };
        },
        sheetsValuesGet: () => Promise.resolve({ values: (state.sheet || state.rows).map(cellsOf) }),
        indexOfJobRef: (ref) => state.rows.indexOf(ref.job),
        applyCells: (patches, opts) => {
          state.cellWrites.push({ patches, job: opts.jobRef.job });
          return Promise.resolve(state.applyOk);
        },
      },
      pipelineController: {
        applyPipelineCellPatches: (k, p) => { state.rows[Number(k)].followUpDate = p[0].value; },
      },
    };
    return state;
  }

  function withAdapter(d, state, result, undoResult = { ok: true }) {
    const calls = { moves: [], undos: 0 };
    d.window.JobBoredPipelineTransitionAdapter = {
      move(payload) {
        calls.moves.push({ ...payload, job: state.rows[Number(payload.jobKey)] });
        const r = typeof result === "function" ? result() : { ...result };
        if (r && r.ok && !r.fellBack) {
          state.rows[Number(payload.jobKey)].status = "Passed";
          r.undo = () => { calls.undos += 1; return Promise.resolve(undoResult); };
        }
        return Promise.resolve(r);
      },
    };
    return calls;
  }

  async function settle(d) {
    for (let i = 0; i < 16; i += 1) {
      await Promise.resolve();
      d.flush();
    }
  }

  const acme = () => ({ title: "Ops Lead", company: "Acme", status: "Applied", link: "https://x.test/acme" });
  const globex = () => ({ title: "Ops Lead", company: "Globex", status: "Applied", link: "https://x.test/globex" });
  const item = (key, company, extra = {}) => ({ key, index: Number(key), title: "Ops Lead", company, days: 41, detail: "Applied 41 days ago · no reply", ...extra });

  it("should close the rendered job even after the Sheet reorders, and Undo it by ref", async () => {
    const d = mountDawn({ letGo: { items: [item("0", "Acme"), item("1", "Globex")], total: 2, thresholdDays: 30 } });
    const state = pipeline(d, [acme(), globex()]);
    const calls = withAdapter(d, state, { ok: true });
    emit(d, "jb:pipeline:rendered"); // re-render so refs are captured against these rows
    state.rows.reverse(); // a sort lands between render and click
    d.state.letGo = { items: [item("0", "Globex"), item("1", "Acme")], total: 2, thresholdDays: 30 };
    d.region.querySelector('[data-letgo-id="close:0"]').click();
    await settle(d);
    assert.equal(calls.moves[0].job.company, "Acme", "the move targets the job that was rendered at 0");
    assert.equal(calls.moves[0].jobKey, "1", "at its current position");
    assert.match(d.region.textContent, /Acme moved to Passed/);
    d.region.querySelector('[data-letgo-id="undo:link::https://x.test/acme"]').click();
    await settle(d);
    assert.equal(calls.undos, 1);
  });

  it("should not Undo over a later change to the role", async () => {
    const d = mountDawn({ letGo: { items: [item("0", "Acme")], total: 1, thresholdDays: 30 } });
    const state = pipeline(d, [acme()]);
    const calls = withAdapter(d, state, { ok: true });
    emit(d, "jb:pipeline:rendered");
    d.region.querySelector('[data-letgo-id="close:0"]').click();
    await settle(d);
    state.rows[0].status = "Interviewing"; // changed in the Sheet, then refreshed
    d.region.querySelector('[data-letgo-id="undo:link::https://x.test/acme"]').click();
    await settle(d);
    assert.equal(calls.undos, 0, "no rollback over Interviewing");
    assert.match(d.region.textContent, /changed since you closed it/);
  });

  it("should retry the same job after a failure, wherever it moved", async () => {
    const d = mountDawn({ letGo: { items: [item("0", "Acme"), item("1", "Globex")], total: 2, thresholdDays: 30 } });
    const state = pipeline(d, [acme(), globex()]);
    let first = true;
    const calls = withAdapter(d, state, () => (first ? ((first = false), { ok: false, code: "write_failed" }) : { ok: true }));
    emit(d, "jb:pipeline:rendered");
    d.region.querySelector('[data-letgo-id="close:0"]').click();
    await settle(d);
    assert.match(d.region.textContent, /Acme is still in Applied/);
    state.rows.reverse();
    d.state.letGo = { items: [item("0", "Globex")], total: 1, thresholdDays: 30 };
    d.region.querySelector('[data-letgo-id="retry:link::https://x.test/acme"]').click();
    await settle(d);
    assert.equal(calls.moves[1].job.company, "Acme");
    assert.equal(state.rows.find((r) => r.company === "Globex").status, "Applied", "Globex untouched");
  });

  it("should write Keep waiting to the rendered job by ref, once, and sync the date locally", async () => {
    const d = mountDawn({ letGo: { items: [item("0", "Acme"), item("1", "Globex")], total: 2, thresholdDays: 30 } });
    const state = pipeline(d, [acme(), globex()]);
    emit(d, "jb:pipeline:rendered");
    state.rows.reverse();
    d.state.letGo = { items: [item("0", "Globex"), item("1", "Acme")], total: 2, thresholdDays: 30 };
    d.region.querySelector('[data-letgo-id="wait:0"]').click(); // rendered before the sort: Acme
    d.flush(); // re-render: Acme is now row 1
    d.region.querySelector('[data-letgo-id="wait:1"]').click(); // same job, pending: blocked
    await settle(d);
    assert.equal(state.cellWrites.length, 1);
    assert.equal(state.cellWrites[0].job.company, "Acme");
    assert.equal(state.cellWrites[0].patches[0].column, "P");
    assert.equal(state.rows.find((r) => r.company === "Acme").followUpDate, state.cellWrites[0].patches[0].value);
    assert.equal(state.rows.find((r) => r.company === "Globex").followUpDate, undefined);
  });

  it("should refuse Undo when the Sheet gained a row with the same link", async () => {
    const d = mountDawn({ letGo: { items: [item("0", "Acme")], total: 1, thresholdDays: 30 } });
    const state = pipeline(d, [acme()]);
    const calls = withAdapter(d, state, { ok: true });
    emit(d, "jb:pipeline:rendered");
    d.region.querySelector('[data-letgo-id="close:0"]').click();
    await settle(d);
    state.sheet = [{ ...acme(), status: "Offer" }, { ...state.rows[0] }]; // a twin inserted above it
    d.region.querySelector('[data-letgo-id="undo:link::https://x.test/acme"]').click();
    await settle(d);
    assert.equal(calls.undos, 0);
    assert.match(d.region.textContent, /listed twice in your Sheet/);
  });

  it("should refuse Undo when the Sheet says the role moved on, even if the page has not refreshed", async () => {
    const d = mountDawn({ letGo: { items: [item("0", "Acme")], total: 1, thresholdDays: 30 } });
    const state = pipeline(d, [acme()]);
    const calls = withAdapter(d, state, { ok: true });
    emit(d, "jb:pipeline:rendered");
    d.region.querySelector('[data-letgo-id="close:0"]').click();
    await settle(d);
    state.sheet = [{ ...state.rows[0], status: "Interviewing" }]; // edited in the Sheet; page still says Passed
    d.region.querySelector('[data-letgo-id="undo:link::https://x.test/acme"]').click();
    await settle(d);
    assert.equal(calls.undos, 0);
    assert.match(d.region.textContent, /interviewing in your Sheet now/i);
  });

  it("should refuse Try again once the role advanced in the Sheet", async () => {
    const d = mountDawn({ letGo: { items: [item("0", "Acme")], total: 1, thresholdDays: 30 } });
    const state = pipeline(d, [acme()]);
    const calls = withAdapter(d, state, { ok: false, code: "write_failed" });
    emit(d, "jb:pipeline:rendered");
    d.region.querySelector('[data-letgo-id="close:0"]').click();
    await settle(d);
    state.sheet = [{ ...acme(), status: "Interviewing", followUpDate: "2026-12-20" }];
    d.region.querySelector('[data-letgo-id="retry:link::https://x.test/acme"]').click();
    await settle(d);
    assert.equal(calls.moves.length, 1, "no second move");
    assert.match(d.region.textContent, /left as is/);
    assert.equal(d.region.querySelector('[data-letgo-id="retry:link::https://x.test/acme"]'), null, "nothing to retry");
    assert.match(d.region.textContent, /interviewing in your Sheet now/i);
  });

  it("should refuse Keep waiting when the Sheet already has a follow-up date", async () => {
    const d = mountDawn({ letGo: { items: [item("0", "Acme")], total: 1, thresholdDays: 30 } });
    const state = pipeline(d, [acme()]);
    emit(d, "jb:pipeline:rendered");
    state.sheet = [{ ...acme(), followUpDate: "2026-11-20" }];
    d.region.querySelector('[data-letgo-id="wait:0"]').click();
    await settle(d);
    assert.equal(state.cellWrites.length, 0);
    assert.match(d.region.textContent, /follow-up date in your Sheet now/);
  });

  it("should find a role whose key is a dossier role id by its link in the Sheet (PR172-B2)", async () => {
    const d = mountDawn({ letGo: { items: [item("0", "Acme")], total: 1, thresholdDays: 30 } });
    const state = pipeline(d, [{ ...acme(), roleId: "manual:role-1" }]);
    const calls = withAdapter(d, state, { ok: true });
    emit(d, "jb:pipeline:rendered");
    d.region.querySelector('[data-letgo-id="close:0"]').click();
    await settle(d);
    assert.equal(calls.moves.length, 1, "the check found the row and the move ran");
    assert.doesNotMatch(d.region.textContent, /no longer in your Sheet/);
  });

  it("should offer no one-tap action on a posting listed twice", () => {
    const d = mountDawn({ letGo: { items: [item("0", "Acme", { duplicate: true })], total: 1, thresholdDays: 30 } });
    pipeline(d, [acme(), acme()]);
    emit(d, "jb:pipeline:rendered");
    assert.equal(d.region.querySelector('[data-letgo-id="close:0"]'), null);
    assert.match(d.region.textContent, /Listed twice in your Sheet/);
  });

  it("should say nothing is cold when the list is empty", () => {
    const d = mountDawn({ letGo: { items: [], total: 0, thresholdDays: 30 } });
    assert.match(d.region.textContent, /Nothing to let go/);
  });

  it("should forget the recap snapshot on sign-out and not recreate it on the next render", () => {
    const d = mountDawn({ letGo: { items: [], total: 0, thresholdDays: 30 } });
    d.state.snapshot = { v: 2, at: 1, sheet: "h", rows: { a: 0 } };
    emit(d, "jb:data:loaded", { generation: 1 });
    assert.ok(d.window.localStorage.getItem("jb-brief-seen"), "a successful read saves the baseline");
    d.window.JobBoredDawn.clearPrivateState();
    assert.equal(d.window.localStorage.getItem("jb-brief-seen"), null);
    d.state.snapshot = { v: 2, at: 2, sheet: "h", rows: {} }; // what the signed-out page would hold
    emit(d, "jb:pipeline:rendered");
    assert.equal(d.window.localStorage.getItem("jb-brief-seen"), null, "only a fresh Sheet read saves again");
  });

  it("should save the baseline once per successful read, not on every render", () => {
    const d = mountDawn({ letGo: { items: [], total: 0, thresholdDays: 30 } });
    d.state.snapshot = { v: 2, at: 1, sheet: "h", rows: { a: 0 } };
    emit(d, "jb:data:loaded", { generation: 1 });
    d.state.snapshot = { v: 2, at: 2, sheet: "h", rows: { a: 1 } };
    emit(d, "jb:pipeline:rendered");
    assert.match(d.window.localStorage.getItem("jb-brief-seen"), /"a":0/);
  });
});
