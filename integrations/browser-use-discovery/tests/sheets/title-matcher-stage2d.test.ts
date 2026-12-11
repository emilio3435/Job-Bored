// Stage 2d (docs/DISCOVERY-STREAMLINE-PLAN.md): the title gate stops cutting
// role words off titles, reads only true place suffixes as locations, and counts
// leadership-level adjacent growth titles. Most cases are real Oct 3 titles.
import assert from "node:assert/strict";
import test from "node:test";

import { isLocationLikeTitleSegment, scoreListingMatch } from "../../src/match/job-matcher.ts";

const run = {
  config: {
    targetRoles: ["Director of Performance Marketing", "Head of Growth", "Director of Growth Marketing"],
    includeKeywords: [],
    excludeKeywords: [],
    locations: [],
    remotePolicy: "",
    seniority: "",
    companies: [],
  },
} as any;

const decide = (title: string) =>
  scoreListingMatch({ title, company: "acme", location: "", url: "", sourceId: "greenhouse", tags: [] } as any, run)
    .decision;

test("2d: a trailing segment is dropped only when it reads as a place or work mode", () => {
  for (const place of ["Remote", "Remote, US", "New York, NY", "US", "EMEA", "Hybrid", "London"]) {
    assert.equal(isLocationLikeTitleSegment(place), true, place);
  }
  for (const role of ["Performance Marketing", "Paid Social", "Growth & Transformation", "B2B", "Accelerate"]) {
    assert.equal(isLocationLikeTitleSegment(role), false, role);
  }
});

test("2d: on-target titles the Oct 3 run rejected now pass the title gate", () => {
  for (const title of [
    "Senior Director - Performance Marketing (Remote)",
    "Director, Paid Social",
    "Senior Director, Paid Social B2B",
    "Associate Director, Paid Search B2B",
    "Director of Paid Social | Bankrate",
    "Head of Growth",
    "Director, User Acquisition",
  ]) {
    assert.notEqual(decide(title), "reject", title);
  }
});

test("2d: a title-only adjacent phrase in the description does not make an unrelated job a growth role (r1 B7)", () => {
  const withDescription = (title: string, descriptionText: string) =>
    scoreListingMatch(
      { title, company: "acme", location: "Remote", url: "", sourceId: "greenhouse", tags: [], descriptionText } as any,
      { ...run, config: { ...run.config, targetRoles: ["Director of Performance Marketing"] } },
    ).decision;
  assert.equal(withDescription("Senior Legal Counsel", "You will advise the digital marketing team."), "reject");
  assert.equal(withDescription("Night Warehouse Associate", "Support customer acquisition goals."), "reject");
  assert.equal(withDescription("Account Executive", "Partner with our paid social team."), "reject");
});

test("2d: role words after a dash are kept even with 'global' or a comma (r1 B8)", () => {
  for (const title of [
    "Senior Director - Global Performance Marketing",
    "Senior Director - Performance Marketing, Paid Media",
  ]) {
    assert.notEqual(decide(title), "reject", title);
  }
});

test("2d: finance and intern titles do not join through a growth adjacent (r2 B18)", () => {
  const performanceOnly = { ...run, config: { ...run.config, targetRoles: ["Director of Performance Marketing"] } };
  for (const title of [
    "Director of Growth Equity",
    "Paid Social Intern",
    // Sol r3 B18: below-director titles.
    "Paid Search Specialist",
    "Paid Social Associate",
    "Digital Marketing Coordinator",
    "Director of Growth Finance",
    // r1 B18
    "Paid Search Lead",
    "Director of Growth Accounting",
    "Director of Growth - Real Estate",
    // r2 B18
    "Assistant to the Director of Paid Search",
    "Director of Growth - M&A",
  ]) {
    const decision = scoreListingMatch(
      { title, company: "acme", location: "", url: "", sourceId: "greenhouse", tags: [] } as any,
      performanceOnly,
    ).decision;
    assert.equal(decision, "reject", title);
  }
});

test("2d: a comma suffix is a location only when every part is a place (r2 B8)", () => {
  for (const place of ["Austin, TX", "New York, United States", "Remote/Worldwide", "100% Remote, US"]) {
    assert.equal(isLocationLikeTitleSegment(place), true, place);
  }
  for (const role of ["Privacy, Compliance", "Brand, Creative", "Portland, Oregon Team"]) {
    assert.equal(isLocationLikeTitleSegment(role), false, role);
  }
  const counsel = scoreListingMatch(
    { title: "Senior Counsel - Privacy, Compliance", company: "acme", location: "", url: "", sourceId: "greenhouse", tags: [] } as any,
    { ...run, config: { ...run.config, targetRoles: ["Privacy Compliance Counsel"] } },
  );
  assert.notEqual(counsel.decision, "reject");
});

test("2d: specialty acronyms stay in the title; a City, ST suffix is a place (verify B8)", () => {
  const withTarget = (title: string, target: string) =>
    scoreListingMatch(
      { title, company: "acme", location: "", url: "", sourceId: "greenhouse", tags: [] } as any,
      { ...run, config: { ...run.config, targetRoles: [target] } },
    ).decision;
  assert.notEqual(withTarget("Director — SEO", "SEO Strategist"), "reject");
  assert.equal(withTarget("Clinical Analyst - San Diego, CA", "San Diego Market Manager"), "reject");
  // r1 B8: a bare city, or a lowercase state code, is not role evidence.
  assert.equal(withTarget("Clinical Analyst - San Diego", "San Diego Market Manager"), "reject");
  assert.equal(withTarget("Clinical Analyst - Kansas City, mo", "Kansas City Market Manager"), "reject");
  // r2 B8: an all-caps city and a full state name are places too.
  assert.equal(withTarget("Clinical Analyst - SAN DIEGO", "San Diego Market Manager"), "reject");
  assert.equal(withTarget("Clinical Analyst - San Diego, California", "San Diego Market Manager"), "reject");
  assert.notEqual(withTarget("Director - SEO, SEM", "SEO Strategist"), "reject");
  assert.equal(isLocationLikeTitleSegment("SEO, SEM"), false);
  assert.equal(isLocationLikeTitleSegment("San Diego, CA"), true);
});

test("2d: off-target titles still fail", () => {
  for (const title of ["Senior Software Engineer", "Data Acquisition Lead, Frontier Environments", "Account Executive"]) {
    assert.equal(decide(title), "reject", title);
  }
});
