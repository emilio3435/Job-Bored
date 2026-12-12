/* tests/step-C.test.mjs — STEP lane C: a phone pass on the board and the runs log.

   Claims (SPEC-STEP-20261211 §C):
     C1  the stage menu has an explicit bottom-sheet mode: every stage is a row,
         the current one marked, focus trapped, Escape closes and focus returns,
         and the move goes through the injected commitMove; without the mode the
         desktop menu is unchanged;
     C1b the pipeline board turns that mode on at 430px and below, keeping its
         filtered destinations and its write callback;
     C1c the sheet's rows are at least 44px and the sheet sits on the bottom edge;
     C2  with no stored density the board is compact at 430px and below and
         roomy above; a stored choice wins at any width;
     C3  pipeline.css ends with one phone block under max-width 430px;
     C4  every runs-log cell carries its column name in data-label, and at 600px
         and below the table stacks into labelled blocks.
   Rendered geometry (no sideways scroll, 44px rows, outside tap) is proved by
   the lane's Playwright probe and captures, not here. */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import vm from "node:vm";

import { FakeEvent, loadA11y, repoRoot, stripComments } from "./fixtures/jb-a11y-dom.mjs";
import { createBoardEnv } from "./holes-board-dom.mjs";

const read = (rel) => readFileSync(join(repoRoot, rel), "utf8");

const STAGES = [
  { key: "new", label: "Discovered" },
  { key: "researching", label: "Researching" },
  { key: "applied", label: "Applied" },
  { key: "rejected", label: "Rejected" },
];

function scene({ sheet, commitResult = true } = {}) {
  const h = loadA11y();
  const card = h.make("article", { class: "pipe-sticker" }, h.document.body);
  const calls = [];
  const opts = {
    stages: STAGES,
    current: "researching",
    jobKey: "JOB-7",
    commitMove: (jobKey, toStage, fromStage) => {
      calls.push({ jobKey, toStage, fromStage });
      return Promise.resolve(commitResult);
    },
  };
  if (sheet !== undefined) opts.sheet = sheet;
  h.api.stageMenu.attach(card, opts);
  const trigger = card.querySelector('[data-action="move-to-stage"]');
  const list = card.querySelector(".jb-a11y-stage-menu__list");
  const items = () => list.querySelectorAll(".jb-a11y-stage-menu__item");
  return { h, card, calls, trigger, list, items };
}

const key = (el, k, extra = {}) => {
  const e = new FakeEvent("keydown", { bubbles: true, cancelable: true, key: k });
  Object.assign(e, extra);
  el.dispatchEvent(e);
  return e;
};
const click = (el) => el.dispatchEvent(new FakeEvent("click", { bubbles: true }));
const settle = () => new Promise((r) => setTimeout(r, 0));

describe("C1 · stage menu bottom-sheet mode", () => {
  it("lists every stage as a row with the current one marked", () => {
    const { trigger, list, items } = scene({ sheet: () => true });
    click(trigger);
    assert.equal(trigger.getAttribute("aria-expanded"), "true");
    assert.equal(list.getAttribute("data-mode"), "sheet");
    const rows = items();
    assert.deepEqual(rows.map((r) => r.getAttribute("data-stage")), STAGES.map((s) => s.key));
    const marked = rows.filter((r) => r.getAttribute("aria-current") === "true");
    assert.equal(marked.length, 1);
    assert.equal(marked[0].getAttribute("data-stage"), "researching");
  });

  it("moves through the injected commitMove and returns focus to the control", async () => {
    const { h, trigger, calls, items } = scene({ sheet: true });
    click(trigger);
    const applied = items().find((r) => r.getAttribute("data-stage") === "applied");
    click(applied);
    await settle();
    assert.deepEqual(calls, [{ jobKey: "JOB-7", toStage: "applied", fromStage: "researching" }]);
    assert.equal(trigger.getAttribute("aria-expanded"), "false");
    assert.equal(h.document.activeElement, trigger);
  });

  it("choosing the current stage closes the sheet without a write", async () => {
    const { trigger, calls, items } = scene({ sheet: true });
    click(trigger);
    click(items().find((r) => r.getAttribute("aria-current") === "true"));
    await settle();
    assert.deepEqual(calls, []);
    assert.equal(trigger.getAttribute("aria-expanded"), "false");
  });

  it("Escape closes it and focus returns to the control", () => {
    const { h, trigger, items } = scene({ sheet: true });
    click(trigger);
    key(items()[1], "Escape");
    assert.equal(trigger.getAttribute("aria-expanded"), "false");
    assert.equal(h.document.activeElement, trigger);
  });

  it("traps Tab and Shift+Tab inside the sheet", () => {
    const { h, trigger, items } = scene({ sheet: true });
    click(trigger);
    const rows = items();
    const last = rows[rows.length - 1];
    const e = key(last, "Tab");
    assert.equal(e.defaultPrevented, true, "Tab from the last row must not leave the sheet");
    assert.equal(h.document.activeElement, rows[0]);
    const back = key(rows[0], "Tab", { shiftKey: true });
    assert.equal(back.defaultPrevented, true);
    assert.equal(h.document.activeElement, last);
  });

  it("without the mode the desktop menu is unchanged: current omitted, no sheet", () => {
    const { trigger, list, items } = scene({});
    click(trigger);
    assert.equal(list.hasAttribute("data-mode"), false);
    assert.deepEqual(items().map((r) => r.getAttribute("data-stage")), ["new", "applied", "rejected"]);
    const off = scene({ sheet: () => false });
    click(off.trigger);
    assert.equal(off.list.hasAttribute("data-mode"), false);
    assert.equal(off.items().length, 3);
  });
});

describe("C1b · the board turns the sheet on at 430px and below", () => {
  function mount(phone) {
    const env = createBoardEnv({ html: '<section data-region="pipeline"></section>' });
    const w = env.window;
    const seen = [];
    w.matchMedia = (q) => ({
      matches: /max-width:\s*430px/.test(q) ? phone : /max-width/.test(q) ? phone : false,
      addEventListener() {}, removeEventListener() {},
    });
    w.JobBoredA11y = { stageMenu: { attach: (el, opts) => { seen.push(opts); return () => {}; } } };
    const jobs = [{ stage: "researching", title: "Engineer", company: "Acme" }];
    const keys = ["new", "researching", "applied", "phone-screen", "interviewing", "offer", "rejected", "passed", "expired"];
    w.JobBoredDawn = { data: { getPipelineViewModel: () => ({
      stages: keys.map((k) => ({ key: k, label: k, cards: k === "researching" ? [{ jobKey: "0", role: "Engineer", company: "Acme", index: 0 }] : [] })),
      untriaged: [], empty: false,
    }) } };
    w.JobBored = { getPipelineJobs: () => jobs };
    vm.runInNewContext(read("pipeline.js"), w, { filename: "pipeline.js" });
    env.flush();
    return seen;
  }

  it("passes a phone sheet mode that reads the 430px query, with the same destinations and writer", () => {
    const phone = mount(true);
    assert.ok(phone.length > 0, "the card attaches a stage menu");
    const o = phone[0];
    assert.equal(typeof o.sheet, "function");
    assert.equal(o.sheet(), true);
    assert.equal(typeof o.commitMove, "function");
    assert.equal(o.current, "researching");
    assert.ok(o.stages.length > 1, "the board's own destinations are passed");
    const desk = mount(false);
    assert.equal(desk[0].sheet(), false);
  });
});

describe("C1c · sheet geometry in jb-a11y.css", () => {
  const css = stripComments(read("jb-a11y.css"));
  it("pins the sheet to the bottom edge with rows of at least 44px", () => {
    const block = css.match(/\.jb-a11y-stage-menu__list\[data-mode="sheet"\][^{]*\{([^}]*)\}/);
    assert.ok(block, "a [data-mode=sheet] rule exists");
    assert.match(block[1], /bottom:\s*0/);
    assert.match(block[1], /position:\s*fixed/);
    const row = css.match(/\[data-mode="sheet"\] \.jb-a11y-stage-menu__item[^{]*\{([^}]*)\}/);
    assert.ok(row, "a sheet row rule exists");
    assert.match(row[1], /min-height:\s*(var\(--jb-touch-min\)|44px|2\.75rem|3rem)/);
  });
});

describe("C2 · density default follows the phone width", () => {
  const densityJs = read("jb-density.js");
  function load({ phone, stored }) {
    const env = createBoardEnv({ html: '<section data-region="pipeline"><span data-jb-host="density"></span></section>' });
    const w = env.window;
    w.matchMedia = (q) => ({ matches: /max-width:\s*430px/.test(q) ? phone : false, addEventListener() {}, removeEventListener() {} });
    if (stored) w.localStorage.setItem("jb-board-density", stored);
    vm.runInNewContext(densityJs, w, { filename: "jb-density.js" });
    return env.document.querySelector('[data-region="pipeline"]').getAttribute("data-density");
  }
  it("is compact at 430px and below with nothing stored", () => assert.equal(load({ phone: true }), "compact"));
  it("is roomy above 430px with nothing stored", () => assert.equal(load({ phone: false }), "roomy"));
  it("a stored roomy wins on a phone", () => assert.equal(load({ phone: true, stored: "roomy" }), "roomy"));
  it("a stored compact wins on a desktop", () => assert.equal(load({ phone: false, stored: "compact" }), "compact"));
});

describe("C3 · pipeline.css phone block", () => {
  it("ends with one block under max-width 430px", () => {
    const css = stripComments(read("pipeline.css"));
    const at = css.lastIndexOf("@media (max-width: 430px)");
    assert.ok(at > 0, "a 430px block exists");
    assert.equal(css.indexOf("@media (max-width: 430px)"), at, "exactly one");
    assert.equal(css.slice(at).match(/@media/g).length, 1, "it is the last block in the file");
  });
});

describe("C4 · runs log stacks on a phone", () => {
  async function render(runs, extra) {
    const window = {};
    const context = {
      window, console, URL, setInterval, clearInterval,
      navigator: { userAgent: "test" },
      localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
      document: { readyState: "loading", addEventListener() {}, getElementById: () => null, createElement: () => ({ style: {}, setAttribute() {}, appendChild() {} }) },
      fetch: async () => { throw new Error("no fetch"); },
    };
    vm.runInNewContext(read("runs-tab.js"), context, { filename: "runs-tab.js" });
    const tbody = { innerHTML: "" };
    window.JobBoredRunsLog.__test.renderRunsTable(tbody, runs, extra);
    return tbody.innerHTML;
  }

  it("labels every cell of a run row with its column name", async () => {
    const html = await render([{ runId: "r1", runAt: "2026-09-28T00:00:00Z", status: "failure", error: "Timed out", leadsWritten: 3 }]);
    const row = html.match(/<tr class="runs-row[^"]*">([\s\S]*?)<\/tr>/)[1];
    const labels = [...row.matchAll(/<td[^>]*data-label="([^"]+)"/g)].map((m) => m[1]);
    assert.deepEqual(labels, ["Run at", "Status", "New roles", "Why"]);
  });

  it("labels the ghost row too", async () => {
    const html = await render([], { ghost: { runAt: "2026-09-28T00:00:00Z" } });
    const labels = [...html.matchAll(/<td[^>]*data-label="([^"]+)"/g)].map((m) => m[1]);
    assert.deepEqual(labels, ["Run at", "Status", "New roles", "Why"]);
  });

  it("at 600px and below the table becomes labelled blocks", () => {
    const css = stripComments(read("css/runs-log.css"));
    const blocks = [...css.matchAll(/@media \(max-width: 600px\)\s*\{([\s\S]*?)\n\}/g)].map((m) => m[1]).join("\n");
    assert.match(blocks, /\.runs-table thead[^{]*\{[^}]*(clip|position:\s*absolute|display:\s*none)/);
    assert.match(blocks, /\.runs-table tbody tr\.runs-row[^{]*\{[^}]*display:\s*(block|grid)/);
    assert.match(blocks, /td\[data-label\]::before[^{]*\{[^}]*content:\s*attr\(data-label\)/);
  });
});
