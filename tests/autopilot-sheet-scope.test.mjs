/* autopilot-w1-train-B5 (server half): a page reads runs, logs and inbox items only for the Sheet it names.
   Another Sheet never receives the previous Sheet's run summary or log. The API runs in this process on F1's
   own loopback port (picked by the system) with fake operations and a stand-in PDF check: no browser, no Sheet, no model. */
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import express from "../server/node_modules/express/index.js";
import { registerWorkflowApi } from "../server/workflow-api.mjs";
import { GROWTH, SHEET, fakeOperations, row, waitFor, listenOnFreePort } from "./autopilot-fixtures.mjs";

const OTHER = "autopilot-other-sheet";

test("autopilot-w1-train-B5: runs, logs and the inbox's run are scoped to the Sheet a page names", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "jobbored-sheet-scope-"));
  const app = express();
  app.use(express.json());
  /* Listen first on a port the system picks (WAVE7 item 6), then mount the API with that port. */
  const { server, port } = await listenOnFreePort(app);
  const service = /** @type {any} */ (await registerWorkflowApi(app, {
    env: { JOBBORED_WORKFLOW: "1", JOBBORED_WORKFLOW_DIR: directory }, host: "127.0.0.1", port,
    operations: /** @type {any} */ (fakeOperations()),
    autopilot: { intervalMs: 10, log: () => {}, probePdf: async () => ({ ok: true, browser: { name: "Test Chromium", source: "playwright" } }) },
  }));
  t.after(async () => {
    await new Promise((done) => server.close(done));
    service?.close();
    await rm(directory, { recursive: true, force: true });
  });
  const page = `http://127.0.0.1:${port}`;
  /** @param {string} path @param {{ method?: string, body?: unknown, origin?: string | null }} [options] */
  const call = async (path, { method = "GET", body, origin = page } = {}) => {
    const response = await fetch(`http://127.0.0.1:${port}/api/workflow${path}`, {
      method,
      headers: { ...(origin ? { origin } : {}), ...(body ? { "content-type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    const text = await response.text();
    return { status: response.status, body: text ? JSON.parse(text) : null };
  };

  await call("/autopilot/candidates", { method: "PUT", body: { sheetId: SHEET, rows: [row(GROWTH, { fitScore: 9 })] } });
  const started = await call("/autopilot/runs", { method: "POST", body: { trigger: "manual", sheetId: SHEET } });
  assert.equal(started.status, 201, JSON.stringify(started.body));
  const runId = started.body.run.id;
  await waitFor(() => service.autopilot.active() === null, 500);

  const own = await call(`/inbox?sheetId=${SHEET}`);
  assert.equal(own.body.run.last?.id, runId, "the Sheet that ran sees its run");
  const other = await call(`/inbox?sheetId=${OTHER}`);
  assert.equal(other.status, 200);
  assert.equal(other.body.run.last, null, "another Sheet does not receive this run's summary");
  assert.equal(other.body.run.active, null);

  assert.equal((await call(`/autopilot/runs?limit=1&sheetId=${SHEET}`)).body.runs[0]?.id, runId);
  assert.deepEqual((await call(`/autopilot/runs?limit=1&sheetId=${OTHER}`)).body.runs, [], "nor its place in the run list");
  assert.equal((await call("/autopilot/runs?limit=1")).status, 400, "a page must name its Sheet");

  assert.equal((await call(`/autopilot/runs/${runId}?sheetId=${SHEET}`)).status, 200);
  const foreign = await call(`/autopilot/runs/${runId}?sheetId=${OTHER}`);
  assert.equal(foreign.status, 404, "nor its log");
  assert.equal(foreign.body.events, undefined);
  assert.equal((await call(`/autopilot/runs/${runId}`)).status, 400, "a page must name its Sheet for a log too");
  assert.equal((await call(`/autopilot/runs/${runId}`, { origin: null })).status, 200, "the Mac app's timer (no Origin) still reads the night it claimed");
});
