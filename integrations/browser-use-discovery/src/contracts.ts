export const DISCOVERY_WEBHOOK_EVENT = "command-center.discovery";
export const DISCOVERY_WEBHOOK_SCHEMA_VERSION = 1;
export const DEFAULT_PIPELINE_SHEET_NAME = "Pipeline";
export const DEFAULT_BLACKLIST_SHEET_NAME = "Blacklist";
export const DISCOVERY_RUNS_SHEET_NAME = "DiscoveryRuns";
export const DISCOVERY_RUNS_HEADER_ROW = [
  "Run At",
  "Trigger",
  "Status",
  "Duration (s)",
  "Companies Seen",
  "Leads New",
  "Leads Updated",
  "Source",
  "Variation Key",
  "Error",
  "Run ID",
] as const;
export const DEFAULT_STATUS = "New";
export const PIPELINE_DEDUPE_COLUMN = "E";
export const PIPELINE_DEDUPE_HEADER = "Link";
export const ATS_SOURCE_IDS = [
  "greenhouse",
  "lever",
  "ashby",
  "smartrecruiters",
  "workday",
  "icims",
  "jobvite",
  "taleo",
  "successfactors",
  "workable",
  "breezy",
  "recruitee",
  "teamtailor",
  "personio",
] as const;
export const HINT_SOURCE_IDS = [
  "linkedin",
  "glassdoor",
  "indeed",
  "monster",
  "ziprecruiter",
  "careerbuilder",
  "simplyhired",
  "builtin",
  "wellfound",
  "otta",
  "google_jobs",
] as const;
export const SUPPORTED_SOURCE_IDS = [
  ...ATS_SOURCE_IDS,
  "grounded_web",
  "serpapi_google_jobs",
] as const;
export const DEFAULT_ENABLED_SOURCE_IDS = [
  ...ATS_SOURCE_IDS,
  "grounded_web",
  "serpapi_google_jobs",
] as const;
export const SOURCE_PRESET_VALUES = [
  "browser_only",
  "ats_only",
  "browser_plus_ats",
] as const;
export const PIPELINE_HEADER_ROW = [
  "Date Found",
  "Title",
  "Company",
  "Location",
  "Link",
  "Source",
  "Salary",
  "Fit Score",
  "Priority",
  "Tags",
  "Fit Assessment",
  "Contact",
  "Status",
  "Applied Date",
  "Notes",
  "Follow-up Date",
  "Talking Points",
  "Last contact",
  "Did they reply?",
  "Logo URL",
  // Appended so existing sheet layouts shift by zero columns. 0–10 AI match
  // score from the job-matcher's overallScore, letting users sort/filter in-
  // sheet rather than having the matcher silently drop marginal jobs.
  "Search Match",
  "Favorite",
  "Dismissed At",
  // Extension column for the JHOS approval guard (Gate 1). Emilio must set
  // this to "Approved" in the Pipeline before an agent may proceed to apply.
  // Workers read this field to determine whether an apply flow may advance.
  "Approval Status",
  // Comma-separated, de-duplicated list of user-locked field ids drawn from
  // {title,company,location,salary}. Written by the dashboard when a user edits
  // an identity field so re-discovery preserves it. Empty/absent => no lock =>
  // discovery overwrites identity fields exactly as before.
  "Edit Lock",
  "Work Mode",
  // HOLES R7/R16/R3: score provenance, last sighting, and the duplicate flag.
  "Scorer",
  "Last Seen",
  "Possible Duplicate",
] as const;

export type SupportedSourceId = (typeof SUPPORTED_SOURCE_IDS)[number];
export type AtsSourceId = (typeof ATS_SOURCE_IDS)[number];
export type HintSourceId = (typeof HINT_SOURCE_IDS)[number];
export type SourcePreset = (typeof SOURCE_PRESET_VALUES)[number];
export type DiscoverySourceLane =
  | "ats_provider"
  | "company_surface"
  | "hint_resolution"
  | "grounded_web";
export type CareerSurfaceType =
  | "provider_board"
  | "employer_careers"
  | "employer_jobs"
  | "job_posting"
  | "hint_candidate";
export type CareerSurfaceVerifiedStatus =
  | "verified"
  | "suspect"
  | "dead"
  | "pending";
export type RemoteBucket =
  | "remote"
  | "hybrid"
  | "onsite"
  | "unknown";

/**
 * UltraPlan control-plane tuning flags.
 * Each flag can be independently toggled to enable/disable specific agentic behaviors.
 */
export type UltraPlanTuning = {
  /** Enable multi-query fan-out from role/keyword/location modifiers. */
  multiQueryEnabled?: boolean;
  /** Enable deterministic retry broadening ladder on zero-candidate focused queries. */
  retryBroadeningEnabled?: boolean;
  /** Enable bounded parallel company processing with failure isolation. */
  parallelCompanyProcessingEnabled?: boolean;
};

/**
 * Grounded search tunable parameters.
 * These control results/pages/runtime/token budgets for the grounded_web source.
 */
export type GroundedSearchTuning = {
  /** Maximum candidate links to return from grounded search per company. */
  maxResultsPerCompany?: number;
  /** Maximum pages to visit per company for job extraction. */
  maxPagesPerCompany?: number;
  /** Maximum runtime in milliseconds for a single grounded search operation. */
  maxRuntimeMs?: number;
  /** Maximum tokens to spend per grounded search query. */
  maxTokensPerQuery?: number;
  /**
   * Maximum number of focused sub-queries to generate from modifiers for
   * multi-query fan-out. Only applies when ultraPlanTuning.multiQueryEnabled is true.
   */
  multiQueryCap?: number;
  /**
   * Per-request timeout (milliseconds) applied to every outbound Gemini call
   * inside grounded search — Call 1 (executeGroundedSearchRequest), Call 2
   * (structureGroundedCandidatesViaSchema), and Call 1.5
   * (extractUrlsFromProseViaSchema). Composes with any caller-provided
   * AbortSignal. Defaults to 30_000 ms when omitted.
   */
  requestTimeoutMs?: number;
};

export type DiscoveryProfileSnapshot = {
  snapshotVersion: 1;
  profileHash: string;
  targetRoles?: string[];
  locations?: string[];
  remotePolicy?: string;
  seniority?: string;
  keywordsInclude?: string[];
  keywordsExclude?: string[];
  resumeTextLength?: number;
  resumeUpdatedAt?: string;
  preferences?: {
    tone?: string;
    defaultMaxWords?: number;
    industriesToEmphasize?: string[];
    wordsToAvoid?: string[];
    voiceNotesLength?: number;
  };
  schedule?: {
    local?: { enabled?: boolean; hour?: number; minute?: number };
    github?: { enabled?: boolean; hour?: number; minute?: number };
  };
};

export type DiscoverySearchPlan = {
  planVersion: 1;
  generatedAt: string;
  trigger?: string;
  seed: string;
  rotationKey?: string;
  rotationIndex?: number;
  profileHash?: string;
  selected?: {
    role?: string;
    adjacentTitle?: string;
    skill?: string;
    industry?: string;
    location?: string;
    seniority?: string;
    companyType?: string;
    sourceLane?: string;
  };
  facets?: {
    roles?: string[];
    adjacentTitles?: string[];
    skills?: string[];
    industries?: string[];
    locations?: string[];
    seniority?: string[];
    companyTypes?: string[];
    sourceLanes?: string[];
  };
  query?: {
    targetRoles?: string;
    locations?: string;
    remotePolicy?: string;
    seniority?: string;
    keywordsInclude?: string;
    keywordsExclude?: string;
    sourcePreset?: SourcePreset | "";
  };
};

export type DiscoveryProfile = {
  sourcePreset?: SourcePreset;
  targetRoles?: string;
  locations?: string;
  remotePolicy?: string;
  seniority?: string;
  keywordsInclude?: string;
  keywordsExclude?: string;
  maxLeadsPerRun?: string;
  /**
   * Per-run grounded-web opt-out. When false, effective-source resolution
   * must exclude `grounded_web` even if the preset/enabledSources would
   * otherwise include it.
   */
  groundedWebEnabled?: boolean;
  /** UltraPlan agentic behavior tuning flags. */
  ultraPlanTuning?: UltraPlanTuning;
  /** Grounded search tunable parameters. */
  groundedSearchTuning?: GroundedSearchTuning;
  /** Non-secret browser-side snapshot used to prove which current profile powered the run. */
  profileSnapshot?: DiscoveryProfileSnapshot;
  /** Deterministic query/facet bundle used to rotate daily discovery runs. */
  searchPlan?: DiscoverySearchPlan;
};

export type DiscoveryIntent = {
  intentKey: string;
  targetRoles: string[];
  includeKeywords: string[];
  excludeKeywords: string[];
  locations: string[];
  remotePolicy: string;
  seniority: string;
  sourcePreset: SourcePreset;
};

/**
 * Shared effective intent used by the dashboard guard, payload builder,
 * query plan, and worker parser. Additive contract revision 1.
 */
export type EffectiveDiscoveryIntent = {
  intentContractVersion: 1;
  blank: boolean;
  reason?: string;
  targetRoles: string[];
  includeKeywords: string[];
  excludeKeywords: string[];
  locations: string[];
  remotePolicy: string;
  seniority: string;
  sourcePreset: string;
  groundedWebEnabled: boolean | null;
};

export type AllowlistResolutionMode =
  | "unrestricted_default"
  | "restricted"
  | "blocked_unresolved"
  | "explicit_unrestricted";

export type AllowlistResolution = {
  mode: AllowlistResolutionMode;
  matched: string[];
  unknown: string[];
};

export type DiscoveryWebhookRequestV1 = {
  event: typeof DISCOVERY_WEBHOOK_EVENT;
  schemaVersion: typeof DISCOVERY_WEBHOOK_SCHEMA_VERSION;
  sheetId: string;
  variationKey: string;
  requestedAt: string;
  discoveryProfile?: DiscoveryProfile;
  /**
   * Optional Google OAuth access token sent by the dashboard for *this run
   * only*. Lets a signed-in user trigger discovery without needing the worker
   * to hold a long-lived service account or OAuth refresh token. Takes
   * precedence over every credential in the worker's runtime env. The worker
   * MUST strip this field before persisting the request to the run-status
   * store so the secret never lands in SQLite.
   */
  googleAccessToken?: string;
  /**
   * Who/what initiated this run. Recorded in column B of the DiscoveryRuns
   * sheet tab. Omit for UI-initiated runs (the worker defaults to "manual").
   * See docs/INTERFACE-DISCOVERY-RUNS.md §2.
   */
  trigger?: DiscoveryRunTrigger;
  /**
   * Webhook v1.1 (BEAUDIT A20): optional client idempotency key, stamped once
   * per user action. When present the runId is derived from sheetId + this
   * key, so a retried or double-sent request resolves to the original run.
   */
  idempotencyKey?: string;
  /**
   * Optional allowlist of company names/domains/keys to restrict discovery to.
   * Empty or missing means no company restriction (broad discovery).
   * Strings are trimmed by the worker; entries cap at 500.
   */
  companyAllowlist?: string[];
  /**
   * Optional blocklist of company names/domains/keys to suppress from results.
   * Empty or missing means no blocklist. Entries cap at 50.
   */
  companyBlocklist?: string[];
  /**
   * Optional UserProfile sent by the dashboard's discovery pane after merging
   * the user's master fit profile with any per-run overrides. When present,
   * the worker prefers this profile over the disk-loaded one for the duration
   * of this run only. Validated via ajv before acceptance — invalid payloads
   * are ignored with a warning and the run falls back to the disk profile.
   * See docs/SCORING-CONTRACT.md §8.
   */
  mergedUserProfile?: import("./contracts/user-profile.ts").UserProfile;
  /**
   * Optional. When true AND a per-run companyAllowlist matches zero catalog
   * entries, the run may fall back to unrestricted stored-company search.
   * If the stored active company list and history are empty, that fallback
   * seeds this run from the requested allowlist names (ephemeral; not
   * persisted). Omitted/false fails closed (`blocked_unresolved`) instead
   * of silently broadening.
   */
  allowUnrestrictedFallback?: boolean;
};

/**
 * Feature B / Layer 5 — profile-driven company discovery.
 *
 * Shape of a user's job-seeking profile after extraction from resume text
 * or a form submission. Used as input to `discoverCompaniesForProfile`.
 */
export type CandidateProfile = {
  targetRoles: string[];
  skills: string[];
  seniority: string;
  yearsOfExperience?: number;
  locations: string[];
  remotePolicy?: "remote" | "hybrid" | "onsite";
  industries?: string[];
};

/**
 * Raw form input a client can POST to the discovery-profile endpoint.
 * All fields are strings (or a number for yearsOfExperience) so the endpoint
 * is tolerant of HTML-form submissions; extraction normalizes into
 * CandidateProfile.
 */
export type ProfileFormInput = {
  targetRoles?: string;
  skills?: string;
  seniority?: string;
  yearsOfExperience?: number | string;
  locations?: string;
  remotePolicy?: string;
  industries?: string;
};

export const DISCOVERY_PROFILE_EVENT = "discovery.profile.request" as const;
export const DISCOVERY_PROFILE_SCHEMA_VERSION = 1 as const;
export const INGEST_URL_EVENT = "ingest.url.request" as const;
export const INGEST_URL_SCHEMA_VERSION = 1 as const;

/**
 * Label stored in column B of the DiscoveryRuns sheet tab. Identifies who or
 * what initiated a given discovery run. See docs/INTERFACE-DISCOVERY-RUNS.md §2.
 */
export const DISCOVERY_RUN_TRIGGERS = [
  "manual",
  "scheduled-browser",
  "scheduled-local",
  "scheduled-github",
  "scheduled-cloudflare",
  "scheduled-appsscript",
  "cli",
  // HOLES HUNT: a saved hunt run now (`hunt`) or by the in-worker scheduler
  // (`scheduled-hunt`). See docs/INTERFACE-HUNTS.md §4.3.
  "hunt",
  "scheduled-hunt",
] as const;

export type DiscoveryRunTrigger = (typeof DISCOVERY_RUN_TRIGGERS)[number];

export type DiscoveryRunStatusCell = "success" | "partial" | "failure";

/**
 * One row's worth of data for the DiscoveryRuns sheet tab. Column order matches
 * DISCOVERY_RUNS_HEADER_ROW.
 */
export type DiscoveryRunLogRow = {
  /** Joins a Sheet history row to its durable worker status, when available. */
  runId?: string;
  /** ISO-8601 UTC completion timestamp. */
  runAt: string;
  trigger: DiscoveryRunTrigger;
  status: DiscoveryRunStatusCell;
  /** Integer seconds, whole-run duration. */
  durationS: number;
  companiesSeen: number;
  /** Distinct new rows appended to Pipeline this run. */
  leadsWritten: number;
  /** Existing Pipeline rows updated this run. */
  leadsUpdated: number;
  /** Free-form worker identity (e.g. "worker@v0.4.1"). */
  source: string;
  /** Existing concept from DiscoveryWebhookRequestV1.variationKey; blank when not applicable. */
  variationKey: string;
  /** Blank when status=success. Truncated to <= 200 chars by the writer. */
  error: string;
};

export type WorkerScheduleMode = "browser" | "local" | "github";

export interface WorkerScheduleConfig {
  enabled: boolean;
  /** Legacy; retained so old worker-config.json files still parse. */
  cron?: string;
  /** Local hour of day (0-23). Source of truth for the UI time picker. */
  hour?: number;
  /** Local minute of hour (0-59). */
  minute?: number;
  /** Which daily-refresh tier the user picked in Settings -> Schedule. */
  mode?: WorkerScheduleMode;
  /** ISO timestamp written by local installer scripts. */
  installedAt?: string;
}

export type DiscoveryProfileRequestV1 = {
  event: typeof DISCOVERY_PROFILE_EVENT;
  schemaVersion: typeof DISCOVERY_PROFILE_SCHEMA_VERSION;
  /**
   * Raw resume text (PDF/DOCX already extracted client-side via resume-ingest).
   * Ephemeral when mode is undefined; persisted to worker-config.json when
   * persist is true so a daily refresh can replay it.
   */
  resumeText?: string;
  /** Structured form input. At least one of resumeText or form must be non-blank. */
  form?: ProfileFormInput;
  /** If true, write the returned companies into worker-config.json. */
  persist?: boolean;
  /** Target sheet for persistence; falls back to configured default when omitted. */
  sheetId?: string;
  /**
   * Request mode. Default ("manual") treats resumeText/form as the input.
   * "refresh" ignores those fields, loads the stored candidateProfile from
   * worker-config, re-runs discovery, dedupes against negativeCompanyKeys
   * plus previously-seen companies, and persists the new company list. Used
   * by the Cloudflare Cron Trigger.
   * "skip_company" adds companyKey(s) to the negative list and returns the
   * current config without running Gemini.
   * "unskip_company" removes companyKey(s) from the negative list and
   * re-promotes any matching entries from companyHistory back into
   * companies (dedup on companyKey). No Gemini call.
   * "list_companies" returns a read-only snapshot of the active,
   * skipped, and history company targets from stored worker-config so
   * the dashboard's Companies panel can render without re-discovering.
   * "status" short-circuits before any Gemini call; returns a snapshot of
   * the stored profile, negative list length, and last refresh timestamp
   * for the dashboard's daily-refresh status panel.
   * "schedule-save" writes the user's chosen schedule fields.
   * "schedule-status" returns saved schedule fields plus local installer
   * breadcrumb status.
   */
  mode?:
    | "manual"
    | "refresh"
    | "skip_company"
    | "unskip_company"
    | "list_companies"
    | "status"
    | "schedule-save"
    | "schedule-status";
  /** For mode="skip_company": CompanyTarget.companyKey values to blacklist. */
  skipCompanyKeys?: string[];
  /** For mode="unskip_company": CompanyTarget.companyKey values to restore. */
  unskipCompanyKeys?: string[];
  /** For mode="schedule-save": schedule fields to persist. */
  schedule?: {
    enabled?: boolean;
    hour?: number;
    minute?: number;
    mode?: WorkerScheduleMode;
  };
  /**
   * Who/what initiated this run. Recorded in column B of the DiscoveryRuns
   * sheet tab. Omit for UI-initiated runs (the worker defaults to "manual"
   * when mode="manual" and "cli" when mode="refresh"). See
   * docs/INTERFACE-DISCOVERY-RUNS.md §2.
   */
  trigger?: DiscoveryRunTrigger;
};

export type IngestUrlRequestV1 = {
  event: typeof INGEST_URL_EVENT;
  schemaVersion: typeof INGEST_URL_SCHEMA_VERSION;
  url: string;
  sheetId?: string;
  /**
   * When true, the worker returns an accepted_async ack and exposes the final
   * ingest response on the returned run-status path. This keeps long Browser
   * Use extraction out of the browser POST timeout path.
   */
  async?: boolean;
  /**
   * Optional short-lived OAuth access token supplied by the browser dashboard.
   * Lets a local worker write to the same user-owned Sheet without requiring
   * persistent worker credentials. Never persist or log this value.
   */
  googleAccessToken?: string;
  manual?: {
    title: string;
    company: string;
    location?: string;
    description?: string;
    fitScore?: number;
  };
};

export type IngestUrlResponseV1 =
  | {
      ok: true;
      kind: "accepted_async";
      runId: string;
      message: string;
      statusPath: string;
      pollAfterMs: number;
    }
  | {
      ok: true;
      // "url_only" is retained for backward-compatible older workers; current
      // Add URL handling rejects placeholder-only extracts before writing.
      strategy:
        | "ats_api"
        | "gemini_url_context"
        | "jsonld"
        | "cheerio_dom"
        | "manual_fill"
        | "url_only"
        | "browser_use_cloud";
      lead: NormalizedLead;
      appended: boolean;
      rowNumber?: number;
    }
  | {
      ok: false;
      reason: "invalid_url";
      message: string;
    }
  | {
      ok: false;
      reason: "private_network";
      message: string;
    }
  | {
      ok: false;
      reason: "blocked_aggregator";
      host: string;
      message: string;
    }
  | {
      ok: false;
      reason: "scrape_failed";
      httpStatus?: number;
      message: string;
      hint: string;
    }
  | {
      ok: false;
      reason: "low_quality_extraction";
      message: string;
      hint: string;
    }
  | {
      ok: false;
      reason: "duplicate";
      rowNumber: number;
      message: string;
    }
  | {
      ok: false;
      reason: "worker_error";
      message: string;
    }
  | {
      // BEAUDIT A3: answered with HTTP 409 before any extraction runs.
      ok: false;
      reason: "sheets_credential_missing";
      message: string;
      detail?: string;
      remediation?: string;
    };

export type DiscoveryProfileStatusV1 = {
  hasStoredProfile: boolean;
  resumeTextLength: number;
  formFieldCount: number;
  profileUpdatedAt: string | null;
  companyCount: number;
  negativeCompanyCount: number;
  historyCompanyCount: number;
  lastRefreshAt: string | null;
  lastRefreshSource: "manual" | "refresh" | null;
};

export type DiscoveryProfileScheduleResponseV1 = {
  enabled: boolean;
  hour?: number;
  minute?: number;
  mode?: WorkerScheduleMode;
  installedAt?: string | null;
};

export type ScheduleInstalledArtifactV1 = {
  platform: string;
  path: string;
};

export type DiscoveryProfileResponseV1 =
  | {
      ok: true;
      profile: CandidateProfile;
      companies: CompanyTarget[];
      historyCompanies?: CompanyTarget[];
      persisted: boolean;
      fallback?: {
        reason: "profile_extraction_failed" | "company_discovery_failed";
        message: string;
      };
    }
  | {
      ok: true;
      status: DiscoveryProfileStatusV1;
    }
  | {
      ok: true;
      schedule: DiscoveryProfileScheduleResponseV1;
      installed?: boolean;
      installedArtifact?: ScheduleInstalledArtifactV1 | null;
    }
  | {
      ok: false;
      message: string;
      detail?: string;
    };

export type NormalizedLeadPriority = "🔥" | "⚡" | "—" | "↓" | "";

export type NormalizedLead = {
  sourceId: string;
  sourceLabel: string;
  title: string;
  company: string;
  location: string;
  url: string;
  compensationText: string;
  fitScore: number | null;
  /**
   * HOLES R7: which scorer produced fitScore, written to the Scorer column
   * (AA): "llm:<model>" or "heuristic". Absent for placeholder scores.
   */
  scorer?: string;
  /**
   * 0–10 score from the Gemini job-matcher's overallScore (0–1 multiplied by
   * 10 and rounded). Distinct from profile-aware fitScore. Populated only by finalizeMatchDecision in
   * run-discovery.ts when a matcher decision is available; null when the run
   * skipped the AI matcher.
   */
  matchScore: number | null;
  favorite: boolean;
  dismissedAt: string | null;
  priority: NormalizedLeadPriority;
  tags: string[];
  fitAssessment: string;
  contact: string;
  status: string;
  appliedDate: string;
  notes: string;
  followUpDate: string;
  talkingPoints: string;
  logoUrl: string;
  /**
   * One plain-text line (at most 160 code points) describing the job, for
   * Pipeline column AD Summary. Written only when the row is appended.
   */
  summary?: string;
  /**
   * Gate 1 approval marker for the JHOS apply flow. Set to "Approved" by
   * Emilio in the Pipeline tab before an agent may advance an apply card.
   * Workers read this field to determine whether submission is permitted.
   * Empty string when not yet set.
   */
  approvalStatus: string;
  discoveredAt: string;
  metadata: {
    runId: string;
    variationKey: string;
    sourceQuery: string;
    providerType?: AtsSourceId;
    externalJobId?: string;
    canonicalUrl?: string;
    boardToken?: string;
    sourceLane?: DiscoverySourceLane;
    surfaceId?: string;
    fingerprintKey?: string;
    semanticKey?: string;
    remoteBucket?: RemoteBucket;
    employmentType?: string;
    companyKey?: string;
  };
};

/**
 * Stable diagnostic codes for extraction observability.
 * Used in structured diagnostic entries paired with backward-compatible warning strings.
 */
export type ExtractionDiagnosticCode =
  /** Browser-use command failed; fell back to plain HTTP fetch. */
  | "fetch_fallback"
  /** Upstream search provider failed before candidate extraction could run. */
  | "upstream_error"
  /** Third-party board candidate was retained as a hint but not extracted directly. */
  | "hint_only_candidate"
  /** Third-party board candidate was explicitly blocked from direct extraction. */
  | "third_party_extraction_blocked"
  /** A hint-only candidate could not be resolved to a canonical employer or ATS page. */
  | "hint_resolution_failed"
  /** A canonical employer or ATS surface was resolved from a weaker hint or generic page. */
  | "canonical_surface_resolved"
  /** A canonical employer or ATS surface was selected for extraction. */
  | "canonical_surface_extracted"
  /** Candidate was rejected by strict preflight before browser extraction. */
  | "preflight_rejected"
  /** A terminal preflight rejection was recorded into dead-link memory for cooldown. */
  | "dead_link_recorded"
  /** Vertex AI grounding-api-redirect URL could not be resolved to a canonical target (stale token, 4xx, or missing Location header). */
  | "vertex_redirect_unresolved"
  /** Call 2 structured-extraction pass succeeded and its candidates were used as the primary result (Layer 4). */
  | "structured_extraction_used"
  /** Call 2 structured-extraction pass failed or was skipped; fell back to Call 1's prose/regex parse. */
  | "structured_extraction_failed"
  /** Call 1.5 prose-recovery pass re-extracted URLs from Call 1's conversational output (Layer 4.5). */
  | "prose_recovery_used"
  /** Call 1.5 prose-recovery pass produced no URLs from Call 1's prose; terminal for that company. */
  | "prose_recovery_failed"
  /** Candidate host was suppressed from memory due to prior junk or repeated failures. */
  | "junk_host_suppressed"
  /** Response appears to be an SPA loading state or skeleton HTML (very short, mostly whitespace/script). */
  | "low_content_spa"
  /** Response is mostly HTML with minimal extractable content (likely a broken/minimal page). */
  | "low_content_html"
  /** Extraction returned zero job listings despite successful page load. */
  | "zero_results"
  /** Operation timed out; fallback or partial result may be returned. */
  | "timeout"
  /** Run budget depletion triggered adaptive page-limit reduction before exhaustion. */
  | "reduced_page_limit"
  /** Company was skipped due to run budget exhaustion. */
  | "budget_skip"
  /** Candidate was excluded by the exploit selection threshold. */
  | "threshold_suppressed";

/**
 * Structured diagnostic entry for extraction observability.
 * Provides machine-readable context paired with backward-compatible warning strings.
 */
export type ExtractionDiagnostic = {
  /** Stable diagnostic code identifying the event type. When omitted, the diagnostic
   * provides context without a specific machine-readable code (used for generic errors). */
  code?: ExtractionDiagnosticCode;
  /** Human-readable context explaining why this diagnostic was emitted. */
  context: string;
  /** Optional URL or source this diagnostic applies to. */
  url?: string;
};

/**
 * Extended extraction result with structured diagnostics for UltraPlan observability.
 * The `diagnostics` field provides machine-readable event context paired with
 * the `warnings` string array for backward compatibility.
 */
export type BrowserUseExtractionResult = {
  runId: string;
  sourceId: string;
  querySummary: string;
  leads: NormalizedLead[];
  warnings: string[];
  stats: {
    pagesVisited: number;
    leadsSeen: number;
    leadsAccepted: number;
  };
  /** Structured diagnostic entries for extraction observability (VAL-OBS-001, VAL-OBS-003). */
  diagnostics?: ExtractionDiagnostic[];
};

/**
 * Why the Pipeline writer skipped a lead: its URL is on the Blacklist tab or
 * its row was dismissed (`blacklisted`), the Sheet already held the link
 * (`duplicate`), or it collided with a different row's semantic identity and
 * needs merge review (`identity_collision`).
 */
export type PipelineSkipReason = "blacklisted" | "duplicate" | "identity_collision";

export type PipelineSkippedLink = { url: string; reason: PipelineSkipReason };

/** Nightly search r4: one appended Pipeline row as the run reports it. */
export type PipelineAppendedRow = {
  title: string;
  company: string;
  link: string;
  location: string;
  source: string;
  salary: string;
  fitScore: number | null;
  status: string;
  dateFound: string;
  summary: string;
};

/** Nightly search r4: a run keeps and reports at most this many appended rows. */
export const PIPELINE_APPENDED_ROWS_CAP = 200;

export type PipelineWriteResult = {
  sheetId: string;
  appended: number;
  updated: number;
  skippedDuplicates: number;
  skippedBlacklist: number;
  warnings: string[];
  /**
   * DISCAT C1: normalized links (normalizeLeadUrl) of leads appended or
   * merged into an existing row. Absent from writers that do not report
   * per-lead fate; consumers then fall back to the aggregate counts.
   */
  writtenLinks?: string[];
  /** DISCAT C1: normalized links the writer did not write, with why. */
  skippedLinks?: PipelineSkippedLink[];
  /**
   * Nightly search r4: the rows this write appended, in append order, with
   * the cell values sent to the Sheet (at most PIPELINE_APPENDED_ROWS_CAP).
   * Run status moves them to the private `appendedRows` field.
   */
  appendedRows?: PipelineAppendedRow[];
  /**
   * Nightly search (Sol nightly-worker-B6): rows this write sent in an append
   * whose response was lost, and that a re-read then found in the Sheet. The
   * worker cannot prove this run wrote them (another writer may have), so
   * they are not counted in `appended` and not in `appendedRows`.
   */
  uncertainRows?: PipelineAppendedRow[];
  /**
   * Sol nightly-worker-B6 (round 2): rows this write sent in an append whose
   * response was lost, where the read that would confirm them also failed.
   * They may or may not be in the Sheet; they are never reported as rows.
   * Run status keeps them privately and reports `writeUnconfirmed`.
   */
  unconfirmedRows?: PipelineAppendedRow[];
  /**
   * Present when a write error occurred. Indicates the phase where the error
   * happened (update or append) and the error details.
   */
  writeError?: {
    phase: "token" | "read" | "update" | "append";
    message: string;
    httpStatus?: number;
    detail?: string;
    code?: string;
    host?: string;
  };
};

export type DiscoveryRejectionSample = {
  reason: string;
  title: string;
  company: string;
  url: string;
  detail: string;
};

export type DiscoveryRejectionSummary = {
  totalRejected: number;
  rejectionReasons: Record<string, number>;
  rejectionSamples: DiscoveryRejectionSample[];
};

export type DiscoverySourceSummary = {
  sourceId: SupportedSourceId;
  querySummary: string;
  pagesVisited: number;
  leadsSeen: number;
  leadsAccepted: number;
  leadsRejected: number;
  companiesPlanned?: number;
  companiesSuppressed?: number;
  surfacesVerified?: number;
  canonicalSurfacesResolved?: number;
  canonicalSurfacesExtracted?: number;
  hintOnlyCandidatesSeen?: number;
  hintResolutionsSucceeded?: number;
  hintResolutionsDropped?: number;
  deadLinksSuppressed?: number;
  thirdPartyExtractionsBlocked?: number;
  junkHostsSuppressed?: number;
  duplicateListingsSuppressed?: number;
  warnings: string[];
  rejectionSummary?: DiscoveryRejectionSummary;
  /** Structured diagnostic entries for extraction observability (VAL-OBS-001, VAL-OBS-003). */
  diagnostics?: ExtractionDiagnostic[];
};

export type DiscoveryLifecycleState = "completed" | "partial" | "empty";

export type DiscoveryRunLifecycle = {
  runId: string;
  trigger: "manual" | "scheduled";
  startedAt: string;
  completedAt: string;
  state: DiscoveryLifecycleState;
  companyCount: number;
  detectionCount: number;
  listingCount: number;
  normalizedLeadCount: number;
  /**
   * Ordered stage evidence for the loop lifecycle.
   * Tracks the monotonic progression through scout -> score -> exploit -> learn.
   * Each entry records when the stage started and optionally completed.
   * Machine-readable evidence for VAL-LOOP-CORE-008.
   */
  stageOrder?: LoopStageEvidence[];
  /**
   * Run-level loop counters for terminal telemetry.
   * VAL-LOOP-OBS-001: Required loop counters exposed in terminal status.
   * VAL-LOOP-OBS-002: Counter invariants validated (non-negative, reconcilable).
   */
  loopCounters?: LoopCounters;
  /**
   * Machine-readable failure reason code for degraded/failure terminal states.
   * VAL-LOOP-OBS-003: Degraded/failure states include machine-readable reason.
   */
  reasonCode?: string;
  /**
   * Human-readable failure explanation for degraded/failure terminal states.
   * VAL-LOOP-OBS-003: Degraded/failure states include human-readable explanation.
   */
  reasonMessage?: string;
  /**
   * Failure class for terminal degraded/failure states.
   * VAL-LOOP-OBS-004: Reason attribution differentiates dominant failure classes.
   */
  failureClass?: LoopFailureClass;
  /**
   * DISCAT D9: what the filters removed this run, out of listings seen.
   * Absent on runs from before DISCAT.
   */
  filterStats?: DiscoveryRunFilterStats;
  /**
   * HOLES HUNT: the share of slots this run reserved for never-tried
   * companies, surfaces, providers and facet combinations, and what each
   * explore or exploit slot yielded. Absent on runs from before HUNT.
   */
  exploration?: DiscoveryRunExploration;
};

export type DiscoveryExplorationSlotKind = "company" | "surface" | "facet";
export type DiscoveryExplorationSlotMode = "explore" | "exploit";

export type DiscoveryExplorationSlot = {
  index: number;
  kind: DiscoveryExplorationSlotKind;
  key: string;
  label: string;
  /** ATS provider of a company or surface slot, when known. */
  provider?: string;
  mode: DiscoveryExplorationSlotMode;
  listingsSeen: number;
  leadsWritten: number;
};

export type DiscoveryExplorationYield = {
  slots: number;
  listingsSeen: number;
  leadsWritten: number;
};

/** docs/INTERFACE-HUNTS.md §6. `slots` holds at most 200 entries. */
export type DiscoveryRunExploration = {
  share: number;
  reservedSlots: number;
  slotCount: number;
  slots: DiscoveryExplorationSlot[];
  totals: {
    explore: DiscoveryExplorationYield;
    exploit: DiscoveryExplorationYield;
  };
};

/**
 * DISCAT D9: per-run filter attribution. A listing that matched several
 * exclude keywords counts once toward each of them.
 */
export type DiscoveryRunFilterStats = {
  listingsSeen: number;
  listingsRejected: number;
  /**
   * Rejections by reason code, e.g. { remote_unknown: 1181 }. Codes are the
   * LeadNormalizationRejectionReason union in normalize/lead-normalizer.ts.
   */
  byReason: Record<string, number>;
  /** Top exclude keywords by listings removed, largest first (max 20). */
  byExcludeKeyword: Array<{ keyword: string; count: number }>;
};

/**
 * Loop stage names for the opportunity loop.
 * These represent the distinct phases in the scout -> score -> exploit -> learn cycle.
 */
export type DiscoveryPhase = "scout" | "score" | "exploit" | "learn";

/**
 * Failure reason classification for terminal degraded/failure states.
 * Used for VAL-LOOP-OBS-003/004: machine-readable reason attribution.
 */
export type LoopFailureClass =
  /**
   * No failure — run completed successfully or was empty.
   */
  | "none"
  /**
   * Weak surface discovery: insufficient scout yield from both ATS and browser lanes.
   */
  | "weak_surface_discovery"
  /**
   * Strict filtering rejection: candidates were found but filtered by relevance/matcher.
   */
  | "strict_filtering_rejection"
  /**
   * Canonical resolution loss: browser candidates could not be resolved to canonical surfaces.
   */
  | "canonical_resolution_loss"
  /**
   * Exploit budget exhaustion: selected targets were exhausted before reaching write threshold.
   */
  | "exploit_budget_exhaustion"
  /**
   * Weak browser seed quality: browser lane had insufficient or low-quality seeds.
   */
  | "weak_browser_seed_quality"
  /**
   * Weak ATS seed quality: ATS lane had insufficient or low-quality seeds.
   */
  | "weak_ats_seed_quality"
  /**
   * Write failure: sheet write operation failed after successful extraction.
   */
  | "write_failure"
  /**
   * Leads were saved, but some sources reported problems (a failed query, a
   * skipped lane). The run did its job; the warnings say what degraded.
   */
  | "source_degraded"
  /**
   * Leads were saved and every source ran; the Sheet writer only flagged
   * rows to review (for example a possible duplicate of an existing row).
   */
  | "sheet_review"
  /**
   * Unknown/unclassified failure.
   */
  | "unknown";

/**
 * Machine-readable stage transition evidence.
 * Records the timestamp when each loop stage begins.
 * Monotonic sequence is enforced: later stages cannot complete before earlier stages start.
 */
export type LoopStageEvidence = {
  /**
   * Monotonically increasing sequence number for the stage transition.
   * A higher sequence indicates a later stage in the loop progression.
   */
  sequence: number;
  /**
   * The name of the stage that started.
   */
  phase: DiscoveryPhase;
  /**
   * ISO timestamp when this stage began.
   */
  startedAt: string;
};

/**
 * Run-level loop counters for terminal telemetry.
 * Used for VAL-LOOP-OBS-001/002: required loop counters and reconciliation invariants.
 */
export type LoopCounters = {
  /** Number of ATS scout detections performed. */
  atsScoutCount: number;
  /** Number of browser scout surface visits performed. */
  browserScoutCount: number;
  /** Number of candidate surfaces that entered scoring. */
  scoredSurfaces: number;
  /** Number of candidates selected for deep exploit extraction. */
  selectedExploitTargets: number;
  /** Number of candidates suppressed by exploit threshold or budget. */
  exploitSuppressions: number;
  /** Number of hint-only candidates seen (third-party board candidates retained as hints). */
  hintMetrics: number;
  /** Number of third-party board candidates explicitly blocked from direct extraction. */
  thirdPartyBlocks: number;
  /** Number of junk-host candidates suppressed from extraction. */
  junkHostSuppressions: number;
  /** Number of duplicate listings suppressed by cross-lane dedupe. */
  duplicateSuppressions: number;
  /** Number of cross-lane duplicate collapses (same opportunity from ATS+browser). */
  crossLaneDuplicates: number;
  /** DISCAT C2 (D7): boards not re-listed because this run already listed them. */
  atsBoardDuplicatesSkipped?: number;
  /** DISCAT C2 (D7): ATS targets folded into another target for the same company. */
  atsTargetsMerged?: number;
  /** DISCAT C2 (D6): ATS companies skipped this run by the zero-yield cooldown. */
  atsCompaniesCooledDown?: number;
};

export type DiscoveryRunStatus =
  | "accepted"
  | "running"
  | "completed"
  | "partial"
  | "empty"
  | "write_failed"
  | "failed";

export type DiscoveryRunStats = {
  schemaVersion: 1;
  durationMs?: number;
  funnel?: Partial<Record<
    "companiesSearched" | "boardsDetected" | "queriesRun" | "listingsSeen" |
    "listingsProcessed" | "duplicatesInRun" | "duplicatesVsSheet" | "rejected" |
    "candidates" | "written" | "updated", number>> & {
      rejectedTopReasons?: Array<{ reason: string; count: number }>;
    };
  fit?: {
    scored: number;
    avg: number;
    median: number;
    min: number;
    max: number;
    scale: 10;
    /** Integer-score buckets 0 through 10. */
    histogram: number[];
  };
  sources?: Array<{
    id: string;
    label: string;
    searched?: { companies?: number; boards?: number; queries?: number };
    seen?: number;
    accepted?: number;
    rejected?: number;
    duplicates?: number;
    timeouts?: number;
    state?: "done" | "partial" | "failed" | "skipped";
  }>;
  timeline?: Array<{ phase: string; label?: string; startedAt: string; durationMs?: number }>;
  matcherCalls?: number;
  searched?: { companies: string[]; queries: string[]; truncated: boolean };
};

export type DiscoveryRunStatusPayload = {
  runId: string;
  status: DiscoveryRunStatus;
  terminal: boolean;
  message: string;
  trigger: TriggerKind;
  request: Pick<
    DiscoveryWebhookRequestV1,
    "sheetId" | "variationKey" | "requestedAt"
  >;
  acceptedAt: string;
  updatedAt: string;
  startedAt?: string;
  completedAt?: string;
  lifecycle?: DiscoveryRunLifecycle;
  writeResult?: PipelineWriteResult;
  /** Private retry payload; never returned by the HTTP status route. */
  selectedLeads?: NormalizedLead[];
  /**
   * Nightly search r4: the rows the run's write appended (capped). Private:
   * the status route returns them only as `writtenRows` on a finished
   * nightly run.
   */
  appendedRows?: PipelineAppendedRow[];
  /** Nightly search B6: private, returned only as `uncertainRows` to the app. */
  uncertainRows?: PipelineAppendedRow[];
  /**
   * Nightly search B6 (round 2): private. Rows from a lost append that no
   * successful read confirmed; the app sees only `writeUnconfirmed`.
   */
  unconfirmedRows?: PipelineAppendedRow[];
  /**
   * Nightly search (Sol nightly #4): private. Appends Google acknowledged
   * across the first write and every write retry, independent of the
   * 200-row cap on `appendedRows`. Set by the write-retry route.
   */
  appendedTotal?: number;
  /**
   * Nightly search (Sol nightly-worker-B1): set only by the worker's own
   * `POST /runs` handler, after the app-token gate, on a run whose id is in
   * the server-only `nightly_` namespace. Never read from a request body.
   */
  nightly?: { night: string };
  /**
   * Nightly search (Sol nightly-worker-B5): Google refused the run's access
   * token somewhere the run status would not otherwise show it (the
   * DiscoveryRuns history write).
   */
  googleAccessRejected?: boolean;
  runStats?: DiscoveryRunStats;
  warnings: string[];
  sources: DiscoverySourceSummary[];
  error?: string;
  ingestResult?: IngestUrlResponseV1;
  /**
   * Resolved UltraPlan tuning flags at terminal state.
   * Only present when the run has completed and config was resolved.
   * Exposes the machine-readable control-plane snapshot for VAL-API-001..005 validation.
   */
  ultraPlanTuning?: UltraPlanTuning;
  /**
   * Resolved grounded search tuning parameters at terminal state.
   * Only present when the run has completed and config was resolved.
   * Exposes the machine-readable control-plane snapshot for VAL-API-001..005 validation.
   */
  groundedSearchTuning?: GroundedSearchTuning;
  profileSnapshot?: DiscoveryProfileSnapshot;
  searchPlan?: DiscoverySearchPlan;
};

export type DiscoveryWebhookAck = {
  ok: true;
  kind: "accepted_async" | "completed_sync";
  runId: string;
  message: string;
  statusPath?: string;
  pollAfterMs?: number;
  outcome?: DiscoveryRunStatusPayload;
};

export type TriggerKind = "manual" | "scheduled";

export type CompanyTarget = {
  name: string;
  companyKey?: string;
  normalizedName?: string;
  aliases?: string[];
  domains?: string[];
  geoTags?: string[];
  roleTags?: string[];
  includeKeywords?: string[];
  excludeKeywords?: string[];
  boardHints?: Partial<Record<AtsSourceId, string>>;
};

export type StoredWorkerConfig = {
  sheetId: string;
  mode: "local" | "hosted";
  timezone: string;
  companies: CompanyTarget[];
  atsCompanies?: CompanyTarget[];
  includeKeywords: string[];
  excludeKeywords: string[];
  targetRoles: string[];
  locations: string[];
  remotePolicy: string;
  seniority: string;
  maxLeadsPerRun: number;
  enabledSources: SupportedSourceId[];
  schedule: WorkerScheduleConfig;
  discoveryProfile?: {
    sourcePreset?: SourcePreset;
  };
  /**
   * Last-used resume/form inputs from /discovery-profile, persisted so legacy
   * profile refreshes and scheduled discovery payload builders can reuse the
   * current candidate context without the dashboard being open. Populated when
   * POST /discovery-profile is called with `persist: true`. Local-only; never
   * pushed to a remote sheet.
   */
  candidateProfile?: {
    resumeText?: string;
    form?: ProfileFormInput;
    /**
     * Last successfully resolved structured profile used for company discovery.
     * Enables refresh runs to recover when upstream profile extraction is
     * temporarily unavailable or returns an empty profile.
     */
    derivedProfile?: CandidateProfile;
    updatedAt?: string;
  };
  /**
   * Companies the user has explicitly skipped from the Profile tab. Keys are
   * CompanyTarget.companyKey values. Refresh runs dedupe discovered
   * companies against this list so skipped employers never re-appear.
   */
  negativeCompanyKeys?: string[];
  /**
   * Rolling list of all company keys surfaced by successful profile persists
   * (manual or refresh). Refresh mode dedupes newly-discovered companies
   * against this set so each refresh prefers net-new targets.
   */
  seenCompanyKeys?: string[];
  /**
   * Durable history of previously surfaced company targets. This preserves
   * older lists even when `companies` is rotated to newer refresh results.
   */
  companyHistory?: CompanyTarget[];
  /**
   * Timestamp + source of the most recent successful /discovery-profile
   * persist. Written on every manual/refresh run that writes companies.
   * Surfaced in the dashboard's daily-refresh status panel.
   */
  lastRefreshAt?: {
    at: string;
    source: "manual" | "refresh";
  };
};

export type EffectiveDiscoveryConfig = StoredWorkerConfig & {
  variationKey: string;
  requestedAt: string;
  /** Per-run company restriction outcome; blocked_unresolved disables all lanes. */
  allowlistResolution: AllowlistResolution;
  /** True only when this request explicitly authorized broad fallback. */
  allowUnrestrictedFallback: boolean;
  sourcePreset: SourcePreset;
  /** Resolved UltraPlan tuning flags (with preset-specific defaults). */
  ultraPlanTuning: UltraPlanTuning;
  /** Resolved grounded search tuning parameters (with preset-specific defaults). */
  groundedSearchTuning: GroundedSearchTuning;
  /** Non-secret snapshot supplied by the webhook payload builder. */
  profileSnapshot?: DiscoveryProfileSnapshot;
  /** Resolved search plan supplied by the webhook payload builder. */
  searchPlan?: DiscoverySearchPlan;
  /** Loaded once at run start. Drives the new LLM scorer. */
  userProfile?: import("./contracts/user-profile.ts").UserProfile;
  /** Lazy-initialized cache for LLM scoring results. */
  listingScoreCache?: import("./state/listing-score-cache.ts").ListingScoreCache;
  /** Reference to the resolved runtime config (so the scorer gets API key + model). */
  runtimeConfig?: import("./config.ts").WorkerRuntimeConfig;
};

export type DiscoveryRun = {
  runId: string;
  trigger: TriggerKind;
  request: DiscoveryWebhookRequestV1;
  config: EffectiveDiscoveryConfig;
};

export type CompanyContext = {
  company: CompanyTarget;
  run: DiscoveryRun;
};

export type DetectionResult = {
  matched: boolean;
  sourceId: AtsSourceId;
  sourceLabel: string;
  boardUrl: string;
  confidence: number;
  warnings: string[];
  providerType?: AtsSourceId;
  surfaceType?: CareerSurfaceType;
  canonicalUrl?: string;
  finalUrl?: string;
  boardToken?: string;
  sourceLane?: DiscoverySourceLane;
  metadata?: Record<string, unknown>;
};

export type BoardContext = {
  sourceId: AtsSourceId;
  sourceLabel: string;
  boardUrl: string;
  company: CompanyTarget;
  run: DiscoveryRun;
  providerType?: AtsSourceId;
  boardToken?: string;
  canonicalUrl?: string;
  surfaceId?: string;
};

export type RawListing = {
  sourceId: SupportedSourceId;
  sourceLabel: string;
  title: string;
  company: string;
  location?: string;
  url: string;
  compensationText?: string;
  contact?: string;
  descriptionText?: string;
  /**
   * One-line job summary built from the description while its structure
   * (HTML blocks, line breaks) was still available. Written to Pipeline
   * column AD on append only; see docs/DISCOVERY-JOB-SUMMARY-SPEC.md.
   */
  summaryText?: string;
  tags?: string[];
  metadata?: Record<string, unknown>;
  providerType?: AtsSourceId;
  externalJobId?: string;
  canonicalUrl?: string;
  finalUrl?: string;
  sourceLane?: DiscoverySourceLane;
  surfaceId?: string;
  remoteBucket?: RemoteBucket;
  employmentType?: string;
};

export type SourceAdapter = {
  sourceId: AtsSourceId;
  sourceLabel: string;
  detect(
    companyContext: CompanyContext,
    signal?: AbortSignal,
  ): Promise<DetectionResult | null>;
  listJobs(boardContext: BoardContext, signal?: AbortSignal): Promise<RawListing[]>;
  // BEAUDIT A18 (TD-008): `normalize` was declared here but no caller ever
  // used it; leads are normalized by normalize/lead-normalizer.ts.
};

export type PlannedCompany = {
  companyKey: string;
  displayName: string;
  normalizedName: string;
  domains: string[];
  aliases: string[];
  boardHints: Partial<Record<AtsSourceId, string>>;
  geoTags: string[];
  roleTags: string[];
  rank: number;
  intendedLanes: DiscoverySourceLane[];
  scores: {
    roleFit: number;
    geoFit: number;
    remoteFit: number;
    recentHiringEvidence: number;
    priorAcceptedYield: number;
    surfaceHealth: number;
    diversity: number;
    freshness: number;
    cooldownPenalty: number;
    recentCoveragePenalty: number;
  };
  reasons: string[];
  evidence: string[];
  sourceCompany?: CompanyTarget;
};

export type CareerSurface = {
  surfaceId: string;
  companyKey: string;
  surfaceType: CareerSurfaceType;
  providerType?: AtsSourceId;
  canonicalUrl: string;
  host: string;
  finalUrl: string;
  boardToken: string;
  sourceLane: DiscoverySourceLane;
  verifiedStatus: CareerSurfaceVerifiedStatus;
  confidence: number;
  score: number;
  lastVerifiedAt: string;
  lastSuccessAt: string;
  lastFailureAt: string;
  failureReason: string;
  failureStreak: number;
  cooldownUntil: string;
  metadata: Record<string, unknown>;
};

export type ProviderDiscoveryResult = {
  sourceId: AtsSourceId;
  sourceLabel: string;
  companyKey: string;
  companyName: string;
  surfaces: CareerSurface[];
  warnings: string[];
  metadata?: Record<string, unknown>;
};

export type CareerSurfaceRecord = {
  surfaceId: string;
  companyKey: string;
  surfaceType: CareerSurfaceType;
  providerType: AtsSourceId | "";
  canonicalUrl: string;
  host: string;
  finalUrl: string;
  boardToken: string;
  sourceLane: DiscoverySourceLane;
  verifiedStatus: CareerSurfaceVerifiedStatus;
  lastVerifiedAt: string;
  lastSuccessAt: string;
  lastFailureAt: string;
  failureReason: string;
  failureStreak: number;
  cooldownUntil: string;
  metadataJson: string;
};

export type CompanyRegistryRecord = {
  companyKey: string;
  displayName: string;
  normalizedName: string;
  aliasesJson: string;
  domainsJson: string;
  atsHintsJson: string;
  geoTagsJson: string;
  roleTagsJson: string;
  firstSeenAt: string;
  lastSeenAt: string;
  lastSuccessAt: string;
  successCount: number;
  failureCount: number;
  confidence: number;
  cooldownUntil: string;
};

export type DeadLinkRecord = {
  urlKey: string;
  finalUrl: string;
  host: string;
  reasonCode: string;
  httpStatus: number | null;
  lastTitle: string;
  lastSeenAt: string;
  failureCount: number;
  nextRetryAt: string;
};

export type ListingFingerprintRecord = {
  fingerprintKey: string;
  companyKey: string;
  titleKey: string;
  locationKey: string;
  canonicalUrlKey: string;
  externalJobId: string;
  remoteBucket: RemoteBucket;
  employmentType: string;
  semanticKey: string;
  contentHash: string;
  firstSeenAt: string;
  lastSeenAt: string;
  lastWrittenAt: string;
  lastRunId: string;
  lastSheetId: string;
  writeCount: number;
  sourceIdsJson: string;
};

export type ListingFingerprint = {
  fingerprintKey: string;
  companyKey: string;
  titleKey: string;
  locationKey: string;
  canonicalUrlKey: string;
  externalJobId: string;
  remoteBucket: RemoteBucket;
  employmentType: string;
  semanticKey: string;
  contentHash: string;
};

export type HostSuppressionRecord = {
  hostKey: string;
  host: string;
  qualityScore: number;
  junkExtractionCount: number;
  canonicalResolutionFailureCount: number;
  suppressionCount: number;
  lastSeenAt: string;
  lastReasonCode: string;
  nextRetryAt: string;
  cooldownUntil: string;
};

export type HostSuppressionUpsert = {
  host: string;
  qualityScore?: number | null;
  qualityDelta?: number | null;
  junkExtractionIncrement?: number | null;
  canonicalResolutionFailureIncrement?: number | null;
  suppressionIncrement?: number | null;
  lastSeenAt?: string | null;
  lastReasonCode?: string | null;
  nextRetryAt?: string | null;
  cooldownUntil?: string | null;
};

export type IntentCoverageRecord = {
  intentKey: string;
  companyKey: string;
  runId: string;
  sourceLane: DiscoverySourceLane;
  surfacesSeen: number;
  listingsSeen: number;
  listingsWritten: number;
  startedAt: string;
  completedAt: string;
  /** Listings that passed the filters in this run (planner snapshot only). */
  listingsAccepted?: number;
};

export type DiscoveryExploitOutcomeWrite = {
  runId: string;
  intentKey: string;
  surfaceId: string;
  companyKey: string;
  sourceId: SupportedSourceId;
  sourceLane: DiscoverySourceLane;
  surfaceType: CareerSurfaceType;
  canonicalUrl: string;
  observedAt?: string | null;
  listingsSeen?: number;
  listingsAccepted?: number;
  listingsRejected?: number;
  listingsWritten?: number;
  rejectionReasons?: Record<string, number>;
  rejectionSamples?: DiscoveryRejectionSample[];
};

export type DiscoveryExploitOutcomeRecord = {
  outcomeKey: string;
  runId: string;
  intentKey: string;
  surfaceId: string;
  companyKey: string;
  sourceId: SupportedSourceId;
  sourceLane: DiscoverySourceLane;
  surfaceType: CareerSurfaceType;
  canonicalUrl: string;
  observedAt: string;
  listingsSeen: number;
  listingsAccepted: number;
  listingsRejected: number;
  listingsWritten: number;
  rejectionReasonsJson: string;
  rejectionSamplesJson: string;
};

/**
 * Role-family pattern record learned from accepted/near-miss leads.
 * Used by planner to find adjacent companies with matching role signals (VAL-LOOP-MEM-004).
 */
export type DiscoveryRoleFamilyRecord = {
  familyKey: string;
  baseRole: string;
  roleVariantsJson: string;
  companyKey: string;
  sourceLane: string;
  confirmedCount: number;
  nearMissCount: number;
  lastConfirmedAt: string | null;
  createdAt: string;
  updatedAt: string;
};

export type DiscoveryRoleFamilyNearMissInput = {
  listings: Array<{
    title: string;
    companyKey: string;
    sourceLane: DiscoverySourceLane | string;
  }>;
};

export type DiscoveryRoleFamilyLearnInput = {
  title: string;
  companyKey: string;
  sourceLane: DiscoverySourceLane | string;
  accepted: boolean;
};

/**
 * A scout-phase observation record capturing what was discovered during surface scouting.
 * Persisted after scout completion for later ranking and selection consumption.
 */
export type ScoutObservationRecord = {
  /** Unique observation reference (run_id + surface_id or generated). */
  observationRef: string;
  /** The run this observation belongs to. */
  runId: string;
  /** The surface that was observed. */
  surfaceId: string;
  /** The company being scouted. */
  companyRef: string;
  /** Source adapter that performed the scout (e.g., greenhouse, lever, grounded_web). */
  sourceId: SupportedSourceId;
  /** Discovery lane where the surface was found (ats_provider, company_surface, grounded_web). */
  sourceLane: DiscoverySourceLane;
  /** Type of surface observed (provider_board, employer_careers, employer_jobs, job_posting, hint_candidate). */
  surfaceType: CareerSurfaceType;
  /** Canonical URL of the observed surface. */
  canonicalUrl: string;
  /** ATS provider type if applicable. */
  providerType: AtsSourceId | "";
  /** Hostname of the surface URL. */
  host: string;
  /** Final URL after redirects. */
  finalUrl: string;
  /** Board token extracted from URL. */
  boardToken: string;
  /** When the observation was made. */
  observedAt: string;
  /** Number of listings seen during this scout observation. */
  listingsSeen: number;
  /** Whether the scout succeeded (surface was detected and accessible). */
  success: boolean;
  /** Error/reason if success is false. */
  failureReason: string;
};

export type ScoutObservationQuery = {
  /** Filter by run ID. */
  runId?: string | null;
  /** Filter by surface ID. */
  surfaceId?: string | null;
  /** Filter by company reference. */
  companyRef?: string | null;
  /** Filter by source ID. */
  sourceId?: string | null;
  /** Filter by source lane. */
  sourceLane?: string | null;
  /** Filter by success status. */
  success?: boolean | null;
  /** Limit results. */
  limit?: number | null;
};

export type DiscoveryMemorySnapshot = {
  intentKey: string;
  companies: CompanyRegistryRecord[];
  careerSurfaces: CareerSurfaceRecord[];
  deadLinks: DeadLinkRecord[];
  listingFingerprints: ListingFingerprintRecord[];
  intentCoverage: IntentCoverageRecord[];
  /** Role-family patterns learned from accepted/near-miss leads for adjacent company targeting (VAL-LOOP-MEM-004) */
  roleFamilies: DiscoveryRoleFamilyRecord[];
};

export type PlannedCompanySelectionResult = {
  plannedCompanies: PlannedCompany[];
  suppressedCompanies?: PlannedCompany[];
};

export type CompanyPlanner = {
  buildIntent(config: EffectiveDiscoveryConfig): DiscoveryIntent;
  planCompanies(input: {
    run: DiscoveryRun;
    intent: DiscoveryIntent;
    companies: CompanyTarget[];
    memory?: DiscoveryMemorySnapshot | null;
  }):
    | Promise<PlannedCompany[] | PlannedCompanySelectionResult>
    | PlannedCompany[]
    | PlannedCompanySelectionResult;
};

/**
 * DISCAT D2: the fate of one unique listing a run saw. `written` and
 * `promoted` are terminal; the others follow the latest observation.
 */
export const CANDIDATE_CATALOG_STATUSES = [
  "rejected",
  "duplicate",
  "backlog",
  "written",
  "promoted",
  "expired",
] as const;

export type CandidateCatalogStatus = (typeof CANDIDATE_CATALOG_STATUSES)[number];

/** One catalog observation from a run, keyed on the listing fingerprint. */
export type CandidateCatalogEntry = {
  fingerprintKey: string;
  companyKey: string;
  title: string;
  url: string;
  sourceId: string;
  status: CandidateCatalogStatus;
  rejectReason: string;
  rejectDetail: string;
  fitScore: number | null;
  matchScore: number | null;
  /** The normalized lead, kept for `backlog` rows so a later run can write it. */
  leadPayload: Record<string, unknown> | null;
};

export type CandidateCatalogRecord = CandidateCatalogEntry & {
  sheetId: string;
  firstSeenAt: string;
  lastSeenAt: string;
  seenCount: number;
  lastRunId: string;
  /** The stable intent key of the run that last observed the row ('' before DISCAT fix-pass). */
  intentKey?: string;
};

export type CandidateCatalogWrite = {
  runId: string;
  sheetId: string;
  /** The run's stable intent key; backlog promotes only under the same key. */
  intentKey?: string;
  observedAt: string;
  entries: CandidateCatalogEntry[];
};

export type CandidateBacklogQuery = {
  sheetId: string;
  /** Only rows with last_seen_at at or after this timestamp. */
  seenSince: string;
  /** When set, only rows recorded under this intent key. */
  intentKey?: string;
  excludeFingerprintKeys?: string[];
  /**
   * Only rows whose known fit score is at or above this; rows without a fit
   * score stay eligible (and list after every scored row).
   */
  minFitScore?: number | null;
  limit: number;
};

/** Fix-A: which of these listing fingerprints a sheet already wrote or promoted. */
export type CandidateWrittenKeysQuery = {
  sheetId: string;
  fingerprintKeys: string[];
};

export type CandidatePromotion = {
  sheetId: string;
  runId: string;
  promotedAt: string;
  fingerprintKeys: string[];
};

export type CandidateCatalogPruneInput = {
  now: string;
  /** Rows unseen for longer than this are deleted (D4 default 90). */
  maxAgeDays?: number;
  /** Hard row cap, oldest last_seen first (D4 default 50,000). */
  maxRows?: number;
  /** Backlog rows unseen for longer than this become `expired` (D3 default 14). */
  backlogMaxAgeDays?: number;
};

export type CandidateCatalogPruneResult = {
  expired: number;
  deleted: number;
  /** listing_fingerprints rows unseen past the catalog's age limit. */
  fingerprintsDeleted?: number;
};

export type CandidateCatalogListQuery = {
  status?: CandidateCatalogStatus | null;
  sheetId?: string | null;
  limit?: number | null;
};

export type CandidateCatalogListResult = {
  rows: CandidateCatalogRecord[];
  counts: Partial<Record<CandidateCatalogStatus, number>>;
  total: number;
};

export type DiscoveryMemoryStore = {
  loadSnapshot(input: {
    run: DiscoveryRun;
    intentKey: string;
  }): Promise<DiscoveryMemorySnapshot> | DiscoveryMemorySnapshot;
  upsertCompanyRecords?(
    records: CompanyRegistryRecord[],
  ): Promise<void> | void;
  upsertCareerSurfaces?(
    records: CareerSurfaceRecord[],
  ): Promise<void> | void;
  getHostSuppression?(
    host: string,
  ): Promise<HostSuppressionRecord | null> | HostSuppressionRecord | null;
  isHostSuppressed?(
    host: string,
    now?: string,
  ): Promise<boolean> | boolean;
  upsertHostSuppression?(
    input: HostSuppressionUpsert,
  ): Promise<void> | void;
  getDeadLink?(
    url: string,
  ): Promise<DeadLinkRecord | null> | DeadLinkRecord | null;
  isDeadLinkCoolingDown?(
    url: string,
    now?: string,
  ): Promise<boolean> | boolean;
  recordDeadLink?(record: DeadLinkRecord): Promise<void> | void;
  findListingFingerprint?(
    fingerprintKey: string,
  ): Promise<ListingFingerprintRecord | null> | ListingFingerprintRecord | null;
  upsertListingFingerprints?(
    records: ListingFingerprintRecord[],
  ): Promise<void> | void;
  recordIntentCoverage?(
    record: IntentCoverageRecord,
  ): Promise<void> | void;
  writeScoutObservation?(
    record: ScoutObservationRecord,
  ): Promise<void> | void;
  listScoutObservations?(
    query?: ScoutObservationQuery,
  ): Promise<ScoutObservationRecord[]> | ScoutObservationRecord[];
  writeExploitOutcome?(
    record: DiscoveryExploitOutcomeWrite,
  ):
    | Promise<DiscoveryExploitOutcomeRecord>
    | DiscoveryExploitOutcomeRecord;
  learnRoleFamilyFromLead?(
    input: DiscoveryRoleFamilyLearnInput,
  ):
    | Promise<DiscoveryRoleFamilyRecord | null>
    | DiscoveryRoleFamilyRecord
    | null;
  /**
   * DISCAT D8: add one near miss per role family for this run's near-miss
   * titles. Does not record the rejected titles as role variants.
   */
  learnRoleFamilyNearMisses?(
    input: DiscoveryRoleFamilyNearMissInput,
  ): Promise<{ familiesIncremented: number }> | { familiesIncremented: number };
  /** DISCAT C1: record every unique listing a run saw, in one transaction. */
  recordCandidateCatalog?(
    input: CandidateCatalogWrite,
  ): Promise<{ recorded: number }> | { recorded: number };
  listBacklogCandidates?(
    query: CandidateBacklogQuery,
  ): Promise<CandidateCatalogRecord[]> | CandidateCatalogRecord[];
  /** Fix-A: the given keys this sheet already wrote or promoted. */
  listWrittenCandidateKeys?(
    query: CandidateWrittenKeysQuery,
  ): Promise<string[]> | string[];
  markCandidatesPromoted?(input: CandidatePromotion): Promise<void> | void;
  pruneCandidateCatalog?(
    input: CandidateCatalogPruneInput,
  ): Promise<CandidateCatalogPruneResult> | CandidateCatalogPruneResult;
};

export type BrowserUseSessionRequest = {
  url: string;
  instruction: string;
  timeoutMs?: number;
  abortSignal?: AbortSignal;
};

export type BrowserUseSessionResult = {
  url: string;
  text: string;
  metadata: Record<string, unknown>;
};
