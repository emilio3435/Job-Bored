/* W1-SRV-A and W1-SRV-B: the unattended run against a real workflow service in a temp folder with fake operations.
   Operation calls are counted to prove a restart, a second request or a second night repeats nothing it finished.
   With a PDF check that found a browser, the run goes on to draft and check (spec S4). */
import assert from "node:assert/strict";
import test from "node:test";
import { nightKey, normalizeSettings } from "../server/autopilot-plan.mjs";
import { CEDAR, GROWTH, HARBOR, SHEET, fakeOperations, never, pdfOk, row, runToEnd, setupRun, waitFor } from "./autopilot-fixtures.mjs";

/** A clock the test moves by hand. @param {Date} start */
function manualClock(start) {
  let now = start.getTime();
  const clock = () => new Date(now);
  clock.advance = (/** @type {number} */ ms) => { now += ms; };
  return clock;
}
const HOUR = 60 * 60 * 1000;

/** @param {any} fixture @param {Record<string, unknown>} [patch] */
function turnOn(fixture, patch = {}) {
  fixture.store.saveSettings(normalizeSettings({ nightly: true, ...patch }, fixture.store.settings()));
}

/** @param {any} fixture @param {any[]} rows @param {Date} at */
function sendRows(fixture, rows, at) {
  fixture.store.replaceCandidates(SHEET, rows, at.toISOString());
}

test("a manual run researches the chosen roles, leaves the rest, and writes a readable log", async (t) => {
  const fixture = await setupRun(t);
  sendRows(fixture, [
    row(GROWTH, { fitScore: 9.1 }), row(CEDAR, { fitScore: 8.4 }), row(HARBOR, { fitScore: 7.7, stage: "Researching" }),
    row("posting:https://example.invalid/jobs/low-fit", { fitScore: 5 }),
    row("posting:https://www.linkedin.com/jobs/view/42", { url: "https://www.linkedin.com/jobs/view/42", fitScore: 9.5 }),
  ], new Date());
  const answer = await fixture.autopilot.start({ trigger: "manual", sheetId: SHEET });
  assert.equal(answer.status, 201);
  const runId = answer.body.run.id;
  assert.match(runId, /^manual-[0-9a-f-]{36}$/);
  assert.deepEqual(fixture.store.run(runId).selection.map((entry) => entry.roleId), [HARBOR, GROWTH, CEDAR], "Researching first, then fit");
  const run = await runToEnd(fixture, runId);
  assert.equal(run.state, "finished");
  const outcomes = Object.fromEntries(fixture.store.outcomes(runId).map((entry) => [entry.roleId, entry.outcome]));
  assert.deepEqual(outcomes, { [GROWTH]: "researched", [CEDAR]: "needs_you", [HARBOR]: "needs_you" });
  const growth = fixture.service.get(SHEET, GROWTH);
  assert.equal(growth.stage, "New", "the run never moves a role in the Sheet or the workflow");
  assert.equal(growth.prepare.runId, runId);
  for (const roleId of [GROWTH, CEDAR, HARBOR]) assert.equal(fixture.operations.count(roleId), 1, roleId);
  const log = fixture.store.events(runId).map((event) => event.message);
  assert.ok(log.includes("Chose 3 of 5 new roles (fit 7 or higher)."), log.join("\n"));
  assert.ok(log.includes("Skipped 1 role that points at a job board."));
  assert.ok(log.some((line) => /^Northwind Studio, Growth Analyst: researched/.test(line)));
  assert.ok(log.some((line) => /^Cedar Relay, Revenue Operations Lead: .*posting/i.test(line)));
  assert.ok(fixture.logs.every((line) => line.startsWith("[autopilot] ")));
  const summary = fixture.autopilot.detail(runId).run;
  assert.equal(summary.researched, 1);
  assert.equal(summary.needsYou, 2);
  assert.equal(summary.drafted, 0, "this slice writes no documents");
});

test("a manual run while another is active returns the active run", async (t) => {
  const operations = fakeOperations();
  operations.researchFor.set(GROWTH, () => never());
  const fixture = await setupRun(t, { operations });
  sendRows(fixture, [row(GROWTH)], new Date());
  /* Both requests are in flight together: only one may claim a run. */
  const [first, second] = await Promise.all([
    fixture.autopilot.start({ trigger: "manual", sheetId: SHEET }), fixture.autopilot.start({ trigger: "manual", sheetId: SHEET }),
  ]);
  assert.equal(second.status, 200);
  assert.equal(second.body.run.id, first.body.run.id);
});

test("nightly: off until turned on; one run per night; an older night is refused", async (t) => {
  const clock = manualClock(new Date(2026, 11, 11, 3, 0));
  const fixture = await setupRun(t, { clock });
  sendRows(fixture, [row(GROWTH)], clock());
  const slotKey = nightKey(clock(), 2);
  assert.deepEqual((await fixture.autopilot.start({ trigger: "nightly", slotKey })).body.skipped, "off");
  assert.equal(fixture.store.runs(5).length, 0, "a night is not claimed while nightly work is off");
  turnOn(fixture);
  const first = await fixture.autopilot.start({ trigger: "nightly", slotKey });
  assert.equal(first.status, 201);
  assert.equal(first.body.run.id, slotKey);
  const again = await fixture.autopilot.start({ trigger: "nightly", slotKey });
  assert.equal(again.status, 200);
  assert.equal(again.body.run.id, slotKey);
  await runToEnd(fixture, slotKey);
  assert.equal((await fixture.autopilot.start({ trigger: "nightly", slotKey })).body.run.id, slotKey, "after it finished, the same night is still the same run");
  assert.equal(fixture.store.runs(5).length, 1);
  assert.equal(fixture.operations.count(GROWTH), 1);
  const older = await fixture.autopilot.start({ trigger: "nightly", slotKey: "night-2026-12-10" });
  assert.equal(older.body.skipped, "older_night");
  await assert.rejects(fixture.autopilot.start({ trigger: "nightly", slotKey: "tonight" }), { code: "autopilot_bad_night" });
});

test("closing mid-run and opening again finishes the run; completed research is not repeated and interrupted research is replayed at most once", async (t) => {
  const clock = manualClock(new Date(2026, 11, 11, 3, 0));
  const operations = fakeOperations();
  operations.researchFor.set(GROWTH, () => never());
  const fixture = await setupRun(t, { clock, operations });
  turnOn(fixture);
  sendRows(fixture, [row(GROWTH, { fitScore: 9 }), row(CEDAR, { fitScore: 8 })], clock());
  const slotKey = nightKey(clock(), 2);
  await fixture.autopilot.start({ trigger: "nightly", slotKey });
  await fixture.autopilot.tick();
  await waitFor(() => fixture.service.get(SHEET, CEDAR)?.dossier && fixture.service.get(SHEET, GROWTH)?.jobs.research?.status === "running");
  await fixture.autopilot.tick();
  assert.equal(fixture.store.outcomes(slotKey).find((entry) => entry.roleId === CEDAR)?.outcome, "needs_you");
  assert.equal(fixture.store.run(slotKey).state, "running");

  operations.researchFor.delete(GROWTH);
  clock.advance(10 * 60 * 1000);
  fixture.reopen();
  assert.equal(fixture.autopilot.active()?.id, slotKey, "the run resumes in its own night");
  const run = await runToEnd(fixture, slotKey);
  assert.equal(run.state, "finished");
  assert.equal(fixture.store.outcomes(slotKey).find((entry) => entry.roleId === GROWTH)?.outcome, "researched");
  assert.equal(operations.count(CEDAR), 1, "completed research is not repeated");
  assert.equal(operations.count(GROWTH), 2, "research interrupted after it started is read once more");
  assert.ok(fixture.store.events(slotKey).some((event) => event.code === "resumed"));
});

test("a run left from an earlier night is closed as timed out at the next start", async (t) => {
  const clock = manualClock(new Date(2026, 11, 11, 3, 0));
  const operations = fakeOperations();
  operations.researchFor.set(GROWTH, () => never());
  const fixture = await setupRun(t, { clock, operations });
  turnOn(fixture);
  sendRows(fixture, [row(GROWTH)], clock());
  await fixture.autopilot.start({ trigger: "nightly", slotKey: nightKey(clock(), 2) });
  await fixture.autopilot.tick();
  clock.advance(24 * HOUR);
  operations.researchFor.delete(GROWTH);
  fixture.reopen();
  const run = fixture.store.run("night-2026-12-11");
  assert.equal(run.state, "timed_out");
  assert.equal(fixture.store.outcomes(run.runId)[0].outcome, "not_reached");
  assert.ok(fixture.store.events(run.runId).some((event) => event.message.includes("The app closed before this finished.")));
  assert.equal(fixture.autopilot.active(), null);
});

test("a retryable failure is tried again the next night, and not after two failed nights", async (t) => {
  const clock = manualClock(new Date(2026, 11, 11, 3, 0));
  const operations = fakeOperations();
  operations.researchFor.set(CEDAR, async () => { throw new Error("socket hang up"); });
  const fixture = await setupRun(t, { clock, operations });
  turnOn(fixture);
  /** @param {string} slotKey */
  const night = async (slotKey) => {
    sendRows(fixture, [row(GROWTH, { fitScore: 9 }), row(CEDAR, { fitScore: 8 })], clock());
    const answer = await fixture.autopilot.start({ trigger: "nightly", slotKey });
    if ("skipped" in answer.body) return answer.body;
    return runToEnd(fixture, slotKey);
  };
  await night("night-2026-12-11");
  assert.equal(fixture.store.outcomes("night-2026-12-11").find((entry) => entry.roleId === CEDAR).outcome, "needs_you");
  clock.advance(24 * HOUR);
  await night("night-2026-12-12");
  assert.deepEqual(fixture.store.run("night-2026-12-12").selection.map((entry) => entry.roleId), [CEDAR], "the researched role is not chosen again; the failed one is");
  assert.equal(operations.count(CEDAR), 2);
  assert.equal(operations.count(GROWTH), 1, "completed work is kept");
  clock.advance(24 * HOUR);
  const third = await night("night-2026-12-13");
  assert.equal(third.skipped, "nothing_to_do");
  assert.equal(operations.count(CEDAR), 2, "two failed nights at the same link are enough");
});

test("a row list older than 72 hours is skipped with a log line; no list at all is skipped too", async (t) => {
  const clock = manualClock(new Date(2026, 11, 11, 3, 0));
  const fixture = await setupRun(t, { clock });
  assert.equal((await fixture.autopilot.start({ trigger: "manual", sheetId: SHEET })).body.skipped, "no_rows");
  sendRows(fixture, [row(GROWTH)], clock());
  clock.advance(73 * HOUR);
  const answer = await fixture.autopilot.start({ trigger: "manual", sheetId: SHEET });
  assert.equal(answer.status, 200);
  assert.equal(answer.body.skipped, "stale_rows");
  assert.ok(fixture.store.events(null).some((event) => event.code === "skipped_stale_rows" && /more than 3 days old/.test(event.message)));
  assert.equal(fixture.operations.count(GROWTH), 0);
});

test("the working-time cap stops the run and marks the rest not reached; two roles at most are in progress", async (t) => {
  const operations = fakeOperations();
  const ids = [GROWTH, CEDAR, HARBOR];
  for (const id of ids) operations.researchFor.set(id, () => never());
  const fixture = await setupRun(t, { operations, tickMs: 60_000 });
  fixture.store.saveSettings(normalizeSettings({ activeMinutes: 5 }));
  sendRows(fixture, ids.map((id, index) => row(id, { fitScore: 9 - index })), new Date());
  const runId = (await fixture.autopilot.start({ trigger: "manual", sheetId: SHEET })).body.run.id;
  await fixture.autopilot.tick();
  await waitFor(() => ids.filter((id) => fixture.service.get(SHEET, id)?.jobs.research).length === 2);
  assert.equal(fixture.service.get(SHEET, HARBOR), null, "the third role waits for a free place");
  for (let tick = 0; tick < 5; tick += 1) await fixture.autopilot.tick();
  const run = fixture.store.run(runId);
  assert.equal(run.state, "finished");
  assert.equal(run.ticksUsed, 6);
  assert.deepEqual(fixture.store.outcomes(runId).map((entry) => entry.outcome), ["not_reached", "not_reached", "not_reached"]);
  assert.ok(fixture.store.events(runId).some((event) => event.message === "Stopped after 5 minutes of work; 3 roles not reached."));
  await fixture.autopilot.tick();
  assert.equal(fixture.service.get(SHEET, HARBOR), null, "a finished run queues nothing more");
});

test("stop queues nothing more and closes the run", async (t) => {
  const operations = fakeOperations();
  operations.researchFor.set(GROWTH, () => never());
  const fixture = await setupRun(t, { operations });
  sendRows(fixture, [row(GROWTH, { fitScore: 9 }), row(CEDAR), row(HARBOR)], new Date());
  const runId = (await fixture.autopilot.start({ trigger: "manual", sheetId: SHEET })).body.run.id;
  const stopped = fixture.autopilot.stop(runId);
  assert.equal(stopped.state, "stopped");
  await fixture.autopilot.tick();
  assert.equal(fixture.service.list(SHEET).length, 0, "nothing was queued after the stop");
  assert.equal(fixture.store.outcomes(runId).every((entry) => entry.outcome === "not_reached"), true);
  assert.throws(() => fixture.autopilot.stop("missing-run"), { code: "autopilot_run_missing" });
});

test("a role the owner skipped is never prepared", async (t) => {
  const fixture = await setupRun(t);
  fixture.store.putDecision({ sheetId: SHEET, itemId: `application:${GROWTH}`, decision: "skipped", basis: "", decidedAt: new Date().toISOString() });
  sendRows(fixture, [row(GROWTH, { fitScore: 10 }), row(CEDAR)], new Date());
  const runId = (await fixture.autopilot.start({ trigger: "manual", sheetId: SHEET })).body.run.id;
  await runToEnd(fixture, runId);
  assert.equal(fixture.service.get(SHEET, GROWTH), null);
  assert.equal(fixture.operations.count(GROWTH), 0);
});

/* ---- W1-SRV-B: drafting and checks ---- */

/** @param {any} fixture @param {string} runId */
const outcomesOf = (fixture, runId) => Object.fromEntries(fixture.store.outcomes(runId).map((/** @type {any} */ entry) => [entry.roleId, entry.outcome]));

/** A second Sheet row for the fixture's readable posting (only Growth's posting reads cleanly). @param {string} roleId @param {Record<string, unknown>} extra */
const sameAsGrowth = (roleId, extra) => row(roleId, { title: "Growth Analyst", company: "Northwind Studio", url: GROWTH.slice(8), ...extra });

/** A form check that could not read the form: the documents are still good. @param {any} args */
const blockedForm = async (args) => ({
  status: "blocked", detail: "The application form needs a sign-in, so check its questions yourself.",
  checkedAt: new Date().toISOString(), fields: [], files: [], decisions: [], destination: args.role.url,
});

test("the fixture posting ends ready with a ready-for-review handoff; a blocked form ends documents_ready", async (t) => {
  const operations = fakeOperations();
  operations.formFor.set(HARBOR, blockedForm);
  const fixture = await setupRun(t, { operations, probePdf: pdfOk });
  sendRows(fixture, [row(GROWTH, { fitScore: 9 }), sameAsGrowth(HARBOR, { fitScore: 8 })], new Date());
  const runId = (await fixture.autopilot.start({ trigger: "manual", sheetId: SHEET })).body.run.id;
  const run = await runToEnd(fixture, runId);
  assert.equal(run.state, "finished");
  assert.deepEqual(outcomesOf(fixture, runId), { [GROWTH]: "ready", [HARBOR]: "documents_ready" });
  const growth = fixture.service.get(SHEET, GROWTH);
  assert.equal(growth.stage, "New", "still New: the run never moves a role");
  assert.equal(growth.applying.handoff.status, "ready-for-review");
  assert.ok(growth.applying.handoff.version);
  assert.equal(growth.packet.dossierVersion, growth.dossier.version);
  assert.match(growth.jobs.draft.actionId, /^ap\.manual-[0-9a-f-]+\.[0-9a-f]{16}\.draft$/);
  assert.match(growth.applying.attemptId, /^ap\.manual-[0-9a-f-]+\.[0-9a-f]{16}\.check$/);
  assert.equal(fixture.service.get(SHEET, HARBOR).applying.audit.status, "verified");
  const summary = fixture.autopilot.detail(runId).run;
  assert.equal(summary.ready, 1);
  assert.equal(summary.documentsReady, 1);
  assert.equal(summary.drafted, 2);
  const log = fixture.store.events(runId).map((/** @type {any} */ event) => event.message);
  assert.ok(log.includes("Northwind Studio, Growth Analyst: documents and application ready for your approval."), log.join("\n"));
  assert.ok(log.some((line) => /^Northwind Studio, Growth Analyst: documents ready\. The application form needs a sign-in/.test(line)), log.join("\n"));
  assert.ok(log.some((line) => /^Will write documents for up to 5 roles \(PDF files with Test Chromium\)\.$/.test(line)), log.join("\n"));

  /* Checked documents are done: the next run has nothing left to do and writes nothing again. */
  const again = await fixture.autopilot.start({ trigger: "manual", sheetId: SHEET });
  assert.equal(again.body.skipped, "nothing_to_do");
  assert.equal(operations.draftCount(GROWTH), 1);
  assert.equal(operations.draftCount(HARBOR), 1);
});

test("the documents cap is respected: later roles end researched", async (t) => {
  const fixture = await setupRun(t, { probePdf: pdfOk });
  fixture.store.saveSettings(normalizeSettings({ maxDrafts: 1 }));
  sendRows(fixture, [row(GROWTH, { fitScore: 9 }), sameAsGrowth(HARBOR, { fitScore: 8 })], new Date());
  const runId = (await fixture.autopilot.start({ trigger: "manual", sheetId: SHEET })).body.run.id;
  await runToEnd(fixture, runId);
  assert.deepEqual(outcomesOf(fixture, runId), { [GROWTH]: "ready", [HARBOR]: "researched" });
  assert.equal(fixture.operations.draftCount(HARBOR), 0);
  assert.equal(fixture.store.outcomes(runId).find((/** @type {any} */ entry) => entry.roleId === HARBOR).detail, "The documents limit for this run was reached.");
});

test("closing mid-draft and opening again finishes the run without a second draft", async (t) => {
  const clock = manualClock(new Date(2026, 11, 11, 3, 0));
  const operations = fakeOperations();
  const draft = operations.draft;
  let hold = true;
  operations.draft = async (/** @type {any} */ args) => {
    if (hold) {
      operations.drafts.set(args.role.id, (operations.drafts.get(args.role.id) ?? 0) + 1);
      return never();
    }
    return draft(args);
  };
  const fixture = await setupRun(t, { clock, operations, probePdf: pdfOk });
  turnOn(fixture);
  sendRows(fixture, [row(GROWTH)], clock());
  const slotKey = nightKey(clock(), 2);
  await fixture.autopilot.start({ trigger: "nightly", slotKey });
  for (let index = 0; index < 400 && fixture.service.get(SHEET, GROWTH)?.jobs.draft?.status !== "running"; index += 1) {
    await fixture.autopilot.tick();
    await new Promise((done) => setTimeout(done, 10));
  }
  assert.equal(fixture.service.get(SHEET, GROWTH).jobs.draft.status, "running");
  hold = false;
  fixture.reopen();
  const run = await runToEnd(fixture, slotKey);
  assert.equal(run.state, "finished");
  assert.equal(outcomesOf(fixture, slotKey)[GROWTH], "ready");
  assert.equal(operations.count(GROWTH), 1, "research is not repeated");
  assert.equal(operations.draftCount(GROWTH), 2, "the draft killed with the app is written once more, under the same action id");
  assert.equal(fixture.service.get(SHEET, GROWTH).jobs.draft.actionId, `ap.${slotKey}.${fixture.service.get(SHEET, GROWTH).jobs.draft.actionId.split(".")[2]}.draft`);
});

test("a draft refused because the dossier changed is tried once more as .draft2", async (t) => {
  const fixture = await setupRun(t, { probePdf: pdfOk });
  sendRows(fixture, [row(GROWTH)], new Date());
  const act = fixture.service.act;
  /** @type {string[]} */
  const ids = [];
  fixture.service.act = async (/** @type {any} */ body) => {
    ids.push(body.actionId);
    if (body.actionId.endsWith(".draft")) throw Object.assign(new Error("Reload the current dossier before drafting."), { code: "workflow_dossier_changed", workflowError: true });
    return act(body);
  };
  const runId = (await fixture.autopilot.start({ trigger: "manual", sheetId: SHEET })).body.run.id;
  await runToEnd(fixture, runId);
  assert.deepEqual(ids.map((id) => id.split(".").pop()), ["prepare", "draft", "draft2", "check"]);
  assert.equal(outcomesOf(fixture, runId)[GROWTH], "ready");
});

test("defect W1-5: a prepared New role, moved to Researching, accepts approval of the handoff the run prepared", async (t) => {
  const fixture = await setupRun(t, { probePdf: pdfOk });
  sendRows(fixture, [row(GROWTH)], new Date());
  const runId = (await fixture.autopilot.start({ trigger: "manual", sheetId: SHEET })).body.run.id;
  await runToEnd(fixture, runId);
  const prepared = fixture.service.get(SHEET, GROWTH);
  assert.equal(prepared.stage, "New");
  const handoff = prepared.applying.handoff;
  assert.equal(handoff.status, "ready-for-review");
  /* Approve refuses a New role: only the owner's move to Researching opens it. */
  await assert.rejects(fixture.service.act({
    sheetId: SHEET, roleId: GROWTH, actionId: "inbox-approve-too-early", type: "approval", input: { version: handoff.version, grants: handoff.requiredGrants },
  }), { code: /workflow_|approval/ });
  const moved = await fixture.service.act({
    sheetId: SHEET, roleId: GROWTH, actionId: "inbox-move-researching-1", type: "transition", from: "New", to: "Researching",
    role: { title: "Growth Analyst", company: "Northwind Studio", url: GROWTH.slice(8), stage: "Researching" },
  });
  assert.equal(moved.role.stage, "Researching");
  assert.equal(moved.role.jobs.research.actionId, prepared.jobs.research.actionId, "the move queued no new research");
  assert.equal(moved.role.dossier.version, prepared.dossier.version, "the dossier the documents came from is kept");
  assert.equal(moved.role.packet.version, prepared.packet.version);
  assert.equal(moved.role.applying.handoff.version, handoff.version, "the handoff version survives the move");
  /* WAVE7 item 4: an approval that names no role is refused once the role has a Title and Company. */
  await assert.rejects(fixture.service.act({
    sheetId: SHEET, roleId: GROWTH, actionId: "inbox-approve-no-row", type: "approval", input: { version: handoff.version, grants: handoff.requiredGrants },
  }), { code: "workflow_role_mismatch", status: 409 });
  // As the inbox posts it: the row the card showed, and the identity captured when it was drawn.
  const shown = { title: "Growth Analyst", company: "Northwind Studio", url: GROWTH.slice(8), stage: "Researching" };
  const approved = await fixture.service.act({
    sheetId: SHEET, roleId: GROWTH, actionId: "inbox-approve-0123456789abcdef", type: "approval", role: shown,
    input: { version: handoff.version, grants: handoff.requiredGrants, identity: { title: shown.title, company: shown.company, url: shown.url } },
  });
  assert.equal(approved.duplicate, false);
  assert.equal(approved.role.applying.approval.version, handoff.version, "the approval carrying the earlier handoff version is accepted");
  assert.equal(fixture.operations.count(GROWTH), 1, "approving did not read the posting again");
});

test("W1-S6: the night's search sentence from the timer is the first line of the nightly run's log; a manual run ignores it", async (t) => {
  const clock = manualClock(new Date(2026, 11, 14, 3, 0));
  const fixture = await setupRun(t, { clock });
  sendRows(fixture, [row(GROWTH)], clock());
  turnOn(fixture);
  const slotKey = nightKey(clock(), 2);
  const search = "Nightly search looked at 3 roles and added 2 new ones to your Sheet.";
  const started = await fixture.autopilot.start({ trigger: "nightly", slotKey, search });
  assert.equal(started.status, 201);
  const events = fixture.store.events(slotKey);
  assert.equal(events[0].code, "search");
  assert.equal(events[0].message, search);
  assert.ok(events.some((event) => event.code === "scope" && !/does not search/.test(event.message)), "the scope line no longer says nothing is searched");
  await runToEnd(fixture, slotKey);

  sendRows(fixture, [row(GROWTH), row(HARBOR)], clock());
  const manual = await fixture.autopilot.start({ trigger: "manual", sheetId: SHEET, search: "Nightly search looked at 9 roles and added 9 new ones to your Sheet." });
  const manualId = manual.body.run?.id;
  assert.ok(manualId, JSON.stringify(manual.body));
  assert.ok(!fixture.store.events(manualId).some((event) => event.code === "search"), "only the nightly run takes the sentence");
});

test("autopilot-w1-train-B10: a stop confirmed while an action is in flight queues and releases nothing more", async (t) => {
  const fixture = await setupRun(t);
  sendRows(fixture, [row(GROWTH, { fitScore: 9 }), row(CEDAR, { fitScore: 8 }), row(HARBOR, { fitScore: 7 })], new Date());
  const runId = (await fixture.autopilot.start({ trigger: "manual", sheetId: SHEET })).body.run.id;
  const service = fixture.service;
  const realAct = service.act.bind(service);
  /** @type {(value?: unknown) => void} */
  let release = () => {};
  const paused = new Promise((resolve) => { release = resolve; });
  /** @type {string[]} */
  const sentAfterStop = [];
  let stopped = false;
  let first = true;
  service.act = async (/** @type {any} */ body) => {
    if (stopped) sentAfterStop.push(`${body.roleId}:${body.type}`);
    if (first) {
      first = false;
      await paused;
    }
    return realAct(body);
  };
  const ticking = fixture.autopilot.tick();
  await waitFor(() => !first);
  assert.equal(fixture.autopilot.stop(runId).state, "stopped");
  stopped = true;
  release();
  await ticking;
  await fixture.autopilot.tick();
  assert.deepEqual(sentAfterStop, [], "nothing is sent after the stop is confirmed");
  assert.equal(fixture.service.get(SHEET, CEDAR), null, "the second role was not queued");
  assert.equal(fixture.store.run(runId).state, "stopped", "the stopped run is not finished again");
  assert.equal(fixture.store.events(runId).filter((event) => event.code === "finished").length, 1);
});
