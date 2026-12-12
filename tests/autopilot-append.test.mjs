/* autopilot-w1-train-B7 (WAVE5 section 3): the same night's prepare run sees the roles the search just added.
   The Mac app's timer posts the worker's `writtenRows` to POST /api/workflow/autopilot/candidates/append
   (no Origin, timer token required, at most 200 rows), merged into the stored rows by role identity (the
   posting link), never duplicating or overwriting a row already there. The API runs in this process on F1's
   private ports with fake operations and a stand-in PDF check: no browser, no Sheet, no model. */
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import express from "../server/node_modules/express/index.js";
import { registerWorkflowApi } from "../server/workflow-api.mjs";
import { createAutopilotStore } from "../server/autopilot-store.mjs";
import { CEDAR, GROWTH, SHEET, fakeOperations, row } from "./autopilot-fixtures.mjs";

const TIMER = "timer-secret-for-append";
const NIGHT = "night-2026-12-14";

/** @param {number} port */
function portIsFree(port) {
  return new Promise((done) => {
    const probe = createServer();
    probe.once("error", () => done(false));
    probe.listen(port, "127.0.0.1", () => probe.close(() => done(true)));
  });
}

async function pickPort() {
  for (let round = 0; round < 40; round += 1) {
    for (let port = 19524; port <= 19527; port += 1) if (await portIsFree(port)) return port;
    await sleep(500);
  }
  throw new Error("no free port in 19524-19527");
}

/** @param {import("node:test").TestContext} t */
async function startApi(t) {
  const directory = await mkdtemp(join(tmpdir(), "jobbored-append-"));
  const port = await pickPort();
  const app = express();
  app.use(express.json());
  const service = await registerWorkflowApi(app, {
    env: { JOBBORED_WORKFLOW: "1", JOBBORED_WORKFLOW_DIR: directory, JOBBORED_AUTOPILOT_TOKEN: TIMER }, host: "127.0.0.1", port,
    operations: /** @type {any} */ (fakeOperations()),
    autopilot: { intervalMs: 0, log: () => {}, probePdf: async () => ({ ok: true, browser: { name: "Test Chromium", source: "playwright" } }) },
  });
  const server = app.listen(port, "127.0.0.1");
  await new Promise((done) => server.once("listening", done));
  t.after(async () => {
    await new Promise((done) => server.close(done));
    service?.close();
    await rm(directory, { recursive: true, force: true });
  });
  const base = `http://127.0.0.1:${port}/api/workflow/autopilot`;
  /** @param {string} path @param {{ method?: string, body?: unknown, headers?: Record<string, string> }} [options] */
  const call = async (path, { method = "GET", body, headers = {} } = {}) => {
    const response = await fetch(`${base}${path}`, {
      method, headers: { ...(body ? { "content-type": "application/json" } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined,
    });
    const text = await response.text();
    return { status: response.status, body: text ? JSON.parse(text) : null };
  };
  /* A second reader on the same state folder, to look at the stored rows. */
  const stored = () => {
    const reader = createAutopilotStore(directory);
    try { return reader.candidates(SHEET); } finally { reader.close(); }
  };
  return { call, stored, service: /** @type {any} */ (service) };
}

/** A row as the worker wrote it to the Sheet (NIGHTLY-SEARCH-CONTRACT r4). @param {string} roleId @param {Record<string, unknown>} [extra] */
function written(roleId, extra = {}) {
  const base = row(roleId);
  return {
    title: base.title, company: base.company, link: base.url, location: base.location, source: "Nightly search",
    salary: "", fitScore: 9, status: "New", dateFound: "2026-12-14", summary: "", ...extra,
  };
}

const timer = { "x-jobbored-autopilot-token": TIMER };

test("autopilot-w1-train-B7: rows appended after the search are chosen by the same night's prepare run", async (t) => {
  const { call, service } = await startApi(t);
  await call("/settings", { method: "PUT", body: { nightly: true } });
  /* The page last sent only Cedar; the night's search then wrote Growth to the Sheet. */
  assert.equal((await call("/candidates", { method: "PUT", body: { sheetId: SHEET, rows: [row(CEDAR, { fitScore: 8 })] } })).status, 200);
  const appended = await call("/candidates/append", { method: "POST", body: { sheetId: SHEET, rows: [written(GROWTH)] }, headers: timer });
  assert.equal(appended.status, 200, JSON.stringify(appended.body));
  assert.deepEqual(appended.body, { appended: 1, kept: 0 });
  const started = await call("/runs", { method: "POST", body: { trigger: "nightly", slotKey: NIGHT, sheetId: SHEET }, headers: timer });
  assert.equal(started.status, 201, JSON.stringify(started.body));
  const chosen = service.autopilot.detail(NIGHT).roles.map((/** @type {any} */ entry) => entry.roleId);
  assert.ok(chosen.includes(GROWTH), `the role the search added is prepared the same night: ${chosen.join(", ")}`);
  assert.ok(chosen.includes(CEDAR));
});

test("autopilot-w1-train-B7: append refuses a page origin and a missing or wrong token, and caps the rows", async (t) => {
  const { call } = await startApi(t);
  await call("/candidates", { method: "PUT", body: { sheetId: SHEET, rows: [row(CEDAR)] } });
  const body = { sheetId: SHEET, rows: [written(GROWTH)] };
  assert.equal((await call("/candidates/append", { method: "POST", body, headers: { ...timer, origin: "http://127.0.0.1:8080" } })).status, 403, "a page, even JobBored's own, cannot append");
  assert.equal((await call("/candidates/append", { method: "POST", body })).status, 403, "no token");
  assert.equal((await call("/candidates/append", { method: "POST", body, headers: { "x-jobbored-autopilot-token": "wrong" } })).status, 403, "wrong token");
  const tooMany = Array.from({ length: 201 }, (_, index) => written(`posting:https://example.invalid/jobs/n-${index}`));
  assert.equal((await call("/candidates/append", { method: "POST", body: { sheetId: SHEET, rows: tooMany }, headers: timer })).status, 400);
});

test("autopilot-w1-train-B7: a row already stored is neither duplicated nor overwritten", async (t) => {
  const { call, stored } = await startApi(t);
  await call("/candidates", { method: "PUT", body: { sheetId: SHEET, rows: [row(CEDAR, { fitScore: 8, stage: "Researching" })] } });
  /* The same posting with a tracking parameter is the same role. */
  const rows = [written(CEDAR, { title: "Renamed by the search", fitScore: 2, link: `${row(CEDAR).url}?utm_source=nightly` }), written(GROWTH), written(GROWTH)];
  const first = await call("/candidates/append", { method: "POST", body: { sheetId: SHEET, rows }, headers: timer });
  assert.deepEqual(first.body, { appended: 1, kept: 1 });
  const again = await call("/candidates/append", { method: "POST", body: { sheetId: SHEET, rows }, headers: timer });
  assert.deepEqual(again.body, { appended: 0, kept: 2 });
  const list = stored();
  assert.equal(list.length, 2, JSON.stringify(list));
  const cedar = list.find((/** @type {any} */ entry) => entry.roleId === CEDAR);
  assert.equal(cedar.title, "Revenue Operations Lead", "the stored title is not overwritten");
  assert.equal(cedar.fitScore, 8);
  assert.equal(cedar.stage, "Researching");
  const growth = list.find((/** @type {any} */ entry) => entry.roleId === GROWTH);
  assert.equal(growth.title, "Growth Analyst");
  assert.equal(growth.stage, "New");
  assert.equal(growth.fitScore, 9);
});
