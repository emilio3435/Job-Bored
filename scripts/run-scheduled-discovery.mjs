#!/usr/bin/env node
/**
 * Build the current discovery webhook payload at fire time and POST it to the
 * local browser-use-discovery worker. Used by launchd/systemd/cron/Task
 * Scheduler so scheduled runs use the same payload builder as #discoveryBtn.
 */
import { createRequire } from "node:module";
import { existsSync, openSync, readFileSync } from "node:fs";
import { platform } from "node:os";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { parseDotEnv } from "./lib/env.mjs";
import {
  envPath,
  normalizeSheetIdCandidate,
  readScheduleBreadcrumb,
  readWorkerConfigSheetId,
  workerConfigPath,
} from "./lib/schedule.mjs";
import { spawnNpm } from "./lib/spawn-npm.mjs";
import {
  claimScheduledDay,
  scheduledDispatchDir,
} from "./lib/scheduled-claim.mjs";
import {
  configuredSheetIdCandidate,
  pickWorkerConfigPayload,
} from "./lib/worker-config-shape.mjs";
import {
  profileToDiscoveryIntent,
  readUserProfile,
  resolveProfilePath,
} from "./lib/profile-intent.mjs";

const require = createRequire(import.meta.url);
const payloadBuilder = require("../discovery-payload.js");
const FAIL_PREFIX = "scheduled-discovery";
// HOLES §0.11: the dispatch POST gets a generous 60 s to be accepted.
export const DEFAULT_DISPATCH_TIMEOUT_MS = 60_000;
/**
 * Exit status when nothing was sent because no worker answered and
 * --no-start-worker forbade starting one (EX_TEMPFAIL). The desktop timer
 * retries later the same day on this status instead of spending the day.
 */
export const EXIT_WORKER_UNAVAILABLE = 75;

function fail(message, code = 1) {
  console.error(`${FAIL_PREFIX}: ${message}`);
  process.exit(code);
}

function printUsage(code = 0) {
  const out = code === 0 ? console.log : console.error;
  out(`${FAIL_PREFIX}

Posts one scheduled discovery run to the local worker webhook.

Usage:
  node scripts/run-scheduled-discovery.mjs --trigger scheduled-local
  node scripts/run-scheduled-discovery.mjs --sheet-id YOUR_SHEET_ID --dry-run

Options:
  --trigger NAME  scheduled-local, scheduled-github, scheduled-appsscript, or cli.
                  Default: scheduled-local.
  --sheet-id ID   Sheet ID to pin into the discovery webhook payload.
  --port N        Worker port. Default: BROWSER_USE_DISCOVERY_PORT in .env or 8644.
  --dispatch-timeout-ms N
                  How long the worker has to accept the run. Default: ${DEFAULT_DISPATCH_TIMEOUT_MS}.
  --dry-run       Print the payload JSON instead of POSTing it.
  --no-start-worker
                  Do not start a worker when none answers; exit ${EXIT_WORKER_UNAVAILABLE}
                  instead (the desktop app supervises its own worker).
  --day YYYY-MM-DD
                  The local day a scheduled-local run is for (the desktop
                  timer passes it). Default: today.
  --desktop-timer Set by the JobBored desktop app's daily timer. On macOS a
                  scheduled-local run without it is refused: the desktop
                  app is the only local scheduler there.
  --help, -h      Show this message.
`);
  process.exit(code);
}

export function parseArgs(argv) {
  const out = {
    trigger: "scheduled-local",
    sheetId: "",
    port: null,
    dispatchTimeoutMs: DEFAULT_DISPATCH_TIMEOUT_MS,
    dryRun: false,
    startWorker: true,
    desktopTimer: false,
    day: "",
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") printUsage(0);
    if (arg === "--dry-run") {
      out.dryRun = true;
      continue;
    }
    if (arg === "--no-start-worker") {
      out.startWorker = false;
      continue;
    }
    if (arg === "--desktop-timer") {
      out.desktopTimer = true;
      continue;
    }
    const next = argv[i + 1];
    if (arg === "--day") {
      if (!next || !/^\d{4}-\d{2}-\d{2}$/.test(next)) {
        fail("--day must be YYYY-MM-DD");
      }
      out.day = next;
      i += 1;
      continue;
    }
    if (
      arg === "--trigger" ||
      arg === "--sheet-id" ||
      arg === "--port" ||
      arg === "--dispatch-timeout-ms"
    ) {
      if (next === undefined || next.startsWith("--")) {
        fail(`missing value for ${arg}`);
      }
      if (arg === "--trigger") {
        out.trigger = String(next).trim() || "scheduled-local";
      } else if (arg === "--sheet-id") {
        out.sheetId = String(next).trim();
      } else if (arg === "--dispatch-timeout-ms") {
        const ms = Number(next);
        if (!Number.isInteger(ms) || ms < 1) {
          fail("--dispatch-timeout-ms must be a positive integer");
        }
        out.dispatchTimeoutMs = ms;
      } else {
        const port = Number(next);
        if (!Number.isInteger(port) || port < 1 || port > 65535) {
          fail("--port must be an integer from 1 to 65535");
        }
        out.port = port;
      }
      i += 1;
      continue;
    }
    fail(`unknown argument: ${arg}`);
  }
  return out;
}

function readJson(pathname) {
  if (!existsSync(pathname)) return {};
  try {
    const parsed = JSON.parse(readFileSync(pathname, "utf8"));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? parsed
      : {};
  } catch {
    return {};
  }
}

function parseJsonObject(value) {
  const raw = String(value || "").trim();
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? parsed
      : {};
  } catch {
    return {};
  }
}

function joinStoredList(value) {
  if (Array.isArray(value)) {
    return value
      .map((item) => String(item || "").trim())
      .filter(Boolean)
      .join(", ");
  }
  return typeof value === "string" ? value.trim() : "";
}

/**
 * Pull role hints from atsCompanies[*].roleTags so refresh has non-blank
 * intent even when the user has not filled in `targetRoles`/`includeKeywords`.
 * Keeps the implicit intent local to the cron path; the webhook handler
 * preflight is untouched.
 */
function deriveIntentFromAtsCompanies(workerConfig) {
  const ats = Array.isArray(workerConfig.atsCompanies)
    ? workerConfig.atsCompanies
    : [];
  const tagSet = new Set();
  for (const company of ats) {
    if (!company || typeof company !== "object") continue;
    const tags = Array.isArray(company.roleTags) ? company.roleTags : [];
    for (const tag of tags) {
      const trimmed = String(tag || "").trim();
      if (trimmed) tagSet.add(trimmed);
    }
  }
  return Array.from(tagSet);
}

/**
 * Search intent for one scheduled run. Priority, field by field:
 *   1. COMMAND_CENTER_DISCOVERY_PROFILE_JSON (explicit override, whole object)
 *   2. the user profile from the resume + wizard (roles, seniority, work mode)
 *   3. worker-config.json (everything else, and fallback for the above)
 * @param {Record<string, any>} workerConfig
 * @param {Record<string, any>} env
 * @param {Record<string, any> | null} [userProfile]
 */
export function buildDiscoveryProfile(workerConfig, env, userProfile = null) {
  const envProfile = parseJsonObject(env.COMMAND_CENTER_DISCOVERY_PROFILE_JSON);
  if (Object.keys(envProfile).length) return envProfile;
  const storedProfile =
    workerConfig.discoveryProfile &&
    typeof workerConfig.discoveryProfile === "object"
      ? workerConfig.discoveryProfile
      : {};
  const fromProfile = profileToDiscoveryIntent(userProfile);
  let targetRoles =
    fromProfile.targetRoles.join(", ") || joinStoredList(workerConfig.targetRoles);
  let keywordsInclude = joinStoredList(workerConfig.includeKeywords);
  // Intent fallback: when neither targetRoles nor includeKeywords are set,
  // borrow role hints from atsCompanies so the preflight's blank-intent guard
  // does not trip. Without this, an unconfigured worker config trips a 400.
  if (!targetRoles && !keywordsInclude) {
    const derived = deriveIntentFromAtsCompanies(workerConfig);
    if (derived.length) {
      targetRoles = derived.join(", ");
    }
  }
  return {
    targetRoles,
    locations: joinStoredList(workerConfig.locations),
    remotePolicy:
      fromProfile.remotePolicy ?? String(workerConfig.remotePolicy || "").trim(),
    seniority:
      fromProfile.seniority ?? String(workerConfig.seniority || "").trim(),
    keywordsInclude,
    keywordsExclude: joinStoredList(workerConfig.excludeKeywords),
    maxLeadsPerRun:
      workerConfig.maxLeadsPerRun != null
        ? String(workerConfig.maxLeadsPerRun)
        : "",
    sourcePreset:
      typeof storedProfile.sourcePreset === "string"
        ? storedProfile.sourcePreset
        : "",
    // The profile spoke, so remotePolicy and seniority above are final: an
    // empty value means "no restriction" and the worker must not refill it
    // from its stored config (AGENT_CONTRACT.md, discoveryProfile).
    ...(fromProfile.remotePolicy !== null || fromProfile.seniority !== null
      ? {
          intentFromProfile: true,
          // Stage 2b (daily runs only): scan the boards of companies the user
          // named or that produced a lead lately, not old run guesses.
          companyScope: "named_or_proven",
        }
      : {}),
  };
}

function buildResumeContext(workerConfig, env) {
  const envResumeText = String(env.COMMAND_CENTER_DISCOVERY_RESUME_TEXT || "");
  if (envResumeText.trim()) {
    return {
      text: envResumeText,
      updatedAt: String(env.COMMAND_CENTER_DISCOVERY_RESUME_UPDATED_AT || ""),
    };
  }
  const candidate =
    workerConfig.candidateProfile &&
    typeof workerConfig.candidateProfile === "object"
      ? workerConfig.candidateProfile
      : {};
  return {
    text: String(candidate.resumeText || ""),
    updatedAt: String(candidate.updatedAt || ""),
  };
}

function buildScheduleContext(workerConfig) {
  const schedule =
    workerConfig.schedule && typeof workerConfig.schedule === "object"
      ? workerConfig.schedule
      : {};
  const breadcrumb = readScheduleBreadcrumb();
  return {
    local: {
      enabled: schedule.enabled === true,
      hour:
        typeof schedule.hour === "number"
          ? schedule.hour
          : typeof breadcrumb?.hour === "number"
            ? breadcrumb.hour
            : undefined,
      minute:
        typeof schedule.minute === "number"
          ? schedule.minute
          : typeof breadcrumb?.minute === "number"
            ? breadcrumb.minute
            : undefined,
    },
    github: schedule.mode === "github" ? schedule : {},
  };
}

function buildPreferencesContext(env) {
  return parseJsonObject(env.COMMAND_CENTER_DISCOVERY_PREFERENCES_JSON);
}

/**
 * One sheet for this Mac: on a local scheduled run, the sheet the dashboard
 * saved into worker-config.json wins over a --sheet-id baked into an old
 * scheduler job, and a disagreement is logged. Other triggers (GitHub
 * Actions, Apps Script, cli) keep the original order unchanged: --sheet-id,
 * then the sheet env vars, then the config.
 * @param {Record<string, any>} rawWorkerConfig the file as read (any wrapper)
 */
export function resolveSheetId(args, env, rawWorkerConfig, warn = () => {}) {
  const passed = normalizeSheetIdCandidate(args.sheetId);
  const fromEnv =
    normalizeSheetIdCandidate(env.BROWSER_USE_DISCOVERY_SHEET_ID) ||
    normalizeSheetIdCandidate(env.JOBBORED_SHEET_ID) ||
    normalizeSheetIdCandidate(env.SHEET_ID);
  const localSchedule = (args.trigger || "scheduled-local") === "scheduled-local";
  if (!localSchedule) {
    return (
      passed ||
      fromEnv ||
      normalizeSheetIdCandidate(rawWorkerConfig && rawWorkerConfig.sheetId) ||
      readWorkerConfigSheetId()
    );
  }
  const configured = normalizeSheetIdCandidate(
    configuredSheetIdCandidate(rawWorkerConfig),
  );
  if (configured) {
    if (passed && passed !== configured) {
      warn(
        `--sheet-id ${passed} differs from the dashboard's sheet ${configured} in ${workerConfigPath}; using the dashboard's sheet.`,
      );
    }
    return configured;
  }
  return passed || fromEnv || readWorkerConfigSheetId();
}

function resolvePort(args, env) {
  const port = Number(args.port || env.BROWSER_USE_DISCOVERY_PORT || 8644);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    fail(`resolved port is invalid: ${port}`);
  }
  return port;
}

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const WORKER_BOOT_LOG = resolve(
  REPO_ROOT,
  "integrations/browser-use-discovery/state/local-worker.log",
);

/**
 * Probe `/health` on the local worker. Resolves true on HTTP 200, false on
 * any error or non-2xx. Uses a 1s timeout so a hung worker does not stall
 * the cron probe.
 */
async function isWorkerHealthy(port) {
  const url = `http://127.0.0.1:${port}/health`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 1000);
  try {
    const res = await fetch(url, { signal: controller.signal });
    return res.ok;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Spawn the local discovery worker in a detached child process so launchd
 * can complete and the worker keeps serving across cron invocations.
 * Returns once the worker's /health endpoint reports OK or the deadline
 * expires (fails the cron with a clear message in the latter case).
 */
async function ensureWorkerRunning(port) {
  if (await isWorkerHealthy(port)) return;
  console.log(
    `${FAIL_PREFIX}: worker not reachable on 127.0.0.1:${port}; starting it…`,
  );
  // Append-mode log file so we never clobber the worker's existing log.
  const logFd = openSync(WORKER_BOOT_LOG, "a");
  const child = spawnNpm(
    "npm",
    ["run", "discovery:worker:start-local", "--silent"],
    {
      cwd: REPO_ROOT,
      detached: true,
      stdio: ["ignore", logFd, logFd],
      env: {
        ...process.env,
        BROWSER_USE_DISCOVERY_PORT: String(port),
      },
    },
  );
  // Without this listener a missing npm (PATH-stripped cron/Task Scheduler
  // environments) raises an uncaught 'error' event and crashes the whole
  // scheduled run instead of reporting what went wrong.
  child.on("error", (error) => {
    fail(
      `could not launch npm to start the worker (${
        error && error.message ? error.message : String(error)
      }). Ensure npm is on PATH for the scheduler environment.`,
    );
  });
  child.unref();
  const deadline = Date.now() + 25_000;
  // Poll /health every 500ms until ready or deadline.
  // eslint-disable-next-line no-await-in-loop
  while (Date.now() < deadline) {
    await new Promise((resolveSleep) => setTimeout(resolveSleep, 500));
    // eslint-disable-next-line no-await-in-loop
    if (await isWorkerHealthy(port)) {
      console.log(`${FAIL_PREFIX}: worker is healthy on 127.0.0.1:${port}.`);
      return;
    }
  }
  fail(
    `worker did not become healthy on 127.0.0.1:${port} within 25s. Check ${WORKER_BOOT_LOG} for boot errors.`,
  );
}

function hasPayloadIntent(payload) {
  const profile =
    payload.discoveryProfile &&
    typeof payload.discoveryProfile === "object" &&
    !Array.isArray(payload.discoveryProfile)
      ? payload.discoveryProfile
      : {};
  const snapshot =
    profile.profileSnapshot &&
    typeof profile.profileSnapshot === "object" &&
    !Array.isArray(profile.profileSnapshot)
      ? profile.profileSnapshot
      : {};
  const facets =
    profile.searchPlan &&
    typeof profile.searchPlan === "object" &&
    profile.searchPlan.facets &&
    typeof profile.searchPlan.facets === "object"
      ? profile.searchPlan.facets
      : {};
  const query =
    profile.searchPlan &&
    typeof profile.searchPlan === "object" &&
    profile.searchPlan.query &&
    typeof profile.searchPlan.query === "object"
      ? profile.searchPlan.query
      : {};
  const hasSnapshotIntent = ["targetRoles", "keywordsInclude"].some((key) => {
    const value = snapshot[key];
    return Array.isArray(value) && value.some((item) => String(item || "").trim());
  });
  const hasDerivedIntent = ["roles", "skills", "industries"].some((key) => {
    const value = facets[key];
    return Array.isArray(value) && value.some((item) => String(item || "").trim());
  });
  return Boolean(
    String(profile.targetRoles || "").trim() ||
      String(profile.keywordsInclude || "").trim() ||
      hasSnapshotIntent ||
      (hasDerivedIntent &&
        (String(query.targetRoles || "").trim() ||
          String(query.keywordsInclude || "").trim())),
  );
}

/**
 * On macOS the desktop app's timer is the only local scheduler: a
 * scheduled-local run started any other way (an old launchd job left on
 * disk, a manual command) is refused, so it can neither double a day nor
 * ignore the dashboard's off switch.
 * @param {{ trigger: string, desktopTimer: boolean }} args
 * @param {string} osPlatform
 */
export function refusesLocalSchedule(args, osPlatform) {
  return (
    args.trigger === "scheduled-local" &&
    osPlatform === "darwin" &&
    !args.desktopTimer
  );
}

/**
 * True when the worker answered "a run is already active" (409 run_active):
 * it accepted nothing, so the day is still open.
 * @param {number} status
 * @param {string} text
 */
export function isRunActiveRefusal(status, text) {
  if (status !== 409) return false;
  try {
    const body = JSON.parse(String(text || ""));
    return body && (body.reason === "run_active" || body.code === "run_active");
  } catch {
    return false;
  }
}

/** @param {unknown} error */
function isConnectionRefused(error) {
  const err = /** @type {any} */ (error);
  return Boolean(
    err &&
      (err.code === "ECONNREFUSED" ||
        (err.cause && err.cause.code === "ECONNREFUSED")),
  );
}

/**
 * Hosted workers answer with a run status bearer token (statusToken, or a
 * token query parameter on statusPath). AGENT_CONTRACT.md forbids logging it
 * raw, and scheduler output lands in log files, so mask it before printing.
 * @param {string} text
 */
export function redactRunTokens(text) {
  return String(text || "")
    .replace(/("(?:statusToken|token|accessToken)"\s*:\s*")[^"]*(")/gi, "$1[redacted]$2")
    .replace(/([?&](?:statusToken|token|access_token)=)[^&"\s]*/gi, "$1[redacted]");
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const env = { ...parseDotEnv(envPath), ...process.env };
  const rawWorkerConfig = readJson(workerConfigPath);
  const sheetId = resolveSheetId(args, env, rawWorkerConfig, (message) =>
    console.warn(`${FAIL_PREFIX}: ${message}`),
  );
  const workerConfig = pickWorkerConfigPayload(rawWorkerConfig, sheetId);
  let profilePath;
  try {
    profilePath = resolveProfilePath(env);
  } catch (error) {
    fail(error instanceof Error ? error.message : String(error));
  }
  const userProfile = readUserProfile(profilePath);
  if (!sheetId) {
    fail(`sheetId is required. Pass --sheet-id or set it in ${envPath} or ${workerConfigPath}.`);
  }
  const requestedAt = new Date().toISOString();
  const payload = payloadBuilder.buildDiscoveryWebhookPayload({
    sheetId,
    discoveryProfile: buildDiscoveryProfile(workerConfig, env, userProfile),
    // Stage 2a (owner decision 2026-12-10): carry the profile so daily runs
    // use the profile-aware AI scorer, as manual dashboard runs do. The
    // worker validates it, strips resume/secret keys, and never persists it.
    ...(userProfile ? { mergedUserProfile: userProfile } : {}),
    resume: buildResumeContext(workerConfig, env),
    preferences: buildPreferencesContext(env),
    schedule: buildScheduleContext(workerConfig),
    requestedAt,
    trigger: args.trigger,
  });
  // A blank profile block is rejected by the worker unless it carries the
  // profile's explicit choices (intentFromProfile) for a company-only run, so
  // keep it then: dropping it would let stored config refill "Any".
  if (
    !hasPayloadIntent(payload) &&
    !(payload.discoveryProfile && payload.discoveryProfile.intentFromProfile === true)
  ) {
    delete payload.discoveryProfile;
  }

  if (args.dryRun) {
    console.log(JSON.stringify(payload, null, 2));
    return;
  }

  if (refusesLocalSchedule(args, platform())) {
    console.error(
      `${FAIL_PREFIX}: on macOS the JobBored desktop app runs the daily schedule; nothing sent. Remove an old launchd job with: npm run schedule:uninstall-local`,
    );
    return;
  }

  const secret = String(env.BROWSER_USE_DISCOVERY_WEBHOOK_SECRET || "").trim();
  if (!secret) {
    fail(`BROWSER_USE_DISCOVERY_WEBHOOK_SECRET is not set in ${envPath}.`);
  }
  const port = resolvePort(args, env);
  // Today's scheduled run is recorded in scripts/lib/scheduled-claim.mjs:
  // claimed before anything is sent, marked "sent" before the request
  // leaves, and released on every path that provably sent nothing.
  let claim = null;
  let sent = false;
  if (args.trigger === "scheduled-local") {
    const result = claimScheduledDay(
      scheduledDispatchDir({ env }),
      new Date(),
      // The desktop timer passes the day it decided on, so a run it starts
      // just before midnight never claims tomorrow's slot.
      { day: args.day },
    );
    if (result.status === "sent") {
      console.log(
        `${FAIL_PREFIX}: today's scheduled run was already sent; nothing to do.`,
      );
      return;
    }
    if (result.status === "busy") {
      console.error(
        `${FAIL_PREFIX}: another scheduled run is starting right now; nothing sent.`,
      );
      process.exit(EXIT_WORKER_UNAVAILABLE);
    }
    claim = result.handle;
    process.on("exit", () => {
      if (claim && !sent) claim.release();
    });
    // The desktop app stops a runner with SIGTERM on quit; exit normally so
    // the hook above gives back a day that was claimed but never sent.
    for (const signal of ["SIGTERM", "SIGINT"]) {
      process.on(signal, () => process.exit(sent ? 143 : EXIT_WORKER_UNAVAILABLE));
    }
  }
  if (!args.startWorker) {
    if (!(await isWorkerHealthy(port))) {
      console.error(
        `${FAIL_PREFIX}: worker not reachable on 127.0.0.1:${port}; nothing sent (--no-start-worker).`,
      );
      process.exit(EXIT_WORKER_UNAVAILABLE);
    }
  } else {
    // launchd does not keep the worker alive between cron fires; auto-start
    // it when missing so the cron does not race the user's terminal session.
    await ensureWorkerRunning(port);
  }
  const url = `http://127.0.0.1:${port}/webhook`;
  let response;
  let text;
  if (claim) {
    try {
      claim.markSent();
    } catch (error) {
      console.error(
        `${FAIL_PREFIX}: could not record today's run (${
          error instanceof Error ? error.message : String(error)
        }); nothing sent.`,
      );
      process.exit(EXIT_WORKER_UNAVAILABLE);
    }
    sent = true;
  }
  try {
    response = await fetch(url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-discovery-secret": secret,
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(args.dispatchTimeoutMs),
    });
    text = await response.text();
  } catch (error) {
    // A refused connection means the request never left: the worker went
    // away between the health probe and the POST. Nothing was sent.
    if (isConnectionRefused(error)) {
      if (claim) {
        sent = false;
        claim.release();
      }
      console.error(
        `${FAIL_PREFIX}: worker on 127.0.0.1:${port} refused the connection; nothing sent.`,
      );
      process.exit(EXIT_WORKER_UNAVAILABLE);
    }
    // The worker may have taken the run before going quiet, so a blind
    // retry could start it twice.
    if (error && error.name === "TimeoutError") {
      fail(
        `POST ${url} got no answer within ${args.dispatchTimeoutMs} ms; the run may have started — check Runs before running it again.`,
      );
    }
    throw error;
  }
  if (isRunActiveRefusal(response.status, text)) {
    // The worker is busy with another run and accepted nothing; the day
    // stays open so the scheduler retries once the worker is idle.
    if (claim) {
      sent = false;
      claim.release();
    }
    console.error(
      `${FAIL_PREFIX}: the worker is busy with another run; nothing sent.`,
    );
    process.exit(EXIT_WORKER_UNAVAILABLE);
  }
  if (!response.ok) {
    // A 4xx is a refusal before any work (a bad request, a missing Sheets
    // credential): give the day back so a fix later today still gets its run.
    // A 5xx may come after the run started (a synchronous worker records the
    // run, then fails), so the day stays spent to avoid a second run.
    const refusedBeforeWork = response.status >= 400 && response.status < 500;
    if (claim && refusedBeforeWork) {
      sent = false;
      claim.release();
    }
    fail(
      refusedBeforeWork
        ? `POST ${url} was refused with HTTP ${response.status}; nothing was accepted: ${redactRunTokens(text)}`
        : `POST ${url} failed with HTTP ${response.status}; the run may have started — check Runs before running it again: ${redactRunTokens(text)}`,
    );
  }
  console.log(`${FAIL_PREFIX}: accepted HTTP ${response.status}`);
  if (text) console.log(redactRunTokens(text));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    fail(error instanceof Error ? error.message : String(error));
  });
}
