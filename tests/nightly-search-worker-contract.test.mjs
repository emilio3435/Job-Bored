/* autopilot-w1-train-B6 (WAVE5 section 3): the Mac app's timer against the discovery worker's REAL router.
   The timer's POST /runs goes over loopback HTTP to createWorkerRequestListener, exactly as the app sends it
   (no Origin, the app token, the contract body). When this head's worker has the nightly route
   (handle-nightly-run.ts, built on feat/nightly-search-worker) the request must be accepted; when it does
   not, the worker answers 404/405 and the timer must say so in plain words and still ask for the prepare
   run. Only the worker's POST reaches the real router; the run read and this app's API are stand-ins, the
   Google token is a sample, and nothing reaches Google, a Sheet or a model. */
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { createServer as createHttpServer } from "node:http";
import { createServer } from "node:net";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { NO_NIGHTLY_ROUTE, TOKEN_HEADER, createAutopilotTimer } from "../desktop/autopilot-timer.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const WEBHOOK = join(ROOT, "integrations", "browser-use-discovery", "src", "webhook");
const NIGHTLY_HANDLER = join(WEBHOOK, "handle-nightly-run.ts");
const APP_TOKEN = "tok_contract_test_abcdefghijklmnopqrstuvwxyz";
const GOOGLE = "ya29.sample-token-for-the-worker-contract-test";
const SHEET = "sheet-contract-test";
const API_PORT = 19529;

/** @param {number} port */
function portIsFree(port) {
  return new Promise((done) => {
    const probe = createServer();
    probe.once("error", () => done(false));
    probe.listen(port, "127.0.0.1", () => probe.close(() => done(true)));
  });
}

async function pickWorkerPort() {
  for (let round = 0; round < 40; round += 1) {
    if (await portIsFree(19528)) return 19528;
    await sleep(500);
  }
  throw new Error("port 19528 stayed busy");
}

/** The nightly route's collaborators, faked: an in-memory status store and an inner search that starts. */
async function nightlyHandler() {
  if (!existsSync(NIGHTLY_HANDLER)) return null;
  const { createNightlyRunHandler } = await import(pathToFileURL(NIGHTLY_HANDLER).href);
  /** @type {Map<string, any>} */
  const statuses = new Map();
  /** @type {any[]} */
  const dispatched = [];
  const handler = createNightlyRunHandler({
    runMode: "local", webhookSecret: "contract-test-secret", readAutopilotToken: () => APP_TOKEN,
    runStatusStore: { get: (id) => statuses.get(id) ?? null, put: (status) => statuses.set(status.runId, status) },
    handleDiscovery: async (request) => {
      dispatched.push(JSON.parse(request.bodyText));
      return { status: 202, body: JSON.stringify({ ok: true, runId: "nightly-contract-run" }) };
    },
    loadStoredWorkerConfig: async () => ({ targetRoles: ["Growth Analyst"], includeKeywords: [] }),
    isRunActive: () => false, activeRunId: () => null, now: () => new Date(), log: () => {},
  });
  return { handler, dispatched };
}

test("autopilot-w1-train-B6: the timer's nightly request against the worker's real router", async (t) => {
  const { createWorkerRequestListener } = await import(pathToFileURL(join(WEBHOOK, "worker-router.ts")).href);
  const nightly = await nightlyHandler();
  const reply = async () => ({ status: 200, body: JSON.stringify({ ok: true }) });
  const listener = createWorkerRequestListener({
    runtimeConfig: { runMode: "local", allowedOrigins: [], allowedHosts: [], webhookSecret: "contract-test-secret" },
    runStatusStore: { get: () => null, list: () => ({ runs: [], nextBefore: null }) },
    buildHealthPayload: async () => ({ ok: true }),
    handlers: { discovery: reply, discoveryProfile: reply, pipelineUpdate: reply, ingestUrl: reply, cleanupExpired: reply },
    logEvent: () => {},
    ...(nightly ? { nightlyRuns: nightly.handler } : {}),
  });
  const workerPort = await pickWorkerPort();
  const server = createHttpServer(listener);
  await new Promise((done) => server.listen(workerPort, "127.0.0.1", () => done(undefined)));
  t.after(() => new Promise((done) => server.close(() => done(undefined))));

  /** @type {{ status: number, body: any } | null} */
  let workerAnswer = null;
  /** @type {any[]} */
  const claims = [];
  const json = (/** @type {any} */ body, status = 200) => new Response(JSON.stringify(body), { status });
  const fetchImpl = async (/** @type {string} */ url, /** @type {any} */ init = {}) => {
    const u = new URL(url);
    if (Number(u.port) === workerPort) {
      if (u.pathname === "/runs" && init.method === "POST") {
        const res = await fetch(url, init);
        const text = await res.text();
        workerAnswer = { status: res.status, body: text ? JSON.parse(text) : null };
        return new Response(text, { status: res.status });
      }
      /* The run read: the search ends at once. */
      return json({ runId: "nightly-contract-run", state: "done", found: 1, written: 1, message: "Added 1 new role." });
    }
    if (u.pathname.endsWith("/settings")) return json({ settings: { nightly: true, hour: 2 }, sheetId: SHEET });
    if (u.pathname.endsWith("/runs") && init.method === "POST") {
      const body = JSON.parse(init.body);
      claims.push(body);
      return json({ run: { id: body.slotKey, state: "finished", ready: 0, needsYou: 0, documentsReady: 0, message: "Done." } }, 201);
    }
    return json({ error: "missing" }, 404);
  };
  /** @type {string[]} */
  const logs = [];
  const timer = createAutopilotTimer({
    now: () => new Date(2026, 11, 14, 3, 0), // a Monday morning, after the 02:00 hour
    fetch: /** @type {any} */ (fetchImpl),
    apiState: () => ({ own: true, state: "running", port: API_PORT }),
    workerState: () => ({ own: true, state: "running", port: workerPort }),
    mintGoogleAccessToken: async () => GOOGLE,
    wait: async () => {},
    token: APP_TOKEN,
    log: (line) => logs.push(line),
  });
  await timer.checkNow("contract");

  assert.ok(workerAnswer, "the timer asked the worker");
  const answer = /** @type {{ status: number, body: any }} */ (workerAnswer);
  assert.equal(claims.length, 1, "the prepare run is asked for whatever the worker answered");
  if (nightly) {
    assert.equal(answer.status, 200, `the worker accepts the timer's request: ${JSON.stringify(answer.body)}`);
    assert.equal(typeof answer.body.runId, "string");
    assert.equal(nightly.dispatched.length, 1, "one search started");
    assert.equal(nightly.dispatched[0].googleAccessToken, GOOGLE, "with the minted token");
    assert.match(claims[0].search, /Nightly search found 1 new role/);
  } else {
    /* This head's worker predates the nightly route: the honest fallback. */
    assert.ok([404, 405].includes(answer.status), `no nightly route at this head: ${answer.status}`);
    assert.equal(claims[0].search, NO_NIGHTLY_ROUTE);
    assert.ok(logs.some((line) => line.endsWith(NO_NIGHTLY_ROUTE)), logs.join("\n"));
  }
  for (const line of logs) assert.ok(!line.includes(GOOGLE) && !line.includes(APP_TOKEN), `no secret in the log: ${line}`);
  assert.ok(!JSON.stringify(claims).includes(GOOGLE), "the Google token never reaches this app's API");
  void TOKEN_HEADER;
});
