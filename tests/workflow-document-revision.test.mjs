/* ============================================================
   workflow-document-revision.test.mjs
   ------------------------------------------------------------
   The owner's document revisions stay honest end to end:
   - a letter revision is the whole letter, so a cleared paragraph
     never returns on a later edit;
   - the owner's wording is reported as theirs, never as verified
     evidence, and its questions count;
   - a résumé selection controls every line, the summary included;
   - a revision is bound to the packet it was made from, and
     preparation waits for a draft in progress;
   - a two-page résumé, even one long employer, passes the audit.
   ============================================================ */
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { buildDocx } from "../server/materials-export.mjs";
import { openPdfSession, pdfPageCount } from "../server/materials-pdf.mjs";
import { renderDocument } from "../server/materials-render.mjs";
import { buildEditorialRenderModel, renderWorkflowPacket } from "../server/workflow-editorial-packet.mjs";
import { auditWorkflowPacket, loadWorkflowEvidence, prepareWorkflowDraft } from "../server/workflow-office.mjs";
import { applyWorkflowAction, normalizeWorkflowAction } from "../server/workflow-state.mjs";
import { readFile } from "node:fs/promises";

const STYLE = `# Office V3 style for JobBored
Source revision \`123456ab\`.

## Cover letter voice rules
- Choose one real detail from the posting.
- Select one or two examples.
- Make one first move.

## Phrases to avoid
- proven track record
`;
const CONTENT = { schema_version: 1, candidate: { name: "Dana North", contact: { email: "dana@example.com" } },
  proofs: [{ id: "report", tags: ["reporting", "attribution"], transferable: [] }] };
const LEDGER = { contract: "materials.claim-ledger.v1", ledgerHash: "sha256:1234", sources: [{ id: "resume", kind: "resume" }], employers: [
  { id: "work", name: "Juniper Labs", scope: "employment", title: "Campaign Analyst", start: "2021", end: "2026" },
  { id: "early", name: "Cedar Works", scope: "employment", title: "Reporting Associate", start: "2018", end: "2021" },
], claims: [
  { id: "owned", kind: "achievement", verified: true, employerId: "work", text: "Led campaign measurement and reviewed conversion trends with the sales team.", sourceRefs: ["resume#campaigns"] },
  { id: "forecast", kind: "achievement", verified: true, employerId: "work", text: "Prepared a pipeline forecast for the annual planning cycle.", sourceRefs: ["resume#forecast"] },
  { id: "weekly", kind: "achievement", verified: true, employerId: "early", text: "Built weekly attribution reporting for the regional campaign team.", sourceRefs: ["resume#weekly"] },
  { id: "education", kind: "education", verified: true, text: "A.A. in Communications, Example College", sourceRefs: ["resume#education"] },
] };

async function inputs(t, ledger = LEDGER) {
  const directory = await mkdtemp(join(tmpdir(), "workflow-revision-test-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const office = { contentPath: join(directory, "content.json"), ledgerPath: join(directory, "ledger.json"), stylePath: join(directory, "style.md") };
  await Promise.all([writeFile(office.contentPath, JSON.stringify(CONTENT)), writeFile(office.ledgerPath, JSON.stringify(ledger)), writeFile(office.stylePath, STYLE)]);
  return { directory, office, evidence: await loadWorkflowEvidence(office) };
}

function opportunity(evidence, version = "dossier-1") {
  const url = "https://company.example.net/jobs/1";
  const text = "Build weekly campaign attribution and reporting for the growth team.";
  const role = { title: "Growth Analyst", company: "Polar Industries", url, audience: "job" };
  const dossier = { version, status: "ready", role, source: { url, kind: "employer", status: "verified", text },
    requirements: [{ id: "priority", text, kind: "must-have" }], evidence: { revision: evidence.version }, gaps: [] };
  return { role, dossier };
}

async function renderWithoutPdf({ workDir, prepared }) {
  const model = buildEditorialRenderModel(prepared);
  const files = [];
  for (const kind of ["resume", "coverLetter"]) {
    for (const format of ["html", "docx", "pdf"]) {
      const name = `${kind}.${format}`;
      const body = format === "html" ? renderDocument(model, kind) : format === "docx" ? buildDocx(model, kind === "resume" ? "resume" : "cover_letter") : "%PDF-unavailable-in-this-test";
      await writeFile(join(workDir, name), body);
      files.push({ id: `${kind}-${format}`, name, format, kind });
    }
  }
  return { family: model.template.family, templateVersion: model.template.version, files };
}
const HTML_WORD = ["resume-html", "resume-docx", "coverLetter-html", "coverLetter-docx"];

test("a letter revision is the whole letter: a cleared paragraph never returns, and owner wording is never verified", async (t) => {
  const { directory, office, evidence } = await inputs(t);
  const { role, dossier } = opportunity(evidence);
  const draft = (name, revision) => prepareWorkflowDraft({ role, dossier, packetId: "packet", input: { office, revision }, workDir: join(directory, name), renderPacket: renderWithoutPdf });
  const first = await draft("v1", null);
  const composed = first.preview.letter.paragraphs.map((p) => p.text);
  assert.equal(composed.length, 4);

  // Clear paragraph two and rewrite the opening.
  const second = await draft("v2", { letter: { paragraphs: ["My own opening line.", composed[2], composed[3]] } });
  const afterClear = second.preview.letter.paragraphs;
  assert.deepEqual(afterClear.map((p) => p.text), ["My own opening line.", composed[2], composed[3]]);
  assert.deepEqual(afterClear.map((p) => p.owner), [true, false, false]);

  // Edit the opening again from what the dossier now shows: no closing duplicate.
  const shown = afterClear.map((p) => p.text);
  const third = await draft("v3", { letter: { paragraphs: ["A second opening. Could we talk? Would Tuesday work?", shown[1], shown[2]] } });
  const final = third.preview.letter.paragraphs.map((p) => p.text);
  assert.equal(final.length, 3);
  assert.equal(final.filter((text) => text === composed[3]).length, 1, "the closing appears once");
  assert.equal(third.review.checks.oneAsk, false, "the owner's questions count toward the one-ask check");
  assert.ok(third.edits.letterParagraphs >= 2);

  const audit = await auditWorkflowPacket({ role, dossier, packet: third, workDir: join(directory, "v3"), office, selectedFileIds: HTML_WORD });
  assert.equal(audit.status, "verified", JSON.stringify(audit.issues));
  assert.equal(audit.ownerWording, 1);
  const letterClaims = audit.files.find(({ id }) => id === "coverLetter-html").claims;
  const owned = letterClaims.find((claim) => claim.kind === "owner");
  assert.equal(owned.status, "owner-wording", "owner wording is reported as the owner's, not verified");
  assert.deepEqual(owned.evidenceRefs, []);
  assert.ok(letterClaims.filter((claim) => claim.kind === "candidate").every((claim) => claim.status === "verified"));
});

test("a résumé selection controls every line, the summary included", async (t) => {
  const { directory, office, evidence } = await inputs(t);
  const { role, dossier } = opportunity(evidence);
  const packet = await prepareWorkflowDraft({ role, dossier, packetId: "packet", input: { office, revision: { resume: { claimIds: ["forecast"] } } }, workDir: join(directory, "pick"), renderPacket: renderWithoutPdf });
  const resume = packet.preview.resume;
  const lines = [resume.summary, ...resume.sections.flatMap((section) => section.entries ? section.entries.flatMap((entry) => entry.lines.map((line) => line.text)) : section.lines.map((line) => line.text))];
  assert.ok(!lines.some((text) => /campaign measurement|weekly attribution|Communications/.test(text)), lines.join(" | "));
  assert.match(resume.summary, /pipeline forecast/);
  const included = packet.preview.evidence.flatMap((group) => group.claims).filter((claim) => claim.included).map((claim) => claim.id);
  assert.deepEqual(included, ["forecast"]);
  const html = await readFile(join(directory, "pick", "resume.html"), "utf8");
  assert.doesNotMatch(html, /campaign measurement/);
});

function stored(overrides = {}) {
  return {
    sheetId: "sheet-1", roleId: "role-1", snapshot: {}, stage: "Researching",
    dossier: { version: "dossier-1", status: "ready" }, packet: { version: "packet-1" }, packetHistory: [],
    applying: null, decision: null, receipt: null, jobs: { research: null, draft: null, form: null, audit: null }, ...overrides,
  };
}
const action = (type, input, n = 1) => normalizeWorkflowAction({ sheetId: "sheet-1", roleId: "role-1", actionId: `action-0000${n}`, type, input, role: { title: "Analyst", company: "Polar" } });
const NOW = "2026-12-10T12:00:00.000Z";

test("a revision is bound to its packet, keeps the owner's words whole, and preparation waits for the draft", () => {
  const letter = { paragraphs: ["One.", "", "Two."] };
  assert.throws(() => action("draft", { dossierVersion: "dossier-1", revision: { letter } }), /Reload the dossier/);
  assert.throws(() => action("draft", { dossierVersion: "dossier-1", basePacketVersion: "packet-1", revision: { letter: { paragraphs: ["x".repeat(1501)] } } }), /1,500 characters/);
  assert.throws(() => action("draft", { dossierVersion: "dossier-1", basePacketVersion: "packet-1", revision: { letter: { paragraphs: ["a", "b", "c", "d", "e"] } } }), /four paragraphs/);
  const normalized = action("draft", { dossierVersion: "dossier-1", basePacketVersion: "packet-1", revision: { letter } });
  assert.deepEqual(normalized.input.revision.letter.paragraphs, ["One.", "Two."]);

  const stale = action("draft", { dossierVersion: "dossier-1", basePacketVersion: "packet-0", revision: { letter } });
  assert.throws(() => applyWorkflowAction(stored(), stale, NOW), /changed since you opened them/);

  const role = applyWorkflowAction(stored(), normalized, NOW);
  assert.equal(role.jobs.draft.status, "queued");
  const again = action("draft", { dossierVersion: "dossier-1", basePacketVersion: "packet-1", revision: { letter } }, 2);
  assert.throws(() => applyWorkflowAction(role, again, NOW), /changed since you opened them/, "a second revision can't race the first");
  assert.throws(() => applyWorkflowAction(role, action("applying", {}, 3), NOW), /Wait for the new documents/);
});

test("a long single-employer résumé continues between bullets and its two-page copies pass the audit", async (t) => {
  const probe = await openPdfSession();
  if (!probe) return t.skip("Local Chromium is unavailable");
  await probe.close();
  const claims = Array.from({ length: 34 }, (_, index) => ({
    id: `line-${index + 1}`, kind: "achievement", verified: true, employerId: "work",
    text: `Ran synthetic weekly reporting task number ${index + 1} and documented how each campaign count was produced for the team.`,
    sourceRefs: [`resume#line-${index + 1}`],
  }));
  const ledger = { ...LEDGER, employers: [LEDGER.employers[0]], claims: [...claims, LEDGER.claims[3]] };
  const { directory, office, evidence } = await inputs(t, ledger);
  const { role, dossier } = opportunity(evidence);
  const workDir = join(directory, "long");
  const packet = await prepareWorkflowDraft({ role, dossier, packetId: "packet", input: { office, revision: { resume: { claimIds: claims.map((claim) => claim.id) } } }, workDir, renderPacket: renderWorkflowPacket });
  assert.equal(pdfPageCount(await readFile(join(workDir, "Resume.pdf"))), 2);
  const html = await readFile(join(workDir, "Resume.html"), "utf8");
  const [pageOne, pageTwo] = html.split(/data-page="2"/);
  assert.ok(pageTwo, "the résumé continues on a second page");
  assert.match(pageOne, /task number 1 /);
  assert.match(pageTwo, /Juniper Labs/, "the continued employer repeats its name on page two");
  const audit = await auditWorkflowPacket({ role, dossier, packet, workDir, office });
  assert.equal(audit.status, "verified", JSON.stringify(audit.issues));
});

test("round-1 repairs: raw paragraph length, bound resets, and no approval while new documents are made", () => {
  assert.throws(() => action("draft", { dossierVersion: "dossier-1", basePacketVersion: "packet-1", revision: { letter: { paragraphs: [" " + "x".repeat(1500) + " "] } } }), /1,500 characters/);
  const reset = action("draft", { dossierVersion: "dossier-1", basePacketVersion: "packet-0" });
  assert.equal(reset.input.basePacketVersion, "packet-0");
  assert.throws(() => applyWorkflowAction(stored(), reset, NOW), /changed since you opened them/, "a reset made from an older packet can't replace newer documents");
  const ready = stored({ applying: { status: "ready-for-review", handoff: { version: "h-1" }, approval: null }, jobs: { research: null, draft: { status: "queued" }, form: null, audit: null } });
  const ok = { validateApproval: () => ({ ok: true, approval: { version: "h-1", grants: ["profile"] } }), validateReceipt: () => ({ ok: true, receipt: { version: "h-1", confirmationId: "c-1" } }) };
  assert.throws(() => applyWorkflowAction(ready, action("approval", { version: "h-1", grants: ["profile"] }, 4), NOW, ok), /Review the current form/);
  assert.throws(() => applyWorkflowAction(ready, action("receipt", { version: "h-1", confirmationId: "c-1" }, 5), NOW, ok), /Confirm the approved submission/);
});

test("the summary line isn't repeated as a bullet, and overlapping lines aren't both picked", async (t) => {
  const { buildWorkflowResume } = await import("../server/workflow-office-editorial.mjs");
  const ledger = { ...LEDGER, claims: [
    ...LEDGER.claims,
    { id: "budget", kind: "achievement", verified: true, employerId: "work", text: "Directed campaign measurement for a $10M+ annual portfolio.", sourceRefs: ["resume#budget"] },
    { id: "budget-again", kind: "achievement", verified: true, employerId: "work", text: "Owned a $10M+ annual campaign measurement budget for the growth team.", sourceRefs: ["resume#budget2"], overlaps: ["budget"] },
  ] };
  const { evidence } = await inputs(t, ledger);
  const { dossier, role } = opportunity(evidence);
  const { workflowBrief } = await import("../server/workflow-office-evidence.mjs");
  const resume = buildWorkflowResume(evidence, workflowBrief(role, dossier));
  const bullets = resume.experience.flatMap((entry) => entry.bullets.map((span) => span.claimId));
  assert.ok(!bullets.includes(resume.summary.claimId), "the summary's line is not printed again as a bullet");
  assert.ok(!(bullets.includes("budget") && bullets.includes("budget-again")), "two overlapping lines are not both picked");
  const picked = buildWorkflowResume(evidence, workflowBrief(role, dossier), { selection: ["budget", "budget-again", "weekly"] });
  const chosen = picked.experience.flatMap((entry) => entry.bullets.map((span) => span.claimId)).concat(picked.summary.claimId);
  assert.ok(chosen.includes("budget") && chosen.includes("budget-again"), "the owner's own selection keeps both");
});
