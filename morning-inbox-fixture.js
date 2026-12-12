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

  function sample() {
    return [
      {
        id: "preview-inbox:growth-analyst",
        slug: "preview-growth-analyst",
        kind: "application",
        state: "ready",
        title: "Growth Analyst",
        company: "Northwind Studio",
        summary: "Résumé and cover letter are written and checked against the posting.",
        detail: "Your résumé backs 6 of 8 requirements; 2 gaps to address.",
        verbs: ["approve", "edit", "skip"],
        approveLabel: "Approve",
        approveEffect: "Marks this sample draft approved. " + NOTHING_SAVED,
        editTab: "drafts",
      },
      {
        id: "preview-inbox:revenue-operations",
        slug: "preview-revenue-operations",
        kind: "application",
        state: "working",
        title: "Revenue Operations Lead",
        company: "Cedar Relay",
        summary: "JobBored is still working on this role.",
        verbs: ["skip"],
        approveEffect: "Nothing to approve until JobBored finishes this role. " + NOTHING_SAVED,
      },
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
        approveEffect: "Marks this sample follow-up done for today. " + NOTHING_SAVED,
      },
    ];
  }

  var items = null;
  var createdAt = "";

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
      lastRun: { status: "ok", startedAt: at(2, 0), finishedAt: at(2, 14), found: 4, researched: 2, drafted: 1 },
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

  var provider = {
    version: 1,
    getState: getState,
    refresh: function () {
      return later(function () { emit(EVENT); });
    },
    act: act,
  };

  function allowed() {
    var d = root.JobBoredMorning && root.JobBoredMorning.data;
    if (d && typeof d.mayRegisterFixture === "function") return d.mayRegisterFixture();
    var c = root.COMMAND_CENTER_CONFIG || {};
    return c.roleWorkflowFixture === true && c.jobBoredRuntime !== "desktop";
  }

  /** Register when the rule allows it. Returns true when this call did. */
  function register() {
    if (root.JobBoredInbox || !allowed()) return false;
    items = sample();
    createdAt = new Date().toISOString();
    root.JobBoredInbox = provider;
    emit(EVENT);
    return true;
  }

  root.JobBoredMorningInboxFixture = { register: register };

  var doc = root.document;
  if (doc && doc.readyState === "loading") {
    doc.addEventListener("DOMContentLoaded", register, { once: true });
  } else {
    register();
  }
})(typeof window !== "undefined" ? window : globalThis);
