// Stage 2f (docs/DISCOVERY-STREAMLINE-PLAN.md): a run that saved leads is
// never labelled as a seed-quality failure. The Oct 3 run saved 15 rows and
// was reported as weak_ats_seed_quality because one Google Jobs query failed.
import assert from "node:assert/strict";
import test from "node:test";

import { classifyFailureReason } from "../../src/run/run-discovery.ts";

const counters = (overrides: Record<string, number> = {}) =>
  ({
    atsScoutCount: 20,
    browserScoutCount: 0,
    scoredSurfaces: 0,
    selectedExploitTargets: 0,
    exploitSuppressions: 0,
    hintMetrics: 0,
    thirdPartyBlocks: 0,
    junkHostSuppressions: 0,
    duplicateSuppressions: 0,
    crossLaneDuplicates: 0,
    atsBoardDuplicatesSkipped: 0,
    atsTargetsMerged: 35,
    atsCompaniesCooledDown: 0,
    ...overrides,
  }) as any;

const write = (appended: number, updated = 0, writeError?: any) =>
  ({ sheetId: "s", appended, updated, skippedDuplicates: 0, skippedBlacklist: 0, warnings: [], ...(writeError ? { writeError } : {}) }) as any;

test("2f: a partial run that saved leads says what it saved and what degraded", () => {
  const result = classifyFailureReason(
    "partial",
    write(15),
    counters(),
    ["SerpApi Google Jobs query 3 failed: HTTP 500"],
    ["greenhouse", "serpapi_google_jobs"] as any,
  );
  assert.equal(result.reasonCode, "saved_with_warnings");
  assert.equal(result.failureClass, "source_degraded");
  assert.match(result.reasonMessage!, /^Saved 15 leads \(15 new, 0 updated\)\./);
  assert.match(result.reasonMessage!, /Google Jobs query 3 failed/);
  assert.notEqual(result.failureClass, "none", "VAL-LOOP-OBS-004: degraded states never report none");
});

test("2f: updates count as saved too", () => {
  const result = classifyFailureReason("partial", write(0, 3), counters(), [], ["greenhouse"] as any);
  assert.equal(result.reasonCode, "saved_with_warnings");
  assert.match(result.reasonMessage!, /^Saved 3 leads \(0 new, 3 updated\)\.$/);
});

test("2f: a Sheet duplicate-review warning alone is not blamed on a source (r1 B12)", () => {
  const dup = "Possible duplicate: Head of Growth at Acme resembles Pipeline row 3";
  const sheetOnly = { ...write(1), warnings: [dup] };
  assert.equal(
    classifyFailureReason("partial", sheetOnly, counters(), [dup], ["greenhouse"] as any).failureClass,
    "sheet_review",
  );
  assert.equal(
    classifyFailureReason("partial", sheetOnly, counters(), [dup, "Greenhouse board acme failed: HTTP 500"], ["greenhouse"] as any)
      .failureClass,
    "source_degraded",
  );
});

test("2f: an intentional opt-out is not a source failure either (r2 B12)", () => {
  const dup = "Possible duplicate: Head of Growth at Acme resembles Pipeline row 3";
  const optOut =
    "Source grounded_web was turned off for this run (groundedWebEnabled: false) and did not execute.";
  assert.equal(
    classifyFailureReason("partial", { ...write(1), warnings: [dup] }, counters(), [optOut, dup], ["greenhouse"] as any)
      .failureClass,
    "sheet_review",
  );
});

test("2f: an advisory left out of the lifecycle does not blame a source (verify B12)", () => {
  const dup = "Possible duplicate: Head of Growth at Acme resembles Pipeline row 3";
  const advisory = "Grounded web search returned no results for query 2.";
  assert.equal(
    classifyFailureReason("partial", { ...write(1), warnings: [dup] }, counters(), [advisory, dup], ["greenhouse"] as any, [dup])
      .failureClass,
    "sheet_review",
  );
});

test("2f: nothing saved keeps the existing diagnoses", () => {
  assert.equal(
    classifyFailureReason("partial", write(0), counters(), [], ["greenhouse"] as any).failureClass,
    "weak_ats_seed_quality",
  );
  assert.equal(
    classifyFailureReason("partial", write(0, 0, { phase: "append", message: "403" }), counters(), [], ["greenhouse"] as any)
      .failureClass,
    "write_failure",
    "a write error still wins",
  );
  assert.equal(classifyFailureReason("completed", write(15), counters(), [], ["greenhouse"] as any).failureClass, "none");
});
