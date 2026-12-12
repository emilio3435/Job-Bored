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
 * token, busy. The run id is `nightlyRunId(sheetId, night)`: a hash in the
 * server-only `nightly_` namespace that no `/webhook` request can produce
 * (Sol nightly-worker-B1). It reaches the webhook handler in process, never
 * in a request body, together with the nightly marker the run record keeps,
 * so the record on disk answers a repeat POST across worker restarts and
 * only these runs are reported as `kind: "nightly"`.
 *
 * The same caller check (direct loopback + app token) releases a run's rows
 * on `GET /runs/:id` (B2) and answers the app's launch challenge on
 * `GET /health`.
 *
 * Nothing here logs a header value or the request body.
 */

import { createHash, createHmac, timingSafeEqual } from "node:crypto";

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
  type TrustedRunIdentity,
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
/**
 * The stable code `GET /runs/:id` gives a nightly run Google refused (401,
 * expired or revoked sign-in), next to GOOGLE_SIGN_IN_EXPIRED_MESSAGE.
 */
export const GOOGLE_SIGN_IN_EXPIRED_CODE = "google_signin_expired";
/**
 * Google answered 403: the sign-in is valid but this Google account cannot
 * edit the Sheet (sharing), so signing in again would not help.
 */
export const GOOGLE_SHEET_FORBIDDEN_MESSAGE =
  "JobBored cannot write to this Sheet. Check that this Google account can edit it.";
export const GOOGLE_SHEET_FORBIDDEN_CODE = "google_sheet_forbidden";

/** Server-only run id namespace for nightly runs (Sol nightly-worker-B1). */
export const NIGHTLY_RUN_ID_PREFIX = "nightly_";
/** The Mac app's launch challenge (desktop/launch-proof.mjs, server/launch-proof.mjs). */
export const LAUNCH_CHALLENGE_HEADER = "x-jobbored-launch-challenge";
export const LAUNCH_PROOF_LABEL = "jobbored-worker-launch-proof:";
const LAUNCH_CHALLENGE_PATTERN = /^[A-Za-z0-9_-]{22,128}$/;

const NIGHT_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const NIGHTLY_VARIATION_PREFIX = "autopilot-nightly-";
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

/** Who is calling: the headers and the socket the request came in on. */
export interface NightlyRunCaller {
  headers: Record<string, string | string[] | undefined>;
  socket: NightlyRunSocketLike | null;
}

export interface NightlyRunHttpRequest extends NightlyRunCaller {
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
  /**
   * The in-process `/webhook` handler, started in the background. `trusted`
   * carries the nightly run id and marker (Sol nightly-worker-B1); it must be
   * passed to the handler's `trustedRun` dependency, never into a body.
   */
  handleDiscovery(request: WebhookRequestLike, trusted?: TrustedRunIdentity): Promise<WebhookResponseLike>;
  loadStoredWorkerConfig(sheetId: string): Promise<StoredWorkerConfig>;
  isRunActive(): boolean;
  /** The id of the live run, when one is known. */
  activeRunId?(): string | null;
  now(): Date;
  log?(event: string, details: Record<string, unknown>): void;
}

export type NightlyRunHandler = ((request: NightlyRunHttpRequest) => Promise<NightlyRunHttpResponse>) & {
  /**
   * Sol nightly-worker-B2: true only for the Mac app itself, a direct
   * loopback caller (local worker, loopback socket, loopback Host, no
   * forwarding headers) presenting the app token. Only such a caller gets
   * the contract fields and the rows a run wrote on `GET /runs/:id`.
   */
  mayReadRunRows?(caller: NightlyRunCaller): boolean;
  /**
   * The answer to the app's launch challenge on `GET /health`:
   * base64url HMAC-SHA256(key = app token, "jobbored-worker-launch-proof:" + nonce),
   * or "" (no token, no or malformed nonce, or not a direct loopback caller).
   */
  launchProof?(caller: NightlyRunCaller): string;
};

/** What createNightlyRunHandler returns: the handler with both caller checks. */
export type NightlyRunService = NightlyRunHandler & Required<Pick<NightlyRunHandler, "mayReadRunRows" | "launchProof">>;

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

function isLoopbackOnly(deps: Pick<NightlyRunDependencies, "runMode">, request: NightlyRunCaller): boolean {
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

/**
 * The run id of one Sheet's night. Server-only namespace (Sol
 * nightly-worker-B1): `/webhook` ids are `run_<hash>` or random, and the
 * webhook refuses idempotency keys that start with `nightly_` or `nightly:`.
 */
export function nightlyRunId(sheetId: string, night: string): string {
  const identity = ["jobbored-nightly-run-v1", String(sheetId || "").trim(), String(night || "").trim()].join("\n");
  return `${NIGHTLY_RUN_ID_PREFIX}${createHash("sha256").update(identity).digest("hex").slice(0, 32)}`;
}

export function nightlyVariationKey(night: string): string {
  return `${NIGHTLY_VARIATION_PREFIX}${night}`;
}

/**
 * The night of a nightly run, from the marker only the worker's own nightly
 * handler saves (after its app-token gate) on an id in the nightly
 * namespace; null for every other run, whatever its trigger or variation key.
 */
export function nightOfRun(status: Pick<DiscoveryRunStatusPayload, "runId" | "trigger" | "nightly">): string | null {
  if (status.trigger !== "scheduled") return null;
  if (!String(status.runId || "").startsWith(NIGHTLY_RUN_ID_PREFIX)) return null;
  const night = String(status.nightly?.night || "");
  return isValidNight(night) ? night : null;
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

const GOOGLE_AUTH_REJECTION = /sign-in from the dashboard expired|\bHTTP 401\b|invalid_grant|UNAUTHENTICATED|invalid authentication credentials/i;
const GOOGLE_SHEET_FORBIDDEN = /\bHTTP 403\b|PERMISSION_DENIED/i;

/**
 * Why Google refused a finished nightly run, if it did: "expired" for a 401
 * (expired or revoked sign-in), "forbidden" for a 403 (the account cannot
 * edit the Sheet). A recorded HTTP status wins over message text, because the
 * writer words both as a sign-in problem.
 */
export function googleAccessProblem(status: DiscoveryRunStatusPayload): "expired" | "forbidden" | null {
  // Sol nightly-worker-B5: the DiscoveryRuns history write saw a 401.
  if (status.terminal && status.googleAccessRejected === true) return "expired";
  if (status.status !== "failed" && status.status !== "write_failed") return null;
  const writeError = status.writeResult?.writeError;
  if (writeError?.httpStatus === 401) return "expired";
  if (writeError?.httpStatus === 403) return "forbidden";
  const texts = [writeError?.message, status.error].filter((text): text is string => typeof text === "string");
  if (texts.some((text) => GOOGLE_SHEET_FORBIDDEN.test(text))) return "forbidden";
  if (texts.some((text) => GOOGLE_AUTH_REJECTION.test(text))) return "expired";
  return null;
}

/** True when Google refused the run's access token or the Sheet write. */
export function isGoogleAccessRejected(status: DiscoveryRunStatusPayload): boolean {
  return googleAccessProblem(status) !== null;
}

function contractRow(row: NonNullable<DiscoveryRunStatusPayload["appendedRows"]>[number]): Record<string, unknown> {
  return {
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
  };
}

/**
 * The contract fields `GET /runs/:id` adds for the Mac app: `state`,
 * `found`, `written`, `finishedAt`, plus `kind` and `night` on a nightly
 * run. A nightly run Google refused says so in `message` in plain words and
 * ends `failed`, also when only the DiscoveryRuns history write saw the
 * rejection (B5). With `includeRows`, a finished nightly run adds
 * `writtenRows` (r4/r4.1) and `uncertainRows` (B6); the router passes it only
 * for the app itself (B2).
 */
export function runStatusContractFields(
  status: DiscoveryRunStatusPayload,
  options: { includeRows?: boolean } = {},
): Record<string, unknown> {
  const found = status.runStats?.funnel?.candidates ?? status.lifecycle?.normalizedLeadCount ?? 0;
  const night = nightOfRun(status);
  const appendedRows = status.appendedRows || [];
  // Sol nightly #4: appends Google acknowledged across the first write and
  // every retry (`appendedTotal`, kept by the retry route), never lowered by
  // the 200-row cap on the row copies; `writeResult.appended` is the last
  // attempt's count.
  const acknowledged = status.appendedTotal ?? status.writeResult?.appended ?? 0;
  const written = Math.max(acknowledged, night ? appendedRows.length : 0);
  const fields: Record<string, unknown> = {
    state: nightlyRunState(status),
    found,
    written,
    finishedAt: status.completedAt || null,
  };
  if (night) {
    fields.kind = "nightly";
    fields.night = night;
    const problem = googleAccessProblem(status);
    if (problem === "expired") {
      fields.message = GOOGLE_SIGN_IN_EXPIRED_MESSAGE;
      fields.errorCode = GOOGLE_SIGN_IN_EXPIRED_CODE;
    } else if (problem === "forbidden") {
      fields.message = GOOGLE_SHEET_FORBIDDEN_MESSAGE;
      fields.errorCode = GOOGLE_SHEET_FORBIDDEN_CODE;
    }
    // r4/r4.1: a finished nightly run, done or failed, reports the rows
    // Google accepted for its append, as sent and in append order ([] when
    // none landed). B6: rows whose append response was lost, then found in
    // the Sheet by a successful read, are listed apart: the worker cannot
    // prove it wrote them. B6 round 2: rows whose confirming read failed are
    // never listed; `writeUnconfirmed` says the handoff may be incomplete.
    if (options.includeRows && (fields.state === "done" || fields.state === "failed")) {
      fields.writtenRows = appendedRows.slice(0, PIPELINE_APPENDED_ROWS_CAP).map(contractRow);
      const uncertain = (status.uncertainRows || []).slice(0, PIPELINE_APPENDED_ROWS_CAP);
      if (uncertain.length) fields.uncertainRows = uncertain.map(contractRow);
      const unconfirmed = (status.unconfirmedRows || []).length;
      if (unconfirmed) {
        fields.writeUnconfirmed = true;
        fields.unconfirmedRowCount = Math.min(unconfirmed, PIPELINE_APPENDED_ROWS_CAP);
      }
    }
  }
  return fields;
}

/**
 * The contract `state` of a run, the same for `GET /runs/:id` and a POST
 * replay (Sol nightly #3): a finished nightly run Google refused is `failed`,
 * whatever its run status says.
 */
export function nightlyRunState(status: DiscoveryRunStatusPayload): NightlyRunState {
  const state = nightlyStateOf(status.status);
  if (status.terminal && nightOfRun(status) && isGoogleAccessRejected(status)) return "failed";
  return state;
}

/** True for a direct loopback caller presenting the current app token. */
function isAppCaller(deps: Pick<NightlyRunDependencies, "runMode" | "readAutopilotToken">, caller: NightlyRunCaller): boolean {
  if (headerValue(caller.headers, "origin") !== null) return false;
  if (!isLoopbackOnly(deps, caller)) return false;
  const expected = String(deps.readAutopilotToken() || "").trim();
  const provided = String(headerValue(caller.headers, AUTOPILOT_TOKEN_HEADER) || "").trim();
  return !!expected && !!provided && tokensMatch(expected, provided);
}

/**
 * The launch proof for one challenge (desktop/launch-proof.mjs computes the
 * same): base64url HMAC-SHA256(key = app token, LABEL + challenge), or ""
 * when there is no token or the challenge is malformed.
 */
export function launchProofFor(token: string, challenge: unknown): string {
  const key = String(token || "").trim();
  if (!key || typeof challenge !== "string" || !LAUNCH_CHALLENGE_PATTERN.test(challenge)) return "";
  return createHmac("sha256", key).update(LAUNCH_PROOF_LABEL + challenge).digest("base64url");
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

export function createNightlyRunHandler(deps: NightlyRunDependencies): NightlyRunService {
  // One POST per run id at a time: a concurrent POST for the same night waits
  // for the first and answers with its run.
  const inFlight = new Map<string, Promise<NightlyRunHttpResponse>>();

  function answerExisting(runId: string, existing: DiscoveryRunStatusPayload): NightlyRunHttpResponse {
    return { status: 200, body: { ok: true, runId, state: nightlyRunState(existing), reused: true } };
  }

  function recordRefusedStart(runId: string, body: NightlyBody, message: string, detail: string): NightlyRunHttpResponse {
    const at = deps.now().toISOString();
    const accepted = buildAcceptedRunStatus({
      runId,
      trigger: "scheduled",
      request: { sheetId: body.sheetId, variationKey: nightlyVariationKey(body.night), requestedAt: at },
      acceptedAt: at,
      nightly: { night: body.night },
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
        discoveryProfile,
        googleAccessToken: body.googleAccessToken,
      }),
    }, { runId, nightly: { night: body.night } });
    const parsed = parseJson(response.body);
    if (response.status === 409 && parsed?.reason === "run_active") return busy();
    const ackRunId = typeof parsed?.runId === "string" ? parsed.runId : "";
    if (response.status >= 200 && response.status < 300 && parsed?.ok === true && ackRunId) {
      const status = deps.runStatusStore.get(ackRunId);
      deps.log?.("discovery.nightly.started", { runId: ackRunId, night: body.night });
      return {
        status: 200,
        body: { ok: true, runId: ackRunId, state: status ? nightlyRunState(status) : "queued", reused: false },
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

  const handler = (async (request: NightlyRunHttpRequest): Promise<NightlyRunHttpResponse> => {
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

    // A POST for a night already starting waits for that attempt. If it
    // created the night's record, this is a repeat; if it created none
    // (busy, for one), this POST goes through the normal gates itself
    // (Sol nightly #7).
    for (let pending = inFlight.get(runId); pending; pending = inFlight.get(runId)) {
      await pending;
      const status = deps.runStatusStore.get(runId);
      if (status) return answerExisting(runId, status);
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
  }) as NightlyRunService;
  handler.mayReadRunRows = (caller) => isAppCaller(deps, caller);
  handler.launchProof = (caller) => {
    const challenge = headerValue(caller.headers, LAUNCH_CHALLENGE_HEADER);
    if (challenge === null || !LAUNCH_CHALLENGE_PATTERN.test(challenge)) return "";
    if (!isLoopbackOnly(deps, caller)) return "";
    return launchProofFor(deps.readAutopilotToken(), challenge);
  };
  return handler;
}
