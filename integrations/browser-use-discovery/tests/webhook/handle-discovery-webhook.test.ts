import assert from "node:assert/strict";
import { Readable } from "node:stream";
import test from "node:test";

import {
  DISCOVERY_WEBHOOK_EVENT,
  DISCOVERY_WEBHOOK_SCHEMA_VERSION,
} from "../../src/contracts.ts";
import { mergeDiscoveryConfig } from "../../src/config.ts";
import { runDiscovery } from "../../src/run/run-discovery.ts";
import {
  BodyTooLargeError,
  MAX_BODY_BYTES,
  readBody,
} from "../../src/http/body-limit.ts";
import { createDiscoveryMemoryStore } from "../../src/state/discovery-memory-store.ts";
import { createRunDiscoveryMemoryStore } from "../../src/state/run-discovery-memory-store.ts";
import {
  hasValidWebhookSecret,
  formatWebhookAck,
  handleDiscoveryWebhook,
} from "../../src/webhook/handle-discovery-webhook.ts";
import {
  createRunStatusToken,
  hasValidRunStatusToken,
} from "../../src/webhook/run-status-auth.ts";
import { computeSafetyDelayMs } from "../../src/webhook/run-async-lifecycle.ts";
import {
  buildRunningRunStatus,
  createDiscoveryRunStatusStore,
} from "../../src/state/run-status-store.ts";

// Shared header value used in tests that need to bypass auth validation.
// Uses obviously fake placeholder literals that avoid secret-like keywords.
const SHARED_HEADER_VALUE = "shared-proof-xyz789";

function makeRequest(overrides = {}) {
  return {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(overrides.secret ? { "x-discovery-secret": overrides.secret } : {}),
    },
    bodyText: JSON.stringify({
      event: DISCOVERY_WEBHOOK_EVENT,
      schemaVersion: DISCOVERY_WEBHOOK_SCHEMA_VERSION,
      sheetId: "sheet_123",
      variationKey: "var_123",
      requestedAt: "2026-04-09T12:00:00.000Z",
      ...overrides,
    }),
  };
}

function makeRequestWithSecret(secret, overrides = {}) {
  return {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-discovery-secret": secret,
    },
    bodyText: JSON.stringify({
      event: DISCOVERY_WEBHOOK_EVENT,
      schemaVersion: DISCOVERY_WEBHOOK_SCHEMA_VERSION,
      sheetId: "sheet_123",
      variationKey: "var_123",
      requestedAt: "2026-04-09T12:00:00.000Z",
      ...overrides,
    }),
  };
}

function makeDependencies(overrides = {}) {
  const runStatusStore =
    overrides.runStatusStore || createMemoryRunStatusStore();
  return {
    runSynchronously: false,
    asyncPollAfterMs: 2000,
    runStatusPathForRun: (runId) => `/runs/${runId}`,
    runStatusStore,
    runDiscovery: async () => ({
      run: {
        runId: "run_123",
        trigger: "manual",
        request: {
          event: DISCOVERY_WEBHOOK_EVENT,
          schemaVersion: DISCOVERY_WEBHOOK_SCHEMA_VERSION,
          sheetId: "sheet_123",
          variationKey: "var_123",
          requestedAt: "2026-04-09T12:00:00.000Z",
        },
        config: {
          sheetId: "sheet_123",
          mode: "hosted",
          timezone: "UTC",
          companies: [],
          includeKeywords: [],
          excludeKeywords: [],
          targetRoles: [],
          locations: [],
          remotePolicy: "",
          seniority: "",
          maxLeadsPerRun: 25,
          enabledSources: ["greenhouse"],
          schedule: { enabled: false, cron: "" },
          variationKey: "var_123",
          requestedAt: "2026-04-09T12:00:00.000Z",
        },
      },
      lifecycle: {
        runId: "run_123",
        trigger: "manual",
        startedAt: "2026-04-09T12:00:00.000Z",
        completedAt: "2026-04-09T12:00:01.000Z",
        state: "completed",
        companyCount: 0,
        detectionCount: 0,
        listingCount: 0,
        normalizedLeadCount: 0,
      },
      extractionResults: [],
      sourceSummary: [],
      writeResult: {
        sheetId: "sheet_123",
        appended: 0,
        updated: 0,
        skippedDuplicates: 0,
        skippedBlacklist: 0,
        warnings: [],
      },
      warnings: [],
    }),
    runDependencies: {
      runtimeConfig: {
        stateDatabasePath: "",
        workerConfigPath: "",
        browserUseCommand: "",
        googleServiceAccountJson: "",
        googleServiceAccountFile: "",
        googleAccessToken: "oauth-proof-123",
        webhookSecret: "",
        allowedOrigins: [],
        port: 0,
        host: "127.0.0.1",
        runMode: "hosted",
        asyncAckByDefault: true,
        useStructuredExtraction: false,
      },
      sourceAdapterRegistry: {
        adapters: [],
        detectBoards: async () => [],
        collectListings: async () => [],
      },
      pipelineWriter: {
        write: async () => ({
          sheetId: "sheet_123",
          appended: 0,
          updated: 0,
          skippedDuplicates: 0,
          skippedBlacklist: 0,
          warnings: [],
        }),
      },
      loadStoredWorkerConfig: async () => ({
        sheetId: "sheet_123",
        mode: "hosted",
        timezone: "UTC",
        companies: [{ name: "Acme" }],
        includeKeywords: [],
        excludeKeywords: [],
        targetRoles: [],
        locations: [],
        remotePolicy: "",
        seniority: "",
        maxLeadsPerRun: 25,
        enabledSources: ["greenhouse"],
        schedule: { enabled: false, cron: "" },
      }),
      mergeDiscoveryConfig: (stored, request) => ({
        ...stored,
        variationKey: request.variationKey,
        requestedAt: request.requestedAt,
      }),
      now: (() => {
        let index = 0;
        const dates = [
          new Date("2026-04-09T12:00:00.000Z"),
          new Date("2026-04-09T12:00:01.000Z"),
        ];
        return () => dates[Math.min(index++, dates.length - 1)];
      })(),
      // LIFECYCLE-1: runIds are now derived from request identity
      // (sheetId + variationKey + requestedAt) so a redelivery resolves to the
      // original run. This suite is about status transitions, ack shape,
      // logging and the watchdog — not about how the id is minted — so it pins
      // the id through the handler's existing highest-precedence `runId` seam
      // and keeps every assertion below unchanged. Derivation itself is driven
      // end to end in tests/webhook/lifecycle-idempotency.test.ts.
      runId: "run_queued",
      randomId: (prefix) => `${prefix}_queued`,
      ...overrides.runDependencies,
    },
    ...overrides,
  };
}

function createMemoryRunStatusStore() {
  const states = [];
  return {
    states,
    put(payload) {
      states.push(JSON.parse(JSON.stringify(payload)));
    },
    get(runId) {
      for (let index = states.length - 1; index >= 0; index -= 1) {
        if (states[index].runId === runId) return states[index];
      }
      return null;
    },
    close() {},
  };
}

async function waitForRunStatus(runStatusStore, runId, predicate, timeoutMs = 250) {
  const deadline = Date.now() + timeoutMs;
  let state = null;
  while (Date.now() < deadline) {
    state = runStatusStore.get(runId);
    if (predicate(state)) return state;
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  return state;
}

test("handleDiscoveryWebhook validates requests before running", async () => {
  // Set a placeholder secret so auth passes and JSON validation can be tested.
  const dependencies = makeDependencies({
    runDependencies: {
      ...makeDependencies().runDependencies,
      runtimeConfig: {
        ...makeDependencies().runDependencies.runtimeConfig,
        webhookSecret: SHARED_HEADER_VALUE,
      },
    },
  });
  const response = await handleDiscoveryWebhook(
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-discovery-secret": SHARED_HEADER_VALUE,
      },
      bodyText: "not-json",
    },
    dependencies,
  );

  assert.equal(response.status, 400);
  assert.match(response.body, /valid JSON/);
});

test("handleDiscoveryWebhook accepts missing request sheetId when worker config provides one", async () => {
  let preflightSheetId = "__unset__";
  let runDiscoveryCalled = false;
  const dependencies = makeDependencies({
    runDependencies: {
      ...makeDependencies().runDependencies,
      runtimeConfig: {
        ...makeDependencies().runDependencies.runtimeConfig,
        webhookSecret: SHARED_HEADER_VALUE,
        runMode: "local",
      },
      loadStoredWorkerConfig: async (sheetId) => {
        preflightSheetId = sheetId;
        return {
          sheetId: "worker_sheet_456",
          mode: "local",
          timezone: "UTC",
          companies: [{ name: "Acme" }],
          includeKeywords: [],
          excludeKeywords: [],
          targetRoles: [],
          locations: [],
          remotePolicy: "",
          seniority: "",
          maxLeadsPerRun: 25,
          enabledSources: ["greenhouse"],
          schedule: { enabled: false, cron: "" },
        };
      },
    },
    runDiscovery: async () => {
      runDiscoveryCalled = true;
      return {
        run: {
          runId: "run_queued",
          trigger: "manual",
          request: {
            event: DISCOVERY_WEBHOOK_EVENT,
            schemaVersion: DISCOVERY_WEBHOOK_SCHEMA_VERSION,
            sheetId: "",
            variationKey: "var_123",
            requestedAt: "2026-04-09T12:00:00.000Z",
          },
          config: {
            sheetId: "worker_sheet_456",
            mode: "local",
            timezone: "UTC",
            companies: [{ name: "Acme" }],
            includeKeywords: [],
            excludeKeywords: [],
            targetRoles: [],
            locations: [],
            remotePolicy: "",
            seniority: "",
            maxLeadsPerRun: 25,
            enabledSources: ["greenhouse"],
            schedule: { enabled: false, cron: "" },
          },
        },
        lifecycle: {
          state: "running",
          companyCount: 1,
          listingCount: 0,
          normalizedLeadCount: 0,
          rejectionSummary: [],
        },
        extractionResults: [],
        sourceSummary: [],
        writeResult: {
          sheetId: "worker_sheet_456",
          appended: 0,
          updated: 0,
          skippedDuplicates: 0,
          skippedBlacklist: 0,
          warnings: [],
        },
        warnings: [],
      };
    },
  });
  const response = await handleDiscoveryWebhook(
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-discovery-secret": SHARED_HEADER_VALUE,
      },
      bodyText: JSON.stringify({
        event: DISCOVERY_WEBHOOK_EVENT,
        schemaVersion: DISCOVERY_WEBHOOK_SCHEMA_VERSION,
        variationKey: "var_123",
        requestedAt: "2026-04-09T12:00:00.000Z",
      }),
    },
    dependencies,
  );

  assert.equal(response.status, 202);
  assert.equal(preflightSheetId, "");
  assert.equal(runDiscoveryCalled, true);
  const body = JSON.parse(response.body);
  assert.equal(body.ok, true);
  assert.equal(body.kind, "accepted_async");
  assert.equal(body.statusPath, "/runs/run_queued");
  assert.equal(body.pollAfterMs, 2000);
  assert.equal(dependencies.runStatusStore.get("run_queued").status, "running");
});

test("handleDiscoveryWebhook still fails when both request and worker config omit sheetId", async () => {
  const dependencies = makeDependencies({
    runDiscovery: async () => {
      throw new Error("runDiscovery should not be called");
    },
    runDependencies: {
      ...makeDependencies().runDependencies,
      runtimeConfig: {
        ...makeDependencies().runDependencies.runtimeConfig,
        webhookSecret: SHARED_HEADER_VALUE,
      },
    },
  });
  dependencies.runDependencies.loadStoredWorkerConfig = async () => ({
    sheetId: "",
    mode: "hosted",
    timezone: "UTC",
    companies: [{ name: "Acme" }],
    includeKeywords: [],
    excludeKeywords: [],
    targetRoles: [],
    locations: [],
    remotePolicy: "",
    seniority: "",
    maxLeadsPerRun: 25,
    enabledSources: ["greenhouse"],
    schedule: { enabled: false, cron: "" },
  });

  const response = await handleDiscoveryWebhook(
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-discovery-secret": SHARED_HEADER_VALUE,
      },
      bodyText: JSON.stringify({
        event: DISCOVERY_WEBHOOK_EVENT,
        schemaVersion: DISCOVERY_WEBHOOK_SCHEMA_VERSION,
        sheetId: "",
        variationKey: "var_123",
        requestedAt: "2026-04-09T12:00:00.000Z",
      }),
    },
    dependencies,
  );

  assert.equal(response.status, 400);
  const body = JSON.parse(response.body);
  assert.equal(body.ok, false);
  assert.match(body.message, /sheetId is required/i);
  assert.match(body.detail, /worker config/i);
});

test("handleDiscoveryWebhook returns completed_sync when run synchronously", async () => {
  const calls = [];
  const dependencies = makeDependencies({
    runSynchronously: true,
    runDependencies: {
      ...makeDependencies().runDependencies,
      runtimeConfig: {
        ...makeDependencies().runDependencies.runtimeConfig,
        webhookSecret: SHARED_HEADER_VALUE,
      },
    },
    runDiscovery: async (_request, trigger, dependencies) => {
      calls.push({ trigger, runId: dependencies.runId });
      return {
        run: {
          runId: dependencies.runId || "run_123",
          trigger,
          request: {
            event: DISCOVERY_WEBHOOK_EVENT,
            schemaVersion: DISCOVERY_WEBHOOK_SCHEMA_VERSION,
            sheetId: "sheet_123",
            variationKey: "var_123",
            requestedAt: "2026-04-09T12:00:00.000Z",
          },
          config: {
            sheetId: "sheet_123",
            mode: "hosted",
            timezone: "UTC",
            companies: [],
            includeKeywords: [],
            excludeKeywords: [],
            targetRoles: [],
            locations: [],
            remotePolicy: "",
            seniority: "",
            maxLeadsPerRun: 25,
            enabledSources: ["greenhouse"],
            schedule: { enabled: false, cron: "" },
            variationKey: "var_123",
            requestedAt: "2026-04-09T12:00:00.000Z",
          },
        },
        lifecycle: {
          runId: dependencies.runId || "run_123",
          trigger,
          startedAt: "2026-04-09T12:00:00.000Z",
          completedAt: "2026-04-09T12:00:01.000Z",
          state: "completed",
          companyCount: 0,
          detectionCount: 0,
          listingCount: 0,
          normalizedLeadCount: 0,
        },
        extractionResults: [],
        sourceSummary: [],
        writeResult: {
          sheetId: "sheet_123",
          appended: 0,
          updated: 0,
          skippedDuplicates: 0,
          skippedBlacklist: 0,
          warnings: [],
        },
        warnings: [],
      };
    },
  });
  const response = await handleDiscoveryWebhook(
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-discovery-secret": SHARED_HEADER_VALUE,
      },
      bodyText: JSON.stringify({
        event: DISCOVERY_WEBHOOK_EVENT,
        schemaVersion: DISCOVERY_WEBHOOK_SCHEMA_VERSION,
        sheetId: "sheet_123",
        variationKey: "var_123",
        requestedAt: "2026-04-09T12:00:00.000Z",
      }),
    },
    dependencies,
  );

  assert.equal(response.status, 200);
  const body = JSON.parse(response.body);
  assert.equal(body.ok, true);
  assert.equal(body.kind, "completed_sync");
  assert.equal(body.runId, "run_queued");
  assert.match(body.message, /completed/i);
  assert.equal(body.statusPath, "/runs/run_queued");
  assert.equal(body.outcome.status, "completed");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].trigger, "manual");
  assert.equal(calls[0].runId, "run_queued");
  assert.equal(
    dependencies.runStatusStore.get("run_queued").status,
    "completed",
  );
});

test("handleDiscoveryWebhook forwards run-level logs through the request logger", async () => {
  const logged = [];
  const response = await handleDiscoveryWebhook(
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-discovery-secret": SHARED_HEADER_VALUE,
      },
      bodyText: JSON.stringify({
        event: DISCOVERY_WEBHOOK_EVENT,
        schemaVersion: DISCOVERY_WEBHOOK_SCHEMA_VERSION,
        sheetId: "sheet_123",
        variationKey: "var_123",
        requestedAt: "2026-04-09T12:00:00.000Z",
      }),
    },
    makeDependencies({
      runSynchronously: true,
      log: (event, details) => {
        logged.push({ event, details });
      },
      runDependencies: {
        ...makeDependencies().runDependencies,
        runtimeConfig: {
          ...makeDependencies().runDependencies.runtimeConfig,
          webhookSecret: SHARED_HEADER_VALUE,
        },
      },
      runDiscovery: async (_request, trigger, dependencies) => {
        dependencies.log?.("discovery.run.config_resolved", {
          runId: dependencies.runId,
          resolvedSheetId: "sheet_123",
        });
        return {
          run: {
            runId: dependencies.runId || "run_123",
            trigger,
            request: {
              event: DISCOVERY_WEBHOOK_EVENT,
              schemaVersion: DISCOVERY_WEBHOOK_SCHEMA_VERSION,
              sheetId: "sheet_123",
              variationKey: "var_123",
              requestedAt: "2026-04-09T12:00:00.000Z",
            },
            config: {
              sheetId: "sheet_123",
              mode: "hosted",
              timezone: "UTC",
              companies: [],
              includeKeywords: [],
              excludeKeywords: [],
              targetRoles: [],
              locations: [],
              remotePolicy: "",
              seniority: "",
              maxLeadsPerRun: 25,
              enabledSources: ["greenhouse"],
              schedule: { enabled: false, cron: "" },
              variationKey: "var_123",
              requestedAt: "2026-04-09T12:00:00.000Z",
            },
          },
          lifecycle: {
            runId: dependencies.runId || "run_123",
            trigger,
            startedAt: "2026-04-09T12:00:00.000Z",
            completedAt: "2026-04-09T12:00:01.000Z",
            state: "completed",
            companyCount: 0,
            detectionCount: 0,
            listingCount: 0,
            normalizedLeadCount: 0,
          },
          extractionResults: [],
          sourceSummary: [],
          writeResult: {
            sheetId: "sheet_123",
            appended: 0,
            updated: 0,
            skippedDuplicates: 0,
            skippedBlacklist: 0,
            warnings: [],
          },
          warnings: [],
        };
      },
    }),
  );

  assert.equal(response.status, 200);
  assert.ok(
    logged.some(
      (entry) =>
        entry.event === "discovery.run.config_resolved" &&
        entry.details.runId === "run_queued" &&
        entry.details.resolvedSheetId === "sheet_123",
    ),
  );
});

test("handleDiscoveryWebhook returns accepted_async without waiting for the run", async () => {
  let releaseRun;
  const backgroundRun = new Promise((resolve) => {
    releaseRun = resolve;
  });
  const dependencies = makeDependencies({
    runSynchronously: false,
    runDependencies: {
      ...makeDependencies().runDependencies,
      runtimeConfig: {
        ...makeDependencies().runDependencies.runtimeConfig,
        webhookSecret: SHARED_HEADER_VALUE,
      },
    },
    runDiscovery: async (_request, trigger, dependencies) => {
      await backgroundRun;
      return {
        run: {
          runId: dependencies.runId || "run_async",
          trigger,
          request: {
            event: DISCOVERY_WEBHOOK_EVENT,
            schemaVersion: DISCOVERY_WEBHOOK_SCHEMA_VERSION,
            sheetId: "sheet_123",
            variationKey: "var_123",
            requestedAt: "2026-04-09T12:00:00.000Z",
          },
          config: {
            sheetId: "sheet_123",
            mode: "hosted",
            timezone: "UTC",
            companies: [],
            includeKeywords: [],
            excludeKeywords: [],
            targetRoles: [],
            locations: [],
            remotePolicy: "",
            seniority: "",
            maxLeadsPerRun: 25,
            enabledSources: ["greenhouse"],
            schedule: { enabled: false, cron: "" },
            variationKey: "var_123",
            requestedAt: "2026-04-09T12:00:00.000Z",
          },
        },
        lifecycle: {
          runId: dependencies.runId || "run_async",
          trigger,
          startedAt: "2026-04-09T12:00:00.000Z",
          completedAt: "2026-04-09T12:00:01.000Z",
          state: "completed",
          companyCount: 0,
          detectionCount: 0,
          listingCount: 0,
          normalizedLeadCount: 0,
        },
        extractionResults: [],
        sourceSummary: [],
        writeResult: {
          sheetId: "sheet_123",
          appended: 0,
          updated: 0,
          skippedDuplicates: 0,
          skippedBlacklist: 0,
          warnings: [],
        },
        warnings: [],
      };
    },
  });

  const response = await handleDiscoveryWebhook(
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-discovery-secret": SHARED_HEADER_VALUE,
      },
      bodyText: JSON.stringify({
        event: DISCOVERY_WEBHOOK_EVENT,
        schemaVersion: DISCOVERY_WEBHOOK_SCHEMA_VERSION,
        sheetId: "sheet_123",
        variationKey: "var_123",
        requestedAt: "2026-04-09T12:00:00.000Z",
      }),
    },
    dependencies,
  );

  assert.equal(response.status, 202);
  const body = JSON.parse(response.body);
  assert.equal(body.ok, true);
  assert.equal(body.kind, "accepted_async");
  assert.equal(body.runId, "run_queued");
  assert.match(body.message, /queued/i);
  assert.equal(body.statusPath, "/runs/run_queued");
  assert.equal(body.pollAfterMs, 2000);
  assert.equal(dependencies.runStatusStore.get("run_queued").status, "running");

  releaseRun();
  await backgroundRun;
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(
    dependencies.runStatusStore.get("run_queued").status,
    "completed",
  );
});

test("handleDiscoveryWebhook persists failed async outcomes for later inspection", async () => {
  const dependencies = makeDependencies({
    runSynchronously: false,
    runDiscovery: async () => {
      throw new Error("grounded_web was skipped because Gemini is unavailable");
    },
    runDependencies: {
      ...makeDependencies().runDependencies,
      runtimeConfig: {
        ...makeDependencies().runDependencies.runtimeConfig,
        // Set a placeholder secret so the request passes auth validation.
        webhookSecret: "async-proof-xyz",
      },
    },
  });

  const response = await handleDiscoveryWebhook(
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-discovery-secret": "async-proof-xyz",
      },
      bodyText: JSON.stringify({
        event: DISCOVERY_WEBHOOK_EVENT,
        schemaVersion: DISCOVERY_WEBHOOK_SCHEMA_VERSION,
        sheetId: "sheet_123",
        variationKey: "var_123",
        requestedAt: "2026-04-09T12:00:00.000Z",
      }),
    },
    dependencies,
  );

  assert.equal(response.status, 202);
  const body = JSON.parse(response.body);
  assert.equal(body.statusPath, "/runs/run_queued");
  await new Promise((resolve) => setTimeout(resolve, 0));
  const stored = dependencies.runStatusStore.get("run_queued");
  assert.equal(stored.status, "failed");
  assert.match(stored.error, /grounded_web was skipped/i);
});

test("handleDiscoveryWebhook does not let late async success overwrite timeout terminalization", async () => {
  let releaseRun;
  const backgroundRun = new Promise((resolve) => {
    releaseRun = resolve;
  });
  const dependencies = makeDependencies({
    runSynchronously: false,
    maxRunDurationMs: 1,
    runDiscovery: async (_request, trigger, dependencies) => {
      await backgroundRun;
      return {
        run: {
          runId: dependencies.runId || "run_timeout",
          trigger,
          request: {
            event: DISCOVERY_WEBHOOK_EVENT,
            schemaVersion: DISCOVERY_WEBHOOK_SCHEMA_VERSION,
            sheetId: "sheet_123",
            variationKey: "var_123",
            requestedAt: "2026-04-09T12:00:00.000Z",
          },
          config: {
            sheetId: "sheet_123",
            mode: "hosted",
            timezone: "UTC",
            companies: [],
            includeKeywords: [],
            excludeKeywords: [],
            targetRoles: [],
            locations: [],
            remotePolicy: "",
            seniority: "",
            maxLeadsPerRun: 25,
            enabledSources: ["greenhouse"],
            schedule: { enabled: false, cron: "" },
            variationKey: "var_123",
            requestedAt: "2026-04-09T12:00:00.000Z",
          },
        },
        lifecycle: {
          runId: dependencies.runId || "run_timeout",
          trigger,
          startedAt: "2026-04-09T12:00:00.000Z",
          completedAt: "2026-04-09T12:00:01.000Z",
          state: "completed",
          companyCount: 0,
          detectionCount: 0,
          listingCount: 0,
          normalizedLeadCount: 0,
        },
        extractionResults: [],
        sourceSummary: [],
        writeResult: {
          sheetId: "sheet_123",
          appended: 0,
          updated: 0,
          skippedDuplicates: 0,
          skippedBlacklist: 0,
          warnings: [],
        },
        warnings: [],
      };
    },
    runDependencies: {
      ...makeDependencies().runDependencies,
      runtimeConfig: {
        ...makeDependencies().runDependencies.runtimeConfig,
        webhookSecret: SHARED_HEADER_VALUE,
      },
    },
  });

  const response = await handleDiscoveryWebhook(
    makeRequestWithSecret(SHARED_HEADER_VALUE),
    dependencies,
  );

  assert.equal(response.status, 202);
  await new Promise((resolve) => setTimeout(resolve, 10));
  const timedOut = dependencies.runStatusStore.get("run_queued");
  assert.equal(timedOut.status, "partial");
  assert.equal(timedOut.terminal, true);
  assert.match(timedOut.message, /exceeded its maximum duration/i);

  releaseRun();
  await backgroundRun;
  await new Promise((resolve) => setTimeout(resolve, 0));
  const afterLateSuccess = dependencies.runStatusStore.get("run_queued");
  assert.equal(afterLateSuccess.status, "partial");
  assert.match(afterLateSuccess.message, /exceeded its maximum duration/i);
});

test("handleDiscoveryWebhook ignores a late progress checkpoint after timeout terminalization", async () => {
  let releaseRun;
  const backgroundRun = new Promise((resolve) => {
    releaseRun = resolve;
  });
  const defaultRunDiscovery = makeDependencies().runDiscovery;
  const dependencies = makeDependencies({
    runSynchronously: false,
    maxRunDurationMs: 1,
    runDiscovery: async (request, trigger, runDependencies) => {
      await backgroundRun;
      runDependencies.checkpointRunProgress({
        phase: "write",
        sequence: 9,
        checkpointedAt: "2026-04-09T12:00:02.000Z",
      });
      return defaultRunDiscovery(request, trigger, runDependencies);
    },
    runDependencies: {
      ...makeDependencies().runDependencies,
      runtimeConfig: {
        ...makeDependencies().runDependencies.runtimeConfig,
        webhookSecret: SHARED_HEADER_VALUE,
      },
    },
  });

  const response = await handleDiscoveryWebhook(
    makeRequestWithSecret(SHARED_HEADER_VALUE),
    dependencies,
  );

  assert.equal(response.status, 202);
  await new Promise((resolve) => setTimeout(resolve, 10));
  const timedOut = dependencies.runStatusStore.get("run_queued");
  assert.equal(timedOut.status, "partial");
  assert.equal(timedOut.terminal, true);
  const stateCountAfterTimeout = dependencies.runStatusStore.states.length;

  releaseRun();
  await backgroundRun;
  await new Promise((resolve) => setTimeout(resolve, 0));

  const afterLateCheckpoint = dependencies.runStatusStore.get("run_queued");
  assert.equal(afterLateCheckpoint.status, "partial");
  assert.equal(afterLateCheckpoint.progress, undefined);
  assert.equal(
    dependencies.runStatusStore.states.length,
    stateCountAfterTimeout,
  );
});

test("handleDiscoveryWebhook degrades a failed progress checkpoint without rejecting the run", async () => {
  const memoryStore = createMemoryRunStatusStore();
  const events = [];
  const checkpointFailingStore = {
    states: memoryStore.states,
    put(payload) {
      if (payload.progress) {
        throw new Error("run state directory is read-only");
      }
      memoryStore.put(payload);
    },
    get: memoryStore.get,
    close() {},
  };
  const defaultRunDiscovery = makeDependencies().runDiscovery;
  const dependencies = makeDependencies({
    runStatusStore: checkpointFailingStore,
    runDiscovery: async (request, trigger, runDependencies) => {
      runDependencies.checkpointRunProgress({
        phase: "scout",
        sequence: 2,
        checkpointedAt: "2026-04-09T12:00:00.500Z",
      });
      const result = await defaultRunDiscovery(
        request,
        trigger,
        runDependencies,
      );
      return {
        ...result,
        run: {
          ...result.run,
          runId: runDependencies.runId,
        },
      };
    },
    log(event, details) {
      events.push({ event, details });
    },
    runDependencies: {
      ...makeDependencies().runDependencies,
      runtimeConfig: {
        ...makeDependencies().runDependencies.runtimeConfig,
        webhookSecret: SHARED_HEADER_VALUE,
      },
    },
  });

  const response = await handleDiscoveryWebhook(
    makeRequestWithSecret(SHARED_HEADER_VALUE),
    dependencies,
  );
  assert.equal(response.status, 202);
  const completed = await waitForRunStatus(
    checkpointFailingStore,
    "run_queued",
    (status) => status?.terminal === true,
  );

  assert.equal(completed?.status, "completed");
  assert.ok(
    events.some(
      (entry) =>
        entry.event === "discovery.run_status.checkpoint_write_failed" &&
        entry.details.phase === "scout",
    ),
  );
});

test("handleDiscoveryWebhook contains a terminal failure status write error", async () => {
  const memoryStore = createMemoryRunStatusStore();
  const events = [];
  const terminalFailingStore = {
    states: memoryStore.states,
    put(payload) {
      if (payload.status === "failed") {
        throw new Error("run state volume is full");
      }
      memoryStore.put(payload);
    },
    get: memoryStore.get,
    close() {},
  };
  const dependencies = makeDependencies({
    runStatusStore: terminalFailingStore,
    runDiscovery: async () => {
      throw new Error("source failed");
    },
    log(event, details) {
      events.push({ event, details });
    },
    runDependencies: {
      ...makeDependencies().runDependencies,
      runtimeConfig: {
        ...makeDependencies().runDependencies.runtimeConfig,
        webhookSecret: SHARED_HEADER_VALUE,
      },
    },
  });

  const response = await handleDiscoveryWebhook(
    makeRequestWithSecret(SHARED_HEADER_VALUE),
    dependencies,
  );
  assert.equal(response.status, 202);
  await new Promise((resolve) => setTimeout(resolve, 0));

  assert.equal(terminalFailingStore.get("run_queued")?.status, "running");
  assert.ok(
    events.some(
      (entry) =>
        entry.event === "discovery.run_status.terminal_write_failed" &&
        entry.details.status === "failed",
    ),
  );
});

test("handleDiscoveryWebhook contains a watchdog terminal status write error", async () => {
  const memoryStore = createMemoryRunStatusStore();
  const events = [];
  const terminalFailingStore = {
    states: memoryStore.states,
    put(payload) {
      if (payload.status === "partial") {
        throw new Error("run state volume is full");
      }
      memoryStore.put(payload);
    },
    get: memoryStore.get,
    close() {},
  };
  const dependencies = makeDependencies({
    runStatusStore: terminalFailingStore,
    maxRunDurationMs: 1,
    runDiscovery: async () => new Promise(() => {}),
    log(event, details) {
      events.push({ event, details });
    },
    runDependencies: {
      ...makeDependencies().runDependencies,
      runtimeConfig: {
        ...makeDependencies().runDependencies.runtimeConfig,
        webhookSecret: SHARED_HEADER_VALUE,
      },
    },
  });

  const response = await handleDiscoveryWebhook(
    makeRequestWithSecret(SHARED_HEADER_VALUE),
    dependencies,
  );
  assert.equal(response.status, 202);
  await new Promise((resolve) => setTimeout(resolve, 10));

  assert.equal(terminalFailingStore.get("run_queued")?.status, "running");
  assert.ok(
    events.some(
      (entry) =>
        entry.event === "discovery.run_status.terminal_write_failed" &&
        entry.details.status === "partial",
    ),
  );
});

test("VAL-LOOP-CROSS-006: handleDiscoveryWebhook async zero-lead browser_only runs do not fail with canonicalUrl is required", async () => {
  const rawMemoryStore = createDiscoveryMemoryStore(":memory:");

  try {
    const dependencies = makeDependencies({
      runSynchronously: false,
      runDiscovery,
      runDependencies: {
        runtimeConfig: {
          stateDatabasePath: "",
          workerConfigPath: "",
          browserUseCommand: "browser-use",
          geminiApiKey: "test-key",
          geminiModel: "gemini-2.5-flash",
          groundedSearchMaxResultsPerCompany: 6,
          groundedSearchMaxPagesPerCompany: 4,
          googleServiceAccountJson: "",
          googleServiceAccountFile: "",
          googleAccessToken: "oauth-proof-123",
          googleOAuthTokenJson: "",
          googleOAuthTokenFile: "",
          webhookSecret: SHARED_HEADER_VALUE,
          allowedOrigins: [],
          port: 0,
          host: "127.0.0.1",
          runMode: "hosted",
          asyncAckByDefault: true,
          useStructuredExtraction: false,
        },
        discoveryMemoryStore: createRunDiscoveryMemoryStore(rawMemoryStore),
        sourceAdapterRegistry: {
          adapters: [],
          detectBoards: async () => [],
          collectListings: async () => [],
        },
        groundedSearchClient: {
          search: async () => ({
            searchQueries: ["platform engineer remote"],
            candidates: [],
            warnings: [],
          }),
        },
        browserSessionManager: {
          run: async () => {
            throw new Error("browserSessionManager.run should not execute when grounded search returns zero candidates");
          },
        },
        pipelineWriter: {
          write: async () => ({
            sheetId: "sheet_123",
            appended: 0,
            updated: 0,
            skippedDuplicates: 0,
            skippedBlacklist: 0,
            warnings: [],
          }),
        },
        loadStoredWorkerConfig: async () => ({
          sheetId: "sheet_123",
          mode: "hosted",
          timezone: "UTC",
          companies: [],
          includeKeywords: ["typescript"],
          excludeKeywords: [],
          targetRoles: ["Platform Engineer"],
          locations: ["Remote"],
          remotePolicy: "remote",
          seniority: "senior",
          maxLeadsPerRun: 5,
          enabledSources: ["grounded_web"],
          schedule: { enabled: false, cron: "" },
          sourcePreset: "browser_only" as const,
        }),
        mergeDiscoveryConfig,
        now: (() => {
          let index = 0;
          const dates = [
            new Date("2026-04-16T12:00:00.000Z"),
            new Date("2026-04-16T12:00:01.000Z"),
            new Date("2026-04-16T12:00:02.000Z"),
            new Date("2026-04-16T12:00:03.000Z"),
          ];
          return () => dates[Math.min(index++, dates.length - 1)];
        })(),
        // LIFECYCLE-1: this override replaces runDependencies wholesale, so it
        // pins the runId seam itself (see makeDependencies).
        runId: "run_queued",
        randomId: (prefix) => `${prefix}_queued`,
      },
    });

    const response = await handleDiscoveryWebhook(
      makeRequestWithSecret(SHARED_HEADER_VALUE, {
        discoveryProfile: {
          sourcePreset: "browser_only",
          targetRoles: "Platform Engineer",
          keywordsInclude: "typescript",
          locations: "Remote",
          remotePolicy: "remote",
          seniority: "senior",
          maxLeadsPerRun: "5",
        },
      }),
      dependencies,
    );

    assert.equal(response.status, 202, response.body);
    const accepted = JSON.parse(response.body);
    assert.equal(accepted.kind, "accepted_async");
    assert.equal(accepted.statusPath, "/runs/run_queued");

    const stored = await waitForRunStatus(
      dependencies.runStatusStore,
      "run_queued",
      (status) => status?.terminal === true,
    );
    assert.ok(stored, "expected async run status to be persisted");
    assert.equal(stored.status, "empty");
    assert.equal(stored.terminal, true);
    assert.ok(!stored.error, `did not expect terminal error, saw: ${stored.error}`);
    assert.ok(
      JSON.stringify(stored).indexOf("canonicalUrl is required") === -1,
      `terminal payload must not contain canonicalUrl failure: ${JSON.stringify(stored)}`,
    );
    const groundedSource = (stored.sources || []).find((entry) => entry.sourceId === "grounded_web");
    assert.ok(groundedSource, "expected grounded_web source summary in terminal status");
    assert.ok(
      (groundedSource.diagnostics || []).some((diagnostic) =>
        /canonicalurl/i.test(String(diagnostic.context)) &&
          /zero accepted leads/i.test(String(diagnostic.context))
      ),
      `expected canonicalUrl diagnostic in terminal source summary, saw: ${JSON.stringify(groundedSource)}`,
    );
  } finally {
    rawMemoryStore.close();
  }
});

test("VAL-API-011: blank intent + empty companies fails with explicit 400 guidance (not company-required)", async () => {
  // When both intent fields are blank/empty AND companies is empty,
  // the request must fail with explicit 400 guidance about blank intent,
  // NOT a 409 "no target companies" error.
  // This validates VAL-API-011: blank-intent guardrail still fails closed
  // under unrestricted company scope.
  const response = await handleDiscoveryWebhook(
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-discovery-secret": "shared-proof-alpha",
      },
      bodyText: JSON.stringify({
        event: DISCOVERY_WEBHOOK_EVENT,
        schemaVersion: DISCOVERY_WEBHOOK_SCHEMA_VERSION,
        sheetId: "sheet_123",
        variationKey: "var_123",
        requestedAt: "2026-04-09T12:00:00.000Z",
        // No discoveryProfile → blank intent
      }),
    },
    makeDependencies({
      runDiscovery: async () => {
        throw new Error("runDiscovery should not be called");
      },
      runDependencies: {
        loadStoredWorkerConfig: async () => ({
          sheetId: "sheet_123",
          mode: "hosted",
          timezone: "UTC",
          companies: [],
          includeKeywords: [],
          excludeKeywords: [],
          targetRoles: [],
          locations: [],
          remotePolicy: "",
          seniority: "",
          maxLeadsPerRun: 25,
          enabledSources: ["greenhouse"],
          schedule: { enabled: false, cron: "" },
        }),
        runtimeConfig: {
          stateDatabasePath: "",
          workerConfigPath:
            "/Users/emilionunezgarcia/Job-Bored/integrations/browser-use-discovery/state/worker-config.json",
          browserUseCommand: "",
          googleServiceAccountJson: "",
          googleServiceAccountFile: "",
          googleAccessToken: "oauth-proof-123",
          webhookSecret: "shared-proof-alpha",
          allowedOrigins: [],
          port: 0,
          host: "127.0.0.1",
          runMode: "hosted",
          asyncAckByDefault: true,
          useStructuredExtraction: false,
        },
        randomId: (prefix) => `${prefix}_queued`,
      },
    }),
  );

  // Must fail with 400 (blank intent), not 409 (no companies)
  assert.equal(response.status, 400, `Expected 400 for blank intent + empty companies, got ${response.status}: ${response.body}`);
  const body = JSON.parse(response.body);
  assert.equal(body.ok, false);
  // Must mention blank intent, not companies
  assert.match(body.message, /blank|intent/i);
  // Must have actionable guidance
  assert.ok(
    body.remediation || body.detail,
    "Response must include remediation or detail with actionable guidance",
  );
  const guidanceText = `${body.message || ""} ${body.detail || ""} ${body.remediation || ""}`.toLowerCase();
  assert.ok(
    guidanceText.includes("ai sugg") || guidanceText.includes("suggester") || guidanceText.includes("targetroles") || guidanceText.includes("keywords"),
    `Response should mention AI Suggester or intent fields. Got: ${guidanceText}`,
  );
  // Must NOT have run handle
  assert.ok(!body.runId, "Response must not include runId for blank intent");
  assert.ok(!body.statusPath, "Response must not include statusPath for blank intent");
});

test("handleDiscoveryWebhook fails fast when no sheets credential is configured", async () => {
  const response = await handleDiscoveryWebhook(
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-discovery-secret": "shared-proof-bravo",
      },
      bodyText: JSON.stringify({
        event: DISCOVERY_WEBHOOK_EVENT,
        schemaVersion: DISCOVERY_WEBHOOK_SCHEMA_VERSION,
        sheetId: "sheet_123",
        variationKey: "var_123",
        requestedAt: "2026-04-09T12:00:00.000Z",
      }),
    },
    makeDependencies({
      runDiscovery: async () => {
        throw new Error("runDiscovery should not be called");
      },
      runDependencies: {
        loadStoredWorkerConfig: async () => ({
          sheetId: "sheet_123",
          mode: "hosted",
          timezone: "UTC",
          companies: [{ name: "Acme" }],
          includeKeywords: [],
          excludeKeywords: [],
          targetRoles: [],
          locations: [],
          remotePolicy: "",
          seniority: "",
          maxLeadsPerRun: 25,
          enabledSources: ["greenhouse"],
          schedule: { enabled: false, cron: "" },
        }),
        runtimeConfig: {
          stateDatabasePath: "",
          workerConfigPath: "",
          browserUseCommand: "",
          googleServiceAccountJson: "",
          googleServiceAccountFile: "",
          googleAccessToken: "",
          webhookSecret: "shared-proof-bravo",
          allowedOrigins: [],
          port: 0,
          host: "127.0.0.1",
          runMode: "hosted",
          asyncAckByDefault: true,
          useStructuredExtraction: false,
        },
        randomId: (prefix) => `${prefix}_queued`,
      },
    }),
  );

  assert.equal(response.status, 409);
  const body = JSON.parse(response.body);
  assert.equal(body.ok, false);
  assert.match(body.message, /no google sheets credential/i);
  assert.match(body.remediation, /GOOGLE_SERVICE_ACCOUNT_FILE/i);
});

test("formatWebhookAck returns compact JSON", () => {
  assert.equal(
    formatWebhookAck({
      ok: true,
      kind: "accepted_async",
      runId: "run_1",
      message: "Discovery accepted",
    }),
    JSON.stringify({
      ok: true,
      kind: "accepted_async",
      runId: "run_1",
      message: "Discovery accepted",
    }),
  );
});

test("handleDiscoveryWebhook rejects requests when webhook secret is unconfigured", async () => {
  // When no secret is configured, the webhook should fail closed (reject all requests)
  // instead of silently degrading into a permissive open endpoint.
  const dependencies = makeDependencies({
    runDiscovery: async () => {
      throw new Error("runDiscovery should not be called");
    },
    runDependencies: {
      ...makeDependencies().runDependencies,
      runtimeConfig: {
        ...makeDependencies().runDependencies.runtimeConfig,
        webhookSecret: "",
      },
    },
  });

  const response = await handleDiscoveryWebhook(makeRequest(), dependencies);

  assert.equal(response.status, 401);
  const body = JSON.parse(response.body);
  assert.equal(body.ok, false);
  assert.match(body.message, /unauthorized/i);
});

test("handleDiscoveryWebhook accepts requests with a correctly provided webhook secret", async () => {
  // When a secret is configured, requests with the correct x-discovery-secret header pass.
  const dependencies = makeDependencies({
    runDependencies: {
      ...makeDependencies().runDependencies,
      runtimeConfig: {
        ...makeDependencies().runDependencies.runtimeConfig,
        // Use an obviously fake placeholder value that avoids secret-like keywords.
        webhookSecret: "test-webhook-secret",
      },
    },
  });

  const response = await handleDiscoveryWebhook(
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        // Provide the matching secret header value.
        "x-discovery-secret": "test-webhook-secret",
      },
      bodyText: JSON.stringify({
        event: DISCOVERY_WEBHOOK_EVENT,
        schemaVersion: DISCOVERY_WEBHOOK_SCHEMA_VERSION,
        sheetId: "sheet_123",
        variationKey: "var_123",
        requestedAt: "2026-04-09T12:00:00.000Z",
      }),
    },
    dependencies,
  );

  // Should be accepted (async or sync depending on runSynchronous setting).
  assert.ok(
    [200, 202].includes(response.status),
    `Expected 200 or 202, got ${response.status}`,
  );
  const body = JSON.parse(response.body);
  assert.equal(body.ok, true);
});

test("handleDiscoveryWebhook accepts auth probe without running discovery preflight", async () => {
  let loadStoredWorkerConfigCalled = false;
  const dependencies = makeDependencies({
    runDiscovery: async () => {
      throw new Error("runDiscovery should not be called");
    },
    runDependencies: {
      ...makeDependencies().runDependencies,
      runtimeConfig: {
        ...makeDependencies().runDependencies.runtimeConfig,
        webhookSecret: "test-webhook-secret",
      },
      loadStoredWorkerConfig: async () => {
        loadStoredWorkerConfigCalled = true;
        throw new Error("preflight should not run for auth probes");
      },
    },
  });

  const response = await handleDiscoveryWebhook(
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-discovery-secret": "test-webhook-secret",
        "x-discovery-auth-probe": "1",
      },
      bodyText: JSON.stringify({
        event: DISCOVERY_WEBHOOK_EVENT,
        schemaVersion: DISCOVERY_WEBHOOK_SCHEMA_VERSION,
        sheetId: "bootstrap-probe",
        variationKey: "bootstrap-probe-test",
        requestedAt: "2026-04-09T12:00:00.000Z",
      }),
    },
    dependencies,
  );

  assert.equal(response.status, 200);
  const body = JSON.parse(response.body);
  assert.equal(body.ok, true);
  assert.equal(body.probe, "auth");
  assert.equal(loadStoredWorkerConfigCalled, false);
});

test("handleDiscoveryWebhook rejects requests with an incorrect webhook secret", async () => {
  // When a secret is configured, requests with the wrong header value are rejected.
  const dependencies = makeDependencies({
    runDiscovery: async () => {
      throw new Error("runDiscovery should not be called");
    },
    runDependencies: {
      ...makeDependencies().runDependencies,
      runtimeConfig: {
        ...makeDependencies().runDependencies.runtimeConfig,
        webhookSecret: "configured-proof-abc",
      },
    },
  });

  const response = await handleDiscoveryWebhook(
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        // Provide a mismatched secret header value.
        "x-discovery-secret": "wrong-value-def",
      },
      bodyText: JSON.stringify({
        event: DISCOVERY_WEBHOOK_EVENT,
        schemaVersion: DISCOVERY_WEBHOOK_SCHEMA_VERSION,
        sheetId: "sheet_123",
        variationKey: "var_123",
        requestedAt: "2026-04-09T12:00:00.000Z",
      }),
    },
    dependencies,
  );

  assert.equal(response.status, 401);
  const body = JSON.parse(response.body);
  assert.equal(body.ok, false);
  assert.match(body.message, /unauthorized/i);
});

// === per-request googleAccessToken (the dashboard "no hoops" path) ===

test("handleDiscoveryWebhook routes per-request googleAccessToken into the run dependencies", async () => {
  // The dashboard's GIS sign-in token rides on the request body so the worker
  // can write to Sheets without holding any persistent credential.
  let observedRuntimeConfig = null;
  let factoryCalledWith = null;
  const customWriter = {
    write: async () => ({
      sheetId: "sheet_123",
      appended: 1,
      updated: 0,
      skippedDuplicates: 0,
      skippedBlacklist: 0,
      warnings: [],
    }),
  };

  const baseDeps = makeDependencies({
    runSynchronously: true,
    runDependencies: {
      ...makeDependencies().runDependencies,
      runtimeConfig: {
        ...makeDependencies().runDependencies.runtimeConfig,
        webhookSecret: SHARED_HEADER_VALUE,
        // No env credential at all — proves the request token is the only
        // way the run could possibly authenticate.
        googleAccessToken: "",
      },
    },
    runDiscovery: async (request, _trigger, deps) => {
      observedRuntimeConfig = deps.runtimeConfig;
      return {
        run: {
          runId: "run_per_request",
          trigger: "manual",
          request,
          config: {
            sheetId: "sheet_123",
            mode: "hosted",
            timezone: "UTC",
            companies: [],
            includeKeywords: [],
            excludeKeywords: [],
            targetRoles: [],
            locations: [],
            remotePolicy: "",
            seniority: "",
            maxLeadsPerRun: 25,
            enabledSources: ["greenhouse"],
            schedule: { enabled: false, cron: "" },
            variationKey: "var_123",
            requestedAt: "2026-04-09T12:00:00.000Z",
          },
        },
        lifecycle: {
          runId: "run_per_request",
          trigger: "manual",
          startedAt: "2026-04-09T12:00:00.000Z",
          completedAt: "2026-04-09T12:00:01.000Z",
          state: "completed",
          companyCount: 0,
          detectionCount: 0,
          listingCount: 0,
          normalizedLeadCount: 0,
        },
        extractionResults: [],
        sourceSummary: [],
        writeResult: {
          sheetId: "sheet_123",
          appended: 1,
          updated: 0,
          skippedDuplicates: 0,
          skippedBlacklist: 0,
          warnings: [],
        },
        warnings: [],
      };
    },
  });

  const response = await handleDiscoveryWebhook(
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-discovery-secret": SHARED_HEADER_VALUE,
      },
      bodyText: JSON.stringify({
        event: DISCOVERY_WEBHOOK_EVENT,
        schemaVersion: DISCOVERY_WEBHOOK_SCHEMA_VERSION,
        sheetId: "sheet_123",
        variationKey: "var_123",
        requestedAt: "2026-04-09T12:00:00.000Z",
        googleAccessToken: "test-access-token-dashboard-gis",
      }),
    },
    {
      ...baseDeps,
      createPipelineWriterForRequest(runtimeConfigOverride) {
        factoryCalledWith = runtimeConfigOverride;
        return customWriter;
      },
    },
  );

  assert.equal(response.status, 200, response.body);
  const body = JSON.parse(response.body);
  assert.equal(body.ok, true);
  assert.equal(body.kind, "completed_sync");
  assert.ok(observedRuntimeConfig, "runDiscovery should have been called");
  assert.equal(
    observedRuntimeConfig.googleAccessToken,
    "test-access-token-dashboard-gis",
    "per-request token must override runtimeConfig.googleAccessToken for the run",
  );
  assert.ok(
    factoryCalledWith,
    "createPipelineWriterForRequest should be called when token present",
  );
  assert.equal(
    factoryCalledWith.googleAccessToken,
    "test-access-token-dashboard-gis",
  );
});

test("handleDiscoveryWebhook routes per-request googleAccessToken into DiscoveryRuns logger", async () => {
  const scopedCalls: Array<{ sheetId: string }> = [];
  const scopedLogger = {
    append: async (sheetId: string) => {
      scopedCalls.push({ sheetId });
      return { ok: true, created: false };
    },
  };
  let loggerFactoryConfig = null;
  let observedLogger = null;
  const dependencies = makeDependencies({
    runSynchronously: true,
    runDependencies: {
      ...makeDependencies().runDependencies,
      runtimeConfig: {
        ...makeDependencies().runDependencies.runtimeConfig,
        webhookSecret: SHARED_HEADER_VALUE,
        googleAccessToken: "",
      },
      discoveryRunsLogger: {
        append: async () => ({ ok: false, reason: "base logger should not be used" }),
      },
    },
    runDiscovery: async (_request, _trigger, deps) => {
      observedLogger = deps.discoveryRunsLogger;
      return {
        run: {
          runId: "run_logger",
          trigger: "manual",
          request: {
            event: DISCOVERY_WEBHOOK_EVENT,
            schemaVersion: DISCOVERY_WEBHOOK_SCHEMA_VERSION,
            sheetId: "sheet_123",
            variationKey: "var_123",
            requestedAt: "2026-04-09T12:00:00.000Z",
          },
          config: {
            sheetId: "sheet_123",
            mode: "hosted",
            timezone: "UTC",
            companies: [],
            includeKeywords: [],
            excludeKeywords: [],
            targetRoles: [],
            locations: [],
            remotePolicy: "",
            seniority: "",
            maxLeadsPerRun: 25,
            enabledSources: ["greenhouse"],
            schedule: { enabled: false, cron: "" },
            variationKey: "var_123",
            requestedAt: "2026-04-09T12:00:00.000Z",
          },
        },
        lifecycle: {
          runId: "run_logger",
          trigger: "manual",
          startedAt: "2026-04-09T12:00:00.000Z",
          completedAt: "2026-04-09T12:00:01.000Z",
          state: "completed",
          companyCount: 0,
          detectionCount: 0,
          listingCount: 0,
          normalizedLeadCount: 0,
        },
        extractionResults: [],
        sourceSummary: [],
        writeResult: {
          sheetId: "sheet_123",
          appended: 0,
          updated: 0,
          skippedDuplicates: 0,
          skippedBlacklist: 0,
          warnings: [],
        },
        warnings: [],
      };
    },
  });

  const response = await handleDiscoveryWebhook(
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-discovery-secret": SHARED_HEADER_VALUE,
      },
      bodyText: JSON.stringify({
        event: DISCOVERY_WEBHOOK_EVENT,
        schemaVersion: DISCOVERY_WEBHOOK_SCHEMA_VERSION,
        sheetId: "sheet_123",
        variationKey: "var_123",
        requestedAt: "2026-04-09T12:00:00.000Z",
        googleAccessToken: "test-access-token-for-runs-log",
      }),
    },
    {
      ...dependencies,
      createPipelineWriterForRequest(runtimeConfigOverride) {
        return dependencies.runDependencies.pipelineWriter;
      },
      createDiscoveryRunsLoggerForRequest(runtimeConfigOverride) {
        loggerFactoryConfig = runtimeConfigOverride;
        return scopedLogger;
      },
    },
  );

  assert.equal(response.status, 200, response.body);
  assert.equal(loggerFactoryConfig.googleAccessToken, "test-access-token-for-runs-log");
  assert.equal(typeof observedLogger?.append, "function");
  await observedLogger.append("sheet_123", {
    runAt: "2026-04-09T12:00:01.000Z",
    trigger: "manual",
    status: "success",
    durationS: 1,
    companiesSeen: 0,
    leadsWritten: 0,
    leadsUpdated: 0,
    source: "worker@test",
    variationKey: "var_123",
    error: "",
  });
  assert.deepEqual(scopedCalls, [{ sheetId: "sheet_123" }]);
});

test("handleDiscoveryWebhook can include a backward-compatible status token in statusPath", async () => {
  const response = await handleDiscoveryWebhook(
    makeRequestWithSecret(SHARED_HEADER_VALUE),
    makeDependencies({
      includeRunStatusToken: true,
      runDependencies: {
        ...makeDependencies().runDependencies,
        runtimeConfig: {
          ...makeDependencies().runDependencies.runtimeConfig,
          webhookSecret: SHARED_HEADER_VALUE,
        },
      },
    }),
  );

  assert.equal(response.status, 202, response.body);
  const body = JSON.parse(response.body);
  const url = new URL(body.statusPath, "http://worker.local");
  assert.equal(url.pathname, "/runs/run_queued");
  assert.ok(url.searchParams.get("statusToken"));
  assert.equal(
    hasValidRunStatusToken({
      webhookSecret: SHARED_HEADER_VALUE,
      runId: "run_queued",
      providedToken: url.searchParams.get("statusToken"),
    }),
    true,
  );
});

test("handleDiscoveryWebhook strips googleAccessToken from the request before runDiscovery sees it", async () => {
  // Defense in depth: even though the persistence helpers project specific
  // fields, we don't want the run pipeline (logs, run.request copies, etc.)
  // to be carrying a live OAuth token around.
  let observedRequest = null;
  const dependencies = makeDependencies({
    runSynchronously: true,
    runDependencies: {
      ...makeDependencies().runDependencies,
      runtimeConfig: {
        ...makeDependencies().runDependencies.runtimeConfig,
        webhookSecret: SHARED_HEADER_VALUE,
      },
    },
    runDiscovery: async (request, _trigger, _deps) => {
      observedRequest = request;
      return {
        run: {
          runId: "run_strip",
          trigger: "manual",
          request,
          config: {
            sheetId: "sheet_123",
            mode: "hosted",
            timezone: "UTC",
            companies: [],
            includeKeywords: [],
            excludeKeywords: [],
            targetRoles: [],
            locations: [],
            remotePolicy: "",
            seniority: "",
            maxLeadsPerRun: 25,
            enabledSources: ["greenhouse"],
            schedule: { enabled: false, cron: "" },
            variationKey: "var_123",
            requestedAt: "2026-04-09T12:00:00.000Z",
          },
        },
        lifecycle: {
          runId: "run_strip",
          trigger: "manual",
          startedAt: "2026-04-09T12:00:00.000Z",
          completedAt: "2026-04-09T12:00:01.000Z",
          state: "completed",
          companyCount: 0,
          detectionCount: 0,
          listingCount: 0,
          normalizedLeadCount: 0,
        },
        extractionResults: [],
        sourceSummary: [],
        writeResult: {
          sheetId: "sheet_123",
          appended: 0,
          updated: 0,
          skippedDuplicates: 0,
          skippedBlacklist: 0,
          warnings: [],
        },
        warnings: [],
      };
    },
  });

  const response = await handleDiscoveryWebhook(
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-discovery-secret": SHARED_HEADER_VALUE,
      },
      bodyText: JSON.stringify({
        event: DISCOVERY_WEBHOOK_EVENT,
        schemaVersion: DISCOVERY_WEBHOOK_SCHEMA_VERSION,
        sheetId: "sheet_123",
        variationKey: "var_123",
        requestedAt: "2026-04-09T12:00:00.000Z",
        googleAccessToken: "test-access-token-must-be-stripped",
      }),
    },
    {
      ...dependencies,
      createPipelineWriterForRequest(runtimeConfigOverride) {
        // Need a writer for this branch even though we don't use it directly.
        return dependencies.runDependencies.pipelineWriter;
      },
    },
  );

  assert.equal(response.status, 200, response.body);
  assert.ok(observedRequest, "runDiscovery should have been called");
  assert.equal(
    observedRequest.googleAccessToken,
    undefined,
    "googleAccessToken must be stripped from the request before runDiscovery sees it",
  );
  // Verify the rest of the request still flows through.
  assert.equal(observedRequest.sheetId, "sheet_123");
  assert.equal(observedRequest.variationKey, "var_123");
});

test("handleDiscoveryWebhook keeps googleAccessToken out of persisted run-status payloads", async () => {
  // The run-status store is on disk in real deployments. A leaked OAuth
  // token there is the kind of thing that costs people their accounts.
  const runStatusStore = createMemoryRunStatusStore();
  const dependencies = makeDependencies({
    runSynchronously: true,
    runStatusStore,
    runDependencies: {
      ...makeDependencies().runDependencies,
      runtimeConfig: {
        ...makeDependencies().runDependencies.runtimeConfig,
        webhookSecret: SHARED_HEADER_VALUE,
      },
    },
  });

  const response = await handleDiscoveryWebhook(
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-discovery-secret": SHARED_HEADER_VALUE,
      },
      bodyText: JSON.stringify({
        event: DISCOVERY_WEBHOOK_EVENT,
        schemaVersion: DISCOVERY_WEBHOOK_SCHEMA_VERSION,
        sheetId: "sheet_123",
        variationKey: "var_123",
        requestedAt: "2026-04-09T12:00:00.000Z",
        googleAccessToken: "test-access-token-never-persist",
      }),
    },
    {
      ...dependencies,
      createPipelineWriterForRequest(runtimeConfigOverride) {
        return dependencies.runDependencies.pipelineWriter;
      },
    },
  );

  assert.equal(response.status, 200, response.body);
  assert.ok(
    runStatusStore.states.length > 0,
    "store should have at least one entry",
  );
  for (const state of runStatusStore.states) {
    const serialized = JSON.stringify(state);
    assert.ok(
      !serialized.includes("test-access-token-never-persist"),
      `persisted state must not contain the token. Found in: ${serialized}`,
    );
  }
});

test("handleDiscoveryWebhook rejects non-string googleAccessToken", async () => {
  const dependencies = makeDependencies({
    runDependencies: {
      ...makeDependencies().runDependencies,
      runtimeConfig: {
        ...makeDependencies().runDependencies.runtimeConfig,
        webhookSecret: SHARED_HEADER_VALUE,
      },
    },
    runDiscovery: async () => {
      throw new Error("runDiscovery should not be called");
    },
  });

  const response = await handleDiscoveryWebhook(
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-discovery-secret": SHARED_HEADER_VALUE,
      },
      bodyText: JSON.stringify({
        event: DISCOVERY_WEBHOOK_EVENT,
        schemaVersion: DISCOVERY_WEBHOOK_SCHEMA_VERSION,
        sheetId: "sheet_123",
        variationKey: "var_123",
        requestedAt: "2026-04-09T12:00:00.000Z",
        googleAccessToken: { not: "a string" },
      }),
    },
    dependencies,
  );

  assert.equal(response.status, 400);
  const body = JSON.parse(response.body);
  assert.match(body.message, /googleAccessToken/);
});

test("handleDiscoveryWebhook rejects non-array companyAllowlist", async () => {
  const dependencies = makeDependencies({
    runDiscovery: async () => {
      throw new Error("runDiscovery should not be called");
    },
    runDependencies: {
      ...makeDependencies().runDependencies,
      runtimeConfig: {
        ...makeDependencies().runDependencies.runtimeConfig,
        webhookSecret: SHARED_HEADER_VALUE,
      },
    },
  });

  const response = await handleDiscoveryWebhook(
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-discovery-secret": SHARED_HEADER_VALUE,
      },
      bodyText: JSON.stringify({
        event: DISCOVERY_WEBHOOK_EVENT,
        schemaVersion: DISCOVERY_WEBHOOK_SCHEMA_VERSION,
        sheetId: "sheet_123",
        variationKey: "var_123",
        requestedAt: "2026-04-09T12:00:00.000Z",
        companyAllowlist: 42,
      }),
    },
    dependencies,
  );

  assert.equal(response.status, 400);
  const body = JSON.parse(response.body);
  assert.match(body.message, /companyAllowlist/);
  assert.match(body.message, /array/i);
});

test("handleDiscoveryWebhook rejects companyAllowlist with non-string entries", async () => {
  const dependencies = makeDependencies({
    runDiscovery: async () => {
      throw new Error("runDiscovery should not be called");
    },
    runDependencies: {
      ...makeDependencies().runDependencies,
      runtimeConfig: {
        ...makeDependencies().runDependencies.runtimeConfig,
        webhookSecret: SHARED_HEADER_VALUE,
      },
    },
  });

  const response = await handleDiscoveryWebhook(
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-discovery-secret": SHARED_HEADER_VALUE,
      },
      bodyText: JSON.stringify({
        event: DISCOVERY_WEBHOOK_EVENT,
        schemaVersion: DISCOVERY_WEBHOOK_SCHEMA_VERSION,
        sheetId: "sheet_123",
        variationKey: "var_123",
        requestedAt: "2026-04-09T12:00:00.000Z",
        companyAllowlist: ["a", 42],
      }),
    },
    dependencies,
  );

  assert.equal(response.status, 400);
  const body = JSON.parse(response.body);
  assert.match(body.message, /companyAllowlist\[1\]/);
  assert.match(body.message, /string/i);
});

test("handleDiscoveryWebhook rejects companyAllowlist with more than 500 entries", async () => {
  const dependencies = makeDependencies({
    runDiscovery: async () => {
      throw new Error("runDiscovery should not be called");
    },
    runDependencies: {
      ...makeDependencies().runDependencies,
      runtimeConfig: {
        ...makeDependencies().runDependencies.runtimeConfig,
        webhookSecret: SHARED_HEADER_VALUE,
      },
    },
  });

  const response = await handleDiscoveryWebhook(
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-discovery-secret": SHARED_HEADER_VALUE,
      },
      bodyText: JSON.stringify({
        event: DISCOVERY_WEBHOOK_EVENT,
        schemaVersion: DISCOVERY_WEBHOOK_SCHEMA_VERSION,
        sheetId: "sheet_123",
        variationKey: "var_123",
        requestedAt: "2026-04-09T12:00:00.000Z",
        companyAllowlist: Array.from({ length: 501 }, (_, index) => `company-${index}`),
      }),
    },
    dependencies,
  );

  assert.equal(response.status, 400);
  const body = JSON.parse(response.body);
  assert.match(body.message, /companyAllowlist/);
  assert.match(body.message, /500/);
});

test("handleDiscoveryWebhook still works without googleAccessToken (env credential path)", async () => {
  // Backwards-compat: when no per-request token, the existing env credential
  // path must still work and createPipelineWriterForRequest must NOT be called.
  let factoryCallCount = 0;
  const dependencies = makeDependencies({
    runSynchronously: true,
    runDependencies: {
      ...makeDependencies().runDependencies,
      runtimeConfig: {
        ...makeDependencies().runDependencies.runtimeConfig,
        webhookSecret: SHARED_HEADER_VALUE,
        googleAccessToken: "env-token-abc",
      },
    },
  });

  const response = await handleDiscoveryWebhook(
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-discovery-secret": SHARED_HEADER_VALUE,
      },
      bodyText: JSON.stringify({
        event: DISCOVERY_WEBHOOK_EVENT,
        schemaVersion: DISCOVERY_WEBHOOK_SCHEMA_VERSION,
        sheetId: "sheet_123",
        variationKey: "var_123",
        requestedAt: "2026-04-09T12:00:00.000Z",
        // no googleAccessToken
      }),
    },
    {
      ...dependencies,
      createPipelineWriterForRequest() {
        factoryCallCount += 1;
        return dependencies.runDependencies.pipelineWriter;
      },
    },
  );

  assert.equal(response.status, 200, response.body);
  assert.equal(
    factoryCallCount,
    0,
    "the per-request writer factory must not be called when no token is in the body",
  );
});

// === sourcePreset validation (VAL-API-001, VAL-API-002) ===

test("handleDiscoveryWebhook accepts valid sourcePreset values in discoveryProfile", async () => {
  for (const preset of ["browser_only", "ats_only", "browser_plus_ats"]) {
    const dependencies = makeDependencies({
      runDependencies: {
        ...makeDependencies().runDependencies,
        runtimeConfig: {
          ...makeDependencies().runDependencies.runtimeConfig,
          webhookSecret: SHARED_HEADER_VALUE,
        },
      },
    });
    const response = await handleDiscoveryWebhook(
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-discovery-secret": SHARED_HEADER_VALUE,
        },
        bodyText: JSON.stringify({
          event: DISCOVERY_WEBHOOK_EVENT,
          schemaVersion: DISCOVERY_WEBHOOK_SCHEMA_VERSION,
          sheetId: "sheet_123",
          variationKey: "var_123",
          requestedAt: "2026-04-09T12:00:00.000Z",
          discoveryProfile: {
            sourcePreset: preset,
            targetRoles: "Senior Engineer", // required intent field
          },
        }),
      },
      dependencies,
    );
    assert.ok(
      [200, 202].includes(response.status),
      `Expected 200 or 202 for preset "${preset}", got ${response.status}: ${response.body}`,
    );
  }
});

test("handleDiscoveryWebhook rejects invalid sourcePreset enum value with 400", async () => {
  const dependencies = makeDependencies({
    runDiscovery: async () => {
      throw new Error("runDiscovery should not be called");
    },
    runDependencies: {
      ...makeDependencies().runDependencies,
      runtimeConfig: {
        ...makeDependencies().runDependencies.runtimeConfig,
        webhookSecret: SHARED_HEADER_VALUE,
      },
    },
  });

  const response = await handleDiscoveryWebhook(
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-discovery-secret": SHARED_HEADER_VALUE,
      },
      bodyText: JSON.stringify({
        event: DISCOVERY_WEBHOOK_EVENT,
        schemaVersion: DISCOVERY_WEBHOOK_SCHEMA_VERSION,
        sheetId: "sheet_123",
        variationKey: "var_123",
        requestedAt: "2026-04-09T12:00:00.000Z",
        discoveryProfile: { sourcePreset: "invalid_preset" },
      }),
    },
    dependencies,
  );

  assert.equal(response.status, 400);
  const body = JSON.parse(response.body);
  assert.equal(body.ok, false);
  assert.match(body.message, /sourcePreset/);
  assert.match(body.message, /browser_only.*ats_only.*browser_plus_ats/);
  assert.match(body.message, /invalid_preset/);
});

test("handleDiscoveryWebhook rejects non-string sourcePreset with 400", async () => {
  const dependencies = makeDependencies({
    runDiscovery: async () => {
      throw new Error("runDiscovery should not be called");
    },
    runDependencies: {
      ...makeDependencies().runDependencies,
      runtimeConfig: {
        ...makeDependencies().runDependencies.runtimeConfig,
        webhookSecret: SHARED_HEADER_VALUE,
      },
    },
  });

  const response = await handleDiscoveryWebhook(
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-discovery-secret": SHARED_HEADER_VALUE,
      },
      bodyText: JSON.stringify({
        event: DISCOVERY_WEBHOOK_EVENT,
        schemaVersion: DISCOVERY_WEBHOOK_SCHEMA_VERSION,
        sheetId: "sheet_123",
        variationKey: "var_123",
        requestedAt: "2026-04-09T12:00:00.000Z",
        discoveryProfile: { sourcePreset: 42 },
      }),
    },
    dependencies,
  );

  assert.equal(response.status, 400);
  const body = JSON.parse(response.body);
  assert.equal(body.ok, false);
  assert.match(body.message, /sourcePreset.*string/i);
});

test("handleDiscoveryWebhook rejects contradictory sourcePreset and enabledSources in discoveryProfile", async () => {
  const dependencies = makeDependencies({
    runDiscovery: async () => {
      throw new Error("runDiscovery should not be called");
    },
    runDependencies: {
      ...makeDependencies().runDependencies,
      runtimeConfig: {
        ...makeDependencies().runDependencies.runtimeConfig,
        webhookSecret: SHARED_HEADER_VALUE,
      },
    },
  });

  const response = await handleDiscoveryWebhook(
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-discovery-secret": SHARED_HEADER_VALUE,
      },
      bodyText: JSON.stringify({
        event: DISCOVERY_WEBHOOK_EVENT,
        schemaVersion: DISCOVERY_WEBHOOK_SCHEMA_VERSION,
        sheetId: "sheet_123",
        variationKey: "var_123",
        requestedAt: "2026-04-09T12:00:00.000Z",
        discoveryProfile: {
          sourcePreset: "browser_only",
          enabledSources: ["greenhouse"],
        },
      }),
    },
    dependencies,
  );

  assert.equal(response.status, 400);
  const body = JSON.parse(response.body);
  assert.equal(body.ok, false);
  assert.match(body.message, /mutually exclusive/i);
});

test("handleDiscoveryWebhook rejects unsupported event with explicit 400 message", async () => {
  const dependencies = makeDependencies({
    runDiscovery: async () => {
      throw new Error("runDiscovery should not be called");
    },
    runDependencies: {
      ...makeDependencies().runDependencies,
      runtimeConfig: {
        ...makeDependencies().runDependencies.runtimeConfig,
        webhookSecret: SHARED_HEADER_VALUE,
      },
    },
  });

  const response = await handleDiscoveryWebhook(
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-discovery-secret": SHARED_HEADER_VALUE,
      },
      bodyText: JSON.stringify({
        event: "unknown.event",
        schemaVersion: DISCOVERY_WEBHOOK_SCHEMA_VERSION,
        sheetId: "sheet_123",
        variationKey: "var_123",
        requestedAt: "2026-04-09T12:00:00.000Z",
      }),
    },
    dependencies,
  );

  assert.equal(response.status, 400);
  const body = JSON.parse(response.body);
  assert.equal(body.ok, false);
  assert.match(body.message, /event.*command-center\.discovery/);
});

test("handleDiscoveryWebhook rejects unsupported schemaVersion with explicit 400 message", async () => {
  const dependencies = makeDependencies({
    runDiscovery: async () => {
      throw new Error("runDiscovery should not be called");
    },
    runDependencies: {
      ...makeDependencies().runDependencies,
      runtimeConfig: {
        ...makeDependencies().runDependencies.runtimeConfig,
        webhookSecret: SHARED_HEADER_VALUE,
      },
    },
  });

  const response = await handleDiscoveryWebhook(
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-discovery-secret": SHARED_HEADER_VALUE,
      },
      bodyText: JSON.stringify({
        event: DISCOVERY_WEBHOOK_EVENT,
        schemaVersion: 99,
        sheetId: "sheet_123",
        variationKey: "var_123",
        requestedAt: "2026-04-09T12:00:00.000Z",
      }),
    },
    dependencies,
  );

  assert.equal(response.status, 400);
  const body = JSON.parse(response.body);
  assert.equal(body.ok, false);
  assert.match(body.message, /schemaVersion.*1/);
});

test("handleDiscoveryWebhook rejects invalid requestedAt with explicit 400 message", async () => {
  const dependencies = makeDependencies({
    runDiscovery: async () => {
      throw new Error("runDiscovery should not be called");
    },
    runDependencies: {
      ...makeDependencies().runDependencies,
      runtimeConfig: {
        ...makeDependencies().runDependencies.runtimeConfig,
        webhookSecret: SHARED_HEADER_VALUE,
      },
    },
  });

  const response = await handleDiscoveryWebhook(
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-discovery-secret": SHARED_HEADER_VALUE,
      },
      bodyText: JSON.stringify({
        event: DISCOVERY_WEBHOOK_EVENT,
        schemaVersion: DISCOVERY_WEBHOOK_SCHEMA_VERSION,
        sheetId: "sheet_123",
        variationKey: "var_123",
        requestedAt: "not-a-date",
      }),
    },
    dependencies,
  );

  assert.equal(response.status, 400);
  const body = JSON.parse(response.body);
  assert.equal(body.ok, false);
  assert.match(body.message, /requestedAt.*ISO timestamp/);
});

test("handleDiscoveryWebhook rejects array-typed discoveryProfile with 400", async () => {
  const dependencies = makeDependencies({
    runDiscovery: async () => {
      throw new Error("runDiscovery should not be called");
    },
    runDependencies: {
      ...makeDependencies().runDependencies,
      runtimeConfig: {
        ...makeDependencies().runDependencies.runtimeConfig,
        webhookSecret: SHARED_HEADER_VALUE,
      },
    },
  });

  const response = await handleDiscoveryWebhook(
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-discovery-secret": SHARED_HEADER_VALUE,
      },
      bodyText: JSON.stringify({
        event: DISCOVERY_WEBHOOK_EVENT,
        schemaVersion: DISCOVERY_WEBHOOK_SCHEMA_VERSION,
        sheetId: "sheet_123",
        variationKey: "var_123",
        requestedAt: "2026-04-09T12:00:00.000Z",
        discoveryProfile: [{ sourcePreset: "browser_only" }],
      }),
    },
    dependencies,
  );

  assert.equal(response.status, 400);
  const body = JSON.parse(response.body);
  assert.equal(body.ok, false);
  assert.match(body.message, /discoveryProfile.*object/);
});

// === sheetId boundary by mode (VAL-API-007) ===

test("handleDiscoveryWebhook rejects missing sheetId in hosted mode with explicit error", async () => {
  const dependencies = makeDependencies({
    runDiscovery: async () => {
      throw new Error("runDiscovery should not be called");
    },
    runDependencies: {
      ...makeDependencies().runDependencies,
      runtimeConfig: {
        ...makeDependencies().runDependencies.runtimeConfig,
        webhookSecret: SHARED_HEADER_VALUE,
        runMode: "hosted",
      },
    },
  });

  const response = await handleDiscoveryWebhook(
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-discovery-secret": SHARED_HEADER_VALUE,
      },
      bodyText: JSON.stringify({
        event: DISCOVERY_WEBHOOK_EVENT,
        schemaVersion: DISCOVERY_WEBHOOK_SCHEMA_VERSION,
        // no sheetId
        variationKey: "var_123",
        requestedAt: "2026-04-09T12:00:00.000Z",
      }),
    },
    dependencies,
  );

  assert.equal(response.status, 400);
  const body = JSON.parse(response.body);
  assert.equal(body.ok, false);
  assert.match(body.message, /sheetId is required/i);
  assert.match(
    body.detail,
    /Hosted worker requests must include sheetId explicitly/i,
  );
});

// === VAL-API-006: Missing required run-intent is rejected explicitly (no stored-profile fallback) ===

test("VAL-API-006: rejects request with discoveryProfile but missing both targetRoles and keywordsInclude", async () => {
  // When discoveryProfile is provided but BOTH targetRoles and keywordsInclude
  // are absent, the request must be rejected with explicit 400 and no run handle.
  const dependencies = makeDependencies({
    runDiscovery: async () => {
      throw new Error("runDiscovery should not be called");
    },
    runDependencies: {
      ...makeDependencies().runDependencies,
      runtimeConfig: {
        ...makeDependencies().runDependencies.runtimeConfig,
        webhookSecret: SHARED_HEADER_VALUE,
      },
    },
  });

  const response = await handleDiscoveryWebhook(
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-discovery-secret": SHARED_HEADER_VALUE,
      },
      bodyText: JSON.stringify({
        event: DISCOVERY_WEBHOOK_EVENT,
        schemaVersion: DISCOVERY_WEBHOOK_SCHEMA_VERSION,
        sheetId: "sheet_123",
        variationKey: "var_123",
        requestedAt: "2026-04-09T12:00:00.000Z",
        discoveryProfile: {
          // sourcePreset provided but NO targetRoles or keywordsInclude
          sourcePreset: "browser_only",
          // targetRoles: missing
          // keywordsInclude: missing
        },
      }),
    },
    dependencies,
  );

  // Must reject with 400
  assert.equal(response.status, 400, `Expected 400, got ${response.status}: ${response.body}`);
  const body = JSON.parse(response.body);
  assert.equal(body.ok, false);

  // Must have explicit error about missing intent
  assert.match(body.message, /targetRoles|keywordsInclude/i);

  // Must NOT create a run handle
  assert.ok(!body.runId, "Response must not include runId when intent is missing");
  assert.ok(!body.statusPath, "Response must not include statusPath when intent is missing");

  // Must have actionable guidance (AI Suggester remediation)
  assert.ok(
    body.remediation || body.detail,
    "Response must include remediation or detail with actionable guidance",
  );
  const guidanceText = `${body.remediation || ""} ${body.detail || ""}`.toLowerCase();
  assert.ok(
    guidanceText.includes("ai sugg") || guidanceText.includes("suggester"),
    "Response should mention AI Suggester tab as remediation",
  );
});

test("VAL-API-006: rejects request with discoveryProfile having blank targetRoles and blank keywordsInclude", async () => {
  // When discoveryProfile has BOTH targetRoles AND keywordsInclude as blank strings,
  // the request must be rejected with explicit 400 and no run handle.
  const dependencies = makeDependencies({
    runDiscovery: async () => {
      throw new Error("runDiscovery should not be called");
    },
    runDependencies: {
      ...makeDependencies().runDependencies,
      runtimeConfig: {
        ...makeDependencies().runDependencies.runtimeConfig,
        webhookSecret: SHARED_HEADER_VALUE,
      },
    },
  });

  const response = await handleDiscoveryWebhook(
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-discovery-secret": SHARED_HEADER_VALUE,
      },
      bodyText: JSON.stringify({
        event: DISCOVERY_WEBHOOK_EVENT,
        schemaVersion: DISCOVERY_WEBHOOK_SCHEMA_VERSION,
        sheetId: "sheet_123",
        variationKey: "var_123",
        requestedAt: "2026-04-09T12:00:00.000Z",
        discoveryProfile: {
          sourcePreset: "ats_only",
          targetRoles: "   ",  // blank (whitespace only)
          keywordsInclude: "", // blank (empty string)
        },
      }),
    },
    dependencies,
  );

  // Must reject with 400
  assert.equal(response.status, 400, `Expected 400, got ${response.status}: ${response.body}`);
  const body = JSON.parse(response.body);
  assert.equal(body.ok, false);

  // Must NOT create a run handle
  assert.ok(!body.runId, "Response must not include runId when intent is blank");
  assert.ok(!body.statusPath, "Response must not include statusPath when intent is blank");

  // No run was accepted/enqueued
  assert.ok(
    !dependencies.runStatusStore.get("run_123"),
    "No run status should be stored for rejected request",
  );
});

test("VAL-API-006: runDiscovery must NOT be called when intent is missing", async () => {
  // Verification that the explicit rejection happens BEFORE runDiscovery is invoked.
  let runDiscoveryCallCount = 0;
  const dependencies = makeDependencies({
    runDiscovery: async () => {
      runDiscoveryCallCount += 1;
      throw new Error("runDiscovery should not have been called");
    },
    runDependencies: {
      ...makeDependencies().runDependencies,
      runtimeConfig: {
        ...makeDependencies().runDependencies.runtimeConfig,
        webhookSecret: SHARED_HEADER_VALUE,
      },
    },
  });

  const response = await handleDiscoveryWebhook(
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-discovery-secret": SHARED_HEADER_VALUE,
      },
      bodyText: JSON.stringify({
        event: DISCOVERY_WEBHOOK_EVENT,
        schemaVersion: DISCOVERY_WEBHOOK_SCHEMA_VERSION,
        sheetId: "sheet_123",
        variationKey: "var_123",
        requestedAt: "2026-04-09T12:00:00.000Z",
        discoveryProfile: {
          sourcePreset: "browser_only",
          // both targetRoles and keywordsInclude missing
        },
      }),
    },
    dependencies,
  );

  assert.equal(response.status, 400);
  assert.equal(runDiscoveryCallCount, 0, "runDiscovery must not be called for missing intent");
});

// === VAL-API-008: Blank run intent is rejected explicitly (no silent fallback) ===

test("VAL-API-008: accepts request when targetRoles is present (non-blank) even if keywordsInclude is blank", async () => {
  // One non-blank intent field is sufficient - should NOT reject.
  const dependencies = makeDependencies({
    runDependencies: {
      ...makeDependencies().runDependencies,
      runtimeConfig: {
        ...makeDependencies().runDependencies.runtimeConfig,
        webhookSecret: SHARED_HEADER_VALUE,
      },
    },
  });

  const response = await handleDiscoveryWebhook(
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-discovery-secret": SHARED_HEADER_VALUE,
      },
      bodyText: JSON.stringify({
        event: DISCOVERY_WEBHOOK_EVENT,
        schemaVersion: DISCOVERY_WEBHOOK_SCHEMA_VERSION,
        sheetId: "sheet_123",
        variationKey: "var_123",
        requestedAt: "2026-04-09T12:00:00.000Z",
        discoveryProfile: {
          sourcePreset: "browser_only",
          targetRoles: "Senior Engineer",
          keywordsInclude: "", // blank but targetRoles is non-blank
        },
      }),
    },
    dependencies,
  );

  // Should be accepted (202 async or 200 sync)
  assert.ok(
    [200, 202].includes(response.status),
    `Expected 200 or 202, got ${response.status}: ${response.body}`,
  );
  const body = JSON.parse(response.body);
  assert.equal(body.ok, true);
  assert.ok(body.runId, "Must have runId for valid intent");
});

test("VAL-API-008: accepts request when keywordsInclude is present (non-blank) even if targetRoles is blank", async () => {
  // One non-blank intent field is sufficient - should NOT reject.
  const dependencies = makeDependencies({
    runDependencies: {
      ...makeDependencies().runDependencies,
      runtimeConfig: {
        ...makeDependencies().runDependencies.runtimeConfig,
        webhookSecret: SHARED_HEADER_VALUE,
      },
    },
  });

  const response = await handleDiscoveryWebhook(
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-discovery-secret": SHARED_HEADER_VALUE,
      },
      bodyText: JSON.stringify({
        event: DISCOVERY_WEBHOOK_EVENT,
        schemaVersion: DISCOVERY_WEBHOOK_SCHEMA_VERSION,
        sheetId: "sheet_123",
        variationKey: "var_123",
        requestedAt: "2026-04-09T12:00:00.000Z",
        discoveryProfile: {
          sourcePreset: "ats_only",
          targetRoles: "   ", // blank
          keywordsInclude: "AI,python", // non-blank
        },
      }),
    },
    dependencies,
  );

  // Should be accepted
  assert.ok(
    [200, 202].includes(response.status),
    `Expected 200 or 202, got ${response.status}: ${response.body}`,
  );
  const body = JSON.parse(response.body);
  assert.equal(body.ok, true);
  assert.ok(body.runId, "Must have runId for valid intent");
});

test("VAL-API-008: accepts rotated searchPlan intent when top-level fields are blank", async () => {
  let observedRequest = null;
  const dependencies = makeDependencies({
    runSynchronously: true,
    runDiscovery: async (request) => {
      observedRequest = request;
      return {
        run: {
          runId: "run_search_plan",
          trigger: "manual",
          request,
          config: {
            sheetId: "sheet_123",
            mode: "hosted",
            timezone: "UTC",
            companies: [],
            includeKeywords: [],
            excludeKeywords: [],
            targetRoles: [],
            locations: [],
            remotePolicy: "",
            seniority: "",
            maxLeadsPerRun: 25,
            enabledSources: ["greenhouse"],
            schedule: { enabled: false, cron: "" },
            variationKey: "var_123",
            requestedAt: "2026-04-09T12:00:00.000Z",
          },
        },
        lifecycle: {
          runId: "run_search_plan",
          trigger: "manual",
          startedAt: "2026-04-09T12:00:00.000Z",
          completedAt: "2026-04-09T12:00:01.000Z",
          state: "completed",
          companyCount: 0,
          detectionCount: 0,
          listingCount: 0,
          normalizedLeadCount: 0,
        },
        extractionResults: [],
        sourceSummary: [],
        writeResult: {
          sheetId: "sheet_123",
          appended: 0,
          updated: 0,
          skippedDuplicates: 0,
          skippedBlacklist: 0,
          warnings: [],
        },
        warnings: [],
      };
    },
    runDependencies: {
      ...makeDependencies().runDependencies,
      runtimeConfig: {
        ...makeDependencies().runDependencies.runtimeConfig,
        webhookSecret: SHARED_HEADER_VALUE,
      },
    },
  });

  const response = await handleDiscoveryWebhook(
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-discovery-secret": SHARED_HEADER_VALUE,
      },
      bodyText: JSON.stringify({
        event: DISCOVERY_WEBHOOK_EVENT,
        schemaVersion: DISCOVERY_WEBHOOK_SCHEMA_VERSION,
        sheetId: "sheet_123",
        variationKey: "var_123",
        requestedAt: "2026-04-09T12:00:00.000Z",
        discoveryProfile: {
          targetRoles: "",
          keywordsInclude: "",
          searchPlan: {
            query: {
              targetRoles: "Platform Engineer",
              keywordsInclude: "typescript, healthcare",
            },
          },
        },
      }),
    },
    dependencies,
  );

  assert.equal(response.status, 200, response.body);
  assert.ok(observedRequest, "runDiscovery should be called for searchPlan intent");
  assert.equal(
    observedRequest.discoveryProfile.searchPlan.query.targetRoles,
    "Platform Engineer",
  );
});

test("VAL-API-008: rejects blank-only intent with explicit AI Suggester guidance", async () => {
  // When both intent fields are blank, response must include AI Suggester guidance.
  const dependencies = makeDependencies({
    runDiscovery: async () => {
      throw new Error("runDiscovery should not be called");
    },
    runDependencies: {
      ...makeDependencies().runDependencies,
      runtimeConfig: {
        ...makeDependencies().runDependencies.runtimeConfig,
        webhookSecret: SHARED_HEADER_VALUE,
      },
    },
  });

  const response = await handleDiscoveryWebhook(
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-discovery-secret": SHARED_HEADER_VALUE,
      },
      bodyText: JSON.stringify({
        event: DISCOVERY_WEBHOOK_EVENT,
        schemaVersion: DISCOVERY_WEBHOOK_SCHEMA_VERSION,
        sheetId: "sheet_123",
        variationKey: "var_123",
        requestedAt: "2026-04-09T12:00:00.000Z",
        discoveryProfile: {
          sourcePreset: "browser_plus_ats",
          targetRoles: "",
          keywordsInclude: "   ",
        },
      }),
    },
    dependencies,
  );

  assert.equal(response.status, 400);
  const body = JSON.parse(response.body);
  assert.equal(body.ok, false);

  // Check guidance mentions AI Suggester
  const guidanceText = `${body.message || ""} ${body.detail || ""} ${body.remediation || ""}`;
  assert.ok(
    /ai sugg/i.test(guidanceText),
    `Response should mention AI Suggester. Got: ${guidanceText}`,
  );
});

// === VAL-API-010: Empty companies config must not hard-fail preflight ===

test("VAL-API-010: accepts non-blank intent with empty companies (unrestricted scope)", async () => {
  // Requests with non-blank intent and empty companies must be accepted
  // for unrestricted company scope discovery. This must NOT return
  // "no target companies" preflight failure.
  let runDiscoveryCalled = false;
  const dependencies = makeDependencies({
    runDiscovery: async () => {
      runDiscoveryCalled = true;
      return {
        run: {
          runId: "run_unrestricted",
          trigger: "manual",
          request: {
            event: DISCOVERY_WEBHOOK_EVENT,
            schemaVersion: DISCOVERY_WEBHOOK_SCHEMA_VERSION,
            sheetId: "sheet_123",
            variationKey: "var_123",
            requestedAt: "2026-04-09T12:00:00.000Z",
          },
          config: {
            sheetId: "sheet_123",
            mode: "hosted",
            timezone: "UTC",
            companies: [],
            includeKeywords: [],
            excludeKeywords: [],
            targetRoles: ["Senior Engineer"],
            locations: [],
            remotePolicy: "",
            seniority: "",
            maxLeadsPerRun: 25,
            enabledSources: ["grounded_web"],
            schedule: { enabled: false, cron: "" },
          },
        },
        lifecycle: {
          runId: "run_unrestricted",
          trigger: "manual",
          startedAt: "2026-04-09T12:00:00.000Z",
          completedAt: "2026-04-09T12:00:01.000Z",
          state: "completed",
          companyCount: 0,
          detectionCount: 0,
          listingCount: 0,
          normalizedLeadCount: 0,
        },
        extractionResults: [],
        sourceSummary: [],
        writeResult: {
          sheetId: "sheet_123",
          appended: 0,
          updated: 0,
          skippedDuplicates: 0,
          skippedBlacklist: 0,
          warnings: [],
        },
        warnings: ["No companies are configured for this discovery run."],
      };
    },
    runDependencies: {
      ...makeDependencies().runDependencies,
      runtimeConfig: {
        ...makeDependencies().runDependencies.runtimeConfig,
        webhookSecret: SHARED_HEADER_VALUE,
      },
    },
  });

  const response = await handleDiscoveryWebhook(
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-discovery-secret": SHARED_HEADER_VALUE,
      },
      bodyText: JSON.stringify({
        event: DISCOVERY_WEBHOOK_EVENT,
        schemaVersion: DISCOVERY_WEBHOOK_SCHEMA_VERSION,
        sheetId: "sheet_123",
        variationKey: "var_123",
        requestedAt: "2026-04-09T12:00:00.000Z",
        discoveryProfile: {
          sourcePreset: "browser_only",
          targetRoles: "Senior Engineer",
          keywordsInclude: "",
        },
      }),
    },
    dependencies,
  );

  // Must be accepted (not 409 "no target companies")
  assert.ok(
    [200, 202].includes(response.status),
    `Expected 200 or 202 for non-blank intent + empty companies, got ${response.status}: ${response.body}`,
  );
  const body = JSON.parse(response.body);
  assert.equal(body.ok, true);
  assert.ok(body.runId, "Must have runId for valid unrestricted request");
  assert.ok(
    runDiscoveryCalled,
    "runDiscovery must be called for non-blank intent + empty companies",
  );
});

test("VAL-API-010: blank intent with empty companies still fails (preserves VAL-API-011)", async () => {
  // Even with unrestricted company scope, blank intent must still fail.
  // This is the VAL-API-011 guardrail preserved under unrestricted scope.
  const dependencies = makeDependencies({
    runDiscovery: async () => {
      throw new Error("runDiscovery should not be called");
    },
    runDependencies: {
      ...makeDependencies().runDependencies,
      runtimeConfig: {
        ...makeDependencies().runDependencies.runtimeConfig,
        webhookSecret: SHARED_HEADER_VALUE,
      },
    },
  });

  const response = await handleDiscoveryWebhook(
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-discovery-secret": SHARED_HEADER_VALUE,
      },
      bodyText: JSON.stringify({
        event: DISCOVERY_WEBHOOK_EVENT,
        schemaVersion: DISCOVERY_WEBHOOK_SCHEMA_VERSION,
        sheetId: "sheet_123",
        variationKey: "var_123",
        requestedAt: "2026-04-09T12:00:00.000Z",
        discoveryProfile: {
          sourcePreset: "browser_only",
          targetRoles: "   ", // blank
          keywordsInclude: "", // blank
        },
      }),
    },
    dependencies,
  );

  // Must fail with 400 (blank intent), not 409 (no companies)
  assert.equal(response.status, 400, `Expected 400 for blank intent + empty companies, got ${response.status}: ${response.body}`);
  const body = JSON.parse(response.body);
  assert.equal(body.ok, false);
  assert.ok(!body.runId, "Must not have runId for blank intent");
});

// === VAL-API-004: malformed control-plane payloads fail closed with explicit validation errors ===

test("VAL-API-004: rejects non-boolean ultraPlanTuning.multiQueryEnabled with 400", async () => {
  const dependencies = makeDependencies({
    runDiscovery: async () => {
      throw new Error("runDiscovery should not be called");
    },
    runDependencies: {
      ...makeDependencies().runDependencies,
      runtimeConfig: {
        ...makeDependencies().runDependencies.runtimeConfig,
        webhookSecret: SHARED_HEADER_VALUE,
      },
    },
  });

  const response = await handleDiscoveryWebhook(
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-discovery-secret": SHARED_HEADER_VALUE,
      },
      bodyText: JSON.stringify({
        event: DISCOVERY_WEBHOOK_EVENT,
        schemaVersion: DISCOVERY_WEBHOOK_SCHEMA_VERSION,
        sheetId: "sheet_123",
        variationKey: "var_123",
        requestedAt: "2026-04-09T12:00:00.000Z",
        discoveryProfile: {
          sourcePreset: "browser_only",
          targetRoles: "Senior Engineer",
          ultraPlanTuning: {
            multiQueryEnabled: "not-a-boolean",
          },
        },
      }),
    },
    dependencies,
  );

  assert.equal(response.status, 400, `Expected 400 for non-boolean multiQueryEnabled, got ${response.status}`);
  const body = JSON.parse(response.body);
  assert.equal(body.ok, false);
  assert.match(body.message, /multiQueryEnabled.*boolean/i);
  assert.ok(!body.runId, "Must not create runId for malformed control-plane payload");
});

test("VAL-API-004: rejects non-number groundedSearchTuning.maxResultsPerCompany with 400", async () => {
  const dependencies = makeDependencies({
    runDiscovery: async () => {
      throw new Error("runDiscovery should not be called");
    },
    runDependencies: {
      ...makeDependencies().runDependencies,
      runtimeConfig: {
        ...makeDependencies().runDependencies.runtimeConfig,
        webhookSecret: SHARED_HEADER_VALUE,
      },
    },
  });

  const response = await handleDiscoveryWebhook(
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-discovery-secret": SHARED_HEADER_VALUE,
      },
      bodyText: JSON.stringify({
        event: DISCOVERY_WEBHOOK_EVENT,
        schemaVersion: DISCOVERY_WEBHOOK_SCHEMA_VERSION,
        sheetId: "sheet_123",
        variationKey: "var_123",
        requestedAt: "2026-04-09T12:00:00.000Z",
        discoveryProfile: {
          sourcePreset: "browser_only",
          targetRoles: "Senior Engineer",
          groundedSearchTuning: {
            maxResultsPerCompany: "not-a-number",
          },
        },
      }),
    },
    dependencies,
  );

  assert.equal(response.status, 400, `Expected 400 for non-number maxResultsPerCompany, got ${response.status}`);
  const body = JSON.parse(response.body);
  assert.equal(body.ok, false);
  assert.match(body.message, /maxResultsPerCompany.*number/i);
  assert.ok(!body.runId, "Must not create runId for malformed control-plane payload");
});

test("VAL-API-004: rejects unknown ultraPlanTuning field with 400", async () => {
  const dependencies = makeDependencies({
    runDiscovery: async () => {
      throw new Error("runDiscovery should not be called");
    },
    runDependencies: {
      ...makeDependencies().runDependencies,
      runtimeConfig: {
        ...makeDependencies().runDependencies.runtimeConfig,
        webhookSecret: SHARED_HEADER_VALUE,
      },
    },
  });

  const response = await handleDiscoveryWebhook(
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-discovery-secret": SHARED_HEADER_VALUE,
      },
      bodyText: JSON.stringify({
        event: DISCOVERY_WEBHOOK_EVENT,
        schemaVersion: DISCOVERY_WEBHOOK_SCHEMA_VERSION,
        sheetId: "sheet_123",
        variationKey: "var_123",
        requestedAt: "2026-04-09T12:00:00.000Z",
        discoveryProfile: {
          sourcePreset: "browser_only",
          targetRoles: "Senior Engineer",
          ultraPlanTuning: {
            unknownField: true,
          },
        },
      }),
    },
    dependencies,
  );

  assert.equal(response.status, 400, `Expected 400 for unknown ultraPlanTuning field, got ${response.status}`);
  const body = JSON.parse(response.body);
  assert.equal(body.ok, false);
  assert.match(body.message, /ultraPlanTuning.*unknown field/i);
  assert.ok(!body.runId, "Must not create runId for malformed control-plane payload");
});

test("VAL-API-004: rejects unknown groundedSearchTuning field with 400", async () => {
  const dependencies = makeDependencies({
    runDiscovery: async () => {
      throw new Error("runDiscovery should not be called");
    },
    runDependencies: {
      ...makeDependencies().runDependencies,
      runtimeConfig: {
        ...makeDependencies().runDependencies.runtimeConfig,
        webhookSecret: SHARED_HEADER_VALUE,
      },
    },
  });

  const response = await handleDiscoveryWebhook(
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-discovery-secret": SHARED_HEADER_VALUE,
      },
      bodyText: JSON.stringify({
        event: DISCOVERY_WEBHOOK_EVENT,
        schemaVersion: DISCOVERY_WEBHOOK_SCHEMA_VERSION,
        sheetId: "sheet_123",
        variationKey: "var_123",
        requestedAt: "2026-04-09T12:00:00.000Z",
        discoveryProfile: {
          sourcePreset: "browser_only",
          targetRoles: "Senior Engineer",
          groundedSearchTuning: {
            unknownTuningParam: 999,
          },
        },
      }),
    },
    dependencies,
  );

  assert.equal(response.status, 400, `Expected 400 for unknown groundedSearchTuning field, got ${response.status}`);
  const body = JSON.parse(response.body);
  assert.equal(body.ok, false);
  assert.match(body.message, /groundedSearchTuning.*unknown field/i);
  assert.ok(!body.runId, "Must not create runId for malformed control-plane payload");
});

// ============================================================================
// companyAllowlist / companyBlocklist contract validation
// ============================================================================

test("companyAllowlist: accepts a valid array of trimmed company strings", async () => {
  let received: any = null;
  const dependencies = makeDependencies({
    runDiscovery: async (req) => {
      received = req;
      return makeDependencies().runDiscovery({} as any, "manual" as any, {} as any);
    },
    runDependencies: {
      ...makeDependencies().runDependencies,
      runtimeConfig: {
        ...makeDependencies().runDependencies.runtimeConfig,
        webhookSecret: SHARED_HEADER_VALUE,
      },
    },
  });

  const response = await handleDiscoveryWebhook(
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-discovery-secret": SHARED_HEADER_VALUE,
      },
      bodyText: JSON.stringify({
        event: DISCOVERY_WEBHOOK_EVENT,
        schemaVersion: DISCOVERY_WEBHOOK_SCHEMA_VERSION,
        sheetId: "sheet_123",
        variationKey: "var_123",
        requestedAt: "2026-04-09T12:00:00.000Z",
        discoveryProfile: { targetRoles: "Senior Engineer" },
        companyAllowlist: ["Stripe", "  Linear  ", "Stripe", "Vercel"],
      }),
    },
    dependencies,
  );

  assert.ok(
    [200, 202].includes(response.status),
    `Expected 200/202 for valid companyAllowlist, got ${response.status}: ${response.body}`,
  );
  // Trimmed and case-insensitively deduped.
  if (received) {
    assert.deepEqual(received.companyAllowlist, ["Stripe", "Linear", "Vercel"]);
  }
});

test("companyAllowlist: missing array is allowed (broad discovery)", async () => {
  const dependencies = makeDependencies({
    runDependencies: {
      ...makeDependencies().runDependencies,
      runtimeConfig: {
        ...makeDependencies().runDependencies.runtimeConfig,
        webhookSecret: SHARED_HEADER_VALUE,
      },
    },
  });

  const response = await handleDiscoveryWebhook(
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-discovery-secret": SHARED_HEADER_VALUE,
      },
      bodyText: JSON.stringify({
        event: DISCOVERY_WEBHOOK_EVENT,
        schemaVersion: DISCOVERY_WEBHOOK_SCHEMA_VERSION,
        sheetId: "sheet_123",
        variationKey: "var_123",
        requestedAt: "2026-04-09T12:00:00.000Z",
        discoveryProfile: { targetRoles: "Senior Engineer" },
      }),
    },
    dependencies,
  );

  assert.ok([200, 202].includes(response.status));
});

test("companyAllowlist: rejects non-array value with 400", async () => {
  const dependencies = makeDependencies({
    runDependencies: {
      ...makeDependencies().runDependencies,
      runtimeConfig: {
        ...makeDependencies().runDependencies.runtimeConfig,
        webhookSecret: SHARED_HEADER_VALUE,
      },
    },
  });

  const response = await handleDiscoveryWebhook(
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-discovery-secret": SHARED_HEADER_VALUE,
      },
      bodyText: JSON.stringify({
        event: DISCOVERY_WEBHOOK_EVENT,
        schemaVersion: DISCOVERY_WEBHOOK_SCHEMA_VERSION,
        sheetId: "sheet_123",
        variationKey: "var_123",
        requestedAt: "2026-04-09T12:00:00.000Z",
        discoveryProfile: { targetRoles: "Senior Engineer" },
        companyAllowlist: "Stripe,Linear",
      }),
    },
    dependencies,
  );

  assert.equal(response.status, 400);
  const body = JSON.parse(response.body);
  assert.equal(body.ok, false);
  assert.match(body.message, /companyAllowlist/);
  assert.match(body.message, /array/i);
});

test("companyAllowlist: rejects non-string entry with 400", async () => {
  const dependencies = makeDependencies({
    runDependencies: {
      ...makeDependencies().runDependencies,
      runtimeConfig: {
        ...makeDependencies().runDependencies.runtimeConfig,
        webhookSecret: SHARED_HEADER_VALUE,
      },
    },
  });

  const response = await handleDiscoveryWebhook(
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-discovery-secret": SHARED_HEADER_VALUE,
      },
      bodyText: JSON.stringify({
        event: DISCOVERY_WEBHOOK_EVENT,
        schemaVersion: DISCOVERY_WEBHOOK_SCHEMA_VERSION,
        sheetId: "sheet_123",
        variationKey: "var_123",
        requestedAt: "2026-04-09T12:00:00.000Z",
        discoveryProfile: { targetRoles: "Senior Engineer" },
        companyAllowlist: ["Stripe", 42, "Linear"],
      }),
    },
    dependencies,
  );

  assert.equal(response.status, 400);
  const body = JSON.parse(response.body);
  assert.equal(body.ok, false);
  assert.match(body.message, /companyAllowlist\[1\]/);
  assert.match(body.message, /string/i);
});

test("companyAllowlist: rejects empty/whitespace string entry with 400", async () => {
  const dependencies = makeDependencies({
    runDependencies: {
      ...makeDependencies().runDependencies,
      runtimeConfig: {
        ...makeDependencies().runDependencies.runtimeConfig,
        webhookSecret: SHARED_HEADER_VALUE,
      },
    },
  });

  const response = await handleDiscoveryWebhook(
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-discovery-secret": SHARED_HEADER_VALUE,
      },
      bodyText: JSON.stringify({
        event: DISCOVERY_WEBHOOK_EVENT,
        schemaVersion: DISCOVERY_WEBHOOK_SCHEMA_VERSION,
        sheetId: "sheet_123",
        variationKey: "var_123",
        requestedAt: "2026-04-09T12:00:00.000Z",
        discoveryProfile: { targetRoles: "Senior Engineer" },
        companyAllowlist: ["Stripe", "   "],
      }),
    },
    dependencies,
  );

  assert.equal(response.status, 400);
  const body = JSON.parse(response.body);
  assert.equal(body.ok, false);
  assert.match(body.message, /companyAllowlist\[1\]/);
  assert.match(body.message, /non-empty/i);
});

test("companyAllowlist: rejects oversized list (>500) with 400", async () => {
  const dependencies = makeDependencies({
    runDependencies: {
      ...makeDependencies().runDependencies,
      runtimeConfig: {
        ...makeDependencies().runDependencies.runtimeConfig,
        webhookSecret: SHARED_HEADER_VALUE,
      },
    },
  });

  const big: string[] = [];
  for (let i = 0; i < 501; i += 1) big.push(`Company-${i}`);

  const response = await handleDiscoveryWebhook(
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-discovery-secret": SHARED_HEADER_VALUE,
      },
      bodyText: JSON.stringify({
        event: DISCOVERY_WEBHOOK_EVENT,
        schemaVersion: DISCOVERY_WEBHOOK_SCHEMA_VERSION,
        sheetId: "sheet_123",
        variationKey: "var_123",
        requestedAt: "2026-04-09T12:00:00.000Z",
        discoveryProfile: { targetRoles: "Senior Engineer" },
        companyAllowlist: big,
      }),
    },
    dependencies,
  );

  assert.equal(response.status, 400);
  const body = JSON.parse(response.body);
  assert.equal(body.ok, false);
  assert.match(body.message, /companyAllowlist/);
  assert.match(body.message, /500/);
});

test("companyBlocklist: accepts a valid array; missing is allowed", async () => {
  const dependencies = makeDependencies({
    runDependencies: {
      ...makeDependencies().runDependencies,
      runtimeConfig: {
        ...makeDependencies().runDependencies.runtimeConfig,
        webhookSecret: SHARED_HEADER_VALUE,
      },
    },
  });

  const response = await handleDiscoveryWebhook(
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-discovery-secret": SHARED_HEADER_VALUE,
      },
      bodyText: JSON.stringify({
        event: DISCOVERY_WEBHOOK_EVENT,
        schemaVersion: DISCOVERY_WEBHOOK_SCHEMA_VERSION,
        sheetId: "sheet_123",
        variationKey: "var_123",
        requestedAt: "2026-04-09T12:00:00.000Z",
        discoveryProfile: { targetRoles: "Senior Engineer" },
        companyBlocklist: ["Acme Holdings"],
      }),
    },
    dependencies,
  );

  assert.ok([200, 202].includes(response.status));
});

test("companyBlocklist: rejects non-array value with 400", async () => {
  const dependencies = makeDependencies({
    runDependencies: {
      ...makeDependencies().runDependencies,
      runtimeConfig: {
        ...makeDependencies().runDependencies.runtimeConfig,
        webhookSecret: SHARED_HEADER_VALUE,
      },
    },
  });

  const response = await handleDiscoveryWebhook(
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-discovery-secret": SHARED_HEADER_VALUE,
      },
      bodyText: JSON.stringify({
        event: DISCOVERY_WEBHOOK_EVENT,
        schemaVersion: DISCOVERY_WEBHOOK_SCHEMA_VERSION,
        sheetId: "sheet_123",
        variationKey: "var_123",
        requestedAt: "2026-04-09T12:00:00.000Z",
        discoveryProfile: { targetRoles: "Senior Engineer" },
        companyBlocklist: { foo: "bar" },
      }),
    },
    dependencies,
  );

  assert.equal(response.status, 400);
  const body = JSON.parse(response.body);
  assert.equal(body.ok, false);
  assert.match(body.message, /companyBlocklist/);
  assert.match(body.message, /array/i);
});

const F1C_MERGED_USER_PROFILE = {
  version: 1,
  identity: {
    targetRoles: ["Staff backend engineer"],
    targetSeniority: "ic_staff",
    primaryNarrative:
      "I build distributed backends and want to keep doing that at a product company.",
  },
  strengths: [{ name: "Distributed systems", rank: 1 }],
  hardConstraints: { workMode: "remote_only" },
};

test("F1C-DISC02-PROFILE: mergedUserProfile survives the worker parser and is used", async () => {
  let received: any = null;
  const dependencies = makeDependencies({
    runSynchronously: true,
    runDiscovery: async (req) => {
      received = req;
      return makeDependencies().runDiscovery({} as any, "manual" as any, {} as any);
    },
    runDependencies: {
      ...makeDependencies().runDependencies,
      runtimeConfig: {
        ...makeDependencies().runDependencies.runtimeConfig,
        webhookSecret: SHARED_HEADER_VALUE,
      },
    },
  });

  const response = await handleDiscoveryWebhook(
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-discovery-secret": SHARED_HEADER_VALUE,
      },
      bodyText: JSON.stringify({
        event: DISCOVERY_WEBHOOK_EVENT,
        schemaVersion: DISCOVERY_WEBHOOK_SCHEMA_VERSION,
        sheetId: "sheet_123",
        variationKey: "var_123",
        requestedAt: "2026-04-09T12:00:00.000Z",
        discoveryProfile: { targetRoles: "Senior Engineer" },
        mergedUserProfile: {
          ...F1C_MERGED_USER_PROFILE,
          resumeText: "SECRET_RESUME_TEXT_MUST_NOT_SURVIVE",
        },
      }),
    },
    dependencies,
  );

  assert.ok(
    [200, 202].includes(response.status),
    `Expected 200/202, got ${response.status}: ${response.body}`,
  );
  assert.ok(received, "runDiscovery must receive the parsed request");
  assert.equal(received.mergedUserProfile.identity.targetRoles[0], "Staff backend engineer");
  assert.equal(received.mergedUserProfile.hardConstraints.workMode, "remote_only");
  assert.equal(received.mergedUserProfile.resumeText, undefined);
});

test("F1C-DISC03-INTENT: mergedUserProfile alone satisfies empty-company preflight", async () => {
  let runDiscoveryCalled = false;
  const dependencies = makeDependencies({
    runSynchronously: true,
    runDiscovery: async () => {
      runDiscoveryCalled = true;
      return makeDependencies().runDiscovery({} as any, "manual" as any, {} as any);
    },
    runDependencies: {
      ...makeDependencies().runDependencies,
      runtimeConfig: {
        ...makeDependencies().runDependencies.runtimeConfig,
        webhookSecret: SHARED_HEADER_VALUE,
      },
      loadStoredWorkerConfig: async () => ({
        sheetId: "sheet_123",
        mode: "hosted",
        timezone: "UTC",
        companies: [],
        atsCompanies: [],
        includeKeywords: [],
        excludeKeywords: [],
        targetRoles: [],
        locations: [],
        remotePolicy: "",
        seniority: "",
        maxLeadsPerRun: 25,
        enabledSources: ["grounded_web"],
        schedule: { enabled: false, cron: "" },
      }),
    },
  });

  const response = await handleDiscoveryWebhook(
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-discovery-secret": SHARED_HEADER_VALUE,
      },
      bodyText: JSON.stringify({
        event: DISCOVERY_WEBHOOK_EVENT,
        schemaVersion: DISCOVERY_WEBHOOK_SCHEMA_VERSION,
        sheetId: "sheet_123",
        variationKey: "var_123",
        requestedAt: "2026-04-09T12:00:00.000Z",
        mergedUserProfile: F1C_MERGED_USER_PROFILE,
      }),
    },
    dependencies,
  );

  assert.ok([200, 202].includes(response.status), response.body);
  assert.equal(runDiscoveryCalled, true);
});

test("F1C-DISC06-ALLOW: unknown-only allowlist fails preflight without explicit fallback", async () => {
  let runDiscoveryCalled = false;
  const dependencies = makeDependencies({
    runDiscovery: async () => {
      runDiscoveryCalled = true;
      return makeDependencies().runDiscovery({} as any, "manual" as any, {} as any);
    },
    runDependencies: {
      ...makeDependencies().runDependencies,
      runtimeConfig: {
        ...makeDependencies().runDependencies.runtimeConfig,
        webhookSecret: SHARED_HEADER_VALUE,
      },
      mergeDiscoveryConfig,
    },
  });

  const response = await handleDiscoveryWebhook(
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-discovery-secret": SHARED_HEADER_VALUE,
      },
      bodyText: JSON.stringify({
        event: DISCOVERY_WEBHOOK_EVENT,
        schemaVersion: DISCOVERY_WEBHOOK_SCHEMA_VERSION,
        sheetId: "sheet_123",
        variationKey: "var_123",
        requestedAt: "2026-04-09T12:00:00.000Z",
        discoveryProfile: { targetRoles: "Senior Engineer" },
        companyAllowlist: ["unknown-company"],
      }),
    },
    dependencies,
  );

  assert.equal(response.status, 400);
  assert.match(response.body, /allowlist/i);
  assert.equal(runDiscoveryCalled, false);
});

test("F1C-DISC06-ALLOW: a company found only in history satisfies preflight", async () => {
  let runDiscoveryCalled = false;
  const dependencies = makeDependencies({
    runSynchronously: true,
    runDiscovery: async () => {
      runDiscoveryCalled = true;
      return makeDependencies().runDiscovery({} as any, "manual" as any, {} as any);
    },
    runDependencies: {
      ...makeDependencies().runDependencies,
      runtimeConfig: {
        ...makeDependencies().runDependencies.runtimeConfig,
        webhookSecret: SHARED_HEADER_VALUE,
      },
      loadStoredWorkerConfig: async () => ({
        sheetId: "sheet_123",
        mode: "hosted",
        timezone: "UTC",
        companies: [],
        atsCompanies: [],
        companyHistory: [{ name: "Figma", companyKey: "figma" }],
        includeKeywords: [],
        excludeKeywords: [],
        targetRoles: [],
        locations: [],
        remotePolicy: "",
        seniority: "",
        maxLeadsPerRun: 25,
        enabledSources: ["grounded_web"],
        schedule: { enabled: false, cron: "" },
      }),
      mergeDiscoveryConfig,
    },
  });

  const response = await handleDiscoveryWebhook(
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-discovery-secret": SHARED_HEADER_VALUE,
      },
      bodyText: JSON.stringify({
        event: DISCOVERY_WEBHOOK_EVENT,
        schemaVersion: DISCOVERY_WEBHOOK_SCHEMA_VERSION,
        sheetId: "sheet_123",
        variationKey: "var_123",
        requestedAt: "2026-04-09T12:00:00.000Z",
        companyAllowlist: ["Figma"],
      }),
    },
    dependencies,
  );

  assert.ok([200, 202].includes(response.status), response.body);
  assert.equal(runDiscoveryCalled, true);
});

test("F1C-DISC05-GW: groundedWebEnabled=false survives parser normalize", async () => {
  let received: any = null;
  const dependencies = makeDependencies({
    runSynchronously: true,
    runDiscovery: async (req) => {
      received = req;
      return makeDependencies().runDiscovery({} as any, "manual" as any, {} as any);
    },
    runDependencies: {
      ...makeDependencies().runDependencies,
      runtimeConfig: {
        ...makeDependencies().runDependencies.runtimeConfig,
        webhookSecret: SHARED_HEADER_VALUE,
      },
    },
  });

  const response = await handleDiscoveryWebhook(
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-discovery-secret": SHARED_HEADER_VALUE,
      },
      bodyText: JSON.stringify({
        event: DISCOVERY_WEBHOOK_EVENT,
        schemaVersion: DISCOVERY_WEBHOOK_SCHEMA_VERSION,
        sheetId: "sheet_123",
        variationKey: "var_123",
        requestedAt: "2026-04-09T12:00:00.000Z",
        discoveryProfile: {
          targetRoles: "Senior Engineer",
          sourcePreset: "browser_plus_ats",
          groundedWebEnabled: false,
        },
      }),
    },
    dependencies,
  );

  assert.ok([200, 202].includes(response.status), response.body);
  assert.equal(received?.discoveryProfile?.groundedWebEnabled, false);
});

test("F1C-DISC05-GW: groundedWebEnabled rejects schema-invalid non-booleans", async () => {
  const dependencies = makeDependencies({
    runDependencies: {
      ...makeDependencies().runDependencies,
      runtimeConfig: {
        ...makeDependencies().runDependencies.runtimeConfig,
        webhookSecret: SHARED_HEADER_VALUE,
      },
    },
  });

  const response = await handleDiscoveryWebhook(
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-discovery-secret": SHARED_HEADER_VALUE,
      },
      bodyText: JSON.stringify({
        event: DISCOVERY_WEBHOOK_EVENT,
        schemaVersion: DISCOVERY_WEBHOOK_SCHEMA_VERSION,
        sheetId: "sheet_123",
        variationKey: "var_123",
        requestedAt: "2026-04-09T12:00:00.000Z",
        discoveryProfile: {
          targetRoles: "Senior Engineer",
          groundedWebEnabled: "false",
        },
      }),
    },
    dependencies,
  );

  assert.equal(response.status, 400);
  assert.match(response.body, /groundedWebEnabled.*boolean/i);
});


// ─── Round-2 quality sweep: webhook hardening ────────────────────────────
// Cluster: worker hardening — body cap, secret compare, runStatus token.
// These pin behavior we rely on at the HTTP boundary and at every auth
// helper so future refactors can't silently regress them.

test("returns 413 when POST body exceeds MAX_BODY_BYTES", async () => {
  // Drive the body-cap reader directly: it is the boundary that produces
  // the 413 response in server.ts. We feed a stream one byte larger than
  // the configured cap and assert the typed error fires.
  const oversized = Buffer.alloc(MAX_BODY_BYTES + 1, 0x61);
  const stream = Readable.from([oversized]);

  await assert.rejects(
    // readBody only needs the async iterable + `resume()` surface of an
    // IncomingMessage; the Readable from the body buffer satisfies both.
    readBody(stream as unknown as import("node:http").IncomingMessage),
    (error: unknown) => {
      assert.ok(
        error instanceof BodyTooLargeError,
        "should throw BodyTooLargeError when body exceeds cap",
      );
      assert.equal(error.limit, MAX_BODY_BYTES);
      return true;
    },
  );

  // Sanity check the inverse: a body at exactly MAX_BODY_BYTES is allowed.
  const allowed = Buffer.alloc(MAX_BODY_BYTES, 0x61);
  const allowedStream = Readable.from([allowed]);
  const text = await readBody(
    allowedStream as unknown as import("node:http").IncomingMessage,
  );
  assert.equal(text.length, MAX_BODY_BYTES);
});

test("hasValidWebhookSecret returns secret_mismatch for a 1-char wrong header without throwing and without leaking length", async () => {
  // Both an empty and a 1-char wrong header must be categorized identically
  // ('secret_mismatch') with the same detail string. The hash-then-compare
  // implementation guarantees no length-based early return that could leak
  // the configured secret length via timing or branch differences.
  const configuredSecret = "configured-proof-abc-very-long-secret-value";

  const oneCharResult = hasValidWebhookSecret(configuredSecret, {
    "x-discovery-secret": "x",
  });
  assert.equal(oneCharResult.valid, false);
  if (oneCharResult.valid) throw new Error("unreachable");
  assert.equal(oneCharResult.category, "secret_mismatch");
  assert.match(oneCharResult.detail, /does not match/i);

  // A wrong secret of the same length must produce the SAME category +
  // detail. If a length-based early-return regressed back in, the messages
  // would diverge (and an attacker could probe length).
  const sameLengthWrong = "x".repeat(configuredSecret.length);
  const sameLenResult = hasValidWebhookSecret(configuredSecret, {
    "x-discovery-secret": sameLengthWrong,
  });
  assert.equal(sameLenResult.valid, false);
  if (sameLenResult.valid) throw new Error("unreachable");
  assert.equal(sameLenResult.category, oneCharResult.category);
  assert.equal(sameLenResult.detail, oneCharResult.detail);

  // The correct secret must still succeed (mutation-check sanity).
  const correctResult = hasValidWebhookSecret(configuredSecret, {
    "x-discovery-secret": configuredSecret,
  });
  assert.equal(correctResult.valid, true);
});

test("hasValidRunStatusToken returns false for a tampered token and for a token bound to a different runId", async () => {
  const webhookSecret = "configured-proof-abc-very-long-secret-value";
  const goodToken = createRunStatusToken(webhookSecret, "run_alpha");
  assert.ok(goodToken, "createRunStatusToken should produce a token");

  // Sanity: the good token still validates for its own runId.
  assert.equal(
    hasValidRunStatusToken({
      webhookSecret,
      runId: "run_alpha",
      providedToken: goodToken,
    }),
    true,
  );

  // Tampered token: flip one char. SHA-256-then-timingSafeEqual must reject.
  const tampered = goodToken.replace(/.$/, (c) => (c === "A" ? "B" : "A"));
  assert.notEqual(tampered, goodToken);
  assert.equal(
    hasValidRunStatusToken({
      webhookSecret,
      runId: "run_alpha",
      providedToken: tampered,
    }),
    false,
  );

  // Token issued for a different runId must not be reusable. This pins the
  // runId binding inside createRunStatusToken — if anyone removes the
  // `run-status:${runId}` HMAC scope, this assertion will fail.
  const otherRunToken = createRunStatusToken(webhookSecret, "run_beta");
  assert.equal(
    hasValidRunStatusToken({
      webhookSecret,
      runId: "run_alpha",
      providedToken: otherRunToken,
    }),
    false,
  );
});

test("F1B-RUN01-IMMUT: webhook store keeps the first terminal status against a late running write", async () => {
  const store = createDiscoveryRunStatusStore(":memory:");
  let releaseRun: ((value?: unknown) => void) | undefined;
  const backgroundRun = new Promise((resolve) => {
    releaseRun = resolve;
  });
  const dependencies = makeDependencies({
    runSynchronously: false,
    runStatusStore: store,
    runDependencies: {
      ...makeDependencies().runDependencies,
      runtimeConfig: {
        ...makeDependencies().runDependencies.runtimeConfig,
        webhookSecret: SHARED_HEADER_VALUE,
      },
    },
    runDiscovery: async (_request, trigger, runDependencies) => {
      await backgroundRun;
      return {
        run: {
          runId: runDependencies.runId || "run_queued",
          trigger,
          request: {
            event: DISCOVERY_WEBHOOK_EVENT,
            schemaVersion: DISCOVERY_WEBHOOK_SCHEMA_VERSION,
            sheetId: "sheet_123",
            variationKey: "var_123",
            requestedAt: "2026-04-09T12:00:00.000Z",
          },
          config: {
            sheetId: "sheet_123",
            mode: "hosted",
            timezone: "UTC",
            companies: [],
            includeKeywords: [],
            excludeKeywords: [],
            targetRoles: [],
            locations: [],
            remotePolicy: "",
            seniority: "",
            maxLeadsPerRun: 25,
            enabledSources: ["greenhouse"],
            schedule: { enabled: false, cron: "" },
            variationKey: "var_123",
            requestedAt: "2026-04-09T12:00:00.000Z",
          },
        },
        lifecycle: {
          runId: runDependencies.runId || "run_queued",
          trigger,
          startedAt: "2026-04-09T12:00:00.000Z",
          completedAt: "2026-04-09T12:00:01.000Z",
          state: "completed",
          companyCount: 0,
          detectionCount: 0,
          listingCount: 0,
          normalizedLeadCount: 0,
        },
        extractionResults: [],
        sourceSummary: [],
        writeResult: {
          sheetId: "sheet_123",
          appended: 0,
          updated: 0,
          skippedDuplicates: 0,
          skippedBlacklist: 0,
          warnings: [],
        },
        warnings: [],
      };
    },
  });

  const response = await handleDiscoveryWebhook(
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-discovery-secret": SHARED_HEADER_VALUE,
      },
      bodyText: JSON.stringify({
        event: DISCOVERY_WEBHOOK_EVENT,
        schemaVersion: DISCOVERY_WEBHOOK_SCHEMA_VERSION,
        sheetId: "sheet_123",
        variationKey: "var_123",
        requestedAt: "2026-04-09T12:00:00.000Z",
      }),
    },
    dependencies,
  );
  assert.equal(response.status, 202);
  releaseRun?.();
  const completed = await waitForRunStatus(
    store,
    "run_queued",
    (state) => !!(state && state.terminal),
    500,
  );
  assert.equal(completed?.status, "completed");
  assert.equal(completed?.terminal, true);
  store.put(buildRunningRunStatus(completed, "2026-04-09T12:05:00.000Z"));
  const afterLateWrite = store.get("run_queued");
  assert.equal(afterLateWrite?.status, "completed");
  assert.equal(afterLateWrite?.terminal, true);
  store.close();
});

test("F1B-RUN02-PERSIST: async work must not begin before running-status persistence succeeds", async () => {
  const events: string[] = [];
  let started = false;
  const store = {
    put(payload: { runId: string; status: string }) {
      events.push(`put:${payload.status}`);
      if (payload.status === "running") {
        throw new Error("persist failed");
      }
    },
    get() {
      return null;
    },
    close() {},
  };
  const dependencies = makeDependencies({
    runSynchronously: false,
    runStatusStore: store,
    runDependencies: {
      ...makeDependencies().runDependencies,
      runtimeConfig: {
        ...makeDependencies().runDependencies.runtimeConfig,
        webhookSecret: SHARED_HEADER_VALUE,
      },
    },
    runDiscovery: async () => {
      started = true;
      events.push("runDiscovery");
      return makeDependencies().runDiscovery(
        {} as never,
        "manual",
        {} as never,
      );
    },
  });

  let response: { status: number; body: string };
  try {
    response = await handleDiscoveryWebhook(
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-discovery-secret": SHARED_HEADER_VALUE,
        },
        bodyText: JSON.stringify({
          event: DISCOVERY_WEBHOOK_EVENT,
          schemaVersion: DISCOVERY_WEBHOOK_SCHEMA_VERSION,
          sheetId: "sheet_123",
          variationKey: "var_123",
          requestedAt: "2026-04-09T12:00:00.000Z",
        }),
      },
      dependencies,
    );
  } catch (error) {
    response = {
      status: 500,
      body: error instanceof Error ? error.message : String(error),
    };
  }

  assert.equal(started, false);
  assert.equal(events.includes("runDiscovery"), false);
  assert.equal(response.status, 500);
  assert.ok(events.indexOf("put:accepted") >= 0);
});

test("F1B-RUN05-FINAL: catastrophic async failure writes one durable history row", async () => {
  const rows: Array<{ status: string; error: string }> = [];
  let resolveHistoryWritten!: () => void;
  const historyWritten = new Promise<void>((resolve) => {
    resolveHistoryWritten = resolve;
  });
  const dependencies = makeDependencies({
    runSynchronously: false,
    runDiscovery: async () => {
      throw new Error("worker exploded mid-run");
    },
    runDependencies: {
      ...makeDependencies().runDependencies,
      runtimeConfig: {
        ...makeDependencies().runDependencies.runtimeConfig,
        webhookSecret: SHARED_HEADER_VALUE,
      },
      discoveryRunsLogger: {
        append: async (_sheetId: string, row: { status: string; error: string }) => {
          rows.push({ status: row.status, error: row.error });
          resolveHistoryWritten();
          return { ok: true, created: false };
        },
      },
      discoveryRunsSource: "worker@test",
    },
  });

  const response = await handleDiscoveryWebhook(
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-discovery-secret": SHARED_HEADER_VALUE,
      },
      bodyText: JSON.stringify({
        event: DISCOVERY_WEBHOOK_EVENT,
        schemaVersion: DISCOVERY_WEBHOOK_SCHEMA_VERSION,
        sheetId: "sheet_123",
        variationKey: "var_123",
        requestedAt: "2026-04-09T12:00:00.000Z",
      }),
    },
    dependencies,
  );
  assert.equal(response.status, 202);
  await historyWritten;
  assert.equal(rows.length, 1);
  assert.equal(rows[0].status, "failure");
  assert.match(rows[0].error, /exploded/i);
});

test("F1B-RUN05-FINAL: watchdog timeout writes one durable history row and stays idempotent", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const rows: Array<{ status: string }> = [];
  let resolveHistoryWritten!: () => void;
  const historyWritten = new Promise<void>((resolve) => {
    resolveHistoryWritten = resolve;
  });
  const dependencies = makeDependencies({
    runSynchronously: false,
    maxRunDurationMs: 15,
    runDiscovery: async () => new Promise(() => {}),
    runDependencies: {
      ...makeDependencies().runDependencies,
      runtimeConfig: {
        ...makeDependencies().runDependencies.runtimeConfig,
        webhookSecret: SHARED_HEADER_VALUE,
      },
      discoveryRunsLogger: {
        append: async (_sheetId: string, row: { status: string }) => {
          rows.push({ status: row.status });
          resolveHistoryWritten();
          return { ok: true, created: false };
        },
      },
      discoveryRunsSource: "worker@test",
    },
  });

  const response = await handleDiscoveryWebhook(
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-discovery-secret": SHARED_HEADER_VALUE,
      },
      bodyText: JSON.stringify({
        event: DISCOVERY_WEBHOOK_EVENT,
        schemaVersion: DISCOVERY_WEBHOOK_SCHEMA_VERSION,
        sheetId: "sheet_123",
        variationKey: "var_123",
        requestedAt: "2026-04-09T12:00:00.000Z",
      }),
    },
    dependencies,
  );
  assert.equal(response.status, 202);
  // BEAUDIT A12: the status backstop fires a grace window after maxRunDurationMs.
  t.mock.timers.tick(computeSafetyDelayMs(15));
  await historyWritten;
  assert.equal(rows.length, 1);
  assert.equal(rows[0].status, "partial");
});

test("STREAMLINE-B10: intentFromProfile survives parser normalize", async () => {
  let received: any = null;
  const dependencies = makeDependencies({
    runSynchronously: true,
    runDiscovery: async (req) => {
      received = req;
      return makeDependencies().runDiscovery({} as any, "manual" as any, {} as any);
    },
    runDependencies: {
      ...makeDependencies().runDependencies,
      runtimeConfig: {
        ...makeDependencies().runDependencies.runtimeConfig,
        webhookSecret: SHARED_HEADER_VALUE,
      },
    },
  });

  const response = await handleDiscoveryWebhook(
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-discovery-secret": SHARED_HEADER_VALUE,
      },
      bodyText: JSON.stringify({
        event: DISCOVERY_WEBHOOK_EVENT,
        schemaVersion: DISCOVERY_WEBHOOK_SCHEMA_VERSION,
        sheetId: "sheet_123",
        variationKey: "var_streamline",
        requestedAt: "2026-12-10T12:00:00.000Z",
        discoveryProfile: {
          targetRoles: "Director of Performance Marketing",
          remotePolicy: "",
          seniority: "",
          intentFromProfile: true,
        },
      }),
    },
    dependencies,
  );

  assert.ok([200, 202].includes(response.status), response.body);
  assert.equal(received?.discoveryProfile?.intentFromProfile, true);
});

test("STREAMLINE-2b: companyScope named_or_proven survives parser normalize; other values are dropped", async () => {
  const send = async (companyScope: unknown) => {
    let received: any = null;
    const dependencies = makeDependencies({
      runSynchronously: true,
      runDiscovery: async (req) => {
        received = req;
        return makeDependencies().runDiscovery({} as any, "manual" as any, {} as any);
      },
      runDependencies: {
        ...makeDependencies().runDependencies,
        runtimeConfig: { ...makeDependencies().runDependencies.runtimeConfig, webhookSecret: SHARED_HEADER_VALUE },
      },
    });
    const response = await handleDiscoveryWebhook(
      {
        method: "POST",
        headers: { "content-type": "application/json", "x-discovery-secret": SHARED_HEADER_VALUE },
        bodyText: JSON.stringify({
          event: DISCOVERY_WEBHOOK_EVENT,
          schemaVersion: DISCOVERY_WEBHOOK_SCHEMA_VERSION,
          sheetId: "sheet_123",
          variationKey: "var_scope",
          requestedAt: "2026-12-10T12:00:00.000Z",
          discoveryProfile: { targetRoles: "Head of Growth", companyScope },
        }),
      },
      dependencies,
    );
    return { response, received };
  };
  const ok = await send("named_or_proven");
  assert.ok([200, 202].includes(ok.response.status), ok.response.body);
  assert.equal(ok.received?.discoveryProfile?.companyScope, "named_or_proven");
  const bad = await send("everything");
  assert.equal(bad.response.status, 400, "schema enum rejects unknown scopes");
});

test("STREAMLINE v2-B7: a profile-marked block without roles passes the parser; an unmarked one does not", async () => {
  const send = async (discoveryProfile: Record<string, unknown>) => {
    const dependencies = makeDependencies({
      runSynchronously: true,
      runDependencies: {
        ...makeDependencies().runDependencies,
        runtimeConfig: {
          ...makeDependencies().runDependencies.runtimeConfig,
          webhookSecret: SHARED_HEADER_VALUE,
        },
      },
    });
    return handleDiscoveryWebhook(
      {
        method: "POST",
        headers: { "content-type": "application/json", "x-discovery-secret": SHARED_HEADER_VALUE },
        bodyText: JSON.stringify({
          event: DISCOVERY_WEBHOOK_EVENT,
          schemaVersion: DISCOVERY_WEBHOOK_SCHEMA_VERSION,
          sheetId: "sheet_123",
          variationKey: "var_blank_profile",
          requestedAt: "2026-12-10T12:00:00.000Z",
          discoveryProfile,
        }),
      },
      dependencies,
    );
  };
  const unmarked = await send({ targetRoles: "", remotePolicy: "", seniority: "" });
  assert.equal(unmarked.status, 400);
  assert.match(unmarked.body, /cannot both be blank/);
  const marked = await send({ targetRoles: "", remotePolicy: "", seniority: "", intentFromProfile: true });
  assert.doesNotMatch(marked.body, /cannot both be blank/, "the parser defers to the company preflight");
});
