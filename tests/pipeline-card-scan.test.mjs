/**
 * Pipeline card scan: Discovered cards read at a glance without cramping.
 *
 * Pins the owner complaint (2026-12): the fact line is "mode · place · pay"
 * and wraps to two lines instead of ellipsizing one; a Discovered card shows
 * at most two tag chips plus a "+N" and no recruiter Next action; open
 * columns get 220 px; on a fine pointer the hover tools get their own strip
 * at the card's foot instead of sitting on top of the text.
 *
 * The board is mounted the way tests/holes-board-pipeline.test.mjs mounts it:
 * pipeline.js as a classic script on tests/holes-board-dom.mjs.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { createBoardEnv } from "./holes-board-dom.mjs";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const pipelineJs = readFileSync(join(repoRoot, "pipeline.js"), "utf8");
const pipelineCss = readFileSync(join(repoRoot, "pipeline.css"), "utf8");

const STAGE_KEYS = ["new", "researching", "applied", "phone-screen", "interviewing", "offer", "rejected", "passed", "expired"];

function viewModelFrom(jobs) {
  const byStage = Object.fromEntries(STAGE_KEYS.map((k) => [k, []]));
  jobs.forEach((j, i) => {
    byStage[j.stage].push({ jobKey: String(i), role: j.title, company: j.company, fitScore: j.fit ?? null, index: i });
  });
  const stages = STAGE_KEYS.map((key) => ({ key, label: key, cards: byStage[key] }));
  return { stages, untriaged: byStage.new.slice(), empty: jobs.length === 0 };
}

function mountBoard(jobs) {
  const env = createBoardEnv({ html: '<section data-region="pipeline"></section>' });
  const w = env.window;
  const recruiterCalls = [];
  w.JobBoredDawn = { data: { getPipelineViewModel: () => viewModelFrom(jobs) } };
  w.JobBored = { getPipelineJobs: () => jobs };
  w.JobBoredRecruiterStrip = {
    renderCompact(mount, data) {
      recruiterCalls.push(String(data.jobKey));
      mount.innerHTML = '<div class="jb-recruiter-strip">Next action</div>';
    },
  };
  vm.runInNewContext(pipelineJs, w, { filename: "pipeline.js" });
  env.flush();
  const region = env.document.querySelector('[data-region="pipeline"]');
  return { region, recruiterCalls, api: w.JobBoredPipeline };
}

function card(region, key) {
  return region.querySelector(`.pipe-sticker[data-stable-key="${key}"]`);
}

const DISCOVERED = {
  stage: "new",
  title: "Senior Performance Marketing Manager",
  company: "Northwind",
  location: "Austin, TX",
  workMode: "hybrid",
  salary: "$140k–$165k",
  source: "Ashby",
  tags: "Performance, Paid Media, FullTime",
  fit: 8,
};

describe("card fact line: work mode · location · salary", () => {
  it("should lead with the work mode from column Z when the location does not say it", () => {
    const { api } = mountBoard([]);
    assert.equal(
      api.cardMetaLine({ workMode: "hybrid", location: "Austin, TX" }, "$140k–$165k"),
      "Hybrid · Austin, TX · $140k–$165k",
    );
    assert.equal(api.cardMetaLine({ workMode: "onsite", location: "New York, NY" }, ""), "On-site · New York, NY");
    assert.equal(api.cardMetaLine({ workMode: "remote", location: "" }, "$150k"), "Remote · $150k");
  });

  it("should not repeat a mode the location already names", () => {
    const { api } = mountBoard([]);
    assert.equal(
      api.cardMetaLine({ workMode: "remote", location: "U.S. remote" }, "$135,000–$180,000"),
      "U.S. remote · $135,000–$180,000",
    );
    assert.equal(api.cardMetaLine({ workMode: "hybrid", location: "Hybrid - Denver" }, ""), "Hybrid - Denver");
  });

  it("should leave an unknown or unrecognised mode out", () => {
    const { api } = mountBoard([]);
    assert.equal(api.cardMetaLine({ workMode: "", location: "Austin, TX" }, "$1"), "Austin, TX · $1");
    assert.equal(api.cardMetaLine({ workMode: "flexible", location: "Austin, TX" }, ""), "Austin, TX");
    assert.equal(api.cardMetaLine(null, ""), "");
  });

  it("should render the composed line on the card", () => {
    const { region } = mountBoard([DISCOVERED]);
    const meta = card(region, "0").querySelector(".pipe-sticker__meta");
    assert.ok(meta, "the card renders its fact line");
    assert.equal(meta.textContent, "Hybrid · Austin, TX · $140k–$165k");
  });

  it("should wrap the fact line to two lines instead of ellipsizing one", () => {
    const rule = /\.pipe-sticker__meta \{([^}]*)\}/.exec(pipelineCss);
    assert.ok(rule, "pipeline.css styles .pipe-sticker__meta");
    assert.doesNotMatch(rule[1], /white-space:\s*nowrap/, "the fact line must not be a single nowrap line");
    assert.match(rule[1], /-webkit-line-clamp:\s*2/, "the fact line clamps at two lines");
  });
});

describe("Discovered (new) cards", () => {
  it("should show two chips and fold the rest into a +N", () => {
    const { region } = mountBoard([DISCOVERED]);
    const chips = card(region, "0").querySelectorAll(".pipe-sticker__detail > span");
    assert.equal(chips.length, 3, "two chips and one +N");
    assert.equal(chips[0].textContent, "Performance");
    assert.equal(chips[1].textContent, "Paid Media");
    const more = card(region, "0").querySelector(".pipe-sticker__chip-more");
    assert.ok(more, "the +N chip renders");
    assert.match(more.textContent, /^\+2 more: FullTime, Ashby$/, "+N names what it hides for screen readers");
    assert.equal(more.getAttribute("title"), "FullTime, Ashby");
  });

  it("should not render a +N when everything fits, and should drop duplicates", () => {
    const { api } = mountBoard([]);
    const two = api.cardChips({ tags: "Growth", source: "Lever" }, 2);
    assert.deepEqual([...two.shown], ["Growth", "Lever"]);
    assert.equal(two.hidden.length, 0);
    const dup = api.cardChips({ tags: "Ashby; growth | Growth", source: "ashby" }, 2);
    assert.deepEqual([...dup.shown], ["Ashby", "growth"]);
    assert.equal(dup.hidden.length, 0);
    assert.equal(api.cardChips({}, 2).shown.length, 0);
  });

  it("should keep tags that share a name with an Object.prototype key", () => {
    const { api } = mountBoard([]);
    const chips = api.cardChips({ tags: "Constructor, Go, SQL", source: "toString" }, 2);
    assert.deepEqual([...chips.shown], ["Constructor", "Go"]);
    assert.deepEqual([...chips.hidden], ["SQL", "toString"]);
    assert.equal(api.cardMetaLine({ workMode: "constructor", location: "Austin, TX" }, ""), "Austin, TX");
    assert.equal(api.cardMetaLine({ workMode: "__proto__", location: "" }, "$1"), "$1");
  });

  it("should not render the recruiter Next action box or a duplicate salary chip", () => {
    const { region, recruiterCalls } = mountBoard([
      DISCOVERED,
      { ...DISCOVERED, stage: "researching", title: "Growth Lead" },
    ]);
    const discovered = card(region, "0");
    assert.equal(discovered.querySelector(".pipe-sticker__recruiter-mount"), null, "no Next action on a Discovered card");
    assert.equal(discovered.querySelector(".pipe-sticker__salary"), null, "pay already reads in the fact line");
    assert.ok(card(region, "1").querySelector(".pipe-sticker__recruiter-mount"), "later stages keep the recruiter strip");
    assert.deepEqual(recruiterCalls, ["1"]);
  });

  it("should keep the stage menu and the Open dossier button on a Discovered card", () => {
    const stageMenuCalls = [];
    const env = createBoardEnv({ html: '<section data-region="pipeline"></section>' });
    const w = env.window;
    w.JobBoredDawn = { data: { getPipelineViewModel: () => viewModelFrom([DISCOVERED]) } };
    w.JobBored = { getPipelineJobs: () => [DISCOVERED] };
    w.JobBoredA11y = { stageMenu: { attach: (el, opts) => stageMenuCalls.push(opts.current) } };
    vm.runInNewContext(pipelineJs, w, { filename: "pipeline.js" });
    env.flush();
    const region = env.document.querySelector('[data-region="pipeline"]');
    assert.ok(card(region, "0").querySelector('[data-card-action="open"]'), "the title still opens the dossier");
    assert.deepEqual(stageMenuCalls, ["new"]);
  });

  it("should show the chips at rest and wrap them inside the card", () => {
    assert.match(
      pipelineCss,
      /\.pipe-sticker\[data-stage="new"\] \.pipe-sticker__detail \{[^}]*display:\s*flex;[^}]*flex-wrap:\s*wrap;[^}]*overflow:\s*hidden;/,
    );
    assert.match(
      pipelineCss,
      /\.pipe-sticker\[data-stage="new"\]\[data-selected="true"\] \.pipe-sticker__meta \{[^}]*display:\s*block;[^}]*-webkit-line-clamp:\s*unset;/,
      "a selected Discovered card keeps its whole fact line, so salary is never clamped away",
    );
  });
});

describe("board room", () => {
  it("should give open columns at least 220 px", () => {
    assert.ok(pipelineCss.includes("--pipe-col-open: minmax(220px, 1fr);"));
    assert.ok(pipelineCss.includes("--pipe-col-collapsed: 56px;"), "collapsed rails stay 56 px");
  });

  it("should reserve a foot strip for the hover tools on a fine pointer", () => {
    const fine = pipelineCss.slice(pipelineCss.indexOf("@media (pointer: fine)"));
    assert.match(
      fine,
      /\.pipe-sticker:not\(\[data-selected="true"\]\) \{\s*padding-block-end:\s*44px;/,
      "a resting card reserves room for its 28 px tools at bottom: 8px",
    );
  });

  it("should give a selected card's title the full head row", () => {
    assert.match(
      pipelineCss,
      /:not\(\[data-view="list"\]\) \.pipe-sticker\[data-selected="true"\] \.pipe-sticker__id \{\s*grid-column: 1 \/ 4;/,
    );
  });
});
