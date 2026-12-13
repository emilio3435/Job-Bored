/* ============================================================
   flowing-store.js — JobBored v2 flowing-page shared store
   ------------------------------------------------------------
   Owner:    Conductor (Phase 2 · flowing-page)
   Purpose:  One small surface that the pipeline / role / letter
             regions read from and write to. Holds the currently-
             open role jobKey, syncs to URL hash (#role=<key>),
             and dispatches CustomEvents on window so each region
             can re-render independently.

   Public surface:
     window.JobBoredFlowing.openRole = {
       get():    string | null
       set(key): void   // dispatches jb:role:opened, syncs hash
       clear():  void   // dispatches jb:role:closed, clears hash
     };
   Opening a role from none pushes one history entry, so the
   browser's Back closes it (popstate / hashchange).

   Events (window):
     jb:role:opened   detail: { jobKey }
     jb:role:closed   detail: {}

   Recently-opened (for empty-state shelf):
     window.JobBoredFlowing.recents = {
       list():   [{ jobKey, role, company, ts }]   // last 7d, newest first
       record(): { jobKey, role, company } => void
       clear():  void
     };

   The recents list is kept through owner-records.js (loaded
   first). Reads URL hash on load and fires jb:role:opened if a
   key is present.
   ============================================================ */

(function (root) {
  "use strict";

  var HASH_KEY = "role";
  var STORAGE_KEY = "jb-v2-flowing-recents";
  var RECENT_LIMIT = 12;
  var RECENT_TTL_MS = 7 * 24 * 60 * 60 * 1000;

  var state = {
    jobKey: null,
    identity: null,
  };

  function workflowIdentity(jobKey) {
    var wf = root.JBRoleWorkflow;
    var writer = root.JobBoredApp?.sheetsWrite;
    if (!wf?.enabled() || !writer?.getWorkflowSheetId || jobKey == null) return null;
    var roleId = wf.roleIdFor(jobKey);
    var sheetId = writer.getWorkflowSheetId();
    return roleId && sheetId ? { sheetId: sheetId, roleId: roleId } : null;
  }

  function indexForIdentity(identity) {
    var wf = root.JBRoleWorkflow;
    var writer = root.JobBoredApp?.sheetsWrite;
    if (!identity || !wf?.enabled() || writer?.getWorkflowSheetId() !== identity.sheetId) return null;
    var jobs = root.JobBored?.getPipelineJobs() || [];
    var indexes = [];
    jobs.forEach(function (job, i) {
      if ((!job._workflowSheetId || job._workflowSheetId === identity.sheetId) &&
          wf.roleIdFor(job) === identity.roleId) indexes.push(i);
    });
    return indexes.length === 1 ? String(indexes[0]) : null;
  }

  function readHashIdentity() {
    var value = parseHash(root.location?.hash).opportunity;
    if (!value) return null;
    try {
      var parsed = JSON.parse(value);
      if (typeof parsed.sheetId === "string" && typeof parsed.roleId === "string") return parsed;
    } catch (_) {}
    return null;
  }

  /* -------------------- hash helpers -------------------- */

  function parseHash(hash) {
    var raw = String(hash || "");
    if (!raw) return {};
    if (raw.charAt(0) === "#") raw = raw.slice(1);
    var out = {};
    raw.split("&").forEach(function (chunk) {
      if (!chunk) return;
      var eq = chunk.indexOf("=");
      var k = eq === -1 ? chunk : chunk.slice(0, eq);
      var v = eq === -1 ? "" : chunk.slice(eq + 1);
      try { v = decodeURIComponent(v); } catch (e) { /* */ }
      out[k] = v;
    });
    return out;
  }

  function serializeHash(parts) {
    var keys = Object.keys(parts);
    if (!keys.length) return "";
    var bits = [];
    keys.forEach(function (k) {
      var v = parts[k];
      if (v == null || v === "") return;
      bits.push(k + "=" + encodeURIComponent(v));
    });
    return bits.length ? "#" + bits.join("&") : "";
  }

  function readHashJobKey() {
    if (typeof root.location === "undefined") return null;
    var parts = parseHash(root.location.hash);
    var v = parts[HASH_KEY];
    // Tolerate legacy `#letter=<key>` so deep-links from older builds still open the role.
    if (!v && parts.letter) v = parts.letter;
    return v ? String(v) : null;
  }

  /* B15: opening a role from none pushes ONE history entry, so the browser's
     Back closes the role. Switching roles replaces that entry (no history
     spam per card click), and a close from the UI pops it with
     history.back(), so a later Back does not land on a dead duplicate. The
     entry's state carries HISTORY_MARKER set to this page load's token: a
     reload keeps history.state, and popping an entry an earlier load pushed
     would load the page again, so only this load's entries are popped. */
  var HISTORY_MARKER = "jbFlowingRole";
  var HISTORY_TOKEN = Date.now().toString(36) + "-" + Math.random().toString(36).slice(2);

  function markedState() {
    var st = {};
    st[HISTORY_MARKER] = HISTORY_TOKEN;
    return st;
  }

  function ownsHistoryEntry(hist) {
    try {
      var st = hist.state;
      return !!st && st[HISTORY_MARKER] === HISTORY_TOKEN;
    } catch (e) { return false; }
  }

  /* mode: "open" when a role opens from none (push), "close" when an open
     role closes (pop this load's entry); anything else, including a re-sync
     while a pop is still in flight, replaces. */
  function writeHashJobKey(jobKey, mode) {
    if (typeof root.location === "undefined") return;
    var parts = parseHash(root.location.hash);
    if (jobKey == null) {
      delete parts[HASH_KEY];
      delete parts.opportunity;
      delete parts.letter; // clean up legacy
    } else {
      parts[HASH_KEY] = jobKey;
      if (state.identity) parts.opportunity = JSON.stringify(state.identity);
      else delete parts.opportunity;
      delete parts.letter;
    }
    var next = serializeHash(parts);
    if (!next) next = "";
    var cur = String(root.location.hash || "");
    if (cur === next) return;
    var hist = root.history;
    if (typeof hist !== "undefined" && hist && typeof hist.replaceState === "function") {
      try {
        var owned = ownsHistoryEntry(hist);
        if (mode === "close" && owned && typeof hist.back === "function") {
          // The traversal's popstate / hashchange reach onHashChange, which
          // finds the store already closed.
          hist.back();
          return;
        }
        var url = root.location.pathname + root.location.search + next;
        if (mode === "open" && typeof hist.pushState === "function") {
          hist.pushState(markedState(), "", url);
        } else {
          hist.replaceState(owned && jobKey != null ? markedState() : null, "", url);
        }
        // History API does not fire hashchange; nothing else here listens.
        return;
      } catch (e) { /* fall through */ }
    }
    root.location.hash = next;
  }

  /* -------------------- events -------------------- */

  function dispatch(name, detail) {
    if (typeof root.CustomEvent !== "function") return;
    try {
      var ev = new root.CustomEvent(name, { detail: detail || {}, bubbles: true });
      root.dispatchEvent(ev);
      if (typeof document !== "undefined" && document.dispatchEvent) document.dispatchEvent(ev);
    } catch (e) { /* */ }
  }

  /* -------------------- recents -------------------- */

  /* The list names roles, so it belongs to the Google account that opened
     them (owner-records.js): kept across a reload, listed only while that
     account is signed in (WAVE8 section 2). */
  function readRecents() {
    try {
      var records = root.JobBoredOwner;
      var kept = records && root.localStorage ? records.read(STORAGE_KEY) : null;
      var parsed = kept && kept.recents;
      if (!Array.isArray(parsed)) return [];
      var now = Date.now();
      return parsed.filter(function (r) {
        return r && typeof r.jobKey === "string" && Number.isFinite(r.ts) && (now - r.ts) < RECENT_TTL_MS;
      });
    } catch (e) { return []; }
  }

  function writeRecents(list) {
    try {
      var records = root.JobBoredOwner;
      if (records && root.localStorage) records.write(STORAGE_KEY, { recents: list.slice(0, RECENT_LIMIT) });
    } catch (e) { /* */ }
  }

  function recordRecent(entry) {
    if (!entry || !entry.jobKey) return;
    var list = readRecents();
    var key = String(entry.jobKey);
    var identity = workflowIdentity(key);
    var without = list.filter(function (r) {
      if (identity) return r.identity?.sheetId !== identity.sheetId || r.identity?.roleId !== identity.roleId;
      return r.jobKey !== key;
    });
    without.unshift({
      jobKey: key,
      role: String(entry.role || ""),
      company: String(entry.company || ""),
      ts: Date.now(),
      ...(identity ? { identity: identity } : {}),
    });
    writeRecents(without);
  }

  function listRecents() {
    if (!root.JBRoleWorkflow?.enabled()) return readRecents();
    return readRecents().flatMap(function (recent) {
      // Old index-only recents cannot be trusted after the Sheet is reordered.
      var key = indexForIdentity(recent.identity);
      return key == null ? [] : [{ ...recent, jobKey: key }];
    });
  }

  function clearRecents() {
    try { if (root.localStorage) root.localStorage.removeItem(STORAGE_KEY); } catch (e) { /* */ }
  }

  /* -------------------- openRole API -------------------- */

  /* DS-08: a jobKey is the row's index in the loaded pipeline, so the meta
     comes from window.JobBored.getPipelineJobs(). Under body.jb-v2 there is
     no legacy .kanban-card to read; the card lookup stays only for a page
     without app.js (and the unit tests that stub one). */
  function lookupJobMetaFromRows(jobKey) {
    var api = root.JobBored;
    if (!api || typeof api.getPipelineJobs !== "function") return null;
    var idx = Number(jobKey);
    if (!Number.isInteger(idx) || idx < 0) return { role: "", company: "" };
    var job = null;
    try { job = (api.getPipelineJobs() || [])[idx] || null; } catch (_) { job = null; }
    return {
      role: job ? String(job.title || "").trim() : "",
      company: job ? String(job.company || "").trim() : "",
    };
  }

  function lookupJobMeta(jobKey) {
    if (!jobKey) return { role: "", company: "" };
    var fromRows = lookupJobMetaFromRows(jobKey);
    if (fromRows) return fromRows;
    if (typeof document === "undefined") return { role: "", company: "" };
    var card = document.querySelector('.kanban-card[data-stable-key="' + cssEscape(jobKey) + '"]');
    if (!card) return { role: "", company: "" };
    var t = card.querySelector(".kanban-card__title");
    var c = card.querySelector(".kanban-card__company");
    return {
      role: t ? (t.textContent || "").trim() : "",
      company: c ? (c.textContent || "").trim() : "",
    };
  }

  function cssEscape(s) {
    if (typeof CSS !== "undefined" && typeof CSS.escape === "function") return CSS.escape(s);
    return String(s).replace(/[^a-zA-Z0-9_-]/g, function (ch) {
      return "\\" + ch.charCodeAt(0).toString(16) + " ";
    });
  }

  function setOpen(jobKey) {
    var key = jobKey == null ? null : String(jobKey);
    var was = getOpen();
    if (key === was && (key != null || !state.identity)) {
      writeHashJobKey(key);
      return;
    }
    var mode = state.jobKey == null && !state.identity ? "open" : key == null ? "close" : null;
    state.jobKey = key;
    state.identity = workflowIdentity(key);
    writeHashJobKey(key, mode);
    if (key) {
      var meta = lookupJobMeta(key);
      recordRecent({ jobKey: key, role: meta.role, company: meta.company });
      dispatch("jb:role:opened", { jobKey: key });
    } else {
      dispatch("jb:role:closed", {});
    }
  }

  function clearOpen() {
    if (state.jobKey == null && !state.identity) {
      writeHashJobKey(null);
      return;
    }
    state.jobKey = null;
    state.identity = null;
    writeHashJobKey(null, "close");
    dispatch("jb:role:closed", {});
  }

  function getOpen() {
    if (state.identity) {
      var live = indexForIdentity(state.identity);
      if (live != null && live !== state.jobKey) {
        state.jobKey = live;
        writeHashJobKey(live);
      }
      return live;
    }
    // Upgrade index-only bookmarks when the current card is first available.
    var identity = workflowIdentity(state.jobKey);
    if (identity) {
      state.identity = identity;
      writeHashJobKey(state.jobKey);
    }
    return state.jobKey;
  }

  /* -------------------- init -------------------- */

  function onHashChange() {
    var hk = readHashJobKey();
    var identity = readHashIdentity();
    if (hk === state.jobKey && JSON.stringify(identity) === JSON.stringify(state.identity)) return;
    if (hk) {
      state.jobKey = hk;
      state.identity = identity;
      dispatch("jb:role:opened", { jobKey: getOpen() });
    } else if (state.jobKey != null || state.identity) {
      state.jobKey = null;
      state.identity = null;
      dispatch("jb:role:closed", {});
    }
  }

  function init() {
    var hk = readHashJobKey();
    if (hk) {
      state.jobKey = hk;
      state.identity = readHashIdentity();
      // Defer the dispatch until listeners are attached.
      var fire = function () { dispatch("jb:role:opened", { jobKey: getOpen() }); };
      if (document.readyState === "loading") {
        document.addEventListener("DOMContentLoaded", fire, { once: true });
      } else {
        // RAF allows other defer scripts to register listeners first.
        if (typeof root.requestAnimationFrame === "function") root.requestAnimationFrame(fire);
        else setTimeout(fire, 0);
      }
    }
    // Back / Forward over the entry setOpen pushed fires popstate, then
    // hashchange; onHashChange is a no-op for whichever arrives second.
    root.addEventListener("hashchange", onHashChange);
    root.addEventListener("popstate", onHashChange);
  }

  if (typeof document !== "undefined") init();

  /* -------------------- expose -------------------- */

  var ns = (root.JobBoredFlowing = root.JobBoredFlowing || {});
  ns.openRole = {
    get: getOpen,
    set: setOpen,
    clear: clearOpen,
    hasIdentity: function () { return !!state.identity; },
  };
  ns.recents = {
    list: listRecents,
    record: recordRecent,
    clear: clearRecents,
  };
  ns.lookupJobMeta = lookupJobMeta;

  /* -------------------- self-test (?jb-v2-debug=1) -------------------- */
  (function selfTest() {
    try {
      if (typeof root.location === "undefined") return;
      if ((root.location.search || "").indexOf("jb-v2-debug=1") === -1) return;
      var failures = [];
      // hash parse/serialize
      var p1 = parseHash("#role=abc&letter=xyz");
      if (p1.role !== "abc" || p1.letter !== "xyz") failures.push("parseHash");
      var s1 = serializeHash({ role: "a b", letter: "" });
      if (s1.indexOf("role=a%20b") === -1) failures.push("serializeHash");
      // recents
      clearRecents();
      recordRecent({ jobKey: "k1", role: "r", company: "c" });
      var r = readRecents();
      if (r.length !== 1 || r[0].jobKey !== "k1") failures.push("recents");
      clearRecents();
      // openRole set/clear
      var seen = [];
      var onOpen = function (e) { seen.push(["open", e && e.detail && e.detail.jobKey]); };
      var onClose = function () { seen.push(["close"]); };
      root.addEventListener("jb:role:opened", onOpen);
      root.addEventListener("jb:role:closed", onClose);
      setOpen("k2");
      clearOpen();
      root.removeEventListener("jb:role:opened", onOpen);
      root.removeEventListener("jb:role:closed", onClose);
      if (seen.length !== 2 || seen[0][1] !== "k2") failures.push("openRole-events");
      if (failures.length) {
        if (root.console && root.console.warn) root.console.warn("[flowing-store] self-test failed", failures);
      } else if (root.console && root.console.log) {
        root.console.log("[flowing-store] self-test pass");
      }
    } catch (e) { /* */ }
  })();
})(typeof window !== "undefined" ? window : this);
