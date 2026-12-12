/* W1-SRV-A and W1-SRV-B: which roles the unattended run works on, in what order, under which caps, and what it
   does next (prepare, draft, draft2, check), never anything the owner decides. */
import assert from "node:assert/strict";
import test from "node:test";
import {
  DEFAULT_SETTINGS, MAX_CANDIDATES, NO_EVIDENCE, RUN_DRAFT_INPUT, nextStep, nightKey, normalizeCandidates, normalizeSettings, roleKey, runActionId, selectRoles,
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
 * @param {{ roles?: Map<string, any>, skipped?: Set<string>, failures?: (roleId: string, url: string) => number, settings?: typeof settings, drafting?: boolean }} [options]
 */
const select = (candidates, options = {}) => selectRoles({
  candidates, roles: options.roles ?? new Map(), skipped: options.skipped ?? new Set(),
  failures: options.failures ?? (() => 0), settings: options.settings ?? settings, drafting: options.drafting,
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
  const prepare = { act: { type: "prepare", actionId: id, step: "prepare", input: { runId: context.runId } } };
  assert.deepEqual(nextStep(null, context), prepare);
  assert.deepEqual(nextStep(stored(), context), prepare);
  const queued = stored({ prepare: { runId: context.runId, at: "" }, jobs: { research: { status: "queued", actionId: id }, draft: null, form: null, audit: null } });
  assert.deepEqual(nextStep(queued, context), { wait: true });
  assert.deepEqual(nextStep(stored({ prepare: { runId: context.runId, at: "" }, dossier: { status: "ready" } }), context).outcome, "researched", "drafting off: a ready dossier is as far as it goes");
  assert.deepEqual(nextStep(stored({ dossier: { status: "ready" } }), context), prepare, "a New role is marked prepared before any work, even with a dossier");
  const blocked = stored({ dossier: { status: "blocked", reason: "The posting did not load.", retryable: true }, jobs: { research: { status: "blocked", actionId: id }, draft: null, form: null, audit: null } });
  assert.deepEqual(nextStep(blocked, context), { outcome: "needs_you", detail: "The posting did not load.", retryable: true });
  const failed = stored({ jobs: { research: { status: "failed", actionId: id, error: "boom" }, draft: null, form: null, audit: null } });
  assert.equal(nextStep(failed, context).outcome, "needs_you");
  const lastNight = stored({ prepare: { runId: "night-2026-12-10", at: "" }, dossier: { status: "blocked", retryable: true }, jobs: { research: { status: "blocked", actionId: "ap.night-2026-12-10.0123456789abcdef.prepare" }, draft: null, form: null, audit: null } });
  assert.deepEqual(nextStep(lastNight, context), prepare, "a retryable failure from an earlier night is prepared again");
  assert.equal(nextStep(lastNight, { ...context, sent: true }).outcome, "needs_you", "but only once per run");
  assert.equal(nextStep(stored({ stage: "Applied" }), context).outcome, "left_alone");
  const owner = stored({ jobs: { research: null, draft: { status: "running", actionId: "owner-draft" }, form: null, audit: null } });
  assert.equal(nextStep(owner, context).outcome, "left_alone");
});

test("loosened 'already done' rule: with drafting a researched role still has work; checked documents are done", () => {
  const prepared = { prepare: { runId: "x", at: "" } };
  const researched = candidate("researched");
  const role = stored({ ...prepared, dossier: { status: "ready", version: "d1" } });
  const roles = new Map([[researched.roleId, role]]);
  assert.equal(select([researched], { roles }).counts.alreadyDone, 1, "without drafting it is done");
  assert.deepEqual(select([researched], { roles, drafting: true }).chosen.map((entry) => entry.roleId), [researched.roleId], "with drafting it is chosen");
  const stale = stored({ ...prepared, dossier: { status: "ready", version: "d2" }, packet: { version: "p1", dossierVersion: "d1" } });
  assert.equal(select([researched], { roles: new Map([[researched.roleId, stale]]), drafting: true }).chosen.length, 1, "documents from an older posting are redrafted");
  const unchecked = stored({ ...prepared, dossier: { status: "ready", version: "d1" }, packet: { version: "p1", dossierVersion: "d1" } });
  assert.equal(select([researched], { roles: new Map([[researched.roleId, unchecked]]), drafting: true }).chosen.length, 1, "current documents without checks are checked");
  const done = stored({ ...unchecked, applying: { attemptId: "a", status: "ready-for-review" } });
  const result = select([researched], { roles: new Map([[researched.roleId, done]]), drafting: true });
  assert.equal(result.chosen.length, 0);
  assert.equal(result.counts.alreadyDone, 1, "checked documents for the current posting are done");
});

test("next step with drafting: draft, wait, check, then ready, documents ready or needs you", () => {
  const context = { runId: "night-2026-12-11", key: "0123456789abcdef", sent: false };
  const on = { ...context, drafting: { allowed: true, left: 5, reason: "" } };
  const ids = /** @type {const} */ (["prepare", "draft", "draft2", "check"]).map((step) => runActionId(context.runId, context.key, step));
  const base = { prepare: { runId: context.runId, at: "" }, dossier: { status: "ready", version: "d1" } };
  const draft = { act: { type: "draft", actionId: ids[1], step: "draft", input: { ...RUN_DRAFT_INPUT, dossierVersion: "d1" } } };
  assert.deepEqual(nextStep(stored(base), on), draft);
  assert.deepEqual(RUN_DRAFT_INPUT, { audience: "job", style: "office-v3" });
  assert.equal(nextStep(stored(base), { ...on, drafting: { allowed: true, left: 0, reason: "" } }).outcome, "researched", "the documents cap");
  assert.deepEqual(nextStep(stored(base), { ...context, drafting: { allowed: false, left: 0, reason: NO_EVIDENCE } }), { outcome: "researched", detail: NO_EVIDENCE });
  const jobs = (/** @type {Record<string, any>} */ extra) => ({ research: null, draft: null, form: null, audit: null, ...extra });
  assert.deepEqual(nextStep(stored({ ...base, jobs: jobs({ draft: { status: "running", actionId: ids[1] } }) }), on), { wait: true });
  const failed = nextStep(stored({ ...base, jobs: jobs({ draft: { status: "failed", actionId: ids[1], error: "The export could not publish all six checked files." } }) }), on);
  assert.deepEqual(failed, { outcome: "needs_you", detail: "The export could not publish all six checked files.", retryable: true });
  const lost = nextStep(stored({ ...base, dossier: { status: "ready", version: "d2" }, jobs: jobs({ draft: { status: "superseded", actionId: ids[1] } }) }), on);
  assert.deepEqual(lost, { act: { type: "draft", actionId: ids[2], step: "draft2", input: { ...RUN_DRAFT_INPUT, dossierVersion: "d2" } } }, "one more try under .draft2");
  assert.equal(nextStep(stored({ ...base, dossier: { status: "ready", version: "d3" }, jobs: jobs({ draft: { status: "superseded", actionId: ids[2] } }) }), on).outcome, "needs_you", "and no third");
  const written = { ...base, packet: { version: "p1", dossierVersion: "d1" }, jobs: jobs({ draft: { status: "complete", actionId: ids[1] } }) };
  assert.deepEqual(nextStep(stored(written), on), { act: { type: "applying", actionId: ids[3], step: "check", input: {} } });
  assert.deepEqual(nextStep(stored(written), { ...on, drafting: { allowed: false, left: 0, reason: "off" } }).act?.type, "applying", "checks need no new documents");
  const checking = { ...written, applying: { attemptId: ids[3], status: "preparing" }, jobs: jobs({ form: { status: "running", actionId: ids[3] } }) };
  assert.deepEqual(nextStep(stored(checking), on), { wait: true });
  const ready = { ...written, applying: { attemptId: ids[3], status: "ready-for-review", handoff: { status: "ready-for-review" }, audit: { status: "verified" }, form: { status: "verified" } } };
  assert.equal(nextStep(stored(ready), on).outcome, "ready");
  const formBlocked = { ...written, applying: { attemptId: ids[3], status: "blocked", handoff: { status: "blocked", detail: "x" }, audit: { status: "verified" }, form: { status: "blocked", detail: "The form needs a sign-in." } } };
  assert.deepEqual(nextStep(stored(formBlocked), on), { outcome: "documents_ready", detail: "The form needs a sign-in." });
  const auditFailed = { ...written, applying: { attemptId: ids[3], status: "blocked", handoff: { status: "blocked" }, audit: { status: "needs-evidence" }, form: { status: "verified" } } };
  assert.equal(nextStep(stored(auditFailed), on).detail, "The fact check found wording it could not back up.");
  const reader = { code: "reader_missing", message: "This computer is missing the PDF reader the fact check uses (pdftotext, from Poppler), so the PDF files were not checked. Install Poppler, then check the documents again." };
  const unread = { ...auditFailed, applying: { ...auditFailed.applying, audit: { status: "needs-evidence", issues: [reader] } } };
  assert.deepEqual(nextStep(stored(unread), on), { outcome: "needs_you", detail: reader.message }, "a missing reader is named, and the role still needs you");
  const superseded = { ...written, applying: { attemptId: ids[3], status: "superseded" } };
  assert.equal(nextStep(stored(superseded), on).outcome, "needs_you", "a check stopped under it is not started again in the same run");
  for (const step of [nextStep(stored(base), on), nextStep(stored(written), on), nextStep(null, on)]) {
    assert.ok("act" in step && ["prepare", "draft", "applying"].includes(step.act.type));
  }
});
