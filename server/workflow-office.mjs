import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { auditWorkflowAnswers, auditWorkflowFile, readWorkflowFile } from "./workflow-office-audit.mjs";
import { RESUME_LINES_COMPACT, buildWorkflowResume, composeWorkflowEditorial } from "./workflow-office-editorial.mjs";
import { evidenceText, loadWorkflowEvidence, workflowBrief } from "./workflow-office-evidence.mjs";
import { targetSlug } from "./brand-logos.mjs";
import { companyDomainHint } from "./materials-monogram.mjs";

/* Real employer logos for the résumé entries: the loader reads the local
   cache first and may look a missing one up. A logo never fails a draft;
   an employer without one keeps its monogram. */
/** @param {{resume: {experience?: unknown[], projects?: unknown[]}}} prepared */
function resumeEntries(prepared) {
  return /** @type {Array<{organization: string, logo?: unknown}>} */ ([...(prepared.resume.experience || []), ...(prepared.resume.projects || [])]);
}

/* Only the employers printed on the résumé are looked up. The logo cache
   keys a company by its name alone, so two printed employers that share a
   name but are written differently ("Acme (acme.example.org)" and "Acme
   (other-acme.example.org)") get no logo rather than one company's logo
   on both. */
/** @param {{resume: {experience?: unknown[], projects?: unknown[]}}} prepared */
function printedEmployers(prepared) {
  /** @type {Map<string, Set<string>>} */
  const bySlug = new Map();
  for (const { organization } of resumeEntries(prepared)) {
    const name = String(organization || "").trim();
    const slug = targetSlug(name);
    if (!name || !slug) continue;
    bySlug.set(slug, (bySlug.get(slug) || new Set()).add(name.toLowerCase().replace(/\s+/g, " ")));
  }
  const ambiguous = new Set([...bySlug].filter(([, names]) => names.size > 1).map(([slug]) => slug));
  const names = [...new Set(resumeEntries(prepared).map(({ organization }) => String(organization || "").trim()))]
    /* The cache can't tell which company a name with a website was
       resolved for, so such a name keeps its monogram. */
    .filter((name) => name && targetSlug(name) && !ambiguous.has(targetSlug(name)) && !companyDomainHint(name));
  return { names, ambiguous };
}

/**
 * @template {{resume: {experience?: unknown[], projects?: unknown[]}}} T
 * @param {T} prepared @param {Map<string, {src: string, alt: string, shape?: string}>} marks @param {Set<string>} [ambiguous] @returns {T}
 */
function attachMarks(prepared, marks, ambiguous = new Set()) {
  for (const entry of resumeEntries(prepared)) {
    const slug = targetSlug(entry.organization);
    const mark = ambiguous.has(slug) ? undefined : marks.get(slug);
    if (mark) entry.logo = { src: mark.src, alt: mark.alt, ...(mark.shape ? { shape: mark.shape } : {}) };
  }
  return prepared;
}
import { LEGACY_STYLE_ID, OFFICE_STYLE_ID, loadOfficeStyle, loadWorkflowLegacyVoice, normalizeOfficeStyleId, officeStyleMetadata, workflowOfficeError, workflowSha256 } from "./workflow-office-style.mjs";

export { loadWorkflowEvidence, buildWorkflowResume };

/** @typedef {import("./workflow-office-editorial.mjs").EditorialSpan} EditorialSpan */
/** @typedef {import("./workflow-office-audit.mjs").PacketFile} PacketFile */
/** @typedef {import("./workflow-office-audit.mjs").WorkflowAnswer} WorkflowAnswer */
/** @typedef {import("./workflow-office-audit.mjs").Issue} Issue */
/** @typedef {import("./workflow-office-evidence.mjs").WorkflowBrief} WorkflowBrief */
/** @typedef {import("./workflow-office-evidence.mjs").WorkflowEvidence} WorkflowEvidence */
/** @typedef {ReturnType<typeof composeWorkflowEditorial>} Prepared */
/** @typedef {{version: string, id: string, dossierVersion: string, evidenceVersion: string, evidenceRevision: string, style: {id:string,revision:string,hash:string,scope:readonly string[]}, audience: string, family: string, templateVersion: string, files: PacketFile[], review: Record<string, any>, cacheKey:string, reviewContract?: number, edits?: Record<string, number>, preview?: Record<string, any>, revision?: Record<string, any>}} WorkflowPacket */
/** @typedef {{role: Record<string, any>, dossier: Record<string, any>, input?: {audience?: unknown, styleId?: unknown, style?: unknown, template?: unknown, office?: {contentPath?: string, ledgerPath?: string, stylePath?: string, legacyVoicePath?: string}, packetVersion?: string, revision?: unknown}, signal?: AbortSignal, version?: string, packetId: string, workDir: string, renderPacket: (options:{workDir:string, packetId:string, role:Record<string, any>, dossier:Record<string, any>, brief:WorkflowBrief, prepared:Prepared, template?:string, signal?:AbortSignal}) => Promise<{family:string, templateVersion:string, files:PacketFile[], continuation?: {page: string[], word: string[]}, chrome?: {resume: string[], coverLetter: string[]}, headedAbove?: number[]}>, loadMarks?: (names: string[]) => Promise<Array<{slug: string, src: string, alt: string, shape?: string}>>}} DraftOptions */

const REVIEW = "Review.json";
const REVIEW_CONTRACT = "jobbored.workflow-review.v1";
const FORMATS = new Set(["html", "pdf", "docx"]);
const DOCUMENTS = new Set(["resume", "coverLetter"]);

/** @param {string} text @param {string} claimId @param {string} kind @param {string[]} sourceRefs @returns {EditorialSpan} */
function recordSpan(text, claimId, kind, sourceRefs) {
  return { text, claimId, supportClaimIds: [], sourceRefs, kind };
}

/**
 * @param {Prepared} prepared @param {WorkflowBrief} brief @param {WorkflowEvidence} evidence
 * @param {{page: string[], word: string[]}} [continuation] text a two-page résumé
 *   repeats on page two (the name header, a continued employer's heading)
 * @param {{resume: string[], coverLetter: string[]}} [chrome] approved text the
 *   template family repeats as page furniture in the HTML and PDF copies
 * @param {number[]} [headedAbove] experience entries (by position) printed
 *   under the employer heading above them: that employer's name prints once
 */
function buildClaimMap(prepared, brief, evidence, continuation = { page: [], word: [] }, chrome = { resume: [], coverLetter: [] }, headedAbove = []) {
  const { candidate, resume, letter } = prepared;
  const identity = recordSpan(candidate.name, "candidate:identity", "candidate", [evidence.identityRef]);
  const contacts = Object.entries(candidate.contact).map(([key, value]) => recordSpan(value, `candidate:contact:${key}`, "candidate", evidence.contactRefs));
  const links = Object.entries(candidate.contact).flatMap(([key, value]) => {
    if (key === "email") return [`mailto:${value}`];
    if (key === "phone") return [`tel:${value.replace(/[^\d+]/g, "")}`];
    if (key === "linkedin" || key === "portfolio") return [value];
    return [];
  });
  const shared = new Set(headedAbove);
  const roleSpans = [
    ...resume.experience.flatMap((entry, index) => [...(shared.has(index) ? [] : [entry.organizationSpan]), entry.titleSpan, entry.datesSpan, ...entry.bullets]),
    ...resume.projects.flatMap((entry) => [entry.organizationSpan, entry.titleSpan, entry.datesSpan, ...entry.bullets]),
  ];
  const delivery = {
    resume: [identity, ...contacts, resume.headlineSpan, ...(resume.summary ? [resume.summary] : []), ...roleSpans, ...resume.skills, ...resume.recognition, ...resume.education, ...resume.languages],
    coverLetter: [identity, ...contacts, resume.headlineSpan, recordSpan(letter.recipient.organization, "target:organization", "recipient", [brief.source]),
      recordSpan(letter.recipient.name, "target:recipient", "recipient", [brief.source]), recordSpan(letter.recipient.title, "target:recipient-title", "recipient", [brief.source]),
      recordSpan(letter.subject, "target:title", "recipient", [brief.source]), recordSpan(letter.salutation, "letter:salutation", "structure", []),
      ...letter.contentSpans, recordSpan(letter.signoff, "letter:signoff", "structure", []), recordSpan(letter.signature, "candidate:signature", "candidate", [evidence.identityRef])],
  };
  const marginProof = letter.paragraphs[1]?.text.match(/^.{1,138}?[.!?](?=\s|$)/u)?.[0];
  const signatureContacts = contacts.filter((entry) => /:(?:email|phone|portfolio)$/.test(entry.claimId)).map((entry) => entry.text);
  const presentation = {
    resume: { html: [...continuation.page, ...chrome.resume], pdf: [...continuation.page, ...chrome.resume], docx: [...continuation.word] },
    coverLetter: { html: [resume.headline, ...signatureContacts, marginProof, ...chrome.coverLetter].filter(Boolean), pdf: [resume.headline, ...signatureContacts, ...chrome.coverLetter].filter(Boolean), docx: [] },
  };
  return { delivery, links, presentation };
}

/**
 * The owner's requested changes, bounded: approved claim IDs for the résumé
 * and replacement wording for letter paragraphs. Anything else is ignored.
 * @param {unknown} raw
 */
function normalizeRevision(raw) {
  if (!raw || typeof raw !== "object") return null;
  const value = /** @type {Record<string, any>} */ (raw);
  const claimIds = Array.isArray(value.resume?.claimIds) ? [...new Set(value.resume.claimIds.filter((/** @type {unknown} */ id) => typeof id === "string" && id.length <= 160))].slice(0, 80) : null;
  /* Limits are checked when the request arrives; here a paragraph is kept whole or not at all. */
  const paragraphs = Array.isArray(value.letter?.paragraphs) ? value.letter.paragraphs.filter((/** @type {unknown} */ text) => typeof text === "string" && text.trim() && text.length <= 1500).slice(0, 4) : null;
  if (!claimIds?.length && !paragraphs?.length) return null;
  return { ...(claimIds?.length ? { resume: { claimIds } } : {}), ...(paragraphs?.length ? { letter: { paragraphs } } : {}) };
}

/**
 * What the dossier shows and edits: the composed lines of both documents and
 * every approved line the résumé could carry. Text only; the exports stay the
 * reviewed source of record.
 * @param {Prepared} prepared @param {WorkflowEvidence} evidence
 */
function packetPreview(prepared, evidence) {
  const { resume, letter, candidate } = prepared;
  const line = (/** @type {EditorialSpan} */ item) => ({ id: item.claimId, text: item.text });
  const entries = (/** @type {typeof resume.experience} */ list) => list.map((entry) => ({ organization: entry.organization, title: entry.title, dates: entry.dates, lines: entry.bullets.map(line) }));
  const included = new Set([...resume.experience, ...resume.projects].flatMap((entry) => entry.bullets.map((item) => item.claimId))
    .concat([...resume.skills, ...resume.recognition, ...resume.education, ...resume.languages].map((item) => item.claimId))
    .concat(resume.summary?.claimId ? [resume.summary.claimId] : []));
  const groups = evidence.employers.map((employer) => ({
    organization: employer.name, title: evidenceText(employer.title), scope: employer.scope || "employment",
    claims: evidence.claims.filter((claim) => claim.employerId === employer.id).map((claim) => ({ id: claim.id, text: claim.text, included: included.has(claim.id) })),
  })).filter((group) => group.claims.length);
  const loose = evidence.claims.filter((claim) => !claim.employerId).map((claim) => ({ id: claim.id, text: claim.text, included: included.has(claim.id) }));
  if (loose.length) groups.push({ organization: "Skills, education and recognition", title: "", scope: "credentials", claims: loose });
  return {
    resume: {
      name: candidate.name, headline: resume.headline, summary: resume.summary?.text || "",
      sections: [
        ...(resume.experience.length ? [{ label: "Professional Experience", entries: entries(resume.experience) }] : []),
        ...(resume.projects.length ? [{ label: "Projects", entries: entries(resume.projects) }] : []),
        ...[["Skills", resume.skills], ["Recognition", resume.recognition], ["Education", resume.education], ["Languages", resume.languages]]
          .filter(([, list]) => list.length).map(([label, list]) => ({ label, lines: /** @type {EditorialSpan[]} */ (list).map(line) })),
      ],
    },
    letter: {
      salutation: letter.salutation, signoff: letter.signoff, signature: letter.signature,
      paragraphs: letter.paragraphs.map((paragraph) => ({ text: paragraph.text, owner: paragraph.kind === "owner" })),
    },
    evidence: groups,
  };
}

/** @param {PacketFile[]} files */
function requirePacketFiles(files) {
  if (!Array.isArray(files) || files.length !== 6 || new Set(files.map((file) => file?.id)).size !== 6 || new Set(files.map((file) => file?.name)).size !== 6 || new Set(files.map((file) => `${file?.kind}:${file?.format}`)).size !== 6 || files.some((file) => !file?.id || typeof file.name !== "string" || !file.name.endsWith(`.${file.format}`) || !FORMATS.has(file.format) || !DOCUMENTS.has(file.kind))) {
    throw workflowOfficeError("packet_incomplete", "Drafting needs an HTML, PDF and Word copy of both documents before publishing.");
  }
}

/** @param {DraftOptions} options @returns {Promise<WorkflowPacket>} */
export async function prepareWorkflowDraft({ role, dossier, input = {}, signal, version: suppliedVersion, packetId, renderPacket, workDir, loadMarks }) {
  signal?.throwIfAborted();
  const styleId = normalizeOfficeStyleId(input.styleId ?? input.style) || OFFICE_STYLE_ID;
  const brief = workflowBrief(role, dossier, input.audience);
  const selectedVoice = styleId === OFFICE_STYLE_ID ? loadOfficeStyle(input.office?.stylePath)
    : input.office && !input.office.legacyVoicePath ? Promise.resolve(null) : loadWorkflowLegacyVoice(input.office?.legacyVoicePath);
  const [evidence, appliedVoice] = await Promise.all([loadWorkflowEvidence(input.office), selectedVoice]);
  if (dossier.evidence?.revision && ![evidence.ledgerRevision, evidence.version].includes(dossier.evidence.revision)) {
    throw workflowOfficeError("draft_evidence_changed", "The active résumé changed after research. Refresh the dossier, then start a new draft.", 409);
  }
  const style = appliedVoice ? officeStyleMetadata(appliedVoice) : { id: LEGACY_STYLE_ID, revision: "local-composition-v1", hash: workflowSha256("local-composition-v1"), scope: ["resume", "coverLetter"] };
  const revision = normalizeRevision(input.revision);
  /* A chosen line that left the approved evidence is never swapped for
     JobBored's own picks behind the owner's back. */
  if (revision?.resume?.claimIds.some((id) => !evidence.claims.some((claim) => claim.id === id))) {
    throw workflowOfficeError("revision_evidence_changed", "Some chosen résumé lines are no longer in your approved evidence. Choose the lines again.", 409);
  }
  const version = suppliedVersion || input.packetVersion || basename(workDir);
  if (!packetId || !version || !dossier.version) throw workflowOfficeError("packet_identity_required", "Drafting needs a saved opportunity, dossier revision and packet version.");
  await mkdir(workDir, { recursive: true, mode: 0o700 });
  signal?.throwIfAborted();
  /* When JobBored chose the lines, a résumé that spills onto page two is
     tried again with the compact line budgets; one is kept only if it fits
     one page. Every version is known before printing, so logos are looked
     up first only for employers printed in all of them; an employer that
     only the chosen version prints is looked up after the choice. */
  const full = composeWorkflowEditorial(evidence, brief, appliedVoice, revision);
  const compacts = revision?.resume ? [] : RESUME_LINES_COMPACT.map((lines) => composeWorkflowEditorial(evidence, brief, appliedVoice, revision, lines));
  const everyVersion = [full, ...compacts].map(printedEmployers);
  const ambiguous = new Set(everyVersion.flatMap(({ ambiguous: names }) => [...names]));
  const sure = everyVersion[0].names.filter((name) => everyVersion.every(({ names }) => names.includes(name)) && !ambiguous.has(targetSlug(name)));
  /** @param {string[]} names @returns {Promise<Array<[string, {src: string, alt: string, shape?: string}]>>} */
  const lookUp = async (names) => typeof loadMarks === "function" && names.length
    ? (await Promise.resolve().then(() => loadMarks(names)).catch(() => []) || []).map((/** @type {any} */ mark) => [mark.slug, mark])
    : [];
  /** @type {Map<string, {src: string, alt: string, shape?: string}>} */
  const marks = new Map(await lookUp(sure));
  /* An optional print goes to its own folder and replaces the kept files
     only once it succeeds, so a failed attempt never costs the good draft. */
  let attempts = 0;
  /* The owner's template choice; the packet renderer falls back to Editorial
     for a family the audit cannot map. */
  const template = typeof input.template === "string" ? input.template : undefined;
  /** @param {any} candidate */
  const tryPrint = async (candidate) => {
    const side = join(workDir, `.attempt-${++attempts}`);
    try {
      await mkdir(side, { recursive: true, mode: 0o700 });
      const result = await renderPacket({ workDir: side, packetId, role, dossier, brief, prepared: candidate, template, signal });
      return { result, side };
    } catch {
      signal?.throwIfAborted();
      await rm(side, { recursive: true, force: true });
      return null;
    }
  };
  /** @param {{result: Awaited<ReturnType<typeof renderPacket>>, side: string}} attempt */
  const keep = async ({ result, side }) => {
    for (const file of result.files) await rename(join(side, file.name), join(workDir, file.name));
    await rm(side, { recursive: true, force: true });
    return result;
  };
  let prepared = attachMarks(full, marks, ambiguous);
  let rendered = await renderPacket({ workDir, packetId, role, dossier, brief, prepared, template, signal });
  if (rendered.continuation?.page?.length) {
    for (const compact of compacts) {
      const attempt = await tryPrint(attachMarks(compact, marks, ambiguous));
      if (!attempt) continue;
      if (!attempt.result.continuation?.page?.length) { prepared = compact; rendered = await keep(attempt); break; }
      await rm(attempt.side, { recursive: true, force: true });
    }
  }
  const extra = printedEmployers(prepared).names.filter((name) => !sure.includes(name) && !ambiguous.has(targetSlug(name)));
  const more = new Map(await lookUp(extra));
  if (more.size) {
    const withLogos = attachMarks(structuredClone(prepared), more, ambiguous);
    const attempt = await tryPrint(withLogos);
    if (attempt && Boolean(attempt.result.continuation?.page?.length) === Boolean(rendered.continuation?.page?.length)) { prepared = withLogos; rendered = await keep(attempt); }
    else if (attempt) await rm(attempt.side, { recursive: true, force: true });
  }
  signal?.throwIfAborted();
  requirePacketFiles(rendered.files);
  const files = await Promise.all(rendered.files.map(async ({ id, name, format, kind }) => ({ id, name, format, kind, sha256: workflowSha256(await readWorkflowFile(workDir, name)) })));
  const { delivery, links, presentation } = buildClaimMap(prepared, brief, evidence, rendered.continuation, rendered.chrome, rendered.headedAbove);
  const selectedProof = prepared.review.selectedProof.map(({ id, refs }) => ({ id, sourceRefs: refs }));
  const review = {
    contract: REVIEW_CONTRACT, packetId, packetVersion: version, mode: brief.mode, audience: brief.audience,
    target: { organization: brief.organization, title: brief.title, url: brief.source_url, observation: brief.observation, sourceStatus: brief.source_status, sourceHash: workflowSha256(evidenceText(dossier.source?.text)) },
    selected_proof: selectedProof, requirements: prepared.review.requirements, editorial_review: prepared.review,
    claim_map: delivery, allowed_links: links, presentation,
    provenance: { dossierVersion: dossier.version, evidenceVersion: evidence.version, ledgerRevision: evidence.ledgerRevision, style, family: rendered.family, templateVersion: rendered.templateVersion },
    /* 2: owner wording is its own span kind and page-two repeats are mapped. */
    presentation_contract: 2,
    approved_claims: evidence.claims.map(({ id, text, sourceRefs, employerId }) => ({ id, text, sourceRefs, employerId })),
    approved_employers: evidence.employers,
  };
  const reviewBody = `${JSON.stringify(review, null, 2)}\n`;
  signal?.throwIfAborted();
  await writeFile(join(workDir, REVIEW), reviewBody, { flag: "wx", mode: 0o600 });
  return { version, id: packetId, audience: brief.audience, evidenceVersion: evidence.version, evidenceRevision: evidence.version, dossierVersion: dossier.version, style,
    family: rendered.family, templateVersion: rendered.templateVersion, files,
    cacheKey: workflowSha256(JSON.stringify([dossier.version, evidence.version, style.hash, brief.audience, rendered.family, rendered.templateVersion, revision])),
    reviewContract: 2, edits: prepared.review.edits, preview: packetPreview(prepared, evidence), ...(revision ? { revision } : {}),
    review: { sha256: workflowSha256(reviewBody), route: prepared.review.editorialRoute, wordCount: prepared.review.wordCount, withinWordTarget: prepared.review.withinWordTarget, checks: prepared.review.checks, selectedProof, sourceStatus: brief.source_status, sourceUrl: brief.source_url },
  };
}

/** @param {Record<string, any>} record @param {Record<string, any>} dossier */
function reviewProvenance(record, dossier) {
  /** @type {Issue[]} */
  const issues = [];
  /** @type {Map<string, {text:string,refs:string[],employerId?:string}>} */
  const approved = new Map();
  for (const claim of record.approved_claims || []) {
    if (claim.sourceRefs?.length && claim.text) approved.set(claim.id, { text: claim.text, refs: claim.sourceRefs, employerId: claim.employerId });
  }
  const sourceText = evidenceText(dossier.source?.text);
  const observation = evidenceText(record.target?.observation?.text);
  if (!observation || !sourceText.includes(observation) || record.target?.sourceHash !== workflowSha256(sourceText) || record.target?.sourceStatus !== dossier.source?.status || (dossier.role?.company && evidenceText(dossier.role.company) !== evidenceText(record.target?.organization)) || (dossier.role?.title && evidenceText(dossier.role.title) !== evidenceText(record.target?.title))) {
    issues.push({ status: "conflicts-with-source", code: "recipient_source_mismatch", message: "The recipient or observation does not match the saved dossier. Refresh research and draft again." });
  }
  for (const spans of Object.values(record.claim_map || {})) {
    for (const span of /** @type {EditorialSpan[]} */ (spans)) {
      if (!span.text || span.kind === "structure") continue;
      const source = approved.get(span.claimId);
      if (span.kind !== "candidate") continue;
      if (span.claimId.startsWith("candidate:") && span.sourceRefs.some((ref) => ref.startsWith("resume:"))) continue;
      if (span.claimId.startsWith("employer:") && span.sourceRefs.length) {
        const [, id, field] = span.claimId.split(":");
        const employer = (record.approved_employers || []).find((/** @type {any} */ entry) => entry.id === id);
        const dates = employer ? [...new Set([employer.start, employer.end].filter(Boolean))].join("–") : "";
        if (employer && evidenceText(field === "dates" ? dates : employer[field]) === span.text) continue;
      }
      if (source && source.refs.every((ref) => span.sourceRefs.includes(ref))) {
        const employer = (record.approved_employers || []).find((/** @type {any} */ entry) => entry.id === source.employerId);
        const attribution = employer && `At ${employer.name}, `;
        const body = attribution && span.text.startsWith(attribution) ? span.text.slice(attribution.length) : span.text;
        const normalized = (/** @type {string} */ text) => text.replace(/(^|[.!?] )I (?=[a-z])/g, "$1").replace(/[.!?]$/, "").toLowerCase();
        if (normalized(body) === normalized(source.text)) continue;
      }
      issues.push({ status: source ? "conflicts-with-source" : "needs-evidence", code: "claim_source_mismatch", message: "Check the claim, ownership and timeframe against its approved source, then draft again.", claimId: span.claimId });
    }
  }
  return { approved, issues };
}

/** @param {{role:Record<string,any>, dossier:Record<string,any>, packet?: WorkflowPacket | null, answers?: WorkflowAnswer[], signal?:AbortSignal, workDir:string, selectedFileIds?:string[], office?:{contentPath?:string,ledgerPath?:string},activeOffice?:{contentPath?:string,ledgerPath?:string}}} options */
export async function auditWorkflowPacket({ dossier, packet, answers = [], signal, workDir, selectedFileIds, office, activeOffice }) {
  signal?.throwIfAborted();
  const binding = { packetVersion: packet?.version || "", dossierVersion: dossier?.version || "", evidenceRevision: packet?.evidenceRevision || packet?.evidenceVersion || "" };
  if (!packet) return { ...binding, status: /** @type {const} */ ("waiting-for-draft"), files: [], answers: [], issues: [] };
  /** @type {Issue[]} */
  const issues = [];
  try {
    const reviewBody = await readWorkflowFile(workDir, REVIEW);
    const review = JSON.parse(reviewBody.toString("utf8"));
    const provenance = review.provenance || {};
    if (workflowSha256(reviewBody) !== packet.review?.sha256 || review.contract !== REVIEW_CONTRACT || review.packetId !== packet.id || review.packetVersion !== packet.version || provenance.dossierVersion !== dossier?.version || packet.dossierVersion !== dossier?.version || provenance.evidenceVersion !== packet.evidenceVersion || provenance.style?.hash !== packet.style?.hash || provenance.family !== packet.family || provenance.templateVersion !== packet.templateVersion || review.audience !== packet.audience) {
      throw new Error("The materials review is stale for this draft.");
    }
    requirePacketFiles(packet.files);
    if (office || process.env.JOBBORED_EDITORIAL_CONTENT_PATH || process.env.JOBBORED_EDITORIAL_LEDGER_PATH) {
      const pinned = await loadWorkflowEvidence(office);
      if (pinned.version !== packet.evidenceVersion) throw new Error("The pinned evidence has changed.");
    }
    if (activeOffice) {
      const active = await loadWorkflowEvidence(activeOffice).catch(() => null);
      if (!active || active.version !== packet.evidenceVersion) issues.push({ status: "needs-evidence", code: "approved_evidence_changed", message: "The active résumé or ledger changed. Refresh the dossier and draft a new version before preparing delivery." });
    }
    const proof = reviewProvenance(review, dossier);
    issues.push(...proof.issues);
    const chosen = selectedFileIds?.length ? packet.files.filter((file) => selectedFileIds.includes(file.id)) : packet.files;
    if (selectedFileIds?.length && (chosen.length !== new Set(selectedFileIds).size || new Set(chosen.map((file) => file.kind)).size !== DOCUMENTS.size)) {
      issues.push({ status: "needs-evidence", code: "artifact_selection_changed", message: "Choose the current résumé and letter copies before checking the packet." });
    }
    const fileResults = await Promise.all(chosen.map((file) => auditWorkflowFile(file, workDir, review.claim_map[file.kind], review.allowed_links, review.presentation?.[file.kind]?.[file.format] || [], signal)));
    /* A review written before page-two repeats were mapped can't tell a
       continued heading from new text: say how to fix it. */
    if (review.presentation_contract !== 2) {
      for (const result of fileResults) {
        for (const issue of result.issues) {
          if (issue.code === "unmapped_rendered_text" && chosen.some((file) => file.id === issue.fileId && file.kind === "resume")) {
            issue.message = "This résumé was made before two-page checks. Create updated documents, then recheck.";
          }
        }
      }
    }
    const answerResult = auditWorkflowAnswers(answers, proof.approved);
    issues.push(...fileResults.flatMap((result) => result.issues), ...answerResult.issues);
    const status = issues.some((issue) => issue.status === "conflicts-with-source") ? "conflicts-with-source" : issues.length ? "needs-evidence" : "verified";
    /* The owner's own paragraphs are confirmed present but never verified
       against evidence; the count travels with the audit so the handoff asks
       the owner to stand behind that wording. */
    const ownerWording = new Set(Object.values(review.claim_map || {}).flat().filter((span) => span?.kind === "owner").map((span) => span.claimId)).size;
    return { ...binding, status, ownerWording, files: fileResults.map(({ file }) => file), answers: answerResult.answers, issues };
  } catch {
    signal?.throwIfAborted();
    issues.push({ status: "needs-evidence", code: "packet_review_stale", message: "The pinned review could not be matched to this packet. Refresh the dossier or regenerate the materials." });
    return { ...binding, status: /** @type {const} */ ("needs-evidence"), files: [], answers: [], issues };
  }
}
