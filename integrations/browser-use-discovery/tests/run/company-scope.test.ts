// Stage 2b (docs/DISCOVERY-STREAMLINE-PLAN.md): a named/proven company scope
// keeps only remembered companies that wrote a lead in the last 180 days.
import assert from "node:assert/strict";
import test from "node:test";

import { isProvenCompany, provenCompanyKeys } from "../../src/run/ats-yield-steering.ts";

const now = Date.parse("2026-12-10T12:00:00.000Z");
const daysAgo = (n: number) => new Date(now - n * 24 * 60 * 60 * 1000).toISOString();

const coverage = [
  { companyKey: "acme", startedAt: daysAgo(10), listingsSeen: 40, listingsWritten: 2, listingsAccepted: 3, runId: "r1" },
  { companyKey: "audacy", startedAt: daysAgo(20), listingsSeen: 32, listingsWritten: 0, listingsAccepted: 0, runId: "r1" },
  { companyKey: "oldco", startedAt: daysAgo(400), listingsSeen: 10, listingsWritten: 5, listingsAccepted: 5, runId: "r0" },
] as any;

test("2b: proven means a written lead inside the window, not a detection", () => {
  const proven = provenCompanyKeys(coverage, now);
  assert.deepEqual([...proven].sort(), ["acme"]);
  assert.equal(isProvenCompany({ name: "Acme", companyKey: "acme" } as any, proven), true);
  assert.equal(isProvenCompany({ name: "Audacy", companyKey: "audacy" } as any, proven), false, "seen but never wrote");
  assert.equal(isProvenCompany({ name: "OldCo", companyKey: "oldco" } as any, proven), false, "outside 180 days");
});
