/* W1-SRV-A, defect W1-3: the unattended run makes no paid model call, no Sheet request and no third-party
   lookup. Proved by behaviour: a full night through the real API and real research with `fetch` replaced, which
   fails on any host other than the sample employer. A second test pins `directSource: true` in research, the
   switch that keeps the SerpApi and Gemini lanes of the scraper shut.
   W1-SRV-B, Sol F12: the same fence around a night that runs the REAL research, draft, form and audit operations
   (approved evidence from the preview fixture, synthetic posting responses, a real PDF), asserts a packet was
   produced, and proves each fence works: foreign egress is refused, no logo resolver is launched (an owner's own
   draft does launch it), no Sheet request is made, and the run cannot send an approval, receipt or message. */
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { chmod, mkdir, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import express from "../server/node_modules/express/index.js";
import { logoResolverGate, targetSlug } from "../server/brand-logos.mjs";
import { registerWorkflowApi } from "../server/workflow-api.mjs";
import { buildRoleDossier } from "../server/role-dossier.mjs";
import { fetchWorkflowPreview } from "../server/workflow-preview-fixture.mjs";
import { RUN_ACTION_TYPES, assertRunAction } from "../server/autopilot-plan.mjs";
import { CEDAR, GROWTH, SHEET, pdfOk, row, runToEnd, setupRun } from "./autopilot-fixtures.mjs";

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

/* W1-B's private port band (19510-19519), first half; tests/autopilot-honesty.test.mjs takes the second half so
   the two files never race for one port. A busy port belongs to another lane: wait, never take it. */
async function pickPort() {
  for (let round = 0; round < 40; round += 1) {
    for (let port = 19510; port <= 19514; port += 1) if (await portIsFree(port)) return port;
    await sleep(500);
  }
  throw new Error("no free port in 19510-19514");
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

test("the run sends only prepare, draft and applying: never approval, receipt, recorded, transition, dismiss, decision, answers or cancelApplying", async (t) => {
  const fixture = await setupRun(t, { probePdf: pdfOk });
  /** @type {string[]} */
  const sent = [];
  const act = fixture.service.act;
  fixture.service.act = async (/** @type {any} */ body) => {
    sent.push(body.type);
    return act(body);
  };
  fixture.store.replaceCandidates(SHEET, [row(GROWTH, { fitScore: 9 }), row(CEDAR)], new Date().toISOString());
  const runId = (await fixture.autopilot.start({ trigger: "manual", sheetId: SHEET })).body.run.id;
  await runToEnd(fixture, runId);
  assert.ok(sent.length >= 2);
  assert.deepEqual([...new Set(sent)].sort(), ["applying", "draft", "prepare"], "with drafting on, all three steps ran");
  assert.deepEqual([...RUN_ACTION_TYPES], ["prepare", "draft", "applying"]);
  for (const type of ["approval", "receipt", "recorded", "transition", "dismiss", "decision", "answers", "cancelApplying", "retry", "research", undefined]) {
    assert.throws(() => assertRunAction(type), { code: "autopilot_action_refused" }, String(type));
  }
  for (const type of RUN_ACTION_TYPES) assert.doesNotThrow(() => assertRunAction(type));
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

const FIXTURE = fileURLToPath(new URL("./fixtures/workflow-preview/", import.meta.url));
/* A 1x1 PNG: a logo the owner already saved on this Mac. */
const SAVED_LOGO = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYGD4DwABBAEAwS2OUAAAAABJRU5ErkJggg==", "base64");

/**
 * Point the logo store at a temp folder with one saved mark, and put a stand-in `python3` first on PATH that
 * records every launch of the logo resolver. Restores everything after the test.
 * @param {import("node:test").TestContext} t @param {string} root
 */
async function fenceResolver(t, root) {
  const saved = Object.fromEntries(["PATH", "JOBBORED_LOGOS_DIR", "JOBBORED_HOME", "HERMES_LOGO_RESOLVER_SCRIPT", "JOBBORED_DESKTOP", "JOBBORED_LOGO_RESOLVER"].map((key) => [key, process.env[key]]));
  const logos = join(root, "logos");
  await mkdir(join(logos, "targets", "assets"), { recursive: true });
  await writeFile(join(logos, "targets", "assets", `logo-${targetSlug("Sample Studio")}.png`), SAVED_LOGO);
  const bin = join(root, "bin");
  await mkdir(bin, { recursive: true });
  const launches = join(root, "resolver-launches.log");
  /* Only a launch of the resolver script is caught; everything else (the Word writer) runs the real python3. */
  const real = (process.env.PATH ?? "").split(":").map((dir) => join(dir, "python3")).find((path) => path !== join(bin, "python3") && existsSync(path)) ?? "/usr/bin/false";
  await writeFile(join(bin, "python3"), `#!/bin/sh\ncase "$1" in\n  *logo_resolver.py) echo "$@" >> "${launches}"; exit 3;;\nesac\nexec "${real}" "$@"\n`);
  await chmod(join(bin, "python3"), 0o755);
  const script = join(root, "logo_resolver.py");
  await writeFile(script, "# stand-in: the real resolver must never run in this test\n");
  Object.assign(process.env, {
    PATH: `${bin}:${process.env.PATH ?? ""}`, JOBBORED_LOGOS_DIR: logos, JOBBORED_HOME: join(root, "home"), HERMES_LOGO_RESOLVER_SCRIPT: script,
  });
  delete process.env.JOBBORED_DESKTOP;
  delete process.env.JOBBORED_LOGO_RESOLVER;
  t.after(() => {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  return { launches, savedLogo: SAVED_LOGO.toString("base64") };
}

test("Sol F12: a night with the real research, draft, form and audit produces a packet inside the fence", { timeout: 240_000 }, async (t) => {
  const net = fenceNetwork(t);
  const root = await mkdtemp(join(tmpdir(), "jobbored-autopilot-f12-"));
  const resolver = await fenceResolver(t, root);
  const env = {
    JOBBORED_WORKFLOW: "1", JOBBORED_WORKFLOW_DIR: join(root, "workflow"), JOBBORED_HOME: join(root, "home"),
    JOBBORED_EDITORIAL_CONTENT_PATH: join(FIXTURE, "content.json"), JOBBORED_EDITORIAL_LEDGER_PATH: join(FIXTURE, "ledger.json"),
    JOBBORED_EDITORIAL_STYLE_PATH: join(FIXTURE, "style.md"),
  };
  const port = await pickPort();
  const app = express();
  app.use(express.json({ limit: "2mb" }));
  /** @type {string[]} */
  const lines = [];
  /* No operations are passed: these are the real ones, and the real PDF browser check. */
  const service = await registerWorkflowApi(app, { env, host: "127.0.0.1", port, autopilot: { intervalMs: 25, log: (line) => lines.push(line) } });
  assert.ok(service);
  const server = app.listen(port, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    service.close();
    await rm(root, { recursive: true, force: true });
  });
  const base = `http://127.0.0.1:${port}/api/workflow`;
  /** @param {string} path @param {string} method @param {unknown} [body] */
  const call = async (path, method = "GET", body = undefined) => {
    const response = await net.loopback(`${base}${path}`, {
      method, headers: body ? { "content-type": "application/json" } : {}, body: body ? JSON.stringify(body) : undefined,
    });
    return { status: response.status, body: await response.json() };
  };
  assert.equal((await call("/autopilot/candidates", "PUT", { sheetId: SHEET, rows: [row(GROWTH, { fitScore: 9.1 })] })).status, 200);
  assert.equal((await call("/autopilot/settings", "PUT", { nightly: true })).body.settings.nightly, true);
  const started = await call("/autopilot/runs", "POST", { trigger: "nightly", slotKey: "night-2026-12-11" });
  assert.equal(started.status, 201, JSON.stringify(started.body));
  let detail;
  for (let index = 0; index < 2000; index += 1) {
    detail = (await call(`/autopilot/runs/${started.body.run.id}`)).body;
    if (detail.run.state !== "running") break;
    await sleep(50);
  }
  assert.equal(detail.run.state, "finished", JSON.stringify(detail));
  const log = detail.events.map((/** @type {any} */ event) => event.message);
  const role = /** @type {any} */ (service.get(SHEET, GROWTH));
  assert.ok(role.packet, `a packet was produced. Log:\n${log.join("\n")}\nRole jobs: ${JSON.stringify(role.jobs, null, 1)}`);
  assert.equal(role.packet.files.length, 6);
  assert.deepEqual(role.packet.files.map((/** @type {any} */ file) => file.format).sort(), ["docx", "docx", "html", "html", "pdf", "pdf"]);
  assert.equal(await service.verifyPacket(SHEET, GROWTH), true, "all six files match their recorded hashes");
  assert.equal(role.packet.dossierVersion, role.dossier.version);
  assert.match(role.jobs.draft.actionId, /^ap\.night-2026-12-11\.[0-9a-f]{16}\.draft$/);
  assert.equal(role.jobs.draft.status, "complete");
  assert.match(role.applying.attemptId, /^ap\.night-2026-12-11\.[0-9a-f]{16}\.check$/);
  assert.ok(role.applying.form, "the real form check ran");
  assert.ok(role.applying.audit?.status, "the real fact check ran");
  assert.ok(["ready", "documents_ready", "needs_you"].includes(detail.roles[0].outcome), detail.roles[0].outcome);
  t.diagnostic(`outcome ${detail.roles[0].outcome}: ${detail.roles[0].detail || "(no detail)"}; audit ${role.applying.audit.status}; form ${role.applying.form.status}`);
  assert.equal(role.stage, "New", "the run moved nothing");
  assert.ok(log.some((line) => /^Will write documents for up to 5 roles \(PDF files with .+\)\.$/.test(line)), log.join("\n"));
  const health = (await call("/autopilot/health")).body;
  assert.equal(health.pdfEngine, "ok");
  assert.ok(health.pdfBrowser?.name, "health says which browser was found");

  /* Egress: only the sample employer, only reads; nothing to Google, a model, SerpApi or a logo service. */
  assert.deepEqual(net.foreign, [], "no request left for any host but the sample employer");
  assert.ok(net.employer.length >= 2, "the run really read the posting and the form");
  assert.ok(net.employer.every((line) => line.startsWith("GET ")), `it only read: ${net.employer.join(", ")}`);
  /* Logos: only the one already saved on this Mac; the resolver was never started. */
  const resumeHtml = role.packet.files.find((/** @type {any} */ file) => file.kind === "resume" && file.format === "html");
  const printed = String((await service.file(SHEET, GROWTH, role.packet.version, resumeHtml.id)).bytes);
  assert.ok(printed.includes(resolver.savedLogo), "the logo saved on this Mac was printed");
  assert.equal(existsSync(resolver.launches), false, `no logo resolver was launched: ${existsSync(resolver.launches) ? (await import("node:fs")).readFileSync(resolver.launches, "utf8") : ""}`);
  /* Actions: prepare, draft and check only; nothing that approves, records or sends. */
  const db = new DatabaseSync(join(env.JOBBORED_WORKFLOW_DIR, "workflow.sqlite"), { readOnly: true });
  const actions = db.prepare("SELECT action_id FROM workflow_actions").all().map((entry) => String(entry.action_id));
  db.close();
  assert.deepEqual(actions.map((id) => id.split(".").pop()).sort(), ["check", "draft", "prepare"]);
  for (const id of actions) assert.match(id, /^ap\.night-2026-12-11\.[0-9a-f]{16}\.(prepare|draft|check)$/);
  assert.equal(role.applying.approval, null, "nothing approved");
  assert.equal(role.receipt, null, "nothing recorded as submitted");

  /* The fences work. Egress to the Sheets API is refused and recorded. */
  await assert.rejects(fetch("https://sheets.googleapis.com/v4/spreadsheets/sample/values/Pipeline"), /Blocked by the test fence/);
  assert.deepEqual(net.foreign, ["https://sheets.googleapis.com/v4/spreadsheets/sample/values/Pipeline"]);
  /* An owner's own draft of the same role does reach the logo resolver, so its absence above means something. */
  if (logoResolverGate().enabled) {
    const owner = await call("/actions", "POST", {
      sheetId: SHEET, roleId: GROWTH, actionId: "owner-draft-control-1", type: "draft",
      input: { audience: "job", style: "office-v3", dossierVersion: role.dossier.version },
    });
    assert.equal(owner.status, 200, JSON.stringify(owner.body));
    for (let index = 0; index < 2000 && ["queued", "running"].includes(/** @type {any} */ (service.get(SHEET, GROWTH)).jobs.draft.status); index += 1) await sleep(50);
    assert.equal(existsSync(resolver.launches), true, "the owner's draft launched the stand-in resolver");
  } else {
    t.diagnostic("the logo resolver is gated off on this host (no developer tools), so the owner control was skipped");
  }
});
