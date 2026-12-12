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
  var showAllReady = false;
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
  /* W1's run controls live in this node; it is moved, never rebuilt, so
     what inbox-controls.js drew survives every re-render. */
  var controlsSlot = null;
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

  function sectionTitle(id, text, extra) {
    return el("h2", { class: "morning-section__title", id: "morning-section-" + id + "-title", tabindex: "-1" }, [text].concat(extra || []));
  }

  function jumpButton(section, label, cls) {
    return el("button", { type: "button", class: cls, "data-morning-jump": section }, label);
  }

  function headHtml(model) {
    var summary;
    if (model.summary.jumps.length) {
      summary = el("p", { class: "morning-head__summary", "data-morning-summary": true },
        model.summary.jumps.map(function (j) { return jumpButton(j.section, j.label, "morning-head__jump jb-btn jb-btn--secondary jb-btn--sm"); }));
    } else {
      summary = el("p", { class: "morning-head__summary", "data-morning-summary": true, text: model.summary.text });
    }
    return el("header", { class: "morning-head" }, [
      el("h1", { class: "morning-head__title", id: "jb-view-morning-title", tabindex: "-1", text: model.title }),
      summary,
    ]);
  }

  function changedSection(model) {
    var c = model.changed;
    /* Only a page with rows has anything to compare; before the Brief has
       read them the recap is unknown, and unknown is not "nothing new". */
    var hidden = model.pageState !== "ready" || c.state === "loading";
    var body = null;
    if (hidden) {
      /* Nothing to say yet, not even in a hidden node. */
    } else if (c.lines.length) {
      body = el("ul", { class: "morning-changed__list" }, c.lines.map(function (line) {
        var attrs = { class: "morning-changed__item", "data-morning-change": line.id };
        if (line.tone) attrs["data-tone"] = line.tone;
        if (line.jump) return el("li", attrs, jumpButton(line.jump, line.text, "morning-changed__jump jb-btn jb-btn--ghost jb-btn--sm"));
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
      sectionTitle("changed", "What changed ", c.sinceLabel ? [el("span", { class: "morning-section__since", text: c.sinceLabel })] : []),
      body,
    ]);
  }

  function inboxCard(card) {
    var it = card.item;
    var id = String(it.id || "");
    var tap = acts[id] || null;
    var saving = !!tap && tap.phase === "saving";
    var plan = card.actions || { buttons: [], note: "" };
    var buttons = plan.buttons.map(function (b) {
      /* aria-disabled, not disabled, while saving: a disabled button drops
         focus to <body>, and the pressed button is where the dossier's
         Close must bring focus back to. The click handler ignores it. */
      return el("button", {
        type: "button",
        class: "morning-card__action jb-btn " + (b.primary ? "jb-btn--primary morning-card__action--primary" : "jb-btn--secondary"),
        "data-morning-action": b.verb,
        "data-morning-item": id,
        "data-morning-role": b.verb === "open" && !b.disabled ? card.key : null,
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
    return el("article", {
      class: "morning-card jb-card",
      role: "listitem",
      "data-morning-card": true,
      "data-morning-owner": "ready",
      "data-morning-role": card.role,
      "data-morning-item": id,
      "data-morning-kind": it.kind,
      "data-morning-item-state": it.state,
      "data-morning-act": tap ? (tap.phase === "failed" ? "failed-action" : tap.phase) : null,
      "aria-busy": saving ? "true" : null,
    }, [
      el("div", { class: "morning-card__lede" }, [
        el("span", { class: "morning-card__eyebrow", text: it.company || "" }),
        el("h3", { class: "morning-card__title", text: it.title || "Untitled role" }),
        card.about ? el("p", { class: "morning-card__about", "data-morning-about": true, text: card.about }) : null,
        /* A card still being drafted says so once, in this page's words,
           rather than beside the provider's sentence that says the same. */
        it.state === "working"
          ? el("p", { class: "morning-card__summary", text: "Still drafting. This card updates when it is ready." })
          : it.summary ? el("p", { class: "morning-card__summary", text: it.summary }) : null,
        it.detail ? el("p", { class: "morning-card__detail", text: it.detail }) : null,
        card.urgent ? el("p", { class: "morning-card__urgent", "data-morning-urgent": true, text: card.urgent }) : null,
        it.state === "failed" && it.failure ? el("p", { class: "morning-card__detail", text: "The draft did not finish: " + String(it.failure).replace(/[.\s]+$/, "") + "." }) : null,
        it.approveEffect ? el("p", { class: "morning-card__effect", text: it.approveEffect }) : null,
        plan.note ? el("p", { class: "morning-card__note", text: plan.note }) : null,
      ]),
      buttons.length ? el("div", { class: "morning-card__acts" }, buttons) : null,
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

  /* An Undo whose card has already left the list still needs a place. */
  function undoLine() {
    if (!lastUndo) return null;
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

  function readySection(model) {
    var r = model.ready;
    var kids = [
      sectionTitle("ready", "Ready for your approval", r.count ? [" ", el("span", { class: "morning-section__n", text: String(r.count) })] : []),
      el("p", { class: "morning-ready__rule", text: "Nothing here is sent to an employer." }),
    ];
    if (r.line) kids.push(el("p", { class: "morning-ready__line", "data-tone": r.lineTone || (r.state === "failed" ? "warn" : null), text: r.line }));
    if (r.retry) {
      kids.push(el("button", {
        type: "button",
        class: "morning-ready__retry jb-btn jb-btn--secondary",
        "data-morning-action": "inbox-retry",
        disabled: retrying,
        "aria-busy": retrying ? "true" : null,
      }, retrying ? "Trying again…" : "Try again"));
    }
    if (r.runLine) kids.push(el("p", { class: "morning-ready__run", "data-tone": r.runLine.tone, text: r.runLine.text }));
    if (r.checked) kids.push(el("p", { class: "morning-ready__checked", text: r.checked }));
    var undo = undoLine();
    if (undo) kids.push(undo);
    if (r.cards.length) {
      var shown = showAllReady ? r.cards : r.cards.slice(0, r.cap);
      kids.push(el("div", { class: "morning-ready__list", role: "list" }, shown.map(inboxCard)));
      if (r.cards.length > r.cap) {
        kids.push(el("button", {
          type: "button",
          class: "morning-more jb-btn jb-btn--ghost",
          "data-morning-more": "ready",
          "aria-expanded": showAllReady ? "true" : "false",
        }, showAllReady ? "Show fewer" : "Show " + (r.cards.length - r.cap) + " more"));
      }
    }
    if (r.skipped.length) {
      kids.push(el("details", { class: "morning-ready__skipped", open: skippedOpen }, [
        el("summary", { text: "Skipped (" + r.skipped.length + ")" }),
        el("div", { class: "morning-ready__list", role: "list" }, r.skipped.map(function (c) {
          return c.elsewhere ? elsewhereLine(c) : inboxCard(c);
        })),
      ]));
    }
    kids.push(slot());
    var attrs = {
      class: "morning-section morning-ready",
      "data-morning-section": "ready",
      "data-morning-state": r.state,
      "data-morning-count": String(r.count),
      "aria-labelledby": "morning-section-ready-title",
      hidden: r.hidden,
    };
    if (retrying) attrs["aria-busy"] = "true";
    return el("section", attrs, kids);
  }

  function slot() {
    if (!controlsSlot) controlsSlot = el("div", { class: "morning-ready__controls", "data-morning-slot": "inbox-controls" });
    return controlsSlot;
  }

  /* A rebuild replaces every node but the controls slot: remember the
     focused control by its data attributes and put focus back on its twin. */
  var FOCUS_ATTRS = ["data-morning-jump", "data-morning-more"];
  function captureFocus(region) {
    var ae = document.activeElement;
    if (!ae || !ae.getAttribute || !region.contains || !region.contains(ae) || ae === region) return null;
    if (controlsSlot && controlsSlot.contains && controlsSlot.contains(ae)) return null;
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
        var part = ae.closest(".morning-head") ? ".morning-head " : ae.closest(".morning-changed") ? ".morning-changed " : "";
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
      if (controlsSlot && controlsSlot.parentNode) controlsSlot.parentNode.removeChild(controlsSlot);
      region.innerHTML = "";
      region.removeAttribute("data-morning-page-state");
      return;
    }
    if (!data()) return;
    if (!sessionLive()) {
      /* Signed out: the region holds nothing, not even the run controls'
         slot, so no card, run summary or run log can be drawn into it. */
      if (controlsSlot && controlsSlot.parentNode) controlsSlot.parentNode.removeChild(controlsSlot);
      region.innerHTML = "";
      region.removeAttribute("data-morning-page-state");
      return;
    }
    placeSyncBar(region);
    var focusSel = captureFocus(region);
    var focusSection = focusSel ? sectionOfFocus(region) : null;
    /* W1's run controls are moved, not rebuilt: the very node keeps focus. */
    var ae = document.activeElement;
    var slotFocus = controlsSlot && ae && controlsSlot !== ae && controlsSlot.contains && controlsSlot.contains(ae) ? ae : null;
    var skipped = region.querySelector("details.morning-ready__skipped");
    if (skipped) skippedOpen = skipped.hasAttribute("open");
    var model = buildModel();
    lastModel = model;
    pruneActs(model.ready);
    captureRefs(model.ready);
    if (controlsSlot && controlsSlot.parentNode) controlsSlot.parentNode.removeChild(controlsSlot);
    region.innerHTML = "";
    region.setAttribute("data-morning-page-state", model.pageState);
    region.appendChild(headHtml(model));
    region.appendChild(changedSection(model));
    region.appendChild(readySection(model));
    bind(region);
    if (slotFocus && typeof slotFocus.focus === "function" && document.contains && document.contains(slotFocus)) {
      slotFocus.focus();
    } else if (focusSel) {
      var next = region.querySelector(focusSel);
      if (next && typeof next.focus === "function" && !next.disabled) next.focus();
      /* The control left with its card: the section's heading, never body. */
      if (document.activeElement !== next && focusSection) {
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
      announce(line);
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
      var more = t.closest('[data-morning-more="ready"]');
      if (more) {
        e.preventDefault();
        showAllReady = !showAllReady;
        render();
        return;
      }
      var act = t.closest("[data-morning-action]");
      if (!act || act.disabled || act.getAttribute("aria-disabled") === "true") return;
      var verb = act.getAttribute("data-morning-action");
      var id = act.getAttribute("data-morning-item");
      if (verb === "inbox-retry") {
        e.preventDefault();
        retryInbox();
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
      } else if (verb === "undo" && id != null) {
        e.preventDefault();
        runUndo(id);
      } else if (id != null && INBOX_VERBS.indexOf(verb) !== -1) {
        e.preventDefault();
        runVerb(id, verb);
      }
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
    showAllReady = false;
    skippedOpen = false;
    retrying = false;
    matchMemo = { state: null, updatedAt: null, rows: null, sheet: null, items: null, matches: [] };
    var region = getRegion();
    if (region) {
      if (controlsSlot && controlsSlot.parentNode) controlsSlot.parentNode.removeChild(controlsSlot);
      region.innerHTML = "";
      region.removeAttribute("data-morning-page-state");
    }
    /* The run controls drew the ended session's run and log into this node;
       the next session gets a new, empty one. */
    controlsSlot = null;
    if (shouldRun()) scheduleRender();
  }

  root.JobBoredMorning = root.JobBoredMorning || {};
  root.JobBoredMorning.version = 1;
  root.JobBoredMorning.clearPrivateState = clearPrivateState;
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
