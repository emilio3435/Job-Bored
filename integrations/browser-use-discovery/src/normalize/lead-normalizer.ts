import { createHash } from "node:crypto";
import { normalizeCompanyKey } from "../discovery/company-keys.ts";

// B18: re-exported from the single home so existing importers keep working.
export { normalizeCompanyKey };
export { inferRemoteBucket, normalizeLocationText } from "../../../../server/shared/listing-prefilter.mjs";

import {
  DEFAULT_STATUS,
  type DiscoveryRun,
  type NormalizedLead,
  type RawListing,
  type RemoteBucket,
} from "../contracts.ts";
import {
  sanitizeCompensationText,
  toPlainText,
} from "../browser/selectors/shared.ts";
// HOLES R2: remote inference lives in the pre-filter module the server's
// rescore imports too, so both paths read a job's work mode the same way.
import {
  deniesRemote,
  HYBRID_LOCATION_PATTERN,
  inferRemoteBucket,
  normalizeLocationText,
  ONSITE_LOCATION_PATTERN,
  REMOTE_LOCATION_PATTERN,
} from "../../../../server/shared/listing-prefilter.mjs";
import {
  computeProfileAwareFitScore,
  buildProfileFitAssessment,
  buildProfileTalkingPoints,
  scoreListingForProfile,
  type ProfileAwareScoreResult,
} from "./profile-aware-scorer.ts";
import type {
  LlmFitScoreResult,
  PreFilterResult,
} from "../contracts/user-profile.ts";

const SAFE_TRACKING_PARAM_PATTERN =
  /^(utm_.+|ref|source|src|gh_src|lever-source|fbclid|gclid|trk)$/i;

/**
 * Why a listing was dropped. Stored as a plain string in rejection
 * summaries, filter stats and the candidate catalog, so codes are only ever
 * added, never renamed.
 *
 * DISCAT Fix-B added the precise profile pre-filter and matcher codes;
 * before that every pre-filter failure was reported as excluded_keyword.
 */
export type LeadNormalizationRejectionReason =
  | "missing_required_fields"
  /** A configured exclude keyword matched. Only real keyword hits. */
  | "excluded_keyword"
  | "headline_mismatch"
  | "location_mismatch"
  /** Remote-only profile and the listing is known not to be remote. */
  | "remote_policy_mismatch"
  /** Remote-only profile and the listing's remote status is unknown. */
  | "remote_unknown"
  /** The title contains one of the profile's skip-title phrases. */
  | "skip_title"
  /** Profile needs sponsorship and the listing says it will not sponsor. */
  | "work_auth_mismatch"
  | "salary_below_floor"
  /** Profile requires a published salary and the listing has none. */
  | "salary_missing"
  /** The AI matcher rejected the listing without a keyword hit. */
  | "matcher_rejected";

export type LeadNormalizationRejection = {
  reason: LeadNormalizationRejectionReason;
  detail: string;
  /**
   * DISCAT D9: the exclude keywords (or skip-title phrases) that caused an
   * excluded_keyword rejection, when the rejection point knows them.
   */
  matchedKeywords?: string[];
};

/**
 * DISCAT Fix-B: turn a profile pre-filter failure into the rejection that
 * names what the pre-filter actually decided.
 */
export function preFilterRejection(
  preFilter: Extract<PreFilterResult, { pass: false }>,
): LeadNormalizationRejection {
  const detail = preFilter.detail;
  switch (preFilter.reason) {
    case "skip_title_match":
      return {
        reason: "skip_title",
        detail,
        ...(preFilter.matchedPhrase ? { matchedKeywords: [preFilter.matchedPhrase] } : {}),
      };
    case "work_mode_mismatch": {
      const bucket = String(preFilter.remoteBucket || "unknown").trim().toLowerCase();
      return {
        reason: !bucket || bucket === "unknown" ? "remote_unknown" : "remote_policy_mismatch",
        detail,
      };
    }
    case "location_outside_acceptable":
      return { reason: "location_mismatch", detail };
    case "work_auth_mismatch":
      return { reason: "work_auth_mismatch", detail };
    case "salary_below_floor":
      return { reason: "salary_below_floor", detail };
    case "salary_missing_but_required":
      return { reason: "salary_missing", detail };
    default: {
      const unreachable: never = preFilter.reason;
      return { reason: "excluded_keyword", detail: `${detail} (${String(unreachable)})` };
    }
  }
}

export type LeadNormalizationResult = {
  lead: NormalizedLead | null;
  rejection: LeadNormalizationRejection | null;
};

export type NormalizeLeadOptions = {
  enforceRelevanceFilters?: boolean;
  signal?: AbortSignal;
};

export type LeadFingerprintBasis =
  | "canonical_url_external_job_id"
  | "company_title_location_remote"
  | "content_hash";

export type LeadFingerprintInput = {
  title?: string;
  company?: string;
  location?: string;
  url?: string;
  canonicalUrl?: string;
  externalJobId?: string;
  descriptionText?: string;
  fitAssessment?: string;
  remoteBucket?: RemoteBucket | string;
  employmentType?: string;
  metadata?: Record<string, unknown> | NormalizedLead["metadata"] | null;
};

export type LeadFingerprint = {
  fingerprintKey: string;
  fingerprintBasis: LeadFingerprintBasis;
  semanticKey: string;
  companyKey: string;
  titleKey: string;
  locationKey: string;
  canonicalUrlKey: string;
  canonicalUrl: string;
  externalJobId: string;
  remoteBucket: RemoteBucket;
  employmentType: string;
  contentHash: string;
};

export function normalizeLeadUrl(input: string): string {
  const raw = String(input || "").trim();
  if (!raw) return "";
  try {
    const parsed = new URL(raw);
    parsed.hash = "";
    parsed.username = "";
    parsed.password = "";
    if (
      (parsed.protocol === "https:" && parsed.port === "443") ||
      (parsed.protocol === "http:" && parsed.port === "80")
    ) {
      parsed.port = "";
    }
    for (const key of [...parsed.searchParams.keys()]) {
      if (SAFE_TRACKING_PARAM_PATTERN.test(key)) {
        parsed.searchParams.delete(key);
      }
    }
    parsed.search = parsed.searchParams.toString()
      ? `?${parsed.searchParams.toString()}`
      : "";
    parsed.pathname = parsed.pathname.replace(/\/+$/, "") || "/";
    return parsed.toString();
  } catch {
    return raw.replace(/\/+$/, "");
  }
}

export async function normalizeLead(
  rawListing: RawListing,
  run: DiscoveryRun,
): Promise<NormalizedLead | null> {
  return (await normalizeLeadWithDiagnostics(rawListing, run)).lead;
}

export async function normalizeLeadWithDiagnostics(
  rawListing: RawListing,
  run: DiscoveryRun,
  options: NormalizeLeadOptions = {},
): Promise<LeadNormalizationResult> {
  const enforceRelevanceFilters = options.enforceRelevanceFilters !== false;
  const title = toPlainText(rawListing.title);
  const company = toPlainText(rawListing.company);
  const url = normalizeLeadUrl(rawListing.url);
  const missingFields = [
    !title ? "title" : "",
    !company ? "company" : "",
    !url ? "url" : "",
  ].filter(Boolean);
  if (missingFields.length > 0) {
    return {
      lead: null,
      rejection: {
        reason: "missing_required_fields",
        detail: `Missing required fields: ${missingFields.join(", ")}.`,
      },
    };
  }

  const location = toPlainText(rawListing.location || "");
  const descriptionText = toPlainText(rawListing.descriptionText || "");
  const compensationText = sanitizeCompensationText(
    rawListing.compensationText || "",
  );
  const contact = toPlainText(rawListing.contact || "");
  const companyConfig = findCompanyConfig(run, company);
  const configuredIncludeKeywords = [
    ...run.config.includeKeywords,
    ...(companyConfig?.includeKeywords || []),
  ];
  const configuredExcludeKeywords = [
    ...run.config.excludeKeywords,
    ...(companyConfig?.excludeKeywords || []),
  ];
  const targetRoles = run.config.targetRoles || [];
  const normalizedLocation = normalizeLocationText(location);
  const headlineHaystack = [
    title,
    company,
    location,
    ...(rawListing.tags || []),
  ]
    .join(" ")
    .toLowerCase();
  const detailHaystack = descriptionText.toLowerCase();
  const haystack = [headlineHaystack, detailHaystack].filter(Boolean).join(" ");

  const excludeScopes = splitExcludeKeywordScopes(configuredExcludeKeywords);
  const matchedExcludeKeywords = dedupeStrings([
    ...findMatchedKeywords(headlineHaystack, excludeScopes.headline),
    ...findMatchedKeywords(detailHaystack, excludeScopes.anywhere),
  ]);
  if (enforceRelevanceFilters && matchedExcludeKeywords.length > 0) {
    return {
      lead: null,
      rejection: {
        reason: "excluded_keyword",
        detail: `Matched exclude keywords: ${matchedExcludeKeywords.join(", ")}.`,
        matchedKeywords: matchedExcludeKeywords,
      },
    };
  }

  const matchedIncludeKeywords = findMatchedKeywords(
    headlineHaystack,
    configuredIncludeKeywords,
  );
  const matchedTargetRoles = findMatchedKeywords(headlineHaystack, targetRoles);
  if (
    enforceRelevanceFilters &&
    (configuredIncludeKeywords.length > 0 || targetRoles.length > 0) &&
    matchedIncludeKeywords.length === 0 &&
    matchedTargetRoles.length === 0
  ) {
    const filters = [
      configuredIncludeKeywords.length > 0
        ? `includeKeywords=[${configuredIncludeKeywords.join(", ")}]`
        : "",
      targetRoles.length > 0 ? `targetRoles=[${targetRoles.join(", ")}]` : "",
    ].filter(Boolean);
    return {
      lead: null,
      rejection: {
        reason: "headline_mismatch",
        detail: `No include keywords or target roles matched in title/company/location/tags${filters.length ? ` for ${filters.join(" ")}` : ""}.`,
      },
    };
  }
  const matchedLocationSignals = findMatchedLocationSignals(
    normalizedLocation,
    run.config.locations || [],
  );
  const remoteMatch = matchesRemotePolicy(
    normalizedLocation,
    descriptionText,
    run.config.remotePolicy || "",
  );
  if (
    enforceRelevanceFilters &&
    run.config.locations.length > 0 &&
    matchedLocationSignals.length === 0
  ) {
    return {
      lead: null,
      rejection: {
        reason: "location_mismatch",
        detail: `Location "${location || "<empty>"}" did not match configured locations [${run.config.locations.join(", ")}].`,
      },
    };
  }
  if (
    enforceRelevanceFilters &&
    run.config.remotePolicy &&
    !remoteMatch &&
    !remoteNotStatedPasses(run.config.remotePolicy, {
      location,
      descriptionText,
      title,
    })
  ) {
    return {
      lead: null,
      rejection: {
        reason: "remote_policy_mismatch",
        detail: `Location "${location || "<empty>"}" did not satisfy remotePolicy="${run.config.remotePolicy}".`,
      },
    };
  }
  const seniorityMatch = run.config.seniority
    ? haystack.includes(run.config.seniority.toLowerCase())
    : false;

  const fitScore = scoreLead({
    matchedIncludeKeywords,
    matchedTargetRoles,
    matchedLocationSignals,
    remoteMatch,
    seniorityMatch,
  });
  const priority = scoreToPriority(fitScore);
  const tags = dedupeStrings([
    ...(rawListing.tags || []).map((entry) => toPlainText(entry)),
    ...matchedIncludeKeywords,
    ...matchedTargetRoles,
    ...matchedLocationSignals,
  ]);

  // Profile-aware scoring.
  // When run.config.userProfile is set, we run the new LLM scorer:
  //   pre-filter -> cache -> Gemini -> LlmFitScoreResult.
  // Pre-filter rejections short-circuit the listing. LLM errors fall back to
  // the legacy heuristic so we still surface a fit score.
  // When no profile is configured, we use the legacy heuristic outright.
  let effectiveFitScore: number;
  let fitAssessment: string;
  let talkingPoints: string;

  const userProfile = run.config.userProfile;
  const profileRuntimeConfig = run.config.runtimeConfig;
  // HOLES R7: the Scorer column (AA) records which scorer produced fitScore.
  let scorer = "heuristic";

  if (userProfile && profileRuntimeConfig) {
    const outcome = await scoreListingForProfile(rawListing, userProfile, {
      runtimeConfig: profileRuntimeConfig,
      cache: run.config.listingScoreCache,
      signal: options.signal,
    });
    if (outcome.ok) {
      // Trust the LLM score directly. Previously we did Math.max(keywordScore,
      // llmScore), which let run-config keyword hits floor-bump a listing the
      // LLM had honestly judged as low fit — the main source of inflated fit
      // scores for off-target listings. Keyword `fitScore` stays available via
      // `priority` / `tags` for debugging.
      effectiveFitScore = outcome.score.fitScore;
      scorer = `llm:${outcome.modelId}`;
      fitAssessment = buildLlmFitAssessment(
        outcome.score,
        scoreApplicationComplexityLabel(rawListing),
      );
      talkingPoints =
        outcome.score.leadAngle || deriveTalkingPointsFromBreakdown(outcome.score);
    } else if (outcome.filteredBy === "pre_filter") {
      return {
        lead: null,
        rejection: preFilterRejection(outcome.preFilter),
      };
    } else {
      // LLM error — fall through to legacy so the listing still gets captured.
      // Trust the legacy heuristic's score directly; the keyword `fitScore`
      // is a count of run-config matches, not a quality signal, so floor-
      // bumping with it produces the same inflated-score problem as the LLM
      // path did.
      const legacy = computeProfileAwareFitScore(rawListing);
      effectiveFitScore = legacy.fitScore;
      fitAssessment = buildProfileFitAssessment({
        role: title,
        company,
        result: legacy,
        applicationComplexity: scoreApplicationComplexityLabel(rawListing),
        descriptionText,
      });
      talkingPoints = buildProfileTalkingPoints({
        role: title,
        company,
        result: legacy,
      });
    }
  } else {
    // No UserProfile configured — legacy heuristic owns the score directly.
    const legacy = computeProfileAwareFitScore(rawListing);
    effectiveFitScore = legacy.fitScore;
    fitAssessment = buildProfileFitAssessment({
      role: title,
      company,
      result: legacy,
      applicationComplexity: scoreApplicationComplexityLabel(rawListing),
      descriptionText,
    });
    talkingPoints = buildProfileTalkingPoints({
      role: title,
      company,
      result: legacy,
    });
  }
  const discoveredAt = normalizeTimestamp(run.request.requestedAt);
  const sourceQuery =
    rawListing.metadata &&
    typeof rawListing.metadata === "object" &&
    typeof rawListing.metadata.sourceQuery === "string"
      ? normalizeWhitespace(rawListing.metadata.sourceQuery)
      : "";
  const searchQuery = searchQueryFor(rawListing);

  const logoUrl = deriveLogoUrl(url, company);
  const listingFingerprint = buildLeadFingerprint({
    title,
    company,
    location,
    url,
    canonicalUrl:
      rawListing.canonicalUrl || metadataString(rawListing.metadata, "canonicalUrl"),
    externalJobId:
      rawListing.externalJobId || metadataString(rawListing.metadata, "externalJobId"),
    descriptionText,
    fitAssessment,
    remoteBucket:
      rawListing.remoteBucket || metadataString(rawListing.metadata, "remoteBucket"),
    employmentType:
      rawListing.employmentType || metadataString(rawListing.metadata, "employmentType"),
    metadata: rawListing.metadata,
  });
  const candidateFavorite = (rawListing as RawListing & { favorite?: unknown })
    .favorite;
  const candidateDismissedAt = (
    rawListing as RawListing & { dismissedAt?: unknown }
  ).dismissedAt;
  const favorite =
    typeof candidateFavorite === "boolean" ? candidateFavorite : false;
  const dismissedAt =
    typeof candidateDismissedAt === "string" && candidateDismissedAt.trim()
      ? candidateDismissedAt.trim()
      : null;

  return {
    lead: {
      sourceId: rawListing.sourceId,
      sourceLabel: toPlainText(rawListing.sourceLabel) || rawListing.sourceId,
      title,
      company,
      location,
      url,
      compensationText,
      fitScore: effectiveFitScore,
      scorer,
      // Only finalizeMatchDecision in run-discovery.ts can supply Search Match.
      matchScore: null,
      favorite,
      dismissedAt,
      priority,
      tags,
      fitAssessment,
      contact,
      status: DEFAULT_STATUS,
      appliedDate: "",
      notes: "",
      followUpDate: "",
      talkingPoints,
      logoUrl,
      discoveredAt,
      approvalStatus: "",
      metadata: {
        runId: run.runId,
        variationKey: run.request.variationKey,
        sourceQuery: sourceQuery || `${rawListing.sourceLabel}:${url}`,
        ...(searchQuery ? { searchQuery } : {}),
        providerType: rawListing.providerType,
        externalJobId: listingFingerprint.externalJobId || undefined,
        canonicalUrl: listingFingerprint.canonicalUrl || undefined,
        boardToken: metadataString(rawListing.metadata, "boardToken") || undefined,
        sourceLane: rawListing.sourceLane,
        surfaceId:
          rawListing.surfaceId || metadataString(rawListing.metadata, "surfaceId") || undefined,
        fingerprintKey: listingFingerprint.fingerprintKey || undefined,
        semanticKey: listingFingerprint.semanticKey || undefined,
        // The posting's own words decide Work Mode (Z), ranking and the
        // "remote not stated" flag. Generated fit-assessment prose is left
        // out ("verify whether this role is remote" is not a remote job).
        // The fingerprint above keeps its own inputs so dedupe keys hold.
        remoteBucket: inferRemoteBucket({
          remoteBucket:
            rawListing.remoteBucket || metadataString(rawListing.metadata, "remoteBucket"),
          location,
          descriptionText,
          title,
        }),
        employmentType: listingFingerprint.employmentType || undefined,
        companyKey: listingFingerprint.companyKey || undefined,
      },
    },
    rejection: null,
  };
}

function normalizeWhitespace(input: string): string {
  return String(input || "")
    .replace(/\s+/g, " ")
    .trim();
}

function normalizeTimestamp(input: string): string {
  const value = String(input || "").trim();
  if (!value) return new Date().toISOString();
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime())
    ? new Date().toISOString()
    : parsed.toISOString();
}

function findCompanyConfig(
  run: DiscoveryRun,
  companyName: string,
): DiscoveryRun["config"]["companies"][number] | null {
  const wanted = normalizeCompanyKey(companyName);
  if (!wanted) return null;
  return (
    run.config.companies.find(
      (company) => normalizeCompanyKey(company.name) === wanted,
    ) || null
  );
}

function dedupeStrings(values: string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const value of values) {
    const normalized = normalizeWhitespace(value);
    if (!normalized) continue;
    const key = normalized.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(normalized);
  }
  return out;
}

function tokenizeKeywords(values: string[]): string[] {
  return dedupeStrings(
    values.flatMap((value) =>
      String(value || "")
        .split(/[,\n;]+/)
        .map((entry) => normalizeWhitespace(entry)),
    ),
  );
}

// HOLES R1: an exclude keyword matches the headline (title, company,
// location, tags); a boilerplate mention in the description is no reason to
// drop a lead. "anywhere: <keyword>" opts that keyword into the description.
const ANYWHERE_EXCLUDE_PREFIX = /^anywhere\s*:\s*/i;

export function splitExcludeKeywordScopes(keywords: string[]): {
  /** Every exclude keyword, prefix removed; each matches the headline. */
  headline: string[];
  /** The "anywhere:" keywords, prefix removed; these also match the description. */
  anywhere: string[];
} {
  const headline: string[] = [];
  const anywhere: string[] = [];
  for (const keyword of tokenizeKeywords(keywords)) {
    const bare = keyword.replace(ANYWHERE_EXCLUDE_PREFIX, "").trim();
    if (!bare) continue;
    headline.push(bare);
    if (ANYWHERE_EXCLUDE_PREFIX.test(keyword)) anywhere.push(bare);
  }
  return { headline: dedupeStrings(headline), anywhere: dedupeStrings(anywhere) };
}

export function findMatchedKeywords(haystack: string, keywords: string[]): string[] {
  const normalizedHaystack = normalizeWhitespace(haystack).toLowerCase();
  return tokenizeKeywords(keywords).filter((keyword) =>
    keywordMatchesHaystack(normalizedHaystack, keyword),
  );
}

function matchesAnyKeyword(haystack: string, keywords: string[]): boolean {
  return findMatchedKeywords(haystack, keywords).length > 0;
}

function keywordMatchesHaystack(haystack: string, keyword: string): boolean {
  // An "anywhere:" exclude keyword still matches as itself (R1).
  const normalizedKeyword = normalizeWhitespace(
    keyword.replace(ANYWHERE_EXCLUDE_PREFIX, ""),
  ).toLowerCase();
  if (!normalizedKeyword) return false;
  if (!/[a-z0-9]/.test(normalizedKeyword)) {
    return haystack.includes(normalizedKeyword);
  }
  if (/^[a-z0-9 ]+$/.test(normalizedKeyword)) {
    const pattern = new RegExp(
      `(?:^|[^a-z0-9])${escapeRegExp(normalizedKeyword).replace(/ /g, "\\s+")}(?=$|[^a-z0-9])`,
      "i",
    );
    return pattern.test(haystack);
  }
  return haystack.includes(normalizedKeyword);
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function normalizeSemanticIdentityText(input: string): string {
  return normalizeWhitespace(toPlainText(input))
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function buildLeadSemanticKey(input: LeadFingerprintInput): string {
  const companyKey = normalizeCompanyKey(toPlainText(input.company || ""));
  const titleKey = normalizeSemanticIdentityText(input.title || "");
  const locationKey = normalizeSemanticIdentityText(
    normalizeLocationText(input.location || ""),
  );
  const remoteBucket = inferRemoteBucket({
    remoteBucket:
      input.remoteBucket || metadataString(input.metadata, "remoteBucket"),
    location: input.location,
    descriptionText: input.descriptionText,
    fitAssessment: input.fitAssessment,
    title: input.title,
  });
  return [companyKey, titleKey, locationKey, remoteBucket].join("|");
}

export function buildLeadFingerprint(
  input: LeadFingerprintInput,
): LeadFingerprint {
  const canonicalUrl = normalizeLeadUrl(
    input.canonicalUrl || metadataString(input.metadata, "canonicalUrl") || input.url || "",
  );
  const canonicalUrlKey = canonicalUrl;
  const externalJobId = normalizeExternalJobId(
    input.externalJobId || metadataString(input.metadata, "externalJobId"),
  );
  const companyKey = normalizeCompanyKey(toPlainText(input.company || ""));
  const titleKey = normalizeSemanticIdentityText(input.title || "");
  const locationKey = normalizeSemanticIdentityText(
    normalizeLocationText(input.location || ""),
  );
  const remoteBucket = inferRemoteBucket({
    remoteBucket:
      input.remoteBucket || metadataString(input.metadata, "remoteBucket"),
    location: input.location,
    descriptionText: input.descriptionText,
    fitAssessment: input.fitAssessment,
    title: input.title,
  });
  const employmentType = normalizeSemanticIdentityText(
    input.employmentType || metadataString(input.metadata, "employmentType"),
  );
  const semanticKey = [companyKey, titleKey, locationKey, remoteBucket].join(
    "|",
  );
  const descriptionFragment = buildDescriptionFragment(
    input.descriptionText || input.fitAssessment || "",
  );
  const contentHash = hashIdentityParts([
    titleKey,
    locationKey,
    descriptionFragment,
  ]);

  if (canonicalUrlKey && externalJobId) {
    return {
      fingerprintKey: `primary:${hashIdentityParts([
        canonicalUrlKey,
        externalJobId,
      ])}`,
      fingerprintBasis: "canonical_url_external_job_id",
      semanticKey,
      companyKey,
      titleKey,
      locationKey,
      canonicalUrlKey,
      canonicalUrl,
      externalJobId,
      remoteBucket,
      employmentType,
      contentHash,
    };
  }

  if (companyKey && titleKey) {
    return {
      fingerprintKey: `semantic:${hashIdentityParts([semanticKey])}`,
      fingerprintBasis: "company_title_location_remote",
      semanticKey,
      companyKey,
      titleKey,
      locationKey,
      canonicalUrlKey,
      canonicalUrl,
      externalJobId,
      remoteBucket,
      employmentType,
      contentHash,
    };
  }

  return {
    fingerprintKey: contentHash ? `content:${contentHash}` : "",
    fingerprintBasis: "content_hash",
    semanticKey,
    companyKey,
    titleKey,
    locationKey,
    canonicalUrlKey,
    canonicalUrl,
    externalJobId,
    remoteBucket,
    employmentType,
    contentHash,
  };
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
    return REMOTE_LOCATION_PATTERN.test(normalizedLocation);
  }
  return normalizedLocation.includes(normalizedSignal);
}

const REMOTE_POLICIES = new Set(["remote", "remote-first", "remote first", "fully remote"]);

/**
 * Stage 2c (owner decision 2026-12-10): under a remote policy, a listing
 * whose location, description and title never say how it works is kept —
 * ranking tags it "Remote not stated" and puts it after confirmed-remote
 * leads. A listing that says hybrid or on-site, or denies remote, is still
 * rejected. Before, only the location field was read, so a listing located
 * "New York, NY" whose description said "fully remote" was dropped too.
 */
export function remoteNotStatedPasses(
  remotePolicy: string,
  listing: { location?: string; descriptionText?: string; title?: string },
): boolean {
  const policy = normalizeWhitespace(remotePolicy).toLowerCase();
  if (!REMOTE_POLICIES.has(policy)) return false;
  const bucket = inferRemoteBucket(listing);
  if (bucket === "remote") return true;
  return bucket === "unknown" && !deniesRemote(listing);
}

/**
 * The words a search source actually searched for: Google Jobs records it as
 * `serpapiQuery`; web search joins its queries and the page URL with " | ".
 * Company boards have none (their sourceQuery is the board URL). Used only to
 * explain a pick in Notes (Sol r3 B19).
 */
function searchQueryFor(rawListing: RawListing): string {
  const metadata = (rawListing.metadata || {}) as Record<string, unknown>;
  if (typeof metadata.serpapiQuery === "string" && metadata.serpapiQuery.trim()) {
    return normalizeWhitespace(metadata.serpapiQuery);
  }
  if (rawListing.sourceId !== "grounded_web" || typeof metadata.sourceQuery !== "string") return "";
  // Web search pools every query it ran for a batch; a query is named only
  // when exactly one ran, so Notes never credit the wrong one (r1 B19).
  const queries = metadata.sourceQuery
    .split(" | ")
    .map((part) => normalizeWhitespace(part))
    .filter((part) => part && !/^https?:\/\//i.test(part) && !/^[a-z_]+:https?:/i.test(part));
  return queries.length === 1 ? queries[0] : "";
}

function matchesRemotePolicy(
  normalizedLocation: string,
  descriptionText: string,
  remotePolicy: string,
): boolean {
  const normalizedPolicy = normalizeWhitespace(remotePolicy).toLowerCase();
  if (!normalizedPolicy) return false;
  const haystack = normalizedLocation || normalizeLocationText(descriptionText);
  if (!haystack) return false;

  if (
    normalizedPolicy === "remote" ||
    normalizedPolicy === "remote-first" ||
    normalizedPolicy === "remote first" ||
    normalizedPolicy === "fully remote"
  ) {
    return REMOTE_LOCATION_PATTERN.test(haystack);
  }
  if (normalizedPolicy === "hybrid") {
    return HYBRID_LOCATION_PATTERN.test(haystack);
  }
  if (
    normalizedPolicy === "on-site" ||
    normalizedPolicy === "on site" ||
    normalizedPolicy === "onsite" ||
    normalizedPolicy === "in-office"
  ) {
    return ONSITE_LOCATION_PATTERN.test(haystack);
  }

  return haystack.includes(normalizedPolicy);
}

function scoreLead({
  matchedIncludeKeywords,
  matchedTargetRoles,
  matchedLocationSignals,
  remoteMatch,
  seniorityMatch,
}: {
  matchedIncludeKeywords: string[];
  matchedTargetRoles: string[];
  matchedLocationSignals: string[];
  remoteMatch: boolean;
  seniorityMatch: boolean;
}): number {
  const score =
    4 +
    Math.min(3, matchedIncludeKeywords.length) +
    Math.min(2, matchedTargetRoles.length) +
    (matchedLocationSignals.length ? 1 : 0) +
    (remoteMatch ? 1 : 0) +
    (seniorityMatch ? 1 : 0);
  return Math.max(1, Math.min(10, score));
}

function scoreToPriority(score: number): NormalizedLead["priority"] {
  if (score >= 9) return "🔥";
  if (score >= 7) return "⚡";
  if (score <= 3) return "↓";
  return "—";
}

function buildFitAssessment({
  matchedIncludeKeywords,
  matchedTargetRoles,
  matchedLocationSignals,
  remoteMatch,
  seniorityMatch,
  descriptionText,
}: {
  matchedIncludeKeywords: string[];
  matchedTargetRoles: string[];
  matchedLocationSignals: string[];
  remoteMatch: boolean;
  seniorityMatch: boolean;
  descriptionText: string;
}): string {
  const parts: string[] = [];
  if (matchedTargetRoles.length) {
    parts.push(`Role match: ${matchedTargetRoles.join(", ")}`);
  }
  if (matchedIncludeKeywords.length) {
    parts.push(`Keyword match: ${matchedIncludeKeywords.join(", ")}`);
  }
  if (matchedLocationSignals.length) {
    parts.push(`Location signal: ${matchedLocationSignals.join(", ")}`);
  }
  if (remoteMatch) {
    parts.push("Remote policy aligned");
  }
  if (seniorityMatch) {
    parts.push("Seniority aligned");
  }
  if (!parts.length && descriptionText) {
    parts.push(descriptionText.slice(0, 180));
  }
  return parts.join(". ").trim();
}

const ATS_HOSTS = new Set([
  "boards.greenhouse.io",
  "boards.eu.greenhouse.io",
  "job-boards.greenhouse.io",
  "jobs.lever.co",
  "jobs.ashbyhq.com",
  "apply.workable.com",
  "jobs.smartrecruiters.com",
]);

const AGGREGATOR_KEYWORDS = [
  "builtin",
  "indeed",
  "linkedin",
  "glassdoor",
  "ziprecruiter",
  "monster",
  "dice",
  "wellfound",
  "angel.co",
  "workatastartup",
  "simplyhired",
  "careerbuilder",
  "ycombinator",
  "lever.co",
  "greenhouse.io",
  "workday",
  "myworkday",
  "icims",
  "jobvite",
  "smartrecruiters",
  "hired.com",
  "triplebyte",
  "otta.com",
  "remoteok",
  "weworkremotely",
  "flexjobs",
  "remotive",
  "startupmatcher",
];

const COMPANY_SUFFIXES =
  /\b(inc\.?|llc\.?|ltd\.?|co\.?|corp\.?|corporation|company|group|plc|gmbh|s\.?a\.?|technologies|technology|labs?|software|platform|ai)\s*$/i;

function slugifyCompanyName(name: string): string {
  return String(name || "")
    .replace(COMPANY_SUFFIXES, "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "")
    .slice(0, 63);
}

/**
 * Derive the employer's own domain from a job URL + company name.
 * 1. Known ATS hosts -> extract company slug from path -> {slug}.com
 * 2. Known aggregator / job-board hosts -> skip URL, use company name
 * 3. Other hosts -> assume it's the company's own domain
 * 4. No URL -> slugify company name -> {slug}.com
 */
export function deriveCompanyDomain(jobUrl: string, company: string): string {
  const trimmed = String(jobUrl || "").trim();
  if (trimmed) {
    try {
      const parsed = new URL(trimmed);
      const host = parsed.hostname.toLowerCase();

      if (ATS_HOSTS.has(host)) {
        const slug = (parsed.pathname.split("/")[1] || "")
          .toLowerCase()
          .replace(/[^a-z0-9-]/g, "");
        if (slug) return `${slug}.com`;
      }

      const isAggregator = AGGREGATOR_KEYWORDS.some((kw) => host.includes(kw));
      if (!isAggregator && host && host !== "localhost") {
        return host;
      }
    } catch {
      /* fall through */
    }
  }
  const slug = slugifyCompanyName(company);
  return slug ? `${slug}.com` : "";
}

/**
 * Persist a favicon URL for the employer domain (Google s2 service).
 * Clearbit logo CDN is unreliable; autocomplete no longer returns logo URLs.
 */
export function deriveLogoUrl(jobUrl: string, company: string): string {
  const domain = deriveCompanyDomain(jobUrl, company);
  if (!domain) return "";
  return `https://www.google.com/s2/favicons?domain=${encodeURIComponent(domain)}&sz=128`;
}

function buildTalkingPoints({
  matchedIncludeKeywords,
  matchedTargetRoles,
  remoteMatch,
  seniorityMatch,
}: {
  matchedIncludeKeywords: string[];
  matchedTargetRoles: string[];
  remoteMatch: boolean;
  seniorityMatch: boolean;
}): string {
  const points: string[] = [];
  if (matchedTargetRoles.length) {
    points.push(`Lead with role overlap: ${matchedTargetRoles.join(", ")}`);
  }
  if (matchedIncludeKeywords.length) {
    points.push(
      `Reference relevant skills: ${matchedIncludeKeywords.join(", ")}`,
    );
  }
  if (remoteMatch) {
    points.push("Call out success in remote-first collaboration");
  }
  if (seniorityMatch) {
    points.push("Anchor examples at the requested seniority level");
  }
  return points.join(". ");
}

function normalizeExternalJobId(input: string): string {
  return normalizeWhitespace(toPlainText(input))
    .toLowerCase()
    .replace(/\s+/g, "");
}

function buildDescriptionFragment(input: string): string {
  return normalizeSemanticIdentityText(input)
    .split(" ")
    .filter(Boolean)
    .slice(0, 32)
    .join(" ");
}

/**
 * Build a Fit Assessment string from an LlmFitScoreResult.
 * Used when the LLM scorer returned a structured breakdown for the listing.
 */
function buildLlmFitAssessment(
  score: LlmFitScoreResult,
  applicationComplexity: string,
): string {
  const parts: string[] = [];
  parts.push(`${score.band} fit (score: ${score.fitScore}/10).`);
  if (score.rationale) {
    parts.push(score.rationale.trim());
  }
  if (score.matches.length) {
    parts.push(`Matches: ${score.matches.slice(0, 4).join(" · ")}.`);
  }
  if (score.concerns.length) {
    parts.push(`Concerns: ${score.concerns.slice(0, 3).join(" · ")}.`);
  }
  parts.push(`Application: ${applicationComplexity}.`);
  return parts.join(" ");
}

/**
 * Derive talking points from an LLM breakdown when no explicit leadAngle was
 * returned. Picks the two highest-scoring strengths and surfaces them.
 */
function deriveTalkingPointsFromBreakdown(score: LlmFitScoreResult): string {
  const ranked = [...score.perStrength]
    .filter((s) => s.score >= 6)
    .sort((a, b) => b.score - a.score)
    .slice(0, 2);
  if (ranked.length === 0) {
    return score.matches.slice(0, 2).join(" · ");
  }
  return ranked.map((s) => `Lead with ${s.name}: ${s.rationale}`).join(" ");
}

/** Human-readable application complexity label for buildProfileFitAssessment */
function scoreApplicationComplexityLabel(rawListing: RawListing): string {
  const url = (rawListing.url || "").toLowerCase();
  const WORKDAY_HOSTS = new Set(["myworkday.com", "workday.com", "workdayjobs.com"]);
  const ATS_HOSTS = new Set([
    "boards.greenhouse.io", "boards.eu.greenhouse.io", "job-boards.greenhouse.io",
    "jobs.lever.co", "jobs.ashbyhq.com", "apply.workable.com", "jobs.smartrecruiters.com",
  ]);
  try {
    const hostname = new URL(url).hostname.toLowerCase();
    if (WORKDAY_HOSTS.has(hostname)) return "Complex — Workday (discovery-link only)";
    if (ATS_HOSTS.has(hostname)) return "Clean ATS — Greenhouse/Lever/Ashby";
    return "Standard — manage direct apply";
  } catch {
    return "Unknown complexity";
  }
}

function hashIdentityParts(parts: string[]): string {
  const normalized = parts
    .map((part) => normalizeWhitespace(part))
    .filter(Boolean)
    .join("|");
  if (!normalized) return "";
  return createHash("sha256").update(normalized).digest("hex");
}

function metadataString(
  metadata: LeadFingerprintInput["metadata"] | RawListing["metadata"],
  key: string,
): string {
  if (!metadata || typeof metadata !== "object") return "";
  const value = (metadata as Record<string, unknown>)[key];
  return typeof value === "string" ? toPlainText(value) : "";
}
