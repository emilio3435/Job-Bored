/**
 * autopilot-w1-train-B4 (Sol round 2), server half: role ids come from the posting link, so two roles that
 * shared a link share one stored role. The real workflow service refuses an approval whose posted row is not
 * the stored role (409, plain words) BEFORE merging that row into the role, so Beta's prepared handoff is never
 * approved from Alpha's row. B8's server half: an approval for an Applying attempt that is no longer current
 * is refused too. Only the posting fetch is a fixture; the service, store and approval rules are real.
 */
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setTimeout } from "node:timers/promises";
import { buildRoleDossier } from "../server/role-dossier.mjs";
import { composeWorkflowHandoff, inspectWorkflowForm, validateWorkflowApproval, validateWorkflowReceipt } from "../server/workflow-applying.mjs";
import { fetchWorkflowPreview } from "../server/workflow-preview-fixture.mjs";
import { approvalRoleMismatch, hashValue } from "../server/workflow-state.mjs";
import { createWorkflowService } from "../server/workflow-service.mjs";

const sheetId = "workflow-identity-tests";
const roleId = "posting:https://example.invalid/jobs/preview-growth-analyst";
const url = roleId.slice("posting:".length);
/* "Beta": the role the handoff is prepared for (the preview posting is this role, so research passes). */
const beta = { title: "Growth Analyst", company: "Northwind Studio", url, stage: "Researching" };
/* "Alpha": the one row left on that link in the Sheet, another role. */
const alpha = { title: "Alpha Analyst", company: "Alpha Company", url, stage: "Researching" };

async function waitFor(read) {
  for (let index = 0; index < 200; index += 1) {
    const value = read();
    if (value) return value;
    await setTimeout(15);
  }
  assert.fail("The expected workflow state did not settle.");
}

function operations() {
  return {
    research: (args) => buildRoleDossier({ ...args, fetchImpl: fetchWorkflowPreview }),
    async draft({ dossier, workDir, version, packetId }) {
      const files = [];
      await mkdir(workDir, { recursive: true });
      for (const kind of ["resume", "coverLetter"]) {
        for (const format of ["html", "pdf", "docx"]) {
          const id = `${kind}-${format}`;
          const bytes = Buffer.from(`Synthetic artifact ${id}`);
          await writeFile(join(workDir, `${kind}.${format}`), bytes);
          files.push({ id, name: `${kind}.${format}`, kind, format, sha256: hashValue(bytes) });
        }
      }
      return { id: packetId, version, evidenceVersion: "test-evidence", dossierVersion: dossier.version, files };
    },
    form: (args) => inspectWorkflowForm({ ...args, fetchImpl: fetchWorkflowPreview }),
    audit: async ({ packet, dossier, answers }) => ({
      status: "verified", packetVersion: packet.version, evidenceRevision: packet.evidenceVersion, dossierVersion: dossier.version,
      files: packet.files, answers, ownerWording: 0,
    }),
    composeHandoff: composeWorkflowHandoff,
    validateApproval: validateWorkflowApproval,
    validateReceipt: validateWorkflowReceipt,
  };
}

/** A stored role prepared for `role`, with its handoff ready for review. */
async function prepared(t, role) {
  const directory = await mkdtemp(join(tmpdir(), "jobbored-approval-identity-"));
  const service = createWorkflowService({ directory, operations: operations() });
  t.after(async () => { service.close(); await rm(directory, { recursive: true, force: true }); });
  const act = (actionId, type, extra = {}) => service.act({ sheetId, roleId, actionId, type, role, ...extra });
  await act("identity-new-to-research", "transition", { from: "New", to: "Researching" });
  const dossier = await waitFor(() => {
    const current = service.get(sheetId, roleId)?.dossier;
    return current && current.status !== "running" && current.status !== "queued" ? current : null;
  });
  assert.equal(dossier.status, "ready", JSON.stringify(service.get(sheetId, roleId)?.jobs?.research));
  await act("identity-applying", "applying");
  await waitFor(() => service.get(sheetId, roleId)?.applying?.form);
  await act("identity-draft", "draft", { input: { dossierVersion: dossier.version } });
  const ready = await waitFor(() => {
    const current = service.get(sheetId, roleId);
    return current?.applying?.status === "ready-for-review" ? current : null;
  });
  return { service, ready };
}

const approve = (service, actionId, role, input) => service.act({ sheetId, roleId, actionId, type: "approval", role, input });

test("Sol's case: Alpha's row posting Beta's prepared handoff is refused with 409 before anything is merged", async (t) => {
  const { service, ready } = await prepared(t, beta);
  const { version, requiredGrants: grants } = ready.applying.handoff;
  const before = service.get(sheetId, roleId);
  await assert.rejects(approve(service, "identity-approve-alpha", alpha, { version, grants }), (err) => {
    assert.equal(err.code, "workflow_role_mismatch");
    assert.equal(err.status, 409);
    assert.match(err.message, /different role/);
    assert.match(err.message, /Nothing was recorded/);
    return true;
  });
  const after = service.get(sheetId, roleId);
  assert.equal(after.snapshot.title, "Growth Analyst", "Alpha's row was not merged into the role");
  assert.equal(after.snapshot.company, "Northwind Studio");
  assert.equal(after.applying.approval, null, "nothing was approved");
  assert.equal(after.revision, before.revision, "the stored role did not change at all");
});

test("an approval whose captured identity is not the row it posts is refused (the row changed between draw and tap)", async (t) => {
  const { service, ready } = await prepared(t, beta);
  const { version, requiredGrants: grants, attemptId } = { ...ready.applying.handoff, attemptId: ready.applying.attemptId };
  await assert.rejects(
    approve(service, "identity-approve-moved", beta, { version, grants, attemptId, identity: { title: "Alpha Analyst", company: "Alpha Company", url } }),
    { code: "workflow_role_mismatch", status: 409 },
  );
  assert.equal(service.get(sheetId, roleId).applying.approval, null);
});

test("an approval for an Applying attempt that is no longer current is refused (B8, server side)", async (t) => {
  const { service, ready } = await prepared(t, beta);
  const { version, requiredGrants: grants } = ready.applying.handoff;
  await assert.rejects(
    approve(service, "identity-approve-old-attempt", beta, { version, grants, attemptId: "an-earlier-attempt", identity: { ...beta } }),
    { code: "workflow_attempt_changed", status: 409 },
  );
  assert.equal(service.get(sheetId, roleId).applying.approval, null);
});

test("the stored role's own row, case and edge spaces aside, with its captured identity and attempt, is approved", async (t) => {
  const { service, ready } = await prepared(t, beta);
  const { version, requiredGrants: grants } = ready.applying.handoff;
  const row = { ...beta, title: "  growth analyst", company: "NORTHWIND STUDIO " };
  const result = await approve(service, "identity-approve-beta", row, {
    version, grants, attemptId: ready.applying.attemptId, identity: { title: row.title, company: row.company, url },
  });
  assert.equal(result.role.applying.approval.version, version);
});

/* Verify round (adversary): every action merged its posted row into the stored role, and only approvals were
   checked, so one Apply, Hold or Pass tap from Alpha's row (role-case.js), or a same-stage transition, made
   the stored role Alpha while Beta's handoff stayed; Alpha's approval then matched and was recorded. Once a
   role holds prepared work, no action may put another Title or Company on it. */
for (const [label, extra] of [
  ["an Apply, Hold or Pass decision", { type: "decision", input: { decision: "pass" } }],
  ["a same-stage transition", { type: "transition", from: "Researching", to: "Researching" }],
  ["new answers for the form", { type: "answers", input: { answers: [] } }],
  ["a retry", { type: "retry", input: { job: "audit" } }],
]) {
  test(`${label} from Alpha's row is refused before merging, so Alpha's approval of Beta's handoff stays refused`, async (t) => {
    const { service, ready } = await prepared(t, beta);
    const { version, requiredGrants: grants } = ready.applying.handoff;
    const before = service.get(sheetId, roleId);
    await assert.rejects(
      service.act({ sheetId, roleId, actionId: `identity-alpha-${extra.type}`, role: alpha, ...extra }),
      (err) => { assert.equal(err.code, "workflow_role_mismatch"); assert.equal(err.status, 409); assert.match(err.message, /Nothing was recorded/); return true; },
    );
    const after = service.get(sheetId, roleId);
    assert.equal(after.snapshot.title, "Growth Analyst", "Alpha's Title was not merged into Beta's role");
    assert.equal(after.snapshot.company, "Northwind Studio");
    assert.equal(after.revision, before.revision, "nothing about the stored role changed");
    assert.equal(after.decision, before.decision);
    await assert.rejects(approve(service, `identity-approve-after-${extra.type}`, alpha, { version, grants }), { code: "workflow_role_mismatch", status: 409 });
    await assert.rejects(
      approve(service, `identity-approve-captured-after-${extra.type}`, alpha, { version, grants, attemptId: ready.applying.attemptId, identity: { ...alpha } }),
      { code: "workflow_role_mismatch", status: 409 },
    );
    assert.equal(service.get(sheetId, roleId).applying.approval, null, "Beta's handoff was not approved from Alpha's row");
  });
}

test("Alpha's decision and Alpha's approval in flight together: both refused, in either order of completion", async (t) => {
  const { service, ready } = await prepared(t, beta);
  const { version, requiredGrants: grants } = ready.applying.handoff;
  const decision = () => service.act({ sheetId, roleId, actionId: "identity-race-decision", type: "decision", role: alpha, input: { decision: "apply" } });
  const approval = () => approve(service, "identity-race-approve", alpha, { version, grants, attemptId: ready.applying.attemptId, identity: { ...alpha } });
  for (const order of [[decision, approval], [approval, decision]]) {
    const results = await Promise.allSettled(order.map((run) => run()));
    assert.deepEqual(results.map((result) => result.status), ["rejected", "rejected"]);
    assert.ok(results.every((result) => result.reason?.code === "workflow_role_mismatch"), JSON.stringify(results.map((result) => result.reason?.code)));
  }
  const after = service.get(sheetId, roleId);
  assert.equal(after.snapshot.title, "Growth Analyst");
  assert.equal(after.applying.approval, null);
});

test("Beta's own row still acts on its role: its decision is recorded and its approval goes through", async (t) => {
  const { service, ready } = await prepared(t, beta);
  const { version, requiredGrants: grants } = ready.applying.handoff;
  await service.act({ sheetId, roleId, actionId: "identity-beta-decision", type: "decision", role: { ...beta, company: " northwind studio" }, input: { decision: "apply" } });
  const current = service.get(sheetId, roleId);
  assert.equal(current.decision, "apply");
  assert.equal(current.applying.handoff.version, version, "the decision left the handoff alone");
  const result = await approve(service, "identity-beta-approve-after-decision", beta, { version, grants, attemptId: current.applying.attemptId, identity: { ...beta } });
  assert.equal(result.role.applying.approval.version, version);
});

test("a role with no prepared work still follows a renamed row", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "jobbored-approval-identity-"));
  const service = createWorkflowService({ directory, operations: operations() });
  t.after(async () => { service.close(); await rm(directory, { recursive: true, force: true }); });
  const fresh = "posting:https://example.invalid/jobs/no-work-yet";
  await service.act({ sheetId, roleId: fresh, actionId: "identity-rename-1", type: "decision", role: { ...alpha, stage: "New" }, input: { decision: "hold" } });
  await service.act({ sheetId, roleId: fresh, actionId: "identity-rename-2", type: "decision", role: { ...alpha, stage: "New", company: "Alpha Company Inc" }, input: { decision: "hold" } });
  assert.equal(service.get(sheetId, fresh).snapshot.company, "Alpha Company Inc");
});

/* WAVE7 item 4 (B4 nit): an approval that names no role (no row posted, or a row whose Title and Company are
   blank) used to pass the identity check, since it merges nothing; the handoff version alone bound it. When
   the stored role has a Title or Company, such an approval is refused too. The dossier's own Approve
   (role-case.js) always posts the row, so it is unaffected. */
for (const [label, role, identity] of [
  ["no row at all", undefined, undefined],
  ["a row with a blank Title and Company", { title: "", company: "  ", url, stage: "Researching" }, undefined],
  ["a blank row with a blank captured identity", { title: "", company: "", url, stage: "Researching" }, { title: "", company: "", url }],
]) {
  test(`an approval posting ${label} is refused when the stored role has a Title and Company`, async (t) => {
    const { service, ready } = await prepared(t, beta);
    const { version, requiredGrants: grants } = ready.applying.handoff;
    const before = service.get(sheetId, roleId);
    const input = { version, grants, attemptId: ready.applying.attemptId, ...(identity ? { identity } : {}) };
    await assert.rejects(
      service.act({ sheetId, roleId, actionId: `identity-approve-blank-${label.length}`, type: "approval", ...(role ? { role } : {}), input }),
      (err) => { assert.equal(err.code, "workflow_role_mismatch"); assert.equal(err.status, 409); assert.match(err.message, /Nothing was recorded/); return true; },
    );
    const after = service.get(sheetId, roleId);
    assert.equal(after.applying.approval, null, "nothing was approved");
    assert.equal(after.revision, before.revision, "the stored role did not change");
    // Beta's own row, with its identity, still approves.
    const ok = await approve(service, `identity-approve-after-blank-${label.length}`, beta, { version, grants, attemptId: ready.applying.attemptId, identity: { ...beta } });
    assert.equal(ok.role.applying.approval.version, version);
  });
}

test("the dossier's Approve (the row posted, no captured identity) still approves its own role", async (t) => {
  const { service, ready } = await prepared(t, beta);
  const { version, requiredGrants: grants } = ready.applying.handoff;
  const result = await approve(service, "identity-approve-dossier", beta, { version, grants });
  assert.equal(result.role.applying.approval.version, version);
});

test("a stored role with no Title or Company still takes an approval that names none (nothing to compare)", () => {
  const bare = { snapshot: { title: "", company: "", url } };
  assert.equal(approvalRoleMismatch(bare, { snapshot: {}, input: { version: "v", grants: [] } }), "");
  assert.equal(approvalRoleMismatch(null, { snapshot: {}, input: { version: "v", grants: [] } }), "");
  assert.equal(approvalRoleMismatch({ snapshot: { title: "Growth Analyst", company: "" } }, { snapshot: { url }, input: {} }), "the approval names no role");
});
