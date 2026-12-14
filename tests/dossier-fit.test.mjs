/* The fit the helper reports for a prepared role: true counts over the non-preferred requirements, taken before the
   dossier's display lists are cut to three and never counting the notes those lists carry. Sample data only. */
import assert from "node:assert/strict";
import test from "node:test";
import { buildRoleDossier } from "../server/role-dossier.mjs";
import { fitFromDossier } from "../server/dossier-fit.mjs";
import { buildInboxItems } from "../server/inbox-model.mjs";
import { GROWTH, SHEET, row, runToEnd, setupRun } from "./autopilot-fixtures.mjs";

const REQS = [
  "Manage partner marketing campaigns", "Measure pipeline attribution models", "Build lifecycle email programs",
  "Run quarterly budget planning", "Lead customer research interviews", "Write product launch briefs",
  "Operate marketing automation platforms", "Negotiate vendor media contracts",
];
const CLAIMS = REQS.slice(0, 7).map((text, i) => ({ id: `claim-${i}`, text: `I did this: ${text.toLowerCase()} for two accounts.`, status: "verified" }));
const role = { title: "Sample Role", company: "Fixture Co", url: "https://careers.example.com/x" };
const now = new Date("2026-12-09T12:00:00Z");

/** @param {string[]} required @param {any[]} claims @param {string[]} [preferred] */
function build(required, claims, preferred = []) {
  const description = ["Requirements", ...required.map((text) => `- ${text}.`), ...(preferred.length ? ["Preferred qualifications", ...preferred.map((text) => `- ${text}.`)] : [])].join("\n");
  return buildRoleDossier({ role, now, input: { description }, evidence: { revision: "rev-1", filename: "fixture", claims } });
}

test("8 required, 7 backed: true counts while the display lists stay cut to three", async () => {
  const dossier = await build(REQS, CLAIMS);
  assert.deepEqual(dossier.coverage, { total: 8, backed: 7, unbacked: 1 });
  assert.equal(dossier.matches.length, 3, "the dossier screen still shows the top three matches");
  assert.equal(dossier.gaps.length, 1);
  assert.deepEqual(fitFromDossier(dossier), { backed: 7, gaps: 1, total: 8 });
});

test("3 required, all backed: no gaps counted, the overlap note still shown", async () => {
  const dossier = await build(REQS.slice(0, 3), CLAIMS);
  assert.deepEqual(dossier.coverage, { total: 3, backed: 3, unbacked: 0 });
  assert.equal(dossier.gaps.length, 1);
  assert.equal(dossier.gaps[0].requirementId, undefined);
  assert.match(dossier.gaps[0].text, /excerpts show overlap/);
  assert.deepEqual(fitFromDossier(dossier), { backed: 3, gaps: 0, total: 3 });
});

test("no verified claims: no comparison, no counts, no fit", async () => {
  const unverified = CLAIMS.map((claim) => ({ ...claim, status: "unverified" }));
  for (const claims of [[], unverified]) {
    const dossier = await build(REQS, claims);
    assert.equal(dossier.coverage ?? null, null);
    assert.equal(fitFromDossier(dossier), null);
  }
});

test("preferred requirements are counted in neither number", async () => {
  const dossier = await build(REQS.slice(0, 2), CLAIMS, [REQS[2], REQS[7]]);
  assert.equal(dossier.requirements.filter((entry) => entry.kind === "preferred").length, 2);
  assert.deepEqual(dossier.coverage, { total: 2, backed: 2, unbacked: 0 });
  assert.deepEqual(fitFromDossier(dossier), { backed: 2, gaps: 0, total: 2 });
});

test("the dossier version is the one written before the counts existed", async () => {
  /* Values computed at 19a350c3: documents written then are not marked stale by this change. */
  assert.equal((await build(REQS, CLAIMS)).version, "dossier-10ec45f5fd8b3b3a5a74");
  assert.equal((await build(REQS.slice(0, 3), CLAIMS)).version, "dossier-ce4f16c10580aa8bf90e");
  assert.equal((await build(REQS, [])).version, "dossier-cb68ac77b1ced0314a1a");
});

const requirements = [{ id: "r1", kind: "must-have" }, { id: "r2", kind: "must-have" }, { id: "r3", kind: "must-have" }, { id: "r4", kind: "preferred" }];

test("a dossier stored before the counts: the lists are used only when they cover every requirement", () => {
  const complete = { status: "ready", requirements, matches: [{ requirementId: "r1" }, { requirementId: "r2" }], gaps: [{ requirementId: "r3", text: "Unconfirmed" }] };
  assert.deepEqual(fitFromDossier(complete), { backed: 2, gaps: 1, total: 3 });
  const allBacked = { ...complete, matches: [{ requirementId: "r1" }, { requirementId: "r2" }, { requirementId: "r3" }], gaps: [{ text: "The excerpts show overlap." }] };
  assert.deepEqual(fitFromDossier(allBacked), { backed: 3, gaps: 0, total: 3 }, "a note is not a gap");
  const cut = { ...complete, matches: [{ requirementId: "r1" }], gaps: [{ requirementId: "r3", text: "Unconfirmed" }] };
  assert.equal(fitFromDossier(cut), null, "lists that do not add up give no count");
  assert.equal(fitFromDossier({ ...complete, gaps: [{ text: "No approved evidence revision was available for this comparison." }], matches: [] }), null);
  assert.equal(fitFromDossier({ ...complete, requirements: [{ id: "r4", kind: "preferred" }], matches: [], gaps: [] }), null, "no requirements, no fit");
  assert.equal(fitFromDossier(null), null);
});

test("stored counts that do not hold together give no fit", () => {
  for (const coverage of [{ total: 3, backed: 2, unbacked: 2 }, { total: 0, backed: 0, unbacked: 0 }, { total: 2, backed: 1.5, unbacked: 0.5 }, { total: 2, backed: -1, unbacked: 3 }]) {
    assert.equal(fitFromDossier({ status: "ready", requirements, matches: [], gaps: [], coverage }), null, JSON.stringify(coverage));
  }
});

test("the inbox item carries the true fit", async () => {
  const dossier = await build(REQS, CLAIMS);
  const roleId = "posting:https://careers.example.com/x";
  const stored = {
    sheetId: "s", roleId, snapshot: role, stage: "New", dossier, packet: null, decision: null, receipt: null,
    prepare: { runId: "manual-1", at: "2026-12-09T12:05:00.000Z" }, applying: null,
    jobs: { research: { status: "complete", actionId: "r" }, draft: null, form: null, audit: null }, revision: 1, createdAt: "", updatedAt: "",
  };
  const [item] = buildInboxItems({ roles: [/** @type {any} */ (stored)], decisions: [], checks: new Map() });
  assert.deepEqual(item.fit, { backed: 7, gaps: 1, total: 8 });
});

test("the run log says how many requirements the résumé facts truly back", async (t) => {
  const fixture = await setupRun(t);
  fixture.operations.researchFor.set(GROWTH, (args) => build(REQS, CLAIMS).then((dossier) => ({ ...dossier, role: { ...dossier.role, url: args.role.url } })));
  fixture.store.replaceCandidates(SHEET, [row(GROWTH)], new Date().toISOString());
  const answer = await fixture.autopilot.start({ trigger: "manual", sheetId: SHEET });
  await runToEnd(fixture, answer.body.run.id);
  const log = fixture.store.events(answer.body.run.id).map((event) => event.message);
  assert.ok(log.includes("Northwind Studio, Growth Analyst: researched (7 of 8 requirements backed by your résumé facts)."), log.join("\n"));
});
