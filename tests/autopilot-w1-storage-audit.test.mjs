/**
 * WAVE8 section 3 item 4 · the storage audit.
 *
 * Every localStorage, sessionStorage and IndexedDB key a script of this
 * repository writes that can hold role text (title, company, link, notes,
 * résumé or letter text), who writes it, whether it is owner-tagged
 * (owner-records.js), and what happens to it at Sign out, at expiry (or a
 * 401) and when a different Google account signs in on a new page.
 *
 * The keys this program or the workflow dossier writes are owner-tagged and
 * checked at run time below with the REAL modules. The rest predate this
 * program and are listed with a recommendation; they are not changed here.
 *
 * The static check fails when a page script starts writing browser storage
 * and is not in WRITERS: add the key to AUDIT (and to owner-records.js
 * OWNED when it holds role text and belongs to this program).
 */
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { gate, roleTextIn, signOutWall } from "./signout-wall-harness.mjs";

const REPO = new URL("../", import.meta.url);

/* ---------------- the audit ---------------- */

/** Keys that can hold role text. `owned`: in owner-records.js OWNED. */
export const AUDIT = [
  // This program and the workflow dossier: owner-tagged. Sign out and expiry drop them; another
  // account's sign-in deletes them; a reload or app relaunch keeps them for their account.
  { key: "jobBored:workflowAction:v1:<actionId>", writer: "role-workflow.js", holds: "the role's snapshot (title, company, link) and the queued action", owned: true },
  { key: "jobBored:writeIncident:v1", writer: "sheets-writeback.js", holds: "both roles' titles, companies and the values a wrong-row save wrote", owned: true },
  { key: "jb-v2-flowing-recents", writer: "flowing-store.js", holds: "recently opened roles' titles and companies", owned: true },
  { key: "jobBored:inbox:skip:v1:<sheetId>", writer: "inbox-data.js", holds: "today's skips, keyed by the role's posting link", owned: true },
  // Kept as they are, with the reason.
  { key: "jb-brief-seen", writer: "dawn.js", holds: "hashed row identities only (no text); dropped at sign-out and expiry, kept for another account",
    owned: false, recommend: "owner-tag it when dawn.js's recap baseline can wait for the account: a hash of a known link is guessable" },
  { key: "jobBored:fixtureSheet:<previewId>", writer: "role-workflow-fixture.js", holds: "the local preview Sheet (synthetic roles, plus roleWorkflowPreviewRoles from config)",
    owned: false, recommend: "none: preview only (never in the Mac app) and no account's data" },
  // Predate this program: reported, not changed.
  { key: "jobbored.favorites.pending", writer: "sheets-read-load.js / sheets-writeback.js", holds: "favourites not yet in the Sheet, keyed by link or title|company",
    owned: false, recommend: "owner-tag (it is a queued write: post only for its account); today it survives sign-out" },
  { key: "jb_enrichment_v1", writer: "posting-enrichment.js", holds: "posting enrichment by link (summary, requirements text)",
    owned: false, recommend: "drop at sign-out and owner-tag; a cache, so dropping loses nothing" },
  { key: "jb_ats_scorecard_v1", writer: "materials-state.js", holds: "ATS scorecards keyed by title::company::location",
    owned: false, recommend: "drop at sign-out and owner-tag; a cache" },
  { key: "jb_viewedKeys", writer: "pipeline-controller.js", holds: "the board's viewed card keys (row positions or links)",
    owned: false, recommend: "drop at sign-out; low value" },
  { key: "jb_oneflow_draft_resumeText", writer: "onboarding-flow.js / user-content-store.js", holds: "the résumé text typed during onboarding",
    owned: false, recommend: "owner-tag or clear once saved to IndexedDB; it is résumé text on disk" },
  { key: "command_center_hunts_cache_v1", writer: "hunts-store.js", holds: "saved hunts (target titles, companies) and recent runs' hits",
    owned: false, recommend: "drop at sign-out; the worker holds the truth" },
  { key: "command_center_discovery_run_state", writer: "discovery-run-tracker.js", holds: "the last discovery run's progress (company names being checked)",
    owned: false, recommend: "drop at sign-out" },
  { key: "IndexedDB command-center-user-content (resumeVersions, writingSamples, generatedDrafts, settings)", writer: "user-content-store.js",
    holds: "résumés, writing samples, generated letters and résumés per role", owned: false,
    recommend: "the owner's profile, deleted by Clear settings only; decide whether it is per Google account before multi-account use" },
  { key: "IndexedDB jobbored-leads", writer: "leads-core.js (leads.js, leads-tune.js)", holds: "leads (titles, companies, links) found for the owner",
    owned: false, recommend: "owner-tag the records or drop at sign-out" },
];

/** Page scripts that write browser storage (setItem or IndexedDB), and why each is in or out of AUDIT. */
const WRITERS = {
  "role-workflow-fixture.js": "AUDIT", "dawn.js": "AUDIT", "sheets-read-load.js": "AUDIT", "posting-enrichment.js": "AUDIT",
  "materials-state.js": "AUDIT", "pipeline-controller.js": "AUDIT", "onboarding-flow.js": "AUDIT", "user-content-store.js": "AUDIT",
  "hunts-store.js": "AUDIT", "discovery-run-tracker.js": "AUDIT", "leads-core.js": "AUDIT",
  "owner-records.js": "writes the four owned keys for role-workflow, sheets-writeback, flowing-store and inbox-data",
  "auth-session.js": "the sign-in marker and this tab's token with its owner tag (no role text)",
  "app-config-core.js": "a one-time flag", "config-overrides.js": "Settings (Sheet id, client id, transport)",
  "desktop-handoff.js": "copies the carry-listed keys into the app as they are (owner tags travel with them)",
  "discovery-coach.js": "a done flag", "discovery-wizard-probes.js": "Settings overrides", "discovery-wizard-relay.js": "the relay's auth (no role text)",
  "jb-density.js": "a preference",
  "jb-run-moment.js": "the run card's seen and dismissed flags (sessionStorage, keyed by Sheet id and run id; no role text), dropped at sign-out",
  "jb-milestones.js": "milestone timestamps per Sheet (no role text)",
  "jb-momentum.js": "active days per Sheet (no role text)",
  "jb-history.js": "stage moves per Sheet (jb-history:<sheetId>): a hash of each role key, stage keys, times and move ids (no role text); kept at sign-out, read only with a live session", "jb-theme.js": "a preference", "model-catalog.js": "provider model lists",
  "oneflow-beat-fit.js": "a commit id", "pipeline.js": "column and view preferences", "settings-jb-v2-tab.js": "a flag",
  "settings-modal.js": "Settings and the consent flag; deletes the user-content database on Clear settings",
  "settings-profile-tab.js": "schedule and auto-refresh preferences", "sheet-access-setup.js": "the starter Sheet's pending header (sessionStorage)",
  "whats-next-banner.js": "a snooze flag and a count",
};

describe("WAVE8 item 4 · the storage audit", () => {
  it("every page script that writes browser storage is accounted for", () => {
    const writers = readdirSync(REPO).filter((name) => name.endsWith(".js")).filter((name) => {
      const text = readFileSync(new URL(name, REPO), "utf8");
      return /\.setItem\(/.test(text) || /indexedDB\.open\(|idb\.open\(/.test(text);
    }).sort();
    assert.deepEqual(writers.filter((name) => !WRITERS[name]), [], "a new storage writer: add it to WRITERS and its keys to AUDIT");
  });

  it("the keys this program and the dossier write are owner-tagged; the modules that keep them write only through owner-records.js", () => {
    const owner = readFileSync(new URL("owner-records.js", REPO), "utf8");
    for (const entry of AUDIT.filter((e) => e.owned)) {
      const literal = entry.key.replace(/<[^>]+>$/, "");
      assert.ok(owner.includes(`"${literal}"`), entry.key + " is in owner-records.js OWNED");
      for (const writer of entry.writer.split(" / ")) {
        assert.doesNotMatch(readFileSync(new URL(writer, REPO), "utf8"), /localStorage\.setItem\(/, writer + " keeps nothing outside owner-records.js");
      }
    }
  });

  it("every key not owner-tagged says why, or what to do", () => {
    for (const entry of AUDIT.filter((e) => !e.owned)) assert.ok(entry.recommend, entry.key);
  });
});

/* ---------------- the owned keys at run time (REAL modules) ---------------- */

const OWNED_KEYS = ["jobBored:workflowAction:v1:", "jobBored:writeIncident:v1", "jb-v2-flowing-recents", "jobBored:inbox:skip:v1:"];
const GROWTH = "https://example.invalid/jobs/preview-growth-analyst";
const CEDAR = "https://example.invalid/jobs/preview-revenue-operations";
const DAY = 86400000;

function localDay(ms) {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

const indexOf = (h, link) => h.jobs().findIndex((job) => job.link === link);
const ownedKeysIn = (h) => OWNED_KEYS.filter((prefix) => h.stored().some(([key]) => key.startsWith(prefix)));
const storedRoleText = (h) => h.stored().filter(([, v]) => roleTextIn(v).length).map(([k]) => k);

/** Account A holds every owned key: a queued move, a wrong-row incident, a recent role and a skip. */
async function everyOwnedKeyAsA(h) {
  await h.google.edit((rows) => { rows[4][13] = localDay(Date.now() - 40 * DAY); rows[4][15] = ""; });
  await h.signIn("tok-a");
  const letGo = h.inbox().getState().items.find((it) => it.id.startsWith("let-go:"));
  assert.ok(letGo, "a let-go item to skip");
  assert.equal((await h.inbox().act(letGo.id, "skip")).ok, true);
  h.window.JobBoredFlowing.recents.record({ jobKey: String(indexOf(h, GROWTH)), role: "Growth Analyst", company: "Northwind Studio" });
  const held = gate();
  h.net.holdSheetWrites = held.promise;
  const misplaced = h.adapter().move({ jobKey: indexOf(h, CEDAR), fromStage: "New", toStage: "Researching", source: "test" });
  await h.settle();
  await h.google.edit((rows) => { [rows[2], rows[3]] = [rows[3], rows[2]]; });
  held.open();
  h.net.holdSheetWrites = null;
  assert.equal((await misplaced).code, "wrong_row");
  await h.signIn("tok-a"); // the Sheet reloads after the owner's sort
  h.net.helper = "down";
  assert.equal((await h.adapter().move({ jobKey: indexOf(h, GROWTH), fromStage: "New", toStage: "Researching", source: "test" })).ok, true);
  await h.settle();
  assert.deepEqual(ownedKeysIn(h), OWNED_KEYS, "A holds every owned key");
  for (const [key, value] of h.stored()) {
    if (h.window.JobBoredOwner.owns(key)) assert.equal(JSON.parse(value).owner, "a:104200000000000000001", key);
  }
  return letGo.id;
}

describe("WAVE8 item 4 · every owned key at sign-out, at expiry and at another account's sign-in", () => {
  it("Sign out: every owned key is dropped", async () => {
    const h = signOutWall();
    await everyOwnedKeyAsA(h);
    h.signOut();
    await h.settle();
    assert.deepEqual(ownedKeysIn(h), []);
    assert.deepEqual(storedRoleText(h), []);
  });

  it("expiry: every owned key is dropped", async () => {
    const h = signOutWall();
    await everyOwnedKeyAsA(h);
    await h.expireSession();
    assert.equal(h.auth.getAccessToken(), null);
    assert.deepEqual(ownedKeysIn(h), []);
    assert.deepEqual(storedRoleText(h), []);
  });

  it("a different account signs in on a new page: every owned key is deleted, none drawn", async () => {
    const a = signOutWall();
    await everyOwnedKeyAsA(a);
    const b = signOutWall({ from: a });
    await b.signIn("tok-b");
    assert.deepEqual(ownedKeysIn(b), []);
    assert.deepEqual(storedRoleText(b), []);
    assert.deepEqual(roleTextIn(JSON.stringify(b.inbox().getState()) + b.slot.innerHTML), []);
  });

  it("the same account on a new page: every owned key is its own again (the skip still holds, the incident shows)", async () => {
    const a = signOutWall();
    const skipped = await everyOwnedKeyAsA(a);
    const again = signOutWall({ from: a });
    await again.signIn("tok-a");
    assert.equal(again.inbox().getState().items.find((it) => it.id === skipped)?.state, "skipped", "today's skip holds");
    assert.equal(again.incidents().length, 1);
    assert.equal(again.window.JobBoredFlowing.recents.list().length, 1);
    assert.ok(again.outbox().length + again.net.posted.filter((p) => p.type === "transition").length >= 1, "the move is queued or posted");
  });
});
