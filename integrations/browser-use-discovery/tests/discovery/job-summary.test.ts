// Summary column (AD): one plain-text line drawn from a posting's description.
import assert from "node:assert/strict";
import test from "node:test";

import { buildJobSummary, JOB_SUMMARY_MAX_LENGTH } from "../../src/normalize/job-summary.ts";

test("empty or missing descriptions give an empty summary", () => {
  assert.equal(buildJobSummary(""), "");
  assert.equal(buildJobSummary(undefined), "");
  assert.equal(buildJobSummary(null), "");
  assert.equal(buildJobSummary("<p> </p><br/>"), "");
});

test("HTML is stripped and whitespace collapsed", () => {
  assert.equal(
    buildJobSummary("<p>Build   the <strong>payments</strong>\n platform &amp; APIs.</p>"),
    "Build the payments platform & APIs.",
  );
});

test("entity-encoded HTML (Greenhouse content) is decoded and stripped", () => {
  assert.equal(
    buildJobSummary("&lt;h2&gt;The Role&lt;/h2&gt;&lt;p&gt;Lead our data platform team.&lt;/p&gt;"),
    "Lead our data platform team.",
  );
});

test("a leading About us section is skipped up to the next heading", () => {
  const html = [
    "<h2>About Us</h2>",
    "<p>Acme is the leading widget company, trusted by thousands.</p>",
    "<p>We were founded in 1999.</p>",
    "<h2>The Role</h2>",
    "<p>You will own the checkout experience end to end.</p>",
  ].join("");
  assert.equal(buildJobSummary(html), "You will own the checkout experience end to end.");
});

test("an About us section with no later heading is kept rather than emptied", () => {
  const html = "<h2>About the company</h2><p>Acme builds rockets.</p>";
  assert.equal(buildJobSummary(html), "Acme builds rockets.");
});

test("a label glued to the first sentence is removed", () => {
  assert.equal(
    buildJobSummary("About the role: Ship the mobile app for millions of riders."),
    "Ship the mobile app for millions of riders.",
  );
});

test("long text is cut at a word boundary with an ellipsis, within the limit", () => {
  const long = `Design ${"distributed systems that scale ".repeat(12)}`.trim();
  const summary = buildJobSummary(long);
  assert.ok(summary.length <= JOB_SUMMARY_MAX_LENGTH, `${summary.length}`);
  assert.ok(summary.endsWith("…"), summary);
  assert.ok(long.startsWith(summary.slice(0, -1)), "cut at a word boundary of the original");
  assert.equal(summary.slice(0, -1).endsWith(" "), false);
});

test("whole sentences are kept without an ellipsis when they fill most of the line", () => {
  const first = "Lead a team of eight engineers building the core ledger service that moves money for every customer.";
  const text = `${first} You will partner with product, risk and finance leaders every week on the roadmap and hiring.`;
  assert.ok(text.length > JOB_SUMMARY_MAX_LENGTH);
  assert.equal(buildJobSummary(text), first);
});

test("#8: a cut never leaves half of a surrogate pair", () => {
  // 158 ASCII characters put an emoji's high surrogate at index 158, the last
  // unit a 159-unit cut would keep.
  const text = `${"a".repeat(80)} ${"b".repeat(77)}😀 tail words here`;
  const summary = buildJobSummary(text);
  assert.ok(summary.length <= JOB_SUMMARY_MAX_LENGTH);
  assert.equal(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/.test(summary), false, "no lone high surrogate");
  assert.equal(/(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(summary), false, "no lone low surrogate");
  assert.ok(summary.endsWith("…"));
});

test("the summary is a single line", () => {
  const summary = buildJobSummary("Line one\nline two\r\nline three.");
  assert.equal(/[\r\n]/.test(summary), false);
});
