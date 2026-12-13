/**
 * Sol round 2, autopilot-w2-train-B1: sign-out ends the inbox session (SOL-ROUND2.md, WAVE6.md section 3).
 * The page and its real modules come from tests/fixtures/w2-round2-page.mjs.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createInboxProvider, inboxItem } from "./fixtures/inbox-provider.mjs";
import { emit, mountPage, settle } from "./fixtures/w2-round2-page.mjs";

/* ------------------------------ B1 ------------------------------ */

describe("Sol autopilot-w2-train-B1 · sign-out ends the inbox session on the page", () => {
  const ROLE = "Private Repro Role";
  const COMPANY = "Private Repro Company";
  const PRIVATE = [ROLE, COMPANY, "Second Secret Title", "Hush Holdings"];

  function privateRows() {
    return [
      { status: "Researching", title: ROLE, company: COMPANY, link: "https://x.test/private", _rawIndex: 0 },
      { status: "New", title: "Second Secret Title", company: "Hush Holdings", link: "https://x.test/second", fitScore: 8, _rawIndex: 1 },
    ];
  }

  /* What Sol's probe held: one prepared item and a run whose summary
     names the role, in a provider that keeps both until told otherwise. */
  function retainingProvider({ withReset = true } = {}) {
    const inbox = createInboxProvider({
      items: [inboxItem({ id: "app", roleId: "posting:https://x.test/private", title: ROLE, company: COMPANY })],
      lastRun: { status: "failed", message: `Could not draft ${ROLE} at ${COMPANY}`, found: 2, researched: 1, drafted: 0 },
    });
    const resets = [];
    if (withReset) inbox.provider.reset = () => { resets.push(1); };
    return { inbox, resets };
  }

  function leaks(t) {
    const out = [];
    const text = t.document.body.textContent;
    for (const s of PRIVATE) if (text.includes(s)) out.push(`document: ${s}`);
    for (const [k, v] of t.storage.dump()) for (const s of PRIVATE) if (v.includes(s) || k.includes(s)) out.push(`localStorage ${k}: ${s}`);
    return out;
  }

  function signedIn(opts) {
    const { inbox, resets } = retainingProvider(opts);
    const t = mountPage({ rows: privateRows, inbox, auth: true });
    t.w.JobBoredApp.auth.setAccessToken("test-token-not-real");
    t.repaint();
    return { t, inbox, resets };
  }

  /* W1's run controls draw their own markup (the run log among it) into
     the slot the page lends them, found by selector each time. */
  function drawControls(t, text) {
    const slot = t.q('[data-morning-slot="inbox-controls"]');
    if (slot) slot.innerHTML = `<p class="jb-inbox-controls__log">${text}</p>`;
    return !!slot;
  }

  it("should draw the role in Ready while signed in (the fixture is real)", () => {
    const { t } = signedIn();
    assert.match(t.q('[data-morning-section="ready"]').textContent, new RegExp(ROLE));
    assert.equal(drawControls(t, `Log: drafted ${ROLE}`), true, "the page lends the run controls a slot");
    assert.ok(leaks(t).length > 0);
  });

  it("should reset the provider and draw no role text when a late jb:inbox:changed arrives after sign-out (Sol's probe)", () => {
    const { t, inbox, resets } = signedIn();
    drawControls(t, `Log: drafted ${ROLE}`);
    t.w.JobBoredApp.auth.signOut();
    t.flush();
    assert.equal(t.box.rows.length, 0, "sign-out emptied the Pipeline");
    assert.equal(inbox.provider.getState().items.length, 1, "the provider still holds the item (it ignored reset)");
    assert.equal(resets.length, 1, "the page asked the provider to reset");
    /* The late event from the ended session. */
    inbox.setItems(inbox.provider.getState().items, t.document);
    t.flush();
    assert.deepEqual(leaks(t), []);
    assert.equal(t.q('[data-morning-section="ready"]'), null, "no Ready section is drawn while signed out");
    assert.equal(t.q('[data-morning-slot="inbox-controls"]'), null, "the run controls have no place in the page while signed out");
  });

  it("should draw nothing from a provider that has no reset() either, through every refresh signal", () => {
    const { t, inbox } = signedIn({ withReset: false });
    t.w.JobBoredApp.auth.signOut();
    t.flush();
    for (const name of ["jb:inbox:changed", "jb:workflow:changed", "jb:write:succeeded", "jb:brief:rendered", "jb:pipeline:rendered"]) {
      emit(t, name, {});
    }
    inbox.setStatus("ready", { lastRun: { status: "running", found: 3, researched: 2, drafted: 1 } }, t.document);
    t.flush();
    assert.deepEqual(leaks(t), []);
    assert.equal(/overnight run|Last night/i.test(t.document.body.textContent), false, "no run summary is drawn");
    assert.deepEqual({ ...t.w.JobBoredMorning.readyKeys() }, {}, "Today and the Brief are told the inbox holds nothing");
    assert.deepEqual({ ...t.w.JobBoredMorning.inboxCounts({ skipped: true }) }, { application: 0, "follow-up": 0, "let-go": 0 });
  });

  it("should drop an act() answer from the ended session, even after the next sign-in", async () => {
    const { t, inbox } = signedIn();
    t.q('[data-morning-action="skip"][data-morning-item="app"]').click();
    t.flush();
    t.w.JobBoredApp.auth.signOut();
    t.flush();
    /* Signed in again, as the same or another person, with new rows. */
    t.w.JobBoredApp.auth.setAccessToken("test-token-not-real-2");
    t.box.rows = privateRows();
    t.repaint();
    const before = t.announced.length;
    inbox.answer(0, { ok: true, message: `Skipped ${ROLE} at ${COMPANY}.` });
    await settle(t);
    assert.deepEqual(t.announced.slice(before), [], "the old session's answer is not announced");
    assert.equal(t.q('[data-morning-item="app"] [data-morning-status]')?.textContent.includes("Skipped") || false, false, "nor drawn on the new session's card");
    assert.equal(t.q('[data-morning-action="skip"][data-morning-item="app"]').disabled, false, "the new session's card is not left saving");
  });

  it("should drop a Try again that answers after sign-out, and leave the next session's Try again usable", async () => {
    const { t, inbox } = signedIn();
    let finish = null;
    inbox.provider.refresh = () => new Promise((resolve) => { finish = resolve; });
    inbox.setStatus("failed", { reason: `Couldn't load what's ready for ${ROLE}.` }, t.document);
    t.flush();
    t.q('[data-morning-action="inbox-retry"]').click();
    t.flush();
    assert.equal(t.q('[data-morning-action="inbox-retry"]').disabled, true, "Try again is in flight");
    t.w.JobBoredApp.auth.signOut();
    t.flush();
    finish();
    await settle(t);
    assert.deepEqual(leaks(t), [], "the failed run's reason is not drawn while signed out");
    t.w.JobBoredApp.auth.setAccessToken("test-token-not-real-2");
    t.box.rows = privateRows();
    t.repaint();
    const retry = t.q('[data-morning-action="inbox-retry"]');
    assert.ok(retry, "the next session shows Try again for the failed inbox");
    assert.equal(retry.disabled, false, "and it is not stuck on the ended session's attempt");
  });

  it("should ask a provider that only has clearPrivateState() (W1's name) to forget the session", () => {
    const { inbox } = retainingProvider({ withReset: false });
    const cleared = [];
    inbox.provider.clearPrivateState = () => cleared.push(1);
    const t = mountPage({ rows: privateRows, inbox, auth: true });
    t.w.JobBoredApp.auth.setAccessToken("test-token-not-real");
    t.repaint();
    t.w.JobBoredApp.auth.signOut();
    t.flush();
    /* On train 4 auth-session.js also asks the inbox to forget at sign-out,
       so the provider hears it from both; forgetting twice is harmless. */
    assert.ok(cleared.length >= 1, "the provider was asked to forget the session");
    inbox.setItems(inbox.provider.getState().items, t.document);
    t.flush();
    assert.deepEqual(leaks(t), []);
  });

  it("should draw the inbox again after the next sign-in", () => {
    const { t, inbox } = signedIn();
    t.w.JobBoredApp.auth.signOut();
    t.flush();
    inbox.setItems(inbox.provider.getState().items, t.document);
    t.flush();
    assert.deepEqual(leaks(t), []);
    t.w.JobBoredApp.auth.setAccessToken("test-token-not-real-2");
    t.box.rows = privateRows();
    t.repaint();
    assert.match(t.q('[data-morning-section="ready"]').textContent, new RegExp(ROLE), "the new session draws its inbox");
    assert.ok(t.q('[data-morning-slot="inbox-controls"]'), "and lends the run controls a fresh slot");
    assert.equal(t.q('[data-morning-slot="inbox-controls"]').textContent, "", "with nothing the ended session drew in it");
  });
});

