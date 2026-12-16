import { mkdir, readFile, realpath, stat } from "node:fs/promises";
import { isAbsolute, join, relative } from "node:path";
import { createWorkflowStore, workflowError } from "./workflow-store.mjs";
import {
  applyWorkflowAction, autoDraftDue, autoDraftId, automatic, documentsOnTheWay, draftFailed, finalizeRole, fingerprintAction, formAfterResearch, formWaits,
  hashValue, JOB_KINDS, normalizeWorkflowAction, normalizeWorkflowScope, printedTemplate, queueAudit, settleRequest,
} from "./workflow-state.mjs";

/** @typedef {import("./workflow-types.d.mts").RoleScope} RoleScope */
/** @typedef {import("./workflow-types.d.mts").StoredRole} StoredRole */
/** @typedef {import("./workflow-types.d.mts").WorkflowJob} WorkflowJob */
/** @typedef {import("./workflow-types.d.mts").WorkflowPacket} WorkflowPacket */
/** @typedef {import("./workflow-types.d.mts").WorkflowArtifact} WorkflowArtifact */
/** @typedef {import("./workflow-types.d.mts").WorkflowOperations} WorkflowOperations */
/** @typedef {import("./workflow-types.d.mts").WorkResult} WorkResult */
/** @typedef {{role:StoredRole,job:WorkflowJob}} Work */

const ACTIVE = new Set(["queued", "running"]);
const OUTPUT_FORMATS = new Set(["html", "pdf", "docx"]);
const SAFE_FILE_TOKEN = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,179}$/;
const SHA256 = /^[0-9a-f]{64}$/;
const MAX_FILE_BYTES = 15 * 1024 * 1024;
const HISTORY_LIMIT = 20;
/* Work the app was killed during is started again, but only so often: a
   posting read or a render that keeps taking the process down must not
   repeat on every launch. */
const MAX_INTERRUPTED_RUNS = 2;

/** @param {RoleScope} role */
const roleKey = (role) => hashValue(`${role.sheetId}\0${role.roleId}`);

/** @param {RoleScope} role @param {WorkflowJob} job */
function draftVersion(role, job) {
  return `packet-${hashValue(`${roleKey(role)}\0${job.actionId}`).slice(0, 24)}`;
}

/** @param {string} directory @param {RoleScope} role @param {string} version */
function packetDirectory(directory, role, version) {
  return join(directory, "packets", roleKey(role), version);
}

/** @param {RoleScope} role @param {WorkflowPacket} packet @param {WorkflowArtifact} file @param {string} [apiBase] */
export function workflowFileUrl(role, packet, file, apiBase = "") {
  return `${apiBase}/api/workflow/roles/${encodeURIComponent(role.roleId)}/files/${encodeURIComponent(packet.version)}/${encodeURIComponent(file.id)}?sheetId=${encodeURIComponent(role.sheetId)}`;
}

/** @param {StoredRole} role @param {WorkflowPacket|null} packet @param {string} apiBase */
function projectPacket(role, packet, apiBase) {
  if (!packet) return null;
  const { _sources, ...published } = packet;
  return {
    ...published,
    files: packet.files.map((file) => ({ ...file, url: workflowFileUrl(role, packet, file, apiBase) })),
  };
}

/** @param {StoredRole|null} role @param {string} apiBase */
function projectRole(role, apiBase) {
  if (!role) return null;
  const jobs = /** @type {Record<import("./workflow-types.d.mts").JobKind, Omit<WorkflowJob,"context">|null>} */ (Object.fromEntries(Object.entries(role.jobs).map(([kind, job]) => {
    if (!job) return [kind, null];
    const { context: _context, ...state } = job;
    return [kind, state];
  })));
  const packet = projectPacket(role, role.packet, apiBase);
  const packetHistory = role.packetHistory.map((past) => projectPacket(role, past, apiBase));
  /* An audit saved before owner wording was tracked can't say which lines
     were checked, so it is shown as needing a recheck, never as verified. */
  const audit = role.applying?.audit;
  /* Its saved handoff is shown as stale too, so nothing offers approval. */
  const stale = "The audit ran before JobBored tracked your own wording separately. Recheck the current packet.";
  const applying = audit && Array.isArray(audit.files) && audit.files.length && !Number.isInteger(audit.ownerWording) && role.applying
    ? {
      ...role.applying,
      ...(role.applying.status === "ready-for-review" ? { status: "stale-audit", approval: null } : {}),
      /* The stale handoff keeps no prompt or files to copy or attach. */
      ...(role.applying.handoff?.status === "ready-for-review" ? { handoff: { roleId: role.applying.handoff.roleId, status: "stale-audit", detail: stale, approvalRequired: true, allowedGrants: [], requiredGrants: [], files: [], ownerDecisions: role.applying.handoff.ownerDecisions || [] } } : {}),
      audit: { ...audit, status: "needs-evidence", issues: [...(Array.isArray(audit.issues) ? audit.issues : []), { status: "needs-evidence", code: "audit_predates_owner_check", message: "Recheck the factual audit. It ran before JobBored tracked your own wording separately." }] },
    }
    : role.applying;
  return { ...role, jobs, packet, packetHistory, applying };
}

/** @param {StoredRole|null} role @param {WorkflowJob} job */
function currentAttempt(role, job) {
  const current = role?.jobs[job.kind];
  return current?.status === "running" && current.actionId === job.actionId && current.runs === job.runs &&
    (!job.attemptId || job.attemptId === role?.applying?.attemptId);
}

/** @param {StoredRole} role @param {WorkflowOperations["composeHandoff"]} composeHandoff @param {string} apiBase */
function applyCurrentHandoff(role, composeHandoff, apiBase) {
  settleRequest(role);
  const applying = role.applying;
  if (!applying || applying.status === "superseded") return;
  if ([role.jobs.form, role.jobs.audit].some((job) => job && ACTIVE.has(job.status)) || documentsOnTheWay(role) ||
    (formWaits(role) && role.jobs.research && ACTIVE.has(role.jobs.research.status))) {
    applying.status = "preparing";
    return;
  }
  const next = composeHandoff?.({
    role: { ...role.snapshot, id: role.roleId, sheetId: role.sheetId },
    dossier: role.dossier, packet: projectPacket(role, role.packet, apiBase),
    form: applying.form, audit: applying.audit, answers: applying.answers,
  }) ?? {
    status: "blocked", detail: "Finish both Applying checks before review.", approvalRequired: true,
    allowedGrants: [], requiredGrants: [], files: [], ownerDecisions: [],
  };
  if (applying.approval?.version !== next.version) applying.approval = null;
  applying.handoff = next;
  applying.status = next.status;
}

/** @param {WorkflowArtifact[]} files */
function hasAllFormats(files) {
  return files.length === 6 && new Set(files.map((file) => file.id)).size === 6 &&
    new Set(files.map((file) => `${file.kind}:${file.format}`)).size === 6 &&
    files.every((file) => ["resume", "coverLetter", "cover_letter", "letter"].includes(file.kind)) &&
    files.filter((file) => file.kind === "resume").length === 3;
}

/** @param {string} directory @param {StoredRole|null} role @param {WorkflowPacket|null|undefined} packet */
async function verifiedPacket(directory, role, packet) {
  if (!role || !packet || !SAFE_FILE_TOKEN.test(packet.version) || !Array.isArray(packet.files) || !hasAllFormats(packet.files)) return false;
  return (await Promise.all(packet.files.map(async (file) => {
    try {
      if (!SHA256.test(file.sha256)) return false;
      const local = await verifiedFilePath(packetDirectory(directory, role, packet.version), file);
      const bytes = await readFile(local);
      if (hashValue(bytes) !== file.sha256) return false;
      file.bytes = bytes.length;
      return true;
    } catch {
      return false;
    }
  }))).every(Boolean);
}

/** @param {string} workDir @param {WorkflowArtifact} file */
async function verifiedFilePath(workDir, file) {
  if (!SAFE_FILE_TOKEN.test(file?.name) || !SAFE_FILE_TOKEN.test(file?.id) || !OUTPUT_FORMATS.has(file?.format) || !file.name.endsWith(`.${file.format}`)) {
    throw workflowError("workflow_file_missing", "That export is unavailable.", 404);
  }
  const parent = await realpath(workDir);
  const absolute = await realpath(join(parent, file.name));
  const rel = relative(parent, absolute);
  if (!rel || rel.startsWith("..") || isAbsolute(rel)) throw workflowError("workflow_file_missing", "That export is unavailable.", 404);
  const info = await stat(absolute);
  if (!info.isFile() || info.size > MAX_FILE_BYTES) throw workflowError("workflow_file_missing", "That export is unavailable.", 404);
  return absolute;
}

/**
 * Jobs are reserved synchronously. A stale result must still own the exact reservation and Applying attempt before it changes the card.
 * @param {{directory:string,operations:WorkflowOperations,apiBase?:string,clock?:()=>string,concurrency?:number}} options
 */
export function createWorkflowService({ directory, operations, apiBase = "", clock = () => new Date().toISOString(), concurrency = 4 }) {
  const store = createWorkflowStore(directory);
  /** @type {Map<string, Work & {controller:AbortController}>} */
  const running = new Map();
  let closed = false;
  let scheduled = false;
  /** Roles whose asked-for documents are being started. @type {Set<string>} */
  const starting = new Set();

  function wake() {
    if (scheduled || closed) return;
    scheduled = true;
    setImmediate(() => {
      scheduled = false;
      if (closed) return;
      while (running.size < concurrency) {
        const task = reserveNext();
        if (!task) break;
        run(task);
      }
      startWantedDrafts();
    });
  }

  /* A move to Researching or Applying asks for documents (role.autoDraft). They start here once the posting is
     read, through the same draft action a click sends, so they get the same pinned sources and checks. */
  function startWantedDrafts() {
    for (const role of store.list()) {
      const key = roleKey(role);
      if (starting.has(key) || !autoDraftDue(role)) continue;
      starting.add(key);
      void startWantedDraft(role).then(() => {
        starting.delete(key);
        wake();
      }, (error) => {
        starting.delete(key);
        console.error("[workflow] unable to start the documents a move asked for", error?.code || error?.name);
      });
    }
  }

  /* The template a draft that names none prints in: the owner's saved one. Without one, drafts the app starts
     itself print in Folio. An undated Editorial is the old default saved along with other preferences, not a choice. */
  /** @param {string} actionId */
  function draftTemplate(actionId) {
    const { family, at } = store.template();
    return automatic(actionId) && (!family || (family === "editorial" && !at)) ? "folio" : family;
  }

  /** @param {StoredRole} role */
  async function startWantedDraft(role) {
    const actionId = autoDraftId(role);
    const input = { audience: "job", style: "office-v3", dossierVersion: String(role.dossier?.version ?? "") };
    /** @type {(Error & {workflowError?: boolean, code?: string})|null} */
    let failure = null;
    try {
      await act({ sheetId: role.sheetId, roleId: role.roleId, actionId, type: "draft", input });
    } catch (error) {
      failure = /** @type {Error & {workflowError?: boolean, code?: string}} */ (error);
    }
    if (closed) return;
    store.transaction(() => {
      const current = store.get(role.sheetId, role.roleId);
      /* Started, moved on, or asking against newer research: nothing to record here. */
      if (!current || !autoDraftDue(current) || autoDraftId(current) !== actionId) return;
      const now = clock();
      if (failure) {
        if (!failure.workflowError) console.warn("[workflow] draft could not start", failure.code || failure.name);
        current.jobs.draft = {
          kind: "draft", actionId, status: "failed", queuedAt: now, finishedAt: now, runs: 0,
          error: failure.workflowError ? failure.message : "Local work could not finish. Retry from the role when ready.",
          /* A retry starts from the same request; its sources are pinned then. */
          context: {
            snapshot: current.snapshot, dossier: current.dossier, packet: current.packet, answers: [], pinned: null,
            input: { ...input, template: draftTemplate(actionId) },
          },
        };
      }
      current.autoDraft = null;
      applyCurrentHandoff(current, operations.composeHandoff, apiBase);
      store.save(finalizeRole(current, now));
    });
  }

  function reserveNext() {
    return store.transaction(() => {
      const candidates = store.list().flatMap((role) => JOB_KINDS.flatMap((kind) => {
        const job = role.jobs[kind];
        return job?.status === "queued" ? [{ role, job }] : [];
      }));
      candidates.sort((a, b) => (a.job.queuedAt ?? "").localeCompare(b.job.queuedAt ?? ""));
      const next = candidates[0];
      if (!next) return null;
      const now = clock();
      next.job.status = "running";
      next.job.startedAt = now;
      next.job.runs += 1;
      store.save(finalizeRole(next.role, now));
      return next;
    });
  }

  function abortSuperseded() {
    for (const { role, job, controller } of running.values()) {
      if (!currentAttempt(store.get(role.sheetId, role.roleId), job)) controller.abort();
    }
  }

  /** @param {Work} work */
  function run({ role, job }) {
    const controller = new AbortController();
    const key = `${roleKey(role)}:${job.kind}:${job.actionId}:${job.runs}`;
    running.set(key, { role, job, controller });
    void execute(role, job, controller.signal).then(
      (result) => settle(role, job, result, null),
      (error) => settle(role, job, null, error),
    ).catch((error) => console.error("[workflow] unable to settle local work", error?.code || error?.name)).finally(() => {
      running.delete(key);
      wake();
    });
  }

  /** @param {StoredRole} role @param {WorkflowJob} job @param {AbortSignal} signal @returns {Promise<WorkResult>} */
  async function execute(role, job, signal) {
    const context = job.context;
    if (!context) throw workflowError("workflow_missing_input", "This queued action has no saved inputs.");
    const args = {
      role: { ...context.snapshot, id: role.roleId, sheetId: role.sheetId },
      previous: context.dossier, dossier: context.dossier, packet: context.packet,
      input: context.input, pinned: context.pinned, answers: context.answers, signal,
      /* Operations treat the unattended run's work differently (no third-party logo lookups, S-6). */
      actionId: job.actionId,
    };
    if (job.kind === "draft") {
      const version = draftVersion(role, job);
      const workDir = packetDirectory(directory, role, version);
      const packet = await operations.draft({ ...args, workDir, version, packetId: `role-${roleKey(role).slice(0, 24)}` });
      if (!(await verifiedPacket(directory, role, packet))) {
        throw workflowError("workflow_incomplete_exports", "The export could not publish all six checked files.");
      }
      return { kind: job.kind, value: packet };
    }
    if (job.kind === "audit") {
      const workDir = context.packet ? packetDirectory(directory, role, context.packet.version) : null;
      return { kind: job.kind, value: await operations.audit({ ...args, workDir }) };
    }
    if (job.kind === "research") return { kind: job.kind, value: await operations.research(args) };
    return { kind: job.kind, value: await operations.form(args) };
  }

  /** @param {StoredRole} startedRole @param {WorkflowJob} job @param {WorkResult|null} result @param {(Error & {workflowError?: boolean, code?: string})|null} error */
  function settle(startedRole, job, result, error) {
    if (closed) return;
    store.transaction(() => {
      const role = store.get(startedRole.sheetId, startedRole.roleId);
      if (!role || !currentAttempt(role, job)) return;
      const now = clock();
      /** @type {import("./workflow-types.d.mts").JobStatus} */
      let status = error ? "failed" : "complete";
      let reason = error?.workflowError ? error.message : error ? "Local work could not finish. Retry from the role when ready." : "";
      if (result) {
        if (result.kind === "research") {
          role.dossier = result.value;
          if (result.value.status !== "ready") {
            status = "blocked";
            reason = result.value.reason || "The dossier needs a posting detail.";
          }
          if (role.applying && role.applying.status !== "superseded" && role.packet?.dossierVersion !== result.value.version) {
            queueAudit(role, job, now);
          }
        } else if (result.kind === "draft") {
          if (role.dossier?.version !== job.context?.dossier?.version) {
            status = "superseded";
            reason = "The dossier changed while this draft was running.";
          } else {
            if (role.packet && role.packet.version !== result.value.version) {
              role.packetHistory = [role.packet, ...role.packetHistory].slice(0, HISTORY_LIMIT);
            }
            role.packet = result.value;
            queueAudit(role, job, now);
          }
        } else if (result.kind === "form" && role.applying) {
          role.applying.form = result.value;
          if (result.value.status !== "verified") {
            status = "blocked";
            reason = result.value.detail || "The form needs a review step.";
          }
        } else if (result.kind === "audit" && role.applying) {
          role.applying.audit = result.value;
          if (result.value.status !== "verified") {
            status = "blocked";
            reason = result.value.reason || "The audit needs a review step.";
          }
        }
      } else if (role.applying && job.kind === "form") {
        role.applying.form = { status: "blocked", detail: reason, checkedAt: now, fields: [], files: [], decisions: [reason] };
      } else if (role.applying && job.kind === "audit") {
        role.applying.audit = { status: "blocked", reason };
      }
      if (error && !error.workflowError) console.warn(`[workflow] ${job.kind} failed`, error.code || error.name);
      role.jobs[job.kind] = { ...job, status, finishedAt: now, ...(reason ? { error: reason } : {}) };
      if (error && job.kind === "draft") draftFailed(role, job);
      if (job.kind === "research") formAfterResearch(role, job, now);
      applyCurrentHandoff(role, operations.composeHandoff, apiBase);
      store.save(finalizeRole(role, now));
    });
    abortSuperseded();
  }

  // A dead API can only leave already-persisted workflow jobs running. Recover them without scanning any Sheet or legacy queue.
  store.transaction(() => {
    for (const role of store.list()) {
      const interrupted = JOB_KINDS.filter((kind) => role.jobs[kind]?.status === "running");
      if (!interrupted.length) continue;
      const now = clock();
      let gaveUp = false;
      for (const kind of interrupted) {
        const job = role.jobs[kind];
        if (!job) continue;
        if (job.runs < MAX_INTERRUPTED_RUNS) {
          job.status = "queued";
        } else {
          gaveUp = true;
          role.jobs[kind] = { ...job, status: "failed", finishedAt: now, error: "JobBored closed twice while this was running. Try again when ready." };
          if (kind === "draft") draftFailed(role, job);
          if (kind === "form" && role.applying) {
            const detail = "JobBored closed twice while checking the form. Check it again when ready.";
            role.applying.form = { status: "blocked", detail, checkedAt: now, fields: [], files: [], decisions: [detail] };
          }
        }
      }
      if (gaveUp) applyCurrentHandoff(role, operations.composeHandoff, apiBase);
      store.save(role);
    }
  });
  wake();

  /** @param {unknown} body */
  async function act(body) {
    const action = normalizeWorkflowAction(body);
    const fingerprint = fingerprintAction(action);
    const getDuplicate = () => {
      const previous = store.action(action.actionId);
      if (!previous) return false;
      if (previous.fingerprint !== fingerprint) throw workflowError("workflow_action_conflict", "This action ID is already in use.");
      return true;
    };
    const initial = store.get(action.sheetId, action.roleId);
    if (getDuplicate()) return { duplicate: true, role: projectRole(initial, apiBase) };
    /* A retry of a draft that never started has no pinned sources yet. */
    const unpinned = action.type === "retry" && action.input.job === "draft" && !initial?.jobs.draft?.context?.pinned
      ? { ...action, input: initial?.jobs.draft?.context?.input ?? {} } : null;
    const toPin = action.type === "draft" ? action : unpinned;
    const pinned = toPin && initial?.dossier?.status === "ready" && !(initial.jobs.draft && ACTIVE.has(initial.jobs.draft.status))
      ? await operations.pinDraft?.({ action: toPin, role: initial, directory }) : null;
    if (["approval", "receipt"].includes(action.type) && !initial?.receipt && !(await verifiedPacket(directory, initial, initial?.packet))) {
      throw workflowError("workflow_file_changed", "Recheck the exact export files before continuing.");
    }
    if (action.type === "approval" && operations.activeEvidenceVersion &&
        await operations.activeEvidenceVersion(action) !== initial?.packet?.evidenceVersion) {
      throw workflowError("workflow_evidence_changed", "The active résumé or claim ledger changed. Refresh the dossier and draft a current packet.");
    }
    const result = store.transaction(() => {
      const current = store.get(action.sheetId, action.roleId);
      if (getDuplicate()) return { duplicate: true, role: current };
      if (pinned && current?.dossier?.version !== initial?.dossier?.version) {
        throw workflowError("workflow_dossier_changed", "Reload the current dossier before drafting.");
      }
      if (["approval", "receipt"].includes(action.type) && current?.revision !== initial?.revision) {
        throw workflowError("workflow_review_changed", "The review changed. Reload the current packet before continuing.");
      }
      const now = clock();
      /* A draft that names no template (the board card, a move, the overnight run) prints in the saved one.
         Filled in after the fingerprint, so a replay after the owner changes it is still the same action. */
      const template = action.type === "draft" && !action.input.template ? draftTemplate(action.actionId) : "";
      const updated = applyWorkflowAction(current, template ? { ...action, input: { ...action.input, template } } : action, now, operations, pinned ?? null);
      applyCurrentHandoff(updated, operations.composeHandoff, apiBase);
      store.save(finalizeRole(updated, now));
      store.addAction(action, fingerprint, now);
      return { duplicate: false, role: updated };
    });
    abortSuperseded();
    wake();
    return { duplicate: result.duplicate, role: projectRole(result.role, apiBase) };
  }

  return {
    /** @param {unknown} sheetId @param {unknown} roleId */
    get(sheetId, roleId) {
      const scope = normalizeWorkflowScope(sheetId, roleId ?? null);
      return projectRole(store.get(scope.sheetId, String(scope.roleId)), apiBase);
    },
    /** @param {unknown} sheetId */
    list(sheetId) {
      const scope = normalizeWorkflowScope(sheetId);
      return store.list(scope.sheetId).map((role) => projectRole(role, apiBase));
    },
    act,
    /** Remember the template drafts print in when their request names none. The newest choice wins, so a browser
     *  opened later with an older one changes nothing. Answers with the family that prints.
     *  @param {unknown} template @param {unknown} [chosenAt] */
    setTemplate(template, chosenAt = "") {
      const asked = typeof template === "string" ? template.trim().toLowerCase() : "";
      if (!/^[a-z0-9-]{1,60}$/.test(asked)) throw workflowError("workflow_bad_template", "Choose a document template.", 400);
      const family = printedTemplate(asked);
      const time = typeof chosenAt === "string" ? Date.parse(chosenAt) : NaN;
      const at = Number.isNaN(time) ? "" : new Date(Math.min(time, Date.parse(clock()))).toISOString();
      const saved = store.template();
      if (saved.family && at <= saved.at) return { template: saved.family };
      store.saveTemplate({ family, at });
      return { template: family };
    },
    /** True only when all six files of the role's current packet still match their recorded hashes. @param {unknown} sheetId @param {unknown} roleId */
    async verifyPacket(sheetId, roleId) {
      const scope = normalizeWorkflowScope(sheetId, roleId ?? null);
      const role = store.get(scope.sheetId, String(scope.roleId));
      return verifiedPacket(directory, role, role?.packet);
    },
    /** The approved evidence version drafting would use for this role now, or null when it is missing. @param {unknown} sheetId @param {unknown} roleId */
    async evidenceVersion(sheetId, roleId) {
      const scope = normalizeWorkflowScope(sheetId, roleId ?? null);
      if (!operations.activeEvidenceVersion) return null;
      return operations.activeEvidenceVersion({ sheetId: scope.sheetId, roleId: String(scope.roleId) });
    },
    /** @param {unknown} sheetId @param {unknown} roleId @param {string} version @param {string} fileId */
    async file(sheetId, roleId, version, fileId) {
      const scope = normalizeWorkflowScope(sheetId, roleId ?? null);
      const role = store.get(scope.sheetId, String(scope.roleId));
      const packet = [role?.packet, ...(role?.packetHistory ?? [])].find((entry) => entry?.version === version);
      const file = packet?.files.find((entry) => entry.id === fileId);
      if (!file || !packet || !role) throw workflowError("workflow_file_missing", "That export is unavailable.", 404);
      try {
        const path = await verifiedFilePath(packetDirectory(directory, role, packet.version), file);
        const bytes = await readFile(path);
        if (hashValue(bytes) === file.sha256) return { ...file, bytes };
      } catch {
        throw workflowError("workflow_file_missing", "That export is unavailable.", 404);
      }
      throw workflowError("workflow_file_changed", "The exported file changed. Request a new draft before using it.");
    },
    close() {
      if (closed) return;
      closed = true;
      for (const { controller } of running.values()) controller.abort();
      store.close();
    },
  };
}

/** @param {string} directory */
export async function ensureWorkflowDirectory(directory) {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  return realpath(directory);
}
