/* W1-SRV-A: the inbox and Autopilot routes. They mount only with the workflow, answer only JobBored's own pages
   on this Mac (Sol F3: even when the shared CORS policy admits a configured remote origin or "*"), run under the
   fixture preview (Sol F4), and keep the owner's skips across a restart. The real API is started as a child on
   this slice's private ports with a throwaway HOME. */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { request } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import express from "../server/node_modules/express/index.js";
import { registerWorkflowApi } from "../server/workflow-api.mjs";
import { privateOriginAllowed } from "../server/autopilot-api.mjs";
import { GROWTH, CEDAR, HARBOR, SHEET, fakeOperations, row, waitFor, listenOnFreePort } from "./autopilot-fixtures.mjs";

const repoRoot = resolve(fileURLToPath(new URL("..", import.meta.url)));
const FOREIGN = "https://foreign.example";
const STARTUP_BUDGET_MS = Number(process.env.JOBBORED_TEST_STARTUP_MS) || 90_000;

/** @param {number} port */
function portIsFree(port) {
  return new Promise((done) => {
    const probe = createServer();
    probe.once("error", () => done(false));
    probe.listen(port, "127.0.0.1", () => probe.close(() => done(true)));
  });
}

/* This slice's private port band. A busy port belongs to another lane: wait, never take it. */
async function pickPort() {
  for (let round = 0; round < 40; round += 1) {
    for (let port = 19530; port <= 19539; port += 1) if (await portIsFree(port)) return port;
    await sleep(500);
  }
  throw new Error("no free port in 19530-19539");
}

/**
 * Start server/index.mjs as a child with a throwaway home. Only this child is ever stopped, by its own handle.
 * @param {import("node:test").TestContext} t @param {Record<string, string>} extraEnv
 */
async function startApi(t, extraEnv) {
  const port = await pickPort();
  const home = await mkdtemp(join(tmpdir(), "jobbored-inbox-api-"));
  let stderr = "";
  const child = spawn(process.execPath, ["index.mjs"], {
    cwd: join(repoRoot, "server"),
    env: {
      PATH: process.env.PATH ?? "", PORT: String(port), LISTEN_HOST: "127.0.0.1", HOME: home, USERPROFILE: home,
      JOBBORED_HOME: join(home, ".jobbored"), JOBBORED_PROFILE_PATH: join(home, "profile.json"),
      HERMES_APPLICATIONS_ROOT: join(home, "applications"), ATS_GEMINI_API_KEY: "", GEMINI_API_KEY: "",
      ...extraEnv.JOBBORED_WORKFLOW ? { JOBBORED_WORKFLOW_DIR: join(home, "workflow") } : {},
      ...extraEnv,
    },
    stdio: ["ignore", "ignore", "pipe"],
  });
  child.stderr.on("data", (chunk) => { stderr += String(chunk); });
  t.after(async () => {
    if (child.exitCode === null) {
      child.kill();
      await new Promise((done) => child.once("exit", done));
    }
    await rm(home, { recursive: true, force: true });
  });
  const base = `http://127.0.0.1:${port}`;
  /* A wall-clock budget, not a try count: on a loaded host or CI runner a cold start of index.mjs can take
     well over 15 s, and the old 100-try loop failed healthy children. Each probe is bounded so a stalled
     socket cannot eat the whole budget. */
  const deadline = Date.now() + STARTUP_BUDGET_MS;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) break;
    const response = await fetch(`${base}/health`, { signal: AbortSignal.timeout(3000) }).catch(() => null);
    if (response?.ok) return { base, port };
    await sleep(150);
  }
  throw new Error(`The API did not start within ${STARTUP_BUDGET_MS} ms (exit ${child.exitCode}): ${stderr.slice(-800)}`);
}

/** @param {string} url @param {{ method?: string, origin?: string, body?: unknown, headers?: Record<string, string> }} [options] */
async function call(url, { method = "GET", origin, body, headers = {} } = {}) {
  const response = await fetch(url, {
    method,
    headers: { ...(origin ? { origin } : {}), ...(body ? { "content-type": "application/json" } : {}), ...headers },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : null, allowOrigin: response.headers.get("access-control-allow-origin") };
}

/** Every new route once, with a body where it needs one. @param {string} base */
const privateRoutes = (base) => [
  { url: `${base}/api/workflow/inbox?sheetId=${SHEET}` },
  { url: `${base}/api/workflow/inbox/decisions`, method: "POST", body: { sheetId: SHEET, itemId: `application:${GROWTH}`, decision: "skipped" } },
  { url: `${base}/api/workflow/autopilot/candidates`, method: "PUT", body: { sheetId: SHEET, rows: [row(GROWTH)] } },
  { url: `${base}/api/workflow/autopilot/runs` },
  { url: `${base}/api/workflow/autopilot/runs/manual-1` },
  { url: `${base}/api/workflow/autopilot/runs`, method: "POST", body: { trigger: "manual", sheetId: SHEET } },
  { url: `${base}/api/workflow/autopilot/runs/manual-1/stop`, method: "POST" },
  { url: `${base}/api/workflow/autopilot/settings` },
  { url: `${base}/api/workflow/autopilot/settings`, method: "PUT", body: { maxRoles: 3 } },
  { url: `${base}/api/workflow/autopilot/health` },
  { url: `${base}/api/workflow/preferences`, method: "PUT", body: { template: "folio", chosenAt: "2026-12-10T10:00:00.000Z" } },
  { url: `${base}/api/workflow/autopilot/health/probe`, method: "POST" },
];

test("the origin rule: only loopback pages, never a remote origin, '*' or a malformed one", () => {
  for (const origin of [undefined, "", "http://localhost:8080", "http://127.0.0.1:19531", "http://[::1]:8080"]) assert.equal(privateOriginAllowed(origin), true, String(origin));
  for (const origin of [FOREIGN, "*", "null", "http://localhost.evil.example", "http://127.0.0.1.nip.io:8080", "file://", "http://localhost:8080/"]) {
    assert.equal(privateOriginAllowed(origin), false, origin);
  }
});

test("routes are absent when the workflow is off", async (t) => {
  const { base } = await startApi(t, {});
  assert.equal((await call(`${base}/api/workflow/inbox?sheetId=${SHEET}`)).status, 404);
  assert.equal((await call(`${base}/api/workflow/autopilot/health`)).status, 404);
});

test("default origins: a foreign Host or Origin is refused on every new route; the page's own origin and the app's timer are let in", async (t) => {
  const { base, port } = await startApi(t, { JOBBORED_WORKFLOW: "1" });
  for (const route of privateRoutes(base)) {
    const refused = await call(route.url, { ...route, origin: FOREIGN });
    assert.equal(refused.status, 403, `${route.method ?? "GET"} ${route.url}`);
    assert.equal(refused.allowOrigin, null);
    const hostStatus = await new Promise((done) => {
      const url = new URL(route.url);
      const req = request({ host: "127.0.0.1", port, path: `${url.pathname}${url.search}`, method: route.method ?? "GET", headers: { host: `evil.example:${port}`, "content-type": "application/json" } }, (res) => {
        res.resume();
        done(res.statusCode);
      });
      req.end(route.body ? JSON.stringify(route.body) : undefined);
    });
    assert.equal(hostStatus, 403, `foreign Host on ${route.url}`);
  }
  const own = await call(`${base}/api/workflow/autopilot/health`, { origin: `http://127.0.0.1:${port}` });
  assert.equal(own.status, 200);
  assert.equal(own.body.contract, "job-bored-autopilot.v1");
  assert.equal(own.body.nightly, false, "nightly work is off until the owner turns it on");
  const timer = await call(`${base}/api/workflow/autopilot/runs`, { method: "POST", body: { trigger: "nightly", slotKey: "night-2026-12-11" } });
  assert.deepEqual(timer.body.skipped, "off");
});

for (const [label, configured] of [["an explicit remote origin", `${FOREIGN},http://localhost:19999`], ["a wildcard", "*"]]) {
  test(`with ${label} configured, the new routes still refuse a remote page`, async (t) => {
    const { base } = await startApi(t, { JOBBORED_WORKFLOW: "1", COMMAND_CENTER_ALLOWED_ORIGINS: configured });
    const control = await call(`${base}/api/workflow/health`, { origin: FOREIGN });
    assert.equal(control.status, 200, "the shared policy admits this origin, so the refusal below is the new routes' own rule");
    for (const route of privateRoutes(base)) {
      const refused = await call(route.url, { ...route, origin: FOREIGN });
      assert.equal(refused.status, 403, `${route.method ?? "GET"} ${route.url}`);
      assert.equal(refused.body.code, "origin_not_allowed");
      assert.equal(refused.allowOrigin, null, "the refusal is not readable by the remote page");
    }
    const runs = await call(`${base}/api/workflow/autopilot/runs`, { origin: FOREIGN });
    assert.equal(runs.status, 403, "the run history is not readable by a remote page");
    if (configured !== "*") {
      /* W1 B5: a page names the Sheet whose runs it reads. */
      const local = await call(`${base}/api/workflow/autopilot/runs?sheetId=${SHEET}`, { origin: "http://localhost:19999" });
      assert.equal(local.status, 200);
      assert.deepEqual(local.body.runs, []);
    }
    const nightly = await call(`${base}/api/workflow/autopilot/runs`, { method: "POST", origin: "http://localhost:19999", body: { trigger: "nightly", slotKey: "night-2026-12-11" } });
    assert.equal(nightly.status, 403, "a page can never claim a night");
  });
}

test("under the fixture preview a manual run succeeds, and an unrelated route stays blocked", async (t) => {
  const { base } = await startApi(t, { JOBBORED_WORKFLOW: "1", JOBBORED_PREVIEW: "1" });
  const stored = await call(`${base}/api/workflow/autopilot/candidates`, {
    method: "PUT", body: { sheetId: SHEET, rows: [row(GROWTH, { fitScore: 9.1 }), row(CEDAR, { fitScore: 8.4 }), row(HARBOR, { fitScore: 7.7, stage: "Researching" })] },
  });
  assert.equal(stored.status, 200);
  assert.equal(stored.body.stored, 3);
  const started = await call(`${base}/api/workflow/autopilot/runs`, { method: "POST", body: { trigger: "manual", sheetId: SHEET } });
  assert.equal(started.status, 201, JSON.stringify(started.body));
  let detail;
  for (let index = 0; index < 120; index += 1) {
    detail = (await call(`${base}/api/workflow/autopilot/runs/${started.body.run.id}`)).body;
    if (detail.run.state !== "running") break;
    await sleep(250);
  }
  assert.equal(detail.run.state, "finished", JSON.stringify(detail));
  const outcomes = Object.fromEntries(detail.roles.map((entry) => [entry.roleId, entry.outcome]));
  assert.deepEqual(outcomes, { [GROWTH]: "researched", [CEDAR]: "needs_you", [HARBOR]: "needs_you" });
  const inbox = await call(`${base}/api/workflow/inbox?sheetId=${SHEET}`);
  const growth = inbox.body.items.find((item) => item.roleId === GROWTH);
  assert.equal(growth.phase, "researched");
  assert.equal(growth.origin, "overnight");
  assert.equal(inbox.body.run.last.id, started.body.run.id);
  const blocked = await call(`${base}/api/scrape-job`, { method: "POST", body: { url: "https://example.invalid/jobs/preview-growth-analyst" } });
  assert.equal(blocked.status, 404);
  assert.equal(blocked.body.code, "preview_fixture_only");
});

/** In-process API on a private port, so a restart is a close and a fresh mount on the same folder. */
async function startInProcess(t, directory, env = {}) {
  const app = express();
  app.use(express.json());
  /* Listen first on a port the system picks, then mount the API with it (WAVE7 item 6: no probe-then-listen race). */
  const { server, port } = await listenOnFreePort(app);
  const service = await registerWorkflowApi(app, {
    env: { JOBBORED_WORKFLOW: "1", JOBBORED_WORKFLOW_DIR: directory, ...env }, host: "127.0.0.1", port,
    operations: /** @type {any} */ (fakeOperations()),
    /* A stand-in PDF check: no browser is launched by this test. */
    autopilot: { intervalMs: 10, log: () => {}, probePdf: async () => ({ ok: true, browser: { name: "Test Chromium", source: "playwright" } }) },
  });
  let open = true;
  const stop = async () => {
    if (!open) return;
    open = false;
    await new Promise((done) => server.close(done));
    service?.close();
  };
  t.after(stop);
  return { base: `http://127.0.0.1:${port}`, service, stop };
}

test("registerWorkflowApi mounts nothing when the workflow is off", async () => {
  const app = express();
  assert.equal(await registerWorkflowApi(app, { env: {}, host: "127.0.0.1", port: 1 }), null);
});

test("a skip survives a restart and 'restored' removes it; the inbox lists work the run prepared", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "jobbored-inbox-decisions-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  let api = await startInProcess(t, directory);
  await call(`${api.base}/api/workflow/autopilot/candidates`, { method: "PUT", body: { sheetId: SHEET, rows: [row(GROWTH, { fitScore: 9 })] } });
  const started = await call(`${api.base}/api/workflow/autopilot/runs`, { method: "POST", body: { trigger: "manual", sheetId: SHEET } });
  await waitFor(() => api.service.autopilot.active() === null, 500);
  assert.equal(api.service.autopilot.detail(started.body.run.id).roles[0].outcome, "ready", "the run drafted and checked it");
  const before = await call(`${api.base}/api/workflow/inbox?sheetId=${SHEET}`);
  assert.equal(before.body.contract, "job-bored-inbox.v1");
  assert.equal(before.body.items[0].state, "ready");
  const itemId = `application:${GROWTH}`;
  const skipped = await call(`${api.base}/api/workflow/inbox/decisions`, { method: "POST", body: { sheetId: SHEET, itemId, decision: "skipped" } });
  assert.equal(skipped.body.decision.decision, "skipped");
  await api.stop();
  api = await startInProcess(t, directory);
  const after = await call(`${api.base}/api/workflow/inbox?sheetId=${SHEET}`);
  assert.equal(after.body.items[0].state, "skipped", "the skip survived the restart");
  const restored = await call(`${api.base}/api/workflow/inbox/decisions`, { method: "POST", body: { sheetId: SHEET, itemId, decision: "restored" } });
  assert.equal(restored.body.decision, null);
  assert.equal((await call(`${api.base}/api/workflow/inbox?sheetId=${SHEET}`)).body.items[0].state, "ready");
  for (const bad of [{ itemId: "follow-up:x", decision: "skipped" }, { itemId, decision: "delete" }, { itemId, decision: "approved" }]) {
    assert.equal((await call(`${api.base}/api/workflow/inbox/decisions`, { method: "POST", body: { sheetId: SHEET, ...bad } })).status, 400, JSON.stringify(bad));
  }
  assert.equal((await call(`${api.base}/api/workflow/autopilot/settings`, { method: "PUT", body: { maxRoles: 99 } })).status, 400);
  // W1-S6: the Mac app's nightly search reads the Sheet from the API's settings, never from the page.
  assert.equal((await call(`${api.base}/api/workflow/autopilot/settings`)).body.sheetId, SHEET);
  assert.equal((await call(`${api.base}/api/workflow/autopilot/runs?limit=3`)).body.runs.length, 1);
  const health = await call(`${api.base}/api/workflow/autopilot/health`);
  assert.equal(health.body.evidence, "ok");
  assert.equal(health.body.pdfEngine, "unchecked", "the restarted API has not checked the PDF browser yet");
  const ignored = await call(`${api.base}/api/workflow/autopilot/health?probe=1`);
  assert.equal(ignored.body.pdfEngine, "unchecked", "a plain GET ignores ?probe=1");
  const probed = await call(`${api.base}/api/workflow/autopilot/health/probe`, { method: "POST" });
  assert.equal(probed.body.pdfEngine, "ok");
  assert.deepEqual(probed.body.pdfBrowser, { name: "Test Chromium", source: "playwright" });
  assert.equal(health.body.drafting, true);
  assert.ok(health.body.candidatesAt);
});

test("with a timer token configured, the nightly claim needs it", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "jobbored-inbox-token-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const api = await startInProcess(t, directory, { JOBBORED_AUTOPILOT_TOKEN: "timer-secret" });
  const body = { trigger: "nightly", slotKey: "night-2026-12-11" };
  assert.equal((await call(`${api.base}/api/workflow/autopilot/runs`, { method: "POST", body })).status, 403);
  assert.equal((await call(`${api.base}/api/workflow/autopilot/runs`, { method: "POST", body, headers: { "x-jobbored-autopilot-token": "wrong" } })).status, 403);
  const ok = await call(`${api.base}/api/workflow/autopilot/runs`, { method: "POST", body, headers: { "x-jobbored-autopilot-token": "timer-secret" } });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.skipped, "off");
});
