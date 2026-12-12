/* Nightly proof (WAVE6 lane P, autopilot-w1-train-B7 end to end): search to prepare with the real pieces.

   Real: the Mac app's timer (desktop/autopilot-timer.mjs), the worker's router, nightly handler, /webhook
   handler, runDiscovery, settings loader and merge (worker-config.json in a temp folder), on-disk run-status
   store and request-scoped Pipeline writer, and this app's workflow API (server/) with its autopilot store.
   Faked: Google (an in-memory Sheets v4 API that also answers the credential probe), the search providers
   (grounded search and the browser session return one careers page and its postings), the posting pages the
   worker preflights, and the prepare run's research and drafting (no model). Nothing leaves loopback: any
   other host the worker asks for fails the test.

   Ports: this lane's private band 20510-20529: API 20510-20513, worker 20514-20518, launch-proof workers
   20519-20523, the supervisor's never-bound dashboard and API 20524-20525 (the worker contract test takes
   20526-20529 through JOBBORED_TEST_WORKER_PORTS). A busy port is waited on, never taken. r5 (worker ba6f0602): the nightly handler passes the run's identity in process
   (trustedRun), GET /runs/:id gives rows only to the app (loopback + app token, which the timer sends), rows from
   an append whose answer was lost come back as uncertainRows, and /health answers the app's launch challenge under
   the worker's own label. r6 (worker e2555efd): a refused sign-in carries errorCode google_signin_expired, a
   confirming read that fails after a lost append carries writeUnconfirmed with its count, and a replayed POST
   answers the same state as the GET; the timer (feat/autopilot-w1-worker-r6) words each in its own sentence. */
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer as createHttpServer } from "node:http";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import express from "../server/node_modules/express/index.js";
import { registerWorkflowApi } from "../server/workflow-api.mjs";
import { createAutopilotStore } from "../server/autopilot-store.mjs";
import { SIGN_IN_EXPIRED, TOKEN_HEADER, createAutopilotTimer } from "../desktop/autopilot-timer.mjs";
import { createSupervisor } from "../desktop/supervisor.mjs";
import { LAUNCH_CHALLENGE_HEADER, LAUNCH_PROOF_LABEL, LAUNCH_PROOF_LABEL_WORKER, expectedLaunchProof, launchProofMatches, newLaunchChallenge } from "../desktop/launch-proof.mjs";
import * as runtimeEnv from "../scripts/lib/runtime-env.mjs";
import { fakeOperations } from "./autopilot-fixtures.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const WORKER = join(ROOT, "integrations", "browser-use-discovery");
const NIGHTLY_HANDLER = join(WORKER, "src", "webhook", "handle-nightly-run.ts");
const load = (/** @type {string} */ path) => import(pathToFileURL(join(WORKER, path)).href);

const APP_TOKEN = "tok_nightly_proof_0123456789abcdefghijklmnop";
const GOOGLE = "ya29.nightly-proof-access-token-NEVER-LOGGED";
const SECRET = "nightly-proof-webhook-secret";
const SHEET = "sheet-nightly-proof";
const COMPANY = "Northwind Studio";
const CAREERS = "https://northwind-studio.com/careers";
/* Postings written to score at or above the prepare run's default fit of 7 under the worker's own
   deterministic scorer (no model call): remote, salary published, senior, AI and performance-marketing work. */
const ROLE_X = { title: "Senior Growth Marketing Manager, AI", url: "https://northwind-studio.com/careers/growth-marketing-ai" };
const ROLE_Y = { title: "Senior Performance Marketing Lead, AI Ads", url: "https://northwind-studio.com/careers/performance-marketing-ai" };
const ROLE_Z = { title: "Senior Paid Media Manager, AI", url: "https://northwind-studio.com/careers/paid-media-ai" };
/** Already in the Sheet and in the page's rows before the night; its posting reads differently tonight. */
const ROLE_OLD = { title: "Marketing Analyst", url: "https://northwind-studio.com/careers/marketing-analyst" };
/** The build fingerprint the worker echoes on /health (server.ts adds JOBBORED_DESKTOP_BUILD). */
const BUILD = "0.1.0+nightlyproof01-r5";

/** @param {number} port */
function portIsFree(port) {
  return new Promise((done) => {
    const probe = createServer();
    probe.once("error", () => done(false));
    probe.listen(port, "127.0.0.1", () => probe.close(() => done(true)));
  });
}

/** @param {number} low @param {number} high */
async function pickPort(low, high) {
  for (let round = 0; round < 40; round += 1) {
    for (let port = low; port <= high; port += 1) if (await portIsFree(port)) return port;
    await sleep(500);
  }
  throw new Error(`no free port in ${low}-${high}`);
}

/** Every file under `dir`, as text (binary files too, so a token in a SQLite page is still found). @param {string} dir @returns {string} */
function allText(dir) {
  if (!existsSync(dir)) return "";
  return readdirSync(dir).map((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? allText(path) : readFileSync(path, "latin1");
  }).join("\n");
}

/** @param {import("node:http").Server} server */
function stop(server) {
  if (!server.listening) return Promise.resolve();
  server.closeAllConnections();
  return new Promise((done) => server.close(() => done(undefined)));
}

/**
 * Google, the search providers and the posting pages, behind globalThis.fetch for the test's length.
 * Loopback goes through untouched (the timer talks to the real API and worker over HTTP).
 * @param {import("node:test").TestContext} t @param {any} sheet
 */
function fakeOutsideWorld(t, sheet) {
  const original = globalThis.fetch;
  /** @type {string[]} */
  const strangers = [];
  /** @type {string[]} */
  const googleCalls = [];
  globalThis.fetch = /** @type {typeof fetch} */ (async (input, init) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    if (url.hostname === "127.0.0.1" || url.hostname === "localhost") return original(input, init);
    if (url.hostname.endsWith("googleapis.com")) {
      googleCalls.push(`${init?.method || "GET"} ${url.pathname}`);
      return sheet.fetchImpl(input, init);
    }
    if (url.hostname === "northwind-studio.com") {
      return new Response(
        `<html><head><title>Analyst</title></head><body><h1>Analyst</h1><button>Apply now</button><p>${"Responsibilities and qualifications for the analyst role on the growth team. ".repeat(10)}</p></body></html>`,
        { status: 200, headers: { "content-type": "text/html" } },
      );
    }
    strangers.push(url.href);
    throw new Error(`nightly proof: no network beyond loopback (${url.hostname})`);
  });
  t.after(() => { globalThis.fetch = original; });
  return { strangers, googleCalls };
}

/**
 * The worker as server.ts wires it on a Mac: no Google credential of its own, the app token from the app,
 * the real settings loader on a worker-config.json for the Sheet, the real runDiscovery with fake providers,
 * and a request-scoped Pipeline writer over the fake Sheet.
 * `sheetFetch` replaces the writer's transport (a lossy Google for the uncertain-row case); `writerRetries` is the
 * writer's retry count; `appToken` is the token the worker holds; `ports` the band it listens in.
 * @param {import("node:test").TestContext} t @param {any} sheet @param {Array<{ title: string, url: string }>} postings @param {string[]} logs
 * @param {{ sheetFetch?: typeof fetch, writerRetries?: number, appToken?: string, ports?: [number, number] }} [options]
 */
async function startWorker(t, sheet, postings, logs, { sheetFetch = sheet.fetchImpl, writerRetries = 0, appToken = APP_TOKEN, ports = [20514, 20518] } = {}) {
  const [{ createWorkerRequestListener }, { createNightlyRunHandler }, webhook, { runDiscovery }, config, store, { createPipelineWriter }, { createRunCancelRegistry }] =
    await Promise.all([
      load("src/webhook/worker-router.ts"), load("src/webhook/handle-nightly-run.ts"), load("src/webhook/handle-discovery-webhook.ts"),
      load("src/run/run-discovery.ts"), load("src/config.ts"), load("src/state/run-status-store.ts"), load("src/sheets/pipeline-writer.ts"),
      load("src/webhook/run-async-lifecycle.ts"),
    ]);
  const home = mkdtempSync(join(tmpdir(), "jobbored-nightly-proof-worker-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const workerConfigPath = join(home, "worker-config.json");
  writeFileSync(workerConfigPath, JSON.stringify({
    sheetId: SHEET, mode: "local", timezone: "America/Chicago",
    companies: [{ name: COMPANY, domains: ["northwind-studio.com"] }],
    includeKeywords: [], excludeKeywords: [], targetRoles: ["Growth Marketing Manager", "Performance Marketing Lead", "Paid Media Manager"], locations: ["Remote"],
    remotePolicy: "", seniority: "", maxLeadsPerRun: 30, enabledSources: ["grounded_web"], sourcePreset: "browser_only",
  }));
  const record = (/** @type {string} */ event, /** @type {Record<string, unknown>} */ details = {}) => logs.push(`${event} ${JSON.stringify(details)}`);
  /* A Mac install: the worker holds no Google credential; only the night's request carries one. */
  const runtimeConfig = {
    stateDatabasePath: "", runStateDirectory: join(home, "runs"), workerConfigPath,
    browserUseCommand: "browser-use", browserUseApiKey: "", browserUseProfileId: "",
    llmProvider: "gemini", llmApiKey: "", llmModel: "", llmBaseUrl: "", geminiApiKey: "", geminiModel: "gemini-2.5-flash",
    groundedSearchMaxResultsPerCompany: 5, groundedSearchMaxPagesPerCompany: 2,
    googleServiceAccountJson: "", googleServiceAccountFile: "", googleAccessToken: "", googleOAuthTokenJson: "", googleOAuthTokenFile: "",
    webhookSecret: SECRET, allowedOrigins: ["http://127.0.0.1:8080"], allowedHosts: [], port: 0, host: "127.0.0.1",
    runMode: "local", asyncAckByDefault: true, maxRunDurationMs: 60_000, useStructuredExtraction: false, serpApiKey: "",
  };
  const runStatusStore = store.createDiscoveryRunStatusStore(join(home, "runs"), { log: record });
  t.after(() => runStatusStore.close?.());
  const cancelRegistry = createRunCancelRegistry();
  const activeRunId = () =>
    runStatusStore.list({ limit: 25 })?.runs.find((/** @type {any} */ run) => run.status === "accepted" || run.status === "running")?.runId ?? null;
  const admission = webhook.createDiscoveryRunAdmission(() => cancelRegistry.size() > 0 || !!activeRunId());
  const isRunActive = () => admission.isPending() || cancelRegistry.size() > 0 || !!activeRunId();
  /** @type {string[]} */
  const searched = [];
  const runDependencies = {
    runtimeConfig,
    sourceAdapterRegistry: { adapters: [], detectBoards: async () => [], collectListings: async () => [] },
    /* The search provider: the company's careers page. */
    groundedSearchClient: {
      search: async (/** @type {any} */ input) => {
        searched.push(String(input?.company?.name ?? input?.companyName ?? "search"));
        return {
          searchQueries: [`Analyst at ${COMPANY}`],
          candidates: [{ url: CAREERS, title: `${COMPANY} careers`, pageType: "careers", reason: "Direct careers page", sourceDomain: "northwind-studio.com" }],
          warnings: [],
        };
      },
    },
    /* The page reader: tonight's postings on that careers page. */
    browserSessionManager: {
      run: async (/** @type {any} */ { url }) => ({
        url,
        text: JSON.stringify({
          pageType: "listings",
          jobs: postings.map((posting) => ({
            title: posting.title, company: COMPANY, location: "Remote - US", url: posting.url,
            descriptionText: `${posting.title}. Remote (US). Own performance marketing, paid media and programmatic adtech budgets; build LLM and generative AI campaign tooling; martech stack and attribution. Senior role.`,
            compensationText: "$170,000 - $210,000", tags: ["marketing", "ai"],
          })),
        }),
        metadata: { mode: "browser_use_command" },
      }),
    },
    matchClient: null,
    pipelineWriter: { write: async () => { throw new Error("the worker's own Sheet writer must not be used on a nightly run"); } },
    loadStoredWorkerConfig: (/** @type {string} */ sheetId) => config.loadStoredWorkerConfig(runtimeConfig, sheetId),
    mergeDiscoveryConfig: config.mergeDiscoveryConfig,
    now: () => new Date(),
    randomId: (/** @type {string} */ prefix) => `${prefix}_${Math.random().toString(36).slice(2, 10)}`,
    maxRunDurationMs: 60_000,
    log: record,
  };
  const handleDiscovery = (/** @type {any} */ request, forceAsync = false, /** @type {any} */ trusted = undefined) => webhook.handleDiscoveryWebhook(request, {
    /* As server.ts passes it: only the in-process nightly handler sets the run's identity (r5, Sol nightly-worker-B1). */
    ...(trusted ? { trustedRun: trusted } : {}),
    runSynchronously: forceAsync ? false : !runtimeConfig.asyncAckByDefault,
    runStatusStore, runDiscovery, runDependencies, cancelRegistry, admission, log: record,
    maxRunDurationMs: runtimeConfig.maxRunDurationMs, includeRunStatusToken: false,
    /* As server.ts builds it, with the fake Sheet's transport in place of Google's. */
    createPipelineWriterForRequest: (/** @type {any} */ override) =>
      createPipelineWriter(override, { requestScopedGoogleAccessToken: true, fetchImpl: sheetFetch, retries: writerRetries, retryBaseMs: 1 }),
  });
  const nightlyRuns = createNightlyRunHandler({
    runMode: "local", webhookSecret: SECRET, readAutopilotToken: () => appToken, runStatusStore,
    handleDiscovery: (/** @type {any} */ request, /** @type {any} */ trusted) => handleDiscovery(request, true, trusted),
    loadStoredWorkerConfig: runDependencies.loadStoredWorkerConfig, isRunActive, activeRunId, now: () => new Date(), log: record,
  });
  const reply = async () => ({ status: 200, headers: {}, body: "{}" });
  const listener = createWorkerRequestListener({
    runtimeConfig, runStatusStore, cancelRegistry, nightlyRuns,
    buildHealthPayload: async () => ({ status: "ok", service: "browser-use-discovery-worker", desktopBuild: BUILD }),
    handlers: { discovery: (/** @type {any} */ request) => handleDiscovery(request), discoveryProfile: reply, pipelineUpdate: reply, ingestUrl: reply, cleanupExpired: reply },
    logEvent: record,
  });
  const port = await pickPort(ports[0], ports[1]);
  const server = createHttpServer(listener);
  await new Promise((done) => server.listen(port, "127.0.0.1", () => done(undefined)));
  t.after(() => stop(server));
  return { port, home, searched, runStatusStore };
}

/** This app's API (server/), in this process, on a temp workflow folder. @param {import("node:test").TestContext} t @param {string[]} logs */
async function startApi(t, logs) {
  const directory = mkdtempSync(join(tmpdir(), "jobbored-nightly-proof-api-"));
  const port = await pickPort(20510, 20513);
  const app = express();
  app.use(express.json());
  const service = /** @type {any} */ (await registerWorkflowApi(app, {
    env: { JOBBORED_WORKFLOW: "1", JOBBORED_WORKFLOW_DIR: directory, JOBBORED_AUTOPILOT_TOKEN: APP_TOKEN }, host: "127.0.0.1", port,
    operations: /** @type {any} */ (fakeOperations()),
    autopilot: { intervalMs: 0, log: (/** @type {string} */ line) => logs.push(line), probePdf: async () => ({ ok: true, browser: { name: "Test Chromium", source: "playwright" } }) },
  }));
  const server = app.listen(port, "127.0.0.1");
  await new Promise((done) => server.once("listening", done));
  t.after(async () => {
    await stop(server);
    service?.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const base = `http://127.0.0.1:${port}/api/workflow/autopilot`;
  /** @param {string} path @param {{ method?: string, body?: unknown }} [options] */
  const call = async (path, { method = "GET", body } = {}) => {
    const response = await fetch(`${base}${path}`, { method, headers: body ? { "content-type": "application/json" } : {}, body: body ? JSON.stringify(body) : undefined });
    const text = await response.text();
    return { status: response.status, body: text ? JSON.parse(text) : null };
  };
  const stored = () => {
    const reader = createAutopilotStore(directory);
    try { return reader.candidates(SHEET); } finally { reader.close(); }
  };
  return { port, directory, call, service, stored };
}

/** The page's rows before the night (what the dashboard last sent): the old role only. */
const pageRow = (/** @type {{ title: string, url: string }} */ posting) => ({
  roleId: `posting:${posting.url}`, title: posting.title, company: COMPANY, url: posting.url, stage: "New", fitScore: 8,
  favorite: false, dateFound: "2026-12-10", dismissed: false, location: "Remote", source: "Preview board",
});

/** @param {number} apiPort @param {number} workerPort @param {() => Date} now @param {string[]} logs */
function macTimer(apiPort, workerPort, now, logs) {
  /** @type {any[]} */
  const workerReads = [];
  /** The worker's answers to the timer's POST /runs. @type {any[]} */
  const workerPosts = [];
  /** @type {number[]} */
  const mints = [];
  const fetchImpl = async (/** @type {string} */ url, /** @type {any} */ init) => {
    const res = await fetch(url, init);
    const u = new URL(url);
    if (Number(u.port) === workerPort && (/^\/runs\/./.test(u.pathname) || u.pathname === "/runs")) {
      const text = await res.text();
      (u.pathname === "/runs" ? workerPosts : workerReads).push(text ? JSON.parse(text) : null);
      return new Response(text, { status: res.status });
    }
    return res;
  };
  const timer = createAutopilotTimer({
    now, fetch: /** @type {any} */ (fetchImpl),
    apiState: () => ({ own: true, state: "running", port: apiPort }),
    workerState: () => ({ own: true, state: "running", port: workerPort }),
    /* The run watcher's interval must not hold the test process open. */
    setInterval: /** @type {any} */ ((/** @type {() => void} */ fn, /** @type {number} */ ms) => setInterval(fn, ms).unref()),
    mintGoogleAccessToken: async () => { mints.push(1); return GOOGLE; },
    /* The search is read every 30 s in the app; here every 25 ms, against the same 40-minute budget on the fake clock. */
    wait: () => sleep(25),
    token: APP_TOKEN,
    log: (line) => logs.push(line),
  });
  return { timer, workerReads, workerPosts, mints };
}

/** @param {string[][]} rows */
const linksOf = (rows) => rows.slice(1).map((cells) => cells.find((cell) => /^https:\/\//.test(cell)) ?? "");

test("nightly proof: strict worker contract path is the one this branch takes", () => {
  assert.ok(existsSync(NIGHTLY_HANDLER), "the merged worker has handle-nightly-run.ts, so tests/nightly-search-worker-contract.test.mjs runs strict");
});

test("nightly proof: a role the search finds tonight is written by the worker, handed over by the timer, and chosen by tonight's prepare run", async (t) => {
  const { HEADER, createFakeSheets, pipelineRow } = await load("tests/sheets/fake-sheets.ts");
  const sheet = createFakeSheets({ Pipeline: [HEADER, pipelineRow({ title: ROLE_OLD.title, company: COMPANY, link: ROLE_OLD.url })] });
  const world = fakeOutsideWorld(t, sheet);
  /** @type {string[]} */
  const workerLogs = [];
  /** @type {string[]} */
  const appLogs = [];
  /** @type {string[]} */
  const apiLogs = [];
  const worker = await startWorker(t, sheet, [ROLE_OLD, ROLE_X], workerLogs);
  const api = await startApi(t, apiLogs);

  /* Before the night: the Sheet and the API know the old role; X exists nowhere. */
  assert.ok(!linksOf(sheet.tabs.get("Pipeline")).includes(ROLE_X.url), "the Sheet starts without X");
  assert.equal((await api.call("/settings", { method: "PUT", body: { nightly: true } })).status, 200);
  assert.equal((await api.call("/candidates", { method: "PUT", body: { sheetId: SHEET, rows: [pageRow(ROLE_OLD)] } })).status, 200);
  assert.ok(!api.stored().some((/** @type {any} */ row) => row.url === ROLE_X.url), "the API starts without X");

  /* Monday 03:00 local: the night of 2026-12-14. */
  const app = macTimer(api.port, worker.port, () => new Date(2026, 11, 14, 3, 0), appLogs);
  await app.timer.checkNow("proof");

  const done = app.workerReads.at(-1);
  assert.equal(done?.state, "done", `the search finished: ${JSON.stringify(done)}\n${workerLogs.join("\n")}\n${appLogs.join("\n")}`);
  assert.equal(done.kind, "nightly");
  assert.equal(done.night, "2026-12-14");
  assert.equal(app.mints.length, 1, "one access token minted for the night");
  /* The worker appended X to the Sheet and reported it. */
  assert.ok(linksOf(sheet.tabs.get("Pipeline")).includes(ROLE_X.url), `the worker appended X: ${JSON.stringify(sheet.tabs.get("Pipeline"))}`);
  assert.deepEqual(done.writtenRows.map((/** @type {any} */ row) => row.link), [ROLE_X.url], "writtenRows lists exactly X (the old role was a duplicate)");
  assert.equal(done.writtenRows[0].title, ROLE_X.title);
  assert.equal(typeof done.writtenRows[0].fitScore, "number", `X carries a fit score: ${JSON.stringify(done.writtenRows[0])}`);
  /* The timer handed it to the API, which stored it. */
  assert.ok(appLogs.some((line) => line.includes("handed 1 row from the finished search to tonight's prepare run")), appLogs.join("\n"));
  assert.ok(api.stored().some((/** @type {any} */ row) => row.url === ROLE_X.url), "the API stored X");
  /* The same night's prepare plan chose X. */
  const detail = api.service.autopilot.detail("night-2026-12-14");
  assert.ok(detail, "tonight's prepare run exists");
  const chosen = detail.roles.map((/** @type {any} */ entry) => entry.roleId);
  assert.ok(chosen.includes(`posting:${ROLE_X.url}`), `tonight's plan chose X: ${chosen.join(", ")}`);
  /* WAVE7 item 5 wording (the train's timer): `found` is every role looked at; only `written` are new. */
  assert.match(String(detail.run?.search ?? detail.search ?? JSON.stringify(detail)), /Nightly search looked at \d+ roles? and added 1 new one to your Sheet\./);

  /* Nothing left loopback except the fake Google, and the run used the request's token, not a worker credential. */
  assert.deepEqual(world.strangers, []);
  assert.ok(sheet.calls.length > 0, "the Sheet writes went to the fake Google through the request-scoped writer");
  assert.deepEqual(world.googleCalls, [], "no other Google call (no credential probe with a worker credential)");
  t.diagnostic(`fake Sheets calls: ${sheet.calls.map((/** @type {any} */ call) => call.kind).join(", ")}`);

  /* No access token or timer token in any log line or stored record this run produced. */
  const records = allText(worker.home) + allText(api.directory);
  const served = await (await fetch(`http://127.0.0.1:${worker.port}/runs/${encodeURIComponent(done.runId)}`)).text();
  for (const secret of [GOOGLE, APP_TOKEN, SECRET]) {
    for (const line of [...workerLogs, ...appLogs, ...apiLogs]) assert.ok(!line.includes(secret), `no credential in a log line: ${line}`);
    assert.ok(!records.includes(secret), "no credential in a stored run record (worker run folder or API workflow folder)");
    assert.ok(!served.includes(secret), "no credential in the run as served");
  }
  t.diagnostic(`worker run ${done.runId}: found ${done.found}, written ${done.written}; plan chose ${chosen.length}: ${chosen.join(", ")}`);
  t.diagnostic(`log lines scanned: worker ${workerLogs.length}, timer ${appLogs.length}, API ${apiLogs.length}; record bytes scanned: ${records.length}`);
});

test("nightly proof r4.1: Google answers 401 during the run, two rows land, the run ends failed, and both rows reach tonight's prepare plan", async (t) => {
  const { HEADER, createFakeSheets, pipelineRow } = await load("tests/sheets/fake-sheets.ts");
  /* The old role is in the Sheet under an older title: the writer appends Y and Z, then updates the old row,
     and Google refuses that update (the access token expired mid-run). */
  const sheet = createFakeSheets({ Pipeline: [HEADER, pipelineRow({ title: "Marketing Analyst (old title)", company: COMPANY, link: ROLE_OLD.url })] });
  sheet.hooks.failNext.push({ kind: "values.batchUpdate", status: 401, body: "UNAUTHENTICATED" });
  const world = fakeOutsideWorld(t, sheet);
  /** @type {string[]} */
  const workerLogs = [];
  /** @type {string[]} */
  const appLogs = [];
  /** @type {string[]} */
  const apiLogs = [];
  const worker = await startWorker(t, sheet, [ROLE_Y, ROLE_OLD, ROLE_Z], workerLogs);
  const api = await startApi(t, apiLogs);
  assert.equal((await api.call("/settings", { method: "PUT", body: { nightly: true } })).status, 200);
  assert.equal((await api.call("/candidates", { method: "PUT", body: { sheetId: SHEET, rows: [pageRow(ROLE_OLD)] } })).status, 200);

  /* Tuesday 03:00 local: the night of 2026-12-15. */
  const app = macTimer(api.port, worker.port, () => new Date(2026, 11, 15, 3, 0), appLogs);
  await app.timer.checkNow("proof r4.1");

  const failed = app.workerReads.at(-1);
  assert.equal(failed?.state, "failed", `the search ended failed: ${JSON.stringify(failed)}\n${workerLogs.join("\n")}`);
  assert.equal(failed.message, "Google sign-in expired. Open JobBored and sign in again.");
  const landed = linksOf(sheet.tabs.get("Pipeline"));
  assert.ok(landed.includes(ROLE_Y.url) && landed.includes(ROLE_Z.url), `both rows are in the Sheet: ${landed.join(", ")}`);
  assert.deepEqual(failed.writtenRows.map((/** @type {any} */ row) => row.link).sort(), [ROLE_Y.url, ROLE_Z.url].sort(), "the failed run lists the two rows that landed (r4.1)");
  assert.ok(appLogs.some((line) => line.includes("handed 2 rows from the failed search to tonight's prepare run")), appLogs.join("\n"));
  const detail = api.service.autopilot.detail("night-2026-12-15");
  assert.ok(detail, "the failed search did not block tonight's prepare run");
  const chosen = detail.roles.map((/** @type {any} */ entry) => entry.roleId);
  for (const posting of [ROLE_Y, ROLE_Z]) assert.ok(chosen.includes(`posting:${posting.url}`), `tonight's plan chose ${posting.title}: ${chosen.join(", ")}`);
  assert.ok(appLogs.some((line) => line.includes("It added 2 roles to your Sheet before it stopped; JobBored is preparing them tonight.")), appLogs.join("\n"));
  assert.deepEqual(world.strangers, []);

  const records = allText(worker.home) + allText(api.directory);
  for (const secret of [GOOGLE, APP_TOKEN, SECRET]) {
    for (const line of [...workerLogs, ...appLogs, ...apiLogs]) assert.ok(!line.includes(secret), `no credential in a log line: ${line}`);
    assert.ok(!records.includes(secret), "no credential in a stored run record");
  }
  /* The real writer makes one write per run: it updates rows already in the Sheet, then appends, and reports
     a refused update only after the append (pipeline-writer.ts "Append phase runs even when the update phase
     failed"). So Google's 401 is served on the update, the two rows land after it, and only then does the run
     end failed. The writer makes no Sheet call after its append, so a refusal strictly after the rows landed
     cannot be produced with the real writer. */
  const kinds = sheet.calls.map((/** @type {any} */ call) => call.kind);
  assert.equal(sheet.hooks.failNext.length, 0, "the fake Google's 401 was served");
  assert.ok(kinds.indexOf("values.batchUpdate") < kinds.lastIndexOf("values.append"), kinds.join(", "));
  t.diagnostic(`fake Sheets calls (the first values.batchUpdate answered 401): ${kinds.join(", ")}`);
  t.diagnostic(`worker run ${failed.runId}: state ${failed.state}, written ${failed.written}, writtenRows ${failed.writtenRows.length}; plan chose: ${chosen.join(", ")}`);
});

test("nightly proof r5 uncertainRows: an append whose answer is lost and a re-read finds the row reaches tonight's prepare plan", async (t) => {
  const { HEADER, createFakeSheets, pipelineRow } = await load("tests/sheets/fake-sheets.ts");
  const sheet = createFakeSheets({ Pipeline: [HEADER, pipelineRow({ title: ROLE_OLD.title, company: COMPANY, link: ROLE_OLD.url })] });
  /* Google applies the Pipeline append, then the answer is lost on the way back (a dropped socket). The writer
     re-reads the links before its retry, finds the row, and cannot prove this run wrote it. */
  let dropped = 0;
  const lossy = /** @type {typeof fetch} */ (async (input, init) => {
    const response = await sheet.fetchImpl(input, init);
    const url = decodeURIComponent(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    if (!dropped && url.includes(":append") && url.includes("Pipeline!")) {
      dropped += 1;
      throw new TypeError("fetch failed (socket hang up)");
    }
    return response;
  });
  const world = fakeOutsideWorld(t, sheet);
  /** @type {string[]} */
  const workerLogs = [];
  /** @type {string[]} */
  const appLogs = [];
  /** @type {string[]} */
  const apiLogs = [];
  const worker = await startWorker(t, sheet, [ROLE_OLD, ROLE_X], workerLogs, { sheetFetch: lossy, writerRetries: 1 });
  const api = await startApi(t, apiLogs);
  assert.equal((await api.call("/settings", { method: "PUT", body: { nightly: true } })).status, 200);
  assert.equal((await api.call("/candidates", { method: "PUT", body: { sheetId: SHEET, rows: [pageRow(ROLE_OLD)] } })).status, 200);

  /* Thursday 03:00 local: the night of 2026-12-17. */
  const app = macTimer(api.port, worker.port, () => new Date(2026, 11, 17, 3, 0), appLogs);
  await app.timer.checkNow("proof r5 uncertain");

  const done = app.workerReads.at(-1);
  assert.equal(dropped, 1, "one append answer was lost");
  assert.equal(done?.state, "done", `the search finished: ${JSON.stringify(done)}\n${workerLogs.join("\n")}`);
  const links = linksOf(sheet.tabs.get("Pipeline"));
  assert.equal(links.filter((link) => link === ROLE_X.url).length, 1, `X is in the Sheet once: ${links.join(", ")}`);
  assert.deepEqual(done.writtenRows, [], "the worker cannot prove it wrote X");
  assert.deepEqual((done.uncertainRows || []).map((/** @type {any} */ row) => row.link), [ROLE_X.url], "X is listed as uncertain (r5)");
  assert.equal(done.written, 0, "uncertain rows are not counted in written");
  assert.ok(appLogs.some((line) => line.includes("handed 1 row (0 added, 1 found after an unconfirmed save) from the finished search to tonight's prepare run")), appLogs.join("\n"));
  assert.ok(api.stored().some((/** @type {any} */ row) => row.url === ROLE_X.url), "the API stored X");
  const detail = api.service.autopilot.detail("night-2026-12-17");
  assert.ok(detail, "tonight's prepare run exists");
  const chosen = detail.roles.map((/** @type {any} */ entry) => entry.roleId);
  assert.ok(chosen.includes(`posting:${ROLE_X.url}`), `tonight's plan chose X: ${chosen.join(", ")}`);
  assert.match(String(detail.run?.search ?? detail.search ?? JSON.stringify(detail)), /1 role was found already in your Sheet after a save JobBored could not confirm\./);
  assert.deepEqual(world.strangers, []);

  const records = allText(worker.home) + allText(api.directory);
  const served = await (await fetch(`http://127.0.0.1:${worker.port}/runs/${encodeURIComponent(done.runId)}`)).text();
  assert.ok(!served.includes("uncertainRows"), "a caller without the app token gets no rows");
  for (const secret of [GOOGLE, APP_TOKEN, SECRET]) {
    for (const line of [...workerLogs, ...appLogs, ...apiLogs]) assert.ok(!line.includes(secret), `no credential in a log line: ${line}`);
    assert.ok(!records.includes(secret), "no credential in a stored run record");
    assert.ok(!served.includes(secret), "no credential in the run as served");
  }
  t.diagnostic(`worker run ${done.runId}: written ${done.written}, writtenRows ${done.writtenRows.length}, uncertainRows ${done.uncertainRows.length}; plan chose: ${chosen.join(", ")}`);
});

/**
 * The Mac app's supervisor on a worker port only: the dashboard and API ports answer nothing and their children
 * never come up (they end `failed`), so the worker's state is decided by the supervisor's own probe of the real
 * worker. `relay` rewrites the worker's answer before the supervisor reads it.
 * @param {number} workerPort @param {string} token @param {(challenge: string, body: any) => any} [relay]
 */
async function superviseWorker(workerPort, token, relay) {
  /** @type {Array<{ challenge: string, answer: unknown }>} */
  const probes = [];
  const fetchImpl = /** @type {typeof fetch} */ (async (input, init) => {
    const url = new URL(String(input));
    if (Number(url.port) !== workerPort) throw Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNREFUSED" } });
    const headers = /** @type {Record<string, string>} */ (init?.headers ?? {});
    const challenge = headers[LAUNCH_CHALLENGE_HEADER];
    const res = await fetch(input, init);
    const body = JSON.parse(await res.text());
    const shown = relay ? relay(challenge, body) : body;
    probes.push({ challenge, answer: shown.launchProof });
    return new Response(JSON.stringify(shown), { status: res.status });
  });
  const home = mkdtempSync(join(tmpdir(), "jobbored-nightly-proof-sup-"));
  const { EventEmitter } = await import("node:events");
  const sup = createSupervisor({
    appRoot: ROOT, home, execPath: process.execPath, desktopVersion: "0.1.0", desktopBuild: BUILD,
    autopilotToken: token, launchKey: "proof-launch-key-0123456789abcdefghij",
    ports: { dashboard: 20524, api: 20525, worker: workerPort }, runtimeEnv, baseEnv: { PATH: "/usr/bin:/bin" },
    spawn: /** @type {any} */ (() => Object.assign(new EventEmitter(), { pid: 0, exitCode: null, signalCode: null, stdout: new EventEmitter(), stderr: new EventEmitter() })),
    fetch: fetchImpl, lsof: async () => [],
    killChild: (/** @type {any} */ child) => { child.exitCode = 0; setImmediate(() => child.emit("exit", 0, null)); },
    timing: { pollMs: 5, healthTimeoutMs: 60, attachRetryMs: 5, monitorIntervalMs: 0, stopTimeoutMs: 50 },
  });
  await sup.start();
  const worker = sup.snapshot().worker;
  await sup.stop();
  rmSync(home, { recursive: true, force: true });
  return { worker, probes };
}

test("nightly proof launch proof: the real worker's /health answers the supervisor's challenge under the worker label and is accepted; another token or the API label is not", async (t) => {
  const { HEADER, createFakeSheets } = await load("tests/sheets/fake-sheets.ts");
  const sheet = createFakeSheets({ Pipeline: [HEADER] });

  /* A worker holding this launch's token: the supervisor's probe sends a fresh challenge and attaches it as own. */
  const ours = await startWorker(t, sheet, [], [], { appToken: APP_TOKEN, ports: [20519, 20521] });
  const accepted = await superviseWorker(ours.port, APP_TOKEN);
  assert.equal(accepted.worker.state, "attached", JSON.stringify(accepted.worker));
  assert.equal(accepted.worker.own, true, "the real worker proved this launch's token: the nightly search may use it");
  const [probe] = accepted.probes;
  assert.ok(probe && /^[A-Za-z0-9_-]{22,128}$/.test(probe.challenge), "the supervisor sent a challenge in the worker's nonce shape");
  assert.equal(launchProofMatches(APP_TOKEN, probe.challenge, probe.answer, LAUNCH_PROOF_LABEL_WORKER), true, "signed under the worker label");
  assert.equal(launchProofMatches(APP_TOKEN, probe.challenge, probe.answer, LAUNCH_PROOF_LABEL), false, "not under the API's label");

  /* The same worker, asked straight: no challenge, no proof; a malformed challenge, no proof. */
  const bare = await (await fetch(`http://127.0.0.1:${ours.port}/health`)).json();
  assert.equal(bare.launchProof, undefined);
  const malformed = await (await fetch(`http://127.0.0.1:${ours.port}/health`, { headers: { [LAUNCH_CHALLENGE_HEADER]: "short" } })).json();
  assert.equal(malformed.launchProof, undefined);

  /* A worker holding another launch's token answers, but its proof is rejected: attached, not own. */
  const theirs = await startWorker(t, sheet, [], [], { appToken: "tok_an_earlier_launch_0123456789abcdefghij", ports: [20522, 20523] });
  const rejected = await superviseWorker(theirs.port, APP_TOKEN);
  assert.equal(rejected.worker.state, "attached");
  assert.equal(rejected.worker.own, false, "another token: no Google token goes to it");
  assert.equal(typeof rejected.probes[0]?.answer, "string", "it did answer, with the wrong token");

  /* The oracle relay: an answer computed with the API label for the same token and nonce is rejected. */
  const relayed = await superviseWorker(ours.port, APP_TOKEN, (challenge, body) => ({ ...body, launchProof: expectedLaunchProof(APP_TOKEN, challenge, LAUNCH_PROOF_LABEL) }));
  assert.equal(relayed.worker.state, "attached");
  assert.equal(relayed.worker.own, false, "the API's proof is no worker proof");

  /* Control: the supervisor would take a fresh worker-label answer computed for its own challenge. */
  const control = await superviseWorker(ours.port, APP_TOKEN, (challenge, body) => ({ ...body, launchProof: expectedLaunchProof(APP_TOKEN, challenge, LAUNCH_PROOF_LABEL_WORKER) }));
  assert.equal(control.worker.own, true);
  t.diagnostic(`worker ports ${ours.port} (this launch's token), ${theirs.port} (an earlier launch's); challenges sent: ${[...accepted.probes, ...rejected.probes, ...relayed.probes].length}; newLaunchChallenge sample length ${newLaunchChallenge().length}`);
});

// ---- r6 (worker e2555efd, timer feat/autopilot-w1-worker-r6) ---------------------------------------------------------

/** Text a fake Google error body carries: no log line, stored record or served run may repeat it (r6). */
const PROVIDER_TEXT = "PROVIDER-ERROR-TEXT-r6-k3q9";

/** The timer's sentence about the night's search, as tonight's prepare run logged it (event "search"). @param {any} detail */
const runLogSearch = (detail) => String((detail?.events ?? []).find((/** @type {any} */ event) => event.code === "search")?.message ?? "");

/** The app's own POST /runs for a night, as the timer sends it (no Origin, the app token). @param {number} port @param {string} night */
async function postNight(port, night) {
  const res = await fetch(`http://127.0.0.1:${port}/runs`, {
    method: "POST",
    headers: { "content-type": "application/json", [TOKEN_HEADER]: APP_TOKEN },
    body: JSON.stringify({ trigger: "nightly", night, sheetId: SHEET, maxLeads: 30, googleAccessToken: GOOGLE }),
  });
  return { status: res.status, body: /** @type {any} */ (await res.json()) };
}

/** The app's GET /runs/:id, and the same read without the app token. @param {number} port @param {string} runId */
async function readRun(port, runId) {
  const url = `http://127.0.0.1:${port}/runs/${encodeURIComponent(runId)}`;
  const app = await (await fetch(url, { headers: { [TOKEN_HEADER]: APP_TOKEN } })).text();
  const plain = await (await fetch(url)).text();
  return { app: JSON.parse(app), served: `${app}\n${plain}` };
}

/**
 * (4) No Google access token, app token, webhook secret or provider error text in any log line, stored record or
 * served run this test produced. @param {import("node:test").TestContext} t
 * @param {{ logs: string[][], dirs: string[], served: string[], extra?: string[] }} where
 */
function assertNothingLeaked(t, { logs, dirs, served, extra = [] }) {
  const lines = logs.flat();
  const records = dirs.map(allText).join("\n");
  const answers = served.join("\n");
  for (const secret of [GOOGLE, APP_TOKEN, SECRET, PROVIDER_TEXT, ...extra]) {
    for (const line of lines) assert.ok(!line.includes(secret), `no ${secret.slice(0, 12)}… in a log line: ${line}`);
    assert.ok(!records.includes(secret), `no ${secret.slice(0, 12)}… in a stored record`);
    assert.ok(!answers.includes(secret), `no ${secret.slice(0, 12)}… in a served run`);
  }
  t.diagnostic(`scanned ${lines.length} log lines, ${records.length} record bytes, ${answers.length} served bytes for 4 secrets: none found`);
}

test("nightly proof r6 writeUnconfirmed: the confirming read fails after a lost append; the answer says so with the count, the night goes on, the run log says so, and the prepare run starts", async (t) => {
  const { HEADER, createFakeSheets, pipelineRow } = await load("tests/sheets/fake-sheets.ts");
  const sheet = createFakeSheets({ Pipeline: [HEADER, pipelineRow({ title: ROLE_OLD.title, company: COMPANY, link: ROLE_OLD.url })] });
  /* Google applies the Pipeline append and the answer is lost; every Pipeline read after that answers 503 with a
     provider body, so the writer cannot confirm what landed. */
  let dropped = 0;
  let refusedReads = 0;
  const lossy = /** @type {typeof fetch} */ (async (input, init) => {
    const url = decodeURIComponent(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    const method = String(init?.method || "GET").toUpperCase();
    if (dropped && method === "GET" && url.includes("Pipeline")) {
      refusedReads += 1;
      return new Response(JSON.stringify({ error: { code: 503, message: `${PROVIDER_TEXT} The service is currently unavailable.`, status: "UNAVAILABLE" } }),
        { status: 503, headers: { "content-type": "application/json" } });
    }
    const response = await sheet.fetchImpl(input, init);
    if (!dropped && url.includes(":append") && url.includes("Pipeline!")) {
      dropped += 1;
      throw new TypeError("fetch failed (socket hang up)");
    }
    return response;
  });
  const world = fakeOutsideWorld(t, sheet);
  /** @type {string[]} */
  const workerLogs = [];
  /** @type {string[]} */
  const appLogs = [];
  /** @type {string[]} */
  const apiLogs = [];
  const worker = await startWorker(t, sheet, [ROLE_OLD, ROLE_X], workerLogs, { sheetFetch: lossy });
  const api = await startApi(t, apiLogs);
  assert.equal((await api.call("/settings", { method: "PUT", body: { nightly: true } })).status, 200);
  assert.equal((await api.call("/candidates", { method: "PUT", body: { sheetId: SHEET, rows: [pageRow(ROLE_OLD)] } })).status, 200);

  /* Friday 03:00 local: the night of 2026-12-18. */
  const app = macTimer(api.port, worker.port, () => new Date(2026, 11, 18, 3, 0), appLogs);
  await app.timer.checkNow("proof r6 unconfirmed");

  const ended = app.workerReads.at(-1);
  assert.equal(dropped, 1, "one append answer was lost");
  assert.ok(refusedReads >= 1, "the confirming read failed");
  assert.ok(ended && (ended.state === "done" || ended.state === "failed"), `the search ended: ${JSON.stringify(ended)}\n${workerLogs.join("\n")}`);
  assert.equal(ended.writeUnconfirmed, true, `the answer says some saves are unconfirmed: ${JSON.stringify(ended)}`);
  assert.equal(ended.unconfirmedRowCount, 1, "with the count");
  assert.equal(ended.errorCode, undefined, "not a sign-in failure");
  assert.ok(linksOf(sheet.tabs.get("Pipeline")).includes(ROLE_X.url), "X is in the Sheet (the lost append was applied)");
  assert.deepEqual(ended.writtenRows, [], "the worker cannot list X as written");
  assert.equal(ended.uncertainRows, undefined, "nor as found by a re-read (the re-read failed)");
  assert.equal(app.workerPosts.length, 1, "the timer asked for the search once: no retry");
  assert.equal(app.mints.length, 1);

  const detail = api.service.autopilot.detail("night-2026-12-18");
  assert.ok(detail, "the prepare run started");
  assert.notEqual(detail.run?.state, "failed", `the night is not failed: ${JSON.stringify(detail.run)}`);
  const said = runLogSearch(detail);
  /* The real worker ends this run failed (its write failed) with no code; the timer says so in its own words and
     never repeats the worker's write error (feat/autopilot-w1-worker-r6, proof finding). */
  assert.equal(said, "Nightly search did not finish. 1 role may have been saved to your Sheet without confirmation; JobBored will pick it up the next time it reads your Sheet.");
  assert.equal(said.split("without confirmation").length, 2, "one sentence about it");
  assert.equal(typeof ended.message, "string", "the worker did send a message");
  assert.ok(ended.message && !said.includes(ended.message), "the worker's message is not in the run log");
  assert.ok(appLogs.some((line) => line.endsWith(said)), appLogs.join("\n"));
  assert.deepEqual(world.strangers, []);

  const { served } = await readRun(worker.port, ended.runId);
  assertNothingLeaked(t, { logs: [workerLogs, appLogs, apiLogs], dirs: [worker.home, api.directory], served: [served, said] });
  t.diagnostic(`worker run ${ended.runId}: state ${ended.state}, written ${ended.written}, writeUnconfirmed ${ended.writeUnconfirmed}, unconfirmedRowCount ${ended.unconfirmedRowCount}; refused Pipeline reads ${refusedReads}`);
  t.diagnostic(`run log: ${said}`);
});

test("nightly proof r6 sign-in: Google refuses the token (401); the answer carries google_signin_expired, the run log says to sign in again, and a replayed POST answers failed like the GET", async (t) => {
  /* Google refuses every call with this token: revoked before the night. */
  const refusing = /** @type {typeof fetch} */ (async () => new Response(
    JSON.stringify({ error: { code: 401, message: `${PROVIDER_TEXT} Request had invalid authentication credentials.`, status: "UNAUTHENTICATED" } }),
    { status: 401, headers: { "content-type": "application/json" } },
  ));
  const google = { fetchImpl: refusing };
  const world = fakeOutsideWorld(t, google);
  /** @type {string[]} */
  const workerLogs = [];
  /** @type {string[]} */
  const appLogs = [];
  /** @type {string[]} */
  const apiLogs = [];
  const worker = await startWorker(t, google, [ROLE_X], workerLogs, { sheetFetch: refusing });
  const api = await startApi(t, apiLogs);
  assert.equal((await api.call("/settings", { method: "PUT", body: { nightly: true } })).status, 200);
  assert.equal((await api.call("/candidates", { method: "PUT", body: { sheetId: SHEET, rows: [pageRow(ROLE_OLD)] } })).status, 200);

  /* Wednesday 03:00 local: the night of 2026-12-16. */
  const app = macTimer(api.port, worker.port, () => new Date(2026, 11, 16, 3, 0), appLogs);
  await app.timer.checkNow("proof r6 sign-in");

  const failed = app.workerReads.at(-1);
  assert.equal(failed?.state, "failed", `the search ended failed: ${JSON.stringify(failed)}\n${workerLogs.join("\n")}`);
  assert.equal(failed.errorCode, "google_signin_expired", "the stable sign-in code");
  const detail = api.service.autopilot.detail("night-2026-12-16");
  assert.ok(detail, "the failed search did not block tonight's prepare run");
  assert.equal(runLogSearch(detail), SIGN_IN_EXPIRED, "the timer's own sign-in sentence");
  assert.equal(SIGN_IN_EXPIRED, "Nightly search did not finish: Google sign-in expired. Open JobBored and sign in again.");
  assert.ok(appLogs.some((line) => line.endsWith(`night-2026-12-16 ${SIGN_IN_EXPIRED}`)), appLogs.join("\n"));
  assert.deepEqual(world.strangers, []);

  /* r6 #3: a replay answers the same state as the GET. */
  const replay = await postNight(worker.port, "2026-12-16");
  const { app: read, served } = await readRun(worker.port, failed.runId);
  assert.equal(replay.status, 200);
  assert.equal(replay.body.reused, true);
  assert.equal(replay.body.runId, failed.runId);
  assert.equal(replay.body.state, "failed");
  assert.equal(replay.body.state, read.state, "the replay answers the GET's state");
  assertNothingLeaked(t, { logs: [workerLogs, appLogs, apiLogs], dirs: [worker.home, api.directory], served: [served, JSON.stringify(replay.body), runLogSearch(detail)] });
  t.diagnostic(`worker run ${failed.runId}: state ${failed.state}, errorCode ${failed.errorCode}, written ${failed.written}; replay ${JSON.stringify(replay.body)}`);
});

test("nightly proof r6 replay: a replayed POST for a finished night answers done like the GET, and a relaunched timer reads it once and prepares at once", async (t) => {
  const { HEADER, createFakeSheets, pipelineRow } = await load("tests/sheets/fake-sheets.ts");
  const sheet = createFakeSheets({ Pipeline: [HEADER, pipelineRow({ title: ROLE_OLD.title, company: COMPANY, link: ROLE_OLD.url })] });
  const world = fakeOutsideWorld(t, sheet);
  /** @type {string[]} */
  const workerLogs = [];
  /** @type {string[]} */
  const appLogs = [];
  /** @type {string[]} */
  const apiLogs = [];
  const worker = await startWorker(t, sheet, [ROLE_OLD, ROLE_X], workerLogs);
  const api = await startApi(t, apiLogs);
  assert.equal((await api.call("/settings", { method: "PUT", body: { nightly: true } })).status, 200);
  assert.equal((await api.call("/candidates", { method: "PUT", body: { sheetId: SHEET, rows: [pageRow(ROLE_OLD)] } })).status, 200);

  /* Monday 03:00 local: the night of 2026-12-21. */
  const first = macTimer(api.port, worker.port, () => new Date(2026, 11, 21, 3, 0), appLogs);
  await first.timer.checkNow("proof r6 replay");
  const done = first.workerReads.at(-1);
  assert.equal(done?.state, "done", `the search finished: ${JSON.stringify(done)}\n${workerLogs.join("\n")}`);
  const searches = worker.searched.length;

  const replay = await postNight(worker.port, "2026-12-21");
  const { app: read, served } = await readRun(worker.port, done.runId);
  assert.equal(replay.status, 200);
  assert.deepEqual({ runId: replay.body.runId, reused: replay.body.reused, state: replay.body.state }, { runId: done.runId, reused: true, state: "done" });
  assert.equal(replay.body.state, read.state, "the replay answers the GET's state");

  /* A relaunched app whose API never claimed the night (a fresh workflow folder): the worker answers the timer's
     POST with the replay, the timer reads the run once (it is done) and the prepare run starts at once. */
  /** @type {string[]} */
  const apiLogs2 = [];
  const api2 = await startApi(t, apiLogs2);
  assert.equal((await api2.call("/settings", { method: "PUT", body: { nightly: true } })).status, 200);
  assert.equal((await api2.call("/candidates", { method: "PUT", body: { sheetId: SHEET, rows: [pageRow(ROLE_OLD)] } })).status, 200);
  const second = macTimer(api2.port, worker.port, () => new Date(2026, 11, 21, 3, 20), appLogs);
  const started = Date.now();
  await second.timer.checkNow("proof r6 relaunch");
  assert.deepEqual(second.workerPosts.map((answer) => [answer.reused, answer.state]), [[true, "done"]], "the timer's POST was answered by the replay");
  assert.equal(second.workerReads.length, 1, "read once: no wait for a run that is already done");
  assert.ok(Date.now() - started < 5_000, "settled without waiting");
  assert.equal(worker.searched.length, searches, "nothing searched again");
  const detail = api2.service.autopilot.detail("night-2026-12-21");
  assert.ok(detail, "the relaunched app's prepare run started");
  assert.ok(api2.stored().some((/** @type {any} */ row) => row.url === ROLE_X.url), "the rows the night wrote reached the relaunched API");
  assert.match(runLogSearch(detail), /Nightly search looked at \d+ roles? and added 1 new one to your Sheet\./);
  assert.deepEqual(world.strangers, []);
  assertNothingLeaked(t, { logs: [workerLogs, appLogs, apiLogs, apiLogs2], dirs: [worker.home, api.directory, api2.directory], served: [served, JSON.stringify(replay.body)] });
  t.diagnostic(`worker run ${done.runId}: replay ${JSON.stringify(replay.body)}; relaunched timer reads ${second.workerReads.length}`);
});
