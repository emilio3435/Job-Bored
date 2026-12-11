import type { WorkerRuntimeConfig } from "../config.ts";
import type { DiscoveryRun, RawListing } from "../contracts.ts";
import {
  callWorkerChatProvider,
  resolveWorkerChatProvider,
} from "../ai/chat-provider.ts";
import { toPlainText } from "../browser/selectors/shared.ts";
import { splitExcludeKeywordScopes } from "../normalize/lead-normalizer.ts";

type AnyRecord = Record<string, unknown>;
type FetchImpl = typeof fetch;

const AI_MATCH_PROMPT_VERSION = "job-match-v2";
const REMOTE_PATTERN =
  /\b(remote|remote-first|remote first|distributed|work from home|wfh|anywhere)\b/i;
const HYBRID_PATTERN = /\bhybrid\b/i;
const ONSITE_PATTERN =
  /\b(on[\s-]?site|onsite|in[\s-]?office|office-based)\b/i;
const US_STATE_TOKEN_PATTERN =
  /\b(al|ak|az|ar|ca|co|ct|de|fl|ga|hi|ia|id|il|in|ks|ky|la|ma|md|me|mi|mn|mo|ms|mt|nc|nd|ne|nh|nj|nm|nv|ny|oh|ok|or|pa|ri|sc|sd|tn|tx|ut|va|vt|wa|wi|wv|dc)\b/i;
const ROLE_TOKEN_STOPWORDS = new Set([
  "and",
  "the",
  "for",
  "with",
  "of",
  "to",
  "in",
  "at",
  "on",
  "a",
  "an",
  "global",
  "strategic",
]);
const SENIORITY_TOKEN_PATTERN =
  /^(senior|sr|staff|principal|lead|junior|jr|associate)$/i;

type RoleFamilyRule = {
  id: string;
  /** Matched against titles and target roles only (see inferRoleFamilies). */
  titleOnly?: boolean;
  /** A title matching this is never in the family through this rule. */
  excludeTitle?: RegExp;
  /** The title must match this for the rule to apply. */
  requireTitle?: RegExp;
  patterns: string[];
};

const ROLE_FAMILY_RULES: RoleFamilyRule[] = [
  {
    id: "growth_marketing",
    patterns: [
      "growth marketing",
      "performance marketing",
      "product marketing",
      "paid media",
      "demand generation",
      "lifecycle marketing",
      "partner marketing",
      "account based marketing",
      "marketing lead",
      "marketing manager",
      "marketing operations",
    ],
  },
  {
    // Stage 2d: adjacent growth/acquisition titles a performance-marketing
    // director also fits. Title-only: phrases like "digital marketing" or
    // "customer acquisition" appear in descriptions of unrelated jobs
    // (legal, sales, warehouse) and must not make them growth roles.
    id: "growth_marketing",
    titleOnly: true,
    // r2 B18: "Director of Growth Equity" is finance and "Paid Social
    // Intern" is not a director's role; neither joins through an adjacent.
    // Junior and support titles ("Assistant to the Director of Paid Search")
    // and finance/M&A titles never join through this rule (r2 B18).
    excludeTitle: /\b(intern|internship|assistant|coordinator|specialist|analyst|apprentice|trainee|junior|jr|associate(?! director)|equity|investor|investments?|capital|venture|fund|private markets|finance|financial|accounting|real estate|m\s*&\s*a|mergers?)\b/,
    // Sol r3 B18: the adjacents are leadership titles. "Paid Search
    // Specialist", "Paid Social Associate" or "Digital Marketing
    // Coordinator" do not join a director's family through them.
    requireTitle: /\b(director|head|vp|vice president|chief|svp|evp)\b/,
    patterns: [
      "head of growth",
      "vp of growth",
      "vp growth",
      "director of growth",
      "growth lead",
      "user acquisition",
      "acquisition marketing",
      "customer acquisition",
      "paid social",
      "paid search",
      "digital marketing",
      "media buying",
      "director of marketing",
      "marketing director",
    ],
  },
  {
    id: "product_manager",
    patterns: [
      "product manager",
      "product management",
      "group product manager",
      "staff product manager",
      "principal product manager",
      "technical product manager",
      "product lead",
    ],
  },
  {
    id: "community",
    patterns: [
      "community",
      "creator",
      "events",
      "partnerships",
      "advocacy",
    ],
  },
  {
    id: "ai_strategy",
    patterns: [
      "ai strategy",
      "ai automation",
      "automation",
      "applied ai",
      "ai applications",
      "ai ops",
      "ai operations",
      "solutions architect",
      "deployment strategist",
    ],
  },
  {
    id: "backend_platform_engineering",
    patterns: [
      "backend",
      "backend engineer",
      "platform engineer",
      "platform engineering",
      "distributed systems",
      "infrastructure engineer",
      "site reliability",
      "sre",
      "devops",
      "api",
      "services",
    ],
  },
  {
    id: "mobile_engineering",
    patterns: [
      "android",
      "ios",
      "mobile engineer",
      "android engineer",
      "ios engineer",
    ],
  },
  // DISCAT Fix-B: sales and revenue families. Multi-word phrases only, so a
  // description that merely mentions "sales" does not join a family. They
  // are titleOnly: they join on job titles and target roles, never on
  // description text or include keywords.
  {
    id: "digital_media_sales",
    titleOnly: true,
    patterns: [
      "digital sales",
      "digital media sales",
      "media sales",
      "advertising sales",
      "ad sales",
      "ads sales",
      "programmatic sales",
      "sponsorship sales",
      "digital advertising",
    ],
  },
  {
    id: "sales_leadership",
    titleOnly: true,
    patterns: [
      "head of sales",
      "director of sales",
      "sales director",
      "vp of sales",
      "vp sales",
      "vp, sales",
      "vice president of sales",
      "vice president, sales",
      "chief revenue officer",
      "sales leader",
      "enterprise sales",
    ],
  },
  {
    id: "account_management",
    titleOnly: true,
    patterns: [
      "account executive",
      "account manager",
      "account management",
      "account director",
      "key account",
      "strategic accounts",
      "client partner",
    ],
  },
  {
    id: "partnerships_business_development",
    titleOnly: true,
    patterns: [
      "business development",
      "partnerships",
      "partner manager",
      "strategic alliances",
      "channel sales",
    ],
  },
  {
    id: "revenue_operations",
    titleOnly: true,
    patterns: [
      "revenue operations",
      "revops",
      "sales operations",
      "sales ops",
      "gtm operations",
      "go-to-market operations",
      "sales strategy",
      "deal desk",
    ],
  },
  {
    id: "digital_strategy",
    titleOnly: true,
    patterns: [
      "digital strategy",
      "digital transformation",
      "digital innovation",
      "ecommerce strategy",
      "omnichannel strategy",
    ],
  },
  {
    id: "ai_solutions_consulting",
    titleOnly: true,
    patterns: [
      "ai solutions",
      "ai solution",
      "solutions consulting",
      "solutions consultant",
      "solution consultant",
      "solutions engineer",
      "solutions architect",
      "presales",
      "pre-sales",
    ],
  },
];

export type MatchDecision = {
  decision: "accept" | "reject" | "uncertain";
  overallScore: number;
  confidence: number;
  componentScores: {
    role: number;
    location: number;
    remote: number;
    seniority: number;
    negative: number;
  };
  reasons: string[];
  hardRejectReason: string;
  /**
   * DISCAT D9: the configured exclude keywords this listing matched (title
   * matches first, else description-only matches). Deterministic matcher
   * only; lets filter stats name the keyword that removed a listing.
   */
  excludeKeywordMatches?: string[];
  modelVersion: string;
  promptVersion: string;
};

export type DiscoveryMatchClient = {
  evaluate(input: {
    rawListing: RawListing;
    run: DiscoveryRun;
    baseline: MatchDecision;
    signal?: AbortSignal;
  }): Promise<MatchDecision>;
};

type TargetProfile = {
  targetRoles: string[];
  includeKeywords: string[];
  excludeKeywords: string[];
  /** HOLES R1: the "anywhere:" exclude keywords, which also read the description. */
  excludeAnywhere: string[];
  locations: string[];
  remotePolicy: string;
  seniority: string;
  roleFamilies: string[];
};

type JobProfile = {
  title: string;
  company: string;
  canonicalTitle: string;
  location: string;
  inferredLocation: string;
  descriptionText: string;
  headlineHaystack: string;
  detailHaystack: string;
  roleFamilies: string[];
  remoteMode: "remote" | "hybrid" | "onsite" | "unknown";
};

export function scoreListingMatch(
  rawListing: RawListing,
  run: DiscoveryRun,
): MatchDecision {
  const target = buildTargetProfile(run);
  const job = buildJobProfile(rawListing);

  const titleExcludeMatches = findMatchedPhrases(
    job.headlineHaystack,
    target.excludeKeywords,
  );
  const detailExcludeMatches = findMatchedPhrases(
    job.detailHaystack,
    target.excludeAnywhere,
  ).filter((entry) => !titleExcludeMatches.includes(entry));

  const hardRejectReason = titleExcludeMatches.length
    ? `Headline matched exclude keywords: ${titleExcludeMatches.join(", ")}.`
    : "";

  const matchedRolePhrases = findMatchedPhrases(job.headlineHaystack, [
    ...target.targetRoles,
    ...target.includeKeywords,
  ]);
  const matchedRoleFamilies = intersect(target.roleFamilies, job.roleFamilies);
  const matchedLocationSignals = findMatchedLocationSignals(
    job.inferredLocation,
    target.locations,
  );
  const remoteMatch = scoreRemoteAlignment(target.remotePolicy, job);
  const locationScore = scoreLocationAlignment(target.locations, job);
  const roleScore = scoreRoleAlignment(target, job, matchedRolePhrases, matchedRoleFamilies);
  const seniorityScore = scoreSeniorityAlignment(target.seniority, job);
  const negativeScore = titleExcludeMatches.length
    ? 0
    : detailExcludeMatches.length
      ? 0.45
      : 1;

  const overallScore = clamp(
    roleScore * 0.45 +
      locationScore * 0.2 +
      remoteMatch.score * 0.15 +
      seniorityScore * 0.05 +
      negativeScore * 0.15,
  );

  const reasons: string[] = [];
  if (matchedRoleFamilies.length > 0) {
    reasons.push(`Role families: ${matchedRoleFamilies.join(", ")}`);
  }
  if (matchedRolePhrases.length > 0) {
    reasons.push(`Matched role phrases: ${matchedRolePhrases.join(", ")}`);
  }
  if (matchedLocationSignals.length > 0) {
    reasons.push(`Matched locations: ${matchedLocationSignals.join(", ")}`);
  }
  if (remoteMatch.reason) {
    reasons.push(remoteMatch.reason);
  }
  if (detailExcludeMatches.length > 0) {
    reasons.push(
      `Soft exclude keywords only in description: ${detailExcludeMatches.join(", ")}`,
    );
  }
  if (!reasons.length) {
    reasons.push("No strong structured match signals were found.");
  }

  const decision = decideMatch({
    hardRejectReason,
    roleScore,
    locationScore,
    remoteScore: remoteMatch.score,
    seniorityScore,
    negativeScore,
    overallScore,
  });

  const evidenceCount =
    matchedRolePhrases.length +
    matchedRoleFamilies.length +
    matchedLocationSignals.length +
    (remoteMatch.score >= 0.8 ? 1 : 0) +
    (detailExcludeMatches.length > 0 ? 1 : 0);
  const confidence = clamp(
    decision === "uncertain"
      ? 0.45 + Math.min(0.2, evidenceCount * 0.04)
      : 0.62 + Math.min(0.3, evidenceCount * 0.05),
  );

  return {
    decision,
    overallScore,
    confidence,
    componentScores: {
      role: roleScore,
      location: locationScore,
      remote: remoteMatch.score,
      seniority: seniorityScore,
      negative: negativeScore,
    },
    reasons,
    hardRejectReason,
    excludeKeywordMatches: titleExcludeMatches.length
      ? titleExcludeMatches
      : detailExcludeMatches,
    modelVersion: "deterministic-structured-v1",
    promptVersion: AI_MATCH_PROMPT_VERSION,
  };
}

export function shouldUseAiMatcher(
  decision: MatchDecision,
  run: DiscoveryRun,
  aiCallsUsed: number,
): boolean {
  const maxCalls = Math.max(4, Math.min(12, run.config.maxLeadsPerRun));
  if (aiCallsUsed >= maxCalls) return false;
  if (decision.hardRejectReason) return false;
  if (decision.decision === "uncertain") return true;
  if (decision.decision === "accept") {
    return decision.confidence < 0.72;
  }
  return false;
}

export function createWorkerChatMatchClient(
  runtimeConfig: WorkerRuntimeConfig,
  dependencies: { fetchImpl?: FetchImpl } = {},
): DiscoveryMatchClient {
  const fetchImpl = dependencies.fetchImpl || globalThis.fetch;
  return {
    async evaluate({ rawListing, run, baseline, signal }) {
      const provider = resolveWorkerChatProvider(runtimeConfig);
      if (!provider) return baseline;

      try {
        const result = await callWorkerChatProvider({
          provider,
          fetchImpl,
          signal,
          temperature: 0.1,
          messages: [
            {
              role: "system",
              content: [
                "You score job-posting relevance for a job discovery pipeline.",
                "Be conservative and high precision.",
                "Return strict JSON only.",
                'Use this shape: {"decision":"accept|reject|uncertain","overallScore":0.0,"confidence":0.0,"hardRejectReason":"","reasons":["..."],"componentScores":{"role":0.0,"location":0.0,"remote":0.0,"seniority":0.0,"negative":0.0}}.',
                "Reject obvious mismatches and explicit excluded roles.",
                "Do not reject solely because a keyword appears in generic boilerplate unless the title itself conflicts.",
              ].join(" "),
            },
            {
              role: "user",
              content: buildAiMatchPrompt(rawListing, run, baseline),
            },
          ],
        });

        const parsed = parseLooseJson(result.text);
        const normalized = normalizeAiDecision(parsed, baseline, provider.model);
        return normalized || annotateFallbackDecision(baseline, "AI matcher returned invalid JSON.");
      } catch (error) {
        return annotateFallbackDecision(
          baseline,
          `AI matcher failed: ${formatError(error)}`,
        );
      }
    },
  };
}

export function createGeminiMatchClient(
  runtimeConfig: WorkerRuntimeConfig,
  dependencies: { fetchImpl?: FetchImpl } = {},
): DiscoveryMatchClient {
  return createWorkerChatMatchClient(runtimeConfig, dependencies);
}

function buildTargetProfile(run: DiscoveryRun): TargetProfile {
  const companyKeywords = run.config.companies.flatMap((company) => [
    ...(company.includeKeywords || []),
    ...(company.excludeKeywords || []),
  ]);
  const includeKeywords = tokenizeKeywords([
    ...run.config.includeKeywords,
    ...run.config.companies.flatMap((company) => company.includeKeywords || []),
  ]);
  const excludeScopes = splitExcludeKeywordScopes([
    ...run.config.excludeKeywords,
    ...run.config.companies.flatMap((company) => company.excludeKeywords || []),
  ]);
  return {
    targetRoles: tokenizeKeywords(run.config.targetRoles),
    includeKeywords,
    excludeKeywords: excludeScopes.headline,
    excludeAnywhere: excludeScopes.anywhere,
    locations: tokenizeKeywords(run.config.locations),
    remotePolicy: cleanText(run.config.remotePolicy),
    seniority: cleanText(run.config.seniority),
    roleFamilies: inferRoleFamilies(
      [
        ...run.config.targetRoles,
        ...run.config.includeKeywords,
        ...companyKeywords,
      ].join(" "),
      { titleText: run.config.targetRoles.join(" ") },
    ),
  };
}

function buildJobProfile(rawListing: RawListing): JobProfile {
  const title = cleanText(rawListing.title);
  const company = cleanText(rawListing.company);
  const location = cleanText(rawListing.location || "");
  const descriptionText = cleanText(rawListing.descriptionText || "");
  const titleLocation = extractLocationFromTitle(title);
  const inferredLocation = normalizeLocationText(location || titleLocation);
  const canonicalTitle = cleanTitleForMatching(title);
  const headlineHaystack = cleanText(
    [title, company, location, ...(rawListing.tags || [])].join(" "),
  ).toLowerCase();
  return {
    title,
    company,
    canonicalTitle,
    location,
    inferredLocation,
    descriptionText,
    headlineHaystack,
    detailHaystack: descriptionText.toLowerCase(),
    roleFamilies: inferRoleFamilies(
      [canonicalTitle, ...(rawListing.tags || []), descriptionText].join(" "),
      { titleText: canonicalTitle, fullTitle: title },
    ),
    remoteMode: inferRemoteMode([location, title, descriptionText].join(" ")),
  };
}

function buildAiMatchPrompt(
  rawListing: RawListing,
  run: DiscoveryRun,
  baseline: MatchDecision,
): string {
  const excludeScopes = splitExcludeKeywordScopes(run.config.excludeKeywords);
  const titleOnlyExcludes = excludeScopes.headline.filter(
    (keyword) => !excludeScopes.anywhere.includes(keyword),
  );
  return [
    // Stage 2d: a preference, not a requirement. The old "Company target
    // set" wording made the model reject good roles as "not in target set".
    `Companies the user named (a preference; a strong role at another company still qualifies): ${joinOrAny(run.config.companies.map((company) => company.name))}`,
    `Target roles: ${joinOrAny(run.config.targetRoles)}`,
    `Include keywords: ${joinOrAny(run.config.includeKeywords)}`,
    `Exclude keywords (job title only): ${joinOrAny(titleOnlyExcludes)}`,
    ...(excludeScopes.anywhere.length
      ? [`Exclude keywords (title or description): ${excludeScopes.anywhere.join(", ")}`]
      : []),
    `Locations: ${joinOrAny(run.config.locations)}`,
    `Remote policy: ${run.config.remotePolicy || "any"}`,
    `Seniority: ${run.config.seniority || "any"}`,
    "",
    `Job title: ${cleanText(rawListing.title)}`,
    `Job company: ${cleanText(rawListing.company)}`,
    `Job location: ${cleanText(rawListing.location || "") || "<empty>"}`,
    `Job tags: ${joinOrAny(rawListing.tags || [])}`,
    `Job url: ${cleanText(rawListing.url)}`,
    `Job description: ${cleanText(rawListing.descriptionText || "").slice(0, 1200) || "<empty>"}`,
    "",
    `Deterministic baseline decision: ${baseline.decision}`,
    `Deterministic baseline score: ${baseline.overallScore}`,
    `Deterministic baseline reasons: ${baseline.reasons.join(" | ")}`,
  ].join("\n");
}

function normalizeAiDecision(
  payload: unknown,
  fallback: MatchDecision,
  modelVersion: string,
): MatchDecision | null {
  if (!isPlainRecord(payload)) return null;
  const rawDecision = cleanText(payload.decision).toLowerCase();
  const decision =
    rawDecision === "accept" ||
    rawDecision === "reject" ||
    rawDecision === "uncertain"
      ? rawDecision
      : "";
  if (!decision) return null;

  const componentScores = isPlainRecord(payload.componentScores)
    ? {
        role: readNumber(payload.componentScores.role, fallback.componentScores.role),
        location: readNumber(
          payload.componentScores.location,
          fallback.componentScores.location,
        ),
        remote: readNumber(
          payload.componentScores.remote,
          fallback.componentScores.remote,
        ),
        seniority: readNumber(
          payload.componentScores.seniority,
          fallback.componentScores.seniority,
        ),
        negative: readNumber(
          payload.componentScores.negative,
          fallback.componentScores.negative,
        ),
      }
    : fallback.componentScores;

  const reasons = readStringArray(payload.reasons);
  return {
    decision,
    overallScore: clamp(readNumber(payload.overallScore, fallback.overallScore)),
    confidence: clamp(readNumber(payload.confidence, fallback.confidence)),
    componentScores: {
      role: clamp(componentScores.role),
      location: clamp(componentScores.location),
      remote: clamp(componentScores.remote),
      seniority: clamp(componentScores.seniority),
      negative: clamp(componentScores.negative),
    },
    reasons: reasons.length ? reasons : fallback.reasons,
    hardRejectReason: cleanText(payload.hardRejectReason),
    modelVersion,
    promptVersion: AI_MATCH_PROMPT_VERSION,
  };
}

function annotateFallbackDecision(
  decision: MatchDecision,
  note: string,
): MatchDecision {
  return {
    ...decision,
    reasons: [...decision.reasons, note].slice(-6),
  };
}

function decideMatch(input: {
  hardRejectReason: string;
  roleScore: number;
  locationScore: number;
  remoteScore: number;
  seniorityScore: number;
  negativeScore: number;
  overallScore: number;
}): MatchDecision["decision"] {
  // Hybrid gate — only hard garbage rejects. Anything plausible becomes either
  // "accept" (high-confidence good match) or "uncertain" (marginal but worth
  // surfacing). The downstream pipeline writes both to the sheet with the
  // overallScore in a "Search Match" column so the user can sort/filter in-
  // sheet instead of having the matcher silently discard borderline jobs.
  if (input.hardRejectReason) return "reject";
  // Extreme-negative content (explicit excluded keywords matched heavily)
  if (input.negativeScore <= 0.05) return "reject";
  // Completely-unrelated role. <= 0.1 catches the scoreRoleAlignment "no
  // match found" baseline (exactly 0.1) in addition to any weaker signal.
  if (input.roleScore <= 0.1) return "reject";
  // Absolute trash overall
  if (input.overallScore < 0.2) return "reject";
  // High-confidence accept (kept strict so "accept" means something)
  if (
    input.overallScore >= 0.6 &&
    input.roleScore >= 0.5 &&
    input.locationScore >= 0.35 &&
    input.remoteScore >= 0.35 &&
    input.negativeScore >= 0.35
  ) {
    return "accept";
  }
  // Everything else: uncertain → still surfaced to the sheet, with the score
  // for the user to triage.
  return "uncertain";
}

function scoreRoleAlignment(
  target: TargetProfile,
  job: JobProfile,
  matchedRolePhrases: string[],
  matchedRoleFamilies: string[],
): number {
  if (target.targetRoles.length === 0 && target.includeKeywords.length === 0) {
    return 1;
  }
  if (matchedRolePhrases.length > 0) return 1;
  if (matchedRoleFamilies.length > 0) return 0.85;
  const overlapScore = scoreRoleTokenOverlap(target.targetRoles, job.canonicalTitle);
  if (overlapScore > 0) return overlapScore;
  if (findMatchedPhrases(job.detailHaystack, target.includeKeywords).length > 0) {
    return 0.42;
  }
  return 0.1;
}

function scoreRoleTokenOverlap(targetRoles: string[], canonicalTitle: string): number {
  if (!Array.isArray(targetRoles) || targetRoles.length === 0) return 0;
  const titleTokens = roleMatchTokens(canonicalTitle);
  if (titleTokens.length === 0) return 0;
  const titleSet = new Set(titleTokens);
  let best = 0;
  for (const role of targetRoles) {
    const roleTokens = roleMatchTokens(role);
    if (roleTokens.length === 0) continue;
    let matches = 0;
    for (const token of roleTokens) {
      if (titleSet.has(token)) matches += 1;
    }
    const score = matches / roleTokens.length;
    if (score > best) best = score;
  }
  if (best >= 0.67) return 0.78;
  if (best >= 0.5) return 0.62;
  if (best >= 0.34) return 0.48;
  return 0;
}

function roleMatchTokens(input: string): string[] {
  return cleanText(input)
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .map((token) => token.trim())
    .filter((token) => token.length >= 2)
    .filter((token) => !ROLE_TOKEN_STOPWORDS.has(token))
    .filter((token) => !SENIORITY_TOKEN_PATTERN.test(token));
}

function scoreLocationAlignment(
  targetLocations: string[],
  job: JobProfile,
): number {
  if (targetLocations.length === 0) return 1;
  const normalizedLocation = job.inferredLocation;
  if (!normalizedLocation) return 0.55;
  const matched = findMatchedLocationSignals(normalizedLocation, targetLocations);
  if (matched.length > 0) return 1;
  return 0.1;
}

function scoreRemoteAlignment(
  remotePolicy: string,
  job: JobProfile,
): { score: number; reason: string } {
  const normalizedPolicy = cleanText(remotePolicy).toLowerCase();
  if (!normalizedPolicy) {
    return { score: 1, reason: "" };
  }

  if (
    normalizedPolicy === "remote" ||
    normalizedPolicy === "remote-first" ||
    normalizedPolicy === "remote first" ||
    normalizedPolicy === "fully remote"
  ) {
    if (job.remoteMode === "remote") {
      return { score: 1, reason: "Remote policy aligned" };
    }
    if (job.remoteMode === "hybrid") {
      return { score: 0.2, reason: "Job appears hybrid while target policy is remote" };
    }
    if (job.remoteMode === "onsite") {
      return { score: 0, reason: "Job appears onsite while target policy is remote" };
    }
    return { score: 0.6, reason: "Remote policy unknown from structured fields" };
  }

  if (normalizedPolicy === "hybrid") {
    if (job.remoteMode === "hybrid") {
      return { score: 1, reason: "Hybrid policy aligned" };
    }
    if (job.remoteMode === "onsite") {
      return { score: 0.3, reason: "Job appears onsite while target policy is hybrid" };
    }
    return { score: 0.55, reason: "Hybrid policy not explicit in structured fields" };
  }

  if (
    normalizedPolicy === "on-site" ||
    normalizedPolicy === "on site" ||
    normalizedPolicy === "onsite" ||
    normalizedPolicy === "in-office"
  ) {
    if (job.remoteMode === "onsite") {
      return { score: 1, reason: "Onsite policy aligned" };
    }
    if (job.remoteMode === "remote") {
      return { score: 0.1, reason: "Job appears remote while target policy is onsite" };
    }
    return { score: 0.5, reason: "Onsite policy not explicit in structured fields" };
  }

  return {
    score: cleanText([job.location, job.descriptionText].join(" "))
      .toLowerCase()
      .includes(normalizedPolicy)
      ? 1
      : 0.55,
    reason: "",
  };
}

function scoreSeniorityAlignment(seniority: string, job: JobProfile): number {
  const wanted = cleanText(seniority).toLowerCase();
  if (!wanted) return 1;
  const haystack = `${job.canonicalTitle} ${job.descriptionText}`.toLowerCase();
  return haystack.includes(wanted) ? 1 : 0.55;
}

/**
 * Role families named in `input`. With `titleText`, titleOnly families match
 * against it alone (a job title or the target roles) while the other
 * families keep matching the full `input`; without it, `input` is itself a
 * title and every family matches it.
 */
export function inferRoleFamilies(
  input: string,
  options: { titleText?: string; fullTitle?: string } = {},
): string[] {
  const haystack = cleanText(input).toLowerCase();
  const titleHaystack =
    typeof options.titleText === "string"
      ? cleanText(options.titleText).toLowerCase()
      : haystack;
  const out: string[] = [];
  for (const rule of ROLE_FAMILY_RULES) {
    const text = rule.titleOnly ? titleHaystack : haystack;
    // The exclusion sees the full title, suffix included: "Director of
    // Growth - Real Estate" is a real-estate job (r1 B18).
    const excludeHaystack = `${titleHaystack} ${cleanText(options.fullTitle || "").toLowerCase()}`;
    if (rule.excludeTitle && rule.excludeTitle.test(excludeHaystack)) continue;
    if (rule.requireTitle && !rule.requireTitle.test(titleHaystack)) continue;
    if (!out.includes(rule.id) && rule.patterns.some((pattern) => text.includes(pattern))) {
      out.push(rule.id);
    }
  }
  return out;
}

function inferRemoteMode(input: string): JobProfile["remoteMode"] {
  const haystack = cleanText(input).toLowerCase();
  if (!haystack) return "unknown";
  if (REMOTE_PATTERN.test(haystack)) return "remote";
  if (HYBRID_PATTERN.test(haystack)) return "hybrid";
  if (ONSITE_PATTERN.test(haystack)) return "onsite";
  return "unknown";
}

function extractLocationFromTitle(title: string): string {
  const cleanTitle = cleanText(title);
  if (!cleanTitle) return "";
  const parenMatch = cleanTitle.match(/\(([^()]{2,80})\)\s*$/);
  if (parenMatch) return parenMatch[1];
  const dashMatch = cleanTitle.match(/\s[-|]\s([^-|]{2,80})$/);
  if (dashMatch) return dashMatch[1];
  return "";
}

/**
 * True when a trailing title segment reads as a place or work mode
 * ("Remote", "New York, NY", "US", "EMEA"), not part of the role
 * ("Performance Marketing", "Paid Social").
 */
const ROLE_WORD_PATTERN =
  /\b(marketing|growth|media|sales|director|manager|lead|head|vp|chief|officer|engineer(?:ing)?|product|paid|performance|acquisition|brand|content|data|design|operations|strategy|analytics|demand|social|search|partnerships?|account|customer|lifecycle|retention|campaigns?|advertising)\b/i;

export function isLocationLikeTitleSegment(segment: string): boolean {
  const text = cleanText(segment);
  if (!text) return false;
  // A role word means the segment is part of the job: "Global Performance
  // Marketing", "Performance Marketing, Paid Media" (review r1 B8).
  if (ROLE_WORD_PATTERN.test(text)) return false;
  // "City, ST" is a place even when the city is not in the list below:
  // "Clinical Analyst - San Diego, CA" must not score "San Diego" as part of
  // the role (verify-round B8).
  const cityState = text.match(/^([A-Za-z][A-Za-z .'-]*),\s*([A-Za-z]{2,3})$/);
  if (cityState && REGION_CODES.has(cityState[2].toUpperCase())) {
    return true;
  }
  // Otherwise every word must be a listed place, a work mode, a known region
  // code ("TX", "US"; not any capitalised word like "SEO") or filler.
  const rest = text
    .replace(PLACE_PATTERN, " ")
    .replace(/\b[A-Z]{2,3}\b/g, (code) => (REGION_CODES.has(code) ? " " : code))
    .replace(/\b(only|based|fully|and|or|in|the|of)\b/gi, " ")
    .replace(/[\d%,/|&.()+\s-]+/g, "");
  if (rest.length > 0) return false;
  PLACE_PATTERN.lastIndex = 0;
  return (
    new RegExp(PLACE_PATTERN.source, "i").test(text) ||
    (text.match(/\b[A-Z]{2,3}\b/g) || []).some((code) => REGION_CODES.has(code))
  );
}

const PLACE_PATTERN =
  /\b(remote|hybrid|on-?site|in[- ]office|anywhere|worldwide|global|usa?|united states|u\.s\.|uk|united kingdom|canada|emea|apac|latam|europe|americas|north america|nyc|new york|san francisco|sf bay area|bay area|london|toronto|chicago|los angeles|seattle|austin|boston|denver|atlanta|miami|dallas)\b/gi;
// US states and DC, plus the country and region codes job titles use.
const REGION_CODES = new Set(
  (
    "AL AK AZ AR CA CO CT DE FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC ND OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY DC " +
    "US USA UK EU UAE EMEA APAC LATAM AMER NA ANZ"
  ).split(" "),
);

/**
 * The title without a trailing location: "Senior Director - Performance
 * Marketing (Remote)" -> "Senior Director - Performance Marketing". A
 * trailing " - X" / " | X" / "(X)" is dropped only when X reads as a place or
 * work mode; before Stage 2d any trailing segment was dropped, which cut
 * "Senior Director - Performance Marketing" down to "Senior Director".
 */
/**
 * A trailing title segment is part of the role when it names role words
 * ("Performance Marketing"), a specialty acronym ("SEO", "B2B"), or a list of
 * specialties ("Privacy, Compliance"). Anything else (a city, a team or
 * company name) is dropped, as main always did (r1 B8).
 */
function isRoleBearingTitleSegment(segment: string): boolean {
  const text = cleanText(segment);
  if (!text || isLocationLikeTitleSegment(text)) return false;
  if (ROLE_WORD_PATTERN.test(text) || SPECIALTY_WORD_PATTERN.test(text)) return true;
  // A segment made only of acronyms ("SEO", "SEO, SEM", "B2B"), at least one
  // of them not a region code. "SAN DIEGO" is two words, not an acronym
  // list, so it is dropped (r2 B8).
  if (/^[A-Z][A-Z0-9&+]{1,5}(?:\s*[,/&+]\s*[A-Z][A-Z0-9&+]{1,5})*$/.test(text)) {
    return (text.match(/[A-Z][A-Z0-9&+]{1,5}/g) || []).some((code) => !REGION_CODES.has(code));
  }
  return false;
}

const SPECIALTY_WORD_PATTERN =
  /\b(privacy|compliance|legal|security|risk|e-?commerce|saas|enterprise|smb|creative|communications|events|community|influencer|affiliate|email|programmatic|digital|mobile|web|ux|ui|ai|ml|cloud|platform|infrastructure|backend|frontend|full[- ]stack|devops|people|talent|recruiting|finance|accounting)\b/i;

function cleanTitleForMatching(title: string): string {
  let out = cleanText(title);
  for (let i = 0; i < 2; i += 1) {
    const paren = out.match(/\s*\(([^()]{2,80})\)\s*$/);
    if (paren && !isRoleBearingTitleSegment(paren[1])) {
      out = out.slice(0, paren.index).trim();
      continue;
    }
    const dash = out.match(/\s[-|–—]\s([^-|–—]{2,80})$/);
    if (dash && !isRoleBearingTitleSegment(dash[1])) {
      out = out.slice(0, dash.index).trim();
      continue;
    }
    break;
  }
  return out.trim();
}

function findMatchedPhrases(haystack: string, phrases: string[]): string[] {
  const normalizedHaystack = cleanText(haystack).toLowerCase();
  return tokenizeKeywords(phrases).filter((phrase) =>
    phraseMatchesHaystack(normalizedHaystack, phrase),
  );
}

function phraseMatchesHaystack(haystack: string, phrase: string): boolean {
  const normalizedPhrase = cleanText(phrase).toLowerCase();
  if (!normalizedPhrase) return false;
  if (!/[a-z0-9]/.test(normalizedPhrase)) {
    return haystack.includes(normalizedPhrase);
  }
  const pattern = new RegExp(
    `(?:^|[^a-z0-9])${escapeRegExp(normalizedPhrase).replace(/ /g, "\\s+")}(?=$|[^a-z0-9])`,
    "i",
  );
  return pattern.test(haystack);
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function findMatchedLocationSignals(
  normalizedLocation: string,
  locationSignals: string[],
): string[] {
  return tokenizeKeywords(locationSignals).filter((signal) =>
    locationSignalMatches(normalizedLocation, signal),
  );
}

function locationSignalMatches(
  normalizedLocation: string,
  signal: string,
): boolean {
  const normalizedSignal = normalizeLocationText(signal);
  if (!normalizedLocation || !normalizedSignal) return false;
  if (normalizedSignal === "remote") {
    return REMOTE_PATTERN.test(normalizedLocation);
  }
  if (normalizedSignal === "united states" || normalizedSignal === "us") {
    return (
      normalizedLocation.includes("united states") ||
      /\busa\b/.test(normalizedLocation) ||
      /\bu\.s\.\b/.test(normalizedLocation) ||
      US_STATE_TOKEN_PATTERN.test(normalizedLocation)
    );
  }
  return normalizedLocation.includes(normalizedSignal);
}

function normalizeLocationText(input: string): string {
  return cleanText(input)
    .toLowerCase()
    .replace(/\bu\.?s\.?a?\b/g, "united states")
    .replace(/\bu\.?k\.?\b/g, "united kingdom")
    .replace(/\bnyc\b/g, "new york")
    .replace(/[|/]+/g, " ");
}

function tokenizeKeywords(values: string[]): string[] {
  return dedupeStrings(
    values.flatMap((value) =>
      String(value || "")
        .split(/[,\n;]+/)
        .map((entry) => cleanText(entry)),
    ),
  );
}

function dedupeStrings(values: string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const value of values) {
    const normalized = cleanText(value);
    if (!normalized) continue;
    const key = normalized.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(normalized);
  }
  return out;
}

function intersect(left: string[], right: string[]): string[] {
  const rightSet = new Set(right);
  return left.filter((entry) => rightSet.has(entry));
}

function readStringArray(input: unknown): string[] {
  return Array.isArray(input)
    ? input.map((entry) => cleanText(entry)).filter(Boolean)
    : [];
}

function parseLooseJson(text: string): unknown {
  const body = cleanText(text);
  if (!body) return null;
  for (const candidate of [body, extractJsonObject(body), extractJsonArray(body)]) {
    if (!candidate) continue;
    try {
      return JSON.parse(candidate);
    } catch {
      // Try the next candidate.
    }
  }
  return null;
}

function extractJsonObject(input: string): string {
  const start = input.indexOf("{");
  const end = input.lastIndexOf("}");
  return start !== -1 && end > start ? input.slice(start, end + 1) : "";
}

function extractJsonArray(input: string): string {
  const start = input.indexOf("[");
  const end = input.lastIndexOf("]");
  return start !== -1 && end > start ? input.slice(start, end + 1) : "";
}

function readNumber(input: unknown, fallback = 0): number {
  if (typeof input === "number" && Number.isFinite(input)) return input;
  if (typeof input === "string" && input.trim()) {
    const parsed = Number(input);
    if (Number.isFinite(parsed)) return parsed;
  }
  return fallback;
}

function joinOrAny(values: string[]): string {
  const normalized = values.map((entry) => cleanText(entry)).filter(Boolean);
  return normalized.length ? normalized.join(", ") : "any";
}

function cleanText(input: unknown): string {
  return toPlainText(String(input || "")).replace(/\s+/g, " ").trim();
}

function clamp(input: number): number {
  return Math.max(0, Math.min(1, Number(input) || 0));
}

function formatError(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

function isPlainRecord(input: unknown): input is AnyRecord {
  return !!input && typeof input === "object" && !Array.isArray(input);
}
