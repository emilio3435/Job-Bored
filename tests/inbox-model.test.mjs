/* W1-SRV-A: the server's inbox projection. One case per row of the state table (W1 spec 3.6): "ready" means
   every check passed, stale is failed, and a role with a receipt is not shown. */
import assert from "node:assert/strict";
import test from "node:test";
import { buildInboxItems } from "../server/inbox-model.mjs";

const ROLE = "posting:https://jobs.example.com/1";
const files = ["html", "pdf", "docx"].flatMap((format) => ["resume", "coverLetter"].map((kind) => ({
  id: `${kind}-${format}`, name: `${kind}.${format}`, kind, format, sha256: "a".repeat(64), url: `/api/workflow/roles/x/files/p1/${kind}-${format}`,
})));
const dossier = {
  version: "dossier-1", status: "ready", reason: "", retryable: false,
  requirements: [{ id: "r1", kind: "must-have" }, { id: "r2", kind: "must-have" }, { id: "r3", kind: "preferred" }],
  matches: [{ requirementId: "r1" }], gaps: [{ requirementId: "r2", text: "gap" }], source: { status: "verified" }, role: { url: "https://jobs.example.com/1" },
};
const packet = { version: "packet-1", dossierVersion: "dossier-1", evidenceVersion: "ev-1", files };
const handoff = { status: "ready-for-review", version: "handoff-1", destination: "https://jobs.example.com/1/apply", requiredGrants: ["profile"], ownerDecisions: [] };
const verifiedAudit = { status: "verified", ownerWording: 0 };
const idle = { research: { status: "complete", actionId: "ap.x.k.prepare" }, draft: { status: "complete", actionId: "d" }, form: null, audit: null };

/** @param {Record<string, unknown>} [extra] */
const role = (extra = {}) => ({
  sheetId: "s", roleId: ROLE, snapshot: { title: "Analyst", company: "Northwind", url: "https://jobs.example.com/1" },
  stage: "New", dossier, packet, decision: null, receipt: null, prepare: { runId: "night-2026-12-11", at: "2026-12-11T02:05:00.000Z" },
  applying: { status: "ready-for-review", form: { status: "verified" }, audit: verifiedAudit, handoff, approval: null },
  jobs: idle, revision: 3, createdAt: "", updatedAt: "", ...extra,
});
const good = { intact: true, evidenceVersion: "ev-1" };
/** @param {any} input @param {{intact:boolean,evidenceVersion:string|null}} [checks] @param {any[]} [decisions] */
const one = (input, checks = good, decisions = []) => buildInboxItems({ roles: [input], decisions, checks: new Map([[ROLE, checks]]) })[0];

test("not shown: stage past Researching, a receipt, a pass decision, or nothing prepared", () => {
  assert.equal(one(role({ stage: "Applied" })), undefined);
  assert.equal(one(role({ stage: "Dismissed" })), undefined);
  assert.equal(one(role({ receipt: { id: "r" } })), undefined, "a role with a receipt is not shown");
  assert.equal(one(role({ decision: "pass" })), undefined);
  assert.equal(one(role({ packet: null, prepare: null })), undefined);
});

test("ready for one tap: current packet, intact files, verified audit and a ready-for-review handoff", () => {
  const item = one(role());
  assert.equal(item.itemId, `application:${ROLE}`);
  assert.equal(item.state, "ready");
  assert.equal(item.readiness, "application");
  assert.equal(item.phase, "checked");
  assert.equal(item.problem, null);
  assert.equal(item.origin, "overnight");
  assert.equal(item.runId, "night-2026-12-11");
  assert.deepEqual(item.fit, { backed: 1, gaps: 1, total: 2 });
  assert.equal(item.packet.files.length, 6);
  assert.equal(item.handoff.destination, "https://jobs.example.com/1/apply");
  assert.equal(item.intact, true);
  assert.equal(one(role({ prepare: null })).origin, "you", "work the owner started by hand is listed too");
});

test("ready with documents only: audit verified, form blocked", () => {
  const item = one(role({ applying: { status: "blocked", form: { status: "blocked" }, audit: verifiedAudit, handoff: { ...handoff, status: "form-blocked" }, approval: null } }));
  assert.equal(item.state, "ready");
  assert.equal(item.readiness, "documents");
});

test("researched only: prepared, dossier ready, no documents yet", () => {
  const item = one(role({ packet: null, applying: null }));
  assert.equal(item.state, "ready");
  assert.equal(item.phase, "researched");
  assert.equal(item.readiness, null, "a researched role is never counted as an application ready to approve");
});

test("working: any job queued or running", () => {
  const item = one(role({ jobs: { ...idle, audit: { status: "running", actionId: "a" } } }));
  assert.equal(item.state, "working");
  assert.equal(item.readiness, null);
});

test("skipped wins over everything else that is shown", () => {
  const item = one(role(), good, [{ sheetId: "s", itemId: `application:${ROLE}`, decision: "skipped", basis: "", decidedAt: "t" }]);
  assert.equal(item.state, "skipped");
});

test("failed: research blocked, posting closed, draft failed", () => {
  const blocked = one(role({ packet: null, applying: null, dossier: { ...dossier, status: "blocked", reason: "This lead points at a job board." } }));
  assert.equal(blocked.state, "failed");
  assert.deepEqual(blocked.problem, { code: "research_blocked", message: "This lead points at a job board.", step: "research" });
  const closed = one(role({ packet: null, applying: null, dossier: { ...dossier, status: "blocked", reason: "closed", source: { status: "closed" } } }));
  assert.equal(closed.problem.message, "The employer lists this posting as closed.");
  const draft = one(role({ packet: null, applying: null, jobs: { ...idle, draft: { status: "failed", actionId: "d", error: "The PDF engine did not start." } } }));
  assert.equal(draft.state, "failed");
  assert.equal(draft.problem.step, "draft");
});

test("failed: files changed on disk", () => {
  const item = one(role(), { intact: false, evidenceVersion: "ev-1" });
  assert.equal(item.state, "failed");
  assert.equal(item.problem.code, "files_changed");
  assert.equal(item.readiness, null);
});

test("failed, never ready: packet older than the dossier, or than the approved evidence", () => {
  const posting = one(role({ dossier: { ...dossier, version: "dossier-2" } }));
  assert.equal(posting.state, "failed");
  assert.equal(posting.problem.code, "posting_changed");
  const evidence = one(role(), { intact: true, evidenceVersion: "ev-2" });
  assert.equal(evidence.state, "failed");
  assert.equal(evidence.problem.code, "evidence_changed");
  assert.equal(evidence.readiness, null);
  const missing = one(role(), { intact: true, evidenceVersion: null });
  assert.equal(missing.problem.code, "evidence_missing");
});

test("failed: audit not verified, or no checks yet", () => {
  const audit = one(role({ applying: { status: "blocked", form: { status: "verified" }, audit: { status: "needs-evidence", ownerWording: 0 }, handoff: { ...handoff, status: "blocked" }, approval: null } }));
  assert.equal(audit.state, "failed");
  assert.equal(audit.problem.code, "audit_not_passed");
  assert.equal(audit.problem.message, "The fact check found wording it could not back up.");
  // Wave 9 C2: a computer without a reader read nothing, which is not a wording failure; still failed.
  const unread = { code: "reader_missing", message: "This computer is missing Python 3, which the fact check uses to read Word files, so the Word files were not checked. Install Python 3, then check the documents again." };
  const noReader = one(role({ applying: { status: "blocked", form: { status: "verified" }, audit: { status: "needs-evidence", ownerWording: 0, issues: [unread, { ...unread }] }, handoff: { ...handoff, status: "blocked" }, approval: null } }));
  assert.equal(noReader.state, "failed");
  assert.equal(noReader.problem.code, "audit_not_passed");
  assert.equal(noReader.problem.message, unread.message);
  const mixed = one(role({ applying: { status: "blocked", form: { status: "verified" }, audit: { status: "conflicts-with-source", ownerWording: 0, issues: [unread, { code: "unmapped_rendered_text", message: "x" }] }, handoff: { ...handoff, status: "blocked" }, approval: null } }));
  assert.equal(mixed.problem.message, "The fact check found wording it could not back up.", "any wording problem is still reported as one");
  const legacy = one(role({ applying: { status: "ready-for-review", form: { status: "verified" }, audit: { status: "verified" }, handoff, approval: null } }));
  assert.equal(legacy.state, "failed", "an audit without owner wording cannot back an approval");
  const unchecked = one(role({ applying: null }));
  assert.equal(unchecked.state, "failed");
  assert.equal(unchecked.problem.code, "checks_missing");
});

test("approved: the workflow approval matches the handoff, or the owner chose to use these documents", () => {
  const approved = one(role({ stage: "Researching", applying: { status: "ready-for-review", form: { status: "verified" }, audit: verifiedAudit, handoff, approval: { version: "handoff-1", approvedAt: "t", grants: [] } } }));
  assert.equal(approved.state, "approved");
  assert.deepEqual(approved.approval, { version: "handoff-1", approvedAt: "t" });
  const documents = one(role({ applying: { status: "blocked", form: { status: "blocked" }, audit: verifiedAudit, handoff: { ...handoff, status: "form-blocked" }, approval: null } }), good,
    [{ sheetId: "s", itemId: `application:${ROLE}`, decision: "approved", basis: "packet-1", decidedAt: "t" }]);
  assert.equal(documents.state, "approved");
  const old = one(role(), good, [{ sheetId: "s", itemId: `application:${ROLE}`, decision: "approved", basis: "packet-0", decidedAt: "t" }]);
  assert.equal(old.state, "ready", "an approval of older documents does not carry over");
});

test("edited: documents from the owner's own revision say so", () => {
  const item = one(role({ packet: { ...packet, revision: { resume: { claimIds: ["c"] } } } }));
  assert.equal(item.packet.edited, true);
  assert.equal(one(role()).packet.edited, false);
});
