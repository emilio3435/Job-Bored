// jb-milestones.js — Milestone moments (PAINT, owner: lane T; SPEC §3.5)
// ------------------------------------------------------------
// A one-time card with the proud bean the first time a role reaches
// phone screen, interview or offer. Mounts into the fixed
// [data-jb-host="milestone"] layer (index.html); the host has no
// aria-live, so the card brings its own polite status line.
//
// Where the data comes from (keep this working when the morning page
// is rebuilt):
//   - The trigger is `jb:write:succeeded` with detail.kind
//     "pipeline:move" and detail.toStage (pipeline-transition-adapter.js
//     settleSuccess, flowing-writes.js moveStage). Stage keys are the
//     stage-registry ones: "phone-screen", "interviewing", "offer".
//   - The sentence counts come from window.JobBored.getPipelineJobs()
//     (app.js): roles with an appliedDate, and the days since the
//     earliest one. Both writers sync the local row before they emit, so
//     the moved role already shows its new status.
//   - Truth check: if another role already sits in that stage, this is
//     not a first; the kind is remembered silently and nothing shows.
//   - Stored only here: localStorage["jb-toy-milestones"] =
//     { v: 1, seen: { phone|interview|offer: { at, applications, days } } }
//     and localStorage["jb-toy-moves"] = { v: 1, since, moves: [{ at, kind, key }] },
//     a dated log of stage moves seen in this browser that jb-recap.js
//     reads for a true weekly replies/offers figure.
// Classic script, off-by-failure, no network, no Sheet writes.
(function (root) {
  "use strict";
  if (!root) return;
  var STORE = "jb-toy-milestones";
  var MOVES = "jb-toy-moves";
  var MOVES_KEEP_MS = 21 * 86400000;
  var HIDE_AFTER_MS = 12000;
  var doc = root.document;

  var TITLES = {
    phone: "First phone screen booked",
    interview: "First interview booked",
    offer: "First offer",
  };

  function warn(err) {
    try { root.console && root.console.warn("[jb-toys] milestones", err); } catch (_) { /* */ }
  }
  function safe(fn) {
    return function () {
      try { return fn.apply(this, arguments); } catch (err) { warn(err); return undefined; }
    };
  }
  function readJson(key) {
    try {
      var raw = root.localStorage && root.localStorage.getItem(key);
      return raw ? JSON.parse(raw) : null;
    } catch (_) { return null; }
  }
  function writeJson(key, value) {
    try { root.localStorage.setItem(key, JSON.stringify(value)); return true; } catch (_) { return false; }
  }
  function esc(s) {
    return String(s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }

  /** Milestone kind for a stage key or status label, or null. */
  function kindOf(stage) {
    var s = String(stage == null ? "" : stage).toLowerCase();
    if (s.indexOf("offer") !== -1) return "offer";
    if (s.indexOf("interview") !== -1) return "interview";
    if (s.indexOf("phone") !== -1 || s.indexOf("screen") !== -1) return "phone";
    return null;
  }

  function parseMs(v) {
    if (v == null || v === "") return null;
    // A bare "YYYY-MM-DD" is a local calendar day, not UTC midnight.
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(v).trim());
    if (m) return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])).getTime();
    var ms = v instanceof Date ? v.getTime() : Date.parse(String(v));
    return isFinite(ms) ? ms : null;
  }
  function startOfDay(ms) { var d = new Date(ms); d.setHours(0, 0, 0, 0); return d.getTime(); }

  /** Real counts from the pipeline rows. */
  function countsFrom(jobs, kind, nowMs) {
    var list = Array.isArray(jobs) ? jobs : [];
    var applied = 0;
    var first = null;
    var inStage = 0;
    list.forEach(function (j) {
      if (!j) return;
      var ms = parseMs(j.appliedDate);
      if (ms != null) {
        applied += 1;
        if (first == null || ms < first) first = ms;
      }
      if (kindOf(j.status) === kind) inStage += 1;
    });
    var days = first == null ? null : Math.max(0, Math.round((startOfDay(nowMs) - startOfDay(first)) / 86400000));
    return { applications: applied, days: days, inStage: inStage };
  }

  function plural(n, one, many) { return n + " " + (n === 1 ? one : many); }

  /** The true sentence under the title. */
  function sentence(role, counts) {
    var parts = [];
    if (role) parts.push(role + ".");
    if (counts && counts.applications > 0) {
      parts.push(counts.days != null && counts.days > 0
        ? "That took " + plural(counts.applications, "application", "applications") + " and " + plural(counts.days, "day", "days") + "."
        : "That took " + plural(counts.applications, "application", "applications") + ".");
    }
    return parts.join(" ");
  }

  function describe(job) {
    if (!job) return "";
    var title = job.title ? String(job.title).trim() : "";
    var company = job.company ? String(job.company).trim() : "";
    if (title && company) return title + " at " + company;
    return title || company;
  }

  /**
   * Decide what a write event means. Pure: takes the stored state, the
   * event detail, the pipeline rows and the clock; returns
   * { state, show: null | { kind, title, body } }.
   */
  function decide(state, detail, jobs, nowMs) {
    var seen = (state && state.seen) || {};
    var next = { v: 1, seen: Object.assign({}, seen) };
    if (!detail || detail.kind !== "pipeline:move") return { state: next, show: null };
    var kind = kindOf(detail.toStage);
    if (!kind || seen[kind]) return { state: next, show: null };
    if (!Array.isArray(jobs)) return { state: next, show: null };
    var counts = countsFrom(jobs, kind, nowMs);
    next.seen[kind] = { at: nowMs, applications: counts.applications, days: counts.days };
    // Another role already in this stage: not a first. Remember quietly.
    if (counts.inStage > 1) return { state: next, show: null };
    var job = jobs[Number(detail.jobKey)];
    return {
      state: next,
      show: { kind: kind, title: TITLES[kind], body: sentence(describe(job), counts) },
    };
  }

  /** Append a dated move to the log the recap reads. */
  function logMove(log, detail, nowMs) {
    var base = log && Array.isArray(log.moves) ? log : { v: 1, since: nowMs, moves: [] };
    var kind = kindOf(detail && detail.toStage);
    var moves = base.moves.filter(function (m) { return m && nowMs - m.at < MOVES_KEEP_MS; });
    if (kind) moves.push({ at: nowMs, kind: kind, key: detail.jobKey == null ? null : String(detail.jobKey) });
    return { v: 1, since: isFinite(base.since) ? base.since : nowMs, moves: moves };
  }

  var CLOSE_SVG = '<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" focusable="false"><path d="M4 4l8 8M12 4l-8 8" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>';

  function html(show) {
    return '<div class="jb-milestone" data-kind="' + esc(show.kind) + '">' +
      '<div class="jb-toy-sr" role="status" aria-live="polite"></div>' +
      '<div class="jb-milestone__card">' +
      '<jb-bean class="jb-milestone__bean" mood="proud" size="52" decorative></jb-bean>' +
      '<div class="jb-milestone__copy">' +
      '<p class="jb-milestone__title">' + esc(show.title) + "</p>" +
      (show.body ? '<p class="jb-milestone__body">' + esc(show.body) + "</p>" : "") +
      "</div>" +
      '<button type="button" class="jb-btn jb-btn--ghost jb-btn--icon jb-btn--sm jb-milestone__close" data-jb-toy-action="dismiss" aria-label="Dismiss">' + CLOSE_SVG + "</button>" +
      "</div></div>";
  }

  function hostEl() {
    return doc && typeof doc.querySelector === "function" ? doc.querySelector('[data-jb-host="milestone"]') : null;
  }

  var hideTimer = null;
  var dismiss = safe(function () {
    var host = hostEl();
    if (hideTimer) { root.clearTimeout(hideTimer); hideTimer = null; }
    if (clearTimer) { root.clearInterval(clearTimer); clearTimer = null; }
    if (host) host.innerHTML = "";
  });

  function armHide(host) {
    if (hideTimer) root.clearTimeout(hideTimer);
    hideTimer = root.setTimeout(function () {
      hideTimer = null;
      // Keep it while the pointer or focus is on it; check again later.
      var card = host.querySelector && host.querySelector(".jb-milestone");
      if (card && card.matches && (card.matches(":hover") || card.matches(":focus-within"))) { armHide(host); return; }
      dismiss();
    }, HIDE_AFTER_MS);
  }

  /* Toasts share the bottom edge (style.css .toast-container). Where one
     overlaps the card (phones, where toasts span the width), lift the
     card above it; re-measured while the card is up. */
  var clearTimer = null;
  var keepClear = safe(function (host) {
    if (clearTimer) { root.clearInterval(clearTimer); clearTimer = null; }
    var lift = safe(function () {
      var card = host.querySelector(".jb-milestone");
      if (!card) { if (clearTimer) root.clearInterval(clearTimer); clearTimer = null; return; }
      var toasts = doc.getElementById && doc.getElementById("toastContainer");
      var gap = 0;
      if (toasts && toasts.childElementCount) {
        var t = toasts.getBoundingClientRect();
        var c = card.getBoundingClientRect();
        var overlapX = t.left < c.right && t.right > c.left;
        if (overlapX && t.height > 0) {
          var hostBottom = host.getBoundingClientRect().bottom;
          gap = Math.max(0, Math.round(hostBottom - t.top + 8));
        }
      }
      card.style.marginBottom = gap ? gap + "px" : "";
    });
    lift();
    if (typeof root.setInterval === "function") clearTimer = root.setInterval(lift, 400);
  });

  var show = safe(function (s) {
    var host = hostEl();
    if (!host || !s) return;
    host.innerHTML = html(s);
    var live = host.querySelector(".jb-toy-sr");
    var text = s.title + ". " + (s.body || "");
    // Fill the live region after it exists so screen readers announce it.
    root.setTimeout(function () { if (live) live.textContent = text.trim(); }, 50);
    var btn = host.querySelector('[data-jb-toy-action="dismiss"]');
    if (btn && typeof btn.addEventListener === "function") btn.addEventListener("click", dismiss);
    armHide(host);
    keepClear(host);
  });

  function jobsNow() {
    var api = root.JobBored;
    try { return api && typeof api.getPipelineJobs === "function" ? api.getPipelineJobs() : null; } catch (_) { return null; }
  }

  var onWrite = safe(function (e) {
    var detail = e && e.detail;
    if (!detail || detail.kind !== "pipeline:move") return;
    var now = Date.now();
    writeJson(MOVES, logMove(readJson(MOVES), detail, now));
    var out = decide(readJson(STORE), detail, jobsNow(), now);
    writeJson(STORE, out.state);
    if (out.show) show(out.show);
  });

  var start = safe(function () {
    if (!doc || typeof doc.addEventListener !== "function") return;
    doc.addEventListener("jb:write:succeeded", onWrite);
  });

  root.JobBoredPaint = root.JobBoredPaint || {};
  root.JobBoredPaint.milestones = {
    ready: true,
    kindOf: kindOf,
    countsFrom: countsFrom,
    sentence: sentence,
    decide: decide,
    logMove: logMove,
    html: html,
    show: show,
    dismiss: dismiss,
    _onWrite: onWrite,
    storeKey: STORE,
    movesKey: MOVES,
  };

  start();
})(typeof window !== "undefined" ? window : this);
