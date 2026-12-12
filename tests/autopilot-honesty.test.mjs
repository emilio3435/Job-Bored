/* W1-SRV-B, spec S4 and W1 3.9: the run never pretends. With no approved evidence or no PDF browser it writes no
   documents, says why in the log, and leaves no failed draft behind; documents whose files changed on disk, or
   whose evidence changed after drafting, show as failed, and the server refuses to approve them. */
import assert from "node:assert/strict";
import { readdir, writeFile } from "node:fs/promises";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import express from "../server/node_modules/express/index.js";
import { registerWorkflowApi } from "../server/workflow-api.mjs";
import { NO_EVIDENCE, NO_PDF } from "../server/autopilot-plan.mjs";
import { PDF_BROWSER_MISSING } from "../server/materials-pdf.mjs";
import { PROBE_REUSE_MS } from "../server/autopilot-api.mjs";
import { GROWTH, SHEET, fakeOperations, pdfOk, row, runToEnd, setupRun } from "./autopilot-fixtures.mjs";

/** @param {any} fixture */
async function runOnce(fixture) {
  fixture.store.replaceCandidates(SHEET, [row(GROWTH)], new Date().toISOString());
  const runId = (await fixture.autopilot.start({ trigger: "manual", sheetId: SHEET })).body.run.id;
  await runToEnd(fixture, runId);
  return { runId, log: fixture.store.events(runId).map((/** @type {any} */ event) => event.message) };
}

test("with no evidence files the run writes no documents, says so, and creates no failed draft job", async (t) => {
  const operations = fakeOperations();
  operations.evidence = null;
  let probes = 0;
  const fixture = await setupRun(t, { operations, probePdf: async () => { probes += 1; return pdfOk(); } });
  const { runId, log } = await runOnce(fixture);
  assert.equal(fixture.store.outcomes(runId)[0].outcome, "researched");
  assert.ok(log.includes(`${NO_EVIDENCE} Research still runs.`), log.join("\n"));
  const role = fixture.service.get(SHEET, GROWTH);
  assert.equal(role.dossier.status, "ready", "research still ran");
  assert.equal(role.jobs.draft, null, "no draft job at all, failed or otherwise");
  assert.equal(role.packet, null);
  assert.equal(operations.draftCount(GROWTH), 0);
  assert.equal(probes, 0, "no browser is started when there is nothing to write from");
});

test("with a PDF browser that will not start the run writes no documents and says so; with none it says to install Chrome", async (t) => {
  const failing = await setupRun(t, { probePdf: async () => ({ ok: false, detail: "the browser did not launch" }) });
  const first = await runOnce(failing);
  assert.equal(failing.store.outcomes(first.runId)[0].outcome, "researched");
  assert.ok(first.log.includes(`${NO_PDF} Research still runs.`), first.log.join("\n"));
  assert.ok(first.log.includes("The PDF browser did not start (the browser did not launch)."), first.log.join("\n"));
  assert.equal(failing.service.get(SHEET, GROWTH).jobs.draft, null);
  assert.equal(failing.operations.draftCount(GROWTH), 0);
  assert.deepEqual(await failing.autopilot.pdfEngine(), {
    state: "unavailable", browser: null, detail: "the browser did not launch", at: (await failing.autopilot.pdfEngine()).at,
  });

  const missing = await setupRun(t, { probePdf: async () => ({ ok: false, missing: true, detail: PDF_BROWSER_MISSING }) });
  const second = await runOnce(missing);
  assert.ok(second.log.includes(`${PDF_BROWSER_MISSING} Research still runs.`), second.log.join("\n"));
  assert.equal(missing.service.get(SHEET, GROWTH).jobs.draft, null);
  assert.equal((await missing.autopilot.pdfEngine()).detail, "Install Google Chrome so JobBored can create PDF files.");
});

/** @param {number} port */
function portIsFree(port) {
  return new Promise((done) => {
    const probe = createServer();
    probe.once("error", () => done(false));
    probe.listen(port, "127.0.0.1", () => probe.close(() => done(true)));
  });
}

/* W1-B's private port band (19510-19519), second half; tests/autopilot-boundaries.test.mjs takes the first half.
   A busy port belongs to another lane: wait, never take it. */
async function pickPort() {
  for (let round = 0; round < 40; round += 1) {
    for (let port = 19515; port <= 19519; port += 1) if (await portIsFree(port)) return port;
    await sleep(500);
  }
  throw new Error("no free port in 19515-19519");
}

/**
 * The real API mount on a private port with fake operations.
 * @param {import("node:test").TestContext} t @param {import("../server/autopilot.mjs").PdfProbe} probePdf
 */
/**
 * @param {import("node:test").TestContext} t
 * @param {import("../server/autopilot.mjs").PdfProbe} probePdf
 * @param {{ clock?: () => Date, env?: Record<string, string> }} [options]
 */
async function mountApi(t, probePdf, { clock, env = {} } = {}) {
  const directory = await mkdtemp(join(tmpdir(), "jobbored-honesty-"));
  const operations = fakeOperations();
  const port = await pickPort();
  const app = express();
  app.use(express.json());
  const api = await registerWorkflowApi(app, {
    env: { JOBBORED_WORKFLOW: "1", JOBBORED_WORKFLOW_DIR: directory, ...env }, host: "127.0.0.1", port,
    operations: /** @type {any} */ (operations), autopilot: { intervalMs: 10, log: () => {}, probePdf, ...(clock ? { clock } : {}) },
  });
  assert.ok(api);
  const server = app.listen(port, "127.0.0.1");
  await new Promise((done) => server.once("listening", done));
  t.after(async () => {
    await new Promise((done) => server.close(done));
    api.close();
    await rm(directory, { recursive: true, force: true });
  });
  const base = `http://127.0.0.1:${port}/api/workflow`;
  /** @param {string} path @param {{ method?: string, body?: unknown, headers?: Record<string, string> }} [options] */
  const call = async (path, { method = "GET", body, headers = {} } = {}) => {
    const response = await fetch(`${base}${path}`, { method, headers: { ...(body ? { "content-type": "application/json" } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined });
    return { status: response.status, body: await response.json() };
  };
  return { directory, operations, api, call };
}

/** A mounted API whose run took the fixture role to ready, with a PDF check that found a browser. @param {import("node:test").TestContext} t */
async function startApi(t) {
  const { directory, operations, api, call } = await mountApi(t, pdfOk);
  await call("/autopilot/candidates", { method: "PUT", body: { sheetId: SHEET, rows: [row(GROWTH)] } });
  const started = await call("/autopilot/runs", { method: "POST", body: { trigger: "manual", sheetId: SHEET } });
  assert.equal(started.status, 201, JSON.stringify(started.body));
  for (let index = 0; index < 500 && api.autopilot.active(); index += 1) await sleep(10);
  assert.equal(api.autopilot.detail(started.body.run.id).roles[0].outcome, "ready");
  const item = async () => (await call(`/inbox?sheetId=${SHEET}`)).body.items.find((/** @type {any} */ entry) => entry.roleId === GROWTH);
  assert.equal((await item()).state, "ready");
  /** Move the prepared role to Researching (the owner's tap), then try to approve the handoff the run prepared. */
  const approve = async () => {
    const role = api.get(SHEET, GROWTH);
    if (role?.stage === "New") {
      await call("/actions", { method: "POST", body: { sheetId: SHEET, roleId: GROWTH, actionId: "inbox-move-researching-1", type: "transition", from: "New", to: "Researching", role: { stage: "Researching" } } });
    }
    const handoff = /** @type {any} */ (api.get(SHEET, GROWTH)).applying.handoff;
    return call("/actions", { method: "POST", body: { sheetId: SHEET, roleId: GROWTH, actionId: "inbox-approve-0123456789abcdef", type: "approval", input: { version: handoff.version, grants: handoff.requiredGrants } } });
  };
  return { directory, operations, item, approve };
}

test("a packet whose file was altered on disk is shown as failed, and approving it is refused", async (t) => {
  const { directory, item, approve } = await startApi(t);
  const packets = join(directory, "packets");
  const [roleDir] = await readdir(packets);
  const [version] = await readdir(join(packets, roleDir));
  await writeFile(join(packets, roleDir, version, "resume.pdf"), "changed after the check");
  const shown = await item();
  assert.equal(shown.state, "failed");
  assert.equal(shown.intact, false);
  assert.deepEqual(shown.problem, { code: "files_changed", message: "The saved files changed. Create them again before using them.", step: "files" });
  const refused = await approve();
  assert.equal(refused.status, 409, JSON.stringify(refused.body));
  assert.equal(refused.body.code, "workflow_file_changed");
});

test("evidence changed after drafting shows as failed, and Approve is refused by the server", async (t) => {
  const { operations, item, approve } = await startApi(t);
  operations.evidence = "test-evidence-2";
  const shown = await item();
  assert.equal(shown.state, "failed");
  assert.equal(shown.problem.code, "evidence_changed");
  assert.equal(shown.problem.message, "The posting or your résumé facts changed after these documents were written.");
  const refused = await approve();
  assert.equal(refused.body.code, "workflow_evidence_changed", JSON.stringify(refused.body));
  assert.ok(refused.status >= 400);
});

test("health says which PDF browser was found; a plain read never starts one, POST .../health/probe does", async (t) => {
  let probes = 0;
  let now = Date.parse("2026-12-11T09:00:00.000Z");
  /** @type {Awaited<ReturnType<import("../server/autopilot.mjs").PdfProbe>>} */
  let answer = { ok: true, browser: { name: "Google Chrome", source: "installed" } };
  const { call } = await mountApi(t, async () => { probes += 1; return answer; }, { clock: () => new Date(now) });
  const plain = (await call("/autopilot/health")).body;
  assert.equal(plain.pdfEngine, "unchecked");
  assert.equal(plain.pdfBrowser, null);
  assert.equal(probes, 0, "a plain health read launches nothing");
  const probed = (await call("/autopilot/health/probe", { method: "POST" })).body;
  assert.equal(probes, 1);
  assert.equal(probed.pdfEngine, "ok");
  assert.deepEqual(probed.pdfBrowser, { name: "Google Chrome", source: "installed" });
  assert.ok(probed.pdfCheckedAt);
  assert.equal((await call("/autopilot/health")).body.pdfBrowser.name, "Google Chrome", "the last check is remembered");
  answer = { ok: false, missing: true, detail: PDF_BROWSER_MISSING };
  now += PROBE_REUSE_MS + 1_000;
  const missing = (await call("/autopilot/health/probe", { method: "POST" })).body;
  assert.equal(probes, 2, "an answer older than 30 s is checked again");
  assert.equal(missing.pdfEngine, "unavailable");
  assert.equal(missing.pdfBrowser, null);
  assert.equal(missing.pdfDetail, "Install Google Chrome so JobBored can create PDF files.");
});

test("a GET with ?probe=1 and no Origin launches nothing (a cross-site <img> or <script> sends exactly that)", async (t) => {
  let probes = 0;
  const { call } = await mountApi(t, async () => { probes += 1; return pdfOk(); });
  const answer = await call("/autopilot/health?probe=1");
  assert.equal(answer.status, 200);
  assert.equal(answer.body.pdfEngine, "unchecked", "?probe=1 is ignored on a plain GET");
  assert.equal(probes, 0);
});

/* W1 B1 (Sol round 2): the token no longer opens a launch path on GET; only the POST launches. */
test("a GET ?probe=1 with the app's timer token launches nothing either; the POST does", async (t) => {
  let probes = 0;
  const { call } = await mountApi(t, async () => { probes += 1; return pdfOk(); }, { env: { JOBBORED_AUTOPILOT_TOKEN: "timer-secret" } });
  assert.equal((await call("/autopilot/health?probe=1", { headers: { "x-jobbored-autopilot-token": "wrong" } })).body.pdfEngine, "unchecked");
  assert.equal((await call("/autopilot/health?probe=1", { headers: { "x-jobbored-autopilot-token": "timer-secret" } })).body.pdfEngine, "unchecked");
  assert.equal(probes, 0, "no GET launches, token or not");
  assert.equal((await call("/autopilot/health/probe", { method: "POST", headers: { "x-jobbored-autopilot-token": "timer-secret" } })).body.pdfEngine, "ok");
  assert.equal(probes, 1);
});

test("a probe POST from a non-loopback Origin is refused with 403 and launches nothing", async (t) => {
  let probes = 0;
  const { call } = await mountApi(t, async () => { probes += 1; return pdfOk(); });
  for (const origin of ["https://evil.example", "null", "http://localhost.evil.example"]) {
    const refused = await call("/autopilot/health/probe", { method: "POST", headers: { origin } });
    assert.equal(refused.status, 403, origin);
    assert.equal(refused.body.code, "origin_not_allowed", origin);
  }
  assert.equal(probes, 0);
});

test("two probe POSTs at once launch one browser; a second POST inside 30 s reuses the answer", async (t) => {
  let probes = 0;
  /** @type {(value: Awaited<ReturnType<import("../server/autopilot.mjs").PdfProbe>>) => void} */
  let finish = () => {};
  let now = Date.parse("2026-12-11T09:00:00.000Z");
  const { call } = await mountApi(t, () => {
    probes += 1;
    return new Promise((resolve) => { finish = resolve; });
  }, { clock: () => new Date(now) });
  const first = call("/autopilot/health/probe", { method: "POST" });
  const second = call("/autopilot/health/probe", { method: "POST", headers: { origin: "http://127.0.0.1:8080" } });
  for (let index = 0; index < 200 && probes === 0; index += 1) await sleep(5);
  await sleep(50); // let the second request reach the route while the first launch is still running
  assert.equal(probes, 1, "one launch while the first is running");
  finish({ ok: true, browser: { name: "Google Chrome", source: "installed" } });
  const answers = await Promise.all([first, second]);
  for (const answer of answers) {
    assert.equal(answer.status, 200);
    assert.equal(answer.body.pdfEngine, "ok");
  }
  assert.equal(answers[0].body.pdfCheckedAt, answers[1].body.pdfCheckedAt, "both got the one check");
  assert.equal(probes, 1);
  now += PROBE_REUSE_MS - 1_000;
  const reused = await call("/autopilot/health/probe", { method: "POST" });
  assert.equal(probes, 1, "an answer less than 30 s old is reused, not launched again");
  assert.equal(reused.body.pdfCheckedAt, answers[0].body.pdfCheckedAt);
});
