// PAINT lane L — leads, discovery drawer, hunts, runs log on Fresh ink.
// Pins: (1) zero colour literals in the fenced sheets, (2) the key objects
// consume the edge and shadow tokens, (3) each empty state renders .jb-empty
// with a bean.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import vm from "node:vm";
import { createRequire } from "node:module";
import { stripComments } from "../tools/lint-tokens.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => readFileSync(join(ROOT, p), "utf8");

const SHEETS = [
  "leads.css",
  "css/discovery-drawer.css",
  "css/discovery-coachmark.css",
  "css/discovery-run-preview.css",
  "css/hunts.css",
  "css/runs-log.css",
];

const COLOR_RE = /#(?:[0-9a-f]{8}|[0-9a-f]{6}|[0-9a-f]{4}|[0-9a-f]{3})\b|\b(?:rgba?|hsla?)\(\s*[^()]*\)|:\s*(?:white|black)\s*[;!]/gi;

function colourLiterals(css) {
  return stripComments(css)
    .split("\n")
    .map((line, i) => ({ line: i + 1, hits: line.match(COLOR_RE) || [] }))
    .filter((r) => r.hits.length);
}

/** Split a selector list on top-level commas (not inside :is()/:not()). */
function splitTop(list) {
  const out = [];
  let depth = 0;
  let cur = "";
  for (const ch of list) {
    if (ch === "(") depth++;
    if (ch === ")") depth--;
    if (ch === "," && depth === 0) { out.push(cur); cur = ""; } else cur += ch;
  }
  out.push(cur);
  return out;
}

/** The declarations of the first rule whose selector list contains sel exactly. */
function ruleBody(css, sel) {
  const src = stripComments(css);
  const re = /([^{}]+)\{([^{}]*)\}/g;
  let m;
  while ((m = re.exec(src))) {
    const sels = splitTop(m[1]).map((s) => s.replace(/\s+/g, " ").trim());
    if (sels.includes(sel)) return m[2];
  }
  return null;
}

for (const sheet of SHEETS) {
  test(`${sheet} has zero colour literals`, () => {
    assert.deepEqual(colourLiterals(read(sheet)), []);
  });
}

test("the inline runs-log styles in the partial use jb tokens, not legacy aliases", () => {
  const html = read("partials/discovery-runs-modal.html");
  const style = html.match(/<style>([\s\S]*?)<\/style>/)[1];
  assert.deepEqual(colourLiterals(style), []);
  assert.doesNotMatch(style, /var\(--(?:accent|text-muted|status-err|surface-2)\)/);
});

const EDGED = [
  // [sheet, selector, shadow token]
  ["css/discovery-drawer.css", ".detail-overlay--discovery .detail-drawer--discovery", "--jb-shadow-float"],
  ["css/discovery-drawer.css", ".discovery-drawer__section", "--jb-shadow-rest"],
  ["css/discovery-coachmark.css", ".discovery-coachmark__step", "--jb-shadow-float"],
  ["css/discovery-coachmark.css", ".discovery-drawer__coach-btn", "--jb-shadow-rest"],
  ["css/hunts.css", ".hunts-item", "--jb-shadow-rest"],
  ["css/runs-log.css", ".modal-card.runs-modal", "--jb-shadow-float"],
  ["css/runs-log.css", ".runs-refresh-btn", "--jb-shadow-rest"],
  ["leads.css", ".jb-leads .jbl-btn", "--jb-shadow-rest"],
  ["leads.css", ".jb-leads .jbl-btn--primary", "--jb-shadow-pop"],
  ["leads.css", ".jb-leads .jbl-menu", "--jb-shadow-float"],
  ["leads.css", ".jb-leads .jbl-dialog", "--jb-shadow-float"],
  ["leads.css", ".jb-leads .jbt-group", "--jb-shadow-rest"],
  ["leads.css", ".jb-leads .jbt-side", "--jb-shadow-rest"],
  ["leads.css", ".jb-leads .jbt-review", "--jb-shadow-float"],
];

for (const [sheet, sel, shadow] of EDGED) {
  test(`${sel} wears the ink edge and ${shadow}`, () => {
    const body = ruleBody(read(sheet), sel);
    assert.ok(body, `no rule for ${sel} in ${sheet}`);
    if (!sel.endsWith("--primary")) assert.match(body, /border(?:-left)?:\s*var\(--jb-edge-w\) solid var\(--jb-edge\)/);
    assert.match(body, new RegExp("box-shadow:\\s*var\\(" + shadow + "\\)"));
  });
}

// Shadow hierarchy (integrator polish): the solid pop shadow is for the one
// main action; secondary buttons rest; chips, pills, switches, segmented
// controls and tabs are edge only.
const EDGE_ONLY = [
  ["css/runs-log.css", ".runs-filter-chip"],
  ["css/hunts.css", ".hunts-switch"],
  ["leads.css", ".jb-leads .jbl-modes"],
  ["leads.css", ".jb-leads .jbl-lens"],
  ["leads.css", ".jb-leads .jbl-seg"],
  ["leads.css", ".jb-leads .jbl-chip"],
  ["leads.css", ".jb-leads .jbt-chip"],
  ["css/hunts.css", ".hunts-badge"],
];

for (const [sheet, sel] of EDGE_ONLY) {
  test(`${sel} is edge only, no offset shadow`, () => {
    const body = ruleBody(read(sheet), sel);
    assert.ok(body, `no rule for ${sel} in ${sheet}`);
    assert.match(body, /border:\s*var\(--jb-edge-w\) solid var\(--jb-edge\)/);
    assert.doesNotMatch(body, /--jb-shadow-(?:pop|rest|lift)/);
  });
}

test("legacy buttons: only the main action pops, secondaries rest", () => {
  for (const [sheet, root] of [["css/discovery-drawer.css", ".detail-drawer--discovery"], ["css/runs-log.css", "#runsModal"]]) {
    const css = read(sheet);
    const base = ruleBody(css, root + " :is(.btn-modal-primary, .btn-modal-secondary, .btn-discovery-setup)");
    assert.match(base, /box-shadow:\s*var\(--jb-shadow-rest\)/, sheet);
    const main = ruleBody(css, root + " :is(.btn-modal-primary, .btn-discovery-setup:not(.btn-discovery-setup--secondary))");
    assert.match(main, /box-shadow:\s*var\(--jb-shadow-pop\)/, sheet);
  }
  const more = ruleBody(read("css/runs-log.css"), "#runsModal .runs-more-row .jb-btn");
  assert.match(more, /box-shadow:\s*var\(--jb-shadow-rest\)/);
});

test("the selected lead is the one edged row; other rows stay on hairlines", () => {
  const css = read("leads.css");
  const row = ruleBody(css, ".jb-leads .jbl-row");
  assert.match(row, /border-bottom:\s*1px solid var\(--jb-line-soft\)/);
  assert.doesNotMatch(row, /--jb-edge\b/);
  const active = ruleBody(css, ".jb-leads .jbl-row.is-active");
  assert.ok(active, "no .is-active rule");
  assert.match(active, /var\(--jb-edge-w\) var\(--jb-edge\)/);
  assert.match(active, /var\(--jb-shadow-rest\)/);
});

test("the chat composer and search follow the input recipe", () => {
  const css = read("leads.css");
  for (const sel of [".jb-leads .jbt-composer__input", ".jb-leads .jbl-search__input", ".jb-leads .jbt-chipset"]) {
    const body = ruleBody(css, sel);
    assert.match(body, /border:\s*var\(--jb-edge-w\) solid var\(--jb-edge\)/, sel);
    assert.match(body, /background:\s*var\(--jb-paper-2\)/, sel);
    assert.match(body, /box-shadow:\s*var\(--jb-shadow-inset\)/, sel);
  }
});

test("pressed toggles use the action pair, never dark ink on mint-soft", () => {
  const css = read("leads.css");
  for (const sel of [
    '.jb-leads .jbl-modes__btn[aria-pressed="true"]',
    '.jb-leads .jbl-seg button[aria-pressed="true"]',
  ]) {
    const body = ruleBody(css, sel);
    assert.match(body, /background:\s*var\(--jb-action\)/, sel);
    assert.match(body, /color:\s*var\(--jb-on-action\)/, sel);
  }
});

// ---- empty states ---------------------------------------------------------

const require = createRequire(import.meta.url);

function isJbEmpty(html, mood) {
  assert.match(html, /class="[^"]*\bjb-empty\b/);
  assert.match(html, new RegExp('<jb-bean[^>]*mood="' + mood + '"[^>]*decorative'));
}

test("hunts: empty and loading lists render .jb-empty with a bean", () => {
  globalThis.JobBoredHuntsHitlist = require("../hunts-hitlist.js");
  const ui = require("../hunts-ui.js");
  const empty = ui.renderPanelParts({ loaded: true, clusters: [], hunts: [] }, { now: 0 });
  isJbEmpty(empty.hitlist, "curious");
  isJbEmpty(empty.saved, "curious");
  assert.match(empty.saved, /No saved hunts\./);
  const loading = ui.renderPanelParts({ loaded: false, clusters: [], hunts: [] }, { now: 0 });
  isJbEmpty(loading.hitlist, "sleepy");
  isJbEmpty(loading.saved, "sleepy");
  assert.match(loading.hitlist, /aria-busy="true"/);
});

function loadRunsTab() {
  const document = {
    readyState: "loading",
    addEventListener() {},
    getElementById() { return null; },
    querySelector() { return null; },
    querySelectorAll() { return []; },
    createElement() { return { style: {}, setAttribute() {}, appendChild() {} }; },
  };
  const window = { document, addEventListener() {}, localStorage: { getItem: () => null, setItem() {}, removeItem() {} } };
  const ctx = { window, document, navigator: { userAgent: "test" }, URL, localStorage: window.localStorage, console, setTimeout, clearTimeout, setInterval, clearInterval };
  vm.createContext(ctx);
  vm.runInContext(read("runs-tab.js"), ctx, { filename: "runs-tab.js" });
  return window.JobBoredRunsLog;
}

test("runs log: the empty and error states render .jb-empty with a bean", () => {
  const mod = loadRunsTab();
  assert.ok(mod && mod.__test && mod.__test.renderEmptyState, "runs-tab exposes renderEmptyState");
  const empty = { innerHTML: "" };
  mod.__test.renderEmptyState(empty, {});
  isJbEmpty(empty.innerHTML, "sleepy");
  assert.match(empty.innerHTML, /class="runs-empty jb-empty"/);
  assert.match(empty.innerHTML, /No runs logged yet/);
  const failed = { innerHTML: "" };
  mod.__test.renderEmptyState(failed, { title: "Couldn't load runs", hint: "Check your connection and try Reload.", mood: "curious" });
  isJbEmpty(failed.innerHTML, "curious");
  assert.match(failed.innerHTML, /try Reload/);
});

function loadLeads() {
  const doc = { readyState: "complete", addEventListener() {}, querySelector() { return null; }, body: { classList: { contains: () => false }, getAttribute: () => null } };
  const win = { document: doc, JobBoredApp: { sheetsRead: { parseWorkModeFromLocation: () => "" } } };
  const ctx = { window: win, setTimeout, clearTimeout, queueMicrotask, crypto: { randomUUID: () => "u" + Math.random().toString(16).slice(2) } };
  vm.createContext(ctx);
  vm.runInContext(read("leads-core.js"), ctx, { filename: "leads-core.js" });
  vm.runInContext(read("leads.js"), ctx, { filename: "leads.js" });
  return win.JobBoredLeads;
}

test("leads: an empty sheet renders .jb-empty with the bean and one next step", () => {
  const leads = loadLeads();
  const ctl = leads.createController({ host: { getJobs: () => [] }, now: () => Date.UTC(2026, 11, 11) });
  ctl.setLoaded(true);
  const m = ctl.model();
  assert.equal(m.status, "empty");
  const rows = leads.render(m).rows;
  isJbEmpty(rows, "curious");
  assert.match(rows, /data-empty="discover">Run discovery/);
});

test("leads: every list empty state (empty, all hidden, no match) is a .jb-empty", () => {
  const src = read("leads.js");
  const empties = src.match(/<li class="jbl-empty[^"]*"/g) || [];
  assert.equal(empties.length, 3);
  for (const e of empties) assert.match(e, /\bjb-empty\b/);
});

test("leads chat: the empty change history is a .jb-empty with a sleepy bean", () => {
  const src = read("leads-tune.js");
  const line = src.split("\n").find((l) => l.includes('class="jbt-hist__empty'));
  assert.ok(line, "history empty state found");
  assert.match(line, /class="jbt-hist__empty jb-empty"/);
  assert.match(line, /<jb-bean[^>]*mood="sleepy"/);
});
