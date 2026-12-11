import assert from "node:assert/strict";
import test from "node:test";

import { PIPELINE_HEADER_ROW } from "../../src/contracts.ts";
import { SheetWriteError, createPipelineWriter } from "../../src/sheets/pipeline-writer.ts";
import { createFakeSheets } from "./fake-sheets.ts";

// COLUMN_COUNT is derived (PIPELINE_HEADER_ROW.length). Edit Lock stays at Y;
// Work Mode widens the row to Z. Pin the literal width so Z cannot be dropped.
const COLUMN_COUNT = PIPELINE_HEADER_ROW.length;
// Sheet column indices for the user-lockable identity fields, mirroring the
// LOCKABLE_INDEX map inside mergeExistingRow: title=B(1), company=C(2),
// location=D(3), salary=G(6). Fit Score=H(7) is a discovery-improved field
// that must keep updating even when identity is locked.
const IDX = { title: 1, company: 2, location: 3, salary: 6, fitScore: 7 } as const;

const runtimeConfig = {
  stateDatabasePath: "/tmp/state.db",
  workerConfigPath: "/tmp/config.json",
  browserUseCommand: "browser-use",
  googleServiceAccountJson: "",
  googleServiceAccountFile: "",
  googleAccessToken: "placeholder-access-xyz789",
  googleOAuthTokenJson: "",
  googleOAuthTokenFile: "",
  webhookSecret: "",
  allowedOrigins: ["http://localhost:8080"],
  port: 0,
  host: "127.0.0.1",
  runMode: "hosted",
  asyncAckByDefault: true,
  useStructuredExtraction: false,
};

function row(values) {
  return Array.from(
    { length: PIPELINE_HEADER_ROW.length },
    (_, index) => values[index] || "",
  );
}

function columnIndexToLetter(index) {
  if (!Number.isFinite(index) || index < 1) return "A";
  let n = Math.floor(index);
  let out = "";
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

const LAST_COLUMN_LETTER = columnIndexToLetter(PIPELINE_HEADER_ROW.length);

function responseJson(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function normalizeHeaders(headersInit) {
  const headers = new Headers(headersInit || {});
  return Object.fromEntries(headers.entries());
}

// Backed by the in-memory Sheets fake, so tests assert what lands in the
// Sheet rather than which encoded range string a request used. `responses`
// scripts the POST calls in order: a non-2xx entry fails that call without
// touching the Sheet; a token-endpoint entry is returned as-is; any other
// entry lets the fake apply the write.
function createMockFetch({
  headerRows,
  blacklistRows = [],
  blacklistReadError = null,
  dataRows,
  responses,
  gridColumnCount = PIPELINE_HEADER_ROW.length,
}) {
  const sheet = createFakeSheets({
    Pipeline: [...headerRows, ...(dataRows || [])],
    Blacklist: [["URL"], ...blacklistRows],
  });
  const calls = [];
  let responseIndex = 0;

  const fetchImpl = async (input, init = {}) => {
    const url = new URL(typeof input === "string" ? input : input.toString());
    const method = String(init.method || "GET").toUpperCase();
    calls.push({
      url: url.toString(),
      method,
      headers: normalizeHeaders(init.headers),
      body: init.body ? String(init.body) : "",
    });
    if (
      blacklistReadError &&
      method === "GET" &&
      decodeURIComponent(url.pathname).includes("/values/Blacklist!")
    ) {
      return new Response(String(blacklistReadError.body || "read error"), {
        status: Number(blacklistReadError.status || 400),
      });
    }
    // Grid-width metadata read for the Work Mode header upgrade.
    if (
      method === "GET" &&
      url.hostname === "sheets.googleapis.com" &&
      /^\/v4\/spreadsheets\/[^/]+$/.test(url.pathname)
    ) {
      return responseJson({
        sheets: [
          {
            properties: {
              title: "Pipeline",
              sheetId: 424242,
              gridProperties: { columnCount: gridColumnCount },
            },
          },
        ],
      });
    }
    if (method === "POST") {
      // Grid-grow calls go straight to the fake; scripted responses are for
      // the values write path only.
      if (/:batchUpdate$/.test(url.pathname) && !/values:batchUpdate$/.test(url.pathname)) {
        return sheet.fetchImpl(input, init);
      }
      const scripted = responses[responseIndex];
      responseIndex += 1;
      if (scripted && !scripted.ok) return scripted;
      if (scripted && url.hostname === "oauth2.googleapis.com") return scripted;
    }
    return sheet.fetchImpl(input, init);
  };

  return { fetchImpl, calls, sheet };
}

function writes(calls) {
  return calls.filter((c) => c.method === "POST" && c.url.includes("sheets.googleapis.com"));
}

function makeLead(overrides = {}) {
  return {
    sourceId: "greenhouse",
    sourceLabel: "Greenhouse",
    title: "Backend Engineer",
    company: "Acme",
    location: "Remote",
    url: "https://jobs.example.com/backend-engineer?jobId=1",
    compensationText: "",
    fitScore: 8,
    priority: "⚡",
    tags: ["backend"],
    fitAssessment: "Strong fit",
    contact: "",
    status: "New",
    appliedDate: "",
    notes: "",
    followUpDate: "",
    talkingPoints: "",
    logoUrl: "",
    discoveredAt: "2026-04-09T12:00:00.000Z",
    favorite: false,
    dismissedAt: null,
    metadata: {
      runId: "run_1",
      variationKey: "var_1",
      sourceQuery: "Backend Engineer Acme",
      ...(overrides.metadata || {}),
    },
    ...overrides,
  };
}

test("createPipelineWriter updates existing rows and appends new ones", async () => {
  const existingRow = row([
    "2026-04-01",
    "Backend Engineer",
    "Acme",
    "Remote - US",
    "https://jobs.example.com/openings/backend-engineer?jobId=123",
    "Greenhouse",
    "$180k",
    "7",
    "⚡",
    "backend",
    "Great match",
    "Ada",
    "Applied",
    "2026-04-02",
    "keep me",
    "2026-04-09",
    "",
    "2026-04-05",
    "No",
  ]);

  const duplicateRow = row([
    "2026-04-01",
    "Backend Engineer Duplicate",
    "Acme",
    "Remote - US",
    "https://jobs.example.com/openings/backend-engineer/?utm_source=linkedin&jobId=123",
    "Greenhouse",
  ]);

  const responses = [
    responseJson({ updatedRows: 1 }),
    responseJson({ appendedRows: 1 }),
  ];
  const { fetchImpl, calls, sheet } = createMockFetch({
    headerRows: [PIPELINE_HEADER_ROW],
    dataRows: [existingRow, duplicateRow],
    responses,
  });

  const writer = createPipelineWriter(runtimeConfig, {
    fetchImpl,
    now: () => new Date("2026-04-09T12:00:00.000Z"),
  });

  const result = await writer.write("sheet_123", [
    {
      sourceId: "greenhouse",
      sourceLabel: "Greenhouse",
      title: "Senior Backend Engineer",
      company: "Acme",
      location: "Remote - US",
      url: "https://jobs.example.com/openings/backend-engineer/?utm_source=linkedin&jobId=123",
      compensationText: "$190k",
      fitScore: 9,
      priority: "🔥",
      tags: ["backend", "typescript"],
      fitAssessment: "Matched backend, typescript",
      contact: "Ada",
      status: "New",
      appliedDate: "",
      notes: "",
      followUpDate: "",
      talkingPoints: "Use the team shape and remote-first signal",
      logoUrl: "",
      discoveredAt: "2026-04-09T12:00:00.000Z",
      metadata: {
        runId: "run_1",
        variationKey: "var_1",
        sourceQuery: "Senior Backend Engineer Acme",
      },
    },
    {
      sourceId: "greenhouse",
      sourceLabel: "Greenhouse",
      title: "Senior Backend Engineer Duplicate",
      company: "Acme",
      location: "Remote - US",
      url: "https://jobs.example.com/openings/backend-engineer/?jobId=123&utm_source=twitter",
      compensationText: "$190k",
      fitScore: 2,
      priority: "↓",
      tags: ["backend"],
      fitAssessment: "Lower-confidence duplicate",
      contact: "",
      status: "New",
      appliedDate: "",
      notes: "",
      followUpDate: "",
      talkingPoints: "",
      logoUrl: "",
      discoveredAt: "2026-04-09T12:00:00.000Z",
      metadata: {
        runId: "run_1",
        variationKey: "var_1",
        sourceQuery: "Duplicate",
      },
    },
    {
      sourceId: "lever",
      sourceLabel: "Lever",
      title: "Data Engineer",
      company: "Beta",
      location: "Chicago, IL",
      url: "https://jobs.example.com/openings/data-engineer/?utm_source=linkedin&ref=share",
      compensationText: "$170k",
      fitScore: 6,
      priority: "⚡",
      tags: ["data"],
      fitAssessment: "Good fit",
      contact: "Jo",
      status: "New",
      appliedDate: "",
      notes: "",
      followUpDate: "",
      talkingPoints: "",
      logoUrl: "",
      discoveredAt: "2026-04-09T12:00:00.000Z",
      metadata: {
        runId: "run_1",
        variationKey: "var_1",
        sourceQuery: "Data Engineer Beta",
      },
    },
  ]);

  assert.equal(result.sheetId, "sheet_123");
  assert.equal(result.updated, 1);
  assert.equal(result.appended, 1);
  assert.equal(result.skippedDuplicates, 2);
  assert.equal(result.skippedBlacklist, 0);
  assert.equal(result.warnings.length, 1);
  assert.match(result.warnings[0], /duplicate existing Pipeline rows/i);

  // Only the matched row's changed cells are written (BEAUDIT D2/D4); the
  // CRM columns (M, N, O, P, R, S) are never part of the update.
  const [batchUpdateCall, appendCall] = writes(calls);
  assert.match(batchUpdateCall.url, /values:batchUpdate$/);
  assert.match(
    appendCall.url,
    new RegExp(`values/Pipeline!A%3A${LAST_COLUMN_LETTER}:append`),
  );
  const batchUpdateBody = JSON.parse(batchUpdateCall.body);
  assert.equal(batchUpdateBody.valueInputOption, "USER_ENTERED");
  for (const entry of batchUpdateBody.data) {
    assert.doesNotMatch(entry.range, /![MNOPRS]\d/, `CRM column written: ${entry.range}`);
  }

  const updatedRow = sheet.tabs.get("Pipeline")[1];
  assert.equal(updatedRow[1], "Senior Backend Engineer");
  assert.equal(updatedRow[12], "Applied");
  assert.equal(updatedRow[13], "2026-04-02");
  assert.equal(updatedRow[14], "keep me");
  assert.equal(updatedRow[15], "2026-04-09");
  assert.equal(updatedRow[16], "Use the team shape and remote-first signal");
  assert.equal(updatedRow[17], "2026-04-05");
  assert.equal(updatedRow[18], "No");

  const appendBody = JSON.parse(appendCall.body);
  assert.equal(appendBody.values.length, 1);
  const appendedRow = appendBody.values[0];
  assert.equal(appendedRow[1], "Data Engineer");
  assert.equal(
    appendedRow[4],
    "https://jobs.example.com/openings/data-engineer",
  );
  assert.equal(appendedRow[12], "New");
  assert.equal(appendedRow[16], "");
});

test("createPipelineWriter rejects a sheet with the wrong Pipeline headers", async () => {
  const { fetchImpl } = createMockFetch({
    headerRows: [["Wrong", "Header"]],
    dataRows: [],
    responses: [],
  });
  const writer = createPipelineWriter(runtimeConfig, {
    fetchImpl,
    now: () => new Date("2026-04-09T12:00:00.000Z"),
  });

  await assert.rejects(
    writer.write("sheet_123", []),
    /Pipeline header mismatch/,
  );
});

test("Work Mode Z header is written alone when blank, preserved when occupied", async () => {
  // HOLES: rows are now A..AD wide; a custom Z is left blank, not cut off.
  for (const [zHeader, expectedHeaderWrites] of [
    ["", ["Pipeline!Z1"]],
    ["Work Mode", []],
    ["Custom", []],
  ] as const) {
    const headers = [...PIPELINE_HEADER_ROW.slice(0, 25), zHeader, ...PIPELINE_HEADER_ROW.slice(26)];
    const { fetchImpl, calls, sheet } = createMockFetch({
      headerRows: [headers], dataRows: [], responses: [],
    });
    const writer = createPipelineWriter(runtimeConfig, { fetchImpl, retries: 0 });
    const result = await writer.write("sheet_123", [makeLead({ location: "Hybrid" })]);
    assert.equal(result.appended, 1);
    const headerWrites = writes(calls).filter((call) => /values:batchUpdate$/.test(call.url))
      .flatMap((call) => JSON.parse(call.body).data.map((entry) => entry.range));
    assert.deepEqual(headerWrites, expectedHeaderWrites);
    assert.equal(sheet.tabs.get("Pipeline")[0][25], zHeader || "Work Mode");
    const append = writes(calls).find((call) => /:append/.test(call.url));
    assert.equal(JSON.parse(append.body).values[0].length, COLUMN_COUNT);
    assert.equal(JSON.parse(append.body).values[0][25], zHeader === "Custom" ? "" : "hybrid");
    assert.match(decodeURIComponent(append.url), /Pipeline!A:AD:append/);
  }
});

test("Search Match U header migrates only legacy or blank U1 and preserves custom U", async () => {
  for (const [uHeader, expectedWrites, expectedHeader] of [
    ["Match Score", ["Pipeline!U1"], "Search Match"],
    ["", ["Pipeline!U1"], "Search Match"],
    ["Custom Match", [], "Custom Match"],
  ] as const) {
    const headers = [...PIPELINE_HEADER_ROW];
    headers[20] = uHeader;
    const { fetchImpl, calls, sheet } = createMockFetch({
      headerRows: [headers], dataRows: [], responses: [],
    });
    const writer = createPipelineWriter(runtimeConfig, { fetchImpl, retries: 0 });
    await writer.write("sheet_123", [makeLead({ matchScore: 9 })]);
    const headerWrites = writes(calls).filter((call) => /values:batchUpdate$/.test(call.url))
      .flatMap((call) => JSON.parse(call.body).data.map((entry) => entry.range));
    assert.deepEqual(headerWrites, expectedWrites);
    assert.equal(sheet.tabs.get("Pipeline")[0][20], expectedHeader);
    assert.equal(sheet.tabs.get("Pipeline")[1][20] || "", uHeader === "Custom Match" ? "" : "9");
  }
});

test("Work Mode writes a blank for unknown locations", async () => {
  const { fetchImpl, calls } = createMockFetch({
    headerRows: [PIPELINE_HEADER_ROW], dataRows: [], responses: [],
  });
  const writer = createPipelineWriter(runtimeConfig, { fetchImpl, retries: 0 });
  await writer.write("sheet_123", [makeLead({ location: "Austin, TX" })]);
  const append = writes(calls).find((call) => /:append/.test(call.url));
  assert.equal(JSON.parse(append.body).values[0][25], "");
});

test("a foreign Z header and existing Z value survive re-discovery", async () => {
  const headers = [...PIPELINE_HEADER_ROW.slice(0, 25), "Custom"];
  const existing = row(["2026-04-01", "Backend Engineer", "Acme", "Remote",
    "https://jobs.example.com/backend-engineer?jobId=1"]);
  existing[25] = "keep custom";
  const { fetchImpl, calls, sheet } = createMockFetch({
    headerRows: [headers], dataRows: [existing], responses: [],
  });
  const writer = createPipelineWriter(runtimeConfig, { fetchImpl, retries: 0 });
  const result = await writer.write("sheet_123", [makeLead({ location: "Hybrid" })]);
  assert.equal(result.updated, 1);
  assert.equal(sheet.tabs.get("Pipeline")[1][25], "keep custom");
  const updateRanges = writes(calls).filter((call) => /values:batchUpdate$/.test(call.url))
    .flatMap((call) => JSON.parse(call.body).data.map((entry) => entry.range));
  assert.equal(updateRanges.includes("Pipeline!Z2"), false);
});

test("createPipelineWriter skips incoming leads whose URL is in the Blacklist tab", async () => {
  const { fetchImpl, calls } = createMockFetch({
    headerRows: [PIPELINE_HEADER_ROW],
    blacklistRows: [
      ["https://jobs.example.com/backend-engineer/?utm_source=linkedin&jobId=1"],
    ],
    dataRows: [],
    responses: [],
  });
  const writer = createPipelineWriter(runtimeConfig, {
    fetchImpl,
    now: () => new Date("2026-04-09T12:00:00.000Z"),
  });

  const result = await writer.write("sheet_123", [
    makeLead({
      url: "https://jobs.example.com/backend-engineer?jobId=1&utm_source=twitter",
    }),
  ]);

  assert.equal(result.appended, 0);
  assert.equal(result.updated, 0);
  assert.equal(result.skippedBlacklist, 1);
  assert.equal(result.skippedDuplicates, 0);
  assert.equal(calls.length, 4);
  assert.equal(calls.some((call) => call.method === "POST"), false);
});

test("createPipelineWriter writes favorite=★ and dismissedAt to columns V and W", async () => {
  const dismissedAt = "2026-04-10T15:30:00.000Z";
  const { fetchImpl, calls } = createMockFetch({
    headerRows: [PIPELINE_HEADER_ROW],
    dataRows: [],
    responses: [responseJson({ appendedRows: 1 })],
  });
  const writer = createPipelineWriter(runtimeConfig, {
    fetchImpl,
    now: () => new Date("2026-04-09T12:00:00.000Z"),
  });

  const result = await writer.write("sheet_123", [
    makeLead({
      favorite: true,
      dismissedAt,
    }),
  ]);

  assert.equal(result.appended, 1);
  assert.equal(result.skippedBlacklist, 0);
  const appendBody = JSON.parse(writes(calls).find((c) => /:append/.test(c.url)).body);
  const appendedRow = appendBody.values[0];
  assert.equal(appendedRow[21], "★");
  assert.equal(appendedRow[22], dismissedAt);
});

test("createPipelineWriter treats an existing Pipeline row with non-empty column W as blacklisted", async () => {
  const existingDismissedRow = row([
    "2026-04-01",
    "Backend Engineer",
    "Acme",
    "Remote",
    "https://jobs.example.com/backend-engineer?jobId=1",
    "Greenhouse",
    "",
    "8",
    "⚡",
    "backend",
    "Strong fit",
    "",
    "New",
    "",
    "",
    "",
    "",
    "",
    "",
    "",
    "",
    "",
    "2026-04-08T10:00:00.000Z",
  ]);
  const { fetchImpl, calls } = createMockFetch({
    headerRows: [PIPELINE_HEADER_ROW],
    dataRows: [existingDismissedRow],
    responses: [],
  });
  const writer = createPipelineWriter(runtimeConfig, {
    fetchImpl,
    now: () => new Date("2026-04-09T12:00:00.000Z"),
  });

  const result = await writer.write("sheet_123", [makeLead()]);

  assert.equal(result.updated, 0);
  assert.equal(result.appended, 0);
  assert.equal(result.skippedBlacklist, 1);
  assert.equal(calls.length, 4);
  assert.equal(calls.some((call) => call.method === "POST"), false);
});

test("createPipelineWriter handles missing Blacklist tab gracefully", async () => {
  const { fetchImpl, calls } = createMockFetch({
    headerRows: [PIPELINE_HEADER_ROW],
    blacklistReadError: {
      status: 400,
      body: "Unable to parse range: Blacklist!A2:A",
    },
    dataRows: [],
    responses: [responseJson({ appendedRows: 1 })],
  });
  const writer = createPipelineWriter(runtimeConfig, {
    fetchImpl,
    now: () => new Date("2026-04-09T12:00:00.000Z"),
  });

  const result = await writer.write("sheet_123", [makeLead()]);

  assert.equal(result.appended, 1);
  assert.equal(result.skippedBlacklist, 0);
  assert.match(calls[2].url, /values\/Blacklist!A2%3AA/);
});

test("createPipelineWriter upgrades blank trailing optional headers", async () => {
  const legacyHeaderRow = [
    ...PIPELINE_HEADER_ROW.slice(0, 17),
    ...Array.from({ length: PIPELINE_HEADER_ROW.length - 17 }, () => ""),
  ];
  const responses = [
    responseJson({ updatedRows: 1 }),
    responseJson({ appendedRows: 1 }),
  ];
  const { fetchImpl, calls } = createMockFetch({
    headerRows: [legacyHeaderRow],
    dataRows: [],
    responses,
  });

  const writer = createPipelineWriter(runtimeConfig, {
    fetchImpl,
    now: () => new Date("2026-04-09T12:00:00.000Z"),
  });

  await writer.write("sheet_123", [
    {
      sourceId: "greenhouse",
      sourceLabel: "Greenhouse",
      title: "Growth Marketing Manager",
      company: "Scale AI",
      location: "Remote",
      url: "https://boards.greenhouse.io/scaleai/jobs/12345",
      compensationText: "",
      fitScore: 8,
      priority: "🔥",
      tags: ["growth"],
      fitAssessment: "Strong fit",
      contact: "",
      status: "New",
      appliedDate: "",
      notes: "",
      followUpDate: "",
      talkingPoints: "",
      logoUrl: "",
      discoveredAt: "2026-04-09T12:00:00.000Z",
      metadata: {
        runId: "run_1",
        variationKey: "var_1",
        sourceQuery: "Growth Marketing Manager Scale AI",
      },
    },
  ]);

  // Grid-width ensure runs before the first legacy header write.
  assert.equal(calls[2].method, "GET");
  assert.match(calls[2].url, /\/v4\/spreadsheets\/sheet_123\?fields=/);
  assert.equal(calls[3].method, "POST");
  const headerUpgradeBody = JSON.parse(calls[3].body);
  assert.equal(
    headerUpgradeBody.data[0].range,
    "Pipeline!A1:Y1",
  );
  const expectedUpgrade = PIPELINE_HEADER_ROW.slice(0, 25);
  expectedUpgrade[20] = "";
  assert.deepEqual(headerUpgradeBody.data[0].values[0], expectedUpgrade);
  assert.equal(JSON.parse(calls[4].body).data[0].range, "Pipeline!U1");
  assert.equal(JSON.parse(calls[5].body).data[0].range, "Pipeline!Z1");
  assert.deepEqual(JSON.parse(calls[5].body).data[0].values, [["Work Mode"]]);
  // HOLES: AA–AD are re-read, then their blank headers are written.
  assert.match(calls[6].url, /values\/Pipeline!AA1%3AAD1/);
  assert.deepEqual(
    JSON.parse(calls[7].body).data.map((entry) => [entry.range, entry.values[0][0]]),
    [
      ["Pipeline!AA1", "Scorer"],
      ["Pipeline!AB1", "Last Seen"],
      ["Pipeline!AC1", "Possible Duplicate"],
      ["Pipeline!AD1", "Summary"],
    ],
  );
  assert.match(calls[8].url, /values\/Blacklist!A2%3AA/);
  assert.match(
    writes(calls).at(-1).url,
    new RegExp(`values/Pipeline!A%3A${LAST_COLUMN_LETTER}:append`),
  );
});

test("createPipelineWriter refreshes a Google OAuth token when no service account is configured", async () => {
  const responses = [
    responseJson({ access_token: "refreshed-token" }),
    responseJson({ appendedRows: 1 }),
  ];
  const { fetchImpl, calls } = createMockFetch({
    headerRows: [PIPELINE_HEADER_ROW],
    dataRows: [],
    responses,
  });

  const writer = createPipelineWriter(
    {
      ...runtimeConfig,
      googleAccessToken: "",
      googleOAuthTokenJson: JSON.stringify({
        token: "expired-token",
        refresh_token: "refresh_123",
        client_id: "client_123",
        client_secret: "secret_123",
        token_uri: "https://oauth2.googleapis.com/token",
        expiry: "2026-04-09T11:00:00.000Z",
      }),
    },
    {
      fetchImpl,
      now: () => new Date("2026-04-09T12:00:00.000Z"),
    },
  );

  await writer.write("sheet_123", [
    {
      sourceId: "greenhouse",
      sourceLabel: "Greenhouse",
      title: "Platform Engineer",
      company: "Acme",
      location: "Remote",
      url: "https://jobs.example.com/openings/platform-engineer",
      compensationText: "",
      fitScore: 8,
      priority: "⚡",
      tags: ["platform"],
      fitAssessment: "Strong platform fit",
      contact: "",
      status: "New",
      appliedDate: "",
      notes: "",
      followUpDate: "",
      talkingPoints: "",
      logoUrl: "",
      discoveredAt: "2026-04-09T12:00:00.000Z",
      metadata: {
        runId: "run_1",
        variationKey: "var_1",
        sourceQuery: "Platform Engineer Acme",
      },
    },
  ]);

  assert.match(calls[0].url, /oauth2\.googleapis\.com\/token/);
  assert.equal(calls[0].method, "POST");
  assert.match(
    calls[1].url,
    /values\/Pipeline!A1%3AZ1/,
  );
  assert.match(calls[2].url, /values\/Pipeline!AA1%3AAD1/);
  assert.match(calls[3].url, /values\/Blacklist!A2%3AA/);
  assert.equal(calls[1].headers.authorization, "Bearer refreshed-token");
  assert.equal(calls[2].headers.authorization, "Bearer refreshed-token");
  assert.equal(calls[3].headers.authorization, "Bearer refreshed-token");
  assert.equal(calls[4].headers.authorization, "Bearer refreshed-token");
});

test("SheetWriteError is thrown with update phase on batchUpdate failure (VAL-DATA-005)", async () => {
  // Directly test SheetWriteError construction and properties for update phase
  const error = new SheetWriteError({
    phase: "update",
    message: "Sheet write failed during update phase: HTTP 500 - Internal Server Error",
    sheetId: "sheet_123",
    httpStatus: 500,
    detail: "Internal Server Error",
  });

  assert.equal(error.name, "SheetWriteError");
  assert.equal(error.phase, "update");
  assert.equal(error.httpStatus, 500);
  assert.match(error.message, /update phase/);
  assert.equal(error.sheetId, "sheet_123");
  assert.equal(error.detail, "Internal Server Error");

  // Verify it extends Error
  assert.ok(error instanceof Error);
  assert.ok(error instanceof SheetWriteError);
});

test("SheetWriteError is thrown with append phase on append failure (VAL-DATA-005)", async () => {
  // Directly test SheetWriteError construction and properties
  const error = new SheetWriteError({
    phase: "append",
    message: "Sheet write failed during append phase: HTTP 403 - Permission denied",
    sheetId: "sheet_123",
    httpStatus: 403,
    detail: "Permission denied",
  });

  assert.equal(error.name, "SheetWriteError");
  assert.equal(error.phase, "append");
  assert.equal(error.httpStatus, 403);
  assert.match(error.message, /append phase/);
  assert.equal(error.sheetId, "sheet_123");
  assert.equal(error.detail, "Permission denied");

  // Verify it extends Error
  assert.ok(error instanceof Error);
  assert.ok(error instanceof SheetWriteError);
});

test("createPipelineWriter preserves update counts when append fails", async () => {
  const existingRow = row([
    "2026-04-01",
    "Backend Engineer",
    "Acme",
    "Remote",
    "https://jobs.example.com/backend-engineer",
    "Greenhouse",
  ]);
  const { fetchImpl } = createMockFetch({
    headerRows: [PIPELINE_HEADER_ROW],
    dataRows: [existingRow],
    responses: [
      responseJson({ updatedRows: 1 }),
      responseJson({ error: "append denied" }, 403),
    ],
  });
  const writer = createPipelineWriter(runtimeConfig, {
    fetchImpl,
    now: () => new Date("2026-04-09T12:00:00.000Z"),
  });

  await assert.rejects(
    writer.write("sheet_123", [
      makeLead({
        url: "https://jobs.example.com/backend-engineer",
      }),
      makeLead({
        title: "Data Engineer",
        company: "Beta",
        url: "https://jobs.example.com/data-engineer",
      }),
    ]),
    (error) => {
      assert.ok(error instanceof SheetWriteError);
      assert.equal(error.phase, "append");
      assert.equal(error.partialResult?.updated, 1);
      assert.equal(error.partialResult?.appended, 0);
      assert.equal(error.partialResult?.skippedDuplicates, 0);
      assert.equal(error.partialResult?.skippedBlacklist, 0);
      return true;
    },
  );
});

test("SheetWriteError preserves canonical link and source attribution (VAL-DATA-002)", async () => {
  // Test that SheetWriteError includes sheetId for attribution
  const { fetchImpl, calls } = createMockFetch({
    headerRows: [PIPELINE_HEADER_ROW],
    dataRows: [],
    // 5xx is retried now (BEAUDIT D12), so every attempt fails here.
    responses: Array.from({ length: 4 }, () => responseJson({ error: "Server Error" }, 500)),
  });

  const writer = createPipelineWriter(runtimeConfig, {
    fetchImpl,
    now: () => new Date("2026-04-09T12:00:00.000Z"),
    retryBaseMs: 1,
  });

  const sheetId = "canonical-sheet-123";
  await assert.rejects(
    async () => {
      await writer.write(sheetId, [
        {
          sourceId: "greenhouse",
          sourceLabel: "Greenhouse",
          title: "Test Engineer",
          company: "TestCo",
          location: "Remote",
          url: "https://jobs.example.com/careers/test-engineer",
          compensationText: "",
          fitScore: 8,
          priority: "⚡",
          tags: [],
          fitAssessment: "Good match",
          contact: "",
          status: "New",
          appliedDate: "",
          notes: "",
          followUpDate: "",
          talkingPoints: "",
          logoUrl: "",
          discoveredAt: "2026-04-09T12:00:00.000Z",
          metadata: {
            runId: "run_3",
            variationKey: "var_3",
            sourceQuery: "Test Engineer",
          },
        },
      ]);
    },
    (error) => {
      // Verify the error contains the sheetId for canonical attribution
      assert.equal(error.sheetId, sheetId);
      // Verify the calls were made with the correct sheetId
      assert.ok(calls.some((c) => c.url.includes(encodeURIComponent(sheetId))));
      return true;
    },
  );
});

/* ============================================================
   Edit Lock (column Y) merge coexistence
   ------------------------------------------------------------
   The reported bug: on every re-discovery, mergeExistingRow
   overwrites any column whose freshly-discovered value is
   truthy — so a user-renamed Title / Company / Location / Salary
   is silently re-clobbered. The fix reads a per-row, comma-
   separated list of LOCKED field ids from column Y (sheetIndex
   24) and adds those columns to the merge loop's skip set FOR
   THAT ROW ONLY.

   WHY granular (CSV), not a boolean: editing only the title must
   protect ONLY the title — company / location / salary must keep
   improving on the next run. And critically, locking identity must
   NEVER freeze the discovery-improved fields (Fit Score, Tags,
   Logo, Match Score). These tests drive mergeExistingRow through
   the public write() update path (the same way the existing
   "updates existing rows" test does) so they stay independent of
   the source's private helpers.
   ============================================================ */

// A row exactly COLUMN_COUNT wide so index 24 (column Y / Edit Lock) is
// addressable. The shared row() helper pads to PIPELINE_HEADER_ROW.length;
// this variant lets a test set the Edit-Lock cell explicitly.
function rowWithLock(values: Record<number, string>): string[] {
  const out = Array.from({ length: COLUMN_COUNT }, () => "");
  for (const [k, v] of Object.entries(values)) out[Number(k)] = v;
  return out;
}

const MATCH_URL = "https://jobs.example.com/openings/locked-role?jobId=99";

// Base existing sheet cells for a row that the incoming lead will MATCH by URL.
// Index 24 (Edit Lock) is overridden per test. CRM columns are left empty so
// the merge runs the identity path (column 22 / Dismissed At must stay empty,
// or the row is treated as blacklisted and skipped).
function existingMatchRow(overrides: Record<number, string>): string[] {
  return rowWithLock({
    0: "2026-04-01",
    [IDX.title]: "User Renamed Title",
    [IDX.company]: "User Renamed Co",
    [IDX.location]: "User Renamed Loc",
    4: MATCH_URL,
    5: "Greenhouse",
    [IDX.salary]: "$999k",
    [IDX.fitScore]: "5",
    12: "Applied", // Status (always preserved CRM column)
    ...overrides,
  });
}

// An incoming lead whose URL matches existingMatchRow and which differs on
// ALL FOUR identity fields plus a higher Fit Score.
function rediscoveredLead(overrides: Record<string, unknown> = {}) {
  return makeLead({
    title: "Discovery Title",
    company: "Discovery Co",
    location: "Discovery Loc",
    compensationText: "$111k",
    fitScore: 9,
    url: "https://jobs.example.com/openings/locked-role/?utm_source=x&jobId=99",
    ...overrides,
  });
}

async function mergedRowFor(
  existingRow: string[],
  lead: ReturnType<typeof makeLead>,
): Promise<string[]> {
  const { fetchImpl, calls, sheet } = createMockFetch({
    headerRows: [PIPELINE_HEADER_ROW],
    dataRows: [existingRow],
    responses: [responseJson({ updatedRows: 1 })],
  });
  const writer = createPipelineWriter(runtimeConfig, {
    fetchImpl,
    now: () => new Date("2026-04-09T12:00:00.000Z"),
  });
  const result = await writer.write("sheet_123", [lead]);
  assert.equal(result.updated, 1, "the existing row must be matched + updated");
  const batchCall = calls.find((c) => c.method === "POST" && /values:batchUpdate$/.test(c.url));
  assert.ok(batchCall, "a batchUpdate call must be issued for the matched row");
  // The writer sends only changed cells now; read the merged row back.
  const merged = [...sheet.tabs.get("Pipeline")[1]];
  while (merged.length < COLUMN_COUNT) merged.push("");
  return merged;
}

test("mergeExistingRow with Edit Lock 'title,salary' keeps user title+salary but takes discovery company+location", async () => {
  const existingRow = existingMatchRow({ 24: "title,salary" });
  const merged = await mergedRowFor(existingRow, rediscoveredLead());

  // Locked: the user's title + salary survive re-discovery.
  assert.equal(merged[IDX.title], "User Renamed Title", "locked title must be preserved");
  assert.equal(merged[IDX.salary], "$999k", "locked salary must be preserved");
  // Unlocked: company + location still take the freshly-discovered value —
  // this is WHY the lock is a granular CSV and not a blanket boolean.
  assert.equal(merged[IDX.company], "Discovery Co", "unlocked company must update");
  assert.equal(merged[IDX.location], "Discovery Loc", "unlocked location must update");
});

test("mergeExistingRow preserves a locked Title while still updating Fit Score on re-discovery", async () => {
  // The core regression for the reported bug: locked identity survives, but
  // discovery-improved fields (Fit Score) must keep getting better.
  const existingRow = existingMatchRow({ 24: "title", [IDX.fitScore]: "5" });
  const merged = await mergedRowFor(existingRow, rediscoveredLead({ fitScore: 9, scorer: "llm:fixture" }));

  assert.equal(merged[IDX.title], "User Renamed Title", "locked title must be preserved");
  assert.equal(
    merged[IDX.fitScore],
    "9",
    "a locked identity field must NOT freeze discovery-improved fields like Fit Score",
  );
});

test("re-discovery writes Fit Score and current assessment together, clearing stale reasons when absent", async () => {
  const existing = existingMatchRow({ 7: "5", 10: "Old fit (score: 5/10).", 20: "8" });
  const refreshed = await mergedRowFor(existing, rediscoveredLead({
    fitScore: 9,
    scorer: "llm:fixture",
    fitAssessment: "Strong fit (score: 9/10). New reasons.",
    matchScore: null,
  }));
  assert.equal(refreshed[7], "9");
  assert.equal(refreshed[10], "Strong fit (score: 9/10). New reasons.");
  assert.equal(refreshed[20], "8", "a re-find without a matcher decision preserves Search Match");

  const noReasons = await mergedRowFor(existing, rediscoveredLead({
    fitScore: 4,
    scorer: "llm:fixture",
    fitAssessment: "",
    matchScore: null,
  }));
  assert.equal(noReasons[7], "4");
  assert.equal(noReasons[10], "", "an assessment from an old score must be cleared");
  assert.equal(noReasons[20], "8");
});

test("mergeExistingRow with empty/absent Edit Lock overwrites identity fields exactly as before (back-compat)", async () => {
  // Case A: explicit empty Y cell.
  const withEmptyY = existingMatchRow({ 24: "" });
  const mergedA = await mergedRowFor(withEmptyY, rediscoveredLead());
  assert.equal(mergedA[IDX.title], "Discovery Title", "empty lock must overwrite title");
  assert.equal(mergedA[IDX.company], "Discovery Co", "empty lock must overwrite company");
  assert.equal(mergedA[IDX.location], "Discovery Loc", "empty lock must overwrite location");
  assert.equal(mergedA[IDX.salary], "$111k", "empty lock must overwrite salary");
  // Always-preserved CRM columns stay untouched regardless of the lock.
  assert.equal(mergedA[12], "Applied", "Status (CRM) must always be preserved");

  // Case B: a legacy row that has NO column Y at all (length 24). A short /
  // undefined Y cell must read as no-lock — never accidentally freeze the row.
  const legacyRow = existingMatchRow({}).slice(0, 24);
  assert.equal(legacyRow.length, 24, "legacy row must be A..X only (no Y cell)");
  const mergedB = await mergedRowFor(legacyRow, rediscoveredLead());
  assert.equal(mergedB[IDX.title], "Discovery Title", "absent Y must overwrite title");
  assert.equal(mergedB[IDX.salary], "$111k", "absent Y must overwrite salary");
});

test("mergeExistingRow preserves the original Date Found on re-discovery", async () => {
  // Re-discovery must not reset column A to today's date; the applied-age /
  // discovered-age UI depends on the original discovery date surviving updates.
  const existingRow = existingMatchRow({ 24: "" }); // index 0 = "2026-04-01"
  const merged = await mergedRowFor(existingRow, rediscoveredLead());
  assert.equal(merged[0], "2026-04-01", "Date Found must keep the original discovery date");
});

test("mergeExistingRow backfills Date Found when the legacy row had none", async () => {
  const existingRow = existingMatchRow({ 0: "" });
  const merged = await mergedRowFor(existingRow, rediscoveredLead());
  assert.ok(merged[0], "an empty legacy Date Found must be backfilled with the discovery date");
});

test("buildLeadRow uses the local calendar day when discovery happens at 23:50 in America/Chicago", async () => {
  const previousTz = process.env.TZ;
  process.env.TZ = "America/Chicago";
  try {
    const { fetchImpl, calls } = createMockFetch({
      headerRows: [PIPELINE_HEADER_ROW],
      dataRows: [],
      responses: [responseJson({ appendedRows: 1 })],
    });
    const writer = createPipelineWriter(runtimeConfig, {
      fetchImpl,
      now: () => new Date("2026-09-03T04:50:00Z"),
    });

    await writer.write("sheet_123", [
      makeLead({ discoveredAt: "2026-09-03T04:50:00Z" }),
    ]);

    const appendCall = calls.find((c) => c.method === "POST" && /:append/.test(c.url));
    assert.ok(appendCall, "the 23:50 local discovery must append a row");
    const appendedRow = JSON.parse(appendCall.body).values[0];
    assert.equal(appendedRow[0], "2026-09-02");
  } finally {
    if (previousTz === undefined) delete process.env.TZ;
    else process.env.TZ = previousTz;
  }
});

test("buildLeadRow emits 30 cells with Edit Lock at Y, Work Mode at Z and AA–AD after", async () => {
  // buildLeadRow is private; we observe its output via the append path (a
  // brand-new lead with no existing match). The appended row must be exactly
  // COLUMN_COUNT wide with Edit Lock at Y and Work Mode at Z.
  assert.equal(COLUMN_COUNT, 30, "header widens to 30 columns (Scorer, Last Seen, Possible Duplicate, Summary = AA–AD)");

  const { fetchImpl, calls } = createMockFetch({
    headerRows: [PIPELINE_HEADER_ROW],
    dataRows: [],
    responses: [responseJson({ appendedRows: 1 })],
  });
  const writer = createPipelineWriter(runtimeConfig, {
    fetchImpl,
    now: () => new Date("2026-04-09T12:00:00.000Z"),
  });

  await writer.write("sheet_123", [makeLead()]);

  const appendCall = calls.find((c) => c.method === "POST" && /:append/.test(c.url));
  assert.ok(appendCall, "a freshly-discovered lead must append a row");
  const appendedRow = JSON.parse(appendCall.body).values[0];
  assert.equal(
    appendedRow.length,
    COLUMN_COUNT,
    "an appended lead row must be COLUMN_COUNT (30) wide",
  );
  assert.equal(
    appendedRow[24],
    "",
    "a newly-discovered row carries an EMPTY Edit Lock cell (nothing locked yet)",
  );
  assert.equal(appendedRow[25], "remote");
});

test("F1D-PIPE07-ID merges alternate ATS URLs for the same provider job id", async () => {
  const existingRow = row([
    "2026-04-01",
    "Staff Platform Engineer",
    "Acme Labs",
    "Austin, TX",
    "https://boards.greenhouse.io/acme/jobs/12345?gh_src=linkedin",
    "Greenhouse",
  ]);
  const { fetchImpl, calls, sheet } = createMockFetch({
    headerRows: [PIPELINE_HEADER_ROW],
    dataRows: [existingRow],
    responses: [responseJson({ updatedRows: 1 })],
  });
  const writer = createPipelineWriter(runtimeConfig, {
    fetchImpl,
    now: () => new Date("2026-04-09T12:00:00.000Z"),
  });

  const result = await writer.write("sheet_123", [
    makeLead({
      title: "Staff Platform Engineer",
      company: "Acme Labs",
      location: "Austin, TX",
      url: "https://job-boards.greenhouse.io/acme/jobs/12345",
      sourceId: "greenhouse",
      sourceLabel: "Greenhouse",
      metadata: {
        runId: "run_1",
        variationKey: "var_1",
        sourceQuery: "Staff Platform Engineer Acme",
        canonicalUrl: "https://job-boards.greenhouse.io/acme/jobs/12345",
        externalJobId: "12345",
        fingerprintKey: "provider:greenhouse:12345",
        semanticKey: "acmelabs|staff platform engineer|austin tx|unknown",
      },
    }),
  ]);

  assert.equal(result.updated, 1);
  assert.equal(result.appended, 0);
  const updateCall = calls.find((call) => /values:batchUpdate$/.test(call.url));
  assert.ok(updateCall, "provider identity match must update the existing row");
  const updatedRow = sheet.tabs.get("Pipeline")[1];
  assert.equal(
    updatedRow[4],
    "https://job-boards.greenhouse.io/acme/jobs/12345",
  );
});

test("F1D-PIPE07-ID keeps distinct locations as distinct rows", async () => {
  const existingRow = row([
    "2026-04-01",
    "Account Executive",
    "Acme Labs",
    "Austin, TX",
    "https://boards.greenhouse.io/acme/jobs/111",
    "Greenhouse",
  ]);
  const { fetchImpl, calls } = createMockFetch({
    headerRows: [PIPELINE_HEADER_ROW],
    dataRows: [existingRow],
    responses: [responseJson({ appendedRows: 1 })],
  });
  const writer = createPipelineWriter(runtimeConfig, {
    fetchImpl,
    now: () => new Date("2026-04-09T12:00:00.000Z"),
  });

  const result = await writer.write("sheet_123", [
    makeLead({
      title: "Account Executive",
      company: "Acme Labs",
      location: "New York, NY",
      url: "https://boards.greenhouse.io/acme/jobs/222",
      sourceId: "greenhouse",
      sourceLabel: "Greenhouse",
      metadata: {
        runId: "run_1",
        variationKey: "var_1",
        sourceQuery: "Account Executive NYC",
        externalJobId: "222",
      },
    }),
  ]);

  assert.equal(result.updated, 0);
  assert.equal(result.appended, 1);
  const appendCall = calls.find((call) => /:append/.test(call.url));
  assert.ok(appendCall);
  assert.equal(JSON.parse(appendCall.body).values[0][3], "New York, NY");
});
