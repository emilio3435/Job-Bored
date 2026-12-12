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
import { hashValue } from "../server/workflow-state.mjs";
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
