/* ============================================================
   dawn.js — JobBored v2 Daily Brief renderer (Dawn / Phase 3)
   ------------------------------------------------------------
   Renders the v2 Daily Brief into <section data-region="dawn">.
   Read-only consumer of legacy DOM via dawn-data.js.

   Activates only when document.body has class "jb-v2".
   Does NOT mutate any DOM outside region:dawn.
   Does NOT introduce new fetches.
   Re-renders idempotently. Uses requestIdleCallback (rAF fallback).
   Activity-feed clicks open the Case through JobBoredFlowing.openRole
   (data-stable-key is the row index), so the openJobDetail() /
   expandedJobKeys contract is unchanged. It reads no legacy .kanban-card
   DOM (DS-08).
   ============================================================ */

(function (root) {
  "use strict";

  var REGION_SELECTOR = '[data-region="dawn"]';

  var ric =
    typeof root.requestIdleCallback === "function"
      ? root.requestIdleCallback.bind(root)
      : function (cb) {
          return root.requestAnimationFrame
            ? root.requestAnimationFrame(function () { cb({ didTimeout: false, timeRemaining: function () { return 0; } }); })
            : setTimeout(cb, 16);
        };

  function escapeHtml(s) {
    if (s == null) return "";
    return String(s)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function leadFactsHtml(facts) {
    return (facts || []).map(function (f) {
      var toneClass = f.tone === "mint"
        ? " brief-lead__fact-value--mint"
        : f.tone === "amber"
          ? " brief-lead__fact-value--amber"
          : f.tone === "fit-high" || f.tone === "fit-mid" || f.tone === "fit-low"
            ? " brief-lead__fact-value--" + f.tone
            : "";
      return [
        '<div class="brief-lead__fact">',
        '  <div class="brief-lead__fact-label">', escapeHtml(f.label || ""), '</div>',
        '  <div class="brief-lead__fact-value', toneClass, '">', escapeHtml(f.value || ""), '</div>',
        '</div>',
      ].join("");
    }).join("");
  }

  /** Inline "x-in-circle" icon used by the icon-only Mark Expired button.
   *  Drawn at the parent's currentColor so hover/focus colour rules work. */
  var MARK_EXPIRED_ICON_SVG =
    '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" focusable="false">' +
    '<circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" stroke-width="1.6"/>' +
    '<path d="M8.5 8.5 L15.5 15.5 M15.5 8.5 L8.5 15.5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/>' +
    '</svg>';

  /** Per lead-card actions. One solid primary (Open dossier) per group, per
   *  the repaint contract; Draft cover letter is its secondary. Since W2-S2
   *  the fresh card is the only home-page card for an untouched role, so it
   *  also carries the two one-tap moves Today's "Worth a look" row had:
   *  Start researching (New roles only; safe default S-7) and Pass. Both
   *  are stage moves on the bus with the job ref captured at render, never
   *  a direct write. Mark expired stays the icon-only affordance. */
  function leadCardActionsHtml(lead) {
    var key = escapeHtml(lead.key || "");
    var busy = leadPending[leadIdOf(lead.key)] || null;
    function move(action, label, cls) {
      var saving = busy && busy.action === action;
      return '  <button type="button" class="' + cls + '" data-lead-action="' + action + '" data-key="' + key + '"' +
        (busy ? ' disabled' : '') + (saving ? ' aria-busy="true"' : '') + '>' + (saving ? 'Saving…' : label) + '</button>';
    }
    return [
      '<div class="brief-lead__actions-primary">',
      '  <button type="button" class="brief-btn brief-btn--primary" data-lead-action="open-dossier" data-key="', key, '">Open dossier</button>',
      '  <button type="button" class="brief-btn" data-lead-action="draft-cover" data-key="', key, '">Draft cover letter</button>',
      lead.stage === "new" ? move("start-research", "Start researching", "brief-btn") : '',
      move("pass", "Pass", "brief-btn brief-btn--quiet"),
      '</div>',
      '<button type="button" class="brief-lead__mark-expired" data-lead-action="mark-expired" data-key="', key, '" aria-label="Mark expired" title="Mark expired">',
      MARK_EXPIRED_ICON_SVG,
      '</button>',
    ].join("");
  }

  /** Underline the trailing keyword of the role title so the mint
   *  underline-swipe sits behind something readable. Picks the last
   *  word that's at least 4 chars; falls back to the whole string. */
  function headlineWithUnderlineHtml(title) {
    var raw = String(title || "Untitled role");
    var safe = escapeHtml(raw);
    var m = raw.match(/^(.*?)(\S{4,})\s*$/);
    if (!m) return safe;
    return escapeHtml(m[1]) + '<span class="underline">' + escapeHtml(m[2]) + '</span>';
  }

  function freshChipHtml(f) {
    if (!f || !f.chip) return "";
    return '<span class="brief-fresh brief-fresh--' + escapeHtml(f.bucket) + '">' +
      escapeHtml(f.chip) + ' · ' + escapeHtml(f.label) + '</span>';
  }

  function leadCardHtml(lead) {
    var fit = Number.isFinite(lead.fitScore) ? lead.fitScore : null;
    /* Sticker (top-right of the lead card) replaces the old flat
       FIT pill — the score is now stamped onto the yellow paper
       sticker per the brief-mockup.html spec. */
    var sticker = fit != null
      ? '<div class="brief-lead__sticker" aria-hidden="true"><span class="brief-lead__sticker-num">' + fit + '</span><span class="brief-lead__sticker-suffix">/10</span></div>'
      : '';
    var leadKey = escapeHtml(lead.key || "");
    var err = leadErrors[leadIdOf(lead.key)];
    return [
      '<article class="brief-card brief-lead" data-lead-key="', leadKey, '"',
      ' data-morning-card data-morning-owner="fresh" data-morning-role="', leadKey, '"',
      leadPending[leadIdOf(lead.key)] ? ' aria-busy="true"' : '', '>',
      sticker,
      '  <div class="brief-lead__head">',
      '    <div class="brief-lead__eyebrow">', escapeHtml(lead.company || ""), '</div>',
      freshChipHtml(lead.freshness),
      '  </div>',
      /* h3: the section's own title is the h2 above it (W2 3.12, no level
         skipped and no role headline posing as a section). */
      '  <h3 class="brief-lead__headline">', headlineWithUnderlineHtml(lead.title || "Untitled role"), '</h3>',
      '  <div class="brief-lead__facts">', leadFactsHtml(lead.facts), '</div>',
      '  <div class="brief-lead__actions">', leadCardActionsHtml(lead), '</div>',
      err ? '  <p class="brief-lead__status">' + escapeHtml(err) + '</p>' : '',
      '</article>',
    ].join("");
  }

  /** A one-line "next-up" teaser for a lead — used in the queue
   *  list under the active card so the lead column has body and
   *  the user can see what's coming. Clicking a queue row advances
   *  the stepper to that index. */
  function leadQueueRowHtml(lead, idx) {
    var fit = Number.isFinite(lead.fitScore) ? lead.fitScore : null;
    /* A mini fit ring (UX Today take A), its number the Sheet's score. */
    var ten = fit != null ? Math.round(fit > 10 ? fit / 10 : fit) : null;
    var fitBadge = fit != null
      ? '<span class="brief-leads-queue__fit"><jb-fit-ring percent="' + Math.max(0, Math.min(100, ten * 10)) + '" size="sm" label="' + ten + '" aria-hidden="true"></jb-fit-ring><span class="brief-sr"> fit ' + fit + '/10</span></span>'
      : '<span class="brief-leads-queue__fit brief-leads-queue__fit--empty">—</span>';
    return [
      '<button type="button" class="brief-leads-queue__row" data-leads-jump="', idx, '">',
      '  <span class="brief-leads-queue__ord">', String(idx + 1).padStart(2, "0"), '</span>',
      '  <span class="brief-leads-queue__title">',
      '    <span class="brief-leads-queue__company">', escapeHtml(lead.company || "Unknown company"), '</span>',
      '    <span class="brief-leads-queue__role">', escapeHtml(lead.title || "Untitled role"), '</span>',
      '  </span>',
      '  ', fitBadge,
      '</button>',
    ].join("");
  }

  /** Single-card stepper. All ranked leads are rendered; only the active
   *  one is visible (display rule in CSS via `[data-stepper-active]`).
   *  A unified nav pill (‹ · "N of M" · ›) groups the chevrons + counter.
   *  Below the active card, an "Up next" queue lists the remaining ranked
   *  leads so the left column has body and users can jump directly. */
  /* jb:data:* (lane F), the same contract Today reads. "unknown" until the
     first signal, when the Brief behaves as it always did; after it, the
     empty-leads card only says "no active roles" once the data loaded. */
  var dataState = "unknown";

  /* R5: the per-company cap applies to triage leads only (New and
     Researching); a later stage is a commitment and always shows. The
     "+N hidden" note is a Show all / Show fewer toggle. */
  var CAPPED_LEAD_STAGES = { "new": true, "researching": true };
  var leadsShowAll = false;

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

  /* W2 3.3: every section root names itself, its state and how many cards
     it owns in total (not only the ones drawn). */
  function sectionAttrs(id, state, count) {
    return ' data-morning-section="' + id + '" data-morning-state="' + state + '"' +
      (count == null ? '' : ' data-morning-count="' + escapeHtml(String(count)) + '"') +
      ' aria-labelledby="morning-section-' + id + '-title"';
  }

  /* Each section is named by its own h2, which is also where a jump from
     the morning head lands (focusable, never a tab stop). */
  function sectionTitleAttrs(id, cls) {
    return ' class="' + cls + ' morning-section__title" id="morning-section-' + id + '-title" tabindex="-1"';
  }

  var FRESH_TITLE = 'Apply while it\u2019s fresh';
  /* UX Today take A: one "This week" tile holds the goals and the week's
     found and applied counts (jb-recap.js draws those into its host here). */
  var WEEK_TITLE = 'This week';

  /* Pass and Start researching, keyed by the role (refId of its job ref),
     never by its index: { action, sentKey, ref, opId } while the stage move
     is in flight; that role's card is busy and offers nothing else. Rows can
     reorder before the move settles, and an index would then mark another
     role busy for good (Sol B4). The answer finds its move by the operation
     id made at the click, which the writer echoes (Sol round 2, B4). The
     last failure, same key. */
  var leadPending = Object.create(null);
  var leadOpSeq = 0;
  var leadErrors = Object.create(null);
  var leadRefs = Object.create(null);    // lead key -> job ref captured at render
  function leadIdOf(key) { return refId(leadRefs[String(key)], key); }
  var leadStages = Object.create(null);  // lead key -> stage when drawn
  var LEAD_MOVES = {
    "start-research": { toStage: "researching", status: "Researching" },
    "pass": { toStage: "passed", status: "Passed" },
  };

  function leadsStatusHtml(line, hint, state) {
    return [
      '<section class="brief-leads-section brief-leads-section--empty"', sectionAttrs("fresh", state, 0), '>',
      '  <h2', sectionTitleAttrs("fresh", "brief-leads-title"), '>', FRESH_TITLE, '</h2>',
      '  <p class="brief-leads-empty" aria-live="polite">', escapeHtml(line), '</p>',
      hint ? '  <p class="brief-leads-empty__hint">' + escapeHtml(hint) + '</p>' : '',
      '</section>',
    ].join("");
  }

  function leadsStepperHtml(leads, total) {
    var owned = Number.isFinite(total) ? total : leads.length;
    if (!leads.length && dataState === "loading") {
      return leadsStatusHtml("Loading your pipeline…", null, "loading");
    }
    if (!leads.length && dataState === "failed" && !pipelineSize()) {
      return leadsStatusHtml(
        "Your pipeline didn't load.",
        "An empty Brief here is not a sign that nothing is waiting. Retry from the banner above.",
        "failed"
      );
    }
    if (!leads.length) {
      return [
        '<section class="brief-leads-section brief-leads-section--empty"', sectionAttrs("fresh", "empty", 0), '>',
        '  <h2', sectionTitleAttrs("fresh", "brief-leads-title"), '>', FRESH_TITLE, '</h2>',
        '  <p class="brief-leads-empty">No untouched roles waiting. Everything new has been triaged.</p>',
        '  <div class="brief-leads-empty__acts">',
        '    <button type="button" class="brief-btn brief-btn--primary" data-brief-empty="url">Add a job from a link</button>',
        '    <button type="button" class="brief-btn" data-brief-empty="discovery">Run discovery</button>',
        '  </div>',
        '</section>',
      ].join("");
    }
    // Apply the per-company cap to triage leads so the carousel doesn't show
    // 25 Figma roles in a row. Survivors are top-3 per company by fit; the
    // rest are summarized in a toggle under the queue.
    var cap = window.JobBoredCompanyCap;
    var displayLeads = leads;
    var hiddenSummary = [];
    if (cap && typeof cap.capCardsByFit === "function") {
      var triage = leads.filter(function (lead) { return CAPPED_LEAD_STAGES[lead.stage] === true; });
      var keptTriage = cap.capCardsByFit(triage);
      hiddenSummary = cap.summarizeHidden(triage, keptTriage);
      if (!leadsShowAll && hiddenSummary.length) {
        displayLeads = leads.filter(function (lead) {
          return CAPPED_LEAD_STAGES[lead.stage] !== true || keptTriage.indexOf(lead) !== -1;
        });
      }
    }
    var counterLabel = '1 of ' + displayLeads.length;
    var cards = displayLeads.map(function (lead, idx) {
      var card = leadCardHtml(lead);
      return card.replace(
        '<article class="brief-card brief-lead"',
        '<article class="brief-card brief-lead" data-stepper-active="' + (idx === 0 ? 'true' : 'false') + '" data-stepper-index="' + idx + '"',
      );
    }).join("");

    // Show all leads in the queue (active row dims via CSS).
    var queueRows = displayLeads.map(leadQueueRowHtml).join("");
    var hiddenHtml = hiddenSummary.length
      ? '<button type="button" class="brief-leads-hidden" data-leads-show-all aria-expanded="' + (leadsShowAll ? 'true' : 'false') + '"'
        + ' title="Up to 3 New or Researching roles per company lead here, so one company can’t dominate the lead list.">'
        + (leadsShowAll
          ? 'Show fewer'
          : 'Show all (' + hiddenSummary.map(function (h) { return '+' + h.hidden + ' from ' + escapeHtml(h.company); }).join(' · ') + ' hidden)')
        + '</button>'
      : '';

    /* The carousel draws the top five; the rest of the fresh roles are one
       click away, so the count above never points at cards nobody can reach. */
    var seeAll = owned > leads.length
      ? '<button type="button" class="morning-more jb-btn jb-btn--ghost" data-morning-more="fresh">See all ' + owned + ' in Leads</button>'
      : '';
    return [
      '<section class="brief-leads-section"', sectionAttrs("fresh", "ready", owned), ' data-leads-stepper aria-roledescription="carousel" tabindex="0">',
      '  <div class="brief-leads-head">',
      '    <h2', sectionTitleAttrs("fresh", "brief-leads-title"), '>', FRESH_TITLE, ' <span class="brief-leads-title__after">— freshest first, best fit within each</span></h2>',
      '    <div class="brief-leads-nav" role="group" aria-label="Step through leads">',
      '      <button type="button" class="brief-leads-nav__btn brief-leads-nav__btn--prev" data-leads-step="prev" aria-label="Previous lead">‹</button>',
      '      <span class="brief-leads-nav__counter" data-leads-counter aria-live="polite">', counterLabel, '</span>',
      '      <button type="button" class="brief-leads-nav__btn brief-leads-nav__btn--next" data-leads-step="next" aria-label="Next lead">›</button>',
      '    </div>',
      '  </div>',
      '  <div class="brief-leads-stage" data-leads-stage>',
      cards,
      '  </div>',
      displayLeads.length > 1
        ? [
            '<div class="brief-leads-queue" data-leads-queue>',
            '  <div class="brief-leads-queue__eyebrow">Up next · ranked queue</div>',
            queueRows,
            '</div>',
          ].join("")
        : "",
      hiddenHtml,
      seeAll,
      '</section>',
    ].join("");
  }

  /* ---------------- BRIEF-MOVES sections ---------------- */

  var SEEN_KEY = "jb-brief-seen";
  var GOALS_KEY = "jb-brief-goals";
  var SEEN_MAX_ROWS = 3000;

  function storageGet(key) {
    try { return root.localStorage ? root.localStorage.getItem(key) : null; } catch (_) { return null; }
  }
  function storageSet(key, value) {
    try { if (root.localStorage) root.localStorage.setItem(key, value); } catch (_) {}
  }

  /* The recap compares against what the PREVIOUS visit saw. Read that
     snapshot once per page load; save a new one only after a successful
     Sheet read, so a failed load never advances the baseline. */
  var sessionSeen;
  /* Armed by each jb:data:loaded and spent by the first render after it, so
     only a fresh Sheet read becomes a baseline; sign-out disarms it. */
  var saveArmed = false;
  function seenForSession() {
    if (sessionSeen !== undefined) return sessionSeen;
    try {
      var parsed = JSON.parse(storageGet(SEEN_KEY) || "null");
      sessionSeen = parsed && parsed.v === 2 && parsed.rows && Number.isFinite(parsed.at) ? parsed : null;
    } catch (_) {
      sessionSeen = null;
    }
    return sessionSeen;
  }

  function saveSeen(snapshot) {
    if (!snapshot || !snapshot.rows) return;
    if (Object.keys(snapshot.rows).length > SEEN_MAX_ROWS) return;
    storageSet(SEEN_KEY, JSON.stringify(snapshot));
  }

  function readGoals() {
    try { return JSON.parse(storageGet(GOALS_KEY) || "null"); } catch (_) { return null; }
  }

  /* Reads the stored goals first, so two clicks before the next render
     both count. */
  function stepGoal(which, delta) {
    var vm = root.JobBoredDawn && root.JobBoredDawn._lastVM;
    var current = readGoals() || (vm && vm.momentum && vm.momentum.goals) || {};
    var next = {
      applied: Number(current.applied) || 5,
      followUps: Number(current.followUps) || 3,
    };
    if (!Object.prototype.hasOwnProperty.call(next, which)) return;
    next[which] = Math.max(1, Math.min(50, next[which] + delta));
    storageSet(GOALS_KEY, JSON.stringify(next));
  }

  function openRole(key) {
    if (!key) return;
    dispatchLeadAction("open-dossier", key);
  }

  /** The ref captured when the card holding `key` was drawn (a lead or a
   *  let-go row), or null when the page has no writer to take one. */
  function drawnRef(key) {
    var k = String(key);
    return leadRefs[k] || rowRefs[k] || null;
  }

  function loadedRows() {
    var api = root.JobBored;
    try { return (api && typeof api.getPipelineJobs === "function" && api.getPipelineJobs()) || []; } catch (_) { return []; }
  }

  /** Where the role drawn at `key` sits now (Sol B2): its captured ref
   *  resolved against the rows loaded now, null when it no longer resolves
   *  to one row. Without a writer there is no ref, and the key stands. */
  function liveKey(key) {
    var ref = drawnRef(key);
    if (ref) return keyOfRef(ref, String(key));
    /* No ref (no writer, or a row the Sheet has not numbered yet): the very
       row object drawn, wherever it sits now. */
    var job = drawnJobs[String(key)];
    if (!job) return String(key);
    var at = loadedRows().indexOf(job);
    return at < 0 ? null : String(at);
  }

  /* Row identity that survives a refresh: pipeline position is not one
     (rows move when the Sheet changes), so writes that settle later find
     their row again through sheets-writeback's job refs. */
  function sheetsWrite() {
    var app = root.JobBoredApp;
    return (app && app.sheetsWrite) || null;
  }
  function refAt(key) {
    var sw = sheetsWrite();
    if (!sw || typeof sw.jobRefAt !== "function") return null;
    try { return sw.jobRefAt(Number(key)) || null; } catch (_) { return null; }
  }
  function keyOfRef(ref, fallback) {
    var sw = sheetsWrite();
    if (!ref || !sw || typeof sw.indexOfJobRef !== "function") return fallback;
    var idx = sw.indexOfJobRef(ref);
    return idx === -1 ? null : String(idx);
  }

  function isoDayFromNow(days) {
    var d = new Date();
    d.setDate(d.getDate() + days);
    var pad = function (n) { return String(n).padStart(2, "0"); };
    return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate());
  }

  function momentumHtml(m) {
    if (!m) return "";
    /* The repaint's recap card below the Brief is titled "Your week"; this
       card holds the owner's weekly goals, so its name says so. */
    var head = '  <h2' + sectionTitleAttrs("week", "brief-stats-card__eyebrow") + '>' + WEEK_TITLE + '</h2>';
    /* No measured zeroes before the pipeline has loaded. */
    if (dataState === "loading" || (dataState === "failed" && !pipelineSize())) {
      return [
        '<div class="brief-card brief-momentum-card"', sectionAttrs("week", dataState === "loading" ? "loading" : "failed"), '>', head,
        '  <p class="brief-momentum__msg">', dataState === "loading" ? "Counting your week once the pipeline loads." : "Your week can't be counted until the pipeline loads.", '</p>',
        '</div>',
      ].join("");
    }
    var rows = (m.items || []).map(function (it) {
      var pct = Math.max(0, Math.min(100, Math.round((it.done / Math.max(1, it.goal)) * 100)));
      var met = it.done >= it.goal;
      var vs = it.lastWeek != null && (it.lastWeek > 0 || it.done > 0) ? 'last week ' + it.lastWeek : '';
      var key = escapeHtml(it.key);
      return [
        '<div class="brief-goal', met ? ' brief-goal--met' : '', '">',
        '  <div class="brief-goal__top">',
        '    <span class="brief-goal__n">', escapeHtml(String(it.done)), '<span class="brief-goal__of"> / ', escapeHtml(String(it.goal)), '</span></span>',
        '    <span class="brief-goal__step" role="group" aria-label="Weekly goal for ', escapeHtml(it.label), '">',
        '      <button type="button" class="brief-goal__btn" data-goal-id="', key, ':-1" aria-label="Lower goal">−</button>',
        '      <button type="button" class="brief-goal__btn" data-goal-id="', key, ':1" aria-label="Raise goal">+</button>',
        '    </span>',
        '  </div>',
        /* A ring now (UX Today take A); the same progressbar underneath. */
        '  <div class="brief-goal__bar brief-goal__ring" role="progressbar" aria-valuemin="0" aria-valuemax="', it.goal, '" aria-valuenow="', Math.min(it.done, it.goal), '"',
        ' aria-valuetext="', escapeHtml(it.done + " of " + it.goal), '" aria-label="', escapeHtml(it.label), '" style="--brief-goal-pct:', pct, '"><span style="width:', pct, '%"></span>',
        '<b class="brief-goal__ring-n" aria-hidden="true">', escapeHtml(String(it.done)), '<small>/', escapeHtml(String(it.goal)), '</small></b></div>',
        '  <div class="brief-goal__label">', escapeHtml(it.label), vs ? ' <span class="brief-goal__vs">· ' + escapeHtml(vs) + '</span>' : '', '</div>',
        '</div>',
      ].join("");
    }).join("");
    return [
      '<div class="brief-card brief-momentum-card"', sectionAttrs("week", rows ? "ready" : "empty"), '>', head,
      rows ? '<div class="brief-goals">' + rows + '</div>' : '',
      '  <p class="brief-momentum__msg">', escapeHtml(m.message || ""), '</p>',
      /* The week's found and applied counts and Save as picture: jb-recap.js
         draws into the first recap host, which is this one on Today. */
      '  <div class="brief-week__recap jb-host-recap" data-jb-host="recap"></div>',
      '</div>',
    ].join("");
  }

  /* ---- Read-before-write. The loaded rows can be behind the Sheet, so
     every let-go write first reads the live Pipeline tab and goes ahead
     only when exactly ONE row has the job's identity (sheets-writeback's
     jobKeyOf: link, else company + title) and that row is still in the
     state the action assumes. A wrong-row or stale write is refused with a
     reason instead of guessed. Columns: B title, C company, E link,
     M status, P follow-up date. */
  var SHEET_COL = { title: 1, company: 2, link: 4, status: 12, followUp: 15 };

  function sheetRowIdentity(cells, sw) {
    var rawLink = String(cells[SHEET_COL.link] || "").trim();
    var link = "";
    if (rawLink) {
      try {
        link = sw && typeof sw.normalizeLeadUrlClient === "function" ? sw.normalizeLeadUrlClient(rawLink) : rawLink.toLowerCase();
      } catch (_) {
        link = rawLink.toLowerCase();
      }
    }
    if (link) return "link::" + link;
    var title = String(cells[SHEET_COL.title] || "").trim().toLowerCase();
    var company = String(cells[SHEET_COL.company] || "").trim().toLowerCase();
    return title || company ? "synthetic::" + company + "::" + title : "";
  }

  function stageKeyOfStatus(status) {
    var reg = root.JobBoredStages;
    var s = String(status == null ? "" : status);
    return reg && typeof reg.toKey === "function" ? (reg.toKey(s) || "new") : (s.trim().toLowerCase().replace(/\s+/g, "-") || "new");
  }

  function stageLabelOfKey(key) {
    var reg = root.JobBoredStages;
    return reg && typeof reg.toLabel === "function" ? (reg.toLabel(key) || key) : key;
  }

  /** expect: { stage: "applied" | "passed", noFollowUp: bool }.
   *  Resolves { ok: true } or { ok: false, reason }. */
  function checkSheetRow(ref, expect) {
    var sw = sheetsWrite();
    if (!ref || !ref.key) return Promise.resolve({ ok: false, reason: "Couldn't identify the role. Use the board." });
    if (!sw || typeof sw.sheetsValuesGet !== "function") return Promise.resolve({ ok: false, reason: "Couldn't check your Sheet. Use the board." });
    return Promise.resolve()
      .then(function () { return sw.sheetsValuesGet("Pipeline!A2:P", ref.sid); })
      .then(function (res) {
        var rows = (res && res.values) || [];
        var hits = [];
        /* ref.key can be a dossier role id (manual:…); the Sheet cells carry
           the link or company + title, which the ref also holds. */
        var want = ref.link ? "link::" + ref.link
          : (ref.title || ref.company ? "synthetic::" + (ref.company || "") + "::" + (ref.title || "") : ref.key);
        rows.forEach(function (cells) {
          if (sheetRowIdentity(cells || [], sw) === want) hits.push(cells || []);
        });
        if (hits.length === 0) return { ok: false, reason: "It's no longer in your Sheet. Refresh, then try again." };
        if (hits.length > 1) return { ok: false, reason: "It's listed twice in your Sheet, so nothing changed. Use the board." };
        var cells = hits[0];
        var stage = stageKeyOfStatus(cells[SHEET_COL.status]);
        if (expect.stage && stage !== expect.stage) {
          return { ok: false, stale: true, reason: "It's " + stageLabelOfKey(stage) + " in your Sheet now, so nothing changed." };
        }
        if (expect.noFollowUp && String(cells[SHEET_COL.followUp] || "").trim()) {
          return { ok: false, stale: true, reason: "It has a follow-up date in your Sheet now, so nothing changed." };
        }
        return { ok: true };
      }, function () {
        return { ok: false, reason: "Couldn't read your Sheet. Try again." };
      });
  }

  /* ---- Let these go: every write targets a job captured AT RENDER, never a
     position read at click time. The list and these refs come from the same
     rows in the same tick (scheduleRender), so a Sheet sort or refresh
     between render and click can't retarget a button. sheets-writeback's
     guarded writes then re-check the row's identity on the Sheet itself.
     "Let it go" is the canonical Passed transition
     (pipeline-transition-adapter.js); Undo replays that transition's own
     rollback, and only while the role is still Passed. */
  var rowRefs = Object.create(null);  // rendered item key -> job ref
  var letGoShowAll = false;           // "Show N more" under Let these go
  var drawnJobs = Object.create(null); // rendered lead / let-go key -> row object
  var letGoEntries = [];              // { id, ref, company, status, planned, error }
  var waiting = Object.create(null);  // ref id -> true while a follow-up write is pending
  var waitErrors = Object.create(null);

  function refId(ref, fallback) {
    return (ref && ref.key) || ("idx:" + fallback);
  }

  function letGoAll(letGo) {
    return ((letGo && letGo.items) || []).concat((letGo && letGo.more) || []);
  }

  function captureRowRefs(vm) {
    var rows = loadedRows();
    var jobs = Object.create(null);
    letGoAll(vm && vm.letGo).concat((vm && vm.leads) || []).forEach(function (it) {
      jobs[String(it.key)] = rows[Number(it.key)] || null;
    });
    drawnJobs = jobs;
    var next = Object.create(null);
    var items = letGoAll(vm && vm.letGo);
    items.forEach(function (it) {
      if (!it.duplicate) next[String(it.key)] = refAt(it.key);
    });
    rowRefs = next;
    /* Pass and Start researching target the row the owner saw: its ref is
       taken now, when the card is drawn, not read again at click time. */
    var refs = Object.create(null);
    var stages = Object.create(null);
    ((vm && vm.leads) || []).forEach(function (lead) {
      var k = String(lead.key);
      refs[k] = refAt(lead.key);
      stages[k] = lead.stage;
    });
    leadRefs = refs;
    leadStages = stages;
  }

  function entryById(id) {
    for (var i = 0; i < letGoEntries.length; i++) {
      if (letGoEntries[i].id === id) return letGoEntries[i];
    }
    return null;
  }

  function failEntry(entry, message) {
    entry.status = "failed";
    entry.error = message;
    scheduleRender();
  }

  function startClose(entry) {
    entry.status = "saving";
    entry.error = "";
    scheduleRender();
    var adapter = root.JobBoredPipelineTransitionAdapter;
    if (!adapter || typeof adapter.move !== "function") return failEntry(entry, "Couldn't move it here. Use the board.");
    checkSheetRow(entry.ref, { stage: "applied", noFollowUp: true })
      .then(function (check) {
        if (!check.ok) return { ok: false, reason: check.reason, stale: !!check.stale };
        var cur = keyOfRef(entry.ref, null);
        if (cur == null) return { ok: false, reason: "It moved or changed in your Sheet. Refresh, then try again." };
        return adapter.move({ jobKey: String(cur), fromStage: "applied", toStage: "passed", source: "brief", announce: false });
      })
      .then(function (res) {
        if (res && res.ok && typeof res.undo === "function") {
          entry.status = "done";
          entry.planned = res;
          scheduleRender();
        } else if (res && res.ok && res.fellBack) {
          entry.status = "sent"; // the event-channel writer owns it and reports its own result
          scheduleRender();
        } else if (res && res.stale) {
          entry.status = "blocked"; // the role moved on in the Sheet: nothing to retry
          entry.error = res.reason;
          scheduleRender();
        } else {
          failEntry(entry, (res && res.reason) || "Couldn't save to the Sheet.");
        }
      }, function () {
        failEntry(entry, "Couldn't save to the Sheet.");
      });
  }

  function closeRole(itemKey, company) {
    var ref = rowRefs[String(itemKey)];
    if (!ref) return;
    var id = refId(ref, itemKey);
    var existing = entryById(id);
    if (existing && existing.status !== "failed") return;
    var entry = existing || { id: id, ref: ref, company: company || "This role", status: "saving", planned: null, error: "" };
    if (!existing) letGoEntries = [entry].concat(letGoEntries).slice(0, 5);
    startClose(entry);
  }

  /** Try again reuses the entry's own ref: the same job, wherever it is now. */
  function retryClose(id) {
    var entry = entryById(id);
    if (!entry || entry.status !== "failed") return;
    startClose(entry);
  }

  function currentStageOf(ref) {
    var cur = keyOfRef(ref, null);
    if (cur == null) return null;
    var api = root.JobBored;
    var rows = api && typeof api.getPipelineJobs === "function" ? api.getPipelineJobs() || [] : [];
    var row = rows[Number(cur)];
    if (!row) return null;
    var reg = root.JobBoredStages;
    var status = String(row.status == null ? "" : row.status);
    return reg && typeof reg.toKey === "function" ? reg.toKey(status) : status.trim().toLowerCase();
  }

  function undoClose(id) {
    var entry = entryById(id);
    if (!entry || entry.status !== "done" || !entry.planned) return;
    /* An old Undo must not overwrite a later change: roll back only while
       the role is still Passed where the page last read it. */
    if (currentStageOf(entry.ref) !== "passed") {
      entry.status = "stale";
      entry.error = "";
      scheduleRender();
      return;
    }
    entry.status = "undoing";
    entry.error = "";
    scheduleRender();
    checkSheetRow(entry.ref, { stage: "passed" })
      .then(function (check) {
        if (!check.ok) return { ok: false, refused: true, reason: check.reason };
        return entry.planned.undo();
      })
      .then(function (res) {
        if (res && res.refused) {
          entry.status = "stale";
          entry.error = res.reason;
        } else if (res && res.ok) {
          letGoEntries = letGoEntries.filter(function (e) { return e !== entry; });
        } else {
          entry.status = "done";
          entry.error = "Couldn't undo. The Sheet did not accept the change.";
        }
        scheduleRender();
      }, function () {
        entry.status = "done";
        entry.error = "Couldn't undo. The Sheet did not accept the change.";
        scheduleRender();
      });
  }

  /** Keep waiting: one guarded follow-up write for the captured job, then
   *  the same date in the loaded row so the role leaves this list and Today
   *  schedules it. Repeats are blocked per job, not per position. */
  function keepWaiting(itemKey) {
    var ref = rowRefs[String(itemKey)];
    if (!ref) return;
    var id = refId(ref, itemKey);
    if (waiting[id]) return;
    var sw = sheetsWrite();
    if (!sw || typeof sw.applyCells !== "function") {
      waitErrors[id] = "Couldn't save the follow-up date here. Use the board.";
      scheduleRender();
      return;
    }
    var value = isoDayFromNow(14);
    waiting[id] = true;
    delete waitErrors[id];
    scheduleRender();
    checkSheetRow(ref, { stage: "applied", noFollowUp: true })
      .then(function (check) {
        if (!check.ok) return { refused: check.reason };
        return sw.applyCells([{ column: "P", value: value }], { jobRef: ref });
      })
      .then(function (ok) {
        delete waiting[id];
        if (ok && ok.refused) {
          waitErrors[id] = ok.refused;
        } else if (ok === false) {
          waitErrors[id] = "Couldn't save the follow-up date.";
        } else {
          var cur = keyOfRef(ref, null);
          var app = root.JobBoredApp;
          var ctrl = app && app.pipelineController;
          if (cur != null && ctrl && typeof ctrl.applyPipelineCellPatches === "function") {
            try { ctrl.applyPipelineCellPatches(cur, [{ column: "P", value: value }]); } catch (_) {}
          }
        }
        scheduleRender();
      }, function () {
        delete waiting[id];
        waitErrors[id] = "Couldn't save the follow-up date.";
        scheduleRender();
      });
  }

  function letGoRowHtml(it) {
    var key = escapeHtml(String(it.key));
    var ref = rowRefs[String(it.key)];
    var id = ref ? refId(ref, it.key) : "";
    var busy = !!(id && waiting[id]);
    var err = id ? waitErrors[id] : "";
    var acts = it.duplicate || !ref
      ? '<span class="brief-letgo__note">' + (it.duplicate ? "Listed twice in your Sheet. Close it from the board." : "Open it to update.") + '</span>'
      : [
          '<button type="button" class="brief-btn brief-btn--small" data-letgo-id="close:', key, '" data-company="', escapeHtml(it.company), '"', busy ? ' disabled' : '', '>Let it go</button>',
          '<button type="button" class="brief-btn brief-btn--small brief-btn--quiet" data-letgo-id="wait:', key, '" title="Sets a follow-up two weeks out"', busy ? ' disabled aria-busy="true"' : '', '>', busy ? 'Saving…' : 'Keep waiting', '</button>',
        ].join("");
    return [
      '<div class="brief-letgo__row" data-morning-card data-morning-owner="letgo" data-morning-role="', key, '">',
      '  <button type="button" class="brief-letgo__role" data-brief-open="', key, '">',
      '    <span class="brief-letgo__company">', escapeHtml(it.company), '</span>',
      '    <span class="brief-letgo__title">', escapeHtml(it.title), '</span>',
      '    <span class="brief-letgo__detail">', escapeHtml(err || it.detail), '</span>',
      '  </button>',
      '  <div class="brief-letgo__acts">', acts, '</div>',
      '</div>',
    ].join("");
  }

  function letGoEntryHtml(e) {
    var who = escapeHtml(e.company);
    var id = escapeHtml(e.id);
    var text;
    var act = "";
    if (e.status === "saving") text = "Moving " + who + " to Passed…";
    else if (e.status === "sent") text = "Moving " + who + " to Passed.";
    else if (e.status === "undoing") text = "Putting " + who + " back in Applied…";
    else if (e.status === "blocked") text = who + " was left as is. " + escapeHtml(e.error);
    else if (e.status === "stale") text = who + ": Undo is off. " + escapeHtml(e.error || "It changed since you closed it. Use the board.");
    else if (e.status === "failed") {
      text = who + " is still in Applied. " + escapeHtml(e.error);
      act = '<button type="button" class="brief-btn brief-btn--small brief-btn--quiet" data-letgo-id="retry:' + id + '">Try again</button>';
    } else {
      text = who + " moved to Passed." + (e.error ? " " + escapeHtml(e.error) : "");
      act = '<button type="button" class="brief-btn brief-btn--small brief-btn--quiet" data-letgo-id="undo:' + id + '">Undo</button>';
    }
    return '<div class="brief-letgo__row brief-letgo__row--closed" aria-live="polite"><span class="brief-letgo__closed">' + text + '</span>' + act + '</div>';
  }

  /* C-4: cold applications the inbox holds are drawn in Ready, not here.
     Point there instead of saying nothing is cold above a cold role. */
  function inboxLetGos() {
    var morning = root.JobBoredMorning;
    if (!morning || typeof morning.inboxCounts !== "function") return 0;
    try {
      var n = morning.inboxCounts()["let-go"];
      return Number.isFinite(n) && n > 0 ? n : 0;
    } catch (_) {
      return 0;
    }
  }

  function readyPointerHtml(n) {
    var morning = root.JobBoredMorning;
    var text = morning && typeof morning.pointerText === "function"
      ? morning.pointerText("let-go", n)
      : n + " in Ready for your approval";
    return '<p class="brief-letgo__pointer" data-morning-pointer="let-go">' +
      '<button type="button" class="brief-letgo__jump jb-btn jb-btn--ghost jb-btn--sm" data-morning-jump="ready">' +
      escapeHtml(text) + '</button></p>';
  }

  function letGoHtml(letGo) {
    var all = letGoShowAll ? letGoAll(letGo) : (letGo && letGo.items) || [];
    var inInbox = inboxLetGos();
    var hidden = Object.create(null);
    letGoEntries.forEach(function (e) { hidden[e.id] = true; });
    var items = all.filter(function (it) {
      var ref = rowRefs[String(it.key)];
      return !(ref && hidden[refId(ref, it.key)]);
    });
    var rest = ((letGo && letGo.more) || []).length;
    var more = Math.max(0, ((letGo && letGo.total) || 0) - ((letGo && letGo.items) || []).length - rest);
    var body;
    if (!items.length && !letGoEntries.length && inInbox) {
      body = readyPointerHtml(inInbox);
    } else if (!items.length && !letGoEntries.length) {
      body = '<p class="brief-letgo__empty">Nothing to let go. No application has sat ' +
        escapeHtml(String((letGo && letGo.thresholdDays) || 30)) + '+ days without a reply, a contact or a follow-up date.</p>';
    } else {
      body = items.map(letGoRowHtml).join("") + letGoEntries.map(letGoEntryHtml).join("") +
        (inInbox ? readyPointerHtml(inInbox) : "");
    }
    var owned = (letGo && Number.isFinite(letGo.total)) ? letGo.total : all.length;
    /* UX Today take A cut this widget: let-go decisions are on the approval
       stage. It is drawn only while it holds rows of its own (no inbox, or
       one closing now), so no role the page owns here goes unseen. */
    var cut = !items.length && !letGoEntries.length;
    return [
      '<div class="brief-card brief-letgo-card"', sectionAttrs("letgo", items.length || letGoEntries.length ? "ready" : "empty", owned), cut ? ' hidden' : '', '>',
      '  <h2', sectionTitleAttrs("letgo", "brief-stats-card__eyebrow"), '>Let these go</h2>',
      items.length ? '  <p class="brief-letgo__lede">No reply, no contact and no follow-up for 30+ days. Close to half of applications never get an answer, so this says nothing about you. Clear them and keep your attention on live threads.</p>' : '',
      body,
      rest > 0 ? '<p class="brief-letgo__more"><button type="button" class="brief-btn brief-btn--small brief-btn--quiet" data-letgo-more aria-expanded="' + (letGoShowAll ? 'true' : 'false') + '">' +
        (letGoShowAll ? 'Show fewer' : 'Show ' + rest + ' more') + '</button></p>' : '',
      more > 0 ? '<p class="brief-letgo__more">+' + more + ' more like these on the board.</p>' : '',
      '</div>',
    ].join("");
  }

  function handleLetGo(id, company) {
    var m = String(id || "").match(/^(close|wait|undo|retry):(.+)$/);
    if (!m) return;
    if (m[1] === "close") closeRole(m[2], company);
    else if (m[1] === "wait") keepWaiting(m[2]);
    else if (m[1] === "retry") retryClose(m[2]);
    else undoClose(m[2]);
  }

  /** Sign-out (auth-session.js) drops what this surface keeps about the
   *  Sheet: the recap snapshot and any pending let-go state. */
  function clearPrivateState() {
    try { if (root.localStorage) root.localStorage.removeItem(SEEN_KEY); } catch (_) {}
    sessionSeen = null;
    saveArmed = false;
    rowRefs = Object.create(null);
    drawnJobs = Object.create(null);
    leadRefs = Object.create(null);
    leadStages = Object.create(null);
    leadPending = Object.create(null);
    leadErrors = Object.create(null);
    letGoEntries = [];
    waiting = Object.create(null);
    waitErrors = Object.create(null);
  }

  /** Compose the brief: fresh roles on the left, this week's moves and the
   *  let-go list on the right. The morning region above owns the page's
   *  heading and "What changed" (it reads this view-model through
   *  getLastViewModel), and Today owns replies, prep and follow-ups; nothing
   *  here repeats either. */
  function buildHtml(vm) {
    var leads = Array.isArray(vm.leads) ? vm.leads : [];
    if (isFirstRun()) return firstRunHtml();
    return [
      '<div class="brief-main">',
      '  <div class="brief-main__left">',
      leadsStepperHtml(leads, vm.freshTotal),
      '  </div>',
      '  <aside class="brief-main__right">',
      momentumHtml(vm.momentum),
      (vm.pipelineEmpty != null ? vm.pipelineEmpty : vm.isEmpty) ? '' : letGoHtml(vm.letGo),
      '  </aside>',
      '</div>',
    ].join("");
  }

  /* W2 3.9 first-run: a loaded, empty pipeline. The needs section's three
     ways in are the page's one call to action, so the Brief draws no
     buttons of its own; fresh and week keep their roots (hidden) so the
     section contract and the jump targets stay whole. Let-go has nothing
     to hold and is not drawn, as before. */
  function isFirstRun() {
    var size = pipelineSize();
    if (size !== 0) return false;
    var md = root.JobBoredMorning && root.JobBoredMorning.data;
    if (md && typeof md.pageStateOf === "function") {
      return md.pageStateOf({ dataState: dataState, size: size }) === "first-run";
    }
    return dataState !== "loading" && dataState !== "failed";
  }

  function firstRunHtml() {
    return [
      '<div class="brief-main">',
      '  <div class="brief-main__left">',
      '    <section class="brief-leads-section brief-leads-section--empty"', sectionAttrs("fresh", "empty", 0), ' hidden>',
      '      <h2', sectionTitleAttrs("fresh", "brief-leads-title"), '>', FRESH_TITLE, '</h2>',
      '    </section>',
      '  </div>',
      '  <aside class="brief-main__right">',
      '    <div class="brief-card brief-momentum-card"', sectionAttrs("week", "empty"), ' hidden>',
      '      <h2', sectionTitleAttrs("week", "brief-stats-card__eyebrow"), '>', WEEK_TITLE, '</h2>',
      '    </div>',
      '  </aside>',
      '</div>',
    ].join("");
  }

  function dispatchLeadAction(action, key) {
    if (!key) return;
    if (!LEAD_MOVES[action]) {
      /* Open, the cover letter and Mark expired act on the drawn role, never
         on whatever row a reorder since the draw put at its index. */
      key = liveKey(key);
      if (key == null) {
        scheduleRender();
        return;
      }
    }
    var flowing = root.JobBoredFlowing && root.JobBoredFlowing.openRole;
    if (action === "open-dossier") {
      if (flowing && typeof flowing.set === "function") flowing.set(key);
      scrollToRoleRegion();
      return;
    }
    if (action === "draft-cover") {
      if (flowing && typeof flowing.set === "function") flowing.set(key);
      try {
        document.dispatchEvent(new CustomEvent("jb:role:action", {
          detail: { action: "resume-cover", jobKey: key },
        }));
      } catch (_) {}
      /* The cover letter is drafted inside the dossier; the old
         [data-region="letter"] workshop is gone from index.html. */
      scrollToRoleRegion();
      return;
    }
    if (LEAD_MOVES[action]) {
      moveLead(action, key);
      return;
    }
    if (action === "mark-expired") {
      /* Closure is one vocabulary now (stage-registry.js): dismiss/restore and
         expire/unexpire, each with an inverse. Surfaces dispatch the intent and
         never write cells. The handler that performs the write is
         integrator-owned, so requestClosure reports whether anything claimed
         the intent — when nothing has, we run the writer this button always
         called and behaviour is unchanged. */
      var stages = root.JobBoredStages;
      var claimed = !!(stages && typeof stages.requestClosure === "function" &&
        stages.requestClosure(key, "expire", "dawn"));
      if (!claimed) {
        var setter = root.markStatusExpired;
        if (typeof setter === "function") setter(key);
      }
      return;
    }
    /* (The "dismiss" action and the expire-or-dismiss popover were
       removed from the Daily Brief. Mark Expired is the only
       lifecycle action surfaced here now.) */
  }

  /** One stage move per lead at a time. The intent rides the existing
   *  jb:pipeline:move bridge (flowing-writes.js), which prefers detail.jobRef
   *  over the index, so a Sheet that shifted since the render cannot redirect
   *  the write to another row. */
  function moveLead(action, key) {
    var k = String(key);
    var ref = leadRefs[k] || null;
    var id = refId(ref, k);
    if (leadPending[id]) return;
    /* Sent where the drawn role sits now; its ref rides along. */
    var sent = liveKey(k);
    if (sent == null) {
      scheduleRender();
      return;
    }
    var move = LEAD_MOVES[action];
    leadOpSeq += 1;
    var opId = "brief:" + leadOpSeq;
    leadPending[id] = { action: action, sentKey: sent, ref: ref, opId: opId };
    delete leadErrors[id];
    scheduleRender();
    var detail = { jobKey: sent, fromStage: leadStages[k] || "new", toStage: move.toStage, source: "brief", opId: opId };
    if (ref) detail.jobRef = ref;
    try {
      document.dispatchEvent(new CustomEvent("jb:pipeline:move", { detail: detail, bubbles: true, cancelable: true }));
    } catch (_) {
      delete leadPending[id];
      leadErrors[id] = "That did not save. Nothing changed.";
      scheduleRender();
    }
  }

  /** The pending move a jb:write:* answer is about: the one whose operation
   *  id it echoes. Never by key: two moves can be sent under one key on
   *  either side of a reorder, and the key a failure names may be another
   *  role's by then. An answer with no id, or one this page never made,
   *  is not the Brief's. */
  function pendingMoveFor(d) {
    var op = d.opId != null ? String(d.opId) : "";
    if (!op) return null;
    var ids = Object.keys(leadPending).filter(function (id) { return leadPending[id].opId === op; });
    return ids.length ? ids[0] : null;
  }

  /* The move settled. The transition adapter has already set the role's
     local row (wherever it sits now); this page only frees its card. */
  function onLeadMoveSettled(ok, e) {
    var d = (e && e.detail) || {};
    if (d.kind !== "pipeline:move") return;
    var id = pendingMoveFor(d);
    if (id == null) return;
    delete leadPending[id];
    if (!ok) leadErrors[id] = "That did not save. Nothing changed.";
    scheduleRender();
  }
  document.addEventListener("jb:write:succeeded", function (e) { onLeadMoveSettled(true, e); });
  document.addEventListener("jb:write:failed", function (e) { onLeadMoveSettled(false, e); });

  function showLeadsView() {
    var views = root.JobBoredFlowing && root.JobBoredFlowing.views;
    if (views && typeof views.show === "function") views.show("leads");
  }

  function scrollToRoleRegion() {
    var roleRegion = document.querySelector('[data-region="role"]');
    if (!roleRegion || !roleRegion.scrollIntoView) return;
    var reduce = root.matchMedia && root.matchMedia("(prefers-reduced-motion: reduce)").matches;
    try { roleRegion.scrollIntoView({ behavior: reduce ? "auto" : "smooth", block: "start" }); }
    catch (_) { roleRegion.scrollIntoView(); }
  }

  /** Show only the card matching `nextIdx`, update the counter pill, and
   *  mirror the active state onto the queue row. Wraps around either
   *  end so the chevrons never dead-end. */
  function setStepperIndex(region, nextIdx) {
    var stepper = region.querySelector('[data-leads-stepper]');
    if (!stepper) return;
    var cards = stepper.querySelectorAll('[data-stepper-index]');
    if (!cards.length) return;
    var total = cards.length;
    var idx = ((nextIdx % total) + total) % total;
    cards.forEach(function (card) {
      var cardIdx = parseInt(card.getAttribute('data-stepper-index'), 10);
      card.setAttribute('data-stepper-active', cardIdx === idx ? 'true' : 'false');
    });
    var counter = stepper.querySelector('[data-leads-counter]');
    if (counter) counter.textContent = (idx + 1) + ' of ' + total;
    stepper.querySelectorAll('[data-leads-jump]').forEach(function (row) {
      var rowIdx = parseInt(row.getAttribute('data-leads-jump'), 10);
      row.setAttribute('aria-current', rowIdx === idx ? 'true' : 'false');
    });
  }

  function activeStepperIndex(region) {
    var active = region.querySelector('[data-leads-stepper] [data-stepper-active="true"]');
    if (!active) return 0;
    var idx = parseInt(active.getAttribute('data-stepper-index'), 10);
    return Number.isFinite(idx) ? idx : 0;
  }

  /** Mount click + keyboard handlers on the dawn region (idempotent). */
  function bindRegionEvents(region) {
    if (region.__dawnBound) return;
    region.__dawnBound = true;

    region.addEventListener("click", function (e) {
      // Empty-state actions (C5 · MP-06): the Brief's empty card carries
      // the way in instead of telling the user to find one.
      var emptyBtn = e.target.closest('[data-brief-empty]');
      if (emptyBtn) {
        e.preventDefault();
        var which = emptyBtn.getAttribute('data-brief-empty');
        var add = root.JobBoredFlowing && root.JobBoredFlowing.addJob;
        if (which === "discovery") {
          if (add && typeof add.runDiscovery === "function") add.runDiscovery();
          else {
            var disc = document.getElementById("discoveryBtn");
            if (disc) disc.click();
          }
        } else if (add && typeof add.openUrl === "function") {
          add.openUrl();
        }
        return;
      }
      if (e.target.closest('[data-morning-more="fresh"]')) {
        e.preventDefault();
        showLeadsView();
        return;
      }
      // R5: Show all / Show fewer under the lead queue.
      var showAllBtn = e.target.closest('[data-leads-show-all]');
      if (showAllBtn) {
        e.preventDefault();
        leadsShowAll = !leadsShowAll;
        scheduleRender();
        return;
      }
      // Stepper chevrons.
      var stepBtn = e.target.closest('[data-leads-step]');
      if (stepBtn) {
        e.preventDefault();
        var dir = stepBtn.getAttribute('data-leads-step');
        setStepperIndex(region, activeStepperIndex(region) + (dir === "prev" ? -1 : 1));
        return;
      }

      // Jump-to-lead from the queue list under the active card.
      var jumpRow = e.target.closest('[data-leads-jump]');
      if (jumpRow) {
        e.preventDefault();
        var jumpIdx = parseInt(jumpRow.getAttribute('data-leads-jump'), 10);
        if (Number.isFinite(jumpIdx)) setStepperIndex(region, jumpIdx);
        return;
      }

      var openBtn = e.target.closest('[data-brief-open]');
      if (openBtn) {
        e.preventDefault();
        openRole(openBtn.getAttribute('data-brief-open'));
        return;
      }
      var goalBtn = e.target.closest('[data-goal-id]');
      if (goalBtn) {
        e.preventDefault();
        var gm = String(goalBtn.getAttribute('data-goal-id') || '').match(/^(\w+):(-?1)$/);
        if (gm) stepGoal(gm[1], Number(gm[2]));
        scheduleRender();
        return;
      }
      if (e.target.closest('[data-letgo-more]')) {
        e.preventDefault();
        letGoShowAll = !letGoShowAll;
        scheduleRender();
        return;
      }
      var letGoBtn = e.target.closest('[data-letgo-id]');
      if (letGoBtn) {
        e.preventDefault();
        if (letGoBtn.disabled) return;
        handleLetGo(letGoBtn.getAttribute('data-letgo-id'), letGoBtn.getAttribute('data-company'));
        return;
      }

      // Lead-card actions (open-dossier / draft-cover / mark-expired).
      var actor = e.target.closest('[data-lead-action]');
      if (actor) {
        e.preventDefault();
        var action = actor.getAttribute('data-lead-action');
        var leadKey = actor.getAttribute('data-key') || "";
        if (actor.disabled) return;
        dispatchLeadAction(action, leadKey);
        return;
      }
    });

    // Keyboard navigation on the stepper wrapper. ArrowLeft / ArrowRight
    // advance through ranked leads so users on a keyboard don't have to
    // tab into the chevron buttons just to step.
    region.addEventListener("keydown", function (e) {
      var stepper = e.target.closest && e.target.closest('[data-leads-stepper]');
      if (!stepper) return;
      // Don't steal arrow keys from inputs nested inside the stage.
      var tag = (e.target && e.target.tagName) || "";
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      if (e.key === "ArrowRight") {
        e.preventDefault();
        setStepperIndex(region, activeStepperIndex(region) + 1);
      } else if (e.key === "ArrowLeft") {
        e.preventDefault();
        setStepperIndex(region, activeStepperIndex(region) - 1);
      }
    });
  }

  function getRegion() {
    return document.querySelector(REGION_SELECTOR);
  }

  /* Same getter today.js reads, so both regions agree on who owns a row. */
  function readyKeys() {
    var morning = root.JobBoredMorning;
    if (!morning || typeof morning.readyKeys !== "function") return null;
    try { return morning.readyKeys() || null; } catch (_) { return null; }
  }

  function shouldRun() {
    return !!(document.body && document.body.classList && document.body.classList.contains("jb-v2"));
  }

  /* B7: a rebuild replaces every node, so remember the active lead (by key)
     and the focused control (by its data attributes) and put both back on
     their replacements. Same approach as today.js render(). */
  var FOCUS_ATTRS = ["data-leads-step", "data-brief-empty", "data-leads-show-all", "data-goal-id", "data-letgo-id", "data-letgo-more", "data-brief-open", "data-morning-more", "data-morning-jump"];

  function leadIndexOf(region, key) {
    if (!key) return -1;
    var cards = region.querySelectorAll('[data-leads-stepper] [data-lead-key]');
    for (var i = 0; i < cards.length; i++) {
      if (cards[i].getAttribute('data-lead-key') === key) {
        var idx = parseInt(cards[i].getAttribute('data-stepper-index'), 10);
        return Number.isFinite(idx) ? idx : -1;
      }
    }
    return -1;
  }

  function leadKeyAt(region, idx) {
    var card = region.querySelector('[data-leads-stepper] [data-stepper-index="' + idx + '"]');
    return card ? card.getAttribute('data-lead-key') : null;
  }

  function captureFocus(region) {
    var active = region.querySelector('[data-leads-stepper] [data-stepper-active="true"]');
    var keep = { leadKey: active ? active.getAttribute('data-lead-key') : null, focus: null };
    var ae = document.activeElement;
    if (!ae || !ae.getAttribute || !region.contains || !region.contains(ae) || ae === region) return keep;
    if (ae.hasAttribute('data-leads-stepper')) keep.focus = { stepper: true };
    else if (ae.hasAttribute('data-leads-jump')) keep.focus = { jumpKey: leadKeyAt(region, ae.getAttribute('data-leads-jump')) };
    else if (ae.hasAttribute('data-lead-action')) keep.focus = { action: ae.getAttribute('data-lead-action'), key: ae.getAttribute('data-key') };
    else {
      for (var i = 0; i < FOCUS_ATTRS.length; i++) {
        if (ae.hasAttribute(FOCUS_ATTRS[i])) {
          keep.focus = { attr: FOCUS_ATTRS[i], value: ae.getAttribute(FOCUS_ATTRS[i]) };
          break;
        }
      }
    }
    return keep;
  }

  function restoreFocus(region, keep) {
    var f = keep.focus;
    if (!f) return;
    var target = null;
    if (f.stepper) target = region.querySelector('[data-leads-stepper]');
    else if (f.jumpKey != null) {
      var idx = leadIndexOf(region, f.jumpKey);
      if (idx >= 0) target = region.querySelector('[data-leads-jump="' + idx + '"]');
    } else if (f.action) {
      var acts = region.querySelectorAll('[data-lead-action]');
      for (var i = 0; i < acts.length; i++) {
        if (acts[i].getAttribute('data-lead-action') === f.action && acts[i].getAttribute('data-key') === f.key) {
          target = acts[i];
          break;
        }
      }
    } else if (f.attr) {
      var cands = region.querySelectorAll('[' + f.attr + ']');
      for (var j = 0; j < cands.length; j++) {
        if (cands[j].getAttribute(f.attr) === f.value) {
          target = cands[j];
          break;
        }
      }
    }
    if (target && typeof target.focus === "function") target.focus();
  }

  /** Idempotent render — schedules via rIC, re-uses identical HTML when unchanged. */
  function scheduleRender() {
    if (!shouldRun()) return;
    var region = getRegion();
    if (!region) return;
    if (region.__dawnPending) return;
    region.__dawnPending = true;
    ric(function () {
      region.__dawnPending = false;
      try {
        if (!shouldRun()) return; // flag may have flipped while idle
        var dataApi = root.JobBoredDawn && root.JobBoredDawn.data;
        if (!dataApi || typeof dataApi.getDawnViewModel !== "function") return;
        var sheet = "";
        try { sheet = (root.JobBored && typeof root.JobBored.getSheetId === "function" && root.JobBored.getSheetId()) || ""; } catch (_) { sheet = ""; }
        var vm = dataApi.getDawnViewModel({ seen: seenForSession(), goals: readGoals(), sheet: sheet, readyKeys: readyKeys() });
        captureRowRefs(vm);
        /* Only a successful read becomes the next visit's baseline. */
        if (saveArmed && dataState === "loaded" && vm && vm.snapshot) {
          saveArmed = false;
          saveSeen(vm.snapshot);
        }
        var html = buildHtml(vm);
        var keep = null;
        if (region.__dawnHtml !== html) {
          keep = captureFocus(region);
          region.innerHTML = html;
          region.__dawnHtml = html;
        }
        root.JobBoredDawn._lastVM = vm;
        bindRegionEvents(region);
        announceRendered();
        // Sync aria-current on the queue rows to the active card, which is
        // the lead that was active before the rebuild when it is still here.
        if (region.querySelector('[data-leads-stepper]')) {
          var keptIdx = keep ? leadIndexOf(region, keep.leadKey) : -1;
          setStepperIndex(region, keptIdx >= 0 ? keptIdx : activeStepperIndex(region));
        }
        if (keep) restoreFocus(region, keep);
      } catch (e) {
        if (typeof console !== "undefined" && console.warn) console.warn("[dawn] render failed", e);
      }
    });
  }

  /** Re-render on the v2 state signals. B9: no MutationObserver on the
   *  legacy #briefStats / #briefHeadline; a write lands as
   *  jb:write:succeeded (flowing-writes.js) and a pipeline change as
   *  jb:pipeline:rendered. */
  root.JobBoredDawn = root.JobBoredDawn || {};
  root.JobBoredDawn.clearPrivateState = clearPrivateState;
  /* The morning region draws "What changed" from this view-model's recap,
     so the "since you last looked" baseline stays owned here. */
  root.JobBoredDawn.getLastViewModel = function () {
    return root.JobBoredDawn._lastVM || null;
  };

  /* After every render, also when the markup did not change: the morning
     region re-reads the recap on this signal instead of watching the DOM. */
  function announceRendered() {
    if (typeof root.CustomEvent !== "function") return;
    try { document.dispatchEvent(new root.CustomEvent("jb:brief:rendered")); } catch (_) { /* */ }
  }

  function observeLegacy() {
    // TR-20: pipeline changes arrive as jb:pipeline:rendered (pipeline-render.js
    // dispatches it at the end of every render), not as mutations of the
    // hidden legacy #jobCards board. Never observe document.body — this
    // region's own writes would retrigger a render loop.
    if (!root.JobBoredDawn._pipelineListener) {
      root.JobBoredDawn._pipelineListener = function () { scheduleRender(); };
      document.addEventListener("jb:pipeline:rendered", root.JobBoredDawn._pipelineListener);
    }

    if (!root.JobBoredDawn._writeListener) {
      root.JobBoredDawn._writeListener = function () { scheduleRender(); };
      document.addEventListener("jb:write:succeeded", root.JobBoredDawn._writeListener);
    }

    /* The inbox taking or releasing a role changes which section owns it. */
    if (!root.JobBoredDawn._inboxListener) {
      root.JobBoredDawn._inboxListener = function () { scheduleRender(); };
      document.addEventListener("jb:inbox:changed", root.JobBoredDawn._inboxListener);
    }

    // Also observe body class changes (jb-v2 flag toggled at runtime).
    var bodyMo = new MutationObserver(function () {
      var region = getRegion();
      if (!region) return;
      if (!shouldRun()) {
        region.innerHTML = "";
        region.__dawnHtml = "";
        return;
      }
      scheduleRender();
    });
    bodyMo.observe(document.body, { attributes: true, attributeFilter: ["class"] });

    root.JobBoredDawn._observers = { bodyMo: bodyMo };
  }

  function init() {
    root.JobBoredDawn = root.JobBoredDawn || {};
    root.JobBoredDawn.scheduleRender = scheduleRender;

    if (!shouldRun()) {
      // Still observe body class so we activate later.
      observeBodyOnly();
      return;
    }
    observeLegacy();
    scheduleRender();
  }

  /* B2: SHEETS' contract (spec §1b.10) carries a generation; an event from
     a generation older than the newest seen is stale. jb:data:load-failed
     is today's name for jb:data:failed. */
  var dataGeneration = null;
  function onDataEvent(next, e) {
    var d = (e && e.detail) || {};
    var gen = typeof d.generation === "number" && isFinite(d.generation) ? d.generation : null;
    if (gen != null && dataGeneration != null && gen < dataGeneration) return;
    if (gen != null) dataGeneration = gen;
    dataState = next;
    if (next === "loaded") saveArmed = true;
    scheduleRender();
  }

  /* Bound once at load: the signal may arrive before body.jb-v2 is set, and
     scheduleRender is a no-op until it is. */
  document.addEventListener("jb:data:loading", function (e) { onDataEvent("loading", e); });
  document.addEventListener("jb:data:loaded", function (e) { onDataEvent("loaded", e); });
  document.addEventListener("jb:data:failed", function (e) { onDataEvent("failed", e); });
  document.addEventListener("jb:data:load-failed", function (e) { onDataEvent("failed", e); });

  function observeBodyOnly() {
    if (root.JobBoredDawn && root.JobBoredDawn._bodyOnly) return;
    root.JobBoredDawn = root.JobBoredDawn || {};
    root.JobBoredDawn._bodyOnly = true;
    var bodyMo = new MutationObserver(function () {
      if (shouldRun()) {
        bodyMo.disconnect();
        root.JobBoredDawn._bodyOnly = false;
        observeLegacy();
        scheduleRender();
      }
    });
    if (document.body) bodyMo.observe(document.body, { attributes: true, attributeFilter: ["class"] });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init, { once: true });
  } else {
    init();
  }
})(typeof window !== "undefined" ? window : globalThis);
