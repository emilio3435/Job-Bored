/* ============================================================
   role-case-a11y.test.mjs
   ------------------------------------------------------------
   The Case polish pass, lane P3 (surface truth): the dossier must
   not print a claim it has not earned (P0-B, P0-5, P0-6, P0-9,
   P0-11), must be navigable and readable by assistive tech
   (P1-1…P1-6), and must say what it means in words a hunter can
   act on (P2-2, P2-3, P2-7).

   Harness: trap 2 from role-case-render.test.mjs — jb-text.js,
   dossier-field-provenance.js and recruiter-strip.js all evaluate
   BEFORE role-case-model.js, or the renderer silently returns
   empty HTML and every assertion here passes on nothing.
   Trap 4 (cascade): the CSS assertions require every new rule to
   be scoped under `body.jb-v2 [data-region="role"] .case`.
   ============================================================ */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { describe, it } from "node:test";
import { V3_COVERAGE_MISSES } from "./fixtures/materials-qa-v3.mjs";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const STAGES = ["new", "researching", "applied", "phone-screen", "interviewing", "offer", "rejected", "passed", "expired"];
const stages = {
  pairs: () => STAGES.map((k) => ({ key: k, label: k.replace("-", " ") })),
  toKey: (v) => (STAGES.includes(v) ? v : ""),
  /* The registry title-cases; the raw key does not. P0-11 turns on that gap. */
  toLabel: (v) => String(v).replace("-", " ").replace(/\b\w/g, (c) => c.toUpperCase()),
  isClosed: (v) => ["rejected", "passed", "expired"].includes(v),
};
const NOW = Date.parse("2026-09-01T12:00:00Z");

function load() {
  const sandbox = { window: { JobBoredStages: stages } };
  const run = (f) => vm.runInNewContext(readFileSync(join(repoRoot, f), "utf8"), sandbox, { filename: f });
  run("jb-text.js");
  assert.equal(typeof sandbox.window.JobBoredText.escapeHtml, "function", "jb-text must load first");
  run("dossier-field-provenance.js");
  run("recruiter-strip.js");
  run("materials-score.js"); /* HOLES SCORE: the grade button */
  run("role-case-model.js");
  run("role-case.js");
  return sandbox.window.JobBoredCase;
}
const Case = load();
const caseCss = readFileSync(join(repoRoot, "role-case.css"), "utf8");
const roleCss = readFileSync(join(repoRoot, "role.css"), "utf8");
/* The frame's own rule: the .case selector also opens a token-only block, so
   pick the declaration block that actually sizes the box. */
const frameRule = (caseCss.match(/body\.jb-v2 \[data-region="role"\] \.case \{[^}]*\}/g) || [])
  .find((rule) => /width:/.test(rule)) || "";

function baseDeps(over = {}) {
  return {
    vm: {
      job: {
        jobKey: "job-1", role: "Senior PM", company: "Meridian Labs", location: "Austin, TX", employment: "Full-time",
        salary: "$185–230k", source: "Ashby", stage: "researching", daysInStage: 2, appliedAt: "",
        fitScore: 8, tags: [], links: [{ label: "Posting", href: "https://jobs.test/1" }], foundAt: "2026-08-29", talkingPoints: [],
        notes: { body: "", editedAt: "" }, priority: "", favorite: false, logoUrl: "",
        matchScore: null, lastHeardFrom: "", followUpDate: "", replied: "Unknown",
        requirements: ["5+ years design systems"], skills: ["React"],
        enrichment: {
          roleInOneLine: "Design infrastructure that ships.", mustHaves: ["5+ years design systems"], niceToHaves: [],
          toolsAndStack: ["React"], talkingPoints: [], status: "ready", enrichedAt: NOW - 3 * 864e5, scrapeMethod: "ats-api",
        },
      },
    },
    keywords: {
      percentage: 74, foundCount: 12, partialCount: 4, missingTerms: [{ label: "Kubernetes" }],
      byLabel: new Map([["5+ years design systems", "found"], ["react", "found"]]),
    },
    scorecard: null,
    manifest: { documents: [], pending: null },
    materialsError: "",
    health: { state: "open", label: "Posting open", detail: "", checkedAt: "2026-08-31" },
    stages, providerLabel: "OpenAI", nowMs: NOW,
    parseDate: (s) => { const t = Date.parse(s); return Number.isFinite(t) ? t : null; },
    ...over,
  };
}
function model(over = {}) {
  const { vmPatch, ...depsOver } = over;
  const deps = baseDeps(depsOver);
  if (vmPatch) deps.vm = { job: { ...deps.vm.job, ...vmPatch } };
  return Case.model.buildCaseModel("job-1", deps);
}
function html(over = {}) {
  const mount = { innerHTML: "" };
  Case.render(mount, model(over));
  return mount.innerHTML;
}

describe("P0 — the dossier never prints a claim it has not earned", () => {
  /* P0-B. A Greenhouse mirror carrying a validThrough ten months stale is a
     stale feed, not a closed posting — and getPostingHealth returns "open" for
     any active row with an http link, having verified nothing. */
  it("a validThrough far in the past prints neither a closes pill nor 'Posting open'", () => {
    const out = html({ vmPatch: { closesAt: "2025-11-01" } });
    assert.doesNotMatch(out, /Closed 30[0-9] days ago/, "a 305-day-stale close date is not a pill");
    assert.doesNotMatch(out, /data-pill="closes"/, "the closes pill is suppressed below -30 days");
    assert.doesNotMatch(out, /case__pill--open/, "'Posting open' never sits beside a past close date");
  });
  it("a close date just past still shows the pill, but not beside 'Posting open'", () => {
    const out = html({ vmPatch: { closesAt: "2026-08-29" } });
    assert.match(out, /data-pill="closes"[\s\S]*?Closed 3 days ago/);
    assert.doesNotMatch(out, /case__pill--open/);
  });
  it("an active role with a URL still shows an unchecked posting", () => {
    assert.match(html(), /case__pill--unchecked">Posting unchecked/);
    assert.doesNotMatch(html(), /case__pill--open/);
  });

  /* P0-5. The caption branched only on `drafting`, so 0/4 read "All ready". */
  it("the Materials caption counts, it does not congratulate", () => {
    /* Nothing drafted yet: the four Case doc types are all missing, so the
       tile reads 0/4 — and 0/4 has never been "All ready". DFIT retired the
       Fit tile, so a recorded reply keeps the two tiles the band needs. */
    const out = html({ manifest: { documents: [], pending: null }, vmPatch: { replied: "No" } });
    assert.match(out, /data-num="materials"[\s\S]*?0 of 4 ready/);
    assert.doesNotMatch(out, /data-num="materials"[\s\S]*?All ready/);
  });
  it("'All ready' survives when every row really is ready", () => {
    const documents = Case.model.CASE_DOC_TYPES.map((d) => ({
      type: d.type, label: d.label, status: "ready", lastModifiedAt: "2026-08-30T09:00:00Z", files: [],
    }));
    assert.match(html({ manifest: { documents, pending: null }, vmPatch: { replied: "No" } }), /data-num="materials"[\s\S]*?All ready/);
  });

  /* P0-6 / spec §3: "each tile hides when its input is absent". */
  it("the Reply tile hides when nothing was recorded", () => {
    assert.doesNotMatch(html(), /data-num="reply"/);
    assert.doesNotMatch(html(), /case__num-v">Unknown/);
  });
  it("the Reply tile renders on a real answer", () => {
    assert.match(html({ vmPatch: { replied: "Yes" } }), /data-num="reply"[\s\S]*?Yes/);
  });

  /* P0-9. All-partial keyword terms yield no strengths and no gaps. */
  it("'You have' hides when strengths, evidence, gaps and dimensions are all empty", () => {
    const keywords = { percentage: 40, foundCount: 0, partialCount: 3, missingTerms: [], byLabel: new Map([["react", "partial"]]) };
    const out = html({ keywords, scorecard: null });
    assert.doesNotMatch(out, /case__section--you/, "a header with nothing under it is not a section");
    assert.doesNotMatch(out, /You have/);
  });

  /* P0-11. Every non-terminal step goes through the registry's label. */
  it("the terminal chip prints the stage label, not the raw key", () => {
    const out = html({ vmPatch: { stage: "rejected" } });
    assert.match(out, /class="case__terminal">Rejected/);
    assert.doesNotMatch(out, /class="case__terminal">rejected/);
  });
});

describe("P1 — the dossier is navigable and readable by assistive tech", () => {
  /* P1-1: H-key navigation and the rotor returned an empty list. */
  it("carries an h2 role identity and an h3 per lane", () => {
    const out = html();
    /* SPEC §8.1: the heading is the masthead's own identity block, so H-key
       navigation lands on the title the eye is already reading. The spoken
       name is the hidden span inside it, because the ink is an edit surface. */
    assert.match(out, /<h2 class="case__title-h"><span class="case__vh">Senior PM at Meridian Labs<\/span><textarea[^>]*data-field="title"/);
    assert.match(out, /<h3 class="case__section-title">They want<\/h3>/);
    assert.match(out, /<h3 class="case__section-title">Materials<\/h3>/);
    assert.match(out, /<h3 class="case__section-title">People<\/h3>/);
  });
  it("the visually-hidden heading is hidden by a Case-scoped rule, not display:none", () => {
    assert.match(caseCss, /body\.jb-v2 \[data-region="role"\] \.case \.case__vh\b/);
    assert.doesNotMatch(caseCss, /\.case__vh[^{]*\{[^}]*display:\s*none/);
  });

  /* P1-2: N identical buttons, current stage encoded only in a CSS class. */
  it("the stepper is a labelled group whose buttons say what they do", () => {
    const out = html();
    assert.match(out, /<div class="case__stepper" role="group" aria-label="Stage">/);
    assert.match(out, /data-stage="researching"[^>]*aria-current="step"/);
    assert.match(out, /data-stage="applied"[^>]*aria-label="Move to Applied"/);
    assert.doesNotMatch(out, /data-stage="applied"[^>]*aria-current/, "only the current step is current");
  });

  /* P1-3: stack chips carried match status in color alone (WCAG 1.4.1). */
  it("stack chips emit the same status word the requirement rows do", () => {
    const out = html();
    const chip = /<span class="case__chip" data-status="found">[\s\S]*?<\/span><\/span>/.exec(out);
    assert.ok(chip, "the React chip must render");
    assert.match(chip[0], /<span class="case__st case__st--vh">found<\/span>/);
    assert.match(caseCss, /body\.jb-v2 \[data-region="role"\] \.case \.case__st--vh\b/);
  });

  /* P1-4: ~10 stray tokens per full read ("Fit sheet 8 slash 10"). */
  it("provenance chips are aria-hidden and the dial announces its own meaning", () => {
    const out = html();
    assert.doesNotMatch(out, /<span class="case__src case__src--[a-z]+">/, "every source chip is aria-hidden");
    assert.match(out, /class="case__src case__src--sheet" aria-hidden="true"/);
    /* DFIT retired the Fit tile: the dial is one labelled image now. */
    assert.match(out, /<div class="case__fit-dial" role="img" aria-label="Fit score 8 out of 10, strong fit"/);
  });

  /* P1-5: outline:none at (0,4,1) beats the app's :focus-visible rule. */
  it("every edit surface that kills the outline restores a focus-visible ring", () => {
    const killers = caseCss.match(/^body\.jb-v2 \[data-region="role"\] \.case [^{]*\{[^}]*outline:\s*none[^}]*\}/gm) || [];
    assert.ok(killers.length, "the outline:none rules this pins must still exist");
    for (const selector of ["case__title", "case__company", "case__fact-input", "case__v--edit", "case__notes textarea"]) {
      const re = new RegExp('body\\.jb-v2 \\[data-region="role"\\] \\.case [^{]*' + selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + '[^{]*:focus-visible[^{]*\\{[^}]*outline:', "m");
      assert.match(caseCss, re, selector + " must define its own focus-visible outline");
    }
  });

  /* P1-6: doc-action buttons ~70x21px and 6px apart; stepper steps ~21px. */
  it("the stepper and the rail fact inputs reach the 24px hit floor", () => {
    assert.match(caseCss, /body\.jb-v2 \[data-region="role"\] \.case \.case__step::after\b/);
    assert.match(caseCss, /body\.jb-v2 \[data-region="role"\] \.case \.case__fact-input::after|\.case__fact-input\s*\{[^}]*min-height:\s*24px/);
  });

  /* Spec §4: the two disclosure toggles are real buttons with the same
     crimson focus-visible ring the other case buttons carry. */
  it("the disclosure toggles are keyboard-visible buttons", () => {
    assert.match(caseCss, /\.case__more-btn:focus-visible\s*\{[^}]*outline:/);
    assert.match(caseCss, /button\.case__chip--more:focus-visible\s*\{[^}]*outline:/);
  });

  /* Cascade trap: a single-class rule loses to body.jb-v2 h3/p (0,1,1), so
     every new rule in this lane lives under the full Case scope. */
  it("every new Case rule is scoped under the Case", () => {
    for (const sel of ["case__more-btn", "case__chips-more", "case__chip--more", "case__req-ev", "case__date", "case__date-empty"]) {
      const re = new RegExp("^[ \\t]*body\\.jb-v2 \\[data-region=\"role\"\\] \\.case [^{]*\\." + sel + "(?![\\w-])[^{]*\\{", "gm");
      assert.ok(re.test(caseCss), sel + " must be scoped under body.jb-v2 [data-region=\"role\"] .case");
    }
  });
});

describe("P1-0 — the Case surface holds its own gutter and colors", () => {
  /* The frame's width is ONE maximum, and it is the same one every other flow
     region resolves to. Resolving --jb-flow-content-width here re-resolved the
     token's nested percentage against .dossier and subtracted the shell gutter
     a second time, so the dossier rendered 104px narrower than the pipeline
     directly above it (docs/redesign/dossier-2026-09/TEARDOWN.md §4). The
     gutter now belongs to the .dossier wrapper in role.css, which is a
     top-level flow box like every other region host. */
  it(".case is min(1220px, 100%) and never re-resolves the flow token", () => {
    assert.match(frameRule, /width: min\(1220px, 100%\)/);
    assert.doesNotMatch(frameRule, /--jb-flow-content-width/);
    assert.doesNotMatch(frameRule, /max-width/, "one maximum, not two");
    assert.match(roleCss, /\.dossier \{[^}]*width: var\(--jb-flow-content-width/, "the wrapper carries the shell gutter");
  });
  /* TEARDOWN §5: `overflow: hidden` for a 14px radius also made the frame a
     scroll container, which silently disables `position: sticky` for every
     descendant — so the dossier could not have a persistent action bar at all,
     and the drafting buttons scrolled away after ~200px. */
  it("the frame clips with clip-path, so it is not a scroll container", () => {
    /* PAINT D: the radius moved to the scale (--jb-radius-lg), and the clip
       grows 8px past the edge so the Fresh ink offset shadow is not cut. */
    assert.match(frameRule, /clip-path: inset\(-8px round calc\(var\(--jb-radius-lg\) \+ 8px\)\)/);
    assert.doesNotMatch(frameRule, /overflow/);
    assert.match(frameRule, /container-type: inline-size/);
    assert.match(frameRule, /container-name: dossier/);
  });
  /* TEARDOWN §3: `max-width: 1080px` is a fact about the window. What a lane
     needs to know is how wide the DOSSIER is, which is why the shipped board
     was correct at 1024 and shredded at 1440. Only motion and forced-colours
     may still ask about the medium (SPEC §7). */
  it("no viewport media query decides dossier layout", () => {
    const queries = caseCss.match(/@media[^{]+/g) || [];
    for (const query of queries) {
      assert.match(
        query,
        /prefers-reduced-motion|forced-colors/,
        "layout thresholds must be @container dossier (…), not @media: " + query.trim(),
      );
    }
    assert.match(caseCss, /@container dossier \(inline-size/, "the frame is queried by its own width");
  });
  /* P1-0c: mint-deep on parchment is 2.81:1 — the saved mark is invisible. */
  it("the on-light mint is darkened to a readable value", () => {
    /* PAINT D: --jb-mint-ink never existed, so the #3F6B55 fallback was the
       value of record and stayed dark green in Night shift. It is now the
       theme-aware green ink (6.1:1 on Paper, 9.7:1 on Night). */
    assert.match(caseCss, /--case-mint-on-light:\s*var\(--jb-green-ink\);/);
    assert.match(caseCss, /\.case__saved \{[^}]*color: var\(--case-mint-on-light\)/);
    assert.doesNotMatch(caseCss, /\.case__saved \{[^}]*color:\s*var\(--mint-deep\)/);
  });
  /* P1-0f: two dead rules with visible effects. */
  it("the freshness stamp's margin override is not undone by a later base rule", () => {
    const fresh = caseCss.indexOf(".case__stamp--fresh");
    const base = caseCss.search(/body\.jb-v2 \[data-region="role"\] \.case \.case__stamp\s*\{/);
    assert.ok(fresh > base, "the --fresh modifier must be declared after the base .case__stamp rule");
  });
  /* P1-0g: "View posting" is the only pill with no hover. */
  it("the posting link and the keywords tile both have hover and focus states", () => {
    assert.match(caseCss, /\.case__cta:hover/);
    assert.match(caseCss, /\.case__num--btn:hover/);
    assert.match(caseCss, /\.case__num--btn:focus-visible/);
  });
});

/* Spec §3.7: labels tell the truth once. :placeholder-shown never fires
   on a native date input, so the reliable selector is the rendered value
   attribute — role.js re-renders after every committed write, keeping it
   truthful. The span is always in the DOM; CSS alone decides. */
describe("§3.7 — the follow-up empty state", () => {
  it("wraps the date with a Not-set sibling", () => {
    assert.match(html(), /<span class="case__date">[\s\S]*?case__date-empty">Not set</);
    assert.match(html(), /data-field="followupAt"[^>]*type="date"/, "the native date control stays");
  });
  it("shows Not set only while the input's value is empty", () => {
    assert.match(caseCss, /\.case__date-empty \{[^}]*display:\s*none/, "hidden by default");
    assert.match(
      caseCss,
      /\.case__date input\[value=""\] \+ \.case__date-empty \{[^}]*display:\s*inline/,
      "the rendered value attribute is what reveals it",
    );
  });
});

describe("P2 — the copy says what it means", () => {
  /* P2-2: "parse" is about JSON, not the job. */
  it("a recovered payload is tagged unverified, in words a hunter can act on", () => {
    const out = html({ vmPatch: { enrichment: { ...baseDeps().vm.job.enrichment, scrapeMethod: "loose-json" } } });
    assert.doesNotMatch(out, /recovered parse/);
    if (/case__src--review/.test(out)) {
      assert.match(out, /class="case__src case__src--review" aria-hidden="true">unverified</);
      assert.match(out, /Requirements · unverified — read these against the posting before you rely on them/);
    }
  });

  /* P2-3: the acronym is never expanded, and crimson is the alarm color.
     UX01 C13 (TA-13): the tile names the document it rates. GRADE D6: that
     tile is now the draft's requirement coverage — a button named for
     screen readers — and no ATS score reaches it, good or bad. */
  it("the coverage tile names its document and its misses, and no ATS score shows", () => {
    const withVerdict = (score) => html({
      scorecard: { result: { overallScore: score, topStrengths: ["Led a11y guild"], evidence: [], criticalGaps: [], dimensionScores: {} }, storedAt: "2026-08-30T00:00:00Z" },
      manifest: { documents: [], pending: null, quality: { documents: { resume: { status: "pass", issues: [], qa: { ...V3_COVERAGE_MISSES, document: "resume" } } } } },
    });
    const good = withVerdict(94);
    assert.match(good, /data-num="coverage"[^>]*aria-label="Resume coverage: Covers 1 of 3 requirements; missing: Team mentoring\. Open the quality check\."/);
    assert.doesNotMatch(good, /data-num="ats"|>[^<]*\b94\b[^<]*<|case__num-v--crimson/);
    const bad = withVerdict(41);
    assert.doesNotMatch(bad, /data-num="ats"|>[^<]*\b41\b[^<]*<|<small>\/100<\/small>/);
  });

  /* P2-7: the engineering reliability legend, shipped as UI with no key. */
  it("source tags read as English, not as SHEET / SCRAPE / AI / DERIVED / FILES", () => {
    /* The `ai` tag hangs off model-written prose, so this needs a role that
       has some: the fixture's talking points are empty. */
    const base = baseDeps().vm.job;
    const out = html({ postingSource: { kind: "cached", text: [...base.requirements, ...base.enrichment.mustHaves].join("\n") }, vmPatch: { enrichment: { ...base.enrichment, talkingPoints: ["Cut visual drift 80%"] } } });
    assert.match(out, /case__src--sheet" aria-hidden="true">from your sheet</);
    assert.match(out, /case__src--scrape" aria-hidden="true">from the posting</);
    assert.match(out, /case__src--ai" aria-hidden="true">written by AI</);
    assert.match(out, /case__src--files" aria-hidden="true">your files</);
    assert.match(out, /case__src--derived" aria-hidden="true">(matched here|matched|keyword match)</);
  });
});

/* ------------------------------------------------------------
   DFIT — the instrument is operable by assistive tech.
   DESIGN.md §6.5 tests 19–22, written red-first.
   ------------------------------------------------------------ */
describe("DFIT — the instrument is operable by assistive tech", () => {
  const K = "Strong fit (score: 8/10). Deep design-systems ownership. " +
    "Matches: Design systems · Accessibility. Concerns: No Go experience. Application: Single-step apply.";
  function dfitHtml(patch, depsOver = {}) {
    const base = baseDeps().vm.job;
    return html({ ...depsOver, vmPatch: { ...patch, enrichment: { ...base.enrichment, ...((patch && patch.enrichment) || {}) } } });
  }

  it("19. every readout button controls a labelled region", () => {
    const out = dfitHtml({ fitScore: 6, enrichment: { fitAssessment: K } });
    const buttons = [...out.matchAll(/<button type="button" class="case__fit-ro" id="([^"]+)" data-ro="([a-z]+)"[^>]*aria-expanded="(true|false)" aria-controls="([^"]+)"/g)];
    assert.ok(buttons.length >= 3, "three readout buttons render");
    for (const [, id, key, , panelId] of buttons) {
      assert.ok(new RegExp('<div class="case__fit-panel" id="' + panelId + '" role="region" aria-labelledby="' + id + '"').test(out),
        key + " controls a labelled region");
    }
  });

  it("20. the dial is one labelled image; its ink is hidden", () => {
    const out = dfitHtml({ fitScore: 6, enrichment: { fitAssessment: K } });
    assert.match(out, /<div class="case__fit-dial" role="img" aria-label="Fit score 6 out of 10, solid fit"/);
    const svgs = (out.match(/<svg /g) || []).length;
    const hiddenSvgs = (out.match(/<svg[^>]*aria-hidden="true"/g) || []).length;
    assert.ok(svgs > 0 && svgs === hiddenSvgs, "every svg is aria-hidden");
    const meters = [...out.matchAll(/<span class="case__fit-meter[^"]*"([^>]*)>/g)];
    assert.ok(meters.length >= 3, "the meters render");
    for (const [, attrs] of meters) assert.match(attrs, /aria-hidden="true"/, "meters are decoration");
  });

  it("21. Why it fits labels the section; ids stay unique across dossiers", () => {
    const out = dfitHtml({ fitScore: 6, enrichment: { fitAssessment: K } });
    assert.match(out, /<section class="case__fit"[^>]*aria-labelledby="case-fit-job-1-h"/);
    assert.match(out, /<h4 class="case__fit-h" id="case-fit-job-1-h">Why it fits<\/h4>/);
    const mount = { innerHTML: "" };
    Case.render(mount, Case.model.buildCaseModel("job-2", baseDeps()));
    assert.match(mount.innerHTML, /case-fit-job-2-h/);
    assert.doesNotMatch(mount.innerHTML, /case-fit-job-1-/);
    assert.doesNotMatch(out, /case-fit-job-2-/);
  });

  it("22. evidence rows are disclosures with real bodies", () => {
    const keywords = {
      percentage: 74, foundCount: 1, partialCount: 1, missingTerms: [{ label: "Kubernetes" }],
      uniqueTerms: [
        { label: "5+ years design systems", status: "found", evidence: { snippet: "Led design for seven years.", source: "resume" } },
        { label: "React", status: "found", evidence: { snippet: "Built the component library.", source: "resume" } },
        { label: "Kubernetes", status: "missing" },
      ],
      byLabel: new Map(),
    };
    const deps = baseDeps({ keywords, scorecard: null });
    const base = deps.vm.job;
    deps.vm = { job: { ...base, fitScore: 6, enrichment: { ...base.enrichment, fitAssessment: K } } };
    const mount = { innerHTML: "" };
    Case.render(mount, Case.model.buildCaseModel("job-1", deps));
    const details = [...mount.innerHTML.matchAll(/<details class="case__fit-ev"[^>]*>([\s\S]*?)<\/details>/g)];
    assert.ok(details.length >= 2, "rows with evidence disclose");
    for (const [, body] of details) {
      assert.match(body, /<summary[^>]*>[\s\S]*?\S[\s\S]*?<\/summary>[\s\S]*?\S/, "non-empty summary, non-empty body");
    }
  });
});
