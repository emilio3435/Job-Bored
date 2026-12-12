/**
 * Sol round 2, autopilot-w2-train-B4: two Fresh moves through the real adapter (SOL-ROUND2.md, WAVE6.md section 3).
 * The page and its real modules come from tests/fixtures/w2-round2-page.mjs.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { emit, mountPage, settle } from "./fixtures/w2-round2-page.mjs";

/* ------------------------------ B4 ------------------------------ */

describe("Sol autopilot-w2-train-B4 · two Fresh moves in flight through the real adapter", () => {
  function twoFresh() {
    return [
      { status: "New", title: "Alpha Analyst", company: "Acme", link: "https://x.test/a", fitScore: 9, dateFoundRaw: "2023-11-14", _rawIndex: 0 },
      { status: "New", title: "Beta Builder", company: "Bolt", link: "https://x.test/b", fitScore: 8, dateFoundRaw: "2023-11-14", _rawIndex: 1 },
    ];
  }

  const card = (t, key) => t.q(`[data-region="dawn"] [data-lead-key="${key}"]`);
  const cardOf = (t, title) => t.qa('[data-region="dawn"] [data-lead-key]').find((n) => n.textContent.includes(title)) || null;
  const busyTitles = (t) => t.qa('[data-region="dawn"] article[data-lead-key][aria-busy="true"]').map((n) => (n.textContent.includes("Alpha") ? "A" : n.textContent.includes("Beta") ? "B" : "?"));

  /* Sol's case: A's move and B's move both sent from index 0, on either
     side of a reorder, through flowing-writes -> adapter -> planner. */
  async function twoInFlight(actionA = "start-research", actionB = "start-research") {
    const t = mountPage({ rows: twoFresh, bridge: true, adapter: true });
    const moves = [];
    t.document.addEventListener("jb:pipeline:move", (e) => moves.push({ ...e.detail }));
    const [a, b] = t.box.rows;
    card(t, 0).querySelector(`[data-lead-action="${actionA}"]`).click();
    t.flush();
    await settle(t);
    t.reorder([b, a]);
    t.repaint();
    assert.match(card(t, 0).textContent, /Beta Builder/);
    card(t, 0).querySelector(`[data-lead-action="${actionB}"]`).click();
    t.flush();
    await settle(t);
    assert.deepEqual(moves.map((m) => m.jobKey), [0, 0].map(String), "both moves were sent from index 0");
    assert.equal(t.cells.calls.length, 2, "both reached the planner's write");
    assert.ok(t.cells.calls[0].jobRef.job === a && t.cells.calls[1].jobRef.job === b, "each write is pinned to its role");
    return { t, a, b, moves };
  }

  it("should show A's failure on A and keep B busy until B's own success (Sol's reproduction)", async () => {
    const { t, a, b } = await twoInFlight();
    t.cells.answer(0, false);
    await settle(t);
    t.repaint();
    assert.deepEqual(busyTitles(t), ["B"], "B stays busy: its own save has not answered");
    assert.match(cardOf(t, "Alpha Analyst").textContent, /That did not save\. Nothing changed\./, "the failure shows on A");
    assert.doesNotMatch(cardOf(t, "Beta Builder").textContent, /did not save/);
    assert.ok(cardOf(t, "Beta Builder").querySelectorAll("button[disabled]").length > 0, "B's controls stay disabled");
    assert.equal(cardOf(t, "Alpha Analyst").querySelectorAll("button[disabled]").length, 0, "A's controls are back");
    t.cells.answer(1, true);
    await settle(t);
    t.repaint();
    assert.equal(b.status, "Researching", "B moved");
    assert.equal(a.status, "New", "A did not");
    assert.deepEqual(busyTitles(t), [], "nobody is left saving");
    assert.match(cardOf(t, "Alpha Analyst").textContent, /That did not save\. Nothing changed\./, "A still says why");
  });

  it("should free each card on its own answer when B succeeds first and A fails after", async () => {
    const { t, a, b } = await twoInFlight();
    t.cells.answer(1, true);
    await settle(t);
    t.repaint();
    assert.equal(b.status, "Researching");
    assert.deepEqual(busyTitles(t), ["A"], "A is still saving");
    t.cells.answer(0, false);
    await settle(t);
    t.repaint();
    assert.equal(a.status, "New");
    assert.deepEqual(busyTitles(t), []);
    assert.match(cardOf(t, "Alpha Analyst").textContent, /That did not save/);
  });

  it("should keep each result on its own card for Start researching then Pass, both succeeding", async () => {
    const { t, a, b } = await twoInFlight("start-research", "pass");
    t.cells.answer(0, true);
    await settle(t);
    t.repaint();
    assert.equal(a.status, "Researching");
    assert.equal(b.status, "New", "B's Pass has not landed");
    assert.deepEqual(busyTitles(t), ["B"]);
    t.cells.answer(1, true);
    await settle(t);
    t.repaint();
    assert.equal(b.status, "Passed");
    assert.deepEqual(busyTitles(t), []);
    assert.equal(t.document.body.textContent.includes("did not save"), false);
  });

  it("should echo the move's operation id from the adapter on success and on failure", async () => {
    const { t, moves } = await twoInFlight();
    const answers = [];
    for (const name of ["jb:write:succeeded", "jb:write:failed"]) {
      t.document.addEventListener(name, (e) => { if (e.detail.kind === "pipeline:move") answers.push({ ok: name.endsWith("succeeded"), opId: e.detail.opId, jobKey: String(e.detail.jobKey) }); });
    }
    assert.ok(moves[0].opId && moves[1].opId && moves[0].opId !== moves[1].opId);
    t.cells.answer(0, false);
    await settle(t);
    t.cells.answer(1, true);
    await settle(t);
    assert.deepEqual(answers, [
      { ok: false, opId: moves[0].opId, jobKey: "1" },
      { ok: true, opId: moves[1].opId, jobKey: "0" },
    ], "each answer names its operation and where its role sits now");
  });

  it("should ignore an answer with no or an unknown operation id", async () => {
    const { t } = await twoInFlight();
    emit(t, "jb:write:failed", { kind: "pipeline:move", jobKey: 0, originalJobKey: "0" });
    emit(t, "jb:write:succeeded", { kind: "pipeline:move", jobKey: 1, originalJobKey: "0", opId: "not-mine" });
    t.repaint();
    assert.deepEqual(busyTitles(t).sort(), ["A", "B"]);
    assert.equal(t.document.body.textContent.includes("did not save"), false);
    t.cells.answer(0, true);
    t.cells.answer(1, true);
    await settle(t);
    t.repaint();
    assert.deepEqual(busyTitles(t), []);
  });

  it("should name A, not B, in the failure toast after the reorder", async () => {
    const { t } = await twoInFlight();
    t.cells.answer(0, false);
    await settle(t);
    const said = t.toasts.join(" | ") + " " + t.document.getElementById("toastContainer").textContent;
    assert.match(said, /Alpha Analyst/);
    assert.doesNotMatch(said, /Beta Builder/);
  });

  it("should free A and keep B busy when A leaves the Pipeline before its answer", async () => {
    const { t, b } = await twoInFlight();
    t.reorder([b]);
    t.repaint();
    t.cells.answer(0, true);
    await settle(t);
    t.repaint();
    assert.deepEqual(busyTitles(t), ["B"], "B's own move is still out");
    t.cells.answer(1, true);
    await settle(t);
    t.repaint();
    assert.deepEqual(busyTitles(t), []);
    assert.equal(b.status, "Researching");
  });

  /* No planner host in the page: the adapter hands the move back and the
     bridge writes Status itself (its own fallback), through the ref. */
  it("should correlate by operation id on the bridge's own Status write too, A failing and B landing", async () => {
    const t = mountPage({ rows: twoFresh, bridge: true, adapter: true });
    t.w.JobBoredPipelineTransitionAdapter.host = null;
    const [a, b] = t.box.rows;
    card(t, 0).querySelector('[data-lead-action="start-research"]').click();
    t.flush();
    await settle(t);
    t.reorder([b, a]);
    t.repaint();
    card(t, 0).querySelector('[data-lead-action="pass"]').click();
    t.flush();
    await settle(t);
    const aPut = t.net.putIndex("Pipeline!M2");
    const bPut = t.net.putIndex("Pipeline!M3");
    assert.ok(aPut >= 0 && bPut >= 0, "each Status write went to its own role's row");
    t.net.fail(aPut);
    await settle(t);
    t.repaint();
    assert.deepEqual(busyTitles(t), ["B"]);
    assert.match(cardOf(t, "Alpha Analyst").textContent, /That did not save/);
    t.net.ok(bPut);
    await settle(t);
    t.repaint();
    assert.deepEqual(busyTitles(t), []);
    assert.equal(b.status, "Passed", "the bridge synced B's row, wherever it sits");
    assert.equal(a.status, "New");
    assert.match(cardOf(t, "Alpha Analyst").textContent, /That did not save/, "A still says why");
  });
});
