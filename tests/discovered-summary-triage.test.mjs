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

function mountBoard(jobs, { adapter, files = [] } = {}) {
  const env = createBoardEnv({ html: '<section data-region="pipeline"></section>' });
  const w = env.window;
  w.JobBoredDawn = { data: { getPipelineViewModel: () => viewModelFrom(jobs) } };
  w.JobBored = { getPipelineJobs: () => jobs };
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

describe("why it matched", () => {
  const { api } = mountBoard([]);

  it("should lead with the fit score and the scorer's matches from Fit Assessment", () => {
    const line = api.cardWhyLine({
      fitScore: 8,
      workMode: "remote",
      tags: "Ignored, Tags",
      fitAssessment: "Strong fit (score: 8/10). Great overlap. Matches: React · Node.js · design systems. Concerns: on-call.",
    });
    assert.equal(line, "Fit 8 · matches React, Node.js, design systems · remote");
  });

  it("should fall back to the row's tags and say the work mode in plain words", () => {
    assert.equal(api.cardWhyLine({ fitScore: 7, workMode: "onsite", tags: "Growth; SQL" }), "Fit 7 · matches Growth, SQL · on-site");
    assert.equal(api.cardWhyLine({ tags: "Growth" }), "matches Growth", "no score, no mode: just the match");
  });

  it("should stay within about 70 characters by dropping terms, then the mode", () => {
    const long = { fitScore: 9, workMode: "hybrid", tags: "Distributed systems engineering, Observability platforms, Kubernetes operators" };
    const line = api.cardWhyLine(long);
    assert.ok(line.length <= 70, `${line.length}: ${line}`);
    assert.match(line, /^Fit 9 · matches Distributed systems engineering/);
    const huge = api.cardWhyLine({ fitScore: 6, tags: "x".repeat(120) });
    assert.ok(huge.length <= 70 && huge.endsWith("…"), huge);
  });

  it("should hide when the row names nothing it matched", () => {
    assert.equal(api.cardWhyLine({ fitScore: 8, workMode: "remote", salary: "$1" }), "");
    assert.equal(api.cardWhyLine({ fitScore: 8, fitAssessment: "Strong fit (score: 8/10). Fit rationale: General fit." }), "");
    assert.equal(api.cardWhyLine(null), "");
  });

  it("should render on the card with a screen-reader label, as text", () => {
    const { region } = mountBoard([{ ...DISCOVERED, tags: "<script>x</script>, React" }]);
    const why = card(region, "0").querySelector(".pipe-sticker__why");
    assert.ok(why);
    assert.equal(why.textContent, "Why it matched: Fit 8 · matches <script>x</script>, React · remote");
    assert.equal(why.querySelector("script"), null);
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
