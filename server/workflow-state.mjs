import { createHash } from "node:crypto";
import { workflowError } from "./workflow-store.mjs";

/** @typedef {import("./workflow-types.d.mts").WorkflowAction} WorkflowAction */
/** @typedef {import("./workflow-types.d.mts").ActionInput} ActionInput */
/** @typedef {import("./workflow-types.d.mts").ActionType} ActionType */
/** @typedef {import("./workflow-types.d.mts").JobKind} JobKind */
/** @typedef {import("./workflow-types.d.mts").StoredRole} StoredRole */
/** A role as the unattended run reads it, without its earlier packets. @typedef {Omit<StoredRole,"packetHistory">} RoleState */
/** @typedef {import("./workflow-types.d.mts").ApprovedPaths} ApprovedPaths */
/** @typedef {import("./workflow-types.d.mts").ApprovalOps} ApprovalOps */
/** @typedef {import("./workflow-types.d.mts").WorkflowJob} WorkflowJob */

export const WORKFLOW_CONTRACT = "job-bored-workflow.v1";
/** @type {JobKind[]} */
export const JOB_KINDS = ["research", "draft", "form", "audit"];
const STAGES = new Set(["New", "Researching", "Applied", "Phone Screen", "Interviewing", "Offer", "Rejected", "Passed", "Expired", "Dismissed"]);
const AUDIENCES = new Set(["job", "consulting", "prospect"]);
const DECISIONS = new Set(["apply", "hold", "pass"]);
const ACTIVE_JOB = new Set(["queued", "running"]);
const TYPES = new Set(["transition", "prepare", "research", "draft", "applying", "cancelApplying", "retry", "dismiss", "decision", "answers", "approval", "receipt", "recorded"]);
const SNAPSHOT_FIELDS = ["title", "company", "url", "link", "stage", "audience", "requisition", "location", "employmentType", "schedule", "pay", "remote", "source", "notes"];

/** @param {string | Buffer} value */
export const hashValue = (value) => createHash("sha256").update(value).digest("hex");
/** @param {unknown} value @returns {value is Record<string, unknown>} */
const isRecord = (value) => Boolean(value && typeof value === "object" && !Array.isArray(value));
/** @param {unknown} value @param {number} [max] */
const text = (value, max = 300) => typeof value === "string" ? value.trim().slice(0, max) : "";
/** @param {string} value */
const stage = (value) => value === "Discovered" || value === "Discovery" ? "New" : value;
/** @param {unknown} value @returns {value is string} */
const validRoleId = (value) => typeof value === "string" && value.length > 0 && value.length <= 1500 && !/[\u0000-\u0020]/u.test(value);
/** @param {unknown} value @returns {value is string} */
const validSheetId = (value) => typeof value === "string" && /^[a-zA-Z0-9_-]{1,160}$/.test(value);

/** @param {unknown} sheetId @param {unknown} [roleId] */
export function normalizeWorkflowScope(sheetId, roleId = undefined) {
  if (!validSheetId(sheetId) || (roleId !== undefined && !validRoleId(roleId))) {
    throw workflowError("workflow_bad_identity", "Choose a valid Sheet and stable role before starting work.", 400);
  }
  return { sheetId, roleId };
}

/** @param {unknown} value @returns {unknown} */
function sortedValue(value) {
  if (Array.isArray(value)) return value.map(sortedValue);
  if (!isRecord(value)) return value;
  return Object.fromEntries(Object.keys(value).sort().map((key) => [key, sortedValue(value[key])]));
}

/** @param {WorkflowAction} action */
export function fingerprintAction(action) {
  return hashValue(JSON.stringify(sortedValue(action)));
}

/** @param {unknown} body @returns {WorkflowAction} */
export function normalizeWorkflowAction(body) {
  if (!isRecord(body)) throw workflowError("workflow_bad_action", "Provide a workflow action.", 400);
  const { sheetId, roleId } = normalizeWorkflowScope(body.sheetId, body.roleId ?? null);
  if (typeof roleId !== "string") throw workflowError("workflow_bad_identity", "Choose a stable role before starting work.", 400);
  const { actionId, type } = body;
  if (typeof actionId !== "string" || !/^[a-zA-Z0-9:._-]{8,180}$/.test(actionId) || typeof type !== "string" || !TYPES.has(type)) {
    throw workflowError("workflow_bad_action", "Provide a recognized action and unique action ID.", 400);
  }
  const rawRole = isRecord(body.role) ? body.role : {};
  const snapshot = Object.fromEntries(SNAPSHOT_FIELDS.flatMap((key) => {
    const value = text(rawRole[key], ["url", "link", "notes"].includes(key) ? 2000 : 300);
    return value ? [[key, value]] : [];
  }));
  if (!snapshot.url && snapshot.link) snapshot.url = snapshot.link;
  snapshot.stage = stage(snapshot.stage);
  const from = stage(text(body.from));
  const to = stage(text(body.to));
  const input = normalizeInput(type, body.input);
  if (type === "transition" && (!STAGES.has(from) || !STAGES.has(to))) {
    throw workflowError("workflow_bad_transition", "Provide the committed previous and next stages.", 400);
  }
  return { sheetId, roleId, actionId, type: /** @type {ActionType} */ (type), snapshot, from, to, input };
}

/** @param {string} type @param {unknown} raw @returns {ActionInput} */
function normalizeInput(type, raw) {
  const input = isRecord(raw) ? raw : {};
  switch (type) {
    case "transition":
      return {
        undo: input.undo === true, sourceSnapshotRef: text(input.sourceSnapshotRef, 300), receiptId: text(input.receiptId, 180),
        /* Only present when asked for, so a move saved before this existed keeps its fingerprint. */
        ...(input.applying === true ? { applying: true } : {}),
      };
    case "research": {
      const description = typeof input.description === "string" ? input.description : "";
      if (description.length > 60_000) throw workflowError("workflow_description_too_long", "Use a posting description of 60,000 characters or fewer.", 400);
      return { description, sourceUrl: text(input.sourceUrl, 2000) };
    }
    case "draft": {
      const audience = text(input.audience, 40);
      if (audience && !AUDIENCES.has(audience)) {
        throw workflowError("workflow_bad_audience", "Choose a job application, consulting client, or prospect introduction.", 400);
      }
      const revision = isRecord(input.revision) ? input.revision : null;
      if (revision && JSON.stringify(revision).length > 30_000) throw workflowError("workflow_revision_too_long", "Keep the requested changes under 30,000 characters.", 400);
      const claimIds = revision && isRecord(revision.resume) && Array.isArray(revision.resume.claimIds)
        ? revision.resume.claimIds.slice(0, 80).map((id) => text(id, 160)).filter(Boolean) : null;
      /* The owner's letter is kept exactly as written: an over-long or
         over-full letter is refused, never trimmed. */
      const paragraphs = revision && isRecord(revision.letter) && Array.isArray(revision.letter.paragraphs)
        ? revision.letter.paragraphs.map((value) => typeof value === "string" ? value : "") : null;
      if (paragraphs && paragraphs.some((value) => value.length > 1500)) throw workflowError("workflow_paragraph_too_long", "Keep each letter paragraph to 1,500 characters or fewer.", 400);
      if (paragraphs) paragraphs.splice(0, paragraphs.length, ...paragraphs.map((value) => value.trim()).filter(Boolean));
      if (paragraphs && paragraphs.length > 4) throw workflowError("workflow_letter_too_long", "The letter holds at most four paragraphs.", 400);
      const changes = claimIds?.length || paragraphs?.length;
      const dossierVersion = text(input.dossierVersion, 180);
      const basePacketVersion = text(input.basePacketVersion, 180);
      /* A revision changes one exact packet: it names the dossier and the
         packet it was made from, so concurrent edits can't overwrite each other. */
      if (changes && (!dossierVersion || !basePacketVersion)) throw workflowError("workflow_revision_unbound", "Reload the dossier, then make the change again.", 400);
      return {
        audience, style: text(input.style ?? input.styleId, 80), template: text(input.template, 60), dossierVersion,
        ...(basePacketVersion ? { basePacketVersion } : {}),
        ...(changes ? { revision: { ...(claimIds?.length ? { resume: { claimIds } } : {}), ...(paragraphs?.length ? { letter: { paragraphs } } : {}) } } : {}),
      };
    }
    case "prepare": {
      const runId = text(input.runId, 120);
      if (!runId) throw workflowError("workflow_bad_action", "Name the run that is preparing this role.", 400);
      return { runId };
    }
    case "retry":
      if (!JOB_KINDS.some((kind) => kind === input.job)) throw workflowError("workflow_bad_retry", "Choose the work that should be retried.", 400);
      return { job: /** @type {JobKind} */ (input.job) };
    case "decision":
      if (typeof input.decision !== "string" || !DECISIONS.has(input.decision)) throw workflowError("workflow_bad_decision", "Choose Apply, Hold, or Pass.", 400);
      return { decision: input.decision };
    case "answers":
      if (!Array.isArray(input.answers) || input.answers.length > 80 || JSON.stringify(input.answers).length > 60_000) {
        throw workflowError("workflow_bad_answers", "Provide prepared screening answers with evidence references.", 400);
      }
      return { answers: input.answers.map((answer) => ({
        fieldId: text(answer?.fieldId, 180),
        fieldSignature: text(answer?.fieldSignature, 180),
        version: text(answer?.version, 180),
        value: text(answer?.value, 10_000),
        evidenceRefs: Array.isArray(answer?.evidenceRefs) ? answer.evidenceRefs.slice(0, 40).map((/** @type {unknown} */ ref) => text(ref, 300)).filter(Boolean) : [],
      })) };
    case "approval": {
      /* The inbox sends the role its card showed and the Applying attempt it showed (W1 B4, B8), so the
         approval can be refused when either is no longer the stored role's. */
      const identity = isRecord(input.identity) ? {
        title: text(input.identity.title, 300), company: text(input.identity.company, 300), url: text(input.identity.url, 2000),
      } : null;
      const attemptId = text(input.attemptId, 180);
      return {
        version: text(input.version, 180), grants: Array.isArray(input.grants) ? input.grants.slice(0, 10).map((grant) => text(grant, 60)) : [],
        ...(identity ? { identity } : {}), ...(attemptId ? { attemptId } : {}),
      };
    }
    case "receipt":
      return {
        version: text(input.version, 180), confirmationId: text(input.confirmationId, 200),
        confirmedAt: text(input.confirmedAt, 70), destination: text(input.destination, 2000),
        files: Array.isArray(input.files) ? input.files.slice(0, 10).map((file) => ({
          fieldId: text(file?.fieldId, 180), id: text(file?.id, 100),
          sha256: text(file?.sha256, 64), filename: text(file?.filename, 200),
        })) : [],
        ownerConfirmed: input.ownerConfirmed === true,
      };
    case "recorded":
      return { receiptId: text(input.receiptId, 180) };
    default:
      return {};
  }
}

/** @param {WorkflowAction} action @param {string} now @returns {StoredRole} */
function newRole(action, now) {
  return {
    sheetId: action.sheetId, roleId: action.roleId, snapshot: {},
    stage: action.from || (STAGES.has(action.snapshot.stage) ? action.snapshot.stage : "New"),
    dossier: null, packet: null, packetHistory: [], applying: null, decision: null, receipt: null, prepare: null, autoDraft: null,
    jobs: { research: null, draft: null, form: null, audit: null },
    revision: 0, createdAt: now, updatedAt: now,
  };
}

/* A role prepared ahead by the unattended run stays New in the Sheet, so its
   research, drafting and checks run at New. Approval and receipts still need
   Researching, which only the owner's tap sets. */
/** @param {RoleState} role */
export function workable(role) {
  return role.stage === "Researching" || (role.stage === "New" && Boolean(role.prepare));
}

/** @param {RoleState} role */
function canDraft(role) {
  return workable(role) && role.dossier?.status === "ready";
}

/** @param {WorkflowJob|null|undefined} job */
const active = (job) => Boolean(job && ACTIVE_JOB.has(job.status));

/** Draft action ids the service builds when a move asked for documents. */
export const AUTO_DRAFT_PREFIX = "auto.";
/** Action ids the unattended run builds (server/autopilot-plan.mjs). */
const UNATTENDED_PREFIX = "ap.";

/* Documents a move may write: none exist yet, or the saved ones came from an
   earlier dossier and hold no edits of the owner's. Edited documents are only
   updated when the owner asks. */
/** @param {RoleState} role */
function needsDocuments(role) {
  return !role.packet || (role.packet.dossierVersion !== role.dossier?.version && !ownerEdited(role));
}

/** The current documents hold the owner's own changes. @param {RoleState|null|undefined} role */
export const ownerEdited = (role) => Boolean(role?.packet?.revision?.resume || role?.packet?.revision?.letter);

/** An action the app sends on its own: a draft a move asked for, or the unattended run's. @param {string} actionId */
export const automatic = (actionId) => actionId.startsWith(AUTO_DRAFT_PREFIX) || actionId.startsWith(UNATTENDED_PREFIX);

/** A move asked for documents and nothing they depend on is running or failed: a posting whose last read
 *  failed is read again first, even when an older dossier is still saved. @param {RoleState} role */
export function autoDraftDue(role) {
  return Boolean(role.autoDraft) && role.decision !== "pass" && canDraft(role) && role.jobs.research?.status !== "failed" &&
    !active(role.jobs.research) && !active(role.jobs.draft) && needsDocuments(role);
}

/** The one draft that answers the role's current request: it changes with the request and with each new reading
 *  of the posting. @param {StoredRole} role */
export function autoDraftId(role) {
  const parts = [role.sheetId, role.roleId, role.autoDraft?.actionId ?? "", role.dossier?.version ?? "", role.jobs.research?.actionId ?? ""];
  return AUTO_DRAFT_PREFIX + hashValue(parts.join("\0")).slice(0, 32);
}

/** Documents a move asked for are still on their way. @param {RoleState} role */
export function documentsOnTheWay(role) {
  return Boolean(role.autoDraft) && (active(role.jobs.research) || active(role.jobs.draft) || autoDraftDue(role));
}

/* A passed role asks for nothing, however late a move made before the Pass arrives. Choosing Apply again asks. */
/** @param {StoredRole} role @param {{actionId:string}} action @param {string} now */
function wantDocuments(role, action, now) {
  if (!role.autoDraft && role.decision !== "pass") role.autoDraft = { actionId: action.actionId, at: now };
}

/** @param {StoredRole} role @param {JobKind} kind @param {{actionId:string,input?:ActionInput}} action @param {string} now @param {{replace?:boolean,input?:ActionInput,pinned?:ApprovedPaths|null}} [options] */
function beginJob(role, kind, action, now, options = {}) {
  const current = role.jobs[kind];
  if (current && ACTIVE_JOB.has(current.status) && !options.replace) return false;
  /* A draft answering a move is written from the posting as last read, so reading it again stops that draft. The
     request stays, and the documents start over once the reading works. */
  const draftId = role.jobs.draft?.actionId ?? "";
  if (kind === "research" && role.autoDraft && automatic(draftId)) supersedeJobs(role, ["draft"], now);
  role.jobs[kind] = {
    kind, actionId: action.actionId, status: "queued", queuedAt: now, runs: 0,
    attemptId: ["form", "audit"].includes(kind) ? role.applying?.attemptId : null,
    context: {
      snapshot: role.snapshot, dossier: role.dossier, packet: role.packet,
      answers: role.applying?.answers ?? [], input: options.input ?? action.input ?? {},
      pinned: options.pinned ?? null,
    },
  };
  return true;
}

/** @param {StoredRole} role @param {JobKind[]} kinds @param {string} now */
export function supersedeJobs(role, kinds, now) {
  for (const kind of kinds) {
    const job = role.jobs[kind];
    if (job && ACTIVE_JOB.has(job.status)) {
      role.jobs[kind] = { ...job, status: "superseded", finishedAt: now };
    }
  }
}

/** @param {StoredRole} role @param {string} now */
function leaveApplying(role, now) {
  if (role.applying) {
    role.applying.status = "superseded";
    role.applying.approval = null;
    role.applying.finishedAt = now;
  }
  supersedeJobs(role, ["form", "audit"], now);
}

/** @param {StoredRole} role @param {{actionId:string}} action @param {string} now */
export function queueAudit(role, action, now) {
  if (!role.applying || role.applying.status === "superseded") return;
  if (role.packet) {
    beginJob(role, "audit", action, now, { replace: true, input: {} });
  } else {
    role.jobs.audit = { kind: "audit", status: "blocked", error: "Waiting for draft", actionId: action.actionId, runs: 0, finishedAt: now };
    role.applying.audit = { status: "waiting-for-draft" };
  }
}

/* Families whose every printed word the packet audit can map. A role's documents asked for in any other family
   print in Editorial; user-content-store.js says so beside the template picker. */
export const PACKET_FAMILIES = new Set(["editorial", "folio"]);

/** The family a role's documents print in when this one is asked for. @param {unknown} template */
export function printedTemplate(template) {
  const id = String(template || "").trim().toLowerCase();
  return PACKET_FAMILIES.has(id) ? id : "editorial";
}

const FORM_WAITS = "Waiting for the posting";

/** The form is found through the finished dossier, so its check waits for a posting being read. @param {StoredRole} role @param {{actionId:string}} action @param {string} now */
function queueForm(role, action, now) {
  // The form checked before is never reviewed once another check is due, even if that one is cut short.
  if (role.applying) role.applying.form = null;
  if (!active(role.jobs.research)) {
    beginJob(role, "form", action, now, { replace: true, input: {} });
    return;
  }
  role.jobs.form = { kind: "form", status: "blocked", error: FORM_WAITS, actionId: action.actionId, runs: 0, finishedAt: now };
}

/** The form check is waiting for the posting. @param {StoredRole} role */
export const formWaits = (role) => role.jobs.form?.status === "blocked" && role.jobs.form.error === FORM_WAITS;

/** A finished reading starts the form check that waited for it, or repeats one made from an earlier dossier.
 *  @param {StoredRole} role @param {{actionId:string}} action @param {string} now */
export function formAfterResearch(role, action, now) {
  if (!role.applying || role.applying.status === "superseded") return;
  const outdated = role.dossier?.status === "ready" && role.jobs.form?.context?.dossier?.version !== role.dossier.version;
  if (formWaits(role) || outdated) queueForm(role, action, now);
}

/** @param {StoredRole} role */
function requireResearching(role) {
  if (!workable(role)) {
    throw workflowError("workflow_stage_changed", "Move the role to Researching before starting this work.");
  }
}

/* A row added to the Sheet at Applied or later never passed through
   Researching, so nothing read its posting. It may be read there once: a
   finished dossier, or one that documents were drafted from, is that
   application's record and is only rebuilt in Researching. */
const AFTER_APPLYING = new Set(["Applied", "Phone Screen", "Interviewing", "Offer"]);

/** @param {StoredRole} role */
function requireReadablePosting(role) {
  if (AFTER_APPLYING.has(role.stage) && role.dossier?.status !== "ready" && !role.packet) return;
  requireResearching(role);
}

/** Title and Company as the Sheet shows them, ignoring case and edge spaces. @param {unknown} value */
const identityText = (value) => String(value ?? "").trim().toLowerCase();

/**
 * Why an approval names another role than the stored one, or "" when it does not (W1 B4). Role ids come
 * from the posting link, so two roles that shared a link share one stored role: the stored snapshot is the
 * role the handoff was prepared for, and an approval posted from a row with another Title or Company is
 * that other role's tap. Checked before the posted snapshot is merged.
 * @param {StoredRole|null} existing @param {WorkflowAction} action
 */
export function approvalRoleMismatch(existing, action) {
  const posted = action.snapshot ?? {};
  const captured = /** @type {{ identity?: { title: string, company: string, url: string } }} */ (action.input).identity;
  const fields = /** @type {const} */ (["title", "company"]);
  if (captured) {
    if (fields.some((field) => identityText(captured[field]) !== identityText(posted[field]))) return "the row changed since the card was drawn";
    if (captured.url && posted.url && captured.url !== posted.url) return "the row changed since the card was drawn";
  }
  const stored = existing?.snapshot ?? {};
  /* An approval that names no role (no row posted, or a row whose Title and Company are blank) merges
     nothing, but it cannot show which role it was tapped for either. When the stored role has a Title or
     Company it is refused: only the handoff version would bind it (WAVE7 item 4). */
  if (!identityText(posted.title) && !identityText(posted.company)) {
    return fields.some((field) => identityText(stored[field])) ? "the approval names no role" : "";
  }
  if (fields.some((field) => stored[field] && identityText(stored[field]) !== identityText(posted[field]))) return "another role was prepared";
  return "";
}

/** @param {StoredRole|null} role */
function holdsPreparedWork(role) {
  if (!role) return false;
  return Boolean(role.dossier || role.packet || (role.applying && role.applying.status !== "superseded") ||
    JOB_KINDS.some((kind) => role.jobs[kind] && ACTIVE_JOB.has(/** @type {WorkflowJob} */ (role.jobs[kind]).status)));
}

/**
 * True when an action posts a row whose Title or Company is not the stored role's, and the stored role holds
 * work prepared for it (W1 B4). Every action merges its row into the stored role, so without this one Apply,
 * Hold or Pass tap from another row on the same link renamed the role while its dossier, packet and handoff
 * stayed, and that row's approval then matched. A role with no prepared work still follows a renamed row.
 * @param {StoredRole|null} existing @param {WorkflowAction} action
 */
function rowIsAnotherRole(existing, action) {
  if (!existing || !holdsPreparedWork(existing)) return false;
  const posted = action.snapshot ?? {};
  const stored = existing.snapshot ?? {};
  return /** @type {const} */ (["title", "company"]).some((field) =>
    stored[field] && posted[field] && identityText(stored[field]) !== identityText(posted[field]));
}

/** @param {StoredRole} role @param {WorkflowAction} action @param {string} now */
function startApplying(role, action, now) {
  if (role.applying && role.applying.status !== "superseded") return;
  role.applying = { attemptId: action.actionId, status: "preparing", form: null, audit: null, handoff: null, approval: null, answers: [], startedAt: now };
  /* A role can reach Applying before anything read its posting, or after a reading that failed or may work on
     another try. */
  const unread = !role.dossier || role.jobs.research?.status === "failed" || (role.dossier.status !== "ready" && role.dossier.retryable);
  if (unread && !active(role.jobs.research)) beginJob(role, "research", action, now, { input: {} });
  queueForm(role, action, now);
  queueAudit(role, action, now);
  wantDocuments(role, action, now);
}

/** @param {StoredRole|null} existing @param {WorkflowAction} action @param {string} now @param {ApprovalOps} [dependencies] @param {ApprovedPaths|null} [pinned] */
export function applyWorkflowAction(existing, action, now, dependencies = {}, pinned = null) {
  if (rowIsAnotherRole(existing, action)) {
    throw workflowError("workflow_role_mismatch",
      "This row is a different role than the one JobBored prepared for this posting link. Nothing was recorded. Check its Title and Company in your Sheet, then refresh.");
  }
  if (action.type === "approval") {
    if (approvalRoleMismatch(existing, action)) {
      throw workflowError("workflow_role_mismatch",
        "This approval is for a different role than the one JobBored prepared for this posting. Nothing was recorded. Check the row in your Sheet, then refresh.");
    }
    const attemptId = /** @type {{ attemptId?: string }} */ (action.input).attemptId;
    if (attemptId && existing?.applying?.attemptId && attemptId !== existing.applying.attemptId) {
      throw workflowError("workflow_attempt_changed", "This form was checked again since you saw it. Review the current one, then approve. Nothing was recorded.");
    }
  }
  const role = existing ?? newRole(action, now);
  const input = action.input;
  role.snapshot = { ...role.snapshot, ...action.snapshot };
  switch (action.type) {
    case "transition":
      if (action.to === "Applied" && input.receiptId && role.receipt?.id === input.receiptId) {
        role.receipt = { ...role.receipt, status: "recorded", recordedAt: role.receipt.recordedAt ?? now };
      }
      if (role.stage === action.to) {
        if (input.applying && role.stage === "Researching") startApplying(role, action, now);
        break;
      }
      if (role.stage !== action.from && !(action.input.undo && role.stage === "Dismissed")) {
        throw workflowError("workflow_stage_changed", "A newer stage is already saved for this role.");
      }
      role.stage = action.to;
      if (action.to !== "Researching") {
        role.prepare = null;
        role.autoDraft = null;
        supersedeJobs(role, JOB_KINDS, now);
        leaveApplying(role, now);
      } else if (action.from === "New" && !input.undo) {
        /* Approving a prepared role keeps the dossier its documents came from. */
        if (!(role.prepare && role.dossier?.status === "ready")) beginJob(role, "research", action, now);
        wantDocuments(role, action, now);
        /* Discovered → Applying is one action, so neither half can be lost on its own. */
        if (input.applying) startApplying(role, action, now);
      }
      break;
    case "prepare":
      if (role.stage !== "New" && role.stage !== "Researching") {
        throw workflowError("workflow_stage_changed", "This role left New and Researching, so it was not prepared.");
      }
      if (!role.prepare) role.prepare = { runId: input.runId ?? "", at: now };
      /* A later run's prepare re-reads a posting whose last read failed; a
         ready dossier and work already in progress are left alone. */
      if (role.dossier?.status !== "ready") beginJob(role, "research", action, now);
      break;
    case "dismiss":
      role.prepare = null;
      role.autoDraft = null;
      role.stage = "Dismissed";
      supersedeJobs(role, JOB_KINDS, now);
      leaveApplying(role, now);
      break;
    case "research":
      requireReadablePosting(role);
      beginJob(role, "research", action, now, { replace: Boolean(input.description) });
      break;
    case "draft":
      if (input.dossierVersion && input.dossierVersion !== role.dossier?.version) {
        throw workflowError("workflow_dossier_changed", "Reload the current dossier before drafting.");
      }
      if (!canDraft(role)) throw workflowError("workflow_dossier_needed", "Finish the role dossier before drafting.");
      if ((input.revision || input.basePacketVersion) && (role.packet?.version !== input.basePacketVersion || (role.jobs.draft && ACTIVE_JOB.has(role.jobs.draft.status)))) {
        throw workflowError("workflow_packet_changed", "These documents changed since you opened them. Reload, then make the change again.");
      }
      /* Edits are made against one dossier's evidence; after new research
         they would carry wording the evidence may no longer support. */
      if (input.revision && role.packet?.dossierVersion !== role.dossier?.version) {
        throw workflowError("workflow_revision_stale", "The research changed since these documents. Create updated documents, then edit them again.");
      }
      /* Both automatic sources are checked against the role as it is now, not as it was when they were planned:
         the owner may have passed, moved it or saved an edit in between. */
      if (action.actionId.startsWith(AUTO_DRAFT_PREFIX) && !(autoDraftDue(role) && action.actionId === autoDraftId(role))) {
        throw workflowError("workflow_draft_not_wanted", "These documents are no longer needed.");
      }
      if (action.actionId.startsWith(UNATTENDED_PREFIX)) {
        if (role.decision === "pass" || ownerEdited(role)) {
          throw workflowError("workflow_draft_not_wanted", "You passed on this role or edited its documents, so they were left alone.");
        }
        if (role.autoDraft || active(role.jobs.draft) || !needsDocuments(role)) {
          throw workflowError("workflow_draft_not_wanted", "Its documents are already written or on their way, so they were left alone.");
        }
      }
      /* A move's request stays until documents land or fail (settleRequest, draftFailed), whoever started them. */
      beginJob(role, "draft", action, now, { pinned });
      break;
    case "applying":
      requireResearching(role);
      /* Preparation checks one finished packet. A first draft, or one a move
         asked for, is waited for (its audit starts when it lands); any other
         that replaces saved documents has to finish first. */
      if (role.packet && active(role.jobs.draft) && !role.autoDraft) throw workflowError("workflow_draft_running", "Wait for the new documents before preparing the application.");
      startApplying(role, action, now);
      break;
    case "cancelApplying":
      leaveApplying(role, now);
      break;
    case "retry": {
      if (!input.job) break;
      const previous = role.jobs[input.job];
      if (!previous || ACTIVE_JOB.has(previous.status) || (input.job === "draft" && previous.status === "complete")) break;
      requireResearching(role);
      if (input.job === "draft" && !canDraft(role)) throw workflowError("workflow_dossier_needed", "Finish the role dossier before drafting.");
      /* A retried revision is held to the same binding as the first try:
         the dossier and the packet it was made from must still be current. */
      const saved = input.job === "draft" ? previous.context?.input : null;
      if (saved && (saved.revision || saved.basePacketVersion)) {
        if (saved.dossierVersion !== role.dossier?.version || (saved.revision && role.packet?.dossierVersion !== role.dossier?.version)) {
          throw workflowError("workflow_revision_stale", "The research changed since these documents. Create updated documents, then edit them again.");
        }
        if (role.packet?.version !== saved.basePacketVersion) {
          throw workflowError("workflow_packet_changed", "These documents changed since you opened them. Reload, then make the change again.");
        }
      }
      if (input.job === "audit") {
        queueAudit(role, action, now);
      } else if (input.job !== "form" || (role.applying && role.applying.status !== "superseded")) {
        beginJob(role, input.job, action, now, { input: previous.context?.input ?? {}, pinned: previous.context?.pinned ?? pinned });
      }
      break;
    }
    case "decision": {
      const passed = role.decision === "pass";
      role.decision = input.decision ?? null;
      if (role.decision === "pass") {
        role.autoDraft = null;
        if (automatic(role.jobs.draft?.actionId ?? "")) supersedeJobs(role, ["draft"], now);
      } else if (passed && role.decision === "apply" && role.stage === "Researching") {
        wantDocuments(role, action, now);
      }
      break;
    }
    case "answers":
      if (!role.applying || role.applying.status === "superseded") throw workflowError("workflow_applying_needed", "Open the Applying work before preparing answers.");
      if (JSON.stringify(role.applying.answers) !== JSON.stringify(input.answers)) {
        role.applying.answers = input.answers ?? [];
        role.applying.approval = null;
        queueAudit(role, action, now);
      }
      break;
    case "approval": {
      const outcome = dependencies.validateApproval?.({ handoff: role.applying?.handoff, approval: input, now: () => new Date(now) });
      /* An audit saved before owner wording was tracked can't back an approval. */
      if (role.stage !== "Researching" || role.applying?.status !== "ready-for-review" || !Number.isInteger(role.applying?.audit?.ownerWording) || !outcome?.ok || !outcome.approval || [role.jobs.form, role.jobs.audit, role.jobs.draft].some((job) => job && ACTIVE_JOB.has(job.status))) {
        throw workflowError(outcome?.code || "workflow_approval_blocked", outcome?.detail || "Review the current form and materials before approving.");
      }
      role.applying.approval = outcome.approval;
      break;
    }
    case "receipt": {
      if (role.receipt && role.receipt.confirmationId === input.confirmationId && role.receipt.version === input.version) break;
      if (role.receipt) throw workflowError("workflow_receipt_exists", "This role already has a submission receipt.");
      const outcome = dependencies.validateReceipt?.({ handoff: role.applying?.handoff, approval: role.applying?.approval, receipt: input, now: () => new Date(now) });
      if (role.stage !== "Researching" || role.applying?.status !== "ready-for-review" || !Number.isInteger(role.applying?.audit?.ownerWording) || !outcome?.ok || !outcome.receipt || [role.jobs.form, role.jobs.audit, role.jobs.draft].some((job) => job && ACTIVE_JOB.has(job.status))) {
        throw workflowError(outcome?.code || "workflow_receipt_blocked", outcome?.detail || "Confirm the approved submission before recording it.");
      }
      role.receipt = outcome.receipt;
      break;
    }
    case "recorded":
      if (role.stage !== "Applied") throw workflowError("workflow_stage_pending", "Finish the guarded Applied stage write before recording this receipt.");
      if (!role.receipt || role.receipt.id !== input.receiptId) throw workflowError("workflow_unknown_receipt", "Confirm the matching submission receipt first.");
      role.receipt = { ...role.receipt, status: "recorded", recordedAt: role.receipt.recordedAt ?? now };
      break;
  }
  role.snapshot.stage = role.stage;
  return role;
}

/** A draft that failed ends the move's request: the owner retries it. The unattended run's failure does not, since
 *  the move asked after it. @param {StoredRole} role @param {{actionId:string}} job */
export function draftFailed(role, job) {
  if (!job.actionId.startsWith(UNATTENDED_PREFIX) && !active(role.jobs.research)) role.autoDraft = null;
}

/* A move's request ends when current or owner-edited documents answer it. */
/** @param {StoredRole} role */
export function settleRequest(role) {
  if (!role.autoDraft || active(role.jobs.research) || active(role.jobs.draft)) return;
  if (role.dossier?.status === "ready" && role.jobs.research?.status !== "failed" && !needsDocuments(role)) role.autoDraft = null;
}

/** @param {StoredRole} role @param {string} now */
export function finalizeRole(role, now) {
  settleRequest(role);
  role.updatedAt = now;
  role.revision += 1;
  return role;
}
