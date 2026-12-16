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
    dossier: { version: "dossier-1", status: "ready" }, packet: { version: "packet-1", dossierVersion: "dossier-1" }, packetHistory: [],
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

test("a two-page Folio résumé repeats its colophon on both pages and passes the audit", async (t) => {
  const probe = await openPdfSession();
  if (!probe) return t.skip("Local Chromium is unavailable");
  await probe.close();
  const claims = Array.from({ length: 62 }, (_, index) => ({
    id: `line-${index + 1}`, kind: "achievement", verified: true, employerId: "work",
    text: `Ran synthetic weekly reporting task number ${index + 1} and documented how each campaign count was produced for the team.`,
    sourceRefs: [`resume#line-${index + 1}`],
  }));
  const ledger = { ...LEDGER, employers: [LEDGER.employers[0]], claims: [...claims, LEDGER.claims[3]] };
  const { directory, office, evidence } = await inputs(t, ledger);
  const { role, dossier } = opportunity(evidence);
  const workDir = join(directory, "folio-long");
  const packet = await prepareWorkflowDraft({ role, dossier, packetId: "packet", input: { office, template: "folio", revision: { resume: { claimIds: claims.map((claim) => claim.id) } } }, workDir, renderPacket: renderWorkflowPacket });
  assert.equal(packet.family, "folio");
  assert.equal(pdfPageCount(await readFile(join(workDir, "Resume.pdf"))), 2);
  const html = await readFile(join(workDir, "Resume.html"), "utf8");
  assert.equal((html.match(/class="pagefoot"/g) || []).length, 2, "each page carries the colophon");
  const audit = await auditWorkflowPacket({ role, dossier, packet, workDir, office });
  assert.equal(audit.status, "verified", JSON.stringify(audit.issues));
});

test("round-1 repairs: raw paragraph length, bound resets, and no approval while new documents are made", () => {
  assert.throws(() => action("draft", { dossierVersion: "dossier-1", basePacketVersion: "packet-1", revision: { letter: { paragraphs: [" " + "x".repeat(1500) + " "] } } }), /1,500 characters/);
  const reset = action("draft", { dossierVersion: "dossier-1", basePacketVersion: "packet-0" });
  assert.equal(reset.input.basePacketVersion, "packet-0");
  assert.throws(() => applyWorkflowAction(stored(), reset, NOW), /changed since you opened them/, "a reset made from an older packet can't replace newer documents");
  const ready = stored({ applying: { status: "ready-for-review", handoff: { version: "h-1" }, approval: null, audit: { status: "verified", files: [], ownerWording: 0 } }, jobs: { research: null, draft: { status: "queued" }, form: null, audit: null } });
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

test("B11 (r2): an audit saved before owner wording was tracked can't back an approval or a receipt", () => {
  const ok = { validateApproval: () => ({ ok: true, approval: { version: "h-1", grants: ["profile"] } }), validateReceipt: () => ({ ok: true, receipt: { version: "h-1", confirmationId: "c-1" } }) };
  const idle = { research: null, draft: null, form: null, audit: null };
  const legacy = stored({ applying: { status: "ready-for-review", handoff: { version: "h-1" }, approval: null, audit: { status: "verified", files: [{ id: "resume-pdf", sha256: "a".repeat(64) }] } }, jobs: idle });
  assert.throws(() => applyWorkflowAction(legacy, action("approval", { version: "h-1", grants: ["profile"] }, 6), NOW, ok), /Review the current form/);
  assert.throws(() => applyWorkflowAction(legacy, action("receipt", { version: "h-1", confirmationId: "c-1" }, 7), NOW, ok), /Confirm the approved submission/);
  const tracked = stored({ applying: { status: "ready-for-review", handoff: { version: "h-1" }, approval: null, audit: { status: "verified", files: [{ id: "resume-pdf", sha256: "a".repeat(64) }], ownerWording: 0 } }, jobs: idle });
  assert.equal(applyWorkflowAction(tracked, action("approval", { version: "h-1", grants: ["profile"] }, 8), NOW, ok).applying.approval.version, "h-1");
});

test("B27/B29/B30/B31 (r2): logos are looked up only for printed employers, same-name employers get none, a one-project résumé drafts, and a failed compact try keeps the good draft", async (t) => {
  const ledger = { ...LEDGER, employers: [
    ...LEDGER.employers,
    { id: "acme-a", name: "Acme (acme.example.org)", scope: "employment", title: "Analyst", start: "2016", end: "2017" },
    { id: "acme-b", name: "Acme (other-acme.example.org)", scope: "employment", title: "Analyst", start: "2015", end: "2016" },
    { id: "excluded", name: "Excluded Employer (excluded.example.org)", scope: "employment", title: "Analyst", start: "2014", end: "2015" },
  ], claims: [
    ...LEDGER.claims,
    { id: "acme-a-line", kind: "achievement", verified: true, employerId: "acme-a", text: "Kept the weekly campaign report on time.", sourceRefs: ["resume#acme-a"] },
    { id: "acme-b-line", kind: "achievement", verified: true, employerId: "acme-b", text: "Checked the monthly attribution report.", sourceRefs: ["resume#acme-b"] },
  ] };
  const { directory, office, evidence } = await inputs(t, ledger);
  const { role, dossier } = opportunity(evidence);
  const asked = [];
  let printed = null;
  const { targetSlug } = await import("../server/brand-logos.mjs");
  const loadMarks = async (names) => { asked.push(...names); return names.map((name) => ({ slug: targetSlug(name), src: "data:image/png;base64,iVBORw0KGgo=", alt: name + " logo" })); };
  await prepareWorkflowDraft({ role, dossier, packetId: "packet", input: { office }, workDir: join(directory, "marks"), loadMarks,
    renderPacket: async (args) => { printed = args.prepared; return renderWithoutPdf(args); } });
  assert.ok(!asked.some((name) => /Excluded/.test(name)), "an employer not on the résumé is never looked up");
  assert.ok(!asked.some((name) => /Acme/.test(name)), "two employers sharing a name are not looked up");
  const logoOf = (name) => printed.resume.experience.find((entry) => entry.organization.startsWith(name))?.logo;
  assert.ok(logoOf("Juniper Labs"), "a printed employer gets its logo");
  assert.equal(logoOf("Acme"), undefined);

  const project = { contract: LEDGER.contract, ledgerHash: "sha256:5678", sources: LEDGER.sources,
    employers: [{ id: "side", name: "Side Project", scope: "project", title: "Builder", start: "2025" }],
    claims: [{ id: "side-line", kind: "achievement", verified: true, employerId: "side", text: "Built weekly campaign attribution reporting for a growth team.", sourceRefs: ["resume#side"] }] };
  const one = await inputs(t, project);
  const oneRole = opportunity(one.evidence);
  const packet = await prepareWorkflowDraft({ ...oneRole, packetId: "packet", input: { office: one.office }, workDir: join(one.directory, "project"), renderPacket: renderWithoutPdf });
  assert.ok(packet.files.length, "a résumé of one project still drafts");

  let calls = 0;
  const flaky = async (args) => {
    calls += 1;
    if (calls === 1) return { ...(await renderWithoutPdf(args)), continuation: { page: ["Cedar Works"], word: [] } };
    if (calls <= 4) throw Object.assign(new Error("Check the exported PDF page count."), { code: "editorial_pdf_invalid" });
    throw Object.assign(new Error("Start the configured local Chromium."), { code: "editorial_browser_unavailable" });
  };
  const kept = await prepareWorkflowDraft({ role, dossier, packetId: "packet", input: { office }, workDir: join(directory, "flaky"), renderPacket: flaky });
  assert.equal(calls, 4, "every compact try failed and the first print was kept without printing again");
  assert.ok(kept.files.length);
});

test("B28 (r2): a logo that can't be drawn drops out of every format instead of failing the draft", async () => {
  const { rasterizeMarks } = await import("../server/workflow-editorial-packet.mjs");
  const model = { documents: { resume: { sections: [{ entries: [
    { org: "Broken Mark", logo: { src: "data:image/svg+xml;base64,PHN2Zz4=", alt: "Broken Mark logo" } },
    { org: "Good Mark", logo: { src: "data:image/png;base64,iVBORw0KGgo=", alt: "Good Mark logo" } },
  ] }] } } };
  const session = { rasterize: async (src) => { if (/svg/.test(src)) throw new Error("decode failed"); return src; } };
  const print = await rasterizeMarks(model, session);
  assert.equal(print.documents.resume.sections[0].entries[0].logo, undefined);
  assert.equal(model.documents.resume.sections[0].entries[0].logo, undefined, "the Word model drops it too");
  assert.ok(print.documents.resume.sections[0].entries[1].logo);
});

test("B34 (r3): edits can't ride into documents for new research, and a chosen line that left the evidence is refused", async (t) => {
  const letter = { paragraphs: ["One."] };
  const fresh = stored({ dossier: { version: "dossier-2", status: "ready" }, packet: { version: "packet-1", dossierVersion: "dossier-1" } });
  assert.throws(() => applyWorkflowAction(fresh, action("draft", { dossierVersion: "dossier-2", basePacketVersion: "packet-1", revision: { letter } }, 9), NOW), /research changed/);
  assert.equal(applyWorkflowAction(fresh, action("draft", { dossierVersion: "dossier-2", basePacketVersion: "packet-1" }, 10), NOW).jobs.draft.status, "queued", "a plain update still works");
  const { directory, office, evidence } = await inputs(t);
  const { role, dossier } = opportunity(evidence);
  await assert.rejects(prepareWorkflowDraft({ role, dossier, packetId: "packet", input: { office, revision: { resume: { claimIds: ["owned", "withdrawn"] } } }, workDir: join(directory, "gone"), renderPacket: renderWithoutPdf }), /no longer in your approved evidence/);
});

test("B35 (r3): a line left off by its entry's limit removes nothing elsewhere", async (t) => {
  const { buildWorkflowResume } = await import("../server/workflow-office-editorial.mjs");
  const ledger = { ...LEDGER, claims: [
    ...LEDGER.claims,
    ...Array.from({ length: 6 }, (_, index) => ({ id: `lead-${index}`, kind: "achievement", verified: true, employerId: "work", text: `Built weekly campaign attribution reporting for the growth team, part ${index + 1}.`, sourceRefs: [`resume#lead-${index}`] })),
    { id: "late", kind: "achievement", verified: true, employerId: "work", text: "Built weekly campaign attribution reporting for the growth team.", sourceRefs: ["resume#late"], overlaps: ["weekly"] },
  ] };
  const { evidence } = await inputs(t, ledger);
  const { dossier, role } = opportunity(evidence);
  const { workflowBrief } = await import("../server/workflow-office-evidence.mjs");
  const resume = buildWorkflowResume(evidence, workflowBrief(role, dossier));
  const printed = resume.experience.flatMap((entry) => entry.bullets.map((span) => span.claimId)).concat(resume.summary.claimId);
  assert.ok(!printed.includes("late"), "the higher-ranked line is past the lead entry's limit");
  assert.ok(printed.includes("weekly"), "so it can't remove the earlier employer's only line");
});

test("B27 (r3): an employer only the unchosen version prints is never looked up", async (t) => {
  const projects = ["Alpha Build", "Beta Build", "Gamma Build"].map((name, index) => ({ id: `p-${index}`, name, scope: "project", title: "Builder", start: "2025" }));
  const ledger = { ...LEDGER, employers: [...LEDGER.employers, ...projects], claims: [
    ...LEDGER.claims,
    { id: "p-0-line", kind: "achievement", verified: true, employerId: "p-0", text: "Built weekly campaign attribution reporting for a growth team.", sourceRefs: ["resume#p0"] },
    { id: "p-1-line", kind: "achievement", verified: true, employerId: "p-1", text: "Built weekly attribution reporting for a team.", sourceRefs: ["resume#p1"] },
    { id: "p-2-line", kind: "achievement", verified: true, employerId: "p-2", text: "Built weekly reporting.", sourceRefs: ["resume#p2"] },
  ] };
  const { directory, office, evidence } = await inputs(t, ledger);
  const { role, dossier } = opportunity(evidence);
  const { targetSlug } = await import("../server/brand-logos.mjs");
  const asked = [];
  const loadMarks = async (names) => { asked.push(...names); return names.map((name) => ({ slug: targetSlug(name), src: "data:image/png;base64,iVBORw0KGgo=", alt: name + " logo" })); };
  let calls = 0;
  let printed = null;
  const spillThenFit = async (args) => {
    calls += 1;
    printed = args.prepared;
    const rendered = await renderWithoutPdf(args);
    return calls === 1 ? { ...rendered, continuation: { page: ["Cedar Works"], word: [] } } : rendered;
  };
  await prepareWorkflowDraft({ role, dossier, packetId: "packet", input: { office }, workDir: join(directory, "compact"), loadMarks, renderPacket: spillThenFit });
  const kept = printed.resume.projects.map((entry) => entry.organization);
  assert.equal(kept.length, 2, "the compact version keeps two projects");
  const dropped = projects.map((entry) => entry.name).find((name) => !kept.includes(name));
  assert.ok(!asked.includes(dropped), "the project it dropped was never looked up");
  assert.ok(asked.includes("Juniper Labs"));
});

test("B34 (r4): a retried revision keeps its binding", async () => {
  const letter = { paragraphs: ["One."] };
  const revise = action("draft", { dossierVersion: "dossier-1", basePacketVersion: "packet-1", revision: { letter } }, 11);
  const failed = applyWorkflowAction(stored(), revise, NOW);
  failed.jobs.draft = { ...failed.jobs.draft, status: "failed" };
  const moved = { ...failed, dossier: { version: "dossier-2", status: "ready" } };
  assert.throws(() => applyWorkflowAction(structuredClone(moved), action("retry", { job: "draft" }, 12), NOW), /research changed/);
  const replaced = { ...failed, packet: { version: "packet-2", dossierVersion: "dossier-1" } };
  assert.throws(() => applyWorkflowAction(structuredClone(replaced), action("retry", { job: "draft" }, 13), NOW), /changed since you opened them/);
  assert.equal(applyWorkflowAction(structuredClone(failed), action("retry", { job: "draft" }, 14), NOW).jobs.draft.status, "queued", "an unchanged retry still runs");

});

/* A one-page PDF with Helvetica text at fixed baselines; the fact check's
   PDF reader reads it the way it reads the printed documents. */
function tinyPdf(lines) {
  const text = lines.map(([x, y, words]) => `BT /F1 11 Tf ${x} ${y} Td (${words}) Tj ET`).join("\n");
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    `<< /Length ${Buffer.byteLength(text)} >>\nstream\n${text}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  let body = "%PDF-1.4\n";
  const offsets = objects.map((object, index) => { const at = Buffer.byteLength(body); body += `${index + 1} 0 obj\n${object}\nendobj\n`; return at; });
  const xref = Buffer.byteLength(body);
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((at) => `${String(at).padStart(10, "0")} 00000 n \n`).join("")}`;
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(body, "latin1");
}

test("B41/B43 (s3 r2): PDF text keeps every printed hyphen where it was printed, with no guessing", async () => {
  const { extractWorkflowArtifact, textTokens } = await import("../server/workflow-office-audit.mjs");
  const read = async (lines) => textTokens((await extractWorkflowArtifact(tinyPdf(lines), "pdf")).lines.join(" ")).join(" ");
  // West prints 1012; east wraps 10-12 across a line. Each stays as printed.
  const swapped = await read([[72, 700, "West region reviewed 1012 kg"], [72, 680, "East region reviewed 10-"], [72, 666, "12kg of stock"]]);
  assert.match(swapped, /reviewed 1012 kg .*reviewed 10 - 12kg/);
  // The same wrapped word twice, and a wrapped word beside its unbroken twin.
  const twice = await read([[72, 700, "Led cross-"], [72, 686, "functional planning"], [72, 660, "Ran cross-"], [72, 646, "functional reviews"], [72, 620, "Managed 1012 accounts"]]);
  assert.match(twice, /led cross - functional planning ran cross - functional reviews managed 1012 accounts/);
});
test("B49-B53: PDFs keep every line, so a number anywhere must be approved text", async () => {
  const { extractWorkflowArtifact, textTokens } = await import("../server/workflow-office-audit.mjs");
  const read = async (lines) => textTokens((await extractWorkflowArtifact(tinyPdf(lines), "pdf")).lines.join(" ")).join(" ");
  // Body numbers low on the page, a footer-like "1", "1 of 2" and a header "Page 1 of 3" are all kept,
  // in the order the page paints them (the header is painted last here).
  assert.equal(await read([[72, 700, "Regions"], [72, 46, "2"], [72, 40, "23"], [72, 34, "1 of 2"], [560, 20, "1"], [560, 770, "Page 1 of 3"]]), "regions 2 23 1 of 2 1 page 1 of 3");
});
