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

/** @param {import("./workflow-office-evidence.mjs").Employer} employer @param {ApprovedClaim[]} claims @param {ApprovedClaim[]} [support] @returns {ResumeEntry} */
function employmentEntry(employer, claims, support = claims) {
  const organization = employer.name;
  const title = isCleanEditorialText(employer.title) ? evidenceText(employer.title) : "";
  const start = approvedDate(employer.start);
  const end = approvedDate(employer.end);
  const dates = start && end && start !== end ? `${start}–${end}` : start || end;
  /* An entry printed without bullets still names its source through the employer's approved lines. */
  const refs = Array.isArray(employer.sourceRefs) && employer.sourceRefs.length ? employer.sourceRefs : (claims.length ? claims : support).flatMap((claim) => claim.sourceRefs);
  return {
    organization, title, dates, scope: employer.scope,
    organizationSpan: span(organization, `employer:${employer.id}:name`, "candidate", refs),
    titleSpan: span(title, `employer:${employer.id}:title`, "candidate", refs),
    datesSpan: span(dates, `employer:${employer.id}:dates`, "candidate", refs),
    bullets: claims.map(proofSpan),
  };
}

/* How many approved lines a targeted résumé carries per entry, newest role
   first. The print layout fits them to one page, or fills page one before it
   continues on a second. */
const RESUME_LINES = { lead: 5, recent: 3, earlier: 2, project: 3, projects: 3 };
/* A shorter budget for when the full one spills a little onto page two:
   a one-page résumé beats a second page holding a line or two. */
export const RESUME_LINES_COMPACT = [{ lead: 4, recent: 2, earlier: 1, project: 2, projects: 2 }, { lead: 3, recent: 2, earlier: 1, project: 2, projects: 1 }, { lead: 3, recent: 1, earlier: 1, project: 2, projects: 2 }];

/**
 * @param {WorkflowEvidence} evidence @param {WorkflowBrief | null} brief
 * @param {{master?: boolean, ownership?: boolean, selection?: string[] | null, lines?: typeof RESUME_LINES}} [options]
 *   selection: the owner's chosen approved claim IDs; when present it replaces
 *   the automatic choice, and only approved claims can be chosen.
 */
export function buildWorkflowResume(evidence, brief, { master = false, ownership = false, selection = null, lines = RESUME_LINES } = {}) {
  const chosenIds = Array.isArray(selection) ? new Set(selection) : null;
  const ranked = brief ? rankWorkflowClaims(evidence, brief) : evidence.claims.map((claim) => ({ claim, score: 0 }));
  const rank = new Map(ranked.map(({ claim, score }, index) => [claim.id, { score, index }]));
  const project = (/** @type {import("./workflow-office-evidence.mjs").Employer} */ entry) => /project|earlier-venture/i.test(entry.scope || "");
  const employment = evidence.employers.filter((entry) => !project(entry)).sort((a, b) => String(b.start || "").localeCompare(String(a.start || "")));
  const projectEvidence = evidence.employers.filter(project).map((entry) => ({ entry, score: Math.max(0, ...ranked.filter(({ claim }) => claim.employerId === entry.id).map(({ score }) => score)) })).sort((a, b) => b.score - a.score);
  /* With an owner selection, the summary is drawn only from the chosen
     lines, so an unchecked line never survives in the opening statement. */
  const pool = chosenIds ? ranked.filter(({ claim }) => chosenIds.has(claim.id)) : ranked;
  const featured = pool.find(({ claim }) => claim.employerId && !projectEvidence.some(({ entry }) => entry.id === claim.employerId) && claim.kind !== "role")?.claim;
  const sortClaims = (/** @type {ApprovedClaim[]} */ claims) => claims.sort((a, b) => (rank.get(a.id)?.index || 0) - (rank.get(b.id)?.index || 0));
  const summaryClaim = featured || pool.find(({ claim }) => claim.employerId)?.claim || pool[0]?.claim || evidence.claims[0];
  /* The summary already says its line, so the bullets skip it when the
     entry has another line to show. JobBored's own picks also skip a line
     the ledger marks as overlapping one already chosen (two lines carrying
     the same "$10M+"), keeping the higher-ranked of the two across the
     whole résumé, whatever order the employers print in. The owner's
     selection is kept as chosen, apart from the summary repeat. */
  const overlapping = (/** @type {ApprovedClaim} */ a, /** @type {ApprovedClaim} */ b) =>
    (Array.isArray(a.overlaps) && a.overlaps.includes(b.id)) || (Array.isArray(b.overlaps) && b.overlaps.includes(a.id));
  /** @type {ApprovedClaim[]} */
  const winners = master || !summaryClaim ? [] : [summaryClaim];
  const suppressed = new Set();
  if (!master) {
    for (const { claim } of ranked) {
      if (claim.id === summaryClaim?.id) continue;
      if (winners.some((winner) => overlapping(claim, winner))) suppressed.add(claim.id);
      else winners.push(claim);
    }
  }
  const overlaps = (/** @type {ApprovedClaim} */ claim) => suppressed.has(claim.id);
  /** @param {ApprovedClaim[]} claims @param {number} limit */
  const distinct = (claims, limit) => {
    /** @type {ApprovedClaim[]} */
    const picked = [];
    for (const claim of claims) {
      if (picked.length >= limit) break;
      if (claim.id === summaryClaim?.id || overlaps(claim)) continue;
      picked.push(claim);
    }
    /* An entry whose only line is the summary, or overlaps one already
       shown, keeps its heading and prints no bullet. */
    return picked.length || claims.every((claim) => claim.id === summaryClaim?.id || overlaps(claim)) ? picked : claims.slice(0, Math.min(1, limit));
  };
  /** @param {ApprovedClaim[]} picked */
  const withoutSummary = (picked) => picked.length > 1 ? picked.filter((claim) => claim.id !== summaryClaim?.id) : picked;
  const experience = employment.flatMap((entry, index) => {
    const eligible = evidence.claims.filter((claim) => claim.employerId === entry.id);
    if (!eligible.length) return [];
    if (chosenIds) {
      const picked = withoutSummary(sortClaims(eligible.filter((claim) => chosenIds.has(claim.id))));
      return picked.length ? [employmentEntry(entry, picked)] : [];
    }
    if (master) return [employmentEntry(entry, sortClaims(eligible))];
    const limit = index === 0 ? lines.lead : index < 3 ? lines.recent : lines.earlier;
    return [employmentEntry(entry, distinct(sortClaims(eligible), limit), eligible)];
  });
  // Expanding the master's source coverage must not silently invent a match
  // on the targeted CV. A project below the relevance threshold stays out.
  const projectPool = master ? projectEvidence : chosenIds ? projectEvidence
    : projectEvidence.filter(({ score }) => score > 0).slice(0, brief?.audience === "prospect" ? 1 : lines.projects);
  const projects = projectPool.flatMap(({ entry }) => {
    const eligible = evidence.claims.filter((claim) => claim.employerId === entry.id);
    if (!eligible.length) return [];
    const limit = master ? eligible.length : lines.project;
    const chosen = chosenIds ? withoutSummary(eligible.filter((claim) => chosenIds.has(claim.id))) : master ? eligible : distinct(sortClaims(eligible), limit);
    /* A project whose lines are all in the summary keeps its heading, so a
       résumé of one project still has a section. */
    if (!chosen.length) return chosenIds ? [] : [employmentEntry(entry, [], eligible)];
    // In the approved source order, the test description precedes its result.
    return [employmentEntry(entry, eligible.sort((a, b) => evidence.claims.indexOf(a) - evidence.claims.indexOf(b)).filter((claim) => chosen.includes(claim)))];
  });
  const first = experience[0] || projects[0];
  const headlineSpan = first?.titleSpan || span("Professional experience", "structure:experience", "structure", []);
  let summary = proofSpan(summaryClaim);
  if (ownership && first?.title && summaryClaim.employerId === employment[0]?.id && OWNERSHIP_VERBS.test(summary.text)) {
    // Keep all of the claim's exact words. A sentence break gives the
    // authority for the job title its own auditable source span.
    summary = { ...summary, text: summary.text.replace(/\s+([.!?])$/, "$1") };
  }
  const credentials = evidence.claims.filter((claim) => !claim.employerId && (!chosenIds || chosenIds.has(claim.id))).map(proofSpan);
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

/** @param {string} text */
function words(text) { return String(text || "").split(/\s+/u).filter(Boolean).length; }

/* The owner's own wording replaces a generated paragraph. It is kept as the
   owner's text (kind "owner"): it is never presented as an approved claim,
   and the dossier labels it as an edit that was not checked against evidence.
   Length limits are enforced when the request arrives, never by truncation. */
export const MAX_OWNER_PARAGRAPH = 1500;
export const MAX_LETTER_PARAGRAPHS = 4;
/** @param {unknown} value */
export function ownerText(value) {
  return typeof value === "string" ? value.replace(/\r/g, "").replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, "").replace(/[ \t]+/g, " ").trim() : "";
}

/**
 * @param {WorkflowEvidence} evidence @param {WorkflowBrief} brief @param {EditorialStyle | null} style
 * @param {{resume?: {claimIds?: string[]}, letter?: {paragraphs?: string[]}} | null} [revision]
 *   the owner's requested changes: which approved lines the résumé carries,
 *   and their own wording for letter paragraphs.
 */
export function composeWorkflowEditorial(evidence, brief, style, revision = null, lines = RESUME_LINES) {
  const ranked = rankWorkflowClaims(evidence, brief);
  const direct = ranked.filter(({ score, claim }) => score > 0 && claim.employerId);
  const safeLetterProof = direct.filter(({ claim }) => OWNERSHIP_VERBS.test(claim.text));
  const asksForPaidSearch = brief.requirements.some((row) => /paid search|google ads/i.test(row.text));
  const paidSearchProof = asksForPaidSearch && safeLetterProof.find(({ claim }) => /paid search|google ads/i.test(claim.text));
  const ordered = paidSearchProof ? [paidSearchProof, ...safeLetterProof.filter((row) => row !== paidSearchProof)] : safeLetterProof;
  /* Spread the proof across employers before repeating one. */
  const seenEmployers = new Set();
  const eligible = [...ordered.filter(({ claim }) => !seenEmployers.has(claim.employerId) && seenEmployers.add(claim.employerId)), ...ordered]
    .filter((row, index, all) => all.indexOf(row) === index);
  const baseProof = brief.audience === "job" && style?.rules.includes("bridge") ? 2 : 1;
  const [, wordCeiling] = brief.audience === "job" ? [150, 220] : brief.audience === "client" ? [110, 175] : [65, 110];
  /* A job letter carries a third proof paragraph when the letter still fits
     its word target with it. */
  const fixedWords = words(sourceObservation(brief)) + words(brief.rationale) + words(brief.bridge) + words(invitation(brief, true));
  let proofCount = Math.min(baseProof, eligible.length);
  if (brief.audience === "job") {
    while (proofCount < Math.min(3, eligible.length) &&
      fixedWords + eligible.slice(0, proofCount + 1).reduce((sum, { claim }) => sum + words(claim.text) + 4, 0) <= wordCeiling) proofCount += 1;
  }
  const proof = eligible.slice(0, proofCount).map(({ claim }) => claim);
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
  /* The letter template holds four paragraphs. A third proof joins the
     second proof's paragraph; each stays its own auditable span. */
  while (letterParagraphs.length > 3) {
    const extra = /** @type {EditorialSpan} */ (letterParagraphs.pop());
    const previous = letterParagraphs[letterParagraphs.length - 1];
    letterParagraphs[letterParagraphs.length - 1] = { ...previous, text: `${previous.text} ${extra.text}` };
  }
  if (bridgeSpan && proof.length) {
    const previous = letterParagraphs[letterParagraphs.length - 1];
    letterParagraphs[letterParagraphs.length - 1] = { ...previous, text: `${previous.text} ${bridgeSpan.text}` };
  } else if (bridgeSpan) letterParagraphs.push(bridgeSpan);
  letterParagraphs.push(close);
  const selection = Array.isArray(revision?.resume?.claimIds) ? revision.resume.claimIds.filter((id) => evidence.claims.some((claim) => claim.id === id)) : null;
  const resume = buildWorkflowResume(evidence, brief, { ownership: Boolean(style?.rules.includes("ownership")), selection: selection && selection.length ? selection : null, lines });
  /* The owner's revision is the whole letter body, in order. A paragraph
     that matches a composed paragraph word for word keeps its audited spans;
     any other text is the owner's own wording. Nothing is overlaid by
     position, so a removed paragraph can't come back on a later edit. */
  const owned = Array.isArray(revision?.letter?.paragraphs)
    ? revision.letter.paragraphs.map(ownerText).filter(Boolean).slice(0, MAX_LETTER_PARAGRAPHS) : [];
  let editedCount = 0;
  if (owned.length) {
    const composed = [...letterParagraphs];
    const kept = new Set();
    const next = owned.map((text, index) => {
      const match = composed.find((paragraph) => paragraph.text === text && !kept.has(paragraph));
      if (match) { kept.add(match); return match; }
      editedCount += 1;
      return span(text, `owner:paragraph-${index + 1}`, "owner", []);
    });
    /* A rewritten paragraph counts once; a removed one counts on its own. */
    editedCount += Math.max(0, composed.length - kept.size - editedCount);
    const spans = next.flatMap((paragraph) => paragraph.kind === "owner" ? [paragraph] : contentSpans.filter((item) => paragraph.text.includes(item.text)));
    letterParagraphs.splice(0, letterParagraphs.length, ...next);
    contentSpans.splice(0, contentSpans.length, ...spans.filter((item, index, all) => all.indexOf(item) === index));
  }
  const recipient = brief.recipient;
  const greeting = recipient.firstName ? `Hi ${recipient.firstName},` : brief.audience === "job" ? `Hi ${brief.organization} hiring team,` : brief.audience === "client" ? `Hi ${brief.organization} team,` : "Hello,";
  const letter = { recipient, subject: brief.title, date: "", salutation: greeting, paragraphs: letterParagraphs, contentSpans, signoff: "Thanks for your time,", signature: evidence.candidate.name };
  const wordCount = letterParagraphs.reduce((sum, paragraph) => sum + paragraph.text.split(/\s+/u).length, 0);
  const [minimum, maximum] = brief.audience === "job" ? [150, 220] : brief.audience === "client" ? [110, 175] : [65, 110];
  const nameSwapPass = letterParagraphs.some(({ text }) => text.includes(brief.observation.text.replace(/[.!?]$/, ""))) && topicTokens(brief.observation.text).size >= 4;
  const avoid = style?.avoid || [];
  const avoidPass = letterParagraphs.every(({ text }) => avoid.every((phrase) => !text.toLowerCase().includes(phrase.toLowerCase())));
  const review = { editorialRoute: style?.id === "office-v3" ? "office-v3-editorial" : style?.id === "legacy" ? "legacy-voice-composition" : "simple-local", wordCount, wordTarget: [minimum, maximum], withinWordTarget: wordCount >= minimum && wordCount <= maximum,
    checks: { nameSwap: nameSwapPass, plainLanguage: avoid.length ? avoidPass : null, oneAsk: letterParagraphs.filter((p) => p.kind === "proposal" || p.kind === "owner").flatMap((p) => [...p.text.matchAll(/\?/g)]).length <= 1, ownership: true },
    selectedProof: proof.map((claim) => ({ id: claim.id, refs: claim.sourceRefs })),
    edits: { resumeSelection: selection && selection.length ? selection.length : 0, letterParagraphs: editedCount,
      ownerParagraphs: letterParagraphs.filter((paragraph) => paragraph.kind === "owner").length },
    requirements: brief.requirements.map((row) => ({ ...row, relatedClaimIds: direct.filter(({ claim }) => overlap(topicTokens(row.text), topicTokens(claim.text)) >= 2).map(({ claim }) => claim.id) })),
  };
  return { candidate: evidence.candidate, resume, letter, review };
}
