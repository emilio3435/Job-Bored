/**
 * Tests for role-materials.js — the browser-side Application Materials
 * renderer that appends Hermes-generated artifact cards to the open
 * role's brief.
 *
 * The module ships as a vanilla IIFE that runs against the real DOM,
 * so this test mounts it in a vm.Context with a minimal DOM + fetch
 * shim and asserts the public helpers (slug/match/render) directly.
 */

import assert from "node:assert/strict";
import { describe, it, before } from "node:test";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const source = readFileSync(join(repoRoot, "role-materials.js"), "utf8");
/* HOLES SCORE: the grade button comes from materials-score.js, as index.html loads it. */
const scoreSource = readFileSync(join(repoRoot, "materials-score.js"), "utf8");
/* Trap 2: jb-text.js before role-case-model.js, or the model throws and
   CASE_DOC_TYPES is missing — the rows would silently degrade to the panel. */
const caseSources = ["jb-text.js", "role-case-model.js"].map((f) => ({
  filename: f,
  code: readFileSync(join(repoRoot, f), "utf8"),
}));

class TestCustomEvent {
  constructor(type, options = {}) {
    this.type = type;
    this.detail = options ? options.detail : undefined;
    this.bubbles = !!(options && options.bubbles);
    this.target = null;
  }
}

function makeClassList(initial) {
  const set = new Set(initial || []);
  return {
    add(c) { set.add(c); },
    remove(c) { set.delete(c); },
    contains(c) { return set.has(c); },
  };
}

function makeListeners() {
  return new Map();
}

function parseFirstTopLevelElement(html) {
  if (!html || typeof html !== "string") return null;
  const tagMatch = html.match(/^\s*<([a-zA-Z][\w-]*)\s*([^>]*)>([\s\S]*)<\/\1>\s*$/);
  if (!tagMatch) return null;
  const attrRe = /([a-zA-Z-][a-zA-Z0-9-]*)\s*=\s*"([^"]*)"/g;
  const attrs = {};
  let m;
  while ((m = attrRe.exec(tagMatch[2])) !== null) {
    attrs[m[1]] = m[2]
      .replace(/&amp;/g, "&")
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">");
  }
  const inner = tagMatch[3];
  const el = makeElement(tagMatch[1], attrs);
  el.innerHTML = inner;
  return el;
}

function makeElement(tag, attrs) {
  const listeners = makeListeners();
  const children = [];
  const attributes = { ...(attrs || {}) };
  let _innerHTML = "";
  const el = {
    tagName: String(tag || "").toUpperCase(),
    children,
    attributes,
    get innerHTML() { return _innerHTML; },
    set innerHTML(html) {
      _innerHTML = String(html == null ? "" : html);
      /* When a fresh element gets a single top-level child via
         innerHTML (the pattern role-materials uses for appendSection),
         materialise it so firstElementChild works. */
      const childEl = parseFirstTopLevelElement(_innerHTML);
      children.length = 0;
      if (childEl) children.push(childEl);
    },
    addEventListener(type, fn) {
      const arr = listeners.get(type) || [];
      arr.push(fn);
      listeners.set(type, arr);
    },
    removeEventListener(type, fn) {
      const arr = listeners.get(type) || [];
      listeners.set(type, arr.filter((h) => h !== fn));
    },
    setAttribute(name, value) { attributes[name] = String(value); },
    getAttribute(name) {
      return Object.prototype.hasOwnProperty.call(attributes, name)
        ? attributes[name]
        : null;
    },
    get firstElementChild() { return children[0] || null; },
    appendChild(node) { children.push(node); node.parentNode = el; return node; },
    removeChild(node) {
      const idx = children.indexOf(node);
      if (idx >= 0) children.splice(idx, 1);
      if (node) node.parentNode = null;
      return node;
    },
    querySelector(sel) {
      /* Minimal selector support: ".class" or "[attr="val"]" */
      const dotMatch = sel.match(/^\.(\S+)$/);
      const attrMatch = sel.match(/^\[([^=\]]+)="([^"]+)"\]$/);
      const walk = (node) => {
        for (const child of node.children) {
          if (dotMatch) {
            const cls = child.attributes && child.attributes.class;
            if (cls && cls.split(/\s+/).includes(dotMatch[1])) return child;
          }
          if (attrMatch) {
            const v = child.attributes && child.attributes[attrMatch[1]];
            if (v === attrMatch[2]) return child;
          }
          const inner = walk(child);
          if (inner) return inner;
        }
        return null;
      };
      return walk(el);
    },
    _listeners: listeners,
  };
  return el;
}

/**
 * Parse a fragment of HTML returned by role-materials into a synthetic
 * element tree we can run querySelector against. Only the pieces of
 * the structure the tests assert against are populated.
 */

function makeDocument() {
  const body = makeElement("body");
  body.classList = makeClassList(["jb-v2"]);
  const doc = {
    body,
    readyState: "complete",
    addEventListener() {},
    createElement(tag) { return makeElement(tag); },
    dispatchEvent() { return true; },
    /* We only ever query for the role region; return null so the
       module's listeners load but no auto-render happens. */
    querySelector() { return null; },
  };
  return doc;
}

let api;

before(() => {
  const documentEl = makeDocument();
  const windowEl = {
    document: documentEl,
    CustomEvent: TestCustomEvent,
    addEventListener() {},
    removeEventListener() {},
    dispatchEvent() {},
    matchMedia: () => ({ matches: false }),
    location: { hostname: "localhost", hash: "" },
    JobBoredFlowing: {},
    queueMicrotask: (fn) => fn(),
  };
  const ctx = vm.createContext({
    window: windowEl,
    document: documentEl,
    CustomEvent: TestCustomEvent,
    console: { log() {}, warn() {}, error() {} },
    setTimeout,
    clearTimeout,
    /* The live elapsed ticker is the panel's concern, not this suite's:
       hand it a token it can clear so nothing keeps the loop alive. */
    setInterval: () => 1,
    clearInterval: () => {},
    fetch: () => Promise.reject(new Error("fetch not stubbed in unit test")),
    Date,
    Number,
    Math,
    Array,
    Object,
    String,
    JSON,
  });
  for (const { filename, code } of caseSources) vm.runInContext(code, ctx, { filename });
  if (!windowEl.JobBoredCase?.model?.CASE_DOC_TYPES?.length) {
    throw new Error("role-case-model.js did not expose CASE_DOC_TYPES");
  }
  vm.runInContext(scoreSource, ctx, { filename: "materials-score.js" });
  vm.runInContext(source, ctx, { filename: "role-materials.js" });
  api = windowEl.JobBoredRoleMaterials;
  if (!api) throw new Error("role-materials.js did not expose JobBoredRoleMaterials");
});

describe("slugify + buildCandidateSlug", () => {
  it("matches Hermes folder slugs for known applications", () => {
    assert.equal(
      api.buildCandidateSlug({ company: "Chartis.io", role: "Senior Digital Marketing Consultant" }),
      "chartis-senior-digital-marketing-consultant",
    );
    assert.equal(
      api.buildCandidateSlug({ company: "TEGNA", role: "Digital Sales Manager" }),
      "tegna-digital-sales-manager",
    );
    assert.equal(
      api.buildCandidateSlug({ company: "CrowdStrike", role: "Director, Sales Enablement Specialists" }),
      "crowdstrike-director-sales-enablement-specialists",
    );
  });

  it("drops corporate TLD suffixes and collapses punctuation", () => {
    assert.equal(
      api.slugify("Anthropic, Inc."),
      "anthropic-inc",
    );
    assert.equal(api.slugify("Foo & Bar"), "foo-and-bar");
  });

  it("returns empty string when both fields are blank", () => {
    assert.equal(api.buildCandidateSlug({ company: "", role: "" }), "");
  });
});

describe("pickApplication", () => {
  const apps = [
    { slug: "chartis-senior-digital-marketing-consultant" },
    { slug: "tegna-digital-sales-manager" },
    { slug: "crowdstrike-director-sales-enablement-specialists" },
    { slug: "anthropic-solutions-architect-applied-ai-sl-gov-west" },
  ];

  it("prefers exact slug match", () => {
    const picked = api.pickApplication(
      { company: "TEGNA", role: "Digital Sales Manager" },
      apps,
    );
    assert.equal(picked.slug, "tegna-digital-sales-manager");
  });

  it("falls back when the folder title extends the pipeline title", () => {
    const picked = api.pickApplication(
      /* The sheet title might say "Solutions Architect, Applied AI"
         while the folder has a longer suffix. We should still find it. */
      { company: "Anthropic", role: "Solutions Architect, Applied AI" },
      apps,
    );
    assert.equal(picked.slug, "anthropic-solutions-architect-applied-ai-sl-gov-west");
  });

  it("returns null when no application matches the company", () => {
    const picked = api.pickApplication(
      { company: "Stripe", role: "Designer" },
      apps,
    );
    assert.equal(picked, null);
  });

  it("ignores corporate suffixes like Inc., Media, Holdings", () => {
    /* Real-world: pipeline row says "TEGNA Inc." or "TEGNA Media";
       the Hermes folder is just tegna-digital-sales-manager. */
    const variants = [
      { company: "TEGNA Inc.", role: "Digital Sales Manager" },
      { company: "TEGNA Media", role: "Digital Sales Manager" },
      { company: "TEGNA Inc", role: "Digital Sales Manager" },
      { company: "TEGNA Holdings", role: "Digital Sales Manager" },
    ];
    for (const job of variants) {
      const picked = api.pickApplication(job, apps);
      assert.ok(picked, `expected a match for ${job.company}`);
      assert.equal(picked.slug, "tegna-digital-sales-manager", job.company);
    }
  });

  it("matches when the pipeline title is shorter than the folder title", () => {
    const picked = api.pickApplication(
      { company: "CrowdStrike", role: "Director, Sales Enablement" },
      apps,
    );
    assert.equal(picked.slug, "crowdstrike-director-sales-enablement-specialists");
  });

  it("does not reuse a same-company folder when the title has no overlap", () => {
    const picked = api.pickApplication(
      { company: "Acxiom", role: "Principal Solution Consultant" },
      [{ slug: "acxiom-senior-data-engineer" }],
    );
    assert.equal(picked, null);
  });

  it("does not reuse same-company materials for a different position", () => {
    const picked = api.pickApplication(
      { company: "Figma", role: "Customer Enablement Manager - Figma Weave" },
      [{ slug: "figma-customer-marketing-manager" }],
    );
    assert.equal(picked, null);
  });

  it("keeps short roles position-specific unless the normalized slug is exact", () => {
    assert.equal(
      api.pickApplication(
        { company: "Linear", role: "Product Manager" },
        [{ slug: "linear-product-manager-growth" }],
      ),
      null,
    );
    assert.equal(
      api.pickApplication(
        { company: "Cisco LLC", role: "Solutions Engineer" },
        [{ slug: "cisco-solutions-engineer" }],
      )?.slug,
      "cisco-solutions-engineer",
    );
  });

  it("treats Site as a real role word, not a disposable location suffix", () => {
    const picked = api.pickApplication(
      { company: "Acme Inc.", role: "Reliability Engineer" },
      [{ slug: "acme-site-reliability-engineer" }],
    );
    assert.equal(picked, null);
  });
});

describe("renderManifest", () => {
  function makeBrief() {
    return makeElement("div", { "data-mount": "brief" });
  }

  function renderedHtml(brief) {
    const section = brief.children[0];
    if (!section) return "";
    const inner = section.innerHTML || "";
    return section.tagName === "SECTION"
      ? "<section " + Object.entries(section.attributes)
          .map(([k, v]) => `${k}="${v}"`).join(" ") + ">"
          + inner
        + "</section>"
      : inner;
  }

  function downloadHrefs(html) {
    return [...html.matchAll(/<a class="brief-materials__btn brief-materials__btn--ghost"[^>]*href="([^"]+)"[^>]*data-action="materials-download"/g)]
      .map((match) => match[1]
        .replace(/&amp;/g, "&")
        .replace(/&quot;/g, '"')
        .replace(/&#39;/g, "'")
        .replace(/&lt;/g, "<")
        .replace(/&gt;/g, ">"));
  }

  it("renders one card per document with status + actions", () => {
    const brief = makeBrief();
    api.renderManifest(brief, {
      slug: "chartis-senior-digital-marketing-consultant",
      company: "Chartis",
      title: "Senior Digital Marketing Consultant",
      derived: true,
      updatedAt: new Date().toISOString(),
      documents: [
        {
          type: "resume",
          label: "Tailored Resume",
          status: "ready",
          primary: "resume.pdf",
          lastModifiedAt: new Date().toISOString(),
          files: [
            { filename: "resume.pdf", format: "pdf", size: 354257, modifiedAt: new Date().toISOString() },
            { filename: "resume.html", format: "html", size: 28890, modifiedAt: new Date().toISOString() },
          ],
        },
        {
          type: "cover_letter",
          label: "Cover Letter",
          status: "ready",
          primary: "cover-letter.pdf",
          lastModifiedAt: new Date().toISOString(),
          files: [
            { filename: "cover-letter.pdf", format: "pdf", size: 293275, modifiedAt: new Date().toISOString() },
            { filename: "cover-letter.html", format: "html", size: 13478, modifiedAt: new Date().toISOString() },
          ],
        },
        {
          type: "qa_report",
          label: "QA Report",
          status: "ready",
          primary: "qa-report.md",
          lastModifiedAt: new Date().toISOString(),
          files: [{ filename: "qa-report.md", format: "md", size: 7244, modifiedAt: new Date().toISOString() }],
        },
      ],
    }, "http://127.0.0.1:3847");

    /* The renderer appends a single <section> at the end of brief.children. */
    assert.equal(brief.children.length, 1);
    const fullHtml = renderedHtml(brief);
    assert.match(fullHtml, /brief-materials/);
    assert.match(fullHtml, /Tailored Resume/);
    assert.match(fullHtml, /Cover Letter/);
    /* QA Report / Job Analysis / Job Description are now filtered out
       of the materials grid — only the user-facing deliverables
       (resume + cover letter) surface. Confirm they're absent. */
    assert.doesNotMatch(fullHtml, /QA Report/);
    assert.doesNotMatch(fullHtml, /Job Analysis/);
    assert.doesNotMatch(fullHtml, /Job Description/);
    assert.match(fullHtml, /data-action="materials-preview"/);
    assert.match(fullHtml, /data-action="materials-download"/);
    assert.match(fullHtml, /\/api\/applications\/chartis-senior-digital-marketing-consultant\/files\/resume.pdf/);
    assert.match(fullHtml, /DERIVED/);
  });

  it("renders exactly one PDF download when cover letter has PDF and HTML files", () => {
    const brief = makeBrief();
    api.renderManifest(brief, {
      slug: "acme-growth-marketer",
      company: "Acme",
      title: "Growth Marketer",
      documents: [
        {
          type: "cover_letter",
          label: "Cover Letter",
          status: "ready",
          primary: "cover-letter.pdf",
          lastModifiedAt: "2026-06-17T15:00:00.000Z",
          files: [
            { filename: "cover-letter.pdf", format: "pdf", size: 293275, modifiedAt: "2026-06-17T15:00:00.000Z" },
            { filename: "cover-letter.html", format: "html", size: 13478, modifiedAt: "2026-06-17T15:00:00.000Z" },
          ],
        },
      ],
    }, "http://127.0.0.1:3847");

    const html = renderedHtml(brief);
    const hrefs = downloadHrefs(html);
    assert.equal(hrefs.length, 1);
    assert.match(hrefs[0], /\/files\/cover-letter\.pdf\?download=1&v=/);
    assert.match(html, />Download PDF<\/a>/);
    assert.doesNotMatch(html, /Download HTML/);
    assert.doesNotMatch(html, /cover-letter\.html\?download=1/);
    assert.match(html, /\/files\/cover-letter\.html"/, "HTML preview should remain available without download=1");
  });

  /* U17 (HOLES SCORE): a document with no PDF still downloads its HTML. */
  it("downloads the HTML when a document has no PDF file", () => {
    const brief = makeBrief();
    api.renderManifest(brief, {
      slug: "acme-growth-marketer",
      company: "Acme",
      title: "Growth Marketer",
      documents: [
        {
          type: "cover_letter",
          label: "Cover Letter",
          status: "ready",
          primary: "cover-letter.html",
          lastModifiedAt: "2026-06-17T15:00:00.000Z",
          files: [
            { filename: "cover-letter.html", format: "html", size: 13478, modifiedAt: "2026-06-17T15:00:00.000Z" },
          ],
        },
      ],
    }, "http://127.0.0.1:3847");

    const html = renderedHtml(brief);
    assert.match(html, /files\/cover-letter\.html\?download=1[^"]*" download data-action="materials-download" data-filename="cover-letter\.html">Download HTML</);
    assert.doesNotMatch(html, /Download PDF/);
    assert.match(html, /data-action="materials-preview"/);
  });

  it("changes the download href when the same PDF filename has fresh metadata", () => {
    const brief = makeBrief();
    const baseManifest = {
      slug: "acme-growth-marketer",
      company: "Acme",
      title: "Growth Marketer",
      documents: [
        {
          type: "cover_letter",
          label: "Cover Letter",
          status: "ready",
          primary: "cover-letter.pdf",
          lastModifiedAt: "2026-06-17T15:00:00.000Z",
          files: [
            { filename: "cover-letter.pdf", format: "pdf", size: 293275, modifiedAt: "2026-06-17T15:00:00.000Z" },
            { filename: "cover-letter.html", format: "html", size: 13478, modifiedAt: "2026-06-17T15:00:00.000Z" },
          ],
        },
      ],
    };
    api.renderManifest(brief, baseManifest, "http://127.0.0.1:3847");
    const oldHref = downloadHrefs(renderedHtml(brief))[0];

    api.renderManifest(brief, {
      ...baseManifest,
      documents: [
        {
          ...baseManifest.documents[0],
          lastModifiedAt: "2026-06-17T15:05:00.000Z",
          files: [
            { filename: "cover-letter.pdf", format: "pdf", size: 301112, modifiedAt: "2026-06-17T15:05:00.000Z" },
            { filename: "cover-letter.html", format: "html", size: 13478, modifiedAt: "2026-06-17T15:00:00.000Z" },
          ],
        },
      ],
    }, "http://127.0.0.1:3847");
    const newHref = downloadHrefs(renderedHtml(brief))[0];

    assert.notEqual(newHref, oldHref);
    assert.match(newHref, /v=2026-06-17T15%3A05%3A00\.000Z%7C301112/);
  });

  it("re-renders a repaired cover letter with the refreshed PDF download version", () => {
    const brief = makeBrief();
    const manifestBeforeRepair = {
      slug: "acme-growth-marketer",
      company: "Acme",
      title: "Growth Marketer",
      documents: [
        {
          type: "cover_letter",
          label: "Cover Letter",
          status: "ready",
          primary: "cover-letter.pdf",
          lastModifiedAt: "2026-06-17T15:00:00.000Z",
          files: [
            { filename: "cover-letter.pdf", format: "pdf", size: 293275, modifiedAt: "2026-06-17T15:00:00.000Z" },
            { filename: "cover-letter.html", format: "html", size: 13478, modifiedAt: "2026-06-17T15:00:00.000Z" },
          ],
        },
      ],
      quality: {
        documents: {
          cover_letter: {
            status: "review",
            issues: [{ code: "cover_letter_page_count", message: "Cover letter renders to 2 pages." }],
          },
        },
      },
    };
    api.renderManifest(brief, manifestBeforeRepair, "http://127.0.0.1:3847");
    const oldHref = downloadHrefs(renderedHtml(brief))[0];
    assert.match(renderedHtml(brief), /data-action="materials-repair"/);

    api.renderManifest(brief, {
      ...manifestBeforeRepair,
      updatedAt: "2026-06-17T15:12:00.000Z",
      documents: [
        {
          ...manifestBeforeRepair.documents[0],
          lastModifiedAt: "2026-06-17T15:12:00.000Z",
          files: [
            { filename: "cover-letter.pdf", format: "pdf", size: 244880, modifiedAt: "2026-06-17T15:12:00.000Z" },
            { filename: "cover-letter.html", format: "html", size: 12240, modifiedAt: "2026-06-17T15:12:00.000Z" },
          ],
        },
      ],
      quality: { documents: {} },
    }, "http://127.0.0.1:3847");
    const repairedHtml = renderedHtml(brief);
    const repairedHref = downloadHrefs(repairedHtml)[0];

    assert.notEqual(repairedHref, oldHref);
    assert.match(repairedHref, /v=2026-06-17T15%3A12%3A00\.000Z%7C244880/);
    assert.doesNotMatch(repairedHtml, /data-action="materials-repair"/);
  });

  it("marks ready documents for review when quality metadata has issues", () => {
    const brief = makeBrief();
    api.renderManifest(brief, {
      slug: "entravision-smadex-sales-director-us",
      company: "Entravision",
      title: "Sales Director US",
      derived: true,
      updatedAt: new Date().toISOString(),
      documents: [
        {
          type: "resume",
          label: "Tailored Resume",
          status: "ready",
          primary: "resume.pdf",
          lastModifiedAt: new Date().toISOString(),
          files: [
            { filename: "resume.pdf", format: "pdf", size: 1207877, modifiedAt: new Date().toISOString() },
            { filename: "resume.html", format: "html", size: 23329, modifiedAt: new Date().toISOString() },
          ],
        },
      ],
      quality: {
        documents: {
          resume: {
            status: "review",
            issues: [
              {
                code: "resume_second_page_sparse",
                message: "Second page has 126 words; expand with relevant evidence or collapse to one page.",
                severity: "review",
              },
            ],
          },
        },
      },
    }, "http://127.0.0.1:3847");

    const html = brief.children[0].innerHTML || "";
    assert.match(html, /data-status="needs_review"/);
    assert.match(html, /Review/);
    /* HOLES SCORE (§0.3): the critique line is the grade button; the flag opens in the modal. */
    assert.doesNotMatch(html, /Second page has 126 words/);
    assert.match(html, /class="jb-grade"[^>]*data-score-open data-feature="resume"/);
    assert.match(html, /data-action="materials-repair"/);
    assert.match(html, /data-feature="resume"/);
  });

  it("renderEmpty renders a single placeholder message", () => {
    const brief = makeBrief();
    api.renderEmpty(brief, { note: "Custom note" });
    assert.equal(brief.children.length, 1);
    const html = brief.children[0].innerHTML || "";
    assert.match(html, /Custom note/);
    assert.match(html, /brief-materials__empty/);
  });

  it("renderError marks the section as an error", () => {
    const brief = makeBrief();
    api.renderError(brief, "Server is down.");
    assert.equal(brief.children.length, 1);
    const cls = brief.children[0].attributes && brief.children[0].attributes.class;
    assert.ok(cls && cls.includes("brief-materials--error"));
  });

  it("re-rendering replaces the previous section instead of stacking", () => {
    const brief = makeBrief();
    api.renderEmpty(brief);
    api.renderEmpty(brief, { note: "Second pass" });
    /* After the second render the prior empty section should have been
       removed so we end up with exactly one materials section. */
    assert.equal(brief.children.length, 1);
    const html = brief.children[0].innerHTML || "";
    assert.match(html, /Second pass/);
  });
});

/* ------------------------------------------------------------
   Compact document rows inside the Case (plan Task 9, spec §3).
   The legacy panel survives only for a brief-only mount.
   ------------------------------------------------------------ */
describe("materials rows in the case mount", () => {
  const CASE_MANIFEST = {
    slug: "meridian-labs-product-manager",
    company: "Meridian Labs",
    title: "Product Manager",
    documents: [
      {
        type: "resume",
        label: "Tailored Resume",
        status: "ready",
        primary: "resume.pdf",
        lastModifiedAt: "2026-08-30T09:00:00.000Z",
        files: [
          { filename: "resume.pdf", format: "pdf", size: 354257, modifiedAt: "2026-08-30T09:00:00.000Z" },
          { filename: "resume.html", format: "html", size: 28890, modifiedAt: "2026-08-30T09:00:00.000Z" },
        ],
      },
    ],
    pending: { feature: "cover_letter", progress: { phase: "drafting", elapsedSeconds: 42, attempt: 1 } },
  };

  function makeCaseMount() {
    return makeElement("div", { "data-mount": "materials" });
  }

  function rowsHtml(host) {
    return (host.children[0] && host.children[0].innerHTML) || "";
  }

  function rowFor(host, type) {
    const html = rowsHtml(host);
    /* HOLES SCORE: a graded row also carries case__doc--graded. */
    const re = new RegExp('<div class="case__doc case__doc--[a-z]+(?: case__doc--[a-z]+)*" data-doc="' + type + '"[^>]*>([\\s\\S]*?)<\\/div><\\/div>');
    const m = re.exec(html);
    return m ? m[0] : "";
  }

  it("renders every CASE_DOC_TYPES row, in the model's order", () => {
    const host = makeCaseMount();
    api.renderManifest(host, CASE_MANIFEST, "http://127.0.0.1:3847");
    const order = [...rowsHtml(host).matchAll(/data-doc="([^"]+)"/g)].map((m) => m[1]);
    assert.deepEqual(order, ["resume", "cover_letter", "manual_apply_checklist", "qa_report"]);
  });

  it("a ready document keeps its preview + download actions", () => {
    const host = makeCaseMount();
    api.renderManifest(host, CASE_MANIFEST, "http://127.0.0.1:3847");
    const row = rowFor(host, "resume");
    assert.match(row, /case__docst--ready" data-status="ready">ready</);
    /* SPEC §3.4: the pill carries one word; the sentence goes in the meta
       line, which has the whole row rather than the most width-constrained
       slot on the page. */
    assert.match(row, /case__doc-meta">drafted 2026-08-30 · 2 files/);
    assert.match(row, /data-action="materials-preview"/);
    assert.match(row, /data-action="materials-download"/);
    assert.match(row, /\/files\/resume\.pdf\?download=1&amp;v=/);
  });

  it("a drafting document shows phase, elapsed and attempt instead of actions", () => {
    const host = makeCaseMount();
    api.renderManifest(host, CASE_MANIFEST, "http://127.0.0.1:3847");
    const row = rowFor(host, "cover_letter");
    /* P0-4: the row says the phase in words, and no retry count on attempt 1. */
    assert.match(row, /case__docst--drafting" data-status="drafting">drafting</);
    assert.match(row, /case__doc-eyebrow">drafting in progress · 42s</);
    assert.match(row, /case__doc-track"/, "an indeterminate track says the run is still alive");
    assert.doesNotMatch(row, /data-action="materials-preview"/);
  });

  it("a queued document shows the queue eyebrow and the worker's message (journey contract)", () => {
    const host = makeCaseMount();
    const queued = {
      ...CASE_MANIFEST,
      pending: {
        ...CASE_MANIFEST.pending,
        progress: { ...CASE_MANIFEST.pending.progress, phase: "queued", message: "Queued for the drafting worker." },
      },
    };
    api.renderManifest(host, queued, "http://127.0.0.1:3847");
    const row = rowFor(host, "cover_letter");
    assert.match(row, /case__docst--queued" data-status="drafting">queued</);
    assert.match(row, /case__doc-eyebrow">waiting in queue · 42s</);
    assert.match(row, /case__doc-msg">Queued for the drafting worker\.</);
    assert.match(row, /data-phase="queued"/);
  });

  it("an optimistic pending block with no progress yet renders as queued (legacy parity)", () => {
    const host = makeCaseMount();
    const optimistic = {
      ...CASE_MANIFEST,
      pending: { feature: "cover_letter", requestedAt: "2026-09-02T00:00:00Z", source: "jobbored-dossier" },
    };
    api.renderManifest(host, optimistic, "http://127.0.0.1:3847");
    const row = rowFor(host, "cover_letter");
    assert.match(row, /case__docst--queued" data-status="drafting">queued</);
    assert.match(row, /case__doc-eyebrow">waiting in queue · —</);
  });

  it("missing resume / cover letter offer a Draft button; support docs do not", () => {
    const host = makeCaseMount();
    api.renderManifest(host, { ...CASE_MANIFEST, documents: [], pending: null }, "http://127.0.0.1:3847");
    assert.match(rowFor(host, "resume"), /data-action="resume-tailor"[^>]*>Draft</);
    assert.match(rowFor(host, "cover_letter"), /data-action="resume-cover"[^>]*>Draft</);
    assert.match(rowFor(host, "resume"), /case__docst--missing" data-status="missing">not drafted</);
    assert.match(rowFor(host, "resume"), /case__doc-meta">never requested</);
    assert.doesNotMatch(rowFor(host, "manual_apply_checklist"), /<button/);
    assert.doesNotMatch(rowFor(host, "qa_report"), /<button/);
    /* SPEC §6 state 7: a deliverable nothing can draft on its own says what
       produces it instead of leaving a row with no cause and no action. */
    assert.match(rowFor(host, "qa_report"), /case__doc-meta">written with the resume</);
  });

  /* Spec §3.7: a missing document gets ONE label. Since the dossier
     redesign (#119) that label is the one-word state pill; the meta line
     says something else (why it is missing), never "missing" again. The
     Draft button stays. */
  it("a missing document says not-drafted exactly once", () => {
    const host = makeCaseMount();
    api.renderManifest(host, { ...CASE_MANIFEST, documents: [], pending: null }, "http://127.0.0.1:3847");
    const row = rowFor(host, "resume");
    assert.equal((row.match(/not drafted/g) || []).length, 1, "one label, not two");
    assert.doesNotMatch(row, />missing</, "the raw status word never prints");
    assert.match(row, /data-action="resume-tailor"[^>]*>Draft</, "the Draft button stays");
  });

  it("a document with a quality issue offers Repair in its row", () => {
    const host = makeCaseMount();
    api.renderManifest(host, {
      ...CASE_MANIFEST,
      pending: null,
      quality: { documents: { resume: { status: "review", issues: [{ code: "x", message: "Second page is sparse." }] } } },
    }, "http://127.0.0.1:3847");
    assert.match(rowFor(host, "resume"), /data-action="materials-repair"[^>]*data-feature="resume"/);
  });

  it("collapses the empty and error states to a single hint line", () => {
    const host = makeCaseMount();
    api.renderEmpty(host, { note: "Nothing on disk yet." });
    assert.match(rowsHtml(host), /class="case__hint">Nothing on disk yet\.</);
    assert.doesNotMatch(rowsHtml(host), /brief-materials__head/);

    api.renderError(host, "Server is down.");
    assert.equal(host.children.length, 1, "the hint replaces the prior section");
    assert.match(rowsHtml(host), /class="case__hint case__hint--error">Server is down\.</);
  });

  /* P0-4: the row printed the raw state-machine enum — `rendering_pdf` —
     and always printed `attempt 1`, which reads as "something already went
     wrong". The legacy panel showed the count only above 1. */
  it("says the phase in words and hides the retry count at attempt 1", () => {
    const host = makeCaseMount();
    api.renderManifest(host, {
      ...CASE_MANIFEST,
      pending: { feature: "cover_letter", progress: { phase: "rendering_pdf", elapsedSeconds: 64, attempt: 1 } },
    }, "http://127.0.0.1:3847");
    const row = rowFor(host, "cover_letter");
    assert.match(row, /case__doc-eyebrow">polishing the PDFs · 1m 04s</);
    assert.doesNotMatch(row, /rendering_pdf ·/);
    assert.doesNotMatch(row, /attempt/);
  });

  it("shows the retry count once a run is past its first attempt", () => {
    const host = makeCaseMount();
    api.renderManifest(host, {
      ...CASE_MANIFEST,
      pending: { feature: "cover_letter", progress: { phase: "drafting", elapsedSeconds: 5, attempt: 3 } },
    }, "http://127.0.0.1:3847");
    assert.match(rowFor(host, "cover_letter"), /case__doc-eyebrow">drafting in progress · 5s · retry 3</);
  });

  /* P2-5: a failed row stated the failure and offered no exit, unlike the
     legacy panel's dismiss + retry pair. TEARDOWN §2: the humane copy the
     pill carried — "couldn't finish" — was 15 nowrap characters in the most
     width-constrained slot on the page, and it is what took the name column's
     width. Same words, better place: the meta line. */
  it("a failed row says what happened in the meta line and offers retry and dismiss", () => {
    const host = makeCaseMount();
    api.renderManifest(host, {
      ...CASE_MANIFEST,
      documents: [],
      pending: { feature: "cover_letter", progress: { phase: "failed", elapsedSeconds: 12, attempt: 1 } },
    }, "http://127.0.0.1:3847");
    const row = rowFor(host, "cover_letter");
    assert.match(row, /case__docst--failed" data-status="failed">failed</);
    assert.doesNotMatch(row, /couldn&#39;t finish/, "the pill carries one word, not a sentence");
    assert.match(row, /case__doc-meta">stopped after 12s/);
    assert.match(row, /case__doc-msg">The drafting worker stopped before the cover letter was written\. Nothing was saved\.</);
    assert.match(row, /data-action="materials-retry"[^>]*data-feature="cover_letter"[^>]*>Try again</);
    assert.match(row, /data-action="materials-dismiss"[^>]*data-feature="cover_letter"[^>]*>Dismiss</);
  });

  /* P2-6: "on disk" is machine vocabulary, and the Case branch returned
     before the invitation the legacy panel pairs with it. */
  it("the empty state invites the user to start a draft, in human words", () => {
    const host = makeCaseMount();
    api.renderEmpty(host);
    const html = rowsHtml(host);
    assert.match(html, /Nothing written for this role yet — use Draft cover letter or Tailor resume above to start one\./);
    assert.doesNotMatch(html, /on disk/);
  });

  /* P1-0e: a failure rendered in the same muted italic as "nothing here yet",
     so the Case needs its own error hook to style (role-case.css owns the
     rule; this asserts the class the rule hangs on). */
  it("an error hint carries the case-scoped error class", () => {
    const host = makeCaseMount();
    api.renderError(host, "Local materials server is unreachable.");
    assert.match(rowsHtml(host), /class="case__hint case__hint--error"/);

    api.renderEmpty(host);
    assert.doesNotMatch(rowsHtml(host), /case__hint--error/, "an empty shelf is not an error");
  });

  it("should name the package's template and offer Regenerate in… for the other families", () => {
    const host = makeCaseMount();
    const { pending: _pending, ...published } = CASE_MANIFEST;
    api.renderManifest(host, {
      ...published,
      template: { family: "dossier", version: "1.0", templateIds: { resume: "dossier.resume" }, source: "preference" },
    }, "http://127.0.0.1:3847");
    const html = rowsHtml(host);
    assert.match(html, /class="case__template" data-template-family="dossier">Template: <b>Dossier<\/b>/);
    const offered = [...html.matchAll(/data-action="materials-regenerate" data-template="([a-z]+)"/g)].map((m) => m[1]);
    assert.deepEqual(offered, ["signal", "editorial", "folio"]);
  });

  it("MREV D5 · should call a template switch 'Change template', a link apart from the Repair buttons", () => {
    const host = makeCaseMount();
    const { pending: _pending, ...published } = CASE_MANIFEST;
    api.renderManifest(host, {
      ...published,
      template: { family: "dossier", version: "1.0", templateIds: { resume: "dossier.resume" }, source: "preference" },
    }, "http://127.0.0.1:3847");
    const html = rowsHtml(host);
    const at = html.indexOf('class="case__template"');
    const bar = html.slice(at, html.indexOf("</p>", at));
    assert.match(bar, /Change template:/);
    assert.doesNotMatch(html, /Regenerate/);
    assert.match(bar, /<button type="button" class="case__link" data-action="materials-regenerate" data-template="signal" aria-label="Change template to Signal">Signal<\/button>/);
    assert.doesNotMatch(bar, /case__doc-btn|Repair/, "Repair stays a row button; the template switch is a link");
  });

  it("should hide Regenerate in… while a draft is running or before any template is recorded", () => {
    const pendingHost = makeCaseMount();
    api.renderManifest(pendingHost, { ...CASE_MANIFEST, template: { family: "signal", version: "1.0", source: "default" } }, "http://127.0.0.1:3847");
    assert.doesNotMatch(rowsHtml(pendingHost), /materials-regenerate/);
    const legacyHost = makeCaseMount();
    const { pending: _pending, ...published } = CASE_MANIFEST;
    api.renderManifest(legacyHost, published, "http://127.0.0.1:3847");
    assert.doesNotMatch(rowsHtml(legacyHost), /case__template/);
  });

  /* RESD R5: a resume source the server could not ground stops the draft
     with pending.progress.code=resume_source_review. The row says so and
     offers Retry and Open Resume; no other failure grows an Open Resume. */
  it("R5 · should offer Retry and Open Resume on a resume_source_review failure", () => {
    const host = makeCaseMount();
    api.renderManifest(host, {
      ...CASE_MANIFEST,
      pending: {
        feature: "resume",
        progress: { phase: "failed", code: "resume_source_review", elapsedSeconds: 3, attempt: 1 },
      },
    }, "http://127.0.0.1:3847");
    const row = rowFor(host, "resume");
    assert.match(row, /case__docst--failed" data-status="failed">failed</);
    assert.match(row, /data-review="resume_source_review"/);
    assert.match(row, /case__doc-msg" data-review="resume_source_review">We couldn’t read your resume clearly enough to draft from it\. Your last resume is unchanged\. Check the resume, then try again\.</);
    assert.match(row, /data-action="materials-retry"[^>]*data-feature="resume"[^>]*>Retry</);
    assert.match(row, /data-action="open-resume"[^>]*>Open Resume</);
    assert.doesNotMatch(row, /materials-preview|materials-download/, "the old package is not offered as this run's result");
  });

  it("R5 · should keep the server's own recovery message for a resume_source_review failure", () => {
    const host = makeCaseMount();
    api.renderManifest(host, {
      ...CASE_MANIFEST,
      documents: [],
      pending: {
        feature: "resume",
        progress: { phase: "failed", code: "resume_source_review", message: "Check the resume source, then retry." },
      },
    }, "http://127.0.0.1:3847");
    assert.match(rowFor(host, "resume"), /case__doc-msg" data-review="resume_source_review">Check the resume source, then retry\.</);
  });

  it("R5 · should not offer Open Resume for any other failure", () => {
    const host = makeCaseMount();
    api.renderManifest(host, {
      ...CASE_MANIFEST,
      documents: [],
      pending: { feature: "resume", progress: { phase: "failed", code: "worker_crash", elapsedSeconds: 3 } },
    }, "http://127.0.0.1:3847");
    const row = rowFor(host, "resume");
    assert.doesNotMatch(row, /data-action="open-resume"/);
    assert.doesNotMatch(row, /data-review=/);
    assert.match(row, /data-action="materials-retry"[^>]*>Try again</);
  });

  const PUBLISHED = (() => {
    const { pending: _pending, ...published } = CASE_MANIFEST;
    return published;
  })();

  it("R5 · should show the current run's page-budget exclusion count on the resume row", () => {
    const host = makeCaseMount();
    api.renderManifest(host, {
      ...PUBLISHED,
      selectionSummary: { selected: 9, featured: 5, earlier: 0, pageBudgetExcluded: 4 },
    }, "http://127.0.0.1:3847");
    const row = rowFor(host, "resume");
    assert.match(row, /class="case__doc-note" data-page-budget-excluded="4">4 selected points didn’t fit on one page\.</);
    assert.doesNotMatch(rowFor(host, "cover_letter"), /case__doc-note/);
  });

  it("R5 · should say 'point' for a single exclusion", () => {
    const host = makeCaseMount();
    api.renderManifest(host, {
      ...PUBLISHED,
      selectionSummary: { selected: 6, featured: 4, earlier: 1, pageBudgetExcluded: 1 },
    }, "http://127.0.0.1:3847");
    assert.match(rowFor(host, "resume"), />1 selected point didn’t fit on one page\.</);
  });

  it("R5 · should show no exclusion note for a legacy manifest, a zero-exclusion run, or no resume", () => {
    const cases = [
      PUBLISHED,
      { ...PUBLISHED, selectionSummary: { selected: 6, featured: 5, earlier: 1, pageBudgetExcluded: 0 } },
      { ...PUBLISHED, selectionSummary: { selected: 6, featured: 5, earlier: 1, pageBudgetExcluded: "4" } },
      { ...PUBLISHED, documents: [], selectionSummary: { selected: 9, featured: 5, earlier: 0, pageBudgetExcluded: 4 } },
    ];
    for (const manifest of cases) {
      const host = makeCaseMount();
      api.renderManifest(host, manifest, "http://127.0.0.1:3847");
      assert.doesNotMatch(rowsHtml(host), /case__doc-note|didn’t fit/);
    }
  });

  it("R5 · should hide the old run's count beside a newer failed or running resume request", () => {
    for (const progress of [
      { phase: "failed", code: "resume_source_review" },
      { phase: "failed" },
      { phase: "drafting", elapsedSeconds: 4 },
    ]) {
      const host = makeCaseMount();
      api.renderManifest(host, {
        ...PUBLISHED,
        selectionSummary: { selected: 9, featured: 5, earlier: 0, pageBudgetExcluded: 4 },
        pending: { feature: "resume", progress },
      }, "http://127.0.0.1:3847");
      assert.doesNotMatch(rowsHtml(host), /case__doc-note|didn’t fit/, "phase " + progress.phase);
    }
  });

  it("falls back to the legacy panel in a brief-only mount", () => {
    const brief = makeElement("div", { "data-mount": "brief" });
    api.renderManifest(brief, CASE_MANIFEST, "http://127.0.0.1:3847");
    assert.equal(brief.children[0].attributes.class, "brief-materials");
    assert.match(brief.children[0].innerHTML, /brief-materials__head/);
    assert.match(brief.children[0].innerHTML, /data-doc-type="resume"/);
    assert.doesNotMatch(brief.children[0].innerHTML, /case__doc/);
  });
});
