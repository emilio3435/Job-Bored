/* autopilot-w1-train-S2: the Mac app's timer and the API name the night the same way on both daylight-saving
   nights, so an API restart in the repeated autumn hour does not close a run that still belongs to tonight. */
process.env.TZ = "America/Chicago";

import assert from "node:assert/strict";
import test from "node:test";
import { nightKeyFor } from "../desktop/autopilot-timer.mjs";
import { nightKey, normalizeSettings } from "../server/autopilot-plan.mjs";
import { GROWTH, SHEET, fakeOperations, never, row, setupRun } from "./autopilot-fixtures.mjs";

/* 2026-11-01: 01:00-01:59 happens twice in Chicago. The second 01:30 is 07:30 UTC. */
const SECOND_0130 = new Date("2026-11-01T07:30:00Z");
const FIRST_0130 = new Date("2026-11-01T06:30:00Z");
/* 2026-03-08: 02:00-02:59 does not exist; 03:00 CDT is 08:00 UTC. */
const SPRING_0300 = new Date("2026-03-08T08:00:00Z");
const SPRING_0159 = new Date("2026-03-08T07:59:00Z");

test("autopilot-w1-train-S2: the API's night key equals the timer's on both daylight-saving nights", () => {
  for (const at of [SECOND_0130, FIRST_0130, SPRING_0300, SPRING_0159, new Date(2026, 11, 11, 1, 59), new Date(2026, 11, 11, 2, 0)]) {
    for (const hour of [0, 1, 2, 3, 5, 23]) {
      assert.equal(nightKey(at, hour), nightKeyFor(at, hour), `${at.toISOString()} hour ${hour}`);
    }
  }
  assert.equal(nightKey(SECOND_0130, 2), "night-2026-10-31", "the repeated hour stays in the previous night");
});

test("autopilot-w1-train-S2: a restart in the repeated autumn hour keeps tonight's run", async (t) => {
  let now = new Date("2026-10-31T08:00:00Z"); // 03:00 CDT, Saturday 31 October
  const operations = fakeOperations();
  operations.researchFor.set(GROWTH, () => never());
  const fixture = await setupRun(t, { clock: () => now, operations });
  fixture.store.saveSettings(normalizeSettings({ nightly: true }, fixture.store.settings()));
  fixture.store.replaceCandidates(SHEET, [row(GROWTH, { fitScore: 9 })], now.toISOString());
  const slotKey = nightKeyFor(now, 2);
  assert.equal(slotKey, "night-2026-10-31");
  assert.equal((await fixture.autopilot.start({ trigger: "nightly", slotKey })).status, 201);
  await fixture.autopilot.tick();
  now = SECOND_0130;
  fixture.reopen();
  assert.equal(fixture.store.run(slotKey).state, "running", "the run is still tonight's, so it is not closed");
  assert.equal(fixture.autopilot.active()?.id, slotKey);
});
