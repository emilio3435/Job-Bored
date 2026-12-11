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

/**
 * Fake Sheets that answers like Google: a stored "=..." is a formula that
 * displays "" under FORMATTED_VALUE and its text under FORMULA; "2026" comes
 * back as a JSON number and "TRUE"/"FALSE" as booleans. The grid is 30 wide.
 */
function renderingSheet(rows: string[][]) {
  const sheet = createFakeSheets({ Pipeline: rows });
  const typed = (cell: unknown, formula: boolean) => {
    const text = String(cell ?? "");
    if (text.startsWith("=")) return formula ? text : "";
    if (/^\d+$/.test(text)) return Number(text);
    if (text === "TRUE" || text === "FALSE") return text === "TRUE";
    return text;
  };
  const fetchImpl = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = new URL(String(input));
    const method = String(init.method || "GET").toUpperCase();
    if (method === "GET" && /^\/v4\/spreadsheets\/[^/]+$/.test(url.pathname)) {
      return new Response(JSON.stringify({
        sheets: [{ properties: { title: "Pipeline", sheetId: 7, gridProperties: { columnCount: 30 } } }],
      }), { status: 200 });
    }
    const response = await sheet.fetchImpl(input, init);
    if (method !== "GET" || !url.pathname.includes("/values") || !response.ok) return response;
    const formula = url.searchParams.get("valueRenderOption") === "FORMULA";
    const data = await response.json() as { values?: unknown[][]; valueRanges?: Array<{ values?: unknown[][] }> };
    const render = (values?: unknown[][]) => values?.map((r) => r.map((c) => typed(c, formula)));
    if (data.values) data.values = render(data.values);
    for (const vr of data.valueRanges || []) vr.values = render(vr.values);
    return new Response(JSON.stringify(data), { status: response.status });
  }) as typeof fetch;
  return { sheet, fetchImpl };
}

for (const [kind, held] of [
  ["a formula showing an empty string", '=IF(TRUE,"","")'],
  ["a number", "2026"],
  ["a boolean", "TRUE"],
] as const) {
  test(`B1: AD1 holding ${kind} is never replaced by the Summary header`, async () => {
    const { sheet, fetchImpl } = renderingSheet([[...PIPELINE_HEADER_ROW.slice(0, AD), held]]);
    const result = await createPipelineWriter(runtimeConfig, { fetchImpl, ...FAST })
      .write("s", [lead({ summary: "Should not land." })]);
    assert.equal(result.appended, 1);
    const rows = sheet.tabs.get("Pipeline")!;
    assert.equal(rows[0][AD], held);
    assert.equal(rows[1][AD] || "", "", "nothing is written under a cell that is not ours");
  });

  test(`B1: a matched row whose AD holds ${kind} keeps it on re-discovery`, async () => {
    const { sheet, fetchImpl } = renderingSheet([[...PIPELINE_HEADER_ROW], existingRow(held)]);
    await createPipelineWriter(runtimeConfig, { fetchImpl, ...FAST })
      .write("s", [lead({ summary: "Fresh summary.", talkingPoints: "fill Q too" })]);
    const updated = sheet.tabs.get("Pipeline")![1];
    assert.equal(updated[AD], held);
    assert.equal(updated[PIPELINE_COL.talkingPoints], "fill Q too", "the rest of the row is still merged");
  });
}

test("#10: AD is written as literal text on append and on fill-if-empty", async () => {
  const appendSheet = createFakeSheets({ Pipeline: [[...PIPELINE_HEADER_ROW]] });
  await createPipelineWriter(runtimeConfig, { fetchImpl: appendSheet.fetchImpl, ...FAST })
    .write("s", [lead({ summary: "2026" })]);
  const append = appendSheet.calls.find((c) => c.kind === "values.append")!;
  const sent: string[] = JSON.parse(append.body).values[0];
  assert.equal(sent[AD], "'2026");
  assert.equal(sent[PIPELINE_COL.fitScore], "7", "other columns are written as before");
  assert.equal(appendSheet.tabs.get("Pipeline")![1][AD], "2026");

  const fillSheet = createFakeSheets({ Pipeline: [[...PIPELINE_HEADER_ROW], existingRow("")] });
  await createPipelineWriter(runtimeConfig, { fetchImpl: fillSheet.fetchImpl, ...FAST })
    .write("s", [lead({ summary: "March 5" })]);
  const update = fillSheet.calls.find((c) => c.kind === "values.batchUpdate")!;
  const cells = JSON.parse(update.body).data as Array<{ range: string; values: string[][] }>;
  assert.deepEqual(cells.find((d) => d.range === "Pipeline!AD2")?.values, [["'March 5"]]);
  assert.equal(cells.some((d) => d.range !== "Pipeline!AD2" && d.values[0][0].startsWith("'")), false);
  assert.equal(fillSheet.tabs.get("Pipeline")![1][AD], "March 5");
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
