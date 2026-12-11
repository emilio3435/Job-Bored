/* W1-SRV-A: the unattended run against a real workflow service in a temp folder with fake operations. Operation
   calls are counted to prove a restart, a second request or a second night repeats nothing it finished. */
import assert from "node:assert/strict";
import test from "node:test";
import { nightKey, normalizeSettings } from "../server/autopilot-plan.mjs";
import { CEDAR, GROWTH, HARBOR, SHEET, fakeOperations, never, row, runToEnd, setupRun, waitFor } from "./autopilot-fixtures.mjs";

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
  const answer = fixture.autopilot.start({ trigger: "manual", sheetId: SHEET });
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
  const first = fixture.autopilot.start({ trigger: "manual", sheetId: SHEET });
  const second = fixture.autopilot.start({ trigger: "manual", sheetId: SHEET });
  assert.equal(second.status, 200);
  assert.equal(second.body.run.id, first.body.run.id);
});

test("nightly: off until turned on; one run per night; an older night is refused", async (t) => {
  const clock = manualClock(new Date(2026, 11, 11, 3, 0));
  const fixture = await setupRun(t, { clock });
  sendRows(fixture, [row(GROWTH)], clock());
  const slotKey = nightKey(clock(), 2);
  assert.deepEqual(fixture.autopilot.start({ trigger: "nightly", slotKey }).body.skipped, "off");
  assert.equal(fixture.store.runs(5).length, 0, "a night is not claimed while nightly work is off");
  turnOn(fixture);
  const first = fixture.autopilot.start({ trigger: "nightly", slotKey });
  assert.equal(first.status, 201);
  assert.equal(first.body.run.id, slotKey);
  const again = fixture.autopilot.start({ trigger: "nightly", slotKey });
  assert.equal(again.status, 200);
  assert.equal(again.body.run.id, slotKey);
  await runToEnd(fixture, slotKey);
  assert.equal(fixture.autopilot.start({ trigger: "nightly", slotKey }).body.run.id, slotKey, "after it finished, the same night is still the same run");
  assert.equal(fixture.store.runs(5).length, 1);
  assert.equal(fixture.operations.count(GROWTH), 1);
  const older = fixture.autopilot.start({ trigger: "nightly", slotKey: "night-2026-12-10" });
  assert.equal(older.body.skipped, "older_night");
  assert.throws(() => fixture.autopilot.start({ trigger: "nightly", slotKey: "tonight" }), { code: "autopilot_bad_night" });
});

test("closing mid-run and opening again finishes the run; completed research is not repeated and interrupted research is replayed at most once", async (t) => {
  const clock = manualClock(new Date(2026, 11, 11, 3, 0));
  const operations = fakeOperations();
  operations.researchFor.set(GROWTH, () => never());
  const fixture = await setupRun(t, { clock, operations });
  turnOn(fixture);
  sendRows(fixture, [row(GROWTH, { fitScore: 9 }), row(CEDAR, { fitScore: 8 })], clock());
  const slotKey = nightKey(clock(), 2);
  fixture.autopilot.start({ trigger: "nightly", slotKey });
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
  fixture.autopilot.start({ trigger: "nightly", slotKey: nightKey(clock(), 2) });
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
    const answer = fixture.autopilot.start({ trigger: "nightly", slotKey });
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
  assert.equal(fixture.autopilot.start({ trigger: "manual", sheetId: SHEET }).body.skipped, "no_rows");
  sendRows(fixture, [row(GROWTH)], clock());
  clock.advance(73 * HOUR);
  const answer = fixture.autopilot.start({ trigger: "manual", sheetId: SHEET });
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
  const runId = fixture.autopilot.start({ trigger: "manual", sheetId: SHEET }).body.run.id;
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
  const runId = fixture.autopilot.start({ trigger: "manual", sheetId: SHEET }).body.run.id;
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
  const runId = fixture.autopilot.start({ trigger: "manual", sheetId: SHEET }).body.run.id;
  await runToEnd(fixture, runId);
  assert.equal(fixture.service.get(SHEET, GROWTH), null);
  assert.equal(fixture.operations.count(GROWTH), 0);
});
