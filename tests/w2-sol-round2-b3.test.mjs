/**
 * Sol round 2, autopilot-w2-train-B3: two Snoozes through the real write bridge (SOL-ROUND2.md, WAVE6.md section 3).
 * The page and its real modules come from tests/fixtures/w2-round2-page.mjs.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { emit, mountPage, settle } from "./fixtures/w2-round2-page.mjs";

/* ------------------------------ B3 ------------------------------ */

describe("Sol autopilot-w2-train-B3 · two Snoozes in flight through the real write bridge", () => {
  /* A at Sheet row 2, B at Sheet row 3; both follow-ups are overdue on the
     fake clock (2023-11-14). */
  function twoApplied() {
    return [
      { status: "Applied", title: "Alpha Analyst", company: "Acme", link: "https://x.test/a", appliedDate: "2023-11-01", followUpDate: "2023-11-11", _rawIndex: 0 },
      { status: "Applied", title: "Beta Builder", company: "Bolt", link: "https://x.test/b", appliedDate: "2023-11-01", followUpDate: "2023-11-12", _rawIndex: 1 },
    ];
  }

  function writes(t) {
    const out = [];
    t.w.addEventListener("jb:role:writeback", (e) => out.push({ ...e.detail }));
    return out;
  }

  function presetAt(t, key) {
    return t.q(`[data-region="today"] [data-today-snooze="2"][data-today-key="${key}"]`);
  }

  function pickDate(t, key, iso) {
    const input = t.q(`[data-region="today"] [data-today-snooze-date="${key}"]`);
    assert.ok(input, `a date picker is drawn at ${key}`);
    input.value = iso;
    t.fire(input, "change");
    t.flush();
  }

  /* Sol's case: A's preset and B's custom date both sent under key 0, on
     either side of a reorder. */
  async function twoInFlight() {
    const t = mountPage({ rows: twoApplied, bridge: true });
    const sent = writes(t);
    const [a, b] = t.box.rows;
    presetAt(t, 0).click();
    t.flush();
    t.reorder([b, a]);
    t.repaint();
    pickDate(t, 0, "2023-11-20");
    await settle(t);
    assert.equal(sent.length, 2, "two snoozes are in flight");
    assert.deepEqual(sent.map((s) => s.jobKey), ["0", "0"], "both were sent under key 0");
    const aPut = t.net.putIndex("Pipeline!P2");
    const bPut = t.net.putIndex("Pipeline!P3");
    assert.ok(aPut >= 0 && bPut >= 0, "the bridge wrote A's row and B's row");
    return { t, a, b, aPut, bPut, sent };
  }

  function busy(t) {
    return t.qa('[data-region="today"] [aria-busy="true"]').map((n) => n.getAttribute("data-today-key"));
  }

  it("should show what the Sheet holds when B saves first and A fails (Sol's reproduction)", async () => {
    const { t, a, b, aPut, bPut } = await twoInFlight();
    t.net.ok(bPut);
    await settle(t);
    t.net.fail(aPut);
    await settle(t);
    t.repaint();
    assert.equal(a.followUpDate, "2023-11-11", "A's save failed: A keeps the date the Sheet still holds");
    assert.equal(b.followUpDate, "2023-11-20", "B's save landed: B shows its new date");
    assert.deepEqual(busy(t), [], "nothing is left saving");
  });

  it("should show what the Sheet holds when A fails first and B saves after", async () => {
    const { t, a, b, aPut, bPut } = await twoInFlight();
    t.net.fail(aPut);
    await settle(t);
    t.repaint();
    assert.equal(a.followUpDate, "2023-11-11");
    assert.deepEqual(busy(t), ["0"], "B, now first, is still saving until its own answer");
    t.net.ok(bPut);
    await settle(t);
    t.repaint();
    assert.equal(b.followUpDate, "2023-11-20");
    assert.equal(a.followUpDate, "2023-11-11");
    assert.deepEqual(busy(t), []);
  });

  it("should land both when both save, in the other order", async () => {
    const { t, a, b, aPut, bPut } = await twoInFlight();
    t.net.ok(aPut);
    await settle(t);
    t.repaint();
    assert.equal(a.followUpDate, "2023-11-16", "A took its preset date");
    assert.equal(b.followUpDate, "2023-11-12", "B is unchanged until its own answer");
    t.net.ok(bPut);
    await settle(t);
    assert.equal(b.followUpDate, "2023-11-20");
    assert.equal(a.followUpDate, "2023-11-16");
  });

  it("should carry an operation id and the drawn role's job ref on every write, echoed on every answer", async () => {
    const { t, a, b, aPut, bPut, sent } = await twoInFlight();
    const answers = [];
    for (const name of ["jb:write:succeeded", "jb:write:failed"]) {
      t.document.addEventListener(name, (e) => answers.push({ ok: name.endsWith("succeeded"), opId: e.detail.opId }));
    }
    assert.ok(sent.every((s) => typeof s.opId === "string" && s.opId), "each write has an operation id");
    assert.notEqual(sent[0].opId, sent[1].opId);
    assert.ok(sent[0].jobRef.job === a && sent[1].jobRef.job === b, "each write carries the role it was drawn for");
    t.net.ok(bPut);
    await settle(t);
    t.net.fail(aPut);
    await settle(t);
    assert.deepEqual(answers, [{ ok: true, opId: sent[1].opId }, { ok: false, opId: sent[0].opId }]);
  });

  it("should ignore an answer whose operation id it never sent, and one with none", async () => {
    const { t, a, b, aPut, bPut } = await twoInFlight();
    emit(t, "jb:write:succeeded", { jobKey: "0", kind: "followupAt" });
    emit(t, "jb:write:succeeded", { jobKey: "0", kind: "followupAt", opId: "someone-else:1" });
    emit(t, "jb:write:failed", { jobKey: "1", kind: "followupAt" });
    t.repaint();
    assert.equal(a.followUpDate, "2023-11-11");
    assert.equal(b.followUpDate, "2023-11-12");
    assert.deepEqual(busy(t).sort(), ["0", "1"], "both are still saving");
    t.net.ok(aPut);
    t.net.ok(bPut);
    await settle(t);
    t.repaint();
    assert.deepEqual(busy(t), []);
  });

  /* Train 4 (W1-S0): Done saves Last contact and Follow-up Date as ONE
     verified save of A's row, answered once per cell with the same
     operation id. A's card stays saving until both cells have answered. */
  async function doneThenSnooze() {
    const t = mountPage({ rows: twoApplied, bridge: true });
    const [a, b] = t.box.rows;
    t.q('[data-region="today"] [data-today-action="done"][data-today-key="0"]').click();
    t.flush();
    await settle(t);
    t.reorder([b, a]);
    t.repaint();
    pickDate(t, 0, "2023-11-20");
    await settle(t);
    const done = t.net.putIndex("Pipeline!A2:Z2");
    const bPut = t.net.putIndex("Pipeline!P3");
    assert.ok(done >= 0 && bPut >= 0, "Done wrote A's row in one save; the snooze wrote B's Follow-up Date");
    const cells = t.net.puts().find((x) => x.range === "Pipeline!A2:Z2").values;
    return { t, a, b, done, bPut, aHeard: cells[17], aNext: cells[15] };
  }

  it("should keep A's Done saving while B's snooze lands under the same key, then show neither of A's cells when its save fails", async () => {
    const { t, a, b, done, bPut } = await doneThenSnooze();
    t.net.ok(bPut);
    await settle(t);
    t.repaint();
    assert.equal(b.followUpDate, "2023-11-20");
    assert.equal(a.followUpDate, "2023-11-11", "A's follow-up has not landed yet");
    assert.deepEqual(busy(t), ["1"], "A, now second, is still saving");
    t.net.fail(done);
    await settle(t);
    t.repaint();
    assert.equal(a.followUpDate, "2023-11-11", "A's save failed: A keeps the date the Sheet still holds");
    assert.equal(a.lastHeardFrom == null || a.lastHeardFrom === "", true, "and no Last contact");
    assert.equal(b.followUpDate, "2023-11-20");
    assert.deepEqual(busy(t), []);
  });

  it("should apply both of A's cells when its Done lands first, with B's snooze still in flight", async () => {
    const { t, a, b, done, bPut, aHeard, aNext } = await doneThenSnooze();
    t.net.ok(done);
    await settle(t);
    t.repaint();
    assert.equal(a.followUpDate, aNext, "A's follow-up landed");
    assert.equal(a.lastHeardFrom, aHeard, "and its Last contact");
    assert.equal(b.followUpDate, "2023-11-12", "B is unchanged until its own answer");
    assert.deepEqual(busy(t), ["0"], "B, now first, is still saving");
    t.net.ok(bPut);
    await settle(t);
    t.repaint();
    assert.equal(b.followUpDate, "2023-11-20");
    assert.deepEqual(busy(t), []);
  });

  it("should not write the answer onto another Sheet's row when the Sheet changes before it lands", async () => {
    const t = mountPage({ rows: twoApplied, bridge: true });
    presetAt(t, 0).click();
    t.flush();
    await settle(t);
    const put = t.net.putIndex("Pipeline!P2");
    /* Another Sheet opens: same indexes, other roles. */
    const other = [
      { status: "Applied", title: "Gamma Grower", company: "Garnet", link: "https://y.test/g", appliedDate: "2023-11-01", followUpDate: "2023-11-10", _rawIndex: 0 },
    ];
    t.box.sheet = "sheet-2";
    t.box.rows = other;
    t.repaint();
    t.net.ok(put);
    await settle(t);
    t.repaint();
    assert.equal(other[0].followUpDate, "2023-11-10", "the second Sheet's row keeps its date");
    assert.deepEqual(busy(t), [], "and is not drawn as saving");
  });

  it("should refuse the write in the bridge when the drawn role left the Sheet before the bridge ran", async () => {
    const t = mountPage({ rows: twoApplied, bridge: true });
    const [, b] = t.box.rows;
    const failed = [];
    t.document.addEventListener("jb:write:failed", (e) => failed.push(e.detail.opId));
    /* A writer that answers later than Today aims: the row is gone by then. */
    const ref = t.w.JobBoredApp.sheetsWrite.jobRefAt(0);
    t.reorder([b]);
    t.w.dispatchEvent(new t.w.CustomEvent("jb:role:writeback", { detail: { jobKey: "0", jobRef: ref, field: "followupAt", value: "2023-11-30", opId: "probe:1" } }));
    await settle(t);
    assert.deepEqual(t.net.puts(), [], "nothing was written to B's row");
    assert.deepEqual(failed, ["probe:1"]);
    assert.equal(b.followUpDate, "2023-11-12");
  });
});

