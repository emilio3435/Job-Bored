/* ============================================================
   morning.js — the morning region: head, What changed, Ready (W2-S4)
   ------------------------------------------------------------
   Renders [data-region="morning"], the first of the home page's three
   regions (morning, today, dawn). It draws:
     - the page's one h1 (the date) and a summary whose numbers jump to
       the section that holds those roles;
     - "What changed": counts since the last visit and the overnight run,
       each pointing at a section, never at a role;
     - the host of "Ready for your approval", with its loading, empty,
       unavailable and failed states, the inbox cards the provider lists
       (W2-S5: approve, edit, skip, retry and restore go through
       JobBoredInbox.act; skipped items sit in a closed "Skipped (n)"
       list), and the stable <div data-morning-slot="inbox-controls"> W1
       draws its run controls into.

   This page performs no inbox write itself and never removes a card on a
   click: a card leaves when the provider stops listing it.

   Reads, never writes: JobBoredToday.data.getOwnership (who owns a row),
   JobBoredDawn.getLastViewModel (the recap; dawn.js keeps the "since you
   last looked" baseline), window.JobBoredInbox (optional, read lazily).

   Publishes window.JobBoredMorning { version, pageState, getModel,
   readyKeys, scheduleRender, data } and fires jb:morning:rendered.
   Re-renders on state signals only; it observes no DOM subtree.
   ============================================================ */
(function (root) {
  "use strict";

  var REGION_SELECTOR = '[data-region="morning"]';
  var INBOX_VERBS = ["approve", "edit", "skip", "retry", "restore"];

  var dataState = "unknown";
  var dataGeneration = null;
  var scheduled = false;
  var wired = false;
  var bodyObserver = null;
  /* The decision on the stage (UX Today, take A), by item id. A verb that
     succeeds sets advanceFrom; once the provider reports that item decided,
     the stage moves to the next open one. */
  var stageCurrent = null;
  var advanceFrom = null;
  /* The item whose full effect sentence the owner opened with the info
     button; at phone width it is open by default (morning.css). */
  var effectOpenFor = null;
  /* The Skipped disclosure as the owner left it; a repaint rebuilds it. */
  var skippedOpen = false;
  var retrying = false;
  var lastModel = null;
  /* Per item id: a tap in flight or its answer, kept until the provider
     stops listing the item. { phase: "saving" | "done" | "failed", verb,
     line, undo }. */
  var acts = Object.create(null);
  /* The last answer that offered Undo, for when its card has already left
     the list (a let-go moves the role out of the inbox at once). */
  var lastUndo = null;
  /* Sheet-save problems (inbox-controls.js draws them) live in this node;
     it is moved, never rebuilt, so what was drawn survives every re-render.
     The run controls themselves moved to Settings > Overnight preparation. */
  var incidentSlot = null;
  /* Per item id: the job ref of the row its card was drawn for (Sol B2).
     A click resolves the role through it, so a reorder before the repaint
     cannot hand the tap to whatever row now sits at the drawn index. */
  var drawnRefs = Object.create(null);
  /* Bumped when the session ends and when the next one begins: an answer
     from before then belongs to another session and is dropped, never drawn
     or announced. */
  var session = 0;
  /* True from sign-out until auth-session.js reports someone signed in
     again. While it holds, nothing the inbox says reaches the page: the
     provider may still hold the ended session's items, its run summary or
     its log, or answer late (Sol round 2, B1). */
  var signedOut = false;

  function data() {
    return (root.JobBoredMorning && root.JobBoredMorning.data) || null;
  }

  function getRegion() {
    return document.querySelector(REGION_SELECTOR);
  }

  function shouldRun() {
    return !!(document.body && document.body.classList && document.body.classList.contains("jb-v2"));
  }

  function el(tag, attrs, kids) {
    var node = document.createElement(tag);
    if (attrs) {
      for (var k in attrs) {
        if (!Object.prototype.hasOwnProperty.call(attrs, k)) continue;
        var v = attrs[k];
        if (v == null || v === false) continue;
        if (k === "class") node.className = v;
        else if (k === "text") node.textContent = String(v);
        else node.setAttribute(k, v === true ? "" : String(v));
      }
    }
    if (kids) {
      var arr = Array.isArray(kids) ? kids : [kids];
      for (var i = 0; i < arr.length; i++) {
        var c = arr[i];
        if (c == null || c === false) continue;
        node.appendChild(typeof c === "string" ? document.createTextNode(c) : c);
      }
    }
    return node;
  }

  /* ---------------- reading the page's sources ---------------- */

  function pipelineRows() {
    var api = root.JobBored;
    if (!api || typeof api.getPipelineJobs !== "function") return null;
    try {
      var rows = api.getPipelineJobs();
      return Array.isArray(rows) ? rows : null;
    } catch (_) {
      return null;
    }
  }

  function sheetId() {
    var api = root.JobBored;
    try { return (api && typeof api.getSheetId === "function" && api.getSheetId()) || ""; } catch (_) { return ""; }
  }

  /* A session the page may draw from. After a sign-out, the next sign-in is
     read from the auth module itself: until it holds a token again, the
     ended session's state stays out of the document. */
  function sessionLive() {
    if (!signedOut) return true;
    var auth = root.JobBoredApp && root.JobBoredApp.auth;
    var back = false;
    try { back = !!(auth && typeof auth.isSignedIn === "function" && auth.isSignedIn()); } catch (_) { back = false; }
    if (!back) return false;
    signedOut = false;
    session += 1;
    return true;
  }

  function provider() {
    if (!sessionLive()) return null;
    var p = root.JobBoredInbox;
    return p && typeof p.getState === "function" ? p : null;
  }

  /* Registered without act() or refresh(): every button it would draw
     would do nothing, so the page draws none and gives the roles back to
     their own sections (Sol B6). */
  function isBroken(p) {
    return !!p && (typeof p.act !== "function" || typeof p.refresh !== "function");
  }

  function inboxState(p) {
    if (!p) return null;
    try {
      var st = p.getState();
      return st && typeof st === "object" ? st : null;
    } catch (_) {
      return null;
    }
  }

  /* Matching is recomputed only when the provider's answer, the rows or the
     Sheet change, and it is read on demand (not kept current by a listener),
     so the order listeners run in on jb:inbox:changed cannot give a stale read. */
  var matchMemo = { state: null, updatedAt: null, rows: null, sheet: null, items: null, matches: [] };

  function writer() {
    var app = root.JobBoredApp;
    var sw = app && app.sheetsWrite;
    return sw && typeof sw.jobRefAt === "function" && typeof sw.indexOfJobRef === "function" ? sw : null;
  }

  function inboxMatches(state) {
    var d = data();
    if (!d || !state || state.status !== "ready" || !Array.isArray(state.items)) return [];
    var rows = pipelineRows() || [];
    var sheet = sheetId();
    if (matchMemo.state === state && matchMemo.updatedAt === state.updatedAt && matchMemo.rows === rows &&
        matchMemo.sheet === sheet && matchMemo.items === state.items) {
      return matchMemo.matches;
    }
    /* sheets-writeback.js publishes the writer under JobBoredApp; there is
       no bare window.sheetsWrite, and without this the job-ref match never
       ran and two rows with one posting id fell back to "listed twice". */
    var app = root.JobBoredApp;
    var sw = app && app.sheetsWrite;
    var wf = root.JBRoleWorkflow;
    var matches = d.matchItems(state.items, {
      rows: rows,
      sheetId: sheet,
      indexOfJobRef: sw && typeof sw.indexOfJobRef === "function" ? sw.indexOfJobRef : null,
      roleIdFor: wf && typeof wf.roleIdFor === "function" ? wf.roleIdFor : null,
    });
    matchMemo = { state: state, updatedAt: state.updatedAt, rows: rows, sheet: sheet, items: state.items, matches: matches };
    return matches;
  }

  /** The rows the inbox holds, for getOwnership: { "<jobKey>": true | "skipped" }.
   *  Today and the Brief read this same getter, so every region agrees. */
  function readyKeys() {
    var d = data();
    var p = provider();
    if (!d || isBroken(p)) return {};
    return d.readyKeysOf(inboxMatches(inboxState(p)));
  }

  function ownership() {
    var today = root.JobBoredToday && root.JobBoredToday.data;
    if (!today || typeof today.getOwnership !== "function") return null;
    try { return today.getOwnership({ readyKeys: readyKeys() }); } catch (_) { return null; }
  }

  function briefModel() {
    var dawn = root.JobBoredDawn;
    if (!dawn || typeof dawn.getLastViewModel !== "function") return null;
    try { return dawn.getLastViewModel(); } catch (_) { return null; }
  }

  /** Everything the region draws, from the sources above. */
  function buildModel() {
    var d = data();
    var rows = pipelineRows();
    var pageState = d.pageStateOf({ dataState: dataState, size: rows ? rows.length : null });
    var own = ownership();
    var p = provider();
    var state = inboxState(p);
    var ready = d.readyOf({
      provider: !!p,
      broken: isBroken(p),
      inbox: state,
      matches: inboxMatches(state),
      byKey: own ? own.byKey : null,
      urgent: own ? own.urgent : null,
      rows: rows || [],
      required: d.inboxRequired(),
      now: Date.now(),
    });
    var vm = briefModel();
    var totals = {
      ready: ready.count,
      needs: own ? own.totals.needs : 0,
      /* The Brief's own total, which is what its section says it holds. */
      fresh: vm && Number.isFinite(vm.freshTotal) ? vm.freshTotal : (own ? own.totals.fresh : 0),
      letgo: own ? own.totals.letgo : 0,
    };
    var readyShown = !ready.hidden;
    return {
      pageState: pageState,
      title: d.titleFor(Date.now()),
      summary: d.summaryOf({ pageState: pageState, counts: totals, readyShown: readyShown && ready.state === "ready" }),
      changed: d.changedOf({
        recap: vm ? vm.recap : null,
        byKey: own ? own.byKey : null,
        inbox: state,
        readyShown: readyShown,
      }),
      ready: ready,
      totals: totals,
    };
  }

  /* ---------------- drawing ---------------- */

  /* Inline SVG icons (static markup, no data): drawn through innerHTML so
     the browser parses them as SVG, aria-hidden, at the parent's colour. */
  var ICONS = {
    doc: '<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5M9 13h6M9 17h4"/>',
    clock: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>',
    hand: '<path d="M18 11V6a2 2 0 0 0-4 0v4"/><path d="M14 10V4a2 2 0 0 0-4 0v6"/><path d="M10 10.5V6a2 2 0 0 0-4 0v8"/><path d="M18 8a2 2 0 1 1 4 0v6a8 8 0 0 1-8 8h-2c-2.8 0-4.5-.9-6-2.3l-3.6-3.6a2 2 0 0 1 2.8-2.8L7 15"/>',
    lock: '<rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>',
    info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v6M12 7.6v.4"/>',
    check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
    left: '<path d="M15 6l-6 6 6 6"/>',
    right: '<path d="M9 6l6 6-6 6"/>',
    down: '<path d="M6 9l6 6 6-6"/>',
    moon: '<path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z"/>',
    spark: '<path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z"/>',
    pen: '<path d="M4 20h4L19 9l-4-4L4 16z"/><path d="M13.5 6.5l4 4"/>',
    alert: '<path d="M12 4l9 16H3z"/><path d="M12 10v4.5M12 17.2v.3"/>',
  };

  function icon(name, cls) {
    var span = el("span", { class: "ms-icon" + (cls ? " " + cls : ""), "aria-hidden": "true" });
    span.innerHTML = '<svg viewBox="0 0 24 24" focusable="false">' + (ICONS[name] || "") + "</svg>";
    return span;
  }

  var KIND_ICON = { application: "doc", "follow-up": "clock", "let-go": "hand" };

  function kindLabel(kind) {
    var d = data();
    return (d && d.KIND_LABEL && d.KIND_LABEL[kind]) || "Item";
  }

  function initials(name) {
    var d = data();
    return d && typeof d.initialsOf === "function" ? d.initialsOf(name) : String(name || "?").slice(0, 2);
  }

  function sectionTitle(id, text, extra) {
    return el("h2", { class: "morning-section__title", id: "morning-section-" + id + "-title", tabindex: "-1" }, [text].concat(extra || []));
  }

  function jumpButton(section, label, cls) {
    return el("button", { type: "button", class: cls, "data-morning-jump": section }, label);
  }

  /* A count in the head: a weighted numeral over its label, and still one
     button whose text reads "8 ready for approval". */
  function countButton(j) {
    var label = j.label.slice(String(j.n).length);
    return el("button", {
      type: "button",
      class: "morning-head__jump ms-count" + (j.section === "needs" ? " ms-count--due" : ""),
      "data-morning-jump": j.section,
    }, [
      el("span", { class: "ms-count__n", text: String(j.n) }),
      el("span", { class: "ms-count__l", text: label }),
    ]);
  }

  function controls() {
    var c = root.JobBoredInboxControls;
    if (!c || typeof c.status !== "function") return null;
    try { return c.status(); } catch (_) { return null; }
  }

  /* The overnight chip: a status and a door to Settings' Overnight
     preparation. Its state word is said only when it is known. */
  function overnightChip(model) {
    /* Signed out, the chip would only repeat the ended session's switch
       and last run; it comes back with the next sign-in (Sol B1). */
    if (!sessionLive()) return null;
    var st = controls();
    var word = st && st.running ? "Working…" : st && st.nightly === true ? "On" : st && st.nightly === false ? "Off" : "";
    var lines = [];
    if (st && st.lastRunLine) lines.push(st.lastRunLine);
    var run = model.changed.lines.filter(function (l) { return l.id === "run"; })[0];
    if (run) lines.push(run.text);
    if (!lines.length) lines.push("Prepare now, the last run and the overnight switch are in Settings.");
    return el("div", { class: "ms-night" }, [
      el("button", {
        type: "button",
        class: "ms-night__chip",
        "data-morning-overnight": "",
        "data-state": st && st.running ? "running" : word ? word.toLowerCase() : "unknown",
        "aria-label": "Overnight settings" + (word ? ": " + word : ""),
        "aria-describedby": "ms-night-pop",
      }, [
        st && st.running ? el("span", { class: "ms-spin", "aria-hidden": "true" }) : icon("moon"),
        el("span", { class: "ms-night__label", text: "Overnight" }),
        word ? el("b", { class: "ms-night__word", text: word }) : null,
        icon("right", "ms-night__chev"),
      ]),
      el("div", { class: "ms-night__pop", id: "ms-night-pop", role: "tooltip" },
        lines.map(function (t) { return el("p", { text: t }); })),
    ]);
  }

  function changedSection(model) {
    var c = model.changed;
    /* Only a page with rows has anything to compare; before the Brief has
       read them the recap is unknown, and unknown is not "nothing new". */
    var hidden = model.pageState !== "ready" || c.state === "loading";
    var body = null;
    var JUMP_ICON = { "new-roles": "spark", replies: "clock", drafted: "pen" };
    if (hidden) {
      /* Nothing to say yet, not even in a hidden node. */
    } else if (c.lines.length) {
      body = el("ul", { class: "morning-changed__list" }, c.lines.map(function (line) {
        var attrs = { class: "morning-changed__item", "data-morning-change": line.id };
        if (line.tone) attrs["data-tone"] = line.tone;
        if (line.jump) {
          var b = jumpButton(line.jump, line.text, "morning-changed__jump");
          b.insertBefore(icon(JUMP_ICON[line.id] || "spark"), b.firstChild);
          return el("li", attrs, b);
        }
        attrs.text = line.text;
        return el("li", attrs);
      }));
    } else if (c.emptyText) {
      body = el("p", { class: "morning-changed__empty", text: c.emptyText });
    }
    return el("section", {
      class: "morning-section morning-changed",
      "data-morning-section": "changed",
      "data-morning-state": !hidden ? c.state
        : model.pageState === "failed" ? "failed"
        : model.pageState === "first-run" ? "empty"
        : "loading",
      "aria-labelledby": "morning-section-changed-title",
      hidden: hidden,
    }, [
      sectionTitle("changed", el("span", { class: "ms-sr", text: "What changed " }),
        c.sinceLabel ? [el("span", { class: "morning-section__since", text: c.sinceLabel })] : []),
      body,
    ]);
  }

  function headHtml(model) {
    var summary;
    if (model.summary.jumps.length) {
      summary = el("p", { class: "morning-head__summary", "data-morning-summary": true },
        model.summary.jumps.map(countButton));
    } else {
      summary = el("p", { class: "morning-head__summary", "data-morning-summary": true, text: model.summary.text });
    }
    var ready = model.pageState === "ready";
    /* The head's box is laid out by .ms-top's grid (display: contents), so
       What changed can sit under the date while staying its own section,
       outside the head and its counts. */
    return el("header", { class: "morning-head" }, [
      el("h1", { class: "morning-head__title", id: "jb-view-morning-title", tabindex: "-1", text: model.title }),
      el("div", { class: "morning-head__side" }, [
        summary,
        ready && !model.ready.hidden ? overnightChip(model) : null,
      ]),
    ]);
  }

  /* ---- the stage card's visuals ---- */

  function fitRing(fit, size, cls) {
    if (!fit) {
      return el("span", { class: "ms-ring ms-ring--none " + (cls || ""), role: "img", "aria-label": "No fit score in your Sheet" }, [
        el("span", { class: "ms-ring__track", "aria-hidden": "true" }),
        el("span", { class: "ms-ring__c", "aria-hidden": "true" }, [el("b", { text: "—" })]),
      ]);
    }
    return el("span", { class: "ms-ring " + (cls || ""), role: "img", "aria-label": "Fit " + fit.value + " of 10" }, [
      el("jb-fit-ring", { percent: String(fit.percent), size: size || "lg", label: " ", "aria-hidden": "true" }),
      el("span", { class: "ms-ring__c", "aria-hidden": "true" }, [
        el("b", {}, [String(fit.value), el("small", { text: "/10" })]),
        cls === "ms-ring--stage" ? el("span", { class: "ms-mono", text: "Fit" }) : null,
      ]),
    ]);
  }

  function docThumb(label, n, blank) {
    var bars = n === 0
      ? ["h", "w45", "s", "", "w88", "w92", "s", "", "w76", "w84", ""]
      : ["w40", "w30", "gap", "w50 strong", "", "w94", "w88", "gap", "", "w90", "w60"];
    return el("div", { class: "ms-doc" + (blank ? " ms-doc--blank" : ""), "data-morning-doc": n === 0 ? "resume" : "letter" }, [
      el("div", { class: "ms-doc__sheet", "aria-hidden": "true" },
        (blank ? [] : [el("span", { class: "ms-doc__tag", text: "Drafted" })]).concat(bars.map(function (b) {
          return el("i", { class: b ? b.split(" ").map(function (x) { return "ms-bar--" + x; }).join(" ") : null });
        }))),
      el("span", { class: "ms-doc__label" }, [blank ? null : icon("check"), label]),
    ]);
  }

  /* "Requirements backed": a pip per requirement, filled for each one the
     résumé backs, dashed for a gap. From item.facts.requirements only; the
     group's label carries what the detail sentence said, for a screen
     reader, since the sentence is not repeated beside it. */
  function backsVisual(v) {
    var r = v.requirements;
    var chips = [];
    if (r && r.gaps) chips.push(el("span", { class: "ms-chip", "data-tone": "miss", text: r.gaps + (r.gaps === 1 ? " gap" : " gaps") }));
    if (v.form === "unreadable") chips.push(formNotice());
    if (!r) return chips.length ? el("div", { class: "ms-backs ms-backs--chips" }, el("div", { class: "ms-chips" }, chips)) : null;
    var pips = [];
    for (var i = 0; i < r.total; i++) pips.push(el("i", { class: "ms-pip" + (i < r.backed ? "" : " ms-pip--gap") }));
    var label = "Requirements backed: " + r.backed + " of " + r.total +
      (r.gaps ? ", " + r.gaps + (r.gaps === 1 ? " gap" : " gaps") + " to address" : "") + ".";
    return el("div", { class: "ms-backs" }, [
      el("span", { class: "ms-mono", "aria-hidden": "true", text: "Requirements backed" }),
      el("div", { class: "ms-backs__big", "aria-hidden": "true" }, [String(r.backed), el("small", { text: "of " + r.total })]),
      el("div", { class: "ms-pips", role: "img", "aria-label": label, "data-morning-requirements": r.backed + "/" + r.total }, pips),
      chips.length ? el("div", { class: "ms-chips" }, chips) : null,
    ]);
  }

  /* facts.form === "unreadable": the amber notice the mock shows. */
  function formNotice() {
    return el("span", { class: "ms-chip ms-formwarn", "data-tone": "warn", "data-morning-form": "unreadable" }, [
      icon("alert"), "Form could not be read",
    ]);
  }

  function applicationVisual(card) {
    var v = card.visual || {};
    var working = v.working;
    var kids = [fitRing(working ? null : v.fit, "lg", "ms-ring--stage")];
    var backs = working ? null : backsVisual(v);
    if (backs) kids.push(backs);
    if (v.documents || working) {
      kids.push(el("div", { class: "ms-docs" }, [docThumb("Résumé", 0, working), docThumb("Cover letter", 1, working)]));
    }
    return el("div", { class: "ms-vis ms-vis--application" + (backs ? " ms-vis--backs" : "") + (v.documents || working ? "" : " ms-vis--solo") }, kids);
  }

  function rulerMark(cls, leftPct, label, labelCls) {
    return el("div", { class: "ms-mk " + cls, style: "left:" + leftPct + "%" }, [
      el("span", { class: "ms-mk__shape" }),
      label ? el("span", { class: "ms-mk__t " + (labelCls || "ms-mk__t--dn"), text: label }) : null,
    ]);
  }

  function followUpVisual(card) {
    var v = card.visual || {};
    var due = v.due;
    var kids = [];
    if (due) {
      kids.push(el("div", { class: "ms-due" }, [el("span", { class: "ms-mono", text: "Due" }), el("b", { text: due.word })]));
    }
    /* A ruler of the days around today: the due day, and the day applied
       when the row has it. Only dates from the Sheet row are placed. */
    var span = 16;
    var todayAt = 10;
    var marks = [];
    var ticks = [];
    for (var i = 0; i <= span; i++) ticks.push(el("i", { class: "ms-tk", style: "left:" + (i / span * 100).toFixed(2) + "%" }));
    var pos = function (offset) { return Math.max(0, Math.min(span, todayAt + offset)) / span * 100; };
    if (v.applied != null && v.applied > 0) marks.push(rulerMark("ms-mk--applied", pos(-v.applied), v.applied > todayAt ? "Applied " + v.applied + "d" : "Applied", "ms-mk__t--dn"));
    if (due && due.diff !== 0) marks.push(rulerMark("ms-mk--due", pos(due.diff), "Due", "ms-mk__t--up"));
    marks.push(rulerMark(due && due.diff === 0 ? "ms-mk--due ms-mk--today" : "ms-mk--today", pos(0), "Today", due && due.diff === 0 ? "ms-mk__t--up" : "ms-mk__t--dn"));
    var next = v.nextFollowUp;
    if (next) marks.push(rulerMark("ms-mk--next", pos(next.diff), "Next " + next.label, "ms-mk__t--dn"));
    if (due || v.applied != null || next) {
      kids.push(el("div", { class: "ms-ruler", "aria-hidden": "true" }, [el("span", { class: "ms-ruler__base" })].concat(ticks, marks)));
    }
    if (next) {
      kids.push(el("p", { class: "ms-next", "data-morning-next-follow-up": next.day }, [
        el("span", { class: "ms-mono", text: "Next follow-up" }), el("b", { text: next.label }),
      ]));
    }
    if (!kids.length) return null;
    return el("div", { class: "ms-vis ms-vis--follow-up" + (kids.length === 1 ? " ms-vis--solo" : "") }, kids);
  }

  function letGoVisual(card) {
    var v = card.visual || {};
    /* Days since applied, as the provider counted them (facts). */
    if (v.days == null) return null;
    var days = v.days;
    var max = Math.max(45, days + 4);
    var pc = function (d) { return (Math.min(d, max) / max * 100).toFixed(2) + "%"; };
    return el("div", { class: "ms-vis ms-vis--let-go" }, [
      el("div", { class: "ms-silence", "data-morning-days": String(days) }, [el("b", { text: String(days) }), el("span", { class: "ms-mono", text: "Days" })]),
      el("div", { class: "ms-silbar", "aria-hidden": "true" }, [
        el("span", { class: "ms-silbar__track" }),
        el("span", { class: "ms-silbar__fill", style: "width:" + pc(Math.min(days, 30)) }),
        days > 30 ? el("span", { class: "ms-silbar__over", style: "left:" + pc(30) + ";width:calc(" + pc(days) + " - " + pc(30) + ")" }) : null,
        el("span", { class: "ms-silbar__line", style: "left:" + pc(30) }),
        el("span", { class: "ms-silbar__t", style: "left:" + pc(30) + ";top:0", text: "30 days" }),
        el("span", { class: "ms-silbar__t ms-silbar__t--start", text: "Applied" }),
        el("span", { class: "ms-silbar__t", style: "left:" + pc(days) + ";top:76px", text: "Today" }),
      ]),
    ]);
  }

  function visualFor(card) {
    var kind = card.item.kind;
    if (kind === "application") return applicationVisual(card);
    if (kind === "follow-up") return followUpVisual(card);
    if (kind === "let-go") return letGoVisual(card);
    return null;
  }

  function monogram(company, kind, working, extra) {
    return el("span", {
      class: "ms-mg" + (kind === "let-go" ? " ms-mg--quiet" : "") + (extra ? " " + extra : ""),
      "aria-hidden": "true",
      "data-kind": kind,
      "data-working": working ? "" : null,
    }, [
      initials(company),
      el("span", { class: "ms-badge", "data-kind": kind, "data-working": working ? "" : null }, [icon(KIND_ICON[kind] || "doc")]),
    ]);
  }

  function safeId(id) {
    return String(id).replace(/[^a-zA-Z0-9_-]/g, "-");
  }

  function inboxCard(card, current) {
    var it = card.item;
    var id = String(it.id || "");
    var tap = acts[id] || null;
    var saving = !!tap && tap.phase === "saving";
    var plan = card.actions || { buttons: [], note: "" };
    var effId = "ms-eff-" + safeId(id);
    var hasApprove = plan.buttons.some(function (b) { return b.verb === "approve"; });
    var buttons = plan.buttons.map(function (b) {
      /* aria-disabled, not disabled, while saving: a disabled button drops
         focus to <body>, and the pressed button is where the dossier's
         Close must bring focus back to. The click handler ignores it. */
      return el("button", {
        type: "button",
        class: "morning-card__action jb-btn " + (b.primary ? "jb-btn--primary morning-card__action--primary"
          : b.verb === "skip" ? "jb-btn--ghost morning-card__action--quiet" : "jb-btn--secondary"),
        "data-morning-action": b.verb,
        "data-morning-item": id,
        "data-morning-role": b.verb === "open" && !b.disabled ? card.key : null,
        "aria-describedby": b.verb === "approve" ? effId : null,
        disabled: b.disabled,
        "aria-disabled": saving && !b.disabled ? "true" : null,
      }, b.label);
    });
    if (tap && !saving && typeof tap.undo === "function") {
      buttons.push(el("button", {
        type: "button",
        class: "morning-card__action jb-btn jb-btn--secondary",
        "data-morning-action": "undo",
        "data-morning-item": id,
      }, "Undo"));
    }
    var status = saving ? "Saving…" : tap ? tap.line : "";
    var working = it.state === "working";
    var canOpen = card.key != null && !card.listedTwice;
    var kind = it.kind;
    var effectOpen = effectOpenFor === id;
    /* At rest the card shows at most two short lines: the summary and the
       effect's last sentence; the whole effect is a hover, focus or tap
       away, and is always in the document for assistive tech. */
    var summary = working
      ? el("p", { class: "morning-card__summary ms-summary--working", text: "JobBored is still working on this role." })
      : it.summary ? el("p", { class: "morning-card__summary", text: it.summary }) : null;
    var effect = hasApprove ? el("div", { class: "ms-effect", "data-open": effectOpen ? "true" : null }, [
      el("p", { class: "ms-effect__rest", "aria-hidden": "true" }, [icon("lock"), data().effectRestOf(it.approveEffect)]),
      el("p", { class: "morning-card__effect", id: effId, text: it.approveEffect }),
    ]) : null;
    return el("article", {
      class: "morning-card ms-card",
      role: "listitem",
      "data-morning-card": true,
      "data-morning-owner": "ready",
      "data-morning-role": card.role,
      "data-morning-item": id,
      "data-morning-kind": kind,
      "data-morning-item-state": it.state,
      "data-morning-current": current ? "true" : null,
      "data-morning-act": tap ? (tap.phase === "failed" ? "failed-action" : tap.phase) : null,
      "data-openable": canOpen ? "true" : null,
      "aria-busy": saving ? "true" : null,
      hidden: !current,
    }, [
      el("div", { class: "ms-ident" }, [
        monogram(it.company, kind, working),
        el("div", { class: "ms-ident__who" }, [
          el("span", { class: "morning-card__eyebrow", text: it.company || "" }),
          el("h3", { class: "morning-card__title" }, [
            canOpen
              ? el("a", { class: "ms-title-link", href: "#role=" + encodeURIComponent(card.key), "data-morning-open": id, text: it.title || "Untitled role" })
              : it.title || "Untitled role",
          ]),
        ]),
        el("span", { class: "ms-kchip", "data-kind": kind, "data-working": working ? "" : null, text: working ? "Writing" : kindLabel(kind) }),
      ]),
      visualFor(card),
      el("div", { class: "morning-card__lede" }, [
        summary,
        card.about ? el("p", { class: "morning-card__about", "data-morning-about": true, text: card.about }) : null,
        it.detail && !working && !(card.visual && card.visual.requirements) ? el("p", { class: "morning-card__detail", text: it.detail }) : null,
        card.urgent ? el("p", { class: "morning-card__urgent", "data-morning-urgent": true, text: card.urgent }) : null,
        it.state === "failed" && it.failure ? el("p", { class: "morning-card__detail", text: "The draft did not finish: " + String(it.failure).replace(/[.\s]+$/, "") + "." }) : null,
        plan.note ? el("p", { class: "morning-card__note", text: plan.note }) : null,
      ]),
      buttons.length ? el("div", { class: "ms-actrow" }, [
        el("div", { class: "morning-card__acts" }, buttons),
        hasApprove ? el("button", {
          type: "button",
          class: "ms-info jb-btn jb-btn--icon jb-btn--sm",
          "data-morning-effect-toggle": id,
          "aria-label": "What this does",
          "aria-expanded": effectOpen ? "true" : "false",
          "aria-controls": effId,
        }, [icon("info")]) : null,
      ]) : null,
      effect,
      /* No live role: the one announcement goes through JobBoredA11y. */
      el("p", { class: "morning-card__status", "data-morning-status": true, "data-tone": tap && tap.phase === "failed" ? "warn" : null, text: status }),
    ]);
  }

  /* A skipped item whose role another section draws now: one line and a
     jump there, so the role is never two full cards on the page. */
  function elsewhereLine(c) {
    var it = c.item;
    var who = (it.title || "This role") + (it.company ? " at " + it.company : "");
    return el("div", { class: "morning-ready__elsewhere", role: "listitem", "data-morning-skipped-elsewhere": String(it.id || "") }, [
      el("span", { text: who + " needs you again, so it moved to " + c.elsewhereName + ". " }),
      jumpButton(c.elsewhere, "Go to " + c.elsewhereName, "morning-ready__jump jb-btn jb-btn--ghost jb-btn--sm"),
    ]);
  }

  /* An Undo whose card has already left the list, or whose card the stage
     has moved past, still needs a place: the section head. */
  function undoLine(stageId) {
    if (lastUndo) {
      return el("p", { class: "morning-ready__undo", "data-morning-undo-for": lastUndo.id }, [
        el("span", { text: lastUndo.line + " " }),
        el("button", {
          type: "button",
          class: "morning-card__action jb-btn jb-btn--secondary jb-btn--sm",
          "data-morning-action": "undo",
          "data-morning-item": lastUndo.id,
          "aria-disabled": lastUndo.saving ? "true" : null,
        }, lastUndo.saving ? "Undoing…" : "Undo"),
      ]);
    }
    var ids = Object.keys(acts).filter(function (k) { return k !== stageId && acts[k].phase !== "saving" && typeof acts[k].undo === "function"; });
    if (!ids.length) return null;
    var id = ids[ids.length - 1];
    var card = findCard(id);
    var who = card && card.item.company ? card.item.company + ": " : "";
    return el("p", { class: "morning-ready__undo", "data-morning-undo-for": id }, [
      el("span", { text: who + (acts[id].line || "Done.") + " " }),
      el("button", {
        type: "button",
        class: "morning-card__action jb-btn jb-btn--secondary jb-btn--sm",
        "data-morning-action": "undo",
        "data-morning-item": id,
      }, "Undo"),
    ]);
  }

  /* ---- the queue, the day bar and the phone strip ---- */

  function queueMetric(card) {
    var it = card.item;
    var v = card.visual || {};
    if (it.state === "working") return el("span", { class: "ms-writing", text: "Writing" });
    if (it.kind === "application") {
      var flag = v.form === "unreadable" ? el("span", { class: "ms-qflag", "data-tone": "warn", title: "Form could not be read" }, [
        icon("alert"), el("span", { class: "ms-sr", text: ", form could not be read" }),
      ]) : null;
      var ring = v.fit ? el("span", { class: "ms-mini" }, [
        el("jb-fit-ring", { percent: String(v.fit.percent), size: "sm", label: String(v.fit.value), "aria-hidden": "true" }),
        el("span", { class: "ms-sr", text: ", fit " + v.fit.value + " of 10" }),
      ]) : null;
      return flag || ring ? el("span", { class: "ms-qmetric" }, [flag, ring]) : null;
    }
    if (it.kind === "follow-up") {
      return el("span", { class: "ms-duechip" + (v.due && v.due.diff < 0 ? " ms-duechip--slip" : ""), text: "Due" });
    }
    if (it.kind === "let-go" && v.days != null) {
      return el("span", { class: "ms-days" }, [el("span", { "aria-hidden": "true", text: v.days + "d" }), el("span", { class: "ms-sr", text: ", " + v.days + " days since you applied" })]);
    }
    return null;
  }

  function stageEntries(r) {
    var byId = Object.create(null);
    r.cards.concat(r.skipped).forEach(function (c) { byId[String(c.item.id)] = c; });
    return (r.stage || []).map(function (e) { return { entry: e, card: byId[e.id] }; }).filter(function (x) { return !!x.card; });
  }

  function queueRow(x, currentId) {
    var it = x.card.item;
    var cur = x.entry.id === currentId;
    return el("li", { class: "ms-q__li" }, el("button", {
      type: "button",
      class: "ms-qrow",
      "data-morning-stage-go": x.entry.id,
      "data-kind": it.kind,
      "data-working": x.entry.working ? "" : null,
      "aria-current": cur ? "true" : null,
      title: (it.company || "") + ": " + (it.title || ""),
    }, [
      monogram(it.company, it.kind, x.entry.working, "ms-mg--sm"),
      el("span", { class: "ms-qrow__who" }, [
        el("span", { class: "ms-qrow__co" }, [cur ? el("span", { class: "ms-now", text: "Now" }) : null, it.company || ""]),
        el("span", { class: "ms-qrow__ro", text: it.title || "Untitled role" }),
      ]),
      el("span", { class: "ms-qrow__met" }, [queueMetric(x.card)]),
    ]));
  }

  function dayBar(list, currentId) {
    var at = 0;
    list.forEach(function (x, i) { if (x.entry.id === currentId) at = i; });
    var steps = list.filter(function (x) { return x.entry.phase === "open"; }).length;
    return el("div", { class: "ms-daybar" }, [
      el("div", { class: "ms-segs", role: "group", "aria-label": "Today's decisions" }, list.map(function (x) {
        var it = x.card.item;
        return el("button", {
          type: "button",
          class: "ms-seg",
          "data-morning-stage-go": x.entry.id,
          "data-kind": it.kind,
          "data-phase": x.entry.phase,
          "data-working": x.entry.working ? "" : null,
          "aria-current": x.entry.id === currentId ? "true" : null,
          "aria-label": (it.company || "Role") + ", " + kindLabel(it.kind) + (x.entry.phase === "done" ? ", decided" : x.entry.phase === "skipped" ? ", skipped" : ""),
        });
      })),
      el("span", { class: "ms-daybar__of", text: (at + 1) + " of " + list.length }),
      el("span", { class: "ms-daybar__nav" }, [
        el("button", { type: "button", class: "jb-btn jb-btn--icon jb-btn--sm", "data-morning-stage-step": "-1", "aria-label": "Previous item", disabled: steps < 1 || (steps === 1 && list[at].entry.phase === "open") }, [icon("left")]),
        el("button", { type: "button", class: "jb-btn jb-btn--icon jb-btn--sm", "data-morning-stage-step": "1", "aria-label": "Next item", disabled: steps < 1 || (steps === 1 && list[at].entry.phase === "open") }, [icon("right")]),
      ]),
    ]);
  }

  function phoneStrip(list, currentId) {
    return el("div", { class: "ms-strip", role: "group", "aria-label": "Today's decisions" }, list.map(function (x) {
      var it = x.card.item;
      return el("button", {
        type: "button",
        class: "ms-tok",
        "data-morning-stage-go": x.entry.id,
        "data-kind": it.kind,
        "data-phase": x.entry.phase,
        "data-working": x.entry.working ? "" : null,
        "aria-current": x.entry.id === currentId ? "true" : null,
        "aria-label": (it.company || "Role") + ", " + kindLabel(it.kind) + (x.card.visual && x.card.visual.form === "unreadable" ? ", form could not be read" : ""),
        "data-form": x.card.visual && x.card.visual.form === "unreadable" ? "unreadable" : null,
      }, [el("span", { class: "ms-tok__c", text: initials(it.company) })]);
    }));
  }

  /* The quiet card in the stage's place when nothing is open. */
  function calmCard(kids) {
    return el("div", { class: "ms-calm" }, [
      el("span", { class: "ms-calm__ring", "aria-hidden": "true" }, [icon("check")]),
    ].concat(kids));
  }

  function emptyStage(r) {
    var st = controls();
    var kids = [el("h3", { class: "ms-calm__title", text: "Nothing to approve" })];
    if (r.runLine) kids.push(el("p", { class: "morning-ready__run", "data-tone": r.runLine.tone, text: r.runLine.text }));
    else if (st && st.lastRunLine) kids.push(el("p", { class: "ms-calm__line", text: st.lastRunLine }));
    var acts = [];
    if (st && st.available) {
      /* The one state where Prepare now is on Today: it is the next action. */
      acts.push(el("button", {
        type: "button",
        class: "jb-btn jb-btn--primary",
        "data-morning-action": "prepare-now",
        disabled: st.running,
        "aria-busy": st.running ? "true" : null,
      }, st.running ? "Working…" : "Prepare now"));
    } else if (st && st.reason) {
      kids.push(el("p", { class: "ms-calm__line", text: st.reason }));
    }
    acts.push(el("button", { type: "button", class: "ms-link", "data-morning-overnight": "" }, [
      icon("moon"),
      "Find and prepare roles overnight" + (st && st.nightly === true ? " · On" : st && st.nightly === false ? " · Off" : ""),
    ]));
    kids.push(el("div", { class: "ms-calm__acts" }, acts));
    if (st && st.note) kids.push(el("p", { class: "ms-calm__line", "data-tone": st.noteTone || null, text: st.note }));
    return calmCard(kids);
  }

  function allClear(model) {
    var needs = model.totals.needs;
    var rows = [el("li", {}, [icon("check", "ms-ok"), el("span", {}, [el("b", { text: "Nothing to approve." })])])];
    if (!needs) rows.push(el("li", {}, [icon("check", "ms-ok"), el("span", {}, [el("b", { text: "Nothing needs you today." })])]));
    if (!model.totals.letgo) {
      rows.push(el("li", {}, [icon("check", "ms-ok"), el("span", { text: "Nothing to let go. No application has sat 30+ days without a reply, a contact or a follow-up date." })]));
    }
    return el("ul", { class: "ms-clear" }, rows);
  }

  function doneToday(r, list) {
    var done = list.filter(function (x) { return x.entry.phase === "done"; });
    var skipCards = r.skipped;
    var n = done.length + skipCards.length;
    if (!n) return null;
    return el("details", { class: "morning-ready__skipped", open: skippedOpen }, [
      el("summary", { text: "Done today (" + n + ")" }),
      done.length ? el("ul", { class: "ms-done" }, done.map(function (x) {
        return el("li", {}, el("button", { type: "button", class: "ms-done__row", "data-morning-stage-go": x.entry.id }, [
          el("span", { text: x.card.item.company || x.card.item.title || "Role" }),
          el("span", { class: "ms-mono", text: "Decided" }),
        ]));
      })) : null,
      skipCards.length ? el("div", { class: "morning-ready__list", role: "list" }, skipCards.map(function (c) {
        return c.elsewhere ? elsewhereLine(c) : inboxCard(c, true);
      })) : null,
    ]);
  }

  function readySection(model) {
    var r = model.ready;
    var list = stageEntries(r);
    var open = list.filter(function (x) { return x.entry.phase === "open"; });
    var progress = data().progressOf(r.stage || []);
    var currentId = stageCurrent;
    var head = el("div", { class: "ms-sechead" }, [
      sectionTitle("ready", "Ready for your approval", r.state === "ready" || r.state === "empty" ? [" ", el("span", { class: "morning-section__n", text: String(r.count) })] : []),
      undoLine(currentId),
      el("p", { class: "morning-ready__rule" }, [icon("lock"), "Nothing here is sent to an employer."]),
    ]);
    var status = [];
    if (r.line && !(r.state === "empty" && !r.retry && !r.lineTone)) {
      status.push(el("p", { class: "morning-ready__line", "data-tone": r.lineTone || (r.state === "failed" ? "warn" : null), text: r.line }));
    }
    if (r.retry) {
      status.push(el("button", {
        type: "button",
        class: "morning-ready__retry jb-btn jb-btn--secondary",
        "data-morning-action": "inbox-retry",
        disabled: retrying,
        "aria-busy": retrying ? "true" : null,
      }, retrying ? "Trying again…" : "Try again"));
    }
    if (r.checked) status.push(el("p", { class: "morning-ready__checked", text: r.checked }));

    var stageKids = [];
    var nonSkipped = list.filter(function (x) { return x.entry.phase !== "skipped"; });
    if (r.cards.length) {
      stageKids.push(dayBar(list.filter(function (x) { return x.entry.phase !== "skipped"; }), currentId));
      stageKids.push(el("div", { class: "morning-ready__list", role: "list" }, r.cards.map(function (c) {
        return inboxCard(c, String(c.item.id) === currentId);
      })));
    } else if (r.state === "empty") {
      stageKids.push(emptyStage(r));
    } else if (status.length) {
      stageKids.push(calmCard(status.splice(0)));
      stageKids[0].classList.add("ms-calm--status");
    }
    if (r.cards.length && !open.length && !list.some(function (x) { return x.entry.id === currentId && x.entry.phase !== "open"; })) {
      stageKids.push(calmCard([el("h3", { class: "ms-calm__title", text: progress.decided + " of " + progress.total + " decided" })]));
    }

    var queue;
    if (r.state === "empty") {
      queue = el("div", { class: "ms-queue ms-queue--clear" }, [
        el("p", { class: "ms-q__head ms-mono", text: "All clear" }),
        allClear(model),
        r.skipped.length ? el("div", { class: "ms-qfoot" }, [doneToday(r, list)]) : null,
      ]);
    } else if (r.cards.length || r.skipped.length) {
      var waiting = nonSkipped.filter(function (x) { return x.entry.phase === "open" && !x.entry.working; });
      var writing = nonSkipped.filter(function (x) { return x.entry.phase === "open" && x.entry.working; });
      var upNext = open.filter(function (x) { return x.entry.id !== currentId; }).length;
      var rows = waiting.map(function (x) { return queueRow(x, currentId); });
      if (writing.length) {
        rows.push(el("li", { class: "ms-wdiv", "aria-hidden": "true" }, [
          el("span", { class: "ms-spin" }), el("span", { class: "ms-mono", text: "Working…" }), el("b", { text: String(writing.length) }), el("span", { class: "ms-wdiv__ln" }),
        ]));
        rows = rows.concat(writing.map(function (x) { return queueRow(x, currentId); }));
      }
      var done = doneToday(r, list);
      /* On a phone the queue is hidden while a decision waits (the strip
         stands in for it), but the strip leaves skipped items out: the
         "Done today" disclosure, and its Restore, stay shown (ux-today-B4). */
      queue = el("div", { class: "ms-queue", "data-morning-queue-done": done ? "" : null }, [
        el("p", { class: "ms-q__head ms-mono" }, ["Up next", el("b", { text: String(upNext) })]),
        rows.length ? el("ol", { class: "ms-q", "aria-label": "Decisions waiting" }, rows) : null,
        el("div", { class: "ms-qfoot" }, [
          el("div", { class: "ms-progress" }, [
            el("span", { class: "ms-progress__bar", "aria-hidden": "true" }, [
              el("i", { style: "width:" + (progress.total ? Math.round(progress.decided / progress.total * 100) : 0) + "%" }),
            ]),
            el("span", { text: progress.decided + " of " + progress.total + " decided" }),
          ]),
          done,
        ]),
      ]);
    }

    var kids = [head];
    if (status.length) kids.push(el("div", { class: "ms-status" }, status));
    if (r.cards.length) kids.push(phoneStrip(list.filter(function (x) { return x.entry.phase !== "skipped"; }), currentId));
    if (stageKids.length || queue) {
      kids.push(el("div", { class: "ms-band" + (queue ? "" : " ms-band--solo") }, [
        stageKids.length ? el("div", { class: "ms-stage" + (r.cards.length ? "" : " ms-stage--calm"), "data-kind": currentKind(r, currentId) }, stageKids) : null,
        queue || null,
      ]));
    }
    kids.push(incidents());
    var attrs = {
      class: "morning-section morning-ready",
      "data-morning-section": "ready",
      "data-morning-state": r.state,
      "data-morning-count": String(r.count),
      "data-morning-all-clear": r.state === "empty" ? "true" : null,
      "aria-labelledby": "morning-section-ready-title",
      hidden: r.hidden,
    };
    if (retrying) attrs["aria-busy"] = "true";
    return el("section", attrs, kids);
  }

  function currentKind(r, id) {
    for (var i = 0; i < r.cards.length; i++) if (String(r.cards[i].item.id) === id) return r.cards[i].item.kind;
    return null;
  }

  /* Sheet-save problems stay on Today (inbox-controls.js fills this node);
     moved between renders, never rebuilt, like the controls slot was. */
  function incidents() {
    if (!incidentSlot) incidentSlot = el("div", { class: "morning-ready__incidents", "data-inbox-slot": "incidents" });
    return incidentSlot;
  }

  /* A rebuild replaces every node but the controls slot: remember the
     focused control by its data attributes and put focus back on its twin. */
  var FOCUS_ATTRS = ["data-morning-jump", "data-morning-stage-go", "data-morning-stage-step", "data-morning-effect-toggle", "data-morning-overnight"];
  function captureFocus(region) {
    var ae = document.activeElement;
    if (!ae || !ae.getAttribute || !region.contains || !region.contains(ae) || ae === region) return null;
    if (incidentSlot && incidentSlot.contains && incidentSlot.contains(ae)) return null;
    var action = ae.getAttribute("data-morning-action");
    if (action) {
      var item = ae.getAttribute("data-morning-item");
      return '[data-morning-action="' + action + '"]' + (item != null ? '[data-morning-item="' + item + '"]' : "");
    }
    for (var i = 0; i < FOCUS_ATTRS.length; i++) {
      var v = ae.getAttribute(FOCUS_ATTRS[i]);
      if (v != null) {
        /* Two jumps can name one section (the head and What changed); keep
           the one in the same part of the region. */
        var part = "";
        var PARTS = [".morning-changed", ".morning-head", ".ms-segs", ".ms-strip", ".ms-q", ".ms-done", ".ms-calm"];
        for (var p = 0; p < PARTS.length; p++) if (ae.closest(PARTS[p])) { part = PARTS[p] + " "; break; }
        return part + "[" + FOCUS_ATTRS[i] + '="' + v + '"]';
      }
    }
    if (ae.id) return "#" + ae.id;
    return null;
  }

  function sectionOfFocus(region) {
    var ae = document.activeElement;
    var section = ae && ae.closest ? ae.closest("[data-morning-section]") : null;
    return section && region.contains(section) ? section.getAttribute("data-morning-section") : null;
  }

  /* The Sheet's sync bar ("Synced … / Blocked / Refresh", sheets-read-load.js)
     inserts itself before the Today region, which put it between Ready and
     Needs. Its place is the head of the home page, above the date: moved
     once, outside this region, so a re-render never rebuilds it and its
     visibility in the other views is what it always was. */
  function previousElementOf(node) {
    var parent = node && node.parentNode;
    if (!parent || !parent.childNodes) return null;
    var kids = parent.childNodes;
    var i = Array.prototype.indexOf.call(kids, node);
    for (i -= 1; i >= 0; i--) if (kids[i] && kids[i].nodeType === 1) return kids[i];
    return null;
  }

  function placeSyncBar(region) {
    var bar = document.getElementById("jbSyncBar");
    if (!bar || !region || !region.parentNode || bar === region) return;
    if (previousElementOf(region) === bar) return;
    /* Moving a node drops focus from inside it; leave a focused bar until
       the next render rather than steal the owner's place. */
    var ae = document.activeElement;
    if (ae && bar.contains && bar.contains(ae)) return;
    region.parentNode.insertBefore(bar, region);
  }

  function render() {
    var region = getRegion();
    if (!region) return;
    if (!shouldRun()) {
      if (incidentSlot && incidentSlot.parentNode) incidentSlot.parentNode.removeChild(incidentSlot);
      region.innerHTML = "";
      region.removeAttribute("data-morning-page-state");
      return;
    }
    if (!data()) return;
    if (!sessionLive()) {
      /* Signed out: the region holds nothing, not even the run controls'
         slot, so no card, run summary or run log can be drawn into it. */
      if (incidentSlot && incidentSlot.parentNode) incidentSlot.parentNode.removeChild(incidentSlot);
      region.innerHTML = "";
      region.removeAttribute("data-morning-page-state");
      return;
    }
    placeSyncBar(region);
    var focusSel = captureFocus(region);
    var focusSection = focusSel ? sectionOfFocus(region) : null;
    /* W1's run controls are moved, not rebuilt: the very node keeps focus. */
    var ae = document.activeElement;
    var slotFocus = incidentSlot && ae && incidentSlot !== ae && incidentSlot.contains && incidentSlot.contains(ae) ? ae : null;
    var skipped = region.querySelector("details.morning-ready__skipped");
    if (skipped) skippedOpen = skipped.hasAttribute("open");
    var model = buildModel();
    lastModel = model;
    pruneActs(model.ready);
    captureRefs(model.ready);
    settleStage(model.ready);
    if (incidentSlot && incidentSlot.parentNode) incidentSlot.parentNode.removeChild(incidentSlot);
    region.innerHTML = "";
    region.setAttribute("data-morning-page-state", model.pageState);
    region.appendChild(el("div", { class: "ms-top" }, [headHtml(model), changedSection(model)]));
    region.appendChild(readySection(model));
    bind(region);
    if (slotFocus && typeof slotFocus.focus === "function" && document.contains && document.contains(slotFocus)) {
      slotFocus.focus();
    } else if (focusSel) {
      var next = region.querySelector(focusSel);
      /* A control on a card the stage moved past is hidden: focus goes to
         the card now on the stage instead. */
      if (next && next.closest && next.closest("[hidden]")) {
        next = null;
        focusStageCard();
        if (document.activeElement && document.activeElement !== document.body && region.contains(document.activeElement)) focusSection = null;
      }
      if (next && typeof next.focus === "function" && !next.disabled) next.focus();
      /* The control left with its card: the section's heading, never body. */
      if (document.activeElement !== next && focusSection && !(document.activeElement && region.contains(document.activeElement) && document.activeElement !== region)) {
        var heading = document.getElementById("morning-section-" + focusSection + "-title");
        if (heading && !heading.closest("[hidden]") && typeof heading.focus === "function") heading.focus();
      }
    }
    dispatch("jb:morning:rendered", { pageState: model.pageState, totals: model.totals });
  }

  /* An answer belongs to its card: once the provider stops listing the item,
     the line goes with it. An Undo moves to the section's own line then. */
  function pruneActs(ready) {
    var listed = Object.create(null);
    (ready.cards || []).concat(ready.skipped || []).forEach(function (c) {
      var id = String(c.item.id);
      listed[id] = true;
      /* A refused Open said the role had gone; once it resolves again the
         refusal is old news. */
      if (c.key != null && acts[id] && acts[id].verb === "open") delete acts[id];
    });
    Object.keys(acts).forEach(function (id) {
      if (listed[id]) return;
      var tap = acts[id];
      if (tap.phase === "saving") return;
      if (typeof tap.undo === "function") {
        lastUndo = { id: id, line: tap.line || "Done.", undo: tap.undo, saving: false };
      }
      delete acts[id];
    });
    if (lastUndo && listed[lastUndo.id] && acts[lastUndo.id]) lastUndo = null;
  }

  function captureRefs(ready) {
    var sw = writer();
    var next = Object.create(null);
    (ready.cards || []).concat(ready.skipped || []).forEach(function (c) {
      if (c.key == null || !sw) return;
      var ref = null;
      try { ref = sw.jobRefAt(Number(c.key)) || null; } catch (_) { ref = null; }
      if (ref) next[String(c.item.id)] = ref;
    });
    drawnRefs = next;
  }

  /** Where the role a card was drawn for sits now, or null when it no
   *  longer resolves to exactly one row. Through the ref captured at draw
   *  time when there is a writer; else the item's own identity, matched
   *  again against the rows loaded now. */
  function liveKeyOf(card) {
    var id = String(card.item.id);
    var sw = writer();
    var ref = drawnRefs[id];
    if (sw && ref) {
      var at = -1;
      try { at = sw.indexOfJobRef(ref); } catch (_) { at = -1; }
      return Number.isInteger(at) && at >= 0 ? String(at) : null;
    }
    var d = data();
    if (!d) return null;
    var wf = root.JBRoleWorkflow;
    var again = d.matchItems([card.item], {
      rows: pipelineRows() || [],
      sheetId: sheetId(),
      indexOfJobRef: sw ? sw.indexOfJobRef : null,
      roleIdFor: wf && typeof wf.roleIdFor === "function" ? wf.roleIdFor : null,
    })[0];
    return again && again.key != null && !again.listedTwice ? again.key : null;
  }

  function dispatch(name, detail) {
    if (typeof root.CustomEvent !== "function") return;
    try { document.dispatchEvent(new root.CustomEvent(name, { detail: detail })); } catch (_) { /* */ }
  }

  /* ---------------- acting ---------------- */

  /* ---------------- the stage ---------------- */

  /** Settle which decision is on the stage before a draw. */
  function settleStage(ready) {
    var d = data();
    var list = (ready && ready.stage) || [];
    stageCurrent = d.currentOf(list, stageCurrent, advanceFrom);
    if (advanceFrom != null) {
      var still = list.filter(function (e) { return e.id === advanceFrom; })[0];
      if (!still || still.phase !== "open") advanceFrom = null;
    }
    if (effectOpenFor != null && effectOpenFor !== stageCurrent) effectOpenFor = null;
  }

  function focusStageCard() {
    var region = getRegion();
    var card = region && stageCurrent != null ? region.querySelector('[data-morning-card][data-morning-current="true"]') : null;
    if (!card) return;
    var first = card.querySelector(".morning-card__acts button") || card.querySelector(".ms-title-link");
    if (first && typeof first.focus === "function") {
      try { first.focus({ preventScroll: true }); } catch (_) { first.focus(); }
    }
  }

  /** A queue row, a day-bar segment or a phone token: that item to the stage. */
  function bringToStage(id, from) {
    if (id == null) return;
    var stay = from && from.closest && (from.closest(".ms-segs") || from.closest(".ms-strip")) ? true : false;
    stageCurrent = String(id);
    advanceFrom = null;
    render();
    /* From the queue, focus follows the item onto the stage; a segment or a
       token keeps focus where it is, so arrowing along the bar still works. */
    if (!stay) focusStageCard();
  }

  function stepStage(dir) {
    var d = data();
    var list = (lastModel && lastModel.ready && lastModel.ready.stage) || [];
    var next = dir < 0 ? d.prevOpenOf(list, stageCurrent) : d.nextOpenOf(list, stageCurrent);
    if (next != null) {
      stageCurrent = next;
      advanceFrom = null;
      render();
    }
  }

  function openOvernightSettings() {
    var app = root.JobBoredApp;
    var open = app && app.settings && typeof app.settings.openCommandCenterSettingsModal === "function"
      ? function (o) { return app.settings.openCommandCenterSettingsModal(o); }
      : typeof root.openCommandCenterSettingsModal === "function" ? root.openCommandCenterSettingsModal : null;
    if (!open) return;
    try { void open({ tab: "overnight" }); } catch (_) { /* Settings could not open; nothing changed */ }
  }

  /** The card body or its title: the role's dossier. */
  function openCardRole(id) {
    var card = id != null ? findCard(String(id)) : null;
    if (!card || card.key == null || card.listedTwice) return;
    var key = liveKeyOf(card);
    if (key == null) {
      acts[String(id)] = { phase: "failed", verb: "open", line: "This role is not in your Pipeline right now.", undo: null };
      render();
      return;
    }
    openRole(key);
  }

  function prepareNow() {
    var c = root.JobBoredInboxControls;
    if (!c || typeof c.prepareNow !== "function") return;
    var out;
    try { out = c.prepareNow(); } catch (_) { out = null; }
    scheduleRender();
    if (out && typeof out.then === "function") out.then(scheduleRender, scheduleRender);
  }

  function prefersReducedMotion() {
    try { return !!(root.matchMedia && root.matchMedia("(prefers-reduced-motion: reduce)").matches); } catch (_) { return false; }
  }

  /** Bring a section into view and put focus on its heading. Never opens or
   *  names a role: a count is followed to the place that holds the roles. */
  function jumpTo(sectionId) {
    var section = document.querySelector('[data-morning-section="' + sectionId + '"]');
    if (!section || section.hasAttribute("hidden")) return;
    var labelId = section.getAttribute("aria-labelledby");
    var heading = (labelId && document.getElementById(labelId)) ||
      section.querySelector(".morning-section__title") || section;
    if (!heading.hasAttribute("tabindex")) heading.setAttribute("tabindex", "-1");
    try {
      section.scrollIntoView({ behavior: prefersReducedMotion() ? "auto" : "smooth", block: "start" });
    } catch (_) {
      if (typeof section.scrollIntoView === "function") section.scrollIntoView();
    }
    try { heading.focus({ preventScroll: true }); } catch (_) { heading.focus(); }
  }

  function openRole(key) {
    var store = root.JobBoredFlowing && root.JobBoredFlowing.openRole;
    if (store && typeof store.set === "function") store.set(String(key));
  }

  function retryInbox() {
    var p = provider();
    if (!p || typeof p.refresh !== "function" || retrying) return;
    retrying = true;
    scheduleRender();
    var started = session;
    var done = function () {
      if (started !== session) return;
      retrying = false;
      scheduleRender();
    };
    var result;
    try { result = p.refresh(); } catch (_) { done(); return; }
    if (result && typeof result.then === "function") result.then(done, done);
    else done();
  }

  function announce(text) {
    var a11y = root.JobBoredA11y;
    if (!text || !a11y || !a11y.live || typeof a11y.live.announce !== "function") return;
    try { a11y.live.announce(text); } catch (_) { /* */ }
  }

  function findCard(id) {
    var r = lastModel && lastModel.ready;
    if (!r) return null;
    var all = (r.cards || []).concat(r.skipped || []);
    for (var i = 0; i < all.length; i++) if (String(all[i].item.id) === id) return all[i];
    return null;
  }

  /**
   * One tap on an inbox verb. The card is busy until the provider answers;
   * a second tap meanwhile does nothing. Success shows the provider's words
   * and any Undo it offers; failure shows why and gives the buttons back.
   * Nothing is removed here: the provider's next state decides that.
   */
  function runVerb(id, verb) {
    var p = provider();
    var card = findCard(id);
    if (!p || typeof p.act !== "function" || !card) return;
    if (acts[id] && acts[id].phase === "saving") return;
    var payload;
    if (verb === "edit") payload = { tab: card.item.editTab || "drafts" };
    acts[id] = { phase: "saving", verb: verb, line: "", undo: null };
    if (lastUndo && lastUndo.id === id) lastUndo = null;
    render();
    var started = session;
    var settle = function (result) {
      if (started !== session) return;
      var r = result && typeof result === "object" ? result : { ok: false };
      var line = data().resultLineOf(verb, r);
      acts[id] = {
        phase: r.ok ? "done" : "failed",
        verb: verb,
        line: line,
        undo: r.ok && typeof r.undo === "function" ? r.undo : null,
      };
      var spoken = line;
      /* A decision made on the stage hands it to the next open one as soon
         as the provider reports it decided; say which one comes next. */
      if (r.ok && (verb === "approve" || verb === "skip") && id === stageCurrent) {
        advanceFrom = id;
        var list = (lastModel && lastModel.ready && lastModel.ready.stage) || [];
        var nextId = data().nextOpenOf(list, id);
        var next = nextId != null ? findCard(nextId) : null;
        if (next) spoken = (card.item.company ? card.item.company + ": " : "") + line + " Next: " + (next.item.company || next.item.title || "the next role") + ".";
      }
      announce(spoken);
      scheduleRender();
    };
    var out;
    try {
      out = p.act(id, verb, payload);
    } catch (err) {
      settle({ ok: false, reason: "" });
      return;
    }
    Promise.resolve(out).then(settle, function () { settle({ ok: false, reason: "" }); });
  }

  function runUndo(id) {
    var tap = acts[id];
    var holder = tap && tap.phase !== "saving" && typeof tap.undo === "function" ? tap
      : lastUndo && lastUndo.id === id && !lastUndo.saving ? lastUndo : null;
    if (!holder) return;
    var undo = holder.undo;
    var onCard = holder === tap;
    if (onCard) acts[id] = { phase: "saving", verb: "undo", line: "", undo: null };
    else lastUndo.saving = true;
    render();
    var started = session;
    var settle = function (result) {
      if (started !== session) return;
      var r = result && typeof result === "object" ? result : { ok: false };
      var line = data().resultLineOf("undo", r);
      if (onCard) {
        /* A failed Undo keeps its button, so it can be tried again. */
        acts[id] = { phase: r.ok ? "done" : "failed", verb: "undo", line: line, undo: r.ok ? null : undo };
      } else {
        lastUndo = r.ok ? null : { id: id, line: line, undo: undo, saving: false };
      }
      announce(line);
      scheduleRender();
    };
    var out;
    try { out = undo(); } catch (_) { settle({ ok: false }); return; }
    Promise.resolve(out).then(settle, function () { settle({ ok: false }); });
  }

  /* Open (no inbox verb): the dossier on the item's tab, the way W1's Edit
     does it, so the two land in the same place. */
  function openItem(key, tab) {
    openRole(key);
    if (!tab) return;
    setTimeout(function () {
      dispatch("jb:role:action", { action: "show-tab", tab: tab, jobKey: String(key) });
    }, 0);
  }

  function bind(region) {
    if (region.__morningBound) return;
    region.__morningBound = true;
    region.addEventListener("click", function (e) {
      var t = e.target;
      if (!t || typeof t.closest !== "function") return;
      var jump = t.closest("[data-morning-jump]");
      if (jump) {
        e.preventDefault();
        jumpTo(jump.getAttribute("data-morning-jump"));
        return;
      }
      var go = t.closest("[data-morning-stage-go]");
      if (go) {
        e.preventDefault();
        bringToStage(go.getAttribute("data-morning-stage-go"), go);
        return;
      }
      var step = t.closest("[data-morning-stage-step]");
      if (step) {
        e.preventDefault();
        if (!step.disabled) stepStage(Number(step.getAttribute("data-morning-stage-step")));
        return;
      }
      var info = t.closest("[data-morning-effect-toggle]");
      if (info) {
        e.preventDefault();
        var which = info.getAttribute("data-morning-effect-toggle");
        effectOpenFor = effectOpenFor === which ? null : which;
        render();
        return;
      }
      var night = t.closest("[data-morning-overnight]");
      if (night) {
        e.preventDefault();
        openOvernightSettings();
        return;
      }
      var title = t.closest("[data-morning-open]");
      if (title) {
        e.preventDefault();
        openCardRole(title.getAttribute("data-morning-open"));
        return;
      }
      var act = t.closest("[data-morning-action]");
      if (!act || act.disabled || act.getAttribute("aria-disabled") === "true") return;
      var verb = act.getAttribute("data-morning-action");
      var id = act.getAttribute("data-morning-item");
      if (verb === "inbox-retry") {
        e.preventDefault();
        retryInbox();
      } else if (verb === "prepare-now") {
        e.preventDefault();
        prepareNow();
      } else if (verb === "open") {
        var card = id != null ? findCard(id) : null;
        if (card && act.getAttribute("data-morning-role")) {
          e.preventDefault();
          var key = liveKeyOf(card);
          if (key == null) {
            /* The drawn role moved out from under the button: refuse rather
               than open whichever role sits at its old place. */
            acts[id] = { phase: "failed", verb: "open", line: "This role is not in your Pipeline right now.", undo: null };
            render();
            return;
          }
          openItem(key, card.item.editTab || null);
        }
        return;
      } else if (verb === "undo" && id != null) {
        e.preventDefault();
        runUndo(id);
      } else if (id != null && INBOX_VERBS.indexOf(verb) !== -1) {
        e.preventDefault();
        runVerb(id, verb);
      }
    });
    /* The card body opens the role's dossier: a click on the stage card
       outside its buttons, links and disclosures. */
    region.addEventListener("click", function (e) {
      var t = e.target;
      if (!t || typeof t.closest !== "function" || e.defaultPrevented) return;
      if (t.closest("button") || t.closest("a") || t.closest("summary") || t.closest("details")) return;
      var card = t.closest('[data-morning-card][data-openable="true"]');
      if (!card || card.hasAttribute("hidden")) return;
      openCardRole(card.getAttribute("data-morning-item"));
    });
  }

  /* ---------------- when to draw ---------------- */

  function scheduleRender() {
    if (scheduled) return;
    scheduled = true;
    var run = function () {
      scheduled = false;
      render();
    };
    if (typeof root.requestAnimationFrame === "function") root.requestAnimationFrame(run);
    else setTimeout(run, 0);
  }

  var SIGNALS = [
    "jb:pipeline:rendered",
    "jb:write:succeeded",
    "jb:write:failed",
    "jb:workflow:changed",
    "jb:inbox:changed",
    "jb:brief:rendered",
    /* inbox-controls.js: the overnight switch, a run starting or ending. */
    "jb:inbox:controls",
  ];

  /* Today and the Brief draw "N in Ready for your approval" pointers (C-4)
     with the same data-morning-jump hook; one listener here follows them. */
  function onPageJump(e) {
    var t = e.target;
    if (!t || typeof t.closest !== "function") return;
    var jump = t.closest("[data-morning-jump]");
    if (!jump) return;
    var region = getRegion();
    if (region && region.contains && region.contains(jump)) return;
    e.preventDefault();
    jumpTo(jump.getAttribute("data-morning-jump"));
  }

  function wireLive() {
    if (wired) return;
    wired = true;
    document.addEventListener("click", onPageJump);
    SIGNALS.forEach(function (name) { document.addEventListener(name, scheduleRender); });
    scheduleRender();
  }

  /* The Sheet read's contract (spec §1b.10), generation-guarded as in
     today.js: an event older than the newest seen is stale. Bound at load,
     because the first read can start before body.jb-v2 is set. */
  function onDataEvent(next, e) {
    var d = (e && e.detail) || {};
    var gen = typeof d.generation === "number" && isFinite(d.generation) ? d.generation : null;
    if (gen != null && dataGeneration != null && gen < dataGeneration) return;
    if (gen != null) dataGeneration = gen;
    dataState = next;
    if (shouldRun()) scheduleRender();
  }
  document.addEventListener("jb:data:loading", function (e) { onDataEvent("loading", e); });
  document.addEventListener("jb:data:loaded", function (e) { onDataEvent("loaded", e); });
  document.addEventListener("jb:data:failed", function (e) { onDataEvent("failed", e); });
  document.addEventListener("jb:data:load-failed", function (e) { onDataEvent("failed", e); });

  /* body.jb-v2 arrives on DOMContentLoaded, after deferred scripts: watch
     the body's class attribute only, never its subtree. */
  function observeBodyClass() {
    if (bodyObserver || !document.body || typeof root.MutationObserver !== "function") return;
    bodyObserver = new root.MutationObserver(function () {
      if (!shouldRun()) {
        render();
        return;
      }
      if (wired) scheduleRender();
      else wireLive();
    });
    bodyObserver.observe(document.body, { attributes: true, attributeFilter: ["class"] });
  }

  /** Sign-out (auth-session.js): end the session. Forget every answer, Undo
   *  and match this page holds about the ended session's roles, ask the
   *  provider to reset, and empty the region now rather than at the next
   *  frame. Until someone signs in again the page draws nothing from the
   *  inbox, whatever the provider still holds or says. */
  function clearPrivateState() {
    session += 1;
    signedOut = true;
    var p = root.JobBoredInbox;
    try {
      /* reset() is the provider contract's name (WAVE6); W1's provider
         also answers to clearPrivateState(). Either is safe to call twice. */
      if (p && typeof p.reset === "function") p.reset();
      else if (p && typeof p.clearPrivateState === "function") p.clearPrivateState();
    } catch (_) {
      /* the page still draws nothing from it while signed out */
    }
    acts = Object.create(null);
    drawnRefs = Object.create(null);
    lastUndo = null;
    lastModel = null;
    stageCurrent = null;
    advanceFrom = null;
    effectOpenFor = null;
    skippedOpen = false;
    retrying = false;
    matchMemo = { state: null, updatedAt: null, rows: null, sheet: null, items: null, matches: [] };
    var region = getRegion();
    if (region) {
      if (incidentSlot && incidentSlot.parentNode) incidentSlot.parentNode.removeChild(incidentSlot);
      region.innerHTML = "";
      region.removeAttribute("data-morning-page-state");
    }
    /* The run controls drew the ended session's run and log into this node;
       the next session gets a new, empty one. */
    incidentSlot = null;
    emptyControlSlots();
    if (shouldRun()) scheduleRender();
  }

  /* Settings > Overnight preparation keeps its run-controls slot in the
     modal, which opens signed out too. Sign-out empties every such slot now
     and forgets what was drawn there, so the next session draws it fresh;
     inbox-controls.js reads sessionLive() below and draws nothing into it
     until then (Sol B1, the guarantee the Today slot gave). */
  function emptyControlSlots() {
    var found = document.querySelectorAll ? document.querySelectorAll('[data-morning-slot="inbox-controls"]') : [];
    for (var i = 0; i < found.length; i++) {
      found[i].innerHTML = "";
      found[i].__jbInboxControls = "";
    }
    /* Shows the "Sign in" line beside the slot. */
    var c = root.JobBoredInboxControls;
    try { if (c && typeof c.render === "function") c.render(); } catch (_) { /* the slot is already empty */ }
  }

  root.JobBoredMorning = root.JobBoredMorning || {};
  root.JobBoredMorning.version = 1;
  root.JobBoredMorning.clearPrivateState = clearPrivateState;
  /** False from sign-out until auth-session.js reports someone signed in
   *  again: the one signed-out truth the run controls and the chip share. */
  root.JobBoredMorning.sessionLive = function () { return sessionLive(); };
  root.JobBoredMorning.readyKeys = readyKeys;
  root.JobBoredMorning.jumpTo = jumpTo;
  /** C-4: open cards per kind in Ready, read the same way readyKeys is, so
   *  Today and the Brief can point at them instead of claiming "nothing". */
  root.JobBoredMorning.inboxCounts = function (opts) {
    var d = data();
    var empty = { application: 0, "follow-up": 0, "let-go": 0 };
    if (!d) return empty;
    var p = provider();
    var state = inboxState(p);
    if (!p || isBroken(p) || !state || state.status !== "ready") return empty;
    /* opts.skipped: also the ones skipped for now, which Ready still holds. */
    var withSkipped = !!(opts && opts.skipped);
    var open = inboxMatches(state).filter(function (m) { return withSkipped || m.item.state !== "skipped"; })
      .map(function (m) { return { item: m.item }; });
    return d.kindCountsOf(open);
  };
  root.JobBoredMorning.pointerText = function (kind, n) {
    var d = data();
    return d ? d.pointerTextOf(kind, n) : "";
  };
  root.JobBoredMorning.scheduleRender = scheduleRender;
  root.JobBoredMorning.pageState = function () {
    if (lastModel) return lastModel.pageState;
    var rows = pipelineRows();
    return data() ? data().pageStateOf({ dataState: dataState, size: rows ? rows.length : null }) : "loading";
  };
  root.JobBoredMorning.getModel = function () {
    if (!lastModel) return null;
    return { pageState: lastModel.pageState, summary: lastModel.summary, changed: lastModel.changed, ready: lastModel.ready, totals: lastModel.totals };
  };

  function init() {
    observeBodyClass();
    if (!shouldRun()) return;
    wireLive();
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init, { once: true });
  } else {
    init();
  }
})(typeof window !== "undefined" ? window : globalThis);
