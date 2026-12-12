// Nightly search, worker side: POST /runs from the Mac app's timer and the
// contract fields on GET /runs/:id
// (docs/programs/autopilot-20261211/NIGHTLY-SEARCH-CONTRACT.md).
//
// The router, the nightly handler, the real /webhook handler and the real
// on-disk run-status store run together on node:http port 0; only the search
// itself (runDiscovery) and the Sheet writer are fakes.
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { createServer, request as httpRequest, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import type {
  DiscoveryWebhookRequestV1,
  NormalizedLead,
  PipelineWriteResult,
  StoredWorkerConfig,
} from "../../src/contracts.ts";
import { DISCOVERY_RUNS_HEADER_ROW } from "../../src/contracts.ts";
import { appendDiscoveryRunRow, createDiscoveryRunsLogger } from "../../src/sheets/discovery-runs-writer.ts";
import { createPipelineWriter } from "../../src/sheets/pipeline-writer.ts";
import { redactCredentials } from "../../src/sheets/redact-credentials.ts";
import { PIPELINE_COL } from "../../src/sheets/sheets-client.ts";
import { HEADER, createFakeSheets, lead as fakeLead, pipelineRow } from "../sheets/fake-sheets.ts";
import { runDiscovery } from "../../src/run/run-discovery.ts";
import { buildCompletedRunStatus, createDiscoveryRunStatusStore } from "../../src/state/run-status-store.ts";
import {
  createDiscoveryRunAdmission,
  deriveIdempotentRunId,
  handleDiscoveryWebhook,
  type TrustedRunIdentity,
  type WebhookRequestLike,
} from "../../src/webhook/handle-discovery-webhook.ts";
import {
  createNightlyRunHandler,
  GOOGLE_SHEET_FORBIDDEN_MESSAGE,
  GOOGLE_SIGN_IN_EXPIRED_MESSAGE,
  isGoogleAccessRejected,
  nightlyRunId,
  runStatusContractFields,
} from "../../src/webhook/handle-nightly-run.ts";
import { createRunCancelRegistry } from "../../src/webhook/run-async-lifecycle.ts";
import { createWorkerRequestListener } from "../../src/webhook/worker-router.ts";

const SECRET = "nightly-webhook-secret";
const APP_TOKEN = "app-token-0123456789abcdef";
const GOOGLE_TOKEN = "ya29.nightly-google-access-token-SECRET";
const SHEET = "sheet_nightly_1";
const NIGHT = "2026-12-14";

type RunScript = (ctx: {
  request: DiscoveryWebhookRequestV1;
  trigger: "manual" | "scheduled";
  deps: Record<string, unknown>;
  runId: string;
}) => Promise<Record<string, unknown>>;

function lead(n: number): NormalizedLead {
  return { title: `Role ${n}`, company: "Acme", url: `https://example.com/jobs/${n}` } as unknown as NormalizedLead;
}

function successResult(
  ctx: { request: DiscoveryWebhookRequestV1; trigger: string; runId: string },
  writeResult: Partial<PipelineWriteResult> & { appended: number },
  candidates = 3,
): Record<string, unknown> {
  const at = new Date().toISOString();
  const writeError = (writeResult as PipelineWriteResult).writeError;
  return {
    run: {
      runId: ctx.runId,
      trigger: ctx.trigger,
      request: ctx.request,
      config: { sheetId: ctx.request.sheetId },
    },
    lifecycle: {
      runId: ctx.runId, trigger: ctx.trigger, startedAt: at, completedAt: at,
      state: writeError ? "partial" : "completed",
      companyCount: 1, detectionCount: 1, listingCount: candidates, normalizedLeadCount: candidates,
    },
    runStats: { schemaVersion: 1, funnel: { candidates, written: writeResult.appended } },
    extractionResults: [],
    sourceSummary: [],
    writeResult: {
      sheetId: ctx.request.sheetId, updated: 0, skippedDuplicates: 0, skippedBlacklist: 0, warnings: [],
      ...writeResult,
    },
    warnings: [],
  };
}

interface Rig {
  port: number;
  send(path: string, init?: { method?: string; headers?: Record<string, string>; body?: unknown }): Promise<{ status: number; body: Record<string, unknown> }>;
  post(body: unknown, headers?: Record<string, string>): Promise<{ status: number; body: Record<string, unknown> }>;
  /** GET as the Mac app's timer: direct loopback with the app token. */
  appGet(path: string, headers?: Record<string, string>): Promise<{ status: number; body: Record<string, unknown> }>;
  nightlyRuns: ReturnType<typeof createNightlyRunHandler>;
  calls: Array<{ request: DiscoveryWebhookRequestV1; trigger: string; runtimeGoogleToken: string; runId: string }>;
  logs: string[];
  stateDir: string;
  writerConfigs: Array<Record<string, unknown>>;
  waitForTerminal(runId: string): Promise<Record<string, unknown>>;
  close(): Promise<void>;
}

async function boot(options: {
  stateDir?: string;
  script?: RunScript;
  runMode?: "local" | "hosted";
  allowedOrigins?: string[];
  allowedHosts?: string[];
  appToken?: () => string;
  stored?: Partial<StoredWorkerConfig>;
  asyncAckByDefault?: boolean;
  /** Builds the per-request Sheets writer (default: a stub that writes nothing). */
  writerFor?: (config: Record<string, unknown>) => { write(sheetId: string, leads: NormalizedLead[]): Promise<PipelineWriteResult> };
} = {}): Promise<Rig> {
  const stateDir = options.stateDir || mkdtempSync(join(tmpdir(), "nightly-runs-"));
  const logs: string[] = [];
  const record = (event: string, details: Record<string, unknown> = {}) => {
    logs.push(JSON.stringify({ event, ...details }));
  };
  const runStatusStore = createDiscoveryRunStatusStore(stateDir, { log: record });
  const cancelRegistry = createRunCancelRegistry();
  const activeRunId = () =>
    runStatusStore.list({ limit: 25 })?.runs.find((run) => run.status === "accepted" || run.status === "running")?.runId ?? null;
  const admission = createDiscoveryRunAdmission(() => cancelRegistry.size() > 0 || !!activeRunId());
  const isRunActive = () => admission.isPending() || cancelRegistry.size() > 0 || !!activeRunId();
  const calls: Rig["calls"] = [];
  const writerConfigs: Array<Record<string, unknown>> = [];
  const stored: StoredWorkerConfig = {
    sheetId: SHEET,
    mode: "local",
    companies: [],
    atsCompanies: [],
    includeKeywords: ["typescript"],
    excludeKeywords: [],
    targetRoles: ["Staff Engineer"],
    locations: ["Remote"],
    remotePolicy: "",
    seniority: "",
    maxLeadsPerRun: 50,
    enabledSources: ["greenhouse"],
    ...(options.stored || {}),
  } as unknown as StoredWorkerConfig;
  const script: RunScript = options.script || (async (ctx) => successResult(ctx, { appended: 2 }));
  const runtimeConfig = {
    runMode: options.runMode || ("local" as const),
    webhookSecret: SECRET,
    googleAccessToken: "",
    googleServiceAccountJson: "",
    googleServiceAccountFile: "",
    googleOAuthTokenJson: "",
    googleOAuthTokenFile: "",
    allowedOrigins: options.allowedOrigins || [],
    allowedHosts: options.allowedHosts || [],
  };
  const runDependencies = {
    runtimeConfig,
    loadStoredWorkerConfig: async () => stored,
    mergeDiscoveryConfig: (s: Record<string, unknown>, request: Record<string, unknown>) => ({
      ...s, companies: [], atsCompanies: [],
      variationKey: request.variationKey, requestedAt: request.requestedAt,
      allowlistResolution: { mode: "unrestricted", unknown: [] },
    }),
    now: () => new Date(),
    pipelineWriter: { write: async () => { throw new Error("global writer must not be used"); } },
    log: record,
  };
  // As server.ts wires it: the nightly handler's trusted identity goes to
  // the webhook handler's `trustedRun` dependency, never into a body.
  const handleDiscovery = (request: WebhookRequestLike, forceAsync: boolean, trustedRun?: TrustedRunIdentity) =>
    handleDiscoveryWebhook(request, {
      ...(trustedRun ? { trustedRun } : {}),
      runSynchronously: forceAsync ? false : options.asyncAckByDefault === false,
      runStatusStore,
      cancelRegistry,
      admission,
      log: record,
      runDependencies: runDependencies as never,
      createPipelineWriterForRequest: (config) => {
        writerConfigs.push(config as unknown as Record<string, unknown>);
        if (options.writerFor) return options.writerFor(config as unknown as Record<string, unknown>);
        return { write: async () => ({ sheetId: SHEET, appended: 0, updated: 0, skippedDuplicates: 0, skippedBlacklist: 0, warnings: [] }) };
      },
      async runDiscovery(request, trigger, deps) {
        const runId = String((deps as { runId?: string }).runId || "");
        calls.push({
          request, trigger, runId,
          runtimeGoogleToken: String((deps.runtimeConfig as { googleAccessToken?: string }).googleAccessToken || ""),
        });
        return (await script({ request, trigger, deps: deps as unknown as Record<string, unknown>, runId })) as never;
      },
    });
  const nightlyRuns = createNightlyRunHandler({
    runMode: runtimeConfig.runMode,
    webhookSecret: SECRET,
    readAutopilotToken: options.appToken || (() => APP_TOKEN),
    runStatusStore,
    handleDiscovery: (request, trusted) => handleDiscovery(request, true, trusted),
    loadStoredWorkerConfig: async () => stored,
    isRunActive,
    activeRunId,
    now: () => new Date(),
    log: record,
  });
  const server: Server = createServer(
    createWorkerRequestListener({
      runtimeConfig,
      runStatusStore,
      cancelRegistry,
      buildHealthPayload: async () => ({ status: "ok" }),
      nightlyRuns,
      handlers: {
        discovery: (request) => handleDiscovery(request, false),
        discoveryProfile: async () => ({ status: 200, headers: {}, body: "{}" }),
        pipelineUpdate: async () => ({ status: 200, headers: {}, body: "{}" }),
        ingestUrl: async () => ({ status: 200, headers: {}, body: "{}" }),
        cleanupExpired: async () => ({ status: 200, headers: {}, body: "{}" }),
      },
      logEvent: record,
    }),
  );
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  const send: Rig["send"] = (path, init = {}) =>
    new Promise((resolve, reject) => {
      const text = init.body === undefined ? "" : typeof init.body === "string" ? init.body : JSON.stringify(init.body);
      const req = httpRequest(
        {
          host: "127.0.0.1", port, path, method: init.method || "GET",
          headers: { host: `127.0.0.1:${port}`, "content-type": "application/json", ...(init.headers || {}) },
        },
        (res) => {
          let data = "";
          res.setEncoding("utf8");
          res.on("data", (chunk) => { data += chunk; });
          res.on("end", () => {
            try {
              resolve({ status: res.statusCode || 0, body: data ? JSON.parse(data) : {} });
            } catch (error) {
              reject(error);
            }
          });
        },
      );
      req.on("error", reject);
      req.end(text);
    });
  const post: Rig["post"] = (body, headers = {}) =>
    send("/runs", { method: "POST", body, headers: { "x-jobbored-autopilot-token": APP_TOKEN, ...headers } });
  const appGet: Rig["appGet"] = (path, headers = {}) =>
    send(path, { headers: { "x-jobbored-autopilot-token": APP_TOKEN, ...headers } });
  return {
    port, send, post, appGet, nightlyRuns, calls, logs, stateDir, writerConfigs,
    async waitForTerminal(runId) {
      for (let i = 0; i < 200; i += 1) {
        const current = runStatusStore.get(runId);
        if (current?.terminal) return current as unknown as Record<string, unknown>;
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      throw new Error(`run ${runId} did not finish`);
    },
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

function nightlyBody(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return { trigger: "nightly", night: NIGHT, sheetId: SHEET, maxLeads: 30, googleAccessToken: GOOGLE_TOKEN, ...overrides };
}

function deferred<T = void>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => { resolve = r; });
  return { promise, resolve };
}

test("nightly: a POST starts one background run as scheduled-local with the saved settings and a capped maxLeads", async () => {
  const rig = await boot({ asyncAckByDefault: false });
  try {
    const response = await rig.post(nightlyBody());
    assert.equal(response.status, 200);
    const runId = nightlyRunId(SHEET, NIGHT);
    // Sol nightly-worker-B1: a server-only id, never a webhook idempotency id.
    assert.match(runId, /^nightly_[0-9a-f]{32}$/);
    assert.notEqual(runId, deriveIdempotentRunId({ sheetId: SHEET, idempotencyKey: `nightly:${NIGHT}` }));
    assert.equal(response.body.runId, runId);
    assert.equal(response.body.reused, false);
    assert.ok(["queued", "running"].includes(String(response.body.state)), `state ${response.body.state}`);
    await rig.waitForTerminal(runId);
    assert.equal(rig.calls.length, 1);
    const call = rig.calls[0];
    assert.equal(call.trigger, "scheduled");
    assert.equal(call.request.trigger, "scheduled-local", "dispatched as the existing scheduled-local trigger");
    assert.equal(call.request.idempotencyKey, undefined, "the nightly identity never travels in a body");
    assert.equal(call.runId, runId);
    assert.equal(call.request.discoveryProfile?.maxLeadsPerRun, "30");
    assert.equal(call.request.discoveryProfile?.targetRoles, "Staff Engineer", "search settings come from worker-config.json");
    assert.equal(call.request.discoveryProfile?.keywordsInclude, "typescript");
    assert.equal(call.request.googleAccessToken, undefined, "the token is stripped before the run sees the request");
    assert.equal(call.runtimeGoogleToken, GOOGLE_TOKEN, "the per-request Sheets path gets the token");
    assert.equal(rig.writerConfigs.length, 1, "a per-request Sheets writer was built");
    assert.equal(rig.writerConfigs[0].googleAccessToken, GOOGLE_TOKEN);
  } finally {
    await rig.close();
  }
});

test("nightly: the smaller of maxLeads and the saved per-run cap wins through the settings merge", async () => {
  const { mergeDiscoveryConfig } = await import("../../src/config.ts") as unknown as {
    mergeDiscoveryConfig: (stored: unknown, request: unknown) => { maxLeadsPerRun: number };
  };
  const base = { event: "command-center.discovery", schemaVersion: 1, sheetId: SHEET, variationKey: "v", requestedAt: new Date().toISOString() };
  const stored = { sheetId: SHEET, mode: "local", companies: [{ name: "Acme" }], maxLeadsPerRun: 20, targetRoles: ["X"] };
  assert.equal(mergeDiscoveryConfig(stored, { ...base, discoveryProfile: { targetRoles: "X", maxLeadsPerRun: "30" } }).maxLeadsPerRun, 20);
  assert.equal(mergeDiscoveryConfig(stored, { ...base, discoveryProfile: { targetRoles: "X", maxLeadsPerRun: "5" } }).maxLeadsPerRun, 5);
});

test("nightly: the same sheetId + night returns the same run (reused) during its own run, after it, and not busy", async () => {
  const gate = deferred();
  const rig = await boot({
    script: async (ctx) => {
      await gate.promise;
      return successResult(ctx, { appended: 1 });
    },
  });
  try {
    const first = await rig.post(nightlyBody());
    assert.equal(first.status, 200);
    assert.equal(first.body.state, "running");
    assert.equal(first.body.reused, false);
    const during = await rig.post(nightlyBody());
    assert.equal(during.status, 200, "a re-POST during its own run is not busy");
    assert.equal(during.body.runId, first.body.runId);
    assert.equal(during.body.reused, true);
    assert.equal(during.body.state, "running");
    const noToken = await rig.post(nightlyBody({ googleAccessToken: undefined }));
    assert.equal(noToken.body.reused, true, "the earlier run answers before the Google check");
    gate.resolve();
    await rig.waitForTerminal(String(first.body.runId));
    const after = await rig.post(nightlyBody());
    assert.equal(after.body.runId, first.body.runId);
    assert.equal(after.body.reused, true);
    assert.equal(after.body.state, "done");
    assert.equal(rig.calls.length, 1, "one search only");
  } finally {
    gate.resolve();
    await rig.close();
  }
});

test("nightly: the same night after a worker restart returns the persisted run", async () => {
  const stateDir = mkdtempSync(join(tmpdir(), "nightly-restart-"));
  try {
    const before = await boot({ stateDir });
    const first = await before.post(nightlyBody());
    await before.waitForTerminal(String(first.body.runId));
    await before.close();

    const after = await boot({ stateDir });
    try {
      const again = await after.post(nightlyBody());
      assert.equal(again.status, 200);
      assert.equal(again.body.runId, first.body.runId);
      assert.equal(again.body.reused, true);
      assert.equal(again.body.state, "done");
      assert.equal(after.calls.length, 0, "no second search after the restart");
    } finally {
      await after.close();
    }
  } finally {
    rmSync(stateDir, { recursive: true, force: true });
  }
});

test("nightly: two concurrent POSTs for the same night start one run", async () => {
  const gate = deferred();
  const rig = await boot({
    script: async (ctx) => {
      await gate.promise;
      return successResult(ctx, { appended: 1 });
    },
  });
  try {
    const [a, b, c] = await Promise.all([rig.post(nightlyBody()), rig.post(nightlyBody()), rig.post(nightlyBody())]);
    for (const answer of [a, b, c]) {
      assert.equal(answer.status, 200);
      assert.equal(answer.body.runId, a.body.runId);
    }
    assert.equal([a, b, c].filter((answer) => answer.body.reused === false).length, 1);
    gate.resolve();
    await rig.waitForTerminal(String(a.body.runId));
    assert.equal(rig.calls.length, 1);
  } finally {
    gate.resolve();
    await rig.close();
  }
});

test("nightly: a different night is a new run; a run in progress makes it busy with that runId", async () => {
  const gate = deferred();
  const rig = await boot({
    script: async (ctx) => {
      if (ctx.runId === nightlyRunId(SHEET, NIGHT)) await gate.promise;
      return successResult(ctx, { appended: 1 });
    },
  });
  try {
    const first = await rig.post(nightlyBody());
    const busy = await rig.post(nightlyBody({ night: "2026-12-15" }));
    assert.equal(busy.status, 409);
    assert.equal(busy.body.code, "busy");
    assert.equal(busy.body.runId, first.body.runId, "busy names the active run");
    assert.equal(typeof busy.body.error, "string");
    gate.resolve();
    await rig.waitForTerminal(String(first.body.runId));
    const next = await rig.post(nightlyBody({ night: "2026-12-15" }));
    assert.equal(next.status, 200);
    assert.notEqual(next.body.runId, first.body.runId);
    assert.equal(next.body.reused, false);
    assert.equal(next.body.runId, nightlyRunId(SHEET, "2026-12-15"));
    await rig.waitForTerminal(String(next.body.runId));
    assert.equal(rig.calls.length, 2);
  } finally {
    gate.resolve();
    await rig.close();
  }
});

test("nightly: a manual run in progress makes a nightly POST busy", async () => {
  const gate = deferred();
  const rig = await boot({
    script: async (ctx) => {
      await gate.promise;
      return successResult(ctx, { appended: 0 });
    },
  });
  try {
    const manual = await rig.send("/webhook", {
      method: "POST",
      headers: { "x-discovery-secret": SECRET },
      body: {
        event: "command-center.discovery", schemaVersion: 1, sheetId: SHEET, variationKey: "manual-1",
        requestedAt: new Date().toISOString(), discoveryProfile: { targetRoles: "Engineer" },
        googleAccessToken: "manual-token",
      },
    });
    assert.equal(manual.status, 202);
    const busy = await rig.post(nightlyBody());
    assert.equal(busy.status, 409);
    assert.equal(busy.body.code, "busy");
    assert.equal(busy.body.runId, manual.body.runId);
    gate.resolve();
    await rig.waitForTerminal(String(manual.body.runId));
  } finally {
    gate.resolve();
    await rig.close();
  }
});

test("nightly: the app token is required (missing, wrong, or unset in the worker) -> 401 token_required", async () => {
  let envToken = "";
  const rig = await boot({ appToken: () => envToken });
  try {
    const unset = await rig.post(nightlyBody());
    assert.equal(unset.status, 401);
    assert.equal(unset.body.code, "token_required");
    envToken = APP_TOKEN;
    const missing = await rig.send("/runs", { method: "POST", body: nightlyBody() });
    assert.equal(missing.status, 401);
    assert.equal(missing.body.code, "token_required");
    const wrong = await rig.post(nightlyBody(), { "x-jobbored-autopilot-token": `${APP_TOKEN}x` });
    assert.equal(wrong.status, 401);
    assert.equal(wrong.body.code, "token_required");
    const webhookSecretIsNotTheAppToken = await rig.send("/runs", {
      method: "POST", body: nightlyBody(), headers: { "x-discovery-secret": SECRET },
    });
    assert.equal(webhookSecretIsNotTheAppToken.status, 401);
    assert.equal(rig.calls.length, 0);
    const ok = await rig.post(nightlyBody());
    assert.equal(ok.status, 200, "read at request time: setting the variable takes effect at once");
  } finally {
    await rig.close();
  }
});

test("nightly: a POST carrying an Origin is refused, allowed origin or not", async () => {
  const rig = await boot({ allowedOrigins: ["http://localhost:8080"] });
  try {
    for (const origin of ["http://localhost:8080", "https://evil.example"]) {
      const answer = await rig.post(nightlyBody(), { origin });
      assert.equal(answer.status, 403, origin);
      assert.equal(answer.body.code, "origin_not_allowed", origin);
      assert.equal(typeof answer.body.error, "string");
    }
    assert.equal(rig.calls.length, 0);
  } finally {
    await rig.close();
  }
});

test("nightly: a tunnel Host, forwarding headers, or a hosted worker -> 403 loopback_only", async () => {
  const rig = await boot({ allowedHosts: ["*.ts.net"] });
  try {
    const tunnel = await rig.post(nightlyBody(), { host: "mac.tail1234.ts.net" });
    assert.equal(tunnel.status, 403);
    assert.equal(tunnel.body.code, "loopback_only");
    for (const header of ["x-forwarded-for", "forwarded", "x-forwarded-host", "x-real-ip"]) {
      const answer = await rig.post(nightlyBody(), { [header]: "203.0.113.9" });
      assert.equal(answer.status, 403, header);
      assert.equal(answer.body.code, "loopback_only", header);
    }
    assert.equal(rig.calls.length, 0);
  } finally {
    await rig.close();
  }
  const hosted = await boot({ runMode: "hosted" });
  try {
    const answer = await hosted.post(nightlyBody());
    assert.equal(answer.status, 403);
    assert.equal(answer.body.code, "loopback_only");
  } finally {
    await hosted.close();
  }
});

test("nightly: a malformed body -> 422 invalid_request, after the token check", async () => {
  const rig = await boot();
  try {
    for (const body of [
      "not json",
      [],
      nightlyBody({ trigger: "manual" }),
      nightlyBody({ night: "2026-13-01" }),
      nightlyBody({ night: "2026-02-30" }),
      nightlyBody({ night: "tonight" }),
      nightlyBody({ sheetId: "" }),
      nightlyBody({ sheetId: "YOUR_SHEET_ID_HERE" }),
      nightlyBody({ maxLeads: 0 }),
      nightlyBody({ maxLeads: 2.5 }),
      nightlyBody({ maxLeads: "30" }),
      nightlyBody({ googleAccessToken: 42 }),
      nightlyBody({ googleAccessToken: "x".repeat(4097) }),
    ]) {
      const answer = await rig.post(body);
      assert.equal(answer.status, 422, JSON.stringify(body).slice(0, 80));
      assert.equal(answer.body.code, "invalid_request");
    }
    const unauthenticated = await rig.send("/runs", { method: "POST", body: "not json" });
    assert.equal(unauthenticated.status, 401, "the token gate comes before body validation");
    assert.equal(rig.calls.length, 0);
  } finally {
    await rig.close();
  }
});

test("nightly: no Google access token -> 409 google_access_missing and no run", async () => {
  const rig = await boot();
  try {
    for (const body of [nightlyBody({ googleAccessToken: undefined }), nightlyBody({ googleAccessToken: "   " })]) {
      const answer = await rig.post(body);
      assert.equal(answer.status, 409);
      assert.equal(answer.body.code, "google_access_missing");
    }
    assert.equal(rig.calls.length, 0);
    const got = await rig.appGet(`/runs/${nightlyRunId(SHEET, NIGHT)}`);
    assert.equal(got.status, 404, "no run record was created");
    assert.deepEqual(readdirSync(rig.stateDir).filter((name) => name.endsWith(".json")), []);
  } finally {
    await rig.close();
  }
});

test("nightly: Google rejects the token mid-run -> failed with the sign-in message, rows already written kept", async () => {
  const sheetRows: NormalizedLead[] = [];
  const rig = await boot({
    script: async (ctx) => {
      // Two rows land, then Google answers 401 for the rest.
      sheetRows.push(lead(1), lead(2));
      return successResult(ctx, {
        appended: 2,
        warnings: ["Sheet write failed during append phase: HTTP 401"],
        writeError: { phase: "append", message: "Sheet write failed during append phase: HTTP 401", httpStatus: 401 },
      });
    },
  });
  try {
    const started = await rig.post(nightlyBody());
    const runId = String(started.body.runId);
    await rig.waitForTerminal(runId);
    const got = await rig.appGet(`/runs/${runId}`);
    assert.equal(got.status, 200);
    assert.equal(got.body.state, "failed");
    assert.equal(got.body.message, GOOGLE_SIGN_IN_EXPIRED_MESSAGE);
    assert.equal(got.body.written, 2);
    assert.equal(got.body.status, "write_failed", "the worker status is unchanged");
    assert.equal(sheetRows.length, 2, "rows already written stay");
    assert.equal(typeof got.body.finishedAt, "string");
    const again = await rig.post(nightlyBody({ googleAccessToken: "fresh-token" }));
    assert.equal(again.body.reused, true, "no refresh, no second search the same night");
    assert.equal(again.body.state, "failed");
  } finally {
    await rig.close();
  }
});

test("nightly: the request-scoped Sheets writer's 401 text is recognized as a Google rejection", async () => {
  const writer = createPipelineWriter(
    { googleAccessToken: GOOGLE_TOKEN, sheetName: "Pipeline" } as never,
    { requestScopedGoogleAccessToken: true, retries: 0, fetchImpl: (async () => new Response("{}", { status: 401 })) as never },
  );
  let message = "";
  await writer.write(SHEET, [lead(1)]).catch((error: Error) => { message = error.message; });
  assert.match(message, /sign-in/i);
  assert.equal(message.includes(GOOGLE_TOKEN), false);
  const status = {
    runId: nightlyRunId(SHEET, NIGHT), status: "write_failed", terminal: true, message: "x", trigger: "scheduled",
    request: { sheetId: SHEET, variationKey: `autopilot-nightly-${NIGHT}`, requestedAt: "t" },
    acceptedAt: "t", updatedAt: "t", warnings: [], sources: [], nightly: { night: NIGHT },
    writeResult: { sheetId: SHEET, appended: 0, updated: 0, skippedDuplicates: 0, skippedBlacklist: 0, warnings: [], writeError: { phase: "read", message } },
  } as never;
  assert.equal(isGoogleAccessRejected(status), true);
  assert.equal(runStatusContractFields(status).message, GOOGLE_SIGN_IN_EXPIRED_MESSAGE);
  assert.equal(runStatusContractFields(status).state, "failed");
});

test("nightly: the Google token appears in no run record and no log line", async () => {
  const captured: string[] = [];
  const originals = { log: console.log, error: console.error, warn: console.warn };
  const capture = (...args: unknown[]) => { captured.push(args.map(String).join(" ")); };
  console.log = capture;
  console.error = capture;
  console.warn = capture;
  const rig = await boot({
    script: async (ctx) => {
      (ctx.deps.log as ((e: string, d: Record<string, unknown>) => void) | undefined)?.("discovery.test.step", { runId: ctx.runId });
      throw new Error("search blew up");
    },
  });
  try {
    const started = await rig.post(nightlyBody(), { "x-jobbored-autopilot-token": APP_TOKEN });
    const runId = String(started.body.runId);
    await rig.waitForTerminal(runId);
    const got = await rig.appGet(`/runs/${runId}`);
    assert.equal(got.body.state, "failed");
    assert.equal(typeof got.body.message, "string");
    const files = readdirSync(rig.stateDir).filter((name) => name.endsWith(".json"));
    assert.ok(files.length >= 1, "the run record is on disk");
    for (const name of files) {
      const text = readFileSync(join(rig.stateDir, name), "utf8");
      assert.equal(text.includes(GOOGLE_TOKEN), false, `run record ${name}`);
      assert.equal(text.includes(APP_TOKEN), false, `run record ${name}`);
    }
    assert.ok(rig.logs.length > 0);
    for (const line of [...rig.logs, ...captured]) {
      assert.equal(line.includes(GOOGLE_TOKEN), false, line);
      assert.equal(line.includes(APP_TOKEN), false, line);
    }
    assert.equal(JSON.stringify(got.body).includes(GOOGLE_TOKEN), false);
  } finally {
    console.log = originals.log;
    console.error = originals.error;
    console.warn = originals.warn;
    await rig.close();
  }
});

test("nightly: GET /runs/:id adds kind, night and the contract fields; existing fields are unchanged", async () => {
  const rig = await boot({ script: async (ctx) => successResult(ctx, { appended: 2 }, 4) });
  try {
    const started = await rig.post(nightlyBody());
    const runId = String(started.body.runId);
    await rig.waitForTerminal(runId);
    const got = await rig.appGet(`/runs/${runId}`);
    assert.equal(got.status, 200);
    assert.equal(got.body.ok, true);
    assert.equal(got.body.runId, runId);
    assert.equal(got.body.trigger, "scheduled", "run-status.v1 trigger stays manual|scheduled");
    assert.equal(got.body.kind, "nightly");
    assert.equal(got.body.night, NIGHT);
    assert.equal(got.body.state, "done");
    assert.equal(got.body.found, 4);
    assert.equal(got.body.written, 2);
    assert.equal(got.body.status, "completed");
    assert.equal(got.body.finishedAt, got.body.completedAt);
    assert.equal(typeof got.body.startedAt, "string");
    assert.equal(typeof got.body.message, "string");

    const manual = await rig.send("/webhook", {
      method: "POST",
      headers: { "x-discovery-secret": SECRET },
      body: {
        event: "command-center.discovery", schemaVersion: 1, sheetId: SHEET, variationKey: "manual-2",
        requestedAt: new Date().toISOString(), discoveryProfile: { targetRoles: "Engineer" },
        googleAccessToken: "manual-token",
      },
    });
    const manualId = String(manual.body.runId);
    await rig.waitForTerminal(manualId);
    const manualGot = await rig.appGet(`/runs/${manualId}`);
    assert.equal(manualGot.body.trigger, "manual");
    assert.equal(manualGot.body.kind, undefined);
    assert.equal(manualGot.body.night, undefined);
    assert.equal(manualGot.body.state, "done");
    assert.equal(manualGot.body.written, 2);
    assert.equal(manualGot.body.message, "Discovery completed — worker processed the run.");
    for (const key of ["runId", "status", "terminal", "message", "trigger", "request", "acceptedAt", "updatedAt", "warnings", "sources"]) {
      assert.ok(key in manualGot.body, key);
    }
  } finally {
    await rig.close();
  }
});

test("nightly: contract state mapping and found fallback", () => {
  const base = {
    runId: "r", terminal: false, message: "m", trigger: "manual",
    request: { sheetId: SHEET, variationKey: "v", requestedAt: "t" },
    acceptedAt: "t", updatedAt: "t", warnings: [], sources: [],
  };
  const expected: Record<string, string> = {
    accepted: "queued", running: "running", completed: "done", partial: "done", empty: "done",
    failed: "failed", write_failed: "failed",
  };
  for (const [status, state] of Object.entries(expected)) {
    assert.equal(runStatusContractFields({ ...base, status } as never).state, state, status);
  }
  const queued = runStatusContractFields({ ...base, status: "accepted" } as never);
  assert.deepEqual(queued, { state: "queued", found: 0, written: 0, finishedAt: null });
  const fallback = runStatusContractFields({
    ...base, status: "completed", completedAt: "c",
    lifecycle: { normalizedLeadCount: 7 },
  } as never);
  assert.equal(fallback.found, 7);
  assert.equal(fallback.finishedAt, "c");
  // A manual run never takes the nightly sentence.
  const manualRejected = runStatusContractFields({
    ...base, status: "write_failed", writeResult: { appended: 0, writeError: { phase: "append", message: "HTTP 401", httpStatus: 401 } },
  } as never);
  assert.equal(manualRejected.message, undefined);
});

test("nightly: saved settings with no roles or keywords end the night failed with a plain sentence", async () => {
  const rig = await boot({ stored: { targetRoles: [], includeKeywords: [], atsCompanies: [] } });
  try {
    const answer = await rig.post(nightlyBody());
    assert.equal(answer.status, 200);
    assert.equal(answer.body.state, "failed");
    assert.equal(answer.body.reused, false);
    const got = await rig.appGet(`/runs/${answer.body.runId}`);
    assert.equal(got.body.kind, "nightly");
    assert.equal(got.body.state, "failed");
    assert.match(String(got.body.message), /no saved roles or keywords/);
    assert.equal(rig.calls.length, 0);
  } finally {
    await rig.close();
  }
});

test("nightly: without a nightly handler POST /runs keeps its 405", async () => {
  const server = createServer(
    createWorkerRequestListener({
      runtimeConfig: { runMode: "local", allowedOrigins: [], allowedHosts: [], webhookSecret: SECRET },
      runStatusStore: { get: () => null, list: () => ({ runs: [], nextBefore: null }) },
      buildHealthPayload: async () => ({}),
      handlers: {} as never,
      logEvent: () => {},
    }),
  );
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  try {
    const response = await fetch(`http://127.0.0.1:${port}/runs`, { method: "POST", body: "{}" });
    assert.equal(response.status, 405);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

// ---------------------------------------------------------------- r4: writtenRows

/** A run whose search hands `leads` to the real request-scoped Pipeline writer over a fake Sheet. */
async function bootWithRealWriter(leads: NormalizedLead[], existingRows: string[][] = []) {
  const sheet = createFakeSheets({ Pipeline: [HEADER, ...existingRows] });
  const rig = await boot({
    writerFor: (config) =>
      createPipelineWriter(config as never, {
        fetchImpl: sheet.fetchImpl,
        requestScopedGoogleAccessToken: true,
        retries: 0,
        retryBaseMs: 1,
        now: () => new Date("2026-12-14T07:30:00.000Z"),
      }),
    script: async (ctx) => {
      const writer = ctx.deps.pipelineWriter as { write(sheetId: string, leads: NormalizedLead[]): Promise<PipelineWriteResult> };
      const writeResult = await writer.write(ctx.request.sheetId, leads);
      return successResult(ctx, writeResult, leads.length);
    },
  });
  return { rig, sheet };
}

function sheetLead(n: number, extra: Record<string, unknown> = {}): NormalizedLead {
  return fakeLead({
    title: `Engineer ${n}`, company: `Co ${n}`, location: n % 2 ? "Remote" : "Austin, TX",
    url: `https://boards.greenhouse.io/co${n}/jobs/${n}`, compensationText: n === 2 ? "$150,000–$180,000" : "",
    fitScore: n === 3 ? null : 6 + (n % 4), ...extra,
  });
}

function toRow(n: number) {
  return {
    title: `Engineer ${n}`, company: "Acme", link: `https://example.com/jobs/${n}`, location: "Remote",
    source: "Greenhouse", salary: "", fitScore: 7, status: "New", dateFound: "2026-12-14", summary: "",
  };
}

test("r4: a nightly run that appended N rows returns exactly those N rows, in append order, as written", async () => {
  // Lead 2 is already in the Sheet: deduped, so it must not be reported.
  const existing = pipelineRow({ title: "Engineer 2", company: "Co 2", link: "https://boards.greenhouse.io/co2/jobs/2" });
  const leads = [sheetLead(1, { summary: "Own the billing API." }), sheetLead(2), sheetLead(3), sheetLead(4)];
  const { rig, sheet } = await bootWithRealWriter(leads, [existing]);
  try {
    const started = await rig.post(nightlyBody());
    const runId = String(started.body.runId);
    await rig.waitForTerminal(runId);
    const got = await rig.appGet(`/runs/${runId}`);
    assert.equal(got.body.state, "done");
    const writtenRows = got.body.writtenRows as Array<Record<string, unknown>>;
    assert.equal(got.body.written, 3);
    assert.equal(writtenRows.length, 3, "only the rows the writer appended");
    const appendedSheetRows = sheet.tabs.get("Pipeline")!.slice(2);
    assert.equal(appendedSheetRows.length, 3);
    writtenRows.forEach((row, i) => {
      const cells = appendedSheetRows[i];
      assert.deepEqual(Object.keys(row), [
        "title", "company", "link", "location", "source", "salary", "fitScore", "status", "dateFound", "summary",
      ]);
      assert.equal(row.title, cells[PIPELINE_COL.title]);
      assert.equal(row.company, cells[PIPELINE_COL.company]);
      assert.equal(row.link, cells[PIPELINE_COL.link]);
      assert.equal(row.location, cells[PIPELINE_COL.location]);
      assert.equal(row.source, cells[PIPELINE_COL.source]);
      assert.equal(row.salary, cells[PIPELINE_COL.salary]);
      assert.equal(row.status, cells[PIPELINE_COL.status]);
      assert.equal(row.dateFound, cells[PIPELINE_COL.dateFound]);
      assert.equal(row.fitScore, cells[PIPELINE_COL.fitScore] ? Number(cells[PIPELINE_COL.fitScore]) : null);
      for (const key of ["title", "company", "link", "location", "source", "salary", "status", "dateFound", "summary"]) {
        assert.equal(typeof row[key], "string", key);
      }
    });
    assert.deepEqual(writtenRows.map((row) => row.title), ["Engineer 1", "Engineer 3", "Engineer 4"]);
    assert.equal(writtenRows[0].summary, "Own the billing API.", "AD text as stored (no literal-text apostrophe)");
    assert.equal(writtenRows[1].summary, "");
    assert.equal(writtenRows[1].fitScore, null, "no fit score is null");
    assert.equal(writtenRows[0].fitScore, 7);
    assert.equal(writtenRows[0].status, "New");
    assert.equal(writtenRows[0].source, "Greenhouse");
    // The rows are private to the record: no public writeResult copy, and the
    // list payload does not grow.
    assert.equal((got.body.writeResult as Record<string, unknown>).appendedRows, undefined);
    assert.equal(got.body.appendedRows, undefined);
    const list = await rig.send("/runs");
    assert.equal(JSON.stringify(list.body).includes("Own the billing API."), false);
  } finally {
    await rig.close();
  }
});

test("r4.1: a failed nightly run where some rows landed returns exactly those rows", async () => {
  const rig = await boot({
    // Two rows landed, then the write failed: the run is failed and reports them.
    script: async (ctx) => successResult(ctx, {
      appended: 2,
      appendedRows: [toRow(1), toRow(2)],
      writeError: { phase: "update", message: "Sheet write failed during update phase: HTTP 500", httpStatus: 500 },
    } as never),
  });
  try {
    const started = await rig.post(nightlyBody());
    const runId = String(started.body.runId);
    await rig.waitForTerminal(runId);
    const got = await rig.appGet(`/runs/${runId}`);
    assert.equal(got.body.state, "failed");
    assert.deepEqual(got.body.writtenRows, [toRow(1), toRow(2)]);
  } finally {
    await rig.close();
  }
});

test("r4.1: a failed nightly run where no rows landed returns []", async () => {
  const thrown = await boot({ script: async () => { throw new Error("search failed"); } });
  try {
    const started = await thrown.post(nightlyBody());
    await thrown.waitForTerminal(String(started.body.runId));
    const got = await thrown.appGet(`/runs/${started.body.runId}`);
    assert.equal(got.body.state, "failed");
    assert.deepEqual(got.body.writtenRows, []);
  } finally {
    await thrown.close();
  }
  const rejected = await boot({
    script: async (ctx) => successResult(ctx, {
      appended: 0,
      writeError: { phase: "append", message: "Sheet write failed during append phase: HTTP 401", httpStatus: 401 },
    } as never),
  });
  try {
    const started = await rejected.post(nightlyBody());
    await rejected.waitForTerminal(String(started.body.runId));
    const got = await rejected.appGet(`/runs/${started.body.runId}`);
    assert.equal(got.body.state, "failed");
    assert.equal(got.body.message, GOOGLE_SIGN_IN_EXPIRED_MESSAGE);
    assert.deepEqual(got.body.writtenRows, []);
  } finally {
    await rejected.close();
  }
  const refused = await boot({ stored: { targetRoles: [], includeKeywords: [], atsCompanies: [] } });
  try {
    const answer = await refused.post(nightlyBody());
    const got = await refused.appGet(`/runs/${answer.body.runId}`);
    assert.equal(got.body.state, "failed");
    assert.deepEqual(got.body.writtenRows, [], "a night that never started reports an empty list");
  } finally {
    await refused.close();
  }
});

test("r4.1: Google rejects the update after the append landed: the real writer and runDiscovery keep the accepted rows", async () => {
  // Lead 2 is already in the Sheet, so the writer updates it (rejected, 401)
  // and appends leads 1 and 3 (accepted) before it reports the failure.
  const existing = pipelineRow({ title: "Engineer 2", company: "Co 2", link: "https://boards.greenhouse.io/co2/jobs/2" });
  const sheet = createFakeSheets({ Pipeline: [HEADER, existing] });
  sheet.hooks.failNext.push({ kind: "values.batchUpdate", status: 401, body: "UNAUTHENTICATED" });
  const writer = createPipelineWriter({ googleAccessToken: GOOGLE_TOKEN } as never, {
    fetchImpl: sheet.fetchImpl, requestScopedGoogleAccessToken: true, retries: 0, retryBaseMs: 1,
    now: () => new Date("2026-12-14T07:30:00.000Z"),
  });
  const leads = [sheetLead(1), sheetLead(2, { title: "Engineer 2 (renamed)" }), sheetLead(3)];
  const thrown = await writer.write(SHEET, leads).then(() => null, (error: unknown) => error);
  assert.ok(thrown instanceof Error);
  assert.match((thrown as Error).message, /sign-in/);
  const appendedSheetRows = sheet.tabs.get("Pipeline")!.slice(2);
  assert.deepEqual(appendedSheetRows.map((row) => row[PIPELINE_COL.title]), ["Engineer 1", "Engineer 3"]);

  // The same failure through runDiscovery's write-error handling.
  const rerunSheet = createFakeSheets({ Pipeline: [HEADER, existing] });
  rerunSheet.hooks.failNext.push({ kind: "values.batchUpdate", status: 401, body: "UNAUTHENTICATED" });
  const rerunWriter = createPipelineWriter({ googleAccessToken: GOOGLE_TOKEN } as never, {
    fetchImpl: rerunSheet.fetchImpl, requestScopedGoogleAccessToken: true, retries: 0, retryBaseMs: 1,
  });
  const result = await runDiscoveryWithWriter({
    write: (sheetId) => rerunWriter.write(sheetId, leads),
  });
  assert.ok(result.writeResult.writeError, "the write failed");
  assert.equal(result.writeResult.writeError?.httpStatus, 401);
  const status = buildCompletedRunStatus(result, { acceptedAt: "a", startedAt: "s" });
  assert.equal(status.status, "write_failed");
  assert.equal((status.writeResult as Record<string, unknown>).appendedRows, undefined, "kept privately");
  const nightly = {
    ...status,
    runId: nightlyRunId(SHEET, NIGHT),
    trigger: "scheduled" as const,
    request: { ...status.request, variationKey: `autopilot-nightly-${NIGHT}` },
    nightly: { night: NIGHT },
  };
  const fields = runStatusContractFields(nightly, { includeRows: true });
  assert.equal(fields.state, "failed");
  assert.equal(fields.message, GOOGLE_SIGN_IN_EXPIRED_MESSAGE);
  const rerunRows = rerunSheet.tabs.get("Pipeline")!.slice(2);
  assert.deepEqual(
    (fields.writtenRows as Array<Record<string, unknown>>).map((row) => [row.title, row.link]),
    rerunRows.map((row) => [row[PIPELINE_COL.title], row[PIPELINE_COL.link]]),
  );
  assert.equal((fields.writtenRows as unknown[]).length, 2);
  assert.equal(JSON.stringify(fields).includes(GOOGLE_TOKEN), false);
});

test("r4: writtenRows holds at most 200 rows, the first 200 appended", async () => {
  const leads = Array.from({ length: 205 }, (_, i) => sheetLead(i + 1));
  const { rig, sheet } = await bootWithRealWriter(leads);
  try {
    const started = await rig.post(nightlyBody());
    const runId = String(started.body.runId);
    await rig.waitForTerminal(runId);
    const got = await rig.appGet(`/runs/${runId}`);
    assert.equal(got.body.written, 205);
    assert.equal(sheet.tabs.get("Pipeline")!.length, 206);
    const writtenRows = got.body.writtenRows as Array<Record<string, unknown>>;
    assert.equal(writtenRows.length, 200);
    assert.equal(writtenRows[0].title, "Engineer 1");
    assert.equal(writtenRows[199].title, "Engineer 200");
    for (const name of readdirSync(rig.stateDir).filter((file) => file.endsWith(".json"))) {
      const record = JSON.parse(readFileSync(join(rig.stateDir, name), "utf8"));
      assert.ok((record.status.appendedRows || []).length <= 200, "the run record keeps a capped copy");
    }
  } finally {
    await rig.close();
  }
});

test("r4: writtenRows carries no token, contact or other private field; a manual run never gets it", async () => {
  const leads = [sheetLead(1, { contact: "recruiter@example.com", notes: "private note" }), sheetLead(2)];
  const { rig } = await bootWithRealWriter(leads);
  try {
    const started = await rig.post(nightlyBody());
    const runId = String(started.body.runId);
    await rig.waitForTerminal(runId);
    const got = await rig.appGet(`/runs/${runId}`);
    const text = JSON.stringify(got.body);
    for (const secret of [GOOGLE_TOKEN, APP_TOKEN, "recruiter@example.com", "private note", "discovery says fit", "tp from discovery"]) {
      assert.equal(text.includes(secret), false, secret);
    }
    assert.equal((got.body.writtenRows as unknown[]).length, 2);
    for (const name of readdirSync(rig.stateDir).filter((file) => file.endsWith(".json"))) {
      assert.equal(readFileSync(join(rig.stateDir, name), "utf8").includes(GOOGLE_TOKEN), false);
    }

    const manual = await rig.send("/webhook", {
      method: "POST",
      headers: { "x-discovery-secret": SECRET },
      body: {
        event: "command-center.discovery", schemaVersion: 1, sheetId: SHEET, variationKey: "manual-r4",
        requestedAt: new Date().toISOString(), discoveryProfile: { targetRoles: "Engineer" },
        googleAccessToken: "manual-token",
      },
    });
    await rig.waitForTerminal(String(manual.body.runId));
    const manualGot = await rig.appGet(`/runs/${manual.body.runId}`);
    assert.equal(manualGot.body.written, 0, "the fake Sheet already holds these links");
    assert.equal(manualGot.body.writtenRows, undefined, "the dashboard's GET payload does not grow");
    assert.equal(manualGot.body.appendedRows, undefined);
  } finally {
    await rig.close();
  }
});

test("r4: a manual run's completed_sync outcome and its replay omit the private rows", async () => {
  const rig = await boot({
    asyncAckByDefault: false,
    script: async (ctx) => successResult(ctx, { appended: 1, appendedRows: [toRow(1)] } as never),
  });
  const body = {
    event: "command-center.discovery", schemaVersion: 1, sheetId: SHEET, variationKey: "manual-sync",
    requestedAt: "2026-12-14T08:00:00.000Z", idempotencyKey: "sync-1",
    discoveryProfile: { targetRoles: "Engineer" }, googleAccessToken: "manual-token",
  };
  try {
    const manual = await rig.send("/webhook", { method: "POST", headers: { "x-discovery-secret": SECRET }, body });
    assert.equal(manual.status, 200);
    assert.equal(manual.body.kind, "completed_sync");
    const outcome = manual.body.outcome as Record<string, unknown>;
    assert.equal(outcome.appendedRows, undefined);
    assert.equal((outcome.writeResult as Record<string, unknown>).appendedRows, undefined);
    const replay = await rig.send("/webhook", { method: "POST", headers: { "x-discovery-secret": SECRET }, body });
    assert.equal(replay.body.kind, "completed_sync");
    assert.equal((replay.body.outcome as Record<string, unknown>).appendedRows, undefined);
  } finally {
    await rig.close();
  }
});

/**
 * The real runDiscovery over the fake sources of run-discovery.test.ts
 * ("captures write error with update phase"), with the given Pipeline writer.
 */
async function runDiscoveryWithWriter(
  writer: { write(sheetId: string, leads: NormalizedLead[]): Promise<PipelineWriteResult> },
  opts: {
    /** The postings the fake listing page returns (default: one). */
    jobs?: unknown[];
    log?: (event: string, details: Record<string, unknown>) => void;
    discoveryRunsLogger?: unknown;
    googleAccessToken?: string;
  } = {},
) {
  let selectedSnapshot: { sheetId: string; leads: any[] } | null = null;
  let writeLog: Record<string, unknown> | null = null;
  const dependencies = {
    runtimeConfig: {
      stateDatabasePath: "",
      workerConfigPath: "",
      browserUseCommand: "browser-use",
      geminiApiKey: "test-key",
      geminiModel: "gemini-2.5-flash",
      groundedSearchMaxResultsPerCompany: 5,
      groundedSearchMaxPagesPerCompany: 2,
      googleServiceAccountJson: "",
      googleServiceAccountFile: "",
      googleAccessToken: opts.googleAccessToken || "",
      googleOAuthTokenJson: "",
      googleOAuthTokenFile: "",
      webhookSecret: "",
      allowedOrigins: ["http://localhost:8080"],
      port: 0,
      host: "127.0.0.1",
      runMode: "hosted",
      asyncAckByDefault: false,
      useStructuredExtraction: false,
    },
    sourceAdapterRegistry: {
      adapters: [],
      detectBoards: async () => [],
      collectListings: async () => [],
    },
    browserSessionManager: {
      run: async ({ url }) => ({
        url,
        text: JSON.stringify({
          pageType: "listings",
          jobs: opts.jobs ?? [
            {
              title: "Senior Backend Engineer",
              company: "Acme Corp",
              location: "Remote - US",
              url: "https://acme.com/careers/backend-engineer",
              descriptionText: "We are looking for a senior backend engineer",
              compensationText: "$150k - $200k",
              tags: ["backend"],
            },
          ],
        }),
        metadata: { mode: "browser_use_command" },
      }),
    },
    groundedSearchClient: {
      search: async () => ({
        searchQueries: ["Backend Engineer at Acme Corp"],
        candidates: [
          {
            url: "https://acme.com/careers",
            title: "Acme Corp careers",
            pageType: "careers",
            reason: "Direct careers page",
            sourceDomain: "acme.com",
          },
        ],
        warnings: [],
      }),
    },
    matchClient: undefined,
    pipelineWriter: writer,
    loadStoredWorkerConfig: async () => ({
      sheetId: "stored_sheet",
      mode: "hosted" as const,
      timezone: "UTC",
      companies: [],
      includeKeywords: [],
      excludeKeywords: [],
      targetRoles: [],
      locations: [],
      enabledSources: [],
      maxLeadsPerRun: 0,
      schedule: { enabled: false, cron: "" },
    }),
    mergeDiscoveryConfig: (stored: any, request: any) => ({
      ...stored,
      variationKey: request.variationKey,
      requestedAt: request.requestedAt,
      sourcePreset: "browser_only",
      effectiveSources: ["grounded_web"],
      companies: request.companies || [],
    }),
    ...(opts.discoveryRunsLogger ? { discoveryRunsLogger: opts.discoveryRunsLogger } : {}),
    log: (event: string, details: Record<string, unknown>) => {
      opts.log?.(event, details);
      // Capture log for verification
      if (event === "discovery.run.write_failed") {
        writeLog = details;
      }
    },
    runId: "test_run_write_error",
    checkpointSelectedLeads: (sheetId: string, leads: any[]) => {
      selectedSnapshot = { sheetId, leads: structuredClone(leads) };
    },
    now: (() => {
      let index = 0;
      const dates = [
        new Date("2026-04-09T12:00:00.000Z"),
        new Date("2026-04-09T12:00:01.000Z"),
      ];
      return () => dates[Math.min(index++, dates.length - 1)];
    })(),
    randomId: (prefix: string) => `${prefix}_write_error`,
  };

  const makeRequest = () => ({
    variationKey: "write_error_test",
    requestedAt: new Date("2026-04-09T12:00:00.000Z").toISOString(),
    sheetId: "test_sheet_write_error",
    companies: [{ name: "Acme Corp" }],
    enabledSources: ["grounded_web"],
    discoveryProfile: {
      sourcePreset: "browser_only",
      mode: "hosted",
      timezone: "UTC",
      companies: [{ name: "Acme Corp" }],
      includeKeywords: ["engineer"],
      excludeKeywords: [],
      targetRoles: ["Backend Engineer"],
      locations: ["Remote"],
      remotePolicy: "remote",
      seniority: "",
      maxLeadsPerRun: 5,
      schedule: { enabled: false, cron: "" },
    },
  });
  void writeLog;
  void selectedSnapshot;
  // As in run-discovery.test.ts: every posting URL preflights as a live job page.
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () => new Response(
    `<html><head><title>Backend Engineer</title></head><body><h1>Backend Engineer</h1><button>Apply now</button><p>${"Job description, responsibilities, and qualifications for the role. ".repeat(10)}</p></body></html>`,
    { status: 200, headers: { "content-type": "text/html" } },
  )) as typeof fetch;
  try {
    return await runDiscovery(makeRequest() as never, "scheduled", dependencies as never);
  } finally {
    globalThis.fetch = originalFetch;
  }
}

// ---------------------------------------------------------------- Sol round 1 (nightly-worker-B1..B6, #7, #10, launch proof)

const CANARY = "canary-7f3a91c2-e5b0-4d6e-a8c1-zz";

function webhookBody(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    event: "command-center.discovery", schemaVersion: 1, sheetId: SHEET, variationKey: "manual-x",
    requestedAt: new Date().toISOString(), discoveryProfile: { targetRoles: "Engineer" },
    googleAccessToken: "manual-token", ...overrides,
  };
}

test("B1: an ordinary /webhook request cannot pre-claim the night or fake a nightly label", async () => {
  const rig = await boot();
  try {
    // The attacker knows the old derivation and sends the old nightly key:
    // the nightly namespace is reserved, so the webhook refuses it.
    const claim = await rig.send("/webhook", {
      method: "POST",
      headers: { "x-discovery-secret": SECRET },
      body: webhookBody({
        trigger: "scheduled-local", variationKey: `autopilot-nightly-${NIGHT}`, idempotencyKey: `nightly:${NIGHT}`,
      }),
    });
    assert.equal(claim.status, 400, "the nightly idempotency namespace is reserved");
    // The scheduled trigger and the nightly variation key, without the key,
    // start an ordinary run that is never labelled nightly.
    const pre = await rig.send("/webhook", {
      method: "POST",
      headers: { "x-discovery-secret": SECRET },
      body: webhookBody({
        trigger: "scheduled-local", variationKey: `autopilot-nightly-${NIGHT}`, idempotencyKey: `slot-${NIGHT}`,
      }),
    });
    const preId = String(pre.body.runId);
    assert.ok(preId, "the webhook run started");
    await rig.waitForTerminal(preId);
    const preGot = await rig.appGet(`/runs/${preId}`);
    assert.equal(preGot.body.kind, undefined, "a webhook run is never labelled nightly");
    assert.equal(preGot.body.night, undefined);
    assert.equal(preGot.body.writtenRows, undefined);

    const night = await rig.post(nightlyBody());
    assert.equal(night.status, 200);
    assert.equal(night.body.reused, false, "the timer's night was not pre-claimed");
    assert.notEqual(night.body.runId, preId);
    assert.equal(night.body.runId, nightlyRunId(SHEET, NIGHT));
    assert.match(String(night.body.runId), /^nightly_[0-9a-f]{32}$/);
    await rig.waitForTerminal(String(night.body.runId));
    const got = await rig.appGet(`/runs/${night.body.runId}`);
    assert.equal(got.body.kind, "nightly");
    assert.equal(got.body.night, NIGHT);
    assert.equal(rig.calls.length, 2, "the night ran its own search");
    // The nightly run id never travels in a body a webhook caller could copy.
    assert.equal(rig.calls[1].request.idempotencyKey, undefined);
    // Persisted metadata, written after the app-token gate, survives on disk.
    const file = readdirSync(rig.stateDir).find((name) => readFileSync(join(rig.stateDir, name), "utf8").includes(String(night.body.runId)));
    assert.ok(file);
    assert.deepEqual(JSON.parse(readFileSync(join(rig.stateDir, file!), "utf8")).status.nightly, { night: NIGHT });
  } finally {
    await rig.close();
  }
});

test("B1: the webhook refuses an idempotency key in the nightly namespace and ignores a body-supplied nightly field", async () => {
  const rig = await boot();
  try {
    const answer = await rig.send("/webhook", {
      method: "POST",
      headers: { "x-discovery-secret": SECRET },
      body: webhookBody({ idempotencyKey: nightlyRunId(SHEET, NIGHT), nightly: { night: NIGHT } }),
    });
    assert.equal(answer.status, 400);
    const ok = await rig.send("/webhook", {
      method: "POST",
      headers: { "x-discovery-secret": SECRET },
      body: webhookBody({ nightly: { night: NIGHT }, kind: "nightly" }),
    });
    await rig.waitForTerminal(String(ok.body.runId));
    const got = await rig.appGet(`/runs/${ok.body.runId}`);
    assert.equal(got.body.kind, undefined);
    assert.equal(got.body.nightly, undefined);
  } finally {
    await rig.close();
  }
});

test("B2: writtenRows reach only a direct loopback caller with the app token", async () => {
  const leads = [sheetLead(1, { summary: "Own the billing API." }), sheetLead(3)];
  const sheet = createFakeSheets({ Pipeline: [HEADER] });
  const rig = await boot({
    allowedHosts: ["*.ts.net"],
    writerFor: (config) => createPipelineWriter(config as never, {
      fetchImpl: sheet.fetchImpl, requestScopedGoogleAccessToken: true, retries: 0, retryBaseMs: 1,
    }),
    script: async (ctx) => {
      const writer = ctx.deps.pipelineWriter as { write(sheetId: string, leads: NormalizedLead[]): Promise<PipelineWriteResult> };
      return successResult(ctx, await writer.write(ctx.request.sheetId, leads), leads.length);
    },
  });
  try {
    const started = await rig.post(nightlyBody());
    const runId = String(started.body.runId);
    await rig.waitForTerminal(runId);
    const trusted = await rig.appGet(`/runs/${runId}`);
    assert.equal((trusted.body.writtenRows as unknown[]).length, 2);

    const refused: Array<[string, Record<string, string>]> = [
      ["no token", { "x-jobbored-autopilot-token": "" }],
      ["wrong token", { "x-jobbored-autopilot-token": "not-the-app-token-000000" }],
      ["tunnel Host", { host: "mac.tail1234.ts.net" }],
      ["x-forwarded-for", { "x-forwarded-for": "203.0.113.9" }],
      ["forwarded", { forwarded: "for=203.0.113.9" }],
      ["cf-connecting-ip", { "cf-connecting-ip": "203.0.113.9" }],
    ];
    for (const [label, headers] of refused) {
      const got = await rig.appGet(`/runs/${runId}`, headers);
      assert.equal(got.status, 200, label);
      const text = JSON.stringify(got.body);
      assert.equal(got.body.writtenRows, undefined, label);
      assert.equal(got.body.uncertainRows, undefined, label);
      assert.equal(got.body.nightly, undefined, label);
      assert.equal(text.includes("Own the billing API."), false, label);
      assert.equal(text.includes("Engineer 3"), false, label);
      assert.equal(got.body.status, "completed", `${label}: legacy status shape`);
    }
    const anonymous = await rig.send(`/runs/${runId}`, { headers: { host: "mac.tail1234.ts.net" } });
    assert.equal(anonymous.body.writtenRows, undefined);
    for (const headers of [{}, { host: "mac.tail1234.ts.net" }]) {
      const list = await rig.send("/runs", { headers });
      const text = JSON.stringify(list.body);
      assert.equal(text.includes("Own the billing API."), false);
      assert.equal(text.includes("Engineer 3"), false);
    }

    // A non-loopback peer with the right token and a loopback Host.
    const lan = {
      headers: { host: `127.0.0.1:${rig.port}`, "x-jobbored-autopilot-token": APP_TOKEN },
      socket: { localAddress: "192.168.1.20", localPort: rig.port, remoteAddress: "192.168.1.44" },
    };
    assert.equal(rig.nightlyRuns.mayReadRunRows(lan), false, "non-loopback");
    assert.equal(rig.nightlyRuns.mayReadRunRows({ ...lan, socket: { ...lan.socket, localAddress: "127.0.0.1", remoteAddress: "127.0.0.1" } }), true);
  } finally {
    await rig.close();
  }
});

test("B3: a Sheets error that echoes the access token reaches no log, run record or response", async () => {
  const captured: string[] = [];
  const originals = { log: console.log, error: console.error, warn: console.warn };
  const capture = (...args: unknown[]) => { captured.push(args.map(String).join(" ")); };
  const sheet = createFakeSheets({ Pipeline: [HEADER] });
  sheet.hooks.failNext.push({
    kind: "values.append", status: 400,
    body: JSON.stringify({ error: { message: `Bad request for token ${CANARY}; Authorization: Bearer ${CANARY}` } }),
  });
  const rig = await boot({
    writerFor: (config) => createPipelineWriter(config as never, {
      fetchImpl: sheet.fetchImpl, requestScopedGoogleAccessToken: true, retries: 0, retryBaseMs: 1,
    }),
    script: async (ctx) => {
      const writer = ctx.deps.pipelineWriter as { write(sheetId: string, leads: NormalizedLead[]): Promise<PipelineWriteResult> };
      return successResult(ctx, await writer.write(ctx.request.sheetId, [sheetLead(1)]), 1);
    },
  });
  console.log = capture;
  console.error = capture;
  console.warn = capture;
  try {
    const started = await rig.post(nightlyBody({ googleAccessToken: CANARY }));
    const runId = String(started.body.runId);
    await rig.waitForTerminal(runId);
    const got = await rig.appGet(`/runs/${runId}`);
    assert.equal(got.body.state, "failed");
    assert.match(JSON.stringify(got.body), /HTTP 400/, "the provider error is still reported");
    assert.equal(JSON.stringify(got.body).includes(CANARY), false, "GET");
    for (const name of readdirSync(rig.stateDir).filter((file) => file.endsWith(".json"))) {
      assert.equal(readFileSync(join(rig.stateDir, name), "utf8").includes(CANARY), false, `record ${name}`);
    }
    for (const line of [...rig.logs, ...captured]) assert.equal(line.includes(CANARY), false, line);
  } finally {
    console.log = originals.log;
    console.error = originals.error;
    console.warn = originals.warn;
    await rig.close();
  }
});

test("B3: runDiscovery and the DiscoveryRuns writer redact an echoed credential", async () => {
  const { SheetWriteError } = await import("../../src/sheets/pipeline-writer.ts") as unknown as {
    SheetWriteError: new (input: Record<string, unknown>) => Error;
  };
  const logs: string[] = [];
  const result = await runDiscoveryWithWriter({
    write: async (sheetId) => {
      throw new SheetWriteError({
        phase: "append", sheetId, httpStatus: 400,
        message: `Sheet write failed during append phase: HTTP 400 - echo ${CANARY} Bearer ya29.other-secret-token`,
        detail: `echo ${CANARY}`,
      });
    },
  }, { googleAccessToken: CANARY, log: (event, details) => logs.push(JSON.stringify({ event, ...details })) });
  const text = JSON.stringify(result.writeResult);
  assert.match(text, /HTTP 400/);
  assert.equal(text.includes(CANARY), false, "writeResult");
  assert.equal(text.includes("ya29.other-secret-token"), false, "bearer pattern");
  for (const line of logs) {
    assert.equal(line.includes(CANARY), false, line);
    assert.equal(line.includes("ya29.other-secret-token"), false, line);
  }

  const { appendDiscoveryRunRow } = await import("../../src/sheets/discovery-runs-writer.ts");
  const { DISCOVERY_RUNS_HEADER_ROW } = await import("../../src/contracts.ts") as unknown as { DISCOVERY_RUNS_HEADER_ROW: string[] };
  const runsLogs: string[] = [];
  for (const failAt of ["read", "append"] as const) {
    const fetchImpl = (async (input: RequestInfo | URL) => {
      const isAppend = String(input).includes(":append");
      if ((failAt === "read" && !isAppend) || (failAt === "append" && isAppend)) {
        return new Response(`{"error":"bad ${CANARY}","h":"Bearer ${CANARY}"}`, { status: 500 });
      }
      if (!isAppend) return new Response(JSON.stringify({ values: [[...DISCOVERY_RUNS_HEADER_ROW]] }), { status: 200 });
      return new Response("{}", { status: 200 });
    }) as typeof fetch;
    const appended = await appendDiscoveryRunRow(SHEET, {
      runId: "r1", runAt: "2026-12-14T07:00:00.000Z", trigger: "scheduled-local", status: "success",
      durationS: 1, companiesSeen: 0, leadsWritten: 0, leadsUpdated: 0, source: "worker", variationKey: "v", error: "",
    } as never, {
      runtimeConfig: { googleAccessToken: CANARY } as never,
      fetchImpl, retryBaseMs: 1,
      log: (event, details) => runsLogs.push(JSON.stringify({ event, ...details })),
    });
    assert.equal(appended.ok, false, failAt);
    assert.match(JSON.stringify(appended), /HTTP 500/, failAt);
    assert.equal(JSON.stringify(appended).includes(CANARY), false, `${failAt}: reason`);
  }
  for (const line of runsLogs) assert.equal(line.includes(CANARY), false, line);
});

test("B4: a 503 update error after the append landed keeps the rows through runDiscovery to a failed nightly GET", async () => {
  const existing = pipelineRow({ title: "Engineer 2", company: "Co 2", link: "https://boards.greenhouse.io/co2/jobs/2" });
  const sheet = createFakeSheets({ Pipeline: [HEADER, existing] });
  sheet.hooks.failNext.push({ kind: "values.batchUpdate", status: 503, body: "backend unavailable" });
  const leads = [sheetLead(1), sheetLead(2, { title: "Engineer 2 (renamed)" }), sheetLead(3)];
  const rig = await boot({
    writerFor: (config) => createPipelineWriter(config as never, {
      fetchImpl: sheet.fetchImpl, requestScopedGoogleAccessToken: true, retries: 0, retryBaseMs: 1,
    }),
    script: async (ctx) => {
      const writer = ctx.deps.pipelineWriter as { write(sheetId: string, leads: NormalizedLead[]): Promise<PipelineWriteResult> };
      // runDiscovery's own write-error handling, as the worker runs it.
      const result = await runDiscoveryWithWriter({ write: (sheetId) => writer.write(sheetId, leads) });
      return { ...result, run: { ...result.run, runId: ctx.runId, trigger: ctx.trigger, request: ctx.request, config: { sheetId: ctx.request.sheetId } } } as never;
    },
  });
  try {
    const started = await rig.post(nightlyBody());
    const runId = String(started.body.runId);
    await rig.waitForTerminal(runId);
    const got = await rig.appGet(`/runs/${runId}`);
    assert.equal(got.body.state, "failed");
    assert.equal(got.body.written, 2);
    assert.deepEqual(
      (got.body.writtenRows as Array<Record<string, unknown>>).map((row) => row.title),
      ["Engineer 1", "Engineer 3"],
    );
  } finally {
    await rig.close();
  }
});

test("B4: a 403 translated to the sign-in message keeps the partial counts, rows or not", async () => {
  const existing = pipelineRow({ title: "Engineer 2", company: "Co 2", link: "https://boards.greenhouse.io/co2/jobs/2" });
  const sheet = createFakeSheets({ Pipeline: [HEADER, existing] });
  // The update lands; the append is refused.
  sheet.hooks.failNext.push({ kind: "values.append", status: 403, body: "PERMISSION_DENIED" });
  const writer = createPipelineWriter({ googleAccessToken: GOOGLE_TOKEN } as never, {
    fetchImpl: sheet.fetchImpl, requestScopedGoogleAccessToken: true, retries: 0, retryBaseMs: 1,
  });
  const thrown = await writer.write(SHEET, [sheetLead(1), sheetLead(2, { title: "Engineer 2 (renamed)", fitScore: 9 })])
    .then(() => null, (error: unknown) => error) as { message: string; partialResult?: PipelineWriteResult; httpStatus?: number } | null;
  assert.ok(thrown);
  assert.match(thrown!.message, /sign-in/);
  assert.equal(thrown!.httpStatus, 403);
  assert.equal(thrown!.partialResult?.updated, 1, "the accepted update is still counted");
});

test("B4: a retried write keeps the rows the first attempt appended", async () => {
  const store = createDiscoveryRunStatusStore(":memory:");
  const runId = nightlyRunId(SHEET, NIGHT);
  store.put({
    runId, status: "write_failed", terminal: true, message: "x", trigger: "scheduled",
    request: { sheetId: SHEET, variationKey: `autopilot-nightly-${NIGHT}`, requestedAt: "2026-12-14T07:00:00.000Z" },
    acceptedAt: "2026-12-14T07:00:00.000Z", updatedAt: "2026-12-14T07:00:00.000Z", warnings: [], sources: [],
    nightly: { night: NIGHT },
    selectedLeads: [lead(1), lead(2)],
    appendedRows: [toRow(1)],
    writeResult: {
      sheetId: SHEET, appended: 1, updated: 0, skippedDuplicates: 0, skippedBlacklist: 0, warnings: [],
      writeError: { phase: "update", message: "HTTP 503", httpStatus: 503 },
    },
  } as never);
  const server = createServer(createWorkerRequestListener({
    runtimeConfig: { runMode: "local", webhookSecret: SECRET, allowedOrigins: [], allowedHosts: [] } as never,
    runStatusStore: store,
    buildHealthPayload: async () => ({ status: "ok" }),
    retryWrite: async () => ({
      sheetId: SHEET, appended: 1, updated: 0, skippedDuplicates: 1, skippedBlacklist: 0, warnings: [],
      appendedRows: [toRow(2)],
    }),
    handlers: {} as never,
    logEvent: () => {},
  } as never));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  try {
    const answer = await fetch(`http://127.0.0.1:${port}/runs/${runId}/retry-write`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-discovery-secret": SECRET },
      body: JSON.stringify({ googleAccessToken: "retry-token" }),
    });
    assert.equal(answer.status, 200, await answer.clone().text());
    const status = store.get(runId)!;
    assert.deepEqual(status.appendedRows?.map((row) => row.link), [toRow(1).link, toRow(2).link]);
    assert.equal(runStatusContractFields(status, { includeRows: true }).written, 2);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("B5: a zero-lead nightly run whose DiscoveryRuns write got 401 ends failed with the sign-in message", async () => {
  const { createDiscoveryRunsLogger } = await import("../../src/sheets/discovery-runs-writer.ts");
  for (const [status, expectFailed] of [[401, true], [500, false]] as const) {
    const historySheet = (async () => new Response(`{"error":{"code":${status}}}`, { status })) as unknown as typeof fetch;
    const logger = createDiscoveryRunsLogger({ runtimeConfig: { googleAccessToken: GOOGLE_TOKEN } as never, fetchImpl: historySheet, retryBaseMs: 1 });
    let wrote = false;
    const result = await runDiscoveryWithWriter(
      { write: async () => { wrote = true; throw new Error("no leads, no write"); } },
      { jobs: [], discoveryRunsLogger: logger },
    );
    assert.equal(wrote, false, "zero leads skip the Pipeline writer");
    const built = buildCompletedRunStatus(result, { acceptedAt: "a", startedAt: "s" });
    const nightly = { ...built, runId: nightlyRunId(SHEET, NIGHT), trigger: "scheduled" as const, nightly: { night: NIGHT } };
    const fields = runStatusContractFields(nightly as never, { includeRows: true });
    if (expectFailed) {
      assert.equal(fields.state, "failed", `history ${status}`);
      assert.equal(fields.message, GOOGLE_SIGN_IN_EXPIRED_MESSAGE);
    } else {
      assert.equal(fields.state, "done", `history ${status} stays best-effort`);
      assert.equal(fields.message, undefined);
    }
  }
});

test("B6: a lost append response is reported as an uncertain write the caller can see; dedup holds", async () => {
  const sheet = createFakeSheets({ Pipeline: [HEADER] });
  let dropped = false;
  const lossy = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const response = await sheet.fetchImpl(input, init);
    if (String(input).includes(":append") && !dropped) {
      dropped = true;
      throw new TypeError("fetch failed (socket hang up)");
    }
    return response;
  }) as typeof fetch;
  const rig = await boot({
    writerFor: (config) => createPipelineWriter(config as never, {
      fetchImpl: lossy, requestScopedGoogleAccessToken: true, retries: 1, retryBaseMs: 1,
    }),
    script: async (ctx) => {
      const writer = ctx.deps.pipelineWriter as { write(sheetId: string, leads: NormalizedLead[]): Promise<PipelineWriteResult> };
      return successResult(ctx, await writer.write(ctx.request.sheetId, [sheetLead(1)]), 1);
    },
  });
  try {
    const started = await rig.post(nightlyBody());
    const runId = String(started.body.runId);
    await rig.waitForTerminal(runId);
    assert.equal(sheet.tabs.get("Pipeline")!.length, 2, "one row, not appended twice");
    const got = await rig.appGet(`/runs/${runId}`);
    assert.equal(got.body.state, "done");
    assert.equal(got.body.written, 0, "dedup: the writer cannot prove this run appended it");
    assert.deepEqual(got.body.writtenRows, []);
    const uncertain = got.body.uncertainRows as Array<Record<string, unknown>>;
    assert.ok(Array.isArray(uncertain), "uncertainRows is reported");
    assert.equal(uncertain.length, 1);
    assert.equal(uncertain[0].link, sheetLead(1).url);
    assert.equal(uncertain[0].title, "Engineer 1");
    const outsider = await rig.send(`/runs/${runId}`);
    assert.equal(outsider.body.uncertainRows, undefined);
  } finally {
    await rig.close();
  }
});

test("#7: a nightly POST with an Origin is origin_not_allowed even with an unlisted or tunnel Host", async () => {
  const rig = await boot({ allowedHosts: ["*.ts.net"] });
  try {
    for (const host of ["evil.example", "mac.tail1234.ts.net"]) {
      const answer = await rig.post(nightlyBody(), { origin: "https://evil.example", host });
      assert.equal(answer.status, 403, host);
      assert.equal(answer.body.code, "origin_not_allowed", host);
    }
    const unlisted = await rig.post(nightlyBody(), { host: "evil.example" });
    assert.equal(unlisted.status, 403);
    assert.equal(unlisted.body.code, "loopback_only");
    assert.equal(rig.calls.length, 0);
  } finally {
    await rig.close();
  }
});

test("#7: a repeat waiting on a pending start that created no record resumes the normal gates", async () => {
  const configGate = deferred();
  let active = false;
  const handler = createNightlyRunHandler({
    runMode: "local",
    webhookSecret: SECRET,
    readAutopilotToken: () => APP_TOKEN,
    runStatusStore: createDiscoveryRunStatusStore(":memory:"),
    handleDiscovery: async () => { throw new Error("must not start"); },
    loadStoredWorkerConfig: async () => { await configGate.promise; return { targetRoles: ["X"] } as never; },
    isRunActive: () => active,
    activeRunId: () => (active ? "run_manual" : null),
    now: () => new Date(),
  });
  const request = (body: Record<string, unknown>) => ({
    headers: { host: "127.0.0.1:8644", "x-jobbored-autopilot-token": APP_TOKEN },
    socket: { localAddress: "127.0.0.1", localPort: 8644, remoteAddress: "127.0.0.1" },
    readBody: async () => JSON.stringify(body),
  });
  const first = handler(request(nightlyBody()));
  await new Promise((resolve) => setTimeout(resolve, 5));
  const repeat = handler(request(nightlyBody({ googleAccessToken: undefined })));
  await new Promise((resolve) => setTimeout(resolve, 5));
  active = true; // a manual run wins while the first loads its settings
  configGate.resolve();
  assert.equal((await first).body.code, "busy");
  const second = await repeat;
  assert.equal(second.status, 409);
  assert.equal(second.body.code, "google_access_missing", "the repeat's own gates decide");
});

test("#10: a manual run's record keeps no appended row copies; a nightly run's does", async () => {
  const rig = await boot({ script: async (ctx) => successResult(ctx, { appended: 1, appendedRows: [toRow(1)] } as never) });
  try {
    const manual = await rig.send("/webhook", { method: "POST", headers: { "x-discovery-secret": SECRET }, body: webhookBody() });
    await rig.waitForTerminal(String(manual.body.runId));
    const night = await rig.post(nightlyBody());
    await rig.waitForTerminal(String(night.body.runId));
    let seen = 0;
    for (const name of readdirSync(rig.stateDir).filter((file) => file.endsWith(".json"))) {
      const record = JSON.parse(readFileSync(join(rig.stateDir, name), "utf8")).status;
      seen += 1;
      if (record.runId === night.body.runId) assert.equal(record.appendedRows.length, 1);
      else assert.equal(record.appendedRows, undefined, `manual record ${record.runId}`);
    }
    assert.equal(seen, 2);
  } finally {
    await rig.close();
  }
});

test("launch proof: /health answers the app's challenge with the HMAC of the app token", async () => {
  const { createHmac } = await import("node:crypto");
  const nonce = "Zm9vYmFyYmF6cXV4MTIzNDU2Nzg5MGFi";
  const expected = createHmac("sha256", APP_TOKEN).update(`jobbored-worker-launch-proof:${nonce}`).digest("base64url");
  const rig = await boot({ allowedHosts: ["*.ts.net"] });
  try {
    const answer = await rig.send("/health", { headers: { "x-jobbored-launch-challenge": nonce } });
    assert.equal(answer.status, 200);
    assert.equal(answer.body.launchProof, expected);
    const apiProof = createHmac("sha256", APP_TOKEN).update(`jobbored-launch-proof:${nonce}`).digest("base64url");
    assert.notEqual(answer.body.launchProof, apiProof, "the worker is not a proof oracle for the app's API label");
    assert.equal(answer.body.status, "ok", "the health payload is unchanged");
    const none = await rig.send("/health");
    assert.equal("launchProof" in none.body, false, "no challenge, no proof");
    for (const bad of ["short", "x".repeat(129), "has space in it 0123456789", "../../etc/passwd/0123456789"]) {
      const got = await rig.send("/health", { headers: { "x-jobbored-launch-challenge": bad } });
      assert.equal("launchProof" in got.body, false, `malformed nonce ${bad.length}`);
    }
    const tunnel = await rig.send("/health", { headers: { "x-jobbored-launch-challenge": nonce, host: "mac.tail1234.ts.net" } });
    assert.equal("launchProof" in tunnel.body, false, "a tunnel caller cannot use the worker as a proof oracle");
    for (const line of rig.logs) {
      assert.equal(line.includes(APP_TOKEN), false, line);
      assert.equal(line.includes(expected), false, line);
    }
  } finally {
    await rig.close();
  }
  const unset = await boot({ appToken: () => "" });
  try {
    const answer = await unset.send("/health", { headers: { "x-jobbored-launch-challenge": nonce } });
    assert.equal("launchProof" in answer.body, false, "no token, no proof");
  } finally {
    await unset.close();
  }
});

test("redactCredentials: exact values (raw and URL-encoded), bearer tokens and Google token shapes", async () => {
  const { redactCredentials } = await import("../../src/sheets/redact-credentials.ts");
  const secret = "s3cr3t/with+chars=";
  const out = redactCredentials(
    `a ${secret} b ${encodeURIComponent(secret)} c Bearer abc.DEF-123 d ya29.A0Zz_x e "access_token":"tok123456" f 1//0abcdefghijkLMN`,
    [secret, "", "short"],
  );
  for (const leaked of [secret, encodeURIComponent(secret), "abc.DEF-123", "ya29.A0Zz_x", "tok123456", "1//0abcdefghijkLMN"]) {
    assert.equal(out.includes(leaked), false, leaked);
  }
  assert.match(out, /Bearer \[redacted\]/);
  assert.equal(redactCredentials("short words stay", ["short"]), "short words stay");
});

// ---------------------------------------------------------------- Sol round 2 (B3 canaries, B6 confirmation, #3, #4)

/** Request credentials Sol's probes used: Google-shaped, opaque with URL-special characters, plain alphanumeric. */
const R2_CANARIES = {
  google: "ya29.a0AfB_byQ7mZr4Lk9Tx2Wv6Hn8Jd3Ps5Gc1Yb",
  opaque: "Op4q+Tok/9xZq7Lm2Vw8Rk3=Ns5Hd1Jc6Fb0Gt",
  alnum: "Zq7Lm2Vw8Rk3Ns5Hd1Jc6Fb0GtXp4Ue",
} as const;

/** JSON string escaping as some encoders write it: `\/` for a slash, `\uXXXX` for every other character. */
function jsonEscaped(token: string): string {
  return [...token]
    .map((ch, index) => (ch === "/" ? "\\/" : index % 2 ? `\\u${ch.charCodeAt(0).toString(16).padStart(4, "0")}` : ch))
    .join("");
}

/** A Google error body carrying the canary in each form Sol probed. */
function canaryBodies(token: string): Array<{ form: string; status: number; body: string }> {
  return [
    { form: "raw JSON", status: 400, body: JSON.stringify({ error: { code: 400, status: "INVALID_ARGUMENT", message: `Request had token ${token}` } }) },
    { form: "JSON-escaped", status: 400, body: `{"error":{"code":400,"status":"INVALID_ARGUMENT","message":"echo ${jsonEscaped(token)}"}}` },
    { form: "URL-encoded", status: 400, body: `{"error":{"code":400,"message":"GET /v4/x?access_token=${encodeURIComponent(token)}&alt=json"}}` },
    { form: "split at 2048", status: 400, body: `${"x".repeat(2048 - 20)}${token} tail` },
    { form: "split at 300", status: 400, body: `${"y".repeat(300 - 20)}${token} tail` },
    { form: "split at 200", status: 400, body: `${"z".repeat(200 - 20)}${token} tail` },
    { form: "reason code", status: 400, body: JSON.stringify({ error: { code: 400, status: "INVALID_ARGUMENT", errors: [{ reason: token }], details: [{ reason: token }] } }) },
  ];
}

/** An independent decoder (JSON escapes, percent-encoding), so an encoded leak is still seen. */
function decodedViews(text: string): string[] {
  const views = [text];
  let current = text;
  for (let pass = 0; pass < 4; pass += 1) {
    // Left to right, as a JSON parser reads escapes: `\\u0070` is one escaped
    // backslash, then text, and decodes to `\u0070` (then `p` on the next pass).
    let next = current.replace(/\\(u[0-9A-Fa-f]{4}|[/"\\])/g, (_, escape: string) =>
      escape.length === 5 ? String.fromCharCode(parseInt(escape.slice(1), 16)) : escape);
    next = next.replace(/(?:%[0-9A-Fa-f]{2})+/g, (run) => { try { return decodeURIComponent(run); } catch { return run; } });
    if (next === current) break;
    views.push(next);
    current = next;
  }
  return views;
}

/** The canary, and every 12-character piece of it, is absent from the text in any encoding. */
function assertNoCanary(text: string, token: string, label: string): void {
  for (const view of decodedViews(text)) {
    for (let index = 0; index + 12 <= token.length; index += 1) {
      const piece = token.slice(index, index + 12);
      assert.equal(view.includes(piece), false, `${label}: leaked "${piece}"`);
    }
  }
}

function recordFilesText(stateDir: string): string[] {
  return readdirSync(stateDir).filter((file) => file.endsWith(".json")).map((file) => readFileSync(join(stateDir, file), "utf8"));
}

function captureConsole() {
  const captured: string[] = [];
  const originals = { log: console.log, error: console.error, warn: console.warn, info: console.info };
  const capture = (...args: unknown[]) => { captured.push(args.map((arg) => (typeof arg === "string" ? arg : JSON.stringify(arg))).join(" ")); };
  console.log = capture;
  console.error = capture;
  console.warn = capture;
  console.info = capture;
  return {
    captured,
    restore() { Object.assign(console, originals); },
  };
}

/** A DiscoveryRuns history Sheet whose every answer is the canary-bearing error. */
function canaryHistoryLogger(token: string, body: string, status: number, logs: string[]) {
  return createDiscoveryRunsLogger({
    runtimeConfig: { googleAccessToken: token } as never,
    fetchImpl: (async () => new Response(body, { status })) as unknown as typeof fetch,
    retryBaseMs: 1,
    log: (event, details) => logs.push(JSON.stringify({ event, ...details })),
  });
}

test("R2 B3: a canary credential in every form reaches no log, record or GET through the writer, runDiscovery and the history writer", async () => {
  const existing = pipelineRow({ title: "Engineer 2", company: "Co 2", link: "https://boards.greenhouse.io/co2/jobs/2" });
  const leads = [sheetLead(1), sheetLead(2, { title: "Engineer 2 (renamed)" })];
  let cases = 0;
  for (const [name, token] of Object.entries(R2_CANARIES)) {
    for (const { form, status, body } of canaryBodies(token)) {
      for (const kind of ["values.append", "values.batchUpdate", "values.get"] as const) {
        const label = `${name} / ${form} / ${kind}`;
        const sheet = createFakeSheets({ Pipeline: [HEADER, existing] });
        sheet.hooks.failNext.push({ kind, status, body });
        const runLogs: string[] = [];
        const consoleCapture = captureConsole();
        const rig = await boot({
          writerFor: (config) => createPipelineWriter(config as never, {
            fetchImpl: sheet.fetchImpl, requestScopedGoogleAccessToken: true, retries: 0, retryBaseMs: 1,
          }),
          script: async (ctx) => {
            const writer = ctx.deps.pipelineWriter as { write(sheetId: string, leads: NormalizedLead[]): Promise<PipelineWriteResult> };
            const result = await runDiscoveryWithWriter(
              { write: (sheetId) => writer.write(sheetId, leads) },
              {
                googleAccessToken: token,
                log: (event, details) => runLogs.push(JSON.stringify({ event, ...details })),
                discoveryRunsLogger: canaryHistoryLogger(token, body, 500, runLogs),
              },
            );
            return { ...result, run: { ...result.run, runId: ctx.runId, trigger: ctx.trigger, request: ctx.request, config: { sheetId: ctx.request.sheetId } } } as never;
          },
        });
        try {
          const started = await rig.post(nightlyBody({ googleAccessToken: token }));
          const runId = String(started.body.runId);
          const terminal = await rig.waitForTerminal(runId);
          if (kind !== "values.get") {
            // (The first plain read may be an optional one a 400 does not fail.)
            assert.equal(terminal.status, "write_failed", `${label}: the failure is still reported`);
          }
          const legacy = await rig.send(`/runs/${runId}`);
          const app = await rig.appGet(`/runs/${runId}`);
          if (kind !== "values.get") assert.equal(app.body.state, "failed", label);
          assertNoCanary(JSON.stringify(legacy.body), token, `${label}: legacy GET`);
          assertNoCanary(JSON.stringify(app.body), token, `${label}: app GET`);
          for (const text of recordFilesText(rig.stateDir)) assertNoCanary(text, token, `${label}: record`);
          for (const line of [...rig.logs, ...runLogs, ...consoleCapture.captured]) assertNoCanary(line, token, `${label}: log`);
          cases += 1;
        } finally {
          consoleCapture.restore();
          await rig.close();
        }
      }
    }
  }
  assert.equal(cases, 3 * 7 * 3);
});

test("R2 B3: the DiscoveryRuns writer keeps a canary out of every step's reason and log", async () => {
  let cases = 0;
  for (const [name, token] of Object.entries(R2_CANARIES)) {
    for (const { form, status, body } of canaryBodies(token)) {
      for (const failAt of ["header read", "addSheet", "header write", "append", "Run ID read"] as const) {
        const label = `${name} / ${form} / ${failAt}`;
        let lostAppend = false;
        const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
          const url = String(input);
          const method = String(init?.method || "GET").toUpperCase();
          const fail = () => new Response(body, { status });
          if (url.includes(":append")) {
            if (failAt === "append") return fail();
            if (failAt === "Run ID read" && !lostAppend) { lostAppend = true; throw new TypeError("fetch failed (socket hang up)"); }
            return new Response("{}", { status: 200 });
          }
          if (url.includes(":batchUpdate")) return failAt === "addSheet" ? fail() : new Response("{}", { status: 200 });
          if (method === "PUT") return failAt === "header write" ? fail() : new Response("{}", { status: 200 });
          if (url.includes("K2%3AK") || url.includes("K2:K")) return fail();
          if (failAt === "header read") return fail();
          // The tab is missing (addSheet path) or holds a wrong header (header write path).
          if (failAt === "addSheet") return new Response("Unable to parse range: DiscoveryRuns!A1:K1", { status: 400 });
          if (failAt === "header write") return new Response(JSON.stringify({ values: [["Something else"]] }), { status: 200 });
          return new Response(JSON.stringify({ values: [[...DISCOVERY_RUNS_HEADER_ROW]] }), { status: 200 });
        }) as typeof fetch;
        const logs: string[] = [];
        const result = await appendDiscoveryRunRow(SHEET, {
          runId: "r1", runAt: "2026-12-14T07:00:00.000Z", trigger: "scheduled-local", status: "success",
          durationS: 1, companiesSeen: 0, leadsWritten: 0, leadsUpdated: 0, source: "worker", variationKey: "v", error: "",
        } as never, {
          runtimeConfig: { googleAccessToken: token } as never,
          fetchImpl, retryBaseMs: 1,
          log: (event, details) => logs.push(JSON.stringify({ event, ...details })),
        });
        assert.equal(result.ok, false, label);
        assert.match(JSON.stringify(result), /HTTP 400/, `${label}: the status is still reported`);
        assertNoCanary(JSON.stringify(result), token, `${label}: result`);
        for (const line of logs) assertNoCanary(line, token, `${label}: log`);
        cases += 1;
      }
    }
  }
  assert.equal(cases, 3 * 7 * 5);
});

test("R2 B3: a write retry that fails with a canary body leaks it to no response, record, log or GET", async () => {
  for (const [name, token] of Object.entries(R2_CANARIES)) {
    for (const { form, status, body } of canaryBodies(token)) {
      for (const via of ["writer", "thrown"] as const) {
        const label = `${name} / ${form} / ${via}`;
        const stateDir = mkdtempSync(join(tmpdir(), "nightly-r2-retry-"));
        const store = createDiscoveryRunStatusStore(stateDir);
        const runId = nightlyRunId(SHEET, NIGHT);
        store.put({
          runId, status: "write_failed", terminal: true, message: "x", trigger: "scheduled",
          request: { sheetId: SHEET, variationKey: `autopilot-nightly-${NIGHT}`, requestedAt: "2026-12-14T07:00:00.000Z" },
          acceptedAt: "2026-12-14T07:00:00.000Z", updatedAt: "2026-12-14T07:00:00.000Z", warnings: [], sources: [],
          nightly: { night: NIGHT }, selectedLeads: [sheetLead(1)],
          writeResult: {
            sheetId: SHEET, appended: 0, updated: 0, skippedDuplicates: 0, skippedBlacklist: 0, warnings: [],
            writeError: { phase: "append", message: "HTTP 503", httpStatus: 503 },
          },
        } as never);
        const sheet = createFakeSheets({ Pipeline: [HEADER] });
        sheet.hooks.failNext.push({ kind: "values.append", status, body });
        const logs: string[] = [];
        const nightlyRuns = createNightlyRunHandler({
          runMode: "local", webhookSecret: SECRET, readAutopilotToken: () => APP_TOKEN, runStatusStore: store,
          handleDiscovery: async () => { throw new Error("not used"); },
          loadStoredWorkerConfig: async () => ({}) as never, isRunActive: () => false, now: () => new Date(),
        });
        const server = createServer(createWorkerRequestListener({
          runtimeConfig: { runMode: "local", webhookSecret: SECRET, allowedOrigins: [], allowedHosts: [] } as never,
          runStatusStore: store,
          nightlyRuns,
          buildHealthPayload: async () => ({ status: "ok" }),
          retryWrite: async (sheetId: string, selected: NormalizedLead[], googleAccessToken: string) => {
            if (via === "thrown") throw new Error(`upstream said ${jsonEscaped(googleAccessToken)} / ${encodeURIComponent(googleAccessToken)}`);
            return createPipelineWriter({ googleAccessToken } as never, {
              fetchImpl: sheet.fetchImpl, requestScopedGoogleAccessToken: true, retries: 0, retryBaseMs: 1,
            }).write(sheetId, selected);
          },
          handlers: {} as never,
          logEvent: (event: string, details: Record<string, unknown>) => logs.push(JSON.stringify({ event, ...details })),
        } as never));
        await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
        const { port } = server.address() as AddressInfo;
        const consoleCapture = captureConsole();
        try {
          const answer = await fetch(`http://127.0.0.1:${port}/runs/${runId}/retry-write`, {
            method: "POST",
            headers: { "content-type": "application/json", "x-discovery-secret": SECRET },
            body: JSON.stringify({ googleAccessToken: token }),
          });
          assert.equal(answer.status, 503, label);
          assertNoCanary(await answer.text(), token, `${label}: retry response`);
          const legacy = await (await fetch(`http://127.0.0.1:${port}/runs/${runId}`)).text();
          const app = await (await fetch(`http://127.0.0.1:${port}/runs/${runId}`, { headers: { "x-jobbored-autopilot-token": APP_TOKEN } })).json() as Record<string, unknown>;
          assert.equal(app.state, "failed", label);
          assertNoCanary(legacy, token, `${label}: legacy GET`);
          assertNoCanary(JSON.stringify(app), token, `${label}: app GET`);
          for (const text of recordFilesText(stateDir)) assertNoCanary(text, token, `${label}: record`);
          for (const line of [...logs, ...consoleCapture.captured]) assertNoCanary(line, token, `${label}: log`);
        } finally {
          consoleCapture.restore();
          await new Promise<void>((resolve) => server.close(() => resolve()));
          rmSync(stateDir, { recursive: true, force: true });
        }
      }
    }
  }
});

test("R2 B3: redaction covers JSON-escaped, URL-encoded, raw and fragment forms before any clipping", () => {
  for (const token of Object.values(R2_CANARIES)) {
    const text = [
      `raw ${token}`,
      `json ${jsonEscaped(token)}`,
      `json in json ${JSON.stringify(jsonEscaped(token))}`,
      `url ${encodeURIComponent(token)}`,
      `piece ${token.slice(3, 3 + 14)}`,
    ].join(" | ");
    const out = redactCredentials(text, [token]);
    assertNoCanary(out, token, "redactCredentials");
    assert.equal(out.includes("raw [redacted]"), true, out);
  }
  // Text without a credential keeps its encoding.
  const link = "https://example.com/jobs/a%20b";
  assert.equal(redactCredentials(`Possible duplicate: ${link}`, [R2_CANARIES.opaque]), `Possible duplicate: ${link}`);
});

test("R2 B3: a Google error body becomes a structured summary with no provider text", async () => {
  const { summarizeGoogleErrorBody } = await import("../../src/sheets/redact-credentials.ts") as unknown as {
    summarizeGoogleErrorBody(body: string, secrets?: string[]): string;
  };
  assert.equal(
    summarizeGoogleErrorBody(JSON.stringify({ error: { code: 403, status: "PERMISSION_DENIED", message: "The caller does not have permission", errors: [{ reason: "forbidden" }] } })),
    "PERMISSION_DENIED; reason forbidden",
  );
  assert.equal(summarizeGoogleErrorBody(JSON.stringify({ error: "invalid_grant", error_description: "Token has been expired or revoked." })), "reason invalid_grant");
  assert.equal(summarizeGoogleErrorBody("Unable to parse range: Blacklist!A2:A"), "Unable to parse range");
  assert.equal(summarizeGoogleErrorBody("Range exceeds grid limits. Max columns: 26"), "exceeds grid limits");
  assert.equal(summarizeGoogleErrorBody(JSON.stringify({ error: { status: "made up", message: "anything" } })), "");
  assert.equal(summarizeGoogleErrorBody(JSON.stringify({ error: { errors: [{ reason: R2_CANARIES.alnum }] } }), [R2_CANARIES.alnum]), "reason [redacted]");
});

/** A rig whose search runs the real runDiscovery over the real writer and the given fetch. */
async function bootWithLossyWriter(fetchImpl: typeof fetch, leads: NormalizedLead[], retries: number) {
  return boot({
    writerFor: (config) => createPipelineWriter(config as never, {
      fetchImpl, requestScopedGoogleAccessToken: true, retries, retryBaseMs: 1,
    }),
    script: async (ctx) => {
      const writer = ctx.deps.pipelineWriter as { write(sheetId: string, leads: NormalizedLead[]): Promise<PipelineWriteResult> };
      const result = await runDiscoveryWithWriter({ write: (sheetId) => writer.write(sheetId, leads) });
      return { ...result, run: { ...result.run, runId: ctx.runId, trigger: ctx.trigger, request: ctx.request, config: { sheetId: ctx.request.sheetId } } } as never;
    },
  });
}

test("R2 B6: every append attempt failed before commit: no uncertain row, the Sheet and GET agree on zero", async () => {
  const sheet = createFakeSheets({ Pipeline: [HEADER] });
  const neverReaches = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input).includes(":append")) throw new TypeError("fetch failed (connect ECONNREFUSED)");
    return sheet.fetchImpl(input, init);
  }) as typeof fetch;
  for (const retries of [0, 1]) {
    const rig = await bootWithLossyWriter(neverReaches, [sheetLead(1)], retries);
    try {
      const started = await rig.post(nightlyBody({ night: retries ? "2026-12-15" : NIGHT }));
      const runId = String(started.body.runId);
      await rig.waitForTerminal(runId);
      assert.equal(sheet.tabs.get("Pipeline")!.length, 1, "the Sheet has no data row");
      const got = await rig.appGet(`/runs/${runId}`);
      assert.equal(got.body.state, "failed");
      assert.deepEqual(got.body.writtenRows, []);
      assert.equal(got.body.uncertainRows, undefined, `retries=${retries}: no phantom row`);
      assert.equal(got.body.writeUnconfirmed, undefined, "a successful read ruled the row out");
    } finally {
      await rig.close();
    }
  }
});

test("R2 B6: a committed append whose confirming read fails is not claimed; the run says writeUnconfirmed", async () => {
  for (const retries of [0, 1]) {
    const sheet = createFakeSheets({ Pipeline: [HEADER] });
    let dropped = false;
    const lossy = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = String(init?.method || "GET").toUpperCase();
      if (dropped && method === "GET" && url.includes("/values/")) {
        return new Response(JSON.stringify({ error: { code: 503, status: "UNAVAILABLE" } }), { status: 503 });
      }
      const response = await sheet.fetchImpl(input, init);
      if (url.includes(":append") && !dropped) {
        dropped = true;
        throw new TypeError("fetch failed (socket hang up)");
      }
      return response;
    }) as typeof fetch;
    const rig = await bootWithLossyWriter(lossy, [sheetLead(1)], retries);
    try {
      const started = await rig.post(nightlyBody());
      const runId = String(started.body.runId);
      await rig.waitForTerminal(runId);
      assert.equal(sheet.tabs.get("Pipeline")!.length, 2, "the append landed");
      const got = await rig.appGet(`/runs/${runId}`);
      assert.deepEqual(got.body.writtenRows, [], `retries=${retries}`);
      assert.equal(got.body.uncertainRows, undefined, "no read confirmed it");
      assert.equal(got.body.writeUnconfirmed, true, `retries=${retries}: the handoff may be incomplete`);
      assert.equal(got.body.unconfirmedRowCount, 1);
      const legacy = await rig.send(`/runs/${runId}`);
      assert.equal(legacy.body.writeUnconfirmed, undefined, "app-only field");
      assert.equal(legacy.body.unconfirmedRows, undefined, "private");
      assert.equal(JSON.stringify(legacy.body).includes("unconfirmed"), false, "no private field in the legacy shape");
    } finally {
      await rig.close();
    }
  }
});

test("R2 B6: the caller's path holds: append lands, its answer is lost, the retry dedupes, uncertainRows is [X]", async () => {
  for (const retries of [0, 1]) {
    const sheet = createFakeSheets({ Pipeline: [HEADER] });
    let dropped = false;
    const lossy = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const response = await sheet.fetchImpl(input, init);
      if (String(input).includes(":append") && !dropped) {
        dropped = true;
        throw new TypeError("fetch failed (socket hang up)");
      }
      return response;
    }) as typeof fetch;
    const rig = await bootWithLossyWriter(lossy, [sheetLead(1)], retries);
    try {
      const started = await rig.post(nightlyBody());
      const runId = String(started.body.runId);
      await rig.waitForTerminal(runId);
      assert.equal(sheet.tabs.get("Pipeline")!.length, 2, "one row, not appended twice");
      const got = await rig.appGet(`/runs/${runId}`);
      assert.deepEqual(got.body.writtenRows, []);
      const uncertain = got.body.uncertainRows as Array<Record<string, unknown>>;
      assert.equal(uncertain?.length, 1, `retries=${retries}`);
      assert.equal(uncertain[0].link, sheetLead(1).url);
      assert.equal(got.body.writeUnconfirmed, undefined);
    } finally {
      await rig.close();
    }
  }
});

/** A router over an in-memory store holding one failed nightly write, with the given retry. */
async function retryRig(record: Record<string, unknown>, retryWrite: () => Promise<PipelineWriteResult>) {
  const store = createDiscoveryRunStatusStore(":memory:");
  const runId = nightlyRunId(SHEET, NIGHT);
  store.put({
    runId, status: "write_failed", terminal: true, message: "x", trigger: "scheduled",
    request: { sheetId: SHEET, variationKey: `autopilot-nightly-${NIGHT}`, requestedAt: "2026-12-14T07:00:00.000Z" },
    acceptedAt: "2026-12-14T07:00:00.000Z", updatedAt: "2026-12-14T07:00:00.000Z", warnings: [], sources: [],
    nightly: { night: NIGHT }, selectedLeads: [lead(1), lead(2)],
    ...record,
  } as never);
  const server = createServer(createWorkerRequestListener({
    runtimeConfig: { runMode: "local", webhookSecret: SECRET, allowedOrigins: [], allowedHosts: [] } as never,
    runStatusStore: store,
    buildHealthPayload: async () => ({ status: "ok" }),
    retryWrite,
    handlers: {} as never,
    logEvent: () => {},
  } as never));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    store, runId,
    retry: () => fetch(`http://127.0.0.1:${port}/runs/${runId}/retry-write`, {
      method: "POST", headers: { "content-type": "application/json", "x-discovery-secret": SECRET }, body: "{}",
    }),
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

test("R2 B6: a retry that appends an unconfirmed row resolves it; other unconfirmed rows keep the marker", async () => {
  const rig = await retryRig({
    unconfirmedRows: [toRow(1), toRow(2)],
    writeResult: {
      sheetId: SHEET, appended: 0, updated: 0, skippedDuplicates: 0, skippedBlacklist: 0, warnings: [],
      writeError: { phase: "append", message: "HTTP 503", httpStatus: 503 },
    },
  }, async () => ({
    sheetId: SHEET, appended: 1, updated: 0, skippedDuplicates: 1, skippedBlacklist: 0, warnings: [],
    appendedRows: [toRow(1)],
  }));
  try {
    assert.equal((await rig.retry()).status, 200);
    const fields = runStatusContractFields(rig.store.get(rig.runId)!, { includeRows: true });
    assert.deepEqual((fields.writtenRows as Array<{ link: string }>).map((row) => row.link), [toRow(1).link]);
    assert.equal(fields.writeUnconfirmed, true, "row 2 is still unresolved");
    assert.equal(fields.unconfirmedRowCount, 1);
  } finally {
    await rig.close();
  }
});

test("R2 #4: a retry keeps the acknowledged append count above the 200-row cap", async () => {
  const rows = Array.from({ length: 200 }, (_, index) => toRow(index + 1));
  const rig = await retryRig({
    appendedRows: rows,
    writeResult: {
      sheetId: SHEET, appended: 205, updated: 0, skippedDuplicates: 0, skippedBlacklist: 0, warnings: [],
      writeError: { phase: "update", message: "HTTP 503", httpStatus: 503 },
    },
  }, async () => ({ sheetId: SHEET, appended: 0, updated: 1, skippedDuplicates: 0, skippedBlacklist: 0, warnings: [] }));
  try {
    assert.equal(runStatusContractFields(rig.store.get(rig.runId)!, { includeRows: true }).written, 205, "before");
    assert.equal((await rig.retry()).status, 200);
    const fields = runStatusContractFields(rig.store.get(rig.runId)!, { includeRows: true });
    assert.equal(fields.written, 205, "a retry that appended nothing does not lower the count");
    assert.equal((fields.writtenRows as unknown[]).length, 200, "the row copies stay capped");
  } finally {
    await rig.close();
  }
});

test("R2 #3: a 401 on the history Run ID read or the legacy migration keeps its status", async () => {
  const row = {
    runId: "r1", runAt: "2026-12-14T07:00:00.000Z", trigger: "scheduled-local", status: "success",
    durationS: 1, companiesSeen: 0, leadsWritten: 0, leadsUpdated: 0, source: "worker", variationKey: "v", error: "",
  } as never;
  const unauthorized = () => new Response(JSON.stringify({ error: { code: 401, status: "UNAUTHENTICATED" } }), { status: 401 });
  // The append's answer is lost, then the Run ID read is refused.
  const lostThen401 = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes(":append")) throw new TypeError("fetch failed (socket hang up)");
    if (url.includes("K2")) return unauthorized();
    return new Response(JSON.stringify({ values: [[...DISCOVERY_RUNS_HEADER_ROW]] }), { status: 200 });
  }) as typeof fetch;
  const recovered = await appendDiscoveryRunRow(SHEET, row, { runtimeConfig: { googleAccessToken: GOOGLE_TOKEN } as never, fetchImpl: lostThen401, retryBaseMs: 1 });
  assert.equal(recovered.ok, false);
  assert.equal((recovered as { httpStatus?: number }).httpStatus, 401);
  assert.equal((recovered as { credentialRejected?: boolean }).credentialRejected, true);
  // A legacy 10-column tab whose migration read is refused.
  const legacyHeader = DISCOVERY_RUNS_HEADER_ROW.slice(0, 10);
  const migration401 = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes("A1")) return new Response(JSON.stringify({ values: [legacyHeader] }), { status: 200 });
    return unauthorized();
  }) as typeof fetch;
  const migrated = await appendDiscoveryRunRow(SHEET, row, { runtimeConfig: { googleAccessToken: GOOGLE_TOKEN } as never, fetchImpl: migration401, retryBaseMs: 1 });
  assert.equal(migrated.ok, false);
  assert.equal((migrated as { httpStatus?: number }).httpStatus, 401);
  assert.equal((migrated as { credentialRejected?: boolean }).credentialRejected, true);
});

test("R2 #3: POST replay and GET give the same state for a night Google refused; GET adds errorCode", async () => {
  const rig = await boot({
    script: async (ctx) => ({ ...successResult(ctx, { appended: 1 }), historyCredentialRejected: true }),
  });
  try {
    const started = await rig.post(nightlyBody());
    const runId = String(started.body.runId);
    const terminal = await rig.waitForTerminal(runId);
    assert.equal(terminal.status, "completed", "the run itself finished");
    const got = await rig.appGet(`/runs/${runId}`);
    assert.equal(got.body.state, "failed");
    assert.equal(got.body.message, GOOGLE_SIGN_IN_EXPIRED_MESSAGE);
    assert.equal(got.body.errorCode, "google_signin_expired");
    const replay = await rig.post(nightlyBody());
    assert.equal(replay.body.reused, true);
    assert.equal(replay.body.state, got.body.state, "POST replay and GET agree");
    const legacy = await rig.send(`/runs/${runId}`);
    assert.equal(legacy.body.errorCode, undefined, "the legacy shape is unchanged");
  } finally {
    await rig.close();
  }
});

test("a 403 (the account cannot edit the Sheet) is google_sheet_forbidden, not a sign-in problem", () => {
  const base = {
    runId: nightlyRunId(SHEET, NIGHT), status: "write_failed", terminal: true, trigger: "scheduled",
    request: { sheetId: SHEET, variationKey: `autopilot-nightly-${NIGHT}`, requestedAt: "2026-12-14T07:00:00.000Z" },
    acceptedAt: "2026-12-14T07:00:00.000Z", updatedAt: "2026-12-14T07:05:00.000Z", completedAt: "2026-12-14T07:05:00.000Z",
    warnings: [], sources: [], nightly: { night: NIGHT },
  };
  const withError = (httpStatus: number | undefined, message: string) => ({
    ...base, message,
    writeResult: {
      sheetId: SHEET, appended: 0, updated: 0, skippedDuplicates: 0, skippedBlacklist: 0, warnings: [],
      writeError: { message, ...(httpStatus ? { httpStatus } : {}) },
    },
  }) as never;

  // The writer words a 403 as a sign-in problem; the recorded status wins.
  const forbidden = runStatusContractFields(withError(403, "Google sign-in from the dashboard expired. Sign in again."));
  assert.equal(forbidden.state, "failed");
  assert.equal(forbidden.errorCode, "google_sheet_forbidden");
  assert.equal(forbidden.message, GOOGLE_SHEET_FORBIDDEN_MESSAGE);
  assert.equal(isGoogleAccessRejected(withError(403, "x")), true, "still ends the night failed");

  const forbiddenText = runStatusContractFields(withError(undefined, "HTTP 403 - PERMISSION_DENIED; reason forbidden"));
  assert.equal(forbiddenText.errorCode, "google_sheet_forbidden");

  const expired = runStatusContractFields(withError(401, "Google sign-in from the dashboard expired. Sign in again."));
  assert.equal(expired.errorCode, "google_signin_expired");
  assert.equal(expired.message, GOOGLE_SIGN_IN_EXPIRED_MESSAGE);

  const expiredText = runStatusContractFields(withError(undefined, "HTTP 401 - UNAUTHENTICATED"));
  assert.equal(expiredText.errorCode, "google_signin_expired");

  const other = runStatusContractFields(withError(503, "HTTP 503 - UNAVAILABLE"));
  assert.equal(other.errorCode, undefined, "other failures carry no Google code");
});
