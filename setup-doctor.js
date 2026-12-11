/*
  Setup Doctor — auto-heal layer for greenfield onboarding.

  Goal: turn quagmires into one-click recoveries (or, where possible, zero-click).
  Each "issue" knows how to detect itself and how to fix itself. The orchestrator
  runs them in priority order, with retries, and re-runs the user's original
  intent (e.g. "Test webhook", "Load sheet") after each successful fix.

  Public API (window.SetupDoctor):
    diagnose(ctx)              -> Promise<Report>
    autoHeal(opts)             -> Promise<Outcome>
    handleFailure(err, retry)  -> Promise<{ healed, retryResult }>
    renderInline(el, report)   -> attaches doctor panel to el

  This module is intentionally framework-free. It reads window globals exposed
  by app.js (accessToken, getOAuthClientId, getSheetId, etc.) and falls back
  silently if they are not present (e.g. during initial boot races).
*/

(function setupDoctorIIFE(global) {
  "use strict";

  const NS = "[JobBored][SetupDoctor]";

  /** Order matters — first detected issue is fixed first. */
  const ISSUE_REGISTRY = [];

  function registerIssue(def) {
    if (!def || !def.id || typeof def.detect !== "function") return;
    ISSUE_REGISTRY.push({
      severity: "warn",
      autoFixable: false,
      ...def,
    });
  }

  // --------------------------------------------------------------
  // tiny helpers
  // --------------------------------------------------------------

  function getWin() {
    if (global && typeof global === "object") return global;
    return typeof window !== "undefined" ? window : null;
  }

  function errorText(err) {
    if (!err) return "";
    if (typeof err === "string") return err;
    if (err && typeof err === "object") {
      return [err.message, err.type, err.error, err.error_description]
        .filter(Boolean)
        .map(String)
        .join(" ");
    }
    try {
      return String(err);
    } catch (_) {
      return "";
    }
  }

  function doFetch() {
    const w = getWin();
    const f =
      (w && typeof w.fetch === "function" && w.fetch) ||
      (typeof fetch === "function" ? fetch : null);
    if (!f) return Promise.reject(new Error("fetch unavailable"));
    return f.apply(w || null, arguments);
  }

  function isLocalhost() {
    const w = getWin();
    if (!w) return false;
    const h = w.location && w.location.hostname;
    return (
      h === "localhost" ||
      h === "127.0.0.1" ||
      h === "[::1]" ||
      h === "::1"
    );
  }


  function getAccessToken() {
    const w = getWin();
    // The OAuth access token is module-scoped in auth-session.js and exposed
    // via window.JobBoredApp.auth.getAccessToken() — there is no
    // window.accessToken. Reading the latter left the auto-heal checks
    // permanently disabled (always saw an empty token).
    const auth = w && w.JobBoredApp && w.JobBoredApp.auth;
    if (auth && typeof auth.getAccessToken === "function") {
      const token = auth.getAccessToken();
      if (typeof token === "string") return token;
    }
    return w && typeof w.accessToken === "string" ? w.accessToken : "";
  }

  function showToast(msg, tone) {
    const w = getWin();
    if (w && typeof w.showToast === "function") {
      try {
        w.showToast(msg, tone || "info");
        return;
      } catch (_) {
        /* fall through */
      }
    }
    // eslint-disable-next-line no-console
    console.log(NS, msg);
  }

  function log() {
    // eslint-disable-next-line no-console
    if (typeof console !== "undefined" && console.log) {
      const args = Array.prototype.slice.call(arguments);
      args.unshift(NS);
      console.log.apply(console, args);
    }
  }

  function sleep(ms) {
    return new Promise((r) => setTimeout(r, ms));
  }

  async function withRetry(fn, attempts, baseDelayMs) {
    let lastErr;
    const max = Math.max(1, attempts || 3);
    const base = Math.max(100, baseDelayMs || 500);
    for (let i = 0; i < max; i += 1) {
      try {
        const r = await fn(i);
        if (r && r.ok !== false) return r;
        lastErr = r && r.error;
      } catch (err) {
        lastErr = err;
      }
      if (i < max - 1) {
        await sleep(base * Math.pow(2, i));
      }
    }
    return { ok: false, error: lastErr };
  }

  // --------------------------------------------------------------
  // issue: GIS init stuck
  // --------------------------------------------------------------

  registerIssue({
    id: "gis_stuck",
    severity: "error",
    title: "Google sign-in didn’t load",
    detail:
      "The Google Identity Services script took too long to initialize. " +
      "Usually a network blip, an extension, or an embedded preview blocking the Google CDN.",
    autoFixable: true,
    detect() {
      const w = getWin();
      if (!w) return false;
      // Only relevant when an OAuth client is configured.
      const cid =
        typeof w.getOAuthClientId === "function" ? w.getOAuthClientId() : "";
      if (!cid) return false;
      // gisLoaded is set in app.js once GIS is ready.
      const started = w.gisInitStartedAt || 0;
      if (!started) return false;
      if (w.gisLoaded) return false;
      return Date.now() - started >= 8000;
    },
    async fix() {
      const w = getWin();
      if (!w) return { ok: false };
      // Try to (re)load the GIS script tag.
      try {
        const existing = w.document.querySelector(
          'script[src*="accounts.google.com/gsi/client"]',
        );
        if (existing && existing.parentNode) existing.parentNode.removeChild(existing);
      } catch (_) {}
      const url = "https://accounts.google.com/gsi/client";
      const ok = await new Promise((resolve) => {
        const s = w.document.createElement("script");
        s.src = url;
        s.async = true;
        s.defer = true;
        s.onload = () => resolve(true);
        s.onerror = () => resolve(false);
        w.document.head.appendChild(s);
        // Timeout 6s
        setTimeout(() => resolve(false), 6000);
      });
      if (!ok) return { ok: false, needsUserClick: true };
      // Re-run app.js initAuth so it rebuilds the tokenClient.
      if (typeof w.initAuth === "function") {
        try {
          w.initAuth();
        } catch (e) {
          return { ok: false, error: e };
        }
      }
      // Wait for gisLoaded flag.
      for (let i = 0; i < 25; i += 1) {
        if (w.gisLoaded) return { ok: true };
        await sleep(200);
      }
      return { ok: false };
    },
  });

  // --------------------------------------------------------------
  // issue: popup blocked / third-party cookies
  // --------------------------------------------------------------

  registerIssue({
    id: "popup_blocked",
    severity: "error",
    title: "Sign-in popup was blocked",
    detail:
      "Allow popups for this site (and accounts.google.com) and try again.",
    autoFixable: false,
    detect(ctx) {
      return /popup/i.test(errorText(ctx && ctx.lastError));
    },
    async fix() {
      // Best we can do is open a permissions tab in Chrome-style browsers.
      const w = getWin();
      if (!w) return { ok: false };
      try {
        if (typeof w.signIn === "function") w.signIn({ prompt: "" });
        return { ok: false, needsUserClick: true };
      } catch (e) {
        return { ok: false, error: e };
      }
    },
  });

  // --------------------------------------------------------------
  // issue: insufficient OAuth scopes
  // --------------------------------------------------------------

  registerIssue({
    id: "insufficient_scope",
    severity: "error",
    title: "Google permissions are missing",
    detail:
      "We need Sheets permission to read and write your pipeline. We’ll re-prompt you for consent.",
    autoFixable: true,
    detect(ctx) {
      return /insufficient authentication scopes|insufficient.*permission|PERMISSION_DENIED/i.test(
        errorText(ctx && ctx.lastError),
      );
    },
    async fix() {
      const w = getWin();
      if (!w || typeof w.signIn !== "function") return { ok: false };
      try {
        w.signIn({ prompt: "consent" });
      } catch (e) {
        return { ok: false, error: e };
      }
      return { ok: false, needsUserClick: true };
    },
  });

  // --------------------------------------------------------------
  // issue: origin_mismatch (OAuth client doesn't allow current origin)
  // --------------------------------------------------------------

  registerIssue({
    id: "origin_mismatch",
    severity: "error",
    title: "This OAuth client doesn’t allow the current origin",
    detail:
      "Add this site under Authorized JavaScript origins in Google Cloud Console, then click Re-test.",
    autoFixable: false,
    detect(ctx) {
      const err = ctx && ctx.lastError;
      if (!err) return false;
      const text =
        typeof err === "string"
          ? err
          : [err.message, err.type, err.error, err.error_description]
              .filter(Boolean)
              .map(String)
              .join(" ");
      return /origin_mismatch/i.test(text);
    },
    async fix() {
      const w = getWin();
      try {
        const origin = w && w.location ? w.location.origin : "";
        if (origin && w && w.navigator && w.navigator.clipboard) {
          await w.navigator.clipboard.writeText(origin);
          showToast("Origin copied — paste it into Cloud Console.", "info");
        }
        if (w) {
          w.open(
            "https://console.cloud.google.com/auth/clients",
            "_blank",
            "noopener",
          );
        }
      } catch (_) {}
      return { ok: false, needsUserClick: true };
    },
  });

  // --------------------------------------------------------------
  // issue: pipeline tab or headers missing/wrong
  // --------------------------------------------------------------

  const PIPELINE_SCHEMA_URL = "schemas/pipeline-row.v1.json";
  const FALLBACK_PIPELINE_CONTRACT = {
    "schemaVersion": 1,
    "tabName": "Pipeline",
    "headerRow": [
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
    ],
    "statuses": [
      "New",
      "Researching",
      "Applied",
      "Phone Screen",
      "Interviewing",
      "Offer",
      "Rejected",
      "Passed",
      "Expired",
    ],
  };
  let pipelineContractPromise = null;

  function normalizePipelineContract(raw) {
    const source = raw && typeof raw === "object" ? raw : {};
    const columns = Array.isArray(source.columns) ? source.columns : [];
    const headerRow = Array.isArray(source.headerRow)
      ? source.headerRow
      : columns
          .slice()
          .sort((a, b) => Number(a.sheetIndex) - Number(b.sheetIndex))
          .map((column) => column && column.headerLabel);
    const statusColumn = columns.find((column) => column && column.id === "status");
    const statuses = Array.isArray(source.statuses)
      ? source.statuses
      : statusColumn && Array.isArray(statusColumn.enum)
        ? statusColumn.enum
        : [];
    const cleanHeaders = headerRow
      .map((header) => String(header || "").trim())
      .filter(Boolean);
    const cleanStatuses = statuses
      .map((status) => String(status || "").trim())
      .filter(Boolean);
    if (!cleanHeaders.length) return { ...FALLBACK_PIPELINE_CONTRACT };
    return {
      schemaVersion: Number(source.schemaVersion) || 1,
      tabName: String(source.tabName || "Pipeline"),
      headerRow: cleanHeaders,
      statuses: cleanStatuses.length
        ? cleanStatuses
        : FALLBACK_PIPELINE_CONTRACT.statuses.slice(),
    };
  }

  async function loadPipelineContract() {
    const w = getWin();
    const schemaUrl =
      (w &&
        typeof w.JOBBORED_PIPELINE_SCHEMA_URL === "string" &&
        w.JOBBORED_PIPELINE_SCHEMA_URL) ||
      PIPELINE_SCHEMA_URL;
    try {
      const resp = await doFetch(schemaUrl, { cache: "no-store" });
      if (!resp || !resp.ok) throw new Error("schema fetch failed");
      const json = await resp.json();
      return normalizePipelineContract(json);
    } catch (_) {
      return { ...FALLBACK_PIPELINE_CONTRACT };
    }
  }

  async function getPipelineContract() {
    if (!pipelineContractPromise) {
      pipelineContractPromise = loadPipelineContract();
    }
    return pipelineContractPromise;
  }

  function headersMatchCanonical(headers, canonicalHeaders) {
    if (!Array.isArray(headers) || !Array.isArray(canonicalHeaders)) return false;
    if (headers.length < 25) return false;
    for (let i = 0; i < 25; i += 1) {
      if (i === 20) continue; // U accepts a legacy or user-owned header.
      if (
        String(headers[i] || "").trim().toLowerCase() !==
        String(canonicalHeaders[i] || "").trim().toLowerCase()
      ) {
        return false;
      }
    }
    return true;
  }

  async function fetchSpreadsheetMeta(sheetId, token) {
    const url =
      "https://sheets.googleapis.com/v4/spreadsheets/" +
      encodeURIComponent(sheetId) +
      "?fields=sheets(properties(title,sheetId))";
    const resp = await doFetch(url, {
      headers: { Authorization: "Bearer " + token },
    });
    if (!resp.ok) {
      const err = await resp.json().catch(() => ({}));
      const e = new Error(
        (err.error && err.error.message) ||
          "Could not read spreadsheet (HTTP " + resp.status + ")",
      );
      e.status = resp.status;
      throw e;
    }
    return resp.json();
  }

  // Grow the Pipeline tab grid to at least minColumns columns. Sheets
  // rejects a write past the tab grid (Z1 on a 25-column grid) with
  // HTTP 400, so header repairs call this before their first write. Returns null on success
  // or a Google error message string on failure. Only grows, never shrinks.
  async function ensurePipelineGridWidth(sheetId, token, minColumns) {
    const metaUrl =
      "https://sheets.googleapis.com/v4/spreadsheets/" +
      encodeURIComponent(sheetId) +
      "?fields=sheets.properties.title,sheets.properties.sheetId,sheets.properties.gridProperties.columnCount";
    const metaResp = await doFetch(metaUrl, {
      headers: { Authorization: "Bearer " + token },
    });
    if (!metaResp.ok) {
      const err = await metaResp.json().catch(() => ({}));
      return (
        (err.error && err.error.message) ||
        "grid read failed (HTTP " + metaResp.status + ")"
      );
    }
    const meta = await metaResp.json().catch(() => ({}));
    const tabs = (meta && meta.sheets) || [];
    const tab = tabs.find(
      (t) => t && t.properties && t.properties.title === "Pipeline",
    );
    const tabId = tab && tab.properties && tab.properties.sheetId;
    if (typeof tabId !== "number") return "Pipeline tab not found";
    const columnCount = tab.properties.gridProperties && tab.properties.gridProperties.columnCount;
    if (typeof columnCount !== "number" || !Number.isInteger(columnCount) || columnCount <= 0) {
      return "Pipeline gridProperties.columnCount is missing or invalid; expected a positive integer";
    }
    if (columnCount >= minColumns) return null;
    const growResp = await doFetch(
      "https://sheets.googleapis.com/v4/spreadsheets/" +
        encodeURIComponent(sheetId) +
        ":batchUpdate",
      {
        method: "POST",
        headers: {
          Authorization: "Bearer " + token,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          requests: [
            {
              appendDimension: {
                sheetId: tabId,
                dimension: "COLUMNS",
                length: minColumns - columnCount,
              },
            },
          ],
        }),
      },
    );
    if (!growResp.ok) {
      const err = await growResp.json().catch(() => ({}));
      return (
        (err.error && err.error.message) ||
        "grid grow failed (HTTP " + growResp.status + ")"
      );
    }
    return null;
  }

  async function fetchPipelineHeaders(sheetId, token) {
    const url =
      "https://sheets.googleapis.com/v4/spreadsheets/" +
      encodeURIComponent(sheetId) +
      "/values/Pipeline!A1:Z1";
    const resp = await doFetch(url, {
      headers: { Authorization: "Bearer " + token },
    });
    if (!resp.ok) return null;
    const json = await resp.json().catch(() => ({}));
    const row =
      json.values && Array.isArray(json.values[0]) ? json.values[0] : [];
    return row.map((c) => String(c || "").trim());
  }

  registerIssue({
    id: "pipeline_tab_missing",
    severity: "error",
    title: "Your sheet has no Pipeline tab",
    detail:
      "Job-Bored reads from a tab called Pipeline. We can add it for you with the right headers.",
    autoFixable: true,
    async detect() {
      const w = getWin();
      if (!w) return false;
      const sheetId =
        typeof w.getSheetId === "function" ? w.getSheetId() : "";
      const token = getAccessToken();
      if (!sheetId || !token) return false;
      try {
        const meta = await fetchSpreadsheetMeta(sheetId, token);
        const tabs = (meta && meta.sheets) || [];
        return !tabs.some(
          (t) =>
            t &&
            t.properties &&
            String(t.properties.title || "").toLowerCase() === "pipeline",
        );
      } catch (e) {
        // 401/403 are not "tab missing" — let other issues handle them.
        return false;
      }
    },
    async fix() {
      const w = getWin();
      const sheetId =
        w && typeof w.getSheetId === "function" ? w.getSheetId() : "";
      const token = getAccessToken();
      if (!sheetId || !token) return { ok: false };
      const contract = await getPipelineContract();
      // Add Pipeline tab.
      const addResp = await doFetch(
        "https://sheets.googleapis.com/v4/spreadsheets/" +
          encodeURIComponent(sheetId) +
          ":batchUpdate",
        {
          method: "POST",
          headers: {
            Authorization: "Bearer " + token,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            requests: [
              {
                addSheet: {
                  properties: {
                    title: "Pipeline",
                    index: 0,
                    // A new tab has 26 columns; the header row runs to AC.
                    gridProperties: { columnCount: Math.max(26, contract.headerRow.length) },
                  },
                },
              },
            ],
          }),
        },
      );
      if (!addResp.ok) {
        const err = await addResp.json().catch(() => ({}));
        return {
          ok: false,
          error: (err.error && err.error.message) || "addSheet failed",
        };
      }
      // Write headers.
      const writeResp = await doFetch(
        "https://sheets.googleapis.com/v4/spreadsheets/" +
          encodeURIComponent(sheetId) +
          "/values/Pipeline!A1?valueInputOption=RAW",
        {
          method: "PUT",
          headers: {
            Authorization: "Bearer " + token,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            range: "Pipeline!A1",
            majorDimension: "ROWS",
            values: [contract.headerRow],
          }),
        },
      );
      if (!writeResp.ok) {
        const err = await writeResp.json().catch(() => ({}));
        return {
          ok: false,
          error: (err.error && err.error.message) || "header write failed",
        };
      }
      return { ok: true };
    },
  });

  registerIssue({
    id: "pipeline_headers_wrong",
    severity: "warn",
    title: "Pipeline tab headers don’t match",
    detail:
      "Some required headers are missing or in the wrong order. We can repair them in place.",
    autoFixable: true,
    async detect() {
      const w = getWin();
      if (!w) return false;
      const sheetId =
        typeof w.getSheetId === "function" ? w.getSheetId() : "";
      const token = getAccessToken();
      if (!sheetId || !token) return false;
      try {
        const contract = await getPipelineContract();
        const headers = await fetchPipelineHeaders(sheetId, token);
        if (headers == null) return false;
        if (headers.length === 0) return true;
        const u = String(headers[20] || "").trim();
        return !headersMatchCanonical(headers, contract.headerRow) || !u || u === "Match Score" || !String(headers[25] || "").trim();
      } catch (_) {
        return false;
      }
    },
    async fix() {
      const w = getWin();
      const sheetId =
        w && typeof w.getSheetId === "function" ? w.getSheetId() : "";
      const token = getAccessToken();
      if (!sheetId || !token) return { ok: false };
      const contract = await getPipelineContract();
      const headers = await fetchPipelineHeaders(sheetId, token);
      if (headers == null) return { ok: false, error: "header read failed" };
      async function writeHeaderRange(range, values) {
        const writeResp = await doFetch(
          "https://sheets.googleapis.com/v4/spreadsheets/" +
            encodeURIComponent(sheetId) +
            "/values/" + range + "?valueInputOption=RAW",
          {
            method: "PUT",
            headers: {
              Authorization: "Bearer " + token,
              "Content-Type": "application/json",
            },
            body: JSON.stringify({ range, majorDimension: "ROWS", values: [values] }),
          },
        );
        if (writeResp.ok) return null;
        const err = await writeResp.json().catch(() => ({}));
        return (err.error && err.error.message) || "header write failed";
      }
      const needsCoreUpgrade = !headersMatchCanonical(headers, contract.headerRow);
      const u = String(headers[20] || "").trim();
      const needsSearchMatch = !u || u === "Match Score";
      const needsWorkMode = !String(headers[25] || "").trim();
      if (needsCoreUpgrade || needsSearchMatch || needsWorkMode) {
        // This repair writes A1:Y1, U1 and Z1 only; the discovery worker adds
        // AA–AC (Scorer, Last Seen, Possible Duplicate) on its next write.
        const gridError = await ensurePipelineGridWidth(sheetId, token, 26);
        if (gridError) return { ok: false, error: gridError };
      }
      if (needsCoreUpgrade) {
        const upgraded = contract.headerRow.slice(0, 25);
        upgraded[20] = headers[20] || "";
        const error = await writeHeaderRange("Pipeline!A1:Y1", upgraded);
        if (error) return { ok: false, error };
      }
      if (needsSearchMatch) {
        const error = await writeHeaderRange("Pipeline!U1", ["Search Match"]);
        if (error) return { ok: false, error };
      }
      if (needsWorkMode) {
        const error = await writeHeaderRange("Pipeline!Z1", ["Work Mode"]);
        if (error) return { ok: false, error };
      }
      return { ok: true };
    },
  });

  // --------------------------------------------------------------
  // issue: ngrok rotation (the screenshot case)
  // --------------------------------------------------------------

  registerIssue({
    id: "ngrok_rotated",
    severity: "warn",
    title: "Public tunnel URL changed",
    detail:
      "ngrok handed your local setup a new public URL. We can redeploy the relay automatically.",
    autoFixable: true,
    detect(ctx) {
      // Driven by ctx supplied by app.js diagnosis.
      if (!ctx || !ctx.diagnosis) return false;
      const d = ctx.diagnosis;
      return !!(d && (d.tunnel?.stale || d.relay?.targetMismatch));
    },
    async fix() {
      // Only auto-fixable on localhost (where the dev-server proxy is running).
      if (!isLocalhost()) {
        return { ok: false, needsUserClick: true };
      }
      const resp = await doFetch("/__proxy/fix-setup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      });
      const body = await resp.json().catch(() => ({}));
      // Cloudflare auth is checked first because dev-server returns
      // HTTP 200 + ok:true + needsAuth:true when wrangler login is missing.
      if (body && body.needsAuth) {
        return {
          ok: false,
          error:
            "Cloudflare sign-in needed — run `npx wrangler login` on this computer, then retry.",
          needsUserClick: true,
        };
      }
      if (!resp.ok || !body.ok) {
        return {
          ok: false,
          error:
            (body && body.phases && body.phases.length
              ? body.phases[body.phases.length - 1].message
              : "fix-setup failed"),
        };
      }
      // The local side is fixed, but the server only redeploys the Cloudflare
      // relay after a confirmation that names it. Until then the relay still
      // points at the old address, so this issue is not fixed.
      if (body.relayUpdateNeeded) {
        return {
          ok: false,
          error:
            "Your Cloudflare relay still points at the old address. Open Discovery setup and press Fix setup to approve the relay update.",
          needsUserClick: true,
        };
      }
      return { ok: true, body };
    },
  });

  // --------------------------------------------------------------
  // issue: keep-alive job not installed
  // --------------------------------------------------------------

  const KEEP_ALIVE_STALE_AFTER_MS = 60 * 60 * 1000;

  registerIssue({
    id: "keep_alive_not_installed",
    severity: "warn",
    title: "Auto-healing isn’t installed",
    detail:
      "Install the keep-alive job so JobBored repairs your tunnel and relay automatically when ngrok rotates.",
    autoFixable: true,
    detect() {
      const w = getWin();
      if (!w) return false;
      const state = w.keepAliveStatusState;
      if (!state || typeof state !== "object") return false;
      return state.installed === false;
    },
    async fix() {
      if (!isLocalhost()) return { ok: false, needsUserClick: true };
      try {
        const resp = await doFetch("/__proxy/install-keep-alive", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ schedule: "auto" }),
        });
        if (resp.status === 501) return { ok: false };
        const body = await resp.json().catch(() => ({}));
        if (!body || !body.ok) {
          return { ok: false, error: (body && body.reason) || "install failed" };
        }
        const w = getWin();
        if (w) {
          w.keepAliveStatusState = {
            installed: true,
            lastRunAt: body.installedAt,
            jobLabel: body.jobLabel,
          };
        }
        return { ok: true, body };
      } catch (e) {
        return { ok: false, error: e && e.message };
      }
    },
  });

  // --------------------------------------------------------------
  // issue: keep-alive job installed but stale (last run too old)
  // --------------------------------------------------------------

  registerIssue({
    id: "keep_alive_stale",
    severity: "warn",
    title: "Auto-healing job hasn’t run recently",
    detail:
      "The keep-alive job is installed but hasn’t checked in for a while. Restart it to pick up changes.",
    autoFixable: true,
    detect() {
      const w = getWin();
      if (!w) return false;
      const state = w.keepAliveStatusState;
      if (!state || state.installed !== true) return false;
      const last = state.lastRunAt ? Date.parse(state.lastRunAt) : NaN;
      if (!Number.isFinite(last)) return false;
      return Date.now() - last >= KEEP_ALIVE_STALE_AFTER_MS;
    },
    async fix() {
      if (!isLocalhost()) return { ok: false, needsUserClick: true };
      try {
        const delResp = await doFetch("/__proxy/install-keep-alive", {
          method: "DELETE",
        });
        if (delResp.status === 501) return { ok: false };
        const postResp = await doFetch("/__proxy/install-keep-alive", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ schedule: "auto" }),
        });
        if (postResp.status === 501) return { ok: false };
        const body = await postResp.json().catch(() => ({}));
        if (!body || !body.ok) {
          return { ok: false, error: (body && body.reason) || "restart failed" };
        }
        const w = getWin();
        if (w) {
          w.keepAliveStatusState = {
            installed: true,
            lastRunAt: body.installedAt,
            jobLabel: body.jobLabel,
          };
        }
        return { ok: true, body };
      } catch (e) {
        return { ok: false, error: e && e.message };
      }
    },
  });

  // --------------------------------------------------------------
  // diagnose / autoHeal
  // --------------------------------------------------------------

  async function diagnose(ctx) {
    const findings = [];
    for (const issue of ISSUE_REGISTRY) {
      let hit = false;
      try {
        const r = issue.detect(ctx || {});
        hit = r && typeof r.then === "function" ? await r : !!r;
      } catch (e) {
        log("detect threw for", issue.id, e);
        hit = false;
      }
      if (hit) {
        findings.push({
          id: issue.id,
          title: issue.title,
          detail: issue.detail,
          severity: issue.severity,
          autoFixable: !!issue.autoFixable,
          fix: issue.fix,
        });
      }
    }
    return { issues: findings, ranAt: Date.now() };
  }

  function previewActionForIssue(issue) {
    const writes = [];
    const deletes = [];
    if (issue.id === "keep_alive_not_installed") {
      writes.push({ path: "/__proxy/install-keep-alive", method: "POST" });
    }
    if (issue.id === "keep_alive_stale") {
      deletes.push({ path: "/__proxy/install-keep-alive", method: "DELETE" });
      writes.push({ path: "/__proxy/install-keep-alive", method: "POST" });
    }
    if (issue.id === "pipeline_headers_wrong") {
      writes.push({ path: "Pipeline!A1", method: "PUT" });
    }
    if (issue.id === "pipeline_tab_missing") {
      writes.push({ path: "spreadsheets.batchUpdate", method: "POST" });
    }
    return {
      id: issue.id,
      title: issue.title,
      writes,
      deletes,
      requiresConsent:
        issue.id === "keep_alive_not_installed" ||
        issue.id === "keep_alive_stale",
    };
  }

  async function previewFixes(ctx) {
    const report = await diagnose(ctx || {});
    return {
      actions: report.issues.map((issue) => previewActionForIssue(issue)),
      issues: report.issues,
    };
  }

  function isConsentRequiredIssue(id) {
    return id === "keep_alive_not_installed" || id === "keep_alive_stale";
  }

  async function autoHeal(opts) {
    const ctx = (opts && opts.ctx) || {};
    const consent = !!(opts && opts.consent);
    const onProgress =
      opts && typeof opts.onProgress === "function" ? opts.onProgress : null;
    const report = await diagnose(ctx);
    const fixed = [];
    const blocked = [];
    let stoppedForUser = null;
    let needsConsent = false;
    for (const finding of report.issues) {
      if (isConsentRequiredIssue(finding.id) && !consent) {
        blocked.push(finding);
        needsConsent = true;
        if (!stoppedForUser) stoppedForUser = finding;
        continue;
      }
      if (!finding.autoFixable) {
        blocked.push(finding);
        if (!stoppedForUser) stoppedForUser = finding;
        continue;
      }
      if (onProgress) onProgress({ phase: "fixing", finding });
      const result = await withRetry(() => finding.fix(), 3, 800);
      if (result && result.ok) {
        fixed.push(finding);
        if (onProgress) onProgress({ phase: "fixed", finding });
      } else if (result && result.needsUserClick) {
        blocked.push(finding);
        if (!stoppedForUser) stoppedForUser = finding;
        if (onProgress) onProgress({ phase: "needs_user", finding });
        // Don't try lower-priority fixes that might depend on this one.
        break;
      } else {
        blocked.push(finding);
        if (!stoppedForUser) stoppedForUser = finding;
        if (onProgress) onProgress({ phase: "failed", finding, result });
      }
    }
    return {
      ok: fixed.length > 0 && blocked.length === 0,
      fixed,
      blocked,
      stoppedForUser,
      needsConsent,
    };
  }

  /**
   * Wrap a failing user action with auto-heal + retry.
   * `retryFn` re-runs the action that failed (e.g. retry the sheet read).
   */
  async function handleFailure(err, retryFn, ctx) {
    const merged = Object.assign({}, ctx || {}, { lastError: err });
    const outcome = await autoHeal({
      ctx: merged,
      onProgress(ev) {
        if (ev.phase === "fixed") {
          showToast("Fixed: " + ev.finding.title, "success");
        } else if (ev.phase === "needs_user") {
          showToast("Action needed: " + ev.finding.title, "warning");
        }
      },
    });
    if (outcome.fixed.length > 0 && typeof retryFn === "function") {
      try {
        const retryResult = await retryFn();
        return { healed: true, retryResult, outcome };
      } catch (e) {
        return { healed: true, retryResult: null, outcome, retryError: e };
      }
    }
    return { healed: false, outcome };
  }

  // --------------------------------------------------------------
  // inline panel renderer
  // --------------------------------------------------------------

  /**
   * Single-button doctor panel. No bulleted list of issues, no severity
   * labels — just one big button. The button cycles through phases as it
   * works. If something needs the user, we surface ONE inline action.
   */
  function renderInline(host, report) {
    if (!host) return;
    const w = getWin();
    if (!w) return;
    const doc = w.document;
    while (host.firstChild) host.removeChild(host.firstChild);
    const wrap = doc.createElement("div");
    wrap.className = "doctor-panel";

    if (!report.issues.length) {
      const ok = doc.createElement("p");
      ok.className = "doctor-panel__ok";
      ok.textContent = "Setup looks healthy.";
      wrap.appendChild(ok);
      host.appendChild(wrap);
      return;
    }

    // UX01 C22 (SS-20): say what is wrong and what each fix will change
    // (e.g. "Will write Pipeline!A1" — the Pipeline header contract in
    // schemas/pipeline-row.v1.json) BEFORE the button that changes it.
    const list = doc.createElement("ul");
    list.className = "doctor-panel__list";
    for (const issue of report.issues) {
      const item = doc.createElement("li");
      item.className = "doctor-panel__item";
      const t = doc.createElement("strong");
      t.textContent = issue.title || "Setup issue";
      item.appendChild(t);
      if (issue.detail) {
        const d = doc.createElement("span");
        d.className = "doctor-panel__detail";
        d.textContent = " " + issue.detail;
        item.appendChild(d);
      }
      const preview = previewActionForIssue(issue);
      const writes = (preview.writes || []).filter(
        (x) => x && /^[A-Za-z]+!/.test(String(x.path || "")),
      );
      if (writes.length) {
        const wEl = doc.createElement("span");
        wEl.className = "doctor-panel__writes";
        wEl.textContent =
          " Will write " + writes.map((x) => x.path).join(", ") + " in your Sheet.";
        item.appendChild(wEl);
      } else if (!issue.autoFixable) {
        const uEl = doc.createElement("span");
        uEl.className = "doctor-panel__writes";
        uEl.textContent = " Needs a step from you.";
        item.appendChild(uEl);
      }
      list.appendChild(item);
    }
    wrap.appendChild(list);

    const status = doc.createElement("div");
    status.className = "doctor-panel__status";
    wrap.appendChild(status);

    const fixBtn = doc.createElement("button");
    fixBtn.className = "doctor-panel__fixall btn-modal-primary";
    fixBtn.type = "button";
    fixBtn.textContent =
      report.issues.length === 1 ? "Fix it" : `Fix ${report.issues.length} things`;
    wrap.appendChild(fixBtn);

    fixBtn.addEventListener("click", async () => {
      fixBtn.disabled = true;
      fixBtn.textContent = "Working on it…";
      status.textContent = "";
      const out = await autoHeal({
        ctx: report._ctx || {},
        onProgress(ev) {
          if (ev.phase === "fixing") {
            status.textContent = "Fixing: " + ev.finding.title;
          } else if (ev.phase === "fixed") {
            status.textContent = "Fixed: " + ev.finding.title;
          }
        },
      });
      if (out.ok) {
        fixBtn.textContent = "Done";
        status.textContent = "All fixed. Reloading…";
        setTimeout(() => w.location.reload(), 700);
        return;
      }
      if (out.stoppedForUser) {
        // SS-20: keep the instructions next to Continue, not just a title.
        status.textContent = out.stoppedForUser.detail
          ? `${out.stoppedForUser.title} — ${out.stoppedForUser.detail}`
          : out.stoppedForUser.title;
        fixBtn.textContent = "Continue";
        fixBtn.disabled = false;
        fixBtn.onclick = async () => {
          fixBtn.disabled = true;
          await out.stoppedForUser.fix();
          // Re-diagnose silently after the user-driven step.
          setTimeout(async () => {
            const fresh = await diagnose(report._ctx || {});
            fresh._ctx = report._ctx;
            renderInline(host, fresh);
          }, 800);
        };
        return;
      }
      fixBtn.textContent = "Try again";
      fixBtn.disabled = false;
      // Re-render after a moment so the user sees the latest state.
      setTimeout(async () => {
        const fresh = await diagnose(report._ctx || {});
        fresh._ctx = report._ctx;
        renderInline(host, fresh);
      }, 1000);
    });

    host.appendChild(wrap);
  }

  // --------------------------------------------------------------
  // public API
  // --------------------------------------------------------------

  const api = {
    diagnose,
    previewFixes,
    autoHeal,
    handleFailure,
    renderInline,
    // exposed for tests
    _registry: ISSUE_REGISTRY,
    _isLocalhost: isLocalhost,
    _loadPipelineContract: getPipelineContract,
    _normalizePipelineContract: normalizePipelineContract,
    PIPELINE_SCHEMA_URL,
    FALLBACK_PIPELINE_CONTRACT,
  };

  if (global) {
    global.SetupDoctor = api;
  }

  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
})(typeof window !== "undefined" ? window : globalThis);
