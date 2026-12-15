import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { inflateRawSync } from "node:zlib";
import { buildRunRecord } from "../server/materials-package.mjs";
import { openPdfSession, pdfPageCount, pdfType3FontCount } from "../server/materials-pdf.mjs";
import { renderDocument, runsToText } from "../server/materials-render.mjs";
import { resolveFamily, resolveRunFamily } from "../server/materials-templates.mjs";
import { buildEditorialRenderModel, prepareEditorialMaster, renderEditorialMaster, renderWorkflowPacket, resumeCuts } from "../server/workflow-editorial-packet.mjs";

const claims = [
  { id: "role-one", employerId: "beacon", kind: "operations", text: "Led weekly reporting for three regional service teams." },
  { id: "team-ranking", employerId: "beacon", kind: "achievement", text: "The Beacon service team ranked #2 among regional teams for reporting completeness.", metrics: [{ token: "#2" }] },
  { id: "forecast", employerId: "sail", kind: "system", text: "Modeled $4M of forecast pipeline as planning input for the finance team.", metrics: [{ token: "$4M" }] },
  { id: "question-check", employerId: "harbor", kind: "operations", text: "Checked one buyer question on November 8 and observed a mention in three of four responses." },
  { id: "early-venture", employerId: "strand", kind: "system", text: "Built an intake checklist for a pilot service." },
  { id: "degree", kind: "education", text: "BA in economics, Tallgrass College." },
  { id: "language", kind: "credential", text: "Languages include English and French." },
  { id: "unreviewed", employerId: "harbor", kind: "achievement", text: "Personally ran all paid campaigns.", verified: false },
].map(claim => ({ sourceRefs: ["approved#page-1"], verified: true, ...claim }));
const ledger = {
  contract: "materials.claim-ledger.v1",
  ledgerHash: "sha256:bead",
  sources: [{ id: "approved", kind: "manual" }],
  employers: [
    { id: "beacon", name: "Beacon Services", title: "Reporting Manager", scope: "employment", start: "2023", end: "2026" },
    { id: "sail", name: "Sail Workbench", title: "Finance Prototype", scope: "project", start: "2025" },
    { id: "harbor", name: "Harbor Desk", title: "Research Pilot", scope: "project", start: "2026" },
    { id: "strand", name: "Strand Studio", title: "Intake Pilot", scope: "earlier-venture", start: "2021", end: "2022" },
  ],
  claims,
  toolInventory: [{ tool: "Structured reporting", level: "owned", evidence: "role-one" }],
};
const candidate = {
  name: "Avery Linden",
  headline: "Reporting and Research Manager",
  contact: { email: "avery@example.test", portfolio: { text: "Portfolio", href: "https://portfolio.example.test/" } },
};
const summary = { text: claims[0].text, claimId: "role-one" };
const master = prepareEditorialMaster({ ledger, candidate, summary });
const letter = {
  recipient: { name: "Marin Vale", title: "Hiring Manager", organization: "Delta Services" },
  subject: "Operations Analyst",
  date: "December 9, 2026",
  salutation: "Hi Marin,",
  paragraphs: [
    { text: "Your posting asks for a weekly carrier scorecard, from intake → triage → planning, that the operations team can use before its meeting." },
    { text: "I led weekly reporting for three regional service teams. The Beacon service team ranked #2 for completeness.", claimId: "role-one", supportClaimIds: ["team-ranking"] },
    { text: "I would start with one carrier and bring a draft to the planning meeting. Would you have time to talk about how the team uses the current scorecard?" },
  ],
  signoff: "Thanks for your time,",
  signature: "Avery Linden",
};
const prepared = { ...master, letter, resume: { ...master.resume, projects: master.resume.projects.slice(0, 1) } };

function zipEntry(bytes, name) {
  let offset = 0;
  while (bytes.readUInt32LE(offset) === 0x04034b50) {
    const size = bytes.readUInt32LE(offset + 18);
    const nameSize = bytes.readUInt16LE(offset + 26);
    const start = offset + 30 + nameSize + bytes.readUInt16LE(offset + 28);
    if (bytes.subarray(offset + 30, offset + 30 + nameSize).toString() === name) return inflateRawSync(bytes.subarray(start, start + size)).toString();
    offset = start + size;
  }
  throw new Error(`Missing Word part ${name}`);
}

test("Editorial model preserves project and employer scope, source IDs and exact letter paragraphs", () => {
  const model = buildEditorialRenderModel(prepared);
  const sections = model.documents.resume.sections;
  assert.deepEqual(sections.map(section => section.label),
    ["Professional Experience", "Projects", "Skills", "Recognition & Results", "Education", "Languages"]);
  assert.equal(model.provenance.evidenceVersion, ledger.ledgerHash);
  assert.equal(sections[0].entries[0].scope, "employment");
  assert.equal(sections[1].entries[0].scope, "project");
  const modeled = sections[1].entries[0].bullets[0];
  assert.equal(modeled.claimId, "forecast");
  assert.equal(runsToText(modeled.runs), claims[2].text);
  assert.deepEqual(modeled.runs.find(run => run.n), { n: "$4M" });
  assert.deepEqual(model.documents.coverLetter.paragraphs.map(paragraph => paragraph.text), letter.paragraphs.map(paragraph => paragraph.text));
  assert.doesNotMatch(JSON.stringify(master), /Personally ran/);
  assert.ok(master.resume.projects.some(entry => entry.scope === "earlier-venture"));
  assert.match(renderDocument(model, "resume"), /data-section="recognition"/);
  assert.match(renderDocument(model, "resume"), /data-claims="role-one"/);
  assert.throws(() => prepareEditorialMaster({ ledger, candidate, summary: { ...summary, claimId: "unreviewed" } }), { code: "editorial_claim_missing" });
});

test("a stored Editorial packet resolves its original template while the new default advances", () => {
  const model = buildEditorialRenderModel(prepared);
  assert.equal(resolveRunFamily().family.id, "editorial");
  assert.equal(resolveRunFamily({ preferredTemplate: "signal" }).family.id, "signal");
  assert.equal(model.template.version, "1.5");
  model.template.version = "1.4";
  assert.equal(resolveFamily("editorial", model.template.version).version, "1.4");
  assert.match(renderDocument(model, "resume"), /materials-template" content="editorial@1\.4"/);
  assert.doesNotMatch(renderDocument(model, "resume"), /data-section="recognition"/);
  const run = buildRunRecord({ model, feature: "both", source: "restore", stages: [] });
  assert.equal(run.template.version, "1.4");
});

test("sentence-form skills stay individually readable and linked to approved claims", () => {
  const description = { text: "Structured reporting for multi-team reviews.", claimId: "role-one" };
  const model = buildEditorialRenderModel({
    ...prepared, resume: { ...prepared.resume, skills: [description, { text: "Pipeline modeling for finance.", claimId: "forecast" }] },
  });
  const html = renderDocument(model, "resume");
  assert.match(html, /<p data-claim="role-one"[^>]*>Structured reporting for multi-team reviews\.<\/p>/);
  assert.match(html, /<p data-claim="forecast"[^>]*>Pipeline modeling for finance\.<\/p>/);
});

test("a complete Editorial packet and master have valid tagged PDFs and editable Word with the same approved text", async (context) => {
  const probe = await openPdfSession();
  if (!probe) return context.skip("Local Chromium is unavailable");
  await probe.close();
  const work = await mkdtemp(join(tmpdir(), "jobbored-editorial-test-"));
  context.after(() => rm(work, { recursive: true, force: true }));
  const packetDir = join(work, "packet");
  const masterDir = join(work, "master");
  const packet = await renderWorkflowPacket({ workDir: packetDir, prepared });
  const masterResult = await renderEditorialMaster({ workDir: masterDir, prepared: master });
  assert.equal(packet.files.length, 6);
  assert.equal(masterResult.files.length, 3);
  assert.deepEqual((await readdir(packetDir)).sort(), packet.files.map(file => file.name).sort());
  const [resumePdf, letterPdf, masterPdf, word, wordLetter, html, masterHtml] = await Promise.all([
    readFile(join(packetDir, "Resume.pdf")),
    readFile(join(packetDir, "Cover-Letter.pdf")),
    readFile(join(masterDir, "Resume.pdf")),
    readFile(join(packetDir, "Resume.docx")),
    readFile(join(packetDir, "Cover-Letter.docx")),
    readFile(join(packetDir, "Cover-Letter.html"), "utf8"),
    readFile(join(masterDir, "Resume.html"), "utf8"),
  ]);
  assert.deepEqual([resumePdf, letterPdf, masterPdf].map(pdfPageCount), [1, 1, 2]);
  for (const pdf of [resumePdf, letterPdf, masterPdf]) {
    assert.match(pdf.toString("latin1"), /\/StructTreeRoot\b/);
    assert.equal(pdfType3FontCount(pdf), 0);
  }
  assert.match(masterHtml, /data-page="2"/);
  assert.match(masterHtml, /data-scope="earlier-venture"/);
  for (const section of ["experience", "projects", "skills", "recognition", "education", "languages"]) {
    assert.match(masterHtml, new RegExp(`data-section="${section}"`));
  }
  const resumeXml = zipEntry(word, "word/document.xml");
  assert.match(resumeXml, /<w:numPr>/);
  assert.match(resumeXml, /forecast pipeline as planning input/);
  assert.match(resumeXml, /<w:pgSz w:w="12240" w:h="15840"/);
  assert.match(zipEntry(word, "word/_rels/document.xml.rels"), /Target="https:\/\/portfolio\.example\.test\/" TargetMode="External"/);
  for (const paragraph of letter.paragraphs) {
    assert.ok(html.includes(paragraph.text.replace("#2", '<span class="n">#2</span>')));
    assert.ok(zipEntry(wordLetter, "word/document.xml").includes(paragraph.text));
  }
  // Poppler is an optional independent reader in local acceptance.
  try {
    const text = execFileSync("pdftotext", [join(packetDir, "Cover-Letter.pdf"), "-"], { encoding: "utf8" }).replace(/\s+/g, " ");
    for (const paragraph of letter.paragraphs) assert.ok(text.includes(paragraph.text));
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
});

test("a long targeted résumé fills page one before it continues, splitting a section between entries", async (context) => {
  const probe = await openPdfSession();
  if (!probe) return context.skip("Local Chromium is unavailable");
  await probe.close();
  const work = await mkdtemp(join(tmpdir(), "jobbored-editorial-fill-"));
  context.after(() => rm(work, { recursive: true, force: true }));
  const experience = Array.from({ length: 9 }, (_, index) => ({
    id: `employer-${index + 1}`,
    organization: `Synthetic Employer ${index + 1}`,
    title: "Operations Analyst",
    dates: `${2024 - index * 2}–${2026 - index * 2}`,
    scope: "employment",
    bullets: Array.from({ length: 4 }, (_, line) => ({
      text: `Ran synthetic reporting task ${line + 1} for team ${index + 1} and wrote down how each weekly count was produced.`,
      claimId: `claim-${index + 1}-${line + 1}`,
    })),
  }));
  const long = { ...prepared, resume: { ...prepared.resume, experience, projects: [] } };
  const packet = await renderWorkflowPacket({ workDir: join(work, "packet"), prepared: long });
  assert.equal(packet.files.length, 6);
  const [pdf, html, word] = await Promise.all([
    readFile(join(work, "packet", "Resume.pdf")),
    readFile(join(work, "packet", "Resume.html"), "utf8"),
    readFile(join(work, "packet", "Resume.docx")),
  ]);
  assert.equal(pdfPageCount(pdf), 2);
  const [pageOne, pageTwo] = html.split(/data-page="2"/);
  assert.ok(pageTwo, "the résumé continues on a second page");
  const onFirst = experience.filter((entry) => pageOne.includes(entry.organization)).length;
  assert.ok(onFirst >= 5, `page one carries most of the experience (${onFirst} of 9 employers)`);
  assert.match(pageTwo, /data-section="experience"/, "the experience section continues under its heading on page two");
  const xml = zipEntry(word, "word/document.xml");
  for (const entry of experience) assert.ok(xml.includes(entry.organization));
});

test("Folio continues a role cut by the page break under its employer, title and dates", async (context) => {
  const probe = await openPdfSession();
  if (!probe) return context.skip("Local Chromium is unavailable");
  await probe.close();
  const work = await mkdtemp(join(tmpdir(), "jobbored-folio-roles-"));
  context.after(() => rm(work, { recursive: true, force: true }));
  /* Two roles at one employer; the first alone is longer than a page. */
  const experience = ["Operations Manager", "Operations Analyst"].map((title, index) => ({
    id: `role-${index + 1}`,
    organization: "Synthetic Employer",
    title,
    dates: `${2020 - index * 4}–${2024 - index * 4}`,
    scope: "employment",
    bullets: Array.from({ length: 24 }, (_, line) => ({
      text: `Ran synthetic reporting task ${line + 1} as ${title} and wrote down how each weekly count was produced for the team.`,
      claimId: `claim-${index + 1}-${line + 1}`,
    })),
  }));
  const long = { ...prepared, resume: { ...prepared.resume, experience, projects: [] } };
  const packet = await renderWorkflowPacket({ workDir: join(work, "packet"), prepared: long, template: "folio" });
  assert.equal(packet.family, "folio");
  assert.deepEqual(packet.headedAbove, [1], "the second role sits under the first role's employer heading");
  /* The page ends inside one of the two roles: page two repeats the employer, then that role's title and dates. */
  const [, splitTitle] = packet.continuation.word;
  const split = experience.findIndex((entry) => entry.title === splitTitle);
  assert.ok(split >= 0, `the page break falls inside a role (${JSON.stringify(packet.continuation.word)})`);
  assert.deepEqual(packet.continuation.word, ["Synthetic Employer", experience[split].title, experience[split].dates]);
  assert.deepEqual(packet.continuation.page, ["Avery Linden", ...packet.continuation.word]);
  const [html, word] = await Promise.all([readFile(join(work, "packet", "Resume.html"), "utf8"), readFile(join(work, "packet", "Resume.docx"))]);
  const [pageOne, pageTwo] = html.split(/data-page="2"/);
  const count = (/** @type {string} */ text, /** @type {RegExp | string} */ pattern) => text.split(pattern).length - 1;
  assert.equal(count(pageOne, /class="company-name[^"]*">Synthetic Employer/), 1);
  assert.equal(count(pageTwo, /class="company-name[^"]*">Synthetic Employer/), 1, "page two names the employer again");
  assert.equal(count(pageOne, '<article class="role">'), split + 1, "page one carries only the roles it prints");
  assert.equal(count(pageTwo, '<article class="role">'), 2 - split, "page two starts with the role it continues");
  assert.equal(count(html, 'data-claim="claim-'), 48, "every bullet prints once");
  const xml = zipEntry(word, "word/document.xml");
  assert.equal(count(xml, "Synthetic Employer"), 2, "Word names the employer on each page too");
  for (const [index, entry] of experience.entries()) assert.equal(count(xml, `${entry.title} | ${entry.dates}`), index === split ? 2 : 1);
  /* Editorial keeps one heading per role. */
  const entries = (/** @type {string | undefined} */ template) => buildEditorialRenderModel(long, { template }).documents.resume.sections[0].entries;
  assert.deepEqual(entries(undefined).map((entry) => [entry.seat, entry.roles]), experience.map((entry) => [entry.title, undefined]));
  assert.deepEqual(entries("folio").map((entry) => [entry.seat, entry.roles.length]), [[undefined, 2]]);
});

test("a grouped employer can continue between two roles, even beside a role with no bullets", () => {
  const bullet = (/** @type {string} */ id) => ({ text: `Ran synthetic reporting task ${id}.`, claimId: id });
  const experience = [
    { id: "lead", organization: "Synthetic Employer", title: "Operations Lead", dates: "2024–2026", scope: "employment", bullets: [] },
    { id: "manager", organization: "Synthetic Employer", title: "Operations Manager", dates: "2020–2024", scope: "employment", bullets: [bullet("m-1"), bullet("m-2")] },
    { id: "analyst", organization: "Synthetic Employer", title: "Operations Analyst", dates: "2016–2020", scope: "employment", bullets: [bullet("a-1")] },
  ];
  const model = buildEditorialRenderModel({ ...prepared, resume: { ...prepared.resume, experience, projects: [], skills: [], recognition: [], education: [], languages: [] } }, { template: "folio" });
  const sections = model.documents.resume.sections;
  assert.equal(sections.length, 1);
  const seats = (/** @type {any[]} */ page) => (page[0]?.entries[0].roles || []).map((/** @type {{seat: string}} */ role) => role.seat);
  const lines = (/** @type {any[]} */ page) => (page[0]?.entries[0].bullets || []).map((/** @type {{claimId: string}} */ line) => line.claimId);
  assert.deepEqual(resumeCuts(sections).map(({ pages, repeated }) => [seats(pages[0]), lines(pages[0]), seats(pages[1]), lines(pages[1]), repeated]), [
    [["Operations Lead"], [], ["Operations Manager", "Operations Analyst"], ["m-1", "m-2", "a-1"], ["Synthetic Employer"]],
    [["Operations Lead", "Operations Manager"], ["m-1"], ["Operations Manager", "Operations Analyst"], ["m-2", "a-1"], ["Synthetic Employer", "Operations Manager", "2020–2024"]],
    [["Operations Lead", "Operations Manager"], ["m-1", "m-2"], ["Operations Analyst"], ["a-1"], ["Synthetic Employer"]],
  ]);
  /* Each side of every cut is a page the renderer accepts. */
  for (const { pages } of resumeCuts(sections)) assert.match(renderDocument(model, "resume", { resumePages: pages }), /data-page="2"/);
});
