import { existsSync, readFileSync } from "node:fs";
import { access, readFile, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  ATS_SOURCE_IDS,
  DEFAULT_ENABLED_SOURCE_IDS,
  DISCOVERY_WEBHOOK_SCHEMA_VERSION,
  SOURCE_PRESET_VALUES,
  SUPPORTED_SOURCE_IDS,
  type CandidateProfile,
  type CompanyTarget,
  type DiscoveryWebhookRequestV1,
  type EffectiveDiscoveryConfig,
  type GroundedSearchTuning,
  type SourcePreset,
  type StoredWorkerConfig,
  type SupportedSourceId,
  type UltraPlanTuning,
} from "./contracts.ts";
import { effectiveAtsCompanySeeds, slugifyCompanyKey } from "./discovery/company-keys.ts";
import {
  applySheetConfigMutation,
  buildEffectiveIntent,
  pickSheetConfigPayload,
  resolveEffectiveCompanyPools,
  resolveEffectiveSources,
} from "./discovery/effective-intent.ts";
// @ts-expect-error JS pin store has JSDoc, no sibling .d.mts
import { loadLlmConfig, migrateLlmConfigFromEnv } from "../../../server/llm-config.mjs";
// @ts-expect-error JS model-family has JSDoc, no sibling .d.mts
import { GEMINI_FLASH_FAMILY, GEMINI_FLASH_FALLBACK, resolveGeminiFlashWireModel } from "../../../server/model-family.mjs";

export type WorkerLlmProvider =
  | ""
  | "openrouter"
  | "local"
  | "openai"
  | "openai_compatible"
  | "anthropic"
  | "gemini";

export type WorkerRuntimeConfig = {
  stateDatabasePath: string;
  runStateDirectory: string;
  workerConfigPath: string;
  browserUseCommand: string;
  browserUseApiKey: string;
  browserUseProfileId: string;
  llmProvider: WorkerLlmProvider;
  llmApiKey: string;
  llmModel: string;
  llmBaseUrl: string;
  geminiApiKey: string;
  geminiModel: string;
  groundedSearchMaxResultsPerCompany: number;
  groundedSearchMaxPagesPerCompany: number;
  googleServiceAccountJson: string;
  googleServiceAccountFile: string;
  googleAccessToken: string;
  googleOAuthTokenJson: string;
  googleOAuthTokenFile: string;
  webhookSecret: string;
  allowedOrigins: string[];
  // BEAUDIT E1: Host names the loopback listener also accepts, because a
  // tunnel forwards to 127.0.0.1 with its public Host. Exact names or
  // `*.suffix`. Defaults to the tunnel providers' domains.
  allowedHosts?: string[];
  port: number;
  host: string;
  runMode: "local" | "hosted";
  asyncAckByDefault: boolean;
  // Async discovery watchdog. This is intentionally long because discovery
  // work runs in the background; per-source timeouts still bound stuck lanes.
  maxRunDurationMs?: number;
  // Feature A / Layer 4: when true (default), grounded-search runs a second
  // Gemini call with responseSchema to extract structured candidates, bypassing
  // the regex URL fallback. Disable to roll back to Call-1-only behavior.
  useStructuredExtraction: boolean;
  // Layer 5 Tier 1: SerpApi Google Jobs API key. When set, enables the
  // serpapi_google_jobs source lane, which queries Google Jobs and receives
  // structured JobPosting data without extraction. When empty, the lane
  // skips gracefully. See https://serpapi.com/.
  serpApiKey: string;
  // HOLES HUNT: the in-worker hunt scheduler and the default exploration
  // share. Optional so hand-built configs (tests, per-request copies) keep
  // compiling; loadRuntimeConfig always sets it.
  hunts?: WorkerHuntsConfig;
};

/** docs/INTERFACE-HUNTS.md §4.1, §6. */
export type WorkerHuntsConfig = {
  /** BROWSER_USE_DISCOVERY_HUNT_SCHEDULER (default on). */
  schedulerEnabled: boolean;
  /** BROWSER_USE_DISCOVERY_HUNT_TICK_MS (default 60 000). */
  tickMs: number;
  /** BROWSER_USE_DISCOVERY_EXPLORATION_SHARE: 0–1 (default 0.3, §0.10). */
  explorationShare: number;
};

export type ResolvedRunSettings = EffectiveDiscoveryConfig & {
  effectiveSources: SupportedSourceId[];
};

type RuntimeEnv = Record<string, string | undefined>;
type AnyRecord = Record<string, unknown>;

const moduleDir = dirname(fileURLToPath(import.meta.url));
const defaultWorkerHomePath = join(
  homedir(),
  ".jobbored",
  "browser-use-discovery",
);
const defaultWorkerConfigPath = join(
  defaultWorkerHomePath,
  "worker-config.json",
);
const defaultStateDatabasePath = join(
  defaultWorkerHomePath,
  "worker-state.sqlite",
);
const bundledBrowserUseCommandPath = join(
  moduleDir,
  "..",
  "bin",
  "browser-use-agent-browser.mjs",
);
const defaultRuntimeEnvFilePath = join(defaultWorkerHomePath, ".env");
const defaultHermesGoogleTokenPath = join(
  homedir(),
  ".hermes",
  "google_token.json",
);
const defaultTimezone =
  Intl.DateTimeFormat().resolvedOptions().timeZone || "America/Chicago";
// Tunnel providers own DNS for these names, so a rebinding page cannot point
// one at 127.0.0.1; the worker accepts them as Host alongside loopback.
export const DEFAULT_TUNNEL_HOST_PATTERNS: readonly string[] = [
  "*.ts.net",
  "*.ngrok-free.app",
  "*.ngrok-free.dev",
  "*.ngrok.app",
  "*.ngrok.io",
  "*.trycloudflare.com",
];

const defaultAllowedOrigins = [
  "http://localhost:8080",
  "http://127.0.0.1:8080",
  "http://localhost:8081",
  "http://127.0.0.1:8081",
];
const defaultScheduleCron = "0 7 * * 1-5";
const defaultMaxLeadsPerRun = 15;
// HOLES §0.11: a run may take 3 h; grounded search gets 15 min.
const defaultMaxRunDurationMs = 3 * 60 * 60 * 1000;
const defaultGroundedMaxRuntimeMs = 15 * 60 * 1000;
const supportedSourceSet = new Set(SUPPORTED_SOURCE_IDS);
const defaultAtsCompanies: CompanyTarget[] = [
  {
    name: "Scale AI",
    companyKey: "scale-ai",
    normalizedName: "scale-ai",
    domains: ["scale.com"],
    roleTags: ["ai strategy", "ai automation", "operations", "product manager"],
    boardHints: {
      greenhouse: "scaleai",
      ashby: "scale-ai",
    },
  },
  {
    name: "Figma",
    companyKey: "figma",
    normalizedName: "figma",
    domains: ["figma.com"],
    roleTags: ["growth marketing", "product manager", "community", "marketing operations"],
    boardHints: {
      greenhouse: "figma",
      ashby: "figma",
    },
  },
  {
    name: "Notion",
    companyKey: "notion",
    normalizedName: "notion",
    domains: ["notion.so"],
    roleTags: ["growth marketing", "product manager", "community", "marketing operations"],
    boardHints: {
      greenhouse: "notion",
      ashby: "notion",
    },
  },
];

// === UltraPlan preset-specific default values ===
// browser_only uses elevated agentic defaults:
//   - groundedSearchTuning: maxResultsPerCompany=12, maxPagesPerCompany=8, maxRuntimeMs=900000, maxTokensPerQuery=4096
//   - ultraPlanTuning: multiQuery=true, retryBroadening=true, parallelCompanyProcessing=true
// Other presets (ats_only, browser_plus_ats) use legacy conservative values:
//   - groundedSearchTuning: maxResultsPerCompany=6, maxPagesPerCompany=4, maxRuntimeMs=900000, maxTokensPerQuery=2048
//   - ultraPlanTuning: multiQuery=false, retryBroadening=false, parallelCompanyProcessing=false

/**
 * Resolves the effective UltraPlan tuning by merging explicit overrides with preset-specific defaults.
 * Explicit overrides are preserved exactly; omitted fields fall back to preset defaults.
 *
 * VAL-API-002: Explicit overrides are preserved exactly and omitted siblings still default correctly.
 * VAL-API-003: Flag toggles operate independently without coupled behavior changes.
 */
function resolveUltraPlanTuning(
  sourcePreset: SourcePreset,
  explicitTuning?: UltraPlanTuning | null,
): UltraPlanTuning {
  // browser_only uses elevated agentic defaults with all flags enabled;
  // other presets use legacy values with all flags disabled.
  const isBrowserOnly = sourcePreset === "browser_only";

  // If no explicit tuning provided, return preset defaults
  if (!explicitTuning || typeof explicitTuning !== "object") {
    return {
      multiQueryEnabled: isBrowserOnly,
      retryBroadeningEnabled: isBrowserOnly,
      parallelCompanyProcessingEnabled: isBrowserOnly,
    };
  }

  // Merge: explicit values override, rest fall back to preset defaults
  return {
    multiQueryEnabled:
      explicitTuning.multiQueryEnabled !== undefined
        ? explicitTuning.multiQueryEnabled
        : isBrowserOnly,
    retryBroadeningEnabled:
      explicitTuning.retryBroadeningEnabled !== undefined
        ? explicitTuning.retryBroadeningEnabled
        : isBrowserOnly,
    parallelCompanyProcessingEnabled:
      explicitTuning.parallelCompanyProcessingEnabled !== undefined
        ? explicitTuning.parallelCompanyProcessingEnabled
        : isBrowserOnly,
  };
}

/**
 * Resolves the effective grounded search tuning by merging explicit overrides with preset-specific defaults.
 * Explicit overrides are preserved exactly; omitted fields fall back to preset defaults.
 *
 * VAL-API-001: browser_only omitted tunables resolve to elevated agentic defaults.
 * VAL-API-005: browser_only uplift defaults do not leak into ats_only/browser_plus_ats.
 */
function resolveGroundedSearchTuning(
  sourcePreset: SourcePreset,
  explicitTuning?: GroundedSearchTuning | null,
): GroundedSearchTuning {
  // browser_only uses elevated agentic defaults; other presets use legacy values
  const isBrowserOnly = sourcePreset === "browser_only";

  // If no explicit tuning provided, return preset defaults
  if (!explicitTuning || typeof explicitTuning !== "object") {
    return {
      maxResultsPerCompany: isBrowserOnly ? 12 : 6,
      maxPagesPerCompany: isBrowserOnly ? 8 : 4,
      maxRuntimeMs: defaultGroundedMaxRuntimeMs,
      maxTokensPerQuery: isBrowserOnly ? 4096 : 2048,
      multiQueryCap: isBrowserOnly ? 4 : 3,
    };
  }

  // Merge: explicit values override, rest fall back to preset defaults
  return {
    maxResultsPerCompany:
      explicitTuning.maxResultsPerCompany !== undefined
        ? explicitTuning.maxResultsPerCompany
        : isBrowserOnly
          ? 12
          : 6,
    maxPagesPerCompany:
      explicitTuning.maxPagesPerCompany !== undefined
        ? explicitTuning.maxPagesPerCompany
        : isBrowserOnly
          ? 8
          : 4,
    maxRuntimeMs:
      explicitTuning.maxRuntimeMs !== undefined
        ? explicitTuning.maxRuntimeMs
        : defaultGroundedMaxRuntimeMs,
    maxTokensPerQuery:
      explicitTuning.maxTokensPerQuery !== undefined
        ? explicitTuning.maxTokensPerQuery
        : isBrowserOnly
          ? 4096
          : 2048,
    multiQueryCap:
      explicitTuning.multiQueryCap !== undefined
        ? explicitTuning.multiQueryCap
        : isBrowserOnly
          ? 4
          : 3,
  };
}

export function loadRuntimeConfig(
  env: RuntimeEnv = process.env,
): WorkerRuntimeConfig {
  const readHomeLlmPin = env === process.env;
  const runtimeEnv = mergeRuntimeEnvWithDotEnv(env);
  const runMode = normalizeRunMode(
    readFirst(runtimeEnv, [
      "BROWSER_USE_DISCOVERY_RUN_MODE",
      "DISCOVERY_RUN_MODE",
      "RUN_MODE",
    ]),
    "hosted",
  );
  const workerConfigPath = resolvePath(
    readFirst(runtimeEnv, [
      "BROWSER_USE_DISCOVERY_WORKER_CONFIG",
      "BROWSER_USE_DISCOVERY_CONFIG_PATH",
      "DISCOVERY_WORKER_CONFIG_PATH",
      "DISCOVERY_CONFIG_PATH",
    ]) || defaultWorkerConfigPath,
  );
  const stateDatabasePath = resolvePath(
    readFirst(runtimeEnv, [
      "BROWSER_USE_DISCOVERY_STATE_DB_PATH",
      "BROWSER_USE_DISCOVERY_STATE_PATH",
      "DISCOVERY_STATE_DB_PATH",
      "DISCOVERY_STATE_PATH",
    ]) || defaultStateDatabasePath,
  );
  const runStateDirectory = resolvePath(
    readFirst(runtimeEnv, [
      "BROWSER_USE_DISCOVERY_RUN_STATE_DIR",
      "DISCOVERY_RUN_STATE_DIR",
    ]) || join(dirname(stateDatabasePath), "run-state"),
  );
  const allowedOrigins = normalizeAllowedOrigins(
    readList(runtimeEnv, [
      "BROWSER_USE_DISCOVERY_ALLOWED_ORIGINS",
      "DISCOVERY_ALLOWED_ORIGINS",
    ]),
    runMode,
  );
  const googleAccessToken = readFirst(runtimeEnv, [
    "BROWSER_USE_DISCOVERY_GOOGLE_ACCESS_TOKEN",
    "GOOGLE_ACCESS_TOKEN",
  ]);
  const googleServiceAccountJson = readFirst(runtimeEnv, [
    "BROWSER_USE_DISCOVERY_GOOGLE_SERVICE_ACCOUNT_JSON",
    "GOOGLE_SERVICE_ACCOUNT_JSON",
    "GOOGLE_APPLICATION_CREDENTIALS_JSON",
  ]);
  const googleServiceAccountFile = resolvePath(
    readFirst(runtimeEnv, [
      "BROWSER_USE_DISCOVERY_GOOGLE_SERVICE_ACCOUNT_FILE",
      "GOOGLE_SERVICE_ACCOUNT_FILE",
      "GOOGLE_APPLICATION_CREDENTIALS",
    ]),
  );
  const googleOAuthTokenJson = readFirst(runtimeEnv, [
    "BROWSER_USE_DISCOVERY_GOOGLE_OAUTH_TOKEN_JSON",
    "GOOGLE_OAUTH_TOKEN_JSON",
  ]);
  let googleOAuthTokenFile = resolvePath(
    readFirst(runtimeEnv, [
      "BROWSER_USE_DISCOVERY_GOOGLE_OAUTH_TOKEN_FILE",
      "GOOGLE_OAUTH_TOKEN_FILE",
    ]),
  );
  if (
    !googleOAuthTokenFile &&
    runMode === "local" &&
    !googleAccessToken &&
    !googleServiceAccountJson &&
    !googleServiceAccountFile &&
    existsSync(defaultHermesGoogleTokenPath)
  ) {
    googleOAuthTokenFile = defaultHermesGoogleTokenPath;
  }
  let geminiApiKey = readFirst(runtimeEnv, [
    "BROWSER_USE_DISCOVERY_GEMINI_API_KEY",
    "DISCOVERY_GEMINI_API_KEY",
    "GEMINI_API_KEY",
  ]);
  let geminiModel =
    readFirst(runtimeEnv, [
      "BROWSER_USE_DISCOVERY_GEMINI_MODEL",
      "DISCOVERY_GEMINI_MODEL",
      "GEMINI_MODEL",
    ]) || GEMINI_FLASH_FAMILY;
  let llmProvider = resolveLlmProvider(runtimeEnv);
  let llmApiKey = resolveLlmApiKey(runtimeEnv, llmProvider);
  let llmModel = resolveLlmModel(runtimeEnv, llmProvider, geminiModel);
  let llmBaseUrl = resolveLlmBaseUrl(runtimeEnv, llmProvider);
  const pinned = applyStoredLlmPin(runtimeEnv, readHomeLlmPin, geminiModel);
  if (pinned) {
    llmProvider = pinned.llmProvider;
    llmApiKey = pinned.llmApiKey;
    llmModel = pinned.llmModel;
    llmBaseUrl = pinned.llmBaseUrl;
    geminiApiKey = pinned.geminiApiKey;
    geminiModel = pinned.geminiModel;
  }
  return {
    stateDatabasePath,
    runStateDirectory,
    workerConfigPath,
    browserUseCommand: resolveBrowserUseCommand(runtimeEnv),
    browserUseApiKey: readFirst(runtimeEnv, ["BROWSER_USE_API_KEY"]),
    browserUseProfileId: readFirst(runtimeEnv, ["BROWSER_USE_PROFILE_ID"]),
    llmProvider,
    llmApiKey,
    llmModel,
    llmBaseUrl,
    geminiApiKey,
    geminiModel,
    groundedSearchMaxResultsPerCompany: parsePositiveInt(
      readFirst(runtimeEnv, [
        "BROWSER_USE_DISCOVERY_GROUNDED_SEARCH_MAX_RESULTS_PER_COMPANY",
        "DISCOVERY_GROUNDED_SEARCH_MAX_RESULTS_PER_COMPANY",
      ]),
      6,
    ),
    groundedSearchMaxPagesPerCompany: parsePositiveInt(
      readFirst(runtimeEnv, [
        "BROWSER_USE_DISCOVERY_GROUNDED_SEARCH_MAX_PAGES_PER_COMPANY",
        "DISCOVERY_GROUNDED_SEARCH_MAX_PAGES_PER_COMPANY",
      ]),
      4,
    ),
    googleServiceAccountJson,
    googleServiceAccountFile,
    googleAccessToken,
    googleOAuthTokenJson,
    googleOAuthTokenFile,
    webhookSecret: readFirst(runtimeEnv, [
      "BROWSER_USE_DISCOVERY_WEBHOOK_SECRET",
      "DISCOVERY_WEBHOOK_SECRET",
      "WEBHOOK_SECRET",
    ]),
    allowedOrigins,
    allowedHosts: dedupeStrings([
      ...DEFAULT_TUNNEL_HOST_PATTERNS,
      ...readList(runtimeEnv, [
        "BROWSER_USE_DISCOVERY_ALLOWED_HOSTS",
        "DISCOVERY_ALLOWED_HOSTS",
      ]).map((host) => cleanString(host).toLowerCase()),
      // A cloudflared named tunnel forwards its stable hostname as Host
      // (SETUP.md, `cloudflare-named`), so the configured name is allowed.
      tunnelHostnameForAllowlist(
        readFirst(runtimeEnv, ["BROWSER_USE_DISCOVERY_TUNNEL_HOSTNAME"]),
      ),
    ].filter(Boolean)),
    port: parsePositiveInt(
      readFirst(runtimeEnv, [
        "BROWSER_USE_DISCOVERY_PORT",
        "DISCOVERY_PORT",
        "PORT",
      ]),
      8644,
    ),
    host:
      readFirst(runtimeEnv, [
        "BROWSER_USE_DISCOVERY_HOST",
        "DISCOVERY_HOST",
        "HOST",
      ]) || "127.0.0.1",
    runMode,
    asyncAckByDefault: parseBoolean(
      readFirst(runtimeEnv, [
        "BROWSER_USE_DISCOVERY_ASYNC_ACK",
        "DISCOVERY_ASYNC_ACK",
        "ASYNC_ACK",
      ]),
      true,
    ),
    maxRunDurationMs: parsePositiveInt(
      readFirst(runtimeEnv, [
        "BROWSER_USE_DISCOVERY_MAX_RUN_DURATION_MS",
        "DISCOVERY_MAX_RUN_DURATION_MS",
        "MAX_RUN_DURATION_MS",
      ]),
      defaultMaxRunDurationMs,
    ),
    useStructuredExtraction: parseBoolean(
      readFirst(runtimeEnv, [
        "BROWSER_USE_DISCOVERY_USE_STRUCTURED_EXTRACTION",
        "DISCOVERY_USE_STRUCTURED_EXTRACTION",
      ]),
      true,
    ),
    serpApiKey: readFirst(runtimeEnv, [
      "BROWSER_USE_DISCOVERY_SERPAPI_API_KEY",
      "DISCOVERY_SERPAPI_API_KEY",
      "SERPAPI_API_KEY",
    ]),
    hunts: resolveHuntsConfig(runtimeEnv),
  };
}

function resolveHuntsConfig(env: RuntimeEnv): WorkerHuntsConfig {
  const share = Number.parseFloat(
    readFirst(env, ["BROWSER_USE_DISCOVERY_EXPLORATION_SHARE"]),
  );
  return {
    schedulerEnabled: parseBoolean(
      readFirst(env, ["BROWSER_USE_DISCOVERY_HUNT_SCHEDULER"]),
      true,
    ),
    tickMs: parsePositiveInt(
      readFirst(env, ["BROWSER_USE_DISCOVERY_HUNT_TICK_MS"]),
      60_000,
    ),
    // Out of range falls back rather than clamps: "30" meant 30%, not 100%.
    explorationShare:
      Number.isFinite(share) && share >= 0 && share <= 1 ? share : 0.3,
  };
}

type StoredLlmPinFields = {
  llmProvider: WorkerLlmProvider;
  llmApiKey: string;
  llmModel: string;
  llmBaseUrl: string;
  geminiApiKey: string;
  geminiModel: string;
};

function applyStoredLlmPin(
  runtimeEnv: RuntimeEnv,
  readHomeLlmPin: boolean,
  currentGeminiModel: string,
): StoredLlmPinFields | null {
  const hasExplicitPinPath = Boolean(
    readFirst(runtimeEnv, ["JOBBORED_LLM_CONFIG_PATH"]),
  );
  // Test env objects omit the path and must not read ~/.jobbored/llm.json.
  if (!hasExplicitPinPath && !readHomeLlmPin) return null;
  migrateLlmConfigFromEnv(runtimeEnv);
  const loaded = loadLlmConfig(runtimeEnv);
  if (!loaded) return null;
  const llmProvider = normalizeLlmProvider(loaded.provider);
  if (!llmProvider) return null;
  const geminiPinned = llmProvider === "gemini";
  const resolvedModel = geminiPinned
    ? resolveGeminiFlashWireModel(loaded.model)
    : String(loaded.model || "");
  return {
    llmProvider,
    llmApiKey: String(loaded.apiKey || ""),
    llmModel: resolvedModel,
    llmBaseUrl: String(loaded.baseUrl || "") || resolveLlmBaseUrl(runtimeEnv, llmProvider),
    geminiApiKey: geminiPinned ? String(loaded.apiKey || "") : "",
    geminiModel: geminiPinned ? resolvedModel : currentGeminiModel,
  };
}

function resolveLlmProvider(env: RuntimeEnv): WorkerLlmProvider {
  const explicit = normalizeLlmProvider(
    readFirst(env, [
      "BROWSER_USE_DISCOVERY_LLM_PROVIDER",
      "DISCOVERY_LLM_PROVIDER",
      "LLM_PROVIDER",
    ]),
  );
  if (explicit) return explicit;
  if (readFirst(env, llmProviderKeys.openrouter.apiKey)) return "openrouter";
  if (
    readFirst(env, llmProviderKeys.local.baseUrl) ||
    readFirst(env, llmProviderKeys.local.model) ||
    readFirst(env, llmProviderKeys.local.apiKey)
  ) {
    return "local";
  }
  if (readFirst(env, llmProviderKeys.openai.apiKey)) return "openai";
  if (readFirst(env, llmProviderKeys.anthropic.apiKey)) return "anthropic";
  if (
    readFirst(env, llmProviderKeys.openai_compatible.baseUrl) ||
    readFirst(env, llmProviderKeys.openai_compatible.model) ||
    readFirst(env, llmProviderKeys.openai_compatible.apiKey) ||
    readFirst(env, llmGenericKeys.baseUrl) ||
    readFirst(env, llmGenericKeys.apiKey) ||
    readFirst(env, llmGenericKeys.model)
  ) {
    return "openai_compatible";
  }
  if (readFirst(env, llmProviderKeys.gemini.apiKey)) return "gemini";
  return "";
}

function resolveLlmApiKey(
  env: RuntimeEnv,
  provider: WorkerLlmProvider,
): string {
  const generic = readFirst(env, llmGenericKeys.apiKey);
  if (generic) return generic;
  if (!provider) return "";
  return readFirst(env, llmProviderKeys[provider].apiKey);
}

function resolveLlmModel(
  env: RuntimeEnv,
  provider: WorkerLlmProvider,
  geminiModel: string,
): string {
  const generic = readFirst(env, llmGenericKeys.model);
  if (generic) return generic;
  if (!provider) return "";
  const configured = readFirst(env, llmProviderKeys[provider].model);
  if (configured) return configured;
  switch (provider) {
    case "openrouter":
      return "openai/gpt-4.1-mini";
    case "openai":
      return "gpt-4.1-mini";
    case "anthropic":
      return "claude-3-5-haiku-latest";
    case "gemini":
      return geminiModel || GEMINI_FLASH_FALLBACK;
    default:
      return "";
  }
}

function resolveLlmBaseUrl(
  env: RuntimeEnv,
  provider: WorkerLlmProvider,
): string {
  const generic = readFirst(env, llmGenericKeys.baseUrl);
  if (generic) return generic;
  if (!provider) return "";
  const configured = readFirst(env, llmProviderKeys[provider].baseUrl);
  if (configured) return configured;
  switch (provider) {
    case "openrouter":
      return "https://openrouter.ai/api/v1";
    case "openai":
      return "https://api.openai.com/v1";
    case "anthropic":
      return "https://api.anthropic.com/v1";
    case "gemini":
      return "https://generativelanguage.googleapis.com/v1beta";
    default:
      return "";
  }
}

function normalizeLlmProvider(value: unknown): WorkerLlmProvider {
  const text = cleanString(value).toLowerCase().replace(/-/g, "_");
  if (text === "openrouter" || text === "open_router") return "openrouter";
  if (
    text === "local" ||
    text === "local_openai" ||
    text === "local_openai_compatible"
  ) {
    return "local";
  }
  if (text === "openai") return "openai";
  if (
    text === "openai_compatible" ||
    text === "open_ai_compatible" ||
    text === "compatible"
  ) {
    return "openai_compatible";
  }
  if (text === "anthropic" || text === "claude") return "anthropic";
  if (text === "gemini" || text === "google_gemini") return "gemini";
  return "";
}

const llmGenericKeys = {
  apiKey: [
    "BROWSER_USE_DISCOVERY_LLM_API_KEY",
    "DISCOVERY_LLM_API_KEY",
    "LLM_API_KEY",
  ],
  model: [
    "BROWSER_USE_DISCOVERY_LLM_MODEL",
    "DISCOVERY_LLM_MODEL",
    "LLM_MODEL",
  ],
  baseUrl: [
    "BROWSER_USE_DISCOVERY_LLM_BASE_URL",
    "DISCOVERY_LLM_BASE_URL",
    "LLM_BASE_URL",
  ],
} as const;

const llmProviderKeys = {
  openrouter: {
    apiKey: [
      "BROWSER_USE_DISCOVERY_OPENROUTER_API_KEY",
      "DISCOVERY_OPENROUTER_API_KEY",
      "OPENROUTER_API_KEY",
    ],
    model: [
      "BROWSER_USE_DISCOVERY_OPENROUTER_MODEL",
      "DISCOVERY_OPENROUTER_MODEL",
      "OPENROUTER_MODEL",
    ],
    baseUrl: [
      "BROWSER_USE_DISCOVERY_OPENROUTER_BASE_URL",
      "DISCOVERY_OPENROUTER_BASE_URL",
      "OPENROUTER_BASE_URL",
    ],
  },
  local: {
    apiKey: [
      "BROWSER_USE_DISCOVERY_LOCAL_LLM_API_KEY",
      "BROWSER_USE_DISCOVERY_LOCAL_API_KEY",
      "DISCOVERY_LOCAL_LLM_API_KEY",
      "LOCAL_LLM_API_KEY",
    ],
    model: [
      "BROWSER_USE_DISCOVERY_LOCAL_LLM_MODEL",
      "BROWSER_USE_DISCOVERY_LOCAL_MODEL",
      "DISCOVERY_LOCAL_LLM_MODEL",
      "LOCAL_LLM_MODEL",
    ],
    baseUrl: [
      "BROWSER_USE_DISCOVERY_LOCAL_LLM_BASE_URL",
      "BROWSER_USE_DISCOVERY_LOCAL_BASE_URL",
      "DISCOVERY_LOCAL_LLM_BASE_URL",
      "LOCAL_LLM_BASE_URL",
    ],
  },
  openai: {
    apiKey: [
      "BROWSER_USE_DISCOVERY_OPENAI_API_KEY",
      "DISCOVERY_OPENAI_API_KEY",
      "OPENAI_API_KEY",
    ],
    model: [
      "BROWSER_USE_DISCOVERY_OPENAI_MODEL",
      "DISCOVERY_OPENAI_MODEL",
      "OPENAI_MODEL",
    ],
    baseUrl: [
      "BROWSER_USE_DISCOVERY_OPENAI_BASE_URL",
      "DISCOVERY_OPENAI_BASE_URL",
      "OPENAI_BASE_URL",
    ],
  },
  openai_compatible: {
    apiKey: [
      "BROWSER_USE_DISCOVERY_OPENAI_COMPATIBLE_API_KEY",
      "DISCOVERY_OPENAI_COMPATIBLE_API_KEY",
      "OPENAI_COMPATIBLE_API_KEY",
    ],
    model: [
      "BROWSER_USE_DISCOVERY_OPENAI_COMPATIBLE_MODEL",
      "DISCOVERY_OPENAI_COMPATIBLE_MODEL",
      "OPENAI_COMPATIBLE_MODEL",
    ],
    baseUrl: [
      "BROWSER_USE_DISCOVERY_OPENAI_COMPATIBLE_BASE_URL",
      "DISCOVERY_OPENAI_COMPATIBLE_BASE_URL",
      "OPENAI_COMPATIBLE_BASE_URL",
    ],
  },
  anthropic: {
    apiKey: [
      "BROWSER_USE_DISCOVERY_ANTHROPIC_API_KEY",
      "DISCOVERY_ANTHROPIC_API_KEY",
      "ANTHROPIC_API_KEY",
    ],
    model: [
      "BROWSER_USE_DISCOVERY_ANTHROPIC_MODEL",
      "DISCOVERY_ANTHROPIC_MODEL",
      "ANTHROPIC_MODEL",
    ],
    baseUrl: [
      "BROWSER_USE_DISCOVERY_ANTHROPIC_BASE_URL",
      "DISCOVERY_ANTHROPIC_BASE_URL",
      "ANTHROPIC_BASE_URL",
    ],
  },
  gemini: {
    apiKey: [
      "BROWSER_USE_DISCOVERY_LLM_GEMINI_API_KEY",
      "DISCOVERY_LLM_GEMINI_API_KEY",
      "BROWSER_USE_DISCOVERY_GEMINI_API_KEY",
      "DISCOVERY_GEMINI_API_KEY",
      "GEMINI_API_KEY",
    ],
    model: [
      "BROWSER_USE_DISCOVERY_LLM_GEMINI_MODEL",
      "DISCOVERY_LLM_GEMINI_MODEL",
      "BROWSER_USE_DISCOVERY_GEMINI_MODEL",
      "DISCOVERY_GEMINI_MODEL",
      "GEMINI_MODEL",
    ],
    baseUrl: [
      "BROWSER_USE_DISCOVERY_LLM_GEMINI_BASE_URL",
      "DISCOVERY_LLM_GEMINI_BASE_URL",
      "GEMINI_BASE_URL",
    ],
  },
  "": {
    apiKey: [],
    model: [],
    baseUrl: [],
  },
} satisfies Record<
  WorkerLlmProvider,
  {
    apiKey: readonly string[];
    model: readonly string[];
    baseUrl: readonly string[];
  }
>;

export function resolveBrowserUseCommand(
  env: RuntimeEnv,
  fileExists: (path: string) => boolean = existsSync,
): string {
  const keys = [
    "BROWSER_USE_DISCOVERY_BROWSER_COMMAND",
    "BROWSER_USE_COMMAND",
    "DISCOVERY_BROWSER_COMMAND",
  ];
  const configuredCommand = readFirst(env, keys);
  if (configuredCommand) {
    return configuredCommand;
  }
  // Empty / unset → auto-mode: prefer the bundled wrapper if it exists, else
  // fall back to the PATH-resolved "browser-use" binary. The previous
  // hasOwnProperty escape hatch treated a literal empty env value (e.g. the
  // shipped `BROWSER_USE_DISCOVERY_BROWSER_COMMAND=` in .env.example) as an
  // explicit fetch-only opt-out, which silently disabled browser automation
  // for every user of the default config.
  if (fileExists(bundledBrowserUseCommandPath)) {
    return bundledBrowserUseCommandPath;
  }
  return "browser-use";
}

function mergeRuntimeEnvWithDotEnv(env: RuntimeEnv): RuntimeEnv {
  const envFilePath = resolveRuntimeEnvFilePath(env);
  if (!envFilePath) return env;

  const parsed = readRuntimeEnvFile(envFilePath);
  if (!parsed) return env;

  return {
    ...parsed,
    ...env,
  };
}

function resolveRuntimeEnvFilePath(env: RuntimeEnv): string {
  const explicit = resolvePath(
    readFirst(env, [
      "BROWSER_USE_DISCOVERY_WORKER_ENV",
      "BROWSER_USE_DISCOVERY_ENV_FILE",
      "DISCOVERY_ENV_FILE",
    ]),
  );
  if (explicit) return explicit;
  return env === process.env ? defaultRuntimeEnvFilePath : "";
}

// R24 F1: a missing env file — even an explicitly named one — is an empty
// file. The desktop app and a greenfield install point at ~/.jobbored/...
// before anything has written it, and the worker must still boot. A file
// that exists but cannot be read (permissions, a directory) stays fatal.
function readRuntimeEnvFile(pathname: string): RuntimeEnv | null {
  if (!pathname) return null;
  if (!existsSync(pathname)) return null;
  try {
    return parseRuntimeEnvFile(readFileSync(pathname, "utf8"));
  } catch (error) {
    throw new Error(
      `Runtime env file at ${pathname} exists but could not be read: ${formatError(error)}. Check its permissions.`,
    );
  }
}

function parseRuntimeEnvFile(text: string): RuntimeEnv {
  const out: RuntimeEnv = {};
  if (!text) return out;
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"') && value.length >= 2) ||
      (value.startsWith("'") && value.endsWith("'") && value.length >= 2)
    ) {
      value = value.slice(1, -1);
    }
    if (key) out[key] = value;
  }
  return out;
}

export async function loadStoredWorkerConfig(
  runtimeConfig: WorkerRuntimeConfig,
  sheetId: string,
): Promise<StoredWorkerConfig> {
  const fallback = buildDefaultStoredWorkerConfig(sheetId, runtimeConfig.runMode);
  const raw = await readJsonIfExists(runtimeConfig.workerConfigPath);
  if (!raw) {
    return fallback;
  }
  const candidate = pickSheetConfigPayload(raw, sheetId);
  if (!candidate || typeof candidate !== "object") {
    return fallback;
  }
  return normalizeStoredWorkerConfig(
    candidate as AnyRecord,
    sheetId,
    runtimeConfig.runMode,
  );
}

/**
 * Feature B / Layer 5 — merge caller-supplied mutations into the stored worker
 * config at `runtimeConfig.workerConfigPath` and atomically write back.
 *
 * Shallow-merge only: callers pass just the fields they want to replace
 * (e.g. `{ companies: [...] }`), everything else is preserved. Writing is
 * atomic via write-to-tmp + rename so a concurrent reader never sees a
 * half-written file.
 *
 * Returns the merged-and-normalized config.
 *
 * If no config file exists yet, one is created from the caller's mutations
 * plus the default shape produced by `buildDefaultStoredWorkerConfig`.
 */
// BEAUDIT A16: upserts are a read-modify-write of one file; two overlapping
// calls read the same document and the last rename dropped the other's
// change. Writes to one path are serialized in-process, and each re-reads the
// file inside the lock. (A concurrent write from another process, such as the
// dev-server, is not covered by this lock.)
const workerConfigWriteChains = new Map<string, Promise<unknown>>();

const SHEET_GROUP_KEYS = ["sheets", "workers", "workspaces", "bySheetId", "configs"] as const;

/** In a grouped config, switch off enabled local schedules on other sheets. */
function disableOtherLocalSchedules(document: AnyRecord, keepSheetId: string): void {
  for (const key of SHEET_GROUP_KEYS) {
    const group = document[key];
    if (!isPlainRecord(group)) continue;
    for (const [sheetId, entry] of Object.entries(group as AnyRecord)) {
      if (sheetId === keepSheetId || !isPlainRecord(entry)) continue;
      const schedule = (entry as AnyRecord).schedule;
      if (isPlainRecord(schedule) && parseBoolean((schedule as AnyRecord).enabled, false) && (schedule as AnyRecord).mode === "local") {
        (entry as AnyRecord).schedule = { ...(schedule as AnyRecord), enabled: false };
      }
    }
  }
}

/**
 * One serialized write of a sheet entry. `mutate` (optional) computes the
 * mutations from the entry as it is inside the write lock, so a decision
 * based on the current value cannot race another save; returning null writes
 * nothing. `exclusiveLocalSchedule` turns off an enabled local schedule on
 * every other sheet of a grouped config (one scheduled sheet per machine).
 */
export type StoredWorkerConfigUpsertInput = {
  sheetId: string;
  mutations: Partial<StoredWorkerConfig>;
  mutate?: (existing: StoredWorkerConfig) => Partial<StoredWorkerConfig> | null;
  exclusiveLocalSchedule?: boolean;
};

export function upsertStoredWorkerConfig(
  runtimeConfig: WorkerRuntimeConfig,
  input: StoredWorkerConfigUpsertInput,
): Promise<StoredWorkerConfig> {
  const pathname = runtimeConfig.workerConfigPath;
  if (!pathname) {
    return Promise.reject(
      new Error(
        "upsertStoredWorkerConfig: runtimeConfig.workerConfigPath is empty.",
      ),
    );
  }
  const previous = workerConfigWriteChains.get(pathname) || Promise.resolve();
  const next = previous
    .catch(() => undefined)
    .then(() => upsertStoredWorkerConfigUnlocked(runtimeConfig, pathname, input));
  workerConfigWriteChains.set(pathname, next);
  const release = () => {
    if (workerConfigWriteChains.get(pathname) === next) {
      workerConfigWriteChains.delete(pathname);
    }
  };
  next.then(release, release);
  return next;
}

async function upsertStoredWorkerConfigUnlocked(
  runtimeConfig: WorkerRuntimeConfig,
  pathname: string,
  input: StoredWorkerConfigUpsertInput,
): Promise<StoredWorkerConfig> {
  const raw = await readJsonIfExists(pathname);
  const existingPayload = raw ? pickSheetConfigPayload(raw, input.sheetId) : null;
  const existing = existingPayload && typeof existingPayload === "object"
    ? normalizeStoredWorkerConfig(
        existingPayload as AnyRecord,
        input.sheetId,
        runtimeConfig.runMode,
      )
    : buildDefaultStoredWorkerConfig(input.sheetId, runtimeConfig.runMode);
  const mutations = input.mutate ? input.mutate(existing) : input.mutations;
  if (mutations === null) return existing;
  const merged = normalizeStoredWorkerConfig(
    { ...existing, ...mutations, sheetId: input.sheetId } as AnyRecord,
    input.sheetId,
    runtimeConfig.runMode,
  );
  const nextDocument = applySheetConfigMutation(
    raw,
    input.sheetId,
    merged as unknown as Record<string, unknown>,
  );
  if (input.exclusiveLocalSchedule && merged.schedule?.enabled && merged.schedule.mode === "local") {
    disableOtherLocalSchedules(nextDocument, input.sheetId);
  }
  const tmpPath = `${pathname}.tmp-${Date.now()}-${Math.random()
    .toString(36)
    .slice(2, 10)}`;
  await writeFile(tmpPath, `${JSON.stringify(nextDocument, null, 2)}\n`, {
    encoding: "utf8",
    mode: 0o600,
  });
  await rename(tmpPath, pathname);
  return merged;
}

export function mergeDiscoveryConfig(
  storedConfig: StoredWorkerConfig,
  request: DiscoveryWebhookRequestV1,
): ResolvedRunSettings {
  if (request.schemaVersion !== DISCOVERY_WEBHOOK_SCHEMA_VERSION) {
    throw new Error(
      `Unsupported discovery schemaVersion: ${String(request.schemaVersion)}`,
    );
  }
  const profile = request.discoveryProfile || {};
  const effectiveIntent = buildEffectiveIntent({
    discoveryProfile: profile,
    mergedUserProfile: request.mergedUserProfile,
  });
  const stored = normalizeStoredWorkerConfig(
    storedConfig as AnyRecord,
    storedConfig.sheetId,
    storedConfig.mode,
  );
  const requestMaxLeads = parsePositiveInt(
    profile.maxLeadsPerRun,
    stored.maxLeadsPerRun,
  );
  const effectiveSourcePreset = cleanString(effectiveIntent.sourcePreset);
  const requestSourcePreset =
    effectiveSourcePreset &&
    (SOURCE_PRESET_VALUES as readonly string[]).includes(effectiveSourcePreset)
      ? (effectiveSourcePreset as SourcePreset)
      : undefined;
  const resolvedSourcePreset = resolveSourcePreset(
    requestSourcePreset,
    stored,
  );

  // Resolve UltraPlan and grounded search tuning based on preset and explicit overrides
  const resolvedUltraPlanTuning = resolveUltraPlanTuning(
    resolvedSourcePreset,
    profile.ultraPlanTuning,
  );
  const resolvedGroundedSearchTuning = resolveGroundedSearchTuning(
    resolvedSourcePreset,
    profile.groundedSearchTuning,
  );
  const baseCompanies = stored.companies;
  const baseAtsCompanies = effectiveAtsCompanySeeds(
    stored.atsCompanies || [],
    baseCompanies,
  );
  const companyPools = resolveEffectiveCompanyPools({
    companies: baseCompanies,
    atsCompanies: baseAtsCompanies,
    companyHistory: stored.companyHistory,
    negativeCompanyKeys: stored.negativeCompanyKeys,
    companyAllowlist: request.companyAllowlist,
    companyBlocklist: request.companyBlocklist,
    allowUnrestrictedFallback: request.allowUnrestrictedFallback,
  });
  const blockedUnresolved =
    companyPools.allowlistResolution.mode === "blocked_unresolved";

  return {
    ...stored,
    companies: cloneCompanies(companyPools.companies),
    sheetId: cleanString(request.sheetId) || stored.sheetId,
    variationKey: cleanString(request.variationKey) || "",
    requestedAt: cleanString(request.requestedAt) || "",
    atsCompanies: cloneCompanies(companyPools.atsCompanies),
    allowlistResolution: companyPools.allowlistResolution,
    allowUnrestrictedFallback: companyPools.allowUnrestrictedFallback,
    targetRoles: effectiveIntent.targetRoles.length
      ? effectiveIntent.targetRoles
      : stored.targetRoles,
    locations: effectiveIntent.locations.length
      ? effectiveIntent.locations
      : stored.locations,
    // intentFromProfile: the request's values came from the user's current
    // profile, so an empty one means "no restriction", not "use stored".
    remotePolicy:
      profile.intentFromProfile === true
        ? effectiveIntent.remotePolicy
        : effectiveIntent.remotePolicy || stored.remotePolicy,
    seniority:
      profile.intentFromProfile === true
        ? effectiveIntent.seniority
        : effectiveIntent.seniority || stored.seniority,
    includeKeywords: effectiveIntent.includeKeywords.length
      ? effectiveIntent.includeKeywords
      : stored.includeKeywords,
    excludeKeywords: dedupeStrings([
      ...stored.excludeKeywords,
      ...effectiveIntent.excludeKeywords,
    ]),
    maxLeadsPerRun: Math.min(
      stored.maxLeadsPerRun,
      requestMaxLeads || stored.maxLeadsPerRun,
    ),
    enabledSources: [...stored.enabledSources],
    schedule: {
      enabled: !!stored.schedule?.enabled,
      cron: cleanString(stored.schedule?.cron) || defaultScheduleCron,
      ...(typeof stored.schedule?.hour === "number"
        ? { hour: stored.schedule.hour }
        : {}),
      ...(typeof stored.schedule?.minute === "number"
        ? { minute: stored.schedule.minute }
        : {}),
      ...(stored.schedule?.mode ? { mode: stored.schedule.mode } : {}),
      ...(stored.schedule?.installedAt
        ? { installedAt: stored.schedule.installedAt }
        : {}),
    },
    sourcePreset: resolvedSourcePreset,
    effectiveSources: blockedUnresolved
      ? []
      : computeEffectiveSources(
          resolvedSourcePreset,
          stored.enabledSources,
          { groundedWebEnabled: effectiveIntent.groundedWebEnabled },
        ),
    ultraPlanTuning: resolvedUltraPlanTuning,
    groundedSearchTuning: resolvedGroundedSearchTuning,
    ...(profile.profileSnapshot ? { profileSnapshot: profile.profileSnapshot } : {}),
    ...(profile.searchPlan ? { searchPlan: profile.searchPlan } : {}),
  };
}

export function normalizeSourceIdList(
  sourceIds: readonly string[],
  options: {
    autoEnableGroundedWeb?: boolean;
    groundedWebEnabled?: boolean | null;
  } = {},
): SupportedSourceId[] {
  const out: SupportedSourceId[] = [];
  for (const raw of sourceIds || []) {
    const id = cleanString(raw).toLowerCase();
    if (!id || !supportedSourceSet.has(id as SupportedSourceId)) continue;
    if (!out.includes(id as SupportedSourceId)) out.push(id as SupportedSourceId);
  }
  if (!out.length) return [...DEFAULT_ENABLED_SOURCE_IDS];
  if (options.groundedWebEnabled === false) return out;
  if (
    options.autoEnableGroundedWeb !== false &&
    isLegacyAtsOnlySourceSelection(out) &&
    !out.includes("grounded_web")
  ) {
    return [...out, "grounded_web"];
  }
  return out;
}

/**
 * Resolve the effective source preset using the deterministic fallback truth
 * table defined by VAL-API-006:
 *
 * 1. Request-level preset provided → use it (explicit user intent).
 * 2. Stored explicit preset exists   → use stored preset.
 * 3. Only ATS lanes enabled          → ats_only.
 * 4. All other mixed/legacy states   → browser_plus_ats.
 *
 * browser_only remains an explicit/debug preset and is not inferred from
 * enabledSources-only legacy states.
 */
export function resolveSourcePreset(
  requestPreset: SourcePreset | undefined | null,
  storedConfig: StoredWorkerConfig,
): SourcePreset {
  // 1. Request-level preset wins.
  if (
    requestPreset &&
    (SOURCE_PRESET_VALUES as readonly string[]).includes(requestPreset)
  ) {
    return requestPreset;
  }

  // 2. Stored explicit preset.
  const storedPreset = cleanString(
    (storedConfig as AnyRecord).discoveryProfile &&
    typeof ((storedConfig as AnyRecord).discoveryProfile as AnyRecord) ===
      "object"
      ? ((storedConfig as AnyRecord).discoveryProfile as AnyRecord).sourcePreset
      : (storedConfig as AnyRecord).sourcePreset,
  );
  if (
    storedPreset &&
    (SOURCE_PRESET_VALUES as readonly string[]).includes(storedPreset)
  ) {
    return storedPreset as SourcePreset;
  }

  // 3-4. Infer from enabledSources.
  const sources = storedConfig.enabledSources || [];
  const hasAts = sources.some((id) =>
    ATS_SOURCE_IDS.includes(id as (typeof ATS_SOURCE_IDS)[number]),
  );

  if (hasAts && !sources.includes("grounded_web")) return "ats_only";
  return "browser_plus_ats";
}

/**
 * Compute the effective source list by applying routing gates based on the
 * resolved sourcePreset (VAL-ROUTE-001 through VAL-ROUTE-003):
 *
 * - browser_only:     grounded_web only (ATS lanes excluded)
 * - ats_only:         ATS lanes only (grounded_web excluded)
 * - browser_plus_ats: all sources
 */
export function computeEffectiveSources(
  sourcePreset: SourcePreset,
  enabledSources: readonly SupportedSourceId[],
  options: { groundedWebEnabled?: boolean | null } = {},
): SupportedSourceId[] {
  return resolveEffectiveSources({
    sourcePreset,
    enabledSources,
    groundedWebEnabled: options.groundedWebEnabled,
  });
}

function buildDefaultStoredWorkerConfig(
  sheetId: string,
  runMode: WorkerRuntimeConfig["runMode"],
): StoredWorkerConfig {
  return {
    sheetId: cleanString(sheetId),
    mode: runMode,
    timezone: defaultTimezone,
    companies: [],
    atsCompanies: cloneCompanies(defaultAtsCompanies),
    includeKeywords: [],
    excludeKeywords: [],
    targetRoles: [],
    locations: [],
    remotePolicy: "",
    seniority: "",
    maxLeadsPerRun: defaultMaxLeadsPerRun,
    enabledSources: [...DEFAULT_ENABLED_SOURCE_IDS],
    schedule: {
      enabled: false,
    },
  };
}

function normalizeStoredWorkerConfig(
  raw: AnyRecord,
  sheetId: string,
  runMode: WorkerRuntimeConfig["runMode"],
): StoredWorkerConfig {
  const requestedMode = normalizeRunMode(raw.mode, runMode);
  const companies = normalizeCompanies(raw.companies);
  const atsCompanies = resolveAtsCompanies(raw, companies);
  const enabledSources = normalizeSourceIdList(readSourceIdArray(raw.enabledSources), {
    groundedWebEnabled:
      typeof raw.groundedWebEnabled === "boolean"
        ? raw.groundedWebEnabled
        : null,
  });
  const schedule = isPlainRecord(raw.schedule) ? (raw.schedule as AnyRecord) : {};
  const rawDiscoveryProfile = isPlainRecord(raw.discoveryProfile)
    ? (raw.discoveryProfile as AnyRecord)
    : null;
  const storedSourcePreset = rawDiscoveryProfile
    ? cleanString(rawDiscoveryProfile.sourcePreset)
    : cleanString(raw.sourcePreset);
  const candidateProfile = normalizeCandidateProfile(raw.candidateProfile);
  const negativeCompanyKeys = normalizeStringList(raw.negativeCompanyKeys);
  const seenCompanyKeys = dedupeStrings(
    normalizeStringList(raw.seenCompanyKeys).map((key) => key.toLowerCase()),
  );
  const companyHistory = normalizeCompanies(raw.companyHistory);
  const lastRefreshAt = normalizeLastRefreshAt(raw.lastRefreshAt);
  return {
    sheetId: cleanString(raw.sheetId) || cleanString(sheetId),
    mode: requestedMode || runMode,
    timezone: cleanString(raw.timezone) || defaultTimezone,
    companies,
    atsCompanies,
    includeKeywords: normalizeStringList(raw.includeKeywords),
    excludeKeywords: normalizeStringList(raw.excludeKeywords),
    targetRoles: normalizeStringList(raw.targetRoles),
    locations: normalizeStringList(raw.locations),
    remotePolicy: cleanString(raw.remotePolicy),
    seniority: cleanString(raw.seniority),
    maxLeadsPerRun: parsePositiveInt(raw.maxLeadsPerRun, defaultMaxLeadsPerRun),
    enabledSources,
    schedule: normalizeScheduleConfig(schedule),
    ...(storedSourcePreset &&
    (SOURCE_PRESET_VALUES as readonly string[]).includes(storedSourcePreset)
      ? {
          discoveryProfile: {
            sourcePreset: storedSourcePreset as SourcePreset,
          },
        }
      : {}),
    ...(candidateProfile ? { candidateProfile } : {}),
    ...(negativeCompanyKeys.length > 0 ? { negativeCompanyKeys } : {}),
    ...(seenCompanyKeys.length > 0 ? { seenCompanyKeys } : {}),
    ...(companyHistory.length > 0 ? { companyHistory } : {}),
    ...(lastRefreshAt ? { lastRefreshAt } : {}),
  };
}

function normalizeScheduleConfig(input: AnyRecord): StoredWorkerConfig["schedule"] {
  const cron = cleanString(input.cron);
  const hour = parseOptionalIntInRange(input.hour, 0, 23);
  const minute = parseOptionalIntInRange(input.minute, 0, 59);
  const mode = normalizeScheduleMode(input.mode);
  const installedAt = cleanString(input.installedAt);
  return {
    enabled: parseBoolean(input.enabled, false),
    ...(cron ? { cron } : {}),
    ...(hour !== undefined ? { hour } : {}),
    ...(minute !== undefined ? { minute } : {}),
    ...(mode ? { mode } : {}),
    ...(installedAt ? { installedAt } : {}),
  };
}

function normalizeScheduleMode(
  input: unknown,
): StoredWorkerConfig["schedule"]["mode"] | undefined {
  return input === "browser" || input === "local" || input === "github"
    ? input
    : undefined;
}

function parseOptionalIntInRange(
  value: unknown,
  min: number,
  max: number,
): number | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isInteger(n) || n < min || n > max) return undefined;
  return n;
}

function normalizeCandidateProfile(
  input: unknown,
): StoredWorkerConfig["candidateProfile"] | undefined {
  if (!isPlainRecord(input)) return undefined;
  const resumeText =
    typeof input.resumeText === "string" ? input.resumeText : undefined;
  const rawForm = isPlainRecord(input.form)
    ? (input.form as AnyRecord)
    : undefined;
  const derivedProfile = normalizeDerivedCandidateProfile(
    (input as AnyRecord).derivedProfile,
  );
  const updatedAt =
    typeof input.updatedAt === "string" ? input.updatedAt : undefined;
  if (!resumeText && !rawForm && !derivedProfile && !updatedAt) return undefined;

  let form: StoredWorkerConfig["candidateProfile"] extends { form?: infer F } ? F : never;
  form = undefined as typeof form;
  if (rawForm) {
    const out: Record<string, string | number> = {};
    const strKeys = [
      "targetRoles",
      "skills",
      "seniority",
      "locations",
      "remotePolicy",
      "industries",
    ] as const;
    for (const key of strKeys) {
      const value = rawForm[key];
      if (typeof value === "string" && value.trim()) out[key] = value;
    }
    const yoe = rawForm.yearsOfExperience;
    if (typeof yoe === "number" && Number.isFinite(yoe)) {
      out.yearsOfExperience = yoe;
    } else if (typeof yoe === "string" && yoe.trim()) {
      out.yearsOfExperience = yoe;
    }
    if (Object.keys(out).length > 0) {
      form = out as typeof form;
    }
  }

  return {
    ...(resumeText ? { resumeText } : {}),
    ...(form ? { form } : {}),
    ...(derivedProfile ? { derivedProfile } : {}),
    ...(updatedAt ? { updatedAt } : {}),
  };
}

function normalizeDerivedCandidateProfile(
  input: unknown,
): CandidateProfile | undefined {
  if (!isPlainRecord(input)) return undefined;
  const out: CandidateProfile = {
    targetRoles: normalizeStringList(input.targetRoles),
    skills: normalizeStringList(input.skills),
    seniority: cleanString(input.seniority),
    locations: normalizeStringList(input.locations),
  };
  const remotePolicy = cleanString(input.remotePolicy).toLowerCase();
  if (remotePolicy === "remote" || remotePolicy === "hybrid" || remotePolicy === "onsite") {
    out.remotePolicy = remotePolicy;
  }
  const industries = normalizeStringList(input.industries);
  if (industries.length > 0) out.industries = industries;
  const yearsOfExperience = parseOptionalNumber(input.yearsOfExperience);
  if (typeof yearsOfExperience === "number") {
    out.yearsOfExperience = yearsOfExperience;
  }
  if (
    out.targetRoles.length === 0 &&
    out.skills.length === 0 &&
    (out.industries?.length ?? 0) === 0 &&
    out.locations.length === 0 &&
    !out.remotePolicy &&
    !out.seniority &&
    out.yearsOfExperience === undefined
  ) {
    return undefined;
  }
  return out;
}

function parseOptionalNumber(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string") {
    const n = Number.parseFloat(value.trim());
    if (Number.isFinite(n)) return n;
  }
  return undefined;
}

function normalizeLastRefreshAt(
  input: unknown,
): StoredWorkerConfig["lastRefreshAt"] | undefined {
  if (!isPlainRecord(input)) return undefined;
  const at = typeof input.at === "string" ? input.at.trim() : "";
  const source = input.source === "refresh" ? "refresh" : "manual";
  if (!at) return undefined;
  return { at, source };
}

function isLegacyAtsOnlySourceSelection(
  sourceIds: readonly SupportedSourceId[],
): boolean {
  return sourceIds.every((sourceId) =>
    ATS_SOURCE_IDS.includes(sourceId as (typeof ATS_SOURCE_IDS)[number]),
  );
}

async function readJsonIfExists(pathname: string): Promise<unknown | null> {
  if (!pathname) return null;
  try {
    await access(pathname);
  } catch {
    return null;
  }
  const text = await readFile(pathname, "utf8");
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new Error(
      `Failed to parse worker config JSON at ${pathname}: ${String(error)}`,
    );
  }
}

function normalizeCompanies(input: unknown): CompanyTarget[] {
  const items = Array.isArray(input)
    ? input
    : isPlainRecord(input)
      ? typeof input.name === "string" ||
          typeof input.company === "string" ||
          typeof input.title === "string"
        ? [input]
        : Object.values(input)
      : normalizeToList(input);
  const byName = new Map<string, CompanyTarget>();
  for (const item of items) {
    const normalized = normalizeCompanyTarget(item);
    if (!normalized || !normalized.name) continue;
    byName.set(normalized.name.toLowerCase(), normalized);
  }
  return [...byName.values()];
}

function resolveAtsCompanies(
  raw: AnyRecord,
  companies: CompanyTarget[],
): CompanyTarget[] {
  if (Object.prototype.hasOwnProperty.call(raw, "atsCompanies")) {
    return cloneCompanies(
      effectiveAtsCompanySeeds(normalizeCompanies(raw.atsCompanies), companies),
    );
  }
  if (companies.length) {
    return cloneCompanies(companies);
  }
  return cloneCompanies(defaultAtsCompanies);
}

function cloneCompanies(companies: readonly CompanyTarget[]): CompanyTarget[] {
  return companies.map((company) => ({
    ...company,
    aliases: company.aliases ? [...company.aliases] : undefined,
    domains: company.domains ? [...company.domains] : undefined,
    geoTags: company.geoTags ? [...company.geoTags] : undefined,
    roleTags: company.roleTags ? [...company.roleTags] : undefined,
    includeKeywords: company.includeKeywords ? [...company.includeKeywords] : undefined,
    excludeKeywords: company.excludeKeywords ? [...company.excludeKeywords] : undefined,
    boardHints: company.boardHints ? { ...company.boardHints } : undefined,
  }));
}

function normalizeCompanyTarget(input: unknown): CompanyTarget | null {
  if (typeof input === "string") {
    const name = cleanString(input);
    return name
      ? {
          name,
          companyKey: slugifyCompanyKey(name),
          normalizedName: normalizeCompanyName(name),
        }
      : null;
  }
  if (!isPlainRecord(input)) return null;
  const name = cleanString(input.name ?? input.company ?? input.title);
  if (!name) return null;
  const includeKeywords = normalizeStringList(input.includeKeywords);
  const excludeKeywords = normalizeStringList(input.excludeKeywords);
  const aliases = normalizeStringList(input.aliases);
  const domains = normalizeStringList(input.domains).map(normalizeDomain);
  const geoTags = normalizeStringList(input.geoTags);
  const roleTags = normalizeStringList(input.roleTags);
  const boardHints = normalizeBoardHints(input.boardHints);
  return {
    name,
    companyKey:
      cleanString(input.companyKey) || slugifyCompanyKey(name),
    normalizedName:
      cleanString(input.normalizedName) || normalizeCompanyName(name),
    ...(aliases.length ? { aliases } : {}),
    ...(domains.length ? { domains } : {}),
    ...(geoTags.length ? { geoTags } : {}),
    ...(roleTags.length ? { roleTags } : {}),
    ...(includeKeywords.length ? { includeKeywords } : {}),
    ...(excludeKeywords.length ? { excludeKeywords } : {}),
    ...(boardHints ? { boardHints } : {}),
  };
}

function normalizeBoardHints(
  input: unknown,
): CompanyTarget["boardHints"] | undefined {
  if (!isPlainRecord(input)) return undefined;
  const out: NonNullable<CompanyTarget["boardHints"]> = {};
  for (const sourceId of ATS_SOURCE_IDS) {
    const value = cleanString(input[sourceId]);
    if (value) out[sourceId] = value;
  }
  return Object.keys(out).length ? out : undefined;
}

function normalizeAllowedOrigins(
  raw: string[],
  runMode: WorkerRuntimeConfig["runMode"],
): string[] {
  const values = normalizeStringList(raw);
  if (values.length) return values;
  return runMode === "local" ? [...defaultAllowedOrigins] : [];
}

function normalizeStringList(value: unknown): string[] {
  return dedupeStrings(
    normalizeToList(value).map((item) => cleanString(item)).filter(Boolean),
  );
}

function normalizeToList(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value.flatMap((item) => normalizeToList(item));
  }
  if (typeof value === "string") {
    const text = value.trim();
    if (!text) return [];
    if (
      (text.startsWith("[") && text.endsWith("]")) ||
      (text.startsWith('"') && text.endsWith('"'))
    ) {
      try {
        const parsed = JSON.parse(text);
        if (Array.isArray(parsed)) return parsed.flatMap((item) => normalizeToList(item));
        if (typeof parsed === "string") return normalizeToList(parsed);
      } catch {
        // Fall through to delimiter parsing.
      }
    }
    return text
      .split(/[\n,;]+/)
      .map((part) => part.trim())
      .filter(Boolean);
  }
  if (value == null || typeof value === "boolean" || typeof value === "number") {
    return [];
  }
  return [String(value).trim()].filter(Boolean);
}

function readSourceIdArray(value: unknown): string[] {
  return normalizeToList(value);
}

function dedupeStrings(values: string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const value of values) {
    const normalized = cleanString(value);
    if (!normalized) continue;
    const key = normalized.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(normalized);
  }
  return out;
}

/**
 * The bare lowercase hostname from BROWSER_USE_DISCOVERY_TUNNEL_HOSTNAME,
 * which may be written as a name, name:port or a full URL.
 */
function tunnelHostnameForAllowlist(value: string): string {
  const raw = cleanString(value);
  if (!raw) return "";
  try {
    const url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`);
    return url.hostname.toLowerCase();
  } catch {
    return "";
  }
}

function cleanString(value: unknown): string {
  if (typeof value === "string") return value.trim();
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return value == null ? "" : String(value).trim();
}

function normalizeCompanyName(value: string): string {
  return cleanString(value)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function normalizeDomain(value: string): string {
  return cleanString(value)
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .replace(/\/.*$/, "")
    .replace(/^www\./, "")
    .trim();
}

function parsePositiveInt(value: unknown, fallback: number): number {
  const parsed = Number.parseInt(cleanString(value), 10);
  if (!Number.isFinite(parsed) || parsed <= 0) return fallback;
  return parsed;
}

function parseBoolean(value: unknown, fallback: boolean): boolean {
  const text = cleanString(value).toLowerCase();
  if (!text) return fallback;
  if (["1", "true", "yes", "y", "on", "enabled"].includes(text)) return true;
  if (["0", "false", "no", "n", "off", "disabled"].includes(text)) return false;
  return fallback;
}

function normalizeRunMode(
  value: unknown,
  fallback: WorkerRuntimeConfig["runMode"] = "hosted",
): WorkerRuntimeConfig["runMode"] {
  const text = cleanString(value).toLowerCase();
  if (text === "local" || text === "hosted") return text;
  return fallback;
}

function formatError(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

function readFirst(env: RuntimeEnv, keys: readonly string[]): string {
  for (const key of keys) {
    const value = cleanString(env[key]);
    if (value) return value;
  }
  return "";
}

function readList(env: RuntimeEnv, keys: readonly string[]): string[] {
  for (const key of keys) {
    const value = cleanString(env[key]);
    if (value) return normalizeToList(value);
  }
  return [];
}

function resolvePath(raw: string): string {
  const value = cleanString(raw);
  if (value === "~") return homedir();
  if (value.startsWith("~/")) return join(homedir(), value.slice(2));
  return value ? resolve(value) : "";
}

function isPlainRecord(value: unknown): value is AnyRecord {
  return !!value && typeof value === "object" && !Array.isArray(value);
}
