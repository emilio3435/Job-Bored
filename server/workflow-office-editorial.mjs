import { evidenceText, isCleanEditorialText, overlap, rankWorkflowClaims, topicTokens } from "./workflow-office-evidence.mjs";

/** @typedef {import("./workflow-office-evidence.mjs").ApprovedClaim} ApprovedClaim */
/** @typedef {import("./workflow-office-evidence.mjs").WorkflowEvidence} WorkflowEvidence */
/** @typedef {import("./workflow-office-evidence.mjs").WorkflowBrief} WorkflowBrief */
/** @typedef {import("./workflow-office-style.mjs").EditorialStyle} EditorialStyle */
/** @typedef {{text: string, claimId: string, supportClaimIds: string[], sourceRefs: string[], kind: string, metricTokens?: string[], links?: {href:string,text:string}[]}} EditorialSpan */
/** @typedef {{organization: string, title: string, dates: string, scope?: string, organizationSpan: EditorialSpan, titleSpan: EditorialSpan, datesSpan: EditorialSpan, bullets: EditorialSpan[]}} ResumeEntry */

const OWNERSHIP_VERBS = /^(Built|Co-built|Led|Managed|Co-developed|Coordinated|Designed|Developed|Created|Supported|Prepared|Helped|Ran|Directed|Tracked|Reviewed|Integrated|Operated|Owned|Defined|Validated|Tested|Analyzed|Improved|Deployed|Maintained|Mapped|Measured|Conducted|Introduced|Organized|Oversaw|Worked|Used|Launched|Shaped|Made|Wrote|Started|Presented|Trained|Documented)\b/u;

/** @param {string} text @param {string} id @param {string} kind @param {string[]} refs @param {string[]} [support] @returns {EditorialSpan} */
function span(text, id, kind, refs, support = []) {
  return { text, claimId: id, supportClaimIds: support, sourceRefs: [...new Set(refs)], kind };
}

/** @param {ApprovedClaim} claim @returns {EditorialSpan} */
function proofSpan(claim) {
  return { ...span(claim.text, claim.id, "candidate", claim.sourceRefs), metricTokens: (claim.metrics || []).map((metric) => metric.token).filter((token) => claim.text.includes(token)) };
}

/** @param {string | null | undefined} value */
function approvedDate(value) {
  const date = evidenceText(value);
  if (/^\d{4}(?:-\d{2}(?:-\d{2})?)?$/.test(date) || /^present$/i.test(date)) return date;
  return "";
}

/** @param {import("./workflow-office-evidence.mjs").Employer} employer @param {ApprovedClaim[]} claims @returns {ResumeEntry} */
function employmentEntry(employer, claims) {
  const organization = employer.name;
  const title = isCleanEditorialText(employer.title) ? evidenceText(employer.title) : "";
  const start = approvedDate(employer.start);
  const end = approvedDate(employer.end);
  const dates = start && end && start !== end ? `${start}–${end}` : start || end;
  const refs = Array.isArray(employer.sourceRefs) && employer.sourceRefs.length ? employer.sourceRefs : claims.flatMap((claim) => claim.sourceRefs);
  return {
    organization, title, dates, scope: employer.scope,
    organizationSpan: span(organization, `employer:${employer.id}:name`, "candidate", refs),
    titleSpan: span(title, `employer:${employer.id}:title`, "candidate", refs),
    datesSpan: span(dates, `employer:${employer.id}:dates`, "candidate", refs),
    bullets: claims.map(proofSpan),
  };
}

/** @param {WorkflowEvidence} evidence @param {WorkflowBrief | null} brief @param {{master?: boolean, ownership?: boolean}} [options] */
export function buildWorkflowResume(evidence, brief, { master = false, ownership = false } = {}) {
  const ranked = brief ? rankWorkflowClaims(evidence, brief) : evidence.claims.map((claim) => ({ claim, score: 0 }));
  const rank = new Map(ranked.map(({ claim, score }, index) => [claim.id, { score, index }]));
  const project = (/** @type {import("./workflow-office-evidence.mjs").Employer} */ entry) => /project|earlier-venture/i.test(entry.scope || "");
  const employment = evidence.employers.filter((entry) => !project(entry)).sort((a, b) => String(b.start || "").localeCompare(String(a.start || "")));
  const projectEvidence = evidence.employers.filter(project).map((entry) => ({ entry, score: Math.max(0, ...ranked.filter(({ claim }) => claim.employerId === entry.id).map(({ score }) => score)) })).sort((a, b) => b.score - a.score);
  const featured = ranked.find(({ claim }) => claim.employerId && !projectEvidence.some(({ entry }) => entry.id === claim.employerId) && claim.kind !== "role")?.claim;
  const sortClaims = (/** @type {ApprovedClaim[]} */ claims) => claims.sort((a, b) => (rank.get(a.id)?.index || 0) - (rank.get(b.id)?.index || 0));
  const experience = employment.flatMap((entry, index) => {
    const eligible = evidence.claims.filter((claim) => claim.employerId === entry.id);
    if (!eligible.length) return [];
    const limit = master ? eligible.length : index === 0 ? 3 : 1;
    return [employmentEntry(entry, sortClaims(eligible).slice(0, limit))];
  });
  // Expanding the master's source coverage must not silently invent a match
  // on the targeted CV. A project below the relevance threshold stays out.
  const projects = (master ? projectEvidence : projectEvidence.filter(({ score }) => score > 0).slice(0, brief?.audience === "prospect" ? 1 : 2)).flatMap(({ entry }) => {
    const eligible = evidence.claims.filter((claim) => claim.employerId === entry.id);
    if (!eligible.length) return [];
    const limit = master ? eligible.length : 2;
    const chosen = sortClaims(eligible).slice(0, limit);
    // In the approved source order, the test description precedes its result.
    return [employmentEntry(entry, eligible.sort((a, b) => evidence.claims.indexOf(a) - evidence.claims.indexOf(b)).filter((claim) => chosen.includes(claim)))];
  });
  const first = experience[0] || projects[0];
  const headlineSpan = first?.titleSpan || span("Professional experience", "structure:experience", "structure", []);
  const summaryClaim = featured || ranked.find(({ claim }) => claim.employerId)?.claim || evidence.claims[0];
  let summary = proofSpan(summaryClaim);
  if (ownership && first?.title && summaryClaim.employerId === employment[0]?.id && OWNERSHIP_VERBS.test(summary.text)) {
    // Keep all of the claim's exact words. A sentence break gives the
    // authority for the job title its own auditable source span.
    summary = { ...summary, text: summary.text.replace(/\s+([.!?])$/, "$1") };
  }
  const credentials = evidence.claims.filter((claim) => !claim.employerId).map(proofSpan);
  const credential = (/** @type {EditorialSpan} */ item) => evidence.claims.find((claim) => claim.id === item.claimId);
  const education = credentials.filter((item) => credential(item)?.kind === "education");
  const languages = credentials.filter((item) => /^languages?$/.test(item.claimId));
  const recognition = credentials.filter((item) => /^recognition|^award/.test(item.claimId));
  const skills = credentials.filter((item) => credential(item)?.kind === "credential" && ![...languages, ...recognition].includes(item));
  return { headline: headlineSpan.text, headlineSpan, summary, experience, projects, skills, recognition, education, languages };
}

/** @param {string} text */
function sentence(text) { return /[.!?]$/.test(text) ? text : `${text}.`; }

/** @param {ApprovedClaim} claim */
function proofInFirstPerson(claim) {
  return sentence(claim.text.replace(/(^|[.!?] )([A-Z][\p{L}-]*)/gu, (original, lead, verb) => OWNERSHIP_VERBS.test(verb) ? `${lead}I ${verb.toLowerCase()}` : original));
}

/** @param {WorkflowBrief} brief */
function sourceObservation(brief) {
  const excerpt = `“${sentence(brief.observation.text)}”`;
  if (brief.source_status !== "verified") {
    if (brief.audience === "job") return `One detail in the role brief stood out to me. ${excerpt}`;
    if (brief.audience === "client") return `The project notes give us a place to start. ${excerpt}`;
    return `I had a question about this part of the customer experience. ${excerpt}`;
  }
  if (brief.audience === "job") return `I kept coming back to a line in the posting. ${excerpt}`;
  if (brief.audience === "client") return `One line in the brief gives us somewhere to start. ${excerpt}`;
  return `I noticed this in your public materials. ${excerpt}`;
}

/** @param {WorkflowBrief} brief @param {boolean} singleAsk */
function invitation(brief, singleAsk) {
  if (brief.audience === "client") return `For a short pilot, I’d ${brief.next_step}. We could judge it by ${brief.measure}. Would you like me to put that scope on one page?`;
  if (brief.audience === "prospect") return singleAsk ? `Would it help if I sent a short note on how I’d ${brief.next_step}?` : `I’d be glad to send a short note on how I’d ${brief.next_step}.`;
  return `In the role, I’d ${brief.next_step}. A useful first check would be ${brief.measure}. Would you be open to talking through where you’d want that first pass to start?`;
}

/** @param {WorkflowEvidence} evidence @param {WorkflowBrief} brief @param {EditorialStyle | null} style */
export function composeWorkflowEditorial(evidence, brief, style) {
  const ranked = rankWorkflowClaims(evidence, brief);
  const direct = ranked.filter(({ score, claim }) => score > 0 && claim.employerId);
  const safeLetterProof = direct.filter(({ claim }) => OWNERSHIP_VERBS.test(claim.text));
  const asksForPaidSearch = brief.requirements.some((row) => /paid search|google ads/i.test(row.text));
  const paidSearchProof = asksForPaidSearch && safeLetterProof.find(({ claim }) => /paid search|google ads/i.test(claim.text));
  const eligible = paidSearchProof ? [paidSearchProof, ...safeLetterProof.filter((row) => row !== paidSearchProof)] : safeLetterProof;
  const proof = eligible.slice(0, brief.audience === "job" && style?.rules.includes("bridge") ? 2 : 1).map(({ claim }) => claim);
  const specificOpening = style?.rules.includes("opening");
  const observation = [sourceObservation(brief), specificOpening && brief.rationale].filter(Boolean).join(" ");
  const letterParagraphs = [span(observation, "target:observation", "recipient", [brief.observation.source])];
  for (const claim of proof) {
    const employer = evidence.employers.find((entry) => entry.id === claim.employerId);
    const byline = employer ? `At ${employer.name}, ` : "";
    const prose = proofInFirstPerson(claim);
    const text = byline ? `${byline}${prose[0].toLowerCase()}${prose.slice(1)}`.replace(/, i /, ", I ") : prose;
    letterParagraphs.push({ ...proofSpan(claim), text });
  }
  const bridgeSpan = brief.audience !== "prospect" && proof.length && brief.bridge && style?.rules.includes("rhythm") ? span(brief.bridge, "target:bridge", "proposal", [brief.observation.source], proof.map((claim) => claim.id)) : null;
  const close = span(invitation(brief, Boolean(style?.rules.includes("close"))), "target:proposal", "proposal", [brief.observation.source]);
  const contentSpans = [...letterParagraphs, ...(bridgeSpan ? [bridgeSpan] : []), close];
  if (bridgeSpan && proof.length) {
    const previous = letterParagraphs[letterParagraphs.length - 1];
    letterParagraphs[letterParagraphs.length - 1] = { ...previous, text: `${previous.text} ${bridgeSpan.text}` };
  } else if (bridgeSpan) letterParagraphs.push(bridgeSpan);
  letterParagraphs.push(close);
  const resume = buildWorkflowResume(evidence, brief, { ownership: Boolean(style?.rules.includes("ownership")) });
  const recipient = brief.recipient;
  const greeting = recipient.firstName ? `Hi ${recipient.firstName},` : brief.audience === "job" ? `Hi ${brief.organization} hiring team,` : brief.audience === "client" ? `Hi ${brief.organization} team,` : "Hello,";
  const letter = { recipient, subject: brief.title, date: "", salutation: greeting, paragraphs: letterParagraphs, contentSpans, signoff: "Thanks for your time,", signature: evidence.candidate.name };
  const wordCount = letterParagraphs.reduce((sum, paragraph) => sum + paragraph.text.split(/\s+/u).length, 0);
  const [minimum, maximum] = brief.audience === "job" ? [150, 220] : brief.audience === "client" ? [110, 175] : [65, 110];
  const nameSwapPass = observation.includes(brief.observation.text.replace(/[.!?]$/, "")) && topicTokens(brief.observation.text).size >= 4;
  const avoid = style?.avoid || [];
  const avoidPass = letterParagraphs.every(({ text }) => avoid.every((phrase) => !text.toLowerCase().includes(phrase.toLowerCase())));
  const review = { editorialRoute: style?.id === "office-v3" ? "office-v3-editorial" : style?.id === "legacy" ? "legacy-voice-composition" : "simple-local", wordCount, wordTarget: [minimum, maximum], withinWordTarget: wordCount >= minimum && wordCount <= maximum,
    checks: { nameSwap: nameSwapPass, plainLanguage: avoidPass, oneAsk: letterParagraphs.filter((p) => p.kind === "proposal").flatMap((p) => [...p.text.matchAll(/\?/g)]).length <= 1, ownership: true },
    selectedProof: proof.map((claim) => ({ id: claim.id, refs: claim.sourceRefs })),
    requirements: brief.requirements.map((row) => ({ ...row, relatedClaimIds: direct.filter(({ claim }) => overlap(topicTokens(row.text), topicTokens(claim.text)) >= 2).map(({ claim }) => claim.id) })),
  };
  return { candidate: evidence.candidate, resume, letter, review };
}
