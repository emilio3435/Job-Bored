// Stage 2e (owner decision 2026-12-10): new Pipeline rows carry one plain
// "why picked" line in Notes (O). Re-discovery never touches Notes.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  buildLeadRow,
  buildWhyPickedLine,
  reconcileRemoteNotStatedTag,
} from "../../src/sheets/pipeline-writer.ts";
import { PIPELINE_COL } from "../../src/sheets/sheets-client.ts";

test("2e: only leads a discovery run selected get the line; a manually added job gets none (r1 B11)", () => {
  const row = (metadata: Record<string, unknown>) =>
    buildLeadRow(lead({ url: "https://example.org/jobs/1", company: "Acme", location: "Remote", metadata }), new Date("2026-12-10T12:00:00Z"));
  assert.equal(row({ sourceQuery: "Manual fill:https://example.org/jobs/1" })[PIPELINE_COL.notes], "");
  assert.match(row({ sourceQuery: "Head of Growth", pickedByDiscovery: true })[PIPELINE_COL.notes], /^Why picked: /);
});

test("2c: the Remote not stated tag follows the row's Work Mode on re-discovery (r1 B6)", () => {
  assert.equal(reconcileRemoteNotStatedTag("Growth", "Remote not stated", ""), "Growth, Remote not stated", "gains the flag");
  assert.equal(reconcileRemoteNotStatedTag("Growth, Remote not stated", "", "remote"), "Growth", "loses it once remote is stated");
  assert.equal(reconcileRemoteNotStatedTag("Remote not stated", "Remote not stated", ""), "Remote not stated", "no duplicate");
  assert.equal(reconcileRemoteNotStatedTag("Mine", "", ""), "Mine", "other tags untouched");
});

const lead = (overrides: Record<string, unknown> = {}) =>
  ({
    sourceId: "serpapi_google_jobs",
    sourceLabel: "SerpApi Google Jobs",
    title: "Director of Growth Marketing",
    matchScore: 8,
    fitScore: 7,
    metadata: { sourceQuery: "Director of Growth Marketing remote" },
    ...overrides,
  }) as any;

test("2e: the line names the match, fit, remote status and where it was found", () => {
  assert.equal(
    buildWhyPickedLine(lead(), "remote"),
    'Why picked: matches your target roles (Search Match 8/10); profile fit 7/10; remote; found via Google Jobs searching "Director of Growth Marketing remote".',
  );
});

test("2e: unknown remote reads 'remote not stated'; missing scores and queries are left out", () => {
  assert.equal(
    buildWhyPickedLine(lead({ matchScore: null, fitScore: null, sourceId: "greenhouse", metadata: {} }), "unknown"),
    "Why picked: matches your target roles; remote not stated; found via the company's Greenhouse board.",
  );
});

test("2e: never starts with the cleanup stamp, and Notes stays preserve on re-discovery", () => {
  assert.doesNotMatch(buildWhyPickedLine(lead(), "remote"), /^\[JobBored \d{4}-\d{2}-\d{2}\]/);
  const schema = JSON.parse(
    readFileSync(new URL("../../../../schemas/pipeline-row.v1.json", import.meta.url), "utf8"),
  );
  const notes = (schema.columns || []).find((c: any) => c.headerLabel === "Notes");
  assert.ok(notes, "Notes column in the Pipeline schema");
  assert.equal(notes.letter, "O");
  assert.equal(notes.discoveryMerge, "preserve");
});
