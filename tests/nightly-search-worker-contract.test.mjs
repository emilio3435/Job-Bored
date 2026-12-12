/* autopilot-w1-train-B6 (WAVE6 section 3 "Nightly search"): the Mac app's timer against the discovery worker's
   REAL router. The timer's POST /runs and its run reads go over loopback HTTP to createWorkerRequestListener,
   exactly as the app sends them (no Origin, the app token, the contract body).

   - When this head's worker has the nightly route (handle-nightly-run.ts, the discovery session's
     feat/nightly-search-worker), the test is strict: the real nightly handler and the real on-disk run-status
     store answer. It requires a successful dispatch carrying the minted Google token, a relaunch (a new timer,
     and a new handler and store on the same folder, as after a worker restart) that answers `reused` and starts
     no second search, the refusals (no app token, a browser Origin, no Google access, with no run record made),
     the rows a finished search wrote reaching this app's API before the prepare run, and no credential in any
     log line or run record.
   - When it does not, the worker answers 404 or 405 and the timer must say so in plain words and still ask for
     the prepare run.

   Faked: this app's API (a stand-in that records what the timer sends) and the search itself (the inner
   discovery webhook: it records the night's run the way the real one does, with the token stripped, and
   ends it). The Google token is a sample; nothing reaches Google, a Sheet or a model. */
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { createServer as createHttpServer, request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { NO_NIGHTLY_ROUTE, TOKEN_HEADER, createAutopilotTimer } from "../desktop/autopilot-timer.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const WORKER_SRC = join(ROOT, "integrations", "browser-use-discovery", "src");
const WEBHOOK = join(WORKER_SRC, "webhook");
const NIGHTLY_HANDLER = join(WEBHOOK, "handle-nightly-run.ts");
const HAS_NIGHTLY_ROUTE = existsSync(NIGHTLY_HANDLER);
const APP_TOKEN = "tok_contract_test_abcdefghijklmnopqrstuvwxyz";
const GOOGLE = "ya29.sample-token-for-the-worker-contract-test";
const SECRET = "contract-test-webhook-secret";
const SHEET = "sheet-contract-test";
const API_PORT = 19729; // never bound: this app's API is the stand-in below
/** A Monday morning after the 02:00 hour: the night of 2026-12-14. */
const MONDAY = () => new Date(2026, 11, 14, 3, 0);
const NIGHT = "2026-12-14";
/** Nights whose search fails after its first rows landed. */
const FAILS_MID_RUN = new Set(["2026-12-16"]);
/** The rows the night's search wrote to the Sheet (contract r4), as the worker lists them. */
const WRITTEN = [
  { title: "Growth Analyst", company: "Northwind Studio", link: "https://example.invalid/jobs/growth", location: "Remote",
    source: "Nightly search", salary: "", fitScore: 9, status: "New", dateFound: NIGHT, summary: "" },
];

/** Nights whose append answer was lost and a re-read found the row (r5 `uncertainRows`). */
const UNCERTAIN_NIGHTS = new Set(["2026-12-17"]);
/** A row from an append whose answer was lost, found in the Sheet by the re-read; one more listed in both lists. */
const UNCERTAIN = [
  { ...WRITTEN[0], title: "Ops Analyst", link: "https://example.invalid/jobs/ops", fitScore: 7 },
  { ...WRITTEN[0], link: "https://example.invalid/jobs/growth/?utm_source=nightly" },
];
/** A tunnel host the worker lists (allowedHosts): the nightly route still refuses it (r5). */
const TUNNEL_HOST = "jobbored-tunnel.example.test";

/** The variable that names the worker's ports for this run, e.g. `19910,19911` (WAVE7 item 8). */
const WORKER_PORTS_VAR = "JOBBORED_TEST_WORKER_PORTS";

/**
 * The ports listed in JOBBORED_TEST_WORKER_PORTS, in order; none when it is unset or empty.
 * @param {Record<string, string | undefined>} env @returns {number[]}
 */
function listedWorkerPorts(env) {
  const raw = String(env[WORKER_PORTS_VAR] ?? "").trim();
  if (!raw) return [];
  return raw.split(",").map((part) => part.trim()).filter(Boolean).map((part) => {
    // Decimal digits only: Number() would also take "0x4DB8" or "19912.0" as a port.
    const port = /^\d+$/.test(part) ? Number(part) : NaN;
    if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error(`${WORKER_PORTS_VAR}: "${part}" is not a port`);
    return port;
  });
}

/**
 * Serve the worker's router on loopback (WAVE7 item 8: no fixed band). A port listed in
 * JOBBORED_TEST_WORKER_PORTS and not yet `taken` is used when there is one; a listed port that is busy fails
 * the test by name and never falls through to another lane's port. Unset, the system picks a free port.
 * @param {import("node:test").TestContext} t @param {import("node:http").RequestListener} listener
 * @param {number[]} [taken] ports this test already used (a relaunched worker comes back on another one)
 * @param {Record<string, string | undefined>} [env]
 * @returns {Promise<{ server: import("node:http").Server, port: number }>}
 */
async function serveWorker(t, listener, taken = [], env = process.env) {
  const wanted = listedWorkerPorts(env).find((port) => !taken.includes(port)) ?? 0;
  const server = createHttpServer(listener);
  await new Promise((done, fail) => {
    server.once("error", (error) => fail(wanted
      ? new Error(`${WORKER_PORTS_VAR} names port ${wanted}, and it is busy (${/** @type {any} */ (error).code})`)
      : error));
    server.listen(wanted, "127.0.0.1", () => done(undefined));
  });
  t.after(() => stop(server));
  const address = server.address();
  const port = address && typeof address === "object" ? address.port : 0;
  assert.ok(port > 0, "the worker is listening");
  assert.notEqual(port, API_PORT, "the worker never takes the port the API stand-in answers for");
  return { server, port };
}

/** Every file under `dir`, as text. @param {string} dir @returns {string} */
function allText(dir) {
  if (!existsSync(dir)) return "";
  return readdirSync(dir).map((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? allText(path) : readFileSync(path, "utf8");
  }).join("\n");
}

/**
 * One worker process: the real router, the real nightly handler, the real run-status store on `stateDir`.
 * Calling it again on the same folder is a worker restart. Every log line it writes lands in `logs`.
 * @param {string} stateDir @param {string[]} logs @param {any[]} dispatched
 */
async function strictWorker(stateDir, logs, dispatched) {
  const { createWorkerRequestListener } = await import(pathToFileURL(join(WEBHOOK, "worker-router.ts")).href);
  const { createNightlyRunHandler, nightlyRunId } = await import(pathToFileURL(NIGHTLY_HANDLER).href);
  const { buildAcceptedRunStatus, createDiscoveryRunStatusStore } = await import(pathToFileURL(join(WORKER_SRC, "state", "run-status-store.ts")).href);
  const record = (/** @type {string} */ event, /** @type {Record<string, unknown>} */ details) => logs.push(`${event} ${JSON.stringify(details)}`);
  const store = createDiscoveryRunStatusStore(stateDir, { log: record });
  const nightlyRuns = createNightlyRunHandler({
    runMode: "local", webhookSecret: SECRET, readAutopilotToken: () => APP_TOKEN,
    runStatusStore: store,
    /* The search: the real webhook strips the Google token before it records the run, then writes the Sheet
       with it. Here the run is recorded the same way and ends at once, listing the rows it wrote. Since r5 the
       nightly handler passes the run's identity in process (`trusted`: the server-only `nightly_` id and the
       nightly marker), never in the body; an older worker named the night in `idempotencyKey`. */
    handleDiscovery: async (/** @type {any} */ request, /** @type {any} */ trusted) => {
      const body = JSON.parse(request.bodyText);
      dispatched.push(body);
      const night = trusted?.nightly?.night ?? String(body.idempotencyKey).replace(/^nightly:/, "");
      const runId = trusted?.runId ?? nightlyRunId(body.sheetId, night);
      const at = new Date().toISOString();
      const accepted = buildAcceptedRunStatus({
        runId, trigger: "scheduled",
        request: { sheetId: body.sheetId, variationKey: body.variationKey, requestedAt: body.requestedAt }, acceptedAt: at,
        ...(trusted?.nightly ? { nightly: trusted.nightly } : {}),
      });
      const ended = { ...accepted, terminal: true, startedAt: at, completedAt: at, updatedAt: at, appendedRows: WRITTEN,
        ...(UNCERTAIN_NIGHTS.has(night) ? { uncertainRows: UNCERTAIN } : {}),
        runStats: { schemaVersion: 1, funnel: { candidates: 2 } } };
      store.put({ ...accepted, status: "running", startedAt: at, updatedAt: at });
      /* The real webhook answers at once and searches in the background. */
      setImmediate(() => store.put(FAILS_MID_RUN.has(night)
        /* Google refused the token after the first rows landed (r4.1): those rows are listed too. */
        ? { ...ended, status: "write_failed", message: "Sheet write failed.", error: "HTTP 401",
          writeResult: { appended: 0, updated: 0, skippedDuplicates: 0, warnings: [], writeError: { httpStatus: 401, message: "HTTP 401" } } }
        : { ...ended, status: "completed", message: "Added 1 new role.",
          writeResult: { appended: WRITTEN.length, updated: 0, skippedDuplicates: 0, warnings: [] } }));
      return { status: 202, body: JSON.stringify({ ok: true, runId }) };
    },
    loadStoredWorkerConfig: async () => ({ targetRoles: ["Growth Analyst"], includeKeywords: [] }),
    isRunActive: () => false, activeRunId: () => null, now: () => new Date(), log: record,
  });
  const reply = async () => ({ status: 200, body: JSON.stringify({ ok: true }) });
  const listener = createWorkerRequestListener({
    runtimeConfig: { runMode: "local", allowedOrigins: ["http://127.0.0.1:8080"], allowedHosts: [TUNNEL_HOST], webhookSecret: SECRET },
    runStatusStore: store,
    buildHealthPayload: async () => ({ ok: true }),
    handlers: { discovery: reply, discoveryProfile: reply, pipelineUpdate: reply, ingestUrl: reply, cleanupExpired: reply },
    logEvent: record,
    nightlyRuns,
  });
  return { listener, store, nightlyRunId };
}

/** A worker without the nightly route: the router as this head builds it. */
async function plainWorker() {
  const { createWorkerRequestListener } = await import(pathToFileURL(join(WEBHOOK, "worker-router.ts")).href);
  const reply = async () => ({ status: 200, body: JSON.stringify({ ok: true }) });
  return createWorkerRequestListener({
    runtimeConfig: { runMode: "local", allowedOrigins: [], allowedHosts: [], webhookSecret: SECRET },
    runStatusStore: { get: () => null, list: () => ({ runs: [], nextBefore: null }) },
    buildHealthPayload: async () => ({ ok: true }),
    handlers: { discovery: reply, discoveryProfile: reply, pipelineUpdate: reply, ingestUrl: reply, cleanupExpired: reply },
    logEvent: () => {},
  });
}

/** @param {import("node:http").Server} server */
function stop(server) {
  if (!server.listening) return Promise.resolve();
  server.closeAllConnections();
  return new Promise((done) => server.close(() => done(undefined)));
}

/**
 * The Mac app's timer, with this app's API as a stand-in that records the appended rows and the prepare claim.
 * Requests to the worker go to the real router untouched.
 * @param {number} workerPort @param {string[]} logs
 */
function appTimer(workerPort, logs, now = MONDAY) {
  /** @type {{ appended: any[], claims: any[], workerPosts: { status: number, body: any }[], workerReads: any[], order: string[] }} */
  const seen = { appended: [], claims: [], workerPosts: [], workerReads: [], order: [] };
  const json = (/** @type {any} */ body, status = 200) => new Response(JSON.stringify(body), { status });
  const fetchImpl = async (/** @type {string} */ url, /** @type {any} */ init = {}) => {
    const u = new URL(url);
    if (Number(u.port) === workerPort) {
      const res = await fetch(url, init);
      const text = await res.text();
      const body = text ? JSON.parse(text) : null;
      if (u.pathname === "/runs" && init.method === "POST") seen.workerPosts.push({ status: res.status, body });
      else seen.workerReads.push(body);
      return new Response(text, { status: res.status });
    }
    if (u.pathname.endsWith("/settings")) return json({ settings: { nightly: true, hour: 2 }, sheetId: SHEET });
    if (u.pathname.endsWith("/candidates/append") && init.method === "POST") {
      seen.appended.push(JSON.parse(init.body));
      seen.order.push("append");
      return json({ appended: 1, kept: 0 });
    }
    if (u.pathname.endsWith("/runs") && init.method === "POST") {
      const body = JSON.parse(init.body);
      seen.claims.push(body);
      seen.order.push("claim");
      return json({ run: { id: body.slotKey, state: "finished", ready: 0, needsYou: 0, documentsReady: 0, message: "Done." } }, 201);
    }
    return json({ error: "missing" }, 404);
  };
  const timer = createAutopilotTimer({
    now,
    fetch: /** @type {any} */ (fetchImpl),
    apiState: () => ({ own: true, state: "running", port: API_PORT }),
    workerState: () => ({ own: true, state: "running", port: workerPort }),
    mintGoogleAccessToken: async () => GOOGLE,
    wait: async () => {},
    token: APP_TOKEN,
    log: (line) => logs.push(line),
  });
  return { timer, seen };
}

/** A POST /runs straight to the worker, as something other than the app might send it. */
async function postRuns(/** @type {number} */ port, /** @type {Record<string, string>} */ headers, /** @type {any} */ body) {
  const res = await fetch(`http://127.0.0.1:${port}/runs`, {
    method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

/**
 * A request with a chosen Host header (fetch cannot set one), as a tunnel or a page on another name would send it.
 * @param {number} port @param {string} method @param {string} path @param {Record<string, string>} headers @param {any} [body]
 * @returns {Promise<{ status: number, body: any }>}
 */
function rawRequest(port, method, path, headers, body) {
  return new Promise((done, fail) => {
    const text = body === undefined ? "" : JSON.stringify(body);
    const req = httpRequest({ host: "127.0.0.1", port, method, path,
      headers: { ...(text ? { "content-type": "application/json", "content-length": String(Buffer.byteLength(text)) } : {}), ...headers } }, (res) => {
      let out = "";
      res.setEncoding("utf8");
      res.on("data", (chunk) => (out += chunk));
      res.on("end", () => done({ status: res.statusCode ?? 0, body: out ? JSON.parse(out) : null }));
    });
    req.on("error", fail);
    req.end(text);
  });
}

const contractBody = (/** @type {Record<string, unknown>} */ over = {}) =>
  ({ trigger: "nightly", night: NIGHT, sheetId: SHEET, maxLeads: 30, googleAccessToken: GOOGLE, ...over });

test("autopilot-w1-train-B6: the timer's nightly search against the worker's real router", async (t) => {
  /** @type {string[]} */
  const logs = [];

  if (!HAS_NIGHTLY_ROUTE) {
    /* This head's worker predates the nightly route: the honest fallback. */
    const { port: workerPort } = await serveWorker(t, await plainWorker());
    const { timer, seen } = appTimer(workerPort, logs);
    await timer.checkNow("contract");
    assert.equal(seen.workerPosts.length, 1, "the timer asked the worker");
    assert.ok([404, 405].includes(seen.workerPosts[0].status), `no nightly route at this head: ${seen.workerPosts[0].status}`);
    assert.equal(seen.claims.length, 1, "the prepare run is asked for whatever the worker answered");
    assert.equal(seen.claims[0].search, NO_NIGHTLY_ROUTE);
    assert.ok(logs.some((line) => line.endsWith(NO_NIGHTLY_ROUTE)), logs.join("\n"));
    for (const line of logs) assert.ok(!line.includes(GOOGLE) && !line.includes(APP_TOKEN), `no secret in the log: ${line}`);
    assert.ok(!JSON.stringify(seen.claims).includes(GOOGLE), "the Google token never reaches this app's API");
    return;
  }

  /* ---- strict: this head's worker has the nightly route ---- */
  const stateDir = mkdtempSync(join(tmpdir(), "jobbored-nightly-contract-"));
  t.after(() => rmSync(stateDir, { recursive: true, force: true }));
  /** @type {any[]} */
  const dispatched = [];

  // 1. The night's search: accepted, dispatched once with the minted token, and its rows reach the API first.
  const first = await strictWorker(stateDir, logs, dispatched);
  const { server: firstServer, port: workerPort } = await serveWorker(t, first.listener);
  const app = appTimer(workerPort, logs);
  await app.timer.checkNow("contract");
  const answer = app.seen.workerPosts[0];
  assert.ok(answer, "the timer asked the worker");
  assert.equal(answer.status, 200, `the worker accepts the timer's request: ${JSON.stringify(answer.body)}`);
  assert.equal(answer.body.reused, false);
  assert.equal(answer.body.runId, first.nightlyRunId(SHEET, NIGHT), "one run id per Sheet and night");
  assert.equal(dispatched.length, 1, "one search started");
  assert.equal(dispatched[0].googleAccessToken, GOOGLE, "with the minted token");
  assert.equal(dispatched[0].sheetId, SHEET);
  const read = app.seen.workerReads.at(-1);
  assert.equal(read.state, "done");
  assert.equal(read.kind, "nightly");
  assert.equal(read.night, NIGHT);
  assert.deepEqual(read.writtenRows, WRITTEN, "the finished run lists the rows it wrote (r4)");
  assert.deepEqual(app.seen.appended, [{ sheetId: SHEET, rows: WRITTEN }], "the rows went to this app's API");
  assert.deepEqual(app.seen.order, ["append", "claim"], "before the prepare run was asked for");
  assert.match(app.seen.claims[0].search, /^Nightly search looked at 2 roles and added 1 new one to your Sheet\.$/);

  // 2. Relaunch: the app and the worker restart (a new handler and store on the same folder; the worker may
  //    come back on another port). One search a night.
  await stop(firstServer);
  first.store.close?.();
  const second = await strictWorker(stateDir, logs, dispatched);
  const { port: port2 } = await serveWorker(t, second.listener, [workerPort]);
  const relaunched = appTimer(port2, logs);
  await relaunched.timer.checkNow("relaunch");
  assert.ok(relaunched.seen.workerPosts[0], logs.join("\n"));
  assert.equal(relaunched.seen.workerPosts[0].status, 200);
  assert.equal(relaunched.seen.workerPosts[0].body.reused, true, "the restarted worker answers with the night's run");
  assert.equal(relaunched.seen.workerPosts[0].body.runId, answer.body.runId);
  assert.equal(dispatched.length, 1, "no second search for the same night");
  const again = await postRuns(port2, { [TOKEN_HEADER]: APP_TOKEN }, contractBody());
  assert.equal(again.body.reused, true, "a direct repeat is the same run too");
  assert.equal(dispatched.length, 1);

  // 3. Refusals: nothing starts and no run is recorded.
  const otherNight = "2026-12-15";
  const before = allText(stateDir);
  const noToken = await postRuns(port2, {}, contractBody({ night: otherNight }));
  assert.equal(noToken.status, 401);
  assert.equal(noToken.body.code, "token_required");
  const wrongToken = await postRuns(port2, { [TOKEN_HEADER]: "not-the-app" }, contractBody({ night: otherNight }));
  assert.equal(wrongToken.status, 401);
  for (const origin of ["http://127.0.0.1:8080", "https://evil.example"]) {
    const fromPage = await postRuns(port2, { [TOKEN_HEADER]: APP_TOKEN, origin }, contractBody({ night: otherNight }));
    assert.equal(fromPage.status, 403, origin);
    assert.equal(fromPage.body.code, "origin_not_allowed", origin);
  }
  /* r5: a tunnel or unlisted Host is refused on the nightly route even when the worker lists it as a tunnel:
     with an Origin as origin_not_allowed (the Origin is checked first), without one as loopback_only. */
  for (const host of [TUNNEL_HOST, "unlisted.example.test"]) {
    const withOrigin = await rawRequest(port2, "POST", "/runs", { host, origin: `https://${host}`, [TOKEN_HEADER]: APP_TOKEN }, contractBody({ night: otherNight }));
    assert.equal(withOrigin.status, 403, `${host} with an Origin`);
    assert.equal(withOrigin.body.code, "origin_not_allowed", `${host} with an Origin`);
    const noOrigin = await rawRequest(port2, "POST", "/runs", { host, [TOKEN_HEADER]: APP_TOKEN }, contractBody({ night: otherNight }));
    assert.equal(noOrigin.status, 403, `${host} without an Origin`);
    assert.equal(noOrigin.body.code, "loopback_only", `${host} without an Origin`);
  }
  const noGoogle = await postRuns(port2, { [TOKEN_HEADER]: APP_TOKEN }, contractBody({ night: otherNight, googleAccessToken: undefined }));
  assert.equal(noGoogle.status, 409);
  assert.equal(noGoogle.body.code, "google_access_missing");
  assert.equal(second.store.get(second.nightlyRunId(SHEET, otherNight)), null, "no run record for a refused night");
  assert.equal(dispatched.length, 1, "no refusal started a search");
  assert.equal(allText(stateDir), before, "no refusal wrote a run record");

  // 4. r4.1: a search that fails after its first rows landed lists them; they reach the API before the
  //    prepare run, and the run log says the search stopped.
  const wednesday = appTimer(port2, logs, () => new Date(2026, 11, 16, 3, 0));
  await wednesday.timer.checkNow("r4.1");
  const failedRead = wednesday.seen.workerReads.at(-1);
  assert.equal(failedRead.state, "failed");
  assert.equal(failedRead.message, "Google sign-in expired. Open JobBored and sign in again.");
  assert.deepEqual(failedRead.writtenRows, WRITTEN, "a failed run lists the rows that landed (r4.1)");
  assert.deepEqual(wednesday.seen.appended, [{ sheetId: SHEET, rows: WRITTEN }]);
  assert.deepEqual(wednesday.seen.order, ["append", "claim"]);
  assert.equal(wednesday.seen.claims[0].search,
    "Nightly search did not finish: Google sign-in expired. Open JobBored and sign in again. It added 1 role to your Sheet before it stopped; JobBored is preparing it tonight.");

  // 5. r5 uncertainRows: rows from an append whose answer was lost, found by a re-read, go to the API with the
  //    written rows, each role once by the append route's identity, before the prepare run.
  const thursday = appTimer(port2, logs, () => new Date(2026, 11, 17, 3, 0));
  await thursday.timer.checkNow("r5 uncertain");
  const uncertainRead = thursday.seen.workerReads.at(-1);
  assert.equal(uncertainRead.state, "done");
  assert.deepEqual(uncertainRead.uncertainRows, UNCERTAIN, "the run lists the rows found after an unconfirmed save (r5)");
  assert.deepEqual(thursday.seen.appended, [{ sheetId: SHEET, rows: [...WRITTEN, UNCERTAIN[0]] }], "one request; the row in both lists once");
  assert.deepEqual(thursday.seen.order, ["append", "claim"]);
  assert.equal(thursday.seen.claims[0].search,
    "Nightly search looked at 2 roles and added 1 new one to your Sheet. 1 more role was found already in your Sheet after a save JobBored could not confirm.");

  // 6. r5: the contract fields and the rows go only to the app itself (direct loopback, app token).
  const asApp = await rawRequest(port2, "GET", `/runs/${encodeURIComponent(answer.body.runId)}`, { [TOKEN_HEADER]: APP_TOKEN });
  assert.equal(asApp.body.state, "done");
  assert.deepEqual(asApp.body.writtenRows, WRITTEN);
  for (const [label, headers] of /** @type {Array<[string, Record<string, string>]>} */ ([
    ["no app token", {}], ["a wrong app token", { [TOKEN_HEADER]: "not-the-app" }],
    ["a page Origin", { [TOKEN_HEADER]: APP_TOKEN, origin: "http://127.0.0.1:8080" }],
  ])) {
    const other = await rawRequest(port2, "GET", `/runs/${encodeURIComponent(answer.body.runId)}`, headers);
    assert.equal(other.body?.writtenRows, undefined, `${label}: no rows`);
    assert.equal(other.body?.kind, undefined, `${label}: no contract fields`);
  }

  // 7. No credential in any log line (the app's and the worker's) or run record (on disk and as served).
  const served = await (await fetch(`http://127.0.0.1:${port2}/runs/${encodeURIComponent(answer.body.runId)}`)).text();
  const records = allText(stateDir);
  assert.ok(records.includes(answer.body.runId) || records.length > 0, "the run record is on disk");
  for (const secret of [GOOGLE, APP_TOKEN, SECRET]) {
    for (const line of logs) assert.ok(!line.includes(secret), `no credential in the log: ${line}`);
    assert.ok(!records.includes(secret), "no credential in the run record on disk");
    assert.ok(!served.includes(secret), "no credential in the run as served");
    assert.ok(!JSON.stringify([...app.seen.claims, ...relaunched.seen.claims, ...wednesday.seen.claims, ...thursday.seen.claims,
      ...app.seen.appended, ...thursday.seen.appended]).includes(secret),
      "no credential reaches this app's API");
  }
});

/* ---- WAVE7 item 8: where the worker listens ---- */

/** A port nobody holds right now: the system picks it, then it is let go. */
async function freePort() {
  const probe = createHttpServer();
  await new Promise((done) => probe.listen(0, "127.0.0.1", () => done(undefined)));
  const address = probe.address();
  await new Promise((done) => probe.close(() => done(undefined)));
  return address && typeof address === "object" ? address.port : 0;
}

const hello = /** @type {import("node:http").RequestListener} */ ((_req, res) => res.end("ok"));

test("WAVE7 item 8: unset, the worker listens on a port the system picks, not a fixed band", async (t) => {
  const first = await serveWorker(t, hello, [], {});
  const second = await serveWorker(t, hello, [first.port], {});
  for (const { port } of [first, second]) {
    assert.ok(port < 19720 || port > 19724, `outside the old band: ${port}`);
    assert.ok(![8080, 3847, 8644].includes(port), "never one of the live app's ports");
    assert.equal(await (await fetch(`http://127.0.0.1:${port}/`)).text(), "ok");
  }
  assert.notEqual(first.port, second.port, "a relaunched worker comes back on another port");
});

test("WAVE7 item 8: JOBBORED_TEST_WORKER_PORTS names the ports, in order, skipping one already used", async (t) => {
  const [a, b] = [await freePort(), await freePort()];
  const env = { JOBBORED_TEST_WORKER_PORTS: ` ${a}, ${b} ` };
  const first = await serveWorker(t, hello, [], env);
  assert.equal(first.port, a);
  const second = await serveWorker(t, hello, [a], env);
  assert.equal(second.port, b, "the relaunch takes the next listed port");
  const third = await serveWorker(t, hello, [a, b], env);
  assert.ok(third.port !== a && third.port !== b && third.port > 0, "past the list, the system picks one");
});

test("WAVE7 item 8: a listed port that is busy fails by name and never takes another port", async (t) => {
  const holder = await serveWorker(t, hello, [], {});
  const env = { JOBBORED_TEST_WORKER_PORTS: String(holder.port) };
  await assert.rejects(serveWorker(t, hello, [], env), new RegExp(`JOBBORED_TEST_WORKER_PORTS names port ${holder.port}, and it is busy`));
  assert.throws(() => listedWorkerPorts({ JOBBORED_TEST_WORKER_PORTS: "19910,abc" }), /"abc" is not a port/);
  assert.deepEqual(listedWorkerPorts({ JOBBORED_TEST_WORKER_PORTS: "" }), []);
  // Adversary nits: a trailing comma is no port to refuse, and a port is written in decimal digits only.
  assert.deepEqual(listedWorkerPorts({ JOBBORED_TEST_WORKER_PORTS: "19912," }), [19912]);
  assert.throws(() => listedWorkerPorts({ JOBBORED_TEST_WORKER_PORTS: "0x4DB8" }), /"0x4DB8" is not a port/);
  assert.throws(() => listedWorkerPorts({ JOBBORED_TEST_WORKER_PORTS: "19912.0" }), /"19912.0" is not a port/);
});
