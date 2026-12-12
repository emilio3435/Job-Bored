// jb-run-moment.js — the Find jobs run moment (live progress, then a result card)
// ------------------------------------------------------------
// One card under the top bar, on every view, for the run this page is
// following. While the run works it says what the worker last reported;
// when the run ends it says what the run added.
//
// Rule: a number the run did not report is left out, never estimated.
//
// Where the data comes from:
//   - The run: window.JobBoredDiscovery.runTracker (discovery-run-tracker.js)
//     through its "jobbored:job-discovery-run-updated" event. Live steps,
//     lanes and counters come from runTracker.deriveLiveRunView. A run
//     without a progress object gets elapsed time and the health line.
//   - The counts: writeResult.appended / updated, kept by the tracker as
//     leadsWritten / leadsUpdated. A run that reported no writeResult has
//     no count (writeResultReported is false), so it never reads as zero.
//   - Every failure message and fix action comes from
//     JobBoredDiscovery.status.describeDiscoveryRunStatus, the wording the
//     toasts use. ownsRunStatus() tells the status toasts when this card is
//     showing that state, so the same message is not said twice.
//
// Whose run it is: the tracker stamps every dispatch with the Sheet it was
// sent to and the signed-in account (a hash), before the request goes out.
// runTracker.canPresentRun(state) is the one gate: signed in, same Sheet,
// same account, and the worker's reported Sheet (if any) agrees. A run
// without a stamp stays private. The card renders, announces and claims
// toasts only through that gate, and re-checks it the moment the Sheet,
// the sign-in or the account changes ("jobbored:run-viewer-changed").
// Its own flags (seen, dismissed) live in sessionStorage keyed by Sheet and
// dispatch, and are cleared on sign-out.
//
// Classic script, off-by-failure, no network, no Sheet writes. Exposes
// window.JobBoredRunMoment.
(function (root) {
  "use strict";
  if (!root) return;
  var doc = root.document;

  var SEEN_KEY = "jb-run-moment:seen";
  var DISMISSED_KEY = "jb-run-moment:dismissed";
  var ACTIVE = ["pending", "running", "polling_error"];
  var TERMINAL = ["completed", "empty", "partial", "failed", "write_failed"];
  var CANCELLED = /^cancelled by user\.?$/i;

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
      var v = raw ? JSON.parse(raw) : null;
      return v && typeof v === "object" ? v : null;
    } catch (_) { return null; }
  }
  function writeJson(kind, key, value) {
    try { var s = store(kind); if (s) s.setItem(key, JSON.stringify(value)); } catch (_) { /* best-effort */ }
  }
  function removeKey(kind, key) {
    try { var s = store(kind); if (s) s.removeItem(key); } catch (_) { /* best-effort */ }
  }

  /* ---------------------- pure: identity ---------------------- */

  /**
   * One dispatch, even before the worker gave it a run ID: an unconfirmed
   * dispatch is told apart by when it was requested.
   */
  function dispatchId(state) {
    var s = state || {};
    var runId = String(s.runId || "").trim();
    if (runId) return runId;
    var at = String(s.requestedAt || s.initiatedAt || "").trim();
    return at ? "dispatch@" + at : "";
  }


  /* ---------------------- pure: progress mapping ---------------------- */

  var COUNTER_FACTS = [
    ["listingsSeen", "listing found", "listings found"],
    ["listingsProcessed", "checked", "checked"],
    ["leadsQualified", "kept so far", "kept so far"],
  ];
  var LANE_STATE_TEXT = { pending: "Waiting", running: "Running", done: "Done", skipped: "Skipped" };

  /**
   * deriveLiveRunView's output → what the card says while the run works.
   * Only fields the worker sent appear: a lane with a total but no "done"
   * says its state, not "0 of 5", and gets no bar.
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
      var text = String(lane.text || "");
      if (!Number.isInteger(lane.done) && /^0 of \d+$/.test(text)) {
        text = LANE_STATE_TEXT[lane.state] || "Running";
      }
      return { label: String(lane.label || ""), text: text, state: lane.state || "" };
    });
    // The one bar: the first lane the worker gave both a done and a total.
    var bar = null;
    for (var i = 0; i < lanes.length; i++) {
      var t = lanes[i].total;
      var d = lanes[i].done;
      if (Number.isInteger(t) && t > 0 && Number.isInteger(d) && d >= 0) {
        bar = { done: Math.min(d, t), total: t };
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
   *   boardReady the Pipeline reloaded after the run ended
   * Returns { kind: hidden|running|watching|result|finished|empty|warning|failed|cancelled, ... }.
   */
  function deriveMoment(input) {
    var i = input || {};
    var s = i.state || {};
    var status = String(s.status || "idle");
    var d = i.described || { message: "", tone: "info", action: "" };
    var base = { kind: "hidden", dispatch: dispatchId(s), status: status, tone: "info", mood: "", title: "", body: "", facts: [], lanes: [], bar: null, meta: [], note: "", actions: [] };
    var fix = d.action && d.action !== "view" ? [d.action] : [];

    if (ACTIVE.indexOf(status) !== -1 && i.settled) {
      // Not a failure: the browser stopped hearing about the run.
      return Object.assign(base, {
        kind: "watching",
        tone: "warning",
        title: status === "pending" ? "Discovery started" : "We stopped getting updates",
        body: d.message,
        actions: fix,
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
        actions: ["open_runs"],
      });
    }
    if (TERMINAL.indexOf(status) === -1) return base;

    var reported = !!s.writeResultReported;
    var written = reported ? count(s.leadsWritten) : 0;
    var updated = reported ? count(s.leadsUpdated) : 0;
    var facts = updated > 0 ? [plural(updated, "role updated", "roles updated")] : [];
    var open = i.boardReady ? ["open_pipeline"] : [];

    if (status === "failed" && CANCELLED.test(String(s.errorMessage || "").trim())) {
      return Object.assign(base, { kind: "cancelled", title: "Discovery run cancelled" });
    }
    if (d.expiredSearchKey) {
      return Object.assign(base, {
        kind: "failed",
        tone: "warning",
        title: "Your search key needs a refresh",
        body: d.message,
        actions: fix,
      });
    }
    if (status === "failed") {
      return Object.assign(base, {
        kind: "failed",
        tone: "error",
        title: "Discovery didn't finish",
        body: stripLead(d.message, "Discovery didn't finish."),
        actions: fix,
      });
    }
    if (status === "write_failed") {
      // The writer can append rows and then fail: say what was saved, and
      // keep the way to retry the rest.
      return Object.assign(base, {
        kind: "failed",
        tone: "error",
        title: written > 0 ? plural(written, "new role saved", "new roles saved") : "Roles found, but not saved",
        body: d.message,
        facts: facts,
        actions: (written > 0 ? open : []).concat(fix),
      });
    }
    if (written > 0) {
      var view = Object.assign(base, {
        kind: "result",
        tone: "ok",
        mood: "stoked",
        title: plural(written, "new role", "new roles"),
        facts: facts,
        actions: open.slice(),
      });
      if (status === "partial") {
        view.tone = "warning";
        view.note = d.message;
        view.actions = open.concat(fix);
      }
      return view;
    }
    if (status === "partial") {
      return Object.assign(base, {
        kind: "warning",
        tone: "warning",
        title: "Some sources didn't answer",
        body: d.message,
        facts: facts,
        actions: fix,
      });
    }
    if (status === "empty" || reported) {
      // Zero is confirmed: the worker said "empty", or reported appended: 0.
      return Object.assign(base, {
        kind: "empty",
        tone: "info",
        mood: "sleepy",
        title: "No new roles today",
        body: "Your searches are up to date.",
        facts: facts,
      });
    }
    // Completed without a write report: the count is unknown.
    return Object.assign(base, {
      kind: "finished",
      tone: "info",
      title: "Discovery finished",
      body: "This run didn't report how many roles it added.",
      actions: ["open_runs"],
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

  /** One key per thing worth saying: a run starting, or each settled state. */
  function announcementKey(view) {
    if (!view || view.kind === "hidden") return "";
    if (view.kind === "running") return view.dispatch + "|running";
    return [view.dispatch, view.kind, view.status, view.title, view.body, view.note].join("|");
  }

  /**
   * What a dismissal hides: this dispatch in this kind, status and fix
   * action. A later state (stopped watching with Retry status, a retried
   * write) is a different key and shows again. Running and reconnecting
   * share one key so a dismissed progress card stays dismissed.
   */
  function dismissKey(view) {
    var actions = (view.actions || []).filter(function (a) { return a !== "open_pipeline"; });
    return [view.dispatch, view.kind, view.kind === "running" ? "" : view.status, actions.join(",")].join("|");
  }

  /* ---------------------------- markup ---------------------------- */

  var ACTION_HTML = {
    open_pipeline: '<button type="button" class="jb-btn jb-btn--primary jb-btn--sm" data-run-moment-action="open_pipeline">Open Pipeline</button>',
    open_runs: '<button type="button" class="jb-btn jb-btn--secondary jb-btn--sm" data-run-moment-action="open_runs">Open runs</button>',
    retry_status: '<button type="button" class="jb-btn jb-btn--primary jb-btn--sm" data-run-moment-action="retry_status">Retry status</button>',
    open_settings: '<button type="button" class="jb-btn jb-btn--primary jb-btn--sm" data-run-moment-action="open_settings">Open settings</button>',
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
    return [view.dispatch, view.kind, view.tone, view.mood, (view.actions || []).join(",")].join("|");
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

  /* ------------------------- Open Pipeline ------------------------- */

  function prefersReducedMotion() {
    try {
      return !!(root.matchMedia && root.matchMedia("(prefers-reduced-motion: reduce)").matches);
    } catch (_) { return false; }
  }

  /**
   * Show the Pipeline view and move focus to it. The view switch jumps to
   * the top (no smooth scroll) and focuses the region without scrolling;
   * without the view API the region is brought into view — smoothly only
   * when motion is welcome — and focused. Returns true when focus landed.
   */
  function openPipeline() {
    var flowing = root.JobBoredFlowing && root.JobBoredFlowing.views;
    if (flowing && typeof flowing.show === "function") {
      // The page scrolls smoothly (html { scroll-behavior: smooth }), and the
      // view switch's "auto" jump follows it. Reduced motion jumps instantly.
      withInstantScroll(function () { flowing.show("pipeline", { focus: true }); });
    }
    var region = doc && doc.querySelector('[data-region="pipeline"]');
    if (!region) return false;
    if (doc.activeElement !== region) {
      if (!flowing && typeof region.scrollIntoView === "function") {
        // "instant", not "auto": auto follows html { scroll-behavior: smooth }.
        region.scrollIntoView({ behavior: prefersReducedMotion() ? "instant" : "smooth", block: "start" });
      }
      if (typeof region.focus === "function") {
        try { region.focus({ preventScroll: true }); } catch (_) { region.focus(); }
      }
    }
    return doc.activeElement === region || !!(region.contains && region.contains(doc.activeElement));
  }

  function withInstantScroll(fn) {
    var html = doc && doc.documentElement;
    if (!prefersReducedMotion() || !html || !html.style) { fn(); return; }
    var previous = html.style.scrollBehavior;
    html.style.scrollBehavior = "auto";
    try { fn(); } finally { html.style.scrollBehavior = previous; }
  }

  /* ------------------------- the live card ------------------------- */

  function hostEl() {
    return doc && typeof doc.querySelector === "function" ? doc.querySelector('[data-jb-host="run-moment"]') : null;
  }
  function bodyHas(cls) {
    var b = doc && doc.body;
    return !!(b && b.classList && typeof b.classList.contains === "function" && b.classList.contains(cls));
  }
  /** Signed in on the v2 dashboard, with a Sheet open. */
  function canShow() {
    return bodyHas("jb-v2") && bodyHas("jb-authed") && !!hostEl() && !!sheetId();
  }

  function tracker() {
    var rt = root.JobBoredDiscovery && root.JobBoredDiscovery.runTracker;
    return rt && rt.discoveryRunTracker ? rt : null;
  }
  function statusApi() {
    return (root.JobBoredDiscovery && root.JobBoredDiscovery.status) || null;
  }
  function sheetId() {
    try {
      var api = root.JobBored;
      var id = api && typeof api.getSheetId === "function" ? api.getSheetId() : "";
      return typeof id === "string" ? id.trim() : "";
    } catch (_) { return ""; }
  }

  var rendered = { sig: "", copy: "", dispatch: "", kind: "" };
  var announcedKey = "";
  var tick = null;
  var dataLoadSeq = 0;
  var terminalSeq = Object.create(null);
  var wasAuthed = false;

  function signedIn() {
    var rt = tracker();
    if (rt && typeof rt.readRunViewer === "function") {
      try { return !!rt.readRunViewer().signedIn; } catch (_) { return false; }
    }
    return bodyHas("jb-authed");
  }

  function flagKey(sheet, view) { return sheet + "|" + view.dispatch; }
  function isSeen(sheet, view) { return !!(readJson("session", SEEN_KEY) || {})[flagKey(sheet, view)]; }
  function markSeen(sheet, view) {
    var m = readJson("session", SEEN_KEY) || {};
    if (m[flagKey(sheet, view)]) return;
    m[flagKey(sheet, view)] = 1;
    writeJson("session", SEEN_KEY, m);
  }
  function isDismissed(sheet, view) {
    return !!(readJson("session", DISMISSED_KEY) || {})[sheet + "|" + dismissKey(view)];
  }
  function setDismissed(sheet, view) {
    var m = readJson("session", DISMISSED_KEY) || {};
    m[sheet + "|" + dismissKey(view)] = 1;
    writeJson("session", DISMISSED_KEY, m);
  }

  /** The tracker state and whether this viewer may see it, or null. */
  function context() {
    var rt = tracker();
    if (!rt) return null;
    var t = rt.discoveryRunTracker;
    var state = t.getState() || {};
    var status = String(state.status || "idle");
    var presentable = false;
    try {
      presentable = typeof rt.canPresentRun === "function" && !!rt.canPresentRun(state);
    } catch (_) { presentable = false; }
    var id = dispatchId(state);
    if (presentable && TERMINAL.indexOf(status) !== -1 && id && terminalSeq[id] === undefined) {
      terminalSeq[id] = dataLoadSeq;
    }
    return {
      rt: rt,
      t: t,
      state: state,
      status: status,
      current: sheetId(),
      presentable: presentable,
    };
  }

  /**
   * The view this page shows now, or hidden. claim: the status toast is
   * about to show this state, so a terminal outcome shown here counts as
   * seen (it stays on the card after the tracker marks it acknowledged).
   */
  function currentView(ctx, nowMs, claim) {
    var hidden = { kind: "hidden" };
    if (!ctx || !canShow()) return hidden;
    var state = ctx.state;
    if (!dispatchId(state)) return hidden;
    // Run privacy: the one gate (runTracker.canPresentRun). Fails closed.
    if (!ctx.presentable) return hidden;
    var api = statusApi();
    var described = api && typeof api.describeDiscoveryRunStatus === "function" ? api.describeDiscoveryRunStatus(state) : null;
    var id = dispatchId(state);
    var view = deriveMoment({
      state: state,
      live: typeof ctx.rt.deriveLiveRunView === "function" ? ctx.rt.deriveLiveRunView(state, nowMs) : null,
      described: described,
      settled: typeof ctx.t.isSettled === "function" ? !!ctx.t.isSettled() : false,
      boardReady: terminalSeq[id] !== undefined && dataLoadSeq > terminalSeq[id],
    });
    if (view.kind === "hidden") return hidden;
    if (TERMINAL.indexOf(ctx.status) !== -1) {
      // An outcome shows when this page watched the run, or when it is
      // still unshown (the toast used to carry it after a reload).
      if (!isSeen(ctx.current, view)) {
        if (state.terminalAcknowledged && !claim) return hidden;
        markSeen(ctx.current, view);
      }
    } else {
      markSeen(ctx.current, view);
    }
    if (isDismissed(ctx.current, view)) return hidden;
    return view;
  }

  function announce(text) {
    var a11y = root.JobBoredA11y;
    if (!text || !a11y || !a11y.live || typeof a11y.live.announce !== "function") return;
    // Recorded so a Sheet or account change can blank the live region.
    var rt = tracker();
    if (rt && typeof rt.noteRunAnnouncement === "function") rt.noteRunAnnouncement(text);
    a11y.live.announce(text);
  }

  /** Sign-out (or any loss of the signed-in dashboard) forgets the card's flags. */
  function syncSession() {
    var authed = signedIn() && bodyHas("jb-authed");
    if (wasAuthed && !authed) {
      removeKey("session", SEEN_KEY);
      removeKey("session", DISMISSED_KEY);
      announcedKey = "";
    }
    wasAuthed = authed;
  }

  var lastView = { kind: "hidden" };

  var render = safe(function () {
    syncSession();
    var host = hostEl();
    if (!host) return;
    var ctx = context();
    var view = currentView(ctx, Date.now(), false);
    lastView = view;
    if (view.kind === "hidden") {
      if (host.innerHTML) host.innerHTML = "";
      rendered = { sig: "", copy: "", dispatch: "", kind: "" };
      syncTick(false);
      return;
    }
    var sig = frameSignature(view);
    var copy = copyHtml(view);
    var card = host.querySelector && host.querySelector(".jb-run-moment");
    if (card && rendered.sig === sig) {
      if (rendered.copy !== copy) {
        var copyEl = card.querySelector("[data-run-moment-copy]");
        if (copyEl) copyEl.innerHTML = copy;
        rendered.copy = copy;
      }
    } else {
      var enter = rendered.dispatch !== view.dispatch || rendered.kind !== view.kind;
      host.innerHTML = html(view, { enter: enter });
      rendered = { sig: sig, copy: copy, dispatch: view.dispatch, kind: view.kind };
    }
    var key = ctx.current + "|" + announcementKey(view);
    if (announcedKey !== key) {
      announcedKey = key;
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
    var api = statusApi();
    if (action === "dismiss") {
      if (lastView.kind !== "hidden") setDismissed(sheetId(), lastView);
      render();
      return;
    }
    if (action === "open_pipeline") {
      // The result stays: it is dismissed only with its close button.
      openPipeline();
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

  /**
   * For discovery-status-handoff.js, before it toasts the tracker's state:
   *   - true when this card shows that state now (same message, same fix
   *     action), so the toast would only repeat it;
   *   - false otherwise (dismissed, no card, or a run this viewer may not
   *     see — the handoff's own canPresentRun gate keeps that one quiet).
   */
  function ownsRunStatus() {
    try {
      syncSession();
      if (!canShow()) return false;
      var ctx = context();
      if (!ctx || !ctx.presentable || !dispatchId(ctx.state)) return false;
      return currentView(ctx, Date.now(), true).kind !== "hidden";
    } catch (_) { return false; }
  }

  var start = safe(function () {
    if (!doc || typeof doc.addEventListener !== "function") return;
    doc.addEventListener("jobbored:job-discovery-run-updated", render);
    // Sheet switch, sign-out or account change: re-check the gate now.
    doc.addEventListener("jobbored:run-viewer-changed", render);
    doc.addEventListener("jb:data:loaded", function () { dataLoadSeq += 1; render(); });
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
    dispatchId: dispatchId,
    progressFromLiveView: progressFromLiveView,
    deriveMoment: deriveMoment,
    announcement: announcement,
    announcementKey: announcementKey,
    dismissKey: dismissKey,
    html: html,
    openPipeline: openPipeline,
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
