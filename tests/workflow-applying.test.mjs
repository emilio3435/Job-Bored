import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";
import {
  composeWorkflowHandoff, inspectWorkflowForm, validateWorkflowApproval, validateWorkflowReceipt,
} from "../server/workflow-applying.mjs";

const postingUrl = "https://careers.northwind.example/jobs/732-data-operations";
const formUrl = `${postingUrl}/applications/new`;
const wrongUrl = "https://careers.northwind.example/jobs/733-data-operations/applications/new";
const role = { id: "job:synthetic-732", title: "Data Operations Engineer", company: "Northwind Tools", url: postingUrl };
const dossier = { version: "dossier-1", source: { url: postingUrl, status: "verified" } };
const checkedAt = "2026-12-09T12:00:00.000Z";
const laterAt = "2026-12-09T12:10:00.000Z";
const sha256 = (text) => createHash("sha256").update(text).digest("hex");
const packet = {
  version: "packet-1", dossierVersion: dossier.version, evidenceVersion: "evidence-1",
  files: [
    { id: "resume-docx", name: "Northwind-Resume.docx", kind: "resume", format: "docx", sha256: sha256("resume docx"), bytes: 1200 },
    { id: "resume-pdf", name: "Northwind-Resume.pdf", kind: "resume", format: "pdf", sha256: sha256("resume pdf"), bytes: 1600 },
    { id: "letter-pdf", name: "Northwind-Letter.pdf", kind: "coverLetter", format: "pdf", sha256: sha256("letter pdf"), bytes: 1000 },
  ],
};
const audit = {
  status: "verified", packetVersion: packet.version, dossierVersion: dossier.version, evidenceRevision: packet.evidenceVersion,
  files: packet.files.map(({ id, sha256 }) => ({ id, sha256 })), answers: [], ownerWording: 0,
};

function fixtureForm({ action = "/jobs/732-data-operations/applications", next = "Submit application", answerLimit = 280, cvAccept = ".docx,.pdf", maxBytes = 2048 } = {}) {
  return `<title>Data Operations Engineer | Northwind Tools</title><h1>Data Operations Engineer</h1>
    <form action="${action}" id="job-application" method="post">
      <label for="first">First name</label><input id="first" name="first_name" autocomplete="given-name" required value="Discard this value">
      <label for="email">Email</label><input type="email" id="email" required>
      <label for="cv">Upload CV</label><input type="file" id="cv" accept="${cvAccept}" data-max-file-size-bytes="${maxBytes}" required>
      <label for="extra">Additional documents</label><input type="file" id="extra" accept="application/pdf" multiple>
      <label for="screen">Describe a data-quality check you built.</label><textarea id="screen" maxlength="${answerLimit}" required></textarea>
      <fieldset><legend>Preferred schedule?</legend><label><input type="radio" name="schedule" id="weekday" required value="weekday"> Weekdays</label>
      <label><input type="radio" name="schedule" id="weekend" value="weekend"> Weekends</label></fieldset>
      <label><input type="checkbox" id="privacy" required> I acknowledge the privacy policy</label>
      <label><input type="checkbox" id="eligible" required> Authorized to work in this country</label>
      <input type="hidden" name="csrf" value="csrf-that-should-stay-out">
      <div hidden><label for="hidden-question">Hidden question</label><input id="hidden-question"></div>
      <button type="submit">${next}</button>
    </form>`;
}

function fixtureFetch({ route = formUrl, page = fixtureForm(), status = 200 } = {}) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, method: init.method, credentials: init.credentials, body: init.body });
    const markup = url === postingUrl ? `<title>Data Operations Engineer | Northwind Tools</title>
      <h1>Data Operations Engineer</h1><a href="${route}">Apply now</a>
      <a href="https://linkedin.example/profile">Apply with LinkedIn</a>` : page;
    return new Response(markup, { status: url === postingUrl ? 200 : status, headers: { "content-type": "text/html" } });
  };
  return { calls, fetchImpl };
}

async function inspect(options, now = checkedAt) {
  const fixture = fixtureFetch(options);
  const form = await inspectWorkflowForm({ role, dossier, fetchImpl: fixture.fetchImpl, now: () => new Date(now) });
  return { form, calls: fixture.calls };
}

test("reads only the linked blank form and records visible field and upload constraints without values", async () => {
  const { form, calls } = await inspect();
  assert.deepEqual(calls, [postingUrl, formUrl].map((url) => ({ url, method: "GET", credentials: "omit", body: undefined })));
  assert.equal(form.status, "verified");
  assert.equal(form.destination, formUrl);
  assert.equal(form.requisition, "732");
  assert.equal(form.checkedAt, checkedAt);
  assert.deepEqual(form.files.map(({ id, required, accept, maxBytes }) => ({ id, required, accept, maxBytes })), [
    { id: "cv", required: true, accept: [".docx", ".pdf"], maxBytes: 2048 },
    { id: "extra", required: false, accept: ["application/pdf"], maxBytes: null },
  ]);
  assert.deepEqual(form.fields.map(({ id, kind }) => [id, kind]), [
    ["first", "profile"], ["email", "profile"], ["cv", "upload"], ["extra", "upload"],
    ["screen", "answer"], ["schedule", "answer"], ["privacy", "consent"], ["eligible", "owner-decision"],
  ]);
  const field = form.fields.find((item) => item.id === "screen");
  assert.equal(field.maxLength, 280);
  assert.match(field.signature, /^[a-f0-9]{64}$/);
  assert.deepEqual(form.fields.find((item) => item.id === "schedule").options, ["Weekdays", "Weekends"]);
  assert.doesNotMatch(JSON.stringify(form), /csrf-that|Discard this value|Hidden question/);
  assert.match(form.lastSafeStep, /before the final submission/);
});

test("marks unseen pages, login, mismatched requisitions and external form actions accurately", async () => {
  const { form: partial } = await inspect({ page: fixtureForm({ next: "Continue" }) });
  assert.equal(partial.nextPageUnknown, true);
  assert.match(partial.lastSafeStep, /uninspected fields/);
  const { form: mismatch } = await inspect({ route: wrongUrl });
  assert.equal(mismatch.code, "form-mismatch");
  const { form: external } = await inspect({ page: fixtureForm({ action: "https://unverified.example/apply" }) });
  assert.equal(external.code, "form-action-unverified");
  const { form: login } = await inspect({ status: 403 });
  assert.equal(login.code, "form-unavailable");
  assert.match(login.detail, /access or verification/);
});

test("joins independent checks and preserves approval for an unchanged form while recheck time advances", async () => {
  const { form } = await inspect();
  assert.equal(composeWorkflowHandoff({ role, dossier, form }).status, "waiting-for-draft");
  assert.equal(composeWorkflowHandoff({ role, dossier, packet, audit }).status, "waiting-for-form");
  const handoff = composeWorkflowHandoff({ role, dossier, form, packet, audit });
  assert.equal(handoff.status, "ready-for-review");
  assert.deepEqual(handoff.files.map(({ fieldId, id, required }) => [fieldId, id, required]), [
    ["cv", "resume-docx", true], ["extra", "letter-pdf", false],
  ]);
  assert.deepEqual(handoff.allowedGrants, ["profile", "attachments"]);
  assert.ok(handoff.ownerDecisions.some((item) => item.includes("Describe a data-quality check")));
  assert.match(handoff.prompt, /Leave the final submit control untouched/);
  assert.match(handoff.prompt, /Northwind-Resume\.docx/);
  assert.match(handoff.prompt, new RegExp(sha256("resume docx")));
  const approval = validateWorkflowApproval({ handoff, approval: { version: handoff.version, grants: ["profile", "attachments"] } });
  assert.equal(approval.ok, true);
  const { form: unchanged } = await inspect({}, laterAt);
  const rechecked = composeWorkflowHandoff({ role, dossier, form: unchanged, packet, audit });
  assert.equal(rechecked.version, handoff.version);
  assert.notEqual(unchanged.checkedAt, form.checkedAt);
  const { form: changed } = await inspect({ page: fixtureForm({ cvAccept: ".pdf" }) });
  const nextHandoff = composeWorkflowHandoff({ role, dossier, form: changed, packet, audit });
  assert.equal(nextHandoff.files[0].id, "resume-pdf");
  assert.notEqual(nextHandoff.version, handoff.version);
  assert.equal(validateWorkflowApproval({ handoff: nextHandoff, approval: approval.approval }).code, "stale_handoff");
});

test("changed files, changed answers and changed field constraints remain separately actionable", async () => {
  const { form } = await inspect();
  const answer = {
    fieldId: "screen", fieldSignature: form.fields.find((field) => field.id === "screen").signature,
    version: "answer-1", value: "Synthetic evidence says I built a duplicate check.", evidenceRefs: ["claim:duplicate-check"],
  };
  const answerAudit = { ...audit, answers: [{ ...answer, value: undefined, sha256: sha256(JSON.stringify([answer.fieldId, answer.version, answer.value])) }] };
  const ready = composeWorkflowHandoff({ role, dossier, form, packet, audit: answerAudit, answers: [answer] });
  assert.equal(ready.status, "ready-for-review");
  assert.equal(ready.answers[0].evidenceRefs[0], "claim:duplicate-check");
  assert.doesNotMatch(JSON.stringify(ready), /Synthetic evidence says/);
  const changedAnswer = { ...answer, value: "Synthetic evidence was changed." };
  assert.equal(composeWorkflowHandoff({ role, dossier, form, packet, audit: answerAudit, answers: [changedAnswer] }).status, "stale-audit");
  const { form: newForm } = await inspect({ page: fixtureForm({ answerLimit: 100 }) });
  assert.equal(composeWorkflowHandoff({ role, dossier, form: newForm, packet, audit: answerAudit, answers: [answer] }).status, "stale-answers");
  const { form: smallUpload } = await inspect({ page: fixtureForm({ maxBytes: 100 }) });
  assert.equal(composeWorkflowHandoff({ role, dossier, form: smallUpload, packet, audit }).status, "needs-file-selection");
  const changedPacket = { ...packet, files: [{ ...packet.files[0], sha256: sha256("unreviewed") }, ...packet.files.slice(1)] };
  assert.equal(composeWorkflowHandoff({ role, dossier, form, packet: changedPacket, audit }).status, "stale-audit");
  assert.equal(composeWorkflowHandoff({ role, dossier, form, packet, audit: { ...audit, status: "conflicts-with-source" } }).status, "conflicts-with-source");
});

test("records only separately confirmed, exact-version submission receipts and deduplicates portal references", async () => {
  const { form } = await inspect();
  const handoff = composeWorkflowHandoff({ role, dossier, form, packet, audit });
  const { approval } = validateWorkflowApproval({ handoff, approval: { version: handoff.version, grants: ["profile", "attachments"] }, now: () => new Date(checkedAt) });
  const receipt = {
    version: handoff.version, destination: form.destination, ownerConfirmed: true,
    confirmationId: "CONF-2026-123", confirmedAt: laterAt, files: [handoff.files[0]],
  };
  const now = () => new Date(laterAt);
  assert.equal(validateWorkflowReceipt({ handoff, approval, receipt: { ...receipt, ownerConfirmed: false }, now }).code, "unconfirmed_submission");
  assert.equal(validateWorkflowReceipt({ handoff, approval, receipt: { ...receipt, destination: wrongUrl }, now }).code, "unconfirmed_submission");
  assert.equal(validateWorkflowReceipt({ handoff, approval, receipt: { ...receipt, files: [] }, now }).code, "file_receipt_mismatch");
  assert.equal(validateWorkflowReceipt({ handoff, approval, receipt: { ...receipt, files: [{ ...receipt.files[0], sha256: sha256("wrong file") }] }, now }).code, "file_receipt_mismatch");
  const result = validateWorkflowReceipt({ handoff, approval, receipt, now });
  assert.equal(result.ok, true);
  assert.equal(result.receipt.status, "recording-pending");
  assert.deepEqual(Object.keys(result.receipt.files[0]).sort(), ["fieldId", "filename", "id", "sha256"]);
  assert.equal(validateWorkflowReceipt({ handoff, approval, receipt, now }).receipt.id, result.receipt.id);
});

test("consulting and prospect handoffs require a dossier-verified recipient and keep Send with the owner", async () => {
  const fetchImpl = () => assert.fail("Recipient preparation should not fetch a job portal");
  for (const audience of ["consulting-client", "prospect-introduction"]) {
    const targeted = { ...dossier, audience, recipient: { address: "growth@northwind.example", channel: "Email", verified: false } };
    const blocked = await inspectWorkflowForm({ role, dossier: targeted, fetchImpl });
    assert.equal(blocked.code, "recipient-unverified");
    targeted.recipient.verified = true;
    const form = await inspectWorkflowForm({ role, dossier: targeted, fetchImpl });
    const handoff = composeWorkflowHandoff({ role, dossier: targeted, form, packet, audit });
    assert.equal(handoff.status, "ready-for-review");
    assert.deepEqual(handoff.allowedGrants, ["attachments"]);
    assert.match(handoff.prompt, /Leave Send untouched/);
    assert.match(handoff.prompt, /growth@northwind\.example/);
  }
});

test("the Applying panel renders track decisions and escapes portal-controlled labels and links", async () => {
  const { form } = await inspect();
  const handoff = composeWorkflowHandoff({ role, dossier, form, packet, audit });
  const vmContext = vm.createContext({ URL, location: new URL("http://localhost:8080") });
  vm.runInContext(await readFile(new URL("../role-applying.js", import.meta.url), "utf8"), vmContext);
  const html = vmContext.JBRoleApplying.render({
    form: { ...form, destination: "javascript:alert(123)", decisions: ["<svg onload=evil()>"] },
    audit,
    handoff: { ...handoff, ownerDecisions: ["<svg onload=evil()>"], prompt: "</textarea><script>evil()</script>" },
  });
  assert.match(html, /Ready for review/);
  assert.match(html, /Checked fields and uploads/);
  assert.match(html, /data-group="decide"[\s\S]*?Needs your decision[\s\S]*?data-group="checked"[\s\S]*?What’s been checked[\s\S]*?data-group="ready"[\s\S]*?Ready to use/,
    "the panel separates what needs a decision, what was checked and what is ready");
  assert.match(html, /Northwind-Resume\.docx/);
  assert.match(html, /&lt;svg onload=evil\(\)&gt;/);
  assert.doesNotMatch(html, /href="javascript|<svg|<script>/);
  const pending = vmContext.JBRoleApplying.render({ form, audit, handoff, status: "preparing" }, { form: { status: "running" } });
  assert.match(pending, /Preparing application/);
  assert.doesNotMatch(pending, /Approve preparation|Ready for review/);
});

test("letter paragraphs in the owner's words become a decision the owner confirms", async () => {
  const { form } = await inspect();
  const owned = composeWorkflowHandoff({ role, dossier, form, packet, audit: { ...audit, ownerWording: 2 } });
  assert.equal(owned.status, "ready-for-review");
  assert.ok(owned.ownerDecisions.some((item) => /2 paragraphs in your own words that JobBored didn’t check/.test(item)));
  const plain = composeWorkflowHandoff({ role, dossier, form, packet, audit });
  assert.ok(!plain.ownerDecisions.some((item) => /own words/.test(item)));
});

test("an audit saved before owner wording was tracked is stale, never ready", async () => {
  const { form } = await inspect();
  const { ownerWording: _omit, ...legacy } = audit;
  assert.equal(composeWorkflowHandoff({ role, dossier, form, packet, audit: legacy }).status, "stale-audit");
});
