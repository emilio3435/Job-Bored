/** A role as the workflow service shows it; earlier packets are not needed here. @typedef {Omit<import("./workflow-types.d.mts").StoredRole,"packetHistory">} StoredRole */
/** @typedef {import("./autopilot-store.mjs").InboxDecision} InboxDecision */
/**
 * @typedef {{
 *   itemId: string, roleId: string, title: string, company: string, url: string,
 *   state: "working" | "ready" | "failed" | "approved" | "skipped",
 *   phase: "working" | "researched" | "drafted" | "checked" | "blocked",
 *   readiness: "application" | "documents" | null,
 *   problem: null | { code: string, message: string, step: "research" | "draft" | "check" | "evidence" | "files" },
 *   origin: "overnight" | "you", runId: string | null, preparedAt: string | null,
 *   fit: { backed: number, gaps: number, total: number } | null,
 *   packet: null | { version: string, edited: boolean, files: { id: string, kind: string, format: string, url: string }[] },
 *   handoff: null | { status: string, version: string | null, attemptId: string | null, destination: string | null, requiredGrants: string[], ownerDecisions: unknown[] },
 *   approval: null | { version: string, approvedAt: string },
 *   decision: null | { decision: string, basis: string, decidedAt: string },
 *   intact: boolean,
 * }} ServerItem
 */

const ACTIVE = new Set(["queued", "running"]);
const WORKABLE_STAGES = new Set(["New", "Researching"]);

/** @param {string} code @param {string} message @param {NonNullable<ServerItem["problem"]>["step"]} step */
const problem = (code, message, step) => ({ code, message, step });

/**
 * What a failed fact check says. When every problem is a reader missing from this computer, nothing was read, so
 * the owner is told what to install; any other problem is wording the check could not back up.
 * @param {{ issues?: unknown[] } | null | undefined} audit
 */
export function auditFailureMessage(audit) {
  const issues = /** @type {{ code?: unknown, message?: unknown }[]} */ (Array.isArray(audit?.issues) ? audit.issues : []);
  const missing = issues.length > 0 && issues.every((issue) => issue?.code === "reader_missing") ? issues[0] : null;
  return missing && typeof missing.message === "string" && missing.message ? missing.message : "The fact check found wording it could not back up.";
}

/** @param {StoredRole} role */
function fitOf(role) {
  const dossier = role.dossier;
  if (!dossier || dossier.status !== "ready") return null;
  const total = (dossier.requirements ?? []).filter((entry) => entry.kind !== "preferred").length;
  return { backed: (dossier.matches ?? []).length, gaps: (dossier.gaps ?? []).length, total };
}

/**
 * Why a role cannot be offered as ready, first reason wins. Stale is failed: documents written from an older
 * posting or older résumé facts are never shown as ready.
 * @param {StoredRole} role @param {{ intact: boolean, evidenceVersion: string | null }} checks
 * @returns {ServerItem["problem"]}
 */
function problemOf(role, { intact, evidenceVersion }) {
  const research = role.jobs.research;
  const draft = role.jobs.draft;
  if (research?.status === "failed") return problem("research_failed", research.error || "JobBored could not read the posting.", "research");
  if (role.dossier && role.dossier.status !== "ready") {
    const closed = role.dossier.source?.status === "closed";
    return problem(closed ? "posting_closed" : "research_blocked", closed ? "The employer lists this posting as closed." : role.dossier.reason || "JobBored could not read the posting.", "research");
  }
  if (draft?.status === "failed" || draft?.status === "blocked") return problem("draft_failed", draft.error || "JobBored could not write the documents.", "draft");
  if (!role.packet) return null;
  if (!intact) return problem("files_changed", "The saved files changed. Create them again before using them.", "files");
  if (role.packet.dossierVersion !== role.dossier?.version) {
    return problem("posting_changed", "The posting or your résumé facts changed after these documents were written.", "draft");
  }
  if (!evidenceVersion) return problem("evidence_missing", "JobBored has no approved résumé facts to write from, so it wrote nothing.", "evidence");
  if (role.packet.evidenceVersion !== evidenceVersion) {
    return problem("evidence_changed", "The posting or your résumé facts changed after these documents were written.", "evidence");
  }
  const audit = role.applying && role.applying.status !== "superseded" ? role.applying.audit : null;
  if (!audit) return problem("checks_missing", "These documents have not been checked yet. Open the role to prepare the application.", "check");
  if (audit.status !== "verified" || !Number.isInteger(audit.ownerWording)) {
    return problem("audit_not_passed", auditFailureMessage(audit), "check");
  }
  return null;
}

/**
 * One entry per workflow role that has something to decide: documents exist, or the run prepared it.
 * Pure: the caller passes each role's file check and active evidence version.
 * @param {{
 *   roles: StoredRole[],
 *   decisions: InboxDecision[],
 *   checks: Map<string, { intact: boolean, evidenceVersion: string | null }>,
 * }} input
 * @returns {ServerItem[]}
 */
export function buildInboxItems({ roles, decisions, checks }) {
  const byItem = new Map(decisions.map((entry) => [entry.itemId, entry]));
  /** @type {ServerItem[]} */
  const items = [];
  for (const role of roles) {
    if (!WORKABLE_STAGES.has(role.stage) || role.receipt || role.decision === "pass") continue;
    if (!role.packet && !role.prepare) continue;
    const itemId = `application:${role.roleId}`;
    const decision = byItem.get(itemId) ?? null;
    const check = checks.get(role.roleId) ?? { intact: false, evidenceVersion: null };
    const applying = role.applying && role.applying.status !== "superseded" ? role.applying : null;
    const handoff = applying?.handoff ?? null;
    const working = Object.values(role.jobs).some((job) => job && ACTIVE.has(job.status));
    const found = working ? null : problemOf(role, check);
    const audit = applying?.audit ?? null;
    const formBlocked = Boolean(applying?.form && applying.form.status !== "verified");
    /** @type {ServerItem["readiness"]} */
    let readiness = null;
    if (!working && !found && role.packet) {
      if (handoff?.status === "ready-for-review") readiness = "application";
      else if (audit?.status === "verified" && formBlocked) readiness = "documents";
    }
    /** @type {ServerItem["state"]} */
    let state;
    if (decision?.decision === "skipped") state = "skipped";
    else if (working) state = "working";
    else if (found) state = "failed";
    else if ((applying?.approval && handoff?.version && applying.approval.version === handoff.version) ||
      (decision?.decision === "approved" && role.packet && decision.basis === role.packet.version)) state = "approved";
    else if (role.packet && !readiness) state = "failed";
    else state = "ready";
    /** @type {ServerItem["phase"]} */
    const phase = working ? "working" : found ? "blocked" : readiness ? "checked" : role.packet ? "drafted" : "researched";
    const packet = role.packet;
    items.push({
      itemId, roleId: role.roleId,
      title: role.snapshot.title ?? "", company: role.snapshot.company ?? "", url: role.snapshot.url ?? "",
      state, phase, readiness,
      /* A drafted packet whose form check is still open is not ready, and says so. */
      problem: found ?? (state === "failed" ? problem("checks_not_passed", handoff?.detail || "The application checks did not pass. Open the role to review them.", "check") : null),
      origin: role.prepare ? "overnight" : "you", runId: role.prepare?.runId ?? null, preparedAt: role.prepare?.at ?? null,
      fit: fitOf(role),
      packet: packet ? {
        version: packet.version, edited: Boolean(/** @type {{revision?:unknown}} */ (packet).revision),
        files: packet.files.map((file) => ({ id: file.id, kind: file.kind, format: file.format, url: file.url ?? "" })),
      } : null,
      handoff: handoff ? {
        /* The Applying attempt this handoff belongs to: the inbox binds its approval id to it (W1 B8). */
        status: handoff.status, version: handoff.version ?? null, attemptId: applying?.attemptId ?? null, destination: handoff.destination ?? null,
        requiredGrants: [...(handoff.requiredGrants ?? [])], ownerDecisions: [...(handoff.ownerDecisions ?? [])],
      } : null,
      approval: applying?.approval ? { version: applying.approval.version, approvedAt: applying.approval.approvedAt } : null,
      decision: decision ? { decision: decision.decision, basis: decision.basis, decidedAt: decision.decidedAt } : null,
      intact: check.intact,
    });
  }
  return items;
}
