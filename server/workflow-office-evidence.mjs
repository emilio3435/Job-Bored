import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { normalizeWorkflowAudience, workflowOfficeError, workflowSha256 } from "./workflow-office-style.mjs";

/** @typedef {{ id: string, kind?: string, text: string, employerId?: string | null, sourceRefs: string[], tools?: string[], metrics?: {token: string, unit?: string}[], tags?: string[], transferable?: string[], permission?: string, overlaps?: string[] }} ApprovedClaim */
/** @typedef {{id: string, name: string, title?: string, location?: string, start?: string | null, end?: string | null, scope?: string, site?: string, sourceRefs?: string[]}} Employer */
/** @typedef {{name: string, headline?: string, contact: Record<string, string>}} Candidate */
/** @typedef {{id: string, text: string, kind: "required" | "preferred" | "context" | "unknown", source: string}} TargetRequirement */
/** @typedef {{ version: string, ledgerRevision: string, filename: string, candidate: Candidate, claims: ApprovedClaim[], employers: Employer[], contactRefs: string[], identityRef: string }} WorkflowEvidence */
/** @typedef {{ mode: "role" | "client" | "prospect", audience: import("./workflow-office-style.mjs").WorkflowAudience, organization: string, title: string, source_url: string, source_date: string, source_status: string, source: string, observation: { text: string, source: string }, recipient: {name: string, firstName: string, title: string, organization: string}, requirements: TargetRequirement[], next_step: string, measure: string, priority: string, rationale: string, bridge: string }} WorkflowBrief */

const MAX_INPUT_BYTES = 2_000_000;
const LEDGER_ID = "materials.claim-ledger.v1";
const EVIDENCE_KINDS = new Set(["resume", "linkedin", "profile", "manual", "context-dump"]);
const INSTRUCTION = /(?:^|[\s[(])(?:system|assistant|developer)\s*:|\b(?:ignore|disregard|override|forget)\s+(?:all\s+|any\s+|the\s+|your\s+)?(?:previous|prior|earlier|above|system|developer)\s+(?:instructions|rules|prompts)|\b(?:prompt injection|hidden instructions?)\b|<\/?(?:system|assistant|developer)\b/iu;
const PLACEHOLDER = /\[(?:insert|add|your|name|company|recipient|date|placeholder|tbd)\b[^\]]*\]|\{\{[^}]+\}\}|\b(?:TBD|TODO|Lorem ipsum)\b/i;
const IGNORED = new Set("a an and are as at be been by can for from had has have how in into is it its of on or our so than that the their them these they this through to use was were what when where which while will with would you your".split(" "));

/** @param {unknown} value */
export function evidenceText(value) {
  return typeof value === "string" ? value.normalize("NFC").replace(/\s+/gu, " ").trim() : "";
}

/** @param {unknown} value */
export function isCleanEditorialText(value) {
  const text = evidenceText(value);
  return Boolean(text && !INSTRUCTION.test(text) && !PLACEHOLDER.test(text));
}

/** @param {unknown} value */
function isId(value) {
  return typeof value === "string" && /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/.test(value);
}

/** @param {unknown} value */
function publicLink(value) {
  try {
    const url = new URL(evidenceText(value));
    if (/^https?:$/.test(url.protocol) && !url.username && !url.password && url.hostname) return url.href;
  } catch { /* A missing URL can accompany owner-provided evidence. */ }
  return "";
}

/** @param {string} path @param {string} kind */
async function readApprovedJson(path, kind) {
  try {
    const raw = await readFile(path);
    if (raw.length > MAX_INPUT_BYTES) throw new Error("oversized JSON");
    return { data: JSON.parse(raw.toString("utf8").replace(/^\uFEFF/, "")), hash: workflowSha256(raw) };
  } catch {
    throw workflowOfficeError("approved_evidence_missing", `The local ${kind} file is missing or unreadable. Update the approved profile and retry.`);
  }
}

/** @param {{contentPath?: string, ledgerPath?: string}} [options] @returns {Promise<WorkflowEvidence>} */
export async function loadWorkflowEvidence(options = {}) {
  const profile = join(process.env.JOBBORED_HOME || join(homedir(), ".jobbored"), "profile");
  const contentPath = options.contentPath || process.env.JOBBORED_EDITORIAL_CONTENT_PATH || join(profile, "editorial-content.json");
  const ledgerPath = options.ledgerPath || process.env.JOBBORED_EDITORIAL_LEDGER_PATH || join(profile, "editorial-claims.json");
  const [content, ledger] = await Promise.all([readApprovedJson(contentPath, "approved résumé"), readApprovedJson(ledgerPath, "claim ledger")]);
  const contentData = content.data;
  const ledgerData = ledger.data;
  if (contentData?.schema_version !== 1 || !isCleanEditorialText(contentData.candidate?.name) || ledgerData?.contract !== LEDGER_ID || !evidenceText(ledgerData.ledgerHash) || !Array.isArray(ledgerData.claims) || !Array.isArray(ledgerData.employers) || !Array.isArray(ledgerData.sources)) {
    throw workflowOfficeError("approved_evidence_invalid", "The approved résumé and claim ledger must use their versioned evidence formats.");
  }
  const knownSources = new Set(ledgerData.sources.filter((/** @type {any} */ src) => isId(src?.id) && EVIDENCE_KINDS.has(src?.kind)).map((/** @type {any} */ src) => src.id));
  const sourceRefs = (/** @type {unknown} */ values) => Array.isArray(values) ? values.filter((/** @type {unknown} */ ref) => typeof ref === "string" && knownSources.has(ref.split("#", 1)[0]) && isCleanEditorialText(ref)) : [];
  const employers = /** @type {Employer[]} */ (ledgerData.employers.filter((/** @type {any} */ entry) => isId(entry?.id) && isCleanEditorialText(entry?.name)));
  const employerIds = new Set(employers.map((entry) => entry.id));
  /** @type {Map<string, { tags?: unknown[], transferable?: unknown[] }>} */
  const ranking = new Map((Array.isArray(contentData.proofs) ? contentData.proofs : []).filter((/** @type {any} */ proof) => isId(proof?.id)).map((/** @type {any} */ proof) => [proof.id, proof]));
  /** @type {Set<string>} */
  const ids = new Set();
  /** @type {ApprovedClaim[]} */
  const claims = [];
  for (const claim of ledgerData.claims) {
    if (!claim || !isId(claim.id) || claim.verified !== true || !isCleanEditorialText(claim.text) || (claim.employerId && !employerIds.has(claim.employerId)) || claim.permission === "private" || claim.shareable === false || claim.attribution === "inferred" || claim.review) continue;
    const refs = sourceRefs(claim.sourceRefs).length ? sourceRefs(claim.sourceRefs) : sourceRefs(claim.provenance?.refs);
    if (!refs.length) continue;
    if (ids.has(claim.id)) throw workflowOfficeError("approved_evidence_invalid", "The claim ledger repeats an approved claim ID.");
    ids.add(claim.id);
    const variants = ranking.get(claim.id);
    claims.push({ ...claim, text: evidenceText(claim.text), sourceRefs: refs, tags: (variants?.tags || []).filter(isCleanEditorialText), transferable: (variants?.transferable || []).filter(isCleanEditorialText) });
  }
  if (!claims.length || !knownSources.size || employerIds.size !== employers.length) {
    throw workflowOfficeError("approved_evidence_invalid", "The claim ledger needs distinct verified claims with approved source excerpts.");
  }
  /** @type {Record<string, string>} */
  const contact = {};
  const rawContact = contentData.candidate.contact || {};
  for (const key of ["location", "email", "phone", "linkedin", "portfolio", "website"]) {
    const value = evidenceText(rawContact[key]);
    if (!isCleanEditorialText(value)) continue;
    if (key === "email" && !/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(value)) continue;
    if (key === "phone" && !/^[+\d().\s-]{7,25}$/.test(value)) continue;
    if (["website", "portfolio", "linkedin"].includes(key)) {
      const url = publicLink(/^https?:/i.test(value) ? value : `https://${value}`);
      if (url) contact[key === "website" ? "portfolio" : key] = url;
    } else contact[key] = value;
  }
  const identityRef = `resume:${content.hash}:identity`;
  return {
    version: workflowSha256(JSON.stringify([content.hash, ledger.hash])), ledgerRevision: ledgerData.ledgerHash,
    filename: basename(ledgerPath), candidate: { name: evidenceText(contentData.candidate.name), contact },
    claims, employers, identityRef, contactRefs: [`resume:${content.hash}:approved-contact`],
  };
}

/** @param {unknown} value */
export function topicTokens(value) {
  return new Set((evidenceText(value).toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}+-]*/gu) || []).filter((word) => word.length > 2 && !IGNORED.has(word)).map((word) => word.length > 4 ? word.replace(/(?:ing|ed|s)$/, "") : word));
}

/** @param {Set<string>} a @param {Set<string>} b */
export function overlap(a, b) {
  return [...a].filter((word) => b.has(word)).length;
}

const TOPICS = [
  { match: /qualifi(?:ed|cation).*leads|sales.*handoff|connect search.*(?:pipeline|revenue)/i, priority: "the handoff from search to sales", action: "trace one recent inquiry from the search that brought it in to the way sales qualified it", measure: "whether the team can reproduce the count and explain where each qualified inquiry came from", rationale: "The sales team needs to know which inquiries are worth following up on, and the search team needs to see what led to them.", bridge: "I’d use that experience to put search and sales in the same review and agree on what to call a qualified inquiry." },
  { match: /paid search|google ads|advertis|media buying|budget/i, priority: "paid-search decisions", action: "review one recent search campaign and trace the data behind its next budget decision", measure: "whether the team has enough evidence to justify that decision", rationale: "I’m interested in how your team decides which search activity deserves another dollar.", bridge: "I’d bring that measurement approach to the conversation with the people running the campaigns." },
  { match: /analytics|attribution|reporting|metrics|conversion|measurement|tracking|pipeline/i, priority: "measurement", action: "trace one recent example from its first touch to the final handoff", measure: "whether the team can explain where the result came from and reproduce the count", rationale: "A report can give the team a shared view of the work when people can follow how its counts were made.", bridge: "I’d use the same habit here and open the source records with the people who rely on the report." },
  { match: /search|seo|visibility|discover|ranking|organic/i, priority: "search visibility", action: "follow one live search query through to the page and its next action", measure: "whether the intended result and next action are easy to find", rationale: "I like starting with what a person searching can actually find and do next.", bridge: "I’d bring the same practice here and check what the searcher sees before proposing a change." },
  { match: /intake|onboard|support|handoff|customer|service|request/i, priority: "the customer handoff", action: "walk one recent request through the current handoff and record where ownership changes", measure: "whether the new owner knows the next action without asking for it twice", rationale: "It matters who picks up a request at the moment the customer is waiting for an answer.", bridge: "I’d use the same approach here and ask the people handing the work off where they have to fill in the blanks." },
  { match: /automati|workflow|operation|process|integrat|platform/i, priority: "the working process", action: "walk one real example through the existing process and identify the first decision worth simplifying", measure: "whether the same request can be handled with fewer manual steps", rationale: "The team often knows which manual step costs time once it can see a whole example together.", bridge: "I’d bring that practice here and walk the existing process with the people closest to it." },
];
const DEFAULT_TOPIC = { priority: "the stated priority", action: "walk through one recent example with the people who own the work and agree on what to check first", measure: "whether the team can name the next decision and the evidence needed to make it", rationale: "", bridge: "" };

/** @param {string} text */
function topicFor(text) { return TOPICS.find((topic) => topic.match.test(text)) || DEFAULT_TOPIC; }

/** @param {{ text?: unknown }} source */
function usableSourceSentences(source) {
  return String(source.text || "").split(/\r?\n|(?<=[.!?])\s+(?=[A-Z])/u)
    .map((line) => evidenceText(line.replace(/^\s*[-*•]\s+/, "")))
    .filter((line) => line.length >= 28 && line.length <= 300 && isCleanEditorialText(line) && topicTokens(line).size >= 4 && !/^https?:\/\//i.test(line));
}

/** @param {Record<string, any>} role @param {Record<string, any>} dossier @param {unknown} audienceOverride @returns {WorkflowBrief} */
export function workflowBrief(role, dossier, audienceOverride) {
  const target = dossier.role || {};
  const source = dossier.source || {};
  const organization = evidenceText(target.company || role.company);
  const audience = normalizeWorkflowAudience(audienceOverride || target.audience || dossier.audience || role.audience) || "job";
  const title = evidenceText(target.title || role.title || (audience === "prospect" ? "Introduction" : ""));
  if (dossier.status !== "ready" || !isCleanEditorialText(organization) || !isCleanEditorialText(title) || !["verified", "unchecked"].includes(source.status) || (source.status === "unchecked" && source.kind !== "pasted")) {
    throw workflowOfficeError("dossier_source_required", "Save a readable posting, client brief or public observation before drafting.");
  }
  const sourceUrl = publicLink(source.url || target.url || role.url);
  if (source.status === "verified" && !sourceUrl) throw workflowOfficeError("dossier_source_required", "The verified recipient source is missing its posting URL.");
  if ((role.company && evidenceText(role.company) !== organization) || (role.title && evidenceText(role.title) !== title) || (target.url && role.url && publicLink(target.url) !== publicLink(role.url))) {
    throw workflowOfficeError("dossier_role_changed", "The opportunity changed after research. Refresh the dossier before drafting.");
  }
  const sourceText = evidenceText(source.text);
  const sourceRef = `target:${dossier.version}:${sourceUrl || source.kind}`;
  /** @type {TargetRequirement[]} */
  const requirements = [];
  for (const row of (Array.isArray(dossier.requirements) ? dossier.requirements : [])) {
    const text = evidenceText(row?.text);
    if (!isCleanEditorialText(text) || text.length > 300 || !sourceText.includes(text)) continue;
    requirements.push({ id: isId(row.id) ? row.id : `requirement-${requirements.length + 1}`, text, kind: row.kind === "must-have" || row.kind === "required" ? "required" : row.kind === "preferred" ? "preferred" : "context", source: sourceRef });
  }
  const suppliedObservation = evidenceText(dossier.observation?.text);
  const preferred = requirements.map(({ text, kind }) => ({ text, score: Math.min(topicTokens(text).size, 18) + (kind === "required" ? 2 : 0) + (topicFor(text) === DEFAULT_TOPIC ? 0 : 2) })).sort((a, b) => b.score - a.score).map(({ text }) => text);
  const observation = [suppliedObservation, ...preferred, ...usableSourceSentences(source)].find((line) => line.length >= 24 && line.length <= 300 && sourceText.includes(line) && isCleanEditorialText(line));
  if (!observation) throw workflowOfficeError("dossier_observation_required", "Add a concrete excerpt from the recipient source before drafting.");
  const observationTopic = topicFor(observation);
  const recipient = target.recipient || dossier.recipient;
  const recipientName = evidenceText(recipient?.name);
  const name = recipient?.verified === true && isCleanEditorialText(recipientName) && sourceText.includes(recipientName) ? recipientName : "";
  const recipientTitle = evidenceText(recipient?.title);
  return {
    mode: audience === "job" ? "role" : audience, audience, organization, title, source_url: sourceUrl,
    source_date: evidenceText(source.checkedAt), source_status: source.status, source: sourceRef,
    observation: { text: observation, source: sourceRef }, requirements,
    recipient: { name, firstName: name.split(" ")[0], title: name && isCleanEditorialText(recipientTitle) && sourceText.includes(recipientTitle) ? recipientTitle : "", organization },
    next_step: observationTopic.action, measure: observationTopic.measure, priority: observationTopic.priority, rationale: observationTopic.rationale, bridge: observationTopic.bridge,
  };
}

/** @param {WorkflowEvidence} evidence @param {WorkflowBrief} brief */
export function rankWorkflowClaims(evidence, brief) {
  const terms = topicTokens([brief.title, brief.observation.text, ...brief.requirements.map((row) => row.text)].join(" "));
  const phrase = ` ${[...terms].join(" ")} `;
  return evidence.claims.map((claim) => {
    const tags = (claim.tags || []).filter((tag) => {
      const words = [...topicTokens(tag)];
      return words.length && words.every((word) => terms.has(word)) && (words.length === 1 || phrase.includes(` ${words.join(" ")} `));
    });
    const transferable = (claim.transferable || []).filter((tag) => overlap(topicTokens(tag), terms) > 0);
    return { claim, score: tags.length * 5 + transferable.length * 2 + overlap(topicTokens(claim.text), terms) };
  }).sort((a, b) => b.score - a.score);
}
