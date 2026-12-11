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

  /** Per lead-card actions: two primary pill buttons + one icon-only
   *  Mark Expired affordance. The legacy expire-or-dismiss popover and
   *  the Dismiss action were removed from the Daily Brief surface; the
   *  remaining buttons keep their existing `data-lead-action` contracts
   *  (open-dossier / draft-cover / mark-expired) so the click delegate
   *  still routes through JobBoredFlowing.openRole.set + jb:role:action +
   *  markStatusExpired exactly as before. */
  function leadCardActionsHtml(lead) {
    var key = escapeHtml(lead.key || "");
    return [
      '<div class="brief-lead__actions-primary">',
      '  <button type="button" class="brief-btn brief-btn--primary" data-lead-action="open-dossier" data-key="', key, '">Open dossier</button>',
      '  <button type="button" class="brief-btn brief-btn--primary" data-lead-action="draft-cover" data-key="', key, '">Draft cover letter</button>',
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
    return [
      '<article class="brief-card brief-lead" data-lead-key="', escapeHtml(lead.key || ""), '">',
      sticker,
      '  <div class="brief-lead__head">',
      '    <div class="brief-lead__eyebrow">', escapeHtml(lead.company || ""), '</div>',
      freshChipHtml(lead.freshness),
      '  </div>',
      '  <h2 class="brief-lead__headline">', headlineWithUnderlineHtml(lead.title || "Untitled role"), '</h2>',
      '  <div class="brief-lead__facts">', leadFactsHtml(lead.facts), '</div>',
      '  <div class="brief-lead__actions">', leadCardActionsHtml(lead), '</div>',
      '</article>',
    ].join("");
  }

  /** A one-line "next-up" teaser for a lead — used in the queue
   *  list under the active card so the lead column has body and
   *  the user can see what's coming. Clicking a queue row advances
   *  the stepper to that index. */
  function leadQueueRowHtml(lead, idx) {
    var fit = Number.isFinite(lead.fitScore) ? lead.fitScore : null;
    var fitBadge = fit != null
      ? '<span class="brief-leads-queue__fit">' + fit + '/10</span>'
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

  function leadsStatusHtml(line, hint) {
    return [
      '<section class="brief-leads-section brief-leads-section--empty" aria-live="polite">',
      '  <p class="brief-leads-empty">', escapeHtml(line), '</p>',
      hint ? '  <p class="brief-leads-empty__hint">' + escapeHtml(hint) + '</p>' : '',
      '</section>',
    ].join("");
  }

  function leadsStepperHtml(leads) {
    if (!leads.length && dataState === "loading") {
      return leadsStatusHtml("Loading your pipeline…", null);
    }
    if (!leads.length && dataState === "failed" && !pipelineSize()) {
      return leadsStatusHtml(
        "Your pipeline didn't load.",
        "An empty Brief here is not a sign that nothing is waiting. Retry from the banner above."
      );
    }
    if (!leads.length) {
      return [
        '<section class="brief-leads-section brief-leads-section--empty">',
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

    return [
      '<section class="brief-leads-section" data-leads-stepper aria-roledescription="carousel" aria-label="Daily Brief leads" tabindex="0">',
      '  <div class="brief-leads-head">',
      '    <h2 class="brief-leads-title">Apply while it\u2019s fresh <span class="brief-leads-title__after">— newest first, then fit</span></h2>',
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
      '</section>',
    ].join("");
  }

  /* ---------------- BRIEF-MOVES sections ---------------- */

  var LAST_SEEN_KEY = "jb-brief-last-seen";
  var GOALS_KEY = "jb-brief-goals";

  function storageGet(key) {
    try { return root.localStorage ? root.localStorage.getItem(key) : null; } catch (_) { return null; }
  }
  function storageSet(key, value) {
    try { if (root.localStorage) root.localStorage.setItem(key, value); } catch (_) {}
  }

  /* The recap compares against the PREVIOUS visit. Read it once per page
     load, then stamp this visit, so re-renders keep the same baseline. */
  var sessionLastSeenMs;
  function lastSeenForSession() {
    if (sessionLastSeenMs !== undefined) return sessionLastSeenMs;
    var raw = Number(storageGet(LAST_SEEN_KEY));
    sessionLastSeenMs = Number.isFinite(raw) && raw > 0 ? raw : null;
    storageSet(LAST_SEEN_KEY, String(Date.now()));
    return sessionLastSeenMs;
  }

  function readGoals() {
    try { return JSON.parse(storageGet(GOALS_KEY) || "null"); } catch (_) { return null; }
  }

  function stepGoal(which, delta) {
    var vm = root.JobBoredDawn && root.JobBoredDawn._lastVM;
    var current = (vm && vm.momentum && vm.momentum.goals) || readGoals() || {};
    var next = { applied: current.applied || 5, followUps: current.followUps || 3 };
    if (!Object.prototype.hasOwnProperty.call(next, which)) return;
    next[which] = Math.max(1, Math.min(50, next[which] + delta));
    storageSet(GOALS_KEY, JSON.stringify(next));
  }

  /* Rows closed from "Let these go" this session, newest first, so the
     user can undo after the row has left the list. */
  var closedThisSession = [];

  function openRole(key) {
    if (!key) return;
    dispatchLeadAction("open-dossier", key);
  }

  /* One write intent on the bus, dispatched once (it bubbles to window,
     where flowing-writes.js listens) — the same path Today uses. */
  function writeIntent(jobKey, field, value) {
    try {
      document.dispatchEvent(new CustomEvent("jb:role:writeback", {
        detail: { jobKey: String(jobKey), field: field, value: value },
        bubbles: true,
        cancelable: true,
      }));
    } catch (_) {}
  }

  function isoDayFromNow(days) {
    var d = new Date();
    d.setDate(d.getDate() + days);
    var pad = function (n) { return String(n).padStart(2, "0"); };
    return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate());
  }

  function recapHtml(recap) {
    if (!recap || recap.isEmpty) return "";
    var bits = [];
    if (recap.newCount > 0) {
      bits.push('<strong>' + recap.newCount + '</strong> new ' + (recap.newCount === 1 ? 'role' : 'roles') +
        (recap.strongCount > 0 ? ', <strong>' + recap.strongCount + '</strong> strong fit' + (recap.strongCount === 1 ? '' : 's') : ''));
    }
    if (recap.replyCount > 0) {
      bits.push('<strong>' + recap.replyCount + '</strong> ' + (recap.replyCount === 1 ? 'reply' : 'replies') + ' logged');
    }
    var chips = recap.replies.map(function (r) {
      return '<button type="button" class="brief-recap__chip brief-recap__chip--reply" data-brief-open="' + escapeHtml(r.key) + '">' +
        '<span class="brief-recap__chip-tag">Reply</span>' + escapeHtml(r.company) + '</button>';
    }).concat(recap.top.map(function (r) {
      var fit = Number.isFinite(r.fitScore) ? '<span class="brief-recap__chip-fit">' + r.fitScore + '/10</span>' : '';
      return '<button type="button" class="brief-recap__chip" data-brief-open="' + escapeHtml(r.key) + '">' +
        '<span class="brief-recap__chip-co">' + escapeHtml(r.company) + '</span>' + escapeHtml(r.title) + fit + '</button>';
    }));
    var since = recap.sinceLabel || "";
    return [
      '<section class="brief-recap" aria-label="Since you last looked">',
      '  <div class="brief-recap__eyebrow">', escapeHtml(since.charAt(0).toUpperCase() + since.slice(1)), '</div>',
      '  <p class="brief-recap__line">', bits.join(' · '), '</p>',
      '  <div class="brief-recap__chips">', chips.join(''), '</div>',
      '</section>',
    ].join("");
  }

  function momentumHtml(m) {
    if (!m) return "";
    var rows = (m.items || []).map(function (it) {
      var pct = Math.max(0, Math.min(100, Math.round((it.done / Math.max(1, it.goal)) * 100)));
      var met = it.done >= it.goal;
      var vs = it.lastWeek > 0 || it.done > 0 ? 'last week ' + it.lastWeek : '';
      return [
        '<div class="brief-goal', met ? ' brief-goal--met' : '', '">',
        '  <div class="brief-goal__top">',
        '    <span class="brief-goal__n">', escapeHtml(String(it.done)), '<span class="brief-goal__of"> / ', escapeHtml(String(it.goal)), '</span></span>',
        '    <span class="brief-goal__step" role="group" aria-label="Adjust weekly goal">',
        '      <button type="button" class="brief-goal__btn" data-goal-step="', escapeHtml(it.key), '" data-goal-delta="-1" aria-label="Lower goal">−</button>',
        '      <button type="button" class="brief-goal__btn" data-goal-step="', escapeHtml(it.key), '" data-goal-delta="1" aria-label="Raise goal">+</button>',
        '    </span>',
        '  </div>',
        '  <div class="brief-goal__bar" role="progressbar" aria-valuemin="0" aria-valuemax="', it.goal, '" aria-valuenow="', it.done, '" aria-label="', escapeHtml(it.label), '"><span style="width:', pct, '%"></span></div>',
        '  <div class="brief-goal__label">', escapeHtml(it.label), vs ? ' <span class="brief-goal__vs">· ' + escapeHtml(vs) + '</span>' : '', '</div>',
        '</div>',
      ].join("");
    }).join("");
    return [
      '<div class="brief-card brief-momentum-card">',
      '  <div class="brief-stats-card__eyebrow">THIS WEEK · YOUR MOVES</div>',
      rows,
      '  <p class="brief-momentum__msg">', escapeHtml(m.message || ""), '</p>',
      '</div>',
    ].join("");
  }

  function letGoHtml(letGo) {
    var items = (letGo && letGo.items) || [];
    var closed = closedThisSession.slice(0, 3);
    var closedKeys = closed.map(function (c) { return c.key; });
    items = items.filter(function (it) { return closedKeys.indexOf(String(it.key)) === -1; });
    var stillListed = ((letGo && letGo.items) || []).length - items.length;
    var more = Math.max(0, ((letGo && letGo.total) || 0) - items.length - stillListed);
    var body;
    if (!items.length && !closed.length) {
      body = '<p class="brief-letgo__empty">Nothing has gone cold. Every application is under ' +
        escapeHtml(String((letGo && letGo.thresholdDays) || 30)) + ' days old or has a reply.</p>';
    } else {
      body = items.map(function (it) {
        var key = escapeHtml(String(it.key));
        return [
          '<div class="brief-letgo__row">',
          '  <button type="button" class="brief-letgo__role" data-brief-open="', key, '">',
          '    <span class="brief-letgo__company">', escapeHtml(it.company), '</span>',
          '    <span class="brief-letgo__title">', escapeHtml(it.title), '</span>',
          '    <span class="brief-letgo__detail">', escapeHtml(it.detail), '</span>',
          '  </button>',
          '  <div class="brief-letgo__acts">',
          '    <button type="button" class="brief-btn brief-btn--small" data-letgo-action="close" data-key="', key, '" data-company="', escapeHtml(it.company), '">Let it go</button>',
          '    <button type="button" class="brief-btn brief-btn--small brief-btn--quiet" data-letgo-action="wait" data-key="', key, '" title="Sets a follow-up two weeks out">Keep waiting</button>',
          '  </div>',
          '</div>',
        ].join("");
      }).join("") + closed.map(function (c) {
        return '<div class="brief-letgo__row brief-letgo__row--closed"><span class="brief-letgo__closed">' +
          escapeHtml(c.company) + ' moved to Passed.</span>' +
          '<button type="button" class="brief-btn brief-btn--small brief-btn--quiet" data-letgo-action="undo" data-key="' + escapeHtml(c.key) + '">Undo</button></div>';
      }).join("");
    }
    return [
      '<div class="brief-card brief-letgo-card">',
      '  <div class="brief-stats-card__eyebrow">LET THESE GO</div>',
      items.length ? '  <p class="brief-letgo__lede">No reply in 30+ days. Close to half of applications never get one, so this says nothing about you. Clear them and keep your attention on live threads.</p>' : '',
      body,
      more > 0 ? '<p class="brief-letgo__more">+' + more + ' more like these on the board.</p>' : '',
      '</div>',
    ].join("");
  }

  function handleLetGo(action, key, company) {
    if (!key) return;
    if (action === "close") {
      writeIntent(key, "passed", true);
      closedThisSession = [{ key: String(key), company: company || "Role" }].concat(
        closedThisSession.filter(function (c) { return c.key !== String(key); }));
    } else if (action === "wait") {
      writeIntent(key, "followupAt", isoDayFromNow(14));
    } else if (action === "undo") {
      writeIntent(key, "stage", "applied");
      closedThisSession = closedThisSession.filter(function (c) { return c.key !== String(key); });
    }
    scheduleRender();
  }

  /** Compose the brief: masthead, what changed since the last visit, then
   *  fresh roles on the left and this week's moves plus the let-go list on
   *  the right. Today (the region above) owns replies, prep and
   *  follow-ups; nothing here repeats it. */
  function buildHtml(vm) {
    var leads = Array.isArray(vm.leads) ? vm.leads : [];
    return [
      '<div class="brief-masthead-row">',
      '  <div class="brief-edition">', escapeHtml(vm.edition || ""), '</div>',
      '  <div class="brief-read-time">', escapeHtml(vm.readTime || ""), '</div>',
      '</div>',
      '<div class="brief-masthead">',
      '  <h1 class="brief-title">', escapeHtml(vm.title || "The Daily Brief"), '</h1>',
      '  <div class="brief-deck">', escapeHtml(vm.deckCopy || ""), '</div>',
      '</div>',
      recapHtml(vm.recap),
      '<div class="brief-main">',
      '  <div class="brief-main__left">',
      leadsStepperHtml(leads),
      '  </div>',
      '  <aside class="brief-main__right">',
      momentumHtml(vm.momentum),
      vm.isEmpty ? '' : letGoHtml(vm.letGo),
      '  </aside>',
      '</div>',
    ].join("");
  }

  function dispatchLeadAction(action, key) {
    if (!key) return;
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
      var goalBtn = e.target.closest('[data-goal-step]');
      if (goalBtn) {
        e.preventDefault();
        stepGoal(goalBtn.getAttribute('data-goal-step'), Number(goalBtn.getAttribute('data-goal-delta')) || 0);
        scheduleRender();
        return;
      }
      var letGoBtn = e.target.closest('[data-letgo-action]');
      if (letGoBtn) {
        e.preventDefault();
        handleLetGo(letGoBtn.getAttribute('data-letgo-action'), letGoBtn.getAttribute('data-key'), letGoBtn.getAttribute('data-company'));
        return;
      }

      // Lead-card actions (open-dossier / draft-cover / mark-expired).
      var actor = e.target.closest('[data-lead-action]');
      if (actor) {
        e.preventDefault();
        var action = actor.getAttribute('data-lead-action');
        var leadKey = actor.getAttribute('data-key') || "";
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

  function shouldRun() {
    return !!(document.body && document.body.classList && document.body.classList.contains("jb-v2"));
  }

  /* B7: a rebuild replaces every node, so remember the active lead (by key)
     and the focused control (by its data attributes) and put both back on
     their replacements. Same approach as today.js render(). */
  var FOCUS_ATTRS = ["data-leads-step", "data-brief-empty", "data-leads-show-all", "data-goal-step"];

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
        var vm = dataApi.getDawnViewModel({ lastSeenMs: lastSeenForSession(), goals: readGoals() });
        var html = buildHtml(vm);
        var keep = null;
        if (region.__dawnHtml !== html) {
          keep = captureFocus(region);
          region.innerHTML = html;
          region.__dawnHtml = html;
        }
        root.JobBoredDawn._lastVM = vm;
        bindRegionEvents(region);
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
