// Stage 2c (owner decision 2026-12-10): with a "Remote only" profile, leads
// that do not say whether they are remote are kept, tagged, and ranked after
// every confirmed-remote lead.
import assert from "node:assert/strict";
import test from "node:test";

import {
  REMOTE_NOT_STATED_TAG,
  compareNormalizedLeads,
  flagRemoteNotStated,
  isRemoteNotStated,
} from "../../src/run/lead-ranking.ts";

const lead = (title: string, location: string, fitScore: number, remoteBucket?: string) =>
  ({
    title,
    company: "Acme",
    location,
    fitScore,
    priority: "",
    tags: [],
    metadata: remoteBucket ? { remoteBucket } : {},
  }) as any;

test("2c: remote_only tags leads whose remote status is unknown, and only those", () => {
  const leads = [
    lead("Director of Growth", "Remote - US", 6),
    lead("Head of Growth", "New York, NY", 9),
    lead("VP Marketing", "", 8),
    lead("Director, Paid Social", "Austin, TX", 7, "remote"),
  ];
  const tagged = flagRemoteNotStated(leads, "remote_only");
  assert.deepEqual(tagged.map(isRemoteNotStated), [false, true, true, false]);
  assert.deepEqual(tagged[1].tags, [REMOTE_NOT_STATED_TAG]);
  assert.equal(flagRemoteNotStated(leads, "any"), leads, "other work modes are untouched");
  assert.equal(flagRemoteNotStated(tagged, "remote_only")[1].tags.length, 1, "tagging is idempotent");
  // r1 B5: the run tracks selected leads by identity (write fates, promotion
  // ledger), so tagging must not replace the lead object.
  assert.equal(tagged[1], leads[1], "tagging keeps the same lead object");
});

test("2c: flagged leads rank after every confirmed-remote lead, then by fit", () => {
  const ranked = flagRemoteNotStated(
    [
      lead("Head of Growth", "New York, NY", 9),
      lead("Director of Growth", "Remote", 5),
      lead("VP Marketing", "", 8),
      lead("Director, Paid Social", "Remote, US", 7),
    ],
    "remote_only",
  ).sort(compareNormalizedLeads);
  assert.deepEqual(
    ranked.map((l: any) => l.title),
    ["Director, Paid Social", "Director of Growth", "Head of Growth", "VP Marketing"],
  );
});

test("2c: a listing that denies remote in any common wording is rejected, not flagged (r3 B4)", async () => {
  const { runPreFilter } = await import("../../../../server/shared/listing-prefilter.mjs");
  const remoteOnly = { hardConstraints: { workMode: "remote_only" } } as any;
  for (const text of [
    "This position cannot be performed remotely.",
    "This is not a work-from-home position.",
    "This is not a remote position.",
    "No telecommuting.",
    // r1 B4: the negation after the remote wording.
    "Working remotely is not allowed.",
    "Remote work isn't an option for this role.",
    // r2 B4: any negated sentence about remote work.
    "Telecommuting is prohibited.",
    "This job does not provide the option to work remotely.",
  ]) {
    const result = runPreFilter({ title: "Director of Growth", descriptionText: text } as any, remoteOnly);
    assert.equal(result.pass, false, text);
  }
  const unstated = runPreFilter({ title: "Director of Growth", descriptionText: "Own paid media campaigns." } as any, remoteOnly);
  assert.deepEqual(unstated, { pass: true, flags: ["remote_not_stated"] });
});
