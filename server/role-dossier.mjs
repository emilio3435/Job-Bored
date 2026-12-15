import { createHash } from "node:crypto";
import { validateScrapeTarget } from "./security-boundaries.mjs";
import { scrapeJobPosting, toScrapeFailureResponse } from "./shared/job-scraper-core.mjs";

const DIRECT_METHODS = new Set(["ats-api", "dom", "json-ld"]);
/** Job boards and search pages: a lead there is not the employer's own posting. */
export const AGGREGATOR = /(?:^|\.)(?:linkedin\.com|indeed\.com|glassdoor\.com|ziprecruiter\.com|jooble\.org|monster\.com|simplyhired\.com|remoteok\.com|wellfound\.com|google\.[a-z.]+)$/i;
const STOP_WORDS = new Set("about across also and are build candidate can company experience for from have including lead manage must our over role strong that the their them these this through work will with years you your".split(" "));
const TITLE_GENERIC = new Set(["a", "and", "at", "director", "engineer", "for", "head", "junior", "lead", "manager", "of", "principal", "senior", "specialist", "staff", "the"]);
const REQUIRED_HEADING = /^(?:(?:minimum|basic|required|essential|key) )?(?:requirements|qualifications|experience|skills)(?: (?:and|&) (?:experience|skills|qualifications))?$|^(?:must[- ]haves?|what you(?:'ll| will) need|what you bring|who you are)$/i;
const PREFERRED_HEADING = /^(?:preferred(?:\s+(?:qualifications|requirements|skills|experience))?|nice[- ]to[- ]haves?|bonus(?: points)?|desirable(?:\s+skills)?)$/i;
const OTHER_HEADING = /^(?:about(?: the)?(?: role| team| us)?|benefits|compensation|equal opportunity|how to apply|location|responsibilities|salary|what (?:we offer|you(?:'ll| will) do)|why join us|your impact)$/i;

/** @typedef {{[key:string]:unknown, title?: string, company?: string, url?: string, requisition?: string, audience?: string}} RoleInput */
/** @typedef {{ id: string, text: string, kind: string }} Requirement */
/** @typedef {{ id?: string, text?: string, scope?: string, employerId?: string|null, sourceRefs?: string[], status?: string }} EvidenceClaim */
/** @typedef {{ revision?: string, filename?: string, claims?: EvidenceClaim[] }} EvidenceInput */
/** @typedef {{ url: string, fetchedUrl: string, kind: string, status: string, checkedAt: string, checkedUrl?: string, verifiedAt: string, method: string, text: string, warnings: string[] }} Source */
/** @typedef {{ requirementId?: string, text: string }} Gap */
/** Non-preferred requirements compared with verified claims: backed + unbacked = total. @typedef {{ total: number, backed: number, unbacked: number }} Coverage */

/** @param {unknown} value */
function line(value) { return typeof value === "string" ? value.trim() : ""; }

/** @param {unknown} value */
function webUrl(value) {
  const url = validateScrapeTarget(line(value));
  return url.ok ? url.url : "";
}

/** @param {unknown} value */
function digest(value) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

/** @param {string} text */
function substantial(text) {
  return text.trim().length >= 80 && text.trim().split(/\s+/).length >= 10;
}

/** @param {string} text */
function tokenList(text) {
  return [...new Set((text.toLowerCase().match(/[\p{L}\p{N}+#.]+/gu) || [])
    .map((token) => token.replace(/\.$/, ""))
    .filter((token) => (token.length >= 3 || /^(?:ai|bi|qa|ux|ui)$/.test(token)) && !STOP_WORDS.has(token)))];
}

/** @param {string} value @returns {string[]} */
function identityWords(value) {
  return value.toLowerCase().match(/[\p{L}\p{N}]+/gu) || [];
}

/** @param {string} expected @param {string} actual */
function mismatches(expected, actual) {
  const left = identityWords(expected);
  const right = identityWords(actual);
  return left.length > 0 && right.length > 0 && !left.some((word) => right.includes(word));
}

/** @param {string} expected @param {string} actual */
function titleMismatch(expected, actual) {
  const title = identityWords(expected).filter((word) => !TITLE_GENERIC.has(word));
  const published = identityWords(actual);
  return title.length && published.length
    ? title.filter((word) => published.includes(word)).length / title.length < 0.5
    : mismatches(expected, actual);
}

/** @param {string} text @returns {Requirement[]} */
function sourceRequirements(text) {
  let section = "";
  const requirements = new Map();
  for (const raw of text.split(/\r?\n/)) {
    const content = raw.trim().replace(/^(?:[-*•]\s+|\d+[.)]\s+|#{1,6}\s+)/, "");
    const heading = content.replace(/[:：]$/, "").trim();
    if (REQUIRED_HEADING.test(heading)) { section = "must-have"; continue; }
    if (PREFERRED_HEADING.test(heading)) { section = "preferred"; continue; }
    if (OTHER_HEADING.test(heading)) { section = ""; continue; }
    if (content.endsWith(":")) { section = ""; continue; }
    const kind = /\b(?:preferred but not required|nice to have|a plus)\b/i.test(content) ? "preferred"
      : /\b(?:must have|required to|is required|are required|at least \d+ years|minimum of \d+)\b/i.test(content) ? "must-have"
        : section;
    if (!kind || content.length < 10 || content.length > 600 || !tokenList(content).length) continue;
    const id = `req-${digest(content).slice(0, 16)}`;
    requirements.set(id, { id, text: content, kind });
    if (requirements.size >= 40) break;
  }
  return [...requirements.values()];
}

/** @param {string} text @param {RegExp} pattern */
function excerpt(text, pattern) {
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim().replace(/^[-*•]\s+/, "");
    const match = pattern.exec(line);
    if (match?.[1]) return match[1];
    if (match && line.length <= 240) return line;
  }
  return "";
}

/** @param {string} text @param {Partial<import("./shared/job-scraper-core.mjs").ScrapeJobPostingResult>} scraped */
function sourceFacts(text, scraped = {}) {
  const weekdays = "(?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday)";
  const weekdayRange = new RegExp(`\\b(${weekdays}\\s*(?:to|through|[-–])\\s*${weekdays})\\b`, "i");
  const sentences = text.replace(/([.!?])[ \t]+(?=[A-Z])/g, "$1\n");
  const remote = excerpt(sentences, /\b(?:work location|remote eligibility|fully remote|remote[- ]first|work remotely|remote (?:role|position|within|in|work|from|worldwide)|hybrid|on[- ]site)\b/i);
  const pay = excerpt(text, /([$€£]\s*\d[\d,.]*[kK]?(?:\s*(?:to|[-–])\s*[$€£]?\s*\d[\d,.]*[kK]?)?\s+(?:per\s+(?:year|month|week|day|hour)|annually))\b/i) ||
    excerpt(text, /(?:\b(?:salary|compensation|pay range|hourly rate|day rate|budget)\b.{0,100}(?:[$€£]|\d{2,})|^[$€£]\s*\d)/i);
  return {
    employmentType: excerpt(text, /\b(?:employment type|engagement type|full[- ]time|part[- ]time|fixed[- ]term|independent contractor|contract position)\b/i) || (scraped.employmentType || "").replace(/_/g, " "),
    remote: remote || (scraped.remoteLocation === "TELECOMMUTE" ? "Remote" : scraped.remoteLocation || ""),
    schedule: excerpt(text, /\b(?:work(?:ing)? hours|work schedule|time[- ]?zone|working schedule|\d+\s*(?:hrs|hours)\s*(?:per|a|\/)\s*week|[0-9]\s*(?:am|pm))\b/i) || excerpt(text, weekdayRange),
    pay: scraped.postingSalary || pay,
    location: scraped.location || excerpt(text, /^(?:job |work )?location\s*:/i),
    postedAt: scraped.postedAt || "",
    closesAt: scraped.closesAt || "",
    requisition: scraped.requisition || "",
  };
}

/** @param {Requirement[]} requirements @param {EvidenceInput} evidence */
function compareEvidence(requirements, evidence) {
  const revision = line(evidence.revision);
  const claims = revision && Array.isArray(evidence.claims) ? evidence.claims.filter((claim) =>
    claim && line(claim.id) && line(claim.text) && (!claim.status || claim.status === "verified")) : [];
  const indexed = claims.map((claim) => ({ claim, terms: new Set(tokenList(line(claim.text))) }));
  const matches = [];
  /** @type {Gap[]} */
  const gaps = [];
  const matchedClaims = new Set();
  for (const requirement of requirements.filter((item) => item.kind !== "preferred")) {
    const terms = tokenList(requirement.text);
    const possible = indexed.map(({ claim, terms: claimTerms }) => ({ claim, sharedTerms: terms.filter((term) => claimTerms.has(term)) }))
      .filter((candidate) => candidate.sharedTerms.length >= 2 && candidate.sharedTerms.length / terms.length >= 0.5)
      .sort((a, b) => b.sharedTerms.length - a.sharedTerms.length);
    const best = possible.find(({ claim }) => !matchedClaims.has(claim.id)) || possible[0];
    if (best) {
      matchedClaims.add(best.claim.id);
      matches.push({
        requirementId: requirement.id, requirementText: requirement.text, claimId: line(best.claim.id),
        evidenceText: line(best.claim.text), sharedTerms: best.sharedTerms, scope: line(best.claim.scope || best.claim.employerId),
        sourceRefs: Array.isArray(best.claim.sourceRefs) ? best.claim.sourceRefs.filter((ref) => typeof ref === "string").slice(0, 5) : [],
      });
    } else if (indexed.length) {
      gaps.push({ requirementId: requirement.id, text: `Unconfirmed in approved evidence: ${requirement.text}` });
    }
  }
  /* True counts over the non-preferred requirements, taken before the display lists are cut or given notes. */
  const total = matches.length + gaps.length;
  /** @type {Coverage | null} */
  const coverage = indexed.length && total ? { total, backed: matches.length, unbacked: gaps.length } : null;
  if (!indexed.length) gaps.unshift({ text: "No approved evidence revision was available for this comparison." });
  else if (!requirements.length) gaps.unshift({ text: "No explicit requirements were found in the supplied text." });
  else if (!gaps.length) gaps.push({ text: "The excerpts show overlap. Check experience level and scope against the full posting." });
  return { matches: matches.sort((a, b) => b.sharedTerms.length - a.sharedTerms.length).slice(0, 3), gaps: gaps.slice(0, 3), coverage };
}

/** @param {{ role: Required<RoleInput>, source: Source, facts: ReturnType<typeof sourceFacts>, evidence: EvidenceInput, now: string, previous?: {version?: string, createdAt?: string}, reason?: string, retryable?: boolean }} data */
function dossier({ role, source, facts, evidence, now, previous, reason = "", retryable = false }) {
  const requirements = sourceRequirements(source.text);
  const comparison = compareEvidence(requirements, evidence);
  if (!source.text) comparison.gaps.unshift({ text: "Read the posting or add its description to compare requirements." });
  const pinnedEvidence = { revision: line(evidence.revision), filename: line(evidence.filename) };
  /* The version decides whether written documents are stale; `coverage` stays out of it, as do the gap notes. */
  const { checkedAt: _checkedAt, checkedUrl: _checkedUrl, verifiedAt: _verifiedAt, warnings: _warnings, ...stableSource } = source;
  const version = `dossier-${digest({ role: { ...role, url: source.url }, source: stableSource, facts, evidence: pinnedEvidence, matches: comparison.matches, requirements }).slice(0, 20)}`;
  return {
    version, createdAt: previous?.version === version ? previous.createdAt || now : now,
    status: reason ? "blocked" : "ready", reason, retryable,
    role, requisition: facts.requisition || role.requisition, source, facts, requirements, ...comparison, evidence: pinnedEvidence,
  };
}

/** @param {{role?: RoleInput, previous?: ReturnType<typeof dossier>|null, input?: {description?: string, sourceUrl?: string}, evidence?: EvidenceInput, signal?: AbortSignal, fetchImpl?: typeof globalThis.fetch, now?: Date}} options */
export async function buildRoleDossier({ role = {}, previous = null, input = {}, evidence = {}, signal, fetchImpl, now = new Date() } = {}) {
  signal?.throwIfAborted();
  const checkedAt = now.toISOString();
  const selectedUrl = line(input.sourceUrl) || line(previous?.source?.url) || line(role.url);
  const targetUrl = webUrl(selectedUrl);
  const identity = { title: line(role.title), company: line(role.company), url: targetUrl, requisition: line(role.requisition), audience: line(role.audience) || "job" };
  const base = { role: identity, evidence, now: checkedAt, previous: previous || undefined };
  /** @type {Source} */
  const emptySource = { url: targetUrl, fetchedUrl: "", kind: "none", status: "unchecked", checkedAt: "", verifiedAt: "", method: "", text: "", warnings: [] };
  /** @param {string} reason @param {string} [status] @param {boolean} [retryable] */
  const block = (reason, status = "unchecked", retryable = false) => {
    const retained = previous?.source?.text ? previous.source : null;
    const source = {
      ...(retained || emptySource), status,
      checkedAt: status === "unchecked" ? retained?.checkedAt || "" : checkedAt,
      checkedUrl: status === "unchecked" ? retained?.checkedUrl || "" : targetUrl,
    };
    const facts = retained && previous ? previous.facts : sourceFacts("");
    return dossier({ ...base, source, facts, reason, retryable });
  };
  const pasted = typeof input.description === "string" ? input.description : "";
  if (pasted) {
    if (!substantial(pasted)) return block("Paste the full posting description, including its role duties and requirements.");
    return dossier({
      ...base, source: { ...emptySource, kind: "pasted", method: "owner-paste", text: pasted }, facts: sourceFacts(pasted),
    });
  }
  if (!targetUrl) return block("Add the employer's direct role URL or paste the description.");
  if (AGGREGATOR.test(new URL(targetUrl).hostname)) return block("Open this lead and use the employer's direct posting link or paste its description.");

  let scraped;
  try {
    scraped = await scrapeJobPosting(targetUrl, { directSource: true, signal, fetchImpl });
    signal?.throwIfAborted();
  } catch (error) {
    signal?.throwIfAborted();
    const { body } = toScrapeFailureResponse(error, targetUrl);
    return block(body.error + " Open the posting or paste the description.", "unavailable", body.retryable);
  }

  const canonicalUrl = webUrl(scraped.sourceUrl || scraped.url) || targetUrl;
  if (AGGREGATOR.test(new URL(canonicalUrl).hostname)) return block("The link opened a job board. Use the employer's direct role URL or paste its description.", "unavailable");
  if (!DIRECT_METHODS.has(scraped.method) || !substantial(scraped.description)) {
    return block("The source did not expose a readable job description. Open the posting or paste its description.", "unavailable");
  }
  if (titleMismatch(identity.title, line(scraped.title)) || (scraped.method === "json-ld" && mismatches(identity.company, line(scraped.company)))) {
    return block("The source describes a different role or employer. Confirm the employer's direct link or paste the correct description.", "unavailable");
  }

  const facts = sourceFacts(scraped.description, scraped);
  const closedText = /^\s*(?:this (?:job|role|position|posting) (?:has been filled|is no longer (?:available|accepting applications))|applications (?:for this (?:role|job|position) )?are (?:now )?closed)[.!]?\s*$/im.test(scraped.description);
  const closed = closedText || Boolean(facts.closesAt && facts.closesAt < checkedAt.slice(0, 10));
  /** @type {Source} */
  const source = {
    url: canonicalUrl, fetchedUrl: webUrl(scraped.scraping.apiUrl) || canonicalUrl,
    kind: scraped.method === "ats-api" ? "ats" : "employer", status: closed ? "closed" : "verified",
    checkedAt, checkedUrl: targetUrl, verifiedAt: checkedAt, method: scraped.method, text: scraped.description, warnings: scraped.warnings,
  };
  return dossier({ ...base, source, facts, reason: closed ? "The employer lists this posting as closed. Check for a current opening before proceeding." : "" });
}
