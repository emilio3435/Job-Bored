import { randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";

import { checkLoopbackRequestHost } from "../../../../server/security-boundaries.mjs";
import type { WorkerRuntimeConfig } from "../config.ts";
import type { NormalizedLead, PipelineWriteResult, DiscoveryRunStatusPayload } from "../contracts.ts";
import {
  CANDIDATE_CATALOG_STATUSES,
  PIPELINE_APPENDED_ROWS_CAP,
  type CandidateCatalogListQuery,
  type CandidateCatalogListResult,
  type CandidateCatalogStatus,
} from "../contracts.ts";
import {
  BodyTooLargeError,
  MAX_BODY_BYTES,
  readBody as defaultReadBody,
} from "../http/body-limit.ts";
import { buildCorsHeaders, isOriginAllowed } from "../http/origin-guard.ts";
import {
  withoutPrivateRunFields,
  type DiscoveryRunStatusStore,
  type DurableDiscoveryRunStatusPayload,
  type PrivateRunStatusField,
} from "../state/run-status-store.ts";
import { withApiErrorEnvelope } from "./api-error.ts";
import {
  hasValidWebhookSecret,
  type WebhookRequestLike,
  type WebhookResponseLike,
} from "./handle-discovery-webhook.ts";
import type { HuntsRouteHandler } from "./handle-hunts.ts";
import {
  runStatusContractFields,
  type NightlyRunCaller,
  type NightlyRunHandler,
} from "./handle-nightly-run.ts";
import { redactCredentials } from "../sheets/redact-credentials.ts";
import type { PipelineAppendedRow } from "../contracts.ts";
import type { RunCancelRegistry } from "./run-async-lifecycle.ts";
import { appendRunStatusToken, createRunStatusToken, hasValidRunStatusToken, parseRunStatusPath } from "./run-status-auth.ts";

/**
 * BEAUDIT A14: the worker's HTTP request listener, side-effect free.
 *
 * server.ts used to define the router inline next to module-level side
 * effects (config load, store open, listen), so no test could boot it; A1
 * (`GET //` killed the worker) lived exactly there. This module takes every
 * collaborator as a dependency, so tests mount it on `node:http` port 0.
 *
 * It also holds the route table (one dispatch helper instead of five copies
 * of the read-body/log/413/500 block), the `/runs/:id` routes including
 * `POST /runs/:id/cancel` (A21), and the api-error.v1 funnel (E7, A13): every
 * error body leaves through `withApiErrorEnvelope`, and an unknown path gets
 * a JSON 404.
 */

export type RouteLog = (event: string, details?: Record<string, unknown>) => void;
export type RouteHandler = (
  request: WebhookRequestLike,
  log: RouteLog,
) => Promise<WebhookResponseLike>;

export interface WorkerRouteHandlers {
  discovery: RouteHandler;
  discoveryProfile: RouteHandler;
  pipelineUpdate: RouteHandler;
  ingestUrl: RouteHandler;
  cleanupExpired: RouteHandler;
}

export interface WorkerRouterDependencies {
  runtimeConfig: Pick<
    WorkerRuntimeConfig,
    "runMode" | "allowedOrigins" | "allowedHosts" | "webhookSecret"
  >;
  runStatusStore: Pick<DiscoveryRunStatusStore, "get"> & Partial<Pick<DiscoveryRunStatusStore, "list" | "finishWriteRetry">>;
  retryWrite?(sheetId: string, leads: NormalizedLead[], googleAccessToken?: string): Promise<PipelineWriteResult>;
  cancelRegistry?: RunCancelRegistry;
  buildHealthPayload(): Promise<unknown>;
  /** DISCAT D5: read surface for `GET /candidates`. */
  candidateCatalog?: {
    listCandidates(query: CandidateCatalogListQuery): CandidateCatalogListResult;
  };
  /** HOLES HUNT: the `/hunts` routes (docs/INTERFACE-HUNTS.md §3). */
  hunts?: HuntsRouteHandler;
  /** Nightly search: `POST /runs` from the Mac app (handle-nightly-run.ts). */
  nightlyRuns?: NightlyRunHandler;
  handlers: WorkerRouteHandlers;
  logEvent(event: string, details: Record<string, unknown>): void;
  readBody?(request: IncomingMessage): Promise<string>;
}

/** The POST route table: path -> handler key and a label for error text. */
export const WORKER_POST_ROUTES: Readonly<
  Record<string, { handler: keyof WorkerRouteHandlers; label: string }>
> = {
  "/": { handler: "discovery", label: "discovery" },
  "/webhook": { handler: "discovery", label: "discovery" },
  "/discovery": { handler: "discovery", label: "discovery" },
  "/discovery-profile": { handler: "discoveryProfile", label: "discovery-profile" },
  "/pipeline-update": { handler: "pipelineUpdate", label: "pipeline-update" },
  "/ingest-url": { handler: "ingestUrl", label: "ingest-url" },
  "/cleanup-expired": { handler: "cleanupExpired", label: "cleanup-expired" },
};

const RUN_CANCEL_PATH = /^\/runs\/([^/]+)\/cancel$/;
const RUN_RETRY_WRITE_PATH = /^\/runs\/([^/]+)\/retry-write$/;

/** The legacy run-status shape: no private write payloads, no nightly fields. */
function publicRunStatus(
  status: DiscoveryRunStatusPayload | null,
): Omit<DiscoveryRunStatusPayload, PrivateRunStatusField> | null {
  if (!status) return null;
  return withoutPrivateRunFields(status);
}

/** The request as the nightly handler's caller checks see it. */
function nightlyCallerOf(request: IncomingMessage): NightlyRunCaller {
  return {
    headers: headersForHandler(request.headers),
    socket: request.socket
      ? {
          localAddress: request.socket.localAddress,
          localPort: request.socket.localPort,
          remoteAddress: request.socket.remoteAddress,
          encrypted: "encrypted" in request.socket && request.socket.encrypted === true,
        }
      : null,
  };
}

/** Appends Google acknowledged before this retry (Sol nightly #4). */
function priorAppendedTotal(status: DiscoveryRunStatusPayload): number {
  const total = status.appendedTotal ?? status.writeResult?.appended ?? 0;
  return Number.isFinite(total) && total > 0 ? Math.floor(total) : 0;
}

/** Rows by link, earlier rows first, capped (Sol nightly-worker-B4 retries). */
function mergeAppendedRows(
  earlier: PipelineAppendedRow[] | undefined,
  later: PipelineAppendedRow[] | undefined,
): PipelineAppendedRow[] | undefined {
  const seen = new Set<string>();
  const merged: PipelineAppendedRow[] = [];
  for (const row of [...(earlier || []), ...(later || [])]) {
    if (seen.has(row.link)) continue;
    seen.add(row.link);
    merged.push(row);
  }
  return merged.length ? merged.slice(0, PIPELINE_APPENDED_ROWS_CAP) : undefined;
}

const CANDIDATES_PATH = "/candidates";
const CANDIDATES_DEFAULT_LIMIT = 100;
const CANDIDATES_MAX_LIMIT = 1000;
const CANDIDATE_STATUS_SET = new Set<string>(CANDIDATE_CATALOG_STATUSES);

function isCandidateStatus(value: string): value is CandidateCatalogStatus {
  return CANDIDATE_STATUS_SET.has(value);
}

/**
 * BEAUDIT A1 (SEC-05): `new URL("//", base)` throws ERR_INVALID_URL. Parse
 * inside a guard so a raw path is a 400, never an unhandled rejection that
 * kills the worker and every in-flight run.
 */
export function parseWorkerRequestUrl(rawUrl: string | undefined): URL | null {
  // A request target must be origin-form. `//host/path` would otherwise be
  // read as a network-path reference that swaps the authority.
  if (String(rawUrl || "/").startsWith("//")) return null;
  try {
    return new URL(rawUrl || "/", "http://127.0.0.1");
  } catch {
    return null;
  }
}

function getHeaderValue(header: string | string[] | undefined): string {
  if (Array.isArray(header)) return header[0] || "";
  return String(header || "");
}

function headersForHandler(
  headers: IncomingMessage["headers"],
): Record<string, string | string[] | undefined> {
  return Object.fromEntries(
    Object.entries(headers).map(([key, value]) => [
      key,
      Array.isArray(value) ? value : (value ?? undefined),
    ]),
  );
}

function formatError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Adds the api-error.v1 envelope to a JSON handler body when it is an error. */
function envelopeResponseBody(status: number, bodyText: string): string {
  let parsed: unknown;
  try {
    parsed = JSON.parse(bodyText);
  } catch {
    return bodyText;
  }
  const enveloped = withApiErrorEnvelope(status, parsed);
  return enveloped === parsed ? bodyText : JSON.stringify(enveloped);
}

export function createWorkerRequestListener(
  deps: WorkerRouterDependencies,
): (request: IncomingMessage, response: ServerResponse) => void {
  const readBody = deps.readBody || defaultReadBody;
  const retryingWrites = new Set<string>();
  return (request, response) => {
    handleWorkerRequest(deps, readBody, retryingWrites, request, response).catch(
      (error: unknown) => {
        // Catch-all: a handler bug answers 500 and never rethrows.
        console.error(
          "[browser-use-discovery] request handler failed:",
          formatError(error),
        );
        try {
          if (!response.headersSent) {
            response.writeHead(500, {
              "content-type": "application/json; charset=utf-8",
            });
            response.end(
              JSON.stringify(
                withApiErrorEnvelope(500, { ok: false, message: "Internal error." }),
              ),
            );
          } else {
            response.end();
          }
        } catch {
          // The socket is already gone; nothing left to answer.
        }
      },
    );
  };
}

async function handleWorkerRequest(
  deps: WorkerRouterDependencies,
  readBody: (request: IncomingMessage) => Promise<string>,
  retryingWrites: Set<string>,
  request: IncomingMessage,
  response: ServerResponse,
): Promise<void> {
  const { runtimeConfig, logEvent } = deps;
  const requestId = randomUUID().slice(0, 8);
  const startedAt = Date.now();
  const origin = getHeaderValue(request.headers.origin);
  const corsHeaders = buildCorsHeaders(runtimeConfig.allowedOrigins, origin);

  const sendJson = (
    status: number,
    body: unknown,
    extraHeaders: Record<string, string> = {},
  ): void => {
    response.statusCode = status;
    for (const [key, value] of Object.entries({
      "content-type": "application/json; charset=utf-8",
      ...extraHeaders,
    })) {
      response.setHeader(key, value);
    }
    response.end(JSON.stringify(withApiErrorEnvelope(status, body)));
  };

  // BEAUDIT E1: the shared loopback Host guard. A DNS-rebound page reaches
  // 127.0.0.1 with its own name in Host; only loopback names on this port and
  // the configured tunnel hosts get through. The guard applies to the local
  // run mode; a hosted worker sits behind a reverse proxy that connects over
  // 127.0.0.1 with its public Host, and the webhook secret gates it instead.
  // Sol nightly #7: a nightly start (POST /runs) answers in the contract's
  // gate order: Origin -> origin_not_allowed, then a non-loopback or tunnel
  // Host -> loopback_only. Its handler checks the Host itself, strictly
  // (loopback names only, no tunnel hosts), so the shared guard steps aside.
  const nightlyStart =
    !!deps.nightlyRuns &&
    (request.method || "GET").toUpperCase() === "POST" &&
    parseWorkerRequestUrl(request.url)?.pathname === "/runs";
  const hostCheck =
    runtimeConfig.runMode === "local" && !nightlyStart
      ? checkLoopbackRequestHost(request, {
          tunnelHosts: runtimeConfig.allowedHosts || [],
        })
      : ({ ok: true } as const);
  if (!hostCheck.ok) {
    sendJson(hostCheck.status, {
      ok: false,
      code: hostCheck.code,
      message: hostCheck.error,
    });
    return;
  }
  const requestUrl = parseWorkerRequestUrl(request.url);
  if (!requestUrl) {
    sendJson(
      400,
      { ok: false, code: "malformed_url", message: "Malformed request URL." },
      corsHeaders,
    );
    return;
  }
  const requestPath = requestUrl.pathname;
  const method = (request.method || "GET").toUpperCase();

  logEvent("http.request.received", {
    requestId,
    method,
    path: requestPath,
    origin: origin || undefined,
  });

  const finishJson = (
    status: number,
    body: unknown,
    extraHeaders: Record<string, string> = {},
  ): void => {
    logEvent("http.request.completed", {
      requestId,
      method,
      path: requestPath,
      status,
      durationMs: Date.now() - startedAt,
    });
    sendJson(status, body, extraHeaders);
  };

  if (origin && !isOriginAllowed(runtimeConfig.allowedOrigins, origin)) {
    finishJson(
      403,
      { ok: false, code: "origin_not_allowed", message: "Origin not allowed for browser access." },
      corsHeaders,
    );
    return;
  }

  if (method === "OPTIONS") {
    logEvent("http.request.completed", {
      requestId,
      method,
      path: requestPath,
      status: 204,
      durationMs: Date.now() - startedAt,
    });
    response.statusCode = 204;
    for (const [key, value] of Object.entries(corsHeaders)) {
      response.setHeader(key, value);
    }
    response.end();
    return;
  }

  if (requestPath === "/health") {
    const health = await deps.buildHealthPayload();
    // The Mac app's launch challenge: proof that this worker holds the
    // launch's app token, answered only to a direct loopback caller.
    const launchProof = deps.nightlyRuns?.launchProof?.(nightlyCallerOf(request)) || "";
    finishJson(
      200,
      launchProof && health && typeof health === "object" && !Array.isArray(health)
        ? { ...(health as Record<string, unknown>), launchProof }
        : health,
      corsHeaders,
    );
    return;
  }

  if (requestPath === "/runs") {
    if (method === "POST" && deps.nightlyRuns) {
      await handleNightlyRunStart(deps.nightlyRuns, readBody, request, finishJson, corsHeaders);
      return;
    }
    if (method !== "GET") {
      finishJson(405, { ok: false, message: "Method not allowed" }, {
        ...corsHeaders,
        allow: deps.nightlyRuns ? "GET,POST,OPTIONS" : "GET,OPTIONS",
      });
      return;
    }
    if (runtimeConfig.runMode === "hosted" && !hasValidWebhookSecret(
      runtimeConfig.webhookSecret, headersForHandler(request.headers),
    ).valid) {
      finishJson(401, { ok: false, message: "Unauthorized run list request." }, corsHeaders);
      return;
    }
    const rawLimit = requestUrl.searchParams.get("limit");
    const limit = rawLimit === null ? 25 : Number(rawLimit);
    const before = requestUrl.searchParams.get("before") || "";
    const page = deps.runStatusStore.list?.({ limit, before });
    if (!page) {
      finishJson(400, { ok: false, message: "Invalid run list pagination." }, corsHeaders);
      return;
    }
    finishJson(200, {
      ok: true,
      runs: page.runs.map((run) => ({
        ...run,
        statusPath: runtimeConfig.runMode === "hosted"
          ? appendRunStatusToken(run.statusPath, createRunStatusToken(runtimeConfig.webhookSecret, run.runId))
          : run.statusPath,
      })),
      nextBefore: page.nextBefore,
    }, corsHeaders);
    return;
  }

  const retryMatch = RUN_RETRY_WRITE_PATH.exec(requestPath);
  if (retryMatch) {
    await handleRunRetryWrite(deps, readBody, retryingWrites, request, method, retryMatch[1], finishJson, corsHeaders);
    return;
  }

  const cancelMatch = RUN_CANCEL_PATH.exec(requestPath);
  if (cancelMatch) {
    await handleRunCancel(deps, request, method, cancelMatch[1], finishJson, corsHeaders);
    return;
  }

  if (requestPath === CANDIDATES_PATH) {
    handleCandidates(deps, request, method, requestUrl, finishJson, corsHeaders);
    return;
  }

  if (requestPath === "/hunts" || requestPath.startsWith("/hunts/")) {
    await handleHunts(deps, readBody, request, method, requestPath, requestUrl, finishJson, corsHeaders);
    return;
  }

  if (requestPath.startsWith("/runs/")) {
    if (method !== "GET") {
      finishJson(
        405,
        { ok: false, message: "Method not allowed" },
        { ...corsHeaders, allow: "GET,OPTIONS" },
      );
      return;
    }
    const parsedRunStatusPath = parseRunStatusPath(requestPath);
    if (!parsedRunStatusPath.ok) {
      finishJson(parsedRunStatusPath.status, parsedRunStatusPath.body, corsHeaders);
      return;
    }
    const { runId } = parsedRunStatusPath;
    if (runtimeConfig.runMode === "hosted") {
      const tokenAuthorized = hasValidRunStatusToken({
        webhookSecret: runtimeConfig.webhookSecret,
        runId,
        providedToken:
          requestUrl.searchParams.get("statusToken") ||
          getHeaderValue(request.headers["x-run-status-token"]),
      });
      const secretAuthorized = hasValidWebhookSecret(
        runtimeConfig.webhookSecret,
        headersForHandler(request.headers),
      ).valid;
      if (!tokenAuthorized && !secretAuthorized) {
        finishJson(
          401,
          { ok: false, message: "Unauthorized run status request." },
          corsHeaders,
        );
        return;
      }
    }
    const payload = deps.runStatusStore.get(runId);
    if (!payload) {
      finishJson(
        404,
        { ok: false, code: "run_not_found", message: "Run not found" },
        corsHeaders,
      );
      return;
    }
    // Sol nightly-worker-B2: the contract fields, with the rows a run wrote,
    // go only to the Mac app itself (direct loopback + app token). Everyone
    // else, a tunnel or the dashboard included, gets the legacy shape.
    const appCaller = deps.nightlyRuns?.mayReadRunRows?.(nightlyCallerOf(request)) === true;
    finishJson(
      200,
      {
        ok: true,
        ...publicRunStatus(payload),
        ...(appCaller ? runStatusContractFields(payload, { includeRows: true }) : {}),
      },
      corsHeaders,
    );
    return;
  }

  const route = Object.prototype.hasOwnProperty.call(WORKER_POST_ROUTES, requestPath)
    ? WORKER_POST_ROUTES[requestPath]
    : null;
  if (!route) {
    finishJson(
      404,
      {
        ok: false,
        code: "not_found",
        message: "Not found",
        detail: `No worker route for ${method} ${requestPath}.`,
      },
      corsHeaders,
    );
    return;
  }

  if (method !== "POST") {
    finishJson(
      405,
      { ok: false, message: "Method not allowed" },
      { ...corsHeaders, allow: "POST,OPTIONS" },
    );
    return;
  }

  const preAuth = hasValidWebhookSecret(
    runtimeConfig.webhookSecret,
    headersForHandler(request.headers),
  );
  if (!preAuth.valid) {
    logEvent("http.request.unauthorized", {
      requestId,
      method,
      path: requestPath,
      category: preAuth.category,
    });
    finishJson(
      401,
      {
        ok: false,
        message: preAuth.detail || "Unauthorized",
        auth: {
          category: preAuth.category,
          detail: preAuth.detail,
          ...(preAuth.remediation ? { remediation: preAuth.remediation } : {}),
        },
      },
      corsHeaders,
    );
    return;
  }

  const routeLog: RouteLog = (event, details) =>
    logEvent(event, { requestId, method, path: requestPath, ...(details || {}) });

  try {
    const bodyText = await readBody(request);
    logEvent("http.request.body", {
      requestId,
      method,
      path: requestPath,
      bytes: Buffer.byteLength(bodyText, "utf8"),
      contentType: getHeaderValue(request.headers["content-type"]) || undefined,
    });
    const result = await deps.handlers[route.handler](
      { method, headers: headersForHandler(request.headers), bodyText },
      routeLog,
    );
    logEvent("http.request.completed", {
      requestId,
      method,
      path: requestPath,
      status: result.status,
      durationMs: Date.now() - startedAt,
    });
    response.statusCode = result.status;
    for (const [key, value] of Object.entries({ ...corsHeaders, ...result.headers })) {
      response.setHeader(key, value);
    }
    response.end(envelopeResponseBody(result.status, result.body));
  } catch (error) {
    if (error instanceof BodyTooLargeError) {
      logEvent("http.request.rejected", {
        requestId,
        method,
        path: requestPath,
        reason: "body_too_large",
        limit: MAX_BODY_BYTES,
      });
      finishJson(
        413,
        {
          ok: false,
          code: "payload_too_large",
          message: "Request body exceeds the configured limit.",
          nextStep: `Send a body under ${MAX_BODY_BYTES} bytes.`,
        },
        corsHeaders,
      );
      return;
    }
    logEvent("http.request.failed", {
      requestId,
      method,
      path: requestPath,
      durationMs: Date.now() - startedAt,
      error: formatError(error),
    });
    finishJson(
      500,
      {
        ok: false,
        code: "internal_error",
        message: `Internal error handling ${route.label} request.`,
        detail: formatError(error),
      },
      corsHeaders,
    );
  }
}

/**
 * Nightly search: `POST /runs`. The handler runs its own gates (Origin,
 * loopback, app token) before it reads the body; a body over the shared limit
 * is a 413 like every other route.
 */
async function handleNightlyRunStart(
  handler: NightlyRunHandler,
  readBody: (request: IncomingMessage) => Promise<string>,
  request: IncomingMessage,
  finishJson: (status: number, body: unknown, extraHeaders?: Record<string, string>) => void,
  corsHeaders: Record<string, string>,
): Promise<void> {
  let result;
  try {
    result = await handler({
      ...nightlyCallerOf(request),
      readBody: () => readBody(request),
    });
  } catch (error) {
    if (!(error instanceof BodyTooLargeError)) throw error;
    finishJson(413, { ok: false, code: "payload_too_large", message: "Request body exceeds the configured limit." }, corsHeaders);
    return;
  }
  finishJson(result.status, result.body, corsHeaders);
}

/**
 * BEAUDIT A21: `POST /runs/:runId/cancel`, authenticated with the webhook
 * secret. Aborts a live async run of this worker process and writes its
 * terminal `failed` status ("cancelled by user") plus its DiscoveryRuns row.
 */
async function handleRunCancel(
  deps: WorkerRouterDependencies,
  request: IncomingMessage,
  method: string,
  rawRunId: string,
  finishJson: (status: number, body: unknown, extraHeaders?: Record<string, string>) => void,
  corsHeaders: Record<string, string>,
): Promise<void> {
  if (method !== "POST") {
    finishJson(
      405,
      { ok: false, message: "Method not allowed" },
      { ...corsHeaders, allow: "POST,OPTIONS" },
    );
    return;
  }
  const auth = hasValidWebhookSecret(
    deps.runtimeConfig.webhookSecret,
    headersForHandler(request.headers),
  );
  if (!auth.valid) {
    finishJson(
      401,
      {
        ok: false,
        message: "Unauthorized run cancel request.",
        auth: {
          category: auth.category,
          detail: auth.detail,
          ...(auth.remediation ? { remediation: auth.remediation } : {}),
        },
      },
      corsHeaders,
    );
    return;
  }
  let runId = "";
  try {
    runId = decodeURIComponent(rawRunId).trim();
  } catch {
    runId = "";
  }
  if (!runId) {
    finishJson(400, { ok: false, code: "invalid_run_id", message: "Run id is malformed." }, corsHeaders);
    return;
  }
  const current = deps.runStatusStore.get(runId);
  if (!current) {
    finishJson(404, { ok: false, code: "run_not_found", message: "Run not found" }, corsHeaders);
    return;
  }
  if (current.terminal) {
    finishJson(
      409,
      {
        ok: false,
        code: "run_already_terminal",
        message: `Run already finished as ${current.status}.`,
        retryable: false,
        run: publicRunStatus(current),
      },
      corsHeaders,
    );
    return;
  }
  const outcome = deps.cancelRegistry
    ? await deps.cancelRegistry.cancel(runId, "Cancelled by user.")
    : ({ ok: false, reason: "not_running" } as const);
  if (!outcome.ok && outcome.reason === "status_not_saved") {
    // The run was stopped but its cancelled status did not persist: polling
    // still says `running`, so this is not a durable cancel (A21 repair).
    finishJson(
      503,
      {
        ok: false,
        code: "cancel_status_not_saved",
        message: "The run was stopped, but its cancelled status could not be saved.",
        detail: outcome.stopConfirmed
          ? "The run has stopped."
          : "The run had not fully stopped when the cancel gave up waiting.",
        nextStep: "Retry the cancel; if it keeps failing, check the worker's disk and state database.",
        retryable: true,
      },
      corsHeaders,
    );
    return;
  }
  if (!outcome.ok) {
    finishJson(
      409,
      {
        ok: false,
        code: "run_not_cancellable",
        message: "This run is not running in this worker process, so it cannot be cancelled.",
        nextStep: "Wait for the run to finish; a worker restart marks it failed.",
        retryable: false,
      },
      corsHeaders,
    );
    return;
  }
  finishJson(
    200,
    {
      ok: true,
      runId,
      cancelled: outcome.cancelled,
      stopConfirmed: outcome.stopConfirmed,
      run: publicRunStatus(outcome.status || deps.runStatusStore.get(runId)),
    },
    corsHeaders,
  );
}

/** Replays only the saved write set. The pipeline writer rechecks Sheet links. */
async function handleRunRetryWrite(
  deps: WorkerRouterDependencies,
  readBody: (request: IncomingMessage) => Promise<string>,
  retryingWrites: Set<string>,
  request: IncomingMessage,
  method: string,
  rawRunId: string,
  finishJson: (status: number, body: unknown, extraHeaders?: Record<string, string>) => void,
  corsHeaders: Record<string, string>,
): Promise<void> {
  if (method !== "POST") {
    finishJson(405, { ok: false, message: "Method not allowed" }, { ...corsHeaders, allow: "POST,OPTIONS" });
    return;
  }
  const auth = hasValidWebhookSecret(deps.runtimeConfig.webhookSecret, headersForHandler(request.headers));
  if (!auth.valid) {
    finishJson(401, { ok: false, message: "Unauthorized write retry request." }, corsHeaders);
    return;
  }
  let runId = "";
  try { runId = decodeURIComponent(rawRunId).trim(); } catch { /* Invalid percent-encoding. */ }
  if (!runId) {
    finishJson(400, { ok: false, code: "invalid_run_id", message: "Run id is malformed." }, corsHeaders);
    return;
  }
  if (!deps.retryWrite || !deps.runStatusStore.finishWriteRetry) {
    finishJson(503, { ok: false, message: "Write retry is unavailable on this worker." }, corsHeaders);
    return;
  }
  const current = deps.runStatusStore.get(runId);
  if (current?.status !== "write_failed" || !current.selectedLeads?.length) {
    finishJson(409, { ok: false, code: "write_not_retryable", message: "This run has no saved write to retry." }, corsHeaders);
    return;
  }
  if (retryingWrites.has(runId)) {
    finishJson(409, { ok: false, code: "write_retry_running", message: "A write retry is already running." }, corsHeaders);
    return;
  }
  let googleAccessToken = "";
  try {
    const bodyText = await readBody(request);
    if (bodyText.trim()) {
      const body: unknown = JSON.parse(bodyText);
      if (!body || typeof body !== "object" || Array.isArray(body) ||
          ("googleAccessToken" in body && typeof body.googleAccessToken !== "string")) {
        throw new Error("Invalid retry body.");
      }
      googleAccessToken = "googleAccessToken" in body ? String(body.googleAccessToken).trim() : "";
    }
  } catch (error) {
    if (error instanceof BodyTooLargeError) {
      finishJson(413, { ok: false, code: "payload_too_large", message: "Request body exceeds the configured limit." }, corsHeaders);
      return;
    }
    finishJson(400, { ok: false, code: "invalid_retry_body", message: "Retry body must be JSON with an optional googleAccessToken string." }, corsHeaders);
    return;
  }
  if (retryingWrites.has(runId)) {
    finishJson(409, { ok: false, code: "write_retry_running", message: "A write retry is already running." }, corsHeaders);
    return;
  }
  retryingWrites.add(runId);
  try {
    const { appendedRows, uncertainRows, unconfirmedRows, ...writeResult } = await deps.retryWrite(current.request.sheetId, current.selectedLeads, googleAccessToken);
    // Sol nightly-worker-B6 (round 2): a row the retry appended was not in the
    // Sheet when the retry read it, so the earlier lost append of that link
    // never landed; it is no longer unresolved. Other unresolved rows stay.
    const retryAppended = new Set((appendedRows || []).map((row) => row.link));
    const warnings = current.warnings.filter((entry) => !entry.startsWith("Sheet write failed during"));
    warnings.push(...writeResult.warnings);
    const status = warnings.length ? "partial" : "completed";
    const updatedAt = new Date().toISOString();
    const updated: DurableDiscoveryRunStatusPayload = {
      ...current,
      status,
      message: status === "partial" ? "Discovery write retried with warnings." : "Discovery write retried successfully.",
      updatedAt,
      completedAt: updatedAt,
      error: undefined,
      selectedLeads: undefined,
      warnings,
      writeResult,
      // Nightly search r4 / Sol nightly-worker-B4: the rows the first attempt
      // appended stay, followed by the rows the retry appended.
      appendedRows: mergeAppendedRows(current.appendedRows, appendedRows),
      uncertainRows: mergeAppendedRows(current.uncertainRows, uncertainRows),
      unconfirmedRows: mergeAppendedRows(
        current.unconfirmedRows?.filter((row) => !retryAppended.has(row.link)),
        unconfirmedRows,
      ),
      // Sol nightly #4: acknowledged appends add up across attempts,
      // independent of the 200-row cap on the row copies.
      appendedTotal: priorAppendedTotal(current) + writeResult.appended,
      ...(current.lifecycle ? { lifecycle: { ...current.lifecycle, state: status, completedAt: updatedAt } } : {}),
      ...(current.runStats?.funnel ? { runStats: {
        ...current.runStats,
        funnel: { ...current.runStats.funnel, written: writeResult.appended, updated: writeResult.updated },
      } } : {}),
    };
    deps.runStatusStore.finishWriteRetry(updated);
    deps.logEvent("discovery.run.write_retry_completed", { runId, appended: writeResult.appended, updated: writeResult.updated });
    finishJson(200, { ok: true, runId, run: publicRunStatus(updated) }, corsHeaders);
  } catch (error) {
    // Sol nightly-worker-B3: the retry's own token never reaches the record.
    const message = redactCredentials(formatError(error), [googleAccessToken]);
    const partial = error instanceof Error && "partialResult" in error
      ? (error as { partialResult?: PipelineWriteResult }).partialResult
      : undefined;
    const updated = {
      ...current,
      status: "write_failed" as const,
      message: `Write retry failed: ${message}`,
      error: message,
      updatedAt: new Date().toISOString(),
      // Sol nightly-worker-B4: rows the failed retry still appended are kept.
      appendedRows: mergeAppendedRows(current.appendedRows, partial?.appendedRows),
      uncertainRows: mergeAppendedRows(current.uncertainRows, partial?.uncertainRows),
      unconfirmedRows: mergeAppendedRows(current.unconfirmedRows, partial?.unconfirmedRows),
      appendedTotal: priorAppendedTotal(current) + (partial?.appended ?? 0),
    };
    try { deps.runStatusStore.finishWriteRetry(updated); } catch { /* Original write set stays durable. */ }
    deps.logEvent("discovery.run.write_retry_failed", { runId, error: message });
    finishJson(503, { ok: false, code: "write_retry_failed", message, retryable: true,
      nextStep: "Fix the Google connection or authorization, then retry this run's write." }, corsHeaders);
  } finally {
    retryingWrites.delete(runId);
  }
}

/**
 * HOLES HUNT: every `/hunts` route takes the webhook secret in local and
 * hosted mode alike (they create, change and start runs), then reads a POST
 * body under the shared limit and hands off to the hunts handler.
 */
async function handleHunts(
  deps: WorkerRouterDependencies,
  readBody: (request: IncomingMessage) => Promise<string>,
  request: IncomingMessage,
  method: string,
  requestPath: string,
  requestUrl: URL,
  finishJson: (status: number, body: unknown, extraHeaders?: Record<string, string>) => void,
  corsHeaders: Record<string, string>,
): Promise<void> {
  const auth = hasValidWebhookSecret(deps.runtimeConfig.webhookSecret, headersForHandler(request.headers));
  if (!auth.valid) {
    finishJson(
      401,
      {
        ok: false,
        message: "Unauthorized hunts request.",
        auth: {
          category: auth.category,
          detail: auth.detail,
          ...(auth.remediation ? { remediation: auth.remediation } : {}),
        },
      },
      corsHeaders,
    );
    return;
  }
  if (!deps.hunts) {
    finishJson(503, { ok: false, code: "hunts_unavailable", message: "Hunts are not available on this worker." }, corsHeaders);
    return;
  }
  let bodyText = "";
  if (method === "POST") {
    try {
      bodyText = await readBody(request);
    } catch (error) {
      if (!(error instanceof BodyTooLargeError)) throw error;
      finishJson(413, { ok: false, code: "payload_too_large", message: "Request body exceeds the configured limit." }, corsHeaders);
      return;
    }
  }
  const result = await deps.hunts({ method, path: requestPath, query: requestUrl.searchParams, bodyText });
  finishJson(result.status, result.body, result.allow ? { ...corsHeaders, allow: result.allow } : corsHeaders);
}

/**
 * DISCAT D5: `GET /candidates?status=&limit=&sheetId=`. Same guard as
 * `GET /runs/:id`: the global Host and Origin checks, plus the webhook secret
 * on a hosted worker (there is no per-run token to accept here).
 */
function handleCandidates(
  deps: WorkerRouterDependencies,
  request: IncomingMessage,
  method: string,
  requestUrl: URL,
  finishJson: (status: number, body: unknown, extraHeaders?: Record<string, string>) => void,
  corsHeaders: Record<string, string>,
): void {
  if (method !== "GET") {
    finishJson(
      405,
      { ok: false, message: "Method not allowed" },
      { ...corsHeaders, allow: "GET,OPTIONS" },
    );
    return;
  }
  if (deps.runtimeConfig.runMode === "hosted") {
    const auth = hasValidWebhookSecret(
      deps.runtimeConfig.webhookSecret,
      headersForHandler(request.headers),
    );
    if (!auth.valid) {
      finishJson(
        401,
        { ok: false, message: "Unauthorized candidates request." },
        corsHeaders,
      );
      return;
    }
  }
  const rawStatus = String(requestUrl.searchParams.get("status") || "").trim();
  if (rawStatus && !isCandidateStatus(rawStatus)) {
    finishJson(
      400,
      {
        ok: false,
        code: "invalid_status",
        message: `Unknown candidate status "${rawStatus}".`,
        nextStep: `Use one of: ${CANDIDATE_CATALOG_STATUSES.join(", ")}.`,
      },
      corsHeaders,
    );
    return;
  }
  const rawLimit = String(requestUrl.searchParams.get("limit") || "").trim();
  const parsedLimit = rawLimit ? Number(rawLimit) : CANDIDATES_DEFAULT_LIMIT;
  if (!Number.isInteger(parsedLimit) || parsedLimit < 1) {
    finishJson(
      400,
      {
        ok: false,
        code: "invalid_limit",
        message: "limit must be a positive integer.",
        nextStep: `Send a limit between 1 and ${CANDIDATES_MAX_LIMIT}.`,
      },
      corsHeaders,
    );
    return;
  }
  if (!deps.candidateCatalog) {
    finishJson(
      503,
      {
        ok: false,
        code: "candidate_catalog_unavailable",
        message: "The candidate catalog is not available on this worker.",
      },
      corsHeaders,
    );
    return;
  }
  const status: CandidateCatalogStatus | null =
    rawStatus && isCandidateStatus(rawStatus) ? rawStatus : null;
  const sheetId = String(requestUrl.searchParams.get("sheetId") || "").trim() || null;
  const result = deps.candidateCatalog.listCandidates({
    status,
    limit: Math.min(parsedLimit, CANDIDATES_MAX_LIMIT),
    sheetId,
  });
  finishJson(
    200,
    {
      ok: true,
      counts: result.counts,
      total: result.total,
      // Lead payloads are the worker's own write material; keep them local.
      rows: result.rows.map(({ leadPayload: _leadPayload, ...row }) => row),
    },
    corsHeaders,
  );
}
