// Sheets whose grid ends before the newest optional columns (an A–AC sheet
// from before Summary, or an A–Y sheet from before Work Mode) keep working:
// readers stop at the columns they use, and the writer reads what fits.
import assert from "node:assert/strict";
import test from "node:test";

import { PIPELINE_HEADER_ROW } from "../../src/contracts.ts";
import { runExpiredJobCleanup } from "../../src/cleanup/expired-job-cleanup.ts";
import { createPipelinePatcher } from "../../src/sheets/pipeline-patcher.ts";
import { createPipelineWriter } from "../../src/sheets/pipeline-writer.ts";
import { PIPELINE_COL } from "../../src/sheets/sheets-client.ts";
import { createFakeSheets, lead, runtimeConfig } from "./fake-sheets.ts";

const NOW = new Date("2026-12-11T15:00:00.000Z");
const URL_1 = "https://boards.greenhouse.io/acme/jobs/1";

function columnNumber(ref: string): number {
  const letters = /^[A-Z]+/.exec(ref)?.[0] || "A";
  let n = 0;
  for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n;
}
const lastColumnOf = (range: string) =>
  columnNumber(range.slice(range.lastIndexOf("!") + 1).split(":").at(-1) || "");

/** Fake Sheets plus a grid of `width` columns; reads or writes past it fail like Google's. */
function gridSheet(rows: string[][], width: number, opts: { growStatus?: number } = {}) {
  const sheet = createFakeSheets({ Pipeline: rows });
  let columns = width;
  const limit = () => new Response(`Range exceeds grid limits. Max columns: ${columns}`, { status: 400 });
  const fetchImpl = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = new URL(String(input));
    const method = String(init.method || "GET").toUpperCase();
    if (url.hostname.endsWith(".example")) return new Response("<html>Apply now</html>", { status: 200 });
    if (method === "GET" && /^\/v4\/spreadsheets\/[^/]+$/.test(url.pathname)) {
      return new Response(JSON.stringify({
        sheets: [{ properties: { title: "Pipeline", sheetId: 7, gridProperties: { columnCount: columns } } }],
      }), { status: 200 });
    }
    if (method === "POST" && /:batchUpdate$/.test(url.pathname) && !/values:batchUpdate$/.test(url.pathname)) {
      const grow = JSON.parse(String(init.body || "{}")).requests?.find(
        (r: { appendDimension?: unknown }) => r.appendDimension,
      )?.appendDimension;
      if (grow) {
        if (opts.growStatus) return new Response("grow refused", { status: opts.growStatus });
        columns += grow.length;
        return new Response("{}", { status: 200 });
      }
    }
    if (method === "GET" && url.pathname.includes("/values/") &&
        lastColumnOf(decodeURIComponent(url.pathname.split("/values/")[1] || "")) > columns) return limit();
    if (method === "GET" && /values:batchGet$/.test(url.pathname) &&
        url.searchParams.getAll("ranges").some((range) => lastColumnOf(range) > columns)) return limit();
    if (method !== "GET") {
      const body = JSON.parse(String(init.body || "{}"));
      const ranges: string[] = /:append$/.test(url.pathname)
        ? [decodeURIComponent(url.pathname.split("/values/")[1] || "")]
        : (body.data || []).map((d: { range: string }) => d.range);
      const widest = Math.max(0, ...ranges.map(lastColumnOf), ...(body.values || []).map((r: unknown[]) => r.length));
      if (widest > columns) return limit();
    }
    return sheet.fetchImpl(input, init);
  }) as typeof fetch;
  return { sheet, fetchImpl, columns: () => columns };
}

function row(width: number, cells: Record<number, string>): string[] {
  const out = new Array(width).fill("");
  for (const [index, value] of Object.entries(cells)) out[Number(index)] = value;
  return out;
}

test("B2: the patcher marks a role Applied on a 29-column (A–AC) grid", async () => {
  const { sheet, fetchImpl } = gridSheet([
    PIPELINE_HEADER_ROW.slice(0, 29),
    row(29, { 1: "Engineer", 2: "Acme", 4: URL_1, 12: "New" }),
  ], 29);
  const patcher = createPipelinePatcher(runtimeConfig, { fetchImpl, now: () => NOW });
  const result = await patcher.patch("sheet_1", { job: { url: URL_1 }, fields: { stage: "Applied" } });
  assert.equal(result.matched, true);
  assert.equal(sheet.tabs.get("Pipeline")![1][PIPELINE_COL.status], "Applied");
});

test("B2: expired-job cleanup runs on a 29-column (A–AC) grid", async () => {
  const link = "https://x.example/jobs/1";
  const { fetchImpl } = gridSheet([
    PIPELINE_HEADER_ROW.slice(0, 29),
    row(29, { 1: "X", 2: "Xco", 4: link, 12: "New" }),
  ], 29);
  const result = await runExpiredJobCleanup({
    sheetId: "sheet_1",
    runtimeConfig,
    options: { fetchImpl, dryRun: true, now: () => NOW, concurrency: 1 },
  });
  assert.equal(result.results.length, 1);
});

test("B2: the discovery writer handles a 25-column (A–Y) grid: grows it and adds Work Mode", async () => {
  const { sheet, fetchImpl, columns } = gridSheet([PIPELINE_HEADER_ROW.slice(0, 25)], 25);
  const writer = createPipelineWriter(runtimeConfig, { fetchImpl, now: () => NOW, retries: 0 });
  const result = await writer.write("sheet_1", [lead({})]);
  assert.equal(result.appended, 1);
  assert.ok(columns() >= 30);
  const rows = sheet.tabs.get("Pipeline")!;
  assert.equal(rows[0][PIPELINE_COL.workMode], "Work Mode");
  assert.equal(rows[0][PIPELINE_COL.summary], "Summary");
});

test("B2: an A–Y grid that cannot grow fails loudly at the header upgrade, not with a read error", async () => {
  const { fetchImpl } = gridSheet([PIPELINE_HEADER_ROW.slice(0, 25)], 25, { growStatus: 403 });
  const writer = createPipelineWriter(runtimeConfig, { fetchImpl, now: () => NOW, retries: 0 });
  await assert.rejects(writer.write("sheet_1", [lead({})]), /header grid upgrade/);
});

test("B3: on an A–AC grid that cannot grow, AA Scorer is still kept with the new Fit Score", async () => {
  const { sheet, fetchImpl } = gridSheet([
    PIPELINE_HEADER_ROW.slice(0, 29),
    row(29, {
      0: "2026-12-01", 1: "Engineer", 2: "Acme", 3: "Remote", 4: URL_1, 5: "Greenhouse",
      7: "5", 10: "old heuristic reasons", 12: "New", 26: "heuristic",
    }),
  ], 29, { growStatus: 403 });
  const writer = createPipelineWriter(runtimeConfig, { fetchImpl, now: () => NOW, retries: 0 });
  const result = await writer.write("sheet_1", [
    lead({ fitScore: 9, fitAssessment: "LLM reasons", scorer: "llm:gemini-flash", summary: "A summary." }),
  ]);
  assert.equal(result.updated, 1);
  const updated = sheet.tabs.get("Pipeline")![1];
  assert.equal(updated[PIPELINE_COL.fitScore], "9");
  assert.equal(updated[PIPELINE_COL.fitAssessment], "LLM reasons");
  assert.equal(updated[PIPELINE_COL.scorer], "llm:gemini-flash");
  assert.equal(updated[PIPELINE_COL.summary] || "", "", "AD does not exist on this grid");
  assert.ok(result.warnings.some((w) => /AD Summary/.test(w)), result.warnings.join(" | "));
  assert.equal(result.warnings.some((w) => /AA Scorer/.test(w)), false);
});
