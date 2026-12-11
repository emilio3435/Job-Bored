import { createHash } from "node:crypto";
import { AGGREGATOR } from "./role-dossier.mjs";
import { workflowError } from "./workflow-store.mjs";

/** A role as the workflow service shows it; earlier packets are not needed here. @typedef {Omit<import("./workflow-types.d.mts").StoredRole,"packetHistory">} StoredRole */
/**
 * One Pipeline row as the page sent it. Every value is data, never an instruction.
 * @typedef {{
 *   roleId: string, title: string, company: string, url: string, stage: string,
 *   fitScore: number | null, favorite: boolean, dateFound: string, dismissed: boolean,
 *   location: string, source: string,
 * }} Candidate
 */
/**
 * @typedef {{
 *   nightly: boolean, hour: number, maxRoles: number, maxDrafts: number,
 *   fitThreshold: number, activeMinutes: number,
 * }} AutopilotSettings
 */
/** @typedef {"researched"|"needs_you"|"left_alone"|"not_reached"|"failed"} Outcome */
/**
 * @typedef {{ act: { type: "prepare", actionId: string } } |
 *   { wait: true } |
 *   { outcome: Outcome, detail: string, retryable?: boolean }} Step
 */

export const AUTOPILOT_CONTRACT = "job-bored-autopilot.v1";
export const INBOX_CONTRACT = "job-bored-inbox.v1";
export const MAX_CANDIDATES = 2000;
/** The row list goes stale after three days: the owner may have changed the Sheet elsewhere. */
export const CANDIDATE_MAX_AGE_MS = 72 * 60 * 60 * 1000;
/** Two roles in progress at once leaves half of the workflow queue's four slots to the owner. */
export const MAX_IN_PROGRESS = 2;
/** A link that failed in two earlier runs is not tried a third time. */
export const MAX_FAILED_RUNS = 2;
/** The only workflow actions the unattended run may send. Approval, receipts and stage moves stay the owner's. */
export const RUN_ACTION_TYPES = Object.freeze(["prepare", "draft", "applying"]);

/** @type {AutopilotSettings} */
export const DEFAULT_SETTINGS = Object.freeze({
  nightly: false, hour: 2, maxRoles: 8, maxDrafts: 5, fitThreshold: 7, activeMinutes: 30,
});

/** @type {Record<Exclude<keyof AutopilotSettings,"nightly">, {min:number,max:number,integer:boolean}>} */
export const SETTING_BOUNDS = Object.freeze({
  hour: { min: 0, max: 23, integer: true },
  maxRoles: { min: 1, max: 20, integer: true },
  maxDrafts: { min: 0, max: 10, integer: true },
  fitThreshold: { min: 0, max: 10, integer: false },
  activeMinutes: { min: 5, max: 60, integer: true },
});

/** @param {unknown} value @returns {value is Record<string, unknown>} */
const isRecord = (value) => Boolean(value && typeof value === "object" && !Array.isArray(value));
/** @param {unknown} value @param {number} max */
const text = (value, max) => typeof value === "string" ? value.trim().slice(0, max) : "";

/**
 * Apply a partial change to the saved settings. Out-of-range values are refused, never clamped,
 * so the page always shows what is really in force.
 * @param {unknown} patch @param {AutopilotSettings} [current]
 * @returns {AutopilotSettings}
 */
export function normalizeSettings(patch, current = DEFAULT_SETTINGS) {
  if (!isRecord(patch)) throw workflowError("autopilot_bad_settings", "Send the settings to change.", 400);
  /** @type {AutopilotSettings} */
  const next = { ...DEFAULT_SETTINGS, ...current };
  for (const [key, value] of Object.entries(patch)) {
    if (key === "nightly") {
      if (typeof value !== "boolean") throw workflowError("autopilot_bad_settings", "Turn nightly work on or off.", 400);
      next.nightly = value;
      continue;
    }
    const bound = SETTING_BOUNDS[/** @type {keyof typeof SETTING_BOUNDS} */ (key)];
    if (!bound) throw workflowError("autopilot_bad_settings", `JobBored has no setting called ${text(key, 40) || "that"}.`, 400);
    if (typeof value !== "number" || !Number.isFinite(value) || value < bound.min || value > bound.max || (bound.integer && !Number.isInteger(value))) {
      throw workflowError("autopilot_bad_settings", `Choose ${key} from ${bound.min} to ${bound.max}.`, 400);
    }
    next[/** @type {Exclude<keyof AutopilotSettings,"nightly">} */ (key)] = value;
  }
  return next;
}

/** @param {unknown} value */
function stageOf(value) {
  const stage = text(value, 40);
  return stage === "Discovered" || stage === "Discovery" ? "New" : stage;
}

/** @param {unknown} value @returns {number|null} */
function score(value) {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value !== "string" || !value.trim()) return null;
  const parsed = Number(value.trim());
  return Number.isFinite(parsed) ? parsed : null;
}

/** @param {unknown} value */
function flag(value) {
  if (typeof value === "boolean") return value;
  if (typeof value !== "string") return false;
  const lowered = value.trim().toLowerCase();
  return Boolean(lowered) && !["false", "no", "0"].includes(lowered);
}

/** @param {unknown} value @returns {value is string} */
export const validRoleId = (value) => typeof value === "string" && value.length > 0 && value.length <= 1500 && !/[\u0000- ]/u.test(value);

/**
 * Keep only the named fields of each row, with length limits. Rows without a stable role id are dropped.
 * @param {unknown} rows @returns {Candidate[]}
 */
export function normalizeCandidates(rows) {
  if (!Array.isArray(rows)) throw workflowError("autopilot_bad_rows", "Send the Sheet's rows as a list.", 400);
  if (rows.length > MAX_CANDIDATES) throw workflowError("autopilot_too_many_rows", `Send at most ${MAX_CANDIDATES} rows.`, 400);
  /** @type {Map<string, Candidate>} */
  const byId = new Map();
  for (const raw of rows) {
    if (!isRecord(raw) || !validRoleId(raw.roleId)) continue;
    byId.set(raw.roleId, {
      roleId: raw.roleId, title: text(raw.title, 300), company: text(raw.company, 300), url: text(raw.url, 2000),
      stage: stageOf(raw.stage), fitScore: score(raw.fitScore), favorite: flag(raw.favorite),
      dateFound: text(raw.dateFound, 40), dismissed: flag(raw.dismissed), location: text(raw.location, 300),
      source: text(raw.source, 120),
    });
  }
  return [...byId.values()];
}

/** First 16 hex characters of sha256(sheetId + NUL + roleId): short, fixed per role, and safe in an action id. @param {string} sheetId @param {string} roleId */
export function roleKey(sheetId, roleId) {
  return createHash("sha256").update(`${sheetId}\0${roleId}`).digest("hex").slice(0, 16);
}

/** @param {string} runId @param {string} key @param {"prepare"|"draft"|"draft2"|"check"} step */
export function runActionId(runId, key, step) {
  return `ap.${runId}.${key}.${step}`;
}

/** @param {number} value */
const two = (value) => String(value).padStart(2, "0");

/**
 * The night a moment belongs to: the local date of (now minus `hour` hours). A run is due once 02:00 has
 * passed and stays due until the next night starts, so a Mac that slept through 02:00 catches up once.
 * @param {Date} now @param {number} hour
 */
export function nightKey(now, hour) {
  const shifted = new Date(now.getTime() - hour * 60 * 60 * 1000);
  return `night-${shifted.getFullYear()}-${two(shifted.getMonth() + 1)}-${two(shifted.getDate())}`;
}

/** @param {unknown} value @returns {value is string} */
export const validNightKey = (value) => typeof value === "string" && /^night-\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(value);

/** @param {string} url */
function jobBoardOrBadLink(url) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return "link";
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return "link";
  return AGGREGATOR.test(parsed.hostname) ? "jobBoard" : "";
}

const ACTIVE = new Set(["queued", "running"]);

/** @param {StoredRole|null|undefined} role */
function ownerJobActive(role) {
  return Boolean(role && Object.values(role.jobs).some((job) => job && ACTIVE.has(job.status) && !job.actionId.startsWith("ap.")));
}

/**
 * Which rows the run works on, in order. Pure: everything it needs is passed in.
 * @param {{
 *   candidates: Candidate[],
 *   roles: Map<string, StoredRole>,
 *   skipped: Set<string>,
 *   failures: (roleId: string, url: string) => number,
 *   settings: AutopilotSettings,
 * }} input
 */
export function selectRoles({ candidates, roles, skipped, failures, settings }) {
  const counts = {
    considered: 0, jobBoard: 0, badLink: 0, noScore: 0, belowFit: 0, skippedByYou: 0, sentBack: 0,
    decided: 0, busy: 0, failedTwice: 0, needsYou: 0, alreadyDone: 0, otherStage: 0,
  };
  /** @type {Candidate[]} */
  const eligible = [];
  for (const row of candidates) {
    if ((row.stage !== "New" && row.stage !== "Researching") || row.dismissed) continue;
    counts.considered += 1;
    const role = roles.get(row.roleId) ?? null;
    const link = jobBoardOrBadLink(row.url);
    if (link === "jobBoard") { counts.jobBoard += 1; continue; }
    if (link) { counts.badLink += 1; continue; }
    if (row.fitScore === null) { counts.noScore += 1; continue; }
    if (row.fitScore < settings.fitThreshold) { counts.belowFit += 1; continue; }
    if (skipped.has(row.roleId)) { counts.skippedByYou += 1; continue; }
    if (role && role.stage !== "New" && role.stage !== "Researching") { counts.otherStage += 1; continue; }
    /* Sent back to New after work was done: the transition cleared the mark and kept the work. */
    if (role && role.stage === "New" && !role.prepare && (role.dossier || role.packet)) { counts.sentBack += 1; continue; }
    if (role && (role.decision === "hold" || role.decision === "pass")) { counts.decided += 1; continue; }
    if (ownerJobActive(role)) { counts.busy += 1; continue; }
    if (failures(row.roleId, row.url) >= MAX_FAILED_RUNS) { counts.failedTwice += 1; continue; }
    /* A posting the dossier refused for a reason only the owner can fix is not read again. */
    if (role?.dossier && role.dossier.status !== "ready" && !role.dossier.retryable && role.dossier.role?.url === row.url && !ACTIVE.has(role.jobs.research?.status ?? "")) {
      counts.needsYou += 1; continue;
    }
    /* With drafting not built yet, a ready dossier is as far as the run can take a role. */
    if (role?.dossier?.status === "ready" || role?.packet) { counts.alreadyDone += 1; continue; }
    eligible.push(row);
  }
  eligible.sort((a, b) => {
    const researching = Number(b.stage === "Researching") - Number(a.stage === "Researching");
    if (researching) return researching;
    const fit = (b.fitScore ?? 0) - (a.fitScore ?? 0);
    if (fit) return fit;
    const favorite = Number(b.favorite) - Number(a.favorite);
    if (favorite) return favorite;
    const found = b.dateFound.localeCompare(a.dateFound);
    if (found) return found;
    return a.roleId < b.roleId ? -1 : a.roleId > b.roleId ? 1 : 0;
  });
  return { chosen: eligible.slice(0, settings.maxRoles), eligible: eligible.length, counts };
}

/**
 * The reconciler: look at one chosen role's saved state and say what to do next. A fixed action id per run,
 * role and step means a repeated tick, a restart or a second request re-sends the same id and the workflow
 * answers "duplicate".
 * @param {StoredRole|null} role
 * @param {{ runId: string, key: string, sent: boolean }} context `sent`: this run's prepare was already accepted
 * @returns {Step}
 */
export function nextStep(role, { runId, key, sent }) {
  const prepareId = runActionId(runId, key, "prepare");
  if (role && role.stage !== "New" && role.stage !== "Researching") {
    return { outcome: "left_alone", detail: "It left New and Researching, so it was left alone." };
  }
  if (ownerJobActive(role)) return { outcome: "left_alone", detail: "You are working on it, so it was left alone." };
  if (role?.dossier?.status === "ready") return { outcome: "researched", detail: "" };
  const research = role?.jobs.research ?? null;
  if (research && ACTIVE.has(research.status)) return { wait: true };
  const ours = research?.actionId === prepareId;
  if (!ours && !sent) return { act: { type: "prepare", actionId: prepareId } };
  if (research?.status === "failed") {
    return { outcome: "needs_you", detail: research.error || "JobBored could not read the posting.", retryable: true };
  }
  if (research?.status === "superseded") return { outcome: "left_alone", detail: "Its research was replaced, so it was left alone." };
  if (role?.dossier) {
    return { outcome: "needs_you", detail: role.dossier.reason || "JobBored could not read the posting.", retryable: Boolean(role.dossier.retryable) };
  }
  return { outcome: "needs_you", detail: "JobBored could not read the posting.", retryable: true };
}
