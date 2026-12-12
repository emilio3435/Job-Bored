/**
 * Discovered triage: summary, "why it matched", and Keep / Skip with Undo.
 *
 * The daily batch of Discovered roles should be quick to read and sort:
 *   - the posting's one-line summary (Sheet column AD) shows on the card,
 *     read only when AD1 is headed "Summary" and always rendered as text;
 *   - a short "why it matched" line comes from data already on the row;
 *   - Keep moves the role to Researching and Skip to Passed through the
 *     board's one move path (the transition adapter), whose toast carries
 *     Undo and whose jb:write:succeeded event names fromStage / toStage;
 *   - K and X do the same from a focused Discovered card.
 *
 * The board is mounted the way tests/pipeline-card-scan.test.mjs mounts it.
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
const pipelineJs = read("pipeline.js");

const STAGE_KEYS = ["new", "researching", "applied", "phone-screen", "interviewing", "offer", "rejected", "passed", "expired"];
const STAGE_BY_STATUS = { New: "new", Researching: "researching", Passed: "passed" };

function viewModelFrom(jobs) {
  const byStage = Object.fromEntries(STAGE_KEYS.map((k) => [k, []]));
  jobs.forEach((j, i) => {
    const stage = j.stage || STAGE_BY_STATUS[j.status] || "new";
    byStage[stage].push({ jobKey: String(i), role: j.title, company: j.company, fitScore: j.fitScore ?? null, index: i });
  });
  const stages = STAGE_KEYS.map((key) => ({ key, label: key, cards: byStage[key] }));
  return { stages, untriaged: byStage.new.slice(), empty: jobs.length === 0 };
}

function mountBoard(jobs, { adapter, files = [], before } = {}) {
  const env = createBoardEnv({ html: '<section data-region="pipeline"></section>' });
  const w = env.window;
  w.JobBoredDawn = { data: { getPipelineViewModel: () => viewModelFrom(jobs) } };
  w.JobBored = { getPipelineJobs: () => jobs };
  if (before) before(w, env);
  for (const f of files) vm.runInNewContext(read(f), w, { filename: f });
  if (adapter) w.JobBoredPipelineTransitionAdapter = adapter;
  vm.runInNewContext(pipelineJs, w, { filename: "pipeline.js" });
  env.flush();
  const region = env.document.querySelector('[data-region="pipeline"]');
  return { env, w, region, api: w.JobBoredPipeline };
}

const card = (region, key) => region.querySelector(`.pipe-sticker[data-stable-key="${key}"]`);
const tick = () => new Promise((r) => setImmediate(r));

const DISCOVERED = {
  status: "New",
  title: "Senior Frontend Engineer",
  company: "Northwind",
  location: "Austin, TX",
  workMode: "remote",
  salary: "$160k–$190k",
  source: "Ashby",
  tags: "React, TypeScript",
  fitScore: 8,
  summary: "Build the accessible component library behind the booking flow.",
};

/* ------------------------------ Sheet read ------------------------------ */

function loadSheetsRead() {
  const w = { JobBoredApp: {}, console };
  w.window = w;
  vm.runInNewContext(read("sheets-read-load.js"), w, { filename: "sheets-read-load.js" });
  return w.JobBoredApp.sheetsRead;
}

/** A Pipeline grid A..AD (30 columns) with one data row. */
function grid(adHeader, adValue) {
  const header = Array.from({ length: 29 }, (_, i) => `H${i}`);
  const row = Array.from({ length: 29 }, () => "");
  row[0] = "2026-12-10";
  row[1] = "Senior Frontend Engineer";
  row[2] = "Northwind";
  row[4] = "https://jobs.example.test/1";
  row[7] = "8";
  if (adHeader !== undefined) header.push(adHeader);
  if (adValue !== undefined) row.push(adValue);
  return [header, row];
}

describe("Sheet read: column AD is the summary only when AD1 says Summary", () => {
  const sheetsRead = loadSheetsRead();

  it("should read AD when AD1 is Summary", () => {
    const [job] = sheetsRead.parsePipelineCSV(grid("Summary", "  Build   the billing API.\n "));
    assert.equal(job.summary, "Build the billing API.", "whitespace collapses to one line");
  });

  it("should accept the header with surrounding spaces, as the worker does", () => {
    const [job] = sheetsRead.parsePipelineCSV(grid(" Summary ", "Own onboarding."));
    assert.equal(job.summary, "Own onboarding.");
  });

  it("should ignore AD under any other header, or with no header", () => {
    for (const header of ["Notes 2", "summary", "SUMMARY", "", "2026"]) {
      const [job] = sheetsRead.parsePipelineCSV(grid(header, "A user's own data"));
      assert.equal(job.summary, null, `AD1 = ${JSON.stringify(header)} is not the summary column`);
    }
    const [noHeader] = sheetsRead.parsePipelineCSV(grid(undefined, "Stray text in AD"));
    assert.equal(noHeader.summary, null, "a row wider than the header row is not read by position");
  });

  it("should leave an empty AD cell as null", () => {
    const [job] = sheetsRead.parsePipelineCSV(grid("Summary", "   "));
    assert.equal(job.summary, null);
    const [short] = sheetsRead.parsePipelineCSV(grid("Summary", undefined));
    assert.equal(short.summary, null);
  });

  it("should keep reading A–AC exactly as before", () => {
    const [job] = sheetsRead.parsePipelineCSV(grid("Summary", "x"));
    assert.equal(job.title, "Senior Frontend Engineer");
    assert.equal(job.company, "Northwind");
    assert.equal(job.fitScore, 8);
  });
});

/* -------------------------------- summary ------------------------------- */

describe("Discovered card summary", () => {
  it("should render the summary as one text line on a Discovered card", () => {
    const { region } = mountBoard([DISCOVERED]);
    const line = card(region, "0").querySelector(".pipe-sticker__summary");
    assert.ok(line, "the summary renders");
    assert.equal(line.textContent, DISCOVERED.summary);
  });

  it("should keep markup in a summary as literal text", () => {
    const xss = '<img src=x onerror="alert(1)"><b>Bold</b> & co';
    const { region } = mountBoard([{ ...DISCOVERED, summary: xss }]);
    const node = card(region, "0");
    assert.equal(node.querySelector(".pipe-sticker__summary").textContent, xss);
    assert.equal(node.querySelector("img"), null, "no element is created from the summary");
    assert.equal(node.querySelector(".pipe-sticker__summary b"), null);
  });

  it("should render nothing when the summary is empty, and nothing on later stages", () => {
    const { region } = mountBoard([
      { ...DISCOVERED, summary: "" },
      { ...DISCOVERED, status: "Researching", title: "Growth Lead" },
    ]);
    assert.equal(card(region, "0").querySelector(".pipe-sticker__summary"), null);
    assert.equal(card(region, "1").querySelector(".pipe-sticker__summary"), null, "only Discovered cards show it");
  });

  it("should carry the summary to the dossier through its card attributes", () => {
    const render = read("pipeline-render.js");
    assert.match(render, /_pair\("data-summary", job\.summary \? _clip\(job\.summary, 320\) : ""\)/);
    const dawn = read("dawn-data.js");
    assert.match(dawn, /summary: String\(_attr\(card, "data-summary"\) \|\| ""\)\.trim\(\)/);
  });

  it("should fill the dossier's one-line slot from the posting when there is no AI line", () => {
    const w = { console };
    w.window = w;
    for (const f of ["stage-registry.js", "jb-text.js", "dossier-field-provenance.js", "role-case-model.js", "role-case.js"]) {
      vm.runInNewContext(read(f), w, { filename: f });
    }
    const model = w.JobBoredCase.model;
    const deps = (job) => ({
      vm: { job: { stage: "new", ...job } },
      keywords: null, scorecard: null, manifest: null, health: null,
      stages: w.JobBoredStages, providerLabel: "", nowMs: Date.parse("2026-12-11T00:00:00Z"),
      parseDate: (v) => { const t = Date.parse(String(v || "")); return Number.isFinite(t) ? t : null; },
    });
    const fromPosting = model.buildCaseModel("0", deps({ role: "Engineer", summary: "Own the billing API.", enrichment: {} }));
    assert.equal(fromPosting.oneLine, "Own the billing API.");
    assert.equal(fromPosting.oneLineSource, "From the posting");
    const xss = model.buildCaseModel("0", deps({ role: "Engineer", summary: "<img src=x onerror=alert(1)>", enrichment: {} }));
    const mount = { innerHTML: "" };
    w.JobBoredCase.render(mount, xss);
    assert.ok(mount.innerHTML.includes("From the posting"), "the dossier labels where the line came from");
    assert.ok(mount.innerHTML.includes("&lt;img src=x onerror=alert(1)&gt;"), "the dossier escapes the summary");
    assert.ok(!mount.innerHTML.includes("<img src=x"), "and never emits it as markup");
    const ai = model.buildCaseModel("0", deps({ role: "Engineer", summary: "Own the billing API.", enrichment: { roleInOneLine: "AI line" } }));
    assert.equal(ai.oneLine, "AI line", "the AI line still wins");
    assert.equal(ai.oneLineSource, "AI summary");
    const none = model.buildCaseModel("0", deps({ role: "Engineer", enrichment: {} }));
    assert.equal(none.oneLine, "");
  });
});

/* ---------------------------- why it matched ---------------------------- */

describe("why it matched: explicit scorer matches only", () => {
  const { api } = mountBoard([]);
  const K = (matches, tail = " Concerns: on-call. Application: Easy.") =>
    `Strong fit (score: 8/10). Great overlap. Matches: ${matches}.${tail}`;

  it("should lead with the fit score and the scorer's matches from Fit Assessment", () => {
    const line = api.cardWhyLine({ fitScore: 8, workMode: "remote", tags: "Full-time, Engineering", fitAssessment: K("React · Node.js · design systems") });
    assert.equal(line, "Fit 8 · matches React, Node.js, design systems", "no work-mode word, no tags");
  });

  it("should keep a match that has its own full stops, up to Concerns or Application", () => {
    assert.equal(
      api.cardWhyLine({ fitScore: 7, fitAssessment: K("U.S. federal contracts · React") }),
      "Fit 7 · matches U.S. federal contracts, React",
    );
    assert.equal(
      api.cardWhyLine({ fitScore: 7, fitAssessment: "Strong fit (score: 7/10). Matches: Go · SQL. Application: Workday." }),
      "Fit 7 · matches Go, SQL",
    );
  });

  it("should not fall back to tags or the work mode", () => {
    assert.equal(api.cardWhyLine({ fitScore: 8, workMode: "remote", tags: "Full-time, Engineering" }), "");
    assert.equal(api.cardWhyLine({ fitScore: 8, workMode: "remote", salary: "$1" }), "");
  });

  it("should stay hidden for \"No matches:\" and for a scorer note with no Matches section", () => {
    assert.equal(api.cardWhyLine({ fitScore: 3, fitAssessment: "Low fit (score: 3/10). No matches: none found." }), "");
    assert.equal(api.cardWhyLine({ fitScore: 3, fitAssessment: "Low fit (score: 3/10). no matches: none." }), "");
    assert.equal(api.cardWhyLine({ fitScore: 8, fitAssessment: "Strong fit for X at Y (score: 8/10). Fit rationale: General fit." }), "");
    assert.equal(api.cardWhyLine(null), "");
  });

  it("should never show a bare score", () => {
    assert.equal(api.cardWhyLine({ fitScore: 9 }), "");
    assert.equal(api.cardWhyLine({ fitAssessment: K("Go") }), "matches Go", "matches without a score still read");
  });

  it("should stay within about 70 characters by dropping terms", () => {
    const line = api.cardWhyLine({ fitScore: 9, fitAssessment: K("Distributed systems engineering · Observability platforms · Kubernetes operators") });
    assert.ok(line.length <= 70, `${line.length}: ${line}`);
    assert.match(line, /^Fit 9 · matches Distributed systems engineering/);
    const huge = api.cardWhyLine({ fitScore: 6, fitAssessment: K("x".repeat(120)) });
    assert.ok(huge.length <= 70 && huge.endsWith("…"), huge);
  });

  it("should render on the card with a screen-reader label, as text", () => {
    const { region } = mountBoard([{ ...DISCOVERED, fitAssessment: K("<script>x</script> · React") }]);
    const why = card(region, "0").querySelector(".pipe-sticker__why");
    assert.ok(why);
    assert.equal(why.textContent, "Why it matched: Fit 8 · matches <script>x</script>, React");
    assert.equal(why.querySelector("script"), null);
  });

  it("should render no why line from tags alone", () => {
    const { region } = mountBoard([DISCOVERED]);
    assert.equal(card(region, "0").querySelector(".pipe-sticker__why"), null);
  });
});

/* ------------------------------- triage --------------------------------- */

function recordingAdapter(result = { ok: true, handled: true }) {
  const calls = [];
  return { calls, adapter: { move: (payload) => { calls.push(payload); return Promise.resolve(result); } } };
}

describe("Keep / Skip", () => {
  it("should render Keep and Skip, named for the role, only on Discovered cards", () => {
    const { region } = mountBoard([DISCOVERED, { ...DISCOVERED, status: "Researching", title: "Growth Lead" }]);
    const keep = card(region, "0").querySelector('[data-card-action="triage-keep"]');
    const skip = card(region, "0").querySelector('[data-card-action="triage-skip"]');
    assert.equal(keep.textContent, "Keep");
    assert.equal(skip.textContent, "Skip");
    assert.equal(keep.getAttribute("aria-label"), "Keep: Senior Frontend Engineer at Northwind");
    assert.equal(keep.getAttribute("aria-keyshortcuts"), "K");
    assert.equal(skip.getAttribute("aria-keyshortcuts"), "X");
    assert.equal(keep.getAttribute("type"), "button");
    assert.equal(card(region, "1").querySelector('[data-card-action="triage-keep"]'), null);
  });

  it("should move Keep to Researching through the board's move adapter", async () => {
    const { calls, adapter } = recordingAdapter();
    const { region } = mountBoard([DISCOVERED], { adapter });
    card(region, "0").querySelector('[data-card-action="triage-keep"]').click();
    await tick();
    assert.equal(calls.length, 1);
    assert.equal(calls[0].jobKey, "0");
    assert.equal(calls[0].fromStage, "new");
    assert.equal(calls[0].toStage, "researching");
    assert.equal(calls[0].source, "pipeline-board");
  });

  it("should move Skip to Passed through the same adapter", async () => {
    const { calls, adapter } = recordingAdapter();
    const { region } = mountBoard([DISCOVERED], { adapter });
    card(region, "0").querySelector('[data-card-action="triage-skip"]').click();
    await tick();
    assert.deepEqual(calls.map((c) => [c.fromStage, c.toStage]), [["new", "passed"]]);
  });

  it("should not open the dossier or start a second move while the first is in flight", async () => {
    const calls = [];
    const adapter = { move: (p) => { calls.push(p); return new Promise(() => {}); } };
    const { region, w } = mountBoard([DISCOVERED], { adapter });
    const opened = [];
    w.JobBoredFlowing = { openRole: { set: (k) => opened.push(k) } };
    const node = card(region, "0");
    node.querySelector('[data-card-action="triage-keep"]').click();
    node.querySelector('[data-card-action="triage-skip"]').click();
    assert.equal(calls.length, 1, "one move per card at a time");
    assert.equal(node.getAttribute("data-triage-pending"), "true");
    assert.equal(node.querySelector('[data-card-action="triage-skip"]').disabled, true);
    assert.deepEqual(opened, [], "a triage tap never opens the dossier");
  });

  it("should re-enable the card when the move is refused", async () => {
    const { adapter } = recordingAdapter({ ok: false, handled: true, code: "write_failed" });
    const { region } = mountBoard([DISCOVERED], { adapter });
    const node = card(region, "0");
    node.querySelector('[data-card-action="triage-keep"]').click();
    await tick();
    assert.equal(node.hasAttribute("data-triage-pending"), false);
    assert.equal(node.querySelector('[data-card-action="triage-keep"]').disabled, false);
  });
});

describe("K and X on a focused Discovered card", () => {
  function press(env, target, key, extra = {}) {
    return env.fire(target, "keydown", { props: { key, ...extra } });
  }

  it("should keep with K and skip with X", async () => {
    const { calls, adapter } = recordingAdapter({ ok: false, code: "x" });
    const { env, region } = mountBoard([DISCOVERED, { ...DISCOVERED, title: "Second" }], { adapter });
    const open0 = card(region, "0").querySelector('[data-card-action="open"]');
    open0.focus();
    const ev = press(env, open0, "k");
    assert.equal(ev.defaultPrevented, true);
    await tick();
    const open1 = card(region, "1").querySelector('[data-card-action="open"]');
    open1.focus();
    press(env, open1, "X");
    await tick();
    assert.deepEqual(calls.map((c) => [c.jobKey, c.toStage]), [["0", "researching"], ["1", "passed"]]);
  });

  it("should leave K and X alone with a modifier, while typing, or off a Discovered card", async () => {
    const { calls, adapter } = recordingAdapter();
    const { env, region } = mountBoard([DISCOVERED, { ...DISCOVERED, status: "Researching", title: "Growth Lead" }], { adapter });
    const open0 = card(region, "0").querySelector('[data-card-action="open"]');
    press(env, open0, "k", { metaKey: true });
    press(env, open0, "k", { ctrlKey: true });
    press(env, open0, "x", { altKey: true });
    press(env, open0, "k", { repeat: true });
    const search = region.querySelector("[data-pipeline-search]");
    assert.ok(search, "the board's search field");
    press(env, search, "k");
    press(env, card(region, "1").querySelector('[data-card-action="open"]'), "x");
    await tick();
    assert.equal(calls.length, 0);
  });
});

/* ------------------------- real adapter + Undo -------------------------- */

describe("Keep / Skip through the real adapter: the move event, and Undo", () => {
  function mountWithPlanner(rowStatus = "New", extra = []) {
    const jobs = [{ ...DISCOVERED }, ...extra];
    const writes = [];
    const row = { sheetRow: 7, status: rowStatus, notes: "", appliedDate: "", followUpDate: "", lastContact: "", dismissedAt: "" };
    const board = mountBoard(jobs, { files: ["flowing-writes.js", "pipeline-transitions.js", "pipeline-transition-adapter.js"] });
    board.w.JobBoredPipelineTransitionAdapter.host = {
      getRow: () => ({ ...row }),
      patchApi: { applyCells: async (patches) => { writes.push(patches); return true; } },
      applyLocal: (key, patches) => {
        for (const p of patches) {
          if (p.column !== "M") continue;
          row.status = p.value;
          jobs[Number(key)].status = p.value;
        }
      },
    };
    const events = [];
    board.env.document.addEventListener("jb:write:succeeded", (e) => events.push(e.detail));
    return { ...board, writes, events, row };
  }

  function toasts(env) {
    return env.document.querySelectorAll(".toast").map((t) => ({
      text: (t.querySelector(".toast-message") || t).textContent,
      action: t.querySelector(".toast-action-btn"),
    }));
  }

  it("should fire jb:write:succeeded with fromStage and toStage, like any move", async () => {
    const { region, events, writes } = mountWithPlanner();
    card(region, "0").querySelector('[data-card-action="triage-skip"]').click();
    for (let i = 0; i < 5; i++) await tick();
    assert.equal(writes.length, 1, "one Sheet write");
    assert.ok(writes[0].some((p) => p.column === "M" && p.value === "Passed"), "status M becomes Passed");
    assert.equal(events.length, 1);
    assert.equal(events[0].kind, "pipeline:move");
    assert.equal(events[0].fromStage, "new");
    assert.equal(events[0].toStage, "passed");
    assert.equal(String(events[0].jobKey), "0");
  });

  it("should offer Undo in the move toast, and Undo should put the role back in Discovered", async () => {
    const { env, region, events, writes, row } = mountWithPlanner();
    card(region, "0").querySelector('[data-card-action="triage-keep"]').click();
    for (let i = 0; i < 5; i++) await tick();
    assert.equal(row.status, "Researching");
    const moved = toasts(env).find((t) => /Researching/.test(t.text));
    assert.ok(moved, "the move names its stage in a toast");
    assert.equal(moved.action && moved.action.textContent, "Undo");
    moved.action.click();
    for (let i = 0; i < 5; i++) await tick();
    assert.equal(writes.length, 2, "Undo writes once more");
    assert.ok(writes[1].some((p) => p.column === "M" && p.value === "New"), "status M goes back to New");
    assert.equal(row.status, "New");
    const undone = events[1];
    assert.equal(undone.kind, "pipeline:move");
    assert.equal(undone.fromStage, "researching");
    assert.equal(undone.toStage, "new");
    assert.equal(undone.undo, true);
  });

  it("should move the card and hand focus to the next Discovered card after K", async () => {
    const { env, region } = mountWithPlanner("New", [{ ...DISCOVERED, title: "Second role" }]);
    const open0 = card(region, "0").querySelector('[data-card-action="open"]');
    open0.focus();
    env.fire(open0, "keydown", { props: { key: "k" } });
    for (let i = 0; i < 5; i++) await tick();
    env.flush();
    assert.equal(card(region, "0").getAttribute("data-stage"), "researching", "the kept role now sits in Researching");
    const next = card(region, "1").querySelector('[data-card-action="open"]');
    assert.equal(env.document.activeElement, next, "focus moves to the next Discovered card");
  });
});

/* ------------------------- Sol round 1 regressions ----------------------- */

/** A stage-menu stand-in: records each card's commitMove and paints the
 *  real trigger's data-action, so focus restoration has a Move button. */
function stageMenuStub(menus) {
  return (w) => {
    w.JobBoredA11y = {
      stageMenu: {
        attach(el, opts) {
          menus[opts.jobKey] = opts;
          const btn = w.document.createElement("button");
          btn.setAttribute("type", "button");
          btn.setAttribute("data-action", "move-to-stage");
          btn.setAttribute("aria-expanded", "false");
          el.appendChild(btn);
        },
      },
    };
  };
}

function deferredAdapter() {
  const calls = [];
  const pending = [];
  return {
    calls,
    settle: (result) => pending.shift()(result),
    adapter: { move: (p) => { calls.push(p); return new Promise((r) => pending.push(r)); } },
  };
}

function plannerHost(board, jobs) {
  const writes = [];
  const row = { sheetRow: 7, status: "New", notes: "", appliedDate: "", followUpDate: "", lastContact: "", dismissedAt: "" };
  board.w.JobBoredPipelineTransitionAdapter.host = {
    getRow: () => ({ ...row }),
    patchApi: { applyCells: async (patches) => { writes.push(patches); return true; } },
    applyLocal: (key, patches) => {
      for (const p of patches) if (p.column === "M") { row.status = p.value; jobs[Number(key)].status = p.value; }
    },
  };
  return { writes, row };
}

const PLANNER_FILES = ["flowing-writes.js", "pipeline-transitions.js", "pipeline-transition-adapter.js"];
const settleAll = async () => { for (let i = 0; i < 6; i++) await tick(); };

describe("B1: one move per role at a time, across Keep / Skip, the stage menu and a re-render", () => {
  it("should refuse a stage-menu move while Keep is still being written", async () => {
    const menus = {};
    const { calls, adapter, settle } = deferredAdapter();
    const { region } = mountBoard([DISCOVERED], { adapter, before: stageMenuStub(menus) });
    card(region, "0").querySelector('[data-card-action="triage-keep"]').click();
    const menuResult = await menus["0"].commitMove("0", "passed", "new");
    assert.equal(menuResult, false, "the menu reverts its label: nothing moved");
    assert.deepEqual(calls.map((c) => c.toStage), ["researching"], "only Keep reached the writer");
    settle({ ok: true, handled: true });
    await tick();
    const later = menus["0"].commitMove("0", "passed", "new");
    settle({ ok: true, handled: true });
    assert.equal(await later, true, "once Keep has landed the menu works again");
    assert.deepEqual(calls.map((c) => c.toStage), ["researching", "passed"]);
  });

  it("should keep the guard when a render replaces the card mid-flight", async () => {
    const jobs = [{ ...DISCOVERED }];
    const { calls, adapter, settle } = deferredAdapter();
    const { env, region, api } = mountBoard(jobs, { adapter });
    const first = card(region, "0");
    first.querySelector('[data-card-action="triage-keep"]').click();
    jobs[0].title = "Senior Frontend Engineer (renamed)";
    jobs[0].summary = "A different summary, so the card is redrawn.";
    api.scheduleRender();
    env.flush();
    const replaced = card(region, "0");
    assert.notEqual(replaced, first, "the render drew a new card node");
    assert.equal(replaced.getAttribute("data-triage-pending"), "true", "the new node still shows the move in flight");
    assert.equal(replaced.querySelector('[data-card-action="triage-skip"]').disabled, true);
    replaced.querySelector('[data-card-action="triage-skip"]').disabled = false;
    replaced.querySelector('[data-card-action="triage-skip"]').click();
    const open = replaced.querySelector('[data-card-action="open"]');
    open.focus();
    env.fire(open, "keydown", { props: { key: "x" } });
    await tick();
    assert.deepEqual(calls.map((c) => c.toStage), ["researching"], "Skip and X cannot start a second move");
    settle({ ok: false, handled: true, code: "write_failed" });
    await tick();
    env.flush();
    assert.equal(card(region, "0").querySelector('[data-card-action="triage-skip"]').disabled, false, "a refused move frees the role");
  });
});

describe("B2: an older Undo never overwrites a newer move", () => {
  it("should refuse Keep's Undo after the role was moved again, and write nothing", async () => {
    const menus = {};
    const jobs = [{ ...DISCOVERED }];
    const board = mountBoard(jobs, { files: PLANNER_FILES, before: stageMenuStub(menus) });
    const { writes, row } = plannerHost(board, jobs);
    const events = [];
    board.env.document.addEventListener("jb:write:succeeded", (e) => events.push(e.detail));
    const painted = () => board.env.document.querySelectorAll(".toast").map((t) => ({
      text: (t.querySelector(".toast-message") || t).textContent,
      action: t.querySelector(".toast-action-btn"),
    }));

    card(board.region, "0").querySelector('[data-card-action="triage-keep"]').click();
    await settleAll();
    const keepUndo = painted().find((t) => /Researching/.test(t.text)).action;
    assert.ok(keepUndo, "Keep offered Undo");
    // A newer move: the stage menu takes the role from Researching to Passed.
    assert.equal(await menus["0"].commitMove("0", "passed", "researching"), true);
    await settleAll();
    assert.equal(row.status, "Passed");
    assert.equal(writes.length, 2);

    keepUndo.click();
    await settleAll();
    assert.equal(writes.length, 2, "the stale Undo writes nothing");
    assert.equal(row.status, "Passed", "the newer move stands");
    assert.equal(events.length, 2, "and emits no move event");
    assert.ok(painted().some((t) => t.text === "This role has moved since. Nothing was undone."), "it says so plainly");
  });
});

describe("B3: K and X only as plain, committed keystrokes", () => {
  it("should ignore Shift, IME composition and keyCode 229", async () => {
    const { calls, adapter } = recordingAdapter();
    const { env, region } = mountBoard([DISCOVERED], { adapter });
    const open0 = card(region, "0").querySelector('[data-card-action="open"]');
    open0.focus();
    env.fire(open0, "keydown", { props: { key: "K", shiftKey: true } });
    env.fire(open0, "keydown", { props: { key: "x", isComposing: true } });
    env.fire(open0, "keydown", { props: { key: "x", keyCode: 229 } });
    await tick();
    assert.equal(calls.length, 0);
  });

  it("should ignore K and X while the expanded +N tag list's trigger has focus", async () => {
    const { calls, adapter } = recordingAdapter();
    const { env, region } = mountBoard([{ ...DISCOVERED, tags: "React, TypeScript, Go, SQL" }], { adapter });
    const more = card(region, "0").querySelector(".pipe-sticker__chip-more");
    assert.ok(more, "the +N trigger renders");
    more.click();
    assert.equal(more.getAttribute("aria-expanded"), "true");
    env.fire(more, "keydown", { props: { key: "x" } });
    env.fire(more, "keydown", { props: { key: "k" } });
    await tick();
    assert.equal(calls.length, 0);
  });
});

describe("#4: focus after triage", () => {
  it("should send focus to the next Discovered card, not the moved card's Move button", async () => {
    const menus = {};
    const jobs = [{ ...DISCOVERED }, { ...DISCOVERED, title: "Second role" }];
    const board = mountBoard(jobs, { files: PLANNER_FILES, before: stageMenuStub(menus) });
    plannerHost(board, jobs);
    const move0 = card(board.region, "0").querySelector('[data-action="move-to-stage"]');
    move0.focus();
    board.env.fire(move0, "keydown", { props: { key: "k" } });
    await settleAll();
    board.env.flush();
    assert.equal(card(board.region, "0").getAttribute("data-stage"), "researching");
    assert.equal(board.env.document.activeElement, card(board.region, "1").querySelector('[data-card-action="open"]'));
  });

  it("should not pull focus back after a refusal once the person has moved on", async () => {
    const { adapter, settle } = deferredAdapter();
    const { env, region } = mountBoard([DISCOVERED, { ...DISCOVERED, title: "Second role" }], { adapter });
    const keep0 = card(region, "0").querySelector('[data-card-action="triage-keep"]');
    keep0.focus();
    keep0.click();
    const elsewhere = card(region, "1").querySelector('[data-card-action="open"]');
    elsewhere.focus();
    settle({ ok: false, handled: true, code: "write_failed" });
    await tick();
    env.flush();
    assert.equal(env.document.activeElement, elsewhere, "focus stays where the person put it");
  });

  it("should give focus back to the control after a refusal when it fell to the page", async () => {
    const { adapter, settle } = deferredAdapter();
    const { env, region } = mountBoard([DISCOVERED, { ...DISCOVERED, title: "Second role" }], { adapter });
    const keep0 = card(region, "0").querySelector('[data-card-action="triage-keep"]');
    keep0.focus();
    keep0.click();
    env.document.activeElement = env.document.body;
    settle({ ok: false, handled: true, code: "write_failed" });
    await tick();
    env.flush();
    const active = env.document.activeElement;
    assert.equal(active.getAttribute("data-card-action"), "triage-keep");
    assert.equal(active.closest(".pipe-sticker").getAttribute("data-stable-key"), "0");
  });
});
