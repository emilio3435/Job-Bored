/* ============================================================
   morning-inbox-fixture.js — a sample inbox for the browser preview (W2-S5)
   ------------------------------------------------------------
   Registers window.JobBoredInbox with three sample items over the preview
   Sheet's rows (role-workflow-fixture.js), so "Ready for your approval"
   can be seen and driven without the local helper:
     - an application, ready, on Growth Analyst;
     - an application, still drafting, on Revenue Operations Lead;
     - a follow-up, ready, on Customer Analytics Lead.

   Registration rule (PLAN 4.1): only when
   COMMAND_CENTER_CONFIG.roleWorkflowFixture === true, never in the Mac app
   (jobBoredRuntime "desktop", where a stand-in would hide a real provider
   that failed to load), and only when no provider is registered yet. The
   config arrives in a later deferred script, so the check waits for
   DOMContentLoaded, by which time every deferred script, W1's real
   provider included, has run.

   Nothing here reads or writes the Sheet, calls a server or sends
   anything. Each act() changes this file's own sample state after a tick,
   and each item's sentence says so.
   ============================================================ */
(function (root) {
  "use strict";

  var EVENT = "jb:inbox:changed";
  var PREVIEW_SHEET = "job-bored-workflow-preview-v1";
  var NOTHING_SAVED = "In this preview nothing is saved to your Sheet or sent.";

  /* The preview Sheet's posting links (role-workflow-fixture.js). */
  function linkOf(slug) {
    return "https://example.invalid/jobs/" + slug;
  }

  /* In the app each approve does what its sentence says; here it changes
     only this file's sample state, and the sentence says that first. */
  function effect(inApp) {
    return NOTHING_SAVED + " In the app, this " + inApp.charAt(0).toLowerCase() + inApp.slice(1);
  }

  var APPLY = "Moves this role to Researching in your Sheet if it is still New and marks these documents as the ones you will use. You fill in the employer's form yourself. Nothing is sent to the employer.";
  var MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  var NEXT_FOLLOW_UP_DAYS = 7;

  /* The next follow-up day, as inbox-data.js sets it: a week from today. */
  function nextFollowUp() {
    var d = new Date();
    d.setDate(d.getDate() + NEXT_FOLLOW_UP_DAYS);
    var m = d.getMonth() + 1;
    var day = d.getDate();
    return {
      day: d.getFullYear() + "-" + (m < 10 ? "0" : "") + m + "-" + (day < 10 ? "0" : "") + day,
      label: MONTHS[d.getMonth()] + " " + day,
    };
  }

  function follow() {
    return "Saves today as your last contact and sets the next follow-up for " + nextFollowUp().label + " in your Sheet. Nothing is sent.";
  }
  var LET_GO = "Moves this role to Passed in your Sheet. You can undo it right after. Nothing is sent.";
  var WRITING = "JobBored is still working on this role.";

  /* Sample facts (UX Today take A, item.facts), the numbers of the brief's
     fixture. The detail sentence says the same thing in words. */
  function backs(backed, total) {
    var gaps = total - backed;
    return {
      detail: "Your résumé backs " + backed + " of " + total + " requirements" +
        (gaps ? "; " + gaps + (gaps === 1 ? " gap" : " gaps") + " to address." : "."),
      requirements: { backed: backed, gaps: gaps, total: total },
    };
  }

  function application(slug, title, company, fit, working, unreadable) {
    var summary = "Résumé and cover letter are written and checked." + (unreadable ? " JobBored could not read the application form." : "");
    var facts = { requirements: fit.requirements, form: unreadable ? "unreadable" : "checked", documents: true };
    var detail = fit.detail;
    return {
      id: "preview-inbox:" + slug.replace(/^preview-/, ""),
      slug: slug,
      kind: "application",
      state: working ? "working" : "ready",
      title: title,
      company: company,
      summary: working ? WRITING : summary,
      detail: working ? "" : detail,
      facts: working ? null : facts,
      verbs: working ? ["skip"] : ["approve", "edit", "skip"],
      approveLabel: "Use these documents",
      approveEffect: effect(APPLY),
      editTab: "drafts",
      /* What the run finishes it into, for Prepare now. */
      later: { detail: detail, summary: summary, facts: facts },
    };
  }

  /* Eight sample items of the three kinds, fictional (UX Today brief). The
     first five are applications; the "working" preview state leaves the
     last three of them being written. */
  function sample(working) {
    return [
      application("preview-growth-analyst", "Growth Analyst", "Northwind Studio", backs(7, 8), false),
      application("preview-revenue-operations", "Revenue Operations Lead", "Cedar Relay", backs(6, 8), false, true),
      application("preview-senior-product-analyst", "Senior Product Analyst", "Tidewater Labs", backs(6, 7), working),
      application("preview-lifecycle-marketing", "Lifecycle Marketing Manager", "Alder & Finch", backs(5, 8), working),
      application("preview-marketing-operations", "Marketing Operations Manager", "Brightloop", backs(4, 8), working),
      {
        id: "preview-inbox:customer-analytics",
        slug: "preview-customer-analytics",
        kind: "follow-up",
        state: "ready",
        title: "Customer Analytics Lead",
        company: "Fieldroom",
        summary: "Follow up on your application.",
        verbs: ["approve", "skip"],
        approveLabel: "Done",
        approveEffect: effect(follow()),
        facts: { nextFollowUp: nextFollowUp().day },
      },
      {
        id: "preview-inbox:data-strategy",
        slug: "preview-data-strategy",
        kind: "follow-up",
        state: "ready",
        title: "Data Strategy Lead",
        company: "Pinecrest Health",
        summary: "Follow-up due today.",
        verbs: ["approve", "skip"],
        approveLabel: "Done",
        approveEffect: effect(follow()),
        facts: { nextFollowUp: nextFollowUp().day },
      },
      {
        id: "preview-inbox:market-operations",
        slug: "preview-market-operations",
        kind: "let-go",
        state: "ready",
        title: "Market Operations Manager",
        company: "Harbor Array",
        summary: "Applied 41 days ago. No reply.",
        verbs: ["approve", "skip"],
        approveLabel: "Let it go",
        approveEffect: effect(LET_GO),
        facts: { daysSinceApplied: 41 },
      },
    ];
  }

  /* Preview only: ?state=settled|working|empty|settings picks the sample's
     state for a screenshot, and ?theme=dark|night|paper|light its theme. */
  var PREVIEW_STATES = ["settled", "working", "empty", "settings"];
  function query(name) {
    var loc = root.location;
    var search = loc && typeof loc.search === "string" ? loc.search : "";
    var m = new RegExp("[?&]" + name + "=([^&#]*)").exec(search);
    return m ? decodeURIComponent(m[1]).toLowerCase() : "";
  }
  function previewState() {
    var s = query("state");
    return PREVIEW_STATES.indexOf(s) !== -1 ? s : "";
  }

  var items = null;
  var createdAt = "";
  /* The sample run: { status, found, researched, drafted } and the
     overnight switch, kept here only. */
  var run = null;
  var nightly = false;
  var runLog = [];

  function at(hour, minute) {
    var d = new Date();
    d.setHours(hour, minute, 0, 0);
    return d.toISOString();
  }

  function sheetId() {
    var api = root.JobBored;
    try {
      var id = api && typeof api.getSheetId === "function" ? api.getSheetId() : "";
      return id ? String(id) : PREVIEW_SHEET;
    } catch (_) {
      return PREVIEW_SHEET;
    }
  }

  /* The same identity the page matches by; a plain stand-in when the
     workflow module is missing, which leaves the card unmatched. */
  function roleIdOf(slug) {
    var wf = root.JBRoleWorkflow;
    try {
      var id = wf && typeof wf.roleIdFor === "function" ? wf.roleIdFor({ link: linkOf(slug) }) : "";
      if (id) return String(id);
    } catch (_) { /* fall through */ }
    return "preview:" + slug;
  }

  function rowIndexOf(slug) {
    var api = root.JobBored;
    var rows = [];
    try { rows = (api && typeof api.getPipelineJobs === "function" && api.getPipelineJobs()) || []; } catch (_) { rows = []; }
    for (var i = 0; i < rows.length; i++) {
      if (rows[i] && rows[i].link === linkOf(slug)) return i;
    }
    return -1;
  }

  /** One contract-shaped item (tests/fixtures/inbox-contract.mjs). */
  function publicItem(s, sid) {
    var out = {
      id: s.id,
      kind: s.kind,
      state: s.state,
      sheetId: sid,
      roleId: roleIdOf(s.slug),
      title: s.title,
      company: s.company,
      summary: s.summary,
      createdAt: createdAt,
      verbs: s.verbs.slice(),
      approveEffect: s.approveEffect,
      sends: false,
    };
    if (s.detail) out.detail = s.detail;
    if (s.facts && s.state !== "working") out.facts = JSON.parse(JSON.stringify(s.facts));
    if (s.state === "working") out.summary = WRITING;
    if (s.approveLabel) out.approveLabel = s.approveLabel;
    if (s.editTab) out.editTab = s.editTab;
    return out;
  }

  function getState() {
    var sid = sheetId();
    return {
      status: "ready",
      applications: "ok",
      updatedAt: createdAt,
      lastRun: run,
      items: items.map(function (s) { return publicItem(s, sid); }),
    };
  }

  function emit(name, detail) {
    if (typeof root.CustomEvent !== "function" || !root.document) return;
    try { root.document.dispatchEvent(new root.CustomEvent(name, { detail: detail })); } catch (_) { /* */ }
  }

  function find(id) {
    for (var i = 0; i < items.length; i++) if (items[i].id === id) return items[i];
    return null;
  }

  /* Every answer comes after a tick, like a real save would. */
  function later(fn) {
    return new Promise(function (resolve) {
      root.setTimeout(function () { resolve(fn()); }, 0);
    });
  }

  function snapshot(s) {
    return { state: s.state, verbs: s.verbs.slice(), summary: s.summary, approveEffect: s.approveEffect, editTab: s.editTab };
  }

  function restoreFrom(s, snap) {
    s.state = snap.state;
    s.verbs = snap.verbs;
    s.summary = snap.summary;
    s.approveEffect = snap.approveEffect;
    s.editTab = snap.editTab;
  }

  function openRole(slug, tab) {
    var index = rowIndexOf(slug);
    var store = root.JobBoredFlowing && root.JobBoredFlowing.openRole;
    if (index < 0 || !store || typeof store.set !== "function") return false;
    store.set(String(index));
    if (tab) {
      root.setTimeout(function () {
        emit("jb:role:action", { action: "show-tab", tab: tab, jobKey: String(index) });
      }, 0);
    }
    return true;
  }

  function act(itemId, verb, payload) {
    var s = find(String(itemId || ""));
    if (!s) return Promise.resolve({ ok: false, reason: "That is no longer in your list." });
    if (s.verbs.indexOf(verb) === -1) return Promise.resolve({ ok: false, reason: "That is not something you can do with this item." });
    return later(function () {
      var before = snapshot(s);
      var undo = function () {
        return later(function () {
          restoreFrom(s, before);
          emit(EVENT);
          return { ok: true };
        });
      };
      if (verb === "edit") {
        var tab = payload && (payload.tab === "drafts" || payload.tab === "application") ? payload.tab : s.editTab;
        if (!openRole(s.slug, tab)) return { ok: false, reason: "This role is not in your Pipeline right now." };
        return { ok: true, message: "Opened the role. Nothing was sent." };
      }
      if (verb === "skip") {
        s.prior = before;
        s.state = "skipped";
        s.verbs = ["restore"];
        emit(EVENT);
        return { ok: true, message: "Skipped." };
      }
      if (verb === "restore") {
        restoreFrom(s, s.prior || before);
        if (s.state === "skipped") { s.state = "ready"; }
        s.prior = null;
        emit(EVENT);
        return { ok: true, message: "Restored." };
      }
      if (verb === "approve" && s.kind === "application") {
        s.state = "approved";
        s.verbs = ["edit"];
        s.editTab = "application";
        s.summary = "Approved. Submitting it stays with you in Application prep.";
        s.approveEffect = "Already approved. " + NOTHING_SAVED;
        emit(EVENT);
        return { ok: true, message: "Approved. Nothing was sent.", undo: undo };
      }
      if (verb === "approve") {
        s.state = "approved";
        s.verbs = [];
        s.summary = "Done for today.";
        s.approveEffect = "Already done. " + NOTHING_SAVED;
        emit(EVENT);
        return { ok: true, message: "Marked done. Nothing was sent.", undo: undo };
      }
      return { ok: false, reason: "That is not something you can do with this item." };
    });
  }

  /* Prepare now: the applications still being written finish after a
     moment, in this file's state only. */
  function prepareNow() {
    var writing = items.filter(function (s) { return s.state === "working"; });
    run = { status: "running", startedAt: new Date().toISOString(), found: run ? run.found : 0, researched: 0, drafted: 0 };
    runLog = [{ at: new Date().toISOString(), message: "Started a sample run. " + NOTHING_SAVED }];
    emit(EVENT);
    root.setTimeout(function () {
      writing.forEach(function (s) {
        if (s.state !== "working") return;
        s.state = "ready";
        s.verbs = ["approve", "edit", "skip"];
        s.summary = s.later ? s.later.summary : "Résumé and cover letter are written and checked.";
        s.detail = s.later ? s.later.detail : "";
        s.facts = s.later ? s.later.facts : null;
      });
      run = { status: "ok", startedAt: run.startedAt, finishedAt: new Date().toISOString(), found: run.found, researched: writing.length, drafted: writing.length };
      runLog.push({ at: new Date().toISOString(), message: "Finished the sample run: " + writing.length + " with documents." });
      emit(EVENT);
    }, 4000);
    return later(function () { return { ok: true, message: "Working on " + writing.length + (writing.length === 1 ? " role." : " roles.") }; });
  }

  var provider = {
    version: 1,
    getState: getState,
    refresh: function () {
      return later(function () { emit(EVENT); });
    },
    act: act,
    /* What inbox-controls.js reads for Settings > Overnight preparation. */
    runs: {
      available: function () { return true; },
      unavailableReason: function () { return ""; },
      prepareNow: prepareNow,
      getRunLog: function () { return later(function () { return { ok: true, run: { id: "preview-run" }, events: runLog.slice() }; }); },
      getSettings: function () { return later(function () { return { ok: true, settings: { nightly: nightly } }; }); },
      setNightly: function (on) {
        return later(function () {
          nightly = !!on;
          emit(EVENT);
          return { ok: true, settings: { nightly: nightly } };
        });
      },
    },
  };

  function allowed() {
    var d = root.JobBoredMorning && root.JobBoredMorning.data;
    if (d && typeof d.mayRegisterFixture === "function") return d.mayRegisterFixture();
    var c = root.COMMAND_CENTER_CONFIG || {};
    return c.roleWorkflowFixture === true && c.jobBoredRuntime !== "desktop";
  }

  /** Register when the rule allows it. Returns true when this call did.
   *  The rule is unchanged; once registered, ?state= only picks which
   *  sample state it starts in (settled when absent). */
  function register() {
    if (root.JobBoredInbox || !allowed()) return false;
    var asked = previewState();
    var state = asked || "settled";
    items = state === "empty" ? [] : sample(state === "working");
    createdAt = new Date().toISOString();
    run = state === "empty"
      ? { status: "ok", startedAt: at(21, 30), finishedAt: at(21, 38), found: 0, researched: 0, drafted: 0 }
      : state === "working"
        ? { status: "running", startedAt: at(21, 30), found: 5, researched: 2, drafted: 2 }
        : { status: "ok", startedAt: at(21, 30), finishedAt: at(21, 38), found: 5, researched: 5, drafted: 5 };
    if (state === "settled" || state === "settings") {
      runLog = [
        { at: at(21, 30), message: "Chose 5 of 9 new roles (fit 6 or higher)." },
        { at: at(21, 38), message: "Finished: 5 with documents ready." },
      ];
    }
    root.JobBoredInbox = provider;
    if (asked) applyPreviewTheme();
    emit(EVENT);
    if (asked === "settings") openSettingsLater();
    return true;
  }

  function applyPreviewTheme() {
    var t = query("theme");
    var html = root.document && root.document.documentElement;
    if (!t || !html) return;
    if (t === "dark" || t === "night") html.setAttribute("data-theme", "night");
    else if (t === "light" || t === "paper") html.removeAttribute("data-theme");
    emit("jb:themechange", { theme: html.getAttribute("data-theme") === "night" ? "night" : "paper" });
  }

  /* Settings opens once the app's own modules have wired it. */
  function openSettingsLater() {
    var tries = 0;
    var tick = function () {
      var app = root.JobBoredApp;
      var open = app && app.settings && app.settings.openCommandCenterSettingsModal;
      if (typeof open === "function" && root.document.body && root.document.body.classList.contains("jb-authed")) {
        try { void open({ tab: "overnight" }); } catch (_) { /* preview only */ }
        return;
      }
      if (++tries < 40) root.setTimeout(tick, 100);
    };
    root.setTimeout(tick, 300);
  }

  root.JobBoredMorningInboxFixture = { register: register };

  var doc = root.document;
  /* A deferred script runs while readyState is already "interactive", before
     DOMContentLoaded, and config.js loads after this file: the rule is read
     at DOMContentLoaded then too, with the window's load as a late fallback
     (register() does nothing a second time). */
  if (doc && doc.readyState === "loading") {
    doc.addEventListener("DOMContentLoaded", register, { once: true });
  } else if (doc && doc.readyState === "interactive") {
    doc.addEventListener("DOMContentLoaded", register, { once: true });
    if (typeof root.addEventListener === "function") root.addEventListener("load", register, { once: true });
  } else {
    register();
  }
})(typeof window !== "undefined" ? window : globalThis);
