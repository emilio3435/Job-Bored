// jb-run-moment.js — the Find jobs run moment (live progress, then a result card)
// ------------------------------------------------------------
// One card under the top bar, on every view, for the run this page is
// following. While the run works it says what the worker last reported;
// when the run ends it says what the run added, with "See them" for the
// new cards on the board.
//
// Where the data comes from (nothing here is invented):
//   - The run: window.JobBoredDiscovery.runTracker (discovery-run-tracker.js)
//     through its "jobbored:job-discovery-run-updated" event. Live steps,
//     lanes and counters come from runTracker.deriveLiveRunView, the same
//     view-model the drawer and the Runs row render. A run without a
//     progress object gets the honest indeterminate line (elapsed time and
//     the last health text), never a made-up number.
//   - The counts: writeResult.appended / updated / skippedDuplicates, kept
//     by the tracker as leadsWritten / leadsUpdated / leadsSkippedDuplicates.
//     "Show salary" and "remote" are read from the new rows themselves
//     (Salary column G, Work Mode column Z) and shown only when the rows
//     this page can name match the worker's appended count exactly.
//   - The new rows: the Pipeline's row keys are remembered when the run
//     starts (localStorage "jb-run-moment:baseline"), and the rows that are
//     not in that list after the board reloads are the run's new roles.
//   - Every failure message and fix action comes from
//     JobBoredDiscovery.status.describeDiscoveryRunStatus, the same wording
//     the toasts used. While this card is on the page the status toasts
//     stay quiet (ownsRunStatus), so nothing says the same thing twice.
//
// Classic script, off-by-failure, no network, no Sheet writes. Exposes
// window.JobBoredRunMoment.
(function (root) {
  "use strict";
  if (!root) return;
  var doc = root.document;

  var BASELINE_KEY = "jb-run-moment:baseline";
  var SEEN_KEY = "jb-run-moment:seen";
  var DISMISSED_KEY = "jb-run-moment:dismissed";
  var MAX_BASELINE_KEYS = 5000;
  var ACTIVE = ["pending", "running", "polling_error"];
  var TERMINAL = ["completed", "empty", "partial", "failed", "write_failed"];
  // Pipeline sizes worth a proud bean when a run carries the board past one.
  var MILESTONES = [25, 50, 100, 250, 500, 1000];
  // Phases after which the worker may already have written rows: a baseline
  // taken this late could already hold the run's own roles.
  var LATE_PHASES = ["write", "learn"];

  function warn(err) {
    try { root.console && root.console.warn("[jb-run-moment]", err); } catch (_) { /* */ }
  }
  function safe(fn) {
    return function () {
      try { return fn.apply(this, arguments); } catch (err) { warn(err); return undefined; }
    };
  }
  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }
  function count(n) {
    var v = Number(n);
    return Number.isFinite(v) && v > 0 ? Math.floor(v) : 0;
  }
  function plural(n, one, many) {
    return n + " " + (n === 1 ? one : many);
  }

  /* ---------------------------- storage ---------------------------- */

  function store(kind) {
    try { return kind === "session" ? root.sessionStorage : root.localStorage; } catch (_) { return null; }
  }
  function readJson(kind, key) {
    try {
      var s = store(kind);
      var raw = s && s.getItem(key);
      return raw ? JSON.parse(raw) : null;
    } catch (_) { return null; }
  }
  function writeJson(kind, key, value) {
    try { var s = store(kind); if (s) s.setItem(key, JSON.stringify(value)); } catch (_) { /* best-effort */ }
  }

  /* ------------------------- pure: row keys ------------------------- */

  /** A link as a row identity: no fragment, no trailing slash, any case. */
  function normalizeLink(url) {
    var s = String(url == null ? "" : url).trim();
    if (!s) return "";
    s = s.replace(/#.*$/, "").replace(/\/+$/, "");
    return s.toLowerCase();
  }

  /** The key a Pipeline row is remembered by: its link, else title + company. */
  function rowKey(job) {
    if (!job) return "";
    var link = normalizeLink(job.link);
    if (link) return "l:" + link;
    var title = String(job.title || "").trim().toLowerCase();
    var company = String(job.company || "").trim().toLowerCase();
    return title || company ? "t:" + title + "|" + company : "";
  }

  function baselineFrom(jobs) {
    var keys = [];
    var list = Array.isArray(jobs) ? jobs : [];
    for (var i = 0; i < list.length && keys.length < MAX_BASELINE_KEYS; i++) {
      var k = rowKey(list[i]);
      if (k) keys.push(k);
    }
    return keys;
  }

  /** A row the worker just wrote sits in the first stage. */
  function isFirstStage(job) {
    var s = String((job && job.status) || "").trim().toLowerCase();
    return s === "" || s === "new" || s === "discovered";
  }

  /**
   * The rows that were not on the board when the run started, in board
   * order. Each entry is { index, job }; index is the Pipeline job key.
   */
  function newRowsSince(jobs, baselineKeys) {
    if (!Array.isArray(jobs) || !Array.isArray(baselineKeys)) return [];
    var known = Object.create(null);
    baselineKeys.forEach(function (k) { known[k] = true; });
    var out = [];
    jobs.forEach(function (job, index) {
      var k = rowKey(job);
      if (!k || known[k] || !isFirstStage(job)) return;
      out.push({ index: index, job: job });
    });
    return out;
  }

  /**
   * Counts for the result card. written/updated/duplicates come from the
   * run; salary/remote from the new rows, only when those rows are exactly
   * the run's appended rows (identified). Absent data is null, never 0.
   */
  function deriveCounts(state, rows, baselineAvailable, boardSizeBefore, boardSizeAfter) {
    var s = state || {};
    var written = count(s.leadsWritten);
    var updated = count(s.leadsUpdated);
    var dupRaw = s.leadsSkippedDuplicates;
    var duplicates = Number.isFinite(dupRaw) && dupRaw >= 0 ? Math.floor(dupRaw) : null;
    var list = Array.isArray(rows) ? rows : [];
    var identified = !!baselineAvailable && written > 0 && list.length === written;
    var salary = null;
    var remote = null;
    var firstKey = null;
    var milestone = null;
    if (identified) {
      salary = 0;
      remote = 0;
      list.forEach(function (r) {
        var job = r.job || {};
        if (job.salary != null && String(job.salary).trim() !== "") salary += 1;
        if (String(job.workMode || "").trim().toLowerCase() === "remote") remote += 1;
      });
      firstKey = list[0].index;
      var before = Number(boardSizeBefore);
      var after = Number(boardSizeAfter);
      if (Number.isFinite(before) && Number.isFinite(after)) {
        MILESTONES.forEach(function (m) {
          if (before < m && after >= m) milestone = m;
        });
      }
    }
    return {
      written: written,
      updated: updated,
      duplicates: duplicates,
      salary: salary,
      remote: remote,
      identified: identified,
      firstKey: firstKey,
      milestone: milestone,
    };
  }

  /** The short facts under a result, only the ones the data supports. */
  function resultFacts(c) {
    var facts = [];
    if (c.salary != null && c.salary > 0) facts.push(c.salary + " show salary");
    if (c.remote != null && c.remote > 0) facts.push(c.remote + " remote");
    if (c.updated > 0) facts.push(plural(c.updated, "role updated", "roles updated"));
    if (c.duplicates != null && c.duplicates > 0) facts.push(c.duplicates + " skipped as duplicates");
    return facts;
  }

  /* ---------------------- pure: progress mapping ---------------------- */

  var COUNTER_FACTS = [
    ["listingsSeen", "listing found", "listings found"],
    ["listingsProcessed", "checked", "checked"],
    ["leadsQualified", "kept so far", "kept so far"],
  ];

  /**
   * deriveLiveRunView's output → what the card says while the run works.
   * Only fields the worker sent appear; a legacy view has no lanes and no
   * counters, so the card falls back to elapsed time and the health line.
   */
  function progressFromLiveView(view) {
    var v = view || {};
    var lanes = Array.isArray(v.lanes) ? v.lanes : [];
    var counters = Array.isArray(v.counters) ? v.counters : [];
    var byKey = {};
    counters.forEach(function (c) { if (c && c.key) byKey[c.key] = c.value; });
    var facts = [];
    COUNTER_FACTS.forEach(function (f) {
      var n = byKey[f[0]];
      if (Number.isInteger(n) && n >= 0) facts.push(n + " " + (n === 1 ? f[1] : f[2]));
    });
    var laneLines = lanes.slice(0, 3).map(function (lane) {
      return { label: String(lane.label || ""), text: String(lane.text || ""), state: lane.state || "" };
    });
    // The one bar: the first lane the worker gave a total for.
    var bar = null;
    for (var i = 0; i < lanes.length; i++) {
      var t = lanes[i].total;
      if (Number.isInteger(t) && t > 0) {
        var d = Number.isInteger(lanes[i].done) ? Math.min(lanes[i].done, t) : 0;
        bar = { done: d, total: t };
        break;
      }
    }
    var live = v.mode === "live";
    return {
      live: live,
      title: live ? String(v.headline || "Working") : "Searching for new roles",
      lanes: laneLines,
      facts: facts,
      bar: bar,
      elapsed: String(v.elapsedText || ""),
      health: String((v.health && v.health.text) || ""),
      healthKey: String((v.health && v.health.key) || ""),
    };
  }

  /* ------------------------ pure: the view ------------------------ */

  var CANCELLED = /^cancelled by user\.?$/i;

  function stripLead(message, lead) {
    var m = String(message || "");
    return m.indexOf(lead) === 0 ? m.slice(lead.length).trim() : m;
  }

  /**
   * Everything the card shows, from plain inputs:
   *   state      tracker snapshot
   *   live       deriveLiveRunView(state, now)
   *   described  describeDiscoveryRunStatus(state)
   *   settled    tracker.isSettled() — the browser stopped watching
   *   counts     deriveCounts(...) for a terminal run
   * Returns { kind: hidden|running|watching|result|empty|warning|failed|cancelled, ... }.
   */
  function deriveMoment(input) {
    var i = input || {};
    var s = i.state || {};
    var status = String(s.status || "idle");
    var d = i.described || { message: "", tone: "info", action: "" };
    var base = { kind: "hidden", runId: String(s.runId || ""), tone: "info", mood: "", title: "", body: "", facts: [], lanes: [], bar: null, meta: [], note: "", actions: [] };

    if (ACTIVE.indexOf(status) !== -1 && i.settled) {
      // Not a failure: the browser stopped hearing about the run.
      return Object.assign(base, {
        kind: "watching",
        tone: "warning",
        title: status === "pending" ? "Discovery started" : "We stopped getting updates",
        body: d.message,
        actions: d.action ? [d.action] : [],
      });
    }
    if (ACTIVE.indexOf(status) !== -1) {
      var p = progressFromLiveView(i.live);
      var meta = [];
      if (p.elapsed) meta.push("Running for " + p.elapsed);
      if (p.health) meta.push(p.health);
      return Object.assign(base, {
        kind: "running",
        tone: p.healthKey === "stalled" || p.healthKey === "lost" || status === "polling_error" ? "warning" : "info",
        mood: "curious",
        title: p.title,
        lanes: p.lanes,
        facts: p.facts,
        bar: p.bar,
        meta: meta,
        live: p.live,
        actions: ["open_runs"],
      });
    }
    if (TERMINAL.indexOf(status) === -1) return base;

    var c = i.counts || deriveCounts(s, [], false);
    if (status === "failed" && CANCELLED.test(String(s.errorMessage || "").trim())) {
      return Object.assign(base, { kind: "cancelled", title: "Discovery run cancelled" });
    }
    if (d.expiredSearchKey) {
      return Object.assign(base, {
        kind: "failed",
        tone: "warning",
        title: "Your search key needs a refresh",
        body: d.message,
        actions: d.action ? [d.action] : [],
      });
    }
    if (status === "failed") {
      return Object.assign(base, {
        kind: "failed",
        tone: "error",
        title: "Discovery didn't finish",
        body: stripLead(d.message, "Discovery didn't finish."),
        actions: d.action ? [d.action] : [],
      });
    }
    if (status === "write_failed") {
      return Object.assign(base, {
        kind: "failed",
        tone: "error",
        title: "Roles found, but not saved",
        body: d.message,
        actions: d.action ? [d.action] : [],
      });
    }
    if (c.written > 0) {
      var view = Object.assign(base, {
        kind: "result",
        tone: "ok",
        mood: c.milestone ? "proud" : "stoked",
        title: plural(c.written, "new role", "new roles"),
        facts: resultFacts(c),
        firstKey: c.firstKey,
        actions: ["see_them"],
      });
      if (c.milestone) view.body = "Your Pipeline just passed " + c.milestone + " roles.";
      if (status === "partial") {
        view.tone = "warning";
        view.note = d.message;
        view.actions = ["see_them", "open_runs"];
      }
      return view;
    }
    if (status === "partial") {
      return Object.assign(base, {
        kind: "warning",
        tone: "warning",
        title: "Some sources didn't answer",
        body: d.message,
        facts: resultFacts(c),
        actions: d.action ? [d.action] : [],
      });
    }
    // completed or empty with nothing new: a kind zero, not a failure.
    return Object.assign(base, {
      kind: "empty",
      tone: "info",
      mood: "sleepy",
      title: "No new roles today",
      body: "Your searches are up to date.",
      facts: resultFacts(c),
    });
  }

  /** A one-sentence announcement for a view, for the polite live region. */
  function announcement(view) {
    if (!view || view.kind === "hidden") return "";
    if (view.kind === "running") return "Discovery started. Searching for new roles.";
    var parts = [view.title];
    if (view.facts && view.facts.length) parts.push(view.facts.join(", "));
    if (view.body) parts.push(view.body);
    if (view.note) parts.push(view.note);
    return parts
      .map(function (p) { return String(p).trim().replace(/[.\s]+$/, ""); })
      .filter(Boolean)
      .join(". ") + ".";
  }

  /* ---------------------------- markup ---------------------------- */

  var ACTION_HTML = {
    see_them: '<button type="button" class="jb-btn jb-btn--primary jb-btn--sm" data-run-moment-action="see_them">See them</button>',
    open_runs: '<button type="button" class="jb-btn jb-btn--secondary jb-btn--sm" data-run-moment-action="open_runs">Open runs</button>',
    retry_status: '<button type="button" class="jb-btn jb-btn--primary jb-btn--sm" data-run-moment-action="retry_status">Retry status</button>',
    open_settings: '<button type="button" class="jb-btn jb-btn--primary jb-btn--sm" data-run-moment-action="open_settings">Open settings</button>',
    view: '<button type="button" class="jb-btn jb-btn--primary jb-btn--sm" data-run-moment-action="see_them">See them</button>',
  };
  var CLOSE_SVG = '<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" focusable="false"><path d="M4 4l8 8M12 4l-8 8" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>';

  /** The part of the card that changes while a run works. */
  function copyHtml(view) {
    var parts = ['<p class="jb-run-moment__title" data-kind="' + esc(view.kind) + '">' + esc(view.title) + "</p>"];
    if (view.body) parts.push('<p class="jb-run-moment__body">' + esc(view.body) + "</p>");
    if (view.lanes && view.lanes.length) {
      parts.push('<ul class="jb-run-moment__lanes">');
      view.lanes.forEach(function (lane) {
        parts.push('<li data-state="' + esc(lane.state) + '"><span class="jb-run-moment__lane-label">' + esc(lane.label) + '</span> <span class="jb-run-moment__lane-value">' + esc(lane.text) + "</span></li>");
      });
      parts.push("</ul>");
    }
    if (view.bar) {
      parts.push('<progress class="jb-run-moment__bar" max="' + view.bar.total + '" value="' + view.bar.done + '" aria-hidden="true"></progress>');
    }
    if (view.facts && view.facts.length) {
      parts.push('<ul class="jb-run-moment__facts">');
      view.facts.forEach(function (f) { parts.push("<li>" + esc(f) + "</li>"); });
      parts.push("</ul>");
    }
    if (view.note) parts.push('<p class="jb-run-moment__note">' + esc(view.note) + "</p>");
    if (view.meta && view.meta.length) {
      parts.push('<p class="jb-run-moment__meta">');
      view.meta.forEach(function (m) { parts.push("<span>" + esc(m) + "</span>"); });
      parts.push("</p>");
    }
    return parts.join("");
  }

  /** Stable across ticks: changes only when the frame around the copy does. */
  function frameSignature(view) {
    return [view.kind, view.tone, view.mood, (view.actions || []).join(",")].join("|");
  }

  function html(view, opts) {
    if (!view || view.kind === "hidden") return "";
    var enter = opts && opts.enter;
    var actions = (view.actions || []).map(function (a) { return ACTION_HTML[a] || ""; }).join("");
    return (
      '<section class="jb-run-moment" data-kind="' + esc(view.kind) + '" data-tone="' + esc(view.tone) + '"' +
      (enter ? " data-enter" : "") +
      ' aria-label="Discovery run">' +
      (view.mood
        ? '<jb-bean class="jb-run-moment__bean" mood="' + esc(view.mood) + '" size="44" decorative></jb-bean>'
        : "") +
      '<div class="jb-run-moment__copy" data-run-moment-copy>' + copyHtml(view) + "</div>" +
      (actions ? '<div class="jb-run-moment__actions">' + actions + "</div>" : "") +
      '<button type="button" class="jb-btn jb-btn--ghost jb-btn--icon jb-btn--sm jb-run-moment__close" data-run-moment-action="dismiss" aria-label="Dismiss">' + CLOSE_SVG + "</button>" +
      "</section>"
    );
  }

  /* ------------------------- "See them" ------------------------- */

  function prefersReducedMotion() {
    try {
      return !!(root.matchMedia && root.matchMedia("(prefers-reduced-motion: reduce)").matches);
    } catch (_) { return false; }
  }

  function cssEscape(v) {
    var s = String(v);
    if (root.CSS && typeof root.CSS.escape === "function") return root.CSS.escape(s);
    return s.replace(/["\\]/g, "\\$&");
  }

  /**
   * Show the Pipeline and land on the first new card. pipeline.js's
   * focusJob opens its column, selects it and scrolls smoothly; under
   * reduced motion the card is then put in view at once, which ends the
   * smooth scroll. Without a card to name, the board itself comes into
   * view. Returns "card" or "board".
   */
  function seeThem(view) {
    var reduced = prefersReducedMotion();
    var flowing = root.JobBoredFlowing && root.JobBoredFlowing.views;
    if (flowing && typeof flowing.show === "function") flowing.show("pipeline", { focus: false });
    var pipe = root.JobBoredPipeline;
    var key = view && view.firstKey != null ? String(view.firstKey) : "";
    var behavior = reduced ? "auto" : "smooth";
    if (key && pipe && typeof pipe.focusJob === "function") {
      var landed = pipe.focusJob(key);
      if (reduced || !landed) {
        root.setTimeout(function () {
          var card = doc && doc.querySelector('.pipe-sticker[data-stable-key="' + cssEscape(key) + '"]');
          if (card && typeof card.scrollIntoView === "function") {
            card.scrollIntoView({ behavior: behavior, block: "center" });
          }
        }, 30);
      }
      return "card";
    }
    var board = doc && doc.querySelector('[data-region="pipeline"]');
    if (board && typeof board.scrollIntoView === "function") {
      board.scrollIntoView({ behavior: behavior, block: "start" });
    }
    return "board";
  }

  /* ------------------------- the live card ------------------------- */

  function hostEl() {
    return doc && typeof doc.querySelector === "function" ? doc.querySelector('[data-jb-host="run-moment"]') : null;
  }
  function bodyHas(cls) {
    var b = doc && doc.body;
    return !!(b && b.classList && typeof b.classList.contains === "function" && b.classList.contains(cls));
  }
  /** The card shows only on the signed-in v2 dashboard. */
  function canShow() {
    return bodyHas("jb-v2") && bodyHas("jb-authed") && !!hostEl();
  }

  function tracker() {
    var rt = root.JobBoredDiscovery && root.JobBoredDiscovery.runTracker;
    return rt && rt.discoveryRunTracker ? rt : null;
  }
  function statusApi() {
    return (root.JobBoredDiscovery && root.JobBoredDiscovery.status) || null;
  }
  function jobsNow() {
    try {
      var api = root.JobBored;
      var jobs = api && typeof api.getPipelineJobs === "function" ? api.getPipelineJobs() : null;
      return Array.isArray(jobs) ? jobs : null;
    } catch (_) { return null; }
  }
  function sheetId() {
    try {
      var api = root.JobBored;
      var id = api && typeof api.getSheetId === "function" ? api.getSheetId() : "";
      return typeof id === "string" ? id.trim() : "";
    } catch (_) { return ""; }
  }

  var dataLoaded = false;
  var baselineRunId = "";
  var rendered = { sig: "", copy: "", runId: "", kind: "" };
  var announced = { key: "" };
  var tick = null;

  function seenMap() { return readJson("session", SEEN_KEY) || {}; }
  function markSeen(runId) {
    if (!runId) return;
    var m = seenMap();
    if (m[runId]) return;
    m[runId] = 1;
    writeJson("session", SEEN_KEY, m);
  }
  function dismissKey(view) { return view.runId + ":" + (view.kind === "running" || view.kind === "watching" ? "live" : "outcome"); }
  function isDismissed(view) {
    var m = readJson("session", DISMISSED_KEY) || {};
    return !!m[dismissKey(view)];
  }
  function setDismissed(view) {
    var m = readJson("session", DISMISSED_KEY) || {};
    m[dismissKey(view)] = 1;
    writeJson("session", DISMISSED_KEY, m);
  }

  /** Remember the board as it is when the run starts. */
  function maybeCaptureBaseline(state, live) {
    var runId = String(state.runId || "");
    if (!runId || baselineRunId === runId) return;
    var saved = readJson("local", BASELINE_KEY);
    if (saved && saved.runId === runId) { baselineRunId = runId; return; }
    var phase = live && live.phaseKey ? String(live.phaseKey) : "";
    if (LATE_PHASES.indexOf(phase) !== -1) return;
    var jobs = jobsNow();
    if (!jobs || (!jobs.length && !dataLoaded)) return;
    writeJson("local", BASELINE_KEY, { runId: runId, sheetId: sheetId(), size: jobs.length, keys: baselineFrom(jobs) });
    baselineRunId = runId;
  }

  function countsFor(state) {
    var saved = readJson("local", BASELINE_KEY);
    var usable = !!(saved && saved.runId === state.runId && Array.isArray(saved.keys) && (!saved.sheetId || saved.sheetId === sheetId()));
    var jobs = jobsNow();
    var rows = usable && jobs ? newRowsSince(jobs, saved.keys) : [];
    return deriveCounts(state, rows, usable && !!jobs, usable ? saved.size : null, jobs ? jobs.length : null);
  }

  /** The current view, or a hidden one when this page should stay quiet. */
  function currentView(nowMs) {
    var rt = tracker();
    if (!rt) return { kind: "hidden" };
    var t = rt.discoveryRunTracker;
    var state = t.getState() || {};
    var status = String(state.status || "idle");
    var runId = String(state.runId || "");
    var live = typeof rt.deriveLiveRunView === "function" ? rt.deriveLiveRunView(state, nowMs) : null;
    var api = statusApi();
    var described = api && typeof api.describeDiscoveryRunStatus === "function" ? api.describeDiscoveryRunStatus(state) : null;
    var settled = typeof t.isSettled === "function" ? !!t.isSettled() : false;
    var active = ACTIVE.indexOf(status) !== -1;
    if (active) {
      markSeen(runId || "unconfirmed");
      if (!settled) maybeCaptureBaseline(state, live);
    } else if (TERMINAL.indexOf(status) !== -1) {
      // An outcome shows when this page watched the run, or when it is
      // still unshown after a reload (the toast used to carry it).
      if (!seenMap()[runId]) {
        if (state.terminalAcknowledged) return { kind: "hidden" };
        markSeen(runId);
      }
    }
    var view = deriveMoment({
      state: state,
      live: live,
      described: described,
      settled: settled,
      counts: TERMINAL.indexOf(status) !== -1 ? countsFor(state) : null,
    });
    if (view.kind !== "hidden" && !view.runId) view.runId = "unconfirmed";
    if (view.kind !== "hidden" && isDismissed(view)) return { kind: "hidden" };
    return view;
  }

  function announce(text) {
    var a11y = root.JobBoredA11y;
    if (text && a11y && a11y.live && typeof a11y.live.announce === "function") a11y.live.announce(text);
  }

  var lastView = { kind: "hidden" };

  var render = safe(function () {
    var host = hostEl();
    if (!host) return;
    var view = canShow() ? currentView(Date.now()) : { kind: "hidden" };
    lastView = view;
    if (view.kind === "hidden") {
      if (host.innerHTML) host.innerHTML = "";
      rendered = { sig: "", copy: "", runId: "", kind: "" };
      syncTick(false);
      return;
    }
    var sig = view.runId + "|" + frameSignature(view);
    var copy = copyHtml(view);
    var card = host.querySelector && host.querySelector(".jb-run-moment");
    if (card && rendered.sig === sig) {
      if (rendered.copy !== copy) {
        var copyEl = card.querySelector("[data-run-moment-copy]");
        if (copyEl) copyEl.innerHTML = copy;
        rendered.copy = copy;
      }
    } else {
      var enter = rendered.runId !== view.runId || rendered.kind !== view.kind;
      host.innerHTML = html(view, { enter: enter });
      rendered = { sig: sig, copy: copy, runId: view.runId, kind: view.kind };
    }
    var key = view.runId + ":" + (view.kind === "running" ? "running" : view.kind === "watching" ? "watching" : "outcome");
    if (announced.key !== key) {
      announced.key = key;
      announce(announcement(view));
    }
    syncTick(view.kind === "running");
  });

  function syncTick(on) {
    if (on && !tick && typeof root.setInterval === "function") tick = root.setInterval(render, 1000);
    else if (!on && tick) { root.clearInterval(tick); tick = null; }
  }

  var onAction = safe(function (e) {
    var target = e && e.target;
    var btn = target && typeof target.closest === "function" ? target.closest("[data-run-moment-action]") : null;
    if (!btn) return;
    var action = btn.getAttribute("data-run-moment-action");
    var view = lastView;
    var api = statusApi();
    if (action === "dismiss") {
      setDismissed(view);
      render();
      return;
    }
    if (action === "see_them") {
      seeThem(view);
      setDismissed(view);
      render();
      return;
    }
    if (action === "open_runs") {
      var runs = doc.getElementById("runsBtn");
      if (runs && typeof runs.click === "function") runs.click();
      return;
    }
    if (action === "retry_status" && api && typeof api.retryDiscoveryStatusConnection === "function") {
      api.retryDiscoveryStatusConnection();
      return;
    }
    if (action === "open_settings" && api && typeof api.openSettingsForDiscoveryWebhook === "function") {
      void api.openSettingsForDiscoveryWebhook();
    }
  });

  /** For discovery-status-handoff.js: the card carries the run's message. */
  function ownsRunStatus() {
    try {
      if (!canShow()) return false;
      // Saying yes is a promise to show this run, even if its outcome is
      // marked shown before the card's next render.
      var rt = tracker();
      var state = rt ? rt.discoveryRunTracker.getState() || {} : {};
      var status = String(state.status || "");
      if (ACTIVE.indexOf(status) !== -1 || TERMINAL.indexOf(status) !== -1) {
        markSeen(String(state.runId || "") || "unconfirmed");
      }
      return true;
    } catch (_) { return false; }
  }

  var start = safe(function () {
    if (!doc || typeof doc.addEventListener !== "function") return;
    doc.addEventListener("jobbored:job-discovery-run-updated", render);
    doc.addEventListener("jb:data:loaded", function () { dataLoaded = true; render(); });
    doc.addEventListener("jb:pipeline:rendered", function () { if (lastView.kind === "result" || lastView.kind === "running") render(); });
    var host = hostEl();
    if (host && typeof host.addEventListener === "function") host.addEventListener("click", onAction);
    if (typeof root.MutationObserver === "function" && doc.body) {
      new root.MutationObserver(render).observe(doc.body, { attributes: true, attributeFilter: ["class"] });
    }
    // The run tracker loads after this script; look again once it has.
    if (typeof root.addEventListener === "function") root.addEventListener("load", render);
    render();
  });

  root.JobBoredRunMoment = {
    ready: true,
    normalizeLink: normalizeLink,
    rowKey: rowKey,
    baselineFrom: baselineFrom,
    newRowsSince: newRowsSince,
    deriveCounts: deriveCounts,
    resultFacts: resultFacts,
    progressFromLiveView: progressFromLiveView,
    deriveMoment: deriveMoment,
    announcement: announcement,
    html: html,
    seeThem: seeThem,
    prefersReducedMotion: prefersReducedMotion,
    ownsRunStatus: ownsRunStatus,
    render: render,
  };

  if (doc && doc.readyState === "loading" && typeof doc.addEventListener === "function") {
    doc.addEventListener("DOMContentLoaded", start);
  } else {
    start();
  }
})(typeof window !== "undefined" ? window : this);
