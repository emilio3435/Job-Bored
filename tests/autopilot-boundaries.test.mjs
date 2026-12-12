/* W1-SRV-A, defect W1-3: the unattended run makes no paid model call, no Sheet request and no third-party
   lookup. Proved by behaviour: a full night through the real API and real research with `fetch` replaced, which
   fails on any host other than the sample employer. A second test pins `directSource: true` in research, the
   switch that keeps the SerpApi and Gemini lanes of the scraper shut. */
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import express from "../server/node_modules/express/index.js";
import { registerWorkflowApi } from "../server/workflow-api.mjs";
import { buildRoleDossier } from "../server/role-dossier.mjs";
import { fetchWorkflowPreview } from "../server/workflow-preview-fixture.mjs";
import { RUN_ACTION_TYPES } from "../server/autopilot-plan.mjs";
import { CEDAR, GROWTH, SHEET, row, runToEnd, setupRun } from "./autopilot-fixtures.mjs";

const SAMPLE_EMPLOYER = "example.invalid";
const BLOCKED_PATH = "/jobs/blocked-role";
const BLOCKED = `posting:https://${SAMPLE_EMPLOYER}${BLOCKED_PATH}`;
const PAID_AND_THIRD_PARTY_KEYS = {
  GEMINI_API_KEY: "test-not-a-key", ATS_GEMINI_API_KEY: "test-not-a-key", SERPAPI_API_KEY: "test-not-a-key",
  OPENAI_API_KEY: "test-not-a-key", ANTHROPIC_API_KEY: "test-not-a-key",
};

/** @param {number} port */
function portIsFree(port) {
  return new Promise((resolve) => {
    const probe = createServer();
    probe.once("error", () => resolve(false));
    probe.listen(port, "127.0.0.1", () => probe.close(() => resolve(true)));
  });
}

/* This slice's private port band. A busy port belongs to another lane: wait, never take it. */
async function pickPort() {
  for (let round = 0; round < 20; round += 1) {
    for (let port = 19530; port <= 19539; port += 1) if (await portIsFree(port)) return port;
    await sleep(500);
  }
  throw new Error("no free port in 19530-19539");
}

/**
 * Replace the global fetch: the sample employer answers from the offline fixture; any other host is recorded
 * and refused. Keys for every paid lane are set, so a lane that is not shut would try to call out.
 * @param {import("node:test").TestContext} t
 */
function fenceNetwork(t) {
  const original = globalThis.fetch;
  const saved = Object.fromEntries(Object.keys(PAID_AND_THIRD_PARTY_KEYS).map((key) => [key, process.env[key]]));
  Object.assign(process.env, PAID_AND_THIRD_PARTY_KEYS);
  /** @type {string[]} */
  const employer = [];
  /** @type {string[]} */
  const foreign = [];
  globalThis.fetch = /** @type {typeof fetch} */ (async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.hostname === SAMPLE_EMPLOYER) {
      employer.push(`${init?.method ?? "GET"} ${url.pathname}`);
      /* A page that refuses robots is when a scrape not pinned to the employer falls back to paid lanes. */
      if (url.pathname === BLOCKED_PATH) return new Response("Forbidden", { status: 403, headers: { "content-type": "text/html" } });
      return fetchWorkflowPreview(url, init);
    }
    foreign.push(url.href);
    throw new Error(`Blocked by the test fence: ${url.hostname}`);
  });
  t.after(() => {
    globalThis.fetch = original;
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  return { employer, foreign, loopback: original };
}

test("no autopilot module imports a model client, the legacy drafter or the Sheets writer", async () => {
  const files = ["autopilot.mjs", "autopilot-plan.mjs", "autopilot-store.mjs", "autopilot-api.mjs", "inbox-model.mjs"];
  for (const file of files) {
    const source = await readFile(new URL(`../server/${file}`, import.meta.url), "utf8");
    const imports = [...source.matchAll(/from\s+"([^"]+)"/g)].map((match) => match[1]);
    for (const banned of ["llm-config", "materials-drafter", "materials-pipeline", "materials-outreach", "sheets", "gemini", "openai", "anthropic"]) {
      assert.ok(!imports.some((name) => name.includes(banned)), `${file} imports ${banned}`);
    }
    assert.doesNotMatch(source, /\/api\/applications/, `${file} calls the legacy applications route`);
  }
});

test("the run sends only prepare: never approval, receipt, recorded, transition, dismiss, decision, answers or cancelApplying", async (t) => {
  const fixture = await setupRun(t);
  /** @type {string[]} */
  const sent = [];
  const act = fixture.service.act;
  fixture.service.act = async (/** @type {any} */ body) => {
    sent.push(body.type);
    return act(body);
  };
  fixture.store.replaceCandidates(SHEET, [row(GROWTH, { fitScore: 9 }), row(CEDAR)], new Date().toISOString());
  const runId = fixture.autopilot.start({ trigger: "manual", sheetId: SHEET }).body.run.id;
  await runToEnd(fixture, runId);
  assert.ok(sent.length >= 2);
  assert.deepEqual([...new Set(sent)], ["prepare"]);
  assert.deepEqual([...RUN_ACTION_TYPES], ["prepare", "draft", "applying"]);
});

test("a full fake night through the real API and real research reaches only the sample employer", async (t) => {
  const net = fenceNetwork(t);
  const directory = await mkdtemp(join(tmpdir(), "jobbored-autopilot-night-"));
  const env = {
    JOBBORED_WORKFLOW: "1", JOBBORED_WORKFLOW_DIR: join(directory, "workflow"), JOBBORED_HOME: join(directory, "home"),
  };
  const port = await pickPort();
  const app = express();
  app.use(express.json({ limit: "2mb" }));
  const service = await registerWorkflowApi(app, { env, host: "127.0.0.1", port, autopilot: { intervalMs: 15, log: () => {} } });
  assert.ok(service);
  const server = app.listen(port, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    service.close();
    await rm(directory, { recursive: true, force: true });
  });
  const base = `http://127.0.0.1:${port}/api/workflow/autopilot`;
  /** @param {string} path @param {string} method @param {unknown} [body] */
  const call = async (path, method = "GET", body = undefined) => {
    const response = await net.loopback(`${base}${path}`, {
      method, headers: body ? { "content-type": "application/json" } : {}, body: body ? JSON.stringify(body) : undefined,
    });
    return { status: response.status, body: await response.json() };
  };
  const linkedIn = "posting:https://www.linkedin.com/jobs/view/42";
  assert.equal((await call("/candidates", "PUT", {
    sheetId: SHEET, rows: [row(GROWTH, { fitScore: 9.1 }), row(CEDAR, { fitScore: 8.4 }), row(BLOCKED, { fitScore: 8 }), row(linkedIn, { url: linkedIn.slice(8), fitScore: 9.9 })],
  })).status, 200);
  assert.equal((await call("/settings", "PUT", { nightly: true })).body.settings.nightly, true);
  const started = await call("/runs", "POST", { trigger: "nightly", slotKey: "night-2026-12-11" });
  assert.equal(started.status, 201, JSON.stringify(started.body));
  let detail;
  for (let index = 0; index < 400; index += 1) {
    detail = (await call(`/runs/${started.body.run.id}`)).body;
    if (detail.run.state !== "running") break;
    await sleep(15);
  }
  assert.equal(detail.run.state, "finished", JSON.stringify(detail));
  const outcomes = Object.fromEntries(detail.roles.map((entry) => [entry.roleId, entry.outcome]));
  assert.deepEqual(outcomes, { [GROWTH]: "researched", [CEDAR]: "needs_you", [BLOCKED]: "needs_you" });

  assert.deepEqual(net.foreign, [], "no request left for any host but the sample employer (no model, no SerpApi, no Sheets, no logos)");
  assert.ok(net.employer.length >= 2, "the run really read the sample employer's postings");
  assert.ok(net.employer.every((line) => line.startsWith("GET ")), "it only read");

  const db = new DatabaseSync(join(env.JOBBORED_WORKFLOW_DIR, "workflow.sqlite"), { readOnly: true });
  const actions = db.prepare("SELECT action_id FROM workflow_actions").all().map((entry) => String(entry.action_id));
  db.close();
  assert.equal(actions.length, 3);
  for (const id of actions) assert.match(id, /^ap\.night-2026-12-11\.[0-9a-f]{16}\.prepare$/);
});

test("research reads the employer only: directSource keeps the SerpApi and Gemini lanes shut", async (t) => {
  const saved = Object.fromEntries(Object.keys(PAID_AND_THIRD_PARTY_KEYS).map((key) => [key, process.env[key]]));
  Object.assign(process.env, PAID_AND_THIRD_PARTY_KEYS);
  t.after(() => {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  /** @type {string[]} */
  const hosts = [];
  /** @type {typeof fetch} */
  const fetchImpl = async (input) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    hosts.push(url.hostname);
    /* A blocked employer page is exactly when a non-direct scrape falls back to SerpApi and Gemini. */
    return new Response("Forbidden", { status: 403, headers: { "content-type": "text/html" } });
  };
  const dossier = await buildRoleDossier({
    role: { title: "Growth Analyst", company: "Northwind Studio", url: "https://careers.northwind.example/jobs/growth-analyst" },
    fetchImpl,
  });
  assert.equal(dossier.status, "blocked");
  assert.ok(hosts.length >= 1);
  assert.deepEqual([...new Set(hosts)], ["careers.northwind.example"], `research reached ${hosts.join(", ")}`);
});
