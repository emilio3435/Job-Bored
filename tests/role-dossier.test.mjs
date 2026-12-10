import assert from "node:assert/strict";
import { test } from "node:test";

import { buildRoleDossier } from "../server/role-dossier.mjs";

const role = { title: "Partner Marketing Manager", company: "Northstar Fixture", url: "https://careers.example.com/openings/123" };
const now = new Date("2026-12-09T12:00:00Z");
const description = [
  "<p>Full-time contract position. Remote eligibility is limited to the United States.</p>",
  "<p>Work schedule: overlap four hours with the US Eastern time zone.</p>",
  "<p>Salary range: $110,000 to $130,000 per year.</p>",
  "<h2>Requirements</h2><ul><li>Manage partner marketing campaigns.</li>",
  "<li>Measure pipeline attribution and campaign incrementality.</li></ul>",
  "<h2>Preferred qualifications</h2><ul><li>Run webinars.</li></ul>",
  "<h2>Benefits</h2><p>Paid time off is included.</p>",
].join("");
const evidence = {
  revision: "approved-fixture-4", filename: "Approved fixture résumé",
  claims: [
    { id: "claim-01", text: "I oversaw partner marketing campaigns for two accounts.", scope: "team oversight", status: "verified" },
    { id: "claim-02", text: "I measured pipeline attribution and campaign incrementality.", status: "unverified" },
  ],
};

function jobPage(overrides = {}) {
  const posting = {
    "@type": "JobPosting", title: role.title, hiringOrganization: { name: role.company },
    employmentType: "FULL_TIME", description, datePosted: "2026-12-01", validThrough: "2027-01-15",
    ...overrides,
  };
  return new Response(`<title>${posting.title}</title><script type="application/ld+json">${JSON.stringify(posting)}</script><main id="job-description">${posting.description}</main>`);
}

test("the direct source retains large exact text and traces fit to approved excerpts", async () => {
  const end = "A full description still has this exact line after the normal scraper excerpt limit.";
  const urls = [];
  const fetchImpl = async (url) => {
    urls.push(url);
    return jobPage({ description: description + `<p>${"Detailed employer wording. ".repeat(1000)}</p><p>${end}</p>`, qualifications: "Separate metadata field." });
  };
  const dossier = await buildRoleDossier({ role, now, evidence, fetchImpl });
  assert.deepEqual(urls, [role.url]);
  assert.equal(dossier.status, "ready");
  assert.equal(dossier.source.status, "verified");
  assert.equal(dossier.source.checkedAt, now.toISOString());
  assert.equal(dossier.source.url, role.url);
  assert.equal(dossier.source.method, "json-ld");
  assert.ok(dossier.source.text.length > 25_000);
  assert.ok(dossier.source.text.endsWith(end));
  assert.doesNotMatch(dossier.source.text, /Separate metadata field/);
  assert.deepEqual(dossier.requirements.map(({ text, kind }) => [text, kind]), [
    ["Manage partner marketing campaigns.", "must-have"],
    ["Measure pipeline attribution and campaign incrementality.", "must-have"],
    ["Run webinars.", "preferred"],
  ]);
  assert.equal(dossier.evidence.revision, evidence.revision);
  assert.deepEqual(dossier.matches.map(({ claimId, scope }) => [claimId, scope]), [["claim-01", "team oversight"]]);
  assert.match(dossier.gaps[0].text, /Unconfirmed in approved evidence: Measure pipeline attribution/);
  assert.match(dossier.facts.remote, /limited to the United States/);
  assert.match(dossier.facts.schedule, /Eastern time zone/);
  assert.match(dossier.facts.pay, /\$110,000 to \$130,000/);

  const next = await buildRoleDossier({ role, now: new Date("2026-12-10T12:00:00Z"), previous: dossier, evidence, fetchImpl });
  assert.equal(next.version, dossier.version);
  assert.equal(next.createdAt, dossier.createdAt);
  assert.notEqual(next.source.checkedAt, dossier.source.checkedAt);
  const revised = await buildRoleDossier({ role, now, previous: dossier, evidence: { ...evidence, revision: "approved-fixture-5" }, fetchImpl });
  assert.notEqual(revised.version, dossier.version);
});

test("a blocked recheck preserves the prior posting and never calls fallback providers", async () => {
  const previous = await buildRoleDossier({ role, now, evidence, fetchImpl: async () => jobPage() });
  const calls = [];
  const serverTime = new Date("2026-12-10T12:00:00Z");
  const blocked = await buildRoleDossier({ role, previous, evidence, now: serverTime, fetchImpl: async (url) => {
    calls.push(url);
    return new Response("Forbidden", { status: 403 });
  } });
  assert.deepEqual(calls, [role.url]);
  assert.equal(blocked.status, "blocked");
  assert.equal(blocked.source.status, "unavailable");
  assert.equal(blocked.source.checkedAt, serverTime.toISOString());
  assert.equal(blocked.source.verifiedAt, now.toISOString());
  assert.equal(blocked.source.text, previous.source.text);
  assert.equal(blocked.requirements.length, previous.requirements.length);
  assert.match(blocked.reason, /paste the description/);
  assert.equal(blocked.retryable, false);
});

test("an exact ATS job records the employer's posting URL and the public API endpoint", async () => {
  const lead = { ...role, url: "https://boards.greenhouse.io/northstarfixture/jobs/123" };
  const calls = [];
  const dossier = await buildRoleDossier({ role: lead, now, fetchImpl: async (url) => {
    calls.push(url);
    return Response.json({ title: role.title, content: description });
  } });
  assert.equal(dossier.source.kind, "ats");
  assert.equal(dossier.source.url, lead.url);
  assert.equal(dossier.source.fetchedUrl, calls[0]);
  assert.match(calls[0], /^https:\/\/boards-api\.greenhouse\.io\//);
  assert.equal(calls.length, 1);
});

test("pasted text is retained verbatim without verifying a URL or inventing work terms", async () => {
  const pasted = "Requirements\n- Manage partner marketing campaigns.\n- Measure pipeline attribution and campaign incrementality.\n\nThanks for your interest.  \n";
  const dossier = await buildRoleDossier({ role, now, input: { description: pasted }, fetchImpl: async () => assert.fail("reached a network source") });
  assert.equal(dossier.status, "ready");
  assert.equal(dossier.source.kind, "pasted");
  assert.equal(dossier.source.status, "unchecked");
  assert.equal(dossier.source.checkedAt, "");
  assert.equal(dossier.source.text, pasted);
  assert.equal(dossier.facts.pay, "");
  assert.match(dossier.gaps[0].text, /No approved evidence revision/);
});

test("closed, sibling, third-party and moved postings retain distinct source states", async () => {
  const closed = await buildRoleDossier({ role, now, fetchImpl: async () => jobPage({ validThrough: "2026-12-01" }) });
  assert.equal(closed.status, "blocked");
  assert.equal(closed.source.status, "closed");
  assert.ok(closed.source.text);
  const sibling = await buildRoleDossier({ role, now, fetchImpl: async () => jobPage({ title: "Finance Account Manager" }) });
  assert.equal(sibling.source.status, "unavailable");
  assert.equal(sibling.source.text, "");
  const thirdParty = await buildRoleDossier({ role: { ...role, url: "https://www.linkedin.com/jobs/view/387" }, now, fetchImpl: async () => assert.fail("used a job board") });
  assert.equal(thirdParty.source.status, "unchecked");
  assert.equal(thirdParty.status, "blocked");

  const canonical = "https://jobs.example.com/roles/123";
  const moved = await buildRoleDossier({ role, now, fetchImpl: async (url) =>
    url === role.url ? new Response(null, { status: 302, headers: { Location: canonical } }) : jobPage() });
  assert.equal(moved.source.url, canonical);
  assert.equal(moved.source.checkedUrl, role.url);
});
