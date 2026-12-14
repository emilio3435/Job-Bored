/* ============================================================
   inbox-controls.js: the run controls and Sheet-save problems
   (W1-PROV, autopilot-20261211, PLAN.md 4.1)
   ------------------------------------------------------------
   Draws into <div data-morning-slot="inbox-controls">, which W2's
   morning page places in its Ready section. W2 draws the cards; this
   draws only:
     - Prepare now, the last run and its log, the nightly switch
       (data-inbox-run, data-inbox-prepare-now, data-inbox-nightly);
     - saves that landed on another role's row (sheetsWrite incidents),
       each with Put back when it is provably safe, and Dismiss.
   Data comes from window.JobBoredInbox (inbox-data.js) and
   JobBoredApp.sheetsWrite; both are read at call time, so script order
   does not matter. Nothing here sends anything to anyone.
   ============================================================ */
(function (root) {
  "use strict";

  var SLOT = '[data-morning-slot="inbox-controls"]';
  var COLUMN_NAMES = {
    B: "Title", C: "Company", D: "Location", G: "Salary", L: "Contact", M: "Status",
    N: "Applied Date", O: "Notes", P: "Follow-up Date", R: "Last contact", S: "Did they reply?",
    V: "Favorite", W: "Dismissed At", Y: "Edit Lock",
  };

  /* What the owner did here, kept across re-renders of the slot. */
  var view = {
    busy: "",          // "prepare" | "nightly" | "incident:<id>"
    note: "",          // one plain line after an action
    noteTone: "info",
    nightly: null,     // true | false | null (not known)
    nightlyAsked: false,
    logOpen: false,
    log: null,         // { run, events } | { error }
    logLoading: false,
    settingsFailedAt: 0, // ms of the last refused settings read
  };

  /* The morning page's signed-out truth (morning.js sessionLive): false
     from sign-out until someone signs in again. A page without the morning
     module has no session of its own to end. */
  function live() {
    var m = root.JobBoredMorning;
    if (!m || typeof m.sessionLive !== "function") return true;
    try { return !!m.sessionLive(); } catch (_) { return false; }
  }

  function provider() {
    if (!live()) return null;
    var inbox = root.JobBoredInbox;
    return inbox && inbox.runs ? inbox : null;
  }

  function sheetsWrite() {
    var app = root.JobBoredApp;
    return (app && app.sheetsWrite) || null;
  }

  function esc(value) {
    return String(value == null ? "" : value)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  }

  function when(isoText) {
    var ms = Date.parse(String(isoText || ""));
    if (!isFinite(ms)) return "";
    var d = new Date(ms);
    var months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
    var h = d.getHours();
    var m = d.getMinutes();
    return months[d.getMonth()] + " " + d.getDate() + ", " + ((h % 12) || 12) + ":" + (m < 10 ? "0" : "") + m + (h < 12 ? " AM" : " PM");
  }

  function lastRunLine(run) {
    if (!run) return "No run yet.";
    if (run.status === "running") return "Working now: " + (run.message || "preparing your best new roles.");
    var at = when(run.finishedAt || run.startedAt);
    var line = "Last run" + (at ? " " + at : "") + ": " + run.found + (run.found === 1 ? " role chosen." : " roles chosen.");
    /* The helper's own sentence already counts what happened to them. */
    if (run.message) return line + " " + run.message;
    var counts = [];
    if (run.researched) counts.push(run.researched + " researched");
    if (run.drafted) counts.push(run.drafted + " with documents");
    return line + (counts.length ? " " + counts.join(", ") + "." : "");
  }

  /* HTML: every Sheet value is escaped, and a written value never breaks
     across lines (a date split at its hyphen reads as two values). */
  function incidentHtml(incident) {
    var meant = [incident.intended && incident.intended.company, incident.intended && incident.intended.title]
      .filter(Boolean).join(", ") || "a role";
    var landed = incident.landed || {};
    var who = [landed.company, landed.title].filter(Boolean).join(", ");
    var cells = (incident.cells || []).map(function (c) {
      return esc(COLUMN_NAMES[c.column] || "column " + c.column) + ' set to <span class="jb-inbox-controls__value">“' + esc(c.wrote) + "”</span>";
    }).join(", ");
    return "A save meant for " + esc(meant) + " landed on row " + esc(landed.row) + (who ? " (" + esc(who) + ")" : "") +
      ": " + cells + ". " +
      (incident.canPutBack
        ? "Put back restores what that row held before the save."
        : "JobBored does not know the earlier values, so check that row in your Sheet.");
  }

  function sheetUrl(sid) {
    return sid ? "https://docs.google.com/spreadsheets/d/" + encodeURIComponent(sid) + "/edit" : "";
  }

  function incidentsHtml() {
    var sw = sheetsWrite();
    var list = sw && typeof sw.listWriteIncidents === "function" ? sw.listWriteIncidents() : [];
    if (!list.length) return "";
    var rows = list.map(function (incident) {
      var busy = view.busy === "incident:" + incident.id;
      var url = sheetUrl(incident.sheetId);
      return '<li class="jb-banner jb-inbox-controls__incident" data-tone="err" data-inbox-incident="' + esc(incident.id) + '">' +
        '<p class="jb-banner__body">' + incidentHtml(incident) + "</p>" +
        '<div class="jb-banner__acts">' +
        (incident.canPutBack
          ? '<button type="button" class="jb-btn jb-btn--secondary jb-btn--sm" data-inbox-incident-put-back="' + esc(incident.id) + '"' +
            (busy ? ' disabled aria-busy="true"' : "") + ">" + (busy ? "Putting back…" : "Put back") + "</button>"
          : "") +
        (url ? '<a class="jb-btn jb-btn--ghost jb-btn--sm" href="' + esc(url) + '" target="_blank" rel="noopener noreferrer">Open the Sheet</a>' : "") +
        '<button type="button" class="jb-btn jb-btn--ghost jb-btn--sm" data-inbox-incident-dismiss="' + esc(incident.id) + '"' +
        (busy ? " disabled" : "") + ">Dismiss</button>" +
        "</div></li>";
    }).join("");
    return '<section class="jb-inbox-controls__incidents" aria-labelledby="jb-inbox-incidents-h">' +
      '<h3 class="jb-inbox-controls__heading" id="jb-inbox-incidents-h">' +
      (list.length === 1 ? "A save landed on the wrong row" : list.length + " saves landed on the wrong row") + "</h3>" +
      '<ul class="jb-inbox-controls__incident-list" role="list">' + rows + "</ul></section>";
  }

  function logHtml() {
    if (!view.logOpen) return "";
    var body;
    if (view.logLoading) body = '<p class="jb-inbox-controls__muted">Loading the log…</p>';
    else if (!view.log) body = "";
    else if (view.log.error) body = '<p class="jb-inbox-controls__muted">' + esc(view.log.error) + "</p>";
    else if (!view.log.events.length) body = '<p class="jb-inbox-controls__muted">Nothing was logged for this run.</p>';
    else {
      body = '<ol class="jb-inbox-controls__log-list">' + view.log.events.map(function (event) {
        return '<li><time datetime="' + esc(event.at) + '">' + esc(when(event.at)) + "</time> " + esc(event.message) + "</li>";
      }).join("") + "</ol>";
    }
    return '<div class="jb-inbox-controls__log" id="jb-inbox-run-log" data-inbox-run-log>' + body + "</div>";
  }

  function html() {
    var inbox = provider();
    var state = inbox ? inbox.getState() : null;
    var available = !!(inbox && inbox.runs.available());
    var running = !!(state && state.lastRun && state.lastRun.status === "running");
    var parts = [];

    var runBits;
    if (!inbox) {
      runBits = '<p class="jb-inbox-controls__muted">Preparing applications is not available on this page.</p>';
    } else if (!available) {
      runBits = '<p class="jb-inbox-controls__muted" data-inbox-run-unavailable>' + esc(inbox.runs.unavailableReason()) + "</p>";
    } else {
      var preparing = view.busy === "prepare";
      runBits =
        '<div class="jb-inbox-controls__row">' +
        '<button type="button" class="jb-btn jb-btn--secondary jb-btn--sm" data-inbox-prepare-now' +
        (preparing || running ? ' disabled aria-busy="' + (preparing ? "true" : "false") + '"' : "") + ">" +
        (preparing ? "Starting…" : running ? "Working…" : "Prepare now") + "</button>" +
        '<p class="jb-inbox-controls__last" data-inbox-last-run>' + esc(lastRunLine(state && state.lastRun)) + "</p>" +
        (state && state.lastRun
          ? '<button type="button" class="jb-btn jb-btn--ghost jb-btn--sm" data-inbox-log-toggle aria-expanded="' +
            (view.logOpen ? "true" : "false") + '" aria-controls="jb-inbox-run-log">' + (view.logOpen ? "Hide log" : "Show log") + "</button>"
          : "") +
        "</div>" +
        logHtml() +
        '<label class="jb-inbox-controls__switch">' +
        '<input type="checkbox" role="switch" data-inbox-nightly' + (view.nightly ? " checked" : "") +
        (view.nightly === null || view.busy === "nightly" ? " disabled" : "") + ">" +
        "<span>Find and prepare roles overnight</span>" +
        (view.nightly === null ? "" : '<b class="jb-inbox-controls__state" aria-hidden="true">' + (view.nightly ? "On" : "Off") + "</b>") +
        "</label>" +
        '<p class="jb-inbox-controls__muted" data-inbox-nightly-copy>' +
        /* Says what the night does (decision D-2): the weekday search adds
           rows to the Sheet, so the copy no longer promises the Sheet is
           left alone. */
        (view.nightly
          ? "On. On weekday nights after 2 AM, while this Mac is awake, JobBored looks for new roles and adds them to your Sheet, then prepares the best ones. Weekend nights only prepare. It never submits anything."
          : "Off. When on, JobBored looks for new roles on weekday nights after 2 AM while this Mac is awake, adds them to your Sheet, then prepares the best ones. It never submits anything.") +
        "</p>";
    }
    parts.push('<section class="jb-inbox-controls__run" data-inbox-run data-run-state="' + (running ? "running" : "idle") +
      '" aria-label="Preparing applications">' + runBits + "</section>");
    if (view.note) {
      parts.push('<p class="jb-inbox-controls__note" data-tone="' + esc(view.noteTone) + '" data-inbox-note role="status">' + esc(view.note) + "</p>");
    }
    parts.push(incidentsHtml());
    return '<div class="jb-inbox-controls">' + parts.join("") + "</div>";
  }

  function slots() {
    var doc = root.document;
    return doc && typeof doc.querySelectorAll === "function" ? Array.prototype.slice.call(doc.querySelectorAll(SLOT)) : [];
  }

  var SIGNED_OUT = "Sign in to see overnight preparation.";

  /* The line beside the slot that says why it is empty while signed out. */
  function markSignedOut(out) {
    var doc = root.document;
    var lines = doc && typeof doc.querySelectorAll === "function" ? doc.querySelectorAll("[data-overnight-signed-out]") : [];
    for (var i = 0; i < lines.length; i++) {
      if (out) lines[i].removeAttribute("hidden");
      else lines[i].setAttribute("hidden", "");
    }
  }

  /* Forget what this panel showed for the ended session, without drawing. */
  var wasLive = true;
  function forgetSession() {
    generation += 1;
    view.busy = "";
    setNote("");
    view.nightly = null;
    view.nightlyAsked = false;
    view.logOpen = false;
    view.log = null;
    view.logLoading = false;
    view.settingsFailedAt = 0;
  }

  /* Today keeps the Sheet-save problems in view (they need the owner now);
     the run controls themselves live in Settings' Overnight preparation. */
  var INCIDENT_SLOT = '[data-inbox-slot="incidents"]';

  function incidentSlots() {
    var doc = root.document;
    return doc && typeof doc.querySelectorAll === "function" ? Array.prototype.slice.call(doc.querySelectorAll(INCIDENT_SLOT)) : [];
  }

  /** What Today's Overnight chip and its empty state need, read at call time. */
  function status() {
    if (!live()) {
      return {
        provider: false, available: false, reason: SIGNED_OUT, running: false, nightly: null,
        lastRunLine: "", note: "", noteTone: "info", signedOut: true,
      };
    }
    var inbox = provider();
    var state = null;
    try { state = inbox ? inbox.getState() : null; } catch (_) { state = null; }
    var available = false;
    var reason = "Preparing applications is not available on this page.";
    try {
      available = !!(inbox && inbox.runs.available());
      if (inbox && !available) reason = String(inbox.runs.unavailableReason() || reason);
    } catch (_) { available = false; }
    var run = state && state.lastRun;
    return {
      provider: !!inbox,
      available: available,
      reason: available ? "" : reason,
      running: !!(run && run.status === "running") || view.busy === "prepare",
      nightly: view.nightly,
      lastRunLine: inbox ? lastRunLine(run) : "",
      note: view.note,
      noteTone: view.noteTone,
    };
  }

  var lastStatus = "";
  function announceStatus() {
    var now = JSON.stringify(status());
    if (now === lastStatus) return;
    lastStatus = now;
    var doc = root.document;
    if (!doc || typeof root.CustomEvent !== "function" || typeof doc.dispatchEvent !== "function") return;
    try { doc.dispatchEvent(new root.CustomEvent("jb:inbox:controls", { detail: status() })); } catch (_) { /* */ }
  }

  function render() {
    var found = slots();
    if (!live()) {
      /* Signed out: every slot stays empty, whatever the provider still
         holds or whichever event arrived (Sol B1). */
      if (wasLive) forgetSession();
      wasLive = false;
      found.concat(incidentSlots()).forEach(function (slot) {
        if (slot.firstChild) slot.innerHTML = "";
        slot.__jbInboxControls = "";
        slot.__jbInboxIncidents = "";
      });
      markSignedOut(true);
      announceStatus();
      return;
    }
    if (!wasLive) {
      /* The next session: nothing the ended one left is drawn. */
      forgetSession();
      wasLive = true;
    }
    markSignedOut(false);
    var markup = html();
    var problems = incidentsHtml();
    incidentSlots().forEach(function (slot) {
      if (slot.__jbInboxIncidents === problems) return;
      slot.innerHTML = problems;
      slot.__jbInboxIncidents = problems;
      if (!slot.__jbInboxBound) {
        slot.addEventListener("click", onClick);
        slot.__jbInboxBound = true;
      }
    });
    found.forEach(function (slot) {
      if (slot.__jbInboxControls === markup) return;
      var active = root.document.activeElement;
      var focusKey = active && slot.contains(active) ? focusKeyOf(active) : "";
      slot.innerHTML = markup;
      slot.__jbInboxControls = markup;
      if (!slot.__jbInboxBound) {
        slot.addEventListener("click", onClick);
        slot.addEventListener("change", onChange);
        slot.__jbInboxBound = true;
      }
      /* A re-render must not drop the owner's keyboard place. */
      if (focusKey) {
        var again = slot.querySelector(focusKey);
        if (again && typeof again.focus === "function") again.focus();
      }
    });
    maybeLoadSettings();
    announceStatus();
    return found.length;
  }

  function focusKeyOf(el) {
    var hooks = ["data-inbox-prepare-now", "data-inbox-nightly", "data-inbox-log-toggle",
      "data-inbox-incident-put-back", "data-inbox-incident-dismiss"];
    for (var i = 0; i < hooks.length; i++) {
      if (el.hasAttribute(hooks[i])) {
        var v = el.getAttribute(hooks[i]);
        return "[" + hooks[i] + (v ? '="' + v.replace(/"/g, '\\"') + '"' : "") + "]";
      }
    }
    return "";
  }

  function setNote(text, tone) {
    view.note = text || "";
    view.noteTone = tone || "info";
  }

  /* A helper that refuses the settings read is asked again only after a
     pause: render() calls this, so retrying at once would turn one refusal
     into an endless stream of requests to the local helper. */
  var SETTINGS_RETRY_MS = 30000;

  function maybeLoadSettings() {
    var inbox = provider();
    if (view.nightlyAsked || !inbox || !inbox.runs.available()) return;
    if (view.settingsFailedAt && Date.now() - view.settingsFailedAt < SETTINGS_RETRY_MS) return;
    view.nightlyAsked = true;
    var mine = generation;
    inbox.runs.getSettings().then(function (res) {
      if (mine !== generation) return;
      if (res && res.ok && res.settings) {
        view.nightly = !!res.settings.nightly;
        view.settingsFailedAt = 0;
        render();
        return;
      }
      view.nightlyAsked = false;
      view.settingsFailedAt = Date.now();
    });
  }

  async function prepareNow() {
    var inbox = provider();
    if (!inbox || view.busy) return;
    view.busy = "prepare";
    setNote("");
    render();
    var mine = generation;
    var res = await inbox.runs.prepareNow();
    if (mine !== generation) return;
    view.busy = "";
    setNote(res.ok ? res.message : res.reason, res.ok ? "info" : "warn");
    if (view.logOpen) await loadLog();
    render();
  }

  /* Bumped when the inbox is reset (sign-out, another Sheet): a log still
     loading then belongs to the earlier session and is dropped (W1 B5). */
  var generation = 0;

  async function loadLog() {
    var inbox = provider();
    if (!inbox) return;
    var mine = generation;
    view.logLoading = true;
    render();
    var res = await inbox.runs.getRunLog();
    if (mine !== generation) return;
    view.logLoading = false;
    view.log = res.ok ? { run: res.run, events: res.events || [] } : { error: res.reason || "The log did not load." };
  }

  /** Close the log and forget what this panel showed. */
  function resetView() {
    generation += 1;
    view.busy = "";
    setNote("");
    view.nightly = null;
    view.nightlyAsked = false;
    view.logOpen = false;
    view.log = null;
    view.logLoading = false;
    view.settingsFailedAt = 0;
    render();
  }

  async function toggleLog() {
    view.logOpen = !view.logOpen;
    if (view.logOpen) await loadLog();
    render();
  }

  async function setNightly(on) {
    var inbox = provider();
    if (!inbox || view.busy) return;
    var before = view.nightly;
    view.busy = "nightly";
    view.nightly = on;
    render();
    var mine = generation;
    var res = await inbox.runs.setNightly(on);
    if (mine !== generation) return;
    view.busy = "";
    if (res.ok) {
      view.nightly = !!(res.settings && res.settings.nightly);
      setNote(view.nightly ? "Overnight search and preparing is on." : "Overnight search and preparing is off.", "info");
    } else {
      view.nightly = before;
      setNote(res.reason || "That did not save. Nothing changed.", "warn");
    }
    render();
  }

  async function putBack(id) {
    var sw = sheetsWrite();
    if (!sw || typeof sw.putBackWriteIncident !== "function" || view.busy) return;
    view.busy = "incident:" + id;
    render();
    var mine = generation;
    var res = await sw.putBackWriteIncident(id);
    /* An answer for a session that has ended names its row and values: drop it. */
    if (mine !== generation) return;
    view.busy = "";
    /* A cell changed again after the bad save keeps its newer value; the answer names both. */
    setNote(res && res.ok ? (res.kept ? res.message : "Put back. That row holds what it held before.") : (res && res.message) || "That did not save. Nothing changed.",
      res && res.ok ? "info" : "warn");
    render();
  }

  function dismiss(id) {
    var sw = sheetsWrite();
    if (!sw || typeof sw.dismissWriteIncident !== "function" || view.busy) return;
    sw.dismissWriteIncident(id);
    setNote("");
    render();
  }

  function onClick(event) {
    var target = event.target && event.target.closest ? event.target.closest("button") : null;
    if (!target || target.disabled) return;
    if (target.hasAttribute("data-inbox-prepare-now")) void prepareNow();
    else if (target.hasAttribute("data-inbox-log-toggle")) void toggleLog();
    else if (target.hasAttribute("data-inbox-incident-put-back")) void putBack(target.getAttribute("data-inbox-incident-put-back"));
    else if (target.hasAttribute("data-inbox-incident-dismiss")) dismiss(target.getAttribute("data-inbox-incident-dismiss"));
  }

  function onChange(event) {
    var target = event.target;
    if (target && target.hasAttribute && target.hasAttribute("data-inbox-nightly")) void setNightly(!!target.checked);
  }

  var doc = root.document;
  if (doc && typeof doc.addEventListener === "function") {
    /* State signals only; the slot is found again each time because the
       morning page may have drawn a new one. */
    ["jb:inbox:changed", "jb:write:incident", "jb:owner:changed", "jb:data:loaded", "jb:brief:rendered", "jb:morning:rendered"].forEach(function (name) {
      doc.addEventListener(name, function () { render(); });
    });
    doc.addEventListener("jb:inbox:reset", resetView);
    if (doc.readyState === "loading") doc.addEventListener("DOMContentLoaded", function () { render(); });
    else if (typeof root.setTimeout === "function") root.setTimeout(render, 0);
  }

  root.JobBoredInboxControls = {
    render: render,
    status: status,
    /* Today's empty state offers Prepare now as its next action; it is the
       same run, the same busy rule and the same note as the Settings one. */
    prepareNow: function () { return prepareNow(); },
  };
})(typeof window !== "undefined" ? window : globalThis);
