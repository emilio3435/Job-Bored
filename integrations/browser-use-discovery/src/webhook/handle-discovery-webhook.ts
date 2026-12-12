import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { Ajv2020 } from "ajv/dist/2020.js";
import addFormatsModule from "ajv-formats";

import {
  DISCOVERY_RUN_TRIGGERS,
  SOURCE_PRESET_VALUES,
} from "../contracts.ts";
import type {
  DiscoveryWebhookAck,
  DiscoveryRunStatusPayload,
  DiscoveryWebhookRequestV1,
  DiscoveryRunTrigger,
  SourcePreset,
  StoredWorkerConfig,
} from "../contracts.ts";
import type {
  RunDiscoveryDependencies,
  RunDiscoveryResult,
} from "../run/run-discovery.ts";
import type { DiscoveryRunProgress } from "../run/run-progress.ts";
import {
  buildAcceptedRunStatus,
  buildCompletedRunStatus,
  buildFailedRunStatus,
  buildRunningRunStatus,
  buildRunStatusPath,
  type DiscoveryRunStatusStore,
} from "../state/run-status-store.ts";
import { buildEffectiveIntent } from "../discovery/effective-intent.ts";
import {
  PLACEHOLDER_SHEET_ID,
  validateSheetsCredentialReadiness,
} from "../sheets/credential-readiness.ts";
import {
  buildDiscoveryRunLogRowFromStatus,
  createTerminalHistoryFinalizer,
} from "../sheets/discovery-runs-writer.ts";
import {
  appendRunStatusToken,
  createRunStatusToken,
} from "./run-status-auth.ts";
import {
  guardWriterWithSignal,
  runAsyncLifecycle,
  type RunCancelRegistry,
} from "./run-async-lifecycle.ts";

export type WebhookRequestLike = {
  method: string;
  headers: Record<string, string | string[] | undefined>;
  bodyText: string;
};

export type WebhookResponseLike = {
  status: number;
  headers: Record<string, string>;
  body: string;
};

/** Reserve admission synchronously, including the awaited preflight window. */
export function createDiscoveryRunAdmission(isRunActive: () => boolean) {
  let pending = false;
  return {
    isPending: () => pending,
    tryAcquire(): (() => void) | null {
      if (pending || isRunActive()) return null;
      pending = true;
      return () => { pending = false; };
    },
  };
}

/**
 * Sol nightly-worker-B1: a run the worker starts for itself (the Mac app's
 * nightly POST /runs, after its app-token gate). Passed in process only,
 * never read from a request body: the run id lives in the server-only
 * `nightly_` namespace and the nightly marker is saved with the run.
 */
export type TrustedRunIdentity = {
  runId: string;
  nightly: { night: string };
};

/** Idempotency keys a webhook caller may not use (the nightly namespace). */
const RESERVED_IDEMPOTENCY_KEY = /^nightly[_:]/i;

export type HandleWebhookDependencies = {
  /** Sol nightly-worker-B1: set only by the in-process nightly handler. */
  trustedRun?: TrustedRunIdentity;
  runSynchronously?: boolean;
  asyncPollAfterMs?: number;
  now?(): Date;
  log?(event: string, details: Record<string, unknown>): void;
  runStatusPathForRun?(runId: string): string;
  runStatusStore?: DiscoveryRunStatusStore;
  runDiscovery(
    request: DiscoveryWebhookRequestV1,
    trigger: "manual" | "scheduled",
    dependencies: RunDiscoveryDependencies,
  ): Promise<RunDiscoveryResult>;
  runDependencies: RunDiscoveryDependencies;
  /**
   * Optional factory used when the request body carries a per-run
   * `googleAccessToken`. Lets the handler build a fresh pipeline writer that
   * authenticates with the user's request-time token instead of the global
   * service account / OAuth credential. When omitted, the handler reuses
   * `runDependencies.pipelineWriter` and the per-request token is ignored.
   */
  createPipelineWriterForRequest?(
    runtimeConfigOverride: RunDiscoveryDependencies["runtimeConfig"],
  ): RunDiscoveryDependencies["pipelineWriter"];
  createDiscoveryRunsLoggerForRequest?(
    runtimeConfigOverride: RunDiscoveryDependencies["runtimeConfig"],
  ): RunDiscoveryDependencies["discoveryRunsLogger"];
  includeRunStatusToken?: boolean;
  /**
   * Maximum duration in milliseconds for an async run before it is forcibly
   * terminalized. Defaults to 3 hours (10800000ms) if not specified.
   * This guarantees that async runs cannot stall indefinitely in running state.
   */
  maxRunDurationMs?: number;
  /**
   * BEAUDIT A21: registry of live async runs that `POST /runs/:id/cancel`
   * can abort. When omitted, async runs are not cancellable.
   */
  cancelRegistry?: RunCancelRegistry;
  /**
   * HOLES HUNT §0.9: set only on the worker's own hunt dispatcher, never from
   * a request. A run with no Sheet credential is not refused: it executes,
   * its write fails, and it ends write_failed holding its leads ("awaiting
   * sheet write") until the dashboard flushes them through
   * POST /runs/:id/retry-write. See docs/INTERFACE-HUNTS.md §5.
   */
  allowMissingSheetsCredential?: boolean;
  admission?: ReturnType<typeof createDiscoveryRunAdmission>;
};

// Default maximum async run duration: 3 hours (HOLES §0.11). Discovery runs in
// the background; per-source timeouts still provide narrower stuck-lane bounds.
// A run carried by the dashboard's Google token gets the same budget: if the
// token expires before the Sheet write, the run ends write_failed with its
// leads kept, and the dashboard refreshes the token and retries the write.
export const DEFAULT_MAX_RUN_DURATION_MS = 3 * 60 * 60 * 1000;

export async function handleDiscoveryWebhook(
  request: WebhookRequestLike,
  dependencies: HandleWebhookDependencies,
): Promise<WebhookResponseLike> {
  if (String(request.method || "").toUpperCase() !== "POST") {
    return jsonResponse(
      405,
      {
        ok: false,
        message: "Method not allowed",
      },
      {
        allow: "POST,OPTIONS",
      },
    );
  }

  const authCheck = hasValidWebhookSecret(
    dependencies.runDependencies.runtimeConfig.webhookSecret,
    request.headers,
  );
  if (!authCheck.valid) {
    return jsonResponse(401, {
      ok: false,
      message: "Unauthorized discovery webhook request.",
      auth: {
        category: authCheck.category,
        detail: authCheck.detail,
        ...(authCheck.remediation ? { remediation: authCheck.remediation } : {}),
      },
    });
  }

  const parsed = parseWebhookRequest(request.bodyText);
  if (!parsed.ok) {
    return jsonResponse(400, {
      ok: false,
      message: parsed.message,
      ...(parsed.detail ? { detail: parsed.detail } : {}),
      ...(parsed.remediation ? { remediation: parsed.remediation } : {}),
    });
  }

  if (isAuthProbeRequest(request.headers)) {
    dependencies.log?.("discovery.auth_probe.accepted", {
      sheetId: parsed.request.sheetId,
      variationKey: parsed.request.variationKey,
    });
    return jsonResponse(200, {
      ok: true,
      message: "Discovery webhook auth accepted.",
      probe: "auth",
    });
  }

  // LIFECYCLE-1: a redelivery of the same logical run must resolve to the same
  // runId instead of minting a fresh one. The request carries no idempotency
  // key and the runId is server-minted, so the identity has to come from the
  // request itself: sheetId + variationKey + requestedAt. Derived only when a
  // run-status store exists to look the original up in (and `requestedAt` is a
  // real timestamp), so a store-less caller keeps today's random runId.
  const derivedRunId = dependencies.runStatusStore
    ? deriveIdempotentRunId(parsed.request)
    : null;
  const trustedRun = dependencies.trustedRun?.runId ? dependencies.trustedRun : null;
  // A trusted run answers replays by its own id; otherwise the derived one.
  const replayRunId = trustedRun ? trustedRun.runId : derivedRunId;
  const runId =
    trustedRun?.runId ||
    dependencies.runDependencies.runId ||
    derivedRunId ||
    createRunId(dependencies.runDependencies.randomId);
  const dispatchTrigger = dispatchTriggerFromRequest(parsed.request.trigger);
  const now = dependencies.now || (() => new Date());
  const acceptedAt = now().toISOString();
  const statusPathBuilder =
    dependencies.runStatusPathForRun || buildRunStatusPath;
  const baseStatusPath = statusPathBuilder(runId);
  const statusPath = dependencies.includeRunStatusToken
    ? appendRunStatusToken(
        baseStatusPath,
        createRunStatusToken(
          dependencies.runDependencies.runtimeConfig.webhookSecret,
          runId,
        ),
      )
    : baseStatusPath;
  const pollAfterMs = Math.max(1000, dependencies.asyncPollAfterMs || 2000);
  const baseRunLogger = dependencies.runDependencies.log;
  const logRunEvent = (
    event: string,
    details: Record<string, unknown>,
  ): void => {
    baseRunLogger?.(event, details);
    dependencies.log?.(event, details);
  };

  // Per-request Google access token (the dashboard's GIS sign-in path). Held
  // ONLY in this scope; never persisted, never logged, stripped from the
  // request object handed downstream so it cannot leak through run.request.
  const requestGoogleAccessToken =
    typeof parsed.request.googleAccessToken === "string"
      ? parsed.request.googleAccessToken.trim()
      : "";
  const requestForRun: DiscoveryWebhookRequestV1 = requestGoogleAccessToken
    ? (() => {
        const { googleAccessToken: _omitToken, ...rest } = parsed.request;
        return rest as DiscoveryWebhookRequestV1;
      })()
    : parsed.request;

  const baseRunDependencies: RunDiscoveryDependencies = {
    ...dependencies.runDependencies,
    runId,
    log: logRunEvent,
    checkpointSelectedLeads: (sheetId, leads) => {
      dependencies.runDependencies.checkpointSelectedLeads?.(sheetId, leads);
      if (!dependencies.runStatusStore) return;
      const current = dependencies.runStatusStore?.get(runId);
      if (!current || current.terminal) throw new Error("Cannot save selected leads for a run that is no longer running.");
      dependencies.runStatusStore?.put({
        ...current,
        selectedLeads: leads,
        updatedAt: now().toISOString(),
      });
    },
    checkpointRunProgress: (progress: DiscoveryRunProgress) => {
      try {
        const current = dependencies.runStatusStore?.get(runId);
        if (!current || current.terminal) return;
        dependencies.runStatusStore?.put({
          ...current,
          progress,
          updatedAt: progress.checkpointedAt,
        });
      } catch (error) {
        logRunEvent("discovery.run_status.checkpoint_write_failed", {
          runId,
          phase: progress.phase,
          sequence: progress.sequence,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    },
  };
  const runDependencies: RunDiscoveryDependencies =
    requestGoogleAccessToken
      ? (() => {
          const overrideRuntimeConfig = {
            ...baseRunDependencies.runtimeConfig,
            googleAccessToken: requestGoogleAccessToken,
          };
          return {
            ...baseRunDependencies,
            runtimeConfig: overrideRuntimeConfig,
            pipelineWriter: dependencies.createPipelineWriterForRequest
              ? dependencies.createPipelineWriterForRequest(
                  overrideRuntimeConfig,
                )
              : baseRunDependencies.pipelineWriter,
            discoveryRunsLogger:
              dependencies.createDiscoveryRunsLoggerForRequest?.(
                overrideRuntimeConfig,
              ) ?? baseRunDependencies.discoveryRunsLogger,
          };
        })()
      : baseRunDependencies;

  const runMode = dependencies.runSynchronously ? "sync" : "async";
  // Replays of an already registered run cannot start new work. Otherwise
  // reserve admission before preflight awaits, without writing status early.
  const knownReplay = replayRunId && runId === replayRunId && dependencies.runStatusStore?.get(runId);
  const releaseAdmission = knownReplay || !dependencies.admission
    ? () => {}
    : dependencies.admission.tryAcquire();
  if (!releaseAdmission) {
    return jsonResponse(409, {
      ok: false,
      reason: "run_active",
      message: "A discovery run is active; retry when the worker is idle.",
    });
  }
  const acceptedStatus = buildAcceptedRunStatus({
    runId,
    trigger: dispatchTrigger,
    request: {
      sheetId: parsed.request.sheetId,
      variationKey: parsed.request.variationKey,
      requestedAt: parsed.request.requestedAt,
    },
    acceptedAt,
    ...(trustedRun ? { nightly: { night: trustedRun.nightly.night } } : {}),
  });
  try {
    const preflight = await validateDiscoveryPreflight(
      parsed.request,
      runDependencies,
      { allowMissingSheetsCredential: dependencies.allowMissingSheetsCredential === true },
    );
    if (preflight) {
      dependencies.log?.("discovery.run.preflight_failed", {
        runId,
        mode: runMode,
        sheetId: parsed.request.sheetId,
        variationKey: parsed.request.variationKey,
        message: preflight.message,
      });
      return jsonResponse(preflight.status, {
        ok: false,
        message: preflight.message,
        ...(preflight.detail ? { detail: preflight.detail } : {}),
        ...(preflight.remediation ? { remediation: preflight.remediation } : {}),
      });
    }

    dependencies.log?.("discovery.request.validated", {
      runId,
      mode: runMode,
      sheetId: parsed.request.sheetId,
      variationKey: parsed.request.variationKey,
    });

    // LIFECYCLE-1: duplicate delivery short circuit. Sits after preflight and
    // immediately before the first run-status side effect, so the order
    // invariant (method -> auth -> parse -> token strip -> preflight -> first
    // status write -> run) is unchanged. The caller gets the ORIGINAL runId and
    // statusPath back, so its poller latches onto the live run instead of a
    // second one; no second run, no second history finalizer, no second Sheet
    // write.
    if (replayRunId && runId === replayRunId) {
      const existing = dependencies.runStatusStore?.get(runId);
      if (existing) {
        const {
          selectedLeads: _selectedLeads,
          appendedRows: _appendedRows,
          uncertainRows: _uncertainRows,
          nightly: _nightly,
          ...publicStatus
        } = existing;
        dependencies.log?.("discovery.request.duplicate_delivery_ignored", {
          runId,
          mode: runMode,
          sheetId: parsed.request.sheetId,
          variationKey: parsed.request.variationKey,
          existingStatus: existing.status,
        });
        return existing.terminal
          ? jsonResponse(200, {
              ok: true,
              kind: "completed_sync",
              runId,
              message: existing.message,
              statusPath,
              outcome: publicStatus,
            } satisfies DiscoveryWebhookAck)
          : jsonResponse(202, {
              ok: true,
              kind: "accepted_async",
              runId,
              message: existing.message,
              statusPath,
              pollAfterMs,
            } satisfies DiscoveryWebhookAck);
      }
    }

    dependencies.runStatusStore?.put(acceptedStatus);
  } finally {
    // The accepted status now makes the worker busy; refusals and exceptions
    // release the preflight reservation without registering a phantom run.
    releaseAdmission();
  }

  const historyFinalizer = createTerminalHistoryFinalizer({
    runId,
    logger: runDependencies.discoveryRunsLogger,
    log: logRunEvent,
  });
  const dispatchDependencies: RunDiscoveryDependencies =
    runDependencies.discoveryRunsLogger
      ? {
          ...runDependencies,
          discoveryRunsLogger: {
            append(sheetId, row) {
              return historyFinalizer.finalize(sheetId, row);
            },
          },
        }
      : runDependencies;
  const writeHistoryFromStatus = (statusPayload: DiscoveryRunStatusPayload) => {
    const sheetId = String(
      statusPayload.request?.sheetId || parsed.request.sheetId || "",
    ).trim();
    if (!sheetId) return;
    void historyFinalizer.finalize(
      sheetId,
      buildDiscoveryRunLogRowFromStatus(statusPayload, {
        source: runDependencies.discoveryRunsSource || "worker",
        trigger: parsed.request.trigger,
      }),
    );
  };

  if (dependencies.runSynchronously) {
    const startedAt = now().toISOString();
    dependencies.runStatusStore?.put(
      buildRunningRunStatus(acceptedStatus, startedAt),
    );
    try {
      dependencies.log?.("discovery.run.started", {
        runId,
        mode: runMode,
        sheetId: parsed.request.sheetId,
        variationKey: parsed.request.variationKey,
      });
      const result = await dependencies.runDiscovery(
        requestForRun,
        dispatchTrigger,
        dispatchDependencies,
      );
      const completedStatus = buildCompletedRunStatus(result, {
        acceptedAt,
        startedAt,
      });
      dependencies.runStatusStore?.put(completedStatus);
      dependencies.log?.("discovery.run.completed", {
        runId,
        mode: runMode,
        state: result.lifecycle.state,
        companyCount: result.lifecycle.companyCount,
        listingCount: result.lifecycle.listingCount,
        normalizedLeadCount: result.lifecycle.normalizedLeadCount,
        appended: result.writeResult.appended,
        updated: result.writeResult.updated,
        warnings: result.warnings.length,
        sourceSummary: result.sourceSummary.map((entry) => ({
          sourceId: entry.sourceId,
          warningCount: entry.warnings.length,
          ...(entry.warnings.length ? { warnings: entry.warnings } : {}),
        })),
      });
      return jsonResponse(200, {
        ok: true,
        kind: "completed_sync",
        runId,
        message: completedStatus.message,
        statusPath,
        outcome: (({ appendedRows: _appendedRows, uncertainRows: _uncertainRows, nightly: _nightly, ...publicStatus }) => publicStatus)(completedStatus),
      } satisfies DiscoveryWebhookAck);
    } catch (error) {
      const failedStatus = buildFailedRunStatus(
        acceptedStatus,
        error,
        now().toISOString(),
      );
      dependencies.runStatusStore?.put(failedStatus);
      writeHistoryFromStatus(failedStatus);
      dependencies.log?.("discovery.run.failed", {
        runId,
        mode: runMode,
        error: error instanceof Error ? error.message : String(error),
      });
      return jsonResponse(500, {
        ok: false,
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }

  dependencies.log?.("discovery.run.accepted", {
    runId,
    mode: runMode,
    sheetId: parsed.request.sheetId,
    variationKey: parsed.request.variationKey,
  });

  const startedAt = now().toISOString();
  const maxRunDurationMs =
    dependencies.maxRunDurationMs ?? DEFAULT_MAX_RUN_DURATION_MS;
  const runningStatus = buildRunningRunStatus(acceptedStatus, startedAt);
  try {
    dependencies.runStatusStore?.put(runningStatus);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    dependencies.log?.("discovery.run_status.running_persist_failed", {
      runId,
      mode: runMode,
      error: detail,
    });
    return jsonResponse(500, {
      ok: false,
      message: "Discovery run status could not be persisted before dispatch.",
      detail,
    });
  }

  // BEAUDIT A12: one lifecycle for async discovery and async ingest. The
  // run-wide AbortController in run-discovery.ts (run-abort.ts) ends the run
  // at maxRunDurationMs and writes the real terminal status; the lifecycle's
  // safety timer is only a STATUS backstop and fires after a grace window, so
  // it no longer races that real abort path. The lifecycle's own
  // AbortSignal (cancel, A21) is linked into runDiscovery's abortSignal.
  runAsyncLifecycle({
    runId,
    runMode: "async",
    maxRunDurationMs,
    runStatusStore: dependencies.runStatusStore,
    runningStatus,
    now,
    log: dependencies.log,
    eventPrefix: "discovery.run",
    cancelRegistry: dependencies.cancelRegistry,
    work: (signal, writes) =>
      dependencies.runDiscovery(requestForRun, dispatchTrigger, {
        ...dispatchDependencies,
        // A21: once cancelled, no Sheet write of this run may start.
        ...(dispatchDependencies.pipelineWriter
          ? {
              pipelineWriter: guardWriterWithSignal(
                dispatchDependencies.pipelineWriter,
                signal,
                writes,
              ),
            }
          : {}),
        abortSignal: dispatchDependencies.abortSignal
          ? AbortSignal.any([dispatchDependencies.abortSignal, signal])
          : signal,
      }),
    buildTerminalStatus: (result) =>
      buildCompletedRunStatus(result, {
        acceptedAt,
        startedAt,
      }),
    onTerminal: (status, source) => {
      // A completed run already wrote its own DiscoveryRuns row through the
      // finalizer; every other terminal source writes it from the status.
      if (source !== "completed") writeHistoryFromStatus(status);
    },
    onCompleted: (result) => {
      dependencies.log?.("discovery.run.completed", {
        runId,
        mode: runMode,
        state: result.lifecycle.state,
        companyCount: result.lifecycle.companyCount,
        listingCount: result.lifecycle.listingCount,
        normalizedLeadCount: result.lifecycle.normalizedLeadCount,
        appended: result.writeResult.appended,
        updated: result.writeResult.updated,
        warnings: result.warnings.length,
        sourceSummary: result.sourceSummary.map((entry) => ({
          sourceId: entry.sourceId,
          warningCount: entry.warnings.length,
          ...(entry.warnings.length ? { warnings: entry.warnings } : {}),
        })),
      });
    },
    onFailed: (error) => {
      const message = error instanceof Error ? error.message : String(error);
      dependencies.log?.("discovery.run.failed", {
        runId,
        mode: runMode,
        error: message,
      });
      console.error("[browser-use-discovery] async discovery failed:", message);
    },
  });

  return jsonResponse(202, {
    ok: true,
    kind: "accepted_async",
    runId,
    message: acceptedStatus.message,
    statusPath,
    pollAfterMs,
  });
}

export function formatWebhookAck(ack: DiscoveryWebhookAck): string {
  return JSON.stringify(ack);
}

type DiscoveryPreflightFailure = {
  status: number;
  message: string;
  detail?: string;
  remediation?: string;
};

/**
 * BEAUDIT A7: the published request schema is enforced, not just documented.
 * The hand checks below run first (their messages are precise and tested);
 * the schema then runs as the final gate so the schema and the parser accept
 * and reject exactly the same bodies. The only parser-only rule is blank
 * effective intent, which JSON Schema cannot express.
 */
const DISCOVERY_WEBHOOK_SCHEMA_PATH = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "..",
  "..",
  "schemas",
  "discovery-webhook-request.v1.schema.json",
);
const webhookSchemaAjv = new Ajv2020({ allErrors: true, strict: false });
addFormatsModule.default(webhookSchemaAjv);
const validateWebhookRequestSchema = webhookSchemaAjv.compile(
  JSON.parse(readFileSync(DISCOVERY_WEBHOOK_SCHEMA_PATH, "utf8")),
);

const MAX_IDEMPOTENCY_KEY_LENGTH = 200;

/** A Sheet id that is actually configured — the shipped placeholder is not. */
function normalizeConfiguredSheetId(raw: unknown): string {
  const value = String(raw || "").trim();
  return value === PLACEHOLDER_SHEET_ID ? "" : value;
}

async function validateDiscoveryPreflight(
  request: DiscoveryWebhookRequestV1,
  runDependencies: RunDiscoveryDependencies,
  options: { allowMissingSheetsCredential?: boolean } = {},
): Promise<DiscoveryPreflightFailure | null> {
  let storedConfig: StoredWorkerConfig;
  try {
    storedConfig = await runDependencies.loadStoredWorkerConfig(request.sheetId);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      status: 500,
      message: "Discovery worker config could not be loaded.",
      detail: message,
    };
  }

  let resolvedConfig;
  if (typeof runDependencies.mergeDiscoveryConfig === "function") {
    try {
      resolvedConfig = runDependencies.mergeDiscoveryConfig(storedConfig, request);
    } catch (error) {
      return {
        status: 500,
        message: "Discovery worker config could not be resolved.",
        detail: error instanceof Error ? error.message : String(error),
      };
    }
  }
  if (resolvedConfig?.allowlistResolution?.mode === "blocked_unresolved") {
    const unknown = resolvedConfig.allowlistResolution.unknown.join(", ");
    return {
      status: 400,
      message: "companyAllowlist did not match the configured company catalog.",
      detail: unknown
        ? `Unknown companyAllowlist entries: ${unknown}.`
        : "The companyAllowlist could not be resolved.",
      remediation:
        "Choose companies from the configured catalog, or explicitly set allowUnrestrictedFallback to true.",
    };
  }

  // NOTE: Empty companies array is now allowed (unrestricted company scope).
  // VAL-API-010: Empty companies config must not hard-fail preflight when intent is non-blank.
  // VAL-API-011: Blank-intent guardrail still fails closed when companies is empty,
  // even under unrestricted company scope. This catches the case where discoveryProfile
  // is absent or both targetRoles and keywordsInclude are blank.

  const companiesEmpty = resolvedConfig
    ? resolvedConfig.companies.length === 0 &&
      (resolvedConfig.atsCompanies || []).length === 0
    : !Array.isArray(storedConfig.companies) || storedConfig.companies.length === 0;

  if (companiesEmpty) {
    const effectiveIntent = buildEffectiveIntent({
      discoveryProfile: request.discoveryProfile,
      mergedUserProfile: request.mergedUserProfile,
    });
    if (effectiveIntent.blank) {
      // Blank intent with empty companies → explicit 400 failure
      return {
        status: 400,
        message:
          "Discovery intent cannot be blank when no target companies are configured.",
        detail:
          "Either provide target companies in the worker config, or provide explicit search intent (targetRoles or keywordsInclude) to run unrestricted discovery.",
        remediation:
          "Use the AI Suggester tab to generate role keywords, or add at least one company to the worker config, or provide explicit targetRoles (e.g., 'Senior Engineer') or keywordsInclude (e.g., 'AI,python') in your discoveryProfile.",
      };
    }
    // Non-blank intent with empty companies → allowed (unrestricted discovery)
  }

  // The id a fresh worker-config.json ships with is not a configured Sheet.
  // Accepting it sent the run on to a credential probe that asked Google for a
  // spreadsheet literally named YOUR_SHEET_ID_HERE, 404'd, and blamed a
  // perfectly good service-account key (2026-09-02). Normalized once here, so
  // an explicit placeholder in the payload is refused the same as a stored one.
  const requestSheetId = normalizeConfiguredSheetId(request.sheetId);
  const storedSheetId = normalizeConfiguredSheetId(storedConfig.sheetId);
  if (!requestSheetId) {
    const usingStoredSheet =
      runDependencies.runtimeConfig.runMode === "local" && !!storedSheetId;
    // Falls THROUGH to the credential check when the stored Sheet is usable.
    // Returning here skipped it, and a worker with no Google credential
    // answered 202 "run queued" instead of the 409 that names the problem.
    if (!usingStoredSheet) {
      const sawPlaceholder =
        String(request.sheetId || "").trim() === PLACEHOLDER_SHEET_ID ||
        String(storedConfig.sheetId || "").trim() === PLACEHOLDER_SHEET_ID;
      return {
        status: 400,
        message: "sheetId is required.",
        detail: storedSheetId
          ? "Hosted worker requests must include sheetId explicitly; local worker config defaults are only accepted in local mode."
          : sawPlaceholder
            ? "No Google Sheet is connected yet: the request carried no sheetId and the worker config still holds its placeholder. Discovery writes results to your pipeline Sheet, so it needs one."
            : "Provide `sheetId` in the webhook payload, or set `sheetId` in the local worker config before retrying.",
        ...(sawPlaceholder
          ? {
              remediation:
                "Finish setup in the dashboard — its first step connects or creates your pipeline Sheet — then run discovery again.",
            }
          : {}),
      };
    }
  }

  const resolvedSheetId =
    requestSheetId ||
    (runDependencies.runtimeConfig.runMode === "local" ? storedSheetId : "");

  const sheetsCredentialReadiness = await validateSheetsCredentialReadiness(
    runDependencies.runtimeConfig,
    {
      now: runDependencies.now,
      sheetId: resolvedSheetId,
    },
  );
  if (!sheetsCredentialReadiness.configured && !options.allowMissingSheetsCredential) {
    return {
      status: 409,
      message:
        sheetsCredentialReadiness.message ||
        "Discovery worker has no Google Sheets credential configured.",
      ...(sheetsCredentialReadiness.detail
        ? { detail: sheetsCredentialReadiness.detail }
        : {}),
      ...(sheetsCredentialReadiness.remediation
        ? { remediation: sheetsCredentialReadiness.remediation }
        : {}),
    };
  }


  return null;
}
function parseWebhookRequest(
  bodyText: string,
):
  | { ok: true; request: DiscoveryWebhookRequestV1 }
  | { ok: false; message: string; detail?: string; remediation?: string } {
  let payload: unknown;
  try {
    payload = JSON.parse(String(bodyText || ""));
  } catch {
    return { ok: false, message: "Request body must be valid JSON." };
  }
  if (!isPlainObject(payload)) {
    return { ok: false, message: "Request body must be a JSON object." };
  }

  const event = stringValue(payload.event);
  const schemaVersion = Number(payload.schemaVersion);
  const sheetId = stringValue(payload.sheetId);
  const variationKey = stringValue(payload.variationKey);
  const requestedAt = stringValue(payload.requestedAt);
  const discoveryProfile = payload.discoveryProfile;
  const googleAccessToken = stringValue(payload.googleAccessToken);

  if (event !== "command-center.discovery") {
    return { ok: false, message: "event must be command-center.discovery." };
  }
  if (schemaVersion !== 1) {
    return { ok: false, message: "schemaVersion must be 1." };
  }
  if (!variationKey) {
    return { ok: false, message: "variationKey is required." };
  }
  if (!requestedAt || Number.isNaN(Date.parse(requestedAt))) {
    return {
      ok: false,
      message: "requestedAt must be a valid ISO timestamp.",
    };
  }
  if (
    discoveryProfile != null &&
    (typeof discoveryProfile !== "object" || Array.isArray(discoveryProfile))
  ) {
    return {
      ok: false,
      message: "discoveryProfile must be an object when present.",
    };
  }

  // Validate sourcePreset enum when provided inside discoveryProfile.
  if (isPlainObject(discoveryProfile)) {
    if (
      "groundedWebEnabled" in discoveryProfile &&
      typeof discoveryProfile.groundedWebEnabled !== "boolean"
    ) {
      return {
        ok: false,
        message:
          "discoveryProfile.groundedWebEnabled must be a boolean when present.",
      };
    }
    if ("sourcePreset" in discoveryProfile) {
      const sourcePreset = discoveryProfile.sourcePreset;
      if (typeof sourcePreset !== "string") {
        return {
          ok: false,
          message:
            "discoveryProfile.sourcePreset must be a string when present.",
        };
      }
      if (
        !(SOURCE_PRESET_VALUES as readonly string[]).includes(sourcePreset)
      ) {
        return {
          ok: false,
          message: `discoveryProfile.sourcePreset must be one of: ${SOURCE_PRESET_VALUES.join(", ")}. Received: "${sourcePreset}".`,
        };
      }
    }

    // Reject contradictory legacy enabledSources alongside explicit sourcePreset.
    if (
      "sourcePreset" in discoveryProfile &&
      "enabledSources" in discoveryProfile
    ) {
      return {
        ok: false,
        message:
          "discoveryProfile.sourcePreset and discoveryProfile.enabledSources are mutually exclusive. Use sourcePreset as the canonical source selection field.",
      };
    }

    // VAL-API-006/VAL-API-008 / F1C-DISC03: Run intent must be request-authoritative.
    // The shared effective-intent helper treats searchPlan, profileSnapshot, and
    // mergedUserProfile as intent — not just top-level discoveryProfile fields.
    const profile = discoveryProfile as Record<string, unknown>;
    const effectiveIntent = buildEffectiveIntent({
      discoveryProfile: profile,
      mergedUserProfile: isPlainObject(payload.mergedUserProfile)
        ? payload.mergedUserProfile
        : null,
    });
    if (effectiveIntent.blank) {
      return {
        ok: false,
        message:
          "discoveryProfile.targetRoles and discoveryProfile.keywordsInclude cannot both be blank or missing.",
        detail:
          "Discovery intent requires at least one search criteria. Neither targetRoles nor keywordsInclude was provided, or both were blank.",
        remediation:
          "Use the AI Suggester tab to generate role keywords, or provide explicit targetRoles (e.g., 'Senior Engineer') or keywordsInclude (e.g., 'AI,python') values in your discoveryProfile.",
      };
    }

    // VAL-API-004: Validate ultraPlanTuning control-plane fields.
    // Malformed control-plane fields fail closed with explicit 400 errors.
    if ("ultraPlanTuning" in profile) {
      const ultraPlanTuning = profile.ultraPlanTuning;
      if (ultraPlanTuning != null && typeof ultraPlanTuning !== "object") {
        return {
          ok: false,
          message:
            "discoveryProfile.ultraPlanTuning must be an object when present.",
        };
      }
      if (typeof ultraPlanTuning === "object" && ultraPlanTuning !== null) {
        const tuning = ultraPlanTuning as Record<string, unknown>;
        // Validate boolean fields
        for (const field of [
          "multiQueryEnabled",
          "retryBroadeningEnabled",
          "parallelCompanyProcessingEnabled",
        ]) {
          if (field in tuning && typeof tuning[field] !== "boolean") {
            return {
              ok: false,
              message: `discoveryProfile.ultraPlanTuning.${field} must be a boolean when present. Received: ${JSON.stringify(tuning[field])}`,
            };
          }
        }
        // Reject unknown keys
        const knownKeys = new Set([
          "multiQueryEnabled",
          "retryBroadeningEnabled",
          "parallelCompanyProcessingEnabled",
        ]);
        for (const key of Object.keys(tuning)) {
          if (!knownKeys.has(key)) {
            return {
              ok: false,
              message: `discoveryProfile.ultraPlanTuning contains unknown field "${key}". Known fields: ${[...knownKeys].join(", ")}.`,
            };
          }
        }
      }
    }

    // VAL-API-004: Validate groundedSearchTuning control-plane fields.
    // Malformed control-plane fields fail closed with explicit 400 errors.
    if ("groundedSearchTuning" in profile) {
      const groundedSearchTuning = profile.groundedSearchTuning;
      if (groundedSearchTuning != null && typeof groundedSearchTuning !== "object") {
        return {
          ok: false,
          message:
            "discoveryProfile.groundedSearchTuning must be an object when present.",
        };
      }
      if (typeof groundedSearchTuning === "object" && groundedSearchTuning !== null) {
        const tuning = groundedSearchTuning as Record<string, unknown>;
        // Validate numeric fields
        for (const field of [
          "maxResultsPerCompany",
          "maxPagesPerCompany",
          "maxRuntimeMs",
          "maxTokensPerQuery",
        ]) {
          if (
            field in tuning &&
            (typeof tuning[field] !== "number" || !Number.isFinite(tuning[field]))
          ) {
            return {
              ok: false,
              message: `discoveryProfile.groundedSearchTuning.${field} must be a finite number when present. Received: ${JSON.stringify(tuning[field])}`,
            };
          }
        }
        // Reject unknown keys
        const knownKeys = new Set([
          "maxResultsPerCompany",
          "maxPagesPerCompany",
          "maxRuntimeMs",
          "maxTokensPerQuery",
        ]);
        for (const key of Object.keys(tuning)) {
          if (!knownKeys.has(key)) {
            return {
              ok: false,
              message: `discoveryProfile.groundedSearchTuning contains unknown field "${key}". Known fields: ${[...knownKeys].join(", ")}.`,
            };
          }
        }
      }
    }

    if ("profileSnapshot" in profile && !isPlainObject(profile.profileSnapshot)) {
      return {
        ok: false,
        message:
          "discoveryProfile.profileSnapshot must be an object when present.",
      };
    }

    if ("searchPlan" in profile) {
      if (!isPlainObject(profile.searchPlan)) {
        return {
          ok: false,
          message: "discoveryProfile.searchPlan must be an object when present.",
        };
      }
      const searchPlan = profile.searchPlan as Record<string, unknown>;
      if (
        "query" in searchPlan &&
        searchPlan.query != null &&
        !isPlainObject(searchPlan.query)
      ) {
        return {
          ok: false,
          message:
          "discoveryProfile.searchPlan.query must be an object when present.",
        };
      }
      const searchPlanQuery = isPlainObject(searchPlan.query)
        ? (searchPlan.query as Record<string, unknown>)
        : {};
      const planSourcePreset = searchPlanQuery.sourcePreset;
      if (
        planSourcePreset != null &&
        planSourcePreset !== "" &&
        (typeof planSourcePreset !== "string" ||
          !(SOURCE_PRESET_VALUES as readonly string[]).includes(planSourcePreset))
      ) {
        return {
          ok: false,
          message: `discoveryProfile.searchPlan.query.sourcePreset must be one of: ${SOURCE_PRESET_VALUES.join(", ")} when present.`,
        };
      }
    }
  }
  if (
    payload.googleAccessToken != null &&
    typeof payload.googleAccessToken !== "string"
  ) {
    return {
      ok: false,
      message: "googleAccessToken must be a string when present.",
    };
  }
  // Optional companyAllowlist / companyBlocklist top-level arrays.
  // Strict rules: when present, must be an array of trimmed non-empty strings,
  // capped to protect worker payload size. Empty/missing => no restriction.
  const companyAllowlistResult = parseCompanyList(
    payload.companyAllowlist,
    "companyAllowlist",
    500,
  );
  if (!companyAllowlistResult.ok) return companyAllowlistResult;
  const companyBlocklistResult = parseCompanyList(
    payload.companyBlocklist,
    "companyBlocklist",
    50,
  );
  if (!companyBlocklistResult.ok) return companyBlocklistResult;
  const companyAllowlist = companyAllowlistResult.value;
  const companyBlocklist = companyBlocklistResult.value;
  if (
    payload.mergedUserProfile != null &&
    !isPlainObject(payload.mergedUserProfile)
  ) {
    return {
      ok: false,
      message: "mergedUserProfile must be an object when present.",
    };
  }
  const mergedUserProfile = isPlainObject(payload.mergedUserProfile)
    ? sanitizeMergedUserProfile(payload.mergedUserProfile)
    : undefined;
  if (
    payload.allowUnrestrictedFallback != null &&
    typeof payload.allowUnrestrictedFallback !== "boolean"
  ) {
    return {
      ok: false,
      message: "allowUnrestrictedFallback must be a boolean when present.",
    };
  }
  const allowUnrestrictedFallback =
    payload.allowUnrestrictedFallback === true ? true : undefined;
  const normalizedDiscoveryProfile = isPlainObject(discoveryProfile)
    ? normalizeDiscoveryProfile(discoveryProfile)
    : undefined;

  // Optional trigger field — see docs/INTERFACE-DISCOVERY-RUNS.md §2. Used by
  // runDiscovery to label the DiscoveryRuns sheet row (e.g. GitHub Actions
  // workflow sends trigger:"scheduled-github").
  let trigger: DiscoveryRunTrigger | undefined;
  if (payload.trigger !== undefined) {
    if (
      typeof payload.trigger !== "string" ||
      !(DISCOVERY_RUN_TRIGGERS as readonly string[]).includes(payload.trigger)
    ) {
      return {
        ok: false,
        message: `trigger must be one of: ${DISCOVERY_RUN_TRIGGERS.join(", ")} when present.`,
      };
    }
    trigger = payload.trigger as DiscoveryRunTrigger;
  }

  // BEAUDIT A20 (webhook v1.1): optional client idempotency key.
  let idempotencyKey: string | undefined;
  if (payload.idempotencyKey !== undefined) {
    const raw = payload.idempotencyKey;
    if (
      typeof raw !== "string" ||
      !raw.trim() ||
      raw.length > MAX_IDEMPOTENCY_KEY_LENGTH
    ) {
      return {
        ok: false,
        message: `idempotencyKey must be a non-blank string of at most ${MAX_IDEMPOTENCY_KEY_LENGTH} characters when present.`,
      };
    }
    if (RESERVED_IDEMPOTENCY_KEY.test(raw.trim())) {
      // Sol nightly-worker-B1: the nightly namespace belongs to the worker.
      return {
        ok: false,
        message: "idempotencyKey must not start with \"nightly_\" or \"nightly:\"; that namespace is reserved for the worker's nightly runs.",
      };
    }
    idempotencyKey = raw.trim();
  }

  if (!validateWebhookRequestSchema(payload)) {
    return {
      ok: false,
      message: "Request body does not match discovery-webhook-request.v1.",
      detail: webhookSchemaAjv.errorsText(validateWebhookRequestSchema.errors, {
        dataVar: "body",
      }),
      remediation:
        "Validate the body against schemas/discovery-webhook-request.v1.schema.json (see AGENT_CONTRACT.md).",
    };
  }

  return {
    ok: true,
    request: {
      event: "command-center.discovery",
      schemaVersion: 1,
      sheetId,
      variationKey,
      requestedAt,
      ...(normalizedDiscoveryProfile
        ? { discoveryProfile: normalizedDiscoveryProfile }
        : {}),
      ...(googleAccessToken ? { googleAccessToken } : {}),
      ...(trigger ? { trigger } : {}),
      ...(idempotencyKey ? { idempotencyKey } : {}),
      ...(companyAllowlist.length ? { companyAllowlist } : {}),
      ...(companyBlocklist.length ? { companyBlocklist } : {}),
      ...(mergedUserProfile ? { mergedUserProfile } : {}),
      ...(allowUnrestrictedFallback ? { allowUnrestrictedFallback: true } : {}),
    },
  };
}

/**
 * Validate and normalize a company allowlist/blocklist. Rules:
 *  - undefined/null => allowed (returns empty array)
 *  - must be an array of strings
 *  - each string trimmed; empty strings rejected
 *  - duplicates (case-insensitive) collapsed
 *  - hard cap per field — anything beyond fails closed so a misconfigured
 *    client doesn't silently send an oversized payload
 */
const MERGED_PROFILE_SECRET_KEYS = new Set([
  "resumeText",
  "extractedText",
  "text",
  "rawResume",
  "googleAccessToken",
  "apiKey",
  "password",
  "secret",
]);

// BEAUDIT A15: strip secret keys at every depth, not only the top level, so a
// nested `identity.apiKey` or `resume.text` never reaches the run.
function stripMergedProfileSecrets(value: unknown, depth: number): unknown {
  if (depth > 20) return undefined;
  if (Array.isArray(value)) {
    return value.map((entry) => stripMergedProfileSecrets(entry, depth + 1));
  }
  if (!isPlainObject(value)) return value;
  const out: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (MERGED_PROFILE_SECRET_KEYS.has(key)) continue;
    out[key] = stripMergedProfileSecrets(entry, depth + 1);
  }
  return out;
}

function sanitizeMergedUserProfile(
  raw: Record<string, unknown>,
): NonNullable<DiscoveryWebhookRequestV1["mergedUserProfile"]> {
  return stripMergedProfileSecrets(raw, 0) as NonNullable<
    DiscoveryWebhookRequestV1["mergedUserProfile"]
  >;
}

function parseCompanyList(
  raw: unknown,
  fieldName: string,
  maxEntries: number,
):
  | { ok: true; value: string[] }
  | { ok: false; message: string; detail?: string; remediation?: string } {
  if (raw == null) return { ok: true, value: [] };
  if (!Array.isArray(raw)) {
    return {
      ok: false,
      message: `${fieldName} must be an array of strings when present.`,
    };
  }
  if (raw.length > maxEntries) {
    return {
      ok: false,
      message: `${fieldName} must contain at most ${maxEntries} entries. Received: ${raw.length}.`,
    };
  }
  const seen = new Set<string>();
  const out: string[] = [];
  for (let i = 0; i < raw.length; i += 1) {
    const item = raw[i];
    if (typeof item !== "string") {
      return {
        ok: false,
        message: `${fieldName}[${i}] must be a string. Received: ${typeof item}.`,
      };
    }
    const trimmed = item.trim();
    if (!trimmed) {
      return {
        ok: false,
        message: `${fieldName}[${i}] must be a non-empty string.`,
      };
    }
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(trimmed);
  }
  return { ok: true, value: out };
}

function jsonResponse(
  status: number,
  body: unknown,
  extraHeaders: Record<string, string> = {},
): WebhookResponseLike {
  return {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      ...extraHeaders,
    },
    body: JSON.stringify(body),
  };
}

function stringValue(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

/**
 * Per-field length cap for free-form strings carried inside profileSnapshot
 * and searchPlan. Whole-body bytes are already bounded by the server-side
 * 2 MiB cap; this prevents any single field (e.g., a runaway resume excerpt
 * leaking into a snapshot field) from crowding out the rest of the payload
 * or downstream prompts. Applied at normalization time so downstream code
 * never sees a string longer than the cap.
 */
const MAX_SNAPSHOT_FIELD_LENGTH = 1000;

function capString(value: string, max = MAX_SNAPSHOT_FIELD_LENGTH): string {
  return value.length > max ? value.slice(0, max) : value;
}

function capStringArray(
  values: string[] | undefined,
  max = MAX_SNAPSHOT_FIELD_LENGTH,
): string[] | undefined {
  if (!values) return values;
  return values.map((entry) => capString(entry, max));
}

function normalizeDiscoveryProfile(
  raw: Record<string, unknown>,
): DiscoveryWebhookRequestV1["discoveryProfile"] {
  const out: NonNullable<DiscoveryWebhookRequestV1["discoveryProfile"]> = {};
  if (typeof raw.sourcePreset === "string") {
    out.sourcePreset = raw.sourcePreset as SourcePreset;
  }
  if (typeof raw.targetRoles === "string") out.targetRoles = raw.targetRoles;
  if (typeof raw.locations === "string") out.locations = raw.locations;
  if (typeof raw.remotePolicy === "string") out.remotePolicy = raw.remotePolicy;
  if (typeof raw.seniority === "string") out.seniority = raw.seniority;
  if (typeof raw.keywordsInclude === "string")
    out.keywordsInclude = raw.keywordsInclude;
  if (typeof raw.keywordsExclude === "string")
    out.keywordsExclude = raw.keywordsExclude;
  if (typeof raw.maxLeadsPerRun === "string")
    out.maxLeadsPerRun = raw.maxLeadsPerRun;
  if (raw.groundedWebEnabled === true || raw.groundedWebEnabled === false) {
    out.groundedWebEnabled = raw.groundedWebEnabled;
  }

  // Normalize ultraPlanTuning if present
  if (isPlainObject(raw.ultraPlanTuning)) {
    const tuning = raw.ultraPlanTuning as Record<string, unknown>;
    const normalizedTuning: NonNullable<DiscoveryWebhookRequestV1["discoveryProfile"]>["ultraPlanTuning"] = {};
    if (typeof tuning.multiQueryEnabled === "boolean") {
      normalizedTuning.multiQueryEnabled = tuning.multiQueryEnabled;
    }
    if (typeof tuning.retryBroadeningEnabled === "boolean") {
      normalizedTuning.retryBroadeningEnabled = tuning.retryBroadeningEnabled;
    }
    if (typeof tuning.parallelCompanyProcessingEnabled === "boolean") {
      normalizedTuning.parallelCompanyProcessingEnabled = tuning.parallelCompanyProcessingEnabled;
    }
    if (Object.keys(normalizedTuning).length > 0) {
      out.ultraPlanTuning = normalizedTuning;
    }
  }

  // Normalize groundedSearchTuning if present
  if (isPlainObject(raw.groundedSearchTuning)) {
    const tuning = raw.groundedSearchTuning as Record<string, unknown>;
    const normalizedTuning: NonNullable<DiscoveryWebhookRequestV1["discoveryProfile"]>["groundedSearchTuning"] = {};
    if (typeof tuning.maxResultsPerCompany === "number" && Number.isFinite(tuning.maxResultsPerCompany)) {
      normalizedTuning.maxResultsPerCompany = tuning.maxResultsPerCompany;
    }
    if (typeof tuning.maxPagesPerCompany === "number" && Number.isFinite(tuning.maxPagesPerCompany)) {
      normalizedTuning.maxPagesPerCompany = tuning.maxPagesPerCompany;
    }
    if (typeof tuning.maxRuntimeMs === "number" && Number.isFinite(tuning.maxRuntimeMs)) {
      normalizedTuning.maxRuntimeMs = tuning.maxRuntimeMs;
    }
    if (typeof tuning.maxTokensPerQuery === "number" && Number.isFinite(tuning.maxTokensPerQuery)) {
      normalizedTuning.maxTokensPerQuery = tuning.maxTokensPerQuery;
    }
    if (Object.keys(normalizedTuning).length > 0) {
      out.groundedSearchTuning = normalizedTuning;
    }
  }

  if (isPlainObject(raw.profileSnapshot)) {
    out.profileSnapshot = normalizeProfileSnapshot(raw.profileSnapshot);
  }

  if (isPlainObject(raw.searchPlan)) {
    out.searchPlan = normalizeSearchPlan(raw.searchPlan);
  }

  return out;
}

function normalizeStringArray(raw: unknown): string[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out = raw
    .filter((value): value is string => typeof value === "string")
    .map((value) => value.trim())
    .filter(Boolean)
    .slice(0, 50);
  return out.length ? out : undefined;
}

function normalizeFiniteNumber(raw: unknown): number | undefined {
  return typeof raw === "number" && Number.isFinite(raw) ? raw : undefined;
}

function normalizeScheduleSnapshot(raw: unknown):
  | { enabled?: boolean; hour?: number; minute?: number }
  | undefined {
  if (!isPlainObject(raw)) return undefined;
  const out: { enabled?: boolean; hour?: number; minute?: number } = {};
  if (typeof raw.enabled === "boolean") out.enabled = raw.enabled;
  const hour = normalizeFiniteNumber(raw.hour);
  const minute = normalizeFiniteNumber(raw.minute);
  if (hour !== undefined) out.hour = hour;
  if (minute !== undefined) out.minute = minute;
  return Object.keys(out).length ? out : undefined;
}

function normalizeProfileSnapshot(
  raw: Record<string, unknown>,
): NonNullable<DiscoveryWebhookRequestV1["discoveryProfile"]>["profileSnapshot"] {
  const preferences = isPlainObject(raw.preferences) ? raw.preferences : {};
  const schedule = isPlainObject(raw.schedule) ? raw.schedule : {};
  const normalized: NonNullable<DiscoveryWebhookRequestV1["discoveryProfile"]>["profileSnapshot"] = {
    snapshotVersion: 1,
    profileHash: capString(stringValue(raw.profileHash)),
  };
  const targetRoles = capStringArray(normalizeStringArray(raw.targetRoles));
  const locations = capStringArray(normalizeStringArray(raw.locations));
  const keywordsInclude = capStringArray(normalizeStringArray(raw.keywordsInclude));
  const keywordsExclude = capStringArray(normalizeStringArray(raw.keywordsExclude));
  if (targetRoles) normalized.targetRoles = targetRoles;
  if (locations) normalized.locations = locations;
  if (typeof raw.remotePolicy === "string") normalized.remotePolicy = capString(raw.remotePolicy);
  if (typeof raw.seniority === "string") normalized.seniority = capString(raw.seniority);
  if (keywordsInclude) normalized.keywordsInclude = keywordsInclude;
  if (keywordsExclude) normalized.keywordsExclude = keywordsExclude;
  const resumeTextLength = normalizeFiniteNumber(raw.resumeTextLength);
  if (resumeTextLength !== undefined) normalized.resumeTextLength = resumeTextLength;
  if (typeof raw.resumeUpdatedAt === "string") normalized.resumeUpdatedAt = capString(raw.resumeUpdatedAt);
  const industriesToEmphasize = capStringArray(normalizeStringArray(preferences.industriesToEmphasize));
  const wordsToAvoid = capStringArray(normalizeStringArray(preferences.wordsToAvoid));
  const defaultMaxWords = normalizeFiniteNumber(preferences.defaultMaxWords);
  const voiceNotesLength = normalizeFiniteNumber(preferences.voiceNotesLength);
  const normalizedPreferences: NonNullable<
    NonNullable<DiscoveryWebhookRequestV1["discoveryProfile"]>["profileSnapshot"]
  >["preferences"] = {};
  if (typeof preferences.tone === "string") normalizedPreferences.tone = capString(preferences.tone);
  if (defaultMaxWords !== undefined) normalizedPreferences.defaultMaxWords = defaultMaxWords;
  if (industriesToEmphasize) normalizedPreferences.industriesToEmphasize = industriesToEmphasize;
  if (wordsToAvoid) normalizedPreferences.wordsToAvoid = wordsToAvoid;
  if (voiceNotesLength !== undefined) normalizedPreferences.voiceNotesLength = voiceNotesLength;
  if (Object.keys(normalizedPreferences).length) {
    normalized.preferences = normalizedPreferences;
  }
  const local = normalizeScheduleSnapshot(schedule.local);
  const github = normalizeScheduleSnapshot(schedule.github);
  if (local || github) {
    normalized.schedule = {
      ...(local ? { local } : {}),
      ...(github ? { github } : {}),
    };
  }
  return normalized;
}

function normalizeSearchPlan(
  raw: Record<string, unknown>,
): NonNullable<DiscoveryWebhookRequestV1["discoveryProfile"]>["searchPlan"] {
  const selected = isPlainObject(raw.selected) ? raw.selected : {};
  const facets = isPlainObject(raw.facets) ? raw.facets : {};
  const query = isPlainObject(raw.query) ? raw.query : {};
  const normalized: NonNullable<DiscoveryWebhookRequestV1["discoveryProfile"]>["searchPlan"] = {
    planVersion: 1,
    generatedAt: capString(stringValue(raw.generatedAt)),
    seed: capString(stringValue(raw.seed)),
  };
  if (typeof raw.trigger === "string") normalized.trigger = capString(raw.trigger);
  if (typeof raw.rotationKey === "string") normalized.rotationKey = capString(raw.rotationKey);
  const rotationIndex = normalizeFiniteNumber(raw.rotationIndex);
  if (rotationIndex !== undefined) normalized.rotationIndex = rotationIndex;
  if (typeof raw.profileHash === "string") normalized.profileHash = capString(raw.profileHash);
  const normalizedSelected: NonNullable<
    NonNullable<DiscoveryWebhookRequestV1["discoveryProfile"]>["searchPlan"]
  >["selected"] = {};
  for (const key of [
    "role",
    "adjacentTitle",
    "skill",
    "industry",
    "location",
    "seniority",
    "companyType",
    "sourceLane",
  ] as const) {
    if (typeof selected[key] === "string") {
      normalizedSelected[key] = capString(selected[key]);
    }
  }
  if (Object.keys(normalizedSelected).length) normalized.selected = normalizedSelected;
  const normalizedFacets: NonNullable<
    NonNullable<DiscoveryWebhookRequestV1["discoveryProfile"]>["searchPlan"]
  >["facets"] = {};
  for (const key of [
    "roles",
    "adjacentTitles",
    "skills",
    "industries",
    "locations",
    "seniority",
    "companyTypes",
    "sourceLanes",
  ] as const) {
    const values = capStringArray(normalizeStringArray(facets[key]));
    if (values) normalizedFacets[key] = values;
  }
  if (Object.keys(normalizedFacets).length) normalized.facets = normalizedFacets;
  const normalizedQuery: NonNullable<
    NonNullable<DiscoveryWebhookRequestV1["discoveryProfile"]>["searchPlan"]
  >["query"] = {};
  for (const key of [
    "targetRoles",
    "locations",
    "remotePolicy",
    "seniority",
    "keywordsInclude",
    "keywordsExclude",
  ] as const) {
    if (typeof query[key] === "string") normalizedQuery[key] = capString(query[key]);
  }
  if (
    typeof query.sourcePreset === "string" &&
    ((SOURCE_PRESET_VALUES as readonly string[]).includes(query.sourcePreset) ||
      query.sourcePreset === "")
  ) {
    // sourcePreset is enum-restricted to a documented short list, so no cap.
    normalizedQuery.sourcePreset = query.sourcePreset as SourcePreset | "";
  }
  if (Object.keys(normalizedQuery).length) normalized.query = normalizedQuery;
  return normalized;
}

/**
 * LIFECYCLE-1: deterministic run identity for a discovery webhook request.
 *
 * The webhook request schema carries no runId and no idempotency key
 * (`contracts.ts` `DiscoveryWebhookRequestV1`), so the only stable identity a
 * redelivery shares with the original is the triple the dashboard stamps once
 * per user click: `sheetId` + `variationKey` + `requestedAt`. Hashing that
 * triple gives a runId two byte-identical POSTs agree on, and that two
 * genuinely separate clicks never collide on (`requestedAt` is stamped fresh
 * per click at `discovery-readiness.js:685`, `discovery-payload.js:293`,
 * `:372`, `:390`, `discovery-wizard-verify.js:671`).
 *
 * So the class this covers is a REDELIVERY of one payload — an at-least-once
 * relay/proxy retry, or a manual and a scheduled dispatch on an identical body.
 * A user clicking "Run discovery" a second time is deliberately NOT covered:
 * its fresh `requestedAt` (and the `variationKey` derived from it) is a new
 * identity, so it starts a new run. Deduping that needs a client-supplied
 * idempotency key, which `DiscoveryWebhookRequestV1` does not carry.
 *
 * Returns `null` when `requestedAt` is absent or not a parseable timestamp —
 * a missing `requestedAt` must never collapse every future run onto one id.
 * Pure: no I/O, no clock, no randomness.
 */
export function deriveIdempotentRunId(request: {
  sheetId?: string;
  variationKey?: string;
  requestedAt?: string;
  idempotencyKey?: string;
}): string | null {
  // BEAUDIT A20: a client-supplied key names the logical action (one click,
  // one scheduler slot), so it replaces variationKey + requestedAt, which a
  // second click re-stamps. Namespaced so it can never equal a v1 identity.
  const idempotencyKey = String(request.idempotencyKey || "").trim();
  if (idempotencyKey) {
    const keyed = [
      "idempotency-key-v1",
      String(request.sheetId || "").trim(),
      idempotencyKey,
    ].join("\n");
    return `run_${createHash("sha256").update(keyed).digest("hex").slice(0, 32)}`;
  }
  const requestedAt = String(request.requestedAt || "").trim();
  if (!requestedAt || Number.isNaN(Date.parse(requestedAt))) return null;
  const identity = [
    String(request.sheetId || "").trim(),
    String(request.variationKey || "").trim(),
    requestedAt,
  ].join("\n");
  return `run_${createHash("sha256").update(identity).digest("hex").slice(0, 32)}`;
}

function createRunId(randomId?: ((prefix: string) => string) | null): string {
  if (typeof randomId === "function") return randomId("run");
  return `run_${randomUUID().replace(/-/g, "")}`;
}

function dispatchTriggerFromRequest(
  trigger: DiscoveryRunTrigger | undefined,
): "manual" | "scheduled" {
  return trigger && trigger.startsWith("scheduled-") ? "scheduled" : "manual";
}

export type WebhookAuthCheckResult =
  | { valid: true }
  | {
      valid: false;
      category:
        | "no_secret_configured"
        | "missing_secret_header"
        | "secret_mismatch";
      detail: string;
      remediation?: string;
    };

/**
 * Validates the webhook secret and returns detailed auth failure information.
 * VAL-OBS-004: Authentication failures are explicitly categorized
 */
export function hasValidWebhookSecret(
  configuredSecret: string,
  headers: Record<string, string | string[] | undefined>,
): WebhookAuthCheckResult {
  const expected = stringValue(configuredSecret);
  // Fail closed: when no secret is configured, reject all requests to avoid
  // silently degrading into an open permissive webhook.
  if (!expected) {
    return {
      valid: false,
      category: "no_secret_configured",
      detail: "Webhook secret is not configured on the worker.",
      remediation:
        "Set BROWSER_USE_DISCOVERY_WEBHOOK_SECRET (or DISCOVERY_WEBHOOK_SECRET) to a secure random value and configure the same value on the dashboard.",
    };
  }
  const provided = readHeader(headers, "x-discovery-secret");
  if (!provided) {
    return {
      valid: false,
      category: "missing_secret_header",
      detail: "x-discovery-secret header is missing from the request.",
      remediation:
        "Include the x-discovery-secret header with the configured webhook secret value.",
    };
  }
  // Constant-time compare with no length-based early return: SHA-256 both
  // sides to a fixed 32-byte digest, then timingSafeEqual on the digests.
  // 'secret_mismatch' is returned identically regardless of the provided
  // header's length so an attacker cannot probe the configured secret's
  // length via timing or branch differences.
  const expectedDigest = createHash("sha256").update(expected).digest();
  const providedDigest = createHash("sha256").update(provided).digest();
  if (!timingSafeEqual(expectedDigest, providedDigest)) {
    return {
      valid: false,
      category: "secret_mismatch",
      detail: "The provided x-discovery-secret does not match the configured secret.",
      remediation:
        "Verify that the x-discovery-secret header value matches the configured webhook secret.",
    };
  }
  return { valid: true };
}

function readHeader(
  headers: Record<string, string | string[] | undefined>,
  key: string,
): string {
  const wanted = String(key || "").toLowerCase();
  for (const [headerName, headerValue] of Object.entries(headers || {})) {
    if (String(headerName || "").toLowerCase() !== wanted) continue;
    if (Array.isArray(headerValue)) {
      return stringValue(headerValue[0]);
    }
    return stringValue(headerValue);
  }
  return "";
}

function isAuthProbeRequest(
  headers: Record<string, string | string[] | undefined>,
): boolean {
  const value = readHeader(headers, "x-discovery-auth-probe").toLowerCase();
  return value === "1" || value === "true";
}
