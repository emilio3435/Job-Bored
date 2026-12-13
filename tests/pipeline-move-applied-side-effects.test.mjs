/**
 * PIPE-04: a confirmed Applied transition must reuse the canonical side-effect
 * table so Status M, Applied Date N, and Follow-up P share one batch request.
 * Mutation check: a direct Pipeline!M PUT, a second request, or a flowing-writes
 * row re-resolution makes this test fail.
 */
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { it } from "node:test";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const sheetsSource = readFileSync(join(repoRoot, "sheets-writeback.js"), "utf8");
const submissionPath = join(repoRoot, "submission-flow.js");

class TestCustomEvent {
  constructor(type, options = {}) {
    this.type = type;
    this.detail = options.detail;
  }
}

class FixedDate extends Date {
  constructor(value) {
    super(value === undefined ? "2026-08-31T12:00:00.000Z" : value);
  }

  static now() {
    return new FixedDate().getTime();
  }
}

function createEventTarget(events) {
  return {
    addEventListener() {},
    dispatchEvent(event) {
      events.push({ type: event.type, detail: { ...event.detail } });
      return true;
    },
  };
}

it("PIPE-04 writes M+N+P once through sheets-writeback side effects", async () => {
  const fetchCalls = [];
  const events = [];
  const jobs = [{
    _rawIndex: 5,
    title: "Infrastructure Engineer",
    status: "Researching",
    appliedDate: null,
    followUpDate: null,
  }];
  const documentTarget = createEventTarget(events);
  const windowTarget = createEventTarget(events);
  const host = {
    clearSessionAuthState() {},
    getAccessToken: () => "test-token",
    getActiveSheetId: () => "sheet-123",
    getPipelineData: () => jobs,
    getSheetId: () => "sheet-123",
    refreshAccessTokenSilently: async () => false,
    renderBrief() {},
    renderPipeline() {},
    renderStats() {},
    showSheetAccessGate() {},
    showToast() { return () => {}; },
  };
  windowTarget.JobBoredApp = { core: { host } };
  windowTarget.JobBoredA11y = {
    dialog: {
      confirm: async () => ({
        confirmed: true,
        values: {
          appliedDate: "2026-08-31",
          source: "Company portal",
          receiptNote: "Checklist complete",
          followUpDate: "2026-09-07",
        },
      }),
    },
    toast: () => () => {},
  };

  const context = {
    CustomEvent: TestCustomEvent,
    Date: FixedDate,
    Object,
    Promise,
    String,
    console,
    document: documentTarget,
    encodeURIComponent,
    fetch: async (url, options = {}) => {
      fetchCalls.push({ url, options });
      // HOLES A4 / W1-S0: the guarded write reads the Pipeline tab first;
      // row 7 still holds this (link-less) job and nothing else claims it,
      // so the write proceeds, and the write's reply shows row 7 after it.
      const sheetRows = [[], [], [], [], [], [], ["", "Infrastructure Engineer"]];
      if (!options.method || options.method === "GET") {
        return { ok: true, status: 200, json: async () => ({ values: sheetRows }) };
      }
      const sent = JSON.parse(options.body || "{}");
      return {
        ok: true,
        status: 200,
        json: async () => ({
          responses: (sent.data || []).map((entry) => ({ updatedData: { range: entry.range, values: [sheetRows[6]] } })),
        }),
      };
    },
    setTimeout(callback) {
      callback();
      return 1;
    },
    window: windowTarget,
  };
  vm.runInNewContext(sheetsSource, context, { filename: "sheets-writeback.js" });
  if (existsSync(submissionPath)) {
    vm.runInNewContext(readFileSync(submissionPath, "utf8"), context, {
      filename: "submission-flow.js",
    });
  }
  assert.ok(
    windowTarget.JobBoredSubmission,
    "PIPE-04: submission adapter must delegate into sheets-writeback",
  );

  const result = await windowTarget.JobBoredSubmission.confirmApplied(0, {
    fromStage: "Researching",
  });

  assert.equal(result.confirmed, true);
  const writes = fetchCalls.filter((call) => call.options.method && call.options.method !== "GET");
  assert.equal(writes.length, 1, "confirmed Applied must use one write request");
  assert.equal(writes[0].options.method, "POST");
  assert.match(writes[0].url, /\/values:batchUpdate$/);
  const body = JSON.parse(writes[0].options.body);
  // D11: the same single batch now also carries the "Applied via …" audit
  // note in O — the evidence the dialog collected must reach the Sheet.
  // W1-S0: the batch writes row 7 as one row range; null cells are skipped.
  assert.deepEqual(body.data.map((entry) => entry.range), ["Pipeline!A7:Z7"]);
  assert.equal(body.includeValuesInResponse, true);
  const written = {};
  body.data[0].values[0].forEach((value, i) => {
    if (value !== null) written[String.fromCharCode(65 + i) + "7"] = value;
  });
  assert.deepEqual(written, {
    M7: "Applied",
    N7: "2026-08-31",
    O7: "[2026-08-31] Applied via Company portal · receipt: Checklist complete",
    P7: "2026-09-07",
  });
  assert.equal(jobs[0].status, "Applied");
  assert.equal(jobs[0].appliedDate, "2026-08-31");
  assert.equal(jobs[0].followUpDate, "2026-09-07");
  assert.equal(
    jobs[0].notes,
    "[2026-08-31] Applied via Company portal · receipt: Checklist complete",
  );
  assert.ok(events.some((event) =>
    event.type === "jb:write:succeeded" &&
    event.detail.kind === "pipeline:move"
  ));
});
