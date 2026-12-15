/**
 * flowing-writes.js — Sheet write-back listener for the flowing-page surface.
 *
 * Owner: BE droid 2.F.
 * Branch: feat/flowing-page.
 *
 * Listens for FE CustomEvents and writes back to the user's Google Sheet:
 *   - `jb:pipeline:move`  -> Pipeline!M{row}  (Status, column M)
 *   - `jb:letter:save`    -> legacy no-op; drafts live in IndexedDB
 *   - `jb:role:note`      -> Pipeline!O{row}  (Notes,  column O)
 *   - `jb:role:writeback` { jobKey, field, value } — multiplexed bridge:
 *       stage/heardBack/reply/followupAt/passed write a column here directly,
 *       while the masthead identity edits title/company/location/salary
 *       (Pipeline columns B/C/D/G) delegate to window.JobBored.editJobField,
 *       which also writes the Edit Lock column Y atomically so re-discovery
 *       preserves the user's edit.
 *
 * Verified saves (W1-S0): when the app's Sheets writer is loaded
 * (window.JobBoredApp.sheetsWrite.commitRow), every column write goes through
 * it: the row is found again by identity, the write is proven by the row it
 * landed on, and a save that landed elsewhere is reported, never guessed.
 * An intent may carry `detail.jobRef` (sheetsWrite.jobRefAt, captured when
 * the card was drawn); it wins over the numeric jobKey, which can name
 * another role once the list reloads. `detail.fields` ({ heardBack,
 * followupAt, reply, contact }) saves several cells as ONE verified save,
 * and `detail.expect` (same keys) refuses the save if the Sheet no longer
 * holds the value the card showed.
 *
 * Emits success/failure CustomEvents for the FE optimistic-UI rollback flow:
 *   - `jb:write:succeeded` { jobKey, kind, opId? }
 *   - `jb:write:failed`    { jobKey, kind, error, opId? }
 * A write sent with an operation id (opId) echoes it on its answer; one
 * sent with the drawn role's job ref (jobRef) is written to that role
 * wherever it sits now, and refused when it no longer resolves.
 *
 * Reuses the OAuth + Sheets HTTP path that `app.js` already uses.
 * Public API surface is exposed as `window.JobBoredFlowing.writes`.
 *
 * IIFE, no module deps. Loaded after app.js so window.JobBored.* is available.
 *
 * NOTE on column mapping:
 *   Per schemas/pipeline-row.v1.json the Notes column is letter "O"
 *   (sheetIndex 14); column "N" is "Applied Date". Dossier notes are the
 *   only flowing-page write path that owns column O. Cover-letter drafts
 *   are stored in the browser's IndexedDB draft library by app.js.
 */
(function () {
  "use strict";

  if (typeof window === "undefined") return;

  var ns = (window.JobBoredFlowing = window.JobBoredFlowing || {});
  if (ns.writes && ns.writes.__installed) return;

  // ---------------------------------------------------------------------------
  // Constants
  // ---------------------------------------------------------------------------

  /** Stage slug -> Sheet status label (column M enum). Runtime source is
   *  window.JobBoredStages (stage-registry.js); the mirror below is the
   *  load-order fallback. Seven entries used to mean Rejected/Passed moves
   *  threw "Unknown toStage" and wrote nothing. */
  var STAGE_LABEL_FALLBACK = {
    "new": "New", "researching": "Researching", "applied": "Applied",
    "phone-screen": "Phone Screen", "interviewing": "Interviewing",
    "offer": "Offer", "rejected": "Rejected", "passed": "Passed",
    "expired": "Expired",
  };
  var STAGE_LABELS = Object.freeze((function () {
    var reg = typeof window !== "undefined" && window.JobBoredStages;
    if (reg && Array.isArray(reg.KEYS) && reg.LABELS) {
      var out = {};
      reg.KEYS.forEach(function (k) { out[k] = reg.LABELS[k]; });
      return out;
    }
    return STAGE_LABEL_FALLBACK;
  })());

  var STATUS_COLUMN = "M"; // schemas/pipeline-row.v1.json -> status
  var NOTES_COLUMN = "O";  // schemas/pipeline-row.v1.json -> notes
  var FOLLOWUP_COLUMN = "P"; // schemas/pipeline-row.v1.json -> followUpDate
  var LAST_CONTACT_COLUMN = "R"; // schemas/pipeline-row.v1.json -> lastHeardFrom
  var RESPONSE_COLUMN = "S"; // schemas/pipeline-row.v1.json -> responseFlag
  var LINK_COLUMN = "E";   // schemas/pipeline-row.v1.json -> link
  var CONTACT_COLUMN = "L"; // schemas/pipeline-row.v1.json -> contact

  /** People fields that may share one verified save (detail.fields). */
  var FIELD_COLUMNS = {
    heardBack: LAST_CONTACT_COLUMN,
    followupAt: FOLLOWUP_COLUMN,
    reply: RESPONSE_COLUMN,
    contact: CONTACT_COLUMN,
  };
  var FIELD_LABELS = {
    heardBack: "last contact",
    followupAt: "follow-up date",
    reply: "reply status",
    contact: "contact",
  };

  var SHEETS_BASE = "https://sheets.googleapis.com/v4/spreadsheets";

  // Cache of normalized link -> sheetRow built from a single Pipeline!E:E read.
  var rowIndexCache = null;
  var rowIndexCacheAt = 0;
  var ROW_CACHE_TTL_MS = 30 * 1000;

  // ---------------------------------------------------------------------------
  // Helpers
  // ---------------------------------------------------------------------------

  /**
   * @returns {string} OAuth bearer token from app.js, or "".
   */
  function getAccessToken() {
    var jb = window.JobBored;
    return (jb && typeof jb.getAccessToken === "function" && jb.getAccessToken()) || "";
  }

  /**
   * @returns {string} Spreadsheet ID from app.js, or "".
   */
  function getSheetId() {
    var jb = window.JobBored;
    return (jb && typeof jb.getSheetId === "function" && jb.getSheetId()) || "";
  }

  /**
   * Lower-cases & trims a URL for cache key matching.
   * @param {string} u
   */
  function normalizeUrl(u) {
    if (!u || typeof u !== "string") return "";
    return u.trim().toLowerCase();
  }

  /**
   * UX01 C20: a jobKey / dataIndex of numeric 0 is a real key (the first
   * pipelineData row). Only null, undefined and "" count as missing.
   * @param {any} key
   */
  function isMissingKey(key) {
    return key == null || key === "";
  }

  function toSheetRowNumber(value) {
    if (typeof value === "number" && Number.isFinite(value) && value >= 2) {
      return Math.floor(value);
    }
    if (typeof value === "string" && /^\d+$/.test(value.trim())) {
      var n = parseInt(value, 10);
      if (n >= 2) return n;
    }
    return null;
  }

  /* B12: the one toast entry point for the v2 board, published as
     window.JobBoredFlowing.toast. pipeline.js, pipeline-transition-adapter.js
     and this bridge all call it, so a message reads the same everywhere and
     an action (Undo, Retry) is never dropped:
       1. JobBoredA11y.toast when the app's renderer is bridged
          (JobBoredApp.core.host.showToast): it announces, then paints;
       2. else window.showToast (auth-session.js), which paints and announces;
       3. else a toast painted here, so an Undo still shows.
     A non-error toast with an action stays up ACTION_TOAST_MS instead of the
     renderer's 3 s, long enough to reach its button from the keyboard. */
  var ACTION_TOAST_MS = 8000;

  function noopDismiss() {}

  function paintFallbackToast(message, kind, opts) {
    var container = document.getElementById("toastContainer");
    if (!container) {
      container = document.createElement("div");
      container.className = "toast-container";
      container.id = "toastContainer";
      (document.body || document.documentElement).appendChild(container);
    }
    var el = document.createElement("div");
    el.className = "toast toast-" + kind;
    el.setAttribute("role", kind === "error" ? "alert" : "status");
    var text = document.createElement("span");
    text.className = "toast-message";
    text.textContent = message;
    el.appendChild(text);
    var dismiss = function () {
      if (el.parentNode) el.parentNode.removeChild(el);
    };
    if (opts.action) {
      var btn = document.createElement("button");
      btn.type = "button";
      btn.className = "toast-action-btn";
      btn.textContent = opts.action.label;
      btn.addEventListener("click", function () {
        opts.action.onClick();
        dismiss();
      });
      el.appendChild(btn);
    }
    var close = document.createElement("button");
    close.type = "button";
    close.className = "toast-close";
    close.setAttribute("aria-label", "Dismiss");
    close.textContent = "\u00d7";
    close.addEventListener("click", dismiss);
    el.appendChild(close);
    container.appendChild(el);
    if (!opts.persistent && kind !== "error") setTimeout(dismiss, 3000);
    return dismiss;
  }

  function paintToast(message, kind, opts) {
    var app = window.JobBoredApp;
    var host = app && app.core && app.core.host;
    var a11y = window.JobBoredA11y;
    try {
      if (host && typeof host.showToast === "function" && a11y && typeof a11y.toast === "function") {
        return a11y.toast(message, kind, opts) || noopDismiss;
      }
      if (typeof window.showToast === "function") {
        return window.showToast(message, kind, opts.persistent === true, opts.action) || noopDismiss;
      }
    } catch (err) {
      try { console.warn("[JobBoredFlowing.toast] renderer failed; painting here", err); } catch (_) { /* */ }
    }
    if (typeof document === "undefined" || !document.createElement) return noopDismiss;
    return paintFallbackToast(message, kind, opts);
  }

  /**
   * @param {string} message
   * @param {string} [type] success | error | info | warning
   * @param {{persistent?: boolean, action?: {label: string, onClick: Function}}} [opts]
   * @returns {Function} dismiss
   */
  function toast(message, type, opts) {
    var o = opts || {};
    var kind = String(type || "info");
    var action = o.action && o.action.label && typeof o.action.onClick === "function" ? o.action : null;
    var lingers = !!action && kind !== "error" && o.persistent !== true;
    var dismiss = paintToast(String(message), kind, {
      persistent: lingers || o.persistent === true,
      action: action || undefined,
    });
    if (lingers) setTimeout(dismiss, ACTION_TOAST_MS);
    return dismiss;
  }

  /**
   * A write that failed, told to the person through the entry point.
   * @param {string} message
   * @param {string} type
   */
  function safeToast(message, type) {
    toast(message, type || "error");
  }

  /* Wave 6 (Sol round 2, B3): a write a drawn card starts carries the job
     ref captured when the card was drawn and an operation id made at the
     click. The row is found through the ref when the write runs, so a
     reorder since the click cannot hand the write to another role, and a
     ref that no longer resolves (the role left, another Sheet is open)
     refuses. Without a ref the key stands, as before. */
  function liveKeyOf(jobKey, jobRef) {
    if (!jobRef) return jobKey;
    var app = window.JobBoredApp;
    var sw = app && app.sheetsWrite;
    if (!sw || typeof sw.indexOfJobRef !== "function") return jobKey;
    var at = -1;
    try { at = sw.indexOfJobRef(jobRef); } catch (_) { at = -1; }
    return Number.isInteger(at) && at >= 0 ? String(at) : null;
  }

  /* Every answer echoes the operation id it was sent with, success or
     failure, so the page that started it finds its own pending entry by
     that id and never by index or field. A write resolved through its ref
     also names the key it was sent with. */
  function tagged(detail, sentKey, opts) {
    var o = opts || {};
    if (o.opId != null && o.opId !== "") detail.opId = o.opId;
    if (o.jobRef && String(sentKey) !== String(detail.jobKey)) detail.originalJobKey = sentKey;
    return detail;
  }

  var GONE_MESSAGE = "That role moved or was removed in your Sheet. Refresh, then try again.";

  /**
   * Dispatch a write-result event on `document`.
   * @param {string} type "succeeded" | "failed"
   * @param {object} detail
   */
  function emitResult(type, detail) {
    try {
      var name = type === "succeeded" ? "jb:write:succeeded" : "jb:write:failed";
      document.dispatchEvent(new CustomEvent(name, { detail: detail }));
    } catch (err) {
      try { console.warn("[JobBoredFlowing.writes] dispatch failed", err); } catch (_) {}
    }
  }

  /**
   * STEP history contract (REPAINT-CONTRACT.md, WAVE3 contract change 6):
   * a stage-move success carries jb-history.js's fields when that script is
   * on the page. It is optional and read at call time, so a missing or
   * throwing history script never breaks a save. The detail's own fromStage
   * and toStage keep their values.
   * A detail that already carries a moveId (moveStage's pinned contract)
   * is returned as it is, so one move never gets two ids. The Sheet and
   * role key are the ones pinned before the write when the move names them.
   * @param {object} detail the jb:write:succeeded detail
   * @param {{jobKey:any, jobRef?:object, sheetId?:string, roleKey?:string, fromStage?:string, toStage:string, undoOf?:string}} move
   */
  function withMoveHistory(detail, move) {
    if (detail && detail.moveId) return detail;
    var H = window.JobBoredHistory;
    if (!H || typeof H.moveFields !== "function") return detail;
    var extra = null;
    try {
      extra = H.moveFields({
        sheetId: move.sheetId || (move.jobRef && move.jobRef.sid) || getSheetId(),
        roleKey: move.roleKey || roleKeyOf(move.jobKey, move.jobRef),
        fromStage: move.fromStage,
        toStage: move.toStage,
        undoOf: move.undoOf,
      });
    } catch (_) {
      extra = null;
    }
    if (!extra || typeof extra !== "object") return detail;
    var out = {};
    for (var k in extra) if (Object.prototype.hasOwnProperty.call(extra, k)) out[k] = extra[k];
    for (var d in detail) if (Object.prototype.hasOwnProperty.call(detail, d)) out[d] = detail[d];
    return out;
  }

  /** The role's history key (sheetsWrite historyKeyOf, STEP F): the job the
   *  ref holds, else the loaded row at the key. A ref without its job falls
   *  back to the ref's own key (jobKeyOf), the best identity left. */
  function roleKeyOf(jobKey, jobRef) {
    var app = window.JobBoredApp;
    var writer = app && app.sheetsWrite;
    var history = writer && typeof writer.historyKeyOf === "function" ? writer.historyKeyOf : null;
    try {
      if (jobRef && jobRef.job && history) return String(history(jobRef.job) || "");
      var text = String(jobKey == null ? "" : jobKey).trim();
      if (!jobRef && history && /^\d+$/.test(text)) {
        var jb = window.JobBored;
        var jobs = jb && typeof jb.getPipelineJobs === "function" ? jb.getPipelineJobs() : null;
        var job = jobs && jobs[Number(text)];
        if (job) return String(history(job) || "");
      }
      if (jobRef && jobRef.key) return String(jobRef.key);
      if (!writer || typeof writer.jobRefAt !== "function" || !/^\d+$/.test(text)) return "";
      var ref = writer.jobRefAt(Number(text));
      if (ref && ref.job && history) return String(history(ref.job) || "");
      return ref && ref.key ? String(ref.key) : "";
    } catch (_) {
      return "";
    }
  }

  /** The stage the loaded row shows now, as a slug ("" when unknown). */
  function loadedStageOf(jobKey, jobRef) {
    var job = jobRef && jobRef.job;
    if (!job) {
      var jb = window.JobBored;
      var idx = Number(jobKey);
      try {
        job = jb && typeof jb.getPipelineJobs === "function" && Number.isInteger(idx) && idx >= 0
          ? (jb.getPipelineJobs() || [])[idx] : null;
      } catch (_) {
        job = null;
      }
    }
    var status = job && job.status != null ? String(job.status).trim() : "";
    if (!status) return "";
    var reg = window.JobBoredStages;
    if (reg && typeof reg.toKey === "function") return reg.toKey(status) || "";
    return status.toLowerCase().replace(/\s+/g, "-");
  }

  /**
   * Same call shape as app.js `sheetsValuesUpdate`:
   *   PUT /v4/spreadsheets/{id}/values/{range}?valueInputOption=RAW
   *   body: { values: [[ ... ]] }
   * Auth via `Authorization: Bearer <token>`.
   * @param {string} range
   * @param {Array<Array<any>>} values
   */
  async function sheetsValuesUpdate(range, values) {
    var token = getAccessToken();
    var sheetId = getSheetId();
    if (!token) throw new Error("Not signed in");
    if (!sheetId) throw new Error("No spreadsheet configured");
    var url = SHEETS_BASE + "/" + sheetId + "/values/" + encodeURIComponent(range)
      + "?valueInputOption=RAW";
    var resp = await fetch(url, {
      method: "PUT",
      headers: {
        "Authorization": "Bearer " + token,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ values: values }),
    });
    if (!resp.ok) {
      var err = {};
      try { err = await resp.json(); } catch (_) { /* ignore */ }
      var msg = (err && err.error && err.error.message) || ("HTTP " + resp.status);
      throw new Error(msg);
    }
    return resp.json();
  }

  /**
   * Same call shape as app.js `sheetsValuesGet`:
   *   GET /v4/spreadsheets/{id}/values/{range}
   * @param {string} range
   */
  async function sheetsValuesGet(range) {
    var token = getAccessToken();
    var sheetId = getSheetId();
    if (!token) throw new Error("Not signed in");
    if (!sheetId) throw new Error("No spreadsheet configured");
    var url = SHEETS_BASE + "/" + sheetId + "/values/" + encodeURIComponent(range);
    var resp = await fetch(url, {
      headers: { "Authorization": "Bearer " + token },
    });
    if (!resp.ok) {
      var err = {};
      try { err = await resp.json(); } catch (_) { /* ignore */ }
      var msg = (err && err.error && err.error.message) || ("HTTP " + resp.status);
      throw new Error(msg);
    }
    return resp.json();
  }

  /**
   * Build (or read from cache) a map of normalized URL -> sheet row (1-based,
   * accounting for header row at row 1; data starts at row 2).
   * @param {boolean} [forceRefresh]
   */
  async function getUrlToRowMap(forceRefresh) {
    var now = Date.now();
    if (!forceRefresh && rowIndexCache && (now - rowIndexCacheAt) < ROW_CACHE_TTL_MS) {
      return rowIndexCache;
    }
    var data = await sheetsValuesGet("Pipeline!" + LINK_COLUMN + ":" + LINK_COLUMN);
    var values = (data && data.values) || [];
    var map = Object.create(null);
    // values[0] is the header row; data starts at index 1 (sheet row 2).
    for (var i = 1; i < values.length; i++) {
      var cell = values[i] && values[i][0];
      var key = normalizeUrl(typeof cell === "string" ? cell : "");
      if (key && map[key] == null) {
        map[key] = i + 1; // 1-based sheet row (i is 0-based, +1 -> sheet row).
      }
    }
    rowIndexCache = map;
    rowIndexCacheAt = now;
    return map;
  }

  function findCardsForJobKey(jobKey) {
    if (isMissingKey(jobKey) || typeof document === "undefined" || !document.querySelector) return [];
    var sel = "[data-stable-key=\"" + String(jobKey).replace(/"/g, "\\\"") + "\"]";
    try {
      if (document.querySelectorAll) return document.querySelectorAll(sel) || [];
      var single = document.querySelector(sel);
      return single ? [single] : [];
    } catch (_) {
      return [];
    }
  }

  function readSheetRowFromDom(jobKey) {
    var cards = findCardsForJobKey(jobKey);
    for (var i = 0; i < cards.length; i++) {
      var card = cards[i];
      if (!card || !card.getAttribute) continue;
      var row = toSheetRowNumber(card.getAttribute("data-sheet-row"));
      if (row) return row;
    }
    return null;
  }

  /**
   * Try to find rendered cards in DOM and pull a link out of them. V2 cards may
   * render before the hidden legacy `.kanban-card`, so scan all key matches.
   * Returns "" when not found.
   * @param {string} jobKey
   */
  function readJobLinkFromDom(jobKey) {
    var cards = findCardsForJobKey(jobKey);
    for (var i = 0; i < cards.length; i++) {
      var card = cards[i];
      if (!card || !card.getAttribute) continue;
      var direct = card.getAttribute("data-job-url")
        || card.getAttribute("data-link")
        || card.getAttribute("data-href")
        || card.getAttribute("data-url");
      if (direct) return direct;
      var a = card.querySelector && card.querySelector("a[href]");
      var href = (a && a.getAttribute("href")) || "";
      if (href) return href;
    }
    return "";
  }

  /**
   * DS-08: the posting link from the loaded pipeline row (jobKey is its
   * index). Returns "" when there is no such row or no link.
   * @param {string|number} jobKey
   */
  function readJobLinkFromApp(jobKey) {
    var jb = window.JobBored;
    if (!jb || typeof jb.getPipelineJobs !== "function") return "";
    var idx = Number(jobKey);
    if (!Number.isInteger(idx) || idx < 0) return "";
    try {
      var job = (jb.getPipelineJobs() || [])[idx];
      return job && job.link ? String(job.link).trim() : "";
    } catch (_) {
      return "";
    }
  }

  function readSheetRowFromApp(jobKey) {
    var jb = window.JobBored;
    if (!jb || typeof jb.getPipelineSheetRow !== "function") return null;
    try {
      return toSheetRowNumber(jb.getPipelineSheetRow(jobKey));
    } catch (_) {
      return null;
    }
  }

  function syncStageToApp(jobKey, label) {
    var jb = window.JobBored;
    if (!jb || typeof jb.applyPipelineStageWrite !== "function") return;
    try {
      jb.applyPipelineStageWrite(jobKey, label);
    } catch (_) {
      /* Local UI sync is best-effort; the Sheet write already succeeded. */
    }
  }

  function syncNotesToApp(jobKey, body) {
    var jb = window.JobBored;
    if (!jb || typeof jb.applyPipelineNotesWrite !== "function") return;
    try {
      jb.applyPipelineNotesWrite(jobKey, body);
    } catch (_) {
      /* Local UI sync is best-effort; the Sheet write already succeeded. */
    }
  }

  /**
   * Resolve a `jobKey` to a 1-based sheet row in the Pipeline tab. The FE
   * contract sends an opaque `jobKey`; we accept three shapes, in order:
   *   1. Integer-like key that already encodes the sheet row (>= 2).
   *   2. URL string that matches a value in column E.
   *   3. Indirection via DOM: read `data-link` (etc.) off the rendered card.
   *
   * @param {string|number} jobKey
   * @returns {Promise<number>} sheet row (>= 2), throws on miss.
   */
  async function resolveSheetRow(jobKey) {
    if (isMissingKey(jobKey)) {
      throw new Error("Missing jobKey");
    }
    // 1) URL match against column E.
    var asKey = normalizeUrl(String(jobKey));
    if (asKey && /^https?:\/\//.test(asKey)) {
      var map = await getUrlToRowMap(false);
      if (map[asKey]) return map[asKey];
      var fresh = await getUrlToRowMap(true);
      if (fresh[asKey]) return fresh[asKey];
    }
    // 2) The current FE sends numeric `jobKey` values as pipelineData indexes.
    var appRow = readSheetRowFromApp(jobKey);
    if (appRow) return appRow;
    var domRow = readSheetRowFromDom(jobKey);
    if (domRow) return domRow;
    // 3) Row (or, without app.js, rendered card) link -> URL match.
    var domLink = readJobLinkFromApp(jobKey) || readJobLinkFromDom(jobKey);
    var domKey = normalizeUrl(domLink);
    if (domKey) {
      var map2 = await getUrlToRowMap(false);
      if (map2[domKey]) return map2[domKey];
      var fresh2 = await getUrlToRowMap(true);
      if (fresh2[domKey]) return fresh2[domKey];
    }
    // 4) Programmatic fallback for callers that pass a literal sheet row.
    var directRow = toSheetRowNumber(jobKey);
    if (directRow) return directRow;
    throw new Error("Could not resolve jobKey to a Pipeline row: " + String(jobKey));
  }

  /**
   * Translate a FE stage slug to the column-M label.
   * @param {string} stage
   */
  function stageLabel(stage) {
    if (!stage) return null;
    var slug = String(stage).trim().toLowerCase();
    return STAGE_LABELS[slug] || null;
  }

  // ---------------------------------------------------------------------------
  // Write actions
  // ---------------------------------------------------------------------------

  /* STEP A move contract (see jb-history.js): the Sheet, the role key
     (sheets-writeback.js historyKeyOf) and the stage it left, read before any
     await so a reload mid-write cannot change them. */
  function pinMove(jobKey) {
    var pin = { sheetId: "", roleKey: "", status: undefined };
    try {
      var jb = window.JobBored;
      if (jb && typeof jb.getSheetId === "function") pin.sheetId = String(jb.getSheetId() || "");
      var jobs = jb && typeof jb.getPipelineJobs === "function" ? jb.getPipelineJobs() : null;
      var job = jobs && !isMissingKey(jobKey) ? jobs[Number(jobKey)] : null;
      var sw = window.JobBoredApp && window.JobBoredApp.sheetsWrite;
      if (job && sw && typeof sw.historyKeyOf === "function") pin.roleKey = String(sw.historyKeyOf(job) || "");
      else if (job && sw && typeof sw.jobKeyOf === "function") pin.roleKey = String(sw.jobKeyOf(job) || "");
      if (job && job.status) pin.status = job.status;
    } catch (_) { /* not recorded */ }
    return pin;
  }

  function moveContract(pin, from, to, undoOf) {
    var h = window.JobBoredHistory;
    if (!h || typeof h.moveFields !== "function") return {};
    try { return h.moveFields({ sheetId: pin.sheetId, roleKey: pin.roleKey, fromStage: from, toStage: to, undoOf: undoOf }) || {}; } catch (_) { return {}; }
  }

  /**
   * Write a status (column M) for the given jobKey.
   * @param {{jobKey:any, fromStage:string, toStage:string}} payload
   */
  async function moveStage(payload) {
    var detail = payload || {};
    var jobKey = detail.jobKey;
    var pin = pinMove(jobKey);
    var workflow = window.JBRoleWorkflow;
    var useWorkflow = workflow && workflow.enabled();
    var label = stageLabel(detail.toStage) || (useWorkflow && workflow.stageOf(detail.toStage));
    try {
      if (!label) {
        throw new Error("Unknown toStage: " + String(detail.toStage));
      }
      /* UX01 C17 (TR-11): the dossier stepper and Today used to write Status
         alone, so a role's applied and follow-up dates depended on which
         button was pressed. Every move now goes through the one planner; the
         Status-only PUT below is the fallback when the planner cannot resolve
         a row (no adapter host in the page). */
      var adapter = window.JobBoredPipelineTransitionAdapter;
      if (adapter && typeof adapter.move === "function") {
        var planned = await adapter.move({
          jobKey: jobKey,
          jobRef: detail.jobRef,
          fromStage: detail.fromStage,
          toStage: detail.toStage,
          note: detail.note,
          source: detail.source || "flowing-writes",
          handOff: false,
          opId: detail.opId,
        });
        var code = planned && planned.code;
        /* A move that ends here without the adapter having answered it (a
           cancelled Applied dialog, a planner refusal handed back to this
           fallback) still owes the page that started it an answer, or its
           card stays saving for good. */
        var unanswered = !planned || planned.handled === false || planned.cancelled;
        if (planned && planned.ok) return;
        if (planned && planned.cancelled) {
          if (detail.opId) emitResult("failed", tagged({ jobKey: jobKey, kind: "pipeline:move", reason: "cancelled", error: "cancelled" }, jobKey, detail));
          return;
        }
        if (useWorkflow || (code !== "missing_row" && code !== "missing_patch_api" && code !== "no_writer")) {
          if (unanswered && detail.opId) {
            emitResult("failed", tagged({ jobKey: jobKey, kind: "pipeline:move", reason: code || "not_saved", error: (planned && planned.message) || code || "not saved" }, jobKey, detail));
          }
          // The adapter (or the Applied dialog) already reported the failure
          // with jb:write:failed; name it once for the person.
          if (planned && !planned.applied && code !== "applied_not_saved" &&
              code !== "persist-failed" && code !== "confirmation-unavailable" &&
              code !== "confirmation-failed") {
            safeToast("Couldn't save stage change. It is still in its old stage.", "error");
          }
          return;
        }
      }
      if (String(detail.toStage).trim().toLowerCase() === "applied" &&
          window.JobBoredSubmission &&
          typeof window.JobBoredSubmission.confirmApplied === "function") {
        await window.JobBoredSubmission.confirmApplied(jobKey, {
          fromStage: detail.fromStage,
        });
        return;
      }
      var key = liveKeyOf(jobKey, detail.jobRef);
      if (key == null) throw new Error(GONE_MESSAGE);
      // Read before the write: syncStageToApp below overwrites it.
      var priorStage = detail.fromStage || loadedStageOf(key, detail.jobRef);
      var row = await resolveSheetRow(key);
      var range = "Pipeline!" + STATUS_COLUMN + row;
      await sheetsValuesUpdate(range, [[label]]);
      /* Re-read after the await: the local row to sync is the role's, wherever it sits now. */
      var synced = liveKeyOf(jobKey, detail.jobRef);
      if (synced != null) syncStageToApp(synced, label);
      /* STEP A: the history fields come from the pin taken before the
         write (moveContract), under the detail's own fields, which win as
         in withMoveHistory. withMoveHistory then adds nothing (the detail
         has its moveId), so one move carries one moveId. */
      var contract = moveContract(pin, detail.fromStage != null ? detail.fromStage : (priorStage || pin.status), detail.toStage);
      emitResult("succeeded", tagged(withMoveHistory(Object.assign({}, contract, {
        jobKey: synced == null ? key : synced,
        kind: "pipeline:move",
        fromStage: detail.fromStage,
        toStage: detail.toStage,
        status: label,
      }), { jobKey: key, jobRef: detail.jobRef, sheetId: pin.sheetId, roleKey: pin.roleKey, fromStage: priorStage, toStage: detail.toStage }), jobKey, detail));
    } catch (err) {
      var msg = (err && err.message) || String(err);
      emitResult("failed", tagged({ jobKey: jobKey, kind: "pipeline:move", error: msg }, jobKey, detail));
      safeToast("Couldn't save stage change: " + msg, "error");
    }
  }

  /** The app's verified writer, or null when only this file is loaded. */
  function verifiedWriter() {
    var app = window.JobBoredApp;
    var writer = app && app.sheetsWrite;
    return writer && typeof writer.commitRow === "function" && typeof writer.jobRefAt === "function"
      ? writer : null;
  }

  /**
   * The job reference a write is for. A captured `jobRef` wins and is never
   * swapped for the index: if its role is gone the write is refused. Else
   * the index (or a posting URL) names the role as the page holds it now.
   * Resolves { ref } | { refused: message } | { legacy: true } (a role the
   * page holds without a Sheet row, such as a seeded or local one).
   */
  function refFor(writer, jobKey, jobRef) {
    if (jobRef) {
      if (typeof writer.indexOfJobRef === "function" && writer.indexOfJobRef(jobRef) < 0) {
        return { refused: "That role is no longer in your list. Refresh, then try again." };
      }
      return { ref: jobRef };
    }
    var jb = window.JobBored;
    var jobs = (jb && typeof jb.getPipelineJobs === "function" && jb.getPipelineJobs()) || [];
    var index = -1;
    var text = String(jobKey == null ? "" : jobKey).trim();
    if (/^\d+$/.test(text)) {
      index = Number(text);
    } else if (/^https?:\/\//i.test(text)) {
      var wanted = normalizeUrl(text);
      for (var i = 0; i < jobs.length; i++) {
        if (jobs[i] && normalizeUrl(String(jobs[i].link || "")) === wanted) {
          if (index !== -1) return { refused: "That role appears more than once in your list. Refresh, then try again." };
          index = i;
        }
      }
    }
    var job = index >= 0 ? jobs[index] : null;
    if (!job) return { refused: "That role is no longer in your list. Refresh, then try again." };
    var ref = writer.jobRefAt(index);
    return ref ? { ref: ref } : { legacy: true };
  }

  /** One verified save of `set` ({ column: value }) for the intent's role. */
  async function commitColumns(writer, jobKey, jobRef, set, expect) {
    var found = refFor(writer, jobKey, jobRef);
    if (found.legacy) return { legacy: true };
    if (found.refused) return { ok: false, message: found.refused };
    return writer.commitRow(found.ref, {
      set: set,
      expect: expect || undefined,
      // RAW: stored values keep the form the page shows (as the old PUT did).
      valueInputOption: "RAW",
      silent: true,
    });
  }

  /** Column -> value for intent `expect` keys (same names as `field`). */
  function expectColumns(expect) {
    if (!expect || typeof expect !== "object") return null;
    var out = {};
    var any = false;
    for (var key in expect) {
      if (!Object.prototype.hasOwnProperty.call(expect, key) || !FIELD_COLUMNS[key]) continue;
      out[FIELD_COLUMNS[key]] = expect[key] == null ? "" : String(expect[key]);
      any = true;
    }
    return any ? out : null;
  }

  function reportFailure(jobKey, kinds, result, label, opts) {
    /* The writer's answer for a save whose Google session ended: the next
       session hears nothing of it (no event, no toast). */
    if (result && result.ended) return;
    var msg = (result && result.message) || "The Sheet did not take the change.";
    for (var i = 0; i < kinds.length; i++) {
      emitResult("failed", tagged({ jobKey: jobKey, kind: kinds[i], error: msg, code: result && result.code }, jobKey, opts));
    }
    // A save that landed on another role already shows its own lasting
    // message with "Put back"; a second toast would bury it.
    if (!result || (result.code !== "wrong_row" && result.code !== "signed_out")) {
      safeToast("Couldn't save " + label + ": " + msg, "error");
    }
  }

  /**
   * Write one Pipeline cell for write-back chips that map directly to a Sheet
   * column in schemas/pipeline-row.v1.json.
   * @param {any} jobKey
   * @param {string} column
   * @param {any} value
   * @param {string} kind
   * @param {string} label
   * @param {{jobRef?: object, opId?: string}} [opts] the drawn role's job
   *   ref and the click's operation id, echoed on the answer
   */
  async function writeColumn(jobKey, column, value, kind, label, opts) {
    var o = opts || {};
    var jobRef = o.jobRef || null;
    /* A Status cell is a stage move: read the stage it leaves before the
       write lands, so the success can say where the role came from. */
    var move = column === STATUS_COLUMN
      ? {
        jobKey: jobKey,
        jobRef: jobRef,
        /* STEP A: the Sheet and role key are pinned here, before any await. */
        sheetId: (jobRef && jobRef.sid) || getSheetId(),
        roleKey: roleKeyOf(jobKey, jobRef),
        fromStage: loadedStageOf(jobKey, jobRef),
        toStage: String(value || "").trim().toLowerCase(),
      }
      : null;
    function succeeded(atKey) {
      var detail = { jobKey: atKey, kind: kind };
      if (move) {
        detail.fromStage = move.fromStage;
        detail.toStage = move.toStage;
        detail = withMoveHistory(detail, move);
      }
      return tagged(detail, jobKey, o);
    }
    var writer = verifiedWriter();
    if (writer) {
      var set = {};
      set[column] = value;
      var result;
      try {
        result = await commitColumns(writer, jobKey, jobRef, set, expectColumns(o.expect));
      } catch (err) {
        result = { ok: false, message: (err && err.message) || String(err) };
      }
      if (!result.legacy) {
        /* Re-read after the await: the answer names where the role sits now. */
        var now = liveKeyOf(jobKey, jobRef);
        if (result.ok) emitResult("succeeded", succeeded(now == null ? jobKey : now));
        else reportFailure(jobKey, [kind], result, label, o);
        return;
      }
    }
    var key = liveKeyOf(jobKey, jobRef);
    try {
      if (key == null) throw new Error(GONE_MESSAGE);
      var row = await resolveSheetRow(key);
      var range = "Pipeline!" + column + row;
      await sheetsValuesUpdate(range, [[value]]);
      emitResult("succeeded", succeeded(key));
    } catch (err) {
      var msg = (err && err.message) || String(err);
      emitResult("failed", tagged({ jobKey: key == null ? jobKey : key, kind: kind, error: msg }, jobKey, opts));
      safeToast("Couldn't save " + label + ": " + msg, "error");
    }
  }

  /**
   * Write a status (column M) from the role write-back event.
   * @param {any} jobKey
   * @param {string} value
   * @param {{jobRef?: object, opId?: string}} [opts]
   */
  /* Callers pass either the drawn role's job ref (train 4's verified saves)
     or an options object { jobRef, opId, expect } (wave 6 operation ids).
     A job ref never carries those keys, so the two shapes cannot collide. */
  function writeOpts(third, expect) {
    if (third && typeof third === "object" &&
        ("opId" in third || "jobRef" in third || "expect" in third)) {
      return { jobRef: third.jobRef || null, opId: third.opId, expect: third.expect !== undefined ? third.expect : expect };
    }
    return { jobRef: third || null, expect: expect };
  }

  function writeStage(jobKey, value, opts) {
    var o = writeOpts(opts);
    return moveStage({ jobKey: jobKey, toStage: value, jobRef: o.jobRef, opId: o.opId });
  }

  /**
   * Write last-contact date (column R).
   * @param {any} jobKey
   * @param {string} value
   */
  function writeHeardBack(jobKey, value, opts, expect) {
    return writeColumn(jobKey, LAST_CONTACT_COLUMN, value || "", "heardBack", "last contact", writeOpts(opts, expect));
  }

  /**
   * Mark the response flag (column S) using the same enum as the drawer select
   * (schemas/pipeline-row.v1.json: Yes | No | Unknown). The Case's People row
   * is a three-state segmented control, so "No" and "Unknown" write as
   * themselves; every other value (including the legacy date-shaped payload
   * the drawer sends) still means "they replied".
   * @param {any} jobKey
   * @param {string} [value]
   */
  function replyFlag(value) {
    var raw = String(value == null ? "" : value).trim();
    return /^no$/i.test(raw) ? "No" : (/^unknown$/i.test(raw) ? "Unknown" : "Yes");
  }

  function writeReply(jobKey, value, opts, expect) {
    return writeColumn(jobKey, RESPONSE_COLUMN, replyFlag(value), "reply", "reply status", writeOpts(opts, expect));
  }

  /**
   * Write the contact name (column L) from the Case's People row.
   * @param {any} jobKey
   * @param {string} value
   */
  function writeContact(jobKey, value, opts, expect) {
    return writeColumn(jobKey, CONTACT_COLUMN, value || "", "contact", "contact", writeOpts(opts, expect));
  }

  /**
   * Write follow-up date (column P).
   * @param {any} jobKey
   * @param {string} value
   */
  function writeFollowup(jobKey, value, opts, expect) {
    return writeColumn(jobKey, FOLLOWUP_COLUMN, value || "", "followupAt", "follow-up date", writeOpts(opts, expect));
  }

  /**
   * Several People cells as ONE verified save, e.g. Today's "Done":
   * { heardBack: today, followupAt: in a week }. Each field still reports
   * its own jb:write:* result so per-field listeners keep working; each
   * echoes the same operation id.
   * @param {any} jobKey
   * @param {object} fields
   * @param {object} [opts] the drawn role's job ref, or { jobRef, opId, expect }
   * @param {object} [expect]
   */
  async function writeFields(jobKey, fields, opts, expect) {
    var o = writeOpts(opts, expect);
    var jobRef = o.jobRef;
    var each = { jobRef: jobRef, opId: o.opId };
    var set = {};
    var kinds = [];
    for (var key in fields) {
      if (!Object.prototype.hasOwnProperty.call(fields, key) || !FIELD_COLUMNS[key]) continue;
      var value = fields[key];
      set[FIELD_COLUMNS[key]] = key === "reply" ? replyFlag(value) : (value == null ? "" : String(value));
      kinds.push(key);
    }
    if (!kinds.length) return;
    var writer = verifiedWriter();
    if (!writer) {
      // Without the app's writer there is no single verified save: write
      // each cell the old way, in order.
      for (var k = 0; k < kinds.length; k++) {
        await writeColumn(jobKey, FIELD_COLUMNS[kinds[k]], set[FIELD_COLUMNS[kinds[k]]], kinds[k], FIELD_LABELS[kinds[k]], each);
      }
      return;
    }
    var result;
    try {
      result = await commitColumns(writer, jobKey, jobRef, set, expectColumns(o.expect));
    } catch (err) {
      result = { ok: false, message: (err && err.message) || String(err) };
    }
    if (result.legacy) {
      for (var j = 0; j < kinds.length; j++) {
        await writeColumn(jobKey, FIELD_COLUMNS[kinds[j]], set[FIELD_COLUMNS[kinds[j]]], kinds[j], FIELD_LABELS[kinds[j]], each);
      }
      return;
    }
    if (result.ok) {
      var now = liveKeyOf(jobKey, jobRef);
      var at = now == null ? jobKey : now;
      for (var n = 0; n < kinds.length; n++) emitResult("succeeded", tagged({ jobKey: at, kind: kinds[n] }, jobKey, o));
    } else {
      reportFailure(jobKey, kinds, result, "your changes", o);
    }
  }

  /**
   * Mark the role as Passed by writing the existing Status enum (column M).
   * The workshop emits `true`; `false` is intentionally a no-op because there
   * is no contract-safe previous stage to restore.
   * @param {any} jobKey
   * @param {boolean} value
   */
  function writePassed(jobKey, value, opts) {
    if (value !== true) return Promise.resolve();
    var o = writeOpts(opts);
    if (window.JBRoleWorkflow && window.JBRoleWorkflow.enabled()) {
      return moveStage({ jobKey: jobKey, toStage: "passed", jobRef: o.jobRef, opId: o.opId });
    }
    return writeColumn(jobKey, STATUS_COLUMN, "Passed", "passed", "passed status", o);
  }

  /**
   * Legacy letter autosave hook. Kept so older letter.js builds or tests that
   * still dispatch jb:letter:save do not accidentally overwrite dossier notes.
   * Cover-letter drafts are persisted by app.js into IndexedDB.
   * @param {{jobKey:any, draft:string}} payload
   */
  async function saveLetter(payload) {
    var detail = payload || {};
    var jobKey = detail.jobKey;
    emitResult("succeeded", { jobKey: jobKey, kind: "letter", persisted: false });
  }

  /**
   * Write dossier notes into the Notes (column O) cell for the given jobKey.
   * @param {{jobKey:any, body:string}} payload
   */
  async function saveRoleNote(payload) {
    var detail = payload || {};
    var jobKey = detail.jobKey;
    var body = (detail.body == null) ? "" : String(detail.body);
    var writer = verifiedWriter();
    if (writer) {
      var result;
      try {
        // The writer merges lines added in the Sheet since the load (A9).
        result = await commitColumns(writer, jobKey, detail.jobRef, { O: body }, null);
      } catch (err) {
        result = { ok: false, message: (err && err.message) || String(err) };
      }
      if (!result.legacy) {
        if (result.ok) {
          syncNotesToApp(jobKey, result.set && result.set.O != null ? result.set.O : body);
          emitResult("succeeded", { jobKey: jobKey, kind: "role:note" });
        } else {
          reportFailure(jobKey, ["role:note"], result, "notes");
        }
        return;
      }
    }
    try {
      var row = await resolveSheetRow(jobKey);
      var range = "Pipeline!" + NOTES_COLUMN + row;
      await sheetsValuesUpdate(range, [[body]]);
      syncNotesToApp(jobKey, body);
      emitResult("succeeded", { jobKey: jobKey, kind: "role:note" });
    } catch (err) {
      var msg = (err && err.message) || String(err);
      emitResult("failed", { jobKey: jobKey, kind: "role:note", error: msg });
      safeToast("Couldn't save notes: " + msg, "error");
    }
  }

  // ---------------------------------------------------------------------------
  // Wire up listeners
  // ---------------------------------------------------------------------------

  function onMoveEvent(e) {
    var payload = (e && e.detail) || {};
    // Fire-and-forget; per-event errors are surfaced as jb:write:failed.
    moveStage(payload);
  }

  function onLetterEvent(e) {
    var payload = (e && e.detail) || {};
    saveLetter(payload);
  }

  function onRoleNoteEvent(e) {
    var payload = (e && e.detail) || {};
    saveRoleNote(payload);
  }

  function onRoleWritebackEvent(e) {
    var detail = (e && e.detail) || {};
    var jobKey = detail.jobKey;
    var field = detail.field;
    var value = detail.value;
    var jobRef = detail.jobRef || null;
    if (isMissingKey(jobKey) && !jobRef) return;
    var opts = { jobRef: jobRef, opId: detail.opId, expect: detail.expect };
    if (!field && detail.fields && typeof detail.fields === "object") {
      return writeFields(jobKey, detail.fields, opts);
    }
    if (!field) return;
    switch (field) {
      case "stage": return writeStage(jobKey, value, opts);
      case "heardBack": return writeHeardBack(jobKey, value, opts);
      case "contact": return writeContact(jobKey, value, opts);
      case "reply": return writeReply(jobKey, value, opts);
      case "followupAt": return writeFollowup(jobKey, value, opts);
      case "passed": return writePassed(jobKey, value, opts);
      // Identity-field edits (masthead inputs) route to app.js editJobField,
      // which owns pipelineData + getSheetRow + the atomic value+Edit-Lock
      // updateMultipleCells batch + optimistic revert — none of which the
      // single-cell writeColumn path provides. Mirrors the syncStageToApp /
      // syncNotesToApp window.JobBored callback pattern.
      case "title":
      case "company":
      case "location":
      case "salary": {
        var jb = window.JobBored;
        if (jb && typeof jb.editJobField === "function") return jb.editJobField(jobKey, field, value);
        return;
      }
      default:
        try { console.warn("[writeback-bridge] unknown field", field); } catch (_) {}
    }
  }

  function install() {
    if (typeof document === "undefined" || !document.addEventListener) return;
    document.addEventListener("jb:pipeline:move", onMoveEvent);
    document.addEventListener("jb:letter:save", onLetterEvent);
    document.addEventListener("jb:role:note", onRoleNoteEvent);
    if (window && typeof window.addEventListener === "function") {
      window.addEventListener("jb:role:writeback", onRoleWritebackEvent);
    }
  }

  // ---------------------------------------------------------------------------
  // Public surface
  // ---------------------------------------------------------------------------

  ns.toast = toast;

  ns.writes = {
    __installed: true,
    /** Manual entry points for tests / programmatic callers. */
    moveStage: moveStage,
    saveLetter: saveLetter,
    saveRoleNote: saveRoleNote,
    writeStage: writeStage,
    writeHeardBack: writeHeardBack,
    writeContact: writeContact,
    writeReply: writeReply,
    writeFollowup: writeFollowup,
    writePassed: writePassed,
    writeFields: writeFields,
    /** Internals exposed for the self-test below. */
    _internal: {
      stageLabel: stageLabel,
      normalizeUrl: normalizeUrl,
      toSheetRowNumber: toSheetRowNumber,
      resolveSheetRow: resolveSheetRow,
      getUrlToRowMap: getUrlToRowMap,
      sheetsValuesUpdate: sheetsValuesUpdate,
      sheetsValuesGet: sheetsValuesGet,
      readJobLinkFromApp: readJobLinkFromApp,
      readJobLinkFromDom: readJobLinkFromDom,
      readSheetRowFromDom: readSheetRowFromDom,
      _resetCache: function () { rowIndexCache = null; rowIndexCacheAt = 0; },
      _columns: {
        STATUS_COLUMN: STATUS_COLUMN,
        NOTES_COLUMN: NOTES_COLUMN,
        FOLLOWUP_COLUMN: FOLLOWUP_COLUMN,
        LAST_CONTACT_COLUMN: LAST_CONTACT_COLUMN,
        RESPONSE_COLUMN: RESPONSE_COLUMN,
        LINK_COLUMN: LINK_COLUMN,
        CONTACT_COLUMN: CONTACT_COLUMN,
      },
      _stageLabels: STAGE_LABELS,
    },
  };

  install();

  // ---------------------------------------------------------------------------
  // Self-test (runs only when explicitly invoked, e.g. window.JobBoredFlowing
  // .writes._internal.selfTest()). Keeps file side-effect free at load.
  // ---------------------------------------------------------------------------
  ns.writes._internal.selfTest = function selfTest() {
    var failures = [];
    function eq(a, b, label) {
      if (a !== b) failures.push(label + ": expected " + JSON.stringify(b) + ", got " + JSON.stringify(a));
    }
    eq(stageLabel("applied"), "Applied", "stageLabel(applied)");
    eq(stageLabel("new"), "New", "stageLabel(new)");
    eq(stageLabel("Phone-Screen"), "Phone Screen", "stageLabel(Phone-Screen)");
    eq(stageLabel("offer"), "Offer", "stageLabel(offer)");
    eq(stageLabel("nope"), null, "stageLabel(nope)");
    eq(normalizeUrl("  HTTPS://Foo/Bar  "), "https://foo/bar", "normalizeUrl");
    eq(STATUS_COLUMN, "M", "STATUS_COLUMN");
    eq(NOTES_COLUMN, "O", "NOTES_COLUMN");
    eq(FOLLOWUP_COLUMN, "P", "FOLLOWUP_COLUMN");
    eq(LAST_CONTACT_COLUMN, "R", "LAST_CONTACT_COLUMN");
    eq(RESPONSE_COLUMN, "S", "RESPONSE_COLUMN");
    eq(CONTACT_COLUMN, "L", "CONTACT_COLUMN");
    if (failures.length) {
      try { console.error("[JobBoredFlowing.writes] self-test failures", failures); } catch (_) {}
      return { ok: false, failures: failures };
    }
    try { console.log("[JobBoredFlowing.writes] self-test ok"); } catch (_) {}
    return { ok: true };
  };
})();
