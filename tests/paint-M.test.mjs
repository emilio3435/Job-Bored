/* paint-M.test.mjs — PAINT lane M (materials): the Scribe desk, the score
   modal, materials insights, the portfolio and résumé modals.

   Claims (SPEC-PAINT-20261211 §2.3, §3.3):
   M1  the fenced stylesheets carry no colour literals (tools/lint-tokens.mjs)
   M2  the key objects consume the Fresh ink edge and shadow tokens
   M3  every empty, loading and error state renders .jb-empty with a bean */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

import { findColorLiterals, stripComments } from "../tools/lint-tokens.mjs";
import { makeEnv } from "./fixtures/jb-dom.mjs";
import { load, makeScoreEnv } from "./fixtures/holes-score-dom.mjs";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(repoRoot, rel), "utf8");

const SHEETS = [
  "scribe-v2.css",
  "css/materials.css",
  "css/materials-modal.css",
  "css/materials-score.css",
  "materials-insights.css",
];

/* Every declaration block whose selector list names `selector` exactly. */
function decls(rel, selector) {
  const src = stripComments(read(rel));
  const out = [];
  const re = /([^{}]+)\{([^{}]*)\}/g;
  let m;
  while ((m = re.exec(src))) {
    const sels = m[1].split(",").map((s) => s.trim().replace(/\s+/g, " "));
    if (sels.includes(selector)) out.push(m[2]);
  }
  assert.ok(out.length, rel + " has a rule for " + selector);
  return out.join("\n");
}

describe("M1: the fenced stylesheets carry no colour literals", () => {
  for (const rel of SHEETS) {
    it(rel + " has none", () => {
      const found = findColorLiterals(read(rel), rel).map((f) => f.line + " " + f.literal);
      assert.deepEqual(found, []);
    });
  }
});

describe("M2: key objects wear the Fresh ink coat", () => {
  const cases = [
    ["scribe-v2.css", "jb-scribe.scribe .scribe__sheet", ["--jb-edge", "--jb-shadow-float"]],
    ["scribe-v2.css", "jb-scribe.scribe .scribe__btn", ["--jb-edge", "--jb-shadow-rest"]],
    ["scribe-v2.css", "jb-scribe.scribe .scribe__btn--primary", ["--jb-shadow-pop"]],
    ["scribe-v2.css", "jb-scribe.scribe .scribe__chip", ["--jb-edge"]],
    ["scribe-v2.css", "jb-scribe.scribe .scribe__compose-box", ["--jb-edge", "--jb-shadow-inset"]],
    ["scribe-v2.css", "jb-scribe.scribe .scribe__selection-actions", ["--jb-edge", "--jb-shadow-float"]],
    ["css/materials-score.css", ".jb-score .jb-score__card", ["--jb-edge", "--jb-shadow-float"]],
    ["css/materials-score.css", ".jb-score .jb-score__btn", ["--jb-edge", "--jb-shadow-rest"]],
    ["css/materials-score.css", ".jb-score .jb-score__btn--primary", ["--jb-shadow-pop"]],
    ["css/materials-score.css", ".jb-grade[data-tone]", ["--jb-edge"]],
    ["css/materials.css", ".modal-card--doc", ["--jb-edge", "--jb-shadow-float"]],
    ["css/materials.css", ".btn-doc-primary", ["--jb-action", "--jb-on-action", "--jb-shadow-pop"]],
    ["css/materials.css", ".btn-doc-secondary", ["--jb-edge", "--jb-shadow-rest"]],
    ["css/materials.css", ".profile-match-modal", ["--jb-edge", "--jb-shadow-float"]],
    ["css/materials.css", ".expired-review-item__link", ["--jb-action", "--jb-on-action"]],
    ["css/materials-modal.css", ".modal-card.profile-modal", ["--jb-edge", "--jb-shadow-float"]],
    ["css/materials-modal.css", ".profile-btn-save", ["--jb-edge", "--jb-shadow-pop"]],
    ["css/materials-modal.css", ".profile-textarea", ["--jb-edge", "--jb-shadow-inset"]],
    ["materials-insights.css", 'body.jb-v2 [data-region="role"] .brief-materials jb-apply-checklist .jb-cl__nav', ["--jb-edge"]],
    ["materials-insights.css", 'body.jb-v2 [data-region="role"] .brief-materials .mat-copy__text', ["--jb-edge", "--jb-shadow-inset"]],
  ];
  for (const [rel, sel, tokens] of cases) {
    it(sel + " consumes " + tokens.join(", "), () => {
      const body = decls(rel, sel);
      for (const t of tokens) assert.match(body, new RegExp("var\\(" + t + "\\)"), sel + " uses " + t);
    });
  }

  /* Integrator shadow hierarchy: the dark pop shadow is for the one main
     action; chips, tags, toggles, tabs, icon buttons and badges are edge only. */
  const EDGE_ONLY = [
    ["scribe-v2.css", "jb-scribe.scribe .scribe__chip"],
    ["scribe-v2.css", "jb-scribe.scribe .scribe__pill"],
    ["scribe-v2.css", 'jb-scribe.scribe [data-action="clear-scope"]'],
    ["css/materials-score.css", ".jb-grade[data-tone]"],
    ["css/materials-score.css", ".jb-score .jb-score__badge"],
    ["css/materials-modal.css", ".profile-modal__close"],
    ["materials-insights.css", 'body.jb-v2 [data-region="role"] .brief-materials jb-apply-checklist .jb-cl__nav'],
  ];
  for (const [rel, sel] of EDGE_ONLY) {
    it(sel + " carries no offset shadow", () => {
      assert.doesNotMatch(decls(rel, sel), /--jb-shadow-(pop|rest|lift)/);
    });
  }
  const SECONDARY = [
    ["scribe-v2.css", "jb-scribe.scribe .scribe__btn"],
    ["css/materials-score.css", ".jb-score .jb-score__btn"],
    ["css/materials-score.css", ".jb-ver .jb-ver__btn"],
    ["css/materials.css", ".btn-doc-secondary"],
    ["css/materials-modal.css", ".profile-btn-secondary"],
  ];
  for (const [rel, sel] of SECONDARY) {
    it(sel + " rests (no dark pop shadow)", () => {
      assert.doesNotMatch(decls(rel, sel), /--jb-shadow-pop/);
    });
  }

  it("the expired-review link no longer fills with the foreground navy", () => {
    assert.doesNotMatch(decls("css/materials.css", ".expired-review-item__link"), /background:[^;]*--jb-navy\b/);
  });

  it("the Scribe page stays a light sheet in Night shift", () => {
    assert.match(decls("scribe-v2.css", "jb-scribe.scribe .scribe__page"), /color-scheme:\s*light/);
    assert.match(decls("css/materials.css", ".doc-preview"), /color-scheme:\s*light/);
  });
});

/* ---------- M3: empty, loading and error states ---------- */

function bootDesk(listVersions, preview) {
  const win = makeEnv({ bodyClass: "jb-v2" });
  win.Date = Date;
  win.JBScribeApi = { MAX_INSTRUCTION: 2000, create: () => { throw new Error("tests pass their own api"); } };
  vm.runInNewContext(read("scribe-v2.js"), win);
  const api = {
    mode: "stub",
    listVersions,
    preview: preview || (() => Promise.resolve({ html: "<html><body><main data-page=\"1\">render</main></body></html>", words: 1, pageBudget: 1 })),
    propose: () => new Promise(() => {}),
    stream: () => new Promise(() => {}),
    stopEdit: () => Promise.resolve({ status: "partial", ops: [] }),
    rejectEdit: () => Promise.resolve(null),
    star: () => Promise.resolve({ ok: true }),
  };
  win.JB_SCRIBE_V2.open({ slug: "acme-platform-engineer", doc: "resume", api, title: "Platform Engineer", company: "Acme" });
  return win.document.body.querySelectorAll("jb-scribe")[0];
}
const settle = () => new Promise((resolve) => setImmediate(resolve));
const mood = (el) => el && el.querySelector("jb-bean") && el.querySelector("jb-bean").getAttribute("mood");

describe("M3: Scribe's states use .jb-empty with a bean", () => {
  it("the chat opens on an empty state with the curious bean", () => {
    const host = bootDesk(() => new Promise(() => {}));
    const note = host.querySelector(".scribe__msg--note");
    assert.ok(note.classList.contains("jb-empty"));
    assert.equal(mood(note), "curious");
  });

  it("loading versions waits with the sleepy bean", () => {
    const host = bootDesk(() => new Promise(() => {}));
    const empty = host.querySelector(".scribe__ver-empty");
    assert.ok(empty.classList.contains("jb-empty"));
    assert.equal(mood(empty), "sleepy");
    assert.equal(empty.querySelector(".jb-empty__title").textContent, "Loading versions…");
  });

  it("no saved versions names the next step", async () => {
    const host = bootDesk(() => Promise.resolve({ currentRunId: null, versions: [] }));
    await settle();
    const empty = host.querySelector(".scribe__ver-empty");
    assert.ok(empty.classList.contains("jb-empty"));
    assert.equal(empty.querySelector(".jb-empty__title").textContent, "No saved versions yet.");
    assert.match(empty.querySelector(".jb-empty__body").textContent, /Accept/);
  });

  it("a document that fails to load shows the curious bean and the error", async () => {
    const host = bootDesk(() => Promise.resolve({ currentRunId: null, versions: [] }), () => Promise.reject(new Error("offline")));
    for (let i = 0; i < 5; i++) await settle();
    const note = host.querySelector(".scribe__docnote");
    assert.equal(note.hasAttribute("hidden"), false);
    assert.ok(note.classList.contains("jb-empty"));
    assert.equal(mood(note), "curious");
    assert.ok(note.querySelector(".jb-empty__body"));
  });
});

describe("M3: the résumé generation modal waits with a bean", () => {
  it("the loading skeleton is a .jb-empty with the sleepy bean", () => {
    const html = read("partials/resume-generation-modals.html");
    const open = html.match(/<div[^>]*id="resumeGenerateSkeleton"[^>]*>/);
    assert.ok(open, "the skeleton exists");
    assert.match(open[0], /class="doc-skeleton jb-empty"/);
    const after = html.slice(open.index, open.index + 600);
    assert.match(after, /<jb-bean[^>]*mood="sleepy"[^>]*decorative/);
  });
});

describe("M3: the score modal's states use .jb-empty with a bean", () => {
  const win = makeScoreEnv({ bodyClass: "jb-v2" });
  load(win, ["jb-a11y.js", "materials-insights.js", "materials-score.js"]);
  const ms = win.JobBoredMaterialsScore;
  const model = () => ms.modelOf({ feature: "resume", qualityDoc: undefined, ats: null, can: {} });
  const box = (html) => { const el = win.document.createElement("div"); el.innerHTML = html; return el; };

  it("loading versions waits with the sleepy bean", () => {
    const el = box(ms.modalHtml(model(), { history: "loading", open: "versions" }));
    const empty = [...el.querySelectorAll(".jb-score__empty")].find((n) => /Loading versions/.test(n.textContent));
    assert.ok(empty && empty.classList.contains("jb-empty"));
    assert.equal(mood(empty), "sleepy");
  });

  it("a failed versions load uses the curious bean", () => {
    const el = box(ms.modalHtml(model(), { history: { error: "offline" }, open: "versions" }));
    const empty = [...el.querySelectorAll(".jb-score__empty")].find((n) => /Couldn’t load versions/.test(n.textContent));
    assert.ok(empty && empty.classList.contains("jb-empty"));
    assert.equal(mood(empty), "curious");
  });

  it("no earlier versions is an empty state", () => {
    const el = box(ms.versionsHtml([], "resume"));
    const empty = el.querySelector(".jb-ver__empty");
    assert.ok(empty.classList.contains("jb-empty"));
    assert.equal(mood(empty), "sleepy");
  });
});
