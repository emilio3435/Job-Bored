// Stage 2d (docs/DISCOVERY-STREAMLINE-PLAN.md): the title gate stops cutting
// role words off titles and counts adjacent growth titles. Cases are real
// titles the Oct 3 run rejected for a performance-marketing director.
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

// The adjacent growth-title list (Paid Social, User Acquisition...) is
// deferred to feat/discovery-search-quality-followup (Sol r3 B18); this
// release ships the title cleaner only.
test("2d: an on-target title the Oct 3 run cut down now passes the title gate", () => {
  assert.notEqual(decide("Senior Director - Performance Marketing (Remote)"), "reject");
});

test("2d: role words after a dash are kept even with 'global' or a comma (r1 B8)", () => {
  for (const title of [
    "Senior Director - Global Performance Marketing",
    "Senior Director - Performance Marketing, Paid Media",
  ]) {
    assert.notEqual(decide(title), "reject", title);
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

test("2d: off-target titles still fail", () => {
  for (const title of ["Senior Software Engineer", "Data Acquisition Lead, Frontier Environments", "Account Executive"]) {
    assert.equal(decide(title), "reject", title);
  }
});
