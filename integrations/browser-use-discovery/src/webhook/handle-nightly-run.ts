/**
 * handle-nightly-run.ts: the worker side of the Mac app's nightly search
 * (docs/programs/autopilot-20261211/NIGHTLY-SEARCH-CONTRACT.md on the
 * autopilot program branch).
 *
 * `POST /runs {trigger:"nightly", night, sheetId, maxLeads, googleAccessToken}`
 * starts one search per Sheet and night. The run goes through the same
 * in-process `/webhook` handler as a manual "Find jobs" run (so the Google
 * access token is trimmed, stripped from the request before anything is
 * saved, and used only by a per-request Sheets writer), dispatched as the
 * existing `scheduled-local` trigger and always in the background.
 *
 * Gate order: Origin, loopback, app token, body, earlier run for the same
 * night (answered `reused: true` even while it is still running), Google
 * token, busy. The run id is `deriveIdempotentRunId` over
 * `nightly:<night>` + sheetId, so the record the run-status store already
 * keeps on disk answers a repeat POST across worker restarts.
 *
 * Nothing here logs a header value or the request body.
 */

import { createHash, timingSafeEqual } from "node:crypto";

import {
  isAllowedLoopbackHost,
  isLoopbackAddress,
} from "../../../../server/security-boundaries.mjs";
import {
  DISCOVERY_WEBHOOK_EVENT,
  DISCOVERY_WEBHOOK_SCHEMA_VERSION,
  PIPELINE_APPENDED_ROWS_CAP,
  type DiscoveryRunStatusPayload,
  type StoredWorkerConfig,
} from "../contracts.ts";
import { PLACEHOLDER_SHEET_ID } from "../sheets/credential-readiness.ts";
import {
  buildAcceptedRunStatus,
  buildFailedRunStatus,
  type DiscoveryRunStatusStore,
} from "../state/run-status-store.ts";
import {
  deriveIdempotentRunId,
  type WebhookRequestLike,
  type WebhookResponseLike,
} from "./handle-discovery-webhook.ts";

export const AUTOPILOT_TOKEN_HEADER = "x-jobbored-autopilot-token";
export const AUTOPILOT_TOKEN_ENV = "JOBBORED_AUTOPILOT_TOKEN";
export const NIGHTLY_TRIGGER = "nightly";
/** The run log label a nightly run carries (DiscoveryRuns "Scheduled (local)"). */
export const NIGHTLY_DISPATCH_TRIGGER = "scheduled-local";
export const GOOGLE_SIGN_IN_EXPIRED_MESSAGE =
  "Google sign-in expired. Open JobBored and sign in again.";

const NIGHT_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const NIGHTLY_VARIATION_PREFIX = "autopilot-nightly-";
const NIGHTLY_VARIATION_PATTERN = /^autopilot-nightly-(\d{4}-\d{2}-\d{2})$/;
const MAX_SHEET_ID_LENGTH = 200;
const MAX_GOOGLE_ACCESS_TOKEN_LENGTH = 4096;
const MAX_LEADS_LIMIT = 1000;

/** Headers a proxy or tunnel adds; a nightly start must come straight from this Mac. */
const FORWARDING_HEADERS = [
  "forwarded",
  "x-forwarded-for",
  "x-forwarded-host",
  "x-forwarded-proto",
  "x-forwarded-port",
  "x-forwarded-server",
  "x-real-ip",
  "x-client-ip",
  "x-original-host",
  "true-client-ip",
  "cf-connecting-ip",
  "cf-ray",
  "fly-client-ip",
  "tailscale-user-login",
  "via",
] as const;

export type NightlyRunState = "queued" | "running" | "done" | "failed";

export interface NightlyRunSocketLike {
  localAddress?: string;
  localPort?: number;
  remoteAddress?: string;
  encrypted?: boolean;
}

export interface NightlyRunHttpRequest {
  headers: Record<string, string | string[] | undefined>;
  socket: NightlyRunSocketLike | null;
  /** Read only after the caller is authenticated. */
  readBody(): Promise<string>;
}

export interface NightlyRunHttpResponse {
  status: number;
  body: Record<string, unknown>;
}

export interface NightlyRunDependencies {
  runMode: "local" | "hosted";
  webhookSecret: string;
  /** Read at request time, so an unset or rotated token takes effect at once. */
  readAutopilotToken(): string;
  runStatusStore: Pick<DiscoveryRunStatusStore, "get" | "put">;
  /** The in-process `/webhook` handler, started in the background. */
  handleDiscovery(request: WebhookRequestLike): Promise<WebhookResponseLike>;
  loadStoredWorkerConfig(sheetId: string): Promise<StoredWorkerConfig>;
  isRunActive(): boolean;
  /** The id of the live run, when one is known. */
  activeRunId?(): string | null;
  now(): Date;
  log?(event: string, details: Record<string, unknown>): void;
}

export type NightlyRunHandler = (request: NightlyRunHttpRequest) => Promise<NightlyRunHttpResponse>;

type NightlyBody = {
  night: string;
  sheetId: string;
  maxLeads: number | null;
  googleAccessToken: string;
};

function refusal(status: number, code: string, error: string, extra: Record<string, unknown> = {}): NightlyRunHttpResponse {
  return { status, body: { ok: false, error, message: error, code, ...extra } };
}

function headerValue(headers: Record<string, string | string[] | undefined>, name: string): string | null {
  for (const [key, value] of Object.entries(headers || {})) {
    if (key.toLowerCase() !== name) continue;
    if (value === undefined) return null;
    return Array.isArray(value) ? String(value[0] ?? "") : String(value);
  }
  return null;
}

/** Constant-time compare over fixed-length digests; no length-based early return. */
function tokensMatch(expected: string, provided: string): boolean {
  const left = createHash("sha256").update(expected).digest();
  const right = createHash("sha256").update(provided).digest();
  return timingSafeEqual(left, right);
}

function isLoopbackOnly(deps: NightlyRunDependencies, request: NightlyRunHttpRequest): boolean {
  if (deps.runMode !== "local") return false;
  for (const name of FORWARDING_HEADERS) {
    if (headerValue(request.headers, name) !== null) return false;
  }
  const socket = request.socket;
  if (!socket) return false;
  if (!isLoopbackAddress(socket.localAddress) || !isLoopbackAddress(socket.remoteAddress)) return false;
  // A tunnel forwards to loopback with its public Host; only a loopback name passes.
  return isAllowedLoopbackHost(
    headerValue(request.headers, "host"),
    socket.localPort,
    socket.encrypted ? "https" : "http",
  );
}

function isValidNight(night: string): boolean {
  const match = NIGHT_PATTERN.exec(night);
  if (!match) return false;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

function parseNightlyBody(bodyText: string): { ok: true; body: NightlyBody } | { ok: false; error: string } {
  let payload: unknown;
  try {
    payload = JSON.parse(String(bodyText || ""));
  } catch {
    return { ok: false, error: "The request body must be JSON." };
  }
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return { ok: false, error: "The request body must be a JSON object." };
  }
  const body = payload as Record<string, unknown>;
  if (body.trigger !== NIGHTLY_TRIGGER) {
    return { ok: false, error: 'trigger must be "nightly".' };
  }
  const night = typeof body.night === "string" ? body.night.trim() : "";
  if (!isValidNight(night)) {
    return { ok: false, error: "night must be a calendar date written YYYY-MM-DD." };
  }
  const sheetId = typeof body.sheetId === "string" ? body.sheetId.trim() : "";
  if (!sheetId || sheetId === PLACEHOLDER_SHEET_ID || sheetId.length > MAX_SHEET_ID_LENGTH) {
    return { ok: false, error: "sheetId must name the connected Google Sheet." };
  }
  let maxLeads: number | null = null;
  if (body.maxLeads !== undefined && body.maxLeads !== null) {
    if (
      typeof body.maxLeads !== "number" ||
      !Number.isInteger(body.maxLeads) ||
      body.maxLeads < 1 ||
      body.maxLeads > MAX_LEADS_LIMIT
    ) {
      return { ok: false, error: `maxLeads must be a whole number from 1 to ${MAX_LEADS_LIMIT}.` };
    }
    maxLeads = body.maxLeads;
  }
  if (body.googleAccessToken !== undefined && body.googleAccessToken !== null) {
    if (typeof body.googleAccessToken !== "string") {
      return { ok: false, error: "googleAccessToken must be a string." };
    }
    if (body.googleAccessToken.trim().length > MAX_GOOGLE_ACCESS_TOKEN_LENGTH) {
      return { ok: false, error: `googleAccessToken must be at most ${MAX_GOOGLE_ACCESS_TOKEN_LENGTH} characters.` };
    }
  }
  const googleAccessToken = typeof body.googleAccessToken === "string" ? body.googleAccessToken.trim() : "";
  return { ok: true, body: { night, sheetId, maxLeads, googleAccessToken } };
}

export function nightlyIdempotencyKey(night: string): string {
  return `nightly:${night}`;
}

export function nightlyRunId(sheetId: string, night: string): string {
  // Never null: an idempotency key is always present.
  return deriveIdempotentRunId({ sheetId, idempotencyKey: nightlyIdempotencyKey(night) }) as string;
}

export function nightlyVariationKey(night: string): string {
  return `${NIGHTLY_VARIATION_PREFIX}${night}`;
}

/** The night of a nightly run, read back from its saved request; null for other runs. */
export function nightOfRun(status: Pick<DiscoveryRunStatusPayload, "trigger" | "request">): string | null {
  if (status.trigger !== "scheduled") return null;
  const match = NIGHTLY_VARIATION_PATTERN.exec(String(status.request?.variationKey || ""));
  return match ? match[1] : null;
}

export function nightlyStateOf(status: DiscoveryRunStatusPayload["status"]): NightlyRunState {
  switch (status) {
    case "accepted":
      return "queued";
    case "running":
      return "running";
    case "completed":
    case "partial":
    case "empty":
      return "done";
    default:
      return "failed";
  }
}

const GOOGLE_AUTH_REJECTION = /sign-in from the dashboard expired|\bHTTP 40[13]\b|invalid_grant|UNAUTHENTICATED|invalid authentication credentials/i;

/** True when Google refused the run's access token (expired or revoked). */
export function isGoogleAccessRejected(status: DiscoveryRunStatusPayload): boolean {
  if (status.status !== "failed" && status.status !== "write_failed") return false;
  const writeError = status.writeResult?.writeError;
  if (writeError && (writeError.httpStatus === 401 || writeError.httpStatus === 403)) return true;
  return [writeError?.message, status.error].some(
    (text) => typeof text === "string" && GOOGLE_AUTH_REJECTION.test(text),
  );
}

/**
 * The contract fields `GET /runs/:id` adds to every run: `state`, `found`,
 * `written`, `finishedAt`, plus `kind` and `night` on a nightly run. Existing
 * fields stay as they are, except that a nightly run Google refused says so
 * in `message` in plain words.
 */
export function runStatusContractFields(status: DiscoveryRunStatusPayload): Record<string, unknown> {
  const found = status.runStats?.funnel?.candidates ?? status.lifecycle?.normalizedLeadCount ?? 0;
  const written = status.writeResult?.appended ?? 0;
  const fields: Record<string, unknown> = {
    state: nightlyStateOf(status.status),
    found,
    written,
    finishedAt: status.completedAt || null,
  };
  const night = nightOfRun(status);
  if (night) {
    fields.kind = "nightly";
    fields.night = night;
    if (isGoogleAccessRejected(status)) fields.message = GOOGLE_SIGN_IN_EXPIRED_MESSAGE;
    // r4/r4.1: a finished nightly run, done or failed, reports the rows
    // Google accepted for its append, as sent and in append order ([] when
    // none landed).
    if (fields.state === "done" || fields.state === "failed") {
      fields.writtenRows = (status.appendedRows || [])
        .slice(0, PIPELINE_APPENDED_ROWS_CAP)
        .map((row) => ({
          title: row.title,
          company: row.company,
          link: row.link,
          location: row.location,
          source: row.source,
          salary: row.salary,
          fitScore: typeof row.fitScore === "number" && Number.isFinite(row.fitScore) ? row.fitScore : null,
          status: row.status,
          dateFound: row.dateFound,
          summary: row.summary,
        }));
    }
  }
  return fields;
}

function joinList(value: unknown): string {
  if (Array.isArray(value)) {
    return value.map((entry) => String(entry ?? "").trim()).filter(Boolean).join(", ");
  }
  return typeof value === "string" ? value.trim() : "";
}

/** The saved per-Sheet search intent, with the same role-tag fallback as scheduled-local. */
function storedIntent(config: StoredWorkerConfig): { targetRoles: string; keywordsInclude: string } {
  let targetRoles = joinList(config.targetRoles);
  const keywordsInclude = joinList(config.includeKeywords);
  if (!targetRoles && !keywordsInclude) {
    const tags = new Set<string>();
    for (const company of config.atsCompanies || []) {
      for (const tag of company?.roleTags || []) {
        const trimmed = String(tag || "").trim();
        if (trimmed) tags.add(trimmed);
      }
    }
    targetRoles = [...tags].join(", ");
  }
  return { targetRoles, keywordsInclude };
}

function parseJson(text: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(text);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export function createNightlyRunHandler(deps: NightlyRunDependencies): NightlyRunHandler {
  // One POST per run id at a time: a concurrent POST for the same night waits
  // for the first and answers with its run.
  const inFlight = new Map<string, Promise<NightlyRunHttpResponse>>();

  function answerExisting(runId: string, existing: DiscoveryRunStatusPayload): NightlyRunHttpResponse {
    return { status: 200, body: { ok: true, runId, state: nightlyStateOf(existing.status), reused: true } };
  }

  function recordRefusedStart(runId: string, body: NightlyBody, message: string, detail: string): NightlyRunHttpResponse {
    const at = deps.now().toISOString();
    const accepted = buildAcceptedRunStatus({
      runId,
      trigger: "scheduled",
      request: { sheetId: body.sheetId, variationKey: nightlyVariationKey(body.night), requestedAt: at },
      acceptedAt: at,
    });
    const failed = { ...buildFailedRunStatus(accepted, new Error(detail || message), at), message };
    deps.runStatusStore.put(failed);
    deps.log?.("discovery.nightly.start_refused", { runId, night: body.night, message });
    return { status: 200, body: { ok: true, runId, state: "failed", reused: false } };
  }

  async function start(runId: string, body: NightlyBody): Promise<NightlyRunHttpResponse> {
    let stored: StoredWorkerConfig;
    try {
      stored = await deps.loadStoredWorkerConfig(body.sheetId);
    } catch (error) {
      return recordRefusedStart(
        runId,
        body,
        "Nightly search could not read its saved search settings.",
        error instanceof Error ? error.message : String(error),
      );
    }
    // Another request may have started this night while the settings loaded.
    const raced = deps.runStatusStore.get(runId);
    if (raced) return answerExisting(runId, raced);
    if (deps.isRunActive()) return busy();
    const intent = storedIntent(stored);
    if (!intent.targetRoles && !intent.keywordsInclude) {
      return recordRefusedStart(
        runId,
        body,
        "Nightly search has no saved roles or keywords for this Sheet. Open JobBored, set what to search for, and save.",
        "The worker's saved settings for this Sheet have no target roles or keywords.",
      );
    }
    const requestedAt = deps.now().toISOString();
    const discoveryProfile: Record<string, string> = {};
    if (intent.targetRoles) discoveryProfile.targetRoles = intent.targetRoles;
    if (intent.keywordsInclude) discoveryProfile.keywordsInclude = intent.keywordsInclude;
    // The settings merge keeps the smaller of this and the saved per-run cap.
    if (body.maxLeads !== null) discoveryProfile.maxLeadsPerRun = String(body.maxLeads);
    const response = await deps.handleDiscovery({
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-discovery-secret": deps.webhookSecret,
      },
      bodyText: JSON.stringify({
        event: DISCOVERY_WEBHOOK_EVENT,
        schemaVersion: DISCOVERY_WEBHOOK_SCHEMA_VERSION,
        sheetId: body.sheetId,
        variationKey: nightlyVariationKey(body.night),
        requestedAt,
        trigger: NIGHTLY_DISPATCH_TRIGGER,
        idempotencyKey: nightlyIdempotencyKey(body.night),
        discoveryProfile,
        googleAccessToken: body.googleAccessToken,
      }),
    });
    const parsed = parseJson(response.body);
    if (response.status === 409 && parsed?.reason === "run_active") return busy();
    const ackRunId = typeof parsed?.runId === "string" ? parsed.runId : "";
    if (response.status >= 200 && response.status < 300 && parsed?.ok === true && ackRunId) {
      const status = deps.runStatusStore.get(ackRunId);
      deps.log?.("discovery.nightly.started", { runId: ackRunId, night: body.night });
      return {
        status: 200,
        body: { ok: true, runId: ackRunId, state: status ? nightlyStateOf(status.status) : "queued", reused: false },
      };
    }
    // The discovery handler refused to start (config, credential, intent).
    // The night still gets one run record that says why, so the caller's
    // poll ends in `failed` with a sentence for the run log.
    const reason = typeof parsed?.message === "string" && parsed.message ? parsed.message : `HTTP ${response.status}`;
    return recordRefusedStart(runId, body, `Nightly search could not start: ${reason}`, reason);
  }

  function busy(): NightlyRunHttpResponse {
    const activeRunId = deps.activeRunId?.() || null;
    return refusal(409, "busy", "A search is already running; nightly search did not start.", {
      ...(activeRunId ? { runId: activeRunId } : {}),
      retryable: true,
    });
  }

  return async (request) => {
    if (headerValue(request.headers, "origin") !== null) {
      return refusal(403, "origin_not_allowed", "Nightly search cannot be started from a web page.");
    }
    if (!isLoopbackOnly(deps, request)) {
      return refusal(403, "loopback_only", "Nightly search can only be started by the JobBored app on this Mac.");
    }
    const expected = String(deps.readAutopilotToken() || "").trim();
    const provided = String(headerValue(request.headers, AUTOPILOT_TOKEN_HEADER) || "").trim();
    if (!expected || !provided || !tokensMatch(expected, provided)) {
      return refusal(401, "token_required", "Nightly search needs the JobBored app's token.");
    }
    const parsed = parseNightlyBody(await request.readBody());
    if (!parsed.ok) return refusal(422, "invalid_request", parsed.error);
    const body = parsed.body;
    const runId = nightlyRunId(body.sheetId, body.night);

    const pending = inFlight.get(runId);
    if (pending) {
      const first = await pending;
      if (first.status !== 200) return first;
      const status = deps.runStatusStore.get(runId);
      return { status: 200, body: { ...first.body, ...(status ? { state: nightlyStateOf(status.status) } : {}), reused: true } };
    }
    const existing = deps.runStatusStore.get(runId);
    if (existing) return answerExisting(runId, existing);
    if (!body.googleAccessToken) {
      return refusal(409, "google_access_missing", "Nightly search needs a Google sign-in. Open JobBored and sign in.");
    }
    if (deps.isRunActive()) return busy();

    const work = start(runId, body);
    inFlight.set(runId, work);
    try {
      return await work;
    } finally {
      inFlight.delete(runId);
    }
  };
}
