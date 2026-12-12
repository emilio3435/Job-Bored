// jb-milestones.js — Milestone moments (PAINT, owner: lane T; SPEC §3.5)
// ------------------------------------------------------------
// A one-time card with the proud bean when a role reaches phone screen,
// interview or offer, once per stage kind per Sheet. Mounts into the
// fixed [data-jb-host="milestone"] layer (index.html); the host has no
// aria-live, so the card brings its own polite status line.
//
// Where the data comes from (keep this working when the morning page
// is rebuilt):
//   - The trigger is `jb:write:succeeded` with detail.kind
//     "pipeline:move" and detail.toStage (pipeline-transition-adapter.js
//     settleSuccess, flowing-writes.js moveStage). Stage keys are the
//     stage-registry ones: "phone-screen", "interviewing", "offer".
//     Undo (detail.undo), same-stage and backward moves never show a card;
//     an Undo naming the move the open card was shown for dismisses it.
//     A move pinned to another Sheet (detail.sheetId) is ignored (STEP F).
//   - The title never claims a "first". The sentence is built from what is
//     visible now: the role, and how many roles in
//     window.JobBored.getPipelineJobs() carry an appliedDate.
//   - STEP A: one more line, "The first one recorded in this browser.", only
//     when jb-history.js says this move (detail.moveId) is the earliest entry
//     into that stage kind it has recorded for this Sheet, and no other row
//     is now at or past that stage. Scoped to the browser on purpose: an
//     earlier interview can be invisible (rejected, deleted, edited in the
//     Sheet, or moved before the log existed).
//   - Quiet check: if another role already sits in that stage, the kind is
//     remembered silently and nothing shows.
//   - Shown only while the app is signed in (body.jb-authed, kept by
//     app-bootstrap.js). When that ends, or the Sheet changes, the card,
//     its live region and its timers are cleared.
//   - Stored only here, per Sheet (window.JobBored.getSheetId()):
//     localStorage["jb-toy-milestones:<sheetId>"] = { v: 1, seen: { phone|interview|offer: { at } } }.
//     The old unscoped "jb-toy-milestones" and "jb-toy-moves" keys are removed.
// Classic script, off-by-failure, no network, no Sheet writes.
(function (root) {
  "use strict";
  if (!root) return;
  var STORE = "jb-toy-milestones";
  var LEGACY_KEYS = ["jb-toy-milestones", "jb-toy-moves"];
  var HIDE_AFTER_MS = 12000;
  var doc = root.document;

  var TITLES = {
    phone: "Phone screen booked",
    interview: "Interview booked",
    offer: "Offer in",
  };
  var RANK = { phone: 1, interview: 2, offer: 3 };
  var HISTORY_KIND = { phone: "phone-screen", interview: "interviewing", offer: "offer" };
  var FIRST_NOTE = "The first one recorded in this browser.";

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
  function removeKey(key) {
    try { root.localStorage.removeItem(key); } catch (_) { /* storage blocked */ }
  }

  /** Signed in: the dashboard is shown (app-bootstrap.js mirrors it onto
   *  body.jb-authed) and a live session holds a token. Both, because after a
   *  sign-out with no OAuth client the demo board can show the dashboard
   *  again in the same task. */
  function authed() {
    var b = doc && doc.body;
    if (!(b && b.classList && typeof b.classList.contains === "function" && b.classList.contains("jb-authed"))) return false;
    try {
      var api = root.JobBored;
      return !!(api && typeof api.getAccessToken === "function" && api.getAccessToken());
    } catch (_) { return false; }
  }
  /** The open Sheet's id, or "" (nothing is stored without one). */
  function sheetId() {
    try {
      var api = root.JobBored;
      var id = api && typeof api.getSheetId === "function" ? api.getSheetId() : "";
      return typeof id === "string" ? id.trim() : "";
    } catch (_) { return ""; }
  }
  function storeKey(id) { return STORE + ":" + id; }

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

  /** Local calendar date "YYYY-MM-DD" of a Sheet date cell, or null when the
   *  cell is not a date. A date-only value ("2026-12-05") is that calendar date
   *  as written, never UTC midnight. Other shapes the app accepts (Date objects,
   *  ISO date-times, "12/5/2026", "Dec 5, 2026") land on their local date.
   *  Bare numbers and words ("TBD") are not dates. */
  function localDay(value) {
    var d = null;
    if (Object.prototype.toString.call(value) === "[object Date]") {
      d = value;
    } else if (typeof value === "string") {
      var s = value.trim();
      var m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(s);
      if (m) {
        d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
        if (d.getMonth() !== Number(m[2]) - 1 || d.getDate() !== Number(m[3])) return null;
      } else if (/\d/.test(s) && !/^\d+$/.test(s)) {
        d = new Date(s);
      }
    }
    if (!d || !isFinite(d.getTime())) return null;
    var p = function (n) { return (n < 10 ? "0" : "") + n; };
    return d.getFullYear() + "-" + p(d.getMonth() + 1) + "-" + p(d.getDate());
  }

  /** Real counts from the pipeline rows as they are now. Only Applied Dates
   *  that are real dates count ("TBD" does not). */
  function countsFrom(jobs, kind) {
    var list = Array.isArray(jobs) ? jobs : [];
    var applied = 0;
    var inStage = 0;
    list.forEach(function (j) {
      if (!j) return;
      if (localDay(j.appliedDate) !== null) applied += 1;
      if (kindOf(j.status) === kind) inStage += 1;
    });
    return { applications: applied, inStage: inStage };
  }

  /** The true sentence under the title: only what is visible now. */
  function sentence(role, counts) {
    var parts = [];
    if (role) parts.push(role + ".");
    if (counts && counts.applications > 0) {
      parts.push(counts.applications + " " + (counts.applications === 1 ? "role" : "roles") + " applied in this pipeline so far.");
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

  /** True when the history proves this move is the first recorded entry into
   *  `kind` for this Sheet and no other row now sits at or past it. */
  function provenFirst(history, detail, jobs, kind) {
    if (!history || typeof history.firstInto !== "function" || !detail.moveId) return false;
    var first = history.firstInto(HISTORY_KIND[kind]);
    if (!first || first.moveId !== detail.moveId) return false;
    var self = jobs[Number(detail.jobKey)];
    for (var i = 0; i < jobs.length; i++) {
      var j = jobs[i];
      if (!j || j === self) continue;
      var k = kindOf(j.status);
      if (k && RANK[k] >= RANK[kind]) return false;
    }
    return true;
  }

  /**
   * Decide what a write event means. Pure: takes the stored state, the
   * event detail, the pipeline rows, the clock and (optionally) the stage
   * history; returns { state, show: null | { kind, title, body, note } }.
   */
  function decide(state, detail, jobs, nowMs, history) {
    var seen = (state && state.seen) || {};
    var next = { v: 1, seen: Object.assign({}, seen) };
    if (!detail || detail.kind !== "pipeline:move" || detail.undo) return { state: next, show: null };
    var kind = kindOf(detail.toStage);
    if (!kind || seen[kind]) return { state: next, show: null };
    // Same stage or a move backwards (offer -> interview): not a step forward.
    if (detail.fromStage != null && String(detail.fromStage) === String(detail.toStage)) return { state: next, show: null };
    var from = kindOf(detail.fromStage);
    if (from && RANK[from] >= RANK[kind]) return { state: next, show: null };
    if (!Array.isArray(jobs)) return { state: next, show: null };
    var counts = countsFrom(jobs, kind);
    next.seen[kind] = { at: nowMs };
    // Another role already in this stage: not a first. Remember quietly.
    if (counts.inStage > 1) return { state: next, show: null };
    var job = jobs[Number(detail.jobKey)];
    var note = "";
    try { if (provenFirst(history, detail, jobs, kind)) note = FIRST_NOTE; } catch (_) { note = ""; }
    return {
      state: next,
      show: { kind: kind, title: TITLES[kind], body: sentence(describe(job), counts), note: note },
    };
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
      (show.note ? '<p class="jb-milestone__note">' + esc(show.note) + "</p>" : "") +
      "</div>" +
      '<button type="button" class="jb-btn jb-btn--ghost jb-btn--icon jb-btn--sm jb-milestone__close" data-jb-toy-action="dismiss" aria-label="Dismiss">' + CLOSE_SVG + "</button>" +
      "</div></div>";
  }

  function hostEl() {
    return doc && typeof doc.querySelector === "function" ? doc.querySelector('[data-jb-host="milestone"]') : null;
  }

  var hideTimer = null;
  var liveTimer = null;
  var shownFor = null; // the Sheet id the open card belongs to
  var shownMove = null; // the moveId the open card was shown for
  /** Remove the card (and its live region) and cancel every pending timer. */
  var dismiss = safe(function () {
    var host = hostEl();
    if (hideTimer) { root.clearTimeout(hideTimer); hideTimer = null; }
    if (liveTimer) { root.clearTimeout(liveTimer); liveTimer = null; }
    if (clearTimer) { root.clearInterval(clearTimer); clearTimer = null; }
    shownFor = null;
    shownMove = null;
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
    if (!host || !s || !authed()) return;
    host.innerHTML = html(s);
    shownFor = sheetId();
    var live = host.querySelector(".jb-toy-sr");
    var text = s.title + ". " + (s.body || "") + (s.note ? " " + s.note : "");
    // Fill the live region after it exists so screen readers announce it.
    if (liveTimer) root.clearTimeout(liveTimer);
    liveTimer = root.setTimeout(function () { liveTimer = null; if (live && authed()) live.textContent = text.trim(); }, 50);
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
    if (!authed()) { dismiss(); return; }
    var id = sheetId();
    if (!id) return;
    // STEP F: a late move pinned to another Sheet says nothing about this one.
    var pinned = typeof detail.sheetId === "string" ? detail.sheetId.trim() : "";
    if (pinned && pinned !== id) return;
    if (shownFor != null && shownFor !== id) dismiss();
    // Undo of the move this card was shown for: the card is no longer true.
    if (detail.undo && detail.undoOf && shownMove && String(detail.undoOf) === shownMove) { dismiss(); return; }
    var now = Date.now();
    var key = storeKey(id);
    var out = decide(readJson(key), detail, jobsNow(), now, root.JobBoredHistory || null);
    writeJson(key, out.state);
    if (out.show) {
      show(out.show);
      if (shownFor != null) shownMove = detail.moveId ? String(detail.moveId) : null;
    }
  });

  /* Sign-out, account switch, session expiry or a different Sheet: nothing
     derived from the old Sheet may stay on the page. */
  var check = safe(function () {
    if (shownFor == null) return;
    if (!authed() || sheetId() !== shownFor) dismiss();
  });

  var start = safe(function () {
    LEGACY_KEYS.forEach(removeKey);
    if (!doc || typeof doc.addEventListener !== "function") return;
    doc.addEventListener("jb:write:succeeded", onWrite);
    ["jb:data:loaded", "jb:pipeline:rendered"].forEach(function (name) { doc.addEventListener(name, check); });
    if (typeof root.MutationObserver === "function" && doc.body) {
      new root.MutationObserver(function () { if (!authed()) dismiss(); else check(); })
        .observe(doc.body, { attributes: true, attributeFilter: ["class"] });
    }
  });

  root.JobBoredPaint = root.JobBoredPaint || {};
  root.JobBoredPaint.milestones = {
    ready: true,
    kindOf: kindOf,
    countsFrom: countsFrom,
    localDay: localDay,
    sentence: sentence,
    decide: decide,
    html: html,
    show: show,
    dismiss: dismiss,
    _onWrite: onWrite,
    storeKey: function () { var id = sheetId(); return id ? storeKey(id) : null; },
  };

  start();
})(typeof window !== "undefined" ? window : this);
