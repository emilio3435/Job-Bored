/**
 * UX Today, take A: "Ready for your approval" as one decision on a stage,
 * with the rest queued beside it; the overnight controls moved to Settings.
 *
 * Pins:
 *   - the stage state machine (open, current, done, skipped, advance) in
 *     morning-data.js, and the page following it (morning.js);
 *   - the effect sentence rule: an approve button is described by the
 *     item's own approveEffect, whole, before a tap commits;
 *   - the no-approve rule: no approveEffect, or sends !== false, no approve;
 *   - an item still being written offers Skip only;
 *   - the Overnight chip (a status and a door to Settings);
 *   - Settings > Overnight preparation (the run controls' new home).
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { createBoardEnv } from "./holes-board-dom.mjs";
import { createInboxProvider, inboxItem } from "./fixtures/inbox-provider.mjs";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (name) => readFileSync(join(repoRoot, name), "utf8");
const plain = (v) => JSON.parse(JSON.stringify(v));

const REGIONS = '<section data-region="morning" id="region-morning" aria-label="This morning"></section>' +
  '<section data-region="today" id="region-today" aria-label="Today"></section>' +
  '<section data-region="dawn" id="region-dawn" aria-label="Daily Brief"></section>';

const roleIdFor = (row) => (row && row.link ? `posting:${row.link}` : "");

function rows() {
  return [
    { status: "New", title: "Growth Analyst", company: "Northwind Studio", link: "https://x.test/growth", fitScore: 9 },
    { status: "New", title: "Revenue Operations Lead", company: "Cedar Relay", link: "https://x.test/revops", fitScore: 8 },
    { status: "Applied", title: "Customer Analytics Lead", company: "Fieldroom", link: "https://x.test/analytics", appliedDate: "2026-11-01" },
    { status: "Applied", title: "Market Operations Manager", company: "Harbor Array", link: "https://x.test/market", appliedDate: "2026-11-01" },
  ];
}

const APP = (over = {}) => inboxItem({ id: "a1", roleId: "posting:https://x.test/growth", title: "Growth Analyst", company: "Northwind Studio", approveLabel: "Use these documents", ...over });
const APP2 = (over = {}) => inboxItem({ id: "a2", roleId: "posting:https://x.test/revops", title: "Revenue Operations Lead", company: "Cedar Relay", approveLabel: "Use these documents", ...over });
const FOLLOW = (over = {}) => inboxItem({ id: "f1", kind: "follow-up", roleId: "posting:https://x.test/analytics", title: "Customer Analytics Lead", company: "Fieldroom", verbs: ["approve", "skip"], approveLabel: "Done", approveEffect: "Saves today as your last contact in your Sheet. Nothing is sent.", editTab: undefined, ...over });

function emit(env, type, detail) {
  env.fire(env.document, type, { detail });
  env.flush();
}

async function settle(env) {
  for (let i = 0; i < 5; i++) await Promise.resolve();
  env.flush();
}

function mountPage({ inbox = null, controls = null, settings = null } = {}) {
  const env = createBoardEnv({ html: REGIONS });
  const w = env.window;
  const list = rows();
  w.COMMAND_CENTER_CONFIG = {};
  w.JobBored = { getPipelineJobs: () => list, getSheetId: () => "sheet-1" };
  w.JBRoleWorkflow = { roleIdFor, enabled: () => false };
  const announced = [];
  w.JobBoredA11y = { live: { announce: (text) => announced.push(text) } };
  const opened = [];
  w.JobBoredFlowing = { openRole: { set: (k) => opened.push(k) } };
  if (controls) w.JobBoredInboxControls = controls;
  if (settings) w.JobBoredApp = { settings };
  if (inbox) w.JobBoredInbox = inbox.provider;
  for (const f of ["dawn-data.js", "dawn.js", "today-data.js", "today.js", "morning-data.js", "morning.js"]) {
    vm.runInNewContext(read(f), w, { filename: f });
  }
  env.flush();
  emit(env, "jb:data:loaded", { generation: 1 });
  emit(env, "jb:pipeline:rendered");
  const q = (sel) => env.document.querySelector(sel);
  const qa = (sel) => env.document.querySelectorAll(sel);
  const current = () => q('[data-morning-card][data-morning-current="true"]');
  return { ...env, w, q, qa, opened, announced, current };
}

/* ------------------------------ the state machine ------------------------------ */

describe("UX Today A · the stage's state machine (morning-data.js)", () => {
  const env = createBoardEnv({ html: "" });
  vm.runInNewContext(read("morning-data.js"), env.window, { filename: "morning-data.js" });
  const d = env.window.JobBoredMorning.data;
  const card = (id, state, kind = "application") => ({ item: { id, state, kind } });

  it("should order open decisions first, the ones still being written after them, then done and skipped", () => {
    const stage = d.stageOf({
      cards: [card("w", "working"), card("a", "ready"), card("done", "approved"), card("f", "failed")],
      skipped: [{ item: { id: "s", state: "skipped", kind: "let-go" } }, { item: { id: "gone", state: "skipped", kind: "follow-up" }, elsewhere: "needs" }],
    });
    assert.deepEqual(plain(stage.map((e) => [e.id, e.phase, e.working])), [
      ["a", "open", false], ["f", "open", false], ["w", "open", true], ["done", "done", false], ["s", "skipped", false],
    ]);
  });

  it("should put the first open decision on the stage, keep the owner's pick, and wrap to the next open one", () => {
    const list = [{ id: "a", phase: "done" }, { id: "b", phase: "open" }, { id: "c", phase: "skipped" }, { id: "d", phase: "open" }];
    assert.equal(d.currentOf(list, null, null), "b");
    assert.equal(d.currentOf(list, "a", null), "a", "a decided one the owner brought back stays");
    assert.equal(d.currentOf(list, "zz", null), "b", "an id no longer listed falls back");
    assert.equal(d.nextOpenOf(list, "b"), "d");
    assert.equal(d.nextOpenOf(list, "d"), "b", "wraps round");
    assert.equal(d.prevOpenOf(list, "d"), "b");
    assert.equal(d.nextOpenOf([{ id: "x", phase: "open" }], "x"), null, "nothing else open");
    assert.equal(d.currentOf([], null, null), null);
  });

  it("should advance only once the provider reports the decision made", () => {
    const before = [{ id: "a", phase: "open" }, { id: "b", phase: "open" }];
    assert.equal(d.currentOf(before, "a", "a"), "a", "a tap alone does not move the stage");
    const after = [{ id: "a", phase: "done" }, { id: "b", phase: "open" }];
    assert.equal(d.currentOf(after, "a", "a"), "b");
    const gone = [{ id: "b", phase: "open" }];
    assert.equal(d.currentOf(gone, "a", "a"), "b", "a let-go the provider stops listing hands over too");
  });

  it("should count decided items for the progress line", () => {
    assert.deepEqual(plain(d.progressOf([{ id: "a", phase: "done" }, { id: "b", phase: "open" }, { id: "c", phase: "skipped" }])), { decided: 2, total: 3 });
  });

  it("should take visuals only from structured row fields, and leave a visual out when its source is missing", () => {
    const now = new env.window.Date(2026, 11, 13, 9, 0).getTime();
    const app = d.visualOf({ item: { kind: "application", state: "ready", editTab: "drafts", facts: { documents: true } } }, { fitScore: 9.1 }, now);
    assert.deepEqual(plain({ fit: app.fit, documents: app.documents }), { fit: { value: 9, percent: 91 }, documents: true });
    const bare = d.visualOf({ item: { kind: "application", state: "ready", detail: "Your résumé backs 7 of 8 requirements; 1 gap to address." } }, {}, now);
    assert.equal(bare.fit, null, "no fit in the row: no ring value, never read from the sentence");
    assert.equal(bare.documents, false);
    /* ux-today-B5: an Edit tab is not evidence that files exist. */
    const failedDraft = d.visualOf({ item: { kind: "application", state: "failed", editTab: "drafts" } }, {}, now);
    assert.equal(failedDraft.documents, false);
    const letGo = d.visualOf({ item: { kind: "let-go", state: "ready" } }, { appliedDate: "2026-11-02" }, now);
    assert.equal(letGo.applied, 41);
    const due = d.visualOf({ item: { kind: "follow-up", state: "ready" } }, { followUpDate: "2026-12-12" }, now);
    assert.deepEqual(plain(due.due), { diff: -1, word: "Yesterday" });
  });

  it("should give an item still being written Skip only, whatever else it lists", () => {
    const plan = d.cardActionsOf({ item: { id: "w", state: "working", verbs: ["approve", "edit", "skip"], approveEffect: "X. Nothing is sent.", sends: false }, key: "0", listedTwice: false });
    assert.deepEqual(plain(plan.buttons.map((b) => b.verb)), ["skip"]);
  });
});

/* ------------------------------ the page ------------------------------ */

describe("UX Today A · one decision on the stage, the rest in the queue", () => {
  it("should draw every open item as a card (hooks kept) with only the current one shown, a queue row and a segment for each", () => {
    const t = mountPage({ inbox: createInboxProvider({ items: [APP(), APP2(), FOLLOW()] }) });
    const cards = t.qa('[data-morning-section="ready"] [data-morning-card]');
    assert.equal(cards.length, 3);
    assert.deepEqual(cards.map((c) => c.hasAttribute("hidden")), [false, true, true]);
    assert.equal(t.current().getAttribute("data-morning-item"), "a1");
    assert.equal(t.qa("[data-morning-stage-go]").filter((b) => b.classList.contains("ms-qrow")).length, 3);
    assert.equal(t.qa(".ms-seg").length, 3);
    assert.equal(t.qa(".ms-tok").length, 3);
    assert.equal(t.q(".ms-daybar__of").textContent, "1 of 3");
    assert.equal(t.q('.ms-qrow[aria-current="true"]').getAttribute("data-morning-stage-go"), "a1");
  });

  it("should bring a queue row, a segment or a token's item to the stage", () => {
    const t = mountPage({ inbox: createInboxProvider({ items: [APP(), APP2(), FOLLOW()] }) });
    t.q('.ms-qrow[data-morning-stage-go="f1"]').click();
    t.flush();
    assert.equal(t.current().getAttribute("data-morning-item"), "f1");
    t.q('.ms-seg[data-morning-stage-go="a2"]').click();
    t.flush();
    assert.equal(t.current().getAttribute("data-morning-item"), "a2");
    t.q('.ms-tok[data-morning-stage-go="a1"]').click();
    t.flush();
    assert.equal(t.current().getAttribute("data-morning-item"), "a1");
    t.q('[data-morning-stage-step="1"]').click();
    t.flush();
    assert.equal(t.current().getAttribute("data-morning-item"), "a2", "next steps to the next open item");
  });

  it("should open the role's dossier from the card body, never from a button", () => {
    const t = mountPage({ inbox: createInboxProvider({ items: [APP()] }) });
    t.current().querySelector(".morning-card__summary").click();
    assert.deepEqual(t.opened, ["0"]);
    t.current().querySelector('[data-morning-action="skip"]').click();
    assert.deepEqual(t.opened, ["0"], "a verb does not open the dossier");
  });

  it("should act on the primary verb, then advance to the next open item once the provider reports it done", async () => {
    const inbox = createInboxProvider({ items: [APP(), APP2()] });
    const t = mountPage({ inbox });
    t.q('[data-morning-action="approve"][data-morning-item="a1"]').click();
    assert.deepEqual(inbox.acts.map((a) => [a.itemId, a.verb]), [["a1", "approve"]]);
    inbox.answer(0, { ok: true, message: "Documents in use. Nothing was sent." });
    await settle(t);
    assert.equal(t.current().getAttribute("data-morning-item"), "a1", "nothing moves until the provider says so");
    assert.deepEqual(t.announced, ["Northwind Studio: Documents in use. Nothing was sent. Next: Cedar Relay."]);
    inbox.setItems([APP({ state: "approved", verbs: ["edit"] }), APP2()], t.document);
    await settle(t);
    assert.equal(t.current().getAttribute("data-morning-item"), "a2");
    assert.equal(t.q('[data-morning-section="ready"]').getAttribute("data-morning-count"), "1", "an approved item is no longer waiting");
    assert.match(t.q(".ms-progress").textContent, /1 of 2 decided/);
    assert.equal(t.q("details.morning-ready__skipped summary").textContent, "Done today (1)");
  });

  it("should keep the full effect sentence under the buttons, describing Approve, with an info toggle after the verbs", () => {
    const t = mountPage({ inbox: createInboxProvider({ items: [APP()] }) });
    const card = t.current();
    const approve = card.querySelector('[data-morning-action="approve"]');
    const effect = t.document.getElementById(approve.getAttribute("aria-describedby"));
    assert.ok(effect, "Approve is described by the effect");
    assert.equal(effect.textContent, APP().approveEffect, "the item's own sentence, whole");
    assert.equal(card.querySelector(".ms-effect__rest").textContent, "Nothing is sent.", "at rest, its last sentence");
    assert.equal(card.querySelector(".ms-effect__rest").getAttribute("aria-hidden"), "true");
    const row = card.querySelector(".ms-actrow");
    const order = row.querySelectorAll("button").map((b) => b.getAttribute("data-morning-action") || b.getAttribute("aria-label"));
    assert.deepEqual(order, ["approve", "edit", "skip", "What this does"], "the info button comes after the verbs");
    const info = card.querySelector("[data-morning-effect-toggle]");
    assert.equal(info.getAttribute("aria-expanded"), "false");
    assert.equal(info.getAttribute("aria-controls"), effect.id);
    info.click();
    t.flush();
    assert.equal(t.current().querySelector("[data-morning-effect-toggle]").getAttribute("aria-expanded"), "true");
    assert.equal(t.current().querySelector(".ms-effect").hasAttribute("data-open"), true);
    assert.equal(t.q('[data-region="morning"] .morning-ready__rule').textContent, "Nothing here is sent to an employer.");
  });

  it("should draw no approve button without an effect sentence or without sends: false, and no info toggle then", () => {
    const t = mountPage({ inbox: createInboxProvider({ items: [APP({ approveEffect: "" }), APP2({ sends: true })] }) });
    assert.equal(t.q('[data-morning-action="approve"]'), null);
    assert.equal(t.q("[data-morning-effect-toggle]"), null);
    const sends = t.q('[data-morning-card][data-morning-item="a2"]');
    assert.deepEqual(sends.querySelectorAll(".morning-card__acts button").map((b) => b.getAttribute("data-morning-action")), ["open"]);
  });

  it("should take verb labels from the item", () => {
    const t = mountPage({ inbox: createInboxProvider({ items: [FOLLOW({ approveLabel: "Done" }), APP({ approveLabel: "Review" })] }) });
    assert.equal(t.q('[data-morning-action="approve"][data-morning-item="a1"]').textContent, "Review");
    assert.equal(t.q('[data-morning-action="approve"][data-morning-item="f1"]').textContent, "Done");
  });

  it("should queue items still being written after the open ones, under Working…, with Skip only", () => {
    const t = mountPage({ inbox: createInboxProvider({ items: [APP2({ state: "working", verbs: ["skip"] }), APP()] }) });
    assert.equal(t.current().getAttribute("data-morning-item"), "a1", "a ready item takes the stage first");
    const rows = t.qa(".ms-q > li").map((li) => (li.classList.contains("ms-wdiv") ? "working" : li.querySelector("[data-morning-stage-go]").getAttribute("data-morning-stage-go")));
    assert.deepEqual(rows, ["a1", "working", "a2"]);
    const writing = t.q('[data-morning-card][data-morning-item="a2"]');
    assert.deepEqual(writing.querySelectorAll(".morning-card__acts button").map((b) => b.textContent), ["Skip"]);
    assert.match(writing.textContent, /JobBored is still working on this role\./);
  });

  it("should still read as failed in the Mac app when no provider loaded", () => {
    const env = createBoardEnv({ html: REGIONS });
    const w = env.window;
    w.COMMAND_CENTER_CONFIG = { jobBoredRuntime: "desktop" };
    const list = rows();
    w.JobBored = { getPipelineJobs: () => list, getSheetId: () => "sheet-1" };
    for (const f of ["dawn-data.js", "dawn.js", "today-data.js", "today.js", "morning-data.js", "morning.js"]) {
      vm.runInNewContext(read(f), w, { filename: f });
    }
    env.flush();
    emit(env, "jb:data:loaded", { generation: 1 });
    emit(env, "jb:pipeline:rendered");
    const ready = env.document.querySelector('[data-morning-section="ready"]');
    assert.equal(ready.getAttribute("data-morning-state"), "failed");
    assert.match(ready.textContent, /Approvals did not load\./);
  });
});

/* ------------------------------ overnight ------------------------------ */

describe("UX Today A · the Overnight chip and the empty state's Prepare now", () => {
  function controls(status) {
    const calls = { prepare: 0 };
    return { calls, api: { status: () => status, prepareNow: () => { calls.prepare += 1; return Promise.resolve({ ok: true }); }, render() {} } };
  }

  it("should say Off or On, describe the run, and open Settings on Overnight preparation", () => {
    const opened = [];
    const c = controls({ provider: true, available: true, reason: "", running: false, nightly: false, lastRunLine: "Last run Dec 13, 9:38 PM: 5 roles chosen.", note: "", noteTone: null });
    const t = mountPage({ inbox: createInboxProvider({ items: [APP()] }), controls: c.api, settings: { openCommandCenterSettingsModal: (o) => { opened.push(o); return Promise.resolve(); } } });
    const chip = t.q("[data-morning-overnight]");
    assert.ok(chip.closest(".morning-head"), "the chip sits in the head");
    assert.equal(chip.getAttribute("aria-label"), "Overnight settings: Off");
    assert.match(chip.textContent, /Overnight\s*Off/);
    assert.match(t.document.getElementById(chip.getAttribute("aria-describedby")).textContent, /Last run Dec 13, 9:38 PM/);
    chip.click();
    assert.deepEqual(plain(opened), [{ tab: "overnight" }]);
    assert.equal(t.qa('[data-region="morning"] [data-inbox-prepare-now], [data-region="morning"] [data-inbox-nightly]').length, 0, "the run controls are not on Today");
    assert.equal(t.q('[data-morning-action="prepare-now"]'), null, "Prepare now is on Today only when nothing is ready");
  });

  it("should say Working… while a run is going and On when the switch is on", () => {
    const working = mountPage({ inbox: createInboxProvider({ items: [APP()] }), controls: controls({ provider: true, available: true, running: true, nightly: true, lastRunLine: "" }).api });
    assert.match(working.q("[data-morning-overnight]").textContent, /Working…/);
    const on = mountPage({ inbox: createInboxProvider({ items: [APP()] }), controls: controls({ provider: true, available: true, running: false, nightly: true, lastRunLine: "" }).api });
    assert.equal(on.q("[data-morning-overnight]").getAttribute("aria-label"), "Overnight settings: On");
  });

  it("should offer Prepare now as the empty state's one action, through the same controls", () => {
    const c = controls({ provider: true, available: true, reason: "", running: false, nightly: false, lastRunLine: "Last run Dec 13, 9:38 PM: 0 roles chosen.", note: "", noteTone: null });
    const t = mountPage({ inbox: createInboxProvider({ items: [], lastRun: { status: "ok", found: 0, researched: 0, drafted: 0 } }), controls: c.api });
    const ready = t.q('[data-morning-section="ready"]');
    assert.equal(ready.getAttribute("data-morning-state"), "empty");
    assert.equal(ready.hasAttribute("data-morning-all-clear"), true);
    assert.match(ready.textContent, /Nothing to approve/);
    const prepare = t.q('[data-morning-action="prepare-now"]');
    assert.equal(prepare.textContent, "Prepare now");
    assert.ok(prepare.classList.contains("jb-btn--primary"));
    prepare.click();
    assert.equal(c.calls.prepare, 1);
    assert.match(t.q(".ms-calm [data-morning-overnight]").textContent, /Find and prepare roles overnight · Off/);
  });
});

/* ------------------------------ Settings ------------------------------ */

describe("UX Today A · Settings > Overnight preparation", () => {
  const html = read("partials/settings-modal.html");

  it("should be a real tab: schema entry, tab button and panel holding the run controls' slot", () => {
    const env = createBoardEnv({ html: "" });
    vm.runInNewContext(read("settings-tab-schema.js"), env.window, { filename: "settings-tab-schema.js" });
    const schema = env.window.JobBoredSettingsTabSchema;
    assert.equal(schema.SETTINGS_TAB_IDS.OVERNIGHT, "overnight");
    assert.ok(schema.TAB_ORDER.includes("overnight"));
    assert.deepEqual(plain(schema.TAB_META.overnight), { id: "overnight", label: "Overnight preparation", panelId: "settings-panel-overnight", buttonId: "settings-tab-overnight" });
    assert.match(html, /<button[^>]*id="settings-tab-overnight"[^>]*data-tab-id="overnight"[^>]*aria-controls="settings-panel-overnight"/);
    const panel = html.slice(html.indexOf('id="settings-panel-overnight"'));
    assert.match(panel.slice(0, 1400), /data-morning-slot="inbox-controls"/);
    assert.match(panel.slice(0, 1400), /Overnight preparation/);
    assert.equal((html.match(/data-morning-slot="inbox-controls"/g) || []).length, 1);
  });

  it("should draw Prepare now, the last run, Show log and the switch with its sentence into that slot", () => {
    const env = createBoardEnv({ html: '<div data-morning-slot="inbox-controls"></div><section data-region="morning"><div data-inbox-slot="incidents"></div></section>' });
    const w = env.window;
    w.JobBoredInbox = {
      version: 1,
      getState: () => ({ status: "ready", applications: "ok", items: [], lastRun: { status: "ok", finishedAt: "2026-12-13T03:38:00.000Z", found: 5, researched: 5, drafted: 5 } }),
      refresh: async () => {},
      act: async () => ({ ok: true }),
      runs: {
        available: () => true,
        unavailableReason: () => "",
        prepareNow: async () => ({ ok: true, message: "Working on 3 roles." }),
        getRunLog: async () => ({ ok: true, events: [] }),
        getSettings: async () => ({ ok: true, settings: { nightly: false } }),
        setNightly: async (on) => ({ ok: true, settings: { nightly: on } }),
      },
    };
    vm.runInNewContext(read("inbox-controls.js"), w, { filename: "inbox-controls.js" });
    w.JobBoredInboxControls.render();
    env.flush();
    const slot = env.document.querySelector('[data-morning-slot="inbox-controls"]');
    assert.ok(slot.querySelector("[data-inbox-prepare-now]"));
    assert.ok(slot.querySelector("[data-inbox-log-toggle]"));
    assert.equal(slot.querySelector("[data-inbox-nightly]").getAttribute("role"), "switch");
    assert.match(slot.textContent, /Last run .*5 roles chosen\./);
    assert.match(slot.textContent, /Find and prepare roles overnight/);
    const st = w.JobBoredInboxControls.status();
    assert.equal(st.available, true);
    assert.match(st.lastRunLine, /5 roles chosen/);
  });
});

/* ------------------------------ item.facts ------------------------------ */

describe("UX Today A · the stage draws item.facts, and only item.facts", () => {
  const LET = (over = {}) => inboxItem({ id: "l1", kind: "let-go", roleId: "posting:https://x.test/market", title: "Market Operations Manager", company: "Harbor Array", verbs: ["approve", "skip"], approveLabel: "Let it go", approveEffect: "Moves this role to Passed in your Sheet. You can undo it right after. Nothing is sent.", editTab: undefined, summary: "Applied 41 days ago. No reply.", ...over });
  const go = (t, id) => { t.q(`.ms-qrow[data-morning-stage-go="${id}"]`).click(); t.flush(); return t.current(); };

  it("should draw the pips, the gap chip and the form notice from facts, keep the detail for a screen reader, and draw none of them without facts", () => {
    const facts = { requirements: { backed: 6, gaps: 2, total: 8 }, form: "unreadable" };
    const detail = "Your résumé backs 6 of 8 requirements; 2 gaps to address.";
    const t = mountPage({ inbox: createInboxProvider({ items: [APP({ facts, detail }), APP2({ detail })] }) });
    const card = t.current();
    const pips = card.querySelector(".ms-pips");
    assert.ok(pips, "the pips are drawn");
    assert.equal(pips.getAttribute("data-morning-requirements"), "6/8");
    assert.deepEqual(pips.querySelectorAll(".ms-pip").map((p) => p.classList.contains("ms-pip--gap")), [false, false, false, false, false, false, true, true]);
    assert.equal(pips.getAttribute("role"), "img");
    assert.equal(pips.getAttribute("aria-label"), "Requirements backed: 6 of 8, 2 gaps to address.");
    assert.equal(card.querySelector('.ms-chip[data-tone="miss"]').textContent, "2 gaps");
    assert.match(card.querySelector('[data-morning-form="unreadable"]').textContent, /Form could not be read/);
    assert.equal(card.querySelector(".morning-card__detail"), null, "the detail sentence is not repeated beside the pips");
    assert.ok(t.q('.ms-qrow[data-morning-stage-go="a1"] .ms-qflag'), "the queue row flags the form");
    assert.equal(t.q('.ms-tok[data-morning-stage-go="a1"]').getAttribute("data-form"), "unreadable");

    const bare = go(t, "a2");
    for (const sel of [".ms-pips", ".ms-chip", "[data-morning-form]", ".ms-backs"]) assert.equal(bare.querySelector(sel), null, `no ${sel} without facts`);
    assert.equal(bare.querySelector(".morning-card__detail").textContent, detail, "the sentence still shows");
    assert.equal(t.q('.ms-qrow[data-morning-stage-go="a2"] .ms-qflag'), null);
  });

  it("should draw the next follow-up date and the days since applied from facts, and neither without facts", () => {
    const t = mountPage({ inbox: createInboxProvider({ items: [
      FOLLOW({ facts: { nextFollowUp: "2026-12-20" } }),
      FOLLOW({ id: "f2", roleId: "posting:https://x.test/revops", company: "Cedar Relay", title: "Revenue Operations Lead" }),
      LET({ facts: { daysSinceApplied: 41 } }),
      LET({ id: "l2", roleId: "posting:https://x.test/growth", company: "Northwind Studio", title: "Growth Analyst" }),
    ] }) });
    const f1 = go(t, "f1");
    assert.equal(f1.querySelector("[data-morning-next-follow-up]").getAttribute("data-morning-next-follow-up"), "2026-12-20");
    assert.match(f1.querySelector(".ms-next").textContent, /Next follow-up\s*Dec 20/);
    assert.match(f1.querySelector(".ms-ruler").textContent, /Next Dec 20/);
    assert.equal(go(t, "f2").querySelector("[data-morning-next-follow-up]"), null);
    const l1 = go(t, "l1");
    assert.equal(l1.querySelector(".ms-silence").getAttribute("data-morning-days"), "41");
    assert.match(t.q('.ms-qrow[data-morning-stage-go="l1"] .ms-days').textContent, /41d/);
    assert.equal(go(t, "l2").querySelector(".ms-silence"), null);
    assert.equal(t.q('.ms-qrow[data-morning-stage-go="l2"] .ms-days'), null);
  });

  it("should follow facts, never the sentences, when the two disagree", () => {
    const t = mountPage({ inbox: createInboxProvider({ items: [
      APP({ facts: { requirements: { backed: 3, gaps: 2, total: 5 }, form: "checked" },
        summary: "Résumé and cover letter are written and checked. JobBored could not read the application form.",
        detail: "Your résumé backs 7 of 8 requirements; 1 gap to address." }),
      FOLLOW({ facts: { nextFollowUp: "2027-01-04" }, approveEffect: "Saves today as your last contact and sets the next follow-up for Dec 20 in your Sheet. Nothing is sent." }),
      LET({ facts: { daysSinceApplied: 33 }, summary: "Applied 41 days ago. No reply." }),
    ] }) });
    const app = t.current();
    assert.equal(app.querySelector(".ms-pips").getAttribute("data-morning-requirements"), "3/5");
    assert.equal(app.querySelectorAll(".ms-pip").length, 5);
    assert.equal(app.querySelector("[data-morning-form]"), null, "form checked: no notice, whatever the summary says");
    assert.match(go(t, "f1").querySelector(".ms-next").textContent, /Jan 4/);
    assert.equal(go(t, "l1").querySelector(".ms-silence").getAttribute("data-morning-days"), "33");
  });

  /* ux-today-B3: the counts must add up (backed + gaps === total), as the server's dossier-fit.mjs requires. */
  it("should draw no pips for requirement counts that do not add up", () => {
    for (const requirements of [{ backed: 3, gaps: 1, total: 5 }, { backed: 0, gaps: 0, total: 4 }, { backed: 4, gaps: 2, total: 5 }]) {
      const t = mountPage({ inbox: createInboxProvider({ items: [APP({ facts: { requirements } })] }) });
      assert.equal(!!t.current().querySelector(".ms-pips"), false, JSON.stringify(requirements));
      assert.equal(t.current().querySelectorAll(".ms-pip").length, 0);
      assert.equal(t.w.JobBoredMorning.data.factsOf({ facts: { requirements } }).requirements, null);
    }
  });

  /* ux-today-B5: "Drafted" thumbnails only when the provider says the documents exist. */
  it("should draw no Drafted thumbnails for a failed draft, and keep them for documents that failed a later check", () => {
    const t = mountPage({ inbox: createInboxProvider({ items: [
      APP({ state: "failed", verbs: ["edit", "skip"], editTab: "drafts", summary: "This role needs you before it can be approved.",
        failure: "The draft did not finish.", approveEffect: "Nothing to approve until this is fixed. Nothing is sent.", facts: { documents: false } }),
      APP2({ state: "failed", verbs: ["edit", "skip"], editTab: "application", summary: "This role needs you before it can be approved.",
        failure: "The fact check found wording it could not back up.", approveEffect: "Nothing to approve until this is fixed. Nothing is sent.", facts: { documents: true } }),
    ] }) });
    const failed = go(t, "a1");
    assert.equal(failed.querySelectorAll(".ms-doc").length, 0, "no thumbnails for files that were never written");
    assert.doesNotMatch(failed.textContent, /Drafted/);
    const checked = go(t, "a2");
    assert.equal(checked.querySelectorAll(".ms-doc").length, 2);
    assert.equal(checked.querySelectorAll(".ms-doc__tag").length, 2, "both say Drafted");
  });

  it("should ignore a malformed fact rather than draw it", () => {
    const t = mountPage({ inbox: createInboxProvider({ items: [APP({ facts: { requirements: { backed: 9, gaps: 1, total: 8 }, form: "maybe" } })] }) });
    const card = t.current();
    assert.equal(card.querySelector(".ms-pips"), null);
    assert.equal(card.querySelector("[data-morning-form]"), null);
    assert.ok(t.w.JobBoredMorning.data.factsOf, "morning-data exposes the one reader of facts");
  });
});
