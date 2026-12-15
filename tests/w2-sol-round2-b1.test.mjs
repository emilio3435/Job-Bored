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
    /* UX Today take A: the slot lives in Settings, which stays in the page;
       signed out it holds nothing, and Today lends none. */
    assert.equal(t.q('[data-region="morning"] [data-morning-slot="inbox-controls"]'), null, "Today lends the run controls no slot");
    assert.deepEqual(t.qa('[data-morning-slot="inbox-controls"]').map((s) => s.innerHTML), [""], "the Settings slot is empty while signed out");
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

  /* UX Today take A: the run controls draw into Settings > Overnight
     preparation, a slot that stays in the document signed out. The real
     inbox-controls.js, over a provider that keeps its run and log. */
  function withRuns(inbox) {
    let nightly = true;
    inbox.provider.runs = {
      available: () => true,
      unavailableReason: () => "",
      prepareNow: async () => ({ ok: true, message: `Preparing ${ROLE}.` }),
      getRunLog: async () => ({ ok: true, run: {}, events: [{ at: "2026-12-13T03:00:00.000Z", message: `Drafted ${ROLE} at ${COMPANY}` }] }),
      getSettings: async () => ({ ok: true, settings: { nightly } }),
      setNightly: async (on) => { nightly = on; return { ok: true, settings: { nightly } }; },
    };
    return inbox;
  }

  async function signedInWithControls(opts) {
    const { inbox, resets } = retainingProvider(opts);
    withRuns(inbox);
    const t = mountPage({ rows: privateRows, inbox, auth: true, controls: true });
    t.w.JobBoredApp.auth.setAccessToken("test-token-not-real");
    t.repaint();
    await settle(t);
    t.w.JobBoredInboxControls.render();
    t.q('[data-morning-slot="inbox-controls"] [data-inbox-log-toggle]').click();
    await settle(t);
    return { t, inbox, resets };
  }

  const settingsSlot = (t) => t.q('#settings-panel-overnight [data-morning-slot="inbox-controls"]');

  for (const withReset of [true, false]) {
    it(`should leave the Settings run-controls slot empty when a late jb:inbox:changed arrives after sign-out (provider ${withReset ? "with" : "without"} reset)`, async () => {
      const { t, inbox } = await signedInWithControls({ withReset });
      const slot = settingsSlot(t);
      assert.match(slot.textContent, new RegExp(ROLE), "signed in, the slot shows the run and its log (the fixture is real)");
      assert.equal(t.q("[data-overnight-signed-out]").hasAttribute("hidden"), true);
      t.w.JobBoredApp.auth.signOut();
      t.flush();
      /* The late events from the ended session; the provider still holds its run. */
      inbox.setItems(inbox.provider.getState().items, t.document);
      for (const name of ["jb:inbox:changed", "jb:data:loaded", "jb:brief:rendered", "jb:morning:rendered", "jb:owner:changed"]) emit(t, name, {});
      t.w.JobBoredInboxControls.render();
      await settle(t);
      assert.equal(settingsSlot(t).innerHTML, "", "nothing is drawn into the slot: no run, log, note or switch");
      assert.deepEqual(leaks(t), []);
      assert.equal(t.q("[data-overnight-signed-out]").hasAttribute("hidden"), false, "the section says to sign in");
      const st = t.w.JobBoredInboxControls.status();
      assert.deepEqual({ lastRunLine: st.lastRunLine, nightly: st.nightly, available: st.available }, { lastRunLine: "", nightly: null, available: false });
    });
  }

  it("should drop a run-controls answer that lands after sign-out", async () => {
    const { t, inbox } = await signedInWithControls();
    let land = null;
    inbox.provider.runs.prepareNow = () => new Promise((resolve) => { land = resolve; });
    t.q('[data-morning-slot="inbox-controls"] [data-inbox-prepare-now]').click();
    t.flush();
    t.w.JobBoredApp.auth.signOut();
    t.flush();
    land({ ok: true, message: `Prepared ${ROLE} at ${COMPANY}.` });
    await settle(t);
    t.w.JobBoredInboxControls.render();
    assert.equal(settingsSlot(t).innerHTML, "");
    assert.deepEqual(leaks(t), []);
  });

  it("should draw the Settings slot fresh at the next sign-in, with nothing from the ended session, and keep focus in it", async () => {
    const { t, inbox } = await signedInWithControls();
    t.w.JobBoredApp.auth.signOut();
    t.flush();
    inbox.setItems(inbox.provider.getState().items, t.document);
    t.flush();
    /* The next session's provider has no run yet. */
    inbox.setStatus("ready", { lastRun: null }, t.document);
    t.w.JobBoredApp.auth.setAccessToken("test-token-not-real-2");
    t.box.rows = privateRows();
    t.repaint();
    t.w.JobBoredInboxControls.render();
    await settle(t);
    const slot = settingsSlot(t);
    assert.ok(slot.querySelector("[data-inbox-prepare-now]"), "the new session's controls are drawn");
    assert.equal(slot.querySelector("[data-inbox-log-list], .jb-inbox-controls__log-list"), null, "the ended session's open log is not");
    assert.doesNotMatch(slot.textContent, new RegExp(ROLE), "nor its run");
    assert.equal(t.q("[data-overnight-signed-out]").hasAttribute("hidden"), true);
    /* Settings open on Overnight preparation, as the owner would have it. */
    t.q("#settingsModal").removeAttribute("hidden");
    t.q("#settings-panel-overnight").removeAttribute("hidden");
    const prepare = slot.querySelector("[data-inbox-prepare-now]");
    prepare.focus();
    assert.equal(t.document.activeElement, prepare);
    t.w.JobBoredInboxControls.render();
    inbox.setStatus("ready", { lastRun: { status: "ok", found: 1, researched: 1, drafted: 1 } }, t.document);
    await settle(t);
    assert.equal(t.document.activeElement.hasAttribute("data-inbox-prepare-now"), true, "focus stays on Prepare now across a redraw");
  });

  it("should carry no state from the ended session on Today's Overnight chip while signed out", async () => {
    const { t, inbox } = await signedInWithControls();
    assert.match(t.q("[data-morning-overnight]").getAttribute("aria-label"), /Overnight settings: (On|Off)/, "signed in, the chip says the switch");
    t.w.JobBoredApp.auth.signOut();
    t.flush();
    inbox.setItems(inbox.provider.getState().items, t.document);
    emit(t, "jb:inbox:controls", {});
    /* Rows on the page again before anyone has signed in (a cached board,
       a late load): the page draws, the chip must not say the old switch. */
    t.box.rows = privateRows();
    t.repaint();
    await settle(t);
    const st = t.w.JobBoredInboxControls.status();
    assert.deepEqual({ nightly: st.nightly, lastRunLine: st.lastRunLine, running: st.running }, { nightly: null, lastRunLine: "", running: false },
      "what the chip reads holds nothing from the ended session");
    const chips = t.qa("[data-morning-overnight]");
    assert.deepEqual(chips.map((c) => c.textContent), [], "no chip, so no On, Off, Working or last run");
    assert.equal(t.document.getElementById("ms-night-pop"), null);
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


/* ------------------------- ux-today-B1 -------------------------- */

/* Review round 1 of UX Today take A, ux-today-B1: a Sheet "Put back" that
   answers after the session that started it ended. The real writer
   (sheets-writeback.js), the real run controls (inbox-controls.js) and the
   real auth cleanup; only the Sheets network, the account records and
   Google are fakes. */
describe("ux-today-B1 · a Put back answer from an ended session stays silent in the next one", () => {
  const COMPANY = "Example A";
  const TITLE = "Fixture A";
  const PRIOR = "Prior Contact Example";
  const WRONG = "Wrong Contact Example";
  const PRIVATE = [COMPANY, TITLE, PRIOR, WRONG];

  function rows() {
    return [
      { status: "Researching", title: TITLE, company: COMPANY, link: "https://x.test/example-a", contact: WRONG, _rawIndex: 0 },
      { status: "New", title: "Fixture B", company: "Example B", link: "https://x.test/example-b", _rawIndex: 1 },
    ];
  }

  /* A save of this session that landed on Example A's row (row 2). */
  function incident() {
    return {
      id: "wi-example", at: "2026-12-13T09:00:00.000Z", sheetId: "sheet-1", valueInputOption: "USER_ENTERED",
      intended: { title: "Fixture B", company: "Example B" },
      landed: { row: 2, title: TITLE, company: COMPANY, link: "https://x.test/example-a" },
      cells: [{ column: "L", wrote: WRONG, shown: WRONG, lastSeen: PRIOR }],
      before: { L: PRIOR }, beforeExact: true, canPutBack: true, status: "open",
    };
  }

  function mount() {
    const inbox = createInboxProvider({ items: [] });
    inbox.provider.runs = {
      available: () => true,
      unavailableReason: () => "",
      prepareNow: async () => ({ ok: true }),
      getRunLog: async () => ({ ok: true, run: {}, events: [] }),
      getSettings: async () => ({ ok: true, settings: { nightly: false } }),
      setNightly: async (on) => ({ ok: true, settings: { nightly: on } }),
    };
    const t = mountPage({ rows, inbox, auth: true, bridge: true, controls: true });
    /* owner-records.js, reduced to what the writer asks of it. */
    t.w.JobBoredOwner = {
      read: (key, store) => { const v = store.getItem(key); return v ? JSON.parse(v) : null; },
      write: (key, value, store) => store.setItem(key, JSON.stringify(value)),
    };
    t.storage.setItem("jobBored:writeIncident:v1", JSON.stringify({ incidents: [incident()] }));
    t.w.JobBoredApp.auth.setAccessToken("test-token-not-real");
    t.repaint();
    return { t, inbox };
  }

  const slot = (t) => t.q('#settings-panel-overnight [data-morning-slot="inbox-controls"]');
  const leaks = (text) => PRIVATE.filter((s) => text.includes(s));

  it("should put the row back and say so while the session is live (the fixture is real)", async () => {
    const { t } = mount();
    t.w.JobBoredInboxControls.render();
    await settle(t);
    t.q('[data-inbox-incident-put-back="wi-example"]').click();
    await settle(t);
    const write = t.net.calls.findIndex((c) => c.method === "POST");
    assert.ok(write >= 0, "Put back sent its write");
    t.net.ok(write);
    await settle(t);
    t.w.JobBoredInboxControls.render();
    assert.match(slot(t).querySelector("[data-inbox-note]").textContent, /Put back/);
    assert.ok(t.toasts.some((m) => m.includes(`Put back row 2 (${COMPANY}`)), "the writer's toast names the row");
  });

  for (const outcome of ["restored", "not exactly"]) {
    it(`should draw no note and show no toast when the answer (${outcome}) lands after sign-out and the next sign-in`, async () => {
      const { t } = mount();
      t.w.JobBoredInboxControls.render();
      await settle(t);
      t.q('[data-inbox-incident-put-back="wi-example"]').click();
      await settle(t);
      const write = t.net.calls.findIndex((c) => c.method === "POST");
      assert.ok(write >= 0, "Put back sent its write");
      /* The session ends; a second synthetic account signs in. */
      t.w.JobBoredApp.auth.signOut();
      t.box.token = "";
      t.flush();
      t.w.JobBoredInboxControls.render();
      t.w.JobBoredApp.auth.setAccessToken("test-token-not-real-2");
      t.box.token = "test-token-not-real-2";
      t.box.rows = rows();
      t.repaint();
      t.w.JobBoredInboxControls.render();
      await settle(t);
      const toastsBefore = t.toasts.length;
      /* The pending response from the ended session lands now. */
      if (outcome === "restored") {
        t.net.ok(write);
      } else {
        /* Google re-read the typed value: the row shows something else. */
        const c = t.net.calls[write];
        c.resolve({ ok: true, status: 200, json: async () => ({
          responses: c.body.data.map((d) => {
            const cells = new Array(26).fill("");
            cells[1] = TITLE; cells[2] = COMPANY; cells[4] = "https://x.test/example-a"; cells[11] = PRIOR.toUpperCase();
            return { updatedData: { range: d.range, values: [cells] } };
          }),
        }) });
      }
      await settle(t);
      t.w.JobBoredInboxControls.render();
      await settle(t);
      const note = slot(t).querySelector("[data-inbox-note]");
      assert.equal(note ? note.textContent : "", "", "the next session's panel shows no note from the ended one");
      assert.deepEqual(t.toasts.slice(toastsBefore), [], "and the writer shows no toast");
      assert.deepEqual(leaks(slot(t).textContent), []);
    });
  }
});

/* ------------------------- ux-today-B2 -------------------------- */

/* Review round 1 of UX Today take A, ux-today-B2: Today speaks company names
   through jb-a11y.js's document-level live regions. With the real jb-a11y.js
   and the real auth cleanup, the ended session's sentence must be gone from
   the regions (and from the module's cache) once the session ends, while
   the notice that belongs to the ending itself is still heard. */
describe("ux-today-B2 · the screen-reader live regions forget the ended session", () => {
  const PRIVATE = ["Example A", "Example B", "Fixture A", "Fixture B"];

  function mount() {
    const inbox = createInboxProvider({
      items: [
        inboxItem({ id: "a", roleId: "posting:https://x.test/example-a", title: "Fixture A", company: "Example A" }),
        inboxItem({ id: "b", roleId: "posting:https://x.test/example-b", title: "Fixture B", company: "Example B" }),
      ],
    });
    const rows = () => [
      { status: "New", title: "Fixture A", company: "Example A", link: "https://x.test/example-a", _rawIndex: 0 },
      { status: "New", title: "Fixture B", company: "Example B", link: "https://x.test/example-b", _rawIndex: 1 },
    ];
    const t = mountPage({ rows, inbox, auth: true, a11y: true });
    t.w.JobBoredApp.auth.setAccessToken("test-token-not-real");
    t.repaint();
    return { t, inbox };
  }

  const regions = (t) => t.qa("[data-jb-a11y-live]").map((n) => n.textContent).join(" | ");
  const leaks = (text) => PRIVATE.filter((s) => text.includes(s));

  async function approveFirst(t, inbox) {
    t.q('[data-morning-action="approve"][data-morning-item="a"]').click();
    t.flush();
    inbox.answer(0, { ok: true });
    await settle(t);
  }

  it("should speak the company names while signed in (the fixture is real)", async () => {
    const { t, inbox } = mount();
    await approveFirst(t, inbox);
    assert.match(regions(t), /Example A: .*Next: Example B\./);
  });

  it("should clear the regions at sign-out and still say Signed out", async () => {
    const { t, inbox } = mount();
    await approveFirst(t, inbox);
    t.w.JobBoredApp.auth.signOut();
    t.flush();
    assert.deepEqual(leaks(regions(t)), [], "no company name stays in a live region");
    assert.match(regions(t), /Signed out/, "the sign-out notice is announced after the clear");
  });

  it("should clear the regions when the session expires and still say Session expired", async () => {
    const { t, inbox } = mount();
    await approveFirst(t, inbox);
    /* The expiry check's own order (auth-session.js scheduleTokenExpiryCheck). */
    t.w.JobBoredApp.auth.clearSessionAuthState();
    t.w.JobBoredApp.auth.showToast("Session expired — please sign in again", "error", true);
    t.flush();
    assert.deepEqual(leaks(regions(t)), []);
    assert.match(regions(t), /Session expired — please sign in again/);
  });

  it("should empty the regions on the auth cleanup alone and forget the cached sentence", async () => {
    const { t } = mount();
    const said = "Example A: Approved. Next: Example B.";
    t.w.JobBoredA11y.live.announce(said);
    /* The auth cleanup alone (a 401 ends the session this way), with no notice of its own in between. */
    t.w.JobBoredApp.auth.clearSessionAuthState();
    t.flush();
    assert.equal(regions(t).replace(/[ |]/g, ""), "", "the cleanup leaves the regions empty");
    t.w.JobBoredA11y.live.announce(said);
    assert.match(regions(t), /Example A: Approved/, "an identical sentence inside the debounce window is not swallowed by the ended session's cache");
  });
});
