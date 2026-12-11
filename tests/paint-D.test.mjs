/* ============================================================
   paint-D.test.mjs — PAINT lane D (the role dossier, both skins).
   ------------------------------------------------------------
   Claims (SPEC-PAINT-20261211 §2.3, §3.3, KICKOFF-PAINT-D):
   1. The fenced sheets carry zero colour literals, including
      var(--jb-*, <fallback>) fallbacks (Night shows every one).
   2. The key objects consume the Fresh ink edge and shadow tokens,
      and navy used as a FILL goes through --jb-action/--jb-on-action.
   3. Every empty, waiting and error state renders .jb-empty with a
      <jb-bean> in the right mood.
   ============================================================ */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { describe, it } from "node:test";
import { stripComments, findColorLiterals } from "../tools/lint-tokens.mjs";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (f) => readFileSync(join(repoRoot, f), "utf8");
const SHEETS = ["role.css", "role-case.css", "workflow-ui.css"];
const css = Object.fromEntries(SHEETS.map((f) => [f, stripComments(read(f))]));

/** Every declaration block whose selector list contains `needle` (exact selector text). */
function rulesFor(file, needle) {
  const src = css[file];
  const out = [];
  const re = /([^{}]+)\{([^{}]*)\}/g;
  let m;
  while ((m = re.exec(src)) !== null) {
    const sels = m[1].split(",").map((s) => s.trim().replace(/\s+/g, " "));
    const whole = m[1].trim().replace(/\s+/g, " ");
    if (whole.endsWith(" " + needle) || sels.some((s) => s === needle || s.endsWith(" " + needle))) out.push(m[2]);
  }
  assert.ok(out.length, file + ": no rule for " + needle);
  return out.join(";");
}

describe("PAINT D · claim 1: zero colour literals in the dossier sheets", () => {
  for (const f of SHEETS) {
    it(f + " has no colour literal", () => {
      const raw = findColorLiterals(css[f], f);
      const fallbacks = [...css[f].matchAll(/var\(\s*--[a-z0-9-]+\s*,\s*(#[0-9a-f]{3,8}\b|(?:rgba?|hsla?)\([^()]*\))/gi)].map((m) => m[1]);
      const named = [...css[f].matchAll(/:\s*(?:white|black)\b|[ ,(](?:white|black)[ ,);]/gi)].map((m) => m[0]);
      assert.deepEqual([...raw.map((x) => x.line + ":" + x.raw), ...fallbacks, ...named], []);
    });
  }
});

describe("PAINT D · claim 2: objects follow the Fresh ink recipe", () => {
  const edged = [
    ["role-case.css", ".case", "--jb-shadow-rest"],
    ["role-case.css", ".case .case__btn", "--jb-shadow-rest"],
    ["workflow-ui.css", ".case--workflow :is(button.case__btn, .case__btn:disabled, .case__doc-open)", "--jb-shadow-rest"],
  ];
  for (const [f, sel, shadow] of edged) {
    it(sel + " has the ink edge and " + shadow, () => {
      const body = rulesFor(f, sel);
      assert.match(body, /var\(--jb-edge-w\)\s+solid\s+var\(--jb-edge\)/, sel + " ink edge");
      assert.match(body, new RegExp("var\\(" + shadow + "\\)"), sel + " " + shadow);
    });
  }
  it("shadow hierarchy: only the main action wears the dark pop shadow", () => {
    assert.match(rulesFor("role-case.css", ".case .case__btn--primary"), /box-shadow: var\(--jb-shadow-pop\)/);
    assert.match(rulesFor("workflow-ui.css", ".case--workflow :is(.case__btn--primary, .case__btn[data-tone=\"primary\"], .case__doc-open)"), /box-shadow: var\(--jb-shadow-pop\)/);
    assert.match(rulesFor("role.css", ".brief-materials__btn--primary"), /box-shadow: var\(--jb-shadow-pop\)/);
    assert.match(rulesFor("role.css", ".brief-materials__btn"), /box-shadow: var\(--jb-shadow-rest\)/);
    assert.match(rulesFor("role-case.css", ".case .case__btn--icon"), /box-shadow: none/);
    for (const [f, sel] of [["role-case.css", ".case .case__seg-b"], ["workflow-ui.css", ".case--workflow .case__seg-b"]]) {
      const body = rulesFor(f, sel);
      assert.match(body, /var\(--jb-edge-w\) solid var\(--jb-edge\)/, sel + " has the ink edge");
      assert.doesNotMatch(body, /--jb-shadow-(?:rest|pop|lift)/, sel + " has no offset shadow");
    }
  });
  it("pressable dossier buttons lift on hover and press into the shadow", () => {
    assert.match(rulesFor("role-case.css", ".case .case__btn--primary:hover:not(:disabled)"), /--jb-shadow-lift/);
    assert.match(rulesFor("role-case.css", ".case .case__btn:active:not(:disabled)"), /--jb-shadow-pressed/);
  });
  it("nested groups sit on a hairline, not a second edge (edge budget)", () => {
    for (const sel of [".case .case__fit", ".case .case__notes", ".case .case__doc"]) {
      const body = rulesFor("role-case.css", sel);
      assert.doesNotMatch(body, /--jb-edge\b|--jb-shadow-(?:rest|pop|lift)/, sel + " is a nested group");
    }
  });
  const fills = [
    ["role-case.css", ".case .case__btn--primary"],
    ["role-case.css", ".case .case__seg-b--on"],
    ["role-case.css", ".case .case__fit-cta button"],
    ["role-case.css", ".case .case__step--done .case__step-dot"],
    ["role-case.css", ".case .case__ev-dot"],
  ];
  for (const [f, sel] of fills) {
    it(sel + " fills with --jb-action, not foreground navy", () => {
      const body = rulesFor(f, sel);
      assert.doesNotMatch(body, /background(?:-color)?:\s*var\(--(?:navy|jb-navy)\)/, sel + " must not fill with foreground navy");
      assert.match(body, /var\(--jb-action\)/, sel + " fills with --jb-action");
    });
  }
  it("the masthead keeps its own dark-in-Paper, raised-in-Night pair", () => {
    const rail = rulesFor("role-case.css", ".case .case__rail");
    assert.match(rail, /background:\s*var\(--case-rail-bg\)/);
    assert.match(css["role-case.css"], /\[data-theme="night"\][^{]*\.case\s*\{[^}]*--case-rail-bg:\s*var\(--jb-paper-3\)/);
  });
  it("--wf-* variables resolve to semantic tokens", () => {
    const defs = [...css["workflow-ui.css"].matchAll(/(--wf-[a-z0-9-]+)\s*:\s*([^;]+);/g)].filter(([, n]) => n !== "--wf-pad");
    assert.ok(defs.length > 8);
    for (const [, n, v] of defs) assert.match(v, /var\(--(?:jb|wf)-/, n + " resolves to a token");
  });
});

/* ---------- claim 3: render the states ---------- */
const STAGES = ["new", "researching", "applied", "phone-screen", "interviewing", "offer", "rejected", "passed", "expired"];
const stages = { pairs: () => STAGES.map((k) => ({ key: k, label: k })), toKey: (v) => STAGES.includes(v) ? v : "", toLabel: (v) => String(v), isClosed: (v) => ["rejected", "passed", "expired"].includes(v) };
const NOW = Date.parse("2026-09-01T12:00:00Z");
function loadCase() {
  const sandbox = { window: { JobBoredStages: stages } };
  for (const f of ["jb-text.js", "dossier-field-provenance.js", "recruiter-strip.js", "materials-score.js", "role-case-model.js", "role-case.js"]) {
    vm.runInNewContext(read(f), sandbox, { filename: f });
  }
  return sandbox.window.JobBoredCase;
}
const Case = loadCase();
function model(vmPatch = {}, over = {}) {
  const job = { jobKey: "job-1", role: "Senior PM", company: "Meridian Labs", location: "Austin, TX", stage: "researching", daysInStage: 2, fitScore: 8,
    links: [{ label: "Posting", href: "https://jobs.test/1" }], foundAt: "2026-08-29", notes: { body: "" }, requirements: [], skills: [], enrichment: null, ...vmPatch };
  return Case.model.buildCaseModel("job-1", { vm: { job }, keywords: null, scorecard: null, manifest: { documents: [] }, materialsError: "",
    health: { state: "open", label: "Posting open" }, stages, providerLabel: "OpenAI", nowMs: NOW,
    parseDate: (s) => { const t = Date.parse(s); return Number.isFinite(t) ? t : null; }, ...over });
}
function renderHtml(m) {
  const page = { dataset: { casePhase: "posting" }, querySelectorAll: () => [], addEventListener() {} };
  const mount = { innerHTML: "", closest: () => null, querySelector: () => page };
  Case.render(mount, m);
  return mount.innerHTML;
}
const emptyBlocks = (html) => [...html.matchAll(/<div class="case__empty jb-empty"[^>]*>([\s\S]*?)<\/div>/g)].map((m) => m[1]);

describe("PAINT D · claim 3: every empty and waiting state is a .jb-empty with a bean", () => {
  it("the workflow dossier's posting, fit, drafts and application blanks", () => {
    const html = renderHtml(model({ stage: "applied" }, { workflow: { role: { jobs: {} }, transport: {} } }));
    for (const title of ["No posting text yet", "Waiting for the posting", "Drafting starts from the posting"]) {
      const block = emptyBlocks(html).find((b) => b.includes(title));
      assert.ok(block, title + " renders inside .case__empty.jb-empty");
      assert.match(block, /<jb-bean class="jb-empty__bean" mood="(?:curious|sleepy)"[^>]*decorative/, title + " has a decorative bean");
      assert.match(block, /class="case__empty-h jb-empty__title"/, title + " heading is the kit title");
    }
  });
  it("the application view's blank (rendered only once a role reaches it)", () => {
    const src = read("role-case.js");
    const fn = src.slice(src.indexOf("function wfApplication"), src.indexOf("function wfNotes"));
    assert.match(fn, /'<div class="case__empty jb-empty">' \+ stateBean\("curious"\) \+ '<p class="case__empty-h jb-empty__title">'/);
    assert.match(fn, /class="case__btn jb-empty__action" data-case-tab="drafts"/);
  });
  it("the classic case's posting with no text", () => {
    const html = renderHtml(model({ stage: "researching" }));
    assert.match(html, /class="case__empty jb-empty"[\s\S]*?<jb-bean class="jb-empty__bean" mood="sleepy"[\s\S]*?Posting text has yet to be captured\./);
  });
  it("the fit plate's waiting state", () => {
    const src = read("role-case.js");
    for (const state of ["loading", "no-resume", "matching"]) {
      const at = src.indexOf('g.state === "' + state + '"');
      assert.ok(at > 0, state);
      assert.match(src.slice(at, at + 600), /case__fit-cta[\s\S]*?fitWait\("(?:curious|sleepy)"\)/, state + " uses the kit");
    }
  });
  it("the fit plate's waiting bean is a .jb-empty", () => {
    assert.match(read("role-case.js"), /function fitWait\(mood\) \{ return '<span class="jb-empty case__fit-wait">' \+ stateBean\(mood, "sm"\)/);
  });
  it("the loading skeleton names what it waits for beside a sleepy bean", () => {
    const src = read("role-case.js");
    const fn = src.slice(src.indexOf("function skeletonRows"), src.indexOf("function skeletonRows") + 800);
    assert.match(fn, /class="case__skeleton" aria-busy="true"[^>]*><span class="jb-empty case__skeleton-head">/);
    assert.match(fn, /stateBean\("sleepy"/);
    assert.match(read("role-case.js"), /function stateBean\(mood, size\) \{ return '<jb-bean class="jb-empty__bean" mood="' \+ mood/);
  });
  it("the shelf (no role open) is a .jb-empty with a curious bean", () => {
    const src = read("role.js");
    const fn = src.slice(src.indexOf("function renderEmpty"), src.indexOf("function renderEmpty") + 1600);
    assert.match(fn, /class="jb-shelf"[\s\S]*?class="jb-empty role-shelf-empty"/);
    assert.match(fn, /<jb-bean class="jb-empty__bean" mood="curious"[^>]*decorative/);
  });
});
