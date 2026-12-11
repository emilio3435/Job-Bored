// Stage 2e (owner decision 2026-12-10): new Pipeline rows carry one plain
// "why picked" line in Notes (O). Re-discovery never touches Notes.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { buildWhyPickedLine } from "../../src/sheets/pipeline-writer.ts";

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
