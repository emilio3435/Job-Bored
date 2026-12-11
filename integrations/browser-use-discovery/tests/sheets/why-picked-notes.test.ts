// Stage 2e (owner decision 2026-12-10): new Pipeline rows a discovery run
// selected carry one plain "why picked" line in Notes (O). Re-discovery
// keeps the user's Notes.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { buildLeadRow, buildWhyPickedLine } from "../../src/sheets/pipeline-writer.ts";
import { PIPELINE_COL } from "../../src/sheets/sheets-client.ts";

const lead = (overrides: Record<string, unknown> = {}) =>
  ({
    sourceId: "serpapi_google_jobs",
    sourceLabel: "SerpApi Google Jobs",
    title: "Director of Growth Marketing",
    matchScore: 8,
    fitScore: 7,
    metadata: { sourceQuery: "SerpApi Google Jobs:https://boards.greenhouse.io/acme/jobs/5001", searchQuery: "Director of Growth Marketing remote" },
    ...overrides,
  }) as any;

const row = (overrides: Record<string, unknown>) =>
  buildLeadRow(
    lead({ url: "https://example.org/jobs/1", company: "Acme", location: "Remote", ...overrides }),
    new Date("2026-12-10T12:00:00Z"),
  );

test("2e: the line names the match, fit, remote status and where it was found", () => {
  assert.equal(
    buildWhyPickedLine(lead(), "remote", { matchesTargetRoles: true }),
    'Why picked: matches your target roles (Search Match 8/10); profile fit 7/10; remote; found via Google Jobs searching "Director of Growth Marketing remote".',
  );
});

test("2e: unknown remote reads 'remote not stated'; missing scores are left out", () => {
  assert.equal(
    buildWhyPickedLine(lead({ matchScore: null, fitScore: null, sourceId: "greenhouse", metadata: {} }), "unknown", { matchesTargetRoles: true }),
    "Why picked: matches your target roles; remote not stated; found via the company's Greenhouse board.",
  );
});

test("2e: no role-match claim without target roles, and a board URL is not a search (r2 B19)", () => {
  assert.equal(
    buildWhyPickedLine(
      lead({ title: "Warehouse Associate", matchScore: 10, fitScore: null, sourceId: "greenhouse", metadata: { sourceQuery: "https://boards.greenhouse.io/acme" } }),
      "onsite",
      { matchesTargetRoles: false },
    ),
    "Why picked: Search Match 10/10; on-site; found via the company's Greenhouse board.",
  );
});

test("2e: only the line a discovery run set is written; a manually added job gets none (r1 B11)", () => {
  assert.equal(row({ metadata: { sourceQuery: "Manual fill:https://example.org/jobs/1" } })[PIPELINE_COL.notes], "");
  assert.equal(
    row({ metadata: { sourceQuery: "Head of Growth", whyPicked: "Why picked: remote." } })[PIPELINE_COL.notes],
    "Why picked: remote.",
  );
});

test("2c: the in-run Remote not stated marker is not written to Tags; other tags are (r2 B15, B6)", () => {
  assert.equal(row({ tags: ["Growth", "Remote not stated"] })[PIPELINE_COL.tags], "Growth");
});

test("2c: Work Mode comes from the posting, not generated fit-assessment prose (r2 B17)", () => {
  const cells = row({
    location: "",
    fitAssessment: "Verify whether this role is remote before applying.",
    metadata: { remoteBucket: "unknown" },
  });
  assert.equal(cells[PIPELINE_COL.workMode], "");
});

test("2e: never starts with the cleanup stamp, and Notes stays preserve on re-discovery", () => {
  assert.doesNotMatch(buildWhyPickedLine(lead(), "remote", { matchesTargetRoles: true }), /^\[JobBored \d{4}-\d{2}-\d{2}\]/);
  const schema = JSON.parse(
    readFileSync(new URL("../../../../schemas/pipeline-row.v1.json", import.meta.url), "utf8"),
  );
  const notes = (schema.columns || []).find((c: any) => c.headerLabel === "Notes");
  assert.ok(notes, "Notes column in the Pipeline schema");
  assert.equal(notes.letter, "O");
  assert.equal(notes.discoveryMerge, "preserve");
});
