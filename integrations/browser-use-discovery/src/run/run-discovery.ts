import { createHash } from "node:crypto";
import type {
  AtsSourceId,
  BrowserUseExtractionResult,
  CareerSurfaceType,
  CompanyTarget,
  DetectionResult,
  DiscoveryIntent,
  DiscoveryLifecycleState,
  DiscoveryMemorySnapshot,
  DiscoveryPhase,
  DiscoveryRejectionSample,
  DiscoveryRejectionSummary,
  DiscoveryRunExploration,
  DiscoveryRunLifecycle,
  DiscoveryRunLogRow,
  DiscoveryRunTrigger,
  DiscoverySourceLane,
  DiscoverySourceSummary,
  DiscoveryRun,
  DiscoveryRunStats,
  DiscoveryWebhookRequestV1,
  DeadLinkRecord,
  ExtractionDiagnostic,
  LoopCounters,
  LoopFailureClass,
  LoopStageEvidence,
  NormalizedLead,
  PipelineWriteResult,
  RawListing,
  StoredWorkerConfig,
  SupportedSourceId,
} from "../contracts.ts";
import { ATS_SOURCE_IDS, DISCOVERY_RUN_TRIGGERS, SUPPORTED_SOURCE_IDS } from "../contracts.ts";
import {
  type DiscoveryRunsLogger,
  resolveDiscoveryRunLogError,
} from "../sheets/discovery-runs-writer.ts";
import type { ResolvedRunSettings, WorkerRuntimeConfig } from "../config.ts";
import { effectiveAtsCompanySeeds, normalizeCompanyKey } from "../discovery/company-keys.ts";
import { resolveEffectiveCompanyPools } from "../discovery/effective-intent.ts";
import type { BrowserUseSessionManager } from "../browser/session.ts";
import type { DiscoveryMemoryStore } from "../contracts.ts";
import type { ListingScoreCache } from "../state/listing-score-cache.ts";
import type { SourceAdapterRegistry } from "../browser/source-adapters.ts";
import {
  buildBoardContext,
  collectBoardListingsSettled,
} from "../browser/source-adapters.ts";
import {
  collectGroundedWebListings,
  describeGroundedSearchScope,
  type GroundedSearchClient,
  type GroundedSearchCandidate,
  type GroundedSearchResult,
} from "../grounding/grounded-search.ts";
import {
  collectSerpApiGoogleJobsListings,
  SERPAPI_GOOGLE_JOBS_SOURCE_ID,
} from "../sources/serpapi-google-jobs.ts";
import {
  ATS_HOST_SIGNATURES,
} from "../sources/host-signatures.ts";
import {
  hasRegisteredAtsExecutionLane,
  selectRegisteredAtsSources,
} from "../sources/ats-public-fetchers.ts";
import { classifyCareerSurfaceSourcePolicy } from "../discovery/career-surface-resolver.ts";
import {
  inferRemoteBucket,
  normalizeLeadWithDiagnostics,
  preFilterRejection,
  type LeadNormalizationRejection,
} from "../normalize/lead-normalizer.ts";
import { dedupeLeadsForProductionRun } from "../normalize/intake-identity.ts";
import type { ListingDuplicateGroup } from "../discovery/listing-fingerprint.ts";
import {
  loadUserProfile,
  validateProfileCandidate,
} from "../profile/load-user-profile.ts";
import {
  scoreListingMatch,
  shouldUseAiMatcher,
  type DiscoveryMatchClient,
  type MatchDecision,
} from "../match/job-matcher.ts";
import { runPreFilter } from "../normalize/profile-aware-scorer.ts";
import { SheetWriteError, buildWhyPickedLine, titleMatchesTargetRoles, type PipelineWriter } from "../sheets/pipeline-writer.ts";
import { GoogleTransportError } from "../sheets/sheets-client.ts";
import {
  createBudgetTracker,
  type BudgetCheckpoint,
  type BudgetTracker,
} from "./budget-tracker.ts";
import {
  createRunAbortController,
  throwIfRunCancelled,
  withAbortableTimeout,
  TimeoutError,
} from "./run-abort.ts";
import type {
  DiscoveryRunBudgetProgress,
  DiscoveryRunProgress,
  DiscoveryRunProgressPhase,
} from "./run-progress.ts";
import {
  createExplorationBudgetTracker,
  leadToFrontierCandidate,
  matchOverallScoreToMatchScore,
  selectExploitTargets,
  DEFAULT_EXPLORATION_BUDGET,
  type FrontierCandidate,
} from "./frontier-scorer.ts";
import { buildRunStats } from "./run-stats.ts";
import {
  createRunCandidateLedger,
  leadFingerprintKey,
  findPreviouslyWrittenLeads,
  persistRunCandidateCatalog,
  resolveLeadWriteFates,
  selectBacklogPromotions,
  type RunCandidateLedger,
} from "./candidate-catalog.ts";
import { compareNormalizedLeads, flagRemoteNotStated, isRemoteNotStated } from "./lead-ranking.ts";
import {
  atsBoardKey,
  atsCompanyIdentityKey,
  buildCompanyYieldStats,
  companyYieldKeys,
  mergeAtsCompanyTargets,
  planAtsCompanyOrder,
} from "./ats-yield-steering.ts";
import {
  noveltyFacetLabel,
  planRunNovelty,
  resolveExplorationShare,
  summarizeNoveltyYield,
  type NoveltyMemory,
  type NoveltyPlan,
} from "./novelty-explorer.ts";
import {
  buildRunFilterStats,
  recordFilterSignals,
  selectNearMissListings,
  type RejectedListingRef,
} from "./filter-stats.ts";

// Default maximum run duration: 3 hours (HOLES §0.11), the same ceiling as
// config.ts and the webhook. Async discovery runs are background work; source
// and matcher timeouts still keep individual lanes bounded.
export const DEFAULT_RUN_DISCOVERY_MAX_DURATION_MS = 3 * 60 * 60 * 1000;
// Default per-source (adapter) timeout: 3 minutes (HOLES §0.11)
export const DEFAULT_SOURCE_TIMEOUT_MS = 3 * 60 * 1000;
// Default per-matcher timeout: 90 seconds (HOLES §0.11)
export const DEFAULT_MATCHER_TIMEOUT_MS = 90 * 1000;

function isAtsSourceId(sourceId: string): sourceId is AtsSourceId {
  return ATS_SOURCE_IDS.some((candidate) => candidate === sourceId);
}

function isSupportedSourceId(sourceId: string): sourceId is SupportedSourceId {
  return SUPPORTED_SOURCE_IDS.some((candidate) => candidate === sourceId);
}

export type RunDiscoveryDependencies = {
  runtimeConfig: WorkerRuntimeConfig;
  sourceAdapterRegistry: SourceAdapterRegistry;
  browserSessionManager?: BrowserUseSessionManager;
  groundedSearchClient?: GroundedSearchClient | null;
  matchClient?: DiscoveryMatchClient | null;
  pipelineWriter: PipelineWriter;
  discoveryMemoryStore?: DiscoveryMemoryStore | null;
  /**
   * Optional cross-run cache for profile LLM scores. runDiscovery copies it
   * onto config.listingScoreCache so the profile scorer consults it; the
   * server opens one next to the memory store and shares it across runs.
   */
  listingScoreCache?: ListingScoreCache | null;
  /**
   * Optional appender that writes one row to the DiscoveryRuns sheet tab when
   * the run completes. Best-effort: failures are logged but never fail the
   * run. See docs/INTERFACE-DISCOVERY-RUNS.md §3. Omit to disable run-level
   * sheet logging (e.g. in unit tests that don't care).
   */
  discoveryRunsLogger?: DiscoveryRunsLogger | null;
  /**
   * Worker identity recorded in column G of DiscoveryRuns rows (e.g.
   * "worker@v0.4.1"). Defaults to "worker" when omitted.
   */
  discoveryRunsSource?: string;
  log?(event: string, details: Record<string, unknown>): void;
  runId?: string;
  loadStoredWorkerConfig(sheetId: string): Promise<StoredWorkerConfig>;
  mergeDiscoveryConfig(
    storedConfig: StoredWorkerConfig,
    request: DiscoveryWebhookRequestV1,
  ): ResolvedRunSettings;
  now(): Date;
  randomId(prefix: string): string;
  maxRunDurationMs?: number;
  sourceTimeoutMs?: number;
  matcherTimeoutMs?: number;
  checkpointRunProgress?(progress: DiscoveryRunProgress): void;
  /** Persist the selected write set before the first Sheets request. */
  checkpointSelectedLeads?(sheetId: string, leads: NormalizedLead[]): void;
  /**
   * Optional caller abort. Linked to the run-scoped AbortController so an
   * outer timeout or F1-B cancel can stop in-flight browser/fetch/provider work.
   */
  abortSignal?: AbortSignal;
  /**
   * HOLES HUNT (docs/INTERFACE-HUNTS.md §6): the exploration ledger. With it,
   * never-tried companies fill the reserved share and every slot's yield is
   * recorded; without it the run only reports its slots.
   */
  noveltyMemory?: NoveltyMemory | null;
  /** The worker's exploration share (0-1); 0.3 when absent. */
  explorationShare?: number | null;
  /** A hunt run's own share; null falls back to explorationShare. */
  explorationShareForRun?(runId: string): number | null;
};

export { TimeoutError } from "./run-abort.ts";

export type RunDiscoveryResult = {
  run: DiscoveryRun;
  lifecycle: DiscoveryRunLifecycle;
  extractionResults: BrowserUseExtractionResult[];
  sourceSummary: DiscoverySourceSummary[];
  writeResult: PipelineWriteResult;
  warnings: string[];
  runStats?: DiscoveryRunStats;
};

// DISCAT D8/D9: run-internal extras beside the contract summary. They feed
// lifecycle.filterStats and near-miss learning and never reach sources[].
type RejectionSummary = DiscoveryRejectionSummary & {
  excludeKeywordCounts?: Record<string, number>;
  headlineMismatches?: RejectedListingRef[];
};

/**
 * Wraps work with a timeout AbortSignal linked to the active run signal.
 * Factory work receives the composed signal so underlying I/O can cancel.
 */
function withTimeout<T>(
  operation: string,
  sourceId: string,
  timeoutMs: number,
  work: Promise<T> | ((signal: AbortSignal) => Promise<T>),
  parentSignal?: AbortSignal,
): Promise<T> {
  return withAbortableTimeout(
    operation,
    sourceId,
    timeoutMs,
    work,
    parentSignal,
  );
}

function wrapGroundedSearchClientForExploit(
  dependencies: RunDiscoveryDependencies,
  cache: Array<{ company: CompanyTarget; searchResult: GroundedSearchResult }>,
  selectedUrls: Set<string>,
  scoutFailures: Map<string, unknown> = new Map(),
): RunDiscoveryDependencies {
  const original = dependencies.groundedSearchClient;
  if (!original) {
    return dependencies;
  }
  return {
    ...dependencies,
    groundedSearchClient: {
      ...original,
      search: async (company, run, options) => {
        if (options?.signal?.aborted) {
          const reason = options.signal.reason;
          throw reason instanceof Error ? reason : new Error("Aborted");
        }
        const cached = cache.find((entry) => entry.company.name === company.name);
        if (!cached) {
          const scoutFailure = scoutFailures.get(company.name);
          if (scoutFailure) {
            throw scoutFailure;
          }
          // Scout already ran. Exploit must not re-search skipped companies.
          return {
            searchQueries: [],
            candidates: [],
            warnings: [],
          };
        }
        return {
          ...cached.searchResult,
          candidates: (cached.searchResult.candidates || []).filter((candidate) =>
            selectedUrls.has(candidate.url),
          ),
          // RUN-09/B3: a rejected company keeps zero candidates. Its cached
          // conversational rawText must not leak into exploit, or prose
          // recovery (Call 1.5) re-extracts the rejected URLs and the company
          // burns structuring plus deep extraction after losing selection.
          rawText: "",
        };
      },
    },
  };
}

/**
 * RUN-09/B3: whether an exploit-phase company still owns a selected URL.
 * Companies whose scout returned candidates but lost every one at selection
 * are skipped before processSingleCompany. Companies with no scout record,
 * or with an empty scout result, keep flowing: the former preserves
 * scout-failure evidence, the latter propagates scout warnings (e.g.
 * "Grounded search returned no usable candidate links") at ~zero cost,
 * since the exploit wrapper blanks rawText and empty results skip prose
 * recovery, structuring, and preflight on their own.
 */
function companyHasExploitTargets(
  companyName: string,
  cache: Array<{ company: CompanyTarget; searchResult: GroundedSearchResult }>,
  selectedUrls: Set<string>,
): boolean {
  const cached = cache.find((entry) => entry.company.name === companyName);
  if (!cached) return true;
  const cachedCandidates = cached.searchResult.candidates || [];
  if (cachedCandidates.length === 0) return true;
  return cachedCandidates.some((candidate) =>
    candidate.url ? selectedUrls.has(candidate.url) : false,
  );
}

function groundedCandidateToFrontierCandidate(
  candidate: GroundedSearchCandidate,
  observedAt: string,
  priorAcceptedYield?: number,
): FrontierCandidate {
  return leadToFrontierCandidate(
    {
      sourceId: "grounded_web",
      sourceLabel: "Grounded Search",
      title: String(candidate.title || "Unknown role"),
      company: String(candidate.sourceDomain || "Unknown"),
      location: "",
      url: candidate.url,
      compensationText: "",
      // Production fit scale is 1-10 (see fitScoreToRoleFit); an unscored
      // scout hit centers at 7, matching the old 0.7 * 100 roleFit.
      fitScore: 7,
      matchScore: null,
      favorite: false,
      dismissedAt: null,
      priority: "—",
      tags: [],
      fitAssessment: "",
      contact: "",
      status: "New",
      appliedDate: "",
      notes: "",
      followUpDate: "",
      talkingPoints: "",
      logoUrl: "",
      approvalStatus: "",
      discoveredAt: observedAt,
      metadata: {
        runId: "",
        variationKey: "",
        sourceQuery: "",
        sourceLane: "grounded_web",
      },
    },
    "grounded_web",
    priorAcceptedYield == null ? undefined : { priorAcceptedYield },
  );
}

/**
 * Returns true if the config has non-blank modifier intent fields that can
 * drive a grounded search in unrestricted scope (without company targets).
 * Used to determine whether a missing company list is actually problematic.
 */
function hasNonBlankModifierIntent(config: ResolvedRunSettings): boolean {
  return (
    (config.targetRoles || []).some((v) => v.trim()) ||
    (config.includeKeywords || []).some((v) => v.trim()) ||
    (config.locations || []).some((v) => v.trim()) ||
    Boolean(config.remotePolicy?.trim()) ||
    Boolean(config.seniority?.trim())
  );
}

function countConfiguredCompanies(config: {
  companies?: Array<{ name?: string; companyKey?: string }>;
  atsCompanies?: Array<{ name?: string; companyKey?: string }>;
}): number {
  const keys = new Set<string>();
  for (const company of [
    ...(config.companies || []),
    ...(config.atsCompanies || []),
  ]) {
    const key = String(company.companyKey || company.name || "")
      .trim()
      .toLowerCase();
    if (key) keys.add(key);
  }
  return keys.size;
}

export async function runDiscovery(
  request: DiscoveryWebhookRequestV1,
  trigger: "manual" | "scheduled",
  dependencies: RunDiscoveryDependencies,
): Promise<RunDiscoveryResult> {
  const startedAt = dependencies.now().toISOString();
  const runId = dependencies.runId || dependencies.randomId("run");
  let progressSequence = 0;
  let latestBudgetProgress: DiscoveryRunBudgetProgress | undefined;
  let currentProgressPhase: DiscoveryRunProgressPhase = "initializing";
  const progressCounters: NonNullable<DiscoveryRunProgress["counters"]> = {};
  const matchingState = { aiMatchCallsUsed: 0, aiMatchAttempts: 0 };
  const statsTimeline: Array<{ phase: string; startedAt: string }> = [];
  const atsSearchedCompanies = new Set<string>();
  const groundedSearchedCompanies = new Set<string>();
  const searchedQueries: string[] = [];
  let searchedQueriesOverflow = false;
  const timeoutCounts = { ats: 0, grounded_web: 0 };
  let groundedQueryCount = 0;
  let serpQueryCount: number | undefined;
  let groundedProcessedCount = 0;
  function observeQueryLabels(queries: string[]): void {
    for (const query of queries) {
      if (searchedQueries.length < 51) searchedQueries.push(query);
      else searchedQueriesOverflow = true;
    }
  }
  let currentProgress: DiscoveryRunProgress["current"];
  const progressSources = new Map<string, NonNullable<DiscoveryRunProgress["sources"]>[number]>();
  let lastListingCheckpointCount = 0;
  let lastListingCheckpointAt = Date.now();
  function logProgress(event: string, details: Record<string, unknown>): void {
    try {
      dependencies.log?.(event, details);
    } catch {
      // An observer must never change run behavior.
    }
  }
  const maxRunDurationMs =
    dependencies.maxRunDurationMs ?? DEFAULT_RUN_DISCOVERY_MAX_DURATION_MS;
  const runAbort = createRunAbortController(
    dependencies.abortSignal,
    maxRunDurationMs,
  );
  const runSignal = runAbort.signal;
  function checkpointRunProgress(
    phase: DiscoveryRunProgressPhase,
    budget?: DiscoveryRunBudgetProgress,
    checkpointedAt = dependencies.now().toISOString(),
  ): void {
    currentProgressPhase = phase;
    if (statsTimeline.at(-1)?.phase !== phase) {
      statsTimeline.push({ phase, startedAt: checkpointedAt });
    }
    if (budget) {
      latestBudgetProgress = {
        ...budget,
        capturedAt: checkpointedAt,
      };
    }
    try {
      dependencies.checkpointRunProgress?.({
        phase,
        sequence: ++progressSequence,
        checkpointedAt,
        heartbeatAt: checkpointedAt,
        counters: {
          ...progressCounters,
          ...(progressCounters.matcherCalls !== undefined
            ? { matcherCalls: matchingState.aiMatchAttempts }
            : {}),
        },
        ...(currentProgress ? { current: currentProgress } : {}),
        sources: [...progressSources.values()].map((source) => ({ ...source })),
        ...(latestBudgetProgress ? { budget: latestBudgetProgress } : {}),
      });
    } catch (error) {
      logProgress("discovery.run.progress_observer_failed", {
        runId, phase, error: error instanceof Error ? error.name : "unknown",
      });
    }
  }
  function checkpointListings(): void {
    const processed = progressCounters.listingsProcessed || 0;
    const nowMs = Date.now();
    if (processed - lastListingCheckpointCount >= 25 || nowMs - lastListingCheckpointAt >= 5_000) {
      checkpointRunProgress(currentProgressPhase);
      lastListingCheckpointCount = processed;
      lastListingCheckpointAt = nowMs;
    }
  }
  // RUN-08: budgets start at run entry, not after extraction.
  const budgetTracker = createBudgetTracker({
    maxRunDurationMs,
    safetyBufferMs: Math.ceil(maxRunDurationMs * 0.05),
    reducePageLimitThreshold: 0.5,
    pageLimitReductionFactor: 0.5,
    onCheckpoint: (budget) => {
      checkpointRunProgress(currentProgressPhase, toRunBudgetProgress(budget));
    },
  });
  checkpointRunProgress(
    "initializing",
    {
      ...budgetTracker.getStatus(),
      skippedCompanies: budgetTracker.getSkippedCompanies(),
    },
    startedAt,
  );
  const heartbeatTimer = setInterval(() => checkpointRunProgress(currentProgressPhase), 15_000);
  heartbeatTimer.unref?.();
  // DISCAT Fix-A: a failed, aborted or cancelled run still keeps what it
  // saw. Set once the ledger and intent key exist; cleared by the normal
  // end-of-run persistence.
  let flushCatalogOnFailure: (() => Promise<void>) | null = null;
  try {
  const storedConfig = await dependencies.loadStoredWorkerConfig(request.sheetId);
  const config = dependencies.mergeDiscoveryConfig(storedConfig, request);

  // Resolve userProfile for this run: payload override beats disk file.
  // The payload comes from the discovery pane after merging the master
  // Fit Profile with per-run UI edits (see docs/SCORING-CONTRACT.md §8).
  // Invalid payload profiles fall back to disk with a warning so a bad
  // override doesn't kill the run.
  let resolvedUserProfile = null;
  if (request.mergedUserProfile) {
    resolvedUserProfile = validateProfileCandidate(request.mergedUserProfile);
    if (!resolvedUserProfile) {
      dependencies.log?.("discovery.run.user_profile_payload_invalid", {
        reason: "schema_validation_failed",
      });
    }
  }
  if (!resolvedUserProfile) {
    try {
      resolvedUserProfile = await loadUserProfile();
    } catch (err) {
      dependencies.log?.("discovery.run.user_profile_load_failed", {
        message: err instanceof Error ? err.message : String(err),
      });
      resolvedUserProfile = null;
    }
  }
  config.userProfile = resolvedUserProfile || undefined;
  if (request.mergedUserProfile && resolvedUserProfile) {
    config.runtimeConfig = dependencies.runtimeConfig;
  }
  // B8: wire the injected score cache into the run config so the profile
  // scorer consults it. A config-provided cache wins over the injected one.
  if (!config.listingScoreCache && dependencies.listingScoreCache) {
    config.listingScoreCache = dependencies.listingScoreCache;
  }

  const run: DiscoveryRun = {
    runId,
    trigger,
    request,
    config,
  };
  dependencies.log?.("discovery.run.config_resolved", {
    runId,
    trigger,
    requestedSheetId: request.sheetId,
    storedSheetId: storedConfig.sheetId,
    resolvedSheetId: config.sheetId,
    variationKey: request.variationKey,
    companies: config.companies.map((company) => company.name),
    atsCompanies: (config.atsCompanies ?? []).map((company) => company.name),
    enabledSources: config.enabledSources,
    sourcePreset: config.sourcePreset,
    effectiveSources: config.effectiveSources,
    maxLeadsPerRun: config.maxLeadsPerRun,
  });

  const warnings: string[] = [];
  const groundedScoutCache: Array<{
    company: CompanyTarget;
    searchResult: GroundedSearchResult;
  }> = [];
  const groundedScoutFailures = new Map<string, unknown>();
  let pendingGroundedExploit = false;
  // VAL-API-010 / VAL-ROUTE-011: Only warn about missing companies when the run
  // cannot proceed without them. ATS seeds live on `atsCompanies` (and may be
  // the only list after a fresh local bring-up). If grounded_web is in
  // effectiveSources and we have valid modifier intent, the run can execute in
  // unrestricted scope driven by modifiers alone — no misleading warning.
  if (!config.companies.length && !(config.atsCompanies || []).length) {
    const hasModifierIntent = hasNonBlankModifierIntent(config);
    const canRunUnrestricted = config.effectiveSources.includes("grounded_web");
    if (!hasModifierIntent || !canRunUnrestricted) {
      warnings.push("No companies are configured for this discovery run.");
    }
  }

  // DISC-06/B13: a mixed allowlist keeps the known entries and drops the
  // unknown ones. Say so in the run warnings (and the run log) so a typo
  // cannot silently narrow the run.
  const allowlistUnknown = config.allowlistResolution?.mode === "restricted"
    ? [...(config.allowlistResolution.unknown || [])]
    : [];
  if (allowlistUnknown.length > 0) {
    warnings.push(
      `Unknown companyAllowlist entries ignored: ${allowlistUnknown.join(", ")}.`,
    );
    dependencies.log?.("discovery.run.allowlist_unknown_entries", {
      runId,
      unknown: allowlistUnknown,
    });
  }

  const adapterMap = new Map(
    dependencies.sourceAdapterRegistry.adapters.map((adapter) => [
      adapter.sourceId,
      adapter,
    ]),
  );
  const extractionResultsBySource = new Map<
    SupportedSourceId,
    BrowserUseExtractionResult
  >();
  const rejectionSummaryBySource = new Map<string, RejectionSummary>();
  // DISCAT C1: every unique listing's fate, persisted at the end of the run.
  const candidateLedger = createRunCandidateLedger();
  const normalizedLeads: NormalizedLead[] = [];
  let detectionCount = 0;
  let listingCount = 0;

  // Stage progress tracking for routing assertions evidence
  const stageProgress = {
    detectStarted: false,
    detectCompleted: false,
    listStarted: false,
    listCompleted: false,
    groundedStarted: false,
    groundedCompleted: false,
  };

  // VAL-LOOP-OBS-001 / VAL-LOOP-CORE-008: Stage sequence tracker for monotonic stageOrder emission
  let stageSequence = 0;
  function nextStage(phase: DiscoveryPhase): LoopStageEvidence {
    const stageStartedAt = dependencies.now().toISOString();
    checkpointRunProgress(phase, undefined, stageStartedAt);
    logProgress("discovery.run.phase_started", { runId, phase });
    return { sequence: ++stageSequence, phase, startedAt: stageStartedAt };
  }
  const stageOrder: LoopStageEvidence[] = [];

  // VAL-LOOP-OBS-001/002: Loop counters for terminal telemetry
  const loopCounters: LoopCounters = {
    atsScoutCount: 0,
    browserScoutCount: 0,
    scoredSurfaces: 0,
    selectedExploitTargets: 0,
    exploitSuppressions: 0,
    hintMetrics: 0,
    thirdPartyBlocks: 0,
    junkHostSuppressions: 0,
    duplicateSuppressions: 0,
    crossLaneDuplicates: 0,
    atsBoardDuplicatesSkipped: 0,
    atsTargetsMerged: 0,
    atsCompaniesCooledDown: 0,
  };
  // B7: per-company seen/accepted/rejected counts keyed by
  // normalizeCompanyKey(company). Feeds intent coverage and per-company
  // exploit outcomes in the learn stage.
  const companyLaneCounts = new Map<string, CompanyLaneCount>();

  // Use configured timeouts or defaults
  const sourceTimeoutMs = dependencies.sourceTimeoutMs ?? DEFAULT_SOURCE_TIMEOUT_MS;
  const matcherTimeoutMs = dependencies.matcherTimeoutMs ?? DEFAULT_MATCHER_TIMEOUT_MS;

  // VAL-ROUTE-008/009: When companies is empty but we have ATS lanes,
  // use an empty placeholder company to allow ATS detection to attempt
  // execution in unrestricted scope. This ensures ats_only and browser_plus_ats
  // presets execute ATS lanes even without configured company targets.
  // RUN-07/C3: the ATS lane gates on the registered provider set (all 14
  // ATS ids), not a hardcoded Greenhouse/Lever/Ashby triple. No adapter
  // registry is passed here on purpose: injected stub registries carry no
  // adapters, and per-source adapter presence is already handled where
  // listings are collected.
  const { selected: atsSourceIds } = selectRegisteredAtsSources(
    config.effectiveSources,
  );
  const hasAtsLanes = hasRegisteredAtsExecutionLane(config.effectiveSources);

  // VAL-LOOP-ATS-001/002: Load memory snapshot for ATS seed channels
  // Memory provides company registry and career surface records that can seed ATS detection
  // even when no companies are explicitly configured. B12 also reads intent
  // coverage from the snapshot to order grounded scouts, so the snapshot
  // loads whenever a memory store is present, not only for ATS lanes.
  let memorySnapshot: DiscoveryMemorySnapshot | null = null;
  // B7: one stable intent key for every memory read and write in this run.
  const memoryIntentKey = buildStableIntentKey(config);
  // Qualified leads known so far; companyScopedLeads once the scope filter ran.
  let qualifiedLeadsForCatalog: NormalizedLead[] = normalizedLeads;
  // Set as soon as the Sheet write returns: records each selected lead's
  // actual fate in the ledger and returns the promoted keys the Sheet wrote.
  let recordWriteFatesInLedger: (() => string[]) | null = null;
  flushCatalogOnFailure = () => {
    // After the write returned, a later failure (memory learning, say) must
    // not demote leads the Sheet already holds, so the captured fates win.
    // Before it, no write was confirmed, so the qualified leads are backlog:
    // a later run revalidates them and the Sheet dedupes any that did land.
    let promotedKeys: string[] = [];
    if (recordWriteFatesInLedger) {
      promotedKeys = recordWriteFatesInLedger();
    } else {
      candidateLedger.addLeads(qualifiedLeadsForCatalog, "backlog");
    }
    return persistRunCandidateCatalog({
      store: dependencies.discoveryMemoryStore,
      ledger: candidateLedger,
      runId,
      sheetId: config.sheetId,
      intentKey: memoryIntentKey,
      observedAt: dependencies.now().toISOString(),
      promotedKeys,
      log: dependencies.log,
    });
  };
  if (dependencies.discoveryMemoryStore) {
    const intentKey = memoryIntentKey;
    memorySnapshot = await Promise.resolve(
      dependencies.discoveryMemoryStore.loadSnapshot({ run, intentKey }),
    ).catch((error) => {
      dependencies.log?.("discovery.run.memory_load_failed", {
        runId,
        intentKey,
        error: formatError(error),
      });
      return null;
    }) || null;
  }

  // VAL-LOOP-ATS-002: Build ATS company list from configured + memory channels
  // Seed sufficiency is met when we have at least one company to search.
  // Explicit atsCompanies win; empty atsCompanies inherits broad company seeds.
  const configuredAtsCompanies = effectiveAtsCompanySeeds(
    config.atsCompanies || [],
    config.companies || [],
  );
  
  // Convert memory company registry records to CompanyTarget format for ATS detection
  const memoryAtsCompanies: CompanyTarget[] = [];
  if (memorySnapshot?.companies) {
    for (const companyRecord of memorySnapshot.companies) {
      // Only include companies that have ATS hints (boardHints)
      const atsHints: Partial<Record<AtsSourceId, string>> = {};
      try {
        const hints = JSON.parse(companyRecord.atsHintsJson || "{}");
        for (const [sourceId, hint] of Object.entries(hints)) {
          if (hint && typeof hint === "string" && isAtsSourceId(sourceId)) {
            atsHints[sourceId] = hint;
          }
        }
      } catch {
        // Ignore JSON parse errors
      }
      
      // Only add if company has ATS hints
      if (Object.keys(atsHints).length > 0) {
        memoryAtsCompanies.push({
          name: companyRecord.displayName,
          companyKey: companyRecord.companyKey,
          normalizedName: companyRecord.normalizedName,
          aliases: JSON.parse(companyRecord.aliasesJson || "[]"),
          domains: JSON.parse(companyRecord.domainsJson || "[]"),
          geoTags: JSON.parse(companyRecord.geoTagsJson || "[]"),
          roleTags: JSON.parse(companyRecord.roleTagsJson || "[]"),
          boardHints: atsHints,
        });
      }
    }
  }

  // VAL-LOOP-ATS-002: Convert memory career surfaces to CompanyTarget format
  // Career surfaces provide direct ATS board URLs that can seed ATS detection
  if (memorySnapshot?.careerSurfaces) {
    for (const surface of memorySnapshot.careerSurfaces) {
      // Only include provider-type surfaces with valid ATS provider type
      if (surface.surfaceType !== "provider_board" || !surface.providerType) {
        continue;
      }
      
      // Build company name from companyKey (e.g., "career-surface-company" -> "Career Surface Company")
      const companyKey = surface.companyKey || "";
      const displayName = companyKey
        .split(/[-_]/)
        .map((word) => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase())
        .join(" ");
      
      // Determine the board hint based on surface data
      const boardToken = surface.boardToken || surface.canonicalUrl || "";
      if (!boardToken) continue;
      
      memoryAtsCompanies.push({
        name: displayName || companyKey,
        companyKey,
        boardHints: {
          [surface.providerType]: boardToken,
        },
      });
    }
  }

  // VAL-LOOP-ATS-002/003: Determine seed sufficiency and build company list
  // Seed sufficiency is met when we have configured companies OR memory companies
  const hasConfiguredSeeds = configuredAtsCompanies.length > 0;
  const hasMemorySeeds = memoryAtsCompanies.length > 0;
  const hasSeedSufficiency = hasConfiguredSeeds || hasMemorySeeds;

  // Build the final ATS company list: configured first, then memory
  let atsCompaniesToSearch: CompanyTarget[] = [
    ...configuredAtsCompanies,
    ...memoryAtsCompanies,
  ];

  // VAL-LOOP-ATS-003: If seed sufficiency is NOT met (no configured, no memory),
  // use grounded search ATS host fallback to discover ATS boards
  // This is the "host search fallback" for ATS seeding
  let atsHostSearchCandidates: GroundedSearchCandidate[] = [];
  const groundedSearchClient = dependencies.groundedSearchClient;
  // DISC-05/B11: the ATS host-search fallback is a Gemini grounded call. A
  // per-run groundedWebEnabled:false opts out of every grounded call, so the
  // fallback stays dark even when ATS lanes have no seeds.
  const groundedWebOptedOut =
    request.discoveryProfile?.groundedWebEnabled === false;
  if (
    hasAtsLanes &&
    !hasSeedSufficiency &&
    !groundedWebOptedOut &&
    groundedSearchClient?.searchAtsHosts
  ) {
    dependencies.log?.("discovery.run.ats_host_search_fallback_started", {
      runId,
      reason: "seed_sufficiency_not_met",
      configuredCompanies: configuredAtsCompanies.length,
      memoryCompanies: memoryAtsCompanies.length,
    });

    try {
      const atsHostSearchResult = await withTimeout(
        "ats_host_search",
        "ats_sources",
        sourceTimeoutMs,
        (signal) =>
          groundedSearchClient.searchAtsHosts!({
            run,
            sourceIds: config.effectiveSources.filter(
              (sid): sid is (typeof atsSourceIds)[number] =>
                atsSourceIds.some((atsSourceId) => atsSourceId === sid),
            ),
            maxResults: 10,
            signal,
          }),
        runSignal,
      );
      atsHostSearchCandidates = atsHostSearchResult.candidates || [];
      
      dependencies.log?.("discovery.run.ats_host_search_fallback_completed", {
        runId,
        candidateCount: atsHostSearchCandidates.length,
        warnings: atsHostSearchResult.warnings?.length || 0,
      });

      // Build ATS companies from host search results
      for (const candidate of atsHostSearchCandidates) {
        const host = candidate.sourceDomain || new URL(candidate.url).hostname;
        // Determine ATS source ID from the shared anchored host table,
        // falling back to the first registered ATS lane of this run.
        const atsSourceId = inferAtsSourceIdFromUrl(
          candidate.url,
          atsSourceIds[0] || "greenhouse",
        );

        // Extract company name from "Role at Company" title pattern,
        // falling back to the host domain if no pattern matches.
        const atMatch = candidate.title?.match(/\bat\s+(.+)$/i);
        const companyName = atMatch?.[1]?.trim() || host;

        atsCompaniesToSearch.push({
          name: companyName,
          companyKey: host.replace(/[^a-z0-9]+/gi, "-").toLowerCase(),
          normalizedName: host.replace(/[^a-z0-9]+/gi, "-").toLowerCase(),
          aliases: [],
          domains: [host],
          geoTags: [],
          roleTags: [],
          boardHints: {
            [atsSourceId]: candidate.url,
          },
        });
      }
    } catch (error) {
      if (error instanceof TimeoutError) {
        const message = `ATS host search timed out after ${error.timeoutMs}ms: ${error.message}`;
        warnings.push(message);
        dependencies.log?.("discovery.run.ats_host_search_timeout", {
          runId,
          timeoutMs: error.timeoutMs,
        });
      } else {
        const message = `ATS host search failed: ${formatError(error)}`;
        warnings.push(message);
        dependencies.log?.("discovery.run.ats_host_search_failed", {
          runId,
          error: formatError(error),
        });
      }
    }
  }

  const runtimeAtsPools = resolveEffectiveCompanyPools({
    atsCompanies: atsCompaniesToSearch,
    companyAllowlist:
      config.allowlistResolution?.mode === "restricted"
        ? request.companyAllowlist
        : [],
    companyBlocklist: request.companyBlocklist,
  });
  atsCompaniesToSearch = runtimeAtsPools.atsCompanies;
  // DISCAT C2 (D7): each board is listed at most once per run. Targets for
  // one company fold together first; listedAtsBoards then catches the same
  // (sourceId, board token) reached through different company keys.
  const listedAtsBoards = new Set<string>();
  const skippedAtsBoards: string[] = [];
  let mergedAtsTargets = 0;
  let noveltyPlan: NoveltyPlan | null = null;
  let noveltyCooledDown: CompanyTarget[] = [];
  if (hasAtsLanes) {
    const mergedAts = mergeAtsCompanyTargets(atsCompaniesToSearch);
    mergedAtsTargets = mergedAts.mergedCount;
    // DISCAT C2 (D6): highest past yield first; proven zero-yield
    // companies cool down. The novelty planner supplies unseen exploration.
    const atsPlan = planAtsCompanyOrder(
      mergedAts.companies,
      buildCompanyYieldStats(memorySnapshot?.intentCoverage || []),
      dependencies.now().getTime(),
      { allowCooldownExploration: false },
    );
    atsCompaniesToSearch = atsPlan.companies;
    noveltyCooledDown = atsPlan.cooledDown;
    loopCounters.atsCompaniesCooledDown = atsPlan.cooledDown.length;
    if (atsPlan.cooledDown.length > 0) {
      dependencies.log?.("discovery.run.ats_company_cooldown", {
        runId,
        skipped: atsPlan.cooledDown.map(atsCompanyIdentityKey),
        explorationAdmitted: atsPlan.explorationAdmitted
          ? atsCompanyIdentityKey(atsPlan.explorationAdmitted)
          : null,
      });
      progressCounters.atsCompaniesCooledDown = atsPlan.cooledDown.length;
    }
  }
  // HOLES HUNT (INTERFACE-HUNTS §6): reserve the exploration share of these
  // slots for never-tried companies, surfaces and providers. A failed plan
  // leaves the D6 order as it is.
  try {
    noveltyPlan = planRunNovelty({
      memory: dependencies.noveltyMemory,
      companies: hasAtsLanes ? atsCompaniesToSearch : [],
      atsEnabled: hasAtsLanes,
      cooledDown: noveltyCooledDown,
      configuredCompanies: configuredAtsCompanies,
      snapshot: memorySnapshot,
      share: resolveExplorationShare(
        dependencies.explorationShareForRun?.(runId),
        resolveExplorationShare(dependencies.explorationShare),
      ),
      sheetId: config.sheetId,
      now: dependencies.now().toISOString(),
      facet: { key: memoryIntentKey, label: noveltyFacetLabel(config) },
      scope: {
        companyAllowlist:
          config.allowlistResolution?.mode === "restricted"
            ? request.companyAllowlist
            : [],
        companyBlocklist: request.companyBlocklist,
        negativeCompanyKeys: storedConfig.negativeCompanyKeys,
      },
    });
    atsCompaniesToSearch = noveltyPlan.companies;
  } catch (error) {
    dependencies.log?.("discovery.run.novelty_plan_failed", {
      runId,
      error: formatError(error),
    });
  }
  if (hasAtsLanes) {
    progressCounters.companiesTotal = atsCompaniesToSearch.length;
    progressCounters.companiesDone = 0;
    progressCounters.boardsDetected = 0;
    progressCounters.listingsSeen = 0;
    progressCounters.listingsProcessed = 0;
    progressCounters.leadsQualified = 0;
    progressCounters.matcherCalls = 0;
    progressSources.set("ats", {
      id: "ats",
      state: atsCompaniesToSearch.length === 0 ? "skipped" : "running",
      done: 0,
      total: atsCompaniesToSearch.length,
    });
  }

  // Only iterate ATS detection when an ATS lane is actually active. Browser-only
  // runs exclude every registered ATS source via effectiveSources, so iterating
  // here would waste a Browser Use call per company and inflate
  // loopCounters.atsScoutCount, which causes classifyFailureReason to
  // incorrectly tag zero-result browser_only runs as weak_ats_seed_quality.
  if (hasAtsLanes) {
  for (const company of atsCompaniesToSearch) {
    if (company.name) atsSearchedCompanies.add(company.name);
    const companyOrdinal = (progressCounters.companiesDone || 0) + 1;
    // VAL-LOOP-CORE-008: Emit scout stage start (first ATS company iteration)
    if (!stageProgress.detectStarted) {
      stageOrder.push(nextStage("scout"));
    }
    currentProgress = { kind: "company", label: `Company ${companyOrdinal} of ${atsCompaniesToSearch.length}` };
    checkpointRunProgress("scout");
    logProgress("discovery.run.ats_company_started", { runId, companyOrdinal });
    try {
      stageProgress.detectStarted = true;
      // VAL-LOOP-OBS-001: Increment ATS scout count for this company detection
      loopCounters.atsScoutCount += 1;
      const detections: DetectionResult[] = await withTimeout(
        "board_detection",
        "ats_sources",
        sourceTimeoutMs,
        (signal) =>
          dependencies.sourceAdapterRegistry.detectBoards(
            { company, run },
            config.effectiveSources,
            undefined,
            signal,
          ),
        runSignal,
      ).catch((error) => {
        if (error instanceof TimeoutError) {
          timeoutCounts.ats += 1;
          const message = `Board detection timed out after ${error.timeoutMs}ms for ${company.name}: ${error.message}`;
          warnings.push(message);
          dependencies.log?.("discovery.run.detect_timeout", {
            runId,
            company: company.name,
            timeoutMs: error.timeoutMs,
          });
          return [];
        }
        throw error;
      });
      stageProgress.detectCompleted = true;
      detectionCount += detections.length;
      progressCounters.boardsDetected = detectionCount;
      checkpointRunProgress("scout");
      logProgress("discovery.run.ats_detect_completed", {
        runId, companyOrdinal, boardsDetected: detections.length,
      });

      // Group detections by sourceId for efficient listing collection
      const detectionsBySource = new Map<AtsSourceId, DetectionResult[]>();
      for (const detection of detections) {
        const existing = detectionsBySource.get(detection.sourceId);
        if (existing) {
          existing.push(detection);
        } else {
          detectionsBySource.set(detection.sourceId, [detection]);
        }
      }

      // Process each source's detections
      for (const [sourceId, detectedBoards] of detectionsBySource) {
        const adapter = adapterMap.get(sourceId);
        const sourceDetections = detectedBoards.filter((detection) => {
          const boardKey = atsBoardKey(detection);
          if (!boardKey) return true;
          if (listedAtsBoards.has(boardKey)) {
            skippedAtsBoards.push(boardKey);
            return false;
          }
          listedAtsBoards.add(boardKey);
          return true;
        });
        if (sourceDetections.length === 0) continue;
        
        // Build board contexts for all detections from this source
        const boardContexts = sourceDetections.map((detection) =>
          buildBoardContext({ company, run }, detection)
        );
        
        const firstBoardUrl = boardContexts[0]?.boardUrl || `unknown:${sourceId}`;
        const extractionResult =
          extractionResultsBySource.get(sourceId) ||
          createExtractionResult(runId, sourceId, firstBoardUrl);

        try {
          stageProgress.listStarted = true;
          currentProgress = { kind: "source", label: sourceId };
          checkpointRunProgress("scout");
          logProgress("discovery.run.ats_list_started", {
            runId, companyOrdinal, sourceId, boardsDetected: sourceDetections.length,
          });
          
          let rawListings: RawListing[] = [];
          
          if (adapter) {
            // RUN-10/C4: collect every board settled, so one throwing board
            // keeps its siblings' listings. Per-board timeouts still resolve
            // to no listings; other failures are attributed below.
            const settled = await collectBoardListingsSettled(
              boardContexts.map((boardContext) => ({
                sourceId,
                sourceLabel: adapter.sourceLabel,
                boardUrl: boardContext.boardUrl,
                listJobs: () =>
                  withTimeout(
                    `listing_collection[${sourceId}]`,
                    sourceId,
                    sourceTimeoutMs,
                    (signal) => adapter.listJobs(boardContext, signal),
                    runSignal,
                  ).catch((error) => {
                    if (error instanceof TimeoutError) {
                      timeoutCounts.ats += 1;
                      logProgress("discovery.run.ats_list_timeout", { runId, companyOrdinal, sourceId, timeoutMs: error.timeoutMs });
                      return [];
                    }
                    throw error;
                  }),
              })),
            );
            rawListings = settled.listings;
            for (const failure of settled.failures) {
              const message = `Listing collection failed for ${failure.sourceId} board ${failure.boardUrl}: ${failure.message}`;
              extractionResult.warnings.push(message);
            }
          } else if (dependencies.sourceAdapterRegistry.collectListings) {
            // Fall back to registry.collectListings (for test mocks and legacy support)
            rawListings = await withTimeout(
              `listing_collection[${sourceId}]`,
              sourceId,
              sourceTimeoutMs,
              (signal) =>
                dependencies.sourceAdapterRegistry.collectListings!(
                  run,
                  sourceDetections,
                  signal,
                ),
              runSignal,
            ).catch((error) => {
              if (error instanceof TimeoutError) {
                timeoutCounts.ats += 1;
                const message = `Listing collection timed out for ${sourceId} after ${error.timeoutMs}ms: ${error.message}`;
                extractionResult.warnings.push(message);
                warnings.push(message);
                dependencies.log?.("discovery.run.list_timeout", {
                  runId,
                  sourceId,
                  timeoutMs: error.timeoutMs,
                });
                return [];
              }
              throw error;
            });
          } else {
            warnings.push(`No adapter registered for source ${sourceId} and no collectListings fallback available.`);
          }

          stageProgress.listCompleted = true;
          listingCount += rawListings.length;
          progressCounters.listingsSeen = listingCount;
          checkpointRunProgress("scout");
          logProgress("discovery.run.ats_list_completed", {
            runId, companyOrdinal, sourceId, listingsSeen: rawListings.length,
          });
          extractionResult.querySummary = uniqueJoin(
            boardContexts.map((bc) => bc.boardUrl),
          );
          extractionResult.stats.pagesVisited += sourceDetections.length;
          extractionResult.stats.leadsSeen += rawListings.length;

          for (const rawListing of rawListings) {
            const normalized = await normalizeRawListing(rawListing, run, {
              dependencies,
              matchingState,
              matcherTimeoutMs,
              abortSignal: runSignal,
            });
            trackCompanyLaneCount(
              companyLaneCounts,
              sourceId,
              rawListing.company || normalized.lead?.company || "",
              normalized.lead ? null : normalized.rejection || { reason: "unknown" },
            );
            if (normalized.matchUsedAi) {
              matchingState.aiMatchCallsUsed += 1;
            }
            progressCounters.matcherCalls = matchingState.aiMatchAttempts;
            progressCounters.listingsProcessed = (progressCounters.listingsProcessed || 0) + 1;
            if (!normalized.lead) {
              if (normalized.rejection) {
                recordRejection(
                  rejectionSummaryBySource,
                  sourceId,
                  rawListing,
                  normalized.rejection,
                  candidateLedger,
                );
              }
              checkpointListings();
              continue;
            }
            normalizedLeads.push(normalized.lead);
            candidateLedger.noteDescription(normalized.lead, rawListing.descriptionText);
            extractionResult.leads.push(normalized.lead);
            extractionResult.stats.leadsAccepted += 1;
            progressCounters.leadsQualified = (progressCounters.leadsQualified || 0) + 1;
            checkpointListings();
          }
        } catch (error) {
          const message = `Listing collection failed for ${sourceId}: ${error}`;
          extractionResult.warnings.push(message);
          warnings.push(message);
          logProgress("discovery.run.ats_list_failed", { runId, companyOrdinal, sourceId, error: error instanceof Error ? error.name : "unknown" });
        }

        extractionResultsBySource.set(sourceId, extractionResult);
      }

      // B7: successful ATS detection writes the company and its boards back
      // to memory so the next run seeds from them. Best-effort.
      if (detections.length > 0 && dependencies.discoveryMemoryStore) {
        try {
          await recordAtsCompanyMemory(
            dependencies.discoveryMemoryStore,
            company,
            detections,
            dependencies.now().toISOString(),
          );
        } catch (error) {
          dependencies.log?.("discovery.run.memory_company_write_failed", {
            runId,
            company: company.name,
            error: formatError(error),
          });
        }
      }
    } catch (error) {
      warnings.push(
        `Company detection failed for ${company.name}: ${formatError(error)}`,
      );
    } finally {
      progressCounters.companiesDone = (progressCounters.companiesDone || 0) + 1;
      progressSources.set("ats", {
        id: "ats", state: progressCounters.companiesDone === atsCompaniesToSearch.length ? "done" : "running",
        done: progressCounters.companiesDone, total: atsCompaniesToSearch.length,
      });
      currentProgress = undefined;
      checkpointRunProgress("scout");
      logProgress("discovery.run.ats_company_completed", {
        runId, companyOrdinal, companiesDone: progressCounters.companiesDone,
        listingsSeen: progressCounters.listingsSeen || 0,
        listingsProcessed: progressCounters.listingsProcessed || 0,
        matcherCalls: progressCounters.matcherCalls || 0,
        elapsedMs: Date.now() - Date.parse(startedAt),
      });
    }
  }
  }
  // Only boards actually skipped as already listed count; targets folded
  // together are reported on their own (two targets of one company can
  // point at two distinct boards, both listed).
  loopCounters.atsBoardDuplicatesSkipped = skippedAtsBoards.length;
  loopCounters.atsTargetsMerged = mergedAtsTargets;
  if (loopCounters.atsBoardDuplicatesSkipped > 0) {
    progressCounters.atsBoardDuplicatesSkipped =
      loopCounters.atsBoardDuplicatesSkipped;
  }
  if (loopCounters.atsBoardDuplicatesSkipped > 0 || mergedAtsTargets > 0) {
    dependencies.log?.("discovery.run.ats_board_duplicate_skipped", {
      runId,
      count: loopCounters.atsBoardDuplicatesSkipped,
      mergedTargets: mergedAtsTargets,
      skippedBoards: [...new Set(skippedAtsBoards)],
    });
  }

  // VAL-ROUTE-008/009: For unrestricted scope (empty companies with ATS lanes),
  // ensure ATS sources that attempted execution appear in sourceSummary even when
  // no boards were found with the empty company placeholder. This provides evidence
  // that the ATS lane attempted execution rather than being skipped.
  if (
    config.companies.length === 0 &&
    config.effectiveSources.some((sid) =>
      atsSourceIds.some((atsSourceId) => atsSourceId === sid),
    )
  ) {
    for (const atsSourceId of atsSourceIds) {
      if (
        config.effectiveSources.includes(atsSourceId) &&
        !extractionResultsBySource.has(atsSourceId)
      ) {
        const emptyResult = createExtractionResult(runId, atsSourceId, "");
        emptyResult.diagnostics = [
          ...(emptyResult.diagnostics || []),
          {
            code: "zero_results",
            context: `No boards detected for ${atsSourceId} in unrestricted scope (empty company target).`,
          },
        ];
        extractionResultsBySource.set(atsSourceId, emptyResult);
      }
    }
  }

  if (config.effectiveSources.includes("grounded_web")) {
    progressSources.set("grounded_web", { id: "grounded_web", state: "running" });
    progressCounters.leadsQualified ??= 0;
    progressCounters.matcherCalls ??= 0;
    // Skip grounded_web dispatch when there is literally nothing to search for:
    // no seed companies AND no role/keyword/location/remote/seniority intent.
    // Without this guard the placeholder-company substitution at line 1620 still
    // triggers the source, which then spends up to the full grounded timeout on
    // empty queries. Matches the "excluded by preset" skip-with-evidence shape
    // at lines 607-617. reasonCode in classifyFailureReason will correctly land
    // on weak_surface_discovery (no scouts, no scoredSurfaces) for this case.
    if (
      config.companies.length === 0 &&
      !hasNonBlankModifierIntent(config)
    ) {
      const skipMessage =
        "grounded_web skipped: no companies and no role/keyword intent configured";
      warnings.push(skipMessage);
      dependencies.log?.("discovery.run.grounded_skipped_empty_intent", {
        runId,
      });
      const skipResult = createExtractionResult(runId, "grounded_web", "");
      skipResult.warnings.push(skipMessage);
      extractionResultsBySource.set("grounded_web", skipResult);
      progressSources.set("grounded_web", { id: "grounded_web", state: "skipped" });
    } else {
      stageProgress.groundedStarted = true;
      // VAL-LOOP-CORE-008: Emit scout stage for browser discovery (if not already emitted)
      if (stageOrder.length === 0 || stageOrder[stageOrder.length - 1].phase !== "scout") {
        stageOrder.push(nextStage("scout"));
      }
      loopCounters.browserScoutCount += 1;
      checkpointRunProgress("scout", {
        ...budgetTracker.getStatus(),
        skippedCompanies: budgetTracker.getSkippedCompanies(),
      });

      // RUN-08: lightweight scout (search only). Deep extract waits for score.
      if (dependencies.groundedSearchClient) {
        const configuredScoutCompanies =
          config.companies.length > 0
            ? config.companies
            : [{ name: "" } as CompanyTarget];
        // B12: order scouts by prior memory yield (highest first, stable) so
        // the maxScoutSurfaces cap below skips the least promising companies.
        const scoutYield = buildScoutYieldMap(memorySnapshot);
        const companiesToSearch = [...configuredScoutCompanies].sort(
          (left, right) =>
            scoutYieldScore(right, scoutYield) - scoutYieldScore(left, scoutYield),
        );
        const scoutBudget = createExplorationBudgetTracker(
          DEFAULT_EXPLORATION_BUDGET,
        );
        const scoutBudgetSkipped: string[] = [];
        const scoutOne = async (company: CompanyTarget) => {
          const skipDiagnostic = budgetTracker.checkCompanySkip(company.name);
          if (skipDiagnostic) {
            warnings.push(`Budget skip: ${skipDiagnostic.context}`);
            return;
          }
          if (!scoutBudget.recordScoutSurface()) {
            scoutBudgetSkipped.push(company.name);
            return;
          }
          if (company.name) groundedSearchedCompanies.add(company.name);
          try {
            const searchResult = await withTimeout(
              `grounded_scout[${describeGroundedSearchScope(company)}]`,
              "grounded_web",
              sourceTimeoutMs,
              (signal) =>
                dependencies.groundedSearchClient!.search(company, run, {
                  signal,
                }),
              runSignal,
            );
            groundedScoutCache.push({ company, searchResult });
            if (Array.isArray(searchResult.searchQueries)) {
              groundedQueryCount += searchResult.searchQueries.length;
              observeQueryLabels(searchResult.searchQueries);
            }
          } catch (error) {
            groundedScoutFailures.set(company.name, error);
            if (error instanceof TimeoutError) {
              timeoutCounts.grounded_web += 1;
              const message = `Grounded web scout timed out after ${error.timeoutMs}ms: ${error.message}`;
              warnings.push(message);
              dependencies.log?.("discovery.run.grounded_scout_timeout", {
                runId,
                timeoutMs: error.timeoutMs,
              });
              return;
            }
            warnings.push(
              `Grounded web scout failed for ${describeGroundedSearchScope(company)}: ${formatError(error)}`,
            );
          }
        };
        const scoutCap = resolveConcurrencyCap(
          config.ultraPlanTuning?.parallelCompanyProcessingEnabled ?? false,
          companiesToSearch.length,
        );
        if (scoutCap === 1 || companiesToSearch.length <= 1) {
          for (const company of companiesToSearch) {
            await scoutOne(company);
          }
        } else {
          for (let i = 0; i < companiesToSearch.length; i += scoutCap) {
            const chunk = companiesToSearch.slice(i, i + scoutCap);
            await Promise.all(chunk.map((company) => scoutOne(company)));
          }
        }
        if (scoutBudgetSkipped.length > 0) {
          const maxScoutSurfaces = scoutBudget.getMaxScoutSurfaces();
          warnings.push(
            `Scout budget suppressed ${scoutBudgetSkipped.length} ${scoutBudgetSkipped.length === 1 ? "company" : "companies"} ` +
              `(maxScoutSurfaces=${maxScoutSurfaces}; skipped lowest memory yield first).`,
          );
          dependencies.log?.("discovery.run.scout_budget_exhausted", {
            runId,
            skipped: scoutBudgetSkipped.length,
            maxScoutSurfaces,
            skippedCompanies: [...scoutBudgetSkipped].sort(),
          });
        }
      }
      pendingGroundedExploit = true;
    }
  }

  // Layer 5 Tier-1: SerpApi Google Jobs lane. Runs profile-wide (role +
  // location driven), not company-scoped. Bypasses Gemini extraction — the
  // SerpApi response is already structured JobPosting data. Listings flow
  // through the same normalize/matcher/rank pipeline as other lanes.
  if (config.effectiveSources.includes(SERPAPI_GOOGLE_JOBS_SOURCE_ID)) {
    progressSources.set(SERPAPI_GOOGLE_JOBS_SOURCE_ID, { id: SERPAPI_GOOGLE_JOBS_SOURCE_ID, state: "running" });
    checkpointRunProgress("scout");
    const extractionResult = createExtractionResult(
      runId,
      SERPAPI_GOOGLE_JOBS_SOURCE_ID,
      "",
    );
    if (!String(dependencies.runtimeConfig.serpApiKey || "").trim()) {
      extractionResult.diagnostics = [
        ...(extractionResult.diagnostics || []),
        {
          code: "zero_results",
          context:
            "serpapi_google_jobs skipped because SERPAPI_API_KEY is not configured.",
        },
      ];
      dependencies.log?.("discovery.run.serpapi_google_jobs_skipped", {
        runId,
        reason: "missing_api_key",
      });
      progressSources.set(SERPAPI_GOOGLE_JOBS_SOURCE_ID, { id: SERPAPI_GOOGLE_JOBS_SOURCE_ID, state: "skipped" });
    } else {
      try {
        const serpResult = await collectSerpApiGoogleJobsListings({
          profile: {
            targetRoles: [...config.targetRoles],
            includeKeywords: [...config.includeKeywords],
            seniority: config.seniority,
            locations: [...config.locations],
            remotePolicy: config.remotePolicy,
          },
          runtimeConfig: dependencies.runtimeConfig,
          log: dependencies.log,
          querySeed: request.variationKey || runId,
          onQueryProgress: ({ state, done, total }) => {
            progressCounters.queriesTotal = total;
            progressCounters.queriesDone = done;
            currentProgress = state === "running"
              ? { kind: "query", label: `Query ${done + 1} of ${total}` }
              : undefined;
            progressSources.set(SERPAPI_GOOGLE_JOBS_SOURCE_ID, {
              id: SERPAPI_GOOGLE_JOBS_SOURCE_ID, state: "running", done, total,
            });
            checkpointRunProgress("scout");
          },
        });
        serpQueryCount = serpResult.stats.queryCount;
        if (Array.isArray(serpResult.listings)) {
          observeQueryLabels(serpResult.listings
            .map((listing) => listing?.query)
            .filter((query): query is string => typeof query === "string"));
        }
        extractionResult.warnings.push(...serpResult.warnings);
        extractionResult.stats.leadsSeen = serpResult.rawListings.length;
        progressCounters.listingsSeen = (progressCounters.listingsSeen || 0) + serpResult.rawListings.length;
        progressCounters.listingsProcessed ??= 0;
        progressCounters.leadsQualified ??= 0;
        progressCounters.matcherCalls ??= 0;
        checkpointRunProgress("scout");
        let serpHintOnlySkipped = 0;
        for (const rawListing of serpResult.rawListings) {
          // Enforce the hint-only invariant on the SerpApi lane: only direct
          // employer/ATS URLs may be written. Third-party boards/aggregators
          // and Google share links (hint_only/blocked) are never written
          // directly to the sheet, matching the grounded lane's policy.
          const sourcePolicy = classifyCareerSurfaceSourcePolicy(
            String(rawListing.url || ""),
          );
          if (sourcePolicy !== "extractable") {
            serpHintOnlySkipped += 1;
            candidateLedger.addRejected({
              sourceId: SERPAPI_GOOGLE_JOBS_SOURCE_ID,
              listing: rawListing,
              reason: "non_extractable",
              detail: sourcePolicy,
            });
            dependencies.log?.("discovery.run.serpapi_non_extractable_skipped", {
              runId,
              url: rawListing.url,
              sourcePolicy,
            });
            progressCounters.listingsProcessed += 1;
            checkpointListings();
            continue;
          }
          const normalized = await normalizeRawListing(rawListing, run, {
            dependencies,
            matchingState,
            matcherTimeoutMs,
            abortSignal: runSignal,
          });
          trackCompanyLaneCount(
            companyLaneCounts,
            SERPAPI_GOOGLE_JOBS_SOURCE_ID,
            rawListing.company || normalized.lead?.company || "",
            normalized.lead ? null : normalized.rejection || { reason: "unknown" },
          );
          if (normalized.matchUsedAi) {
            matchingState.aiMatchCallsUsed += 1;
          }
          progressCounters.matcherCalls = matchingState.aiMatchAttempts;
          progressCounters.listingsProcessed += 1;
          if (!normalized.lead) {
            if (normalized.rejection) {
              recordRejection(
                rejectionSummaryBySource,
                SERPAPI_GOOGLE_JOBS_SOURCE_ID,
                rawListing,
                normalized.rejection,
                candidateLedger,
              );
            }
            checkpointListings();
            continue;
          }
          normalizedLeads.push(normalized.lead);
          candidateLedger.noteDescription(normalized.lead, rawListing.descriptionText);
          extractionResult.leads.push(normalized.lead);
          extractionResult.stats.leadsAccepted += 1;
          progressCounters.leadsQualified += 1;
          checkpointListings();
        }
        if (serpHintOnlySkipped > 0) {
          extractionResult.warnings.push(
            `serpapi_google_jobs: skipped ${serpHintOnlySkipped} non-extractable (hint-only/blocked) URL(s) to preserve the direct-write invariant.`,
          );
        }
        listingCount += serpResult.rawListings.length;
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        extractionResult.warnings.push(
          `serpapi_google_jobs lane failed: ${message}`,
        );
        dependencies.log?.("discovery.run.serpapi_google_jobs_lane_failed", {
          runId,
          message,
        });
      }
    }
    currentProgress = undefined;
    progressSources.set(SERPAPI_GOOGLE_JOBS_SOURCE_ID, {
      id: SERPAPI_GOOGLE_JOBS_SOURCE_ID,
      state: progressSources.get(SERPAPI_GOOGLE_JOBS_SOURCE_ID)?.state === "skipped" ? "skipped" : "done",
      ...(progressCounters.queriesDone !== undefined ? { done: progressCounters.queriesDone } : {}),
      ...(progressCounters.queriesTotal !== undefined ? { total: progressCounters.queriesTotal } : {}),
    });
    checkpointRunProgress("scout");
    extractionResultsBySource.set(
      SERPAPI_GOOGLE_JOBS_SOURCE_ID,
      extractionResult,
    );
  }

  // VAL-LOOP-SCORE-001/003/005: Apply frontier scoring and exploit target selection
  // before deep extraction. This ensures only selected exploit targets receive
  // deep extraction work, and exploration budgets are enforced.
  //
  // RUN-08/B2: the exploit budget gates un-extracted grounded scout candidates
  // only. ATS and SerpApi leads are already extracted, normalized and scored
  // when they reach this stage, so they bypass selection entirely and flow to
  // selectLeadsForWrite, where maxLeadsPerRun caps the write set.
  const groundedScoutCandidates = groundedScoutCache.flatMap(
    (entry) => entry.searchResult.candidates || [],
  );
  let selectedGroundedUrls = new Set<string>();
  if (groundedScoutCandidates.length > 0) {
    // VAL-LOOP-CORE-008: Emit score stage (frontier scoring begins)
    stageOrder.push(nextStage("score"));

    // Build DiscoveryIntent from config for scoring
    const intent: DiscoveryIntent = {
      intentKey: memoryIntentKey,
      targetRoles: config.targetRoles || [],
      includeKeywords: config.includeKeywords || [],
      excludeKeywords: config.excludeKeywords || [],
      locations: config.locations || [],
      remotePolicy: config.remotePolicy || "",
      seniority: config.seniority || "",
      sourcePreset: config.sourcePreset,
    };

    // B7: resolve each scout hit's company yield from intent coverage so
    // prior runs bias frontier selection toward proven companies.
    const frontierYields = buildScoutYieldMap(memorySnapshot);
    const scoutCompanyByUrl = new Map<string, CompanyTarget>();
    for (const entry of groundedScoutCache) {
      for (const candidate of entry.searchResult.candidates || []) {
        if (candidate.url && !scoutCompanyByUrl.has(candidate.url)) {
          scoutCompanyByUrl.set(candidate.url, entry.company);
        }
      }
    }

    // Build frontier candidates from lightweight scout hits only
    const frontierCandidates: FrontierCandidate[] = [];
    for (const scoutCandidate of groundedScoutCandidates) {
      if (!scoutCandidate.url) continue;
      if (frontierCandidates.some((candidate) => candidate.url === scoutCandidate.url)) {
        continue;
      }
      const scoutCompany = scoutCompanyByUrl.get(scoutCandidate.url);
      const priorAcceptedYield = scoutCompany
        ? frontierPriorYield(scoutCompany, frontierYields)
        : undefined;
      frontierCandidates.push(
        groundedCandidateToFrontierCandidate(
          scoutCandidate,
          startedAt,
          priorAcceptedYield,
        ),
      );
    }

    // Apply exploit target selection with exploration budget
    const selectionResult = selectExploitTargets(
      frontierCandidates,
      DEFAULT_EXPLORATION_BUDGET,
      intent,
    );

    // VAL-LOOP-CORE-008: Emit exploit stage (deep extraction on selected targets)
    stageOrder.push(nextStage("exploit"));

    // VAL-LOOP-OBS-001: Populate loop counters from selection telemetry
    loopCounters.scoredSurfaces = selectionResult.telemetry.totalCandidates;
    loopCounters.selectedExploitTargets = selectionResult.telemetry.selectedCount;
    loopCounters.exploitSuppressions =
      selectionResult.telemetry.budgetRejectedCount +
      selectionResult.telemetry.qualityRejectedCount;

    // VAL-LOOP-SCORE-005: only selected exploit targets receive deep extraction
    selectedGroundedUrls = new Set(
      selectionResult.selectedTargets
        .map((target) => target.url)
        .filter((url): url is string => Boolean(url)),
    );

    // Build suppression diagnostics for rejected candidates
    for (const candidate of selectionResult.rejectedCandidates) {
      if (candidate.suppressionReasons.length > 0) {
        const diagnostic: ExtractionDiagnostic = {
          code: "threshold_suppressed",
          context: `Candidate ${candidate.candidateId} suppressed: ${candidate.suppressionReasons.join("; ")}`,
        };
        // Find the corresponding source and add diagnostic
        const sourceId = candidate.sourceId;
        if (!isSupportedSourceId(sourceId)) continue;
        const existingResult = extractionResultsBySource.get(sourceId);
        if (existingResult) {
          existingResult.diagnostics = [...(existingResult.diagnostics || []), diagnostic];
        }
      }
    }

    // Log selection telemetry
    dependencies.log?.("discovery.run.exploit_selection_completed", {
      runId,
      totalCandidates: selectionResult.telemetry.totalCandidates,
      atsCandidates: selectionResult.telemetry.atsCandidates,
      browserCandidates: selectionResult.telemetry.browserCandidates,
      selectedCount: selectionResult.telemetry.selectedCount,
      budgetRejectedCount: selectionResult.telemetry.budgetRejectedCount,
      qualityRejectedCount: selectionResult.telemetry.qualityRejectedCount,
      deterministic: selectionResult.telemetry.deterministic,
      finalBudgetUsage: selectionResult.finalBudgetUsage,
    });

    dependencies.log?.("discovery.run.frontier_filtering", {
      runId,
      originalCandidateCount: frontierCandidates.length,
      selectedCandidateCount: selectionResult.telemetry.selectedCount,
      suppressedCount: selectionResult.telemetry.budgetRejectedCount +
        selectionResult.telemetry.qualityRejectedCount,
      bypassedLeadCount: normalizedLeads.length,
    });

    // B2: exploit-budget suppression is no longer silent. ATS/SerpApi leads
    // bypass selection, so any suppression here is a grounded scout candidate
    // that will not be deep-extracted.
    if (selectionResult.telemetry.budgetRejectedCount > 0) {
      warnings.push(
        `Exploit budget suppressed ${selectionResult.telemetry.budgetRejectedCount} grounded candidate(s) ` +
          `(${selectionResult.telemetry.selectedCount} selected of ${selectionResult.telemetry.totalCandidates} scouted).`,
      );
    }
  } else {
    checkpointRunProgress("score");
    if (pendingGroundedExploit) {
      // No scouted candidates to rank; still emit exploit so deep extract can
      // attribute empty/unavailable grounded work.
      stageOrder.push(nextStage("exploit"));
    } else {
      checkpointRunProgress("exploit");
    }
  }

  if (pendingGroundedExploit) {
    const exploitDependencies = wrapGroundedSearchClientForExploit(
      dependencies,
      groundedScoutCache,
      selectedGroundedUrls,
      groundedScoutFailures,
    );
    const groundedResult = await runGroundedWebDiscovery(
      run,
      exploitDependencies,
      rejectionSummaryBySource,
      matchingState,
      { sourceTimeoutMs, matcherTimeoutMs, abortSignal: runSignal },
      budgetTracker,
      {
        exploitCompanyFilter: (company) =>
          companyHasExploitTargets(
            company.name,
            groundedScoutCache,
            selectedGroundedUrls,
          ),
        companyLaneCounts,
        candidateLedger,
      },
    ).catch((error) => {
      if (error instanceof TimeoutError) {
        const message = `Grounded web discovery timed out after ${error.timeoutMs}ms: ${error.message}`;
        warnings.push(message);
        dependencies.log?.("discovery.run.grounded_timeout", {
          runId,
          timeoutMs: error.timeoutMs,
        });
        return {
          extractionResult: createExtractionResult(run.runId, "grounded_web", ""),
          normalizedLeads: [],
          listingCount: 0,
          timeoutCount: 1,
        };
      }
      throw error;
    });
    stageProgress.groundedCompleted = true;
    listingCount += groundedResult.listingCount;
    groundedProcessedCount = groundedResult.listingCount;
    timeoutCounts.grounded_web += groundedResult.timeoutCount;
    if (groundedResult.extractionResult) {
      extractionResultsBySource.set(
        "grounded_web",
        groundedResult.extractionResult,
      );
    }
    normalizedLeads.push(...groundedResult.normalizedLeads);
    progressCounters.leadsQualified = (progressCounters.leadsQualified || 0) + groundedResult.normalizedLeads.length;
    progressSources.set("grounded_web", { id: "grounded_web", state: "done" });
    currentProgress = undefined;
    checkpointRunProgress("exploit");
  }

  // Add skip evidence for sources excluded by the preset (VAL-ROUTE-006)
  const excludedSources = config.enabledSources.filter(
    (sourceId) => !config.effectiveSources.includes(sourceId),
  );
  for (const excludedSourceId of excludedSources) {
    if (!extractionResultsBySource.has(excludedSourceId)) {
      const skipResult = createExtractionResult(runId, excludedSourceId, "");
      // Name the real cause: the per-run opt-out, not the preset, is what
      // turns grounded_web off under browser_plus_ats (Stage 2a).
      skipResult.warnings.push(
        excludedSourceId === "grounded_web" && groundedWebOptedOut
          ? `Source grounded_web was turned off for this run (groundedWebEnabled: false) and did not execute.`
          : `Source ${excludedSourceId} was excluded by preset '${config.sourcePreset}' and did not execute.`,
      );
      extractionResultsBySource.set(excludedSourceId, skipResult);
    }
  }

  const [dedupedLeads, crossLaneDuplicates, duplicateGroups, duplicateLeads] =
    dedupeNormalizedLeads(normalizedLeads);
  candidateLedger.addLeads(duplicateLeads, "duplicate");
  loopCounters.crossLaneDuplicates = crossLaneDuplicates;
  loopCounters.duplicateSuppressions = normalizedLeads.length - dedupedLeads.length;
  const restrictedCompanyAllowlist =
    config.allowlistResolution?.mode === "restricted"
      ? [...config.companies, ...(config.atsCompanies || [])].flatMap(
          (company) => [
            company.name,
            company.companyKey,
            company.normalizedName,
            ...(company.aliases || []),
            ...(company.domains || []).filter(
              (domain) => !isSharedAtsCompanyDomain(domain),
            ),
          ].filter((value): value is string => Boolean(value)),
        )
      : [];
  const hasCompanyRestrictions =
    Boolean(restrictedCompanyAllowlist?.length) ||
    Boolean(request.companyBlocklist?.length);
  const isLeadInCompanyScope = (lead: NormalizedLead): boolean => {
    if (!hasCompanyRestrictions) return true;
    let domain = "";
    try {
      domain = new URL(lead.url).hostname;
    } catch {
      domain = "";
    }
    return resolveEffectiveCompanyPools({
      companies: [{
        name: lead.company,
        companyKey: lead.metadata.companyKey,
        domains: domain ? [domain] : [],
      }],
      companyAllowlist: restrictedCompanyAllowlist,
      companyBlocklist: request.companyBlocklist,
    }).companies.length > 0;
  };
  const companyScopedLeads = hasCompanyRestrictions
    ? dedupedLeads.filter(isLeadInCompanyScope)
    : dedupedLeads;
  qualifiedLeadsForCatalog = companyScopedLeads;
  if (companyScopedLeads.length !== dedupedLeads.length) {
    const scoped = new Set(companyScopedLeads);
    candidateLedger.addLeads(
      dedupedLeads.filter((lead) => !scoped.has(lead)),
      "rejected",
      "company_restricted",
    );
    dependencies.log?.("discovery.run.company_restrictions_filtered", {
      runId,
      suppressedCount: dedupedLeads.length - companyScopedLeads.length,
      allowlistRestricted: Boolean(restrictedCompanyAllowlist?.length),
      blocklistRestricted: Boolean(request.companyBlocklist?.length),
    });
  }
  // DISCAT Fix-A: a listing this sheet already holds must not crowd out new
  // ones. Slots fill in tiers: novel fresh leads, then eligible backlog, then
  // re-sightings of written rows (which still refresh their Sheet row when a
  // slot is left).
  const previouslyWritten = await findPreviouslyWrittenLeads({
    store: dependencies.discoveryMemoryStore,
    runId,
    sheetId: config.sheetId,
    leads: companyScopedLeads,
    log: dependencies.log,
  });
  const novelLeads = companyScopedLeads.filter(
    (lead) => !previouslyWritten.has(lead),
  );
  const reseenLeads = companyScopedLeads.filter((lead) =>
    previouslyWritten.has(lead),
  );
  // Sol r3 B5 / r1 B20: under remote-only with a cap, "remote not stated"
  // leads sit out the first selection, so they neither take a slot from a
  // confirmed-remote backlog lead nor use up a company's concentration
  // limit before its confirmed-remote openings are picked. They compete for
  // whatever slots remain after backlog promotion.
  const deferUnstated =
    effectiveWorkMode(config) === "remote_only" && config.maxLeadsPerRun > 0;
  const selectionPool = config.maxLeadsPerRun > 0 ? novelLeads : companyScopedLeads;
  if (deferUnstated) flagRemoteNotStated(selectionPool, "remote_only");
  const deferredUnstated = deferUnstated ? selectionPool.filter(isRemoteNotStated) : [];
  let leadsToWrite = selectLeadsForWrite(
    deferUnstated ? selectionPool.filter((lead) => !isRemoteNotStated(lead)) : selectionPool,
    config,
  );
  const maxLeadCapApplied =
    config.maxLeadsPerRun > 0 && companyScopedLeads.length > config.maxLeadsPerRun;
  if (maxLeadCapApplied) {
    dependencies.log?.("discovery.run.write_selection_capped", {
      runId,
      maxLeadsPerRun: config.maxLeadsPerRun,
      dedupedLeadCount: companyScopedLeads.length,
      leadsToWriteCount: leadsToWrite.length,
      suppressedByCap: companyScopedLeads.length - leadsToWrite.length,
    });
  }
  // DISCAT D3: qualified leads the cap (or the concentration limits) left out
  // are backlog; free write slots fill from earlier runs' fresh backlog.
  const selectedForWrite = new Set(leadsToWrite);
  const backlogLeads = companyScopedLeads.filter(
    (lead) => !selectedForWrite.has(lead),
  );
  const backlogPromotion = await selectBacklogPromotions({
    store: dependencies.discoveryMemoryStore,
    runId,
    sheetId: config.sheetId,
    // A backlog lead is promoted only under the filters it passed, and it is
    // revalidated against today's exclude keywords and profile prefilter.
    intentKey: memoryIntentKey,
    userProfile: config.userProfile,
    excludeKeywordsFor: (lead) => {
      const companyKey = normalizeCompanyKey(lead.company || "");
      return [
        ...(config.excludeKeywords || []),
        ...config.companies
          .filter((company) => normalizeCompanyKey(company.name) === companyKey)
          .flatMap((company) => company.excludeKeywords || []),
      ];
    },
    now: dependencies.now().toISOString(),
    slots:
      config.maxLeadsPerRun > 0
        ? config.maxLeadsPerRun - leadsToWrite.length
        : 0,
    excludeFingerprintKeys: [
      ...candidateLedger.entries().map((entry) => entry.fingerprintKey),
      ...normalizedLeads.map(leadFingerprintKey),
    ],
    accept: isLeadInCompanyScope,
    log: dependencies.log,
  });
  if (backlogPromotion.leads.length > 0) {
    leadsToWrite = [...leadsToWrite, ...backlogPromotion.leads];
  }
  if (deferUnstated) {
    // Every confirmed-remote lead (fresh, promoted, then one written before
    // and seen again) outranks every unstated lead (r2 B23). The remaining
    // slots go to the best unstated leads, fresh or promoted, under the
    // usual concentration limits.
    flagRemoteNotStated(leadsToWrite, "remote_only");
    flagRemoteNotStated(reseenLeads, "remote_only");
    let confirmed = leadsToWrite.filter((lead) => !isRemoteNotStated(lead));
    const confirmedReseen = reseenLeads.filter((lead) => !isRemoteNotStated(lead));
    if (confirmedReseen.length > 0 && confirmed.length < config.maxLeadsPerRun) {
      confirmed = selectLeadsForWrite(confirmedReseen, config, confirmed);
    }
    const unstated = [...deferredUnstated, ...leadsToWrite.filter(isRemoteNotStated)];
    leadsToWrite =
      unstated.length > 0 && confirmed.length < config.maxLeadsPerRun
        ? selectLeadsForWrite(unstated, config, confirmed)
        : confirmed;
  }
  if (backlogPromotion.leads.length > 0) {
    dependencies.log?.("discovery.run.backlog_promoted", {
      runId,
      sheetId: config.sheetId,
      count: backlogPromotion.leads.length,
    });
  }
  if (config.maxLeadsPerRun > 0 && reseenLeads.length > 0) {
    const beforeReseen = leadsToWrite.length;
    const alreadySelected = new Set(leadsToWrite);
    const remainingReseen = reseenLeads.filter((lead) => !alreadySelected.has(lead));
    if (beforeReseen < config.maxLeadsPerRun && remainingReseen.length > 0) {
      leadsToWrite = selectLeadsForWrite(remainingReseen, config, leadsToWrite);
    }
    dependencies.log?.("discovery.run.write_selection_novelty", {
      runId,
      sheetId: config.sheetId,
      novel: novelLeads.length,
      novelSelected: beforeReseen - backlogPromotion.leads.length,
      backlogPromoted: backlogPromotion.leads.length,
      reseenWritten: reseenLeads.length,
      reseenSelected: leadsToWrite.length - beforeReseen,
    });
  }
  dependencies.log?.("discovery.run.write_started", {
    runId,
    sheetId: config.sheetId,
    normalizedLeadCount: normalizedLeads.length,
    dedupedLeadCount: companyScopedLeads.length,
    leadsToWriteCount: leadsToWrite.length,
    maxLeadsPerRun: config.maxLeadsPerRun,
    maxLeadCapApplied,
  });

  throwIfRunCancelled(dependencies.abortSignal);
  // Stage 2e: these rows were chosen by this search, so the writer may
  // explain why in Notes (O). In place: the run tracks leads by identity.
  const targetRoles = (config.targetRoles || []).map((role) => String(role || "").trim()).filter(Boolean);
  const matchesTargetRoles = (title: string) => titleMatchesTargetRoles(title, targetRoles);
  for (const lead of leadsToWrite) {
    if (!lead.metadata) continue;
    const bucket = inferRemoteBucket({
      remoteBucket: lead.metadata.remoteBucket,
      location: lead.location,
      title: lead.title,
    });
    lead.metadata.whyPicked = buildWhyPickedLine(lead, bucket, {
      matchesTargetRoles: matchesTargetRoles(String(lead.title || "")),
    });
  }
  if (leadsToWrite.length) dependencies.checkpointSelectedLeads?.(config.sheetId, leadsToWrite);
  checkpointRunProgress("write");
  let writeResult: PipelineWriteResult;
  if (leadsToWrite.length === 0) {
    writeResult = {
      sheetId: config.sheetId,
      appended: 0,
      updated: 0,
      skippedDuplicates: 0,
      skippedBlacklist: 0,
      warnings: [],
    };
  } else {
    try {
      writeResult = await dependencies.pipelineWriter.write(
        config.sheetId,
        leadsToWrite,
      );
    } catch (error) {
      let cause: unknown = error;
      for (let depth = 0; depth < 3 && cause instanceof Error && !(cause instanceof GoogleTransportError); depth++) {
        cause = cause.cause;
      }
      const transport = cause instanceof GoogleTransportError ? cause : null;
      const message = (error instanceof Error ? error.message : String(error)).slice(0, 2048);
      if (error instanceof SheetWriteError) {
        dependencies.log?.("discovery.run.write_failed", {
          runId,
          sheetId: config.sheetId,
          phase: error.phase,
          httpStatus: error.httpStatus,
          message,
          ...(transport ? { code: transport.code, host: transport.host } : {}),
        });
        // Build a writeResult with the error info so it can be stored in status.
        // Also add a warning so the lifecycle state becomes "partial".
        const partialResult = error.partialResult;
        writeResult = {
          sheetId: config.sheetId,
          appended: partialResult?.appended ?? 0,
          updated: partialResult?.updated ?? 0,
          skippedDuplicates: partialResult?.skippedDuplicates ?? 0,
          skippedBlacklist: partialResult?.skippedBlacklist ?? 0,
          ...(partialResult?.writtenLinks
            ? {
                writtenLinks: partialResult.writtenLinks,
                skippedLinks: partialResult.skippedLinks || [],
              }
            : {}),
          warnings: [
            ...(partialResult?.warnings ?? []).map((warning) => warning.slice(0, 2048)),
            `Sheet write failed during ${error.phase} phase: ${message}`.slice(0, 2048),
          ],
          writeError: {
            phase: error.phase,
            message,
            httpStatus: error.httpStatus,
            detail: error.detail?.slice(0, 2048),
            ...(transport ? { code: transport.code, host: transport.host } : {}),
          },
        };
      } else {
        const phase = /token|OAuth/i.test(error instanceof Error ? error.message : "") ? "token" : "read";
        dependencies.log?.("discovery.run.write_failed", {
          runId, sheetId: config.sheetId, phase, message,
          ...(transport ? { code: transport.code, host: transport.host } : {}),
        });
        writeResult = {
          sheetId: config.sheetId, appended: 0, updated: 0,
          skippedDuplicates: 0, skippedBlacklist: 0,
          warnings: [`Sheet write failed during ${phase} phase: ${message}`.slice(0, 2048)],
          writeError: {
            phase, message,
            ...(transport ? { code: transport.code, host: transport.host } : {}),
          },
        };
      }
    }
  }
  // DISCAT C1: what the Sheet actually did with each selected lead. Only
  // leads the Sheet appended or updated count as written; a blacklisted lead
  // is rejected, a skipped duplicate is a duplicate, and a lead the write
  // never landed stays backlog so a later run can retry it.
  const leadWriteFates = resolveLeadWriteFates(leadsToWrite, writeResult);
  recordWriteFatesInLedger = () => {
    const promotedLeads = new Set(backlogPromotion.leads);
    candidateLedger.addLeads(backlogLeads, "backlog");
    for (const lead of leadsToWrite) {
      const fate = leadWriteFates.get(lead) || { status: "backlog", reason: "" };
      // A promoted lead is already a backlog row: written becomes `promoted`
      // below, and an unlanded one simply stays backlog.
      if (promotedLeads.has(lead) && (fate.status === "written" || fate.status === "backlog")) {
        continue;
      }
      candidateLedger.addLeads([lead], fate.status, fate.reason);
    }
    return backlogPromotion.fingerprintKeys.filter(
      (_key, index) =>
        leadWriteFates.get(backlogPromotion.leads[index])?.status === "written",
    );
  };
  // HOLES HUNT (INTERFACE-HUNTS §6): what each explore and exploit slot
  // yielded on the ATS lanes, recorded so the next run knows it was tried.
  let exploration: DiscoveryRunExploration | undefined;
  if (noveltyPlan) {
    const listingsSeenByCompany = new Map<string, number>();
    for (const [key, counts] of companyLaneCounts) {
      const separator = key.indexOf("\0");
      if (separator < 0) continue;
      if (determineSourceLaneFromId(key.slice(0, separator)) !== "ats_provider") continue;
      const companyKey = key.slice(separator + 1);
      listingsSeenByCompany.set(
        companyKey,
        (listingsSeenByCompany.get(companyKey) || 0) + counts.seen,
      );
    }
    const leadsWrittenByCompany = new Map<string, number>();
    let totalLeadsWritten = 0;
    for (const lead of leadsToWrite) {
      if (leadWriteFates.get(lead)?.status !== "written") continue;
      totalLeadsWritten += 1;
      if (determineSourceLaneFromId(lead.sourceId) !== "ats_provider") continue;
      const companyKey = normalizeCompanyKey(lead.company || "");
      if (!companyKey) continue;
      leadsWrittenByCompany.set(
        companyKey,
        (leadsWrittenByCompany.get(companyKey) || 0) + 1,
      );
    }
    const novelty = summarizeNoveltyYield(noveltyPlan, {
      listingsSeenByCompany,
      leadsWrittenByCompany,
      totalListingsSeen: listingCount,
      totalLeadsWritten,
    });
    exploration = novelty.exploration;
    if (dependencies.noveltyMemory) {
      try {
        dependencies.noveltyMemory.recordNoveltySlots({
          runId,
          recordedAt: dependencies.now().toISOString(),
          share: noveltyPlan.share,
          slots: novelty.slots,
        });
      } catch (error) {
        dependencies.log?.("discovery.run.novelty_record_failed", {
          runId,
          error: formatError(error),
        });
      }
    }
  }
  dependencies.log?.("discovery.run.write_completed", {
    runId,
    sheetId: config.sheetId,
    appended: writeResult.appended,
    updated: writeResult.updated,
    skippedDuplicates: writeResult.skippedDuplicates,
    skippedBlacklist: writeResult.skippedBlacklist,
    warningCount: writeResult.warnings.length,
    sourceSummary: buildSourceSummary(
      extractionResultsBySource,
      rejectionSummaryBySource,
    ).map((entry) => ({
      sourceId: entry.sourceId,
      pagesVisited: entry.pagesVisited,
      leadsSeen: entry.leadsSeen,
      leadsAccepted: entry.leadsAccepted,
      leadsRejected: entry.leadsRejected,
      warningCount: entry.warnings.length,
      ...(entry.warnings.length ? { warnings: entry.warnings } : {}),
      ...(entry.rejectionSummary ? { rejectionSummary: entry.rejectionSummary } : {}),
    })),
  });

  const lifecycleWarnings = [...warnings, ...writeResult.warnings];
  warnings.push(...writeResult.warnings);
  for (const extractionResult of extractionResultsBySource.values()) {
    warnings.push(...extractionResult.warnings);
    lifecycleWarnings.push(
      ...extractionResult.warnings.filter((warning) =>
        isRunDegradingExtractionWarning(
          extractionResult,
          warning,
          leadsToWrite.length,
        ),
      ),
    );
  }

  const completedAt = dependencies.now().toISOString();
  const lifecycleState = determineLifecycleState(
    leadsToWrite.length,
    lifecycleWarnings,
  );

  // VAL-LOOP-CORE-008: Emit learn stage (memory persistence begins)
  stageOrder.push(nextStage("learn"));

  // VAL-LOOP-OBS-001: Aggregate hint/third-party/junk counters from sourceSummary diagnostics
  // and per-source telemetry fields.
  // NOTE: duplicateSuppressions is NOT aggregated here from per-source duplicateListingsSuppressed
  // because that field tracks intra-source dedup BEFORE normalization, which is a different
  // dimension from the cross-source dedup (loopCounters.duplicateSuppressions set above).
  // Per-source duplicate suppression is available in sourceSummary[].duplicateListingsSuppressed.
  for (const source of buildSourceSummary(extractionResultsBySource, rejectionSummaryBySource)) {
    loopCounters.hintMetrics += source.hintOnlyCandidatesSeen || 0;
    loopCounters.thirdPartyBlocks += source.thirdPartyExtractionsBlocked || 0;
    loopCounters.junkHostSuppressions += source.junkHostsSuppressed || 0;
    // duplicateListingsSuppressed per source is NOT added to loopCounters.duplicateSuppressions
    // to avoid conflating two different dedupe dimensions:
    // - loopCounters.duplicateSuppressions: cross-source duplicate suppression (post-normalization)
    // - source.duplicateListingsSuppressed: intra-source duplicate suppression (pre-normalization)
  }

  // VAL-LOOP-MEM-002: Persist exploit outcomes and rejection summaries after run completion
  // This captures per-surface, per-run outcome data for future ranking and selection
  const discoveryMemoryStore = dependencies.discoveryMemoryStore;
  if (discoveryMemoryStore) {
    const writeExploitOutcome = discoveryMemoryStore.writeExploitOutcome?.bind(
      discoveryMemoryStore,
    );
    const learnRoleFamilyFromLead =
      discoveryMemoryStore.learnRoleFamilyFromLead?.bind(discoveryMemoryStore);
    const learnRoleFamilyNearMisses =
      discoveryMemoryStore.learnRoleFamilyNearMisses?.bind(discoveryMemoryStore);
    const intentKey = memoryIntentKey;
    let persistedOutcomeCount = 0;
    let skippedOutcomeCount = 0;

    // B7: one exploit outcome row per (source, company) so each row is
    // attributed to the company it describes instead of the source's first
    // lead. Per-company counts come from the lane tracking above.
    const leadsBySourceCompany = new Map<
      string,
      {
        sourceId: string;
        companyKey: string;
        leads: NormalizedLead[];
        firstLead: NormalizedLead;
      }
    >();
    for (const [sourceId, extractionResult] of extractionResultsBySource) {
      for (const lead of extractionResult.leads) {
        const companyKey = normalizeCompanyKey(lead.company || "");
        if (!companyKey) continue;
        const key = `${sourceId}\u0000${companyKey}`;
        const group = leadsBySourceCompany.get(key);
        if (group) {
          group.leads.push(lead);
        } else {
          leadsBySourceCompany.set(key, {
            sourceId,
            companyKey,
            leads: [lead],
            firstLead: lead,
          });
        }
      }
    }

    // Persist exploit outcome for each source that produced results
    for (const [sourceId, extractionResult] of extractionResultsBySource) {
      const rejectionSummary = rejectionSummaryBySource.get(sourceId);
      const groups = [...leadsBySourceCompany.values()].filter(
        (group) => group.sourceId === sourceId,
      );

      if (groups.length === 0) {
        skippedOutcomeCount += 1;
        extractionResult.diagnostics = [
          ...(extractionResult.diagnostics || []),
          {
            context:
              `Exploit outcome memory persistence skipped because canonicalUrl was unavailable after zero accepted leads for ${sourceId}.`,
          },
        ];
        dependencies.log?.("discovery.run.memory_persistence_skipped", {
          runId,
          intentKey,
          sourceId,
          reason: "missing_canonical_url",
          listingsSeen: extractionResult.stats.leadsSeen,
          listingsAccepted: extractionResult.stats.leadsAccepted,
          listingsWritten: leadsToWrite.filter((lead) => lead.sourceId === sourceId).length,
        });
        continue;
      }

      if (!writeExploitOutcome) continue;

      for (const group of groups) {
        const { companyKey, firstLead } = group;
        const surfaceId = firstLead?.metadata?.surfaceId || sourceId;
        const sourceLane =
          firstLead?.metadata?.sourceLane || determineSourceLaneFromId(sourceId);
        const surfaceType = determineSurfaceTypeFromSourceId(sourceId);
        const canonicalUrl = String(firstLead?.url || "").trim();

        if (!canonicalUrl) {
          skippedOutcomeCount += 1;
          continue;
        }

        const counts = companyLaneCounts.get(
          companyLaneCountKey(sourceId, companyKey),
        );
        const samples = (rejectionSummary?.rejectionSamples || []).filter(
          (sample) => normalizeCompanyKey(sample.company || "") === companyKey,
        );
        try {
          await writeExploitOutcome({
            runId,
            intentKey,
            surfaceId,
            companyKey,
            sourceId,
            sourceLane,
            surfaceType,
            canonicalUrl,
            observedAt: completedAt,
            listingsSeen: counts?.seen ?? group.leads.length,
            listingsAccepted: counts?.accepted ?? group.leads.length,
            listingsRejected: counts?.rejected ?? 0,
            listingsWritten: leadsToWrite.filter(
              (lead) =>
                lead.sourceId === sourceId &&
                normalizeCompanyKey(lead.company || "") === companyKey,
            ).length,
            rejectionReasons: counts ? { ...counts.reasons } : {},
            rejectionSamples: samples,
          });
          persistedOutcomeCount += 1;
        } catch (error) {
          skippedOutcomeCount += 1;
          const errorMessage = formatError(error);
          const warning =
            `Exploit outcome memory persistence skipped for ${sourceId}/${companyKey}: ${errorMessage}`;
          extractionResult.warnings.push(warning);
          extractionResult.diagnostics = [
            ...(extractionResult.diagnostics || []),
            {
              context:
                `Exploit outcome memory persistence skipped for ${sourceId}/${companyKey}: ${errorMessage}`,
              ...(canonicalUrl ? { url: canonicalUrl } : {}),
            },
          ];
          dependencies.log?.("discovery.run.memory_persistence_failed", {
            runId,
            intentKey,
            sourceId,
            companyKey,
            canonicalUrl,
            error: errorMessage,
          });
        }
      }
    }

    // B7: intent coverage per company — the yield channel behind scout
    // ordering (B12) and frontier priors. Keyed by the stable intent key so
    // the next identical run reads this run's coverage.
    const recordCoverage = discoveryMemoryStore.recordIntentCoverage?.bind(
      discoveryMemoryStore,
    );
    let coverageCount = 0;
    if (recordCoverage) {
      // DISCAT C2: only leads the Sheet appended or updated count as
      // written, so a failed or skipped write cannot dodge the zero-yield
      // cooldown.
      const writtenByCompany = new Map<string, number>();
      for (const lead of leadsToWrite) {
        if (leadWriteFates.get(lead)?.status !== "written") continue;
        const key = normalizeCompanyKey(lead.company || "");
        if (key) writtenByCompany.set(key, (writtenByCompany.get(key) || 0) + 1);
      }
      const seenByCompany = new Map<
        string,
        { seen: number; lane: DiscoverySourceLane }
      >();
      for (const [key, counts] of companyLaneCounts) {
        const separator = key.indexOf("\0");
        const sourceId = separator >= 0 ? key.slice(0, separator) : "";
        const companyKey = separator >= 0 ? key.slice(separator + 1) : key;
        if (!companyKey) continue;
        const lane = determineSourceLaneFromId(sourceId);
        const entry = seenByCompany.get(companyKey);
        if (entry) {
          entry.seen += counts.seen;
          if (counts.seen > 0) entry.lane = lane;
        } else {
          seenByCompany.set(companyKey, { seen: counts.seen, lane });
        }
      }
      for (const [companyKey, entry] of seenByCompany) {
        try {
          await recordCoverage({
            intentKey,
            companyKey,
            runId,
            sourceLane: entry.lane,
            surfacesSeen: 0,
            listingsSeen: entry.seen,
            listingsWritten: writtenByCompany.get(companyKey) || 0,
            startedAt,
            completedAt,
          });
          coverageCount += 1;
        } catch (error) {
          dependencies.log?.("discovery.run.memory_coverage_failed", {
            runId,
            intentKey,
            companyKey,
            error: formatError(error),
          });
        }
      }
    }

    // VAL-LOOP-MEM-004: Learn role families from accepted leads
    // Deterministic role-family learning from confirmed opportunities
    if (learnRoleFamilyFromLead) {
      for (const lead of leadsToWrite) {
        if (lead.title && lead.metadata?.companyKey) {
          learnRoleFamilyFromLead({
            title: lead.title,
            companyKey: lead.metadata.companyKey,
            sourceLane: lead.metadata.sourceLane || "unknown",
            accepted: true,
          });
        }
      }
    }

    // DISCAT D8: headline mismatches that share a role family with the
    // target roles count as near misses, once per family per run. The
    // filters themselves stay as configured.
    let nearMissFamilies = 0;
    if (learnRoleFamilyNearMisses) {
      const nearMisses = selectNearMissListings(
        rejectionSummaryBySource.values(),
        run.config.targetRoles || [],
      );
      if (nearMisses.length > 0) {
        try {
          const learned = await learnRoleFamilyNearMisses({ listings: nearMisses });
          nearMissFamilies = learned.familiesIncremented;
        } catch (error) {
          dependencies.log?.("discovery.run.near_miss_learning_failed", {
            runId,
            error: formatError(error),
          });
        }
      }
    }

    dependencies.log?.("discovery.run.memory_persistence_completed", {
      runId,
      intentKey,
      outcomeCount: persistedOutcomeCount,
      skippedOutcomeCount,
      coverageCount,
      roleFamiliesLearned: leadsToWrite.length,
      nearMissFamilies,
    });
  }

  // DISCAT C1: catalog every unique listing with its fate.
  flushCatalogOnFailure = null;
  await persistRunCandidateCatalog({
    store: dependencies.discoveryMemoryStore,
    ledger: candidateLedger,
    runId,
    sheetId: config.sheetId,
    intentKey: memoryIntentKey,
    observedAt: completedAt,
    promotedKeys: recordWriteFatesInLedger(),
    log: dependencies.log,
  });

  const sourceSummary = buildSourceSummary(
    extractionResultsBySource,
    rejectionSummaryBySource,
  );
  let runStats: DiscoveryRunStats | undefined;
  try {
    const duplicatesBySource = new Map<string, number>();
    for (const group of duplicateGroups) {
      for (const index of group.droppedIndices) {
        const sourceId = normalizedLeads[index]?.sourceId || "";
        const id = isAtsSourceId(sourceId) ? "ats" : sourceId;
        duplicatesBySource.set(id, (duplicatesBySource.get(id) || 0) + 1);
      }
    }
    const rejectionReasons: Record<string, number> = {};
    for (const source of sourceSummary) {
      for (const [reason, count] of Object.entries(source.rejectionSummary?.rejectionReasons || {})) {
        rejectionReasons[reason] = (rejectionReasons[reason] || 0) + count;
      }
    }
    const statSources: NonNullable<DiscoveryRunStats["sources"]> = [];
    const atsSources = sourceSummary.filter((source) =>
      isAtsSourceId(source.sourceId) && config.effectiveSources.includes(source.sourceId));
    if (hasAtsLanes) {
      statSources.push({
        id: "ats", label: "Company boards",
        searched: { companies: atsSearchedCompanies.size, boards: detectionCount },
        seen: atsSources.reduce((sum, source) => sum + source.leadsSeen, 0),
        accepted: atsSources.reduce((sum, source) => sum + source.leadsAccepted, 0),
        rejected: atsSources.reduce((sum, source) => sum + source.leadsRejected, 0),
        duplicates: duplicatesBySource.get("ats") || 0,
        timeouts: timeoutCounts.ats,
        state: timeoutCounts.ats || atsSources.some((source) => source.warnings.length) ? "partial" : "done",
      });
    }
    for (const [id, label, queryCount, searchedCompanies] of [
      ["grounded_web", "Grounded web", groundedQueryCount, groundedSearchedCompanies.size],
      [SERPAPI_GOOGLE_JOBS_SOURCE_ID, "Google Jobs", serpQueryCount, undefined],
    ] as const) {
      if (!config.effectiveSources.includes(id)) continue;
      const source = sourceSummary.find((entry) => entry.sourceId === id);
      const state = progressSources.get(id)?.state;
      const timeouts = id === "grounded_web" ? timeoutCounts.grounded_web : undefined;
      statSources.push({
        id, label,
        searched: {
          ...(searchedCompanies !== undefined ? { companies: searchedCompanies } : {}),
          ...(queryCount !== undefined ? { queries: queryCount } : {}),
        },
        ...(source ? {
          seen: source.leadsSeen,
          accepted: source.leadsAccepted,
          rejected: source.leadsRejected,
        } : {}),
        duplicates: duplicatesBySource.get(id) || 0,
        ...(timeouts !== undefined ? { timeouts } : {}),
        state: state === "skipped" ? "skipped" : timeouts || source?.warnings.length ? "partial" : "done",
      });
    }
    runStats = buildRunStats({
      startedAt,
      completedAt,
      funnel: {
        companiesSearched: new Set([...atsSearchedCompanies, ...groundedSearchedCompanies]).size,
        boardsDetected: detectionCount,
        ...(serpQueryCount !== undefined || groundedQueryCount > 0
          ? { queriesRun: groundedQueryCount + (serpQueryCount || 0) } : {}),
        listingsSeen: listingCount,
        listingsProcessed: (progressCounters.listingsProcessed || 0) + groundedProcessedCount,
        duplicatesInRun: loopCounters.duplicateSuppressions,
        rejected: sourceSummary.reduce((sum, source) => sum + source.leadsRejected, 0),
        candidates: leadsToWrite.length,
        written: writeResult.appended,
        updated: writeResult.updated,
      },
      rejectionReasons,
      candidateFitScores: leadsToWrite.map((lead) => lead.fitScore),
      sources: statSources,
      timeline: statsTimeline,
      matcherCalls: matchingState.aiMatchAttempts,
      searchedCompanies: [...atsSearchedCompanies, ...groundedSearchedCompanies],
      searchedQueries,
      searchedTruncated: searchedQueriesOverflow,
    });
  } catch (error) {
    logProgress("discovery.run.stats_failed", { runId, error: error instanceof Error ? error.name : "unknown" });
  }
  const companyCount = countConfiguredCompanies(config);
  const logStatus = mapLifecycleStateToLogStatus(lifecycleState, writeResult);
  const failureAttribution = classifyFailureReason(
    lifecycleState,
    writeResult,
    loopCounters,
    warnings,
    config.effectiveSources,
    lifecycleWarnings,
  );
  const logError = resolveDiscoveryRunLogError({
    status: logStatus,
    writeError: writeResult.writeError,
    reasonMessage: failureAttribution.reasonMessage,
    warnings,
  });

  // BEAUDIT A21: a user cancel is not a partial run. Hand it back to the
  // caller's lifecycle, which records the cancel and its history row.
  throwIfRunCancelled(dependencies.abortSignal);

  // DiscoveryRuns sheet log (contract §3 / docs/INTERFACE-DISCOVERY-RUNS.md).
  // Best-effort: a logging failure must never fail the run itself.
  if (dependencies.discoveryRunsLogger) {
    try {
      const durationS = Math.max(
        0,
        Math.round(
          (Date.parse(completedAt) - Date.parse(startedAt)) / 1000,
        ),
      );
      const logRow: DiscoveryRunLogRow = {
        runId,
        runAt: completedAt,
        trigger: resolveDiscoveryRunTrigger(request.trigger, trigger),
        status: logStatus,
        durationS,
        companiesSeen: companyCount,
        leadsWritten: writeResult.appended,
        leadsUpdated: writeResult.updated,
        source: dependencies.discoveryRunsSource || "worker",
        variationKey: request.variationKey || "",
        error: logError,
      };
      const logResult = await dependencies.discoveryRunsLogger.append(
        config.sheetId,
        logRow,
      );
      if (!logResult.ok) {
        dependencies.log?.("discovery.runs_log.append_skipped", {
          runId,
          reason: logResult.reason,
        });
      } else if (logResult.created) {
        dependencies.log?.("discovery.runs_log.tab_created", {
          runId,
          sheetId: config.sheetId,
        });
      }
    } catch (error) {
      dependencies.log?.("discovery.runs_log.append_crashed", {
        runId,
        message: formatError(error),
      });
    }
  }

  return {
    run,
    lifecycle: {
      runId,
      trigger,
      startedAt,
      completedAt,
      state: lifecycleState,
      companyCount,
      detectionCount,
      listingCount,
      normalizedLeadCount: leadsToWrite.length,
      // VAL-LOOP-CORE-008: Ordered stage evidence for the loop lifecycle
      stageOrder: stageOrder.length > 0 ? stageOrder : undefined,
      // VAL-LOOP-OBS-001/002: Run-level loop counters for terminal telemetry
      // Always present with safe zero-values for empty/degraded terminal runs
      // so telemetry consumers always have counter data regardless of run outcome.
      loopCounters,
      // VAL-LOOP-OBS-003/004: Failure reason attribution for degraded/failure states
      ...failureAttribution,
      // DISCAT D9: which filter removed how many of the listings seen.
      filterStats: buildRunFilterStats(
        rejectionSummaryBySource.values(),
        listingCount,
      ),
      // HOLES HUNT: the run's explore and exploit slots and their yield.
      ...(exploration ? { exploration } : {}),
    },
    extractionResults: [...extractionResultsBySource.values()],
    sourceSummary,
    writeResult,
    warnings,
    ...(runStats ? { runStats } : {}),
  };
  } catch (error) {
    const flush = flushCatalogOnFailure;
    if (flush) {
      try {
        await flush();
      } catch {
        // Best-effort: the run's own error is what the caller must see.
      }
    }
    throw error;
  } finally {
    clearInterval(heartbeatTimer);
    runAbort.clear();
  }
}

function inferAtsSourceIdFromUrl(url: string, fallback: AtsSourceId): AtsSourceId {
  let hostname = "";
  try {
    hostname = new URL(String(url || "")).hostname.toLowerCase();
  } catch {
    return fallback;
  }
  for (const signature of ATS_HOST_SIGNATURES) {
    if (signature.match.test(hostname)) return signature.provider;
  }
  return fallback;
}

function isSharedAtsCompanyDomain(value: string): boolean {
  const raw = String(value || "").trim();
  if (!raw) return false;
  let hostname = raw.toLowerCase();
  try {
    hostname = new URL(raw.includes("://") ? raw : `https://${raw}`)
      .hostname
      .toLowerCase();
  } catch {
    // Keep the raw value so provider signatures still fail closed on malformed input.
  }
  return ATS_HOST_SIGNATURES.some(({ match }) => match.test(hostname));
}

function createExtractionResult(
  runId: string,
  sourceId: SupportedSourceId,
  querySummary: string,
): BrowserUseExtractionResult {
  return {
    runId,
    sourceId,
    querySummary,
    leads: [],
    warnings: [],
    stats: {
      pagesVisited: 0,
      leadsSeen: 0,
      leadsAccepted: 0,
    },
  };
}

function toRunBudgetProgress(
  checkpoint: BudgetCheckpoint,
): DiscoveryRunBudgetProgress {
  return {
    totalMs: checkpoint.totalMs,
    remainingMs: checkpoint.remainingMs,
    remainingRatio: checkpoint.remainingRatio,
    exhausted: checkpoint.exhausted,
    shouldReducePageLimits: checkpoint.shouldReducePageLimits,
    pageLimitMultiplier: checkpoint.pageLimitMultiplier,
    skippedCompanies: [...checkpoint.skippedCompanies],
  };
}

function normalizeRawListing(
  rawListing: RawListing,
  run: DiscoveryRun,
  input: {
    dependencies: RunDiscoveryDependencies;
    matchingState: {
      aiMatchCallsUsed: number;
      aiMatchAttempts?: number;
    };
    matcherTimeoutMs?: number;
    abortSignal?: AbortSignal;
  },
): Promise<
  Awaited<ReturnType<typeof normalizeLeadWithDiagnostics>> & {
    matchUsedAi: boolean;
  }
> {
  const baseline = scoreListingMatch(rawListing, run);
  const parentSignal = input.abortSignal ?? input.dependencies.abortSignal;
  // B9: the deterministic profile pre-filter runs before the AI matcher, so
  // listings the profile already rules out never spend an LLM call. The
  // rejection shape mirrors normalizeLeadWithDiagnostics' pre-filter branch.
  const userProfile = run.config.userProfile;
  // r2 B16: a run with remotePolicy "remote" but no structured profile still
  // applies the remote-only rule (hybrid/on-site/denied rejected, unstated
  // kept and flagged), the same rule a remote_only profile gets.
  const preFilterProfile =
    userProfile ||
    (effectiveWorkMode(run.config) === "remote_only"
      ? { hardConstraints: { workMode: "remote_only" as const } }
      : null);
  if (preFilterProfile) {
    const preFilter = runPreFilter(rawListing, preFilterProfile as typeof userProfile & object);
    if (!preFilter.pass) {
      // DISCAT Fix-B: name what the pre-filter decided (remote status,
      // location, salary...) instead of reporting every miss as a keyword.
      return Promise.resolve({
        lead: null,
        rejection: preFilterRejection(preFilter),
        matchUsedAi: false,
      });
    }
  }
  const canUseAi =
    !!input.dependencies.matchClient &&
    shouldUseAiMatcher(baseline, run, input.matchingState.aiMatchCallsUsed);

  if (!canUseAi) {
    return Promise.resolve(
      finalizeMatchDecision(rawListing, run, baseline, false, parentSignal),
    );
  }

  // RUN-12/B4: evaluate inside the timeout as a factory so the matcher LLM
  // call receives the composed signal (matcher timeout + run cap) instead of
  // racing a promise that can outlive both.
  input.matchingState.aiMatchAttempts = (input.matchingState.aiMatchAttempts || 0) + 1;
  const matchClient = input.dependencies.matchClient!;
  const timeoutMs = input.matcherTimeoutMs ?? DEFAULT_MATCHER_TIMEOUT_MS;
  return withTimeout(
    `ai_matching[${rawListing.sourceId}]`,
    rawListing.sourceId,
    timeoutMs,
    (signal) =>
      matchClient.evaluate({
        rawListing,
        run,
        baseline,
        signal,
      }),
    parentSignal,
  )
    .then((decision) =>
      finalizeMatchDecision(
        rawListing,
        run,
        decision
          ? {
              ...decision,
              // DISCAT D9: the AI matcher does not report which exclude
              // keyword it weighed; keep the deterministic matches.
              excludeKeywordMatches:
                decision.excludeKeywordMatches ?? baseline.excludeKeywordMatches,
            }
          : baseline,
        true,
        parentSignal,
      ),
    )
    .catch((error) => {
      if (error instanceof TimeoutError) {
        // Fall back to baseline on timeout - don't fail the whole listing
        input.dependencies.log?.("discovery.run.matcher_timeout", {
          runId: run.runId,
          sourceId: rawListing.sourceId,
          timeoutMs: error.timeoutMs,
        });
        return finalizeMatchDecision(rawListing, run, baseline, false, parentSignal);
      }
      return finalizeMatchDecision(rawListing, run, baseline, false, parentSignal);
    });
}

function recordRejection(
  summaries: Map<string, RejectionSummary>,
  sourceId: string,
  rawListing: RawListing,
  rejection: LeadNormalizationRejection,
  ledger?: RunCandidateLedger,
): void {
  ledger?.addRejected({
    sourceId,
    listing: rawListing,
    reason: rejection.reason,
    detail: rejection.detail,
  });
  const entry = summaries.get(sourceId) || {
    totalRejected: 0,
    rejectionReasons: {},
    rejectionSamples: [],
  };
  entry.totalRejected += 1;
  entry.rejectionReasons[rejection.reason] =
    (entry.rejectionReasons[rejection.reason] || 0) + 1;
  recordFilterSignals(entry, rawListing, rejection);
  if (entry.rejectionSamples.length < 5) {
    entry.rejectionSamples.push({
      reason: rejection.reason,
      title: String(rawListing.title || "").trim(),
      company: String(rawListing.company || "").trim(),
      url: String(rawListing.url || "").trim(),
      detail: rejection.detail,
    });
  }
  summaries.set(sourceId, entry);
}

async function finalizeMatchDecision(
  rawListing: RawListing,
  run: DiscoveryRun,
  decision: MatchDecision,
  matchUsedAi: boolean,
  abortSignal?: AbortSignal,
): Promise<Awaited<ReturnType<typeof normalizeLeadWithDiagnostics>> & { matchUsedAi: boolean }> {
  // Hybrid matcher gate: only "reject" drops the listing. "uncertain" flows
  // through to the sheet — the Search Match column lets the user sort and
  // triage marginal matches instead of the matcher silently discarding them.
  if (decision.decision === "reject") {
    return {
      lead: null,
      rejection: matchDecisionToRejection(decision, rawListing, run),
      matchUsedAi,
    };
  }

  const normalized = await normalizeLeadWithDiagnostics(rawListing, run, {
    enforceRelevanceFilters: false,
    signal: abortSignal,
  });
  if (!normalized.lead) {
    return {
      ...normalized,
      rejection:
        normalized.rejection ||
        {
          reason: "missing_required_fields",
          detail: "Accepted listing could not be normalized.",
        },
      matchUsedAi,
    };
  }

  // Inject the matcher's overallScore (0–1) as a 0–10 Search Match so the
  // sheet writer can surface it in its new column. Keeps the deterministic
  // fitScore untouched. Guarded by the `if (!normalized.lead)` check above so
  // we never spread a null lead into a truthy placeholder.
  const matchScore = matchOverallScoreToMatchScore(decision.overallScore);

  return {
    ...normalized,
    lead: { ...normalized.lead, matchScore },
    matchUsedAi,
  };
}

export function matchDecisionToRejection(
  decision: MatchDecision,
  rawListing: RawListing,
  run: DiscoveryRun,
): LeadNormalizationRejection {
  const matchedKeywords = decision.excludeKeywordMatches?.length
    ? { matchedKeywords: [...decision.excludeKeywordMatches] }
    : {};
  // DISCAT Fix-B: excluded_keyword only when a configured keyword matched;
  // an AI hard reject without one is the matcher's judgment.
  const keywordHit = !!decision.excludeKeywordMatches?.length;
  if (decision.hardRejectReason) {
    return {
      reason: keywordHit ? "excluded_keyword" : "matcher_rejected",
      detail: `${decision.hardRejectReason} [matcher=${decision.modelVersion}]`,
      ...matchedKeywords,
    };
  }

  const strongestComponent = findStrongestFailedComponent(decision);
  const reasons = decision.reasons.join(" | ");
  const suffix = `score=${decision.overallScore.toFixed(2)} confidence=${decision.confidence.toFixed(2)} matcher=${decision.modelVersion}`;

  if (strongestComponent === "location") {
    return {
      reason: "location_mismatch",
      detail:
        `Location "${String(rawListing.location || "<empty>").trim() || "<empty>"}" did not align with configured locations [${run.config.locations.join(", ")}]. ${reasons} ${suffix}`.trim(),
    };
  }
  if (strongestComponent === "remote") {
    return {
      reason: "remote_policy_mismatch",
      detail:
        `Remote policy "${run.config.remotePolicy || "<any>"}" did not align with location "${String(rawListing.location || "<empty>").trim() || "<empty>"}". ${reasons} ${suffix}`.trim(),
    };
  }
  if (strongestComponent === "negative") {
    return {
      reason: keywordHit ? "excluded_keyword" : "matcher_rejected",
      detail: `${reasons} ${suffix}`.trim(),
      ...matchedKeywords,
    };
  }

  return {
    reason: "headline_mismatch",
    detail:
      `Structured match rejected the role title "${String(rawListing.title || "").trim()}". ${reasons} ${suffix}`.trim(),
  };
}

function findStrongestFailedComponent(
  decision: MatchDecision,
): "role" | "location" | "remote" | "negative" {
  const entries = [
    ["role", decision.componentScores.role],
    ["location", decision.componentScores.location],
    ["remote", decision.componentScores.remote],
    ["negative", decision.componentScores.negative],
  ] as const;
  return [...entries].sort((left, right) => left[1] - right[1])[0][0];
}

/**
 * Result of processing a single company in bounded concurrent execution.
 */
type CompanyProcessingResult = {
  companyName: string;
  rawListings: RawListing[];
  searchQueries: string[];
  seedUrls: string[];
  companyWarnings: string[];
  companyDiagnostics: ExtractionDiagnostic[];
  pagesVisited: number;
  leadsSeen: number;
  leadsAccepted: number;
  timeoutCount: number;
  /** True if this company's processing failed with an error. */
  failed: boolean;
  /** Error message if failed. */
  errorMessage?: string;
};

/**
 * Tracks peak in-flight company processing for bounded concurrency validation.
 * Used by tests to verify VAL-ROUTE-015: parallel company processing is bounded by configured concurrency.
 */
export type ConcurrencyTracker = {
  /** Record the start of a company processing task. */
  onStart(): void;
  /** Record the end of a company processing task. */
  onEnd(): void;
  /** Get the peak in-flight count observed. */
  getPeakInFlight(): number;
  /** Get the configured concurrency cap. */
  getCap(): number;
};

/**
 * Creates a concurrency tracker for monitoring in-flight company processing.
 */
export function createConcurrencyTracker(cap: number): ConcurrencyTracker {
  let inFlight = 0;
  let peakInFlight = 0;

  return {
    onStart() {
      inFlight++;
      if (inFlight > peakInFlight) {
        peakInFlight = inFlight;
      }
    },
    onEnd() {
      inFlight--;
    },
    getPeakInFlight() {
      return peakInFlight;
    },
    getCap() {
      return cap;
    },
  };
}

/**
 * Resolves the effective concurrency cap from configuration.
 * Handles edge cases: cap=1 (sequential), cap>=companyCount (all in parallel),
 * invalid cap (clamped to safe default).
 * 
 * VAL-ROUTE-015: Concurrency edge cases (cap=1, cap>=companyCount, invalid cap handling)
 * are bounded and explicit.
 */
function resolveConcurrencyCap(
  parallelEnabled: boolean,
  companyCount: number,
): number {
  if (!parallelEnabled) {
    // Parallel processing disabled: use sequential (1)
    return 1;
  }

  // Default to 3 concurrent companies when enabled and no explicit cap
  // This provides meaningful parallelism while avoiding overwhelming the system
  const defaultCap = 3;

  if (companyCount <= 0) {
    // No companies to process
    return 1;
  }

  if (companyCount === 1) {
    // Single company: no parallelism needed
    return 1;
  }

  // Return the default cap for multiple companies
  // If cap >= companyCount, all companies will run in parallel (no effective limit)
  return defaultCap;
}

/**
 * Processes companies with bounded concurrency, ensuring that in-flight
 * company execution never exceeds the effective concurrency cap.
 * 
 * VAL-ROUTE-015: In-flight company execution never exceeds effective concurrency cap.
 * VAL-ROUTE-016: Single-company failures remain isolated with company-attributed
 * failure evidence while successful companies complete.
 */
async function processCompaniesBounded(
  companies: CompanyTarget[],
  dependencies: RunDiscoveryDependencies,
  run: DiscoveryRun,
  timeouts: {
    sourceTimeoutMs: number;
    matcherTimeoutMs: number;
    abortSignal?: AbortSignal;
  },
  budgetTracker: BudgetTracker | undefined,
  concurrencyTracker: ConcurrencyTracker,
): Promise<CompanyProcessingResult[]> {
  const results: CompanyProcessingResult[] = [];

  // VAL-ROUTE-015: Resolve effective concurrency cap with explicit edge case handling
  const parallelEnabled = run.config.ultraPlanTuning?.parallelCompanyProcessingEnabled ?? false;
  const effectiveCap = resolveConcurrencyCap(parallelEnabled, companies.length);

  dependencies.log?.("discovery.run.concurrency_config", {
    runId: run.runId,
    companyCount: companies.length,
    parallelEnabled,
    effectiveCap,
    peakInFlight: concurrencyTracker.getPeakInFlight(),
  });

  if (effectiveCap === 1 || companies.length === 1) {
    // Sequential processing: process companies one at a time
    for (const company of companies) {
      const result = await processSingleCompany(
        company,
        dependencies,
        run,
        timeouts,
        budgetTracker,
      );
      results.push(result);
    }
  } else {
    // Bounded parallel processing: process companies in chunks to avoid busy-wait
    // VAL-ROUTE-015: In-flight count never exceeds effectiveCap
    for (let i = 0; i < companies.length; i += effectiveCap) {
      const chunk = companies.slice(i, i + effectiveCap);
      
      // Track starts for this chunk
      for (const _ of chunk) {
        concurrencyTracker.onStart();
      }
      
      const chunkResults = await Promise.all(
        chunk.map((company) =>
          processSingleCompany(company, dependencies, run, timeouts, budgetTracker),
        ),
      );
      
      // Track ends for this chunk
      for (const _ of chunk) {
        concurrencyTracker.onEnd();
      }
      
      results.push(...chunkResults);
    }
  }

  // Sort results by company name for deterministic output
  results.sort((a, b) => a.companyName.localeCompare(b.companyName));

  return results;
}

/**
 * Processes a single company, returning structured result with isolated failure handling.
 * 
 * VAL-ROUTE-016: Single-company failures remain isolated with company-attributed
 * failure evidence while successful companies complete.
 */
async function processSingleCompany(
  company: CompanyTarget,
  dependencies: RunDiscoveryDependencies,
  run: DiscoveryRun,
  timeouts: {
    sourceTimeoutMs: number;
    matcherTimeoutMs: number;
    abortSignal?: AbortSignal;
  },
  budgetTracker: BudgetTracker | undefined,
): Promise<CompanyProcessingResult> {
  const result: CompanyProcessingResult = {
    companyName: company.name,
    rawListings: [],
    searchQueries: [],
    seedUrls: [],
    companyWarnings: [],
    companyDiagnostics: [],
    pagesVisited: 0,
    leadsSeen: 0,
    leadsAccepted: 0,
    timeoutCount: 0,
    failed: false,
  };

  // Use describeGroundedSearchScope so log/warning/diagnostic strings read
  // "unrestricted scope" instead of an empty company name when grounded_web runs
  // broadcast mode (companies: [] → [{ name: "" }] placeholder).
  const companyLabel = describeGroundedSearchScope(company);

  // VAL-OBS-002: Check if company should be skipped due to budget exhaustion
  if (budgetTracker) {
    const skipDiagnostic = budgetTracker.checkCompanySkip(company.name);
    if (skipDiagnostic) {
      result.companyDiagnostics.push(skipDiagnostic);
      result.companyWarnings.push(`Budget skip: ${skipDiagnostic.context}`);
      dependencies.log?.("discovery.run.budget_company_skip", {
        runId: run.runId,
        company: company.name,
        context: skipDiagnostic.context,
      });
      return result; // Early return - company skipped due to budget
    }
  }

  try {
    const collectionResult = await withTimeout(
      `grounded_collection[${companyLabel}]`,
      "grounded_web",
      timeouts.sourceTimeoutMs,
      (signal) =>
        collectGroundedWebListings({
          company,
          run,
          runtimeConfig: dependencies.runtimeConfig,
          groundedSearchClient: dependencies.groundedSearchClient!,
          sessionManager: dependencies.browserSessionManager!,
          budgetTracker,
          // Forward the lifecycle log so diagnostic events emitted from inside
          // collectGroundedWebListings (prose-recovery, structured-extraction,
          // preflight dead-link records, seed preparation) actually reach the
          // worker's stdout. Previously log was omitted, which silently swallowed
          // every grounded-web diagnostic.
          log: dependencies.log,
          abortSignal: signal,
          isDeadLinkCoolingDown: dependencies.discoveryMemoryStore?.isDeadLinkCoolingDown
            ? (url, now) =>
                dependencies.discoveryMemoryStore!.isDeadLinkCoolingDown!(url, now)
            : undefined,
          recordDeadLink: dependencies.discoveryMemoryStore?.recordDeadLink
            ? (record) =>
                dependencies.discoveryMemoryStore!.recordDeadLink!({
                  urlKey: record.url,
                  finalUrl: record.url,
                  host: record.host,
                  reasonCode: record.reasonCode || record.reason,
                  httpStatus: record.httpStatus ?? null,
                  lastTitle: "",
                  lastSeenAt: record.firstSeenAt,
                  failureCount: 1,
                  nextRetryAt: record.cooldownUntil,
                } as DeadLinkRecord)
            : undefined,
        }),
      timeouts.abortSignal,
    ).catch((error) => {
      if (error instanceof TimeoutError) {
        result.timeoutCount += 1;
        const message = `Grounded collection timed out after ${error.timeoutMs}ms for ${companyLabel}`;
        result.companyWarnings.push(message);
        result.companyDiagnostics.push({
          code: "timeout",
          context: `Grounded collection timed out after ${error.timeoutMs}ms for ${companyLabel}: ${error.message}`,
        });
        dependencies.log?.("discovery.run.grounded_company_timeout", {
          runId: run.runId,
          company: company.name,
          companyScope: companyLabel,
          timeoutMs: error.timeoutMs,
        });
        return {
          rawListings: [],
          searchQueries: [],
          seedUrls: [],
          warnings: [message],
          pagesVisited: 0,
          diagnostics: [{
            code: "timeout" as const,
            context: `Grounded collection timed out after ${error.timeoutMs}ms for ${companyLabel}: ${error.message}`,
          }],
        };
      }
      throw error;
    });

    // Collect results from this company
    result.rawListings = collectionResult.rawListings;
    result.searchQueries = collectionResult.searchQueries;
    result.seedUrls = collectionResult.seedUrls;
    // Dedup: the timeout catch above synthesizes a warning and also returns it
    // in collectionResult.warnings, so a naive spread-push would add the same
    // string twice to companyWarnings.
    for (const warning of collectionResult.warnings) {
      if (!result.companyWarnings.includes(warning)) {
        result.companyWarnings.push(warning);
      }
    }
    result.pagesVisited = collectionResult.pagesVisited;
    result.leadsSeen = collectionResult.rawListings.length;
    // leadsAccepted reflects the count of leads that passed normalization.
    // Since normalization happens after collection in runGroundedWebDiscovery,
    // we track rawListings as the provisional leadsSeen; leadsAccepted will be
    // updated after normalization when we know which listings were accepted.
    result.leadsAccepted = collectionResult.rawListings.length;

    // VAL-OBS-001: Propagate structured diagnostics from grounded collection
    if (collectionResult.diagnostics?.length) {
      result.companyDiagnostics.push(...collectionResult.diagnostics);
    }

    dependencies.log?.("discovery.run.company_processed", {
      runId: run.runId,
      company: company.name,
      rawListingsCount: result.rawListings.length,
      pagesVisited: result.pagesVisited,
      warnings: result.companyWarnings.length,
      failed: false,
    });
  } catch (error) {
    // VAL-ROUTE-016: Company failure is isolated with explicit attribution
    // The error does not propagate - we record it and continue
    result.failed = true;
    result.errorMessage = formatError(error);
    result.companyWarnings.push(
      `Grounded discovery failed for ${companyLabel}: ${result.errorMessage}`,
    );
    // Emit a diagnostic with context but without an overly generic code.
    // The context contains the actual error message for debugging.
    result.companyDiagnostics.push({
      context: `Company "${companyLabel}" processing failed: ${result.errorMessage}`,
    });
    dependencies.log?.("discovery.run.company_failed", {
      runId: run.runId,
      company: company.name,
      companyScope: companyLabel,
      error: result.errorMessage,
      failed: true,
    });
  }

  return result;
}

async function runGroundedWebDiscovery(
  run: DiscoveryRun,
  dependencies: RunDiscoveryDependencies,
  rejectionSummaryBySource: Map<string, RejectionSummary>,
  matchingState: {
    aiMatchCallsUsed: number;
  },
  timeouts?: {
    sourceTimeoutMs?: number;
    matcherTimeoutMs?: number;
    abortSignal?: AbortSignal;
  },
  budgetTracker?: BudgetTracker,
  options?: {
    exploitCompanyFilter?: (company: CompanyTarget) => boolean;
    companyLaneCounts?: Map<string, CompanyLaneCount>;
    candidateLedger?: RunCandidateLedger;
  },
): Promise<{
  extractionResult: BrowserUseExtractionResult | null;
  normalizedLeads: NormalizedLead[];
  listingCount: number;
  timeoutCount: number;
}> {
  const extractionResult = createExtractionResult(
    run.runId,
    "grounded_web",
    "",
  );
  const warnings: string[] = [];
  const normalizedLeads: NormalizedLead[] = [];
  let listingCount = 0;
  let timeoutCount = 0;

  if (!dependencies.groundedSearchClient) {
    const message = formatGroundedGoogleSearchUnavailableWarning(
      dependencies.runtimeConfig,
    );
    extractionResult.warnings.push(message);
    extractionResult.diagnostics = [
      ...(extractionResult.diagnostics || []),
      {
        context: message,
      },
    ];
    warnings.push(message);
    return {
      extractionResult,
      normalizedLeads,
      listingCount,
      timeoutCount,
    };
  }

  if (!dependencies.browserSessionManager) {
    const message =
      "Grounded web source is enabled but the Browser Use session manager is unavailable.";
    extractionResult.warnings.push(message);
    warnings.push(message);
    return {
      extractionResult,
      normalizedLeads,
      listingCount,
      timeoutCount,
    };
  }

  // Honor groundedSearchTuning.maxRuntimeMs for grounded_web collection — every
  // preset resolves this to 900_000ms (HOLES §0.11, config.ts) to give
  // multi-query fan-out + per-page Browser Use calls room to finish. Fall back to
  // the shared sourceTimeoutMs (180_000ms) when tuning is
  // absent. The outer run-budget at dependencies.maxRunDurationMs still bounds
  // the whole run if this grounded timeout exceeds it.
  const sourceTimeoutMs =
    run.config.groundedSearchTuning?.maxRuntimeMs
    ?? timeouts?.sourceTimeoutMs
    ?? DEFAULT_SOURCE_TIMEOUT_MS;
  const matcherTimeoutMs = timeouts?.matcherTimeoutMs ?? DEFAULT_MATCHER_TIMEOUT_MS;

  // VAL-API-010 / VAL-ROUTE-007: When companies is empty but intent is non-blank,
  // run unrestricted grounded discovery using just the intent fields.
  // This supports browser_only and browser_plus_ats presets with empty company scope
  // without injecting legacy fixed-company defaults (Scale AI/Figma/Notion).
  const configuredCompanies =
    run.config.companies.length > 0
      ? run.config.companies
      : [{ name: "" }]; // Unrestricted search with empty company name
  // RUN-09/B3: in exploit, skip companies whose scout succeeded but lost
  // every candidate at selection. Skipping is by design (no warning), and
  // stays visible in the run log.
  const companiesToSearch = options?.exploitCompanyFilter
    ? configuredCompanies.filter(options.exploitCompanyFilter)
    : configuredCompanies;
  if (
    options?.exploitCompanyFilter &&
    companiesToSearch.length < configuredCompanies.length
  ) {
    dependencies.log?.("discovery.run.exploit_company_skip", {
      runId: run.runId,
      skipped: configuredCompanies.length - companiesToSearch.length,
      skippedCompanies: configuredCompanies
        .filter((company) => !options.exploitCompanyFilter!(company))
        .map((company) => company.name),
    });
  }

  // VAL-ROUTE-015: Create concurrency tracker to monitor in-flight processing
  const parallelEnabled = run.config.ultraPlanTuning?.parallelCompanyProcessingEnabled ?? false;
  const effectiveCap = resolveConcurrencyCap(parallelEnabled, companiesToSearch.length);
  const concurrencyTracker = createConcurrencyTracker(effectiveCap);

  // VAL-ROUTE-015/016: Process companies with bounded concurrency and isolated failure handling
  const companyResults = await processCompaniesBounded(
    companiesToSearch,
    dependencies,
    run,
    {
      sourceTimeoutMs,
      matcherTimeoutMs,
      abortSignal: timeouts?.abortSignal,
    },
    budgetTracker,
    concurrencyTracker,
  );

  // Aggregate results from all companies
  let totalLeadsAccepted = 0;

  for (const companyResult of companyResults) {
    timeoutCount += companyResult.timeoutCount;
    // VAL-ROUTE-016: Emit company-attributed failure evidence for failed companies
    if (companyResult.failed) {
      extractionResult.warnings.push(...companyResult.companyWarnings);
      // Add company-specific failure diagnostics
      extractionResult.diagnostics = [
        ...(extractionResult.diagnostics || []),
        ...companyResult.companyDiagnostics,
      ];
    } else {
      // Successful company processing - aggregate results
      for (const rawListing of companyResult.rawListings) {
        const normalized = await normalizeRawListing(rawListing, run, {
          dependencies,
          matchingState,
          matcherTimeoutMs,
          abortSignal: timeouts?.abortSignal,
        });
        if (options?.companyLaneCounts) {
          trackCompanyLaneCount(
            options.companyLaneCounts,
            "grounded_web",
            rawListing.company || normalized.lead?.company || "",
            normalized.lead ? null : normalized.rejection || { reason: "unknown" },
          );
        }
        if (normalized.matchUsedAi) {
          matchingState.aiMatchCallsUsed += 1;
        }
        if (!normalized.lead) {
          if (normalized.rejection) {
            recordRejection(
              rejectionSummaryBySource,
              "grounded_web",
              rawListing,
              normalized.rejection,
              options?.candidateLedger,
            );
          }
          continue;
        }
        normalizedLeads.push(normalized.lead);
        options?.candidateLedger?.noteDescription(normalized.lead, rawListing.descriptionText);
        extractionResult.leads.push(normalized.lead);
        extractionResult.stats.leadsAccepted += 1;
        totalLeadsAccepted++;
      }

      // Aggregate successful company data
      extractionResult.querySummary = uniqueJoin([
        extractionResult.querySummary,
        ...companyResult.searchQueries,
        ...companyResult.seedUrls,
      ]);
      extractionResult.stats.pagesVisited += companyResult.pagesVisited;
      extractionResult.stats.leadsSeen += companyResult.leadsSeen;
      extractionResult.warnings.push(...companyResult.companyWarnings);

      // VAL-OBS-001: Propagate successful company diagnostics
      if (companyResult.companyDiagnostics.length > 0) {
        extractionResult.diagnostics = [
          ...(extractionResult.diagnostics || []),
          ...companyResult.companyDiagnostics,
        ];
      }

      listingCount += companyResult.rawListings.length;
    }
  }

  // VAL-ROUTE-015: Log peak in-flight for validation evidence
  dependencies.log?.("discovery.run.concurrency_summary", {
    runId: run.runId,
    companyCount: companiesToSearch.length,
    effectiveCap,
    peakInFlight: concurrencyTracker.getPeakInFlight(),
    successfulCompanies: companyResults.filter((r) => !r.failed).length,
    failedCompanies: companyResults.filter((r) => r.failed).length,
  });

  return {
    extractionResult,
    normalizedLeads,
    listingCount,
    timeoutCount,
  };
}

/**
 * Multi-signal dedupe for normalized leads: uses the location/remote-aware
 * intake fingerprint so alternate ATS URLs collapse while distinct locations
 * remain distinct.
 *
 * VAL-LOOP-CROSS-004: Cross-lane duplicates (same opportunity from ATS+browser)
 * are collapsed and counted in the returned crossLaneDuplicates value.
 *
 * @returns Tuple of [deduplicated leads, cross-lane duplicate count, duplicate groups, dropped duplicate leads]
 */
function dedupeNormalizedLeads(
  leads: NormalizedLead[],
): [NormalizedLead[], number, ListingDuplicateGroup[], NormalizedLead[]] {
  const result = dedupeLeadsForProductionRun(leads);
  let crossLaneDuplicates = 0;
  const droppedLeads: NormalizedLead[] = [];
  for (const group of result.duplicateGroups) {
    for (const index of group.droppedIndices) {
      if (leads[index]) droppedLeads.push(leads[index]);
    }
    const lanes = new Set<string>();
    for (const index of [group.keptIndex, ...group.droppedIndices]) {
      lanes.add(String(leads[index]?.metadata?.sourceLane || "unknown"));
    }
    if (lanes.size > 1) crossLaneDuplicates += 1;
  }
  return [result.uniqueItems, crossLaneDuplicates, result.duplicateGroups, droppedLeads];
}

function buildSourceSummary(
  extractionResultsBySource: Map<SupportedSourceId, BrowserUseExtractionResult>,
  rejectionSummaryBySource: Map<string, RejectionSummary>,
): DiscoverySourceSummary[] {
  return [...extractionResultsBySource.entries()].map(([sourceId, entry]) => {
    const rejectionSummary = rejectionSummaryBySource.get(sourceId);
    return {
      sourceId,
      querySummary: entry.querySummary,
      pagesVisited: entry.stats.pagesVisited,
      leadsSeen: entry.stats.leadsSeen,
      leadsAccepted: entry.stats.leadsAccepted,
      leadsRejected: rejectionSummary?.totalRejected || 0,
      warnings: [...entry.warnings],
      ...(rejectionSummary
        ? {
            rejectionSummary: {
              totalRejected: rejectionSummary.totalRejected,
              rejectionReasons: { ...rejectionSummary.rejectionReasons },
              rejectionSamples: rejectionSummary.rejectionSamples.map((sample) => ({
                ...sample,
              })),
            },
          }
        : {}),
      // VAL-OBS-001/003: Include structured diagnostics in source summary
      ...(entry.diagnostics?.length
        ? { diagnostics: entry.diagnostics }
        : {}),
    };
  });
}

function determineLifecycleState(
  normalizedLeadCount: number,
  warnings: string[],
): DiscoveryLifecycleState {
  if (normalizedLeadCount === 0) {
    // No leads written: only real degradations force partial. Informational
    // warnings (a source the preset deliberately excluded, no configured
    // companies, an unavailable optional Google tool) describe a run that
    // finished as designed, so the state is empty.
    const significantWarnings = warnings.filter(
      (warning) => !isInformationalLifecycleWarning(warning),
    );
    return significantWarnings.length > 0 ? "partial" : "empty";
  }
  // Leads were written: informational warnings don't make the run "partial" —
  // a source the preset deliberately excluded never ran by design, and "no
  // companies configured" is expected for ATS-only presets. Only real
  // degradations downgrade a lead-writing run.
  const significantWarnings = warnings.filter(
    (warning) => !isInformationalLifecycleWarning(warning),
  );
  return significantWarnings.length > 0 ? "partial" : "completed";
}

function isInformationalLifecycleWarning(warning: string): boolean {
  return (
    /was excluded by preset '.*' and did not execute\.$/i.test(warning) ||
    /was turned off for this run \(groundedWebEnabled: false\) and did not execute\.$/i.test(warning) ||
    /^No companies are configured for this discovery run\.$/i.test(warning) ||
    isOptionalGoogleToolUnavailableWarning(warning)
  );
}

function formatGroundedGoogleSearchUnavailableWarning(
  runtimeConfig: WorkerRuntimeConfig,
): string {
  return runtimeConfig.geminiApiKey
    ? "Grounded web Google Search is enabled but the Gemini google_search client is unavailable."
    : "Grounded web Google Search skipped: optional Gemini google_search tool is unavailable because BROWSER_USE_DISCOVERY_GEMINI_API_KEY is not configured.";
}

function isOptionalGoogleToolUnavailableWarning(warning: string): boolean {
  return /optional Gemini (?:google_search|url_context) tool is unavailable/i.test(
    warning,
  );
}

function isRunDegradingExtractionWarning(
  extractionResult: BrowserUseExtractionResult,
  warning: string,
  writtenLeadCount: number,
): boolean {
  if (
    writtenLeadCount > 0 &&
    extractionResult.sourceId === "grounded_web" &&
    (isOptionalGoogleToolUnavailableWarning(warning) ||
      isGroundedNoCandidateWarning(warning) ||
      isGroundedRecoveredRegexFallbackWarning(warning))
  ) {
    return false;
  }
  return true;
}

function isGroundedNoCandidateWarning(warning: string): boolean {
  return (
    /^Grounded search returned no usable candidate links\.$/i.test(warning) ||
    /^Regex URL fallback used: grounded output was non-JSON or conversational; no valid URLs recovered\.$/i.test(warning) ||
    /^Query ladder exhausted: all \d+ focused sub-queries returned zero candidates after retry broadening\.$/i.test(warning)
  );
}

function isGroundedRecoveredRegexFallbackWarning(warning: string): boolean {
  return /^Regex URL fallback used: grounded output was non-JSON or conversational; URLs recovered via pattern matching\.$/i.test(warning);
}

/**
 * Picks up to maxLeadsPerRun leads by rank under the concentration limits.
 * `initialSelected` are already committed to the write (earlier tiers) and
 * count toward the cap and the limits; the result starts with them.
 */
const REMOTE_POLICIES = new Set(["remote", "remote-first", "remote first", "fully remote"]);

/**
 * The work mode the run enforces: the structured profile's, or remote_only
 * when the run's remotePolicy asks for remote and no profile says otherwise.
 */
function effectiveWorkMode(config: { userProfile?: { hardConstraints?: { workMode?: unknown } } | null; remotePolicy?: string }): unknown {
  const fromProfile = config.userProfile?.hardConstraints?.workMode;
  if (fromProfile) return fromProfile;
  return REMOTE_POLICIES.has(String(config.remotePolicy || "").trim().toLowerCase())
    ? "remote_only"
    : undefined;
}

function selectLeadsForWrite(
  leads: NormalizedLead[],
  config: ResolvedRunSettings,
  initialSelected: NormalizedLead[] = [],
): NormalizedLead[] {
  // Stage 2c: a remote_only profile keeps leads that do not state remote,
  // tagged "Remote not stated" and ranked after confirmed-remote ones.
  const workMode = effectiveWorkMode(config);
  initialSelected = flagRemoteNotStated(initialSelected, workMode);
  const ranked = flagRemoteNotStated(leads, workMode).sort(compareNormalizedLeads);
  if (
    config.maxLeadsPerRun <= 0 ||
    initialSelected.length + ranked.length <= config.maxLeadsPerRun
  ) {
    return [...initialSelected, ...ranked];
  }
  const pool = [...initialSelected, ...ranked];
  const strictLimits = buildSelectionLimits(pool, config.maxLeadsPerRun, 1);
  const selected = selectRankedLeads(
    ranked,
    config.maxLeadsPerRun,
    strictLimits,
    initialSelected,
  );
  if (selected.length >= config.maxLeadsPerRun) {
    return selected;
  }

  return selectRankedLeads(
    ranked,
    config.maxLeadsPerRun,
    buildSelectionLimits(pool, config.maxLeadsPerRun, 2),
    selected,
  );
}

type LeadSelectionLimits = {
  maxLeads: number;
  maxPerCompany: number;
  maxPerSource: number;
  maxSimilarTitlesPerCompany: number;
};

const COMPANY_CONCENTRATION_RATIO = 0.25;
const COMPANY_CONCENTRATION_HARD_CAP = 5;
const SOURCE_CONCENTRATION_RATIO = 0.5;
const SOURCE_CONCENTRATION_HARD_CAP = 10;
const TITLE_SIMILARITY_THRESHOLD = 0.6;
const TITLE_SIMILARITY_STOPWORDS = new Set([
  "a",
  "an",
  "and",
  "apac",
  "emea",
  "for",
  "global",
  "in",
  "of",
  "the",
  "to",
]);
const TITLE_SENIORITY_TOKENS = new Set([
  "associate",
  "intern",
  "jr",
  "junior",
  "lead",
  "principal",
  "senior",
  "sr",
  "staff",
  "ii",
  "iii",
  "iv",
]);

function buildSelectionLimits(
  ranked: NormalizedLead[],
  maxLeads: number,
  maxSimilarTitlesPerCompany: number,
): LeadSelectionLimits {
  const companyCount = new Set(
    ranked.map((lead) => normalizeCompanyKey(lead.company)).filter(Boolean),
  ).size;
  const sourceCount = new Set(
    ranked.map((lead) => String(lead.sourceId || "").trim()).filter(Boolean),
  ).size;

  return {
    maxLeads,
    maxPerCompany:
      companyCount <= 1
        ? maxLeads
        : Math.max(
            1,
            Math.min(
              COMPANY_CONCENTRATION_HARD_CAP,
              Math.ceil(maxLeads * COMPANY_CONCENTRATION_RATIO),
            ),
          ),
    maxPerSource:
      sourceCount <= 1
        ? maxLeads
        : Math.max(
            1,
            Math.min(
              SOURCE_CONCENTRATION_HARD_CAP,
              Math.ceil(maxLeads * SOURCE_CONCENTRATION_RATIO),
            ),
          ),
    maxSimilarTitlesPerCompany,
  };
}

function selectRankedLeads(
  ranked: NormalizedLead[],
  maxLeads: number,
  limits: LeadSelectionLimits,
  initialSelected: NormalizedLead[] = [],
): NormalizedLead[] {
  const selected = [...initialSelected];
  const selectedUrls = new Set(selected.map((lead) => lead.url));
  const countsByCompany = new Map<string, number>();
  const countsBySource = new Map<string, number>();
  const selectedByCompany = new Map<string, NormalizedLead[]>();

  for (const lead of selected) {
    const companyKey = normalizeCompanyKey(lead.company);
    const sourceKey = String(lead.sourceId || "").trim();
    countsByCompany.set(companyKey, (countsByCompany.get(companyKey) || 0) + 1);
    countsBySource.set(sourceKey, (countsBySource.get(sourceKey) || 0) + 1);
    const existing = selectedByCompany.get(companyKey) || [];
    existing.push(lead);
    selectedByCompany.set(companyKey, existing);
  }

  for (const lead of ranked) {
    if (selected.length >= maxLeads) break;
    if (!lead.url || selectedUrls.has(lead.url)) continue;

    const companyKey = normalizeCompanyKey(lead.company);
    const sourceKey = String(lead.sourceId || "").trim();
    const companyCount = countsByCompany.get(companyKey) || 0;
    if (companyCount >= limits.maxPerCompany) continue;

    const sourceCount = countsBySource.get(sourceKey) || 0;
    if (sourceCount >= limits.maxPerSource) continue;

    const selectedForCompany = selectedByCompany.get(companyKey) || [];
    const similarTitleCount = selectedForCompany.filter((candidate) =>
      titlesAreSimilar(candidate.title, lead.title),
    ).length;
    if (similarTitleCount >= limits.maxSimilarTitlesPerCompany) continue;

    selected.push(lead);
    selectedUrls.add(lead.url);
    countsByCompany.set(companyKey, companyCount + 1);
    countsBySource.set(sourceKey, sourceCount + 1);
    selectedForCompany.push(lead);
    selectedByCompany.set(companyKey, selectedForCompany);
  }

  return selected;
}

function titlesAreSimilar(leftTitle: string, rightTitle: string): boolean {
  const leftTokens = tokenizeTitleForSimilarity(leftTitle);
  const rightTokens = tokenizeTitleForSimilarity(rightTitle);
  if (leftTokens.length === 0 || rightTokens.length === 0) return false;

  const leftKey = leftTokens.join(" ");
  const rightKey = rightTokens.join(" ");
  if (leftKey === rightKey) return true;
  if (leftKey.includes(rightKey) || rightKey.includes(leftKey)) return true;

  const leftSet = new Set(leftTokens);
  const rightSet = new Set(rightTokens);
  let shared = 0;
  for (const token of leftSet) {
    if (rightSet.has(token)) shared += 1;
  }
  const union = new Set([...leftSet, ...rightSet]).size;
  if (union === 0) return false;
  return shared / union >= TITLE_SIMILARITY_THRESHOLD;
}

function tokenizeTitleForSimilarity(title: string): string[] {
  return String(title || "")
    .toLowerCase()
    .replace(/\([^)]*\)/g, " ")
    .replace(/[^a-z0-9]+/g, " ")
    .split(/\s+/)
    .map((token) => token.trim())
    .filter(
      (token) =>
        token &&
        !TITLE_SIMILARITY_STOPWORDS.has(token) &&
        !TITLE_SENIORITY_TOKENS.has(token),
    );
}

/**
 * B12: prior write yield per company key from the memory snapshot's intent
 * coverage (listings written per listing seen). Companies with no coverage
 * row score 0, keeping config order among themselves via the stable sort.
 */
/**
 * B7: stable intent key for memory reads and writes. Identical runs (same
 * preset, sources, roles, keywords, locations, policy, seniority, and
 * company set) share one key, so intent coverage, exploit outcomes, and
 * frontier yield accumulate across runs instead of stranding one row per
 * run id. Volatile fields (run id, timestamps, sheet id) stay out.
 */
export function buildStableIntentKey(config: ResolvedRunSettings): string {
  const words = (values: Array<string | undefined | null>) =>
    [...(values || [])]
      .map((value) => String(value || "").trim().toLowerCase())
      .filter(Boolean)
      .sort();
  const seed = {
    preset: String(config.sourcePreset || ""),
    sources: [...(config.effectiveSources || [])].sort(),
    roles: words(config.targetRoles),
    include: words(config.includeKeywords),
    exclude: words(config.excludeKeywords),
    locations: words(config.locations),
    remotePolicy: String(config.remotePolicy || "").trim().toLowerCase(),
    seniority: String(config.seniority || "").trim().toLowerCase(),
    companies: [...(config.companies || [])]
      .map((company) => normalizeCompanyKey(company.name))
      .filter(Boolean)
      .sort(),
  };
  return `intent:${createHash("sha256").update(JSON.stringify(seed)).digest("hex").slice(0, 16)}`;
}

function buildScoutYieldMap(
  memorySnapshot: DiscoveryMemorySnapshot | null,
): Map<string, number> {
  // DISCAT C2: the same per-company aggregate that steers the ATS lane.
  const yields = new Map<string, number>();
  for (const [companyKey, stats] of buildCompanyYieldStats(
    memorySnapshot?.intentCoverage || [],
  )) {
    yields.set(companyKey, stats.yield);
  }
  return yields;
}

function scoutCompanyKeys(company: CompanyTarget): string[] {
  return companyYieldKeys(company);
}

function scoutYieldScore(
  company: CompanyTarget,
  yields: Map<string, number>,
): number {
  for (const key of scoutCompanyKeys(company)) {
    const score = yields.get(key);
    if (score != null) return score;
  }
  return 0;
}

/**
 * B7: memory-fed frontier prior (0-100) for a scout company, or undefined
 * when no coverage row exists so the caller keeps the static default.
 */
function frontierPriorYield(
  company: CompanyTarget,
  yields: Map<string, number>,
): number | undefined {
  const keys = scoutCompanyKeys(company);
  if (!keys.some((key) => yields.has(key))) return undefined;
  return scoutYieldScore(company, yields) * 100;
}

export type CompanyLaneCount = {
  seen: number;
  accepted: number;
  rejected: number;
  reasons: Record<string, number>;
};

function companyLaneCountKey(sourceId: string, companyName: string): string {
  return `${String(sourceId || "")}\0${normalizeCompanyKey(companyName)}`;
}

function trackCompanyLaneCount(
  counts: Map<string, CompanyLaneCount>,
  sourceId: string,
  companyName: string,
  rejection: { reason: string } | null,
): void {
  if (!normalizeCompanyKey(companyName)) return;
  const key = companyLaneCountKey(sourceId, companyName);
  const entry = counts.get(key) || {
    seen: 0,
    accepted: 0,
    rejected: 0,
    reasons: {},
  };
  entry.seen += 1;
  if (!rejection) {
    entry.accepted += 1;
  } else {
    entry.rejected += 1;
    const reason = String(rejection.reason || "unknown");
    entry.reasons[reason] = (entry.reasons[reason] || 0) + 1;
  }
  counts.set(key, entry);
}

/**
 * B7: persist a successfully detected ATS company and its boards. Detection
 * success (a probe-verified board URL) is the write trigger — the board is
 * a discovered surface even when it currently lists zero openings. Writes
 * are best-effort: callers catch and log, never fail the run.
 */
async function recordAtsCompanyMemory(
  store: DiscoveryMemoryStore,
  company: CompanyTarget,
  detections: DetectionResult[],
  observedAt: string,
): Promise<void> {
  const companyKey =
    String(company.companyKey || "").trim() || normalizeCompanyKey(company.name);
  const usable = detections.filter((detection) =>
    String(detection.canonicalUrl || detection.boardUrl || "").trim(),
  );
  if (!companyKey || usable.length === 0) return;
  const atsHints: Record<string, string> = {};
  for (const detection of usable) {
    const hint = String(
      detection.boardToken || detection.canonicalUrl || detection.boardUrl || "",
    ).trim();
    if (hint) atsHints[detection.sourceId] = hint;
  }
  await store.upsertCompanyRecords?.([
    {
      companyKey,
      displayName: String(company.name || companyKey),
      normalizedName: String(
        company.normalizedName || company.name || companyKey,
      ).trim().toLowerCase(),
      aliasesJson: JSON.stringify(company.aliases || []),
      domainsJson: JSON.stringify(company.domains || []),
      atsHintsJson: JSON.stringify(atsHints),
      geoTagsJson: JSON.stringify(company.geoTags || []),
      roleTagsJson: JSON.stringify(company.roleTags || []),
      firstSeenAt: observedAt,
      lastSeenAt: observedAt,
      lastSuccessAt: observedAt,
      successCount: 1,
      failureCount: 0,
      confidence: 1,
      cooldownUntil: "",
    },
  ]);
  await store.upsertCareerSurfaces?.(
    usable.map((detection) => {
      const canonicalUrl = String(
        detection.canonicalUrl || detection.boardUrl || "",
      ).trim();
      let host = "";
      try {
        host = new URL(canonicalUrl).hostname.toLowerCase();
      } catch {
        host = "";
      }
      return {
        surfaceId: "",
        companyKey,
        surfaceType: "provider_board" as const,
        providerType: detection.sourceId,
        canonicalUrl,
        host,
        finalUrl: String(detection.finalUrl || canonicalUrl),
        boardToken: String(detection.boardToken || ""),
        sourceLane: "ats_provider" as const,
        verifiedStatus: "verified" as const,
        lastVerifiedAt: observedAt,
        lastSuccessAt: observedAt,
        lastFailureAt: "",
        failureReason: "",
        failureStreak: 0,
        cooldownUntil: "",
        metadataJson: JSON.stringify({ origin: "ats_detection" }),
      };
    }),
  );
}

function uniqueJoin(values: string[]): string {
  return [
    ...new Set(
      values.map((value) => String(value || "").trim()).filter(Boolean),
    ),
  ].join(" | ");
}

function determineSourceLaneFromId(sourceId: string): DiscoverySourceLane {
  const atsSourceIds: readonly string[] = [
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
  ];

  if (atsSourceIds.includes(sourceId)) {
    return "ats_provider";
  }

  if (sourceId === "grounded_web") {
    return "grounded_web";
  }

  return "company_surface";
}

function determineSurfaceTypeFromSourceId(sourceId: string): CareerSurfaceType {
  const atsSourceIds: readonly string[] = [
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
  ];

  if (atsSourceIds.includes(sourceId)) {
    return "provider_board";
  }

  if (sourceId === "grounded_web") {
    return "employer_jobs";
  }

  return "job_posting";
}

/**
 * Classifies the dominant failure reason for terminal degraded/failure states.
 * VAL-LOOP-OBS-003: Machine-readable reason code and human-readable explanation.
 * VAL-LOOP-OBS-004: Failure class differentiates dominant failure categories.
 *
 * Classification order (first match wins):
 * 1. write_failure — explicit write error
 * 2. weak_surface_discovery — no leads found at all
 * 3. strict_filtering_rejection — leads found but all rejected by matcher/normalizer
 * 4. canonical_resolution_loss — browser lane had canonical resolution failures
 * 5. exploit_budget_exhaustion — targets selected but no writes resulted
 * 6. weak_browser_seed_quality — browser-only lane had insufficient detections
 * 7. weak_ats_seed_quality — ATS lane had insufficient detections
 * 8. unknown — unclassified
 * 9. none — successful completion
 */
export function classifyFailureReason(
  lifecycleState: DiscoveryLifecycleState,
  writeResult: PipelineWriteResult,
  loopCounters: LoopCounters,
  warnings: string[],
  effectiveSources: SupportedSourceId[],
  /**
   * The warnings that decided the lifecycle state (advisories such as a
   * zero-result grounded search are already left out). Only these can
   * blame a source; defaults to `warnings`.
   */
  degradingWarnings: string[] = warnings,
): { reasonCode?: string; reasonMessage?: string; failureClass?: LoopFailureClass } {
  // Success: no failure attribution needed
  if (lifecycleState === "completed") {
    return { failureClass: "none" };
  }

  // Classification order (first match wins):
  // 1. write_failure — explicit write error (checked first — write failures are terminal and dominate)
  // 2. weak_surface_discovery — no listings seen at all
  // 3. strict_filtering_rejection — leads found but all rejected by matcher/normalizer
  // 4. canonical_resolution_loss — browser lane had canonical resolution failures
  // 5. exploit_budget_exhaustion — targets selected but no writes resulted
  // 6. weak_browser_seed_quality — browser-only lane had insufficient detections
  // 7. weak_ats_seed_quality — ATS lane had insufficient detections
  // 8. unknown — unclassified

  // 1. Write failure — takes highest priority since it is terminal and overrides any other signal
  if (writeResult.writeError) {
    return {
      reasonCode: "write_failure",
      reasonMessage: `Sheet write failed during ${writeResult.writeError.phase} phase: ${writeResult.writeError.message}`,
      failureClass: "write_failure",
    };
  }

  // 1b. Saved leads: a run that wrote rows did its job. Any partial state
  //     comes from warnings (a failed query, a skipped source), not from seed
  //     quality, so say what was saved and what went wrong instead of
  //     blaming the seeds (Stage 2f, docs/DISCOVERY-STREAMLINE-PLAN.md).
  const saved = (writeResult.appended || 0) + (writeResult.updated || 0);
  if (saved > 0) {
    const parts = [
      `Saved ${saved} lead${saved === 1 ? "" : "s"} (${writeResult.appended || 0} new, ${writeResult.updated || 0} updated).`,
    ];
    if (warnings.length > 0) {
      parts.push(
        `${warnings.length} warning${warnings.length === 1 ? "" : "s"}: ${warnings.slice(0, 2).join("; ")}`,
      );
    }
    // Warnings the Sheet writer raised (a possible duplicate to review) are
    // not a source problem; only blame sources when one of theirs is present.
    const sheetWarnings = new Set(writeResult.warnings || []);
    // Advisories and intentional opt-outs are not source problems either
    // (verify-round B12).
    const sourceWarnings = degradingWarnings.filter(
      (warning) => !sheetWarnings.has(warning) && !isInformationalLifecycleWarning(warning),
    );
    return {
      reasonCode: "saved_with_warnings",
      reasonMessage: parts.join(" "),
      failureClass: sourceWarnings.length > 0 ? "source_degraded" : "sheet_review",
    };
  }

  // 2. Weak surface discovery: no listings seen at all
  if (loopCounters.scoredSurfaces === 0 && loopCounters.atsScoutCount === 0 && loopCounters.browserScoutCount === 0) {
    return {
      reasonCode: "weak_surface_discovery",
      reasonMessage: "No surface discoveries were made by ATS or browser scouts. Check configured companies, intent keywords, and ATS board availability.",
      failureClass: "weak_surface_discovery",
    };
  }

  // 3. Strict filtering rejection: leads were seen but all were rejected
  if (loopCounters.scoredSurfaces > 0 && loopCounters.selectedExploitTargets === 0 && loopCounters.exploitSuppressions > 0) {
    return {
      reasonCode: "strict_filtering_rejection",
      reasonMessage: "Candidates were found but all were suppressed by exploit threshold. The matcher or relevance filters rejected all opportunities.",
      failureClass: "strict_filtering_rejection",
    };
  }

  // 4. Canonical resolution loss: browser lane had resolution failures
  const browserHadResolutionFailures = warnings.some(
    (w) => w.includes("hint_resolution_failed") || w.includes("canonical"),
  );
  if (browserHadResolutionFailures && loopCounters.browserScoutCount > 0) {
    return {
      reasonCode: "canonical_resolution_loss",
      reasonMessage: "Browser scout found candidates but canonical resolution failed. Candidates could not be upgraded to canonical employer or ATS surfaces.",
      failureClass: "canonical_resolution_loss",
    };
  }

  // 5. Exploit budget exhaustion: targets selected but no writes
  if (loopCounters.selectedExploitTargets > 0 && loopCounters.exploitSuppressions === 0) {
    return {
      reasonCode: "exploit_budget_exhaustion",
      reasonMessage: "Exploit targets were selected but the run reached budget limits before producing written leads.",
      failureClass: "exploit_budget_exhaustion",
    };
  }

  // 6. Weak browser seed quality: browser-only run had candidates but none became scorable
  //    Guard against operational failures — if the browser lane's upstream was
  //    unavailable (browser-use manager missing) or the grounded-search call
  //    itself errored, this is NOT a seed-quality problem. Let those runs fall
  //    through to `unknown` so the warning summary surfaces the real cause.
  const browserOperationalFailure = warnings.some(
    (w) =>
      w.includes("Grounded web source is enabled but the Browser Use session manager is unavailable") ||
      w.includes("Grounded web Google Search is enabled but the Gemini google_search client is unavailable") ||
      w.includes("optional Gemini google_search tool is unavailable") ||
      w.includes("Grounded search upstream failure") ||
      w.includes("Grounded web discovery timed out") ||
      w.includes("Gemini grounded search request failed") ||
      w.includes("Gemini grounded search HTTP"),
  );
  if (
    effectiveSources.length > 0 &&
    effectiveSources.every((sourceId) => sourceId === "grounded_web") &&
    loopCounters.browserScoutCount > 0 &&
    loopCounters.scoredSurfaces === 0 &&
    !browserOperationalFailure
  ) {
    return {
      reasonCode: "weak_browser_seed_quality",
      reasonMessage: "Browser scout attempted discovery but produced no scorable candidates. Browser recall may be weak, or profile companies may not be hiring currently.",
      failureClass: "weak_browser_seed_quality",
    };
  }

  // 7. Weak ATS seed quality: ATS had detections but few/none succeeded
  if (loopCounters.atsScoutCount > 0 && loopCounters.scoredSurfaces === 0) {
    return {
      reasonCode: "weak_ats_seed_quality",
      reasonMessage: "ATS scout attempted detection but produced no scorable candidates. ATS seed quality may be insufficient.",
      failureClass: "weak_ats_seed_quality",
    };
  }

  // 8. Unknown failure
  const warningSummary = warnings.length > 0 ? ` Warnings: ${warnings.slice(0, 3).join("; ")}` : "";
  return {
    reasonCode: "unknown",
    reasonMessage: `Discovery completed with ${lifecycleState} state but reason could not be determined.${warningSummary}`,
    failureClass: "unknown",
  };
}

function formatError(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

// Derived from the contract list so a new trigger (HUNT: `hunt`,
// `scheduled-hunt`) is never logged under a fallback label.
const VALID_DISCOVERY_RUN_TRIGGERS: ReadonlySet<DiscoveryRunTrigger> = new Set(
  DISCOVERY_RUN_TRIGGERS,
);

/**
 * Pick the trigger label to record in the DiscoveryRuns sheet tab.
 *
 * Precedence:
 *   1. The request's explicit `trigger` field (from installer scripts / UI /
 *      GitHub Actions YAML) when it's one of the known values.
 *   2. Fall back to mapping the runDiscovery dispatcher's trigger arg
 *      ("manual" | "scheduled") onto the log enum.
 */
function resolveDiscoveryRunTrigger(
  requestTrigger: DiscoveryRunTrigger | undefined,
  dispatcherTrigger: "manual" | "scheduled",
): DiscoveryRunTrigger {
  if (requestTrigger && VALID_DISCOVERY_RUN_TRIGGERS.has(requestTrigger)) {
    return requestTrigger;
  }
  return dispatcherTrigger === "scheduled" ? "cli" : "manual";
}

function mapLifecycleStateToLogStatus(
  state: DiscoveryLifecycleState,
  writeResult: PipelineWriteResult,
): "success" | "partial" | "failure" {
  if (writeResult.writeError) return "failure";
  if (state === "completed") return "success";
  if (state === "partial") return "partial";
  // DiscoveryLifecycleState "empty" — no leads but the run itself finished
  // cleanly. Record as success so the UI filter's Failure chip stays meaningful.
  return "success";
}
