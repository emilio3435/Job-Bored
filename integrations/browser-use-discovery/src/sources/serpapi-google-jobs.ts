/**
 * Feature C / Layer 5 Tier 1 — SerpApi Google Jobs source collector.
 *
 * Queries the SerpApi Google Jobs endpoint and produces `RawListing[]` that
 * slot into the standard discovery pipeline (dedupe → matcher → normalize →
 * rank/write). Google has already indexed every ATS-shipped `JobPosting`
 * schema markup on the web, so SerpApi returns clean structured jobs with no
 * extraction step needed.
 *
 * The lane is feature-gated on `runtimeConfig.serpApiKey`. An unset key
 * short-circuits to an empty result + diagnostic log event (never throws and
 * does not emit a warning, because SerpApi is an optional provider lane).
 * Per-query HTTP failures are caught and surfaced as warnings so a single
 * bad query doesn't tank the lane.
 *
 * Privacy / security:
 *  - The API key is never serialized into a log event or warning. Only the
 *    query text + HTTP status are logged.
 *  - The collector never embeds the key in the `canonicalUrl` or `finalUrl`
 *    of any returned listing.
 */
import type {
  AtsSourceId,
  RawListing,
  SupportedSourceId,
} from "../contracts.ts";
import { ATS_SOURCE_IDS } from "../contracts.ts";
import type { WorkerRuntimeConfig } from "../config.ts";
import {
  buildQueryVariations,
  inferQueryLane,
} from "../discovery/directional-prompting.ts";
import {
  AGGREGATOR_HOST_SIGNATURES,
  ATS_HOST_SIGNATURES,
} from "./host-signatures.ts";

type FetchImpl = typeof globalThis.fetch;

export const SERPAPI_GOOGLE_JOBS_SOURCE_ID =
  "serpapi_google_jobs" as const satisfies SupportedSourceId;
export const SERPAPI_GOOGLE_JOBS_SOURCE_LABEL = "Google Jobs (SerpApi)";

const SERPAPI_ENDPOINT = "https://serpapi.com/search.json";
const DEFAULT_MAX_QUERIES_PER_RUN = 8;
const DEFAULT_QUERY_TIMEOUT_MS = 20_000;
const DEFAULT_RESULTS_PER_QUERY = 20;

export type SerpApiCollectorInput = {
  /**
   * Derived from the resolved run config. `targetRoles` drives the query
   * fan-out (one query per role). `locations` and `remotePolicy` are
   * appended to each query.
   */
  profile: {
    targetRoles: string[];
    includeKeywords?: string[];
    seniority?: string;
    locations: string[];
    remotePolicy: string;
  };
  runtimeConfig: WorkerRuntimeConfig;
  fetchImpl?: FetchImpl;
  log?: (event: string, details: Record<string, unknown>) => void;
  /** Cap on the number of SerpApi queries per run. Defaults to 5. */
  maxQueriesPerRun?: number;
  /** Per-query HTTP timeout. Defaults to 20 seconds. */
  queryTimeoutMs?: number;
  /** Results requested per query (SerpApi `num`). Defaults to 20. */
  resultsPerQuery?: number;
  /** Optional deterministic seed (variation key) to rotate query subsets. */
  querySeed?: string;
  /** Aggregate per-query observation; never receives key, URL or query text. */
  onQueryProgress?: (progress: { state: "running" | "done"; done: number; total: number }) => void;
};

export type SerpApiListing = {
  url: string;
  title: string;
  company: string;
  location: string;
  description: string;
  postedAt?: string;
  /** detected_extensions.salary, e.g. "120K–150K a year". */
  salary?: string;
  /** detected_extensions.work_from_home === true. */
  workFromHome?: boolean;
  /** detected_extensions.schedule_type, e.g. "Full-time". */
  scheduleType?: string;
  via?: string;
  providerType?: AtsSourceId;
  query: string;
};

export type SerpApiCollectorResult = {
  listings: SerpApiListing[];
  rawListings: RawListing[];
  warnings: string[];
  stats: {
    queryCount: number;
    httpFailureCount: number;
    listingCount: number;
    durationMs: number;
  };
};

export async function collectSerpApiGoogleJobsListings(
  input: SerpApiCollectorInput,
): Promise<SerpApiCollectorResult> {
  const startedAt = Date.now();
  const warnings: string[] = [];
  const stats = {
    queryCount: 0,
    httpFailureCount: 0,
    listingCount: 0,
    durationMs: 0,
  };

  const apiKey = String(input.runtimeConfig.serpApiKey || "").trim();
  if (!apiKey) {
    input.log?.("discovery.run.serpapi_google_jobs_skipped", {
      reason: "missing_api_key",
    });
    stats.durationMs = Date.now() - startedAt;
    return { listings: [], rawListings: [], warnings, stats };
  }

  const queries = buildQueries(input.profile, {
    maxQueriesPerRun: input.maxQueriesPerRun ?? DEFAULT_MAX_QUERIES_PER_RUN,
    querySeed: input.querySeed,
  });
  if (queries.length === 0) {
    input.log?.("discovery.run.serpapi_google_jobs_skipped", {
      reason: "no_queries",
    });
    warnings.push("no_queries");
    stats.durationMs = Date.now() - startedAt;
    return { listings: [], rawListings: [], warnings, stats };
  }

  const fetchImpl = input.fetchImpl || globalThis.fetch;
  const timeoutMs = input.queryTimeoutMs ?? DEFAULT_QUERY_TIMEOUT_MS;
  const resultsPerQuery = input.resultsPerQuery ?? DEFAULT_RESULTS_PER_QUERY;

  const listingsByUrl = new Map<string, SerpApiListing>();
  const observeQuery = (state: "running" | "done") => {
    try {
      input.onQueryProgress?.({ state, done: stats.queryCount - (state === "running" ? 1 : 0), total: queries.length });
    } catch {
      // Progress observation cannot affect provider results.
    }
  };

  for (const query of queries) {
    stats.queryCount += 1;
    observeQuery("running");
    input.log?.("discovery.run.serpapi_google_jobs_query_started", {
      query,
      resultsPerQuery,
    });
    const queryStartedAt = Date.now();
    try {
      const jobs = await runSerpApiQuery({
        query,
        apiKey,
        fetchImpl,
        timeoutMs,
        resultsPerQuery,
      });
      let addedFromThisQuery = 0;
      for (const rawJob of jobs) {
        const listing = mapJobsResult(rawJob, query);
        if (!listing) continue;
        if (listingsByUrl.has(listing.url)) continue;
        listingsByUrl.set(listing.url, listing);
        addedFromThisQuery += 1;
      }
      input.log?.("discovery.run.serpapi_google_jobs_query_completed", {
        query,
        durationMs: Date.now() - queryStartedAt,
        fetchedCount: jobs.length,
        addedCount: addedFromThisQuery,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const code = extractHttpCode(message);
      const warning = code ? `http_${code}` : "query_failed";
      stats.httpFailureCount += 1;
      warnings.push(warning);
      input.log?.("discovery.run.serpapi_google_jobs_query_failed", {
        query,
        durationMs: Date.now() - queryStartedAt,
        warning,
        message,
      });
    } finally {
      observeQuery("done");
    }
  }

  const listings = [...listingsByUrl.values()];
  stats.listingCount = listings.length;
  stats.durationMs = Date.now() - startedAt;

  const rawListings = listings.map(toRawListing);

  input.log?.("discovery.run.serpapi_google_jobs_lane_completed", {
    queryCount: stats.queryCount,
    httpFailureCount: stats.httpFailureCount,
    listingCount: stats.listingCount,
    durationMs: stats.durationMs,
  });

  return { listings, rawListings, warnings, stats };
}

function buildQueries(
  profile: SerpApiCollectorInput["profile"],
  options: { maxQueriesPerRun: number; querySeed?: string },
): string[] {
  const maxQueries = Math.max(1, options.maxQueriesPerRun || DEFAULT_MAX_QUERIES_PER_RUN);
  const locationSuffix = buildLocationSuffix(profile);
  const includeKeywords = normalizeQueryKeywords(profile.includeKeywords || []);
  let groups = expandRoleGroups(profile.targetRoles || [], profile.seniority || "");
  if (groups.length === 0 && includeKeywords.length > 0) {
    groups = deriveRolesFromKeywords(includeKeywords).map((role) => [role]);
  }
  if (groups.length === 0) return [];
  // Stage 2a: one query list per target title (its own ladder first, then
  // its adjacent titles), rotated by the daily seed, then taken round-robin,
  // so every target title is searched every run. Before, the first title's
  // ladder filled every slot.
  const perRole: string[][] = [];
  let queries: string[] = [];
  const seen = new Set<string>();
  const pushQuery = (value: string) => {
    const query = String(value || "").trim();
    if (!query) return;
    const key = query.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    queries.push(query);
  };

  for (const group of groups) {
    queries = [];
    seen.clear();
    let ownCount = 0;
    for (const [roleIndex, role] of group.entries()) {
    if (roleIndex === 1) ownCount = queries.length;
    const broadenedRole = broadenRoleQuery(role);
    const keywordFocus = includeKeywords.slice(0, 2);
    const seniority = normalizeSeniority(profile.seniority || "");

    // Use directional-prompting query variation to generate lane-aware
    // alternative queries. The lane is inferred from the role title, and
    // variations add alternative phrasings relevant to Emilio's target lanes.
    const lane = inferQueryLane(role);
    const directionalVariations = buildQueryVariations(
      role,
      locationSuffix || "",
      profile.remotePolicy || "",
      lane,
    );
    // When location is present, add directional variations first — they
    // provide lane-aware alternative phrasings that complement the core
    // query set. When location is absent, skip directional variations so
    // the else branch's broadening ladder retains full query diversity.
    if (locationSuffix) {
      for (const variation of directionalVariations) {
        pushQuery(variation);
      }
    }

    if (locationSuffix) {
      pushQuery(`${role} ${locationSuffix}`);
      if (broadenedRole && broadenedRole.toLowerCase() !== role.toLowerCase()) {
        pushQuery(`${broadenedRole} ${locationSuffix}`);
      }
      for (const keyword of keywordFocus) {
        pushQuery(`${role} ${keyword} ${locationSuffix}`);
      }
      if (!locationLooksRemote(locationSuffix)) {
        pushQuery(`${role} remote`);
      }
      if (seniority && !roleHasLevel(role, seniority)) {
        pushQuery(`${seniority} ${role} ${locationSuffix}`);
      }
    } else {
      // No explicit geo intent often leads to sparse Google Jobs responses for
      // specific titles (for example, "Growth Marketing Manager"). Add a small
      // bounded broadening ladder so SerpApi can still return candidates when
      // Gemini is unavailable and this lane is the only discovery source.
      pushQuery(`${role} remote`);
      pushQuery(role);
      if (broadenedRole && broadenedRole.toLowerCase() !== role.toLowerCase()) {
        pushQuery(`${broadenedRole} remote`);
        pushQuery(broadenedRole);
      }
      pushQuery(`${role} United States`);
      for (const keyword of keywordFocus) {
        pushQuery(`${role} ${keyword} remote`);
        pushQuery(`${role} ${keyword}`);
      }
      if (seniority && !roleHasLevel(role, seniority)) {
        pushQuery(`${seniority} ${role} remote`);
      }
    }
    }
    if (group.length === 1) ownCount = queries.length;
    // The target title's own search leads, then the rest of its own ladder,
    // then adjacent titles, so adjacents never use up the target's
    // exact-title coverage (r1 B9, B22). Each part rotates by the daily seed.
    if (queries.length) {
      const own = queries.slice(0, ownCount);
      const adjacent = queries.slice(ownCount);
      const headKey = (locationSuffix ? `${group[0]} ${locationSuffix}` : `${group[0]} remote`).toLowerCase();
      const headIndex = Math.max(0, own.findIndex((query) => query.toLowerCase() === headKey));
      const ownRest = own.filter((_query, index) => index !== headIndex);
      perRole.push([
        ...(own.length ? [own[headIndex]] : []),
        ...applySeededQueryOrder(ownRest, options.querySeed),
        ...applySeededQueryOrder(adjacent, options.querySeed),
      ]);
    }
  }

  // More target titles than query slots: rotate which titles lead, so the
  // later ones are searched on other days instead of never.
  const groupOrder =
    perRole.length > maxQueries
      ? applySeededQueryOrder(perRole.map((_list, index) => String(index)), options.querySeed).map(Number)
      : perRole.map((_list, index) => index);
  // Round-robin across groups. A query already sent by an earlier group is
  // skipped and that group moves to its next query, so overlapping titles
  // ("Principal Software Engineer", "Software Engineer") each still send
  // their own query (r2 B9).
  const out: string[] = [];
  const sent = new Set<string>();
  const cursors = perRole.map(() => 0);
  while (out.length < maxQueries) {
    let added = false;
    for (const groupIndex of groupOrder) {
      if (out.length >= maxQueries) break;
      const list = perRole[groupIndex];
      while (cursors[groupIndex] < list.length && sent.has(list[cursors[groupIndex]].toLowerCase())) {
        cursors[groupIndex] += 1;
      }
      if (cursors[groupIndex] >= list.length) continue;
      const query = list[cursors[groupIndex]];
      cursors[groupIndex] += 1;
      sent.add(query.toLowerCase());
      out.push(query);
      added = true;
    }
    if (!added) break;
  }
  return out;
}

function broadenRoleQuery(role: string): string {
  const raw = String(role || "").trim();
  if (!raw) return "";
  const normalized = raw.toLowerCase();
  if (normalized.includes("growth marketing")) return "Marketing Manager";
  if (normalized.includes("performance marketing")) return "Marketing Manager";
  if (normalized.includes("product marketing")) return "Marketing Manager";
  if (normalized.includes("lifecycle marketing")) return "Marketing Manager";
  if (normalized.includes("digital marketing")) return "Marketing Manager";
  if (normalized.includes("product manager")) return "Product Manager";
  if (normalized.includes("program manager")) return "Program Manager";
  if (normalized.includes("customer success")) return "Customer Success Manager";
  if (normalized.includes("software engineer")) return "Software Engineer";
  if (normalized.includes("data scientist")) return "Data Scientist";
  if (normalized.includes("data analyst")) return "Data Analyst";
  const stripped = raw
    .replace(
      /\b(senior|sr\.?|staff|principal|lead|junior|jr\.?|associate|global|strategic)\b/gi,
      " ",
    )
    .replace(/\s+/g, " ")
    .trim();
  return stripped || raw;
}

function buildLocationSuffix(
  profile: SerpApiCollectorInput["profile"],
): string {
  const remote = String(profile.remotePolicy || "").toLowerCase();
  if (remote === "remote") return "remote";
  const locations = (profile.locations || [])
    .map((loc) => String(loc || "").trim())
    .filter(Boolean);
  if (locations.length === 0) return "";
  if (locations.length === 1) return locations[0];
  return locations.join(" OR ");
}

/** Director, head, VP or C-level: adjacent titles stay at that level. */
function isLeadershipSeniority(seniority: string): boolean {
  return /\b(director|head|vp|vice president|chief|c[-_ ]?level)\b/i.test(String(seniority || ""));
}

const LEADERSHIP_GROWTH_ADJACENTS = [
  "Head of Growth",
  "Director of Performance Marketing",
  "Director of Growth Marketing",
  "Director of Demand Generation",
  "Director of User Acquisition",
];

/**
 * One group per target title: the title, then adjacent titles not already
 * covered. Stage 2a: for a director/head/VP profile the growth adjacents
 * stay at that level (before, a director was searched as "Growth Marketing
 * Manager").
 */
export function expandRoleGroups(inputRoles: string[], seniority = ""): string[][] {
  const roles = inputRoles.map((value) => String(value || "").trim()).filter(Boolean);
  const claimed = new Set(roles.map((role) => role.toLowerCase()));
  return roles.map((role) => {
    const group = [role];
    for (const adjacent of expandRoleCandidates([role], seniority).slice(1)) {
      const key = adjacent.toLowerCase();
      if (claimed.has(key)) continue;
      claimed.add(key);
      group.push(adjacent);
    }
    return group;
  });
}

/**
 * The user's own target titles first, then adjacent titles (flat).
 */
export function expandRoleCandidates(inputRoles: string[], seniority = ""): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const push = (value: string) => {
    const next = String(value || "").trim();
    if (!next) return;
    const key = next.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    out.push(next);
  };
  const roles = inputRoles.map((value) => String(value || "").trim()).filter(Boolean);
  for (const role of roles) push(role);
  const leadership =
    isLeadershipSeniority(seniority) || roles.some((role) => isLeadershipSeniority(role));
  for (const role of roles) {
    // "Real-Estate", "M & A", "FP&A" read like their plain spellings (verify B10).
    const normalized = role.toLowerCase().replace(/[-_/]+/g, " ").replace(/\s*&\s*/g, "&").replace(/\s+/g, " ");
    if (leadership && /\bgrowth\b|performance marketing|demand gen|(user|customer|paid|growth|digital|app) acquisition|paid (social|search|media)/.test(normalized) && !/talent|recruit|merger|m&a\b|fp&a\b|corporate development|equity|investor|investments?|capital|venture|fund|private markets|finance|financial|accounting|real estate/.test(normalized)) {
      for (const adjacent of LEADERSHIP_GROWTH_ADJACENTS) push(adjacent);
      continue;
    }
    if (normalized.includes("growth marketing")) {
      push("Performance Marketing Manager");
      push("Demand Generation Manager");
      push("Lifecycle Marketing Manager");
    } else if (normalized.includes("performance marketing")) {
      push("Growth Marketing Manager");
      push("Demand Generation Manager");
    } else if (normalized.includes("product marketing")) {
      push("Growth Marketing Manager");
    } else if (normalized.includes("product manager")) {
      push("Technical Product Manager");
      push("Group Product Manager");
    } else if (normalized.includes("software engineer")) {
      push("Backend Engineer");
      push("Platform Engineer");
    } else if (normalized.includes("data scientist")) {
      push("Machine Learning Engineer");
      push("Data Engineer");
    }
  }
  return out;
}

function deriveRolesFromKeywords(keywords: string[]): string[] {
  const lower = keywords.map((value) => value.toLowerCase());
  const out: string[] = [];
  const push = (value: string) => {
    if (!value) return;
    if (out.some((entry) => entry.toLowerCase() === value.toLowerCase())) return;
    out.push(value);
  };
  if (lower.some((value) => value.includes("marketing"))) {
    push("Marketing Manager");
  }
  if (lower.some((value) => value.includes("product"))) {
    push("Product Manager");
  }
  if (lower.some((value) => value.includes("engineer") || value.includes("platform"))) {
    push("Software Engineer");
  }
  if (lower.some((value) => value.includes("data"))) {
    push("Data Analyst");
  }
  if (lower.some((value) => value.includes("sales"))) {
    push("Sales Manager");
  }
  if (lower.some((value) => value.includes("design"))) {
    push("Product Designer");
  }
  return out;
}

function normalizeQueryKeywords(values: string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of values || []) {
    const segments = String(raw || "")
      .split(/[,\n;]+/)
      .map((entry) => entry.trim())
      .filter(Boolean);
    for (const segment of segments) {
      const key = segment.toLowerCase();
      if (
        key.length < 3 &&
        !["ai", "ml", "ui", "ux"].includes(key)
      ) {
        continue;
      }
      if (isStopwordKeyword(key)) continue;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(segment);
      if (out.length >= 8) return out;
    }
  }
  return out;
}

function isStopwordKeyword(keyword: string): boolean {
  return [
    "the",
    "and",
    "for",
    "with",
    "from",
    "team",
    "role",
    "jobs",
    "job",
    "manager",
    "senior",
    "staff",
  ].includes(keyword);
}

/**
 * True when the title already names a level, so no seniority word is
 * prefixed ("Director VP of Talent Acquisition", "Senior Head of Growth").
 */
function roleHasLevel(role: string, seniority: string): boolean {
  const lower = role.toLowerCase();
  return (
    lower.includes(seniority.toLowerCase()) ||
    /\b(vp|vice president|head|chief|director|senior|sr|principal|staff|lead|svp|evp)\b/.test(lower)
  );
}

function normalizeSeniority(input: string): string {
  const value = String(input || "").trim().toLowerCase();
  if (!value) return "";
  if (value.includes("principal")) return "Principal";
  if (value.includes("staff")) return "Staff";
  if (value.includes("senior") || value === "sr") return "Senior";
  if (value.includes("director")) return "Director";
  if (value.includes("lead")) return "Lead";
  if (value.includes("junior") || value.includes("entry")) return "Junior";
  return "";
}

function locationLooksRemote(locationSuffix: string): boolean {
  return /\bremote\b/i.test(String(locationSuffix || ""));
}

function applySeededQueryOrder(queries: string[], seed?: string): string[] {
  if (!seed || queries.length <= 1) return queries.slice();
  const value = String(seed || "").trim();
  if (!value) return queries.slice();
  let hash = 0;
  for (let i = 0; i < value.length; i += 1) {
    hash = (hash * 31 + value.charCodeAt(i)) >>> 0;
  }
  const offset = hash % queries.length;
  if (offset === 0) return queries.slice();
  return [...queries.slice(offset), ...queries.slice(0, offset)];
}

type SerpApiJobsResult = {
  title?: unknown;
  company_name?: unknown;
  location?: unknown;
  description?: unknown;
  via?: unknown;
  job_id?: unknown;
  share_link?: unknown;
  related_links?: unknown;
  apply_options?: unknown;
  detected_extensions?: unknown;
  extensions?: unknown;
};

async function runSerpApiQuery(input: {
  query: string;
  apiKey: string;
  fetchImpl: FetchImpl;
  timeoutMs: number;
  resultsPerQuery: number;
}): Promise<SerpApiJobsResult[]> {
  const url = new URL(SERPAPI_ENDPOINT);
  url.searchParams.set("engine", "google_jobs");
  url.searchParams.set("q", input.query);
  url.searchParams.set("hl", "en");
  url.searchParams.set("google_domain", "google.com");
  url.searchParams.set("num", String(input.resultsPerQuery));
  // api_key goes on last so it doesn't end up logged if a caller stringifies
  // the URL before us. We never log the full URL anyway — only the query.
  url.searchParams.set("api_key", input.apiKey);

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), input.timeoutMs);
  try {
    const response = await input.fetchImpl(url.toString(), {
      method: "GET",
      signal: controller.signal,
    });
    if (!response.ok) {
      throw new Error(`SerpApi HTTP ${response.status}`);
    }
    const body = (await response.json()) as Record<string, unknown>;
    const jobs = body.jobs_results;
    if (!Array.isArray(jobs)) return [];
    return jobs as SerpApiJobsResult[];
  } finally {
    clearTimeout(timer);
  }
}

function mapJobsResult(
  raw: SerpApiJobsResult,
  query: string,
): SerpApiListing | null {
  const title = typeof raw.title === "string" ? raw.title.trim() : "";
  const company =
    typeof raw.company_name === "string" ? raw.company_name.trim() : "";
  if (!title || !company) return null;

  const url = resolveApplyUrl(raw);
  if (!url) return null;

  const location =
    typeof raw.location === "string" ? raw.location.trim() : "";
  const description =
    typeof raw.description === "string" ? raw.description.trim() : "";
  const via = typeof raw.via === "string" ? raw.via.trim() : undefined;
  const postedAt = extractPostedAt(raw);
  const providerType = inferProviderType(via, url);
  const detected =
    raw.detected_extensions && typeof raw.detected_extensions === "object"
      ? (raw.detected_extensions as Record<string, unknown>)
      : {};
  const salary =
    typeof detected.salary === "string" ? detected.salary.trim() : "";
  const scheduleType =
    typeof detected.schedule_type === "string" ? detected.schedule_type.trim() : "";

  return {
    url,
    title,
    company,
    location,
    description,
    via,
    postedAt,
    ...(salary ? { salary } : {}),
    ...(detected.work_from_home === true ? { workFromHome: true } : {}),
    ...(scheduleType ? { scheduleType } : {}),
    providerType,
    query,
  };
}

function resolveApplyUrl(raw: SerpApiJobsResult): string {
  // Collect candidate URLs from apply_options, related_links, share_link in
  // a single array, then re-rank. SerpApi's apply_options often puts an
  // aggregator (LinkedIn / Indeed / Glassdoor) as entry 0 and the actual
  // ATS link as entry 1+. Aggregators block the local Cheerio scraper with
  // HTTP 403, so the downstream "load posting details" UI fails. Ranking
  // direct ATS hosts first, company careers pages second, and known
  // aggregators last fixes the dominant enrichment-403 failure mode.
  const candidates: string[] = [];
  const applyOptions = Array.isArray(raw.apply_options) ? raw.apply_options : [];
  for (const option of applyOptions) {
    if (option && typeof option === "object") {
      const link = (option as Record<string, unknown>).link;
      if (typeof link === "string" && link.startsWith("http")) {
        candidates.push(link);
      }
    }
  }
  const relatedLinks = Array.isArray(raw.related_links) ? raw.related_links : [];
  for (const link of relatedLinks) {
    if (link && typeof link === "object") {
      const href = (link as Record<string, unknown>).link;
      if (typeof href === "string" && href.startsWith("http")) {
        candidates.push(href);
      }
    }
  }
  if (typeof raw.share_link === "string" && raw.share_link.startsWith("http")) {
    candidates.push(raw.share_link);
  }
  if (candidates.length === 0) return "";
  // Pick the one with the lowest priority number (best).
  const ranked = candidates
    .map((url) => ({ url, priority: applyUrlPriority(url) }))
    .sort((a, b) => a.priority - b.priority);
  return ranked[0].url;
}

function applyUrlPriority(url: string): number {
  let host = "";
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return 99;
  }
  // Known ATS hosts from our shared inference table — reuse the same regexes
  // we already use for providerType so there's one source of truth.
  for (const signature of ATS_HOST_SIGNATURES) {
    if (signature.match.test(host)) return 10;
  }
  for (const signature of AGGREGATOR_HOST_SIGNATURES) {
    if (signature.match.test(host)) return 90;
  }
  // Generic HTTPS (likely a company careers page). Preferred over aggregators,
  // worse than a known ATS slug.
  return 50;
}

function extractPostedAt(raw: SerpApiJobsResult): string | undefined {
  const detected = raw.detected_extensions;
  if (detected && typeof detected === "object") {
    const posted = (detected as Record<string, unknown>).posted_at;
    if (typeof posted === "string" && posted.trim()) return posted.trim();
  }
  const extensions = Array.isArray(raw.extensions) ? raw.extensions : [];
  for (const ext of extensions) {
    if (typeof ext === "string" && /ago|day|hour|week|month/i.test(ext)) {
      return ext;
    }
  }
  return undefined;
}

function inferProviderType(
  _via: string | undefined,
  applyUrl: string,
): AtsSourceId | undefined {
  // Hostname only: the anchored ATS signatures match real board domains, and
  // the free-text `via` field ("via Clever", "via Greenhouse") is not ground
  // truth for where the apply URL actually points.
  let host = "";
  try {
    host = new URL(applyUrl).hostname.toLowerCase();
  } catch {
    return undefined;
  }
  for (const signature of ATS_HOST_SIGNATURES) {
    if (signature.match.test(host)) {
      if ((ATS_SOURCE_IDS as readonly string[]).includes(signature.provider)) {
        return signature.provider;
      }
    }
  }
  return undefined;
}

function extractHttpCode(message: string): string | null {
  const match = message.match(/HTTP\s+(\d{3})/i);
  return match ? match[1] : null;
}

export function toRawListing(listing: SerpApiListing): RawListing {
  return {
    sourceId: SERPAPI_GOOGLE_JOBS_SOURCE_ID,
    sourceLabel: SERPAPI_GOOGLE_JOBS_SOURCE_LABEL,
    title: listing.title,
    company: listing.company,
    location: listing.location || undefined,
    url: listing.url,
    canonicalUrl: listing.url,
    finalUrl: listing.url,
    descriptionText: listing.description || undefined,
    ...(listing.salary ? { compensationText: listing.salary } : {}),
    // Google's own work-from-home flag outranks text inference for Work Mode (Z).
    ...(listing.workFromHome ? { remoteBucket: "remote" as const } : {}),
    ...(listing.scheduleType ? { tags: [listing.scheduleType] } : {}),
    providerType: listing.providerType,
    sourceLane: "grounded_web",
    metadata: {
      serpapiQuery: listing.query,
      serpapiVia: listing.via,
      serpapiPostedAt: listing.postedAt,
    },
  };
}
