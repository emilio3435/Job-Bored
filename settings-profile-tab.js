/**
 * Feature B / Layer 5 — Materials/Profile controller.
 *
 * Drives the discovery-profile UI: client-side resume extraction, form
 * capture, POST /discovery-profile, and rendering of the inferred profile +
 * company shortlist. Uploaded resume text is saved to the browser-local
 * profile store so the rest of JobBored and this discovery form share one
 * canonical resume. Raw resume text is never written to localStorage.
 */
(function () {
  "use strict";

  var DISCOVERY_PROFILE_EVENT = "discovery.profile.request";
  var DISCOVERY_PROFILE_SCHEMA_VERSION = 1;
  var RUN_TIMEOUT_MS = 90_000;
  var PROFILE_REFRESH_TIMEOUT_MS = 180_000;
  var MIN_RESTORABLE_WORKER_RESUME_CHARS = 40;
  var AUTO_REFRESH_STORAGE_KEY = "settings_profile_auto_refresh";
  var DISCOVERY_LOCAL_BOOTSTRAP_STATE_PATH = "discovery-local-bootstrap.json";
  var AUTO_REFRESH_VALID_HOURS = [6, 12, 24];
  var SCHEDULE_LOCAL_STORAGE_KEY = "settings_profile_schedule_local";
  var SCHEDULE_CLOUD_STORAGE_KEY = "settings_profile_schedule_cloud";
  var SCHEDULE_SAVE_DEBOUNCE_MS = 600;
  var SCHEDULE_GITHUB_FILENAME = "command-center-discovery.yml";
  // Verbatim copy of templates/github-actions/command-center-discovery.yml.
  // Stored as an array of lines to avoid any JS template-literal collision
  // with GitHub's own ${{ ... }} expression syntax.
  var GITHUB_ACTIONS_TEMPLATE = [
    "# Command Center — POST discovery webhook from GitHub Actions (no browser CORS)",
    "#",
    "# Copy this file to: .github/workflows/command-center-discovery.yml",
    "# Set repository secrets (see templates/github-actions/README.md)",
    "# The Cloudflare relay is not a GitHub Actions target: this job refuses a relay",
    "# webhook URL with a migration note instead of failing silently.",
    "",
    "name: Command Center discovery ping",
    "",
    "on:",
    "  workflow_dispatch:",
    "  schedule:",
    "    # Daily 06:00 America/Chicago — 11:00 UTC during CDT, 12:00 UTC during CST.",
    "    - cron: \"0 11,12 * * *\"",
    "",
    "jobs:",
    "  discovery:",
    "    runs-on: ubuntu-latest",
    "    steps:",
    "      - uses: actions/checkout@v4",
    "",
    "      - name: POST discovery webhook",
    "        env:",
    "          WEBHOOK_URL: ${{ secrets.COMMAND_CENTER_DISCOVERY_WEBHOOK_URL }}",
    "          SHEET_ID: ${{ secrets.COMMAND_CENTER_SHEET_ID }}",
    "          WEBHOOK_SECRET: ${{ secrets.COMMAND_CENTER_DISCOVERY_WEBHOOK_SECRET }}",
    "          COMMAND_CENTER_DISCOVERY_PROFILE_JSON: ${{ secrets.COMMAND_CENTER_DISCOVERY_PROFILE_JSON }}",
    "          COMMAND_CENTER_DISCOVERY_PREFERENCES_JSON: ${{ secrets.COMMAND_CENTER_DISCOVERY_PREFERENCES_JSON }}",
    "        run: |",
    "          set -euo pipefail",
    "          if [ -z \"${WEBHOOK_URL:-}\" ] || [ -z \"${SHEET_ID:-}\" ]; then",
    "            echo \"Set secrets COMMAND_CENTER_DISCOVERY_WEBHOOK_URL and COMMAND_CENTER_SHEET_ID\"",
    "            exit 1",
    "          fi",
    "          LOCAL_TARGET=\"06:00\"",
    "          LOCAL_TIME=\"$(TZ=America/Chicago date +\"%H:%M\")\"",
    "          if [ \"${{ github.event_name }}\" = \"schedule\" ] && [ \"$LOCAL_TIME\" != \"$LOCAL_TARGET\" ]; then",
    "            echo \"Skipping discovery: America/Chicago local time is $LOCAL_TIME, not $LOCAL_TARGET.\"",
    "            exit 0",
    "          fi",
    "          relay_refused() {",
    "            echo \"::error::COMMAND_CENTER_DISCOVERY_WEBHOOK_URL points at the Cloudflare relay, which is retired as a GitHub Actions target: it answers 401 to any caller without its per-dashboard bearer.\"",
    "            echo \"Migrate one of two ways:\"",
    "            echo \"  1. Redeploy the relay with --sheet-id (npm run cloudflare-relay:deploy -- --sheet-id YOUR_SHEET_ID) and let Cloudflare Cron schedule runs, then delete this workflow.\"",
    "            echo \"  2. Point COMMAND_CENTER_DISCOVERY_WEBHOOK_URL at your worker's public URL or an Apps Script /exec URL.\"",
    "            echo \"See templates/github-actions/README.md, section \\\"GitHub Actions and the Cloudflare relay\\\".\"",
    "            exit 1",
    "          }",
    "          url_host() {",
    "            local host=\"${1#*://}\"",
    "            host=\"${host%%/*}\"",
    "            host=\"${host%%\\?*}\"",
    "            host=\"${host##*@}\"",
    "            printf '%s' \"${host%%:*}\" | tr '[:upper:]' '[:lower:]'",
    "          }",
    "          # Only JobBored's own relay worker names are refused up front; any other",
    "          # workers.dev handler gets the POST. A relay under another name is still",
    "          # caught by its relay-auth 401 below.",
    "          case \"$(url_host \"$WEBHOOK_URL\")\" in",
    "            jobbored-discovery-relay.*.workers.dev|jobbored-discovery-relay-*.workers.dev|command-center-forward.*.workers.dev) relay_refused ;;",
    "          esac",
    "          BODY=\"$(node scripts/run-scheduled-discovery.mjs \\",
    "            --trigger scheduled-github \\",
    "            --sheet-id \"$SHEET_ID\" \\",
    "            --dry-run)\"",
    "          SECRET_HEADER=()",
    "          if [ -n \"${WEBHOOK_SECRET:-}\" ]; then",
    "            SECRET_HEADER=(-H \"x-discovery-secret: ${WEBHOOK_SECRET}\")",
    "          fi",
    "          RESP_FILE=\"$(mktemp)\"",
    "          HTTP_RESULT=\"$(curl -sS -X POST \"$WEBHOOK_URL\" \\",
    "            -o \"$RESP_FILE\" \\",
    "            -w \"%{http_code} %{redirect_url}\" \\",
    "            -H \"Content-Type: application/json\" \\",
    "            ${SECRET_HEADER[@]+\"${SECRET_HEADER[@]}\"} \\",
    "            -d \"$BODY\")\"",
    "          HTTP_CODE=\"${HTTP_RESULT%% *}\"",
    "          REDIRECT_URL=\"${HTTP_RESULT#* }\"",
    "          if [ \"$HTTP_CODE\" = \"401\" ] && grep -Eq '\"error\"[[:space:]]*:[[:space:]]*\"(Unauthorized|relay_token_not_configured)\"' \"$RESP_FILE\"; then",
    "            cat \"$RESP_FILE\"",
    "            echo",
    "            relay_refused",
    "          fi",
    "          # An Apps Script web app runs doPost, then answers 302 to a one-time",
    "          # script.googleusercontent.com echo URL that holds its response. Read",
    "          # that by GET, without the webhook secret. Any other redirect is not",
    "          # followed: re-posting or dropping to GET elsewhere could fake success.",
    "          case \"$HTTP_CODE\" in",
    "            302|303)",
    "              if [ -n \"$REDIRECT_URL\" ] && [ \"$(url_host \"$REDIRECT_URL\")\" = \"script.googleusercontent.com\" ]; then",
    "                echo \"Apps Script accepted the POST (HTTP $HTTP_CODE); reading its response.\"",
    "                HTTP_CODE=\"$(curl -sS \"$REDIRECT_URL\" -o \"$RESP_FILE\" -w \"%{http_code}\")\"",
    "                REDIRECT_URL=\"\"",
    "              fi",
    "              ;;",
    "          esac",
    "          cat \"$RESP_FILE\"",
    "          echo",
    "          echo \"HTTP $HTTP_CODE\"",
    "          case \"$HTTP_CODE\" in",
    "            2??) ;;",
    "            *)",
    "              echo \"::error::Discovery webhook answered HTTP $HTTP_CODE.\"",
    "              if [ -n \"$REDIRECT_URL\" ]; then",
    "                echo \"It redirected to $(url_host \"$REDIRECT_URL\"); point COMMAND_CENTER_DISCOVERY_WEBHOOK_URL at the final URL.\"",
    "              fi",
    "              exit 1",
    "              ;;",
    "          esac",
    "",
  ].join("\n");

  var els = {};
  var bound = false;
  var runInFlight = false;
  var autoRefreshTimerId = null;
  var lastStatus = null;

  function qs(id) {
    return document.getElementById(id);
  }

  function cacheElements() {
    els = {
      file: qs("settingsProfileResumeFile"),
      textarea: qs("settingsProfileResumeText"),
      status: qs("settingsProfileResumeStatus"),
      clearBtn: qs("settingsProfileResumeClear"),
      targetRoles: qs("settingsProfileFormTargetRoles"),
      skills: qs("settingsProfileFormSkills"),
      seniority: qs("settingsProfileFormSeniority"),
      years: qs("settingsProfileFormYears"),
      locations: qs("settingsProfileFormLocations"),
      remotePolicy: qs("settingsProfileFormRemotePolicy"),
      keywordsExclude: qs("settingsProfileFormKeywordsExclude"),
      industries: qs("settingsProfileFormIndustries"),
      persist: qs("settingsProfilePersist"),
      runBtn: qs("settingsProfileRunBtn"),
      refreshBtn: qs("settingsProfileRefreshBtn"),
      spinner: qs("settingsProfileSpinner"),
      error: qs("settingsProfileError"),
      results: qs("settingsProfileResults"),
      statusPanel: qs("settingsProfileStatus"),
      autoRefreshToggle: qs("settingsProfileAutoRefreshToggle"),
      autoRefreshCadence: qs("settingsProfileAutoRefreshCadence"),
      autoRefreshHint: qs("settingsProfileAutoRefreshHint"),
      scheduleLocalEnable: qs("settingsProfileScheduleLocalEnable"),
      scheduleLocalTime: qs("settingsProfileScheduleLocalTime"),
      scheduleLocalOsHint: qs("settingsProfileScheduleLocalOsHint"),
      scheduleLocalCommand: qs("settingsProfileScheduleLocalCommand"),
      scheduleLocalCopyInstall: qs("settingsProfileScheduleLocalCopyInstall"),
      scheduleLocalCopyUninstall: qs("settingsProfileScheduleLocalCopyUninstall"),
      scheduleLocalBadge: qs("settingsProfileScheduleLocalBadge"),
      scheduleLocalArtifact: qs("settingsProfileScheduleLocalArtifact"),
      scheduleLocalError: qs("settingsProfileScheduleLocalError"),
      scheduleCloudEnable: qs("settingsProfileScheduleCloudEnable"),
      scheduleCloudTime: qs("settingsProfileScheduleCloudTime"),
      scheduleCloudLocalPreview: qs("settingsProfileScheduleCloudLocalPreview"),
      scheduleCloudDownload: qs("settingsProfileScheduleCloudDownload"),
      scheduleCloudBadge: qs("settingsProfileScheduleCloudBadge"),
      scheduleCloudError: qs("settingsProfileScheduleCloudError"),
    };
  }

  function setStatus(text, kind) {
    if (!els.status) return;
    els.status.textContent = String(text || "");
    els.status.dataset.kind = kind || "info";
  }

  function setError(message) {
    if (!els.error) return;
    if (!message) {
      els.error.textContent = "";
      els.error.hidden = true;
      els.error.style.display = "none";
      return;
    }
    els.error.textContent = String(message);
    els.error.hidden = false;
    els.error.style.display = "";
  }

  function setRunning(running) {
    runInFlight = !!running;
    if (els.runBtn) {
      els.runBtn.disabled = runInFlight;
      els.runBtn.textContent = runInFlight
        ? "Discovering…"
        : "Discover companies";
    }
    if (els.spinner) {
      els.spinner.hidden = !runInFlight;
    }
  }

  function getUserContentStore() {
    var UC = window.CommandCenterUserContent;
    if (!UC || typeof UC !== "object") return null;
    return UC;
  }

  function normalizeResumeText(value) {
    return String(value == null ? "" : value).trim();
  }

  function resumeLabelFromFile(file) {
    return (
      (file && file.name ? String(file.name) : "Resume").replace(/\.[^/.]+$/, "") ||
      "My resume"
    );
  }

  async function saveResumeToUserProfile(text, file, ingest) {
    var resumeText = normalizeResumeText(text);
    if (!resumeText) return false;
    var UC = getUserContentStore();
    if (!UC || typeof UC.savePrimaryResumeChecked !== "function") return false;
    if (typeof UC.openDb === "function") {
      await UC.openDb();
    }
    // RESJ K3: broken PDF text is saved only after the user confirms.
    var record = await UC.savePrimaryResumeChecked({
      source: file ? "file" : "paste",
      rawMime:
        file && ingest && typeof ingest.guessMime === "function"
          ? ingest.guessMime(file)
          : "text/plain",
      label: file ? resumeLabelFromFile(file) : "My resume",
      extractedText: resumeText,
    });
    if (!record) return { declined: true, serverWarning: "" };
    // RESJ K1: the line to show when the server copy was not saved ("" when it was).
    var sync = record && record.serverSync ? await record.serverSync : null;
    var serverWarning =
      typeof UC.describeResumeServerSync === "function"
        ? UC.describeResumeServerSync(sync)
        : "";
    return { declined: false, serverWarning: serverWarning };
  }

  async function loadSavedProfileResume() {
    var UC = getUserContentStore();
    if (!UC || typeof UC.getActiveResume !== "function") return null;
    try {
      if (typeof UC.openDb === "function") {
        await UC.openDb();
      }
      var active = await UC.getActiveResume();
      var text = active ? normalizeResumeText(active.extractedText) : "";
      if (!text) return null;
      return {
        text: text,
        label: active.label || "My resume",
        updatedAt: active.createdAt || "",
      };
    } catch (err) {
      try {
        console.info(
          "[settings-profile-tab] saved resume restore failed:",
          err && err.message ? err.message : err,
        );
      } catch (_) {
        // ignore
      }
      return null;
    }
  }

  function chooseResumeRestoreSource(status, savedProfileResume) {
    if (savedProfileResume && savedProfileResume.text) {
      return {
        text: savedProfileResume.text,
        source: "profile",
        label: savedProfileResume.label || "saved profile",
      };
    }
    var workerText =
      status && typeof status.resumeText === "string"
        ? normalizeResumeText(status.resumeText)
        : "";
    if (workerText.length >= MIN_RESTORABLE_WORKER_RESUME_CHARS) {
      return {
        text: workerText,
        source: "worker",
        label: "stored worker profile",
      };
    }
    return null;
  }

  async function handleFileChange(event) {
    var file = event && event.target && event.target.files
      ? event.target.files[0]
      : null;
    if (!file) return;
    var ingest = window.CommandCenterResumeIngest;
    if (!ingest || typeof ingest.extractTextFromFile !== "function") {
      setStatus("Resume parser not loaded. Reload the page.", "error");
      return;
    }
    setStatus("Extracting " + file.name + "…", "info");
    try {
      var text = await ingest.extractTextFromFile(file);
      if (els.textarea) els.textarea.value = text || "";
      var charCount = (text || "").length;
      /** @type {false | { declined: boolean, serverWarning: string }} */
      var saved = false;
      var saveFailed = false;
      if (charCount > 0) {
        try {
          saved = await saveResumeToUserProfile(text, file, ingest);
          profileRestoredThisSession = true;
        } catch (saveErr) {
          saveFailed = true;
          try {
            console.warn(
              "[settings-profile-tab] resume profile save failed:",
              saveErr && saveErr.message ? saveErr.message : saveErr,
            );
          } catch (_) {
            // ignore
          }
        }
      }
      // Honest UX: a storage failure (IDB quota / VersionError) must not
      // present as a clean success. The textarea still has the extracted
      // text, so tell the user to paste it into Profile > Resume to retry.
      if (saveFailed) {
        setStatus(
          "Extracted " +
            charCount.toLocaleString() +
            " characters but could not save to profile (storage error). " +
            "Paste the text into Profile > Resume to retry.",
          "warn",
        );
        return;
      }
      if (saved && saved.declined) {
        setStatus(
          "Extracted " +
            charCount.toLocaleString() +
            " characters from " +
            file.name +
            ", but didn't save them: the text came out broken. Paste the text or upload the .docx instead.",
          "warn",
        );
        return;
      }
      if (saved && saved.serverWarning) {
        setStatus(
          "Extracted " +
            charCount.toLocaleString() +
            " characters from " +
            file.name +
            ". " +
            saved.serverWarning,
          "warn",
        );
        return;
      }
      setStatus(
        charCount > 0
          ? "Extracted " +
            charCount.toLocaleString() +
            " characters from " +
            file.name +
            (saved ? " and saved it to your profile." : ".")
          : "No text found in " + file.name + ". Try pasting manually.",
        charCount > 0 ? "ok" : "warn",
      );
    } catch (err) {
      var message = err && err.message ? err.message : String(err);
      setStatus("Extraction failed: " + message, "error");
    }
  }

  function handleClearResume() {
    if (els.textarea) els.textarea.value = "";
    if (els.file) els.file.value = "";
    profileRestoredThisSession = true;
    setStatus("Resume cleared.", "info");
  }

  function readForm() {
    var form = {};
    function take(key, el) {
      if (!el) return;
      var value = String(el.value || "").trim();
      if (value) form[key] = value;
    }
    take("targetRoles", els.targetRoles);
    take("skills", els.skills);
    take("seniority", els.seniority);
    take("locations", els.locations);
    take("remotePolicy", els.remotePolicy);
    take("keywordsExclude", els.keywordsExclude);
    take("industries", els.industries);

    if (els.years) {
      var raw = String(els.years.value || "").trim();
      if (raw) {
        var n = Number(raw);
        if (Number.isFinite(n) && n >= 0) form.yearsOfExperience = n;
      }
    }
    return form;
  }

  function hasAnyFormField(form) {
    if (!form) return false;
    for (var key in form) {
      if (Object.prototype.hasOwnProperty.call(form, key)) {
        var value = form[key];
        if (typeof value === "string" && value.trim() !== "") return true;
        if (typeof value === "number" && Number.isFinite(value)) return true;
      }
    }
    return false;
  }

  function readFormFromElements(testEls) {
    var previousEls = els;
    els = Object.assign({}, els, testEls || {});
    try {
      return readForm();
    } finally {
      els = previousEls;
    }
  }

  /**
   * Derive the /discovery-profile endpoint from the user's existing
   * discoveryWebhookUrl. The same worker exposes /webhook, /discovery, and
   * /discovery-profile; the dashboard stores whichever the user pasted in,
   * so we swap the trailing path. If none recognized, append /discovery-profile.
   */
  function resolveProfileEndpoint(baseUrl) {
    var base = String(baseUrl || "").trim();
    if (!base) return "";
    try {
      var u = new URL(base);
      var path = (u.pathname || "").replace(/\/+$/, "");
      // Local browser-use workers only expose root /discovery-profile.
      // If stale setup state leaves a Hermes-style /webhooks/<id> route on
      // localhost:8644, force the browser-use path so profile refresh/status
      // requests do not 404 from /webhooks/<id>/discovery-profile.
      if (
        isBrowserUseWorkerOrigin(u) &&
        /^\/webhooks\/[^/]+(?:\/.*)?$/i.test(path)
      ) {
        u.pathname = "/discovery-profile";
      } else {
        // Replace only the trailing recognized segment so path-prefixed deployments
        // (/api/webhook -> /api/discovery-profile) resolve to the sibling endpoint
        // rather than a nested /api/webhook/discovery-profile 404.
        if (/\/(?:webhook|discovery|discovery-profile)$/i.test(path)) {
          u.pathname = path.replace(
            /\/(?:webhook|discovery|discovery-profile)$/i,
            "/discovery-profile",
          );
        } else if (path === "") {
          u.pathname = "/discovery-profile";
        } else {
          u.pathname = path + "/discovery-profile";
        }
      }
      u.search = "";
      u.hash = "";
      return u.toString();
    } catch (_) {
      return base.replace(/\/+$/, "") + "/discovery-profile";
    }
  }

  function normalizedHost(rawHost) {
    return String(rawHost || "")
      .replace(/^\[|\]$/g, "")
      .toLowerCase();
  }

  function isLoopbackHost(rawHost) {
    var host = normalizedHost(rawHost);
    return host === "localhost" || host === "127.0.0.1" || host === "::1";
  }

  function isBrowserUseWorkerOrigin(urlObj) {
    if (!urlObj) return false;
    if (!isLoopbackHost(urlObj.hostname)) return false;
    var port = urlObj.port || (urlObj.protocol === "https:" ? "443" : "80");
    return port === "8644";
  }

  function normalizeProfileUrl(raw) {
    var s = String(raw || "").trim();
    if (!s) return "";
    try {
      var u = new URL(s);
      if (u.protocol !== "http:" && u.protocol !== "https:") return "";
      u.hash = "";
      u.search = "";
      return u.toString();
    } catch (_) {
      return "";
    }
  }

  function isLocalDashboardOrigin() {
    if (!window || !window.location) return false;
    var host = normalizedHost(window.location.hostname || "");
    return (
      isLoopbackHost(host) ||
      String(window.location.port || "") === "8080"
    );
  }

  function isLocalWebhookUrl(raw) {
    var normalized = normalizeProfileUrl(raw);
    if (!normalized) return false;
    try {
      var u = new URL(normalized);
      return isLoopbackHost(u.hostname || "");
    } catch (_) {
      return false;
    }
  }

  /** config-overrides.js owns every override/transport localStorage key. */
  function configOverrides() {
    var app = window.JobBoredApp;
    return (app && app.configOverrides) || null;
  }

  function readDiscoveryTransportSetupState() {
    var store = configOverrides();
    if (!store || typeof store.readDiscoveryTransportSetupState !== "function") {
      return {};
    }
    try {
      var parsed = store.readDiscoveryTransportSetupState();
      return parsed && typeof parsed === "object" ? parsed : {};
    } catch (_) {
      return {};
    }
  }

  function getReadinessLocalWebhookUrl() {
    try {
      var fn = window.getDiscoveryReadinessSnapshot;
      var snapshot = typeof fn === "function" ? fn() : null;
      return normalizeProfileUrl(
        snapshot && snapshot.localWebhookReady ? snapshot.localWebhookUrl : "",
      );
    } catch (_) {
      return "";
    }
  }

  function resolveLocalProfileEndpointCandidate(primaryEndpoint) {
    if (!isLocalDashboardOrigin()) return "";
    if (isLocalWebhookUrl(primaryEndpoint)) return "";
    var transport = readDiscoveryTransportSetupState();
    var candidates = [
      getReadinessLocalWebhookUrl(),
      transport.localWebhookUrl,
      "http://127.0.0.1:8644/webhook",
    ];
    for (var i = 0; i < candidates.length; i += 1) {
      var candidate = normalizeProfileUrl(candidates[i]);
      if (!candidate || !isLocalWebhookUrl(candidate)) continue;
      return resolveProfileEndpoint(candidate);
    }
    return "";
  }

  function profileHealthEndpoint(profileEndpoint) {
    var normalized = normalizeProfileUrl(profileEndpoint);
    if (!normalized) return "";
    try {
      var u = new URL(normalized);
      u.pathname = "/health";
      u.search = "";
      u.hash = "";
      return u.toString();
    } catch (_) {
      return "";
    }
  }

  async function isProfileFallbackReady(profileEndpoint) {
    var healthEndpoint = profileHealthEndpoint(profileEndpoint);
    if (!healthEndpoint) return false;
    var controller =
      typeof AbortController !== "undefined" ? new AbortController() : null;
    var timeoutId = controller
      ? window.setTimeout(function () {
          controller.abort();
        }, 2500)
      : null;
    try {
      var res = await fetch(healthEndpoint, {
        method: "GET",
        signal: controller ? controller.signal : undefined,
      });
      return !!res && (res.ok || res.status === 202 || res.status === 204);
    } catch (_) {
      return false;
    } finally {
      if (timeoutId !== null) window.clearTimeout(timeoutId);
    }
  }

  function shouldRetryProfileEndpoint(error) {
    if (!error) return false;
    if (isAbortLikeError(error)) return false;
    var status = Number(error.httpStatus || 0);
    if (status === 502 || status === 503 || status === 504) return true;
    return error.network === true;
  }

  function isAbortLikeError(error) {
    if (!error) return false;
    if (error.name === "AbortError") return true;
    var message = String(error && error.message ? error.message : "").toLowerCase();
    if (!message) return false;
    return (
      message.indexOf("signal is aborted") !== -1 ||
      message.indexOf("operation was aborted") !== -1 ||
      message.indexOf("the operation was aborted") !== -1 ||
      message.indexOf("aborterror") !== -1
    );
  }

  function buildProfileTimeoutError(timeoutMs, endpoint) {
    var seconds = Math.max(1, Math.round(Number(timeoutMs || RUN_TIMEOUT_MS) / 1000));
    var err = new Error(
      "Profile request timed out after " + seconds + "s [endpoint=" + endpoint + "]",
    );
    err.name = "AbortError";
    err.timeout = true;
    err.endpoint = endpoint;
    return err;
  }

  function shouldPreferLocalProfileEndpoint(primaryEndpoint, fallbackEndpoint) {
    return (
      isLocalDashboardOrigin() &&
      !!fallbackEndpoint &&
      fallbackEndpoint !== primaryEndpoint &&
      !isLocalWebhookUrl(primaryEndpoint)
    );
  }

  function localWorkerUnavailableError(fallbackEndpoint) {
    var health = profileHealthEndpoint(fallbackEndpoint) || "http://127.0.0.1:8644/health";
    var err = new Error(
      "The discovery worker on this computer isn't running yet. Start it with npm run dev, wait a few seconds, then try again. Health check: " +
        health,
    );
    err.localWorkerUnavailable = true;
    err.endpoint = fallbackEndpoint;
    return err;
  }

  function profileEndpointPort(profileEndpoint) {
    try {
      var u = new URL(String(profileEndpoint || ""));
      var port = u.port || (u.protocol === "https:" ? "443" : "80");
      return /^\d+$/.test(port) ? port : "8644";
    } catch (_) {
      return "8644";
    }
  }

  async function requestLocalWorkerStart(profileEndpoint) {
    var origin =
      window && window.location && window.location.origin
        ? window.location.origin
        : "http://localhost:8080";
    var port = profileEndpointPort(profileEndpoint);
    var url =
      origin.replace(/\/+$/, "") +
      "/__proxy/start-discovery-worker?port=" +
      encodeURIComponent(port);
    try {
      var res = await fetch(url, { method: "POST" });
      var text = await res.text().catch(function () {
        return "";
      });
      var data = null;
      try {
        data = text ? JSON.parse(text) : null;
      } catch (_) {
        data = null;
      }
      if (res.ok && data && data.ok === true) return data;
      return {
        ok: false,
        status: res.status,
        message:
          (data && data.message) ||
          "The local dev server could not start the discovery worker.",
      };
    } catch (err) {
      return {
        ok: false,
        message: err && err.message ? err.message : String(err || "error"),
      };
    }
  }

  async function ensureLocalProfileEndpointReady(fallbackEndpoint) {
    if (await isProfileFallbackReady(fallbackEndpoint)) {
      return { ok: true, started: false };
    }
    var startResult = await requestLocalWorkerStart(fallbackEndpoint);
    if (startResult && startResult.ok === true) {
      if (await isProfileFallbackReady(fallbackEndpoint)) {
        return { ok: true, started: true, startResult: startResult };
      }
    }
    return {
      ok: false,
      startResult: startResult,
    };
  }

  function readSettingValue(id) {
    var el = qs(id);
    return el && typeof el.value === "string" ? el.value.trim() : "";
  }

  function readGlobalStringGetter(name) {
    try {
      if (!window || typeof window[name] !== "function") return "";
      var value = window[name]();
      return typeof value === "string" ? value.trim() : "";
    } catch (_) {
      return "";
    }
  }

  function resolveWebhookConfig() {
    var url =
      readSettingValue("settingsDiscoveryWebhookUrl") ||
      readGlobalStringGetter("getDiscoveryWebhookUrl") ||
      (window.COMMAND_CENTER_CONFIG &&
      typeof window.COMMAND_CENTER_CONFIG.discoveryWebhookUrl === "string"
        ? window.COMMAND_CENTER_CONFIG.discoveryWebhookUrl.trim()
        : "");
    var secret =
      readSettingValue("settingsDiscoveryWebhookSecret") ||
      readGlobalStringGetter("getDiscoveryWebhookSecret") ||
      (window.COMMAND_CENTER_CONFIG &&
      typeof window.COMMAND_CENTER_CONFIG.discoveryWebhookSecret === "string"
        ? window.COMMAND_CENTER_CONFIG.discoveryWebhookSecret.trim()
        : "");
    var sheetId =
      readSettingValue("settingsSheetId") ||
      readGlobalStringGetter("getSheetId") ||
      (window.COMMAND_CENTER_CONFIG &&
      typeof window.COMMAND_CENTER_CONFIG.sheetId === "string"
        ? window.COMMAND_CENTER_CONFIG.sheetId.trim()
        : "");
    return { url: url, secret: secret, sheetId: sheetId };
  }

  function normalizeEndpointIdentity(raw) {
    var s = raw == null ? "" : String(raw).trim();
    if (!s) return "";
    try {
      var url = new URL(s);
      url.hash = "";
      if (url.pathname !== "/") {
        url.pathname = url.pathname.replace(/\/+$/, "") || "/";
      }
      return url.toString();
    } catch (_) {
      return s.replace(/\/+$/, "");
    }
  }

  function endpointOrigin(raw) {
    var endpoint = normalizeEndpointIdentity(raw);
    if (!endpoint) return "";
    try {
      return new URL(endpoint).origin;
    } catch (_) {
      return "";
    }
  }

  function isNgrokEndpoint(raw) {
    var s = raw == null ? "" : String(raw).trim();
    if (!s) return false;
    try {
      return /(^|\.)ngrok(?:-free)?\.app$/i.test(new URL(s).hostname);
    } catch (_) {
      return /\.ngrok(?:-free)?\.app/i.test(s);
    }
  }

  function isLikelyWorkerEndpoint(raw) {
    var s = raw == null ? "" : String(raw).trim();
    if (!s) return false;
    try {
      var host = new URL(s).hostname;
      return /\.workers\.dev$/i.test(host) || /(^|\.)cloudflareworkers\.com$/i.test(host);
    } catch (_) {
      return /workers\.dev|cloudflareworkers\.com/i.test(s);
    }
  }

  function bootstrapWorkerNameFromUrl(raw) {
    try {
      var host = new URL(String(raw || "").trim()).hostname;
      if (!/\.workers\.dev$/i.test(host)) return "";
      return host.split(".")[0] || "";
    } catch (_) {
      return "";
    }
  }

  function shouldUseBootstrapSecretForEndpoint(data, endpointUrl) {
    if (!isLocalDashboardOrigin()) return false;
    var endpoint = normalizeEndpointIdentity(endpointUrl || resolveWebhookConfig().url);
    if (!endpoint) return true;
    if (isLocalWebhookUrl(endpoint) || isNgrokEndpoint(endpoint)) return true;
    var source = data && typeof data === "object" ? data : {};
    var relay = source.relay && typeof source.relay === "object" ? source.relay : null;
    var relayWorkerUrl =
      relay && typeof relay.workerUrl === "string" ? relay.workerUrl.trim() : "";
    if (relayWorkerUrl && endpointOrigin(relayWorkerUrl) === endpointOrigin(endpoint)) {
      return true;
    }
    var workerName = typeof source.workerName === "string" ? source.workerName.trim() : "";
    if (
      workerName &&
      isLikelyWorkerEndpoint(endpoint) &&
      bootstrapWorkerNameFromUrl(endpoint) === workerName
    ) {
      return true;
    }
    return false;
  }

  function updateDiscoverySecretCaches(secret, options) {
    var value = String(secret || "").trim();
    if (!value) return;
    var current = resolveWebhookConfig();
    var force = !!(options && options.force === true);
    if (!force && current && current.secret) return;
    try {
      if (
        !window.COMMAND_CENTER_CONFIG ||
        typeof window.COMMAND_CENTER_CONFIG !== "object"
      ) {
        window.COMMAND_CENTER_CONFIG = {};
      }
      window.COMMAND_CENTER_CONFIG.discoveryWebhookSecret = value;
    } catch (_) {
      // ignore
    }
    // The override store has exactly one writer (config-overrides.js
    // mergeStoredConfigOverridePatch). Reaching past it into the raw
    // localStorage key was the second writer that let Settings and the
    // six beats disagree about what was configured (GREENFIELD D2).
    try {
      var store = configOverrides();
      if (store) {
        var stored = store.readStoredConfigOverrides() || {};
        var existing =
          typeof stored.discoveryWebhookSecret === "string"
            ? stored.discoveryWebhookSecret.trim()
            : "";
        if (force || !existing) {
          store.mergeStoredConfigOverridePatch({
            discoveryWebhookSecret: value,
          });
        }
      }
    } catch (_) {
      // ignore
    }
    var secretField = qs("settingsDiscoveryWebhookSecret");
    if (
      secretField &&
      typeof secretField.value === "string" &&
      (force || !secretField.value.trim())
    ) {
      secretField.value = value;
    }
  }

  async function hydrateLocalWebhookSecretFromBootstrap(endpointUrl) {
    if (!isLocalDashboardOrigin()) return "";
    try {
      var res = await fetch(DISCOVERY_LOCAL_BOOTSTRAP_STATE_PATH, {
        cache: "no-store",
      });
      if (!res || !res.ok) return "";
      var data = await res.json().catch(function () {
        return null;
      });
      if (!data || typeof data !== "object") return "";
      var secret =
        typeof data.webhookSecret === "string" ? data.webhookSecret.trim() : "";
      if (!secret) return "";
      if (!shouldUseBootstrapSecretForEndpoint(data, endpointUrl)) return "";
      updateDiscoverySecretCaches(secret, { force: true });
      return resolveWebhookConfig().secret === secret ? secret : "";
    } catch (_) {
      return "";
    }
  }

  function escapeHtml(value) {
    return String(value == null ? "" : value)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function renderResults(payload) {
    if (!els.results) return;
    if (!payload || payload.ok !== true) {
      els.results.hidden = true;
      els.results.innerHTML = "";
      return;
    }
    var profile = payload.profile || {};
    var companies = Array.isArray(payload.companies) ? payload.companies : [];
    var persisted = payload.persisted === true;

    var profileRows = [];
    function row(label, value) {
      if (!value || (Array.isArray(value) && value.length === 0)) return;
      var display = Array.isArray(value) ? value.join(", ") : String(value);
      profileRows.push(
        '<div class="settings-profile-profile-row">' +
          '<span class="settings-profile-profile-label">' +
          escapeHtml(label) +
          "</span>" +
          '<span class="settings-profile-profile-value">' +
          escapeHtml(display) +
          "</span>" +
          "</div>",
      );
    }
    row("Target roles", profile.targetRoles);
    row("Skills", profile.skills);
    row("Seniority", profile.seniority);
    if (Number.isFinite(profile.yearsOfExperience)) {
      row("Years of experience", String(profile.yearsOfExperience));
    }
    row("Locations", profile.locations);
    row("Remote policy", profile.remotePolicy);
    row("Deal-breakers", profile.keywordsExclude);
    row("Industries", profile.industries);

    var companyCards = companies.map(function (c) {
      var name = escapeHtml(c && c.name ? c.name : "(unnamed)");
      var meta = [];
      if (c && Array.isArray(c.domains) && c.domains.length) {
        meta.push(
          '<span class="settings-profile-company-domains">' +
            escapeHtml(c.domains.join(", ")) +
            "</span>",
        );
      }
      if (c && Array.isArray(c.geoTags) && c.geoTags.length) {
        meta.push(
          '<span class="settings-profile-company-tag">' +
            escapeHtml(c.geoTags.join(", ")) +
            "</span>",
        );
      }
      if (c && Array.isArray(c.roleTags) && c.roleTags.length) {
        meta.push(
          '<span class="settings-profile-company-tag">' +
            escapeHtml(c.roleTags.join(", ")) +
            "</span>",
        );
      }
      var aliases =
        c && Array.isArray(c.aliases) && c.aliases.length
          ? '<div class="settings-profile-company-aliases">aka ' +
            escapeHtml(c.aliases.join(", ")) +
            "</div>"
          : "";
      var companyKey =
        c && typeof c.companyKey === "string" && c.companyKey
          ? c.companyKey
          : "";
      var skipButton = companyKey
        ? '<button type="button" class="settings-profile-skip-btn" ' +
          'data-company-key="' +
          escapeHtml(companyKey) +
          '" data-company-name="' +
          escapeHtml(c && c.name ? c.name : companyKey) +
          '" title="Skip this company — it won\'t re-appear on refresh">' +
          "Skip</button>"
        : "";
      return (
        '<li class="settings-profile-company" data-company-key="' +
        escapeHtml(companyKey) +
        '">' +
        '<div class="settings-profile-company-head">' +
        '<span class="settings-profile-company-name">' +
        name +
        "</span>" +
        (meta.length
          ? '<div class="settings-profile-company-meta">' +
            meta.join("") +
            "</div>"
          : "") +
        skipButton +
        "</div>" +
        aliases +
        "</li>"
      );
    });

    var fallback = payload.fallback && typeof payload.fallback === "object"
      ? payload.fallback
      : null;
    var fallbackMessage =
      fallback && typeof fallback.message === "string"
        ? String(fallback.message).trim()
        : "";
    var hasCompanies = companies.length > 0;
    var persistBadge = persisted
      ? '<span class="settings-profile-badge settings-profile-badge--ok">Written to worker-config</span>'
      : hasCompanies && fallbackMessage
        ? '<span class="settings-profile-badge">Stored list retained</span>'
        : '<span class="settings-profile-badge">Preview only</span>';
    var fallbackHintClass =
      hasCompanies && fallbackMessage
        ? "settings-field-hint"
        : "settings-field-hint settings-field-hint--warning";
    var fallbackHtml = fallbackMessage
      ? '<p class="' +
        fallbackHintClass +
        '">' +
        escapeHtml(fallbackMessage) +
        "</p>"
      : "";

    els.results.innerHTML =
      '<div class="settings-profile-results-head">' +
      '<h5 class="settings-profile-block__title">Inferred profile</h5>' +
      persistBadge +
      "</div>" +
      fallbackHtml +
      (profileRows.length
        ? '<div class="settings-profile-profile">' +
          profileRows.join("") +
          "</div>"
        : '<p class="settings-field-hint">No profile fields inferred.</p>') +
      '<h5 class="settings-profile-block__title">Company shortlist (' +
      companies.length +
      ")</h5>" +
      (companyCards.length
        ? '<ul class="settings-profile-company-list">' +
          companyCards.join("") +
          "</ul>"
        : '<p class="settings-field-hint">No companies were inferred. Add more detail to the resume or form.</p>');

    els.results.hidden = false;
  }

  async function handleRun() {
    if (runInFlight) return;
    setError("");

    var resumeText = els.textarea ? String(els.textarea.value || "").trim() : "";
    var form = readForm();
    if (!resumeText && !hasAnyFormField(form)) {
      setError(
        "Add resume text (upload or paste) or fill at least one form field before running.",
      );
      return;
    }
    if (resumeText) {
      try {
        var saved = await saveResumeToUserProfile(
          resumeText,
          null,
          window.CommandCenterResumeIngest,
        );
        // RESJ K3-RUN: the user kept their resume over broken text, so
        // that text must not reach the discovery worker either.
        if (saved && saved.declined) {
          setError(
            "Discovery didn't run: this resume text came out broken. Paste clean text or upload the .docx, then run again.",
          );
          return;
        }
      } catch (saveErr) {
        try {
          console.warn(
            "[settings-profile-tab] resume profile save before run failed:",
            saveErr && saveErr.message ? saveErr.message : saveErr,
          );
        } catch (_) {
          // ignore
        }
      }
    }

    var payload = {
      persist: !!(els.persist && els.persist.checked),
    };
    if (resumeText) payload.resumeText = resumeText;
    if (hasAnyFormField(form)) payload.form = form;

    setRunning(true);
    if (els.results) {
      els.results.hidden = true;
      els.results.innerHTML = "";
    }
    // Tell the Runs modal (if open) that a manual run is now in flight so
    // it can show a ghost row at the top until the real row lands in the
    // sheet. Listener: runs-tab.js. Best-effort — document may be missing
    // in tests; ignore failures.
    dispatchDiscoveryRunEvent("jobbored:discovery-run-started", { trigger: "manual" });

    var runOk = false;
    try {
      var data = await postProfileEndpoint(payload);
      if (!data || data.ok !== true) {
        setError(
          data && typeof data.message === "string"
            ? data.message
            : "Unexpected response from worker.",
        );
        return;
      }

      runOk = true;
      renderResults(data);
      refreshStatusPanel();
    } catch (err) {
      if (err && err.name === "AbortError") {
        setError(
          "Request timed out after " +
            Math.round(RUN_TIMEOUT_MS / 1000) +
            "s. Worker may be cold-starting — try again.",
        );
      } else {
        var message = err && err.message ? err.message : String(err);
        setError("Request failed: " + message);
      }
    } finally {
      setRunning(false);
      dispatchDiscoveryRunEvent("jobbored:discovery-run-finished", {
        trigger: "manual",
        ok: runOk,
      });
    }
  }

  // Best-effort CustomEvent dispatcher used by handleRun / handleRefresh.
  // Keeps runs-tab.js decoupled from this module's fetch internals.
  function dispatchDiscoveryRunEvent(name, detail) {
    try {
      if (typeof document === "undefined") return;
      if (typeof CustomEvent !== "function") return;
      document.dispatchEvent(new CustomEvent(name, { detail: detail || {} }));
    } catch (_) {
      // Swallow — this is purely a UX nicety for the Runs modal.
    }
  }

  // Shared helper for POSTing to /discovery-profile from non-run paths.
  // Returns parsed response or throws.
  async function postProfileEndpoint(payload, timeoutMs) {
    var config = resolveWebhookConfig();
    var primaryEndpoint = resolveProfileEndpoint(config.url);
    if (!primaryEndpoint) {
      throw new Error(
        "No discovery webhook URL configured. Set it in Discovery drawer → Connection first.",
      );
    }
    var body = Object.assign(
      {
        event: DISCOVERY_PROFILE_EVENT,
        schemaVersion: DISCOVERY_PROFILE_SCHEMA_VERSION,
      },
      payload || {},
    );
    if (config.sheetId && !body.sheetId) body.sheetId = config.sheetId;

    async function sendProfileRequest(endpoint, secretOverride, requestTimeoutMs) {
      var controller =
        typeof AbortController !== "undefined" ? new AbortController() : null;
      var timeoutId = controller
        ? window.setTimeout(function () {
            controller.abort();
          }, requestTimeoutMs || timeoutMs || RUN_TIMEOUT_MS)
        : null;
      try {
        var headers = { "Content-Type": "application/json" };
        var secret = String(secretOverride || "").trim();
        if (secret) headers["x-discovery-secret"] = secret;
        // Relay requests carry the per-dashboard bearer (G24) and retry
        // once with a refreshed token on a relay 401.
        var relayFetch =
          typeof window !== "undefined" &&
          window.JobBoredRelayAuth &&
          typeof window.JobBoredRelayAuth.fetch === "function"
            ? window.JobBoredRelayAuth.fetch
            : fetch;
        console.info("[settings-profile-tab] POST", endpoint, "mode=" + (body.mode || "manual"));
        var res = await relayFetch(endpoint, {
          method: "POST",
          headers: headers,
          body: JSON.stringify(body),
          signal: controller ? controller.signal : undefined,
        });
        var text = await res.text().catch(function () {
          return "";
        });
        var data = null;
        try {
          data = text ? JSON.parse(text) : null;
        } catch (_) {
          data = null;
        }
        if (!res.ok) {
          var message =
            (data && typeof data.message === "string"
              ? data.message
              : "Request failed with HTTP " + res.status) +
            (data && typeof data.detail === "string" ? " — " + data.detail : "") +
            " [endpoint=" + endpoint + "]";
          var httpError = new Error(message);
          httpError.httpStatus = res.status;
          httpError.endpoint = endpoint;
          httpError.responseData = data;
          throw httpError;
        }
        return data;
      } catch (err) {
        if (err && err.httpStatus) throw err;
        if (isAbortLikeError(err)) {
          throw buildProfileTimeoutError(
            requestTimeoutMs || timeoutMs || RUN_TIMEOUT_MS,
            endpoint,
          );
        }
        var networkError = err instanceof Error ? err : new Error(String(err || "Request failed"));
        networkError.network = true;
        networkError.endpoint = endpoint;
        throw networkError;
      } finally {
        if (timeoutId !== null) window.clearTimeout(timeoutId);
      }
    }

    var fallbackEndpoint = resolveLocalProfileEndpointCandidate(primaryEndpoint);
    var preferLocal = shouldPreferLocalProfileEndpoint(
      primaryEndpoint,
      fallbackEndpoint,
    );
    var hasLocalEndpoint =
      isLocalWebhookUrl(primaryEndpoint) || isLocalWebhookUrl(fallbackEndpoint);
    if (!config.secret && hasLocalEndpoint) {
      config.secret =
        (await hydrateLocalWebhookSecretFromBootstrap(primaryEndpoint)) ||
        config.secret;
    }

    function isDiscoverySecretMismatchError(error) {
      if (!error || Number(error.httpStatus || 0) !== 401) return false;
      var data = error.responseData || null;
      if (data && typeof data === "object") {
        var category =
          data.auth && typeof data.auth.category === "string"
            ? data.auth.category
            : "";
        if (category === "secret_mismatch") return true;
      }
      return /x-discovery-secret.*match.*configured secret|unauthorized discovery webhook request/i.test(
        String(error.message || ""),
      );
    }

    async function retryProfileRequestWithBootstrapSecret(error, endpoint) {
      if (!isDiscoverySecretMismatchError(error)) return null;
      var previousSecret = String(config.secret || "").trim();
      var freshSecret = await hydrateLocalWebhookSecretFromBootstrap(endpoint);
      if (!freshSecret || freshSecret === previousSecret) return null;
      config.secret = freshSecret;
      return sendProfileRequest(endpoint, config.secret);
    }

    if (preferLocal) {
      var localReady = await ensureLocalProfileEndpointReady(fallbackEndpoint);
      if (localReady.ok) {
        try {
          console.info(
            "[settings-profile-tab] using local discovery worker for profile request",
            fallbackEndpoint,
          );
          return await sendProfileRequest(fallbackEndpoint, config.secret);
        } catch (localErr) {
          var recoveredLocal = await retryProfileRequestWithBootstrapSecret(
            localErr,
            fallbackEndpoint,
          );
          if (recoveredLocal) return recoveredLocal;
          try {
            console.info(
              "[settings-profile-tab] local profile request failed:",
              localErr && localErr.message ? localErr.message : localErr,
            );
          } catch (_) {
            // ignore
          }
          throw localErr;
        }
      }
      throw localWorkerUnavailableError(fallbackEndpoint);
    }

    var primaryError;
    var isRefreshMode = String(body.mode || "") === "refresh";
    try {
      return await sendProfileRequest(primaryEndpoint, config.secret);
    } catch (err) {
      var recoveredPrimary = await retryProfileRequestWithBootstrapSecret(
        err,
        primaryEndpoint,
      );
      if (recoveredPrimary) return recoveredPrimary;
      primaryError = err;
    }

    // Refresh can take materially longer under quota windows + deep retries.
    // Retry once with an extended timeout before falling back.
    if (isRefreshMode && isAbortLikeError(primaryError)) {
      try {
        return await sendProfileRequest(
          primaryEndpoint,
          config.secret,
          Math.max(RUN_TIMEOUT_MS, 180000),
        );
      } catch (retryErr) {
        primaryError = retryErr;
      }
    }

    if (
      fallbackEndpoint &&
      fallbackEndpoint !== primaryEndpoint &&
      shouldRetryProfileEndpoint(primaryError) &&
      (await isProfileFallbackReady(fallbackEndpoint))
    ) {
      try {
        console.info(
          "[settings-profile-tab] retrying profile request against local worker",
          fallbackEndpoint,
        );
        return await sendProfileRequest(fallbackEndpoint, config.secret);
      } catch (fallbackErr) {
        try {
          console.info(
            "[settings-profile-tab] local profile fallback failed:",
            fallbackErr && fallbackErr.message ? fallbackErr.message : fallbackErr,
          );
        } catch (_) {
          // ignore
        }
      }
    }

    throw primaryError;
  }

  async function handleRefresh() {
    if (runInFlight) return;
    setError("");
    setRunning(true);
    if (els.results) {
      els.results.hidden = true;
      els.results.innerHTML = "";
    }
    dispatchDiscoveryRunEvent("jobbored:discovery-run-started", {
      trigger: "manual",
      mode: "refresh",
    });
    var refreshOk = false;
    try {
      var data = await postProfileEndpoint(
        { mode: "refresh" },
        PROFILE_REFRESH_TIMEOUT_MS,
      );
      if (!data || data.ok !== true) {
        setError(
          (data && data.message) ||
            "Refresh failed — no response from the worker.",
        );
        return;
      }
      refreshOk = true;
      renderResults(data);
      refreshStatusPanel();
    } catch (err) {
      if (err && err.name === "AbortError") {
        setError(
          "Refresh timed out after " +
            Math.round(PROFILE_REFRESH_TIMEOUT_MS / 1000) +
            "s. Worker may be cold-starting — try again.",
        );
      } else {
        setError("Refresh failed: " + (err && err.message ? err.message : err));
      }
    } finally {
      setRunning(false);
      dispatchDiscoveryRunEvent("jobbored:discovery-run-finished", {
        trigger: "manual",
        mode: "refresh",
        ok: refreshOk,
      });
    }
  }

  async function handleSkipCompany(companyKey, companyName, buttonEl) {
    if (!companyKey) return;
    if (buttonEl && buttonEl.disabled) return;
    if (buttonEl) {
      buttonEl.disabled = true;
      buttonEl.textContent = "Skipping…";
    }
    try {
      await postProfileEndpoint(
        {
          mode: "skip_company",
          skipCompanyKeys: [companyKey],
        },
        15000,
      );
      // Visually remove the skipped company from the rendered list so the UI
      // reflects the new negative-list entry without requiring a refresh.
      var row =
        buttonEl && buttonEl.closest ? buttonEl.closest(".settings-profile-company") : null;
      if (row && row.parentNode) row.parentNode.removeChild(row);
    } catch (err) {
      setError(
        "Could not skip " +
          (companyName || companyKey) +
          ": " +
          (err && err.message ? err.message : err),
      );
      if (buttonEl) {
        buttonEl.disabled = false;
        buttonEl.textContent = "Skip";
      }
    }
  }

  // ── Daily refresh status panel ─────────────────────────────────────
  // Short-circuit the worker to get a read-only snapshot of stored profile,
  // negative list, and last-refresh timestamp. Called on tab activation and
  // after every successful run/refresh so the panel reflects reality without
  // requiring a page reload.

  function formatRelativeAbsolute(isoDate) {
    if (!isoDate) return "";
    try {
      var d = new Date(isoDate);
      if (isNaN(d.getTime())) return isoDate;
      return (
        d.toLocaleDateString(undefined, {
          year: "numeric",
          month: "short",
          day: "numeric",
        }) +
        " " +
        d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })
      );
    } catch (_) {
      return isoDate;
    }
  }

  function formatResumeCharCount(count) {
    var safeCount = Math.max(0, Number(count) || 0);
    return (
      safeCount.toLocaleString() +
      " " +
      (safeCount === 1 ? "char resume" : "chars resume")
    );
  }

  function formatSavedProfileValue(status, savedProfileResume) {
    if (savedProfileResume && savedProfileResume.text) {
      return escapeHtml(
        formatResumeCharCount(savedProfileResume.text.length) +
          " saved in this browser" +
          (savedProfileResume.updatedAt
            ? " · updated " + formatRelativeAbsolute(savedProfileResume.updatedAt)
            : ""),
      );
    }
    if (status && status.hasStoredProfile) {
      return escapeHtml(
        formatResumeCharCount(status.resumeTextLength) +
          (status.profileUpdatedAt
            ? " · updated " + formatRelativeAbsolute(status.profileUpdatedAt)
            : ""),
      );
    }
    return '<span class="settings-profile-status__value--muted">Not saved yet — run Discover below to store one</span>';
  }

  function renderStatusPanel(status, savedProfileResume) {
    if (!els.statusPanel) return;
    if (!status && !(savedProfileResume && savedProfileResume.text)) {
      els.statusPanel.hidden = true;
      els.statusPanel.innerHTML = "";
      return;
    }
    var auto = readAutoRefreshState();
    var storedValue = formatSavedProfileValue(status, savedProfileResume);
    var lastRefreshValue = status && status.lastRefreshAt
      ? escapeHtml(
          formatRelativeAbsolute(status.lastRefreshAt) +
            (status.lastRefreshSource
              ? " (via " + status.lastRefreshSource + ")"
              : ""),
        )
      : '<span class="settings-profile-status__value--muted">Never</span>';
    var autoValue = auto.enabled
      ? escapeHtml("Every " + auto.intervalHours + "h (this tab only)")
      : '<span class="settings-profile-status__value--muted">Off</span>';
    var negativeValue = status && status.negativeCompanyCount
      ? escapeHtml(status.negativeCompanyCount + " skipped")
      : '<span class="settings-profile-status__value--muted">None</span>';
    var historyValue = status && Number.isFinite(status.historyCompanyCount)
      ? escapeHtml(String(status.historyCompanyCount))
      : '<span class="settings-profile-status__value--muted">0</span>';
    var companyValue = escapeHtml(String((status && status.companyCount) || 0));

    els.statusPanel.innerHTML =
      '<div class="settings-profile-status__head">📅 Daily refresh</div>' +
      '<div class="settings-profile-status__grid">' +
      '<span class="settings-profile-status__label">Stored profile</span>' +
      '<span class="settings-profile-status__value">' + storedValue + "</span>" +
      '<span class="settings-profile-status__label">Companies</span>' +
      '<span class="settings-profile-status__value">' + companyValue + "</span>" +
      '<span class="settings-profile-status__label">Auto-refresh</span>' +
      '<span class="settings-profile-status__value">' + autoValue + "</span>" +
      '<span class="settings-profile-status__label">Skipped</span>' +
      '<span class="settings-profile-status__value">' + negativeValue + "</span>" +
      '<span class="settings-profile-status__label">History</span>' +
      '<span class="settings-profile-status__value">' + historyValue + "</span>" +
      '<span class="settings-profile-status__label">Last refresh</span>' +
      '<span class="settings-profile-status__value">' + lastRefreshValue + "</span>" +
      "</div>";
    els.statusPanel.hidden = false;
  }

  // Track whether we've already restored persisted profile fields this
  // session so we don't keep clobbering edits on every status poll.
  var profileRestoredThisSession = false;

  async function restorePersistedProfile(status) {
    if (profileRestoredThisSession) return;
    var savedProfileResume = await loadSavedProfileResume();
    var resumeSource = chooseResumeRestoreSource(status, savedProfileResume);
    var hasWorkerProfile = !!(status && status.hasStoredProfile);
    if (!resumeSource && !hasWorkerProfile) return;
    var didRestore = false;
    // Resume textarea: prefer the browser-local profile resume. Fall back to
    // worker text only when it is long enough to plausibly be a resume, so a
    // stale bad value like "f" cannot clobber the real profile.
    if (
      els.textarea &&
      !String(els.textarea.value || "").trim() &&
      resumeSource &&
      resumeSource.text
    ) {
      els.textarea.value = resumeSource.text;
      didRestore = true;
    }
    // Form fields: only restore each one when its input is empty.
    var form = hasWorkerProfile && status.form ? status.form : {};
    var fieldMap = {
      targetRoles: els.targetRoles,
      skills: els.skills,
      seniority: els.seniority,
      years: els.years,
      locations: els.locations,
      remotePolicy: els.remotePolicy,
      keywordsExclude: els.keywordsExclude,
      industries: els.industries,
    };
    Object.keys(fieldMap).forEach(function (key) {
      var el = fieldMap[key];
      if (!el) return;
      var current = String(el.value || "").trim();
      if (current) return;
      var stored = form[key];
      if (stored === undefined || stored === null) return;
      el.value = String(stored);
      didRestore = true;
    });
    if (didRestore) {
      profileRestoredThisSession = true;
      var bits = [];
      if (resumeSource && resumeSource.text) {
        bits.push(
          resumeSource.text.length.toLocaleString() +
            " chars resume from " +
            (resumeSource.source === "profile"
              ? "your saved profile"
              : "the worker"),
        );
      }
      if (status && status.formFieldCount) {
        bits.push(status.formFieldCount + " form field" + (status.formFieldCount === 1 ? "" : "s"));
      }
      if (bits.length) {
        setStatus(
          "Loaded your saved profile (" + bits.join(", ") + "). Edit or clear before discovering.",
          "info",
        );
      }
    }
  }

  async function refreshStatusPanel() {
    if (!els.statusPanel) return;
    var config = resolveWebhookConfig();
    // Require both URL + sheetId; without sheetId the worker rejects status.
    if (!config.url || !config.sheetId) {
      var savedProfileResumeWithoutConfig = await loadSavedProfileResume();
      renderStatusPanel(null, savedProfileResumeWithoutConfig);
      await restorePersistedProfile(null);
      return;
    }
    try {
      var data = await postProfileEndpoint({ mode: "status" }, 10000);
      if (data && data.ok === true && data.status) {
        lastStatus = data.status;
        var savedProfileResume = await loadSavedProfileResume();
        renderStatusPanel(lastStatus, savedProfileResume);
        await restorePersistedProfile(lastStatus);
      }
    } catch (err) {
      // Non-fatal — status panel is a convenience. Keep the UI clean.
      try {
        console.info(
          "[settings-profile-tab] status fetch failed:",
          err && err.message ? err.message : err,
        );
      } catch (_) {
        // ignore
      }
    }
  }

  // ── Auto-refresh while tab is open ────────────────────────────────
  // Path A of the daily-refresh cadence options. Fires the shared discovery
  // webhook path at the user-selected cadence (6/12/24h) while the dashboard
  // tab is open.
  // State persists in localStorage so returning to the tab resumes the
  // schedule at the correct offset. Idempotent with Cloudflare cron — both
  // can be enabled; extra fires just overwrite the same company list.

  function readAutoRefreshState() {
    // Default to enabled so new users get passive discovery cadence for free.
    // The fallback only fires when AUTO_REFRESH_STORAGE_KEY has no record, so
    // users who previously chose "off" keep that choice — localStorage
    // distinguishes "no record" from "record with enabled:false".
    var fallback = { enabled: true, intervalHours: 12, lastFiredAt: 0 };
    try {
      var raw = localStorage.getItem(AUTO_REFRESH_STORAGE_KEY);
      if (!raw) return fallback;
      var parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== "object") return fallback;
      var hours = Number(parsed.intervalHours);
      if (!AUTO_REFRESH_VALID_HOURS.includes(hours)) hours = 12;
      return {
        enabled: parsed.enabled === true,
        intervalHours: hours,
        lastFiredAt:
          typeof parsed.lastFiredAt === "number" && Number.isFinite(parsed.lastFiredAt)
            ? parsed.lastFiredAt
            : 0,
      };
    } catch (_) {
      return fallback;
    }
  }

  function writeAutoRefreshState(patch) {
    var current = readAutoRefreshState();
    var next = Object.assign({}, current, patch || {});
    if (!AUTO_REFRESH_VALID_HOURS.includes(Number(next.intervalHours))) {
      next.intervalHours = 12;
    }
    try {
      localStorage.setItem(AUTO_REFRESH_STORAGE_KEY, JSON.stringify(next));
    } catch (_) {
      // Private mode / storage full — ignore; auto-refresh becomes session-only.
    }
    return next;
  }

  function applyAutoRefreshUiFromState() {
    var state = readAutoRefreshState();
    if (els.autoRefreshToggle) els.autoRefreshToggle.checked = state.enabled;
    if (els.autoRefreshCadence)
      els.autoRefreshCadence.value = String(state.intervalHours);
    updateAutoRefreshHint();
  }

  function updateAutoRefreshHint() {
    if (!els.autoRefreshHint) return;
    var state = readAutoRefreshState();
    if (!state.enabled) {
      els.autoRefreshHint.textContent =
        "Zero-infra cadence. Runs in this browser tab only; closing the tab pauses the schedule.";
      return;
    }
    var intervalMs = state.intervalHours * 3600 * 1000;
    var nextAt = state.lastFiredAt ? state.lastFiredAt + intervalMs : Date.now();
    var when = new Date(nextAt);
    els.autoRefreshHint.textContent =
      "Enabled. Next fire around " +
      when.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" }) +
      ". Closing this tab pauses the schedule.";
  }

  function clearAutoRefreshTimer() {
    if (autoRefreshTimerId !== null) {
      window.clearTimeout(autoRefreshTimerId);
      autoRefreshTimerId = null;
    }
  }

  function scheduleAutoRefresh(delayMs) {
    clearAutoRefreshTimer();
    var state = readAutoRefreshState();
    if (!state.enabled) return;
    var wait = Math.max(0, Number(delayMs) || 0);
    autoRefreshTimerId = window.setTimeout(async function () {
      autoRefreshTimerId = null;
      // Skip this tick if a run is already in flight; reschedule for the
      // next interval. Guards against double-firing when the user kicks off
      // a manual run that overlaps the scheduled fire.
      if (!runInFlight) {
        try {
          await handleAutoDiscoveryRefresh();
        } catch (_) {
          // The run path surfaces errors in the main UI; swallow here so the
          // timer loop keeps running through transient failures.
        }
      }
      writeAutoRefreshState({ lastFiredAt: Date.now() });
      updateAutoRefreshHint();
      // After the run completes, refresh the status panel so lastRefreshAt
      // is reflected in the UI without a page reload.
      refreshStatusPanel();
      var current = readAutoRefreshState();
      if (current.enabled) {
        scheduleAutoRefresh(current.intervalHours * 3600 * 1000);
      }
    }, wait);
  }

  async function handleAutoDiscoveryRefresh() {
    var discoveryApi = window.JobBoredDiscovery;
    if (
      discoveryApi &&
      typeof discoveryApi.triggerScheduledRun === "function"
    ) {
      return discoveryApi.triggerScheduledRun({
        trigger: "scheduled-browser",
      });
    }
    return handleRefresh();
  }

  function initAutoRefresh() {
    applyAutoRefreshUiFromState();
    var state = readAutoRefreshState();
    if (!state.enabled) return;
    var intervalMs = state.intervalHours * 3600 * 1000;
    var elapsed = state.lastFiredAt ? Date.now() - state.lastFiredAt : intervalMs;
    var delay = elapsed >= intervalMs ? 0 : intervalMs - elapsed;
    scheduleAutoRefresh(delay);
  }

  function handleAutoRefreshToggleChange() {
    var enabled = !!(els.autoRefreshToggle && els.autoRefreshToggle.checked);
    writeAutoRefreshState({ enabled });
    updateAutoRefreshHint();
    if (enabled) {
      var state = readAutoRefreshState();
      var intervalMs = state.intervalHours * 3600 * 1000;
      var elapsed = state.lastFiredAt ? Date.now() - state.lastFiredAt : intervalMs;
      scheduleAutoRefresh(elapsed >= intervalMs ? 0 : intervalMs - elapsed);
    } else {
      clearAutoRefreshTimer();
    }
    refreshStatusPanel();
  }

  function handleAutoRefreshCadenceChange() {
    if (!els.autoRefreshCadence) return;
    var hours = Number(els.autoRefreshCadence.value);
    if (!AUTO_REFRESH_VALID_HOURS.includes(hours)) hours = 12;
    writeAutoRefreshState({ intervalHours: hours });
    updateAutoRefreshHint();
    var state = readAutoRefreshState();
    if (state.enabled) {
      scheduleAutoRefresh(hours * 3600 * 1000);
    }
    refreshStatusPanel();
  }

  // ── Schedule card: Tier 2 (local OS) + Tier 3 (GitHub Actions) ─────
  // Tier 1 (browser tab auto-refresh) lives in the auto-refresh block above.
  // These helpers are pure where possible so the client tests can import
  // them via window.JobBoredSettingsProfileTab.schedule and exercise the
  // OS-detection / YAML-download / install-command code paths without a DOM.

  function detectOs(userAgent, platform) {
    var ua = String(userAgent || "").toLowerCase();
    var pl = String(platform || "").toLowerCase();
    if (pl.indexOf("win") !== -1 || ua.indexOf("windows") !== -1) return "win32";
    if (pl.indexOf("mac") !== -1 || pl.indexOf("darwin") !== -1 || ua.indexOf("mac os") !== -1) {
      return "darwin";
    }
    if (pl.indexOf("linux") !== -1 || ua.indexOf("linux") !== -1) return "linux";
    return "other";
  }

  function clampHour(hour, fallback) {
    var n = Number(hour);
    if (Number.isFinite(n) && n >= 0 && n <= 23 && Math.floor(n) === n) return n;
    return fallback;
  }

  function clampMinute(minute, fallback) {
    var n = Number(minute);
    if (Number.isFinite(n) && n >= 0 && n <= 59 && Math.floor(n) === n) return n;
    return fallback;
  }

  function parseTimeString(value) {
    var m = /^(\d{1,2}):(\d{2})/.exec(String(value || ""));
    if (!m) return null;
    var hour = clampHour(Number(m[1]), null);
    var minute = clampMinute(Number(m[2]), null);
    if (hour === null || minute === null) return null;
    return { hour: hour, minute: minute };
  }

  function formatTimeString(hour, minute) {
    var h = String(clampHour(hour, 0)).padStart(2, "0");
    var m = String(clampMinute(minute, 0)).padStart(2, "0");
    return h + ":" + m;
  }

  function quoteCliArg(value) {
    return "'" + String(value || "").replace(/'/g, "'\\''") + "'";
  }

  function buildInstallCommand(platform, hour, minute, sheetId) {
    var h = clampHour(hour, 8);
    var m = clampMinute(minute, 0);
    var cmd =
      "npm run schedule:install -- --hour " + String(h) + " --minute " + String(m);
    if (sheetId) cmd += " --sheet-id " + quoteCliArg(sheetId);
    return cmd;
  }

  function buildUninstallCommand() {
    return "npm run schedule:uninstall";
  }

  function describeOsArtifact(platform) {
    switch (platform) {
      case "darwin":
        return "macOS detected — the JobBored desktop app runs this schedule while it is open; no install command is needed. (Old launchd jobs: npm run schedule:uninstall.)";
      case "linux":
        return "Linux detected — the install command will register a systemd user timer (or crontab as fallback).";
      case "win32":
        return "Windows detected — the install command will register a Task Scheduler task. Run it from a Command Prompt or PowerShell in the repo folder.";
      default:
        return "Unrecognized OS — Tier 2 may not be supported here. Tier 3 (GitHub Actions) is a good alternative.";
    }
  }

  function formatCronLine(hour, minute) {
    var h = clampHour(hour, 6);
    var m = clampMinute(minute, 0);
    var hours = [(h + 5) % 24, (h + 6) % 24].sort(function (a, b) {
      return a - b;
    });
    return String(m) + " " + hours.join(",") + " * * *";
  }

  function formatChicagoUtcScheduleSummary(hour, minute) {
    var h = clampHour(hour, 6);
    var m = clampMinute(minute, 0);
    return (
      formatTimeString((h + 5) % 24, m) +
      " UTC during CDT and " +
      formatTimeString((h + 6) % 24, m) +
      " UTC during CST"
    );
  }

  function buildGithubActionsYaml(hour, minute, template) {
    var source =
      typeof template === "string" && template
        ? template
        : GITHUB_ACTIONS_TEMPLATE;
    var h = clampHour(hour, 6);
    var m = clampMinute(minute, 0);
    var cron = formatCronLine(h, m);
    var localTime = formatTimeString(h, m);
    var out = source.replace(
      /- cron: "[^"]*"/,
      '- cron: "' + cron + '"',
    );
    out = out.replace(
      /# Daily [^\n]*America\/Chicago[^\n]*/,
      "# Daily " +
        localTime +
        " America/Chicago — fires at both UTC offsets; shell guard skips the non-matching run.",
    );
    out = out.replace(
      /LOCAL_TARGET="[0-9]{2}:[0-9]{2}"/,
      'LOCAL_TARGET="' + localTime + '"',
    );
    return out;
  }

  function formatLocalTimeFromUtc(utcHour, utcMinute, referenceDate) {
    var h = clampHour(utcHour, 14);
    var m = clampMinute(utcMinute, 0);
    var base = referenceDate instanceof Date ? referenceDate : new Date();
    var d = new Date(
      Date.UTC(
        base.getUTCFullYear(),
        base.getUTCMonth(),
        base.getUTCDate(),
        h,
        m,
        0,
        0,
      ),
    );
    return formatTimeString(d.getHours(), d.getMinutes());
  }

  function readScheduleState(storageKey, defaults) {
    var fallback = {
      enabled: false,
      hour: defaults.hour,
      minute: defaults.minute,
    };
    try {
      var raw = localStorage.getItem(storageKey);
      if (!raw) return fallback;
      var parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== "object") return fallback;
      return {
        enabled: parsed.enabled === true,
        hour: clampHour(parsed.hour, defaults.hour),
        minute: clampMinute(parsed.minute, defaults.minute),
      };
    } catch (_) {
      return fallback;
    }
  }

  function writeScheduleState(storageKey, patch, defaults) {
    var current = readScheduleState(storageKey, defaults);
    var next = {
      enabled: patch && patch.enabled != null ? !!patch.enabled : current.enabled,
      hour: clampHour(patch && patch.hour, current.hour),
      minute: clampMinute(patch && patch.minute, current.minute),
    };
    try {
      localStorage.setItem(storageKey, JSON.stringify(next));
    } catch (_) {
      // Private mode / quota — state becomes session-only; non-fatal.
    }
    return next;
  }

  function readLocalScheduleState() {
    return readScheduleState(SCHEDULE_LOCAL_STORAGE_KEY, { hour: 8, minute: 0 });
  }

  function writeLocalScheduleState(patch) {
    return writeScheduleState(SCHEDULE_LOCAL_STORAGE_KEY, patch, {
      hour: 8,
      minute: 0,
    });
  }

  function readCloudScheduleState() {
    return readScheduleState(SCHEDULE_CLOUD_STORAGE_KEY, { hour: 6, minute: 0 });
  }

  function writeCloudScheduleState(patch) {
    return writeScheduleState(SCHEDULE_CLOUD_STORAGE_KEY, patch, {
      hour: 6,
      minute: 0,
    });
  }

  function renderLocalBadge(statusResponse) {
    if (!els.scheduleLocalBadge) return;
    var badge = els.scheduleLocalBadge;
    var artifact = els.scheduleLocalArtifact;
    var installed =
      statusResponse && statusResponse.installed === true ? true : false;
    var artifactPath =
      statusResponse &&
      statusResponse.installedArtifact &&
      typeof statusResponse.installedArtifact.path === "string"
        ? statusResponse.installedArtifact.path
        : "";
    if (installed) {
      badge.textContent = "Installed";
      badge.classList.add("settings-profile-badge--ok");
      badge.setAttribute("data-state", "installed");
      if (artifact) {
        if (artifactPath) {
          artifact.textContent = "Artifact: " + artifactPath;
          artifact.hidden = false;
        } else {
          artifact.textContent = "";
          artifact.hidden = true;
        }
      }
    } else {
      badge.textContent = "Not installed yet";
      badge.classList.remove("settings-profile-badge--ok");
      badge.setAttribute("data-state", "not_installed");
      if (artifact) {
        artifact.textContent = "";
        artifact.hidden = true;
      }
    }
  }

  function renderCloudBadge(enabled) {
    if (!els.scheduleCloudBadge) return;
    var badge = els.scheduleCloudBadge;
    if (enabled) {
      badge.textContent = "Advisory — verify in your GitHub Actions tab";
      badge.setAttribute("data-state", "advisory");
    } else {
      badge.textContent = "Advisory";
      badge.setAttribute("data-state", "idle");
    }
  }

  function applyLocalUiFromState() {
    var state = readLocalScheduleState();
    if (els.scheduleLocalEnable) els.scheduleLocalEnable.checked = state.enabled;
    if (els.scheduleLocalTime) {
      els.scheduleLocalTime.value = formatTimeString(state.hour, state.minute);
    }
    var platform = detectOs(
      typeof navigator !== "undefined" ? navigator.userAgent : "",
      typeof navigator !== "undefined" ? navigator.platform : "",
    );
    if (els.scheduleLocalOsHint) {
      els.scheduleLocalOsHint.textContent = describeOsArtifact(platform);
    }
    // macOS has nothing to install: the desktop app's timer runs the
    // schedule, so the install command and its copy button are hidden there.
    var installable = platform !== "darwin";
    if (els.scheduleLocalCommand) {
      els.scheduleLocalCommand.hidden = !installable;
      els.scheduleLocalCommand.textContent = installable
        ? buildInstallCommand(
            platform,
            state.hour,
            state.minute,
            resolveWebhookConfig().sheetId,
          )
        : "";
    }
    if (els.scheduleLocalCopyInstall) {
      els.scheduleLocalCopyInstall.hidden = !installable;
    }
    // On macOS the enable checkbox is the off switch; old launchd jobs are
    // retired by the desktop app, so there is no uninstall command to copy.
    if (els.scheduleLocalCopyUninstall) {
      els.scheduleLocalCopyUninstall.hidden = !installable;
    }
  }

  function applyCloudUiFromState() {
    var state = readCloudScheduleState();
    if (els.scheduleCloudEnable) els.scheduleCloudEnable.checked = state.enabled;
    if (els.scheduleCloudTime) {
      els.scheduleCloudTime.value = formatTimeString(state.hour, state.minute);
    }
    if (els.scheduleCloudLocalPreview) {
      els.scheduleCloudLocalPreview.textContent =
        formatTimeString(state.hour, state.minute) +
        " America/Chicago runs at " +
        formatChicagoUtcScheduleSummary(state.hour, state.minute) +
        ". The workflow fires at both UTC hours and skips the non-matching run.";
    }
    renderCloudBadge(state.enabled);
  }

  // Debounced schedule-save by mode so rapid time-picker changes coalesce
  // into a single POST, and cross-tier changes don't cancel each other.
  var scheduleSaveTimers = { local: null, github: null };

  function setScheduleError(kind, message) {
    var el = kind === "local" ? els.scheduleLocalError : els.scheduleCloudError;
    if (!el) return;
    if (!message) {
      el.textContent = "";
      el.hidden = true;
      el.style.display = "none";
      return;
    }
    el.textContent = String(message);
    el.hidden = false;
    el.style.display = "";
  }

  function postScheduleSave(mode, state) {
    var payload = {
      mode: "schedule-save",
      schedule: {
        enabled: !!state.enabled,
        hour: state.hour,
        minute: state.minute,
        mode: mode,
      },
    };
    return postProfileEndpoint(payload, 15000);
  }

  function scheduleSaveDebounced(mode, state) {
    var bucket = mode === "github" ? "github" : "local";
    if (scheduleSaveTimers[bucket] !== null) {
      window.clearTimeout(scheduleSaveTimers[bucket]);
    }
    scheduleSaveTimers[bucket] = window.setTimeout(function () {
      scheduleSaveTimers[bucket] = null;
      postScheduleSave(mode, state)
        .catch(function (err) {
          setScheduleError(
            bucket === "github" ? "github" : "local",
            "Couldn't save schedule: " + (err && err.message ? err.message : err),
          );
        })
        .then(function () {
          // Refresh the installed-status badge so enable/disable and
          // time changes reflect in the UI without a page reload.
          return fetchScheduleStatus();
        });
    }, SCHEDULE_SAVE_DEBOUNCE_MS);
  }

  function postScheduleSaveImmediate(mode, state) {
    var bucket = mode === "github" ? "github" : "local";
    if (scheduleSaveTimers[bucket] !== null) {
      window.clearTimeout(scheduleSaveTimers[bucket]);
      scheduleSaveTimers[bucket] = null;
    }
    return postScheduleSave(mode, state)
      .catch(function (err) {
        setScheduleError(
          bucket === "github" ? "github" : "local",
          "Couldn't save schedule: " + (err && err.message ? err.message : err),
        );
      })
      .then(function () {
        // Refresh the installed-status badge so enable/disable and
        // time changes reflect in the UI without a page reload.
        return fetchScheduleStatus();
      });
  }

  var scheduleStatusRetryTimerId = null;
  var scheduleStatusRetryAttempt = 0;
  var SCHEDULE_STATUS_RETRY_DELAYS_MS = [300, 800, 2000, 5000];
  // After enabling, re-check until the desktop timer's next tick (60 s).
  var scheduleInstallFollowups = 0;
  var SCHEDULE_INSTALL_FOLLOWUP_MAX = 3;
  var SCHEDULE_INSTALL_FOLLOWUP_MS = 70000;

  async function fetchScheduleStatus() {
    var config = resolveWebhookConfig();
    if (!config.url || !config.sheetId) {
      // The webhook/sheet config isn't populated yet — common right after a
      // hard refresh when app.js hydrates COMMAND_CENTER_CONFIG async. Retry
      // on a short schedule so the badge settles on the real state instead
      // of locking to "Not installed". After the last retry budget, render
      // null (gray) and wait for the next mount.
      renderLocalBadge(null);
      if (scheduleStatusRetryTimerId !== null) {
        window.clearTimeout(scheduleStatusRetryTimerId);
        scheduleStatusRetryTimerId = null;
      }
      if (scheduleStatusRetryAttempt < SCHEDULE_STATUS_RETRY_DELAYS_MS.length) {
        var delay = SCHEDULE_STATUS_RETRY_DELAYS_MS[scheduleStatusRetryAttempt];
        scheduleStatusRetryAttempt += 1;
        scheduleStatusRetryTimerId = window.setTimeout(function () {
          scheduleStatusRetryTimerId = null;
          fetchScheduleStatus();
        }, delay);
      }
      return null;
    }
    scheduleStatusRetryAttempt = 0;
    if (scheduleStatusRetryTimerId !== null) {
      window.clearTimeout(scheduleStatusRetryTimerId);
      scheduleStatusRetryTimerId = null;
    }
    try {
      var data = await postProfileEndpoint({ mode: "schedule-status" }, 10000);
      if (data && data.ok === true) {
        renderLocalBadge(data);
        // The desktop app's timer reads the schedule once a minute, so right
        // after enabling it the badge can say "Not installed yet". Look
        // again a few times so it settles on the real state.
        var awaitingTimer =
          data.installed !== true &&
          data.schedule &&
          data.schedule.enabled === true &&
          data.schedule.mode === "local";
        if (awaitingTimer && scheduleInstallFollowups < SCHEDULE_INSTALL_FOLLOWUP_MAX) {
          scheduleInstallFollowups += 1;
          window.setTimeout(fetchScheduleStatus, SCHEDULE_INSTALL_FOLLOWUP_MS);
        } else if (!awaitingTimer) {
          scheduleInstallFollowups = 0;
        }
      }
      return data;
    } catch (err) {
      // Non-fatal — don't surface an error toast for a convenience badge.
      try {
        console.info(
          "[settings-profile-tab] schedule-status fetch failed:",
          err && err.message ? err.message : err,
        );
      } catch (_) {
        // ignore
      }
      return null;
    }
  }

  async function copyToClipboard(text) {
    var value = String(text || "");
    if (!value) return false;
    if (
      typeof navigator !== "undefined" &&
      navigator.clipboard &&
      typeof navigator.clipboard.writeText === "function"
    ) {
      try {
        await navigator.clipboard.writeText(value);
        return true;
      } catch (_) {
        // fall through to legacy path
      }
    }
    try {
      var ta = document.createElement("textarea");
      ta.value = value;
      ta.setAttribute("readonly", "");
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      var ok = document.execCommand && document.execCommand("copy");
      document.body.removeChild(ta);
      return !!ok;
    } catch (_) {
      return false;
    }
  }

  function downloadBlob(filename, contents, mimeType) {
    var blob = new Blob([contents], {
      type: mimeType || "application/octet-stream",
    });
    var url = URL.createObjectURL(blob);
    var a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    // Revoke on next tick so the browser has time to start the download.
    window.setTimeout(function () {
      try {
        URL.revokeObjectURL(url);
      } catch (_) {
        // ignore
      }
    }, 0);
  }

  function handleScheduleLocalTimeChange() {
    if (!els.scheduleLocalTime) return;
    var parsed = parseTimeString(els.scheduleLocalTime.value);
    if (!parsed) return;
    var state = writeLocalScheduleState({
      hour: parsed.hour,
      minute: parsed.minute,
    });
    applyLocalUiFromState();
    setScheduleError("local", "");
    if (state.enabled) {
      scheduleSaveDebounced("local", state);
    }
  }

  function handleScheduleLocalEnableChange() {
    if (!els.scheduleLocalEnable) return;
    var enabled = !!els.scheduleLocalEnable.checked;
    var state = writeLocalScheduleState({ enabled: enabled });
    applyLocalUiFromState();
    setScheduleError("local", "");
    postScheduleSaveImmediate("local", state);
  }

  async function handleScheduleLocalCopyInstall() {
    var state = readLocalScheduleState();
    var platform = detectOs(
      typeof navigator !== "undefined" ? navigator.userAgent : "",
      typeof navigator !== "undefined" ? navigator.platform : "",
    );
    var cmd = buildInstallCommand(
      platform,
      state.hour,
      state.minute,
      resolveWebhookConfig().sheetId,
    );
    var ok = await copyToClipboard(cmd);
    if (els.scheduleLocalCopyInstall) {
      var original = "Copy install command";
      els.scheduleLocalCopyInstall.textContent = ok ? "Copied ✓" : "Copy failed";
      window.setTimeout(function () {
        if (els.scheduleLocalCopyInstall) {
          els.scheduleLocalCopyInstall.textContent = original;
        }
      }, 1500);
    }
  }

  async function handleScheduleLocalCopyUninstall() {
    var ok = await copyToClipboard(buildUninstallCommand());
    if (els.scheduleLocalCopyUninstall) {
      var original = "Copy uninstall command";
      els.scheduleLocalCopyUninstall.textContent = ok ? "Copied ✓" : "Copy failed";
      window.setTimeout(function () {
        if (els.scheduleLocalCopyUninstall) {
          els.scheduleLocalCopyUninstall.textContent = original;
        }
      }, 1500);
    }
  }

  function handleScheduleCloudTimeChange() {
    if (!els.scheduleCloudTime) return;
    var parsed = parseTimeString(els.scheduleCloudTime.value);
    if (!parsed) return;
    var state = writeCloudScheduleState({
      hour: parsed.hour,
      minute: parsed.minute,
    });
    applyCloudUiFromState();
    setScheduleError("github", "");
    if (state.enabled) {
      scheduleSaveDebounced("github", state);
    }
  }

  function handleScheduleCloudEnableChange() {
    if (!els.scheduleCloudEnable) return;
    var enabled = !!els.scheduleCloudEnable.checked;
    var state = writeCloudScheduleState({ enabled: enabled });
    applyCloudUiFromState();
    setScheduleError("github", "");
    postScheduleSaveImmediate("github", state);
  }

  function handleScheduleCloudDownload() {
    var state = readCloudScheduleState();
    var yaml = buildGithubActionsYaml(state.hour, state.minute);
    downloadBlob(SCHEDULE_GITHUB_FILENAME, yaml, "text/yaml");
  }

  function initSchedule() {
    if (!els.scheduleLocalTime && !els.scheduleCloudTime) return;
    applyLocalUiFromState();
    applyCloudUiFromState();
    // Kick off a background status fetch; badge updates when it resolves.
    fetchScheduleStatus();
  }

  // Pull the user's active resume from the Resume tab's IndexedDB store so
  // the profile form stops asking for a re-upload every session. No-ops if
  // the store hasn't loaded yet, the user has no resume on file, or the
  // textarea already has content (don't clobber a freshly-pasted resume).
  async function autoPopulateResumeFromStore() {
    if (!els.textarea) return;
    if (String(els.textarea.value || "").trim()) return;
    var store = window.CommandCenterUserContent;
    if (!store || typeof store.getActiveResume !== "function") return;
    try {
      var active = await store.getActiveResume();
      var text = active && active.extractedText
        ? String(active.extractedText).trim()
        : "";
      if (!text) return;
      if (String(els.textarea.value || "").trim()) return; // user typed while we waited
      els.textarea.value = text;
      var chars = text.length;
      setStatus(
        "Loaded resume from Resume tab (" +
          chars.toLocaleString() +
          " characters). You can edit or clear it before discovering.",
        "info",
      );
    } catch (err) {
      // Non-fatal — the user can always paste or upload manually.
      try {
        console.info(
          "[settings-profile-tab] auto-populate resume failed:",
          err && err.message ? err.message : err,
        );
      } catch (_) {
        // ignore
      }
    }
  }

  function bind() {
    if (bound) return;
    cacheElements();
    const hasScheduleControls = !!(
      els.scheduleLocalEnable ||
      els.scheduleLocalTime ||
      els.scheduleCloudEnable ||
      els.scheduleCloudTime ||
      els.autoRefreshToggle
    );
    if (!els.runBtn && !hasScheduleControls) return;
    // Fire-and-forget: populate resume from the Resume tab's store. Runs in
    // parallel with the rest of bind(); UI stays responsive.
    autoPopulateResumeFromStore();
    if (els.file) els.file.addEventListener("change", handleFileChange);
    if (els.clearBtn) els.clearBtn.addEventListener("click", handleClearResume);
    if (els.runBtn) els.runBtn.addEventListener("click", handleRun);
    if (els.refreshBtn) els.refreshBtn.addEventListener("click", handleRefresh);
    if (els.autoRefreshToggle) {
      els.autoRefreshToggle.addEventListener(
        "change",
        handleAutoRefreshToggleChange,
      );
    }
    if (els.autoRefreshCadence) {
      els.autoRefreshCadence.addEventListener(
        "change",
        handleAutoRefreshCadenceChange,
      );
    }
    // Delegated click handler for per-company Skip buttons rendered inside
    // els.results. Survives re-renders without needing to re-bind per row.
    if (els.results) {
      els.results.addEventListener("click", function (event) {
        var target =
          event && event.target && event.target.closest
            ? event.target.closest(".settings-profile-skip-btn")
            : null;
        if (!target) return;
        var key = target.getAttribute("data-company-key");
        var name = target.getAttribute("data-company-name") || key;
        if (key) handleSkipCompany(key, name, target);
      });
    }
    if (els.scheduleLocalEnable) {
      els.scheduleLocalEnable.addEventListener(
        "change",
        handleScheduleLocalEnableChange,
      );
    }
    if (els.scheduleLocalTime) {
      els.scheduleLocalTime.addEventListener(
        "change",
        handleScheduleLocalTimeChange,
      );
      els.scheduleLocalTime.addEventListener(
        "input",
        handleScheduleLocalTimeChange,
      );
    }
    if (els.scheduleLocalCopyInstall) {
      els.scheduleLocalCopyInstall.addEventListener(
        "click",
        handleScheduleLocalCopyInstall,
      );
    }
    if (els.scheduleLocalCopyUninstall) {
      els.scheduleLocalCopyUninstall.addEventListener(
        "click",
        handleScheduleLocalCopyUninstall,
      );
    }
    if (els.scheduleCloudEnable) {
      els.scheduleCloudEnable.addEventListener(
        "change",
        handleScheduleCloudEnableChange,
      );
    }
    if (els.scheduleCloudTime) {
      els.scheduleCloudTime.addEventListener(
        "change",
        handleScheduleCloudTimeChange,
      );
      els.scheduleCloudTime.addEventListener(
        "input",
        handleScheduleCloudTimeChange,
      );
    }
    if (els.scheduleCloudDownload) {
      els.scheduleCloudDownload.addEventListener(
        "click",
        handleScheduleCloudDownload,
      );
    }
    initAutoRefresh();
    initSchedule();
    refreshStatusPanel();
    bound = true;
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", bind);
  } else {
    bind();
  }

  window.JobBoredSettingsProfileTab = {
    bind: bind,
    resolveProfileEndpoint: resolveProfileEndpoint,
    postProfileEndpoint: postProfileEndpoint,
    refreshStatusPanel: refreshStatusPanel,
    autoRefresh: {
      readAutoRefreshState: readAutoRefreshState,
      writeAutoRefreshState: writeAutoRefreshState,
      STORAGE_KEY: AUTO_REFRESH_STORAGE_KEY,
      VALID_HOURS: AUTO_REFRESH_VALID_HOURS,
    },
    schedule: {
      detectOs: detectOs,
      buildInstallCommand: buildInstallCommand,
      buildUninstallCommand: buildUninstallCommand,
      describeOsArtifact: describeOsArtifact,
      formatCronLine: formatCronLine,
      formatChicagoUtcScheduleSummary: formatChicagoUtcScheduleSummary,
      buildGithubActionsYaml: buildGithubActionsYaml,
      formatLocalTimeFromUtc: formatLocalTimeFromUtc,
      parseTimeString: parseTimeString,
      formatTimeString: formatTimeString,
      readLocalScheduleState: readLocalScheduleState,
      writeLocalScheduleState: writeLocalScheduleState,
      readCloudScheduleState: readCloudScheduleState,
      writeCloudScheduleState: writeCloudScheduleState,
      renderLocalBadge: renderLocalBadge,
      renderCloudBadge: renderCloudBadge,
      STORAGE_KEYS: {
        local: SCHEDULE_LOCAL_STORAGE_KEY,
        cloud: SCHEDULE_CLOUD_STORAGE_KEY,
      },
      GITHUB_ACTIONS_TEMPLATE: GITHUB_ACTIONS_TEMPLATE,
    },
    __test: {
      chooseResumeRestoreSource: chooseResumeRestoreSource,
      readForm: readForm,
      readFormFromElements: readFormFromElements,
      formatSavedProfileValue: formatSavedProfileValue,
      resolveLocalProfileEndpointCandidate: resolveLocalProfileEndpointCandidate,
      shouldRetryProfileEndpoint: shouldRetryProfileEndpoint,
      shouldPreferLocalProfileEndpoint: shouldPreferLocalProfileEndpoint,
      localWorkerUnavailableError: localWorkerUnavailableError,
      profileEndpointPort: profileEndpointPort,
      requestLocalWorkerStart: requestLocalWorkerStart,
      ensureLocalProfileEndpointReady: ensureLocalProfileEndpointReady,
      postProfileEndpoint: postProfileEndpoint,
      normalizeResumeText: normalizeResumeText,
      updateDiscoverySecretCaches: updateDiscoverySecretCaches,
      readDiscoveryTransportSetupState: readDiscoveryTransportSetupState,
      MIN_RESTORABLE_WORKER_RESUME_CHARS: MIN_RESTORABLE_WORKER_RESUME_CHARS,
    },
  };
})();
