/* ============================================================
   pipeline.js — JobBored v2 Pipeline (P2.C / Droid 2.C)
   ------------------------------------------------------------
   Renders the v2 horizontal sticker board into
     <section data-region="pipeline">.
   Reads the loaded rows through
     window.JobBoredDawn.data.getPipelineViewModel() (dawn-data.js).

   Activates only when document.body has class "jb-v2".
   - Does NOT mutate any DOM outside region:pipeline.
   - Does NOT write to the Sheet directly: stage moves go through
       window.JobBoredPipelineTransitionAdapter.move (the CustomEvent
       "jb:pipeline:move" { jobKey, fromStage, toStage } is the fallback
       when the adapter is absent).
     Optimistic DOM move; rolls back on "jb:write:failed".
   - Card click opens the role through window.JobBoredFlowing.openRole,
     which syncs location.hash to "#role=<jobKey>" (flowing-store.js).
   - Drag uses vanilla pointer events with setPointerCapture
     (no third-party DnD libraries).
   ============================================================ */

(function (root) {
  "use strict";

  var REGION_SELECTOR = '[data-region="pipeline"]';

  /* ── Canonical stage vocabulary ─────────────────────────────────────────
     Runtime source is window.JobBoredStages (stage-registry.js), which mirrors
     the status enum of schemas/pipeline-row.v1.json. STAGE_FALLBACK below is
     used only when that script is absent; tests/stage-registry-canonical.test.mjs
     pins it — and every other board's copy — to the schema.

     This board previously carried its own seven-stage list: Rejected and Passed
     did not exist at all (a card moved there simply disappeared) and Expired was
     relabelled "Dismissed", which is a different write entirely — see
     tests/closure-model-convergence.test.mjs. */
  var STAGE_FALLBACK = [
    ["new", "New"], ["researching", "Researching"], ["applied", "Applied"],
    ["phone-screen", "Phone Screen"], ["interviewing", "Interviewing"],
    ["offer", "Offer"], ["rejected", "Rejected"], ["passed", "Passed"],
    ["expired", "Expired"],
  ];

  /* Board-local display labels. The KEY is canonical; only the column heading
     differs, and only where the sheet label reads badly on a kanban. */
  var STAGE_DISPLAY_LABEL = {
    "new": "Discovered",
    "phone-screen": "Phone screen",
  };

  function stageRegistry() {
    return (root && root.JobBoredStages) || null;
  }

  var STAGES = (function () {
    var reg = stageRegistry();
    var pairs = reg
      ? reg.pairs()
      : STAGE_FALLBACK.map(function (p) { return { key: p[0], label: p[1] }; });
    return pairs.map(function (s) {
      return { key: s.key, label: STAGE_DISPLAY_LABEL[s.key] || s.label };
    });
  })();

  function roleWorkflow() {
    var workflow = root.JBRoleWorkflow;
    return workflow && workflow.enabled() ? workflow : null;
  }

  function boardStages() {
    if (!roleWorkflow()) return STAGES;
    return STAGES.slice(0, 2).concat({ key: "applying", label: "Applying" }, STAGES.slice(2));
  }

  var EMPTY_COPY = {
    "new":          "Newly discovered roles land here.",
    "researching":  "Drop a role here to start a thread.",
    "applying":     "Move a role here to write its documents and prepare its application.",
    "applied":      "Submitted apps land here.",
    "phone-screen": "Recruiter call? Park it here.",
    "interviewing": "Loops in flight live here.",
    "offer":        "Negotiate from here.",
    "rejected":     "Roles that passed on you rest here.",
    "passed":       "Roles you passed on rest here.",
    "expired":      "Postings that closed rest here for reference.",
  };

  /* UX01 C19 (mockup "The Pipeline view"): the six active stages are the
     board. Rejected, Passed and Expired rest in a "Closed" chip row under it;
     a chip opens its roles in place. */
  var CLOSED_STAGES = { rejected: true, passed: true, expired: true };

  function isClosedStage(stageKey) {
    return CLOSED_STAGES[stageKey] === true;
  }

  var SORT_DEFAULT = "urgency";
  /* UX01 C19 (TR-09): every stage that holds a role is open by default and
     more than one can be open at once; an empty stage rests as a 56 px rail.
     Only explicit open/close choices are remembered, per device. The old
     single-open key (jb_pipelineCollapsedColumns) is left behind on purpose:
     it stored a Researching-only layout for everyone. */
  var COLUMN_PREFS_STORAGE_KEY = "jb_pipelineColumns.v2";
  /* C19 (TR-08 / MP-09): below 760 px the board is a grouped list with a
     Board toggle; the choice is remembered per device. */
  var VIEW_STORAGE_KEY = "jb_pipelineView";
  /* B16: the list switch sits on --jb-bp-md (tokens-v2.css), the width the
     board sheets use; the literal is the fallback before the token loads. */
  var LIST_VIEW_BP_FALLBACK = "760px";
  var LIST_VIEW_QUERY = "(max-width: " + (function () {
    try {
      var cs = root.getComputedStyle && document.documentElement && root.getComputedStyle(document.documentElement);
      var v = cs && cs.getPropertyValue("--jb-bp-md");
      v = v ? String(v).trim() : "";
      return /^\d+px$/.test(v) ? v : LIST_VIEW_BP_FALLBACK;
    } catch (_) {
      return LIST_VIEW_BP_FALLBACK;
    }
  })() + ")";
  // Per-company visible cap (helpers live in company-cap.js so dawn/lattice/
  // app.js share the same rules). The local fallback below keeps pipeline.js
  // self-sufficient if the shared script ever fails to load.
  var capModule = (root.JobBoredCompanyCap && typeof root.JobBoredCompanyCap.capCardsByFit === "function")
    ? root.JobBoredCompanyCap
    : null;
  var COMPANY_VISIBLE_CAP = capModule ? capModule.CAP : 3;
  // B6: search re-renders once typing pauses (the legacy board waits 200 ms too).
  var SEARCH_DEBOUNCE_MS = 200;
  /* R5: the cap keeps one company from flooding the triage columns. A role
     in a later stage is a commitment, so those columns always show every
     role; a capped column offers Show all. */
  var CAPPED_STAGES = { "new": true, "researching": true };

  /* B3 (consumes SHEETS' jb:data:* events, spec §1b.10): loading
     {generation}, loaded {generation, rowCount}, failed {generation, status,
     message}; jb:data:load-failed is today's name for failed. An event from
     a generation older than the newest one seen is stale. */
  var dataLoad = { state: "unknown", generation: null };
  var LOAD_COPY = {
    loading: "Loading your pipeline…",
    failed: "Your pipeline didn't load. An empty board here does not mean you have no roles: retry from the banner above.",
  };

  var ric =
    typeof root.requestIdleCallback === "function"
      ? root.requestIdleCallback.bind(root)
      : function (cb) {
          return root.requestAnimationFrame
            ? root.requestAnimationFrame(function () { cb({ didTimeout: false, timeRemaining: function () { return 0; } }); })
            : setTimeout(cb, 16);
        };

  /* ----------------------------- utilities ----------------------------- */

  function escapeHtml(s) {
    if (s == null) return "";
    return String(s)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function getRegion() {
    return document.querySelector(REGION_SELECTOR);
  }

  function shouldRun() {
    return !!(document.body && document.body.classList && document.body.classList.contains("jb-v2"));
  }

  function safeVm() {
    var api = root.JobBoredDawn && root.JobBoredDawn.data;
    if (!api || typeof api.getPipelineViewModel !== "function") return null;
    try {
      return api.getPipelineViewModel();
    } catch (e) {
      if (typeof console !== "undefined" && console.warn) console.warn("[pipeline] getPipelineViewModel threw", e);
      return null;
    }
  }

  function fitColorVar(score) {
    if (score == null || !isFinite(score)) return "var(--jb-fit-low)";
    if (score >= 8) return "var(--jb-fit-high)";
    if (score >= 5) return "var(--jb-fit-mid)";
    return "var(--jb-fit-low)";
  }

  /* ----------------- application materials index -----------------
     Tiny per-session catalog: ask the local materials server which
     application slugs exist on disk, then per pipeline card look up
     whether the user has resume / cover letter drafts and whether
     any of those drafts have quality issues that need a repair pass.
     The materials server is local-only; if it's unreachable we just
     skip the badges silently. */

  // slug -> { documents: [...], quality: { documents: { [type]: { issues: [...] } } } | null }
  var materialsBySlug = Object.create(null);
  var materialsFetchPromise = null;
  var materialsFetchedAt = 0;
  // Refresh at most every 30s. The materials queue + dossier both
  // emit jb:materials:changed when state mutates, which forces a
  // refresh sooner than that cap.
  var MATERIALS_TTL_MS = 30 * 1000;

  /* E4: the JobBored API transport. Attaches the hosted token when
     hosted-api-auth.js is loaded; plain fetch otherwise. */
  function apiFetch(url, init) {
    var auth = root && root.JobBoredHostedApiAuth;
    if (auth && typeof auth.apiFetch === "function") return auth.apiFetch(url, init);
    return fetch(url, init);
  }

  function pipelineBaseUrl() {
    var helper = root.getJobPostingScrapeUrl;
    if (typeof helper === "function") {
      try {
        var url = helper();
        if (url) return String(url).replace(/\/+$/, "");
      } catch (_) { /* fall through */ }
    }
    var cfg = root.COMMAND_CENTER_CONFIG;
    var raw = cfg && cfg.jobPostingScrapeUrl;
    if (raw) return String(raw).trim().replace(/\/+$/, "");
    if (root.location) {
      var h = root.location.hostname;
      if (h === "localhost" || h === "127.0.0.1" || h === "[::1]" || h === "::1") {
        return "http://127.0.0.1:3847";
      }
    }
    return "";
  }

  function ensureMaterialsIndex(opts) {
    if (typeof fetch !== "function") return Promise.resolve(materialsBySlug);
    var force = !!(opts && opts.force);
    var fresh = (Date.now() - materialsFetchedAt) < MATERIALS_TTL_MS;
    if (!force && fresh && Object.keys(materialsBySlug).length >= 0 && materialsFetchPromise == null) {
      return Promise.resolve(materialsBySlug);
    }
    if (materialsFetchPromise) return materialsFetchPromise;
    var base = pipelineBaseUrl();
    if (!base) return Promise.resolve(materialsBySlug);
    materialsFetchPromise = apiFetch(base + "/api/applications", { credentials: "omit", cache: "no-store" })
      .then(function (res) { return res.ok ? res.json() : { applications: [] }; })
      .then(function (body) {
        var next = Object.create(null);
        var apps = (body && Array.isArray(body.applications)) ? body.applications : [];
        apps.forEach(function (app) {
          if (!app || typeof app.slug !== "string") return;
          next[app.slug] = {
            slug: app.slug,
            company: String(app.company || ""),
            title: String(app.title || ""),
            documents: Array.isArray(app.documents) ? app.documents : [],
            quality: app.quality || null,
          };
        });
        materialsBySlug = next;
        materialsFetchedAt = Date.now();
        return materialsBySlug;
      })
      .catch(function () { return materialsBySlug; })
      .then(function (out) { materialsFetchPromise = null; return out; });
    return materialsFetchPromise;
  }

  function materialsLookup(card, job) {
    var helpers = root.JobBoredRoleMaterials;
    if (!helpers || typeof helpers.pickApplication !== "function") return null;
    var apps = Object.keys(materialsBySlug).map(function (k) { return materialsBySlug[k]; });
    if (!apps.length) return null;
    var query = {
      company: String((job && job.company) || (card && card.company) || ""),
      role: String((job && job.title) || (card && card.role) || ""),
    };
    if (!query.company && !query.role) return null;
    return helpers.pickApplication(query, apps);
  }

  /* Reduce a manifest down to the two facts we care about on the
     collapsed card: which "presentable" documents are ready (resume
     and cover letter) and whether either of them needs a repair pass. */
  function materialsBadgeData(card, job) {
    var entry = materialsLookup(card, job);
    if (!entry) return null;
    var docs = entry.documents || [];
    var hasResume = false;
    var hasLetter = false;
    docs.forEach(function (d) {
      if (!d) return;
      if (d.type === "resume") hasResume = true;
      else if (d.type === "cover_letter") hasLetter = true;
    });
    var qualityDocs = entry.quality && entry.quality.documents ? entry.quality.documents : null;
    function needsRepair(type) {
      if (!qualityDocs) return false;
      var info = qualityDocs[type];
      var issues = info && Array.isArray(info.issues) ? info.issues : [];
      return issues.length > 0;
    }
    return {
      hasResume: hasResume,
      hasLetter: hasLetter,
      resumeNeedsRepair: hasResume && needsRepair("resume"),
      letterNeedsRepair: hasLetter && needsRepair("cover_letter"),
    };
  }

  /* TA-21: the role's sendable files, for the Applied dialog's "Sent with
     it" group (submission-flow.js). Reads the cached materials index only;
     never fetches. Labels carry the file date so a later phone screen can
     tell which version this company received. */
  var SENDABLE_DOCS = [
    { type: "resume", label: "Tailored resume" },
    { type: "cover_letter", label: "Cover letter" },
  ];

  function shortDate(iso) {
    var t = Date.parse(iso);
    if (isNaN(t)) return "";
    try {
      return new Date(t).toLocaleDateString("en-US", { month: "short", day: "numeric" });
    } catch (_) {
      return String(iso).slice(0, 10);
    }
  }

  function materialsFor(jobKey) {
    var job = getPipelineJobByKey(jobKey);
    if (!job) return [];
    var entry = materialsLookup(null, job);
    var docs = entry && Array.isArray(entry.documents) ? entry.documents : [];
    var out = [];
    SENDABLE_DOCS.forEach(function (def) {
      var doc = docs.filter(function (d) { return d && d.type === def.type; })[0];
      if (!doc || (doc.status && doc.status !== "ready")) return;
      var when = shortDate(doc.lastModifiedAt);
      out.push({ id: def.type, label: def.label + (when ? " (" + when + ")" : ""), checked: true });
    });
    return out;
  }

  root.JobBoredPipeline = root.JobBoredPipeline || {};
  root.JobBoredPipeline.materialsFor = materialsFor;

  // Tiny inline chips that show, at a glance, whether the user has
  // presentable application documents on file for this opportunity.
  // - "R"  = tailored resume is ready
  // - "CL" = cover letter is ready
  // A "!" overlay marks any document the materials quality audit
  // flagged for repair (needs a repair pass before sending).
  function materialsBadgesHtml(materials) {
    if (!materials || (!materials.hasResume && !materials.hasLetter)) return "";
    var parts = [];
    if (materials.hasResume) {
      var rState = materials.resumeNeedsRepair ? "repair" : "ready";
      var rLabel = materials.resumeNeedsRepair
        ? "Tailored resume on file — needs a repair pass"
        : "Tailored resume on file";
      parts.push(
        '<span class="pipe-sticker__doc-badge" data-doc="resume" data-state="' + rState + '" title="' + escapeHtml(rLabel) + '" aria-label="' + escapeHtml(rLabel) + '">R</span>'
      );
    }
    if (materials.hasLetter) {
      var lState = materials.letterNeedsRepair ? "repair" : "ready";
      var lLabel = materials.letterNeedsRepair
        ? "Cover letter on file — needs a repair pass"
        : "Cover letter on file";
      parts.push(
        '<span class="pipe-sticker__doc-badge" data-doc="cover_letter" data-state="' + lState + '" title="' + escapeHtml(lLabel) + '" aria-label="' + escapeHtml(lLabel) + '">CL</span>'
      );
    }
    return '<span class="pipe-sticker__docs" aria-label="Application materials">' + parts.join("") + '</span>';
  }

  /* Applied-age badge: lightly surfaces how long ago an Applied role was
     submitted, colored worse the longer it's been (fresh/aging/stale/cold).
     Returns '' unless the role is in the Applied stage with a parseable date. */
  function appliedAgeBadgeHtml(job) {
    if (!job) return "";
    if (String(job.status || "").toLowerCase().indexOf("applied") === -1) return "";
    var t = Date.parse(job.appliedDate);
    if (isNaN(t)) return "";
    var days = Math.floor((Date.now() - t) / 86400000);
    if (days < 0) days = 0;
    var bucket = days <= 6 ? "fresh" : days <= 13 ? "aging" : days <= 29 ? "stale" : "cold";
    var rel = days === 0 ? "today" : days + "d";
    var dateLabel;
    try { dateLabel = new Date(t).toLocaleDateString(); } catch (e) { dateLabel = String(job.appliedDate); }
    var title = "Applied " + dateLabel + (days === 0 ? " (today)" : " (" + days + " days ago)");
    return '<span class="jb-applied-age" data-age="' + bucket + '" title="' + escapeHtml(title) + '">Applied ' + escapeHtml(rel) + '</span>';
  }

  function urgencyWeight(card) {
    // Higher = more urgent. Flag bias + fit fallback.
    var f = card.flag;
    var base = 0;
    if (f === "prep")      base = 90;
    else if (f === "scheduled") base = 80;
    else if (f === "stale") base = 70;
    else if (f === "reply") base = 60;
    else if (f === "offer") base = 100;
    var fit = (card.fitScore == null) ? 0 : card.fitScore;
    return base + fit;
  }

  function cardDateFoundMs(card) {
    var raw = card && card.foundAt;
    if (!raw) return -Infinity;
    var ms = Date.parse(String(raw));
    return Number.isFinite(ms) ? ms : -Infinity;
  }

  function cardRowIndex(card) {
    var n = Number(card && card.index);
    return Number.isFinite(n) ? n : -Infinity;
  }

  // Local fallback — the same R18 normalization as company-cap.js.
  var LEGAL_SUFFIX = /\s+(?:inc|incorporated|llc|llp|lp|ltd|limited|corp|corporation|co|company|gmbh|plc|ag|sa|bv|nv|pty|pte)$/;

  function companyKey(card) {
    if (capModule) return capModule.companyKey(card);
    var base = String((card && card.company) || "")
      .toLowerCase()
      .replace(/[.,]/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    var key = base;
    while (LEGAL_SUFFIX.test(key)) key = key.replace(LEGAL_SUFFIX, "");
    return key || base;
  }

  function fitScoreOf(card) {
    if (capModule) return capModule.fitScoreOf(card);
    return card && card.fitScore == null ? -Infinity : card.fitScore;
  }

  function capCardsByFit(cards, shouldPin) {
    if (capModule) return capModule.capCardsByFit(cards, shouldPin);
    // Local fallback — kept in sync with company-cap.js for resilience.
    var byCompany = Object.create(null);
    cards.forEach(function (card, idx) {
      var k = companyKey(card);
      if (!k) return;
      if (!byCompany[k]) byCompany[k] = [];
      byCompany[k].push({ card: card, idx: idx });
    });
    var keepIdx = Object.create(null);
    cards.forEach(function (card, idx) {
      if (!companyKey(card)) keepIdx[idx] = true;
      if (typeof shouldPin === "function" && shouldPin(card, idx)) keepIdx[idx] = true;
    });
    Object.keys(byCompany).forEach(function (k) {
      var list = byCompany[k];
      var unpinned = list.filter(function (entry) { return !keepIdx[entry.idx]; });
      var pinnedCount = list.length - unpinned.length;
      var remainingSlots = Math.max(0, COMPANY_VISIBLE_CAP - pinnedCount);
      if (unpinned.length <= remainingSlots) {
        unpinned.forEach(function (entry) { keepIdx[entry.idx] = true; });
        return;
      }
      var sorted = unpinned.slice().sort(function (a, b) {
        var diff = fitScoreOf(b.card) - fitScoreOf(a.card);
        if (diff !== 0) return diff;
        return a.idx - b.idx;
      });
      sorted.slice(0, remainingSlots).forEach(function (entry) {
        keepIdx[entry.idx] = true;
      });
    });
    return cards.filter(function (_card, idx) { return !!keepIdx[idx]; });
  }

  function sortCards(cards, mode) {
    var copy = cards.slice();
    if (mode === "fit") {
      copy.sort(function (a, b) {
        var av = fitScoreOf(a);
        var bv = fitScoreOf(b);
        if (av !== bv) return bv - av;
        return 0;
      });
    } else if (mode === "newest") {
      copy.sort(function (a, b) {
        var ad = cardDateFoundMs(a);
        var bd = cardDateFoundMs(b);
        if (ad !== bd) return bd - ad;
        var ai = cardRowIndex(a);
        var bi = cardRowIndex(b);
        if (ai !== bi) return bi - ai;
        return 0;
      });
    } else {
      // urgency (default)
      copy.sort(function (a, b) { return urgencyWeight(b) - urgencyWeight(a); });
    }
    return copy;
  }

  function stageLabel(stageKey) {
    var stages = boardStages();
    for (var i = 0; i < stages.length; i++) {
      if (stages[i].key === stageKey) return stages[i].label;
    }
    return "column";
  }

  function columnVarName(stageKey) {
    return "--pipe-col-" + stageKey;
  }

  function readStorage(key) {
    try {
      return root.localStorage ? root.localStorage.getItem(key) : null;
    } catch (_) {
      return null;
    }
  }

  function writeStorage(key, value) {
    try {
      if (!root.localStorage) return;
      if (value == null) root.localStorage.removeItem(key);
      else root.localStorage.setItem(key, value);
    } catch (_) {
      /* Layout choices are a browser preference; ignore storage failures. */
    }
  }

  function loadColumnPrefs() {
    var next = {};
    try {
      var parsed = JSON.parse(readStorage(COLUMN_PREFS_STORAGE_KEY) || "{}");
      boardStages().forEach(function (s) {
        var v = parsed && parsed[s.key];
        if (v === "open" || v === "closed") next[s.key] = v;
      });
    } catch (_) {
      /* fall through to defaults */
    }
    return next;
  }

  function saveColumnPrefs(state) {
    writeStorage(COLUMN_PREFS_STORAGE_KEY, JSON.stringify(state.colPrefs || {}));
  }

  function prefersListView() {
    try {
      return !!(root.matchMedia && root.matchMedia(LIST_VIEW_QUERY).matches);
    } catch (_) {
      return false;
    }
  }

  function resolveView(state) {
    var stored = state && state.viewChoice;
    if (stored === "board" || stored === "list") return stored;
    return prefersListView() ? "list" : "board";
  }

  // How long a freshly-moved card stays pinned in its destination column,
  // regardless of fit rank. Long enough to outlive upstream renders triggered
  // by the move; short enough that the cap eventually normalizes.
  var RECENTLY_MOVED_TTL_MS = 30000;

  function initialState() {
    var stored = readStorage(VIEW_STORAGE_KEY);
    return {
      sort: SORT_DEFAULT,
      colPrefs: loadColumnPrefs(),
      counts: {},
      viewChoice: stored === "board" || stored === "list" ? stored : "",
      filters: readPipelineFilters(),
      focusedStage: "",
      selectedJobKey: "",
      search: "",
      recentlyMovedJobKey: "",
      recentlyMovedAt: 0,
    };
  }

  function ensureStateShape(state) {
    if (!state.colPrefs) state.colPrefs = loadColumnPrefs();
    if (!state.counts) state.counts = {};
    if (state.viewChoice == null) state.viewChoice = "";
    state.filters = readPipelineFilters(state.filters);
    state.focusedStage = state.focusedStage || "";
    state.selectedJobKey = state.selectedJobKey || "";
    state.search = state.search || "";
    state.recentlyMovedJobKey = state.recentlyMovedJobKey || "";
    state.recentlyMovedAt = state.recentlyMovedAt || 0;
    return state;
  }

  function isRecentlyMoved(state, jobKey) {
    if (!state || !state.recentlyMovedJobKey) return false;
    if (String(jobKey) !== state.recentlyMovedJobKey) return false;
    return (Date.now() - state.recentlyMovedAt) < RECENTLY_MOVED_TTL_MS;
  }

  function normalizePipelineFilters(raw) {
    raw = raw || {};
    return {
      favoritesOnly: !!raw.favoritesOnly,
      showDismissed: !!raw.showDismissed,
    };
  }

  function readPipelineFilters(fallback) {
    var api = root.JobBored;
    if (api && typeof api.getPipelineViewFilters === "function") {
      try {
        return normalizePipelineFilters(api.getPipelineViewFilters());
      } catch (_) {
        /* Fall through to the local fallback. */
      }
    }
    return normalizePipelineFilters(fallback);
  }

  function writePipelineFilter(state, filterName, value) {
    var next = {};
    next[filterName] = !!value;
    var api = root.JobBored;
    if (api && typeof api.setPipelineViewFilters === "function") {
      try {
        state.filters = normalizePipelineFilters(api.setPipelineViewFilters(next));
        return true;
      } catch (_) {
        /* Fall through to local state so the control remains responsive. */
      }
    }
    state.filters = normalizePipelineFilters(state.filters);
    state.filters[filterName] = !!value;
    return false;
  }

  function getPipelineJobByKey(jobKey) {
    var api = root.JobBored;
    if (!api || typeof api.getPipelineJobs !== "function") return null;
    var idx = Number(jobKey);
    if (!Number.isInteger(idx) || idx < 0) return null;
    try {
      var jobs = api.getPipelineJobs() || [];
      return jobs[idx] || null;
    } catch (_) {
      return null;
    }
  }

  function jobRefForCard(jobKey) {
    var writer = root.JobBoredApp && root.JobBoredApp.sheetsWrite;
    return writer && typeof writer.jobRefAt === "function" ? writer.jobRefAt(Number(jobKey)) : null;
  }

  function liveKeyForCard(jobKey, ref) {
    var writer = root.JobBoredApp && root.JobBoredApp.sheetsWrite;
    if (!ref || !writer || typeof writer.indexOfJobRef !== "function") return jobKey;
    var index = writer.indexOfJobRef(ref);
    return index < 0 ? null : index;
  }

  function togglePipelineFavorite(jobKey) {
    var api = root.JobBored;
    if (api && typeof api.toggleFavorite === "function") {
      try {
        return api.toggleFavorite(jobKey);
      } catch (_) {
        return null;
      }
    }
    if (typeof root.toggleFavorite === "function") {
      try {
        return root.toggleFavorite(jobKey);
      } catch (_) {
        return null;
      }
    }
    return null;
  }

  function setCardFavoriteState(region, jobKey, favorite) {
    var key = String(jobKey);
    var cardSelector = '.pipe-sticker[data-stable-key="' + cssEscape(key) + '"]';
    var btnSelector = '[data-card-action="toggle-favorite"][data-key="' + cssEscape(key) + '"]';
    var label = favorite ? "Unfavorite" : "Favorite";
    var cards = region.querySelectorAll(cardSelector);
    cards.forEach(function (card) {
      card.classList.toggle("pipe-sticker--favorited", !!favorite);
      card.setAttribute("data-favorite", favorite ? "true" : "false");
    });
    var buttons = region.querySelectorAll(btnSelector);
    // B11: the name stays put; aria-pressed (and the visual tooltip) flip.
    buttons.forEach(function (btn) {
      btn.setAttribute("aria-pressed", favorite ? "true" : "false");
      btn.setAttribute("title", label);
      var mark = btn.querySelector(".pipe-sticker__favorite-mark");
      if (mark) mark.textContent = favorite ? "★" : "☆";
    });
  }

  /** The title button opens the dossier but is also where people grab a card. */
  function isCardOpenTarget(target) {
    return !!(target && target.closest && target.closest('[data-card-action="open"]'));
  }

  function isInteractiveTarget(target) {
    return !!(target && target.closest && target.closest("button, a, input, select, textarea, [data-card-action]"));
  }

  function setFilterChipState(region, state) {
    var filters = readPipelineFilters(state && state.filters);
    if (state) state.filters = filters;
    var fav = region.querySelector('.pipe-tool__chip[data-filter="favorites"]');
    if (fav) fav.setAttribute("aria-pressed", filters.favoritesOnly ? "true" : "false");
    var dismissed = region.querySelector('.pipe-tool__chip[data-filter="dismissed"]');
    if (dismissed) dismissed.setAttribute("aria-pressed", filters.showDismissed ? "true" : "false");
  }

  function setSearchInputState(region, state) {
    var input = region.querySelector("[data-pipeline-search]");
    if (input && input.value !== (state.search || "")) input.value = state.search || "";
  }

  /** Open unless the person closed it, or it holds no role and they never
   *  opened it. The selected card's column is always open. */
  function isCollapsed(state, stageKey) {
    if (!state) return false;
    var pref = state.colPrefs && state.colPrefs[stageKey];
    if (pref === "open") return false;
    if (state.selectedStage && state.selectedStage === stageKey && state.selectedJobKey) return false;
    if (pref === "closed") return true;
    if (isClosedStage(stageKey)) return true;
    if (stageKey === "applying" && roleWorkflow()) return false;
    var count = state.counts ? state.counts[stageKey] : undefined;
    return count === 0;
  }

  function applyColumnTrack(region, state, stageKey) {
    if (isClosedStage(stageKey)) return;
    var board = region.querySelector(".pipe-board");
    if (!board) return;
    board.style.setProperty(
      columnVarName(stageKey),
      isCollapsed(state, stageKey) ? "var(--pipe-col-collapsed)" : "var(--pipe-col-open)",
    );
  }

  function applyColumnCollapsed(region, state, stageKey) {
    applyBoardFocus(region, state);
    var col = region.querySelector('.pipe-col[data-stage="' + cssEscape(stageKey) + '"]');
    if (!col) return;
    var collapsed = isCollapsed(state, stageKey);
    var focused = !!(state && state.focusedStage === stageKey && !collapsed);
    var label = stageLabel(stageKey);
    var body = col.querySelector('[data-stage-body="' + cssEscape(stageKey) + '"]');
    var btn = col.querySelector('.pipe-col__toggle[data-stage-toggle="' + cssEscape(stageKey) + '"]');
    col.setAttribute("data-collapsed", collapsed ? "true" : "false");
    col.setAttribute("data-focused", focused ? "true" : "false");
    if (body) {
      if (collapsed) body.setAttribute("aria-hidden", "true");
      else body.removeAttribute("aria-hidden");
    }
    if (btn) {
      btn.setAttribute("aria-expanded", collapsed ? "false" : "true");
      if (isClosedStage(stageKey)) {
        var n = state && state.counts ? Number(state.counts[stageKey] || 0) : 0;
        btn.setAttribute("aria-label", label + ", " + n + (n === 1 ? " role" : " roles") +
          (collapsed ? " (show)" : " (hide)"));
        btn.removeAttribute("title");
      } else {
        btn.setAttribute("aria-label", (collapsed ? "Expand " : "Collapse ") + label);
        btn.setAttribute("title", (collapsed ? "Expand " : "Collapse ") + label);
      }
    }
    applyColumnTrack(region, state, stageKey);
  }

  /** A column chevron flips only its own column; other open stages stay open. */
  function toggleColumn(region, state, stageKey) {
    if (!stageKey) return;
    state.colPrefs = state.colPrefs || {};
    var collapsed = isCollapsed(state, stageKey);
    state.colPrefs[stageKey] = collapsed ? "open" : "closed";
    if (!collapsed && state.selectedStage === stageKey) {
      state.selectedJobKey = "";
      state.selectedStage = "";
      state.focusedStage = "";
    }
    saveColumnPrefs(state);
    rerender(region, state);
  }

  function applyCollapsedState(region, state) {
    applyBoardFocus(region, state);
    boardStages().forEach(function (s) { applyColumnCollapsed(region, state, s.key); });
  }

  function applyBoardFocus(region, state) {
    var board = region.querySelector(".pipe-board");
    if (!board) return;
    if (state && state.focusedStage) board.setAttribute("data-focus-stage", state.focusedStage);
    else board.removeAttribute("data-focus-stage");
  }

  /** Select a card; its column opens, and every other open column stays open. */
  function focusColumnForCard(region, state, stageKey, jobKey) {
    if (!stageKey || jobKey == null || String(jobKey) === "") return;
    state.focusedStage = stageKey;
    state.selectedStage = stageKey;
    state.selectedJobKey = String(jobKey);
    state.selectedJobRef = roleWorkflow() ? jobRefForCard(jobKey) : null;
    rerender(region, state);
  }

  function applySelectedCardState(region, state) {
    var selectedKey = state && state.selectedJobKey ? String(state.selectedJobKey) : "";
    var cards = region.querySelectorAll(".pipe-sticker[data-stable-key]");
    cards.forEach(function (card) {
      var isSelected = selectedKey && card.getAttribute("data-stable-key") === selectedKey;
      card.setAttribute("data-selected", isSelected ? "true" : "false");
      card.setAttribute("data-expanded", isSelected ? "true" : "false");
      if (isSelected) card.setAttribute("aria-current", "true");
      else card.removeAttribute("aria-current");
    });
  }

  function cardSearchText(card) {
    var job = getPipelineJobByKey(card.jobKey) || {};
    return [
      card.role,
      card.company,
      card.note,
      card.salary,
      job.title,
      job.company,
      job.location,
      job.tags,
      job.notes,
      job.source,
      job.status,
      job.link,
    ].map(function (part) {
      return part == null ? "" : String(part);
    }).join(" ").toLowerCase();
  }

  function filterCardsBySearch(cards, state) {
    var q = String((state && state.search) || "").trim().toLowerCase();
    if (!q) return cards;
    var terms = q.split(/\s+/).filter(Boolean);
    if (!terms.length) return cards;
    return cards.filter(function (card) {
      var haystack = cardSearchText(card);
      return terms.every(function (term) { return haystack.indexOf(term) >= 0; });
    });
  }

  function hasActiveSearch(state) {
    return !!String((state && state.search) || "").trim();
  }

  function isHttpUrl(value) {
    var api = root.JobBored;
    if (api && typeof api.isParseableJobUrl === "function") {
      try {
        return !!api.isParseableJobUrl(value);
      } catch (_) {
        /* Fall through to local validation. */
      }
    }
    try {
      var parsed = new root.URL(String(value || "").trim());
      return parsed.protocol === "http:" || parsed.protocol === "https:";
    } catch (_) {
      return false;
    }
  }

  function getUrlModalEls(region) {
    var modal = region.querySelector("[data-pipeline-url-modal]");
    return {
      modal: modal,
      form: region.querySelector("[data-pipeline-url-form]"),
      input: region.querySelector("[data-pipeline-url-input]"),
      error: region.querySelector("[data-pipeline-url-error]"),
      progress: region.querySelector("[data-pipeline-url-progress]"),
      progressBar: region.querySelector("[data-pipeline-url-progress-bar]"),
      progressLabel: region.querySelector("[data-pipeline-url-progress-label]"),
      submit: region.querySelector("[data-pipeline-url-submit]"),
      submitLabel: region.querySelector("[data-pipeline-url-submit-label]"),
      cancel: region.querySelector("[data-pipeline-url-cancel]"),
      close: region.querySelector("[data-pipeline-url-close]"),
    };
  }

  function setUrlModalError(region, message) {
    var els = getUrlModalEls(region);
    if (!els.error) return;
    if (!message) {
      els.error.hidden = true;
      els.error.textContent = "";
      return;
    }
    els.error.hidden = false;
    els.error.textContent = message;
    // FD-22: an error ends the attempt; a spinner still turning under it lies.
    if (els.progress) els.progress.hidden = true;
  }

  function setUrlModalProgress(region, update) {
    var els = getUrlModalEls(region);
    if (!els.progress) return;
    var pct = Math.max(0, Math.min(100, Number(update && update.progress) || 0));
    var label = String((update && update.label) || "Working...");
    els.progress.hidden = false;
    if (els.progressBar) els.progressBar.style.width = pct + "%";
    if (els.progressLabel) els.progressLabel.textContent = label;
    if (els.modal && update && update.step) els.modal.setAttribute("data-progress-step", update.step);
  }

  function setUrlModalBusy(region, busy) {
    var els = getUrlModalEls(region);
    if (!els.modal) return;
    els.modal.setAttribute("data-busy", busy ? "true" : "false");
    if (els.form) els.form.setAttribute("aria-busy", busy ? "true" : "false");
    if (els.input) els.input.disabled = !!busy;
    if (els.submit) els.submit.disabled = !!busy;
    if (els.cancel) els.cancel.disabled = !!busy;
    if (els.close) els.close.disabled = !!busy;
    if (els.submitLabel) els.submitLabel.textContent = busy ? "Adding..." : "Add to Pipeline";
  }

  function resetUrlModal(region, prefill) {
    var els = getUrlModalEls(region);
    if (!els.modal) return;
    setUrlModalBusy(region, false);
    setUrlModalError(region, "");
    if (els.input) els.input.value = prefill || "";
    if (els.progress) els.progress.hidden = true;
    if (els.progressBar) els.progressBar.style.width = "0%";
    if (els.progressLabel) els.progressLabel.textContent = "Ready";
    els.modal.setAttribute("data-progress-step", "idle");
  }

  function openJobUrlModal(region, prefill) {
    var els = getUrlModalEls(region);
    if (!els.modal) return;
    resetUrlModal(region, prefill);
    els.modal.hidden = false;
    document.body.classList.add("pipe-url-modal-open");
    /* B4: a real dialog. Focus moves to the URL field, the page behind goes
       inert, Escape closes it, and focus returns to whatever opened it (often
       the top bar's Add job, which clicks this board's button). */
    var A11y = root.JobBoredA11y;
    if (A11y && A11y.dialog && typeof A11y.dialog.open === "function") {
      if (!region.__pipeUrlDialog) {
        region.__pipeUrlDialog = A11y.dialog.open(els.modal, {
          initialFocus: els.input,
          onClose: function (reason) {
            region.__pipeUrlDialog = null;
            if (reason === "escape") closeJobUrlModal(region);
          },
        });
      }
      return;
    }
    setTimeout(function () {
      if (els.input) els.input.focus();
    }, 0);
  }

  /** Release the URL dialog: lifts the inert background and returns focus. */
  function releaseUrlDialog(region) {
    var dialog = region.__pipeUrlDialog;
    region.__pipeUrlDialog = null;
    if (dialog) dialog.close();
  }

  function closeJobUrlModal(region) {
    var els = getUrlModalEls(region);
    if (!els.modal) return;
    // Force-clear busy first so the modal can always be restored to
    // hidden. Bailing while busy used to leave the fixed/inset:0/z:80
    // backdrop in place after any stuck ingest, which then blanketed
    // the whole board and ate every click — including the favorite
    // stars on both Pipeline and Lattice (Lattice shares the layout).
    setUrlModalBusy(region, false);
    releaseUrlDialog(region);
    els.modal.hidden = true;
    document.body.classList.remove("pipe-url-modal-open");
    setUrlModalError(region, "");
  }

  function ingestErrorMessage(err) {
    if (err && err.discoveryVerificationResult) {
      var result = err.discoveryVerificationResult;
      var detail = result.detail && result.detail !== result.message ? " " + result.detail : "";
      return (result.message || "Could not reach the ingest worker.") + detail;
    }
    var message = String((err && err.message) || "");
    if (message === "invalid_url") return "Paste a valid http(s) job posting URL.";
    if (message === "missing_discovery_webhook") return "No ingest worker is connected. Add it manually, or connect a discovery worker.";
    if (message === "invalid_endpoint") return "The discovery webhook URL is not valid. Check Settings and try again.";
    if (message === "timeout") return "The worker took too long. Try again in a minute.";
    if (/network|fetch|failed/i.test(message)) return "Could not reach the ingest worker. Check your discovery setup and try again.";
    return message || "Could not add this URL. Try again.";
  }

  /* UX01 C5 (FD-01): open the manual-entry modal through the lane-D API,
     window.JobBoredIngest.openManual (ingest-url-flow.js), falling back to the
     older app-level hook. Returns true when a manual form actually opened. */
  function openManualEntry(prefill) {
    var ingest = root.JobBoredIngest;
    if (ingest && typeof ingest.openManual === "function") {
      try {
        return ingest.openManual(prefill) !== false;
      } catch (_) {
        /* fall through */
      }
    }
    var api = root.JobBored;
    if (api && typeof api.openIngestManualFallback === "function" && prefill && prefill.url) {
      api.openIngestManualFallback(prefill.url, { message: prefill.message });
      return true;
    }
    return false;
  }

  /* C5 (FD-01, FR-04): the one sentence a stranger sees when a link can't be
     read, whatever the cause. The transport detail (CORS, tunnels, endpoint
     URLs) stays in the console; the manual form is the way forward. */
  var UNREADABLE_LINK_COPY =
    "We couldn't read that page from here. Fill in the rest and it goes straight to your Sheet.";

  /** Worker-side failures: the posting is fine, the worker is not reachable. */
  function isWorkerFailure(err) {
    if (!err) return false;
    if (err.discoveryVerificationResult) return true;
    var message = String(err.message || "");
    return message === "missing_discovery_webhook" ||
      message === "invalid_endpoint" ||
      message === "timeout" ||
      /network|fetch|failed/i.test(message);
  }

  function shouldOfferIngestManualFallback(data) {
    var reason = data && data.reason;
    return reason === "blocked_aggregator" ||
      reason === "scrape_failed" ||
      reason === "low_quality_extraction";
  }

  async function submitJobUrlModal(region) {
    var els = getUrlModalEls(region);
    var input = els.input;
    var api = root.JobBored;
    if (!input) return;
    var url = String(input.value || "").trim();
    setUrlModalError(region, "");
    if (!url) {
      setUrlModalError(region, "Paste the job posting URL first.");
      input.focus();
      return;
    }
    if (!isHttpUrl(url)) {
      setUrlModalError(region, "Paste a valid http(s) job posting URL.");
      input.focus();
      if (typeof input.select === "function") input.select();
      return;
    }
    if (!api || typeof api.ingestJobUrl !== "function") {
      setUrlModalError(region, "URL ingest is not ready. Refresh the page and try again.");
      return;
    }

    setUrlModalBusy(region, true);
    setUrlModalProgress(region, { progress: 6, label: "Preparing the URL", step: "worker" });
    try {
      var data = await api.ingestJobUrl(url, {
        onProgress: function (update) {
          setUrlModalProgress(region, update || {});
        },
      });
      if (data && data.ok === false && data.reason !== "duplicate") {
        setUrlModalBusy(region, false);
        var reasonCopy = data.hint || data.message || "The worker could not add this URL.";
        if (shouldOfferIngestManualFallback(data) &&
            openManualEntry({ url: url, tone: "warn", message: UNREADABLE_LINK_COPY })) {
          closeJobUrlModal(region);
          return;
        }
        setUrlModalError(region, reasonCopy + " You can add it manually instead.");
        return;
      }
      setUrlModalProgress(region, { progress: 100, label: "Added to Pipeline", step: "done" });
      setTimeout(function () {
        setUrlModalBusy(region, false);
        closeJobUrlModal(region);
        if (root.JobBoredPipeline && typeof root.JobBoredPipeline.scheduleRender === "function") {
          root.JobBoredPipeline.scheduleRender();
        }
      }, 650);
    } catch (err) {
      setUrlModalBusy(region, false);
      if (typeof console !== "undefined" && console.info) {
        console.info("[pipeline] URL ingest failed; opening manual entry:", ingestErrorMessage(err));
      }
      /* FD-01: a stranger with no worker used to meet a dead end here. The
         role is still worth saving, so open the manual form with the URL in
         it; that path appends the row straight to the Sheet. */
      if (isWorkerFailure(err) && openManualEntry({
        url: url,
        direct: true,
        tone: "warn",
        message: UNREADABLE_LINK_COPY,
      })) {
        closeJobUrlModal(region);
        return;
      }
      setUrlModalError(region, ingestErrorMessage(err));
    }
  }

  /* ----------------------------- DOM builders -------------------------- */

  function workflowCardHtml(job, stage, key) {
    var workflow = roleWorkflow();
    if (!workflow || !job) return "";
    var role = workflow.getRole(job);
    var local = workflow.statusFor(job);
    var draft = role && role.jobs && role.jobs.draft;
    var research = role && role.jobs && role.jobs.research;
    var dossier = role && role.dossier;
    var label = "";
    if (role?.receipt?.status === "recording-pending") label = "Submitted · recording pending";
    else if (local.uncertain) label = "Checking Sheet write";
    else if (local.error) label = local.error;
    else if (local.queued && local.offline) label = "Queued · resumes when the local API returns";
    else if (local.pendingType === "draft" || ["queued", "running"].includes(draft?.status)) label = "Drafting";
    else if (!role?.packet && draft?.status === "failed") label = "Documents need attention";
    else if (stage === "applying") {
      var applyingStatus = role?.applying?.status;
      label = applyingStatus === "ready-for-review" ? "Ready for review"
        : applyingStatus === "waiting-for-draft" ? "Waiting for draft" : "Preparing application";
    }
    else if (role?.packet) label = "Ready for review";
    else if (["blocked", "failed"].includes(research?.status)) label = "Dossier needs attention";
    else if (dossier) label = "Dossier ready";
    else if (local.queued || ["queued", "running"].includes(research?.status)) label = "Building dossier";
    var draftable = ["researching", "applying"].includes(stage) && !local.offline &&
      dossier?.status === "ready" &&
      !role?.packet && !["queued", "running"].includes(draft?.status) && local.pendingType !== "draft";
    if (!label && !draftable) return "";
    return '<div class="pipe-sticker__workflow">' +
      (label ? '<span>' + escapeHtml(label) + '</span>' : '') +
      (draftable ? '<button type="button" data-card-action="start-draft" data-key="' + escapeHtml(key) + '">Create résumé and cover letter</button>' : '') +
      '</div>';
  }

  /** Everything a sticker card renders from, plus a signature of it. Two
   *  renders with the same signature draw the same card, so renderCards can
   *  keep the node it already has (B6). */
  function stickerParts(card, opts) {
    opts = opts || {};
    var stageKey = opts.stage || "researching";
    var selected = !!opts.selected;
    var cardKey = card.jobKey == null ? "" : String(card.jobKey);
    var fit = card.fitScore;
    var fitNum = (fit == null) ? null : Number(fit);
    var fitPct = (fitNum == null) ? 0 : Math.max(0, Math.min(100, Math.round(fitNum * 10)));
    var fitColor = fitColorVar(fitNum);
    var job = getPipelineJobByKey(card.jobKey);
    var isFavorite = !!(job && job.favorite);
    var note = card.note ? String(card.note) : (job && job.notes ? String(job.notes) : "");
    var salary = card.salary ? String(card.salary) : (job && job.salary ? String(job.salary) : "");
    var location = job && job.location ? String(job.location) : "";
    var source = job && job.source ? String(job.source) : "";
    var tags = job && job.tags ? String(job.tags).split(/[,;|]/).map(function (t) { return t.trim(); }).filter(Boolean).slice(0, 3) : [];
    var flag = card.flag || "";
    var hasMeta = !!(location || source || tags.length);
    /* TR-16: one readable "mode · place · pay" line (two lines at most) for
       a resting card. The source and tag chips stay in .pipe-sticker__detail
       for the selected card. */
    var metaLine = cardMetaLine(job, salary);
    /* A Discovered card is for triage: it shows up to two tag chips at rest
       with a "+N" for the rest, keeps the fact line when selected, and has no
       recruiter Next action yet. */
    var isNew = stageKey === "new";
    var chips = isNew ? cardChips(job, 2) : null;
    if (isNew) hasMeta = chips.shown.length > 0;
    /* Discovered triage aids: the posting's summary (column AD), a short
       "why it matched", and Keep / Skip. All text is escaped. */
    var summary = isNew ? cardSummary(job) : "";
    var moveBusy = isNew && isMoveInFlight(cardKey, jobRefForCard(cardKey));
    var whyLine = isNew ? cardWhyLine(job) : "";
    var materials = materialsBadgeData(card, job);

    /* AX-13 / TR-23: the article is no longer a role=button wrapping eleven
       buttons. The role title is the real "Open dossier" button; the article
       keeps data-stable-key and its drag + click-anywhere behaviour. */
    var who = (card.role || "Untitled role") + (card.company ? " at " + card.company : "");
    var openLabel = "Open dossier: " + who;
    /* B11: every card control names the role it acts on, and the favorite
       toggle keeps one name while aria-pressed carries its state. */
    var editLabel = "Edit role details: " + who;
    var favoriteLabel = "Favorite: " + who;

    var appliedAgeHtml = appliedAgeBadgeHtml(job);
    var html = [
      flag
        ? '<span class="pipe-sticker__flag" data-flag="' + escapeHtml(flag) + '">' + escapeHtml(flag) + '</span>'
        : '',
      '<header class="pipe-sticker__head">',
      '  <span class="pipe-sticker__id">',
      '    <span class="pipe-sticker__co-row">',
      '      <span class="pipe-sticker__co">' + escapeHtml(card.company || "—") + '</span>',
      materialsBadgesHtml(materials),
      '    </span>',
      '    <button type="button" class="pipe-sticker__open" data-card-action="open"',
      '            data-key="' + escapeHtml(cardKey) + '" aria-label="' + escapeHtml(openLabel) + '">',
      '      <span class="pipe-sticker__role">' + escapeHtml(card.role || "Untitled role") + '</span>',
      '    </button>',
      '  </span>',
      '  <button type="button" class="pipe-sticker__edit" data-card-action="edit-open"',
      '          data-key="' + escapeHtml(cardKey) + '"',
      '          aria-label="' + escapeHtml(editLabel) + '" title="Edit role details">',
      '    <svg viewBox="0 0 24 24" width="14" height="14" focusable="false" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round">',
      '      <path d="M12 20h9"></path>',
      '      <path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4z"></path>',
      '    </svg>',
      '  </button>',
      '  <button type="button" class="pipe-sticker__favorite" data-card-action="toggle-favorite"',
      '          data-key="' + escapeHtml(cardKey) + '"',
      '          aria-label="' + escapeHtml(favoriteLabel) + '"',
      '          aria-pressed="' + (isFavorite ? "true" : "false") + '"',
      '          title="' + (isFavorite ? "Unfavorite" : "Favorite") + '">',
      '    <span class="pipe-sticker__favorite-mark" aria-hidden="true">' + (isFavorite ? "★" : "☆") + '</span>',
      '  </button>',
      '  <span class="pipe-sticker__fit" role="img" aria-label="Fit ' + (fitNum == null ? "unknown" : fitNum + " of 10") + '">',
      '    <svg viewBox="0 0 36 36" width="36" height="36" focusable="false" aria-hidden="true">',
      '      <circle class="pipe-sticker__fit-track" cx="18" cy="18" r="15.5" pathLength="100"></circle>',
      '      <circle class="pipe-sticker__fit-fill" cx="18" cy="18" r="15.5" pathLength="100"',
      '              style="stroke:' + fitColor + '; stroke-dasharray:' + fitPct + ' 100;"></circle>',
      '    </svg>',
      '    <span class="pipe-sticker__fit-num">' + (fitNum == null ? "—" : escapeHtml(String(fitNum))) + '</span>',
      '  </span>',
      '</header>',
      workflowCardHtml(job, stageKey, cardKey),
      metaLine
        ? '<p class="pipe-sticker__meta">' + escapeHtml(metaLine) + '</p>'
        : '',
      summary
        ? '<p class="pipe-sticker__summary">' + escapeHtml(summary) + '</p>'
        : '',
      whyLine
        ? '<p class="pipe-sticker__why"><span class="jb-a11y-visually-hidden">Why it matched: </span>' + escapeHtml(whyLine) + '</p>'
        : '',
      hasMeta && isNew
        ? '<div class="pipe-sticker__detail">' + chipsHtml(chips) + '</div>'
        : hasMeta
        ? '<div class="pipe-sticker__detail">' +
            (location ? '<span>' + escapeHtml(location) + '</span>' : '') +
            (source ? '<span>' + escapeHtml(source) + '</span>' : '') +
            tags.map(function (tag) { return '<span>' + escapeHtml(tag) + '</span>'; }).join("") +
          '</div>'
        : '',
      ((salary && !isNew) || note || appliedAgeHtml) ? '<footer class="pipe-sticker__foot">' +
        (salary && !isNew ? '<span class="pipe-sticker__salary jb-data">' + escapeHtml(salary) + '</span>' : '') +
        (note ? '<span class="pipe-sticker__note">' + escapeHtml(note) + '</span>' : '') +
        appliedAgeHtml +
        '</footer>' : '',
      isNew ? triageHtml(cardKey, who, moveBusy) : '',
    ].join("");
    var recruiter = {
      jobKey: card.jobKey,
      contact: job && job.contact,
      lastHeardFrom: job && job.lastHeardFrom,
      replied: job && job.responseFlag,
      followUpDate: job && job.followUpDate,
    };
    return {
      stageKey: stageKey,
      selected: selected,
      cardKey: cardKey,
      isFavorite: isFavorite,
      flag: flag,
      moveBusy: moveBusy,
      html: html,
      recruiter: recruiter,
      sig: [stageKey, isFavorite ? "1" : "0", flag, html, JSON.stringify(recruiter), roleWorkflow()?.roleIdFor(job)].join("\u0001"),
    };
  }

  /** Build a single sticker card element for a stage column. opts.parts
   *  reuses parts renderCards already computed for the signature check. */
  function StickerCard(card, opts) {
    var parts = (opts && opts.parts) || stickerParts(card, opts);
    var selected = parts.selected;
    var el = document.createElement("article");
    el.className = "pipe-sticker" + (parts.isFavorite ? " pipe-sticker--favorited" : "");
    el.setAttribute("data-stable-key", parts.cardKey);
    el.__pipeJobRef = jobRefForCard(parts.cardKey);
    el.setAttribute("data-stage", parts.stageKey);
    el.setAttribute("data-favorite", parts.isFavorite ? "true" : "false");
    el.setAttribute("data-selected", selected ? "true" : "false");
    el.setAttribute("data-expanded", selected ? "true" : "false");
    if (selected) el.setAttribute("aria-current", "true");
    if (parts.flag) el.setAttribute("data-flag", parts.flag);
    if (parts.moveBusy) el.setAttribute("data-triage-pending", "true");
    el.innerHTML = parts.html;

    /* P0-D hand-off: the compact recruiter strip. Feature-detected — the
       board renders exactly as before when recruiter-strip.js is not in the
       page. Appended after the innerHTML assignment so the strip's own nodes
       survive it. */
    if (parts.stageKey !== "new" && root.JobBoredRecruiterStrip &&
        typeof root.JobBoredRecruiterStrip.renderCompact === "function") {
      var recruiterMount = document.createElement("div");
      recruiterMount.className = "pipe-sticker__recruiter-mount";
      root.JobBoredRecruiterStrip.renderCompact(recruiterMount, parts.recruiter);
      el.appendChild(recruiterMount);
    }

    attachStageMenu(el, card, parts.stageKey);
    el.__pipeSig = parts.sig;

    return el;
  }

  /* MOBILE-01 (P0-F hand-off, re-hosted): the explicit, labelled, >=44px
     "Move to stage" control for people who cannot drag.

     T0 attached this primitive in lattice.js. F2-A makes lattice the losing
     renderer — it unmounts and never paints — so attaching it there would leave
     the app's only keyboard/touch stage-move path rendered nowhere at all. It
     belongs on the board that actually paints.

     The primitive never writes: commitMove is injected and routes through
     JobBoredPipelineTransitionAdapter, the same choke point the drag path uses,
     so a menu move and a drag move cannot diverge. Unlike a drag there is no
     optimistic DOM shuffle — nothing is under the user's finger to keep in
     place — so the card settles when jb:write:succeeded triggers a re-render,
     and a refused move leaves the board telling the truth about where the row
     is. Feature-detected: with jb-a11y.js absent the card renders as before. */
  function attachStageMenu(el, card, stageKey) {
    var A11y = root.JobBoredA11y;
    if (!A11y || !A11y.stageMenu || typeof A11y.stageMenu.attach !== "function") return;
    A11y.stageMenu.attach(el, {
      stages: boardStages().filter(function (s) {
        return s.key !== "applying" || stageKey === "new" || stageKey === "researching" || stageKey === "applying";
      }).map(function (s) { return { key: s.key, label: s.label }; }),
      current: stageKey,
      jobKey: card.jobKey == null ? "" : String(card.jobKey),
      // STEP C: at 430px and below the menu opens as a bottom sheet (read at
      // open time, so a rotated phone gets the right one).
      sheet: function () {
        return !!(root.matchMedia && root.matchMedia("(max-width: 430px)").matches);
      },
      onOpenChange: function (open) { if (!open && roleWorkflow()) scheduleRender(); },
      commitMove: function (jobKey, toStage, fromStage) {
        if (!toStage || toStage === fromStage) return Promise.resolve(false);
        return Promise.resolve(
          emitBoardMove({ jobKey: jobKey, jobRef: el.__pipeJobRef, fromStage: fromStage, toStage: toStage })
        ).then(function (result) {
          // ok:false means the adapter dispatched jb:write:failed and wrote
          // nothing; the menu must revert its label rather than claim the move.
          // AX-03: a cancelled Applied dialog is not a failure and not a move.
          if (result && result.cancelled) return "cancelled";
          return !(result && result.ok === false);
        }, function () { return false; });
      },
    });
  }

  var WORK_MODE_LABEL = { remote: "Remote", hybrid: "Hybrid", onsite: "On-site" };
  var WORK_MODE_IN_TEXT = {
    remote: /\b(remote|remote-first|distributed|work from home|wfh|anywhere)\b/i,
    hybrid: /\bhybrid\b/i,
    onsite: /\b(on[\s-]?site|in[\s-]?office|office-based)\b/i,
  };

  /** "Remote" / "Hybrid" / "On-site" from the row's Work Mode (column Z),
   *  or "" when it is unknown or the location already says it. */
  function workModeLabel(job) {
    var mode = job && job.workMode ? String(job.workMode).trim().toLowerCase() : "";
    var label = Object.prototype.hasOwnProperty.call(WORK_MODE_LABEL, mode) ? WORK_MODE_LABEL[mode] : "";
    if (!label) return "";
    var location = job && job.location ? String(job.location) : "";
    return WORK_MODE_IN_TEXT[mode].test(location) ? "" : label;
  }

  /** The resting card's one fact line: work mode · place · pay. */
  function cardMetaLine(job, salary) {
    var location = job && job.location ? String(job.location).trim() : "";
    return [workModeLabel(job), location, salary ? String(salary).trim() : ""]
      .filter(Boolean).join(" · ");
  }

  /** Discovered cards show at most `max` chips (tags first, then the board
   *  source) and fold the rest into a "+N" count, so chips never overflow. */
  function cardChips(job, max) {
    var seen = new Set();
    var tags = job && job.tags ? String(job.tags).split(/[,;|]/) : [];
    var all = tags.concat(job && job.source ? [String(job.source)] : [])
      .map(function (t) { return String(t).trim(); })
      .filter(function (t) {
        var k = t.toLowerCase();
        if (!t || seen.has(k)) return false;
        seen.add(k);
        return true;
      });
    return { shown: all.slice(0, max), hidden: all.slice(max) };
  }

  function chipsHtml(chips) {
    var more = chips.hidden.length;
    return chips.shown.map(function (c) { return '<span>' + escapeHtml(c) + '</span>'; }).join("") +
      (more
        ? '<span class="pipe-sticker__chip-more" data-card-action="chip-more" role="button" tabindex="0" aria-expanded="false"' +
            ' data-more-chips="' + escapeHtml(JSON.stringify(chips.hidden)) + '"' +
            ' title="' + escapeHtml(chips.hidden.join(", ")) + '">+' + more +
            '<span class="jb-a11y-visually-hidden"> more: ' + escapeHtml(chips.hidden.join(", ")) + '</span></span>'
        : '');
  }

  /** The posting's one-line summary (Sheet column AD, read by header only),
   *  as plain text. Empty when the row has none. */
  function cardSummary(job) {
    return job && job.summary ? String(job.summary).replace(/\s+/g, " ").trim() : "";
  }

  var WHY_MAX = 70;

  /** The scorer's explicit matches: the "Matches: a · b · c." section of
   *  Fit Assessment (K), read up to "Concerns:" or "Application:" so a term
   *  with its own full stops ("U.S. federal contracts") survives. Tags and
   *  the work mode are not matches (tags can be posting metadata); they
   *  already show as chips and in the fact line. "No matches:" is not a
   *  Matches section. */
  function whyTerms(job) {
    var fit = job && job.fitAssessment ? String(job.fitAssessment) : "";
    var m = /(?<![Nn]o\s)\bMatches:\s*([\s\S]*?)\s*(?=\b(?:Concerns|Application):|$)/.exec(fit);
    if (!m) return [];
    var seen = new Set();
    return m[1].replace(/\.\s*$/, "").split(/\s+·\s+/)
      .map(function (t) { return String(t).replace(/\s+/g, " ").trim(); })
      .filter(function (t) {
        var k = t.toLowerCase();
        if (!t || seen.has(k)) return false;
        seen.add(k);
        return true;
      });
  }

  /** "Fit 8 · matches React, TypeScript": why a Discovered role is here,
   *  from the scorer's own matches on the row (no model call). "" when the
   *  row names no matches; the fit ring already shows a bare score. */
  function cardWhyLine(job) {
    var terms = whyTerms(job);
    if (!terms.length) return "";
    var score = job && job.fitScore != null && job.fitScore !== "" ? Number(job.fitScore) : NaN;
    var fitPart = Number.isFinite(score) ? "Fit " + score : "";
    var compose = function (n) {
      return [fitPart, "matches " + terms.slice(0, n).join(", ")].filter(Boolean).join(" · ");
    };
    for (var n = Math.min(3, terms.length); n >= 1; n--) {
      if (compose(n).length <= WHY_MAX) return compose(n);
    }
    var cut = Array.from(compose(1)).slice(0, WHY_MAX - 1).join("").replace(/[\s,·]+$/, "");
    return cut + "…";
  }

  /* One-tap triage on a Discovered card: Keep moves the role to the next
     stage the board uses (Researching); Skip to Passed, the stage "Let it
     go" and the stage menu already write. Both go through emitBoardMove, the
     same adapter the stage menu and a drag use, so the adapter's own toast
     carries Undo and jb:write:succeeded fires exactly as for any move. */
  var TRIAGE_TO = { keep: "researching", skip: "passed" };

  function triageHtml(cardKey, who, busy) {
    var off = busy ? " disabled" : "";
    return '<div class="pipe-sticker__triage" role="group" aria-label="' + escapeHtml("Triage: " + who) + '">' +
      '<button type="button" class="jb-btn jb-btn--secondary jb-btn--sm" data-card-action="triage-keep"' +
      ' data-key="' + escapeHtml(cardKey) + '" aria-keyshortcuts="K"' +
      ' aria-label="' + escapeHtml("Keep: " + who) + '" title="Keep (K): move to Researching"' + off + '>Keep</button>' +
      '<button type="button" class="jb-btn jb-btn--ghost jb-btn--sm" data-card-action="triage-skip"' +
      ' data-key="' + escapeHtml(cardKey) + '" aria-keyshortcuts="X"' +
      ' aria-label="' + escapeHtml("Skip: " + who) + '" title="Skip (X): move to Passed"' + off + '>Skip</button>' +
      '</div>';
  }

  root.JobBoredPipeline = root.JobBoredPipeline || {};
  root.JobBoredPipeline.cardMetaLine = cardMetaLine;
  root.JobBoredPipeline.cardChips = cardChips;
  root.JobBoredPipeline.cardSummary = cardSummary;
  root.JobBoredPipeline.cardWhyLine = cardWhyLine;

  /* PAINT P: an empty column is a small .jb-empty — a sleepy bean over its
     one-line next step. Same <p class="pipe-col__empty"> contract. */
  function emptyPlaceholderHtml(stageKey) {
    return '<p class="pipe-col__empty jb-empty">' +
      '<jb-bean class="jb-empty__bean" mood="sleepy" size="sm" decorative></jb-bean>' +
      '<span class="jb-empty__body">' + escapeHtml(EMPTY_COPY[stageKey] || "Drop a role here.") + '</span></p>';
  }

  /* #181 follow-up 1: the "+N" chip is a real control. Tap or Enter opens a
     small list of the chips it hid; Escape and an outside tap close it. The
     list is appended to the card (not the chip), so the chip's own text and
     the .pipe-sticker__detail > span contract stay as they were. */
  function chipPopId(card) {
    return "pipe-chip-pop-" + String(card.getAttribute("data-stable-key") || "card").replace(/[^A-Za-z0-9_-]/g, "_");
  }

  function closeChipPops(region) {
    var open = region.querySelectorAll('.pipe-sticker__chip-more[aria-expanded="true"]');
    var last = null;
    for (var i = 0; i < open.length; i++) {
      var chip = open[i];
      chip.setAttribute("aria-expanded", "false");
      var card = chip.closest(".pipe-sticker");
      var pop = card && card.querySelector(".pipe-sticker__chip-pop");
      if (pop) pop.hidden = true;
      last = chip;
    }
    return last;
  }

  function openChipPop(region, chip) {
    var card = chip.closest(".pipe-sticker");
    if (!card) return;
    closeChipPops(region);
    var items = [];
    try { items = JSON.parse(chip.getAttribute("data-more-chips") || "[]"); } catch (_) { items = []; }
    var pop = card.querySelector(".pipe-sticker__chip-pop");
    if (!pop) {
      pop = document.createElement("div");
      pop.className = "pipe-sticker__chip-pop";
      pop.setAttribute("role", "group");
      pop.setAttribute("aria-label", "More tags");
      card.appendChild(pop);
    }
    pop.setAttribute("id", chipPopId(card));
    pop.innerHTML = items.map(function (t) { return '<span>' + escapeHtml(String(t)) + '</span>'; }).join("");
    if (pop.style && typeof pop.style.setProperty === "function") {
      var top = (Number(chip.offsetTop) || 0) + (Number(chip.offsetHeight) || 0) + 6;
      if (top > 6) pop.style.setProperty("--pipe-chip-pop-top", top + "px");
    }
    pop.hidden = false;
    chip.setAttribute("aria-controls", pop.getAttribute("id"));
    chip.setAttribute("aria-expanded", "true");
  }

  function inChipPop(el) {
    return !!(el && el.closest && (el.closest(".pipe-sticker__chip-more") || el.closest(".pipe-sticker__chip-pop")));
  }

  function toggleChipPop(region, chip) {
    if (chip.getAttribute("aria-expanded") === "true") closeChipPops(region);
    else openChipPop(region, chip);
  }

  /* Stage stamp: the card that just changed stage lands with a short stamp
     (pipeline.css data-stage-stamp). Reduced motion gets none. */
  function prefersReducedMotion() {
    try {
      return !!(root.matchMedia && root.matchMedia("(prefers-reduced-motion: reduce)").matches);
    } catch (_) {
      return false;
    }
  }

  function stampCard(card) {
    if (!card || prefersReducedMotion()) return;
    card.removeAttribute("data-stage-stamp");
    card.setAttribute("data-stage-stamp", "true");
    if (card.__pipeStampTimer) clearTimeout(card.__pipeStampTimer);
    card.__pipeStampTimer = setTimeout(function () {
      card.removeAttribute("data-stage-stamp");
      card.__pipeStampTimer = null;
    }, 700);
  }

  function applyStageStamp(region) {
    var stamp = region.__pipeStamp;
    if (!stamp) return;
    if (Date.now() > stamp.until) { region.__pipeStamp = null; return; }
    var card = region.querySelector('.pipe-sticker[data-stable-key="' + cssEscape(stamp.key) + '"]');
    if (!card || (stamp.toStage && card.getAttribute("data-stage") !== stamp.toStage)) return;
    region.__pipeStamp = null;
    stampCard(card);
  }

  /** R5: the cap's note is a Show all / Show fewer toggle for its column.
   *  The column's existing toggle node is reused so focus survives renders. */
  function hiddenToggle(body, stageKey, hidden, expanded) {
    var label = hidden
      .map(function (entry) { return "+" + entry.hidden + " from " + entry.company; })
      .join(" · ");
    var el = body.querySelector("[data-show-all]");
    if (!el) {
      el = document.createElement("button");
      el.setAttribute("type", "button");
      el.className = "pipe-col__hidden";
      el.setAttribute("data-show-all", stageKey);
      el.setAttribute("aria-controls", "pipe-col-body-" + stageKey);
    }
    el.setAttribute("aria-expanded", expanded ? "true" : "false");
    el.setAttribute("title", "Up to " + COMPANY_VISIBLE_CAP + " roles per company show here, so one company can’t dominate this column.");
    el.textContent = expanded ? "Show fewer" : "Show all (" + label + " hidden)";
    return el;
  }

  function buildToolbar(state) {
    var sortChips = ["urgency", "fit", "newest"].map(function (mode) {
      var label = mode === "urgency" ? "Urgency" : mode === "fit" ? "Fit" : "Newest";
      var pressed = state.sort === mode ? "true" : "false";
      return '<button type="button" class="pipe-tool__chip" data-sort="' + mode + '" aria-pressed="' + pressed + '">' + label + '</button>';
    }).join("");
    var filters = readPipelineFilters(state.filters);
    state.filters = filters;
    var filterChips = [
      { key: "favorites", label: "★ Favorites", pressed: filters.favoritesOnly },
      { key: "dismissed", label: "Dismissed", pressed: filters.showDismissed },
    ].map(function (filter) {
      return '<button type="button" class="pipe-tool__chip pipe-tool__chip--filter" data-filter="' + filter.key + '" aria-pressed="' + (filter.pressed ? "true" : "false") + '">' + filter.label + '</button>';
    }).join("");
    return [
      '<div class="pipe-toolbar" role="toolbar" aria-label="Pipeline tools">',
      '  <div class="pipe-tool__groups">',
      '    <label class="pipe-tool__search">',
      '      <span class="pipe-tool__label">Search</span>',
      '      <input type="search" class="pipe-tool__search-input" data-pipeline-search',
      '             value="' + escapeHtml(state.search || "") + '"',
      '             placeholder="Search roles, companies, tags..."',
      '             autocomplete="off" spellcheck="false" aria-label="Search kanban roles">',
      '    </label>',
      '    <div class="pipe-tool__chips" role="group" aria-label="Sort">',
      '      <span class="pipe-tool__label">Sort</span>',
              sortChips,
      '    </div>',
      '    <div class="pipe-tool__chips pipe-tool__chips--filters" role="group" aria-label="Pipeline filters">',
      '      <span class="pipe-tool__label">Filters</span>',
              filterChips,
      '    </div>',
      '  </div>',
      '  <div class="pipe-tool__actions">',
      '    <div class="pipe-tool__density" data-jb-host="density"></div>',
      '    <div class="pipe-tool__view" role="group" aria-label="Pipeline layout">',
      '      <button type="button" class="pipe-tool__chip pipe-tool__chip--view" data-pipeline-view="board" aria-pressed="' + (resolveView(state) === "board" ? "true" : "false") + '">Board</button>',
      '      <button type="button" class="pipe-tool__chip pipe-tool__chip--view" data-pipeline-view="list" aria-pressed="' + (resolveView(state) === "list" ? "true" : "false") + '">List</button>',
      '    </div>',
      '    <button type="button" class="pipe-tool__btn pipe-tool__btn--url" data-action="add-job-url"',
      '            aria-label="Add a job opportunity by pasting its posting URL">',
      '      + Add job from URL',
      '    </button>',
      '  </div>',
      '</div>',
    ].join("");
  }

  function buildJobUrlModal() {
    return [
      '<div class="pipe-url-modal" data-pipeline-url-modal hidden role="dialog" aria-modal="true"',
      '     aria-labelledby="pipeUrlModalTitle" aria-describedby="pipeUrlModalCopy" data-busy="false" data-progress-step="idle">',
      '  <div class="pipe-url-modal__panel">',
      '    <header class="pipe-url-modal__head">',
      '      <h3 class="pipe-url-modal__title" id="pipeUrlModalTitle">Paste a job posting URL</h3>',
      '      <button type="button" class="pipe-url-modal__close" data-pipeline-url-close aria-label="Close add job modal">',
      '        <span aria-hidden="true">&times;</span>',
      '      </button>',
      '    </header>',
      '    <p class="pipe-url-modal__copy" id="pipeUrlModalCopy">',
      '      Paste the posting you found online. JobBored adds it to your Pipeline and reads the page with your AI provider when it can. No worker? Add it manually instead.',
      '    </p>',
      '    <form class="pipe-url-modal__form" data-pipeline-url-form autocomplete="off" novalidate>',
      '      <label class="pipe-url-modal__label" for="pipeUrlModalInput">Job URL</label>',
      '      <input id="pipeUrlModalInput" class="pipe-url-modal__input" data-pipeline-url-input type="url"',
      '             placeholder="https://boards.greenhouse.io/company/jobs/123"',
      '             inputmode="url" spellcheck="false" autocomplete="off">',
      '      <p class="pipe-url-modal__error" data-pipeline-url-error role="alert" hidden></p>',
      '      <div class="pipe-url-modal__progress" data-pipeline-url-progress hidden aria-live="polite">',
      '        <div class="pipe-url-modal__progress-row">',
      '          <span data-pipeline-url-progress-label>Ready</span>',
      '          <span class="pipe-url-modal__spinner" aria-hidden="true"></span>',
      '        </div>',
      '        <div class="pipe-url-modal__track" aria-hidden="true">',
      '          <span class="pipe-url-modal__bar" data-pipeline-url-progress-bar></span>',
      '        </div>',
      '        <div class="pipe-url-modal__steps" aria-hidden="true">',
      '          <span>Worker</span>',
      '          <span>Scrape</span>',
      '          <span>AI</span>',
      '          <span>Pipeline</span>',
      '        </div>',
      '      </div>',
      '      <footer class="pipe-url-modal__actions">',
      '        <button type="button" class="pipe-url-modal__secondary" data-pipeline-url-cancel>Cancel</button>',
      '        <button type="button" class="pipe-url-modal__secondary" data-pipeline-url-manual>Add manually</button>',
      '        <button type="submit" class="pipe-url-modal__primary" data-pipeline-url-submit>',
      '          <span data-pipeline-url-submit-label>Add to Pipeline</span>',
      '        </button>',
      '      </footer>',
      '    </form>',
      '  </div>',
      '</div>',
    ].join("");
  }

  /** A closed stage: its header is one chip button ("Rejected 1") that opens
   *  the stage's roles in place. Same .pipe-col[data-stage] contract. */
  function buildClosedColumn(s) {
    var bodyId = "pipe-col-body-" + s.key;
    return [
      '<section class="pipe-col pipe-col--closed" data-stage="' + s.key + '" aria-label="' + escapeHtml(s.label) + ' column">',
      '  <header class="pipe-col__head">',
      '    <button type="button" class="pipe-col__toggle pipe-closed__chip jb-chip" data-stage-toggle="' + s.key + '"',
      '            aria-controls="' + bodyId + '" aria-expanded="false">',
      '      <span class="pipe-col__dot" aria-hidden="true"></span>',
      '      <span class="pipe-col__title">' + escapeHtml(s.label) + '</span>',
      '      <span class="pipe-col__count" data-count="0">0</span>',
      '    </button>',
      '    <span class="pipe-col__search-hit" aria-hidden="true"></span>',
      '  </header>',
      '  <div class="pipe-col__body" id="' + bodyId + '" data-stage-body="' + s.key + '"></div>',
      '</section>',
    ].join("");
  }

  function buildClosedRow() {
    var cols = boardStages().filter(function (s) { return isClosedStage(s.key); })
      .map(buildClosedColumn).join("");
    return [
      '<div class="pipe-closed" role="group" aria-label="Closed roles" data-empty="true">',
      '  <span class="pipe-closed__label">Closed</span>',
      cols,
      '</div>',
    ].join("");
  }

  function buildBoardSkeleton() {
    var cols = boardStages().filter(function (s) { return !isClosedStage(s.key); }).map(function (s) {
      var bodyId = "pipe-col-body-" + s.key;
      return [
        '<section class="pipe-col" data-stage="' + s.key + '" aria-label="' + escapeHtml(s.label) + ' column">',
        '  <header class="pipe-col__head">',
        '    <span class="pipe-col__dot" aria-hidden="true"></span>',
        '    <span class="pipe-col__title">' + escapeHtml(s.label) + '</span>',
        '    <span class="pipe-col__count" data-count="0">0</span>',
        '    <span class="pipe-col__search-hit" aria-hidden="true"></span>',
        '    <button type="button" class="pipe-col__toggle" data-stage-toggle="' + s.key + '"',
        '            aria-controls="' + bodyId + '" aria-expanded="true"',
        '            aria-label="Collapse ' + escapeHtml(s.label) + '" title="Collapse ' + escapeHtml(s.label) + '">',
        '      <span class="pipe-col__toggle-mark" aria-hidden="true"></span>',
        '    </button>',
        '  </header>',
        '  <div class="pipe-col__body" id="' + bodyId + '" data-stage-body="' + s.key + '"></div>',
        '</section>',
      ].join("");
    }).join("");

    /* AX-14: role="list" with region children failed aria-required-children.
       Each column stays a named region ("Discovered column"), so the board
       itself carries no list role. */
    return [
      '<div class="pipe-board"' + (roleWorkflow() ? ' data-local-workflow' : '') + '>',
      cols,
      '</div>',
    ].join("");
  }

  function buildShell(state) {
    return [
      roleWorkflow() ? '<header class="pipe-work-head"><div><h1>Pipeline</h1><p>Move roles into Researching to build a dossier. Draft and prepare the application from the same card.</p></div>' +
        '<img src="assets/chrome/jobbored-mascot-rocket.webp" alt=""></header>' : "",
      buildToolbar(state),
      '<p class="pipe-status jb-empty" data-pipeline-status role="status" hidden></p>',
      '<div class="pipe-shell">',
        buildBoardSkeleton(),
      '</div>',
      buildClosedRow(),
      buildJobUrlModal(),
    ].join("");
  }

  /* ----------------------------- render -------------------------------- */

  /* B13: an optimistic move sits in region.__pipePending until its write
     settles, while the view-model still holds the row in its old stage. Each
     render applies the pending moves first, so a sort, search, filter or view
     change never snaps a dropped card back to where it came from. */
  function stageLists(vm, pending) {
    var lists = {};
    (vm.stages || []).forEach(function (s) { lists[s.key] = (s.cards || []).slice(); });
    lists["new"] = (vm.untriaged || []).slice();
    var workflow = roleWorkflow();
    if (workflow) {
      lists.applying = [];
      lists.researching = (lists.researching || []).filter(function (card) {
        if (workflow.projectStage(getPipelineJobByKey(card.jobKey), "researching") !== "applying") return true;
        lists.applying.push(card);
        return false;
      });
    }
    (pending || []).forEach(function (move) {
      var liveKey = liveKeyForCard(move.jobKey, move.jobRef);
      if (liveKey == null) return;
      var key = String(liveKey);
      var moved = null;
      Object.keys(lists).forEach(function (stageKey) {
        var list = lists[stageKey];
        for (var i = list.length - 1; i >= 0; i--) {
          if (String(list[i].jobKey) === key) moved = list.splice(i, 1)[0];
        }
      });
      if (moved && lists[move.toStage]) lists[move.toStage].push(moved);
    });
    return lists;
  }

  function reusableCards(body) {
    var out = Object.create(null);
    body.querySelectorAll(".pipe-sticker[data-stable-key]").forEach(function (node) {
      if (node.__pipeSig) out[node.getAttribute("data-stable-key")] = node;
    });
    return out;
  }

  /** Put exactly `nodes`, in order, under `parent`. Dropped nodes go first,
   *  so a kept node only moves when its order really changed: an untouched
   *  card (or the Show all toggle) keeps its node and any focus in it (B6). */
  function syncChildren(parent, nodes) {
    for (var j = parent.childNodes.length - 1; j >= 0; j--) {
      var child = parent.childNodes[j];
      if (nodes.indexOf(child) < 0) parent.removeChild(child);
    }
    for (var i = 0; i < nodes.length; i++) {
      var at = parent.childNodes[i] || null;
      if (at !== nodes[i]) parent.insertBefore(nodes[i], at);
    }
  }

  function renderCards(region, vm, state) {
    var lists = stageLists(vm, region.__pipePending);
    if (state.selectedJobRef) {
      var selectedKey = liveKeyForCard(state.selectedJobKey, state.selectedJobRef);
      state.selectedJobKey = selectedKey == null ? "" : String(selectedKey);
    }
    var trigger = document.activeElement?.closest?.('[data-action="move-to-stage"]');
    var triggerCard = trigger && region.contains(trigger) && trigger.closest(".pipe-sticker");

    boardStages().forEach(function (s) {
      var body = region.querySelector('[data-stage-body="' + s.key + '"]');
      var col = region.querySelector('.pipe-col[data-stage="' + s.key + '"]');
      if (!body || !col) return;
      var cards = lists[s.key] || [];
      var searchActive = hasActiveSearch(state);
      var filtered = filterCardsBySearch(cards, state);
      // When the user is searching, do not hide hits behind the cap — search
      // is an explicit "show me everything matching" gesture and the column's
      // "X matches" header would otherwise lie.
      var capsColumn = CAPPED_STAGES[s.key] === true && !searchActive;
      var showAll = !!(state.showAll && state.showAll[s.key]);
      var cappedView = !capsColumn
        ? filtered
        : capCardsByFit(filtered, function (card) {
            if (!card) return false;
            if (String(card.jobKey) === String(state.selectedJobKey)) return true;
            // Honor the most recent drag/keyboard move so the dropped card
            // stays visible even if its fit ranks below cap survivors.
            if (isRecentlyMoved(state, card.jobKey)) return true;
            var job = getPipelineJobByKey(card.jobKey);
            return !!(job && job.favorite);
          });
      var capped = showAll ? filtered : cappedView;
      var ordered = sortCards(capped, state.sort);
      var hiddenSummary = (root.JobBoredCompanyCap && capsColumn)
        ? root.JobBoredCompanyCap.summarizeHidden(filtered, cappedView)
        : [];
      var searchMatch = searchActive && ordered.length > 0;
      state.counts = state.counts || {};
      state.counts[s.key] = cards.length;
      if (ordered.length === 0) {
        body.innerHTML = emptyPlaceholderHtml(s.key);
      } else {
        // B6: rebuild only the cards whose inputs changed; keep the rest.
        var reusable = reusableCards(body);
        var nodes = ordered.map(function (c) {
          var parts = stickerParts(c, {
            stage: s.key,
            selected: String(c.jobKey) === String(state.selectedJobKey),
          });
          var prior = reusable[parts.cardKey];
          return prior && prior.__pipeSig === parts.sig ? prior : StickerCard(c, { parts: parts });
        });
        if (hiddenSummary.length) {
          nodes.push(hiddenToggle(body, s.key, hiddenSummary, showAll));
        }
        syncChildren(body, nodes);
      }
      col.setAttribute("data-search-active", searchActive ? "true" : "false");
      col.setAttribute("data-search-match", searchMatch ? "true" : "false");
      col.setAttribute(
        "aria-label",
        stageLabel(s.key) + " column" + (searchMatch ? " with " + ordered.length + " search " + (ordered.length === 1 ? "match" : "matches") : ""),
      );
      var countEl = col.querySelector(".pipe-col__count");
      if (countEl) {
        countEl.textContent = String(ordered.length);
        countEl.setAttribute("data-count", String(ordered.length));
      }
      var hitEl = col.querySelector(".pipe-col__search-hit");
      if (hitEl) {
        hitEl.textContent = searchMatch ? String(ordered.length) + " match" + (ordered.length === 1 ? "" : "es") : "";
      }
      applyColumnCollapsed(region, state, s.key);
    });

    var closedRow = region.querySelector(".pipe-closed");
    if (closedRow) {
      var closedTotal = 0;
      boardStages().forEach(function (s) {
        if (isClosedStage(s.key)) closedTotal += Number(state.counts[s.key] || 0);
      });
      closedRow.setAttribute("data-empty", closedTotal > 0 ? "false" : "true");
    }

    applySelectedCardState(region, state);
    applyView(region, state);
    var triagedKey = region.__pipeTriaged ? region.__pipeTriaged.key : null;
    if (triggerCard && !region.contains(trigger) && triggerCard.getAttribute("data-stable-key") !== triagedKey) {
      var key = liveKeyForCard(triggerCard.getAttribute("data-stable-key"), triggerCard.__pipeJobRef);
      var replacement = key == null ? null : region.querySelector('.pipe-sticker[data-stable-key="' +
        cssEscape(key) + '"] [data-action="move-to-stage"]');
      if (replacement?.focus) replacement.focus({ preventScroll: true });
    }
    restoreTriageFocus(region);
  }

  function applyView(region, state) {
    var view = resolveView(state);
    region.setAttribute("data-view", view);
    var shell = region.querySelector(".pipe-shell");
    if (shell) shell.setAttribute("data-view", view);
    var btns = region.querySelectorAll("[data-pipeline-view]");
    btns.forEach(function (b) {
      b.setAttribute("aria-pressed", b.getAttribute("data-pipeline-view") === view ? "true" : "false");
    });
  }

  function setView(region, state, view) {
    if (view !== "board" && view !== "list") return;
    state.viewChoice = view;
    writeStorage(VIEW_STORAGE_KEY, view);
    applyView(region, state);
    rerender(region, state);
  }

  /* B1: one AbortController per mount. Every listener a mount binds, on the
     region and on document, rides its signal; clearRegion aborts it. The
     <section> outlives an unmount, so without this each remount (a
     body.jb-v2 flip, the v2 boot contract) stacked another full set. */
  function mountListenerOptions(region) {
    return region.__pipeAbort ? { signal: region.__pipeAbort.signal } : undefined;
  }

  function ensureShell(region, state) {
    if (region.__pipeMounted) return;
    region.__pipeMounted = true;
    region.__pipeAbort = typeof root.AbortController === "function" ? new root.AbortController() : null;
    region.innerHTML = buildShell(state);
    applyCollapsedState(region, state);
    applyView(region, state);
    if (root.matchMedia && !region.__pipeViewMql) {
      try {
        var mql = root.matchMedia(LIST_VIEW_QUERY);
        var onChange = function () {
          if (state.viewChoice) return;
          applyView(region, state);
          rerender(region, state);
        };
        if (typeof mql.addEventListener === "function") mql.addEventListener("change", onChange);
        else if (typeof mql.addListener === "function") mql.addListener(onChange);
        region.__pipeViewMql = mql;
      } catch (_) {
        /* No media queries: the board view stays. */
      }
    }
    setFilterChipState(region, state);
    setSearchInputState(region, state);
    bindToolbar(region, state);
    bindRegion(region, state);
    // PAINT P: fill the density host (jb-density.js). Off-by-failure.
    try {
      var density = root.JobBoredPaint && root.JobBoredPaint.density;
      if (density && typeof density.mount === "function") density.mount(region);
    } catch (_) { /* the board renders without the density choice */ }
  }

  function rerender(region, state) {
    var vm = safeVm();
    if (!vm) return;
    region.__pipeEmpty = !!vm.empty;
    if (vm.empty) {
      // Render empty board with placeholders only.
      renderCards(region, { stages: boardStages().map(function (s) { return { key: s.key, cards: [] }; }), untriaged: [] }, state);
    } else {
      renderCards(region, vm, state);
    }
    applyLoadState(region);
    applyStageStamp(region);
  }

  /** B3: an empty board says whether it is still loading or failed to load;
   *  a board with rows stays quiet (the sync banner owns a failed refresh). */
  function applyLoadState(region) {
    var empty = region.__pipeEmpty !== false;
    var shown = empty && (dataLoad.state === "loading" || dataLoad.state === "failed") ? dataLoad.state : "";
    if (shown) region.setAttribute("data-load-state", shown);
    else region.removeAttribute("data-load-state");
    var board = region.querySelector(".pipe-board");
    if (board) {
      if (shown === "loading") board.setAttribute("aria-busy", "true");
      else board.removeAttribute("aria-busy");
    }
    var status = region.querySelector("[data-pipeline-status]");
    if (status) {
      status.hidden = !shown;
      /* PAINT P: loading is a sleepy bean (quiet waiting); a failed load is a
         curious bean whose line names the fix. */
      status.innerHTML = shown
        ? '<jb-bean class="jb-empty__bean" mood="' + (shown === "failed" ? "curious" : "sleepy") + '" size="sm" decorative></jb-bean>' +
          '<span class="jb-empty__body">' + escapeHtml(LOAD_COPY[shown]) + '</span>'
        : "";
    }
  }

  function onDataEvent(kind, e) {
    var d = (e && e.detail) || {};
    var gen = typeof d.generation === "number" && isFinite(d.generation) ? d.generation : null;
    if (gen != null && dataLoad.generation != null && gen < dataLoad.generation) return;
    if (gen != null) dataLoad.generation = gen;
    dataLoad.state = kind;
    var region = getRegion();
    if (region && region.__pipeMounted) applyLoadState(region);
    scheduleRender();
  }

  function focusSearch(opts) {
    opts = opts || {};
    if (!shouldRun()) return false;
    var region = getRegion();
    if (!region) return false;
    var state = ensureStateShape(region.__pipeState || (region.__pipeState = initialState()));
    ensureShell(region, state);
    var input = region.querySelector("[data-pipeline-search]");
    if (!input) return false;
    var prefersReduced = root.matchMedia && root.matchMedia("(prefers-reduced-motion: reduce)").matches;
    try {
      region.scrollIntoView({ behavior: prefersReduced ? "auto" : "smooth", block: "start" });
    } catch (_) {
      region.scrollIntoView();
    }
    input.focus();
    if (opts.select !== false && input.select) input.select();
    return true;
  }

  /* ------------------------------ events -------------------------------- */

  function bindToolbar(region, state) {
    var on = mountListenerOptions(region);
    // The favorite star toggles from BOTH the native click and a pointerup
    // fallback. Some environments eat the synthetic click that follows
    // pointerup on these draggable cards — the card-open handler already
    // compensates with its own pointerup fallback (see bindRegion); without
    // the same here, the star's only handler (click) is silently lost and
    // the button looks dead. The time-guard de-dups when the click DOES land.
    var favToggleAt = Object.create(null);
    function toggleFavoriteByKey(favoriteKey) {
      if (favoriteKey == null || favoriteKey === "") return;
      var now = Date.now();
      if (favToggleAt[favoriteKey] && now - favToggleAt[favoriteKey] < 300) return;
      favToggleAt[favoriteKey] = now;
      var job = getPipelineJobByKey(favoriteKey);
      var nextFavorite = !(job && job.favorite);
      setCardFavoriteState(region, favoriteKey, nextFavorite);
      togglePipelineFavorite(favoriteKey);
    }

    region.addEventListener("pointerup", function (e) {
      if (e.button !== 0) return;
      var favoriteBtn = e.target.closest('[data-card-action="toggle-favorite"]');
      if (favoriteBtn) toggleFavoriteByKey(favoriteBtn.getAttribute("data-key"));
    }, on);

    region.addEventListener("click", function (e) {
      var toggle = e.target.closest('.pipe-col__toggle[data-stage-toggle]');
      if (toggle) {
        e.preventDefault();
        var stageKey = toggle.getAttribute("data-stage-toggle");
        if (stageKey) toggleColumn(region, state, stageKey);
        return;
      }
      var showAllBtn = e.target.closest("[data-show-all]");
      if (showAllBtn) {
        e.preventDefault();
        var showStage = showAllBtn.getAttribute("data-show-all");
        state.showAll = state.showAll || {};
        state.showAll[showStage] = !state.showAll[showStage];
        rerender(region, state);
        return;
      }
      var viewBtn = e.target.closest("[data-pipeline-view]");
      if (viewBtn) {
        e.preventDefault();
        setView(region, state, viewBtn.getAttribute("data-pipeline-view"));
        return;
      }
      var manualBtn = e.target.closest("[data-pipeline-url-manual]");
      if (manualBtn) {
        e.preventDefault();
        var urlEls = getUrlModalEls(region);
        var typed = urlEls.input ? String(urlEls.input.value || "").trim() : "";
        if (openManualEntry({ url: typed, direct: false })) closeJobUrlModal(region);
        return;
      }
      var favoriteBtn = e.target.closest('[data-card-action="toggle-favorite"]');
      if (favoriteBtn) {
        e.preventDefault();
        e.stopPropagation();
        if (typeof e.stopImmediatePropagation === "function") e.stopImmediatePropagation();
        toggleFavoriteByKey(favoriteBtn.getAttribute("data-key"));
        return;
      }
      var chip = e.target.closest(".pipe-tool__chip[data-sort]");
      if (chip) {
        var mode = chip.getAttribute("data-sort");
        if (mode && mode !== state.sort) {
          state.sort = mode;
          var chips = region.querySelectorAll(".pipe-tool__chip[data-sort]");
          chips.forEach(function (c) {
            c.setAttribute("aria-pressed", c.getAttribute("data-sort") === mode ? "true" : "false");
          });
          rerender(region, state);
        }
        return;
      }
      var filterChip = e.target.closest(".pipe-tool__chip[data-filter]");
      if (filterChip) {
        e.preventDefault();
        var filter = filterChip.getAttribute("data-filter");
        var filterName =
          filter === "favorites" ? "favoritesOnly" :
          filter === "dismissed" ? "showDismissed" :
          "";
        if (filterName) {
          var filters = readPipelineFilters(state.filters);
          writePipelineFilter(state, filterName, !filters[filterName]);
          setFilterChipState(region, state);
          rerender(region, state);
        }
        return;
      }
      var addJobUrlBtn = e.target.closest('.pipe-tool__btn[data-action="add-job-url"]');
      if (addJobUrlBtn) {
        e.preventDefault();
        openJobUrlModal(region, "");
        return;
      }
      var modalClose = e.target.closest("[data-pipeline-url-close], [data-pipeline-url-cancel]");
      if (modalClose) {
        e.preventDefault();
        closeJobUrlModal(region);
        return;
      }
      var modal = e.target.closest("[data-pipeline-url-modal]");
      if (modal && e.target === modal) {
        closeJobUrlModal(region);
        return;
      }
    }, on);

    region.addEventListener("submit", function (e) {
      var form = e.target && e.target.closest && e.target.closest("[data-pipeline-url-form]");
      if (!form) return;
      e.preventDefault();
      submitJobUrlModal(region);
    }, on);

    region.addEventListener("keydown", function (e) {
      if (e.key !== "Escape") return;
      // B4: an open JobBoredA11y dialog owns Escape (and closes only itself).
      if (region.__pipeUrlDialog) return;
      var els = getUrlModalEls(region);
      if (!els.modal || els.modal.hidden) return;
      e.preventDefault();
      closeJobUrlModal(region);
    }, on);

    /* B6: one render once typing pauses, not one per keystroke. The field is
       left as typed (writing the trimmed query back ate the space between
       words); setSearchInputState only syncs it on mount. */
    region.addEventListener("input", function (e) {
      var input = e.target && e.target.closest && e.target.closest("[data-pipeline-search]");
      if (!input) return;
      state.search = String(input.value || "").trim();
      if (region.__pipeSearchTimer) clearTimeout(region.__pipeSearchTimer);
      region.__pipeSearchTimer = setTimeout(function () {
        region.__pipeSearchTimer = null;
        rerender(region, state);
      }, SEARCH_DEBOUNCE_MS);
    }, on);
  }

  function bindRegion(region, state) {
    // Idempotent guard within one mount. clearRegion() aborts the mount's
    // listeners (B1) before it resets this flag, so a re-mount binds once.
    if (region.__pipeBound) return;
    region.__pipeBound = true;
    var on = mountListenerOptions(region);

    function openRoleAndScroll(key, stageKey) {
      if (!key) return;
      if (stageKey) focusColumnForCard(region, state, stageKey, key);
      var openRole = root.JobBoredFlowing && root.JobBoredFlowing.openRole;
      if (openRole && typeof openRole.set === "function") {
        openRole.set(key);
      } else {
        // graceful fallback
        location.hash = "#role=" + encodeURIComponent(key);
      }
      // No auto-scroll: clicking a card expands it in place (data-selected
      // reveals the detail/foot pills) and the dossier lazy-renders below.
      // Jumping the viewport to the dossier was jarring; the "Dossier"/"Letter"
      // nav pills remain for intentional jumps.
    }
    region.__pipeOpenRole = openRoleAndScroll;

    // Focus an editable masthead field in the freshly-opened dossier. Called
    // right after openRoleAndScroll, which renders the dossier synchronously
    // (jb:role:opened dispatch -> role.js renderForKey), so the input exists.
    function focusDossierField(field) {
      var roleRegion = document.querySelector('[data-region="role"]');
      if (!roleRegion) return;
      var input = roleRegion.querySelector(
        '[data-action="edit-field"][data-field="' + field + '"]'
      );
      if (!input || typeof input.focus !== "function") return;
      try {
        input.focus();
        if (typeof input.select === "function") input.select();
      } catch (e) { /* focus is best-effort */ }
    }

    document.addEventListener("jb:pipeline:filters-changed", function (e) {
      state.filters = normalizePipelineFilters(e && e.detail);
      setFilterChipState(region, state);
      scheduleRender();
    }, on);
    document.addEventListener("jb:workflow:changed", function () { scheduleRender(); }, on);

    root.JobBoredPipeline = root.JobBoredPipeline || {};
    root.JobBoredPipeline.focusSearch = focusSearch;
    root.JobBoredPipeline.focusJob = focusJob;
    if (!root.JobBoredPipeline._searchHotkeyBound) {
      root.JobBoredPipeline._searchHotkeyBound = true;
      document.addEventListener("keydown", function (e) {
        if (!shouldRun()) return;
        if (!(e.metaKey || e.ctrlKey) || e.altKey) return;
        if (String(e.key || "").toLowerCase() !== "k") return;
        e.preventDefault();
        focusSearch({ select: true });
      });
    }

    // Card click → open role dossier (delegated, but drag handler suppresses click on drag).
    region.addEventListener("click", function (e) {
      var moreChip = e.target.closest(".pipe-sticker__chip-more");
      if (moreChip) {
        e.preventDefault();
        e.stopPropagation();
        toggleChipPop(region, moreChip);
        return;
      }
      if (e.target.closest(".pipe-sticker__chip-pop")) return;
      var triageBtn = e.target.closest('[data-card-action="triage-keep"], [data-card-action="triage-skip"]');
      if (triageBtn) {
        e.preventDefault();
        e.stopPropagation();
        if (triageBtn.disabled) return;
        triageCard(region, triageBtn.closest(".pipe-sticker"),
          triageBtn.getAttribute("data-card-action") === "triage-keep" ? "keep" : "skip");
        return;
      }
      var draftBtn = e.target.closest('[data-card-action="start-draft"]');
      if (draftBtn) {
        e.preventDefault();
        e.stopPropagation();
        var workflow = roleWorkflow();
        var owner = draftBtn.closest(".pipe-sticker");
        var draftKey = liveKeyForCard(draftBtn.getAttribute("data-key"), owner && owner.__pipeJobRef);
        var job = draftKey == null ? null : getPipelineJobByKey(draftKey);
        if (!workflow || !job) return;
        var role = workflow.getRole(job);
        if (!role || !role.dossier) return;
        draftBtn.disabled = true;
        void workflow.request(job, "draft", {
          audience: "job",
          style: "office-v3",
          dossierVersion: role.dossier.version,
        }).then(function (result) {
          if (!result.ok) notify(region, "Could not queue this draft. Open the dossier to check the role.", "error");
        }).finally(function () { draftBtn.disabled = false; });
        return;
      }
      // The pencil is an interactive target (so it skips drag + plain card-open),
      // so handle it here BEFORE the isInteractiveTarget bail — this closure owns
      // openRoleAndScroll + focusDossierField.
      var editBtn = e.target.closest('[data-card-action="edit-open"]');
      if (editBtn) {
        e.preventDefault();
        e.stopPropagation();
        if (typeof e.stopImmediatePropagation === "function") e.stopImmediatePropagation();
        var editCard = editBtn.closest(".pipe-sticker");
        var editStage = editCard ? editCard.getAttribute("data-stage") : null;
        // Open the dossier (renders synchronously via jb:role:opened) then drop
        // the cursor into the title so the user can rename immediately.
        var editKey = liveKeyForCard(editBtn.getAttribute("data-key"), editCard && editCard.__pipeJobRef);
        if (editKey == null) return;
        openRoleAndScroll(String(editKey), editStage);
        focusDossierField("title");
        return;
      }
      var openBtn = e.target.closest('[data-card-action="open"]');
      if (openBtn) {
        e.preventDefault();
        var openCard = openBtn.closest(".pipe-sticker");
        if (openCard && openCard.__pipeJustDragged) return;
        if (openCard) openCard.__pipeTapPending = false;
        var openKey = liveKeyForCard(openBtn.getAttribute("data-key"), openCard && openCard.__pipeJobRef);
        if (openKey != null) openRoleAndScroll(String(openKey), openCard ? openCard.getAttribute("data-stage") : null);
        return;
      }
      if (isInteractiveTarget(e.target)) return;
      var sticker = e.target.closest(".pipe-sticker[data-stable-key]");
      if (sticker && !sticker.__pipeJustDragged) {
        var key = liveKeyForCard(sticker.getAttribute("data-stable-key"), sticker.__pipeJobRef);
        var stageKey = sticker.getAttribute("data-stage");
        if (key != null && key !== "") openRoleAndScroll(String(key), stageKey);
        return;
      }
    }, on);

    // Belt-and-suspenders: some environments (Safari touch, nested scroll
    // containers, browser extensions that swallow click) eat the synthetic
    // click that should follow pointerup. Fire on pointerup explicitly when
    // we know it was a tap (no drag movement, no pointer capture taken).
    region.addEventListener("pointerup", function (e) {
      if (e.button !== 0) return;
      if (isInteractiveTarget(e.target) && !isCardOpenTarget(e.target)) return;
      var sticker = e.target.closest(".pipe-sticker[data-stable-key]");
      if (!sticker || sticker.__pipeJustDragged) return;
      // Defer one tick so the natural `click` event (if it comes) still wins
      // and we don't double-fire. If click landed, __pipeTapHandled flips.
      var key = sticker.getAttribute("data-stable-key");
      var stageKey = sticker.getAttribute("data-stage");
      if (!key) return;
      sticker.__pipeTapPending = true;
      setTimeout(function () {
        if (sticker.__pipeTapPending) {
          sticker.__pipeTapPending = false;
          openRoleAndScroll(key, stageKey);
        }
      }, 60);
    }, on);
    region.addEventListener("click", function (e) {
      var sticker = e.target.closest(".pipe-sticker[data-stable-key]");
      if (sticker) sticker.__pipeTapPending = false;
    }, on);

    // The "+N" chip: Enter / Space toggle its list; Escape, a tap outside or
    // focus leaving close it. Escape hands focus back to the chip only when
    // focus was still on the chip or its list.
    region.addEventListener("keydown", function (e) {
      if (e.key !== "Enter" && e.key !== " ") return;
      var chip = e.target && e.target.closest ? e.target.closest(".pipe-sticker__chip-more") : null;
      if (!chip) return;
      e.preventDefault();
      toggleChipPop(region, chip);
    }, on);
    document.addEventListener("keydown", function (e) {
      if (e.key !== "Escape") return;
      var chip = closeChipPops(region);
      if (!chip || !inChipPop(document.activeElement)) return;
      e.preventDefault();
      if (typeof chip.focus === "function") chip.focus();
    }, on);
    region.addEventListener("focusout", function (e) {
      if (!inChipPop(e.target) || inChipPop(e.relatedTarget)) return;
      closeChipPops(region);
    }, on);
    document.addEventListener("pointerdown", function (e) {
      var t = e.target;
      if (t && t.closest && (t.closest(".pipe-sticker__chip-more") || t.closest(".pipe-sticker__chip-pop"))) return;
      closeChipPops(region);
    }, on);

    // Keyboard: Enter / Space on a sticker = open role.
    region.addEventListener("keydown", function (e) {
      if (e.key !== "Enter" && e.key !== " ") return;
      if (isInteractiveTarget(e.target)) return;
      var sticker = e.target.closest && e.target.closest(".pipe-sticker[data-stable-key]");
      if (!sticker) return;
      e.preventDefault();
      var key = liveKeyForCard(sticker.getAttribute("data-stable-key"), sticker.__pipeJobRef);
      var stageKey = sticker.getAttribute("data-stage");
      if (key != null && key !== "") openRoleAndScroll(String(key), stageKey);
    }, on);

    // Keyboard triage: with focus on a Discovered card, K keeps and X skips.
    // Unmodified letters only, never while typing, and never inside the open
    // stage menu or the "+N" list, which own their keys.
    region.addEventListener("keydown", function (e) {
      if (e.defaultPrevented || e.repeat || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
      // An IME is composing: the letter is not a command (229 = composing).
      if (e.isComposing || e.keyCode === 229) return;
      var letter = String(e.key || "").toLowerCase();
      var action = letter === "k" ? "keep" : letter === "x" ? "skip" : "";
      if (!action || isTypingTarget(e.target)) return;
      var sticker = e.target.closest && e.target.closest('.pipe-sticker[data-stage="new"][data-stable-key]');
      if (!sticker) return;
      if (e.target.closest(".jb-a11y-stage-menu__list, .pipe-sticker__chip-pop, [role='menu'], [role='listbox']")) return;
      if (e.target.closest('.pipe-sticker__chip-more[aria-expanded="true"]')) return;
      if (sticker.querySelector('[data-action="move-to-stage"][aria-expanded="true"]')) return;
      e.preventDefault();
      triageCard(region, sticker, action);
    }, on);

    // Drag and drop via pointer events.
    bindPointerDrag(region, state);

    // Listen for write results to settle or roll back optimistic moves.
    document.addEventListener("jb:write:succeeded", function (e) {
      var detail = e && e.detail ? e.detail : {};
      if (detail.kind && detail.kind !== "pipeline:move") return;
      var jobKey = detail.jobKey;
      if (jobKey == null || jobKey === "") return;
      var pendingList = region.__pipePending || [];
      for (var i = pendingList.length - 1; i >= 0; i--) {
        if (matchesMove(pendingList[i], detail)) pendingList.splice(i, 1);
      }
      // Stage stamp for moves the board did not already show (menu, dossier,
      // Today). A dragged card was stamped when it landed.
      if (detail.toStage) {
        var landed = region.querySelector('.pipe-sticker[data-stable-key="' + cssEscape(String(jobKey)) + '"]');
        if (!landed || landed.getAttribute("data-stage") !== detail.toStage) {
          region.__pipeStamp = { key: String(jobKey), toStage: detail.toStage, until: Date.now() + 3000 };
        }
      }
      scheduleRender();
    }, on);

    document.addEventListener("jb:write:failed", function (e) {
      var detail = e && e.detail ? e.detail : {};
      // Only roll back pipeline moves we initiated.
      if (detail.kind && detail.kind !== "pipeline:move") return;
      var jobKey = detail.jobKey;
      if (jobKey == null || jobKey === "") return;
      var pendingList = region.__pipePending || [];
      var rolledBack = null;
      for (var i = pendingList.length - 1; i >= 0; i--) {
        if (matchesMove(pendingList[i], detail)) {
          rolledBack = pendingList[i];
          pendingList.splice(i, 1);
        }
      }
      if (!rolledBack) return;
      /* TR-04: roll back by re-rendering from the view-model, never by
         applying +/-1 to counts on a board that may already be redrawn. */
      scheduleRender();
      /* TR-05: name what happened. Cancel and Undo are choices, not faults. */
      var reason = String(detail.reason || "");
      var fromLabel = stageLabel(rolledBack.fromStage);
      if (reason === "cancelled" || reason === "undone") {
        notify(region, "Kept in " + fromLabel + ".", "info");
        return;
      }
      /* SS-07: the transition adapter already named the role, the stage and
         Retry for this move; a second toast would only stack on top of it. */
      if (detail.announced) return;
      var job = getPipelineJobByKey(rolledBack.jobKey);
      var who = job && job.title
        ? String(job.title) + (job.company ? " at " + String(job.company) : "")
        : "The role";
      notify(region, "Couldn't move " + who + " to " + stageLabel(rolledBack.toStage) +
        ". It is still in " + fromLabel + ".", "error", {
        label: "Retry",
        onClick: function () {
          retryMove(region, rolledBack);
        },
      });
    }, on);
  }

  /** Keep or Skip a Discovered card through the board's one move path.
   *  Like the stage menu there is no optimistic shuffle: the card dims while
   *  the write runs and settles when jb:write:succeeded re-renders the board.
   *  Focus goes to the next Discovered card so a run of triage stays on the
   *  keyboard. */
  function triageCard(region, sticker, action) {
    var toStage = TRIAGE_TO[action];
    if (!toStage || !sticker || sticker.getAttribute("data-stage") !== "new") return null;
    var key = liveKeyForCard(sticker.getAttribute("data-stable-key"), sticker.__pipeJobRef);
    if (key == null || key === "") return null;
    // B1: the guard is the role's in-flight move, not this node's flag.
    if (isMoveInFlight(key, sticker.__pipeJobRef)) return null;
    var siblings = sticker.parentNode
      ? Array.prototype.filter.call(sticker.parentNode.children, function (n) {
          return n.matches && n.matches(".pipe-sticker[data-stable-key]");
        })
      : [];
    var at = siblings.indexOf(sticker);
    var next = siblings[at + 1] || siblings[at - 1] || null;
    var origin = document.activeElement;
    var hadFocus = sticker.contains(origin);
    region.__pipeTriaged = hadFocus ? { key: String(sticker.getAttribute("data-stable-key")), next: next ? next.getAttribute("data-stable-key") : null } : null;
    markTriagePending(sticker, true);
    var liveCard = function () {
      return region.querySelector('.pipe-sticker[data-stage="new"][data-stable-key="' +
        cssEscape(String(sticker.getAttribute("data-stable-key"))) + '"]');
    };
    var buttonFor = function () {
      var live = liveCard();
      return live ? live.querySelector('[data-card-action="triage-' + action + '"]') : null;
    };
    var refused = function () {
      region.__pipeTriaged = null;
      markTriagePending(sticker, false);
      markTriagePending(liveCard(), false);
      if (!hadFocus) return;
      // #4: give focus back only if it is still where the person left it,
      // or fell to the page when the control was disabled or replaced.
      var active = document.activeElement;
      if (active === origin && document.contains(origin)) return;
      if (active && active !== document.body) return;
      var target = document.contains(origin) ? origin : buttonFor();
      if (target && typeof target.focus === "function") target.focus();
    };
    return Promise.resolve(
      emitBoardMove({ jobKey: String(key), jobRef: sticker.__pipeJobRef, fromStage: "new", toStage: toStage })
    ).then(function (result) {
      // A planned write that landed re-renders the card into its new stage.
      // A hand-off (another writer owns it) leaves it here, live.
      var landed = !!(result && result.ok && !result.fellBack && !result.mocked);
      if (result && result.ok === false) refused();
      else if (!landed) { markTriagePending(sticker, false); markTriagePending(liveCard(), false); }
      return result;
    }, function () {
      refused();
      return { ok: false };
    });
  }

  function markTriagePending(sticker, pending) {
    if (!sticker || !document.contains(sticker)) return;
    if (pending) sticker.setAttribute("data-triage-pending", "true");
    else sticker.removeAttribute("data-triage-pending");
    sticker.querySelectorAll('[data-card-action="triage-keep"], [data-card-action="triage-skip"]')
      .forEach(function (b) { b.disabled = !!pending; });
  }

  /** After a render that removed the triaged card, focus the next one. */
  function restoreTriageFocus(region) {
    var triaged = region.__pipeTriaged;
    if (!triaged) return;
    // Still settling: the triaged card is still in Discovered.
    if (region.querySelector('.pipe-sticker[data-stage="new"][data-stable-key="' + cssEscape(triaged.key) + '"]')) return;
    region.__pipeTriaged = null;
    // Only take focus back from nowhere, or from the moved card itself.
    var active = document.activeElement;
    var onMoved = active && active.closest && active.closest('.pipe-sticker[data-stable-key="' + cssEscape(triaged.key) + '"]');
    if (active && active !== document.body && !onMoved) return;
    var target = triaged.next == null ? null : region.querySelector('.pipe-sticker[data-stage="new"][data-stable-key="' +
      cssEscape(triaged.next) + '"] [data-card-action="open"]');
    if (target && typeof target.focus === "function") target.focus();
  }

  function isTypingTarget(t) {
    if (!t) return false;
    if (t.isContentEditable) return true;
    var tag = String(t.tagName || "").toUpperCase();
    return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";
  }

  function matchesMove(move, result) {
    var id = roleWorkflow()?.roleIdFor(move.jobRef?.job);
    if (id && result.roleId) return id === result.roleId;
    return String(move.jobKey) === String(result.originalJobKey ?? result.jobKey);
  }

  /** Re-issue a failed drag as a fresh move through the same planner. */
  function retryMove(region, move) {
    var card = region.querySelector('.pipe-sticker[data-stable-key="' + cssEscape(move.jobKey) + '"]');
    if (card) {
      optimisticMove(region, { card: card, jobKey: move.jobKey, jobRef: move.jobRef, fromStage: move.fromStage }, move.toStage);
      return;
    }
    emitBoardMove({ jobKey: move.jobKey, jobRef: move.jobRef, fromStage: move.fromStage, toStage: move.toStage });
  }

  function focusJob(jobKey) {
    var key = jobKey == null ? "" : String(jobKey);
    if (!key) return false;
    var region = getRegion();
    if (!region) return false;
    var state = ensureStateShape(region.__pipeState || (region.__pipeState = initialState()));
    var selector = '.pipe-sticker[data-stable-key="' + cssEscape(key) + '"]';
    var card = region.querySelector(selector);
    if (!card) {
      state.selectedJobKey = key;
      scheduleRender();
      return false;
    }
    var stageKey = card.getAttribute("data-stage") || "";
    if (stageKey) focusColumnForCard(region, state, stageKey, key);
    setTimeout(function () {
      var focusedCard = region.querySelector(selector);
      if (!focusedCard) return;
      focusedCard.classList.add("duplicate-focus");
      focusedCard.setAttribute("data-selected", "true");
      try {
        focusedCard.scrollIntoView({ behavior: "smooth", block: "center", inline: "center" });
      } catch (_) {
        focusedCard.scrollIntoView();
      }
      setTimeout(function () {
        focusedCard.classList.remove("duplicate-focus");
      }, 2400);
    }, 0);
    return true;
  }

  function updateColumnCount(region, stageKey, delta) {
    var col = region.querySelector('.pipe-col[data-stage="' + stageKey + '"]');
    if (!col) return;
    var countEl = col.querySelector(".pipe-col__count");
    if (!countEl) return;
    var n = Number(countEl.getAttribute("data-count") || "0") + delta;
    if (n < 0) n = 0;
    countEl.textContent = String(n);
    countEl.setAttribute("data-count", String(n));
  }

  // Brief visual reaction on the destination column after a drop. The
  // column doesn't expand — it just acknowledges that the card landed
  // there — so the column the user was working in stays the focused one.
  function pulseColumnDrop(region, stageKey) {
    var col = region.querySelector('.pipe-col[data-stage="' + stageKey + '"]');
    if (!col) return;
    col.setAttribute("data-just-dropped", "true");
    if (col.__pipeDropTimer) clearTimeout(col.__pipeDropTimer);
    col.__pipeDropTimer = setTimeout(function () {
      col.removeAttribute("data-just-dropped");
      col.__pipeDropTimer = null;
    }, 900);
  }

  /** B12: every board toast goes through window.JobBoredFlowing.toast
   *  (flowing-writes.js), which keeps the action even with no app renderer.
   *  The board's own .pipe-toast region is gone. */
  function notify(_region, msg, type, action) {
    var opts = action ? { action: action } : {};
    var flowing = root.JobBoredFlowing;
    if (flowing && typeof flowing.toast === "function") return flowing.toast(msg, type || "info", opts);
    // flowing-writes.js absent (unit harnesses): the shared primitive directly.
    var A11y = root.JobBoredA11y;
    if (A11y && typeof A11y.toast === "function") return A11y.toast(msg, type || "info", opts);
    return null;
  }

  function cssEscape(s) {
    if (typeof CSS !== "undefined" && CSS.escape) return CSS.escape(s);
    return String(s).replace(/["\\]/g, "\\$&");
  }

  /* ------------------------------ drag ---------------------------------- */

  function bindPointerDrag(region, _state) {
    var drag = null; // { card, ghost, fromStage, jobKey, pointerId, startX, startY, moved }
    var on = mountListenerOptions(region);

    region.addEventListener("pointerdown", function (e) {
      if (e.button !== 0) return;
      if (isInteractiveTarget(e.target) && !isCardOpenTarget(e.target)) return;
      var card = e.target.closest(".pipe-sticker[data-stable-key]");
      if (!card) return;
      // Begin tracking; commit to drag (and capture pointer) only after
      // movement crosses the threshold. Capturing on every pointerdown
      // breaks the synthesized click on a simple tap.
      var rect = card.getBoundingClientRect();
      drag = {
        card: card,
        ghost: null,
        fromStage: card.getAttribute("data-stage"),
        jobKey: card.getAttribute("data-stable-key"),
        jobRef: card.__pipeJobRef,
        pointerId: e.pointerId,
        startX: e.clientX,
        startY: e.clientY,
        offsetX: e.clientX - rect.left,
        offsetY: e.clientY - rect.top,
        width: rect.width,
        height: rect.height,
        moved: false,
        captured: false,
      };
    }, on);

    region.addEventListener("pointermove", function (e) {
      if (!drag || e.pointerId !== drag.pointerId) return;
      var dx = e.clientX - drag.startX;
      var dy = e.clientY - drag.startY;
      if (!drag.moved && (Math.abs(dx) > 4 || Math.abs(dy) > 4)) {
        drag.moved = true;
        drag.card.__pipeJustDragged = true;
        // TR-03: flag the card the moment it becomes a drag. The tap handlers
        // registered before this one read the flag on the same pointerup, so
        // setting it only at drop time let every drag open the dossier too.
        // Capture the pointer once we know this is a drag, not a click.
        try { drag.card.setPointerCapture(e.pointerId); drag.captured = true; } catch (_) { /* noop */ }
        startGhost(region, drag);
      }
      if (drag.moved && drag.ghost) {
        drag.ghost.style.transform = "translate(" + (e.clientX - drag.offsetX) + "px," + (e.clientY - drag.offsetY) + "px)";
        highlightDropTarget(region, e.clientX, e.clientY);
      }
    }, on);

    region.addEventListener("pointerup", function (e) {
      if (!drag || e.pointerId !== drag.pointerId) return;
      if (drag.captured) {
        try { drag.card.releasePointerCapture(e.pointerId); } catch (_) { /* noop */ }
      }
      if (drag.moved) {
        if (typeof e.preventDefault === "function") e.preventDefault();
        var col = colUnderPoint(region, e.clientX, e.clientY);
        endGhost(region, drag);
        if (col) {
          var toStage = col.getAttribute("data-stage");
          if (toStage && toStage !== drag.fromStage) {
            optimisticMove(region, drag, toStage);
          }
        }
        // Suppress the imminent click that follows pointerup so we don't
        // accidentally navigate to the letter view at drop time.
        drag.card.__pipeJustDragged = true;
        var theCard = drag.card;
        setTimeout(function () { theCard.__pipeJustDragged = false; }, 150);
      }
      // If !drag.moved, this was a tap — do nothing; the click event will
      // fire naturally and the delegated click handler will navigate.
      drag = null;
    }, on);

    region.addEventListener("pointercancel", function (e) {
      if (!drag || e.pointerId !== drag.pointerId) return;
      if (drag.captured) {
        try { drag.card.releasePointerCapture(e.pointerId); } catch (_) { /* noop */ }
      }
      endGhost(region, drag);
      if (drag.moved) {
        var cancelled = drag.card;
        setTimeout(function () { cancelled.__pipeJustDragged = false; }, 150);
      }
      drag = null;
    }, on);
  }

  function startGhost(region, drag) {
    var ghost = drag.card.cloneNode(true);
    ghost.classList.add("pipe-sticker--ghost");
    ghost.style.position = "fixed";
    ghost.style.left = "0";
    ghost.style.top = "0";
    ghost.style.width = drag.width + "px";
    ghost.style.height = drag.height + "px";
    ghost.style.pointerEvents = "none";
    ghost.style.zIndex = "9999";
    document.body.appendChild(ghost);
    drag.ghost = ghost;
    drag.card.classList.add("is-dragging");
  }

  function endGhost(region, drag) {
    if (drag.ghost && drag.ghost.parentNode) drag.ghost.parentNode.removeChild(drag.ghost);
    drag.card.classList.remove("is-dragging");
    var actives = region.querySelectorAll(".pipe-col[data-drop-active]");
    actives.forEach(function (c) { c.removeAttribute("data-drop-active"); });
  }

  function colUnderPoint(region, x, y) {
    var els = document.elementsFromPoint ? document.elementsFromPoint(x, y) : [document.elementFromPoint(x, y)];
    for (var i = 0; i < els.length; i++) {
      var el = els[i];
      if (!el || !el.closest) continue;
      var col = el.closest(".pipe-col[data-stage]");
      if (col && region.contains(col)) return col;
    }
    return null;
  }

  function highlightDropTarget(region, x, y) {
    var col = colUnderPoint(region, x, y);
    var actives = region.querySelectorAll(".pipe-col[data-drop-active]");
    actives.forEach(function (c) {
      if (c !== col) c.removeAttribute("data-drop-active");
    });
    if (col) col.setAttribute("data-drop-active", "true");
  }

  function optimisticMove(region, drag, toStage) {
    if (isMoveInFlight(drag.jobKey, drag.jobRef)) {
      // The role's last move is still being written: leave the card where
      // the board says it is rather than queue a second, conflicting move.
      emitBoardMove({ jobKey: drag.jobKey, jobRef: drag.jobRef, fromStage: drag.fromStage, toStage: toStage });
      scheduleRender();
      return;
    }
    var card = drag.card;
    // B13: a render during the drag may have replaced the node under the pointer.
    if (!region.contains(card)) {
      card = region.querySelector('.pipe-sticker[data-stable-key="' + cssEscape(drag.jobKey) + '"]') || card;
    }
    var fromBody = region.querySelector('[data-stage-body="' + drag.fromStage + '"]');
    var toBody = region.querySelector('[data-stage-body="' + toStage + '"]');
    if (!toBody) return;
    var state = region.__pipeState;
    if (state) {
      state.recentlyMovedJobKey = String(drag.jobKey || "");
      state.recentlyMovedAt = Date.now();
    }
    // Move the card into the destination column DOM so an immediate
    // re-render (e.g. from a downstream Sheet write) reflects the move
    // even when the target column is collapsed and the card stays hidden.
    var emptyEl = toBody.querySelector(".pipe-col__empty");
    if (emptyEl) emptyEl.remove();
    toBody.appendChild(card);
    card.setAttribute("data-stage", toStage);
    if (fromBody && !fromBody.querySelector(".pipe-sticker")) {
      fromBody.innerHTML = emptyPlaceholderHtml(drag.fromStage);
    }
    updateColumnCount(region, drag.fromStage, -1);
    updateColumnCount(region, toStage, +1);
    pulseColumnDrop(region, toStage);
    stampCard(card);

    region.__pipePending = region.__pipePending || [];
    region.__pipePending.push({ jobKey: drag.jobKey, jobRef: drag.jobRef, fromStage: drag.fromStage, toStage: toStage });

    emitBoardMove({ jobKey: drag.jobKey, jobRef: drag.jobRef, fromStage: drag.fromStage, toStage: toStage });
  }

  /** Returns the adapter's outcome so a caller that needs to know whether the
   *  move was accepted (the stage menu) can wait on it. The drag path ignores
   *  it and settles on jb:write:succeeded / jb:write:failed as before. */
  function emitBoardMove(detail) {
    /* One move per role at a time, whichever control started it (Keep /
       Skip, the stage menu, a drag). Keyed by the role, not the card node,
       so a re-render that replaces the card cannot let a second, conflicting
       move through while the first is still being written. */
    var id = moveIdentity(detail.jobKey, detail.jobRef);
    if (MOVES_IN_FLIGHT[id]) {
      notify(null, "Still saving this role's last move. Try again in a moment.", "info");
      return Promise.resolve({ ok: false, handled: true, busy: true, code: "move_in_flight" });
    }
    MOVES_IN_FLIGHT[id] = true;
    var done = function (result) {
      delete MOVES_IN_FLIGHT[id];
      // Cards drawn while the move ran show it as pending; redraw them live.
      scheduleRender();
      return result;
    };
    var adapter = root.JobBoredPipelineTransitionAdapter;
    if (adapter && typeof adapter.move === "function") {
      var out;
      try {
        out = adapter.move({
          jobKey: detail.jobKey,
          jobRef: detail.jobRef,
          fromStage: detail.fromStage,
          toStage: detail.toStage,
          source: "pipeline-board",
        });
      } catch (err) {
        done(null);
        return Promise.reject(err);
      }
      return Promise.resolve(out).then(done, function (err) { done(null); throw err; });
    }
    document.dispatchEvent(new CustomEvent("jb:pipeline:move", {
      detail: detail,
    }));
    return Promise.resolve({ ok: true, mocked: true }).then(done);
  }

  /** The role a move is for: the Sheet writer's stable key when there is
   *  one (survives row reorders and re-renders), else the row index. */
  var MOVES_IN_FLIGHT = Object.create(null);
  function moveIdentity(jobKey, jobRef) {
    var ref = jobRef || jobRefForCard(jobKey);
    if (ref && ref.key) return "k:" + String(ref.key);
    return "i:" + String(jobKey);
  }

  function isMoveInFlight(jobKey, jobRef) {
    return !!MOVES_IN_FLIGHT[moveIdentity(jobKey, jobRef)];
  }

  /* ------------------------------ lifecycle ----------------------------- */

  function scheduleRender() {
    if (!shouldRun()) return;
    var region = getRegion();
    if (!region) return;
    var openMenu = '[data-action="move-to-stage"][aria-expanded="true"]';
    if (roleWorkflow() && region.querySelector(openMenu)) return;
    if (region.__pipePending && region.__pipePending.length > 0) {
      // Avoid clobbering optimistic in-flight moves.
      return;
    }
    if (region.__pipeRenderPending) return;
    region.__pipeRenderPending = true;
    ric(function () {
      region.__pipeRenderPending = false;
      try {
        if (!shouldRun()) return;
        if (roleWorkflow() && region.querySelector(openMenu)) return;
        var state = ensureStateShape(region.__pipeState || (region.__pipeState = initialState()));
        ensureShell(region, state);
        rerender(region, state);
      } catch (e) {
        if (typeof console !== "undefined" && console.warn) console.warn("[pipeline] render failed", e);
      }
    });
  }

  function clearRegion() {
    var region = getRegion();
    if (!region) return;
    if (region.__pipeUrlDialog) {
      releaseUrlDialog(region);
      document.body.classList.remove("pipe-url-modal-open");
    }
    if (region.__pipeAbort) region.__pipeAbort.abort();
    region.__pipeAbort = null;
    region.innerHTML = "";
    region.__pipeMounted = false;
    region.__pipeBound = false;
    region.__pipePending = [];
    if (region.__pipeSearchTimer) clearTimeout(region.__pipeSearchTimer);
    region.__pipeSearchTimer = null;
  }

  function observeLegacy() {
    // DS-08 / TR-20: fresh data arrives as jb:pipeline:rendered (app.js calls
    // scheduleRender on it). Under body.jb-v2 the legacy renderer builds no
    // #jobCards board, so there is nothing to observe there. Never observe the
    // document.body subtree: this region rewrites its own innerHTML on every
    // render, and a subtree observer would re-trigger scheduleRender forever
    // (a render loop that silently rebuilds every card each idle frame). Only
    // the body's class attribute is watched, for the jb-v2 flag.
    // B6: other classes flip all the time (detail-open, pipe-url-modal-open);
    // only the jb-v2 flag itself mounts or clears the board.
    var running = shouldRun();
    var bodyMo = new MutationObserver(function () {
      if (shouldRun() === running) return;
      running = shouldRun();
      if (!running) {
        clearRegion();
        return;
      }
      scheduleRender();
    });
    if (document.body) bodyMo.observe(document.body, { attributes: true, attributeFilter: ["class"] });

    root.JobBoredPipeline = root.JobBoredPipeline || {};
    root.JobBoredPipeline._observers = { bodyMo: bodyMo };

    // Drop targets / write failures are handled inside bindRegion.
  }

  function refreshMaterialsIndex(opts) {
    ensureMaterialsIndex(opts).then(function () {
      // Re-render so doc badges reflect the freshly indexed state.
      scheduleRender();
    });
  }

  /* index.html loads this file (deferred) before config.js, so at init()
     COMMAND_CENTER_CONFIG is usually still undefined and pipelineBaseUrl()
     would fall back to the default 127.0.0.1:3847. In the Mac app on another
     port that is the wrong server. Hold the first read until the config is
     there or the deferred scripts have all run (DOMContentLoaded, or load if
     that has already passed); later refreshes are unchanged. */
  function refreshMaterialsIndexOnceConfigured() {
    var started = false;
    function start() {
      if (started) return;
      started = true;
      refreshMaterialsIndex();
    }
    if (root.COMMAND_CENTER_CONFIG || document.readyState === "complete") {
      start();
      return;
    }
    document.addEventListener("DOMContentLoaded", start, { once: true });
    if (typeof root.addEventListener === "function") {
      root.addEventListener("load", start, { once: true });
    }
  }

  /* B6: jb-v2-boot-contract.js remounts on EVERY body class flip. A board
     that is already mounted has nothing to do then; data changes arrive
     through scheduleRender. */
  function mountBoard() {
    var region = getRegion();
    if (region && region.__pipeMounted) return;
    scheduleRender();
  }

  function registerWithBootContract() {
    var boot = root.JobBoredV2Boot;
    if (!boot || typeof boot.register !== "function") return false;
    boot.register({ pipeline: { mount: mountBoard, unmount: clearRegion } });
    return true;
  }

  function init() {
    root.JobBoredPipeline = root.JobBoredPipeline || {};
    root.JobBoredPipeline.scheduleRender = scheduleRender;
    root.JobBoredPipeline.clearRegion = clearRegion;
    root.JobBoredPipeline.focusSearch = focusSearch;
    root.JobBoredPipeline.focusJob = focusJob;
    // The boot contract loads after this file, so register once it exists.
    if (!registerWithBootContract()) {
      document.addEventListener("DOMContentLoaded", registerWithBootContract, { once: true });
    }
    // B3: bound once at load; the first read can start before body.jb-v2.
    document.addEventListener("jb:data:loading", function (e) { onDataEvent("loading", e); });
    document.addEventListener("jb:data:loaded", function (e) { onDataEvent("loaded", e); });
    document.addEventListener("jb:data:failed", function (e) { onDataEvent("failed", e); });
    document.addEventListener("jb:data:load-failed", function (e) { onDataEvent("failed", e); });
    // Wire the materials index once. Cards render without badges
    // until the catalog resolves; we re-render on success.
    document.addEventListener("jb:materials:changed", function () {
      refreshMaterialsIndex({ force: true });
    });
    refreshMaterialsIndexOnceConfigured();
    if (!shouldRun()) {
      // Wait for flag to flip.
      var bodyMo = new MutationObserver(function () {
        if (shouldRun()) {
          bodyMo.disconnect();
          observeLegacy();
          scheduleRender();
        }
      });
      if (document.body) bodyMo.observe(document.body, { attributes: true, attributeFilter: ["class"] });
      return;
    }
    observeLegacy();
    scheduleRender();
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init, { once: true });
  } else {
    init();
  }
})(typeof window !== "undefined" ? window : globalThis);
