// Stage 2e (owner decision 2026-12-10): new Pipeline rows a discovery run
// selected carry one plain "why picked" line in Notes (O). Re-discovery
// keeps the user's Notes.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { buildLeadRow, buildWhyPickedLine, mergeExistingRow, titleMatchesTargetRoles } from "../../src/sheets/pipeline-writer.ts";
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

test("2c: a new row shows Remote not stated in Tags; an existing row's Tags never take it (r1 B21; r2 B15, B6)", () => {
  const leadRow = row({ tags: ["Growth", "Remote not stated"] });
  assert.equal(leadRow[PIPELINE_COL.tags], "Growth, Remote not stated");
  const existing = new Array(leadRow.length).fill("");
  existing[PIPELINE_COL.link] = leadRow[PIPELINE_COL.link];
  assert.equal(mergeExistingRow(existing, leadRow)[PIPELINE_COL.tags], "Growth");
  const onlyMarker = row({ tags: ["Remote not stated"] });
  assert.equal(mergeExistingRow(existing, onlyMarker)[PIPELINE_COL.tags], "");
});

test("2c: a later confirmed-remote sighting clears the stale marker, keeping other tags (r2 B24)", () => {
  const first = row({ tags: ["Growth", "Remote not stated"], location: "" });
  const confirmed = row({ tags: ["Growth"], location: "Remote" });
  const merged = mergeExistingRow(first, confirmed);
  assert.equal(merged[PIPELINE_COL.tags], "Growth");
  assert.equal(merged[PIPELINE_COL.workMode], "remote");
  // Still unstated: the marker stays.
  assert.equal(mergeExistingRow(first, first)[PIPELINE_COL.tags], "Growth, Remote not stated");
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

test("2e: a role match is claimed only when the title carries the target's words (r1 B19)", () => {
  assert.equal(titleMatchesTargetRoles("Catering Services Manager", ["Backend Engineer"]), false);
  assert.equal(titleMatchesTargetRoles("Senior Backend Engineer", ["Backend Engineer"]), true);
  assert.equal(titleMatchesTargetRoles("Director, Performance Marketing", ["Director of Performance Marketing"]), true);
  assert.equal(titleMatchesTargetRoles("Director of Growth", ["Director of Performance Marketing"]), false);
  // r2 B19: seniority counts.
  assert.equal(titleMatchesTargetRoles("Junior Backend Engineer", ["Senior Backend Engineer"]), false);
  assert.equal(titleMatchesTargetRoles("Junior Backend Engineer", ["Backend Engineer"]), false);
  assert.equal(titleMatchesTargetRoles("Associate Director, Paid Search", ["Director Paid Search"]), true);
});
