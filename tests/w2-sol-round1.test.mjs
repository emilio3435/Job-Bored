/**
 * Sol round 1 on the morning page train (autopilot-w2-train, SOL-ROUND1.md).
 * One block per finding, each written from the reviewer's reproduction:
 *
 *   B1  sign-out leaves no role text in the document or in localStorage
 *   B2  Open, Open dossier and Draft cover letter act on the role that was
 *       drawn, after the rows reorder under them
 *   B3  Snooze and Done carry the drawn role to the click and to the answer
 *   B4  a Fresh move that lands after a reorder frees the right card
 *   B5  a skipped follow-up stays in Skipped, drawn once
 *   B6  a broken inbox never looks empty or actionable
 *   S1  a repaint keeps the Skipped list open and focus where it was
 *   S2  every cold role can be reached from Let these go
 *   S3  the new-reply jump goes to the section that holds the reply
 *
 * The real renderers (morning.js, today.js, dawn.js) and engines run in the
 * HOLES BOARD fake DOM, as in tests/morning-inbox.test.mjs.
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

const REGIONS = '<div id="toastContainer"></div><button id="signInBtn"></button><div id="authUser"></div>' +
  '<section data-region="morning" id="region-morning" aria-label="This morning"></section>' +
  '<section data-region="today" id="region-today" aria-label="Today"></section>' +
  '<section data-region="dawn" id="region-dawn" aria-label="Daily Brief"></section>';

const roleIdFor = (row) => (row && row.link ? `posting:${row.link}` : "");

function dayAgo(w, n) {
  const d = new w.Date(w.Date.now() - n * 86400000);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function emit(env, type, detail) {
  env.fire(env.document, type, { detail });
  env.flush();
}

async function settle(env) {
  for (let i = 0; i < 8; i++) await Promise.resolve();
  env.flush();
}

/* localStorage the test can list, so "no role text anywhere in it" can be checked. */
function listableStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
    key: (i) => [...map.keys()][i] ?? null,
    get length() { return map.size; },
    dump: () => [...map.entries()],
  };
}

/* A writer like sheets-writeback.js: a ref holds the job object and its
   identity; it resolves to wherever that job sits now, or -1. */
function fakeWriter(getRows) {
  const keyOf = (job) => (job && job.link ? `link::${job.link}` : "");
  return {
    jobRefAt(i) {
      const job = getRows()[i];
      return job ? { job, key: keyOf(job), sid: "sheet-1" } : null;
    },
    indexOfJobRef(ref) {
      if (!ref) return -1;
      const rows = getRows();
      const same = rows.indexOf(ref.job);
      if (same !== -1) return same;
      const hits = rows.filter((r) => keyOf(r) === ref.key);
      return hits.length === 1 ? rows.indexOf(hits[0]) : -1;
    },
  };
}

/**
 * The home page with the real renderers.
 *   rows       (w) => rows; held in a box the test can swap (reorder)
 *   inbox      createInboxProvider() result, or null
 *   writer     true: JobBoredApp.sheetsWrite with job refs
 *   flowing    true: the real flowing-store.js (open role + recents)
 *   auth       true: the real auth-session.js over a host whose data is the rows
 */
function mountPage({ rows, inbox = null, writer = false, flowing = false, auth = false, scripts = [] } = {}) {
  const env = createBoardEnv({ html: REGIONS });
  const w = env.window;
  const storage = listableStorage();
  w.localStorage = storage;
  const box = { rows: rows(w) };
  w.COMMAND_CENTER_CONFIG = {};
  w.JobBored = { getPipelineJobs: () => box.rows, getSheetId: () => "sheet-1" };
  w.JBRoleWorkflow = { roleIdFor, enabled: () => false };
  const announced = [];
  w.JobBoredA11y = { live: { announce: (text) => announced.push(text) } };
  w.JobBoredApp = {};
  if (writer) w.JobBoredApp.sheetsWrite = fakeWriter(() => box.rows);
  const opened = [];
  if (flowing || auth) {
    // WAVE8: the page is signed in, and its recents belong to that account (owner-records.js).
    vm.runInNewContext(read("owner-records.js"), w, { filename: "owner-records.js" });
    w.JobBoredOwner.begin("a:w2-sol-round1-owner");
  }
  if (flowing) {
    w.history = { state: null, pushState() {}, replaceState() {}, back() {} };
    vm.runInNewContext(read("flowing-store.js"), w, { filename: "flowing-store.js" });
    const set = w.JobBoredFlowing.openRole.set;
    w.JobBoredFlowing.openRole.set = (k) => { opened.push(k); return set(k); };
  } else {
    w.JobBoredFlowing = { openRole: { set: (k) => opened.push(k) }, views: { show() {} } };
  }
  if (auth) {
    w.JobBoredApp.core = {
      host: {
        setPipelineRawRows: () => {},
        setPipelineData: (v) => { box.rows = v; },
        setDashboardDataHydrated: () => {},
        renderPipeline: () => env.fire(env.document, "jb:pipeline:rendered", {}),
        maybeSyncSettingsModalModeAfterAuth: () => {},
        setInitialSheetAccessResolved: () => {},
        getOAuthClientId: () => "client",
        showSheetAccessGate: () => {},
        setPendingSetupStarterSheetCreate: () => {},
        getPendingSetupStarterSheetCreate: () => null,
        getSHEET_ID: () => "sheet-1",
        escapeHtml: (s) => String(s),
      },
    };
    vm.runInNewContext(read("auth-session.js"), w, { filename: "auth-session.js" });
  }
  if (inbox) w.JobBoredInbox = inbox.provider;
  for (const f of scripts.concat(["dawn-data.js", "dawn.js", "today-data.js", "today.js", "morning-data.js", "morning.js"])) {
    vm.runInNewContext(read(f), w, { filename: f });
  }
  env.flush();
  emit(env, "jb:data:loaded", { generation: 1 });
  emit(env, "jb:pipeline:rendered");
  const q = (sel) => env.document.querySelector(sel);
  const qa = (sel) => env.document.querySelectorAll(sel);
  /* Rows change under the page; the page hears nothing until the next repaint. */
  const reorder = (next) => { box.rows = next; };
  return { ...env, w, q, qa, box, storage, opened, announced, reorder, ready: () => q('[data-morning-section="ready"]') };
}

function countText(t, text) {
  return t.document.body.textContent.split(text).length - 1;
}

/* No role drawn twice. The role key catches two cards for one row; the
   title catches a card whose role tag is empty (Sol B5: the skipped card's
   empty tag let the old key-only check miss it). */
function assertNoRoleTwice(t) {
  const cards = t.qa("[data-morning-card]");
  const keys = cards.map((n) => n.getAttribute("data-morning-role")).filter(Boolean);
  assert.deepEqual(keys.filter((k, i) => keys.indexOf(k) !== i), [], "no role key drawn twice");
  const titles = cards.map((n) => {
    const h = n.querySelector(".morning-card__title, .today-item__title, .brief-lead__headline, .brief-letgo__title");
    return h ? h.textContent.trim() : "";
  });
  assert.equal(titles.every(Boolean), true, "every card names its role");
  assert.deepEqual(titles.filter((s, i) => titles.indexOf(s) !== i), [], "no role title drawn twice");
}

/* ------------------------------ B1 ------------------------------ */

describe("Sol autopilot-w2-train-B1 · sign-out leaves no role text behind", () => {
  const PRIVATE = ["Cartographer Prime", "Zebulon Maps", "Wayfinder Lead", "Quillon Labs", "Surveyor Staff", "Marrowfinch"];
  function privateRows(w) {
    return [
      { status: "Applied", title: "Cartographer Prime", company: "Zebulon Maps", link: "https://x.test/carto", appliedDate: dayAgo(w, 9), followUpDate: dayAgo(w, 2) },
      { status: "New", title: "Wayfinder Lead", company: "Quillon Labs", link: "https://x.test/way", fitScore: 9, dateFoundRaw: dayAgo(w, 0) },
      { status: "Applied", title: "Surveyor Staff", company: "Marrowfinch", link: "https://x.test/survey", appliedDate: dayAgo(w, 20), responseFlag: "Yes", lastHeardFrom: dayAgo(w, 2) },
    ];
  }

  function signedIn() {
    const inbox = createInboxProvider({
      items: [
        inboxItem({ id: "fu", kind: "follow-up", roleId: "posting:https://x.test/carto", title: "Cartographer Prime", company: "Zebulon Maps", summary: "Follow up today.", approveLabel: "Done", verbs: ["approve", "skip"], editTab: undefined }),
        inboxItem({ id: "app", roleId: "posting:https://x.test/way", title: "Wayfinder Lead", company: "Quillon Labs" }),
      ],
    });
    const t = mountPage({ rows: privateRows, inbox, flowing: true, auth: true });
    return { t, inbox };
  }

  function leaks(t) {
    const out = [];
    const text = t.document.body.textContent;
    for (const s of PRIVATE) if (text.includes(s)) out.push(`document: ${s}`);
    for (const [k, v] of t.storage.dump()) for (const s of PRIVATE) if (v.includes(s) || k.includes(s)) out.push(`localStorage ${k}: ${s}`);
    return out;
  }

  it("should hold the roles in the page and in recents before sign-out (the fixture is real)", () => {
    const { t } = signedIn();
    t.q('[data-morning-action="open"][data-morning-item="fu"]').click();
    t.flush();
    assert.ok(leaks(t).some((l) => l.startsWith("document")));
    assert.ok(leaks(t).some((l) => l.startsWith("localStorage jb-v2-flowing-recents")), "opening the role recorded it in recents");
  });

  it("should leave no title or company in the document or localStorage after sign-out, even when the provider still lists the item", async () => {
    const { t, inbox } = signedIn();
    t.q('[data-morning-action="open"][data-morning-item="fu"]').click();
    t.flush();
    /* A tap still in flight when the session ends. */
    t.q('[data-morning-action="skip"][data-morning-item="app"]').click();
    t.flush();
    t.w.JobBoredApp.auth.signOut();
    t.flush();
    /* The provider has not reset itself yet (train 4's job) and repaints. */
    inbox.setItems(inbox.provider.getState().items, t.document);
    t.flush();
    const before = t.announced.length;
    inbox.answer(0, { ok: true, message: "Skipped Wayfinder Lead at Quillon Labs." });
    await settle(t);
    assert.deepEqual(leaks(t), []);
    assert.equal(t.q("[data-morning-card][data-morning-item]") === null, true, "no inbox card is drawn for a row that is gone");
    assert.deepEqual(t.announced.slice(before), [], "a late answer from the ended session is not announced");
  });
});

/* ------------------------------ B2 ------------------------------ */

/* Two roles of one kind, so a reorder puts each where the other was. */
function twoApplied(w) {
  return [
    { status: "Applied", title: "Alpha Analyst", company: "Acme", link: "https://x.test/a", appliedDate: dayAgo(w, 9), followUpDate: dayAgo(w, 2) },
    { status: "Applied", title: "Beta Builder", company: "Bolt", link: "https://x.test/b", appliedDate: dayAgo(w, 9), followUpDate: dayAgo(w, 1) },
  ];
}

function twoFresh(w) {
  return [
    { status: "New", title: "Alpha Analyst", company: "Acme", link: "https://x.test/a", fitScore: 9, dateFoundRaw: dayAgo(w, 0) },
    { status: "New", title: "Beta Builder", company: "Bolt", link: "https://x.test/b", fitScore: 8, dateFoundRaw: dayAgo(w, 0) },
  ];
}

describe("Sol autopilot-w2-train-B2 · a stale Open acts on the role that was drawn", () => {
  function followUpFor(link, id, title, company) {
    return inboxItem({ id, kind: "follow-up", roleId: `posting:${link}`, title, company, summary: "Follow up today.", approveLabel: "Done", verbs: ["approve", "skip"], editTab: undefined });
  }

  for (const writer of [true, false]) {
    it(`should open A after [A, B] became [B, A] before the repaint (${writer ? "job ref" : "role id, no writer"})`, () => {
      const inbox = createInboxProvider({ items: [followUpFor("https://x.test/a", "fa", "Alpha Analyst", "Acme")] });
      const t = mountPage({ rows: twoApplied, inbox, writer });
      const open = t.q('[data-morning-action="open"][data-morning-item="fa"]');
      assert.equal(open.closest("[data-morning-card]").getAttribute("data-morning-role"), "0");
      const [a, b] = t.box.rows;
      t.reorder([b, a]);
      open.click();
      assert.deepEqual(t.opened, ["1"], "the dossier opens A where it sits now, not B at A's old index");
    });
  }

  it("should refuse Open, and say why, when the drawn role is no longer in the Pipeline", () => {
    const inbox = createInboxProvider({ items: [followUpFor("https://x.test/a", "fa", "Alpha Analyst", "Acme")] });
    const t = mountPage({ rows: twoApplied, inbox, writer: true });
    const open = t.q('[data-morning-action="open"][data-morning-item="fa"]');
    t.reorder([t.box.rows[1]]);
    open.click();
    t.flush();
    assert.deepEqual(t.opened, []);
    assert.match(t.q('[data-morning-item="fa"] [data-morning-status]').textContent, /not in your Pipeline right now/);
  });

  for (const writer of [true, false]) it(`should send the Brief's Open dossier and Draft cover letter to A after the reorder (${writer ? "job ref" : "row object, no writer"})`, () => {
    const t = mountPage({ rows: twoFresh, writer });
    const actions = [];
    t.document.addEventListener("jb:role:action", (e) => actions.push(plain(e.detail)));
    const card = t.q('[data-region="dawn"] [data-lead-key="0"]');
    assert.match(card.textContent, /Alpha Analyst/);
    const [a, b] = t.box.rows;
    t.reorder([b, a]);
    card.querySelector('[data-lead-action="open-dossier"]').click();
    card.querySelector('[data-lead-action="draft-cover"]').click();
    assert.deepEqual(t.opened, ["1", "1"]);
    assert.deepEqual(actions, [{ action: "resume-cover", jobKey: "1" }]);
  });

  it("should open nothing from the Brief when the drawn role has left the Pipeline", () => {
    const t = mountPage({ rows: twoFresh, writer: true });
    const card = t.q('[data-region="dawn"] [data-lead-key="0"]');
    t.reorder([t.box.rows[1]]);
    card.querySelector('[data-lead-action="open-dossier"]').click();
    assert.deepEqual(t.opened, []);
  });
});

/* ------------------------------ B3 ------------------------------ */

describe("Sol autopilot-w2-train-B3 · Snooze and Done carry the drawn role", () => {
  function writes(t) {
    const out = [];
    t.document.addEventListener("jb:role:writeback", (e) => out.push({ jobKey: e.detail.jobKey, field: e.detail.field, value: e.detail.value, opId: e.detail.opId, job: e.detail.jobRef ? e.detail.jobRef.job : null }));
    return out;
  }

  for (const writer of [true, false]) it(`should snooze A, not B, when the rows reorder between the draw and the click (${writer ? "job ref" : "row object, no writer"})`, () => {
    const t = mountPage({ rows: twoApplied, writer });
    const sent = writes(t);
    const preset = t.q('[data-region="today"] [data-today-snooze="2"][data-today-key="0"]');
    assert.ok(preset, "A's snooze preset is drawn");
    const [a, b] = t.box.rows;
    t.reorder([b, a]);
    preset.click();
    assert.deepEqual(sent.map((s) => [s.jobKey, s.field]), [["1", "followupAt"]]);
    if (writer) assert.ok(sent[0].job === a, "the write carries A's job ref");
  });

  it("should land the snooze on A, and leave B's date alone, when the rows reorder during the save", () => {
    const t = mountPage({ rows: twoApplied, writer: true });
    const sent = writes(t);
    const [a, b] = t.box.rows;
    const bDate = b.followUpDate;
    t.q('[data-region="today"] [data-today-snooze="2"][data-today-key="0"]').click();
    assert.equal(sent.length, 1);
    assert.equal(sent[0].jobKey, "0");
    t.reorder([b, a]);
    emit(t, "jb:pipeline:rendered");
    assert.equal(t.q('[data-region="today"] article[data-today-key="0"]').getAttribute("aria-busy") === null, true, "B, now first, is not marked saving");
    assert.equal(t.q('[data-region="today"] article[data-today-key="1"]').getAttribute("aria-busy"), "true", "A is still saving");
    /* The writer echoes the write's operation id (Sol round 2, WAVE6). */
    emit(t, "jb:write:succeeded", { jobKey: "0", kind: "followupAt", opId: sent[0].opId });
    assert.equal(b.followUpDate, bDate, "B's follow-up date is unchanged");
    assert.equal(a.followUpDate, sent[0].value, "A took the snoozed date");
    assert.equal(t.q('[data-region="today"] [aria-busy="true"]') === null, true, "nothing is left saving");
  });

  it("should mark A done, not B, when the rows reorder between the draw and the click", () => {
    const t = mountPage({ rows: twoApplied, writer: true });
    const sent = writes(t);
    const done = t.q('[data-region="today"] [data-today-action="done"][data-today-key="0"]');
    assert.ok(done, "A's Done is drawn");
    const [a, b] = t.box.rows;
    t.reorder([b, a]);
    done.click();
    assert.ok(sent.length >= 1);
    assert.deepEqual([...new Set(sent.map((s) => s.jobKey))], ["1"]);
    assert.ok(sent.every((s) => s.job === a));
  });

  it("should refuse a snooze whose drawn role has left the Pipeline", () => {
    const t = mountPage({ rows: twoApplied, writer: true });
    const sent = writes(t);
    const preset = t.q('[data-region="today"] [data-today-snooze="2"][data-today-key="0"]');
    t.reorder([t.box.rows[1]]);
    preset.click();
    assert.deepEqual(sent, []);
  });
});

/* ------------------------------ B4 ------------------------------ */

describe("Sol autopilot-w2-train-B4 · a Fresh move that lands after a reorder frees the right card", () => {
  /* The real transition adapter, fed by the same bus flowing-writes.js
     listens on, over a planner the test answers. */
  function withAdapter(t) {
    const answers = [];
    t.w.JobBoredPipelineTransitions = {
      applyTransition: () => new Promise((resolve) => answers.push(resolve)),
    };
    vm.runInNewContext(read("pipeline-transition-adapter.js"), t.w, { filename: "pipeline-transition-adapter.js" });
    const adapter = t.w.JobBoredPipelineTransitionAdapter;
    adapter.host = {
      getRow: () => null,
      patchApi: null,
      applyLocal: (key, patches) => {
        const row = t.box.rows[Number(key)];
        for (const p of patches) if (p.column === "M") row.status = p.value;
      },
    };
    const events = [];
    t.document.addEventListener("jb:write:succeeded", (e) => events.push(plain({ jobKey: e.detail.jobKey, originalJobKey: e.detail.originalJobKey })));
    t.document.addEventListener("jb:pipeline:move", (e) => {
      const d = e.detail;
      adapter.move({ jobKey: d.jobKey, jobRef: d.jobRef, fromStage: d.fromStage, toStage: d.toStage, source: d.source, handOff: false, opId: d.opId });
    });
    return { answers, events };
  }

  it("should leave B actionable after A's Start researching settles at a new index", async () => {
    const t = mountPage({ rows: twoFresh, writer: true });
    const { answers, events } = withAdapter(t);
    const [a, b] = t.box.rows;
    t.q('[data-region="dawn"] [data-lead-key="0"] [data-lead-action="start-research"]').click();
    t.flush();
    assert.equal(t.q('[data-region="dawn"] [data-lead-key="0"]').getAttribute("aria-busy"), "true", "A is saving");
    t.reorder([b, a]);
    emit(t, "jb:pipeline:rendered");
    await settle(t);
    assert.equal(answers.length, 1);
    answers[0]({ ok: true, fromStage: "new", toStage: "researching", patches: [{ column: "M", value: "Researching" }] });
    await settle(t);
    emit(t, "jb:pipeline:rendered");
    assert.deepEqual(events, [{ jobKey: 1, originalJobKey: "0" }], "the adapter reports A at its new index");
    assert.equal(a.status, "Researching", "the adapter moved A");
    assert.equal(b.status, "New", "B is untouched");
    const bCard = t.q('[data-region="dawn"] [data-lead-key="0"]');
    assert.match(bCard.textContent, /Beta Builder/);
    assert.equal(bCard.getAttribute("aria-busy"), null, "B is not left saving");
    assert.equal(bCard.querySelectorAll("button[disabled]").length, 0, "B's buttons work");
    assert.equal(t.q('[data-region="dawn"] [aria-busy="true"]') === null, true, "no card is left saving");
  });

  it("should free A's card and say so when the move fails after a reorder", async () => {
    const t = mountPage({ rows: twoFresh, writer: true });
    const moves = [];
    t.document.addEventListener("jb:pipeline:move", (e) => moves.push(e.detail));
    const [a, b] = t.box.rows;
    t.q('[data-region="dawn"] [data-lead-key="0"] [data-lead-action="pass"]').click();
    t.flush();
    t.reorder([b, a]);
    emit(t, "jb:write:failed", { jobKey: 1, originalJobKey: "0", kind: "pipeline:move", opId: moves[0].opId });
    emit(t, "jb:pipeline:rendered");
    assert.equal(t.q('[data-region="dawn"] [aria-busy="true"]') === null, true);
    const aCard = t.q('[data-region="dawn"] [data-lead-key="1"]');
    assert.match(aCard.textContent, /Alpha Analyst/);
    assert.match(aCard.textContent, /That did not save\. Nothing changed\./);
    assert.doesNotMatch(t.q('[data-region="dawn"] [data-lead-key="0"]').textContent, /did not save/);
  });
});

/* ------------------------------ B5 ------------------------------ */

describe("Sol autopilot-w2-train-B5 · a skipped follow-up stays in Skipped, drawn once", () => {
  function overdue(w, over = {}) {
    return [
      { status: "Applied", title: "Slipped Specialist", company: "Slate", link: "https://x.test/slipped", appliedDate: dayAgo(w, 9), followUpDate: dayAgo(w, 2), ...over },
      { status: "New", title: "Other Opening", company: "Northwind", link: "https://x.test/other", fitScore: 7, dateFoundRaw: dayAgo(w, 0) },
    ];
  }
  const followUp = (over = {}) => inboxItem({ id: "fu", kind: "follow-up", roleId: "posting:https://x.test/slipped", title: "Slipped Specialist", company: "Slate", summary: "Follow up today.", approveLabel: "Done", verbs: ["approve", "skip"], editTab: undefined, ...over });
  /* What W1's provider lists after Skip: the item, skipped until tomorrow. */
  const skipped = () => followUp({ state: "skipped", verbs: ["restore"], detail: "Hidden until tomorrow." });

  it("should keep an ordinary skipped follow-up out of Needs and draw it once, in Skipped", async () => {
    const inbox = createInboxProvider({ items: [followUp()] });
    const t = mountPage({ rows: overdue, inbox });
    t.q('[data-morning-action="skip"][data-morning-item="fu"]').click();
    inbox.answer(0, { ok: true, message: "Hidden until tomorrow." });
    inbox.setItems([skipped()], t.document);
    await settle(t);
    assert.equal(t.q('[data-region="today"] [data-morning-role="0"]') === null, true, "not back in Needs you today");
    assert.equal(t.q('[data-region="today"] [data-today-band="follow-up"]') === null, true);
    const card = t.q('details.morning-ready__skipped [data-morning-card][data-morning-item="fu"]');
    assert.ok(card, "drawn in Skipped");
    assert.equal(card.getAttribute("data-morning-role"), "0", "the skipped card names its role");
    assert.equal(countText(t, "Slipped Specialist"), 1, "the title is on the page once");
    assert.doesNotMatch(t.q('[data-region="today"]').textContent, /no follow-ups due/, "Needs does not claim no follow-up is due");
    assertNoRoleTwice(t);
  });

  it("should draw a skipped follow-up whose role now has a reply once, in Needs, with a line in Skipped", () => {
    const inbox = createInboxProvider({ items: [skipped()] });
    const t = mountPage({ rows: (w) => overdue(w, { responseFlag: "Yes", lastHeardFrom: dayAgo(w, 0) }), inbox });
    assert.ok(t.q('[data-region="today"] [data-today-band="reply"] [data-morning-role="0"]'), "the reply is in Needs you today");
    assert.equal(t.q('details.morning-ready__skipped [data-morning-card]') === null, true, "no second full card in Skipped");
    const line = t.q('details.morning-ready__skipped [data-morning-skipped-elsewhere="fu"]');
    assert.ok(line, "Skipped says where it went");
    assert.ok(line.querySelector('[data-morning-jump="needs"]'), "and jumps there");
    assertNoRoleTwice(t);
  });
});

/* ------------------------------ B6 ------------------------------ */

describe("Sol autopilot-w2-train-B6 · a broken inbox never looks empty or actionable", () => {
  function rowsWithFollowUp(w) {
    return [
      { status: "Applied", title: "Slipped Specialist", company: "Slate", link: "https://x.test/slipped", appliedDate: dayAgo(w, 9), followUpDate: dayAgo(w, 2) },
      { status: "New", title: "Other Opening", company: "Northwind", link: "https://x.test/other", fitScore: 7, dateFoundRaw: dayAgo(w, 0) },
    ];
  }
  const followUp = () => inboxItem({ id: "fu", kind: "follow-up", roleId: "posting:https://x.test/slipped", title: "Slipped Specialist", company: "Slate", summary: "Follow up today.", approveLabel: "Done", verbs: ["approve", "skip"], editTab: undefined });

  /* A provider that answers exactly `state`, with whatever methods it is given. */
  function rawProvider(state, methods = {}) {
    const calls = { refresh: 0, act: 0 };
    const provider = {
      version: 1,
      getState: () => state,
      refresh: () => { calls.refresh += 1; return Promise.resolve(); },
      act: () => { calls.act += 1; return Promise.resolve({ ok: true }); },
      ...methods,
    };
    for (const [k, v] of Object.entries(methods)) if (v === undefined) delete provider[k];
    return { provider, calls };
  }

  /* W1's provider when the local helper answers HTTP 500 (inbox-data.js loadServer). */
  const http500 = (items) => ({ status: "ready", applications: "failed", reason: "Prepared applications did not load: The local helper answered 500.", items, updatedAt: "2026-12-11T07:00:00.000Z" });

  it("should show a failed application load in Ready with Try again, never 'Nothing is waiting'", async () => {
    const inbox = rawProvider(http500([]));
    const t = mountPage({ rows: rowsWithFollowUp, inbox });
    const ready = t.ready();
    assert.doesNotMatch(ready.textContent, /Nothing is waiting/);
    assert.equal(ready.getAttribute("data-morning-state"), "failed");
    assert.match(ready.textContent, /Prepared applications did not load: The local helper answered 500\./);
    const retry = ready.querySelector('[data-morning-action="inbox-retry"]');
    assert.ok(retry, "Try again is offered");
    retry.click();
    await settle(t);
    assert.equal(inbox.calls.refresh, 1);
  });

  it("should keep a valid follow-up card actionable beside the application failure", () => {
    const inbox = rawProvider(http500([followUp()]));
    const t = mountPage({ rows: rowsWithFollowUp, inbox });
    const ready = t.ready();
    assert.match(ready.textContent, /Prepared applications did not load/);
    const done = ready.querySelector('[data-morning-action="approve"][data-morning-item="fu"]');
    assert.ok(done, "Done is drawn on the follow-up");
    done.click();
    assert.equal(inbox.calls.act, 1, "and it reaches act()");
    assert.equal(ready.getAttribute("data-morning-count"), "1");
  });

  it("should treat a ready answer without an items list as failed", () => {
    const inbox = rawProvider({ status: "ready", applications: "ok" });
    const t = mountPage({ rows: rowsWithFollowUp, inbox });
    const ready = t.ready();
    assert.doesNotMatch(ready.textContent, /Nothing is waiting/);
    assert.equal(ready.getAttribute("data-morning-state"), "failed");
    assert.ok(ready.querySelector('[data-morning-action="inbox-retry"]'));
  });

  it("should draw no button for a provider without act(), say approvals did not load and give the roles back to their sections", () => {
    const inbox = rawProvider({ status: "ready", applications: "ok", items: [followUp()] }, { act: undefined });
    const t = mountPage({ rows: rowsWithFollowUp, inbox });
    const ready = t.ready();
    assert.equal(ready.querySelector("[data-morning-action]") === null, true, "no button that does nothing");
    assert.equal(ready.getAttribute("data-morning-state"), "failed");
    assert.match(ready.textContent, /Approvals did not load\. Nothing was approved or sent\./);
    assert.ok(t.q('[data-region="today"] [data-today-band="follow-up"] [data-morning-role="0"]'), "the follow-up is back in Needs you today");
    assertNoRoleTwice(t);
  });

  it("should not say the same failure twice when the provider's reason already says it", () => {
    const inbox = rawProvider({ status: "failed", applications: "failed", reason: "Couldn't load what's ready. Try again.", items: [] });
    const t = mountPage({ rows: rowsWithFollowUp, inbox });
    assert.equal(countText(t, "Couldn't load what's ready"), 1);
  });
});

/* ------------------------------ S1 ------------------------------ */

describe("Sol autopilot-w2-train-S1 · a repaint keeps the Skipped list open and focus in place", () => {
  function rows(w) {
    return [
      { status: "New", title: "Growth Analyst", company: "Northwind", link: "https://x.test/growth", fitScore: 9, dateFoundRaw: dayAgo(w, 0) },
      { status: "New", title: "Ops Lead", company: "Fabrikam", link: "https://x.test/ops", fitScore: 6, dateFoundRaw: dayAgo(w, 1) },
    ];
  }
  const open = () => inboxItem({ id: "app", roleId: "posting:https://x.test/growth" });
  const skippedOne = () => inboxItem({ id: "two", roleId: "posting:https://x.test/ops", title: "Ops Lead", company: "Fabrikam", state: "skipped", verbs: ["restore"] });

  it("should keep an open Skipped list open, with focus on its Restore, across a refresh", () => {
    const inbox = createInboxProvider({ items: [open(), skippedOne()] });
    const t = mountPage({ rows, inbox });
    t.q("details.morning-ready__skipped").setAttribute("open", "");
    t.q('[data-morning-action="restore"][data-morning-item="two"]').focus();
    inbox.setItems([open(), skippedOne()], t.document);
    t.flush();
    assert.equal(t.q("details.morning-ready__skipped").hasAttribute("open"), true, "still open");
    assert.ok(t.document.activeElement === t.q('[data-morning-action="restore"][data-morning-item="two"]'), "focus is on Restore");
  });

  /* UX Today take A: the run controls moved to Settings; the slot Today
     keeps (Sheet-save problems) is moved, not rebuilt, the same way. */
  it("should keep focus on a control inside W1's Sheet-save problems slot across a repaint", () => {
    const inbox = createInboxProvider({ items: [open()] });
    const t = mountPage({ rows, inbox });
    const slot = t.q('[data-inbox-slot="incidents"]');
    const btn = t.document.createElement("button");
    btn.setAttribute("data-inbox-incident-dismiss", "wi-1");
    btn.textContent = "Dismiss";
    slot.appendChild(btn);
    btn.focus();
    inbox.setItems([open()], t.document);
    t.flush();
    assert.ok(t.document.activeElement === btn, "the same button keeps focus");
  });

  it("should put focus on the Ready heading when the focused card has left", () => {
    const inbox = createInboxProvider({ items: [open()] });
    const t = mountPage({ rows, inbox });
    t.q('[data-morning-action="approve"][data-morning-item="app"]').focus();
    inbox.setItems([], t.document);
    t.flush();
    assert.ok(t.document.activeElement === t.q("#morning-section-ready-title"), "focus is never left on body");
  });
});

/* ------------------------------ S2 ------------------------------ */

describe("Sol autopilot-w2-train-S2 · every cold role can be reached from Let these go", () => {
  function sixCold(w) {
    return Array.from({ length: 6 }, (_, i) => ({
      status: "Applied", title: `Cold Role ${i + 1}`, company: `Cold Co ${i + 1}`, link: `https://x.test/cold-${i}`, appliedDate: dayAgo(w, 60 + i),
    }));
  }

  it("should count six, draw five and open the sixth from its section", () => {
    const t = mountPage({ rows: sixCold, writer: true });
    const section = t.q('[data-region="dawn"] [data-morning-section="letgo"]');
    assert.equal(section.getAttribute("data-morning-count"), "6");
    assert.equal(section.querySelectorAll(".brief-letgo__row[data-morning-card]").length, 5);
    const more = section.querySelector("[data-letgo-more]");
    assert.ok(more, "a control, not plain text");
    assert.equal(more.textContent, "Show 1 more");
    assert.equal(more.getAttribute("aria-expanded"), "false");
    more.click();
    t.flush();
    const after = t.q('[data-region="dawn"] [data-morning-section="letgo"]');
    assert.equal(after.querySelectorAll(".brief-letgo__row[data-morning-card]").length, 6);
    assert.equal(after.querySelector("[data-letgo-more]").getAttribute("aria-expanded"), "true");
    const sixth = after.querySelectorAll(".brief-letgo__row[data-morning-card]")[5];
    sixth.querySelector("[data-brief-open]").click();
    assert.equal(t.opened.length, 1);
    assert.match(t.box.rows[Number(t.opened[0])].title, /Cold Role/);
  });
});

/* ------------------------------ S3 ------------------------------ */

describe("Sol autopilot-w2-train-S3 · the new-reply jump goes where the reply is drawn", () => {
  it("should jump to Ready when the inbox owns the replied role", () => {
    const data = (() => {
      const env = createBoardEnv({ html: "" });
      vm.runInNewContext(read("morning-data.js"), env.window, { filename: "morning-data.js" });
      return env.window.JobBoredMorning.data;
    })();
    const recap = { sinceLabel: "since yesterday", newCount: 0, strongCount: 0, newKeys: [], replyCount: 1, replyKeys: ["3"] };
    const toReady = data.changedOf({ recap, byKey: { 3: "ready" }, inbox: null, readyShown: true });
    assert.equal(toReady.lines.find((l) => l.id === "replies").jump, "ready");
    const toNeeds = data.changedOf({ recap, byKey: { 3: "needs" }, inbox: null, readyShown: true });
    assert.equal(toNeeds.lines.find((l) => l.id === "replies").jump, "needs");
  });

  it("should carry the replied rows' keys in the Brief's recap", () => {
    const env = createBoardEnv({ html: "" });
    const w = env.window;
    vm.runInNewContext(read("dawn-data.js"), w, { filename: "dawn-data.js" });
    const dd = w.JobBoredDawn.data;
    const then = [
      { key: "0", stage: "applied", title: "Quiet", company: "Quill", jobUrl: "https://x.test/q" },
      { key: "1", stage: "applied", title: "Owed", company: "Orbit", jobUrl: "https://x.test/o" },
    ];
    const now = new w.Date();
    const seen = dd.snapshotOf(then, new w.Date(now.getTime() - 86400000), "sheet-1");
    const recap = dd.buildRecap([then[0], { ...then[1], responseFlag: "Yes" }], now, seen, "sheet-1");
    assert.equal(recap.replyCount, 1);
    assert.deepEqual(plain(recap.replyKeys), ["1"]);
  });
});
