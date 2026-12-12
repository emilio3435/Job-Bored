/* ============================================================
   today.js — the Today attention queue (renderer)
   ------------------------------------------------------------
   Owner:     T0 lane P0-A (canonical pipeline)
   Publishes: window.JobBoredToday.scheduleRender
   Renders:   <section data-region="today"> — above Dawn.

   Ranking lives in today-data.js; this file only draws it and turns one
   click into one intent. Conventions borrowed from dawn.js: brief-* card
   vocabulary, mono eyebrows, dashed hairlines, everything scoped to
   body.jb-v2 [data-region="today"].

   Three rules this renderer keeps:

   1. It never writes. Every action is a CustomEvent on the bus. The one
      action that is pure navigation (jb:role:open) is dispatched cancelable
      with a default binding to the navigation dawn.js already performs, so
      it works before any handler exists — the same shape as the
      jb:closure:change seam in stage-registry.js.
   2. It never touches board position. lattice's scroll key, pipeline's
      collapsed-columns key and the controller's expanded/viewed sets are
      not read or written here, and nothing here calls renderPipeline. An
      action completes without moving anybody's board.
   3. It observes the body's CLASS attribute only — never the body subtree.
      A subtree observer would see this region's own writes and re-trigger a
      render every idle frame (see dawn.js observeLegacy, pipeline.js
      observeLegacy). The class observer is also what makes the surface
      survive the body.jb-v2 activation race (PIPE-01a).

   Classic-global IIFE. NOT an ES module — no exports.
   ============================================================ */

(function (root) {
  "use strict";

  var REGION_SELECTOR = '[data-region="today"]';
  /* How many needs items are drawn before "Show more". Display only: which
     rows Today owns comes from getOwnership, never from this cap. */
  var MAX_ITEMS = (root.JobBoredToday && root.JobBoredToday.data && root.JobBoredToday.data.VISIBLE_ITEMS) || 7;
  /* "Show more" state for the needs list; survives re-renders until the
     owner collapses it again. */
  var showAllNeeds = false;

  var scheduled = false;
  var bound = false;
  var wiredLive = false;
  var bodyObserver = null;

  function getRegion() {
    return document.querySelector(REGION_SELECTOR);
  }

  function shouldRun() {
    return !!(document.body && document.body.classList.contains("jb-v2"));
  }

  function data() {
    return (root.JobBoredToday && root.JobBoredToday.data) || null;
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
        else node.setAttribute(k, String(v));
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

  var BAND_LABELS = {
    "reply": "You owe an answer",
    "prep": "Interviews to prep",
    "follow-up": "Follow-up slipped",
    "due": "Due in 48 h",
    "offer": "Offer open",
    "stale": "Gone quiet",
  };

  /* Writes Today started. Each entry is one tap: the job ref of the role it
     was for, and its writes still in flight, by operation id, each with the
     row field to set when it lands, so the local row matches the Sheet and
     the item leaves its band (TR-12). The role, not the index, is what is
     saving, and an answer finds its write by the operation id it echoes,
     never by key or field: two taps can be in flight under one key on
     either side of a reorder (Sol round 2, B3; WAVE6 "Operation ids"). */
  var pending = [];
  var opSeq = 0;
  function newOpId() {
    opSeq += 1;
    return "today:" + opSeq;
  }

  /* The needs items of the last render and the job ref of each drawn row,
     so a tap acts on the role its button was drawn for (Sol B3). */
  var drawnItems = null;
  var drawnRefs = Object.create(null);
  var drawnJobs = Object.create(null);

  /* jb:data:* (lane F). "unknown" until the first signal: then the surface
     behaves exactly as it did before the contract existed. */
  var dataState = "unknown";

  var KIND_TO_FIELD = { heardBack: "lastHeardFrom", followupAt: "followUpDate", passed: "status", reply: "responseFlag" };
  /* The cells flowing-writes.js saves together from detail.fields; it
     answers each of them, and no other. */
  var MULTI_FIELD_KINDS = { heardBack: true, followupAt: true, reply: true, contact: true };

  function fieldValue(kind, value) {
    if (kind === "passed") return value === true ? "Passed" : null;
    return value;
  }

  function stageDot(stageKey) {
    var reg = root.JobBoredStages;
    return (reg && reg.toDotKey(stageKey)) || stageKey;
  }

  function actionButton(item, action, tone) {
    return el("button", {
      type: "button",
      class: "today-item__action today-item__action--" + tone,
      "data-today-action": action.id,
      "data-today-key": String(item.jobKey),
    }, action.label);
  }

  function snoozeControl(item, action) {
    var panelId = "today-snooze-" + String(item.jobKey);
    var toggle = el("button", {
      type: "button",
      class: "today-item__action today-item__action--ghost",
      "data-today-action": "snooze",
      "data-today-key": String(item.jobKey),
      "aria-expanded": "false",
      "aria-controls": panelId,
    }, action.label);
    var kids = [];
    for (var i = 0; i < action.presets.length; i++) {
      var p = action.presets[i];
      kids.push(el("button", {
        type: "button",
        class: "today-item__action today-item__action--ghost",
        "data-today-snooze": String(p.days),
        "data-today-key": String(item.jobKey),
      }, p.label));
    }
    var dateLabel = el("label", { class: "today-snooze__pick" }, [
      el("span", { text: "Pick a date" }),
      el("input", { type: "date", "data-today-snooze-date": String(item.jobKey) }),
    ]);
    kids.push(dateLabel);
    var panel = el("div", {
      class: "today-snooze",
      id: panelId,
      role: "group",
      "aria-label": "Snooze " + item.company + " until",
      hidden: "hidden",
    }, kids);
    return [toggle, panel];
  }

  /* Nodes rather than an innerHTML string: every value here is user data from
     the Sheet, and building nodes means textContent does the escaping instead
     of a hand-rolled escapeHtml at ten interpolation sites. */
  function itemRow(item) {
    var acts = [actionButton(item, item.action, "primary")];
    var extra = [];
    var more = item.more || [];
    for (var i = 0; i < more.length; i++) {
      var a = more[i];
      if (a.kind === "snooze") {
        var parts = snoozeControl(item, a);
        acts.push(parts[0]);
        extra.push(parts[1]);
      } else {
        acts.push(actionButton(item, a, a.id === "mark-answered" ? "secondary" : "ghost"));
      }
    }
    var isPending = isRowPending(String(item.jobKey));
    return el("article", {
      class: "brief-card today-item today-item--" + item.reason,
      role: "listitem",
      "data-morning-card": "",
      "data-morning-owner": "needs",
      "data-morning-role": String(item.jobKey),
      "data-today-key": String(item.jobKey),
      "data-today-reason": item.reason,
      "data-today-pending": isPending ? "true" : null,
      "aria-busy": isPending ? "true" : null,
    }, [
      el("div", { class: "today-item__lede" }, [
        el("span", { class: "today-item__eyebrow", text: item.company }),
        el("h4", { class: "today-item__title" }, [
          el("jb-stage-dot", { stage: stageDot(item.stage), label: item.stageLabel }),
          el("span", { text: item.title }),
        ]),
        el("p", { class: "today-item__headline", text: item.headline }),
        el("p", { class: "today-item__detail", text: isPending ? "Saving to your Sheet…" : item.detail }),
      ]),
      el("div", { class: "today-item__aside" }, [
        el("div", { class: "today-item__acts" }, acts),
      ].concat(extra)),
    ]);
  }

  function bandSection(reason, items) {
    var headId = "today-band-" + reason;
    var list = el("div", { class: "today-list", role: "list" });
    for (var i = 0; i < items.length; i++) list.appendChild(itemRow(items[i]));
    return el("section", {
      class: "today-band",
      "data-today-band": reason,
      "aria-labelledby": headId,
    }, [
      el("div", { class: "today-band__head" }, [
        el("h3", { class: "today-band__label", id: headId, text: BAND_LABELS[reason] || reason }),
        el("span", { class: "today-band__n", text: String(items.length) }),
      ]),
      list,
    ]);
  }

  function addJobApi() {
    var flowing = root.JobBoredFlowing;
    return (flowing && flowing.addJob) || null;
  }

  /* The first-run card (C5 · TR-22 · MP-06): an empty pipeline gets the
     three ways in, each a real button, instead of "nothing is waiting". */
  function firstRunCard() {
    function way(id, title, body, label, tone) {
      return el("div", { class: "today-way" }, [
        /* h3: these sit straight under the section's h2 (no band between),
           and the outline must not skip a level (W2 3.12). */
        el("h3", { class: "today-way__title", text: title }),
        el("p", { class: "today-way__body", text: body }),
        el("button", {
          type: "button",
          class: "today-item__action today-item__action--" + tone,
          "data-today-empty": id,
        }, label),
      ]);
    }
    return el("div", { class: "today-first-run" }, [
      el("p", { class: "today-first-run__lede", text: "Your pipeline is empty. Add the first role you're weighing." }),
      el("div", { class: "today-ways" }, [
        way("url", "Paste a job link", "Any posting URL. We read what we can, and you fill in the rest.", "Paste a link", "primary"),
        way("manual", "Type it in", "A title and company are enough to start tracking.", "Add by hand", "secondary"),
        way("discovery", "Find jobs for me", "Searches job boards for you. Needs a one-time search setup.", "Find jobs", "secondary"),
      ]),
    ]);
  }

  /* inboxFollowUps: follow-ups drawn in Ready instead; the hint then stops
     claiming none are due. */
  function emptyCard(inboxFollowUps) {
    return el("article", { class: "brief-card today-empty" }, [
      el("p", {
        class: "today-empty__line",
        text: "Nothing is waiting on you today.",
      }),
      el("p", {
        class: "today-empty__hint",
        text: inboxFollowUps
          ? "No replies to answer and no offer open."
          : "No replies to answer, no follow-ups due in the next 48 hours, no offer open.",
      }),
      el("div", { class: "today-empty__acts" }, [
        el("button", {
          type: "button",
          class: "today-item__action today-item__action--secondary",
          "data-today-empty": "url",
        }, "Add job"),
      ]),
    ]);
  }

  function statusCard(line, hint) {
    return el("article", { class: "brief-card today-empty", "aria-live": "polite" }, [
      el("p", { class: "today-empty__line", text: line }),
      hint ? el("p", { class: "today-empty__hint", text: hint }) : null,
    ]);
  }

  function countsLine(counts) {
    var parts = [];
    if (counts.reply) parts.push(counts.reply + " to answer");
    if (counts.prep) parts.push(counts.prep + " to prep");
    if (counts["follow-up"]) parts.push(counts["follow-up"] + " overdue");
    if (counts.due) parts.push(counts.due + " due soon");
    if (counts.offer) parts.push(counts.offer + (counts.offer === 1 ? " offer open" : " offers open"));
    if (counts.stale) parts.push(counts.stale + " gone quiet");
    return parts.join(" · ");
  }

  function pipelineSize() {
    var api = root.JobBored;
    if (!api || typeof api.getPipelineJobs !== "function") return null;
    try {
      var jobs = api.getPipelineJobs();
      return Array.isArray(jobs) ? jobs.length : null;
    } catch (_) {
      return null;
    }
  }

  /* Keys the inbox holds, from the morning page when it is loaded. The Brief
     reads the same getter, so both regions agree on who owns a row. */
  function readyKeys() {
    var morning = root.JobBoredMorning;
    if (!morning || typeof morning.readyKeys !== "function") return null;
    try { return morning.readyKeys() || null; } catch (_) { return null; }
  }

  /* Everything that needs the owner, uncapped (W2 ownership): replies, prep,
     follow-ups, due, offers and quiet applications. Untouched roles belong
     to the Brief's fresh section and cold ones to its let-go list. */
  function needsModel(api) {
    if (typeof api.getOwnership === "function") {
      var own = api.getOwnership({ readyKeys: readyKeys() });
      var items = (own && own.needs && own.needs.items) || [];
      return { items: items, counts: (own && own.needs && own.needs.counts) || {}, empty: items.length === 0 };
    }
    return api.getTodayQueue({ bands: ["reply", "prep", "follow-up", "due", "offer", "stale"] });
  }

  /* C-4: follow-ups the inbox holds are drawn in Ready, not here. Say how
     many and point there, so "nothing is waiting" never sits above a
     follow-up that is due. A jump, never a card: the role is not repeated. */
  function inboxFollowUps(opts) {
    var morning = root.JobBoredMorning;
    if (!morning || typeof morning.inboxCounts !== "function") return 0;
    try {
      var n = morning.inboxCounts(opts)["follow-up"];
      return Number.isFinite(n) && n > 0 ? n : 0;
    } catch (_) {
      return 0;
    }
  }

  function readyPointer(n) {
    var morning = root.JobBoredMorning;
    var text = morning && typeof morning.pointerText === "function"
      ? morning.pointerText("follow-up", n)
      : n + " in Ready for your approval";
    return el("p", { class: "today-pointer", "data-morning-pointer": "follow-up" }, [
      el("button", { type: "button", class: "today-pointer__jump jb-btn jb-btn--ghost jb-btn--sm", "data-morning-jump": "ready" }, text),
    ]);
  }

  function moreButton(total) {
    var hiddenCount = total - MAX_ITEMS;
    return el("button", {
      type: "button",
      class: "morning-more",
      "data-morning-more": "needs",
      "aria-expanded": showAllNeeds ? "true" : "false",
    }, showAllNeeds ? "Show fewer" : "Show " + hiddenCount + " more");
  }

  function render() {
    var region = getRegion();
    if (!region) return;
    if (!shouldRun()) {
      region.innerHTML = "";
      return;
    }
    var api = data();
    if (!api) return;

    /* A re-render replaces every node, so remember which control had focus
       (by its data attributes) and put focus back on its replacement. */
    var ae = document.activeElement;
    var focusSel = null;
    if (ae && region.contains && region.contains(ae) && ae.getAttribute) {
      var act = ae.getAttribute("data-today-action");
      var emp = ae.getAttribute("data-today-empty");
      var key = ae.getAttribute("data-today-key");
      if (ae.hasAttribute && ae.hasAttribute("data-morning-more")) focusSel = '[data-morning-more="needs"]';
      else if (ae.hasAttribute && ae.hasAttribute("data-morning-jump")) focusSel = '[data-morning-pointer] [data-morning-jump]';
      else if (act) focusSel = '[data-today-action="' + act + '"]' + (key != null ? '[data-today-key="' + key + '"]' : "");
      else if (emp) focusSel = '[data-today-empty="' + emp + '"]';
    }

    var model = needsModel(api);
    captureRefs(model.items);
    region.innerHTML = "";

    /* The date is the morning region's h1 now; this section is named by
       what it holds, and its h2 is where "3 need you" lands. */
    var head = el("div", { class: "today-head" }, [
      el("h2", { class: "today-head__title morning-section__title", id: "jb-view-today-title", tabindex: "-1", text: "Needs you today" }),
      el("p", { class: "today-head__counts", text: countsLine(model.counts) }),
    ]);
    region.appendChild(head);

    var size = pipelineSize();
    var state = "ready";
    var inboxFollowUpCount = inboxFollowUps();
    if (model.empty) {
      state = dataState === "loading" ? "loading"
        : (dataState === "failed" && !size) ? "failed"
        : "empty";
      if (dataState === "loading") {
        region.appendChild(statusCard("Loading your pipeline…", null));
      } else if (dataState === "failed" && !size) {
        region.appendChild(statusCard(
          "Your pipeline didn't load.",
          "Nothing here is a sign that nothing is waiting. Retry from the banner above."
        ));
      } else if (size === 0) {
        region.appendChild(firstRunCard());
      } else {
        /* A follow-up skipped in Ready is still due: the hint must not
           say none are (Sol B5). */
        region.appendChild(emptyCard(inboxFollowUpCount || inboxFollowUps({ skipped: true })));
      }
    } else {
      var byBand = {};
      var order = [];
      var shown = showAllNeeds ? model.items : model.items.slice(0, MAX_ITEMS);
      for (var i = 0; i < shown.length; i++) {
        var it = shown[i];
        if (!byBand[it.reason]) {
          byBand[it.reason] = [];
          order.push(it.reason);
        }
        byBand[it.reason].push(it);
      }
      for (var b = 0; b < order.length; b++) {
        region.appendChild(bandSection(order[b], byBand[order[b]]));
      }
      if (model.items.length > MAX_ITEMS) region.appendChild(moreButton(model.items.length));
    }
    if (inboxFollowUpCount && size) region.appendChild(readyPointer(inboxFollowUpCount));
    /* Section contract (W2 3.3): the count is every card this section owns,
       not only the ones drawn, so a number elsewhere can point here. */
    region.setAttribute("data-morning-section", "needs");
    region.setAttribute("aria-labelledby", "jb-view-today-title");
    region.setAttribute("data-morning-state", state);
    region.setAttribute("data-morning-count", String(model.items.length));

    bindRegion(region);
    if (focusSel) {
      var next = region.querySelector(focusSel);
      if (next && typeof next.focus === "function") next.focus();
    }
  }

  /** Open the dossier. The chrome's view switch moves focus to the dossier
   *  heading (C18); without it, fall back to scrolling there. Used only when
   *  nothing claimed the jb:role:open intent. */
  function openRoleFallback(jobKey) {
    var flowing = root.JobBoredFlowing && root.JobBoredFlowing.openRole;
    if (flowing && typeof flowing.set === "function") flowing.set(String(jobKey));
    var views = root.JobBoredFlowing && root.JobBoredFlowing.views;
    if (views && typeof views.show === "function") return;
    var roleRegion = document.querySelector('[data-region="role"]');
    if (!roleRegion || !roleRegion.scrollIntoView) return;
    var reduce = root.matchMedia && root.matchMedia("(prefers-reduced-motion: reduce)").matches;
    try {
      roleRegion.scrollIntoView({ behavior: reduce ? "auto" : "smooth", block: "start" });
    } catch (_) {
      roleRegion.scrollIntoView();
    }
  }

  /** Dispatch one intent, once. The event bubbles from document to window,
   *  so window listeners (the flowing-writes bridge) and document listeners
   *  both see it — dispatching on both fired every write twice (TR-12).
   *  Returns true when a handler claimed it. */
  function dispatchIntent(name, detail) {
    try {
      var ev = new CustomEvent(name, {
        detail: detail,
        bubbles: true,
        cancelable: true,
      });
      return document.dispatchEvent(ev) === false;
    } catch (_) {
      return false;
    }
  }

  /** The bridge resolves "0" but drops a numeric 0 (`!jobKey`), so every
   *  write carries the key as a string. */
  function withStringKey(detail) {
    var out = {};
    for (var k in detail) {
      if (Object.prototype.hasOwnProperty.call(detail, k)) out[k] = detail[k];
    }
    if (out.jobKey != null) out.jobKey = String(out.jobKey);
    return out;
  }

  function writer() {
    var sw = root.JobBoredApp && root.JobBoredApp.sheetsWrite;
    return sw && typeof sw.jobRefAt === "function" && typeof sw.indexOfJobRef === "function" ? sw : null;
  }

  function loadedRows() {
    var api = root.JobBored;
    try { return (api && typeof api.getPipelineJobs === "function" && api.getPipelineJobs()) || []; } catch (_) { return []; }
  }

  function captureRefs(items) {
    drawnItems = items;
    var sw = writer();
    var rows = loadedRows();
    var refs = Object.create(null);
    var jobs = Object.create(null);
    for (var i = 0; i < items.length; i++) {
      var k = String(items[i].jobKey);
      jobs[k] = rows[Number(k)] || null;
      if (!sw) continue;
      try { refs[k] = sw.jobRefAt(Number(k)) || null; } catch (_) { refs[k] = null; }
    }
    drawnRefs = refs;
    drawnJobs = jobs;
  }

  /** Where a ref's role sits now, or null when it is gone. */
  function indexOfRef(ref) {
    var sw = writer();
    if (!ref || !sw) return null;
    var at = -1;
    try { at = sw.indexOfJobRef(ref); } catch (_) { at = -1; }
    return Number.isInteger(at) && at >= 0 ? String(at) : null;
  }

  /** The role a button drawn at `key` acts on: { key, ref } where it sits
   *  now, or null when the drawn role no longer resolves to one row.
   *  Without a writer there is no ref and the drawn key stands. */
  function targetOf(key) {
    var k = String(key);
    var ref = drawnRefs[k] || null;
    if (ref) {
      var live = indexOfRef(ref);
      return live == null ? null : { key: live, ref: ref };
    }
    /* No ref (no writer, or a row the Sheet has not numbered yet): the very
       row object drawn, wherever it sits now. */
    var job = drawnJobs[k];
    if (!job) return { key: k, ref: null };
    var at = loadedRows().indexOf(job);
    return at < 0 ? null : { key: String(at), ref: null };
  }

  function rowIndexOf(entry) {
    if (entry.ref) return indexOfRef(entry.ref);
    if (!entry.job) return entry.key;
    var at = loadedRows().indexOf(entry.job);
    return at < 0 ? null : String(at);
  }

  function isRowPending(key) {
    for (var i = 0; i < pending.length; i++) if (rowIndexOf(pending[i]) === key) return true;
    return false;
  }

  function markPending(target, writes) {
    var entry = { key: target.key, ref: target.ref, job: loadedRows()[Number(target.key)] || null, ops: Object.create(null) };
    for (var i = 0; i < writes.length; i++) {
      var d = writes[i].detail;
      if (writes[i].event !== "jb:role:writeback" || !d || !d.opId) continue;
      if (!d.field && d.fields && typeof d.fields === "object") {
        /* One verified save of several cells answers once per cell, each
           with this op's id: the op stays open until every cell has. */
        var values = Object.create(null);
        var left = Object.create(null);
        for (var f in d.fields) {
          if (!Object.prototype.hasOwnProperty.call(d.fields, f) || !MULTI_FIELD_KINDS[f]) continue;
          left[f] = true;
          if (KIND_TO_FIELD[f]) values[f] = fieldValue(f, d.fields[f]);
        }
        if (Object.keys(left).length) entry.ops[d.opId] = { values: values, left: left };
        continue;
      }
      entry.ops[d.opId] = { field: d.field, value: KIND_TO_FIELD[d.field] ? fieldValue(d.field, d.value) : null };
    }
    if (Object.keys(entry.ops).length) pending.push(entry);
  }

  /* The drawn action, pointed at the role where it sits now and carrying
     its ref (flowing-writes.js writes through detail.jobRef, not the index). */
  function aimed(write, target) {
    var detail = withStringKey(write.detail || {});
    if (detail.jobKey != null) detail.jobKey = target.key;
    if (target.ref) detail.jobRef = target.ref;
    return { event: write.event, detail: detail };
  }

  function runWrites(target, writes) {
    var out = writes.map(function (w) {
      var a = aimed(w, target);
      /* Made at the click; the writer echoes it on the answer. */
      if (a.event === "jb:role:writeback") a.detail.opId = newOpId();
      return a;
    });
    markPending(target, out);
    scheduleRender();
    for (var i = 0; i < out.length; i++) {
      dispatchIntent(out[i].event, out[i].detail);
    }
  }

  function runAction(item, action, target) {
    if (action.event === "jb:role:writeback") {
      runWrites(target, [{ event: action.event, detail: action.detail }].concat(action.also || []));
      return;
    }
    var detail = aimed(action, target).detail;
    var writer = root.JobBoredApp?.sheetsWrite;
    if (action.event === "jb:role:open" && detail.jobRef && writer?.indexOfJobRef) {
      var key = writer.indexOfJobRef(detail.jobRef);
      if (key < 0) return;
      detail.jobKey = String(key);
    }
    var claimed = dispatchIntent(action.event, detail);
    // jb:role:open is this surface's own intent and has no handler yet; the
    // other intents ride existing bridges (flowing-writes.js).
    if (!claimed && action.event === "jb:role:open") {
      openRoleFallback(detail.jobKey);
    }
  }

  function downloadIcs(item, action) {
    var api = data();
    if (!api || typeof api.buildIcs !== "function") return;
    var summary = item.reason === "offer" ? "Decide on the offer"
      : item.reason === "prep" ? item.stageLabel
      : "Follow up";
    var text = api.buildIcs({
      date: action.date,
      title: item.title,
      company: item.company,
      jobKey: item.jobKey,
      summary: summary,
      description: item.headline + ". " + item.detail + ".",
    });
    if (!text || typeof Blob !== "function" || !root.URL || typeof root.URL.createObjectURL !== "function") return;
    var blob = new Blob([text], { type: "text/calendar;charset=utf-8" });
    var href = root.URL.createObjectURL(blob);
    var a = document.createElement("a");
    a.href = href;
    a.download = "jobbored-" + String(item.company || "role").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") + ".ics";
    a.style.display = "none";
    document.body.appendChild(a);
    a.click();
    setTimeout(function () {
      if (a.parentNode) a.parentNode.removeChild(a);
      root.URL.revokeObjectURL(href);
    }, 0);
  }

  /* The item a button was drawn for, from the last render's model: built
     again at click time it would read the index again, and a reorder since
     the draw would hand the tap to the role now sitting there (Sol B3).
     Searches the full needs list: a row past "Show more" is still actionable. */
  function findItem(key) {
    var items = drawnItems;
    if (!items) {
      var api = data();
      if (!api) return null;
      items = needsModel(api).items;
    }
    for (var i = 0; i < items.length; i++) {
      if (String(items[i].jobKey) === String(key)) return items[i];
    }
    return null;
  }

  function findAction(item, id) {
    if (item.action && item.action.id === id) return item.action;
    var more = item.more || [];
    for (var i = 0; i < more.length; i++) if (more[i].id === id) return more[i];
    return null;
  }

  function addDaysIso(days) {
    var d = new Date();
    d.setHours(0, 0, 0, 0);
    d.setDate(d.getDate() + days);
    var m = d.getMonth() + 1;
    var day = d.getDate();
    return d.getFullYear() + "-" + (m < 10 ? "0" : "") + m + "-" + (day < 10 ? "0" : "") + day;
  }

  function snoozeTo(key, isoDate) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(isoDate || ""))) return;
    var target = targetOf(key);
    if (!target || isRowPending(target.key)) {
      scheduleRender();
      return;
    }
    runWrites(target, [{ event: "jb:role:writeback", detail: { jobKey: target.key, field: "followupAt", value: isoDate } }]);
  }

  function runEmptyAction(id) {
    var add = addJobApi();
    if (id === "url" && add && typeof add.openUrl === "function") return add.openUrl();
    if (id === "manual" && add && typeof add.openManual === "function") return add.openManual();
    if (id === "discovery" && add && typeof add.runDiscovery === "function") return add.runDiscovery();
    // No chrome in the page (tests, legacy view): reach the controls directly.
    if (id === "discovery") {
      var d = document.getElementById("discoveryBtn");
      if (d && typeof d.click === "function") d.click();
      return;
    }
    var btn = document.querySelector('[data-region="pipeline"] [data-action="add-job-url"]');
    if (btn && typeof btn.click === "function") btn.click();
  }

  function bindRegion(region) {
    if (region.__todayBound) return;
    region.__todayBound = true;
    region.addEventListener("click", function (e) {
      var t = e.target;
      if (!t || !t.closest) return;
      var empty = t.closest("[data-today-empty]");
      if (empty) {
        e.preventDefault();
        runEmptyAction(empty.getAttribute("data-today-empty"));
        return;
      }
      var more = t.closest('[data-morning-more="needs"]');
      if (more) {
        e.preventDefault();
        showAllNeeds = !showAllNeeds;
        render();
        return;
      }
      var preset = t.closest("[data-today-snooze]");
      if (preset) {
        e.preventDefault();
        snoozeTo(preset.getAttribute("data-today-key"), addDaysIso(Number(preset.getAttribute("data-today-snooze"))));
        return;
      }
      var btn = t.closest("[data-today-action]");
      if (!btn) return;
      e.preventDefault();
      var key = btn.getAttribute("data-today-key");
      var id = btn.getAttribute("data-today-action");
      if (id === "snooze") {
        var panelId = btn.getAttribute("aria-controls");
        var panel = panelId && document.getElementById(panelId);
        var open = btn.getAttribute("aria-expanded") === "true";
        btn.setAttribute("aria-expanded", open ? "false" : "true");
        if (panel) {
          if (open) panel.setAttribute("hidden", "hidden");
          else panel.removeAttribute("hidden");
        }
        return;
      }
      var item = findItem(key);
      if (!item) return;
      var action = findAction(item, id);
      if (!action) return;
      if (action.kind === "ics") {
        downloadIcs(item, action);
        return;
      }
      var target = targetOf(key);
      if (!target) {
        /* The drawn role left the Pipeline: refuse, and repaint without it. */
        scheduleRender();
        return;
      }
      if (isRowPending(target.key)) return; // one write at a time per role
      runAction(item, action, target);
    });
    region.addEventListener("change", function (e) {
      var t = e.target;
      if (!t || !t.getAttribute) return;
      var key = t.getAttribute("data-today-snooze-date");
      if (key == null) return;
      snoozeTo(key, t.value);
    });
  }

  /* An answer names the operation it belongs to. One whose id this page
     never sent (another surface's write, or none at all) is not Today's. */
  function entryFor(d) {
    var id = d && d.opId != null ? String(d.opId) : "";
    if (!id) return null;
    for (var i = 0; i < pending.length; i++) {
      if (Object.prototype.hasOwnProperty.call(pending[i].ops, id)) return pending[i];
    }
    return null;
  }

  /* One write of a tap answered: the tap stays saving until all of them
     have, so its card is not handed back with a write still in flight. */
  function settleOp(entry, id, kind) {
    var op = entry.ops[id];
    var answered = op;
    if (op.left) {
      /* A several-cell save: settle only the cell this answer names. */
      if (kind == null || !op.left[kind]) return null;
      delete op.left[kind];
      answered = { field: kind, value: Object.prototype.hasOwnProperty.call(op.values, kind) ? op.values[kind] : null };
      if (Object.keys(op.left).length) return answered;
    }
    delete entry.ops[id];
    if (!Object.keys(entry.ops).length) pending = pending.filter(function (p) { return p !== entry; });
    return answered;
  }

  /* A write Today started landed: set the role's local row to what the
     Sheet now holds, found through its ref wherever it sits now, so the
     item re-ranks without waiting for the next full load. */
  function onWriteSucceeded(e) {
    var d = (e && e.detail) || {};
    var entry = entryFor(d);
    if (entry) {
      var op = settleOp(entry, String(d.opId), d.kind);
      var at = rowIndexOf(entry);
      var row = op && at != null ? loadedRows()[Number(at)] : null;
      if (row && op.value != null && KIND_TO_FIELD[op.field]) row[KIND_TO_FIELD[op.field]] = op.value;
    }
    scheduleRender();
  }

  /* A failed write leaves the row as the Sheet still holds it; any other
     write of the same tap that lands still applies. */
  function onWriteFailed(e) {
    var d = (e && e.detail) || {};
    var entry = entryFor(d);
    if (entry) settleOp(entry, String(d.opId), d.kind);
    scheduleRender();
  }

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

  /* Re-render triggers are all state signals, never DOM mutations: this
     surface reads window.JobBored.getPipelineJobs(), so it has no reason to
     watch #jobCards the way dawn.js and pipeline.js must. */
  function wireLive() {
    if (bound) return;
    bound = true;
    document.addEventListener("jb:pipeline:rendered", scheduleRender);
    document.addEventListener("jb:pipeline:filters-changed", scheduleRender);
    document.addEventListener("jb:write:succeeded", onWriteSucceeded);
    document.addEventListener("jb:write:failed", onWriteFailed);
    /* The inbox taking or releasing a role changes which section owns it. */
    document.addEventListener("jb:inbox:changed", scheduleRender);
    scheduleRender();
  }

  /* jb:data:* is SHEETS' load contract (spec §1b.10): loading {generation},
     loaded {generation, rowCount}, failed {generation, status, message};
     jb:data:load-failed is today's name for failed. Before the first signal
     the surface keeps its old behaviour; once it arrives, an empty queue is
     only called empty after the data actually loaded. Bound at load, not in
     wireLive: the first read can start before body.jb-v2, and a lost
     loading signal shows a returning user the first-run card. An event
     from a generation older than the newest seen is stale (B2). */
  var dataGeneration = null;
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

  /* PIPE-01a: body.jb-v2 is added on DOMContentLoaded, after deferred scripts
     run, so the flag must be observed rather than sampled once. Attribute
     only — never the subtree. */
  function observeBodyClass() {
    if (bodyObserver || !document.body) return;
    bodyObserver = new MutationObserver(function () {
      if (!shouldRun()) {
        render(); // render() empties the region when the flag is off
        return;
      }
      if (wiredLive) scheduleRender();
      else {
        wiredLive = true;
        wireLive();
      }
    });
    bodyObserver.observe(document.body, { attributes: true, attributeFilter: ["class"] });
  }

  function init() {
    root.JobBoredToday = root.JobBoredToday || {};
    root.JobBoredToday.scheduleRender = scheduleRender;
    observeBodyClass();
    if (!shouldRun()) return;
    wiredLive = true;
    wireLive();
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init, { once: true });
  } else {
    init();
  }
})(typeof window !== "undefined" ? window : globalThis);
