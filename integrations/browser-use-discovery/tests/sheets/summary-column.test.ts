// Pipeline column AD Summary: append-only, outside the A–AC machinery.
// One regression test (or group) per failure scenario in
// docs/DISCOVERY-JOB-SUMMARY-SPEC.md ("Failure scenarios"), replaying the
// review fixtures from the cut attempt (6162a2d1 / acbdb964).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { PIPELINE_HEADER_ROW } from "../../src/contracts.ts";
import { PIPELINE_SUMMARY_COLUMN } from "../../src/sheets/pipeline-columns.generated.ts";
import { createPipelinePatcher } from "../../src/sheets/pipeline-patcher.ts";
import { createPipelineWriter } from "../../src/sheets/pipeline-writer.ts";
import { PIPELINE_COL } from "../../src/sheets/sheets-client.ts";
import {
  HEADER,
  createFakeSheets,
  lead,
  pipelineRow,
  runtimeConfig,
  withGrid,
  type FakeCall,
} from "./fake-sheets.ts";

const AD = PIPELINE_SUMMARY_COLUMN.sheetIndex; // 29
const NOW = new Date("2026-12-11T15:00:00.000Z");
const URL_1 = "https://boards.greenhouse.io/acme/jobs/1";
const URL_2 = "https://boards.greenhouse.io/acme/jobs/2";
const URL_3 = "https://boards.greenhouse.io/acme/jobs/3";

const writerFor = (fetchImpl: typeof fetch, retries = 0) =>
  createPipelineWriter(runtimeConfig, { fetchImpl, now: () => NOW, retries, retryBaseMs: 1 });

function columnNumber(letters: string): number {
  let n = 0;
  for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n;
}
/** Every column letter a request's ranges or write data reach. */
function touchedColumns(call: FakeCall): number[] {
  const ranges = [call.range, ...call.ranges];
  if (call.body) {
    try {
      for (const d of JSON.parse(call.body).data || []) ranges.push(d.range);
    } catch { /* not JSON */ }
  }
  const out: number[] = [];
  for (const r of ranges) {
    for (const m of r.slice(r.lastIndexOf("!") + 1).matchAll(/[A-Z]+/g)) out.push(columnNumber(m[0]));
  }
  return out;
}
const reachesAD = (call: FakeCall) => touchedColumns(call).some((c) => c >= AD + 1);
const writesToAD = (calls: FakeCall[]) =>
  calls.filter((c) => c.kind !== "values.get" && c.kind !== "values.batchGet" && reachesAD(c));
const appendCalls = (calls: FakeCall[]) => calls.filter((c) => c.kind === "values.append");
const appendedValues = (call: FakeCall): string[][] => JSON.parse(call.body).values;
const rowByLink = (rows: string[][], link: string) => rows.find((r) => r[PIPELINE_COL.link] === link)!;

// ---------------------------------------------------------------- baseline

test("adoption: an empty AD gains the Summary header and the appended row its summary", async () => {
  const sheet = createFakeSheets({ Pipeline: [HEADER] });
  const result = await writerFor(sheet.fetchImpl).write("s", [lead({ summary: "Own the billing API." })]);
  assert.equal(result.appended, 1);
  const rows = sheet.tabs.get("Pipeline")!;
  assert.equal(rows[0][AD], "Summary");
  const [append] = appendCalls(sheet.calls);
  assert.match(append.range, /!A1:AD1$/);
  assert.equal(appendedValues(append)[0][AD], "'Own the billing API.");
  assert.equal(appendedValues(append)[0].length, PIPELINE_HEADER_ROW.length + 1);
});

test("no summary on any lead: the writer makes no AD request at all (main behaviour)", async () => {
  const sheet = createFakeSheets({ Pipeline: [HEADER] });
  await writerFor(sheet.fetchImpl).write("s", [lead({})]);
  assert.deepEqual(sheet.calls.filter(reachesAD), []);
  assert.match(appendCalls(sheet.calls)[0].range, /!A:AC$/);
});

test("a confirmed Summary header is reused without rewriting it", async () => {
  const sheet = createFakeSheets({ Pipeline: [[...HEADER, "Summary"]] });
  await writerFor(sheet.fetchImpl).write("s", [lead({ summary: "Ship the app." })]);
  assert.deepEqual(
    writesToAD(sheet.calls).map((c) => c.kind),
    ["values.append"],
    "only the append writes AD",
  );
  assert.equal(sheet.tabs.get("Pipeline")![1][AD], "'Ship the app.");
});

test("a 29-column grid that may grow is grown to AD, then used", async () => {
  const sheet = createFakeSheets({ Pipeline: [HEADER] });
  const grid = withGrid(sheet, 29);
  await writerFor(grid.fetchImpl).write("s", [lead({ summary: "Lead design reviews." })]);
  assert.equal(grid.columns(), 30);
  assert.equal(sheet.tabs.get("Pipeline")![0][AD], "Summary");
  assert.equal(sheet.tabs.get("Pipeline")![1][AD], "'Lead design reviews.");
});

// ---------------------------------------------------------------- F1

test("F1: refused AD growth never skips the AA header or scorer; a later heuristic run keeps the LLM score", async () => {
  // Replays R2 #1: 29-column grid, blank AA1, AA2=heuristic, AD growth refused.
  const header = [...HEADER];
  header[PIPELINE_COL.scorer] = "";
  const existing = pipelineRow({ title: "Engineer", company: "Acme", location: "Remote", link: URL_1, fit: "4", fitAssessment: "heuristic reasons" });
  existing[PIPELINE_COL.scorer] = "heuristic";
  const sheet = createFakeSheets({ Pipeline: [header, existing] });
  let refuse = true;
  const grid = withGrid(sheet, 29, { growStatus: () => (refuse ? 403 : undefined) });

  const first = await writerFor(grid.fetchImpl).write("s", [
    lead({ url: URL_1, fitScore: 9, fitAssessment: "LLM reasons", scorer: "llm:fixture", summary: "Rebuild the ledger." }),
    lead({ url: URL_2, title: "Designer", fitScore: 6, scorer: "llm:fixture", summary: "Design the app." }),
  ]);
  let rows = sheet.tabs.get("Pipeline")!;
  assert.equal(rows[0][PIPELINE_COL.scorer], "Scorer", "AA1 written although AD could not be added");
  let row = rowByLink(rows, URL_1);
  assert.equal(row[PIPELINE_COL.fitScore], "9");
  assert.equal(row[PIPELINE_COL.fitAssessment], "LLM reasons");
  assert.equal(row[PIPELINE_COL.scorer], "llm:fixture", "provenance saved with the score");
  assert.equal(grid.columns(), 29);
  assert.deepEqual(grid.growTargets(), [30], "only the AD growth was attempted");
  assert.match(appendCalls(sheet.calls)[0].range, /!A:AC$/);
  assert.equal(rowByLink(rows, URL_2).length <= 29, true);
  assert.ok(first.warnings.some((w) => /column AD Summary/.test(w)));

  refuse = false;
  await writerFor(grid.fetchImpl).write("s", [
    lead({ url: URL_1, fitScore: 4, fitAssessment: "New heuristic reasons", scorer: "heuristic", summary: "Other." }),
  ]);
  rows = sheet.tabs.get("Pipeline")!;
  row = rowByLink(rows, URL_1);
  assert.equal(row[PIPELINE_COL.fitScore], "9");
  assert.equal(row[PIPELINE_COL.fitAssessment], "LLM reasons");
  assert.equal(row[PIPELINE_COL.scorer], "llm:fixture");
});

test("F1: when AA–AC cannot be added (A–Z grid, growth refused) the AD path is never entered", async () => {
  const header = HEADER.slice(0, 26);
  const sheet = createFakeSheets({ Pipeline: [header] });
  const grid = withGrid(sheet, 26, { growStatus: 403 });
  await writerFor(grid.fetchImpl).write("s", [lead({ summary: "Ship it." })]);
  assert.deepEqual(grid.growTargets(), [29], "no 30-column growth request");
  assert.deepEqual(sheet.calls.filter(reachesAD), []);
});

// ---------------------------------------------------------------- F2

test("F2: a sort plus a 429 retry during the AD header read never moves values between jobs", async () => {
  // Replays R2 #2: job A ($130,000, score 9) and job B ($200,000, score 8).
  const a = pipelineRow({ title: "Alpha Engineer", company: "Acme", location: "Remote", link: URL_1, salary: "$130,000", fit: "5" });
  a[PIPELINE_COL.scorer] = "heuristic";
  const b = pipelineRow({ title: "Beta Engineer", company: "Bolt", location: "NYC", link: URL_2, salary: "$200,000", fit: "8" });
  b[PIPELINE_COL.scorer] = "llm:b";
  const sheet = createFakeSheets({ Pipeline: [HEADER, a, b] });
  let sorted = false;
  const fetchImpl = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = new URL(String(input));
    const range = decodeURIComponent(url.pathname.split("/values/")[1] || "");
    if (!sorted && url.searchParams.get("valueRenderOption") === "FORMULA" && /!AD1(?::AD)?$/.test(range)) {
      sorted = true;
      const rows = sheet.tabs.get("Pipeline")!;
      [rows[1], rows[2]] = [rows[2], rows[1]]; // the user sorts by company, descending
      return new Response("rate limited", { status: 429 });
    }
    return sheet.fetchImpl(input, init);
  }) as typeof fetch;

  await writerFor(fetchImpl, 2).write("s", [
    lead({ url: URL_1, title: "Alpha Engineer", company: "Acme", location: "Remote", fitScore: 9, scorer: "llm:a", fitAssessment: "A fit", summary: "A summary." }),
    lead({ url: URL_2, title: "Beta Engineer", company: "Bolt", location: "NYC", fitScore: 8, scorer: "llm:b", fitAssessment: "B fit", summary: "B summary." }),
    lead({ url: URL_3, title: "Gamma Engineer", company: "Core", location: "SF", summary: "C summary." }),
  ]);
  assert.equal(sorted, true);
  const rows = sheet.tabs.get("Pipeline")!;
  const rowA = rowByLink(rows, URL_1);
  const rowB = rowByLink(rows, URL_2);
  assert.equal(rowA[PIPELINE_COL.title], "Alpha Engineer");
  assert.equal(rowA[PIPELINE_COL.salary], "$130,000");
  assert.equal(rowA[PIPELINE_COL.fitScore], "9");
  assert.equal(rowA[PIPELINE_COL.scorer], "llm:a");
  assert.equal(rowB[PIPELINE_COL.title], "Beta Engineer");
  assert.equal(rowB[PIPELINE_COL.salary], "$200,000");
  assert.equal(rowB[PIPELINE_COL.fitScore], "8");
  assert.equal(rowB[PIPELINE_COL.scorer], "llm:b");
  assert.equal(rowA[AD] || "", "", "re-discovered rows never gain a summary");
  assert.equal(rowB[AD] || "", "");
  assert.equal(rowByLink(rows, URL_3)[AD], "'C summary.");
  // AD is written by the header write and the append only, never by row number.
  for (const call of writesToAD(sheet.calls)) {
    assert.ok(call.kind === "values.append" || /!AD1"/.test(call.body), `${call.kind} ${call.body.slice(0, 80)}`);
  }
});

// ---------------------------------------------------------------- F3

for (const [name, raw, formatted] of [
  ["a number (2026)", 2026, "2026"],
  ["a boolean (TRUE)", true, "TRUE"],
  ["a blank-result formula (=\"\")", '=""', ""],
  ["a custom label", "My column", "My column"],
] as const) {
  test(`F3: AD1 holding ${name} is never replaced and gets no summaries`, async () => {
    const sheet = createFakeSheets({ Pipeline: [HEADER] });
    sheet.setRawCell("Pipeline!AD1", raw, formatted);
    await writerFor(sheet.fetchImpl).write("s", [lead({ summary: "Build tools." })]);
    assert.deepEqual(writesToAD(sheet.calls), []);
    assert.equal(sheet.tabs.get("Pipeline")![0][AD], formatted);
    assert.match(appendCalls(sheet.calls)[0].range, /!A:AC$/);
    assert.equal(appendedValues(appendCalls(sheet.calls)[0])[0].length, PIPELINE_HEADER_ROW.length);
  });
}

for (const [name, raw, formatted] of [
  ["a blank-result formula", '=""', ""],
  ["zero", 0, "0"],
  ["FALSE", false, "FALSE"],
  ["a non-breaking space", " ", " "],
] as const) {
  test(`F3: a blank AD1 over a column holding ${name} is not adopted`, async () => {
    const existing = pipelineRow({ title: "T", company: "C", location: "L", link: URL_2 });
    const sheet = createFakeSheets({ Pipeline: [HEADER, existing] });
    sheet.setRawCell("Pipeline!AD2", raw, formatted);
    const result = await writerFor(sheet.fetchImpl).write("s", [lead({ summary: "Build tools." })]);
    assert.deepEqual(writesToAD(sheet.calls), []);
    assert.equal(sheet.tabs.get("Pipeline")![0][AD] || "", "");
    assert.ok(result.warnings.some((w) => /holds values but has no header/.test(w)));
  });
}

test("F3: a re-discovered row keeps its AD value, and an empty AD stays empty (append-only)", async () => {
  const kept = [...pipelineRow({ title: "Engineer", company: "Acme", location: "Remote", link: URL_1 }), "My own note"];
  const blank = pipelineRow({ title: "Designer", company: "Acme", location: "Remote", link: URL_2 });
  const sheet = createFakeSheets({ Pipeline: [[...HEADER, "Summary"], kept, blank] });
  await writerFor(sheet.fetchImpl).write("s", [
    lead({ url: URL_1, summary: "Replacement." }),
    lead({ url: URL_2, title: "Designer", summary: "Fill me?" }),
  ]);
  const rows = sheet.tabs.get("Pipeline")!;
  assert.equal(rowByLink(rows, URL_1)[AD], "My own note");
  assert.equal(rowByLink(rows, URL_2)[AD] || "", "");
  assert.deepEqual(writesToAD(sheet.calls), []);
});

// ---------------------------------------------------------------- F4

test("F4: the patcher marks Applied on a 29-column grid and on a 30-column grid with Summary, reading only through Y", async () => {
  for (const width of [29, 30]) {
    const header = width === 30 ? [...HEADER, "Summary"] : [...HEADER];
    const row = pipelineRow({ title: "Engineer", company: "Acme", location: "Remote", link: URL_1, status: "New" });
    const sheet = createFakeSheets({ Pipeline: [header, width === 30 ? [...row, "'Build tools."] : row] });
    const grid = withGrid(sheet, width);
    const patcher = createPipelinePatcher(runtimeConfig, { fetchImpl: grid.fetchImpl, now: () => NOW });
    const result = await patcher.patch("s", { job: { url: URL_1 }, fields: { stage: "Applied" } });
    assert.equal(result.matched, true, `width ${width}`);
    assert.equal(sheet.tabs.get("Pipeline")![1][PIPELINE_COL.status], "Applied");
    const widest = Math.max(...sheet.calls.flatMap(touchedColumns));
    assert.ok(widest <= PIPELINE_COL.editLock + 1, `width ${width}: reached column ${widest}`);
  }
});

// ---------------------------------------------------------------- F5

test("F5: AD1 renamed after adoption is re-read with the Links, and the rows go in without AD", async () => {
  const sheet = createFakeSheets({ Pipeline: [[...HEADER, "Summary"]] });
  sheet.hooks.onRead = (range) => {
    if (/!AD1$/.test(range) && sheet.tabs.get("Pipeline")![0][AD] === "Summary") {
      sheet.tabs.get("Pipeline")![0][AD] = "My column";
    }
  };
  const result = await writerFor(sheet.fetchImpl).write("s", [lead({ summary: "Build tools." })]);
  assert.equal(result.appended, 1);
  const [append] = appendCalls(sheet.calls);
  assert.match(append.range, /!A:AC$/);
  assert.equal(sheet.tabs.get("Pipeline")![0][AD], "My column");
  assert.equal(sheet.tabs.get("Pipeline")![1].length, PIPELINE_HEADER_ROW.length);
  assert.ok(result.warnings.some((w) => /no longer reads "Summary"/.test(w)));
});

test("F5: a retry after a failed append re-reads AD1 and drops AD when it was renamed", async () => {
  const sheet = createFakeSheets({ Pipeline: [[...HEADER, "Summary"]] });
  let failed = false;
  const fetchImpl = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
    if (!failed && /:append$/.test(new URL(String(input)).pathname)) {
      failed = true;
      sheet.tabs.get("Pipeline")![0][AD] = "Renamed";
      return new Response("backend error", { status: 503 });
    }
    return sheet.fetchImpl(input, init);
  }) as typeof fetch;
  const result = await writerFor(fetchImpl, 1).write("s", [lead({ summary: "Build tools." })]);
  assert.equal(result.appended, 1);
  const appends = appendCalls(sheet.calls);
  assert.equal(appends.length, 1, "the fake saw only the retried append");
  assert.match(appends[0].range, /!A:AC$/);
  assert.equal(sheet.tabs.get("Pipeline")![0][AD], "Renamed");
});

// ---------------------------------------------------------------- F6

test("F6: the starter header and schema headerRow stay A–AC; AD is a worker append column", () => {
  const schema = JSON.parse(
    readFileSync(new URL("../../../../schemas/pipeline-row.v1.json", import.meta.url), "utf8"),
  );
  assert.equal(schema.headerRow.length, 29);
  assert.deepEqual([...PIPELINE_HEADER_ROW], schema.headerRow);
  const [column] = schema.workerAppendColumns;
  assert.equal(column.id, PIPELINE_SUMMARY_COLUMN.id);
  assert.equal(column.letter, PIPELINE_SUMMARY_COLUMN.letter);
  assert.equal(column.headerLabel, PIPELINE_SUMMARY_COLUMN.headerLabel);
  assert.equal(column.sheetIndex, PIPELINE_SUMMARY_COLUMN.sheetIndex);
  assert.equal(column.sheetIndex, schema.columns.length, "AD sits right after the last schema column");
  const appConfig = readFileSync(new URL("../../../../app-config-core.js", import.meta.url), "utf8");
  assert.doesNotMatch(/STARTER_PIPELINE_HEADERS = \[[\s\S]*?\];/.exec(appConfig)![0], /"Summary"/);
});

// ---------------------------------------------------------------- F9

test("F9: numeric, date-like, formula-like and apostrophe summaries are sent as literal text", async () => {
  const sheet = createFakeSheets({ Pipeline: [HEADER] });
  const cases: Array<[string, string]> = [
    ["2026", "'2026"],
    ["1/2/2026", "'1/2/2026"],
    ["=1+1", "'=1+1"],
    ["'tis the season to ship.", "''tis the season to ship."],
  ];
  await writerFor(sheet.fetchImpl).write(
    "s",
    cases.map(([summary], i) =>
      lead({ url: `https://boards.greenhouse.io/acme/jobs/${100 + i}`, title: `Role ${i}`, summary }),
    ),
  );
  const [append] = appendCalls(sheet.calls);
  assert.match(append.range, /!A1:AD1$/);
  assert.deepEqual(appendedValues(append).map((row) => row[AD]), cases.map(([, sent]) => sent));
});

// ---------------------------------------------------------------- review round 1 (PR #182)

test("R1-B1: a header write answered 429 is retried only after AD is re-read; a value typed meanwhile is kept", async () => {
  const sheet = createFakeSheets({ Pipeline: [HEADER] });
  let headerWrites = 0;
  const fetchImpl = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = new URL(String(input));
    if (/values:batchUpdate$/.test(url.pathname) && /!AD1"/.test(String(init.body || ""))) {
      headerWrites += 1;
      if (headerWrites === 1) {
        sheet.tabs.get("Pipeline")![0][AD] = "My own column"; // the user types while the write is throttled
        return new Response("rate limited", { status: 429 });
      }
    }
    return sheet.fetchImpl(input, init);
  }) as typeof fetch;
  const result = await writerFor(fetchImpl, 2).write("s", [lead({ summary: "Build tools." })]);
  assert.equal(sheet.tabs.get("Pipeline")![0][AD], "My own column");
  assert.equal(headerWrites, 1, "no second header write");
  assert.equal(result.appended, 1);
  assert.match(appendCalls(sheet.calls)[0].range, /!A:AC$/);
  assert.ok(result.warnings.some((w) => /filled while its header was being added/.test(w)));
});

test("R1-B1: a header write lost in transit that did land is recognised on the re-read", async () => {
  const sheet = createFakeSheets({ Pipeline: [HEADER] });
  let lost = false;
  const fetchImpl = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = new URL(String(input));
    if (!lost && /values:batchUpdate$/.test(url.pathname) && /!AD1"/.test(String(init.body || ""))) {
      lost = true;
      await sheet.fetchImpl(input, init); // applied, then the response is lost
      throw new TypeError("fetch failed", { cause: { code: "ECONNRESET" } });
    }
    return sheet.fetchImpl(input, init);
  }) as typeof fetch;
  const result = await writerFor(fetchImpl, 2).write("s", [lead({ summary: "Build tools." })]);
  assert.equal(sheet.tabs.get("Pipeline")![0][AD], "Summary");
  assert.equal(sheet.tabs.get("Pipeline")![1][AD], "'Build tools.");
  assert.equal(result.appended, 1);
});

function notesTableSheet() {
  // A Pipeline with Summary, one job, and a small notes table at AD4:AE5.
  const header = [...HEADER, "Summary"];
  const job = [...pipelineRow({ title: "Engineer", company: "Acme", location: "Remote", link: URL_2 }), "'Old."];
  const notes = (a: string, b: string) => [...new Array(AD).fill(""), a, b];
  return createFakeSheets(
    { Pipeline: [header, job, [], notes("note", "x"), notes("more", "y")] },
    { modelAppendTables: true },
  );
}

test("R1-B2: with another table under AD, the summary append still starts in column A", async () => {
  const sheet = notesTableSheet();
  const result = await writerFor(sheet.fetchImpl).write("s", [lead({ url: URL_1, summary: "Build tools." })]);
  assert.equal(result.appended, 1);
  const rows = sheet.tabs.get("Pipeline")!;
  const added = rows.find((r) => r[PIPELINE_COL.link] === URL_1);
  assert.ok(added, `Link not in column E: ${JSON.stringify(rows.map((r) => r.indexOf(URL_1)))}`);
  assert.equal(added![AD], "'Build tools.");
  assert.equal(rows.findIndex((r) => r === added), 2, "inserted right under the Pipeline table");
  assert.match(appendCalls(sheet.calls)[0].range, /!A1:AD1$/);
});

test("R1-B2: the A–AC append (no summaries) behaves as on main with a table under AD", async () => {
  const sheet = notesTableSheet();
  await writerFor(sheet.fetchImpl).write("s", [lead({ url: URL_1 })]);
  const rows = sheet.tabs.get("Pipeline")!;
  assert.ok(rows.some((r) => r[PIPELINE_COL.link] === URL_1));
  assert.match(appendCalls(sheet.calls)[0].range, /!A:AC$/);
});

test("R1-B3: a definitive rejection of the AD append (protected AD) retries at A–AC after a fresh Link check", async () => {
  const sheet = createFakeSheets({ Pipeline: [[...HEADER, "Summary"]] });
  const fetchImpl = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = new URL(String(input));
    if (/:append$/.test(url.pathname) && /AD1?$/.test(decodeURIComponent(url.pathname).replace(/:append$/, ""))) {
      return new Response("You are trying to edit a protected cell or object.", { status: 403 });
    }
    return sheet.fetchImpl(input, init);
  }) as typeof fetch;
  const result = await writerFor(fetchImpl).write("s", [lead({ url: URL_1, summary: "Build tools." })]);
  assert.equal(result.appended, 1);
  const rows = sheet.tabs.get("Pipeline")!;
  assert.equal(rows.filter((r) => r[PIPELINE_COL.link] === URL_1).length, 1, "appended exactly once");
  assert.equal(rows[1].length, PIPELINE_HEADER_ROW.length);
  assert.ok(result.warnings.some((w) => /rejected the append \(HTTP 403/.test(w)));
  const linkReads = sheet.calls.filter((c) =>
    [c.range, ...c.ranges].some((r) => /!E2:E$/.test(r)));
  assert.ok(linkReads.length >= 3, "Links re-read before the A–AC retry");
});

test("R1-B3: when the A–AC retry is rejected too, the write fails once, with nothing appended", async () => {
  const sheet = createFakeSheets({ Pipeline: [[...HEADER, "Summary"]] });
  let appendsSeen = 0;
  const fetchImpl = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
    if (/:append$/.test(new URL(String(input)).pathname)) {
      appendsSeen += 1;
      return new Response("The caller does not have permission", { status: 403 });
    }
    return sheet.fetchImpl(input, init);
  }) as typeof fetch;
  await assert.rejects(writerFor(fetchImpl).write("s", [lead({ summary: "Build tools." })]), /append phase: HTTP 403/);
  assert.equal(appendsSeen, 2);
  assert.equal(sheet.tabs.get("Pipeline")!.length, 1);
});

test("R1-#4: a formula that displays Summary fails the final AD1 check", async () => {
  const sheet = createFakeSheets({ Pipeline: [[...HEADER, "Summary"]] });
  let swapped = false;
  sheet.hooks.onRead = (range) => {
    if (!swapped && /!AD1:AD$/.test(range)) {
      swapped = true;
      sheet.setRawCell("Pipeline!AD1", '="Summary"', "Summary");
    }
  };
  const result = await writerFor(sheet.fetchImpl).write("s", [lead({ summary: "Build tools." })]);
  assert.equal(swapped, true);
  assert.equal(result.appended, 1);
  assert.match(appendCalls(sheet.calls)[0].range, /!A:AC$/);
});

test("R1-#10: AD is not claimed when the only summary row was added by another writer first", async () => {
  const sheet = createFakeSheets({ Pipeline: [HEADER] });
  let injected = false;
  sheet.hooks.onRead = (range) => {
    if (!injected && /!B2:F$/.test(range)) {
      injected = true;
      sheet.tabs.get("Pipeline")!.push(pipelineRow({ title: "Engineer", company: "Acme", location: "Remote", link: URL_1 }));
    }
  };
  const result = await writerFor(sheet.fetchImpl).write("s", [lead({ url: URL_1, summary: "Build tools." })]);
  assert.equal(injected, true);
  assert.equal(result.appended, 0);
  assert.equal(sheet.tabs.get("Pipeline")![0][AD] || "", "");
  assert.deepEqual(writesToAD(sheet.calls), []);
});
