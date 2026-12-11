// Summary (AD): written by discovery for new rows and filled only while empty
// on re-discovery. The AD1 header upgrade on an A–AC Sheet is covered with the
// grid harness in holes-keep-pipeline-columns.test.ts.
import assert from "node:assert/strict";
import test from "node:test";

import {
  DISCOVERY_WEBHOOK_EVENT,
  DISCOVERY_WEBHOOK_SCHEMA_VERSION,
  PIPELINE_HEADER_ROW,
} from "../../src/contracts.ts";
import { normalizeLead } from "../../src/normalize/lead-normalizer.ts";
import { createPipelineWriter } from "../../src/sheets/pipeline-writer.ts";
import { PIPELINE_COL } from "../../src/sheets/sheets-client.ts";
import { createFakeSheets, lead, runtimeConfig } from "./fake-sheets.ts";

const AD = PIPELINE_COL.summary;
const FAST = { retries: 0, now: () => new Date("2026-12-11T15:00:00.000Z") };
const URL_1 = "https://boards.greenhouse.io/acme/jobs/1";

function existingRow(summary: string): string[] {
  const row = new Array(PIPELINE_HEADER_ROW.length).fill("");
  row[0] = "2026-12-01";
  row[1] = "Engineer";
  row[2] = "Acme";
  row[3] = "Remote";
  row[4] = URL_1;
  row[5] = "Greenhouse";
  row[12] = "New";
  row[AD] = summary;
  return row;
}

test("Summary sits at AD (index 29)", () => {
  assert.equal(AD, 29);
  assert.equal(PIPELINE_HEADER_ROW[AD], "Summary");
});

test("a new row carries the lead's summary in AD", async () => {
  const sheet = createFakeSheets({ Pipeline: [[...PIPELINE_HEADER_ROW]] });
  const writer = createPipelineWriter(runtimeConfig, { fetchImpl: sheet.fetchImpl, ...FAST });
  const result = await writer.write("s", [lead({ summary: "Own the checkout experience." })]);
  assert.equal(result.appended, 1);
  assert.equal(sheet.tabs.get("Pipeline")![1][AD], "Own the checkout experience.");
});

test("re-discovery fills an empty AD and never overwrites a filled one", async () => {
  const empty = createFakeSheets({ Pipeline: [[...PIPELINE_HEADER_ROW], existingRow("")] });
  await createPipelineWriter(runtimeConfig, { fetchImpl: empty.fetchImpl, ...FAST })
    .write("s", [lead({ summary: "Fresh summary." })]);
  assert.equal(empty.tabs.get("Pipeline")![1][AD], "Fresh summary.");

  const filled = createFakeSheets({ Pipeline: [[...PIPELINE_HEADER_ROW], existingRow("My own words")] });
  await createPipelineWriter(runtimeConfig, { fetchImpl: filled.fetchImpl, ...FAST })
    .write("s", [lead({ summary: "Fresh summary." })]);
  assert.equal(filled.tabs.get("Pipeline")![1][AD], "My own words");
});

test("a custom AD1 label is left alone and nothing is written under it", async () => {
  const header = [...PIPELINE_HEADER_ROW.slice(0, AD), "My column"];
  const sheet = createFakeSheets({ Pipeline: [header] });
  await createPipelineWriter(runtimeConfig, { fetchImpl: sheet.fetchImpl, ...FAST })
    .write("s", [lead({ summary: "Should not land." })]);
  const rows = sheet.tabs.get("Pipeline")!;
  assert.equal(rows[0][AD], "My column");
  assert.equal(rows[1][1], "Engineer");
  assert.equal(rows[1][AD] || "", "");
});

test("normalizeLead derives the summary, salary and work mode from a SerpApi listing", async () => {
  const run = {
    runId: "run_scan",
    trigger: "manual",
    request: {
      event: DISCOVERY_WEBHOOK_EVENT,
      schemaVersion: DISCOVERY_WEBHOOK_SCHEMA_VERSION,
      sheetId: "s",
      variationKey: "v",
      requestedAt: "2026-12-11T12:00:00.000Z",
    },
    config: {
      sheetId: "s",
      mode: "hosted",
      timezone: "UTC",
      companies: [],
      includeKeywords: [],
      excludeKeywords: [],
      targetRoles: [],
      locations: [],
      remotePolicy: "",
      seniority: "",
      maxLeadsPerRun: 25,
      enabledSources: [],
      schedule: { enabled: false, cron: "" },
      variationKey: "v",
      requestedAt: "2026-12-11T12:00:00.000Z",
    },
  };
  const normalized = await normalizeLead(
    {
      sourceId: "serpapi_google_jobs",
      sourceLabel: "Google Jobs (SerpApi)",
      title: "Product Manager",
      company: "Acme",
      location: "Chicago, IL",
      url: "https://boards.greenhouse.io/acme/jobs/9",
      descriptionText: "About us\nAcme makes widgets.\nThe role\nOwn pricing for the widget marketplace.",
      compensationText: "120K–150K a year",
      remoteBucket: "remote",
      tags: ["Full-time"],
    },
    run as never,
  );
  assert.ok(normalized, "the listing normalizes to a lead");
  assert.equal(normalized.summary, "Own pricing for the widget marketplace.");
  assert.equal(normalized.compensationText, "120K–150K a year");
  assert.equal(normalized.metadata.remoteBucket, "remote");
  assert.ok(normalized.tags.includes("Full-time"));
});
