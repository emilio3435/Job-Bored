/* W1-SRV-A: which roles the unattended run works on, in what order, under which caps, and what it does next. */
import assert from "node:assert/strict";
import test from "node:test";
import {
  DEFAULT_SETTINGS, MAX_CANDIDATES, nextStep, nightKey, normalizeCandidates, normalizeSettings, roleKey, runActionId, selectRoles,
} from "../server/autopilot-plan.mjs";

const settings = { ...DEFAULT_SETTINGS };
/** @param {string} id @param {Record<string, unknown>} [extra] */
const candidate = (id, extra = {}) => ({
  roleId: `posting:https://jobs.example.com/${id}`, title: `Role ${id}`, company: `Employer ${id}`, url: `https://jobs.example.com/${id}`,
  stage: "New", fitScore: 8, favorite: false, dateFound: "2026-12-01", dismissed: false, location: "", source: "", ...extra,
});
/** @param {Record<string, unknown>} [extra] */
const stored = (extra = {}) => ({
  sheetId: "s", roleId: "r", snapshot: {}, stage: "New", dossier: null, packet: null, applying: null, decision: null, receipt: null,
  prepare: null, jobs: { research: null, draft: null, form: null, audit: null }, revision: 1, createdAt: "", updatedAt: "", ...extra,
});
/**
 * @param {ReturnType<typeof candidate>[]} candidates
 * @param {{ roles?: Map<string, any>, skipped?: Set<string>, failures?: (roleId: string, url: string) => number, settings?: typeof settings }} [options]
 */
const select = (candidates, options = {}) => selectRoles({
  candidates, roles: options.roles ?? new Map(), skipped: options.skipped ?? new Set(),
  failures: options.failures ?? (() => 0), settings: options.settings ?? settings,
});

test("defaults are the safe ones: off, 8 roles, 5 document sets, fit 7, 30 minutes, 02:00", () => {
  assert.deepEqual(DEFAULT_SETTINGS, { nightly: false, hour: 2, maxRoles: 8, maxDrafts: 5, fitThreshold: 7, activeMinutes: 30 });
});

test("settings: in-range changes apply, out-of-range and unknown ones are refused, never clamped", () => {
  assert.deepEqual(normalizeSettings({ nightly: true, maxRoles: 20, fitThreshold: 6.5 }), { ...DEFAULT_SETTINGS, nightly: true, maxRoles: 20, fitThreshold: 6.5 });
  for (const bad of [{ maxRoles: 0 }, { maxRoles: 21 }, { maxDrafts: 11 }, { fitThreshold: 10.5 }, { activeMinutes: 4 }, { activeMinutes: 61 }, { hour: 24 }, { hour: 1.5 }, { nightly: "yes" }, { surprise: 1 }]) {
    assert.throws(() => normalizeSettings(bad), { code: "autopilot_bad_settings", status: 400 }, JSON.stringify(bad));
  }
});

test("rows: only the named fields, with limits; rows without a role id are dropped; more than 2,000 is refused", () => {
  const [one] = normalizeCandidates([{ ...candidate("a"), title: `  ${"x".repeat(400)} `, fitScore: "8.5", favorite: "TRUE", secret: "drop me", stage: "Discovered" }, { title: "no id" }]);
  assert.equal(one.title.length, 300);
  assert.equal(one.fitScore, 8.5);
  assert.equal(one.favorite, true);
  assert.equal(one.stage, "New");
  assert.equal(/** @type {any} */ (one).secret, undefined);
  assert.equal(normalizeCandidates([{ roleId: "has space" }]).length, 0);
  assert.throws(() => normalizeCandidates(Array.from({ length: MAX_CANDIDATES + 1 }, (_, i) => candidate(String(i)))), { code: "autopilot_too_many_rows" });
  assert.equal(normalizeCandidates([{ ...candidate("b"), fitScore: "" }])[0].fitScore, null);
});

test("qualification: one case per rule", () => {
  const ok = candidate("ok");
  const cases = [
    ["stage other than New or Researching", candidate("applied", { stage: "Applied" }), {}, "considered"],
    ["dismissed", candidate("gone", { dismissed: true }), {}, "considered"],
    ["job board", candidate("lnk", { url: "https://www.linkedin.com/jobs/view/1" }), {}, "jobBoard"],
    ["not a web link", candidate("ftp", { url: "ftp://jobs.example.com/x" }), {}, "badLink"],
    ["no Fit Score", candidate("nofit", { fitScore: null }), {}, "noScore"],
    ["below the threshold", candidate("low", { fitScore: 6.9 }), {}, "belowFit"],
    ["skipped by the owner", candidate("skip"), { skipped: true }, "skippedByYou"],
    ["sent back to New after work was done", candidate("back"), { role: stored({ dossier: { status: "ready" } }) }, "sentBack"],
    ["decision hold", candidate("hold"), { role: stored({ decision: "hold" }) }, "decided"],
    ["decision pass", candidate("pass"), { role: stored({ decision: "pass" }) }, "decided"],
    ["owner's own job busy", candidate("busy"), { role: stored({ stage: "Researching", jobs: { research: { status: "running", actionId: "owner-1" }, draft: null, form: null, audit: null } }) }, "busy"],
    ["failed in two earlier runs at this link", candidate("twice"), { failures: 2 }, "failedTwice"],
    ["the posting needs the owner (not retryable)", candidate("nr"), { role: stored({ prepare: { runId: "x", at: "" }, dossier: { status: "blocked", retryable: false, role: { url: "https://jobs.example.com/nr" } } }) }, "needsYou"],
    ["already researched", candidate("done"), { role: stored({ prepare: { runId: "x", at: "" }, dossier: { status: "ready" } }) }, "alreadyDone"],
    ["the workflow has it at a later stage", candidate("later"), { role: stored({ stage: "Applied" }) }, "otherStage"],
  ];
  for (const [name, row, setup, counter] of cases) {
    const roles = new Map(setup.role ? [[row.roleId, setup.role]] : []);
    const result = select([row, ok], {
      roles, skipped: new Set(setup.skipped ? [row.roleId] : []), failures: (roleId) => roleId === row.roleId ? setup.failures ?? 0 : 0,
    });
    assert.deepEqual(result.chosen.map((entry) => entry.roleId), [ok.roleId], name);
    if (counter === "considered") assert.equal(result.counts.considered, 1, name);
    else assert.equal(result.counts[/** @type {keyof typeof result.counts} */ (counter)], 1, name);
  }
  const retry = select([candidate("again")], { failures: () => 1, roles: new Map([[candidate("again").roleId, stored({ prepare: { runId: "x", at: "" }, dossier: { status: "blocked", retryable: true, role: { url: "https://jobs.example.com/again" } } })]]) });
  assert.equal(retry.chosen.length, 1, "one earlier retryable failure is tried again");
});

test("order: Researching first, then fit, favorite, newest found, role id; capped at maxRoles", () => {
  const rows = [
    candidate("b", { fitScore: 9 }),
    candidate("a", { fitScore: 9 }),
    candidate("fav", { fitScore: 9, favorite: true }),
    candidate("newer", { fitScore: 9, dateFound: "2026-12-09" }),
    candidate("top", { fitScore: 10 }),
    candidate("res", { fitScore: 7, stage: "Researching" }),
  ];
  const ids = select(rows).chosen.map((entry) => entry.roleId.split("/").pop());
  assert.deepEqual(ids, ["res", "top", "fav", "newer", "a", "b"]);
  assert.equal(select(rows, { settings: { ...settings, maxRoles: 2 } }).chosen.length, 2);
  const many = Array.from({ length: 12 }, (_, i) => candidate(`m${i}`));
  const result = select(many);
  assert.equal(result.chosen.length, 8);
  assert.equal(result.eligible, 12);
});

test("night key: before 02:00 belongs to the previous night; ids are fixed per run, role and step", () => {
  assert.equal(nightKey(new Date(2026, 11, 11, 1, 59), 2), "night-2026-12-10");
  assert.equal(nightKey(new Date(2026, 11, 11, 2, 0), 2), "night-2026-12-11");
  assert.equal(nightKey(new Date(2026, 11, 11, 23, 0), 2), "night-2026-12-11");
  const key = roleKey("sheet", "role");
  assert.match(key, /^[0-9a-f]{16}$/);
  assert.equal(key, roleKey("sheet", "role"));
  assert.notEqual(key, roleKey("sheet2", "role"));
  assert.equal(runActionId("night-2026-12-11", key, "prepare"), `ap.night-2026-12-11.${key}.prepare`);
});

test("next step: prepare, wait, then a final outcome; never anything the owner decides", () => {
  const context = { runId: "night-2026-12-11", key: "0123456789abcdef", sent: false };
  const id = runActionId(context.runId, context.key, "prepare");
  assert.deepEqual(nextStep(null, context), { act: { type: "prepare", actionId: id } });
  assert.deepEqual(nextStep(stored(), context), { act: { type: "prepare", actionId: id } });
  const queued = stored({ prepare: { runId: context.runId, at: "" }, jobs: { research: { status: "queued", actionId: id }, draft: null, form: null, audit: null } });
  assert.deepEqual(nextStep(queued, context), { wait: true });
  assert.deepEqual(nextStep(stored({ dossier: { status: "ready" } }), context).outcome, "researched");
  const blocked = stored({ dossier: { status: "blocked", reason: "The posting did not load.", retryable: true }, jobs: { research: { status: "blocked", actionId: id }, draft: null, form: null, audit: null } });
  assert.deepEqual(nextStep(blocked, context), { outcome: "needs_you", detail: "The posting did not load.", retryable: true });
  const failed = stored({ jobs: { research: { status: "failed", actionId: id, error: "boom" }, draft: null, form: null, audit: null } });
  assert.equal(nextStep(failed, context).outcome, "needs_you");
  const lastNight = stored({ prepare: { runId: "night-2026-12-10", at: "" }, dossier: { status: "blocked", retryable: true }, jobs: { research: { status: "blocked", actionId: "ap.night-2026-12-10.0123456789abcdef.prepare" }, draft: null, form: null, audit: null } });
  assert.deepEqual(nextStep(lastNight, context), { act: { type: "prepare", actionId: id } }, "a retryable failure from an earlier night is prepared again");
  assert.equal(nextStep(lastNight, { ...context, sent: true }).outcome, "needs_you", "but only once per run");
  assert.equal(nextStep(stored({ stage: "Applied" }), context).outcome, "left_alone");
  const owner = stored({ jobs: { research: null, draft: { status: "running", actionId: "owner-draft" }, form: null, audit: null } });
  assert.equal(nextStep(owner, context).outcome, "left_alone");
});
