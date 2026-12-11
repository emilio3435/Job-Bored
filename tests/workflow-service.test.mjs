import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setTimeout } from "node:timers/promises";
import { buildRoleDossier } from "../server/role-dossier.mjs";
import {
  composeWorkflowHandoff, inspectWorkflowForm, validateWorkflowApproval, validateWorkflowReceipt,
} from "../server/workflow-applying.mjs";
import { fetchWorkflowPreview } from "../server/workflow-preview-fixture.mjs";
import { applyWorkflowAction, hashValue, normalizeWorkflowAction } from "../server/workflow-state.mjs";
import { createWorkflowService } from "../server/workflow-service.mjs";

const sheetId = "workflow-preview-tests";
const roleId = "posting:https://example.invalid/jobs/preview-growth-analyst";
const role = { title: "Growth Analyst", company: "Northwind Studio", url: roleId.slice(8), stage: "Researching" };
const item = (actionId, type, extra = {}) => ({ sheetId, roleId, actionId, type, role, ...extra });
const newToResearch = item("test-new-to-research", "transition", { from: "New", to: "Researching" });

async function waitFor(read) {
  for (let index = 0; index < 100; index += 1) {
    const value = read();
    if (value) return value;
    await setTimeout(15);
  }
  assert.fail("The expected workflow state did not settle.");
}

function defer() {
  let resolve;
  const promise = new Promise((settle) => { resolve = settle; });
  return { promise, resolve };
}

function createOperations() {
  let directory;
  return {
    get directory() { return directory; },
    research: (args) => buildRoleDossier({ ...args, fetchImpl: fetchWorkflowPreview }),
    async draft({ dossier, workDir, version, packetId }) {
      directory = workDir;
      const files = [];
      await mkdir(workDir, { recursive: true });
      for (const kind of ["resume", "coverLetter"]) {
        for (const format of ["html", "pdf", "docx"]) {
          const id = `${kind}-${format}`;
          const bytes = Buffer.from(`Synthetic artifact for workflow integrity testing ${id}`);
          const name = `${kind}.${format}`;
          await writeFile(join(workDir, name), bytes);
          files.push({ id, name, kind, format, sha256: hashValue(bytes) });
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

async function setup(t, operations = createOperations()) {
  const directory = await mkdtemp(join(tmpdir(), "jobbored-workflow-test-"));
  let service = createWorkflowService({ directory, operations });
  t.after(async () => {
    service.close();
    await rm(directory, { recursive: true, force: true });
  });
  return {
    directory,
    get service() { return service; },
    reopen() {
      service.close();
      service = createWorkflowService({ directory, operations });
      return service;
    },
  };
}

test("replays a committed move without bootstrapping other Sheet roles or rerunning a completed job", async (t) => {
  const operations = createOperations();
  const research = operations.research;
  const started = defer();
  let calls = 0;
  operations.research = (input) => {
    calls += 1;
    if (calls !== 1) return research(input);
    started.resolve();
    return new Promise(() => {});
  };
  const fixture = await setup(t, operations);
  const accepted = await fixture.service.act(newToResearch);
  assert.equal(accepted.role.jobs.research.status, "queued");
  assert.equal(accepted.role.jobs.draft, null);
  await started.promise;
  assert.equal(fixture.service.get(sheetId, roleId).jobs.research.status, "running");
  assert.throws(() => createWorkflowService({ directory: fixture.directory, operations }), { code: "workflow_in_use" });
  const service = fixture.reopen();
  const checked = await waitFor(() => service.get(sheetId, roleId)?.dossier);
  assert.equal(checked.source.status, "verified");
  assert.equal(calls, 2);
  assert.equal((await service.act(newToResearch)).duplicate, true);
  assert.equal(service.get("foreign-sheet", roleId), null);
  assert.equal(service.list("foreign-sheet").length, 0);
  await assert.rejects(service.act({ ...newToResearch, roleId: "manual:another-role" }), { code: "workflow_action_conflict" });
  await service.act(item("test-no-op-after-research", "transition", { from: "Researching", to: "Researching" }));
  await service.act(item("test-different-role-no-op", "transition", { roleId: "manual:inactive-row", from: "Researching", to: "Researching" }));
  assert.equal(service.get(sheetId, "manual:inactive-row").jobs.research, null);
  assert.equal(calls, 2);
});

test("does not publish late work after the role exits Researching", async (t) => {
  const operations = createOperations();
  const research = operations.research;
  const started = defer();
  const release = defer();
  let signal;
  operations.research = async (args) => {
    signal = args.signal;
    started.resolve();
    await release.promise;
    return research({ ...args, signal: undefined });
  };
  const { service } = await setup(t, operations);
  await service.act(newToResearch);
  await started.promise;
  await service.act(item("test-role-passed", "transition", { from: "Researching", to: "Passed" }));
  assert.equal(signal.aborted, true);
  release.resolve();
  await setTimeout(45);
  const current = service.get(sheetId, roleId);
  assert.equal(current.stage, "Passed");
  assert.equal(current.dossier, null);
  assert.equal(current.jobs.research.status, "superseded");
});

test("joins Applying with exact exports, preserves form on audit, and records an explicit matching receipt", async (t) => {
  const operations = createOperations();
  const { service } = await setup(t, operations);
  await service.act(newToResearch);
  const dossier = await waitFor(() => service.get(sheetId, roleId)?.dossier);
  const entered = await service.act(item("test-applying-entry", "applying"));
  assert.equal(entered.role.stage, "Researching");
  assert.equal(entered.role.jobs.audit.error, "Waiting for draft");
  const form = await waitFor(() => service.get(sheetId, roleId)?.applying?.form);
  assert.equal(form.status, "verified");
  await assert.rejects(service.act(item("test-draft-stale-dossier", "draft", { input: { dossierVersion: "older" } })), { code: "workflow_dossier_changed" });
  await service.act(item("test-draft-current-version", "draft", { input: { dossierVersion: dossier.version } }));
  const ready = await waitFor(() => {
    const current = service.get(sheetId, roleId);
    return current?.applying?.status === "ready-for-review" ? current : null;
  });
  assert.equal(ready.packet.files.length, 6);
  assert.equal(ready.applying.form.checkedAt, form.checkedAt);
  assert.match(ready.applying.handoff.prompt, /before the final submission control/i);
  const file = ready.packet.files[0];
  const checked = await service.file(sheetId, roleId, ready.packet.version, file.id);
  assert.equal(hashValue(checked.bytes), file.sha256);
  const { version, requiredGrants: grants, files, destination } = ready.applying.handoff;
  await service.act(item("test-owner-approval", "approval", { input: { version, grants } }));
  await writeFile(join(operations.directory, file.name), "modified synthetic file");
  await assert.rejects(service.file(sheetId, roleId, ready.packet.version, file.id), { code: "workflow_file_changed" });
  await assert.rejects(service.act(item("test-approval-after-change", "approval", { input: { version, grants } })), { code: "workflow_file_changed" });
  await writeFile(join(operations.directory, file.name), checked.bytes);
  const input = { version, destination, ownerConfirmed: true, confirmedAt: new Date().toISOString(), confirmationId: "preview-confirm-001", files };
  const receipt = (await service.act(item("test-synthetic-receipt", "receipt", { input }))).role.receipt;
  assert.equal(receipt.status, "recording-pending");
  assert.equal(service.get(sheetId, roleId).stage, "Researching");
  const saved = await service.act(item("test-applied-receipt-write", "transition", { from: "Researching", to: "Applied", input: { receiptId: receipt.id } }));
  assert.equal(saved.role.receipt.status, "recorded");
  assert.equal((await service.act(item("test-applied-recorded-retry", "recorded", { input: { receiptId: receipt.id } }))).role.receipt.id, receipt.id);
});

/* A row typed into the Pipeline sheet at Applied never passed through
   Researching, so no research job ever read its posting. */
const appliedRoleId = "posting:https://example.invalid/jobs/sheet-import-applied";
const appliedRole = { title: "Operations Analyst", company: "Harbor Pine Supply", url: appliedRoleId.slice(8), stage: "Applied" };
const applied = (actionId, type, extra = {}) => ({ sheetId, roleId: appliedRoleId, actionId, type, role: appliedRole, ...extra });
const syntheticPosting = "Operations Analyst. You will reconcile weekly inventory reports, build dashboards for the warehouse team, and document process changes. " +
  "Requirements: three years of spreadsheet modelling and clear written communication.";
const readyAt = (service, id = appliedRoleId) => waitFor(() => {
  const current = service.get(sheetId, id);
  return current?.dossier?.status === "ready" && current;
});

test("a role first seen at Applied reads its posting once and stays Applied", async (t) => {
  const { service } = await setup(t);
  assert.equal(service.get(sheetId, appliedRoleId), null, "a sheet import leaves no workflow state behind");
  const accepted = await service.act(applied("test-applied-backfill", "research", { input: { description: syntheticPosting } }));
  assert.equal(accepted.role.stage, "Applied");
  assert.equal(accepted.role.jobs.research.status, "queued");
  const built = await readyAt(service);
  assert.equal(built.stage, "Applied");
  assert.equal(built.dossier.source.kind, "pasted");
  assert.equal(built.dossier.source.text, syntheticPosting);
  assert.equal(built.jobs.research.status, "complete");
  assert.deepEqual([built.jobs.draft, built.jobs.form, built.jobs.audit, built.applying, built.packet, built.receipt], [null, null, null, null, null, null],
    "reading the posting starts no draft, form check, audit or application");
  /* The finished dossier is this application's record: it isn't rebuilt at Applied. */
  await assert.rejects(service.act(applied("test-applied-recheck", "research", { input: { description: syntheticPosting + " Second reading." } })), { code: "workflow_stage_changed" });
  assert.equal(service.get(sheetId, appliedRoleId).dossier.version, built.dossier.version);
  await assert.rejects(service.act(applied("test-applied-draft", "draft", { input: { audience: "job" } })), { code: "workflow_dossier_needed" });
});

test("the posting backfill covers the stages after Applied and no new or closed role", async (t) => {
  const { service } = await setup(t);
  for (const [index, stage] of ["Phone Screen", "Interviewing", "Offer"].entries()) {
    const id = `${appliedRoleId}-${index}`;
    const sent = await service.act({ ...applied(`test-later-stage-${index}`, "research", { input: { description: syntheticPosting } }), roleId: id, role: { ...appliedRole, url: id.slice(8), stage } });
    assert.equal(sent.role.stage, stage);
    assert.equal((await readyAt(service, id)).stage, stage);
  }
  for (const [index, stage] of ["New", "Rejected", "Passed", "Expired", "Dismissed"].entries()) {
    const id = `${appliedRoleId}-closed-${index}`;
    await assert.rejects(service.act({ ...applied(`test-refused-stage-${index}`, "research", { input: { description: syntheticPosting } }), roleId: id, role: { ...appliedRole, url: id.slice(8), stage } }),
      { code: "workflow_stage_changed" }, `${stage} must not start research`);
    assert.equal(service.get(sheetId, id), null);
  }
});

test("the posting backfill never replaces a dossier that documents were drafted from", () => {
  const action = normalizeWorkflowAction(applied("test-applied-after-draft", "research", { input: { description: syntheticPosting } }));
  const role = {
    sheetId, roleId: appliedRoleId, snapshot: {}, stage: "Applied", revision: 3, createdAt: "", updatedAt: "",
    dossier: { version: "dossier-earlier", status: "blocked", reason: "The employer lists this posting as closed." },
    packet: { version: "packet-earlier", dossierVersion: "dossier-earlier", files: [] }, packetHistory: [],
    applying: null, decision: null, receipt: null, jobs: { research: null, draft: null, form: null, audit: null },
  };
  assert.throws(() => applyWorkflowAction(role, action, "2026-12-11T00:00:00.000Z"), { code: "workflow_stage_changed" });
  assert.equal(role.jobs.research, null);
});

test("a local Researching round trip builds an Applied role's dossier and returns it to Applied", async (t) => {
  /* The route that works without the backfill: three local actions, no Sheet write. */
  const { service } = await setup(t);
  await service.act(applied("test-round-trip-open", "transition", { from: "Applied", to: "Researching" }));
  assert.equal(service.get(sheetId, appliedRoleId).jobs.research, null, "only a move out of New starts research by itself");
  await service.act(applied("test-round-trip-read", "research", { input: { description: syntheticPosting } }));
  await readyAt(service);
  const closed = (await service.act(applied("test-round-trip-close", "transition", { from: "Researching", to: "Applied" }))).role;
  assert.equal(closed.stage, "Applied");
  assert.equal(closed.dossier.status, "ready");
  assert.equal(closed.dossier.source.text, syntheticPosting);
  assert.equal(closed.jobs.research.status, "complete");
  assert.equal(closed.applying, null);
});
