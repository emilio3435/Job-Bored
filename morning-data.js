/* ============================================================
   morning-data.js — what the morning region says (W2-S4)
   ------------------------------------------------------------
   Pure functions, no DOM. morning.js draws what these return.

   The morning region owns no role of its own except inbox items: its
   head and "What changed" are counts that point at the section that
   owns those roles (getOwnership in today-data.js), so a number here
   can always be followed to cards somebody can reach.

   Published as window.JobBoredMorning.data.
   ============================================================ */
(function (root) {
  "use strict";

  var READY_CAP = 5;
  var DAY_MS = 24 * 60 * 60 * 1000;

  var WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
  var MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

  function count(n) {
    return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
  }

  function plural(n, one, many) {
    return n + " " + (n === 1 ? one : many);
  }

  function dateOf(now) {
    if (now instanceof Date) return now;
    if (Number.isFinite(now)) return new Date(now);
    return new Date();
  }

  /** "Friday, Dec 11": the page's one h1. */
  function titleFor(now) {
    var d = dateOf(now);
    return WEEKDAYS[d.getDay()] + ", " + MONTHS[d.getMonth()] + " " + d.getDate();
  }

  /** "2:14 am", local time. Empty for a value that is not a date. */
  function clockOf(iso) {
    var ms = Date.parse(iso);
    if (!Number.isFinite(ms)) return "";
    var d = new Date(ms);
    var h = d.getHours();
    var m = d.getMinutes();
    return (h % 12 || 12) + ":" + (m < 10 ? "0" : "") + m + (h < 12 ? " am" : " pm");
  }

  /**
   * Page state from the Sheet read and how many rows are held:
   *   ready      rows are held (a later failed refresh is the sync banner's news)
   *   loading    a read is in flight, or nothing can be read yet
   *   failed     the read failed and nothing is held
   *   first-run  the read finished and the pipeline is empty
   * Before any read signal, an empty pipeline counts as empty, the same
   * rule Today's own empty card follows, so the two never disagree.
   */
  function pageStateOf(opts) {
    var o = opts || {};
    var size = o.size;
    if (Number.isFinite(size) && size > 0) return "ready";
    if (o.dataState === "loading") return "loading";
    if (o.dataState === "failed") return "failed";
    if (size === 0) return "first-run";
    return "loading";
  }

  /**
   * The head's summary. In any state but ready it is one sentence with no
   * number in it: a count before the read lands would be a guess.
   * Each jump's number is the count of the section it lands on.
   */
  function summaryOf(opts) {
    var o = opts || {};
    var state = o.pageState;
    if (state === "loading") return { text: "Loading your pipeline…", jumps: [] };
    if (state === "failed") return { text: "Your pipeline didn't load.", jumps: [] };
    if (state === "first-run") return { text: "Your pipeline is empty.", jumps: [] };
    var counts = o.counts || {};
    var jumps = [];
    var ready = count(counts.ready);
    var needs = count(counts.needs);
    var fresh = count(counts.fresh);
    if (o.readyShown && ready > 0) jumps.push({ section: "ready", n: ready, label: ready + " ready for approval" });
    if (needs > 0) jumps.push({ section: "needs", n: needs, label: needs + (needs === 1 ? " needs you" : " need you") });
    if (fresh > 0) jumps.push({ section: "fresh", n: fresh, label: plural(fresh, "fresh role", "fresh roles") });
    if (!jumps.length) return { text: "Nothing needs you this morning.", jumps: [] };
    return { text: "", jumps: jumps };
  }

  /** The overnight run, as one plain line. Null when there is nothing to say. */
  function runLineOf(lastRun) {
    if (!lastRun || typeof lastRun !== "object") return null;
    var tally = "found " + count(lastRun.found) + ", researched " + count(lastRun.researched) +
      ", drafted " + count(lastRun.drafted);
    if (lastRun.status === "failed" || lastRun.status === "partial") {
      var why = typeof lastRun.message === "string" && lastRun.message.trim() ? ": " + lastRun.message.trim() : "";
      return { tone: "warn", text: "Last night's run did not finish" + why + "." };
    }
    if (lastRun.status === "running") {
      return { tone: "ok", text: "The overnight run is still working: " + tally + " so far." };
    }
    if (lastRun.status === "ok") {
      var at = clockOf(lastRun.finishedAt);
      return { tone: "ok", text: "Overnight run finished" + (at ? " " + at : "") + ": " + tally + "." };
    }
    return null;
  }

  /* The new roles may belong to any section; the line points at one that
     actually holds some of them, so following it never lands on nothing. */
  function newRolesTarget(keys, byKey, order) {
    var owners = byKey || {};
    order = order || ["fresh", "ready", "needs"];
    for (var i = 0; i < order.length; i++) {
      for (var j = 0; j < keys.length; j++) {
        if (owners[String(keys[j])] === order[i]) return order[i];
      }
    }
    return null;
  }

  /**
   * "What changed": counts since the last visit and the overnight run.
   *   recap   dawn-data's buildRecap (sinceLabel, newCount, strongCount,
   *           newKeys, replyCount), or null before the Brief has rendered
   *   byKey   getOwnership().byKey, for where each count points
   *   inbox   the provider's state, or null when there is no provider
   * State "loading" while the recap is unknown, so a first paint never
   * claims "Nothing new".
   */
  function changedOf(opts) {
    var o = opts || {};
    var recap = o.recap;
    if (!recap) return { state: "loading", sinceLabel: "", lines: [], emptyText: "" };
    var since = recap.sinceLabel || "in the last day";
    var lines = [];
    var fresh = count(recap.newCount);
    if (fresh > 0) {
      var strong = count(recap.strongCount);
      lines.push({
        id: "new-roles",
        text: plural(fresh, "new role", "new roles") + (strong > 0 ? ", " + plural(strong, "strong fit", "strong fits") : ""),
        jump: newRolesTarget(Array.isArray(recap.newKeys) ? recap.newKeys : [], o.byKey),
      });
    }
    var replies = count(recap.replyCount);
    if (replies > 0) {
      /* A reply is drawn in Needs, or on its Ready card when the inbox
         holds the role: jump to where the replied rows are (Sol S3). */
      var replyKeys = Array.isArray(recap.replyKeys) ? recap.replyKeys : null;
      lines.push({
        id: "replies",
        text: plural(replies, "new reply", "new replies"),
        jump: replyKeys ? newRolesTarget(replyKeys, o.byKey, ["needs", "ready"]) || "needs" : "needs",
      });
    }
    var inbox = o.inbox;
    var lastRun = inbox && inbox.lastRun;
    var drafted = lastRun ? count(lastRun.drafted) : 0;
    if (drafted > 0 && o.readyShown) {
      lines.push({ id: "drafted", text: plural(drafted, "application drafted", "applications drafted"), jump: "ready" });
    }
    var run = runLineOf(lastRun);
    if (run) lines.push({ id: "run", text: run.text, tone: run.tone, jump: null });
    return {
      state: lines.length ? "ready" : "empty",
      sinceLabel: since,
      lines: lines,
      emptyText: "Nothing new " + since + ".",
    };
  }

  /* ---------------- the inbox ---------------- */

  function configOf(config) {
    return config || root.COMMAND_CENTER_CONFIG || {};
  }

  /** In the Mac app the inbox is part of the product: a missing provider is
   *  a failure the owner must see (defect W2-1), not a page without it. */
  function inboxRequired(config) {
    return configOf(config).jobBoredRuntime === "desktop";
  }

  /** The sample inbox may stand in only in the browser preview, never in
   *  the app, where it would hide a real provider that failed to load. */
  function mayRegisterFixture(config) {
    var c = configOf(config);
    return c.roleWorkflowFixture === true && c.jobBoredRuntime !== "desktop";
  }

  /**
   * Match each inbox item to a loaded row: by its job ref when it has one,
   * else by the workflow role id, else unmatched (key null). An item from
   * another Sheet is dropped: it says nothing about this pipeline.
   *   env.rows           JobBored.getPipelineJobs()
   *   env.sheetId        the open Sheet
   *   env.indexOfJobRef  sheetsWrite.indexOfJobRef
   *   env.roleIdFor      JBRoleWorkflow.roleIdFor
   */
  function matchItems(items, env) {
    var e = env || {};
    var rows = Array.isArray(e.rows) ? e.rows : [];
    var byRoleId = null;
    function roleIndex(roleId) {
      if (typeof e.roleIdFor !== "function" || !roleId) return -1;
      if (!byRoleId) {
        byRoleId = Object.create(null);
        for (var i = 0; i < rows.length; i++) {
          var id = "";
          try { id = e.roleIdFor(rows[i]) || ""; } catch (_) { id = ""; }
          if (!id) continue;
          /* Two rows with one identity: no single row to point at. */
          byRoleId[id] = Object.prototype.hasOwnProperty.call(byRoleId, id) ? -2 : i;
        }
      }
      var hit = Object.prototype.hasOwnProperty.call(byRoleId, roleId) ? byRoleId[roleId] : -1;
      return hit;
    }
    var out = [];
    (Array.isArray(items) ? items : []).forEach(function (item) {
      if (!item || typeof item !== "object") return;
      if (e.sheetId && item.sheetId && String(item.sheetId) !== String(e.sheetId)) return;
      var idx = -1;
      var twice = false;
      if (item.jobRef && typeof e.indexOfJobRef === "function") {
        try { idx = e.indexOfJobRef(item.jobRef); } catch (_) { idx = -1; }
        if (!(Number.isInteger(idx) && idx >= 0 && idx < rows.length)) idx = -1;
      }
      if (idx < 0) {
        var byId = roleIndex(item.roleId);
        if (byId === -2) twice = true;
        else idx = byId;
      }
      out.push({ item: item, key: idx >= 0 ? String(idx) : null, listedTwice: twice });
    });
    return out;
  }

  /* ---------------- Ready cards (W2-S5) ---------------- */

  var KIND_ORDER = ["application", "follow-up", "let-go"];
  var SECTION_NAMES = { needs: "Needs you today", fresh: "Apply while it\u2019s fresh", letgo: "Let these go" };
  var SUMMARY_MAX = 160;

  function textOf(v) {
    return typeof v === "string" ? v.replace(/\s+/g, " ").trim() : "";
  }

  function sameText(a, b) {
    return !!a && !!b && a.toLowerCase().replace(/[.\s]+$/, "") === b.toLowerCase().replace(/[.\s]+$/, "");
  }

  /** One line of the discovery worker's Summary (Pipeline column AD), cut at
   *  a word so a long description never pushes the buttons off the card. */
  function aboutLineOf(row) {
    var s = textOf(row && row.summary);
    if (!s) return "";
    if (s.length <= SUMMARY_MAX) return s;
    var cut = s.slice(0, SUMMARY_MAX);
    var space = cut.lastIndexOf(" ");
    if (space > SUMMARY_MAX / 2) cut = cut.slice(0, space);
    return cut.replace(/[\s,;:.]+$/, "") + "…";
  }

  /* Cards by kind, then in the provider's own order within a kind (W1 ranks). */
  function byKindOrder(cards) {
    return cards
      .map(function (c, i) { return { c: c, i: i, k: KIND_ORDER.indexOf(c.item.kind) }; })
      .sort(function (a, b) {
        var ka = a.k < 0 ? KIND_ORDER.length : a.k;
        var kb = b.k < 0 ? KIND_ORDER.length : b.k;
        return ka !== kb ? ka - kb : a.i - b.i;
      })
      .map(function (x) { return x.c; });
  }

  /**
   * The buttons a card offers: one per verb the item lists, in the order
   * approve, edit, retry, skip, restore, each under its own label (Approve
   * under the item's approveLabel), whatever the item's kind or state.
   * Refusals, before any verb:
   *   - an item that does not promise `sends: false`, or that has no
   *     sentence saying what Approve does, gets no Approve (honesty rule 4);
   *     the first also loses every verb but Open;
   *   - a role listed twice in the Sheet gets no one-tap button at all;
   *   - an item that matches no loaded row cannot be edited or opened.
   * Open (not an inbox verb, just the dossier) is added only when the item
   * lists no edit verb, so every matched card can be looked at.
   * At most one button is the solid primary: Approve, else Try again, else
   * the first enabled Edit / Open / Restore. Skip never is.
   * Returns { buttons: [{ verb, label, primary, disabled }], note }.
   */
  function cardActionsOf(card) {
    var it = (card && card.item) || {};
    var verbs = Array.isArray(it.verbs) ? it.verbs : [];
    var has = function (v) { return verbs.indexOf(v) !== -1; };
    var canOpen = !!card.matched && !card.listedTwice;
    var buttons = [];
    var note = "";
    if (card.listedTwice) {
      return { buttons: [], note: "This role is listed twice in your Sheet. Open it from Pipeline." };
    }
    /* An item still being written offers Skip only (owner decision, UX
       Today take A): there is nothing to approve, edit or open yet. */
    if (it.state === "working") {
      if (has("skip")) buttons.push({ verb: "skip", label: "Skip", primary: false, disabled: false });
      return { buttons: buttons, note: "" };
    }
    if (it.sends !== false) {
      note = "Open it to review. This page never sends anything.";
      buttons.push({ verb: "open", label: "Open", primary: false, disabled: !canOpen });
      if (!canOpen) note += " This role is not in your Pipeline right now.";
      return { buttons: buttons, note: note };
    }
    if (has("approve") && textOf(it.approveEffect)) {
      buttons.push({ verb: "approve", label: textOf(it.approveLabel) || "Approve", primary: false, disabled: false });
    }
    /* Edit is the item's verb and goes through act(); it keeps its own name
       in every state, so a failed or approved application still says what
       the owner can do with it rather than a bare Open. */
    if (has("edit")) buttons.push({ verb: "edit", label: "Edit", primary: false, disabled: !canOpen });
    else if (it.state !== "skipped" && card.matched) buttons.push({ verb: "open", label: "Open", primary: false, disabled: !canOpen });
    if (has("retry")) buttons.push({ verb: "retry", label: "Try again", primary: false, disabled: false });
    if (has("skip")) buttons.push({ verb: "skip", label: "Skip", primary: false, disabled: false });
    if (has("restore")) buttons.push({ verb: "restore", label: "Restore", primary: false, disabled: false });
    var lead = null;
    ["approve", "retry", "edit", "open", "restore"].some(function (verb) {
      for (var i = 0; i < buttons.length; i++) {
        if (buttons[i].verb === verb && !buttons[i].disabled) { lead = buttons[i]; return true; }
      }
      return false;
    });
    if (lead) lead.primary = true;
    if (!card.matched) note = "This role is not in your Pipeline right now.";
    return { buttons: buttons, note: note };
  }

  /** What the card's status line says once the provider has answered. */
  function resultLineOf(verb, result) {
    var r = result || {};
    if (r.ok) {
      var msg = textOf(r.message);
      if (msg) return msg;
      if (verb === "approve") return "Approved. Nothing was sent.";
      if (verb === "skip") return "Skipped.";
      if (verb === "restore") return "Restored.";
      if (verb === "retry") return "Trying again.";
      if (verb === "undo") return "Undone.";
      return "";
    }
    return textOf(r.reason) || textOf(r.message) || "That did not save. Nothing changed.";
  }

  /**
   * C-4: how many open cards of each kind Ready holds, so Today's follow-up
   * band and the Brief's let-go list can say "N in Ready for your approval"
   * instead of "nothing is due" above a role that is due.
   */
  function kindCountsOf(cards) {
    var out = { application: 0, "follow-up": 0, "let-go": 0 };
    (cards || []).forEach(function (c) {
      var k = c && c.item && c.item.kind;
      if (Object.prototype.hasOwnProperty.call(out, k)) out[k] += 1;
    });
    return out;
  }

  /** "2 follow-ups in Ready for your approval". */
  function pointerTextOf(kind, n) {
    var what = kind === "follow-up" ? plural(n, "follow-up", "follow-ups")
      : kind === "let-go" ? plural(n, "role to let go", "roles to let go")
      : plural(n, "application", "applications");
    return what + " in Ready for your approval";
  }

  /** { "<jobKey>": true | "skipped" } for getOwnership. Items that matched
   *  no row own nothing; their cards carry an empty role. */
  function readyKeysOf(matches) {
    var keys = {};
    (matches || []).forEach(function (m) {
      if (m.key == null) return;
      var skipped = m.item.state === "skipped";
      /* An open item wins over a skipped one for the same row. */
      if (skipped) { if (keys[m.key] !== true) keys[m.key] = "skipped"; }
      else keys[m.key] = true;
    });
    return keys;
  }

  /**
   * The Ready section, from the provider (or its absence).
   *   provider  bool: window.JobBoredInbox is registered
   *   broken    bool: it is registered without act() or refresh(), so no
   *             button it would draw could do anything (Sol B6)
   *   inbox     its getState(), or null when that threw
   *   matches   matchItems(...) of inbox.items
   *   byKey     getOwnership().byKey (a skipped item whose row needs the
   *             owner is drawn by Today, so its card here is not tagged)
   *   urgent    getOwnership().urgent
   *   rows      the loaded rows, for the discovery Summary line
   *   required  inboxRequired(config)
   *   now       ms, for "Last checked"
   * Count is every open card the section holds, drawn or behind "Show more".
   */
  function readyOf(opts) {
    var o = opts || {};
    var base = { hidden: false, state: "empty", count: 0, line: "", lineTone: null, retry: false, cards: [], skipped: [], stage: [], byKind: kindCountsOf([]), cap: READY_CAP, runLine: null, checked: "" };
    if (!o.provider) {
      if (o.required) {
        base.state = "failed";
        /* The app ships the provider; without it nothing can be prepared
           or approved here, and the owner must be able to see that. */
        base.line = "Approvals did not load. Nothing was approved or sent. Quit and reopen JobBored to try again.";
        return base;
      }
      base.hidden = true;
      base.state = "unavailable";
      return base;
    }
    if (o.broken) {
      base.state = "failed";
      base.line = "Approvals did not load. Nothing was approved or sent. Quit and reopen JobBored to try again.";
      return base;
    }
    var inbox = o.inbox;
    if (!inbox || typeof inbox !== "object") {
      base.state = "failed";
      base.line = "Approvals did not load.";
      base.retry = true;
      return base;
    }
    var reason = typeof inbox.reason === "string" && inbox.reason.trim() ? inbox.reason.trim() : "";
    if (inbox.status === "unavailable") {
      base.state = "unavailable";
      base.line = reason || "Approvals are not available here.";
      return base;
    }
    if (inbox.status === "loading") {
      base.state = "loading";
      base.line = "Checking what's ready…";
      return base;
    }
    /* "ready" without the list it reports is a broken answer, not an empty
       one: nothing on it can be called "nothing waiting" (Sol B6). */
    if (inbox.status !== "ready" || !Array.isArray(inbox.items)) {
      base.state = "failed";
      base.line = /^couldn.t load what.s ready/i.test(reason) ? reason
        : "Couldn't load what's ready." + (reason ? " " + reason : "");
      base.retry = true;
      return base;
    }
    var byKey = o.byKey || {};
    var urgent = o.urgent || {};
    var rows = Array.isArray(o.rows) ? o.rows : [];
    (o.matches || []).forEach(function (m) {
      /* With no rows held (signed out, or the Sheet not read yet) there is
         no row an item could still be about; its title is not shown. */
      if (m.key == null && !rows.length) return;
      var owned = m.key != null && byKey[m.key] === "ready";
      var it = m.item;
      /* Sol F16: the reason the row also needs the owner is drawn once, on
         this card, and not again when the item's own text already says it
         (a follow-up item's summary is that same headline). */
      var why = owned ? urgent[m.key] : null;
      var line = why ? textOf(why.headline) : "";
      if (line && (sameText(line, textOf(it.summary)) || sameText(line, textOf(it.detail)))) line = "";
      /* A follow-up card is that follow-up: its summary already says it is
         due, in the provider's words, so the page's own "Follow up today" /
         "Follow-up slipped 2 days" would draw the same headline twice. */
      if (line && it.kind === "follow-up" && (why.reason === "follow-up" || why.reason === "due")) line = "";
      /* A skipped item whose row another section owns now (they replied)
         is drawn there; Skipped keeps one line pointing at it, never a
         second full card for the same role (Sol B5). */
      var elsewhere = !owned && it.state === "skipped" && m.key != null && SECTION_NAMES[byKey[m.key]] ? byKey[m.key] : "";
      if (elsewhere) {
        base.skipped.push({ item: it, key: m.key, elsewhere: elsewhere, elsewhereName: SECTION_NAMES[elsewhere] });
        return;
      }
      var card = {
        item: it,
        key: m.key,
        role: owned ? m.key : "",
        matched: m.key != null,
        listedTwice: !!m.listedTwice,
        urgent: line,
        about: m.key != null ? aboutLineOf(rows[Number(m.key)]) : "",
      };
      card.actions = cardActionsOf(card);
      card.visual = visualOf(card, m.key != null ? rows[Number(m.key)] : null, o.now);
      if (it.state === "skipped") base.skipped.push(card);
      else base.cards.push(card);
    });
    base.cards = byKindOrder(base.cards);
    base.skipped = byKindOrder(base.skipped);
    base.stage = stageOf(base);
    base.byKind = kindCountsOf(base.cards);
    /* Waiting for a decision: an approved item stays listed by the
       provider (Done today) but is no longer ready for approval. */
    base.count = base.cards.filter(function (c) { return c.item.state !== "approved"; }).length;
    base.state = base.cards.length ? "ready" : "empty";
    if (inbox.applications === "failed") {
      /* The helper's part failed (W1 publishes "ready" with the people
         kinds it could still build): say so in this section, offer Try
         again, and keep any follow-up or let-go card actionable. */
      base.line = reason || "Prepared applications did not load.";
      base.lineTone = "warn";
      base.retry = true;
      if (!base.cards.length) base.state = "failed";
    } else if (!base.cards.length && inbox.applications === "unavailable" && reason) {
      base.line = reason;
    } else if (!base.cards.length) {
      base.line = "Nothing is waiting for your approval.";
    }
    var run = runLineOf(inbox.lastRun);
    if (run && !base.cards.length) base.runLine = run;
    var updated = Date.parse(inbox.updatedAt);
    var now = Number.isFinite(o.now) ? o.now : Date.now();
    if (Number.isFinite(updated) && now - updated > DAY_MS) {
      var d = new Date(updated);
      base.checked = "Last checked " + MONTHS[d.getMonth()] + " " + d.getDate() + ".";
    }
    return base;
  }

  /* ---------------- the stage (UX Today, take A) ----------------
     One decision on the stage, the rest in a queue beside it. Every value
     here comes from the provider's item state or from the Sheet row the
     item matched; nothing is read out of a sentence. */

  var KIND_LABEL = { application: "Application", "follow-up": "Follow-up", "let-go": "Let go" };

  /** "Northwind Studio" -> "NS", "Brightloop" -> "Br", "Alder & Finch" -> "AF". */
  function initialsOf(name) {
    var words = textOf(name).replace(/&/g, " ").split(/\s+/).filter(Boolean);
    if (!words.length) return "?";
    if (words.length > 1) return (words[0].charAt(0) + words[1].charAt(0)).toUpperCase();
    var w = words[0];
    return w.charAt(0).toUpperCase() + (w.length > 1 ? w.charAt(1).toLowerCase() : "");
  }

  /**
   * The decisions in stage order, each { id, kind, phase, working }:
   *   phase "open"     waiting for a decision (ready, working or failed)
   *         "done"     the provider reports it approved
   *         "skipped"  the provider reports it skipped
   * Ready items come first in the provider's kind order, then the ones still
   * being written (so a run in progress never blocks a decision), then the
   * decided ones. Skipped items whose role moved to another section are left
   * out: that section draws them.
   */
  function stageOf(ready) {
    var r = ready || {};
    var first = [];
    var writing = [];
    var done = [];
    var skipped = [];
    (r.cards || []).forEach(function (c) {
      var it = c.item || {};
      var entry = { id: String(it.id), kind: it.kind, working: it.state === "working", phase: it.state === "approved" ? "done" : "open" };
      if (entry.phase === "done") done.push(entry);
      else if (entry.working) writing.push(entry);
      else first.push(entry);
    });
    (r.skipped || []).forEach(function (c) {
      if (c.elsewhere) return;
      skipped.push({ id: String(c.item.id), kind: c.item.kind, working: false, phase: "skipped" });
    });
    return first.concat(writing, done, skipped);
  }

  /** The next open decision after `fromId`, wrapping round; null when none. */
  function nextOpenOf(entries, fromId) {
    var list = Array.isArray(entries) ? entries : [];
    var n = list.length;
    if (!n) return null;
    var at = -1;
    for (var i = 0; i < n; i++) if (list[i].id === fromId) { at = i; break; }
    for (var k = 1; k <= n; k++) {
      var e = list[(at + k + n) % n];
      if (e.phase === "open" && e.id !== fromId) return e.id;
    }
    return null;
  }

  /** The open decision before `fromId`, wrapping round; null when none. */
  function prevOpenOf(entries, fromId) {
    var list = Array.isArray(entries) ? entries : [];
    return nextOpenOf(list.slice().reverse(), fromId);
  }

  /**
   * Which decision is on the stage.
   *   current      the id the owner left on the stage (or null)
   *   advanceFrom  the id a verb just went through on, or null: once the
   *                provider reports it decided, the stage moves to the next
   *                open one; until then it stays (nothing moves on a click)
   * A current id that is still listed stays, decided or not (the owner may
   * have brought a decided one back to look at it); else the first open one;
   * else the first listed; null for an empty list.
   */
  function currentOf(entries, current, advanceFrom) {
    var list = Array.isArray(entries) ? entries : [];
    if (!list.length) return null;
    var byId = Object.create(null);
    list.forEach(function (e) { byId[e.id] = e; });
    if (advanceFrom != null && byId[advanceFrom] && byId[advanceFrom].phase !== "open") {
      return nextOpenOf(list, advanceFrom) || advanceFrom;
    }
    if (current != null && byId[current]) return current;
    for (var i = 0; i < list.length; i++) if (list[i].phase === "open") return list[i].id;
    return list[0].id;
  }

  /** How many of the listed decisions are made: { decided, total }. */
  function progressOf(entries) {
    var list = Array.isArray(entries) ? entries : [];
    var decided = list.filter(function (e) { return e.phase !== "open"; }).length;
    return { decided: decided, total: list.length };
  }

  var DAY = 86400000;

  /* A Sheet date: "2026-12-05" is that local calendar day; anything else
     that Date can read is taken as is. NaN when it is not a date. */
  function dayOf(value) {
    var s = textOf(value == null ? "" : String(value));
    if (!s) return NaN;
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
    var ms = m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])).getTime() : Date.parse(s);
    if (!Number.isFinite(ms)) return NaN;
    var d = new Date(ms);
    return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  }

  function daysBetween(fromDay, toDay) {
    return Math.round((toDay - fromDay) / DAY);
  }

  /** "Yesterday", "Today", "Tomorrow", "3 days ago", "In 3 days". */
  function relativeDayOf(diff) {
    if (diff === 0) return "Today";
    if (diff === -1) return "Yesterday";
    if (diff === 1) return "Tomorrow";
    return diff < 0 ? -diff + " days ago" : "In " + diff + " days";
  }

  /**
   * What the stage can draw for a card beyond its words, from structured
   * sources only:
   *   fit         the matched row's Fit Score (0 to 10), for the ring
   *   documents   true when the item names a tab to edit its documents on
   *               (editTab), so there are documents to show
   *   applied     days since the row's Applied Date
   *   due         the row's Follow-up Date against today: { diff, word }
   * and from the item's optional facts (the provider's data, UX Today take A):
   *   requirements  { backed, gaps, total } for the pips and the gap chip
   *   form          "checked" | "unreadable" | "not-checked"
   *   nextFollowUp  { day, label, diff } from facts.nextFollowUp (YYYY-MM-DD)
   *   days          facts.daysSinceApplied, for a let-go
   * Each is null when its source is missing; the stage then leaves that
   * visual out rather than guess it. Nothing here is read out of a
   * sentence (summary, detail, approveEffect).
   */
  function visualOf(card, row, now) {
    var it = (card && card.item) || {};
    var out = { kind: it.kind, working: it.state === "working", fit: null, documents: false, applied: null, due: null };
    var nowDate = new Date(Number.isFinite(now) ? now : Date.now());
    var today = new Date(nowDate.getFullYear(), nowDate.getMonth(), nowDate.getDate()).getTime();
    if (row && typeof row === "object") {
      var raw = row.fitScore;
      var n = raw === "" || raw == null ? NaN : Number(raw);
      if (Number.isFinite(n) && n > 0) {
        var ten = n > 10 ? n / 10 : n;
        if (ten <= 10) out.fit = { value: Math.round(ten), percent: Math.round(ten * 10) };
      }
      var applied = dayOf(row.appliedDate);
      if (Number.isFinite(applied) && applied <= today) out.applied = daysBetween(applied, today);
      var due = dayOf(row.followUpDate);
      if (Number.isFinite(due)) {
        var diff = daysBetween(today, due);
        out.due = { diff: diff, word: relativeDayOf(diff) };
      }
    }
    var f = factsOf(it);
    /* "Drafted" only when the provider says the files exist; an Edit tab is no evidence (ux-today-B5). */
    out.documents = it.kind === "application" && !out.working && f.documents === true;
    out.requirements = it.kind === "application" && !out.working ? f.requirements : null;
    out.form = it.kind === "application" && !out.working ? f.form : null;
    out.nextFollowUp = null;
    if (it.kind === "follow-up" && f.nextFollowUp) {
      var nd = dayOf(f.nextFollowUp);
      var nextDate = new Date(nd);
      out.nextFollowUp = { day: f.nextFollowUp, label: MONTHS[nextDate.getMonth()] + " " + nextDate.getDate(), diff: daysBetween(today, nd) };
    }
    out.days = it.kind === "let-go" ? f.daysSinceApplied : null;
    return out;
  }

  var FORM_STATES = { checked: true, unreadable: true, "not-checked": true };

  function whole(n) {
    return typeof n === "number" && isFinite(n) && n >= 0 && Math.floor(n) === n;
  }

  /** The item's facts, each kept only when it is well formed; a malformed
   *  one is treated as absent (the sentence still says it). */
  function factsOf(it) {
    var f = it && it.facts && typeof it.facts === "object" ? it.facts : {};
    var out = { requirements: null, form: null, documents: null, nextFollowUp: null, daysSinceApplied: null };
    var r = f.requirements;
    if (r && typeof r === "object" && whole(r.backed) && whole(r.gaps) && whole(r.total) && r.total > 0 && r.backed + r.gaps === r.total) {
      out.requirements = { backed: r.backed, gaps: r.gaps, total: r.total };
    }
    if (typeof f.form === "string" && FORM_STATES[f.form]) out.form = f.form;
    if (typeof f.documents === "boolean") out.documents = f.documents;
    if (typeof f.nextFollowUp === "string" && /^\d{4}-\d{2}-\d{2}$/.test(f.nextFollowUp) && Number.isFinite(dayOf(f.nextFollowUp))) {
      out.nextFollowUp = f.nextFollowUp;
    }
    if (whole(f.daysSinceApplied)) out.daysSinceApplied = f.daysSinceApplied;
    return out;
  }

  /** The effect's last sentence, for the one line shown at rest; the full
   *  sentence is a tap, a hover or a focus away and is never cut. */
  function effectRestOf(effect) {
    var s = textOf(effect);
    if (!s) return "";
    var parts = s.match(/[^.!?]+[.!?]+/g);
    return parts && parts.length ? parts[parts.length - 1].trim() : s;
  }

  root.JobBoredMorning = root.JobBoredMorning || {};
  root.JobBoredMorning.data = {
    KIND_LABEL: KIND_LABEL,
    initialsOf: initialsOf,
    stageOf: stageOf,
    nextOpenOf: nextOpenOf,
    prevOpenOf: prevOpenOf,
    currentOf: currentOf,
    progressOf: progressOf,
    visualOf: visualOf,
    factsOf: factsOf,
    effectRestOf: effectRestOf,
    relativeDayOf: relativeDayOf,
    READY_CAP: READY_CAP,
    titleFor: titleFor,
    clockOf: clockOf,
    pageStateOf: pageStateOf,
    summaryOf: summaryOf,
    runLineOf: runLineOf,
    changedOf: changedOf,
    inboxRequired: inboxRequired,
    mayRegisterFixture: mayRegisterFixture,
    matchItems: matchItems,
    readyKeysOf: readyKeysOf,
    readyOf: readyOf,
    KIND_ORDER: KIND_ORDER.slice(),
    aboutLineOf: aboutLineOf,
    cardActionsOf: cardActionsOf,
    resultLineOf: resultLineOf,
    kindCountsOf: kindCountsOf,
    pointerTextOf: pointerTextOf,
  };
})(typeof window !== "undefined" ? window : globalThis);
