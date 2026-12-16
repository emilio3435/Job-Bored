import { createHash } from "node:crypto";
import { AGGREGATOR } from "./role-dossier.mjs";
import { auditFailureMessage } from "./inbox-model.mjs";
import { documentsOnTheWay, ownerEdited } from "./workflow-state.mjs";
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
/** @typedef {"ready"|"documents_ready"|"researched"|"needs_you"|"left_alone"|"not_reached"|"failed"} Outcome */
/** @typedef {"prepare"|"draft"|"draft2"|"check"} StepName */
/**
 * @typedef {{ act: { type: "prepare"|"draft"|"applying", actionId: string, step: StepName, input: Record<string, unknown> } } |
 *   { wait: true } |
 *   { outcome: Outcome, detail: string, retryable?: boolean }} Step
 */
/**
 * Whether this run may write documents now, and why not when it may not.
 * @typedef {{ allowed: boolean, left: number, reason: string }} Drafting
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
/**
 * The run's one exit to the workflow passes here: anything but prepare, draft or applying (an approval, a
 * receipt, a stage move, answers, a decision) is refused before it reaches the service.
 * @param {unknown} type
 */
export function assertRunAction(type) {
  if (typeof type !== "string" || !RUN_ACTION_TYPES.includes(type)) {
    throw workflowError("autopilot_action_refused", `The unattended run may not send ${typeof type === "string" ? type : "that"}.`, 500);
  }
}
/** What an unattended draft asks for: a job application in the approved Office style. */
export const RUN_DRAFT_INPUT = Object.freeze({ audience: "job", style: "office-v3" });
/** Safe default S-6 and 3.9: the sentences the log and the inbox show when drafting cannot start. */
export const NO_EVIDENCE = "JobBored has no approved résumé facts to write from, so it wrote nothing.";
export const NO_PDF = "JobBored could not create the PDF files. Details are in the log.";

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

/** The most rows one nightly search may hand the API (NIGHTLY-SEARCH-CONTRACT r4). */
export const MAX_APPENDED_ROWS = 200;
/* Tracking parameters the page drops from a Link (sheets-writeback.js normalizeLeadUrlClient). */
const STRIP_PARAMS = /^(utm_.+|ref|source|src|gh_src|lever-source|fbclid|gclid|trk)$/i;

/**
 * The page's role id for a posting link: "posting:" + the link as the page normalizes it
 * (role-workflow.js roleIdFor), or "" when the link is not a plain http(s) address. Kept in step with
 * normalizeLeadUrlClient, so a row the search wrote and the same row the page later sends are one role.
 * @param {unknown} link
 */
export function postingRoleId(link) {
  const trimmed = typeof link === "string" ? link.trim() : "";
  if (!trimmed) return "";
  let url;
  try {
    url = new URL(trimmed);
  } catch {
    return "";
  }
  if ((url.protocol !== "http:" && url.protocol !== "https:") || url.username || url.password) return "";
  url.hash = "";
  if ((url.protocol === "http:" && url.port === "80") || (url.protocol === "https:" && url.port === "443")) url.port = "";
  const params = new URLSearchParams();
  for (const [key, value] of url.searchParams) if (!STRIP_PARAMS.test(key)) params.append(key, value);
  url.search = params.toString() ? `?${params.toString()}` : "";
  if (url.pathname && url.pathname !== "/") url.pathname = url.pathname.replace(/\/+$/, "") || "/";
  const roleId = `posting:${url.toString()}`;
  return validRoleId(roleId) ? roleId : "";
}

/**
 * Rows the nightly search wrote to the Sheet, as candidates. A row without a usable link is dropped: the
 * page could not name it either, and the run prepares only roles with a posting to read.
 * @param {unknown} rows @returns {Candidate[]}
 */
export function normalizeWrittenRows(rows) {
  if (!Array.isArray(rows)) throw workflowError("autopilot_bad_rows", "Send the rows the search wrote as a list.", 400);
  if (rows.length > MAX_APPENDED_ROWS) throw workflowError("autopilot_too_many_rows", `Send at most ${MAX_APPENDED_ROWS} rows.`, 400);
  return normalizeCandidates(rows.flatMap((raw) => {
    if (!isRecord(raw)) return [];
    const roleId = postingRoleId(raw.link);
    if (!roleId) return [];
    return [{
      roleId, title: raw.title, company: raw.company, url: roleId.slice("posting:".length), stage: raw.status || "New",
      fitScore: raw.fitScore, favorite: false, dateFound: raw.dateFound, dismissed: false, location: raw.location, source: raw.source,
    }];
  }));
}

/** First 16 hex characters of sha256(sheetId + NUL + roleId): short, fixed per role, and safe in an action id. @param {string} sheetId @param {string} roleId */
export function roleKey(sheetId, roleId) {
  return createHash("sha256").update(`${sheetId}\0${roleId}`).digest("hex").slice(0, 16);
}

/** @param {string} runId @param {string} key @param {StepName} step */
export function runActionId(runId, key, step) {
  return `ap.${runId}.${key}.${step}`;
}

/** @param {number} value */
const two = (value) => String(value).padStart(2, "0");

/**
 * The night a moment belongs to, read from the local wall clock: before `hour` o'clock it is still the
 * previous date's night. A run is due once the hour has passed and stays due until the next night starts,
 * so a Mac that slept through it catches up once. The same calculation as the Mac app's timer
 * (desktop/autopilot-timer.mjs nightKeyFor): "now minus N hours" disagreed with it in the repeated autumn
 * hour, and a restart then closed a run that still belonged to tonight (W1 S2).
 * @param {Date} now @param {number} hour
 */
export function nightKey(now, hour) {
  let date = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 12);
  /* Noon, so a zone whose midnight is skipped by daylight saving still has the date. */
  if (now.getHours() < hour) date = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1, 12);
  return `night-${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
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
 *   drafting?: boolean,
 * }} input `drafting`: this run can write documents, so a researched role still has work left
 */
export function selectRoles({ candidates, roles, skipped, failures, settings, drafting = false }) {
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
    /* Done means checked documents for the current posting. Without drafting (no evidence, no PDF browser,
       or a documents cap of 0) a ready dossier is as far as the run can go, so it is done too; choosing it
       again would only fill the run with roles it cannot move. */
    if (role && (checked(role) || (!drafting && (role.dossier?.status === "ready" || role.packet)))) { counts.alreadyDone += 1; continue; }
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

/** The role's packet was written from its current dossier. @param {StoredRole|null|undefined} role */
export function currentPacket(role) {
  return Boolean(role?.packet && role.dossier?.status === "ready" && role.packet.dossierVersion === role.dossier.version);
}

/** An Applying attempt that is not superseded. @param {StoredRole|null|undefined} role */
const openApplying = (role) => Boolean(role?.applying && role.applying.status !== "superseded");

/** Current documents whose checks finished: nothing is left for the run to do. @param {StoredRole} role */
function checked(role) {
  return currentPacket(role) && openApplying(role) && role.applying?.status !== "preparing" &&
    ![role.jobs.form, role.jobs.audit].some((job) => job && ACTIVE.has(job.status));
}

/**
 * The reconciler: look at one chosen role's saved state and say what to do next. A fixed action id per run,
 * role and step means a repeated tick, a restart or a second request re-sends the same id and the workflow
 * answers "duplicate". Steps: prepare (research), draft (or draft2 once, when the dossier changed under the
 * first draft), check (the read-only form check and the fact check). Nothing else can leave the run.
 * @param {StoredRole|null} role
 * @param {{ runId: string, key: string, sent: boolean, drafting?: Drafting }} context
 *   `sent`: this run's prepare was already accepted; `drafting`: whether a new draft may start now
 * @returns {Step}
 */
export function nextStep(role, { runId, key, sent, drafting = { allowed: false, left: 0, reason: "" } }) {
  const prepareId = runActionId(runId, key, "prepare");
  const draftId = runActionId(runId, key, "draft");
  const draft2Id = runActionId(runId, key, "draft2");
  const checkId = runActionId(runId, key, "check");
  if (role && role.stage !== "New" && role.stage !== "Researching") {
    return { outcome: "left_alone", detail: "It left New and Researching, so it was left alone." };
  }
  if (role?.decision === "pass") return { outcome: "left_alone", detail: "You passed on it, so it was left alone." };
  if (ownerJobActive(role)) return { outcome: "left_alone", detail: "You are working on it, so it was left alone." };
  const research = role?.jobs.research ?? null;
  if (research && ACTIVE.has(research.status)) return { wait: true };
  const ours = research?.actionId === prepareId;
  const ready = role?.dossier?.status === "ready";
  /* A prepared New role is workable; a New role without the mark is not, even with a ready dossier. */
  if (!sent && (ready ? role?.stage === "New" && !role.prepare : !ours)) {
    return { act: { type: "prepare", actionId: prepareId, step: "prepare", input: { runId } } };
  }
  if (!role || !ready) {
    if (research?.status === "failed") {
      return { outcome: "needs_you", detail: research.error || "JobBored could not read the posting.", retryable: true };
    }
    if (research?.status === "superseded") return { outcome: "left_alone", detail: "Its research was replaced, so it was left alone." };
    if (role?.dossier) {
      return { outcome: "needs_you", detail: role.dossier.reason || "JobBored could not read the posting.", retryable: Boolean(role.dossier.retryable) };
    }
    return { outcome: "needs_you", detail: "JobBored could not read the posting.", retryable: true };
  }
  const dossier = /** @type {NonNullable<StoredRole["dossier"]>} */ (role.dossier);
  const draft = role.jobs.draft;
  if (draft && ACTIVE.has(draft.status)) return { wait: true };
  if (documentsOnTheWay(role)) return { outcome: "left_alone", detail: "The documents you asked for are on their way, so it was left alone." };
  if (!currentPacket(role)) {
    if (ownerEdited(role)) {
      return { outcome: "needs_you", detail: "The posting changed since you edited these documents. Open the role to write them again." };
    }
    const ourDraft = draft && (draft.actionId === draftId || draft.actionId === draft2Id) ? draft : null;
    if (ourDraft && (ourDraft.status === "failed" || ourDraft.status === "blocked")) {
      return { outcome: "needs_you", detail: ourDraft.error || "JobBored could not write the documents.", retryable: true };
    }
    if (ourDraft?.actionId === draft2Id) {
      return { outcome: "needs_you", detail: "The posting changed while the documents were being written. Open the role to write them again.", retryable: true };
    }
    if (!drafting.allowed || drafting.left <= 0) {
      return { outcome: "researched", detail: drafting.allowed ? "The documents limit for this run was reached." : drafting.reason };
    }
    /* The first draft lost to a newer dossier: one more try against the current one, under its own id. */
    const step = ourDraft ? "draft2" : "draft";
    return {
      act: {
        type: "draft", actionId: step === "draft2" ? draft2Id : draftId, step,
        input: { ...RUN_DRAFT_INPUT, dossierVersion: String(dossier.version ?? "") },
      },
    };
  }
  if (!openApplying(role)) {
    const checkedBefore = role.applying?.attemptId === checkId;
    if (checkedBefore) return { outcome: "needs_you", detail: "The application checks were stopped. Open the role to check it again." };
    return { act: { type: "applying", actionId: checkId, step: "check", input: {} } };
  }
  const applying = /** @type {NonNullable<StoredRole["applying"]>} */ (role.applying);
  if (applying.status === "preparing" || [role.jobs.form, role.jobs.audit].some((job) => job && ACTIVE.has(job.status))) return { wait: true };
  if (applying.handoff?.status === "ready-for-review") return { outcome: "ready", detail: "" };
  if (applying.audit?.status === "verified" && applying.form?.status !== "verified") {
    return { outcome: "documents_ready", detail: applying.form?.detail || "JobBored could not read the application form, so check its questions yourself." };
  }
  if (applying.audit && applying.audit.status !== "verified") {
    return { outcome: "needs_you", detail: auditFailureMessage(applying.audit) };
  }
  return { outcome: "needs_you", detail: applying.handoff?.detail || role.jobs.form?.error || "The application needs your review." };
}
