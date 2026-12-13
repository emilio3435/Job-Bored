/* W1-SRV-A: the "prepare ahead" mark lets research, drafting and checks run for a role that stays New in the
   Sheet, while approval and receipts still need the owner's move to Researching. */
import assert from "node:assert/strict";
import test from "node:test";
import { applyWorkflowAction, normalizeWorkflowAction } from "../server/workflow-state.mjs";
import { GROWTH, SHEET, fakeOperations, never, setupRun, waitFor } from "./autopilot-fixtures.mjs";

const snapshot = { title: "Growth Analyst", company: "Northwind Studio", url: GROWTH.slice(8), stage: "New" };
/** @param {string} actionId @param {string} type @param {Record<string, unknown>} [extra] */
const act = (actionId, type, extra = {}) => ({ sheetId: SHEET, roleId: GROWTH, actionId, type, role: snapshot, ...extra });
const prepare = act("ap.manual-1.abcdef0123456789.prepare", "prepare", { input: { runId: "manual-1" } });

/** @param {any} service */
async function preparedWithDossier(service) {
  await service.act(prepare);
  return waitFor(() => service.get(SHEET, GROWTH)?.dossier?.status === "ready" && service.get(SHEET, GROWTH));
}

test("prepare on a New role sets the mark, keeps it New and queues research", async (t) => {
  const fixture = await setupRun(t);
  const { role } = await fixture.service.act(prepare);
  assert.equal(role.stage, "New");
  assert.deepEqual(role.prepare, { runId: "manual-1", at: role.prepare.at });
  assert.equal(role.jobs.research.status, "queued");
  assert.equal(role.jobs.research.actionId, prepare.actionId);
  const ready = await waitFor(() => fixture.service.get(SHEET, GROWTH)?.dossier?.status === "ready");
  assert.equal(ready, true);
  assert.equal(fixture.operations.count(GROWTH), 1);
  assert.equal((await fixture.service.act(prepare)).duplicate, true);
});

test("prepare needs a run id and a New or Researching role", () => {
  assert.throws(() => normalizeWorkflowAction(act("ap.manual-1.abcdef0123456789.prepare", "prepare")), { code: "workflow_bad_action" });
  const now = "2026-12-11T00:00:00.000Z";
  const applied = applyWorkflowAction(null, normalizeWorkflowAction({ ...act("owner-decision", "decision", { input: { decision: "apply" } }), role: { ...snapshot, stage: "Applied" } }), now);
  assert.throws(() => applyWorkflowAction(applied, normalizeWorkflowAction(prepare), now), { code: "workflow_stage_changed" });
  assert.equal(applied.prepare, null, "an Applied role is never marked");
  assert.throws(() => applyWorkflowAction(null, normalizeWorkflowAction({ ...prepare, role: { ...snapshot, stage: "Interviewing" } }), now), { code: "workflow_stage_changed" });
});

test("an unprepared New role still refuses drafting, so only the run's mark opens it", async (t) => {
  const fixture = await setupRun(t);
  await fixture.service.act(act("owner-research-1", "decision", { input: { decision: "apply" } }));
  await assert.rejects(fixture.service.act(act("owner-draft-1", "draft", { input: { audience: "job" } })), { code: "workflow_dossier_needed" });
});

test("draft and applying are accepted for a prepared New role; approval and receipt are refused", async (t) => {
  const fixture = await setupRun(t);
  const role = await preparedWithDossier(fixture.service);
  await fixture.service.act(act("ap.manual-1.abcdef0123456789.draft", "draft", { input: { audience: "job", style: "office-v3", dossierVersion: role.dossier.version } }));
  const drafted = await waitFor(() => fixture.service.get(SHEET, GROWTH)?.packet && fixture.service.get(SHEET, GROWTH));
  assert.equal(drafted.stage, "New");
  await fixture.service.act(act("ap.manual-1.abcdef0123456789.check", "applying"));
  const checked = await waitFor(() => {
    const current = fixture.service.get(SHEET, GROWTH);
    return current?.applying?.handoff && !["queued", "running"].includes(current.jobs.form?.status) && !["queued", "running"].includes(current.jobs.audit?.status) && current;
  });
  assert.equal(checked.stage, "New");
  const version = checked.applying.handoff.version ?? "packet-version";
  await assert.rejects(fixture.service.act(act("inbox-approve-test-1", "approval", { input: { version, grants: [] } })));
  await assert.rejects(fixture.service.act(act("receipt-test-1", "receipt", { input: { version, confirmationId: "c-1", ownerConfirmed: true } })));
  const after = fixture.service.get(SHEET, GROWTH);
  assert.equal(after.applying.approval, null);
  assert.equal(after.receipt, null);
});

test("New to Researching on a prepared role with a ready dossier queues no research", async (t) => {
  const fixture = await setupRun(t);
  const role = await preparedWithDossier(fixture.service);
  const { role: moved } = await fixture.service.act(act("owner-approve-move", "transition", { from: "New", to: "Researching" }));
  assert.equal(moved.stage, "Researching");
  assert.equal(moved.jobs.research.actionId, prepare.actionId, "the research job is still the prepared one");
  assert.equal(moved.jobs.research.status, "complete");
  assert.equal(moved.dossier.version, role.dossier.version);
  assert.equal(fixture.operations.count(GROWTH), 1);
});

test("New to Researching on an unprepared role still starts research", async (t) => {
  const fixture = await setupRun(t);
  const { role } = await fixture.service.act(act("owner-move-plain", "transition", { from: "New", to: "Researching" }));
  assert.equal(role.jobs.research.status, "queued");
  assert.equal(role.prepare, null);
});

test("any move away from Researching, and dismissing, clears the mark", async (t) => {
  const fixture = await setupRun(t);
  await preparedWithDossier(fixture.service);
  await fixture.service.act(act("owner-move-1", "transition", { from: "New", to: "Researching" }));
  assert.ok(fixture.service.get(SHEET, GROWTH).prepare, "the mark survives the owner's move to Researching");
  const { role: back } = await fixture.service.act(act("owner-move-2", "transition", { from: "Researching", to: "New" }));
  assert.equal(back.prepare, null);
  await fixture.service.act(act("ap.manual-2.abcdef0123456789.prepare", "prepare", { input: { runId: "manual-2" } }));
  assert.ok(fixture.service.get(SHEET, GROWTH).prepare);
  const { role: dismissed } = await fixture.service.act(act("owner-dismiss-1", "dismiss"));
  assert.equal(dismissed.prepare, null);
  assert.equal(dismissed.stage, "Dismissed");
});

test("a later run's prepare re-reads a posting whose last read failed", async (t) => {
  const operations = fakeOperations();
  let failures = 1;
  operations.researchFor.set(GROWTH, async (args) => {
    if (failures-- > 0) throw new Error("socket hang up");
    operations.researchFor.delete(GROWTH);
    return operations.research(args);
  });
  const fixture = await setupRun(t, { operations });
  await fixture.service.act(prepare);
  await waitFor(() => fixture.service.get(SHEET, GROWTH)?.jobs.research?.status === "failed");
  await fixture.service.act(act("ap.manual-2.abcdef0123456789.prepare", "prepare", { input: { runId: "manual-2" } }));
  const role = await waitFor(() => fixture.service.get(SHEET, GROWTH)?.dossier?.status === "ready" && fixture.service.get(SHEET, GROWTH));
  assert.equal(role.prepare.runId, "manual-1", "the first run that prepared it stays recorded");
  assert.equal(fixture.operations.count(GROWTH), 3, "one failed read, then the retry (counted twice: the wrapper and the real read)");
});

test("work interrupted by a restart runs again at most once", async (t) => {
  const operations = fakeOperations();
  operations.researchFor.set(GROWTH, () => never());
  const fixture = await setupRun(t, { operations });
  await fixture.service.act(prepare);
  await waitFor(() => fixture.service.get(SHEET, GROWTH)?.jobs.research?.status === "running");
  fixture.reopen();
  await waitFor(() => fixture.service.get(SHEET, GROWTH)?.jobs.research?.runs === 2);
  assert.equal(operations.count(GROWTH), 2);
  fixture.reopen();
  const role = await waitFor(() => fixture.service.get(SHEET, GROWTH)?.jobs.research?.status === "failed" && fixture.service.get(SHEET, GROWTH));
  assert.match(role.jobs.research.error, /closed twice/);
  assert.equal(operations.count(GROWTH), 2, "a third launch does not read the posting again");
});
