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
    assert.equal(t.q("[data-morning-card][data-morning-item]"), null, "no inbox card is drawn for a row that is gone");
    assert.deepEqual(t.announced.slice(before), [], "a late answer from the ended session is not announced");
  });
});
