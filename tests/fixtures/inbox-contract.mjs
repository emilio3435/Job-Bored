/**
 * The inbox contract (PLAN.md 4.1, autopilot-20261211): the one shape that
 * window.JobBoredInbox and every InboxItem must have. W1's real provider and
 * W2's fixture provider both run their state through this validator in their
 * own tests, so the page that draws the cards and the code that fills them
 * cannot drift apart while each side's tests stay green.
 *
 * Strict on purpose: an unknown field is an error, because a field the
 * renderer does not know about is a field nobody draws.
 *
 *   validateInboxState(state)       -> string[]  (empty when valid)
 *   validateInboxItem(item, where?) -> string[]
 *   validateInboxProvider(provider) -> string[]  (also validates getState())
 *   assertInboxState / assertInboxItem / assertInboxProvider throw with
 *   every problem listed.
 */

export const INBOX_VERSION = 1;
export const INBOX_CHANGED_EVENT = "jb:inbox:changed";

export const STATE_STATUSES = Object.freeze(["unavailable", "loading", "ready", "failed"]);
export const APPLICATIONS_STATUSES = Object.freeze(["ok", "unavailable", "failed"]);
export const RUN_STATUSES = Object.freeze(["ok", "partial", "failed", "running"]);
export const ITEM_KINDS = Object.freeze(["application", "follow-up", "let-go"]);
export const ITEM_STATES = Object.freeze(["ready", "working", "failed", "approved", "skipped"]);
export const ITEM_VERBS = Object.freeze(["approve", "edit", "skip", "retry", "restore"]);
export const APPROVE_LABELS = Object.freeze(["Approve", "Done", "Let it go", "Use these documents", "Review"]);
export const EDIT_TABS = Object.freeze(["drafts", "application"]);
/* UX Today take A: what the provider knows as data, beside its sentences. */
export const FORM_STATES = Object.freeze(["checked", "unreadable", "not-checked"]);
const FACT_KEYS = ["requirements", "form", "documents", "nextFollowUp", "daysSinceApplied"];
const REQUIREMENT_KEYS = ["backed", "gaps", "total"];

const STATE_KEYS = ["status", "reason", "updatedAt", "applications", "lastRun", "items"];
const RUN_KEYS = ["status", "startedAt", "finishedAt", "found", "researched", "drafted", "message"];
const ITEM_KEYS = [
  "id", "kind", "state", "sheetId", "roleId", "jobRef", "title", "company", "summary",
  "detail", "failure", "createdAt", "verbs", "approveLabel", "approveEffect", "editTab", "sends",
  "facts",
];

const isPlainObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const has = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key) && obj[key] !== undefined;
const isText = (v) => typeof v === "string" && v.trim() !== "";
const isIso = (v) => typeof v === "string" && /^\d{4}-\d{2}-\d{2}T/.test(v) && Number.isFinite(Date.parse(v));
const isCount = (v) => Number.isInteger(v) && v >= 0;
const show = (v) => (typeof v === "string" ? JSON.stringify(v) : String(v));

function unknownKeys(obj, allowed, where, errors) {
  for (const key of Object.keys(obj)) {
    if (!allowed.includes(key)) errors.push(`${where}.${key} is not part of the inbox contract`);
  }
}

function requireText(obj, key, where, errors) {
  if (!isText(obj[key])) errors.push(`${where}.${key} must be a non-empty string`);
}

function optionalText(obj, key, where, errors) {
  if (has(obj, key) && !isText(obj[key])) errors.push(`${where}.${key} must be a non-empty string when present`);
}

function optionalIso(obj, key, where, errors) {
  if (has(obj, key) && !isIso(obj[key])) errors.push(`${where}.${key} must be an ISO date-time string when present`);
}

function oneOf(obj, key, allowed, where, errors) {
  if (!allowed.includes(obj[key])) {
    errors.push(`${where}.${key} must be one of ${allowed.join(", ")} (got ${show(obj[key])})`);
  }
}

function validateLastRun(run, where) {
  const errors = [];
  if (!isPlainObject(run)) return [`${where} must be an object`];
  unknownKeys(run, RUN_KEYS, where, errors);
  oneOf(run, "status", RUN_STATUSES, where, errors);
  optionalIso(run, "startedAt", where, errors);
  optionalIso(run, "finishedAt", where, errors);
  for (const key of ["found", "researched", "drafted"]) {
    if (!isCount(run[key])) errors.push(`${where}.${key} must be a whole number of 0 or more`);
  }
  optionalText(run, "message", where, errors);
  return errors;
}

/** Optional structured facts (UX Today take A). The sentences stay the
 *  accessible text and the fallback; these only feed the visuals, and each
 *  is what the provider holds as data, never a value read out of a sentence. */
export function validateInboxFacts(facts, kind, where = "item.facts") {
  const errors = [];
  if (!isPlainObject(facts)) return [`${where} must be an object when present`];
  unknownKeys(facts, FACT_KEYS, where, errors);
  if (has(facts, "requirements")) {
    const r = facts.requirements;
    const at = `${where}.requirements`;
    if (!isPlainObject(r)) {
      errors.push(`${at} must be an object when present`);
    } else {
      unknownKeys(r, REQUIREMENT_KEYS, at, errors);
      for (const key of REQUIREMENT_KEYS) {
        if (!isCount(r[key])) errors.push(`${at}.${key} must be a whole number of 0 or more`);
      }
      if (REQUIREMENT_KEYS.every((key) => isCount(r[key]))) {
        if (r.total === 0) errors.push(`${at} must be left out when total is 0`);
        if (r.backed + r.gaps !== r.total) errors.push(`${at}.backed + gaps must equal total`);
      }
    }
    if (kind !== "application") errors.push(`${at} belongs to an application only`);
  }
  if (has(facts, "form")) {
    if (!FORM_STATES.includes(facts.form)) errors.push(`${where}.form must be one of ${FORM_STATES.join(", ")} (got ${show(facts.form)})`);
    if (kind !== "application") errors.push(`${where}.form belongs to an application only`);
  }
  if (has(facts, "documents")) {
    if (typeof facts.documents !== "boolean") errors.push(`${where}.documents must be true or false`);
    if (kind !== "application") errors.push(`${where}.documents belongs to an application only`);
  }
  if (has(facts, "nextFollowUp")) {
    const day = facts.nextFollowUp;
    const ok = typeof day === "string" && /^\d{4}-\d{2}-\d{2}$/.test(day) && Number.isFinite(Date.parse(day));
    if (!ok) errors.push(`${where}.nextFollowUp must be a YYYY-MM-DD day`);
    if (kind !== "follow-up") errors.push(`${where}.nextFollowUp belongs to a follow-up only`);
  }
  if (has(facts, "daysSinceApplied")) {
    if (!isCount(facts.daysSinceApplied)) errors.push(`${where}.daysSinceApplied must be a whole number of 0 or more`);
    if (kind !== "let-go") errors.push(`${where}.daysSinceApplied belongs to a let-go only`);
  }
  return errors;
}

export function validateInboxItem(item, where = "item") {
  const errors = [];
  if (!isPlainObject(item)) return [`${where} must be an object`];
  unknownKeys(item, ITEM_KEYS, where, errors);

  for (const key of ["id", "sheetId", "roleId", "title", "company", "summary", "approveEffect"]) {
    requireText(item, key, where, errors);
  }
  oneOf(item, "kind", ITEM_KINDS, where, errors);
  oneOf(item, "state", ITEM_STATES, where, errors);
  if (!isIso(item.createdAt)) errors.push(`${where}.createdAt must be an ISO date-time string`);
  if (has(item, "jobRef") && !isPlainObject(item.jobRef)) errors.push(`${where}.jobRef must be an object when present`);
  optionalText(item, "detail", where, errors);
  optionalText(item, "failure", where, errors);
  if (has(item, "facts")) errors.push(...validateInboxFacts(item.facts, item.kind, `${where}.facts`));

  if (!Array.isArray(item.verbs)) {
    errors.push(`${where}.verbs must be an array`);
  } else {
    item.verbs.forEach((verb, i) => {
      if (!ITEM_VERBS.includes(verb)) {
        errors.push(`${where}.verbs[${i}] must be one of ${ITEM_VERBS.join(", ")} (got ${show(verb)})`);
      }
    });
    if (new Set(item.verbs).size !== item.verbs.length) errors.push(`${where}.verbs must not repeat a verb`);
  }

  if (has(item, "approveLabel") && !APPROVE_LABELS.includes(item.approveLabel)) {
    errors.push(`${where}.approveLabel must be one of ${APPROVE_LABELS.join(", ")} (got ${show(item.approveLabel)})`);
  }
  if (has(item, "editTab") && !EDIT_TABS.includes(item.editTab)) {
    errors.push(`${where}.editTab must be one of ${EDIT_TABS.join(", ")} (got ${show(item.editTab)})`);
  }
  // The page refuses to draw Approve for anything that could reach an
  // employer; the literal false is the provider's promise that it cannot.
  if (item.sends !== false) errors.push(`${where}.sends must be the literal false`);
  return errors;
}

export function validateInboxState(state) {
  const errors = [];
  const where = "state";
  if (!isPlainObject(state)) return [`${where} must be an object`];
  if (typeof state.then === "function") return [`${where} must be returned synchronously, not as a promise`];
  unknownKeys(state, STATE_KEYS, where, errors);

  oneOf(state, "status", STATE_STATUSES, where, errors);
  optionalText(state, "reason", where, errors);
  optionalIso(state, "updatedAt", where, errors);
  oneOf(state, "applications", APPLICATIONS_STATUSES, where, errors);
  if (has(state, "lastRun")) errors.push(...validateLastRun(state.lastRun, `${where}.lastRun`));

  if (!Array.isArray(state.items)) {
    errors.push(`${where}.items must be an array`);
  } else {
    const seen = new Set();
    state.items.forEach((item, i) => {
      errors.push(...validateInboxItem(item, `${where}.items[${i}]`));
      if (item && isText(item.id)) {
        if (seen.has(item.id)) errors.push(`${where}.items[${i}].id ${show(item.id)} is listed twice`);
        seen.add(item.id);
      }
    });
  }
  return errors;
}

export function validateInboxProvider(provider) {
  const where = "JobBoredInbox";
  if (!isPlainObject(provider)) return [`${where} must be an object`];
  const errors = [];
  if (provider.version !== INBOX_VERSION) errors.push(`${where}.version must be ${INBOX_VERSION}`);
  for (const fn of ["getState", "refresh", "act"]) {
    if (typeof provider[fn] !== "function") errors.push(`${where}.${fn} must be a function`);
  }
  if (typeof provider.getState === "function") {
    let state;
    try {
      state = provider.getState();
    } catch (err) {
      errors.push(`${where}.getState() threw: ${err && err.message ? err.message : err}`);
      return errors;
    }
    errors.push(...validateInboxState(state));
  }
  return errors;
}

function assertNone(errors, what) {
  if (errors.length) {
    throw new Error(`${what} breaks the inbox contract:\n  - ${errors.join("\n  - ")}`);
  }
}

export function assertInboxItem(item) {
  assertNone(validateInboxItem(item), "InboxItem");
}

export function assertInboxState(state) {
  assertNone(validateInboxState(state), "JobBoredInbox.getState()");
}

export function assertInboxProvider(provider) {
  assertNone(validateInboxProvider(provider), "window.JobBoredInbox");
}
