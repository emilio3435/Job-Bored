// Summary-quality tests for the Pipeline Summary column (AD).
// Spec: docs/DISCOVERY-JOB-SUMMARY-SPEC.md, Decision 5 and F7a–F7c, F8.
import assert from "node:assert/strict";
import test from "node:test";

import {
  JOB_SUMMARY_MAX_LENGTH,
  buildJobSummary,
  sanitizeJobSummary,
  truncateSummary,
} from "../../src/normalize/job-summary.ts";
import { createListing } from "../../src/browser/providers/shared.ts";
import { normalizeLeadWithDiagnostics } from "../../src/normalize/lead-normalizer.ts";

const codePoints = (s: string) => Array.from(s).length;
const hasLoneSurrogate = (s: string) =>
  /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(s);

test("spec example: an About-company h2 section is skipped for the role section", () => {
  assert.equal(
    buildJobSummary(
      "<h2>About Acme</h2><p>Acme is the leading platform for widgets.</p><h2>The role</h2><p>Build accessible tools for designers.</p>",
      { company: "Acme" },
    ),
    "Build accessible tools for designers.",
  );
});

test("F7a: a short role line in a list item is content, not a heading", () => {
  assert.equal(
    buildJobSummary(
      "<p><strong>Who we are</strong></p><p>We are a fintech startup.</p><p><strong>What you'll do</strong></p><ul><li>Build accessible tools</li></ul>",
      { company: "Finco" },
    ),
    "Build accessible tools",
  );
});

test("F7a: a short plain-text line that is not a known label is kept", () => {
  assert.equal(buildJobSummary("Build accessible tools\nMore details follow."), "Build accessible tools");
});

test("F7b/F8: Greenhouse entity-encoded HTML skips an 'At <Company>' intro", () => {
  assert.equal(
    buildJobSummary(
      "&lt;p&gt;At Acme, we love widgets.&lt;/p&gt;&lt;p&gt;You will own the billing API.&lt;/p&gt;",
      { company: "Acme" },
    ),
    "You will own the billing API.",
  );
});

test("F7b: plain text with About us and Responsibilities labels", () => {
  assert.equal(
    buildJobSummary("About us\nAcme builds rockets.\nResponsibilities:\nDesign flight software.", {
      company: "Acme",
    }),
    "Design flight software.",
  );
});

test("F7b: '<Company> is ...' and 'We are a ...' openers are skipped; 'We're looking for' is role text", () => {
  assert.equal(
    buildJobSummary(
      "<p>Acme Corp is a leader in logistics.</p><p>We are a remote-first team.</p><p>We're looking for a data engineer to scale our pipelines.</p>",
      { company: "Acme Corp" },
    ),
    "We're looking for a data engineer to scale our pipelines.",
  );
});

test("F7b: only employer boilerplate yields no summary", () => {
  assert.equal(buildJobSummary("<p>Acme is an equal opportunity employer.</p>", { company: "Acme" }), "");
  assert.equal(
    buildJobSummary("<h3>About us</h3><p>We build widgets.</p><h3>Benefits</h3><p>Great healthcare.</p>"),
    "",
  );
});

test("a bold-only paragraph is a heading; a bold sentence is not", () => {
  assert.equal(
    buildJobSummary("<p><b>Benefits</b></p><p>Free lunch.</p><p><b>What you'll do</b></p><p>Ship the mobile app.</p>"),
    "Ship the mobile app.",
  );
  assert.equal(buildJobSummary("<p><strong>Own our design system end to end.</strong></p>"), "Own our design system end to end.");
});

test("a glued label is removed and bullets are stripped", () => {
  assert.equal(
    buildJobSummary("Overview: We are looking for a backend engineer to own payments."),
    "We are looking for a backend engineer to own payments.",
  );
  assert.equal(buildJobSummary("<ul><li>• Lead the platform team</li></ul>"), "Lead the platform team");
});

test("F7c: truncation stays within 160 code points and never splits a surrogate pair or emoji sequence", () => {
  const family = "👩‍👩‍👧‍👦";
  for (let pad = 0; pad < 12; pad += 1) {
    const text = "x".repeat(150 + pad) + family.repeat(10);
    const out = buildJobSummary(text);
    assert.ok(codePoints(out) <= JOB_SUMMARY_MAX_LENGTH, `pad ${pad}: ${codePoints(out)}`);
    assert.ok(out.endsWith("…"));
    assert.equal(hasLoneSurrogate(out), false, `pad ${pad}`);
    // A ZWJ family is kept whole or dropped whole.
    const body = out.slice(0, -1).replace(/x+/g, "");
    assert.equal(body.replace(new RegExp(family, "gu"), ""), "", `pad ${pad}: partial grapheme`);
  }
  const astral = "𝐀".repeat(200);
  const cut = truncateSummary(astral);
  assert.equal(hasLoneSurrogate(cut), false);
  assert.equal(codePoints(cut), JOB_SUMMARY_MAX_LENGTH);
});

test("long text is cut at a word boundary with an ellipsis", () => {
  const out = buildJobSummary(`You will ${"design resilient systems ".repeat(12)}today.`);
  assert.ok(codePoints(out) <= 160);
  assert.match(out, /systems…$|resilient…$|design…$/);
});

test("sanitizeJobSummary collapses newlines and control characters into one line", () => {
  assert.equal(sanitizeJobSummary("Line one\nline\ttwo\u0007"), "Line one line two");
  assert.equal(sanitizeJobSummary(42), "");
});

test("F8: createListing keeps a summary from structured HTML before flattening", () => {
  const listing = createListing({
    providerId: "lever",
    sourceLabel: "Lever",
    title: "Designer",
    company: "Acme",
    url: "https://jobs.lever.co/acme/1",
    descriptionText:
      "<div><h3>About Acme</h3><p>Acme makes widgets.</p></div><div><h3>About the role</h3><p>Build accessible tools</p></div>",
  });
  assert.equal(listing.summaryText, "Build accessible tools");
  assert.doesNotMatch(listing.descriptionText || "", /</);
});

test("the normalizer carries a provider summary, and falls back to the flat description", async () => {
  const run: any = {
    runId: "r",
    trigger: "manual",
    request: { variationKey: "v", requestedAt: "2026-12-11T00:00:00Z" },
    config: {
      includeKeywords: [], excludeKeywords: [], targetRoles: [], locations: [],
      remotePolicy: "", companies: [], enabledSources: ["lever"],
    },
  };
  const base = {
    sourceId: "lever", sourceLabel: "Lever", title: "Designer", company: "Acme",
    url: "https://jobs.lever.co/acme/1",
  };
  const fromProvider = await normalizeLeadWithDiagnostics(
    { ...base, summaryText: "Own the\ndesign system.", descriptionText: "Acme is great." } as any, run,
  );
  assert.equal(fromProvider.lead?.summary, "Own the design system.");
  const fallback = await normalizeLeadWithDiagnostics(
    { ...base, descriptionText: "Acme is a great place to work. You will own the design system." } as any, run,
  );
  assert.equal(fallback.lead?.summary, "You will own the design system.");
  const none = await normalizeLeadWithDiagnostics({ ...base } as any, run);
  assert.equal(none.lead?.summary, "");
});

// ReDoS guard: descriptions are untrusted, so crafted HTML must stay linear.
test("adversarial HTML completes well under a second", () => {
  const inputs: Array<[string, string]> = [
    ["unclosed <b> x50k", "<b>".repeat(50_000)],
    ["unclosed <b>text x50k", "<p>" + "<b>x ".repeat(50_000)],
    ["nested strong/b run", "<p>" + "<strong><b>".repeat(25_000) + "Lead" + "</b></strong>".repeat(25_000) + "</p>"],
    ["bold pairs then trailing text", "<p>" + "<b>a</b> ".repeat(30_000) + "tail"],
    ["unterminated tags", "<p".repeat(60_000)],
    ["bare angle brackets", "<".repeat(200_000)],
    ["unclosed script", "<script>".repeat(30_000)],
    ["encoded unclosed tags", "&lt;p".repeat(60_000)],
    ["whitespace with no newline", "<p>" + " ".repeat(200_000) + "x"],
    ["colon-space run", "Overview" + ": ".repeat(100_000)],
    ["entity soup", "<p>" + "&#".repeat(100_000)],
  ];
  for (const [name, input] of inputs) {
    const started = performance.now();
    const out = buildJobSummary(input, { company: "Acme" });
    const elapsed = performance.now() - started;
    assert.ok(elapsed < 1000, `${name}: ${elapsed.toFixed(0)} ms`);
    assert.ok(Array.from(out).length <= JOB_SUMMARY_MAX_LENGTH, name);
  }
  const started = performance.now();
  sanitizeJobSummary(" ".repeat(500_000) + "x");
  assert.ok(performance.now() - started < 1000);
});

test("only the first 50 KB of a description is read", () => {
  const late = "<p>" + "a".repeat(60_000) + "</p><h2>The role</h2><p>Hidden late role text.</p>";
  assert.doesNotMatch(buildJobSummary(late), /Hidden late/);
});

// Review round 1 (PR #182) ship-laters.
test("R1-#6: a plain sentence that starts with a label is content; a bare label is a heading", () => {
  assert.equal(buildJobSummary("In this role you will build APIs."), "In this role you will build APIs.");
  assert.equal(
    buildJobSummary("Benefits\nHealth cover.\nIn this role:\nBuild the APIs."),
    "Build the APIs.",
  );
  assert.equal(buildJobSummary("Life at Acme\nPing pong.\nResponsibilities\nShip it."), "Ship it.");
});

test("R1-#7: quoted '>' in attributes and '>' inside comments do not leak into the summary", () => {
  assert.equal(
    buildJobSummary('<p data-x="a > budget">Build products.</p>'),
    "Build products.",
  );
  assert.equal(
    buildJobSummary("<!-- Internal > placeholder --><p>Build products.</p>"),
    "Build products.",
  );
  const started = performance.now();
  buildJobSummary('<p a="' + "x".repeat(60_000));
  buildJobSummary("<!--" + "-".repeat(60_000));
  assert.ok(performance.now() - started < 1000);
});

test("R1-#8: the 50 KB input cap never splits a surrogate pair", () => {
  // The role block starts exactly where the cap falls, so a split emoji
  // would become the whole summary.
  const head = "<h2>Benefits</h2><p>";
  const mid = "</p><h2>The role</h2><p>";
  const prefix = head + "x".repeat(49_999 - head.length - mid.length) + mid;
  assert.equal(prefix.length, 49_999);
  const out = buildJobSummary(prefix + "💡</p>");
  assert.equal(out.isWellFormed(), true, JSON.stringify(out));
  const text = "x".repeat(49_999) + "💡 Build";
  assert.equal(sanitizeJobSummary(text).isWellFormed(), true);
});
