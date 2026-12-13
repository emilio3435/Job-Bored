/* ============================================
   COMMAND CENTER v2 — App Config Core
   Extracted from app.js (app-config-core cut).

   Classic-global IIFE under window.JobBoredApp.configCore — NOT an ES module.
   Loaded BEFORE app.js. Sheet ID parsing, config getters, OAuth/discovery
   accessors, Google/API constants, and discovery runtime caches.
   ============================================ */
(() => {
  const root = window.JobBoredApp || (window.JobBoredApp = {});
  const configCore = root.configCore || (root.configCore = {});

  function host() {
    return window.JobBoredApp.core && window.JobBoredApp.core.host;
  }

  const MIN_PLAUSIBLE_GOOGLE_SHEET_ID_LENGTH = 20;

  function isPlausibleGoogleSheetId(value) {
    return (
      typeof value === "string" &&
      /^[a-zA-Z0-9_-]+$/.test(value) &&
      value.length >= MIN_PLAUSIBLE_GOOGLE_SHEET_ID_LENGTH &&
      value !== "YOUR_SHEET_ID_HERE"
    );
  }

  function parseGoogleSheetId(raw) {
    if (raw == null || typeof raw !== "string") return null;
    const s = raw.trim();
    if (!s) return null;
    const fromPath = s.match(
      /\/spreadsheets\/d\/([a-zA-Z0-9_-]+)(?:\/|$|\?|#)/,
    );
    if (fromPath && isPlausibleGoogleSheetId(fromPath[1])) return fromPath[1];
    const compact = s.replace(/\s/g, "");
    if (isPlausibleGoogleSheetId(compact)) {
      return compact;
    }
    return null;
  }

  /** Default dashboard label; legacy templates used "Command Center". */
  function normalizeDashboardTitle(raw) {
    const t = raw != null ? String(raw).trim() : "";
    if (!t) return "JobBored";
    if (t.toLowerCase() === "command center") return "JobBored";
    return t;
  }

  function getConfig() {
    const cfg = window.COMMAND_CENTER_CONFIG;
    if (!cfg) return null;
    const sheetId = parseGoogleSheetId(String(cfg.sheetId || ""));
    if (!sheetId || sheetId === "YOUR_SHEET_ID_HERE") return null;
    return {
      ...cfg,
      sheetId,
      title: normalizeDashboardTitle(cfg.title),
    };
  }

  /**
   * The overlay resolver: config.js values with this browser's stored
   * overrides applied, and nothing nulled.
   *
   * getConfig() returns null the moment `sheetId` fails to parse, which is
   * right for the sheet-shaped callers and wrong for everyone else — a typo'd
   * spreadsheet URL took the OAuth client id, the AI provider, and every
   * model name down with it, and Settings then re-asked for all of them
   * (GREENFIELD F6). Read this when you want the other fields regardless of
   * the sheet.
   */
  function getEffectiveConfig() {
    const overrides =
      window.JobBoredApp && window.JobBoredApp.configOverrides;
    if (overrides && typeof overrides.applyStoredConfigOverrides === "function") {
      try {
        overrides.applyStoredConfigOverrides();
      } catch (e) {
        /* localStorage may be unavailable in private/embedded contexts. */
      }
    }
    const cfg = window.COMMAND_CENTER_CONFIG;
    return cfg && typeof cfg === "object" ? { ...cfg } : {};
  }

  // Memoized decision for an off-config ?sheet= override so the resolver stays
  // cheap and only prompts once per session per target id.
  let urlSheetOverrideDecision;

  function isUrlSheetOverrideAllowed(urlSheetId, configuredSheetId) {
    // No configured sheet yet (first-run / shared setup link) → honor the URL.
    if (!configuredSheetId) return true;
    // Matches the user's own configured sheet → always fine.
    if (urlSheetId === configuredSheetId) return true;
    if (urlSheetOverrideDecision && urlSheetOverrideDecision.id === urlSheetId) {
      return urlSheetOverrideDecision.allowed;
    }
    const storageKey = `command_center_url_sheet_ok:${urlSheetId}`;
    try {
      if (
        typeof sessionStorage !== "undefined" &&
        sessionStorage.getItem(storageKey) === "1"
      ) {
        urlSheetOverrideDecision = { id: urlSheetId, allowed: true };
        return true;
      }
    } catch (e) {
      /* ignore storage access errors */
    }
    // A link is asking the signed-in user to point the dashboard (incl.
    // write-back) at a DIFFERENT sheet than they configured. Confirm first so
    // a crafted ?sheet= link cannot silently redirect reads/writes.
    let allowed = false;
    try {
      allowed =
        typeof window !== "undefined" &&
        typeof window.confirm === "function" &&
        window.confirm(
          "This link wants to open a different Google Sheet than the one you configured.\n\n" +
            "Only continue if you trust it — the dashboard will read and write to that sheet using your account.\n\n" +
            "Open the linked sheet?",
        );
    } catch (e) {
      allowed = false;
    }
    urlSheetOverrideDecision = { id: urlSheetId, allowed };
    if (allowed) {
      try {
        if (typeof sessionStorage !== "undefined") {
          sessionStorage.setItem(storageKey, "1");
        }
      } catch (e) {
        /* ignore */
      }
    }
    return allowed;
  }

  function getSheetId() {
    const params = new URLSearchParams(window.location.search);
    const urlSheet = params.get("sheet");
    const cfg = getConfig();
    const configuredSheetId = cfg ? cfg.sheetId : null;
    if (urlSheet) {
      const id = parseGoogleSheetId(urlSheet);
      if (id && isUrlSheetOverrideAllowed(id, configuredSheetId)) return id;
    }
    return configuredSheetId;
  }

  // Live read of the resolved SHEET_ID module var (distinct from getSheetId,
  // which derives from URL/config). Reads through the core host bridge once
  // app.js publishes SHEET_ID accessors.
  function getActiveSheetId() {
    const h = host();
    if (h && typeof h.getSHEET_ID === "function") {
      const activeSheetId = h.getSHEET_ID();
      if (activeSheetId) return activeSheetId;
    }
    return getSheetId();
  }

  function getOAuthClientId() {
    // W3-S3: in the app window that signs in itself, the client is the
    // app's "Desktop app" client (null until the owner chooses its file);
    // a browser's Web client ID in config.js would not work there.
    const bridge = window.jobboredDesktop;
    if (
      bridge &&
      typeof bridge === "object" &&
      bridge.info &&
      bridge.info.capabilities &&
      bridge.info.capabilities.googleSignIn === true
    ) {
      const desktopId = bridge.info.googleClientId;
      return typeof desktopId === "string" && desktopId.trim() ? desktopId.trim() : null;
    }
    const cfg = window.COMMAND_CENTER_CONFIG || {};
    const id = String(cfg.oauthClientId || "").trim();
    if (!id || id === "YOUR_CLIENT_ID_HERE.apps.googleusercontent.com") {
      return null;
    }
    return id;
  }

  /** Optional POST target for "Run discovery" (browser-use worker / Hermes / n8n / Apps Script). */
  /**
   * The discovery getters read the raw config, NOT getConfig(): that
   * helper nulls whenever the sheet id fails to parse, and a saved webhook
   * URL/secret is exactly as valid with a masked sheet id as without. Read
   * through getConfig() they vanished together with the sheet, the run went
   * out unauthenticated, and the worker's 401 was blamed on a missing
   * bootstrap (2026-09-02).
   */
  function getDiscoveryWebhookUrl() {
    const cfg = window.COMMAND_CENTER_CONFIG;
    const u = cfg && cfg.discoveryWebhookUrl;
    if (!u || typeof u !== "string") return "";
    const t = u.trim();
    return t.length > 0 ? t : "";
  }

  /**
   * Optional shared secret for the discovery webhook. When set, the dashboard
   * forwards it as the `x-discovery-secret` header so receivers that fail-closed
   * on empty secrets (e.g. the browser-use worker) accept the request.
   */
  function getDiscoveryWebhookSecret() {
    const cfg = window.COMMAND_CENTER_CONFIG;
    const s = cfg && cfg.discoveryWebhookSecret;
    if (!s || typeof s !== "string") return "";
    const t = s.trim();
    return t.length > 0 ? t : "";
  }

  /**
   * Shared token for hosted/container scraper API calls (JOBBORED_API_TOKEN).
   * Empty on loopback local-dev; packaged callers must send it as
   * Authorization: Bearer / X-Api-Token when set.
   */
  function getJobBoredApiToken() {
    const cfg = window.COMMAND_CENTER_CONFIG || {};
    const raw =
      cfg.jobBoredApiToken || cfg.hostedApiToken || cfg.apiAccessToken || "";
    return String(raw).trim();
  }

  const APPS_SCRIPT_API_BASE = "https://script.googleapis.com/v1";
  const GOOGLE_SHEETS_SCOPE = "https://www.googleapis.com/auth/spreadsheets";
  const GOOGLE_SHEETS_READONLY_SCOPE =
    "https://www.googleapis.com/auth/spreadsheets.readonly";
  const GOOGLE_USERINFO_EMAIL_SCOPE =
    "https://www.googleapis.com/auth/userinfo.email";
  const GOOGLE_USERINFO_PROFILE_SCOPE =
    "https://www.googleapis.com/auth/userinfo.profile";
  const GOOGLE_SIGNIN_SCOPES = [
    GOOGLE_SHEETS_SCOPE,
    GOOGLE_USERINFO_EMAIL_SCOPE,
    GOOGLE_USERINFO_PROFILE_SCOPE,
  ].join(" ");
  const APPS_SCRIPT_DEPLOY_SCOPES = [
    "https://www.googleapis.com/auth/script.projects",
    "https://www.googleapis.com/auth/script.deployments",
  ];
  const APPS_SCRIPT_MANAGED_BY = "command-center";
  const APPS_SCRIPT_PROJECT_TITLE = "Command Center discovery webhook";
  const APPS_SCRIPT_WEBAPP_ACCESS = "ANYONE_ANONYMOUS";
  const APPS_SCRIPT_WEBAPP_EXECUTE_AS = "USER_DEPLOYING";
  const APPS_SCRIPT_PUBLIC_ACCESS_READY = "ready";
  const APPS_SCRIPT_PUBLIC_ACCESS_NEEDS_REMEDIATION = "needs_remediation";
  const DISCOVERY_ENGINE_STATE_NONE = "none";
  const DISCOVERY_ENGINE_STATE_STUB_ONLY = "stub_only";
  const DISCOVERY_ENGINE_STATE_UNVERIFIED = "unverified";
  const DISCOVERY_ENGINE_STATE_CONNECTED = "connected";
  const GIS_INIT_STUCK_MS = 8000;
  const STARTER_PIPELINE_HEADERS = [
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
    "Search Match",
    "Favorite",
    "Dismissed At",
    "Approval Status",
    "Edit Lock",
    "Work Mode",
    "Scorer",
    "Last Seen",
    "Possible Duplicate",
  ];
  // Column letter for a 1-based column number: 26 -> "Z", 29 -> "AC".
  function columnLetter(columnNumber) {
    let n = columnNumber;
    let out = "";
    while (n > 0) {
      out = String.fromCharCode(65 + ((n - 1) % 26)) + out;
      n = Math.floor((n - 1) / 26);
    }
    return out;
  }
  const STARTER_PIPELINE_HEADER_RANGE = `Pipeline!A1:${columnLetter(STARTER_PIPELINE_HEADERS.length)}1`;

  configCore.appsScriptDeployStateCache = null;
  configCore.appsScriptDeployBusy = false;
  configCore.appsScriptDeployStatus = null;
  configCore.discoveryEngineStateCache = null;
  configCore.discoveryReadinessSnapshotCache = null;
  configCore.discoveryReadinessSnapshotPromise = null;
  configCore.discoveryWizardRuntime = null;

  Object.assign(configCore, {
    MIN_PLAUSIBLE_GOOGLE_SHEET_ID_LENGTH,
    APPS_SCRIPT_API_BASE,
    GOOGLE_SHEETS_SCOPE,
    GOOGLE_SHEETS_READONLY_SCOPE,
    GOOGLE_USERINFO_EMAIL_SCOPE,
    GOOGLE_USERINFO_PROFILE_SCOPE,
    GOOGLE_SIGNIN_SCOPES,
    APPS_SCRIPT_DEPLOY_SCOPES,
    APPS_SCRIPT_MANAGED_BY,
    APPS_SCRIPT_PROJECT_TITLE,
    APPS_SCRIPT_WEBAPP_ACCESS,
    APPS_SCRIPT_WEBAPP_EXECUTE_AS,
    APPS_SCRIPT_PUBLIC_ACCESS_READY,
    APPS_SCRIPT_PUBLIC_ACCESS_NEEDS_REMEDIATION,
    DISCOVERY_ENGINE_STATE_NONE,
    DISCOVERY_ENGINE_STATE_STUB_ONLY,
    DISCOVERY_ENGINE_STATE_UNVERIFIED,
    DISCOVERY_ENGINE_STATE_CONNECTED,
    GIS_INIT_STUCK_MS,
    STARTER_PIPELINE_HEADERS,
    STARTER_PIPELINE_HEADER_RANGE,
    isPlausibleGoogleSheetId,
    parseGoogleSheetId,
    normalizeDashboardTitle,
    getConfig,
    getEffectiveConfig,
    getSheetId,
    getActiveSheetId,
    getOAuthClientId,
    getDiscoveryWebhookUrl,
    getDiscoveryWebhookSecret,
    getJobBoredApiToken,
  });
})();
