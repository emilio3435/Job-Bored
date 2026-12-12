/* ============================================================
   dawn-data.js — JobBored v2 Daily Brief data adapter (Dawn / Phase 3)
   ------------------------------------------------------------
   Owner:    Dawn (Daily Brief screen agent)
   Purpose:  Thin read-only adapter that derives a stable view-model
             for dawn.js from the loaded pipeline rows. NEVER
             fetches anything. NEVER mutates legacy state. NEVER
             introduces new schema fields.

   Inputs (DS-08: rows, not legacy DOM):
     - JobBoredApp.brief.getBriefStats()             (Found / Applied / In loop / Offers)
     - JobBoredApp.pipelineRender.getBoardCardModels() (per-job stage + role + company + data-* attrs,
                                                      built from window.JobBored.getPipelineJobs() rows)
     - #briefDate                                   (locale-formatted date string; falls back to now)
   With opts.doc (tests, self-test) the same values are read from
   .stat-card nodes in #briefStats and .kanban-card[data-stable-key] nodes.

   Outputs:
     window.JobBoredDawn.getDawnViewModel() => {
       date,
       hero: {found, applied, inLoop, offers},
       funnel: [{stage, label, count, pct, jobs:[{key,title,company}]}],
       activity: [{key, title, company, stage, ts}],
       noticings: [{kind, text, action:{href|targetEvent, label}}],
       headline: string,
       isEmpty: boolean,
     }

   Self-test (IIFE) verifies shape on a synthetic DOM input.
   ============================================================ */

(function (root) {
  "use strict";

  /* ── Canonical stage vocabulary ─────────────────────────────────────────
     Runtime source is window.JobBoredStages (stage-registry.js), which mirrors
     the status enum of schemas/pipeline-row.v1.json. STAGE_FALLBACK below is
     used only when that script is absent; tests/stage-registry-canonical.test.mjs
     pins it — and every other board's copy — to the schema. */
  var STAGE_FALLBACK = [
    ["new", "New"], ["researching", "Researching"], ["applied", "Applied"],
    ["phone-screen", "Phone Screen"], ["interviewing", "Interviewing"],
    ["offer", "Offer"], ["rejected", "Rejected"], ["passed", "Passed"],
    ["expired", "Expired"],
  ];

  /** jb-stage-dot / tokens-v2 token name per stage; "phone-screen" is spelled
   *  "phone" in tokens-v2.css, which is why this map is not just the key. */
  var STAGE_DOT_FALLBACK = {
    "new": "new",
    "researching": "researching",
    "applied": "applied",
    "phone-screen": "phone",
    "interviewing": "interviewing",
    "offer": "offer",
    "rejected": "rejected",
    "passed": "passed",
    "expired": "expired",
  };

  function stageRegistry() {
    return (typeof window !== "undefined" && window.JobBoredStages) || null;
  }

  /** stage CSS key -> <jb-stage-dot stage="..."> attribute name. */
  var STAGE_DOT_ATTR = (function () {
    var reg = stageRegistry();
    return reg ? reg.DOT_KEYS : STAGE_DOT_FALLBACK;
  })();

  /** Stage order matches the schema enum; `token` is the tokens-v2 custom
   *  property the brief funnel colours each row with. */
  var STAGE_ORDER = (function () {
    var reg = stageRegistry();
    var pairs = reg
      ? reg.pairs()
      : STAGE_FALLBACK.map(function (p) { return { key: p[0], label: p[1] }; });
    return pairs.map(function (s) {
      return { key: s.key, label: s.label, token: "--jb-stage-" + (STAGE_DOT_ATTR[s.key] || s.key) };
    });
  })();

  function _toInt(s) {
    var n = parseInt(String(s || "").replace(/[^0-9-]/g, ""), 10);
    return Number.isFinite(n) ? n : 0;
  }

  /** Read four hero numbers from legacy #briefStats. Returns 0s if not yet rendered. */
  function readHeroFromDom(doc) {
    var stats = doc.getElementById("briefStats");
    var out = { found: 0, applied: 0, inLoop: 0, offers: 0, foundSub: "", appliedSub: "", inLoopSub: "", offersSub: "" };
    if (!stats) return out;
    var cards = stats.querySelectorAll(".stat-card");
    if (!cards || cards.length < 4) return out;
    var cells = [
      ["found", "foundSub"],
      ["applied", "appliedSub"],
      ["inLoop", "inLoopSub"],
      ["offers", "offersSub"],
    ];
    for (var i = 0; i < 4 && i < cards.length; i++) {
      var c = cards[i];
      var val = c.querySelector(".stat-card__value");
      var sub = c.querySelector(".stat-card__sub");
      out[cells[i][0]] = val ? _toInt(val.textContent) : 0;
      out[cells[i][1]] = sub ? (sub.textContent || "").trim() : "";
    }
    return out;
  }

  /* ── DS-08: where the cards come from ─────────────────────────────────
     Under body.jb-v2 the legacy renderer builds no #jobCards DOM. The live
     page reads the same cards as data from pipeline-render.js
     getBoardCardModels() (the rows window.JobBored.getPipelineJobs() wraps,
     with the legacy board's filters, order and data-* attributes). An
     explicit opts.doc (tests, the self-test below) and a page without
     pipeline-render.js still read .kanban-card nodes from the document. */
  function _liveCardModels(opts) {
    if (opts && opts.doc) return null;
    var app = root.JobBoredApp;
    var pr = app && app.pipelineRender;
    if (!pr || typeof pr.getBoardCardModels !== "function") return null;
    try {
      var models = pr.getBoardCardModels();
      return Array.isArray(models) ? models : null;
    } catch (_) {
      // app.js core not wired yet: nothing is loaded, so nothing to read.
      return null;
    }
  }

  function _textNode(t) {
    return { textContent: String(t == null ? "" : t) };
  }

  /** One card model read through the same accessors a .kanban-card offers. */
  function _cardRecordFromModel(m) {
    var attrs = (m && m.attrs) || {};
    return {
      className: (m && m.className) || "",
      getAttribute: function (name) {
        return Object.prototype.hasOwnProperty.call(attrs, name) ? attrs[name] : null;
      },
      querySelector: function (sel) {
        if (sel === ".kanban-card__title") return _textNode(m.title);
        if (sel === ".kanban-card__company") return _textNode(m.company);
        return null;
      },
      querySelectorAll: function (sel) {
        if (String(sel).indexOf(".kanban-card__tag") !== -1) return (m.tags || []).map(_textNode);
        return [];
      },
    };
  }

  function _cardRecords(doc, opts) {
    var models = _liveCardModels(opts);
    if (models) return models.map(_cardRecordFromModel);
    if (!doc || typeof doc.querySelectorAll !== "function") return [];
    return Array.prototype.slice.call(doc.querySelectorAll(".kanban-card[data-stable-key]") || []);
  }

  /** Hero numbers from daily-brief.js getBriefStats(), the numbers #briefStats
   *  shows. The sub-lines repeat daily-brief.js renderBriefStats word for word. */
  function _heroFromBriefStats(s) {
    function n(v) { var x = Number(v); return Number.isFinite(x) ? x : 0; }
    return {
      found: n(s.discRecent),
      applied: n(s.appRecent),
      inLoop: n(s.inLoop),
      offers: n(s.offers),
      foundSub: "vs " + n(s.discPrior) + " prior week",
      appliedSub: "vs " + n(s.appPrior) + " prior week",
      inLoopSub: "interviewing + screens",
      offersSub: s.medianDays != null ? s.medianDays + "d median find\u2009\u2192\u2009apply" : "full pipeline",
    };
  }

  function readHero(doc, opts) {
    if (!(opts && opts.doc)) {
      var brief = root.JobBoredApp && root.JobBoredApp.brief;
      if (brief && typeof brief.getBriefStats === "function") {
        try {
          var stats = brief.getBriefStats();
          if (stats) return _heroFromBriefStats(stats);
        } catch (_) {
          /* brief host not wired yet: fall back to the rendered brief. */
        }
      }
    }
    return readHeroFromDom(doc);
  }

  /** Derive each job's stage CSS key from kanban-card classes. */
  function jobsFromCards(doc, opts) {
    var cards = _cardRecords(doc, opts);
    var out = [];
    cards.forEach(function (card) {
      var key = card.getAttribute("data-stable-key") || "";
      // pick up the first kanban-card--stage-XXX class
      var stage = "new";
      var cls = card.className || "";
      var m = cls.match(/kanban-card--stage-([a-z-]+)/);
      if (m) stage = m[1];
      var titleEl = card.querySelector(".kanban-card__title");
      var coEl = card.querySelector(".kanban-card__company");
      var idx = card.getAttribute("data-index");
      // Lead-story facts: per-card fit / salary / found-date all come from
      // the existing data-* attributes that app.js renders into kanban cards.
      var fitAttr = card.getAttribute("data-fit");
      var fitUnits = normalizeFitUnits(fitAttr);
      var fitScore = fitUnits.unknown ? null : fitUnits.value;
      out.push({
        key: key,
        index: idx ? Number(idx) : -1,
        stage: stage,
        title: titleEl ? (titleEl.textContent || "").trim() : "",
        company: coEl ? (coEl.textContent || "").trim() : "",
        fitScore: fitScore,
        foundAt: card.getAttribute("data-found-at") || "",
        salary: card.getAttribute("data-salary") || "",
        jobUrl: card.getAttribute("data-job-url") || "",
        appliedDate: card.getAttribute("data-applied-at") || "",
        followUpDate: card.getAttribute("data-follow-up") || "",
        responseFlag: card.getAttribute("data-replied") || "",
        postedAt: card.getAttribute("data-posted-at") || "",
        lastContact: card.getAttribute("data-last-contact") || "",
        source: card.getAttribute("data-source") || "",
      });
    });
    return out;
  }

  /** Build the funnel from a list of jobs. */
  function buildFunnel(jobs) {
    var byStage = {};
    STAGE_ORDER.forEach(function (s) { byStage[s.key] = []; });
    jobs.forEach(function (j) {
      var k = j.stage in byStage ? j.stage : "new";
      byStage[k].push(j);
    });
    var total = jobs.length;
    return STAGE_ORDER.map(function (s) {
      var list = byStage[s.key];
      return {
        stage: s.key,
        dotStage: STAGE_DOT_ATTR[s.key] || "new",
        label: s.label,
        token: s.token,
        count: list.length,
        pct: total ? Math.round((list.length / total) * 100) : 0,
        jobs: list.slice(0, 24),
      };
    });
  }

  /** Most recent N cards by data-index DESC (newest discovered first). */
  function buildActivity(jobs, n) {
    var nMax = n == null ? 5 : n;
    var copy = jobs.slice().sort(function (a, b) {
      return (b.index || 0) - (a.index || 0);
    });
    return copy.slice(0, nMax).map(function (j) {
      return {
        key: j.key,
        title: j.title,
        company: j.company,
        stage: j.stage,
        dotStage: STAGE_DOT_ATTR[j.stage] || "new",
        ts: "", // legacy DOM doesn't expose ts; left blank for renderer
      };
    });
  }

  /** Synthesize a 14-day sparkline from a single value (zeros, terminal value).
   *  Documented in DAWN.md: there is no per-day series in the legacy schema,
   *  so we render a "now" tick rather than fabricate history. */
  function syntheticSpark(value) {
    var arr = [];
    for (var i = 0; i < 13; i++) arr.push(0);
    arr.push(Math.max(0, _toInt(value)));
    return arr;
  }

  /** Build inline AI noticings from real numbers; priority order documented in DAWN.md. */
  function buildNoticings(hero, funnel) {
    var noticings = [];
    var offers = (funnel.find(function (s) { return s.stage === "offer"; }) || {}).count || 0;
    var inLoop = hero.inLoop || 0;
    var found = hero.found || 0;
    var applied = hero.applied || 0;

    if (offers > 0) {
      noticings.push({
        kind: "offers",
        text: offers === 1
          ? "One offer is on the table."
          : offers + " offers are on the table.",
        action: null,
      });
    }
    if (inLoop > 0 && offers === 0) {
      noticings.push({
        kind: "in-loop",
        text: inLoop === 1
          ? "One conversation is live in the loop."
          : inLoop + " conversations are live in the loop.",
        action: null,
      });
    }
    if (found > 0) {
      noticings.push({
        kind: "found",
        text: found === 1
          ? "One new role surfaced this week."
          : found + " new roles surfaced this week.",
        action: null,
      });
    }
    if (applied > 0 && noticings.length < 3) {
      noticings.push({
        kind: "applied",
        text: applied === 1
          ? "One application went out this week."
          : applied + " applications went out this week.",
        action: null,
      });
    }
    if (noticings.length === 0) {
      noticings.push({
        kind: "quiet",
        text: "Pipeline is quiet — a good day to sharpen your story.",
        action: null,
      });
    }
    return noticings.slice(0, 3);
  }

  /** Editorial headline. Priority: offers > in-loop > new this week > applied this week > generic.
   *  Documented in DAWN.md (8 example states). */
  function buildHeadline(hero, funnel, isEmpty) {
    if (isEmpty) {
      return "Your pipeline is empty. Run discovery, or add a role to start the day.";
    }
    var offers = (funnel.find(function (s) { return s.stage === "offer"; }) || {}).count || 0;
    var inLoop = hero.inLoop || 0;
    var found = hero.found || 0;
    var applied = hero.applied || 0;

    if (offers > 0) {
      var rest = inLoop > 0
        ? (inLoop === 1 ? " One conversation is still in the loop." : " " + inLoop + " conversations are still in the loop.")
        : "";
      return (offers === 1 ? "One offer is still on the table." : offers + " offers are still on the table.") + rest;
    }
    if (inLoop > 0) {
      var withFound = found > 0
        ? (found === 1 ? " One fresh role surfaced this week." : " " + found + " fresh roles surfaced this week.")
        : "";
      return (inLoop === 1 ? "One conversation is live in the loop." : inLoop + " conversations are live in the loop.") + withFound;
    }
    if (found > 0 && applied > 0) {
      return found + " new this week, " + applied + " out the door — momentum is yours to keep.";
    }
    if (found > 0) {
      return found === 1
        ? "One new role surfaced this week. Decide fast, apply faster."
        : found + " new roles surfaced this week. Decide fast, apply faster.";
    }
    if (applied > 0) {
      return applied === 1
        ? "One application went out this week. Now sharpen the next one."
        : applied + " applications went out this week. Now sharpen the next one.";
    }
    return "A quiet pipeline today. A good day to reach out to someone new.";
  }

  /** Editorial date eyebrow — falls back to legacy #briefDate text or now(). */
  function readDate(doc) {
    var el = doc.getElementById("briefDate");
    if (el && el.textContent && el.textContent.trim()) return el.textContent.trim();
    try {
      return new Date().toLocaleDateString(undefined, {
        weekday: "short",
        month: "short",
        day: "numeric",
        year: "numeric",
      });
    } catch (e) {
      return "";
    }
  }

  /* ============================================================
     Phase-2 (newspaper-brief) editorial extensions.
     Used by the v2 Brief layout (newspaper masthead, lead story,
     by-the-numbers, 30-day funnel, "also today" stories).
     Read-only; no schema additions to legacy DOM.
     ============================================================ */

  /** Mockup-style edition line: "TUE · MAY 6, 2026 · LOCAL EDITION". */
  function buildEdition(now) {
    try {
      var d = now instanceof Date ? now : new Date();
      var weekday = d.toLocaleDateString(undefined, { weekday: "long" }).toUpperCase();
      var month = d.toLocaleDateString(undefined, { month: "long" }).toUpperCase();
      var day = d.getDate();
      var year = d.getFullYear();
      return "THE DAILY BRIEF · " + weekday + ", " + month + " " + day + ", " + year + " · LOCAL EDITION";
    } catch (e) {
      return "THE DAILY BRIEF · LOCAL EDITION";
    }
  }

  /** Short read-time string for the masthead. Pipeline-scaled, capped. */
  function buildReadTime(total) {
    var n = Math.max(1, Math.min(8, Math.round((total || 0) / 5) || 2));
    return n + " min read";
  }

  /** Short italic deck under the masthead: what changed and where the
   *  week stands, in one line. Reads the same recap/momentum/leads the
   *  sections below render, so the line and the cards can't disagree. */
  function buildDeck(recap, momentum, leads) {
    var parts = [];
    if (recap && recap.newCount > 0) {
      parts.push(recap.newCount + (recap.newCount === 1 ? " new role " : " new roles ") + recap.sinceLabel);
    }
    if (recap && recap.replyCount > 0) {
      parts.push(recap.replyCount + (recap.replyCount === 1 ? " new reply" : " new replies"));
    }
    var fresh = (leads || []).filter(function (l) { return l.freshness && l.freshness.bucket === "fresh"; }).length;
    if (fresh > 0) parts.push(fresh + " still inside the apply-early window");
    if (momentum && momentum.items && momentum.items[0]) {
      var a = momentum.items[0];
      parts.push(a.done + " of " + a.goal + " applications this week");
    }
    if (parts.length === 0) return "Fresh roles first, your week at a glance, and what to let go.";
    var line = parts.join(" · ") + ".";
    return line.charAt(0).toUpperCase() + line.slice(1);
  }

  /* ------------------------------------------------------------------
     BRIEF-MOVES: the Brief stops repeating Today. Today owns "what is
     waiting on you" (replies, prep, follow-ups). The Brief owns four
     things Today does not show:
       leads     — untouched roles, freshest first (apply early)
       recap     — what changed since you last opened the page
       momentum  — actions you took this week against your own goals
       letGo     — applications that have gone cold, to close in one tap
     Dates in the Sheet are often date-only ("2026-12-09"); those parse as
     LOCAL midnight here, not UTC, so "today" means the user's today.
     ------------------------------------------------------------------ */
  var DAY_MS = 24 * 60 * 60 * 1000;
  var FRESH_DAYS = 3;   // apply-early window
  var AGING_DAYS = 7;   // after this a posting is late
  var LET_GO_DAYS = 30; // silence after which an application is cold
  var DEFAULT_GOALS = { applied: 5, followUps: 3 };

  /** Parse a Sheet date. Date-only strings are local midnight. Returns
   *  { ms, hasTime } or null. */
  function parseSheetDate(value) {
    if (value == null || value === "") return null;
    if (value instanceof Date) {
      return isNaN(value.getTime()) ? null : { ms: value.getTime(), hasTime: true };
    }
    var s = String(value).trim();
    var m = s.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (m) {
      var d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
      return { ms: d.getTime(), hasTime: false };
    }
    var parsed = new Date(s);
    if (isNaN(parsed.getTime())) return null;
    return { ms: parsed.getTime(), hasTime: /\d:\d/.test(s) };
  }

  function localDayStart(ms) {
    var d = new Date(ms);
    d.setHours(0, 0, 0, 0);
    return d.getTime();
  }

  /** Whole local calendar days from `value` to `nowDate`; null if unknown. */
  function calendarDaysAgo(value, nowDate) {
    var p = parseSheetDate(value);
    if (!p) return null;
    var now = nowDate instanceof Date ? nowDate : new Date();
    var diff = Math.round((localDayStart(now.getTime()) - localDayStart(p.ms)) / DAY_MS);
    return diff < 0 ? 0 : diff;
  }

  function agoText(days) {
    if (days === 0) return "today";
    if (days === 1) return "yesterday";
    return days + " days ago";
  }

  /** How fresh a role is. Prefers the posting date; falls back to the day
   *  JobBored found it, and says which one it used. */
  function freshnessOf(job, nowDate) {
    var basis = "posted";
    var days = calendarDaysAgo(job.postedAt, nowDate);
    if (days == null) {
      basis = "found";
      days = calendarDaysAgo(job.foundAt, nowDate);
    }
    if (days == null) {
      return { bucket: "unknown", rank: 3, days: null, basis: null, label: "Age unknown", tone: null };
    }
    var verb = basis === "posted" ? "Posted " : "Found ";
    if (days <= FRESH_DAYS) {
      return { bucket: "fresh", rank: 0, days: days, basis: basis, label: verb + agoText(days), chip: "Fresh", tone: "mint" };
    }
    if (days <= AGING_DAYS) {
      return { bucket: "aging", rank: 1, days: days, basis: basis, label: verb + agoText(days), chip: "Apply soon", tone: "amber" };
    }
    return { bucket: "late", rank: 2, days: days, basis: basis, label: verb + agoText(days), chip: "Late", tone: null };
  }

  /** Stages the fresh-leads carousel draws from: roles you have not
   *  applied to yet. Everything later is Today's job. */
  var FRESH_LEAD_STAGES = { "new": true, "researching": true };

  /** Build the lead carousel — untouched roles, freshest first. A known
   *  low fit (under 5, the pipeline's low zone) sinks below every other role, so a fresh poor match
   *  never leads; inside a freshness band the better fit wins. */
  function buildLeads(jobs, nowDate, maxLeads) {
    var max = Number.isFinite(maxLeads) && maxLeads > 0 ? Math.floor(maxLeads) : 5;
    if (!Array.isArray(jobs) || jobs.length === 0) return [];
    var pool = jobs.filter(function (j) { return FRESH_LEAD_STAGES[j.stage]; });
    var fresh = Object.create(null);
    pool.forEach(function (j) { fresh[j.key] = freshnessOf(j, nowDate); });
    function lowFit(j) { return Number.isFinite(j.fitScore) && j.fitScore < 5; }
    pool.sort(function (a, b) {
      var al = lowFit(a) ? 1 : 0;
      var bl = lowFit(b) ? 1 : 0;
      if (al !== bl) return al - bl;
      var ar = fresh[a.key].rank;
      var br = fresh[b.key].rank;
      if (ar !== br) return ar - br;
      var af = Number.isFinite(a.fitScore) ? a.fitScore : -Infinity;
      var bf = Number.isFinite(b.fitScore) ? b.fitScore : -Infinity;
      if (af !== bf) return bf - af;
      var ad = fresh[a.key].days == null ? Infinity : fresh[a.key].days;
      var bd = fresh[b.key].days == null ? Infinity : fresh[b.key].days;
      if (ad !== bd) return ad - bd;
      return (b.index || 0) - (a.index || 0);
    });
    return pool.slice(0, max).map(function (job) {
      var f = fresh[job.key];
      var facts = [];
      facts.push({ label: f.basis === "found" ? "FOUND" : "POSTED", value: f.days == null ? "unknown" : agoText(f.days), tone: f.tone });
      if (Number.isFinite(job.fitScore) && job.fitScore > 0) {
        facts.push({
          label: "FIT",
          value: String(job.fitScore) + "/10",
          /* Same zones and tokens as the pipeline card ring (pipeline.js fitColorVar). */
          tone: job.fitScore >= 8 ? "fit-high" : job.fitScore >= 5 ? "fit-mid" : "fit-low",
        });
      }
      if (job.salary && job.salary.trim()) facts.push({ label: "SALARY", value: job.salary.trim() });
      if (job.source && job.source.trim()) facts.push({ label: "SOURCE", value: job.source.trim() });
      return {
        nextStep: null,
        freshness: f,
        key: job.key,
        index: job.index,
        title: job.title || "Untitled role",
        company: job.company || "Unknown company",
        stage: job.stage,
        fitScore: job.fitScore,
        jobUrl: job.jobUrl || "",
        facts: facts,
      };
    });
  }

  /** Local midnight `days` calendar days after `ms`. Calendar arithmetic,
   *  not 24h multiples, so a daylight-saving change never shifts a bound. */
  function addLocalDays(ms, days) {
    var d = new Date(localDayStart(ms));
    d.setDate(d.getDate() + days);
    return d.getTime();
  }

  /** Monday 00:00 local of the week containing `nowDate`. */
  function weekStartMs(nowDate) {
    var d = new Date(localDayStart(nowDate.getTime()));
    var dow = d.getDay(); // 0 Sun .. 6 Sat
    d.setDate(d.getDate() - (dow === 0 ? 6 : dow - 1));
    return d.getTime();
  }

  function inRange(value, startMs, endMs) {
    var p = parseSheetDate(value);
    if (!p) return false;
    var day = localDayStart(p.ms);
    return day >= startMs && day < endMs;
  }

  function normalizeGoals(goals) {
    var out = { applied: DEFAULT_GOALS.applied, followUps: DEFAULT_GOALS.followUps };
    if (goals && typeof goals === "object") {
      ["applied", "followUps"].forEach(function (k) {
        var n = Number(goals[k]);
        if (Number.isFinite(n) && n >= 1 && n <= 50) out[k] = Math.round(n);
      });
    }
    return out;
  }

  /** This week's actions against the user's own goals. Counts things the
   *  user did and never outcomes, so a rejection can't erase progress. No
   *  streaks.
   *
   *  What the Sheet can tell us, honestly:
   *    applications  one Applied Date per row: an exact count, this week
   *                  and last.
   *    contacts      Last contact is ONE date per row, overwritten on each
   *                  contact, so this counts roles touched this week (not
   *                  messages), and last week's figure is unrecoverable.
   *  Dates after today never count toward progress so far. */
  function buildMomentum(jobs, nowDate, goals) {
    var g = normalizeGoals(goals);
    var nowMs = nowDate.getTime();
    var start = weekStartMs(nowDate);
    var end = Math.min(addLocalDays(start, 7), addLocalDays(nowMs, 1));
    var prevStart = addLocalDays(start, -7);
    var list = Array.isArray(jobs) ? jobs : [];
    var activeDays = Object.create(null);
    function count(field, s, e, markDays) {
      var n = 0;
      list.forEach(function (j) {
        if (inRange(j[field], s, e)) {
          n += 1;
          if (markDays) activeDays[localDayStart(parseSheetDate(j[field]).ms)] = true;
        }
      });
      return n;
    }
    var applied = count("appliedDate", start, end, true);
    var followUps = count("lastContact", start, end, true);
    var appliedPrev = count("appliedDate", prevStart, start, false);
    var items = [
      { key: "applied", label: applied === 1 ? "application sent" : "applications sent", done: applied, goal: g.applied, lastWeek: appliedPrev },
      { key: "followUps", label: followUps === 1 ? "role with a contact logged" : "roles with a contact logged", done: followUps, goal: g.followUps, lastWeek: null },
    ];
    var total = applied + followUps;
    var allMet = applied >= g.applied && followUps >= g.followUps;
    var message;
    if (allMet) message = "Weekly goals met. Anything more is a bonus.";
    else if (total === 0) message = "A fresh week. One application gets it moving.";
    else {
      var left = Math.max(0, g.applied - applied);
      message = total + (total === 1 ? " move" : " moves") + " this week" +
        (left > 0 ? " · " + left + " more " + (left === 1 ? "application" : "applications") + " to your goal." : " · applications goal met.");
    }
    return {
      weekStart: new Date(start).toISOString(),
      items: items,
      activeDays: Object.keys(activeDays).length,
      goals: g,
      allMet: allMet,
      message: message,
    };
  }

  /** The one rule for "this application has gone cold", shared with Today
   *  (today-data.js asks it before ranking a row as stale), so exactly one
   *  surface owns each row:
   *    Applied, no reply logged, applied LET_GO_DAYS+ ago, no contact
   *    logged inside that window, and NO follow-up date at all. A future
   *    follow-up means the silence is handled; an overdue one is Today's
   *    "follow-up slipped" item. */
  function isColdApplication(job, nowDate) {
    if (!job || job.dismissedAt) return false;
    if (job.stage !== "applied") return false;
    if (String(job.responseFlag || "").toLowerCase() === "yes") return false;
    var days = calendarDaysAgo(job.appliedDate, nowDate);
    if (days == null || days < LET_GO_DAYS) return false;
    var contactDays = calendarDaysAgo(job.lastContact, nowDate);
    if (contactDays != null && contactDays < LET_GO_DAYS) return false;
    if (parseSheetDate(job.followUpDate)) return false;
    return true;
  }

  /** Cold applications, oldest first: a list to close in one tap. */
  function buildLetGo(jobs, nowDate, max, allJobs) {
    var cap = Number.isFinite(max) && max > 0 ? Math.floor(max) : 5;
    var idCount = Object.create(null);
    (Array.isArray(allJobs) ? allJobs : (Array.isArray(jobs) ? jobs : [])).forEach(function (j) {
      var id = identityOf(j);
      if (id) idCount[id] = (idCount[id] || 0) + 1;
    });
    var cold = (Array.isArray(jobs) ? jobs : []).filter(function (j) {
      return isColdApplication(j, nowDate);
    }).map(function (j) {
      var days = calendarDaysAgo(j.appliedDate, nowDate);
      return {
        key: j.key,
        index: j.index,
        title: j.title || "Untitled role",
        company: j.company || "Unknown company",
        days: days,
        detail: "Applied " + days + " days ago · no reply",
        /* Two rows with one identity can't be told apart by any write, so
           the Brief offers no one-tap action on them. */
        duplicate: (idCount[identityOf(j)] || 0) > 1,
      };
    });
    cold.sort(function (a, b) { return b.days - a.days; });
    return { items: cold.slice(0, cap), total: cold.length, thresholdDays: LET_GO_DAYS };
  }

  /** A row's identity across reloads, the same key sheets-writeback.js
   *  finds a job by (jobKeyOf): its normalized Link, else company + title.
   *  Row position is not an identity — rows move when the Sheet changes. */
  function identityOf(job) {
    var sw = root.JobBoredApp && root.JobBoredApp.sheetsWrite;
    var rawLink = String((job && job.jobUrl) || "").trim();
    var link = "";
    if (rawLink) {
      try {
        link = sw && typeof sw.normalizeLeadUrlClient === "function" ? sw.normalizeLeadUrlClient(rawLink) : rawLink.toLowerCase();
      } catch (_) {
        link = rawLink.toLowerCase();
      }
    }
    if (link) return "link::" + link;
    var title = String((job && job.title) || "").trim().toLowerCase();
    var company = String((job && job.company) || "").trim().toLowerCase();
    return title || company ? "synthetic::" + company + "::" + title : "";
  }

  /** cyrb53: a fast 53-bit string hash. The recap snapshot stores only these,
   *  never a posting URL, title or company. */
  function hashText(str) {
    var h1 = 0xdeadbeef;
    var h2 = 0x41c6ce57;
    for (var i = 0; i < str.length; i++) {
      var ch = str.charCodeAt(i);
      h1 = Math.imul(h1 ^ ch, 2654435761);
      h2 = Math.imul(h2 ^ ch, 1597334677);
    }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
    return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
  }

  function seenKeyOf(job) {
    var id = identityOf(job);
    return id ? hashText(id) : "";
  }

  function isReplied(job) {
    return String((job && job.responseFlag) || "").toLowerCase() === "yes";
  }

  /** What the user has seen: every row's identity and whether it showed a
   *  reply. dawn.js saves one after each successful Sheet read and passes
   *  the previous one back as `seen`. */
  function snapshotOf(jobs, nowDate, sheet) {
    var rows = {};
    (Array.isArray(jobs) ? jobs : []).forEach(function (j) {
      var k = seenKeyOf(j);
      if (!k) return;
      /* Two rows with one identity can't be told apart later: mark it
         ambiguous (-1) so neither can fake a "new reply". */
      rows[k] = Object.prototype.hasOwnProperty.call(rows, k) ? -1 : (isReplied(j) ? 1 : 0);
    });
    return { v: 2, at: nowDate.getTime(), sheet: sheet ? hashText(String(sheet)) : "", rows: rows };
  }

  /** What changed since the last visit, compared row by row with the
   *  snapshot of what that visit saw:
   *    new roles  untouched rows the last visit did not have
   *    replies    rows that now show a reply and did not then
   *  With no snapshot (first visit) it falls back to roles found in the
   *  last day and claims no replies. */
  function buildRecap(jobs, nowDate, seen, sheet, hideKeys) {
    var nowMs = nowDate.getTime();
    var list = (Array.isArray(jobs) ? jobs : []).filter(function (j) { return !j.dismissedAt; });
    var keyCount = Object.create(null);
    list.forEach(function (j) {
      var k = seenKeyOf(j);
      if (k) keyCount[k] = (keyCount[k] || 0) + 1;
    });
    /* A snapshot of a different Sheet says nothing about this one. */
    var sameSheet = !seen || !seen.sheet || !sheet || seen.sheet === hashText(String(sheet));
    var hasSeen = !!(sameSheet && seen && seen.v === 2 && seen.rows && typeof seen.rows === "object" && Number.isFinite(seen.at));
    var fresh;
    var replies = [];
    if (hasSeen) {
      fresh = list.filter(function (j) {
        var k = seenKeyOf(j);
        return FRESH_LEAD_STAGES[j.stage] && !!k && !Object.prototype.hasOwnProperty.call(seen.rows, k);
      });
      replies = list.filter(function (j) {
        var k = seenKeyOf(j);
        return isReplied(j) && keyCount[k] === 1 && seen.rows[k] === 0;
      });
    } else {
      fresh = list.filter(function (j) {
        var days = calendarDaysAgo(j.foundAt, nowDate);
        return FRESH_LEAD_STAGES[j.stage] && days != null && days <= 1;
      });
    }
    fresh.sort(function (a, b) {
      var af = Number.isFinite(a.fitScore) ? a.fitScore : -Infinity;
      var bf = Number.isFinite(b.fitScore) ? b.fitScore : -Infinity;
      return bf - af;
    });
    var strong = fresh.filter(function (j) { return Number.isFinite(j.fitScore) && j.fitScore >= 8; }).length;
    var sinceDays = hasSeen ? Math.round((localDayStart(nowMs) - localDayStart(seen.at)) / DAY_MS) : null;
    var sinceLabel = !hasSeen ? "in the last day"
      : sinceDays <= 0 ? "since earlier today"
      : sinceDays === 1 ? "since yesterday"
      : "since your last visit " + sinceDays + " days ago";
    function notHidden(j) { return !(hideKeys && hideKeys[String(j.key)]); }
    function pick(j) {
      return { key: j.key, index: j.index, title: j.title || "Untitled role", company: j.company || "Unknown company", fitScore: j.fitScore };
    }
    return {
      sinceLabel: sinceLabel,
      newCount: fresh.length,
      strongCount: strong,
      /* Counts cover everything; the links skip rows Today is showing. */
      top: fresh.filter(notHidden).slice(0, 3).map(pick),
      replies: replies.filter(notHidden).slice(0, 3).map(pick),
      replyCount: replies.length,
      isEmpty: fresh.length === 0 && replies.length === 0,
    };
  }

  /** The live pipeline rows (unfiltered: the board's search, Favorites and
   *  Dismissed toggles are display choices, not the user's week), as the
   *  records this brief reads. Key = pipeline index, the key Today and the
   *  dossier use. Null in harnesses that pass a fake `doc`. */
  function pipelineRecords(opts) {
    if (opts && opts.doc) return null;
    var api = root.JobBored;
    if (!api || typeof api.getPipelineJobs !== "function") return null;
    var rows;
    try { rows = api.getPipelineJobs(); } catch (_) { return null; }
    if (!Array.isArray(rows)) return null;
    var reg = stageRegistry();
    return rows.map(function (r, i) {
      if (!r) return null;
      var status = String(r.status == null ? "" : r.status);
      var stage = reg && typeof reg.toKey === "function"
        ? (reg.toKey(status) || "new")
        : (status.trim().toLowerCase().replace(/\s+/g, "-") || "new");
      var fit = normalizeFitUnits(r.fitScore);
      var reply = String(r.responseFlag || "").trim();
      var enr = r._postingEnrichment || null;
      return {
        key: String(i),
        index: i,
        stage: stage,
        title: String(r.title || ""),
        company: String(r.company || ""),
        fitScore: fit.unknown ? null : fit.value,
        foundAt: r.dateFoundRaw || r.dateFound || "",
        postedAt: (enr && enr.postedAt) || "",
        salary: String(r.salary || ""),
        source: String(r.source || ""),
        jobUrl: String(r.link || ""),
        appliedDate: r.appliedDate || "",
        followUpDate: r.followUpDate || "",
        lastContact: r.lastHeardFrom || "",
        responseFlag: /^(yes|replied|y)$/i.test(reply) ? "Yes" : reply,
        dismissedAt: r.dismissedAt || "",
      };
    }).filter(Boolean);
  }

  /** Which surface owns each row, decided ONCE per view-model by
   *  JobBoredToday.data.getOwnership (today-data.js) from the same rows
   *  today.js reads. Ownership is by kind, never by Today's display cap, so
   *  a role is drawn once and a capped list can never make one vanish.
   *  `owner` maps record key -> "ready" | "needs" | "fresh" | "letgo"; null
   *  when today-data.js is absent, which means "no exclusions" (the Brief
   *  then behaves as it did before Today existed). */
  function ownershipFor(records, nowDate, rawRows, readyKeys) {
    var out = { items: [], owner: null, totals: null };
    var todayData = root.JobBoredToday && root.JobBoredToday.data;
    if (!todayData || typeof todayData.getOwnership !== "function") return out;
    var own;
    try {
      own = todayData.getOwnership({
        jobs: rawRows || jobsToTodayRecords(records),
        now: nowDate,
        readyKeys: readyKeys || null,
      });
    } catch (_) {
      return out;
    }
    if (!own || !own.byKey) return out;
    out.items = own.needs && Array.isArray(own.needs.items) ? own.needs.items : [];
    out.totals = own.totals || null;
    out.owner = Object.create(null);
    Object.keys(own.byKey).forEach(function (idx) {
      /* With raw rows the ownership key IS the record key (both are the
         pipeline index); a fake-doc harness passes records positionally. */
      if (rawRows) { out.owner[idx] = own.byKey[idx]; return; }
      var rec = records[Number(idx)];
      if (rec) out.owner[String(rec.key)] = own.byKey[idx];
    });
    return out;
  }

  /* stage key -> Sheet column-M label. Derived from the one stage vocabulary
     (STAGE_ORDER above, which prefers window.JobBoredStages) rather than a
     private copy: a tenth stage added to the schema must not need a second
     edit here to be writable. */
  var STAGE_TO_STATUS = (function () {
    var out = {};
    STAGE_ORDER.forEach(function (s) { out[s.key] = s.label; });
    return out;
  })();

  function jobsToTodayRecords(jobs) {
    return (jobs || []).map(function (j) {
      return {
        jobKey: j.key,
        key: j.key,
        title: j.title,
        company: j.company,
        status: STAGE_TO_STATUS[j.stage] || j.stage,
        stage: j.stage,
        appliedDate: j.appliedDate || "",
        followUpDate: j.followUpDate || "",
        responseFlag: j.responseFlag || "",
        lastHeardFrom: j.lastContact || "",
        fitScore: j.fitScore,
        dismissedAt: j.dismissedAt || "",
      };
    });
  }



  /** Public API. */
  function getDawnViewModel(opts) {
    var doc = (opts && opts.doc) || (typeof document !== "undefined" ? document : null);
    if (!doc) {
      return _emptyVM();
    }
    var hero = readHero(doc, opts);
    var jobs = jobsFromCards(doc, opts);
    var funnel = buildFunnel(jobs);
    var activity = buildActivity(jobs, 5);
    var isEmpty = jobs.length === 0;
    var noticings = buildNoticings(hero, funnel);
    var headline = buildHeadline(hero, funnel, isEmpty);

    // Phase-2 editorial extensions (newspaper-brief layout). Derived data
    // only — no schema additions to legacy DOM.
    var nowDate = (opts && opts.now instanceof Date) ? opts.now : new Date();
    /* The brief's own sections read every live row, not the filtered board. */
    var rawRows = null;
    var records = pipelineRecords(opts);
    if (records) {
      try { rawRows = root.JobBored.getPipelineJobs(); } catch (_) { rawRows = null; }
    } else {
      records = jobs;
    }
    var live = records.filter(function (j) { return !j.dismissedAt; });
    /* The Today queue has exactly one ranking engine: JobBoredToday.data
       (today-data.js). The vm keeps its `today` slot; nothing here
       classifies a row itself. Empty when today-data.js is absent. */
    var own = ownershipFor(records, nowDate, rawRows, opts && opts.readyKeys);
    var today = own.items;
    function ownedBy(owner) {
      return function (j) { return !own.owner || own.owner[String(j.key)] === owner; };
    }
    var freshRows = live.filter(ownedBy("fresh"));
    /* Every fresh-owned role is drawn somewhere: the carousel shows the top
       five, "See all in Leads" reaches the rest (freshTotal). */
    var leads = buildLeads(freshRows, nowDate, 5);
    var freshTotal = freshRows.filter(function (j) { return FRESH_LEAD_STAGES[j.stage]; }).length;
    var sheet = opts && opts.sheet ? String(opts.sheet) : "";
    /* Recap chips skip every role another section draws as a card. */
    var drawnElsewhere = Object.create(null);
    if (own.owner) {
      Object.keys(own.owner).forEach(function (k) {
        if (own.owner[k] === "needs" || own.owner[k] === "ready") drawnElsewhere[k] = true;
      });
    }
    var recap = buildRecap(live, nowDate, opts && opts.seen, sheet, drawnElsewhere);
    var momentum = buildMomentum(records, nowDate, opts && opts.goals);
    var letGo = buildLetGo(live.filter(ownedBy("letgo")), nowDate, 5, records);

    return {
      date: readDate(doc),
      hero: {
        found:   { value: hero.found,   sub: hero.foundSub,   spark: syntheticSpark(hero.found),   tier: tierFor("found", hero.found, hero.foundSub) },
        applied: { value: hero.applied, sub: hero.appliedSub, spark: syntheticSpark(hero.applied), tier: tierFor("applied", hero.applied, hero.appliedSub) },
        inLoop:  { value: hero.inLoop,  sub: hero.inLoopSub,  spark: syntheticSpark(hero.inLoop),  tier: hero.inLoop > 0 ? "high" : "low" },
        offers:  { value: hero.offers,  sub: hero.offersSub,  spark: syntheticSpark(hero.offers),  tier: hero.offers > 0 ? "high" : "low" },
      },
      funnel: funnel,
      activity: activity,
      noticings: noticings,
      headline: headline,
      isEmpty: isEmpty,
      total: jobs.length,

      // ---- Phase-2 newspaper-brief slots (additive; legacy fields untouched) ----
      edition: buildEdition(nowDate),
      readTime: buildReadTime(jobs.length),
      title: "The Daily Brief",
      deckCopy: live.length === 0 ? "An empty pipeline today. Start a discovery run, or add a role to start the day." : buildDeck(recap, momentum, leads),
      leads: leads,
      freshTotal: freshTotal,
      today: today,
      /* Section totals from getOwnership; null without today-data.js. */
      owned: own.totals,
      recap: recap,
      momentum: momentum,
      letGo: letGo,
      snapshot: snapshotOf(live, nowDate, sheet),
      /* The brief's own emptiness: every live row, not the filtered board. */
      pipelineEmpty: live.length === 0,
    };
  }

  function tierFor(kind, value, sub) {
    // sub looks like "vs N prior week" — extract delta sign from value vs prior.
    var m = String(sub || "").match(/(\d+)/);
    var prior = m ? Number(m[1]) : 0;
    if (value > prior) return "high";
    if (value < prior) return "mid";
    return "low";
  }

  function _emptyVM() {
    return {
      date: "",
      hero: {
        found:   { value: 0, sub: "", spark: syntheticSpark(0), tier: "low" },
        applied: { value: 0, sub: "", spark: syntheticSpark(0), tier: "low" },
        inLoop:  { value: 0, sub: "", spark: syntheticSpark(0), tier: "low" },
        offers:  { value: 0, sub: "", spark: syntheticSpark(0), tier: "low" },
      },
      funnel: STAGE_ORDER.map(function (s) {
        return { stage: s.key, dotStage: STAGE_DOT_ATTR[s.key] || "new", label: s.label, token: s.token, count: 0, pct: 0, jobs: [] };
      }),
      activity: [],
      noticings: [{ kind: "empty", text: "Your pipeline is empty.", action: null }],
      headline: "Your pipeline is empty. Run discovery, or add a role to start the day.",
      isEmpty: true,
      total: 0,
      // Phase-2 newspaper-brief slots — present but empty so the renderer is safe.
      edition: "THE DAILY BRIEF · LOCAL EDITION",
      readTime: "1 min read",
      title: "The Daily Brief",
      deckCopy: "An empty pipeline today. Start a discovery run, or add a role to start the day.",
      leads: [],
      freshTotal: 0,
      owned: null,
      recap: { sinceLabel: "", newCount: 0, strongCount: 0, top: [], replies: [], replyCount: 0, isEmpty: true },
      momentum: buildMomentum([], new Date(), null),
      letGo: { items: [], total: 0, thresholdDays: LET_GO_DAYS },
      today: [],
    };
  }

  /* ============================================================
     Phase-1 (flowing-page) view-models — pipeline + letter.
     Read-only. DOM-only. No fetches. No schema additions.
     ============================================================ */

  /** Stage CSS-key (kanban-card--stage-X) -> contract stage key. */
  var STAGE_CSS_TO_CONTRACT = {
    "new": "new",
    "researching": "researching",
    "applied": "applied",
    "phone-screen": "phone-screen",
    "phone": "phone-screen",
    "interviewing": "interviewing",
    "offer": "offer",
    "rejected": "rejected",
    "passed": "passed",
    "expired": "expired",
  };
  /* The v2 boards render one column per stage. This used to be a private
     six-stage list, so a card that moved to Rejected or Passed silently
     vanished from every board that reads getPipelineViewModel. */
  var PIPELINE_STAGES = STAGE_ORDER.map(function (s) {
    return { key: s.key, label: s.label };
  });

  function _attr(el, name) {
    if (!el || !el.getAttribute) return "";
    var v = el.getAttribute(name);
    return v == null ? "" : String(v).trim();
  }

  function _firstNumber(s) {
    var m = String(s == null ? "" : s).match(/-?\d+(\.\d+)?/);
    return m ? Number(m[0]) : null;
  }

  /* Timestamps reach the card in two shapes: epoch ms from the in-browser
     scrape path and an ISO string from the server path. Read either as ms —
     _firstNumber would take "2026-08-30T…" for the number 2026 and date the
     posting to 1970. */
  function _toEpochMs(raw) {
    var text = String(raw == null ? "" : raw).trim();
    if (!text) return null;
    var ms = /^-?\d+$/.test(text) ? Number(text) : Date.parse(text);
    return Number.isFinite(ms) ? ms : null;
  }

  /**
   * Canonical fit VM: 1–10 units. Unknown is not 0.
   *   missing / non-numeric → { value: null, unknown: true }
   *   0                    → { value: 0, unknown: false }
   *   (0, 1)               → 0–1 fraction × 10
   *   [1, 10]              → rounded units
   *   (10, 100]            → percent ÷ 10 (83 → 8, not clamp-to-10)
   */
  function normalizeFitUnits(raw) {
    if (raw && typeof raw === "object" && !Array.isArray(raw) && ("unknown" in raw || "value" in raw)) {
      if (raw.unknown) return { value: null, unknown: true };
      if (raw.value == null && raw.value !== 0) return { value: null, unknown: true };
      return { value: raw.value, unknown: false };
    }
    if (raw == null) return { value: null, unknown: true };
    if (typeof raw === "string" && raw.trim() === "") return { value: null, unknown: true };
    var n = typeof raw === "number" ? raw : _firstNumber(raw);
    if (!Number.isFinite(n)) return { value: null, unknown: true };
    if (n === 0) return { value: 0, unknown: false };
    if (n > 0 && n < 1) return { value: Math.round(n * 10), unknown: false };
    if (n >= 1 && n <= 10) return { value: Math.round(n), unknown: false };
    if (n > 10 && n <= 100) return { value: Math.round(n / 10), unknown: false };
    return { value: null, unknown: true };
  }

  function formatFitLabel(input) {
    var units =
      input && typeof input === "object" && !Array.isArray(input) && ("unknown" in input || "value" in input)
        ? input
        : normalizeFitUnits(input);
    if (!units || units.unknown || units.value == null) return "unknown";
    return String(units.value) + "/10";
  }

  function _parseDateMaybe(s) {
    if (!s) return null;
    var t = Date.parse(String(s));
    return Number.isFinite(t) ? t : null;
  }

  /** Read one card into a rich record used by both pipeline + letter VMs. */
  function _readCard(card) {
    var key = _attr(card, "data-stable-key");
    var idx = _attr(card, "data-index");
    var cls = card.className || "";
    var stageMatch = cls.match(/kanban-card--stage-([a-z-]+)/);
    var cssStage = stageMatch ? stageMatch[1] : "new";
    var stage = STAGE_CSS_TO_CONTRACT[cssStage] || "new";

    var titleEl = card.querySelector(".kanban-card__title");
    var coEl = card.querySelector(".kanban-card__company");
    var role = titleEl ? (titleEl.textContent || "").trim() : "";
    var company = coEl ? (coEl.textContent || "").trim() : "";

    // Salary: prefer explicit data-* attribute; fall back to .role-fact__value--salary text.
    var salary = _attr(card, "data-salary") || null;
    if (!salary) {
      var salEl = card.querySelector(".role-fact__value--salary");
      var salTxt = salEl ? (salEl.textContent || "").trim() : "";
      salary = salTxt || null;
    }

    var fitAttr = _attr(card, "data-fit");
    var fitUnits = normalizeFitUnits(fitAttr === "" ? null : fitAttr);
    var fitScore = fitUnits.unknown ? null : fitUnits.value;

    var noteAttr = _attr(card, "data-note");
    var note = noteAttr ? noteAttr : null;

    // optional structured timestamps for flag derivation
    var appliedAtMs = _parseDateMaybe(_attr(card, "data-applied-at"));
    var interviewAtMs = _parseDateMaybe(_attr(card, "data-interview-at"));
    var foundAt = _attr(card, "data-found-at") || "";
    // data-replied carries the normalized Sheet value ("Yes"/"No"/"Unknown");
    // it was lowercase "yes" before P0-D widened the attribute, so compare
    // case-insensitively or computeFlag silently stops returning "reply".
    var replied = _attr(card, "data-replied").toLowerCase() === "yes";

    // optional letter draft surfaced via data-letter-draft (kept hint-only, no schema add).
    var draft = _attr(card, "data-letter-draft");

    // optional jdSnippet hint
    var jdSnippet = _attr(card, "data-jd-snippet");

    return {
      jobKey: key,
      index: idx ? Number(idx) : -1,
      cssStage: cssStage,
      stage: stage,
      role: role,
      company: company,
      salary: salary,
      fitScore: fitScore,
      note: note,
      appliedAtMs: appliedAtMs,
      interviewAtMs: interviewAtMs,
      foundAt: foundAt,
      replied: replied,
      draft: draft,
      jdSnippet: jdSnippet,
    };
  }

  /** Compute the contract `flag` per the documented rules. */
  function computeFlag(rec, nowMs) {
    var now = Number.isFinite(nowMs) ? nowMs : Date.now();
    if (rec.replied) return "reply";
    if (rec.stage === "offer") return "offer";

    if (rec.stage === "phone-screen" || rec.stage === "interviewing") {
      if (rec.interviewAtMs != null && rec.interviewAtMs > now) {
        var diff = rec.interviewAtMs - now;
        if (diff <= 48 * 60 * 60 * 1000) return "prep";
        return "scheduled";
      }
    }

    if (rec.stage === "applied" && rec.appliedAtMs != null) {
      var ageMs = now - rec.appliedAtMs;
      if (ageMs > 14 * 24 * 60 * 60 * 1000) return "stale";
    }
    return null;
  }

  function getPipelineViewModel(opts) {
    var doc = (opts && opts.doc) || (typeof document !== "undefined" ? document : null);
    var nowMs = (opts && Number.isFinite(opts.nowMs)) ? opts.nowMs : Date.now();
    if (!doc) {
      return { stages: PIPELINE_STAGES.map(function (s) { return { key: s.key, label: s.label, cards: [] }; }), untriaged: [], empty: true };
    }
    var records = _cardRecords(doc, opts).map(_readCard);

    var byStage = {};
    PIPELINE_STAGES.forEach(function (s) { byStage[s.key] = []; });

    for (var i = 0; i < records.length; i++) {
      var r = records[i];
      // Every schema stage has a bucket, so nothing is dropped here. _readCard
      // already normalizes an unrecognized CSS stage to "new".
      if (!Object.prototype.hasOwnProperty.call(byStage, r.stage)) continue;
      byStage[r.stage].push({
        jobKey: r.jobKey,
        role: r.role,
        company: r.company,
        fitScore: r.fitScore,
        foundAt: r.foundAt || "",
        index: r.index,
        salary: r.salary,
        note: r.note,
        flag: computeFlag(r, nowMs),
      });
    }

    /* `untriaged` is the "new" column presented fit-first: same rows as
       byStage.new, ordered by fit DESC (nulls last) and stable on insertion
       order otherwise. Kept as its own field because pipeline.js sources the
       Discovered column from it. */
    var untriaged = byStage["new"].map(function (c) {
      return {
        jobKey: c.jobKey,
        role: c.role,
        company: c.company,
        fitScore: c.fitScore,
        foundAt: c.foundAt,
        index: c.index,
      };
    });
    untriaged.sort(function (a, b) {
      var av = a.fitScore == null ? -Infinity : a.fitScore;
      var bv = b.fitScore == null ? -Infinity : b.fitScore;
      if (av !== bv) return bv - av;
      return 0;
    });

    var stages = PIPELINE_STAGES.map(function (s) {
      return { key: s.key, label: s.label, cards: byStage[s.key] };
    });

    var anyCards = stages.some(function (s) { return s.cards.length > 0; });

    return { stages: stages, untriaged: untriaged, empty: !anyCards };
  }

  function _truncate(s, n) {
    var str = String(s == null ? "" : s);
    if (str.length <= n) return str;
    return str.slice(0, Math.max(0, n - 1)).replace(/\s+\S*$/, "") + "…";
  }

  var ATS_TARGET_LEN = [200, 320];
  var ATS_STOP_SET = {};
  (
    "a,an,the,and,or,but,if,then,else,for,to,of,in,on,at,by,with,as,is,are," +
    "was,were,be,been,being,this,that,these,those,it,its,you,your,we,our," +
    "us,i,me,my,they,them,their,he,she,his,her,from,into,about,over,under," +
    "than,so,not,no,yes,do,does,did,have,has,had,will,would,can,could," +
    "should,may,might,must,shall,via,per,within,across,using"
  ).split(",").forEach(function (term) { ATS_STOP_SET[term] = 1; });
  var ATS_TONE_SET = {};
  [
    "led","built","shipped","launched","designed","architected","drove",
    "owned","reduced","increased","improved","scaled","migrated","mentored",
    "delivered","automated","optimized","unblocked","grew","saved","cut",
    "accelerated","measured","decided","resolved","worked",
  ].forEach(function (term) { ATS_TONE_SET[term] = 1; });

  function _atsTokens(s) {
    return String(s || "").toLowerCase()
      .replace(/[^a-z0-9\s\-\+\.#]/g, " ")
      .split(/\s+/)
      .map(function (term) { return term.replace(/^[\-\.]+|[\-\.]+$/g, ""); })
      .filter(function (term) { return term.length >= 2 && !ATS_STOP_SET[term]; });
  }

  function _atsTopTerms(jd) {
    var freq = {};
    _atsTokens(jd).forEach(function (term) { freq[term] = (freq[term] || 0) + 1; });
    return Object.keys(freq).map(function (term) {
      return { term: term, weight: freq[term] };
    }).sort(function (a, b) {
      if (b.weight !== a.weight) return b.weight - a.weight;
      return a.term < b.term ? -1 : a.term > b.term ? 1 : 0;
    }).slice(0, 12);
  }

  function _atsSyllables(word) {
    var w = String(word || "").toLowerCase().replace(/[^a-z]/g, "");
    if (!w) return 0;
    if (w.length <= 3) return 1;
    w = w.replace(/(?:[^laeiouy]es|ed|[^laeiouy]e)$/, "").replace(/^y/, "");
    var groups = w.match(/[aeiouy]{1,2}/g);
    return groups ? groups.length : 1;
  }

  function _atsReadingGrade(text) {
    var sentences = String(text || "").split(/[.!?]+/).filter(function (s) { return s.trim(); }).length || 1;
    var words = String(text || "").trim().match(/\S+/g) || [];
    var wc = words.length || 1;
    var syllables = 0;
    words.forEach(function (word) { syllables += _atsSyllables(word); });
    var grade = 0.39 * (wc / sentences) + 11.8 * (syllables / wc) - 15.59;
    if (!Number.isFinite(grade)) grade = 0;
    return Math.max(0, Math.min(20, Math.round(grade)));
  }

  function _atsLengthScore(words) {
    if (words === 0) return 0;
    if (words >= ATS_TARGET_LEN[0] && words <= ATS_TARGET_LEN[1]) return 100;
    var dist = words < ATS_TARGET_LEN[0] ? ATS_TARGET_LEN[0] - words : words - ATS_TARGET_LEN[1];
    return Math.max(0, Math.round(100 - dist * 0.6));
  }

  function _atsFirstPersonScore(text) {
    var words = String(text || "").toLowerCase().match(/\b[\w']+\b/g) || [];
    if (!words.length) return 0;
    var hits = 0;
    words.forEach(function (word) {
      if (/^(i|me|my|mine|we|our|ours|us)$/.test(word)) hits++;
    });
    var ratio = hits / words.length;
    if (ratio === 0) return 85;
    if (ratio <= 0.06) return 100;
    return Math.max(0, Math.round(100 - ((ratio - 0.06) * 1200)));
  }

  function _atsToneScore(tokens, draft) {
    if (!tokens.length) return 0;
    var hits = 0;
    tokens.forEach(function (term) { if (ATS_TONE_SET[term]) hits++; });
    var actionPct = Math.min(100, (hits / Math.max(1, tokens.length / 50)) * 100);
    return Math.round(actionPct * 0.7 + _atsFirstPersonScore(draft) * 0.3);
  }

  function _fallbackAtsAnalyze(input) {
    var jd = (input && input.jd) || "";
    var draft = (input && input.draft) || "";
    var draftTokens = _atsTokens(draft);
    var draftSet = {};
    draftTokens.forEach(function (term) { draftSet[term] = 1; });
    var hits = [];
    var misses = [];
    var totalWeight = 0;
    var hitWeight = 0;
    _atsTopTerms(jd).forEach(function (entry) {
      totalWeight += entry.weight;
      if (draftSet[entry.term]) {
        hits.push(entry);
        hitWeight += entry.weight;
      } else {
        misses.push(entry);
      }
    });
    var keywordCoverage = totalWeight ? Math.round((hitWeight / totalWeight) * 100) : 0;
    var words = _countWordsForAts(draft);
    var toneMatch = _atsToneScore(draftTokens, draft);
    // Weighted sum: keyword overlap 60%, tone match 25%, length-band fit 15%.
    var score = Math.round(keywordCoverage * 0.60 + toneMatch * 0.25 + _atsLengthScore(words) * 0.15);
    return {
      score: Math.max(0, Math.min(100, score)),
      keywordCoverage: keywordCoverage,
      toneMatch: toneMatch,
      length: { words: words, target: [ATS_TARGET_LEN[0], ATS_TARGET_LEN[1]] },
      hits: hits,
      misses: misses,
      readingLevel: "Grade " + _atsReadingGrade(draft),
    };
  }

  function _ensureAtsGlobal() {
    root.JobBoredAts = root.JobBoredAts || {};
    if (typeof root.JobBoredAts.analyze !== "function") root.JobBoredAts.analyze = _fallbackAtsAnalyze;
    if (typeof root.JobBoredAts.scoreDetails !== "function") root.JobBoredAts.scoreDetails = root.JobBoredAts.analyze;
    if (typeof root.JobBoredAts.score !== "function") {
      root.JobBoredAts.score = function (input) {
        return root.JobBoredAts.analyze(input).score;
      };
    }
  }

  function _countWordsForAts(s) {
    var m = String(s || "").trim().match(/\S+/g);
    return m ? m.length : 0;
  }

  function _pct(n, fallback) {
    var v = Number(n);
    if (!Number.isFinite(v)) v = fallback == null ? 0 : fallback;
    return Math.max(0, Math.min(100, Math.round(v)));
  }

  function _terms(list) {
    if (!Array.isArray(list)) return [];
    return list.map(function (x) {
      return {
        term: String((x && x.term) || ""),
        weight: Number.isFinite(Number(x && x.weight)) ? Number(x.weight) : 1,
      };
    }).filter(function (x) { return x.term; });
  }

  function _normalizeAts(raw, draft) {
    var obj = raw && typeof raw === "object" ? raw : {};
    var scalar = typeof raw === "number" ? raw : obj.score;
    var len = obj.length && typeof obj.length === "object" ? obj.length : {};
    var target = Array.isArray(len.target) && len.target.length === 2 ? len.target : [200, 320];
    return {
      score: _pct(scalar, 0),
      keywordCoverage: _pct(obj.keywordCoverage, 0),
      toneMatch: _pct(obj.toneMatch, 0),
      length: {
        words: Number.isFinite(Number(len.words)) ? Number(len.words) : _countWordsForAts(draft),
        target: [Number(target[0]) || 200, Number(target[1]) || 320],
      },
      hits: _terms(obj.hits),
      misses: _terms(obj.misses),
      readingLevel: typeof obj.readingLevel === "string" ? obj.readingLevel : "Grade 0",
    };
  }

  function _scoreAts(jd, draft) {
    var svc = root.JobBoredAts || {};
    if (typeof svc.analyze === "function") return _normalizeAts(svc.analyze({ jd: jd, draft: draft }), draft);
    if (typeof svc.scoreDetails === "function") return _normalizeAts(svc.scoreDetails({ jd: jd, draft: draft }), draft);
    if (typeof svc.score === "function") return _normalizeAts(svc.score({ jd: jd, draft: draft }), draft);
    return _normalizeAts(null, draft);
  }

  function _findCardByStableKey(doc, key, opts) {
    var cards = _cardRecords(doc, opts);
    for (var i = 0; i < cards.length; i++) {
      if (_attr(cards[i], "data-stable-key") === key) return cards[i];
    }
    /* The board filters (Favorites, search, Dismissed) hide rows the Brief
       and Today still link to; the dossier reads those from the full
       pipeline, through the same card model the board uses. */
    if (opts && opts.doc) return null;
    var pr = root.JobBoredApp && root.JobBoredApp.pipelineRender;
    var api = root.JobBored;
    if (!pr || typeof pr.kanbanCardModel !== "function" || !api || typeof api.getPipelineJobs !== "function") return null;
    var idx = Number(key);
    if (!Number.isInteger(idx) || idx < 0) return null;
    var job;
    try { job = (api.getPipelineJobs() || [])[idx]; } catch (_) { job = null; }
    if (!job) return null;
    try { return _cardRecordFromModel(pr.kanbanCardModel(job, idx)); } catch (_) { return null; }
  }

  function _suggestionsFor(ats) {
    var out = [];
    if (!ats) return out;
    if (ats.keywordCoverage < 60) {
      var top = (ats.misses || []).slice(0, 3).map(function (m) { return m.term; }).join(", ");
      out.push({
        kind: "evidence",
        title: "Cover the role's vocabulary",
        body: top
          ? "Your draft is missing high-signal JD terms: " + top + ". Add a concrete example for each."
          : "Pull two or three exact phrases from the JD into your evidence sentences.",
        applyHint: "Add one sentence of evidence per missing term.",
      });
    }
    if (ats.toneMatch < 50) {
      out.push({
        kind: "honest",
        title: "Lead with outcomes, not adjectives",
        body: "Your tone reads passive. Open clauses with action verbs (led, shipped, reduced, mentored) and pin a number.",
        applyHint: "Rewrite the opener of each paragraph as a verb-led outcome.",
      });
    }
    var w = (ats.length && ats.length.words) || 0;
    if (w > 0 && w < 200) {
      out.push({
        kind: "evidence",
        title: "Add one more concrete story",
        body: "You're under the 200-word floor. Add one paragraph of evidence — a result with a number, a system, and a person it helped.",
        applyHint: "Aim for 220–280 words total.",
      });
    } else if (w > 320) {
      out.push({
        kind: "trim",
        title: "Cut to the band",
        body: "You're over 320 words. Trim adjectives and any sentence that doesn't carry a verb or a number.",
        applyHint: "Target ~280 words.",
      });
    }
    if (out.length < 1) {
      out.push({
        kind: "tighten",
        title: "Tighten the close",
        body: "End with one specific reason this team — not a generic enthusiasm sentence.",
        applyHint: "Replace the last sentence with a team-specific hook.",
      });
    }
    return out.slice(0, 4);
  }

  /** Canonical Job Text -> dossier sections, via the shared block model.
      Groups each heading with the paragraphs/bullets that follow it, so a
      heading no longer steals the first line of an ordinary paragraph and
      numbered lists survive as bullets. `body` may carry "\n\n" between
      paragraphs; presentation re-blocks it. */
  function _splitJdSections(jd) {
    var T = root.JobBoredText;
    if (!T || typeof T.toBlocks !== "function") return [];
    var blocks = T.toBlocks(jd);
    var sections = [];
    var cur = null;
    function open(heading) {
      cur = { heading: heading || "", body: "", bullets: [] };
      sections.push(cur);
    }
    blocks.forEach(function (b) {
      if (b.kind === "heading") { open(b.text); return; }
      if (!cur) open("");
      if (b.kind === "p") cur.body = cur.body ? cur.body + "\n\n" + b.text : b.text;
      else if (b.kind === "bullets") cur.bullets = cur.bullets.concat(b.items);
    });
    return sections;
  }

  function _daysBetween(aMs, bMs) {
    if (!Number.isFinite(aMs) || !Number.isFinite(bMs)) return null;
    return Math.round((aMs - bMs) / (24 * 60 * 60 * 1000));
  }

  function _stageEntryMs(rec, _nowMs) {
    // Best-effort: applied stage uses appliedAt, interview stages use interviewAt-7d as a stand-in.
    if (rec.stage === "applied" && Number.isFinite(rec.appliedAtMs)) return rec.appliedAtMs;
    if ((rec.stage === "phone-screen" || rec.stage === "interviewing") && Number.isFinite(rec.interviewAtMs)) {
      return rec.interviewAtMs - 7 * 24 * 60 * 60 * 1000;
    }
    return null;
  }

  /* Tags arrive either as a JSON array (structured, may contain commas and
     semicolons inside a single tag — "Austin, TX") or as the legacy
     comma/semicolon-delimited Sheet string. Probe for JSON first so a
     structured tag is never shredded into fragments. */
  function _parseTagsFromCard(card) {
    if (!card) return [];
    var T = root.JobBoredText;
    var tagsAttr = _attr(card, "data-tags");
    if (tagsAttr) {
      var trimmed = tagsAttr.trim();
      if (trimmed.charAt(0) === "[") {
        try {
          var arr = JSON.parse(trimmed);
          if (Array.isArray(arr)) {
            return arr
              .map(function (t) { return T ? T.normalizeInline(T.itemText(t)) : String(t || "").trim(); })
              .filter(Boolean);
          }
        } catch (e) { /* legacy string form below */ }
      }
      return tagsAttr.split(/[,;|]+/).map(function (t) { return t.trim(); }).filter(Boolean);
    }
    var chips = card.querySelectorAll(".skill-chip, .kanban-card__tag");
    var out = [];
    chips.forEach(function (c) {
      var t = (c.textContent || "").trim();
      if (t) out.push(t);
    });
    return out;
  }

  function _parseLinksFromCard(card) {
    if (!card) return [];
    var out = [];
    var jobUrl = _attr(card, "data-job-url") || _attr(card, "data-url");
    if (jobUrl) out.push({ label: "Posting", href: jobUrl });
    // try anchors within card
    var anchors = card.querySelectorAll("a[href]");
    var seen = Object.create(null);
    out.forEach(function (l) { seen[l.href] = 1; });
    anchors.forEach(function (a) {
      var href = a.getAttribute("href") || "";
      if (!href || seen[href]) return;
      if (href.charAt(0) === "#") return;
      var label = (a.textContent || href).trim();
      if (label.length > 40) label = label.slice(0, 38) + "…";
      out.push({ label: label, href: href });
      seen[href] = 1;
    });
    return out.slice(0, 8);
  }

  function _parseContactsFromCard(card) {
    if (!card) return [];
    var contactsAttr = _attr(card, "data-contacts");
    if (!contactsAttr) return [];
    try {
      var parsed = JSON.parse(contactsAttr);
      if (Array.isArray(parsed)) {
        return parsed.map(function (c) {
          return {
            name: String((c && c.name) || ""),
            role: String((c && c.role) || ""),
            note: String((c && c.note) || ""),
            when: String((c && c.when) || ""),
          };
        }).filter(function (c) { return c.name; });
      }
    } catch (e) { /* */ }
    return [];
  }

  function _parseDeadlineFromCard(card, nowMs) {
    if (!card) return null;
    var dueAttr = _attr(card, "data-deadline") || _attr(card, "data-follow-up");
    if (!dueAttr) return null;
    var ms = _parseDateMaybe(dueAttr);
    if (!Number.isFinite(ms)) return null;
    var daysUntil = _daysBetween(ms, nowMs);
    var label = _attr(card, "data-deadline-label") || "DEADLINE";
    return { label: label, dueDate: dueAttr, daysUntil: daysUntil };
  }

  function _parseNotesFromCard(card) {
    if (!card) return null;
    var ta = card.querySelector(".drawer-notes__input");
    var body = "";
    if (ta) body = String(ta.value || ta.textContent || "").trim();
    if (!body) {
      var attr = _attr(card, "data-notes");
      if (attr) body = String(attr).trim();
    }
    if (!body) return null;
    // editedAt is optional — the v2 card does not emit data-notes-edited-at,
    // so leave it as an empty string. Trim defensively to avoid double-spaces
    // when consumers render "EDITED <editedAt> · ONLY VISIBLE TO YOU".
    var editedAt = String(_attr(card, "data-notes-edited-at") || "").trim();
    return { body: body, editedAt: editedAt };
  }

  /* A talking point may legitimately contain a semicolon ("Shipped X; grew
     Y 40%"). When the value is multi-line, newlines are the author's real
     separator and the inline punctuation is content — only fall back to
     splitting on ";"/"·" for a single-line legacy blob. */
  function _parseTalkingPointsFromCard(card) {
    if (!card) return [];
    var raw = _attr(card, "data-talking-points");
    if (!raw) return [];
    var T = root.JobBoredText;
    var parts = /\n/.test(raw) ? String(raw).split(/\n+/) : String(raw).split(/[;·]/);
    return parts.map(function (s) {
      return T ? T.stripListGlyph(T.normalizeInline(s)) : s.trim().replace(/^[-*•]\s+/, "");
    }).filter(Boolean);
  }

  function _parseEmploymentFromCard(card) {
    if (!card) return "";
    var emp = _attr(card, "data-employment");
    if (emp) return emp;
    var typeEl = card.querySelector(".role-fact__value--type");
    return typeEl ? (typeEl.textContent || "").trim() : "";
  }

  function _parseLocationFromCard(card) {
    if (!card) return "";
    var loc = _attr(card, "data-location");
    if (loc) return loc;
    var locEl = card.querySelector(".role-fact__value--location");
    return locEl ? (locEl.textContent || "").trim() : "";
  }

  function _parseSourceFromCard(card) {
    if (!card) return "";
    var src = _attr(card, "data-source") || _attr(card, "data-found-via");
    return src || "";
  }

  function _parseAppliedAtFromCard(card) {
    if (!card) return "";
    var raw = _attr(card, "data-applied-at") || "";
    return raw;
  }

  function _parseTaglineFromCard(card) {
    if (!card) return "";
    var t = _attr(card, "data-company-tagline") || _attr(card, "data-tagline");
    return t || "";
  }

  function _parseJsonArrayAttr(card, name) {
    if (!card) return [];
    var raw = _attr(card, name);
    if (!raw) return [];
    try {
      var parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        var T = root.JobBoredText;
        /* Items may be objects ({ text: … }) from a newer scraper, and legacy
           cache entries still carry markdown and HTML entities. */
        return parsed
          .map(function (s) {
            return T
              ? T.stripListGlyph(T.normalizeInline(T.itemText(s)))
              : String(s == null ? "" : s).trim();
          })
          .filter(Boolean);
      }
    } catch (e) { /* fall through */ }
    return [];
  }

  /* Read the drawer-parity AI enrichment payload that app.js renders onto
     the kanban card. All fields are optional; when none are present, the
     enrichment block stays empty and the Brief falls back to whatever
     plain data-jd-snippet provides. */
  function _parseEnrichmentFromCard(card) {
    if (!card) {
      return {
        roleInOneLine: "", postingSummary: "", fitAngle: "", fitAssessment: "",
        mustHaves: [], niceToHaves: [], responsibilities: [],
        toolsAndStack: [], extraKeywords: [], talkingPoints: [],
        atsFitScore: null, atsFitRationale: "",
        requirements: [], skills: [],
        status: "", source: "", enrichedAt: null, scrapeMethod: "",
        fallbackReason: "", parseMode: "",
      };
    }
    var atsFitScore = _firstNumber(_attr(card, "data-ats-fit-score"));
    if (atsFitScore != null) {
      atsFitScore = Number.isFinite(atsFitScore)
        ? Math.max(0, Math.min(100, Math.round(atsFitScore)))
        : null;
    }
    /* Legacy cache self-heal (spec D2): attributes written before the text
       pipeline landed still hold markdown and HTML entities. Normalize on
       read so old cards render as cleanly as freshly enriched ones. */
    var T = root.JobBoredText;
    var _inline = function (v) {
      var raw = String(v == null ? "" : v).trim();
      return T ? T.normalizeInline(raw) : raw;
    };
    var _multi = function (v) {
      var raw = String(v == null ? "" : v).trim();
      return T ? T.normalizeMultiline(raw) : raw;
    };
    return {
      roleInOneLine: _inline(_attr(card, "data-role-in-one-line")),
      postingSummary: _multi(_attr(card, "data-posting-summary")),
      fitAngle: _multi(_attr(card, "data-fit-angle")),
      fitAssessment: _multi(_attr(card, "data-fit-assessment")),
      mustHaves: _parseJsonArrayAttr(card, "data-must-haves"),
      niceToHaves: _parseJsonArrayAttr(card, "data-nice-to-haves"),
      responsibilities: _parseJsonArrayAttr(card, "data-responsibilities"),
      toolsAndStack: _parseJsonArrayAttr(card, "data-tools-and-stack"),
      requirements: _parseJsonArrayAttr(card, "data-requirements"),
      skills: _parseJsonArrayAttr(card, "data-skills"),
      extraKeywords: _parseJsonArrayAttr(card, "data-extra-keywords"),
      talkingPoints: _parseJsonArrayAttr(card, "data-ai-talking-points"),
      atsFitScore: atsFitScore,
      atsFitRationale: _inline(_attr(card, "data-ats-fit-rationale")),
      status: String(_attr(card, "data-enrichment-status") || "").trim(),
      /* Provenance (P0-C). Absent attributes stay "" and the dossier
         classifier reads that as 'unknown' — never as posting-grounded. */
      source: String(_attr(card, "data-enrichment-source") || "").trim(),
      enrichedAt: _toEpochMs(_attr(card, "data-enriched-at")),
      /* How the posting text was obtained (ats-api, gemini-url-context, …).
         The Case shows it so a thin scrape is legible as a thin scrape. */
      scrapeMethod: String(_attr(card, "data-scrape-method") || "").trim(),
      fallbackReason: String(_attr(card, "data-enrichment-fallback") || "").trim(),
      parseMode: String(_attr(card, "data-enrichment-parse-mode") || "").trim(),
    };
  }

  function getRoleViewModel(jobKey, opts) {
    var doc = (opts && opts.doc) || (typeof document !== "undefined" ? document : null);
    var nowMs = (opts && Number.isFinite(opts.nowMs)) ? opts.nowMs : Date.now();
    var key = String(jobKey == null ? "" : jobKey);

    var EMPTY_JOB = {
      jobKey: key, role: "", company: "", companyTagline: "",
      location: "", employment: "",
      stage: "", daysInStage: null, appliedAt: "", source: "",
      editLock: "",
      fitScore: null, salary: null, tags: [],
      postedAt: "", closesAt: "", postingSalary: "",
      jdSnippet: "", jdSections: [],
      deadline: null, notes: null,
      contact: "Unknown", lastHeardFrom: "", replied: "Unknown", followUpDate: "",
      contacts: [], links: [],
      /* Case fields (spec §4) — present and empty, never absent, so the
         renderer never has to distinguish "no card" from "no value". */
      priority: "", favorite: false, logoUrl: "", matchScore: null,
      requirements: [], skills: [], foundAt: "", talkingPoints: [],
      enrichment: _parseEnrichmentFromCard(null),
    };

    if (!doc) return { job: EMPTY_JOB };

    var card = _findCardByStableKey(doc, key, opts);
    if (!card) return { job: EMPTY_JOB };

    var rec = _readCard(card);
    var jd = rec.jdSnippet || "";

    var stageEntry = _stageEntryMs(rec, nowMs);
    var daysInStage = stageEntry != null ? Math.max(0, _daysBetween(nowMs, stageEntry) || 0) : null;

    var jdSections = _splitJdSections(jd);
    if (!jdSections.length && jd) {
      jdSections = [{ heading: "", body: jd, bullets: [] }];
    }
    // Talking points fallback: if no JD snippet was provided but the card
    // carries data-talking-points, surface them as a synthetic section.
    if (!jd) {
      var tp = _parseTalkingPointsFromCard(card);
      if (tp.length) {
        jdSections = [{ heading: "Why you", body: "", bullets: tp }];
      }
    }

    var enrichment = _parseEnrichmentFromCard(card);

    /* Recruiter CRM fields (P0-D). "Unknown" is a real value here: a blank
       contact or an unanswered did-they-reply must never render as a
       confident "No". */
    var recruiterContacts = _parseContactsFromCard(card);
    var replyAttr = _attr(card, "data-replied").toLowerCase();
    var recruiterReply = replyAttr === "yes"
      ? "Yes"
      : replyAttr === "no"
        ? "No"
        : "Unknown";
    /* The Case reads data-reply-flag (the raw Sheet value). Fall back to the
       legacy data-replied attribute so a card rendered before this seam —
       or by an older cached board — still reports a definite "No". */
    var caseReply = (function () {
      var raw = String(_attr(card, "data-reply-flag") || "").trim();
      if (/^(yes|replied|y)$/i.test(raw)) return "Yes";
      if (/^no$/i.test(raw)) return "No";
      return recruiterReply;
    })();

    /* Merge sheet tags with the AI-derived extraKeywords, dedup'd
       case-insensitively. The drawer composes the same union, so the
       Dossier surfaces the same tag set. */
    var baseTags = _parseTagsFromCard(card);
    var mergedTags = (function () {
      var seen = Object.create(null);
      var out = [];
      var push = function (t) {
        var s = String(t || "").trim();
        if (!s) return;
        var k = s.toLowerCase();
        if (seen[k]) return;
        seen[k] = 1;
        out.push(s);
      };
      baseTags.forEach(push);
      enrichment.extraKeywords.forEach(push);
      return out;
    })();

    return {
      job: {
        jobKey: rec.jobKey,
        role: rec.role,
        company: rec.company,
        companyTagline: _parseTaglineFromCard(card),
        location: _parseLocationFromCard(card),
        employment: _parseEmploymentFromCard(card),
        stage: rec.stage,
        daysInStage: daysInStage,
        appliedAt: _parseAppliedAtFromCard(card),
        source: _parseSourceFromCard(card),
        editLock: String(_attr(card, "data-edit-lock") || "").trim(),
        fitScore: rec.fitScore,
        salary: rec.salary,
        tags: mergedTags,
        postedAt: String(_attr(card, "data-posted-at") || "").trim(),
        closesAt: String(_attr(card, "data-closes-at") || "").trim(),
        postingSalary: String(_attr(card, "data-posting-salary") || "").trim(),
        jdSnippet: _truncate(jd, 160),
        jdSections: jdSections,
        deadline: _parseDeadlineFromCard(card, nowMs),
        notes: _parseNotesFromCard(card),
        contact: recruiterContacts.length
          ? String(recruiterContacts[0].name || recruiterContacts[0].email || "").trim() || "Unknown"
          : "Unknown",
        lastHeardFrom: _attr(card, "data-last-contact"),
        replied: caseReply,
        followUpDate: _attr(card, "data-follow-up"),
        contacts: recruiterContacts,
        links: _parseLinksFromCard(card),
        /* Case fields (spec §4). */
        priority: String(_attr(card, "data-priority") || "").trim(),
        favorite: String(_attr(card, "data-favorite") || "").toLowerCase() === "yes",
        logoUrl: String(_attr(card, "data-logo-url") || "").trim(),
        matchScore: _firstNumber(_attr(card, "data-match-score")),
        requirements: _parseJsonArrayAttr(card, "data-requirements"),
        skills: _parseJsonArrayAttr(card, "data-skills"),
        foundAt: rec.foundAt || "",
        talkingPoints: _parseTalkingPointsFromCard(card),
        /* AI enrichment from the Cheerio scrape + Gemini call.
           Optional; empty strings / arrays when the role hasn't been
           enriched yet (status="" or "loading"). */
        enrichment: enrichment,
      },
    };
  }

  function getLetterViewModel(jobKey, opts) {
    var doc = (opts && opts.doc) || (typeof document !== "undefined" ? document : null);
    var key = String(jobKey == null ? "" : jobKey);
    var emptyAts = _scoreAts("", "");

    if (!doc) {
      return {
        job: { jobKey: key, role: "", company: "", jdSnippet: "", salary: null },
        draft: "",
        ats: emptyAts,
        suggestions: _suggestionsFor(emptyAts),
      };
    }

    var card = _findCardByStableKey(doc, key, opts);
    if (!card) {
      return {
        job: { jobKey: key, role: "", company: "", jdSnippet: "", salary: null },
        draft: "",
        ats: emptyAts,
        suggestions: _suggestionsFor(emptyAts),
      };
    }
    var rec = _readCard(card);
    var draft = rec.draft || "";
    var jd = rec.jdSnippet || "";
    var atsResult = _scoreAts(jd, draft);

    return {
      job: {
        jobKey: rec.jobKey,
        role: rec.role,
        company: rec.company,
        jdSnippet: _truncate(jd, 240),
        salary: rec.salary,
      },
      draft: draft,
      ats: atsResult,
      suggestions: _suggestionsFor(atsResult),
    };
  }

  /* ----- expose ----- */
  _ensureAtsGlobal();

  var api = {
    getDawnViewModel: getDawnViewModel,
    buildLeads: buildLeads,
    buildRecap: buildRecap,
    buildMomentum: buildMomentum,
    buildLetGo: buildLetGo,
    isColdApplication: isColdApplication,
    snapshotOf: snapshotOf,
    freshnessOf: freshnessOf,
    DEFAULT_GOALS: DEFAULT_GOALS,
    getPipelineViewModel: getPipelineViewModel,
    getRoleViewModel: getRoleViewModel,
    getLetterViewModel: getLetterViewModel,
    normalizeFitUnits: normalizeFitUnits,
    formatFitLabel: formatFitLabel,
    STAGE_ORDER: STAGE_ORDER,
    PIPELINE_STAGES: PIPELINE_STAGES,
    // Shared with today-data.js so the Today queue and the pipeline VM cannot
    // disagree about what "reply" / "prep" / "stale" mean on the same card.
    computeFlag: computeFlag,
    _internal: {
      readHeroFromDom: readHeroFromDom,
      readHero: readHero,
      cardRecords: _cardRecords,
      jobsFromCards: jobsFromCards,
      buildFunnel: buildFunnel,
      buildActivity: buildActivity,
      buildNoticings: buildNoticings,
      buildHeadline: buildHeadline,
      readCard: _readCard,
      computeFlag: computeFlag,
    },
  };
  root.JobBoredDawn = root.JobBoredDawn || {};
  root.JobBoredDawn.data = api;

  /* ============================================================
     Self-test — runs once on load, asserts shape on synthetic DOM.
     Fails silently in production; logs only on shape mismatch.
     ============================================================ */
  (function selfTest() {
    try {
      if (typeof document === "undefined" || !document.implementation) return;
      var d = document.implementation.createHTMLDocument("dawn-self-test");
      d.body.innerHTML = [
        '<span id="briefDate">Mon, May 6, 2026</span>',
        '<div id="briefStats">',
        '  <div class="stat-card"><span class="stat-card__value">3</span><span class="stat-card__sub">vs 1 prior week</span></div>',
        '  <div class="stat-card"><span class="stat-card__value">2</span><span class="stat-card__sub">vs 2 prior week</span></div>',
        '  <div class="stat-card"><span class="stat-card__value">1</span><span class="stat-card__sub">interviewing + screens</span></div>',
        '  <div class="stat-card"><span class="stat-card__value">1</span><span class="stat-card__sub">full pipeline</span></div>',
        '</div>',
        '<article class="kanban-card kanban-card--stage-applied" data-stable-key="0" data-index="0"><span class="kanban-card__title">SRE</span><span class="kanban-card__company">Acme</span></article>',
        '<article class="kanban-card kanban-card--stage-offer" data-stable-key="1" data-index="1"><span class="kanban-card__title">Backend</span><span class="kanban-card__company">Globex</span></article>',
        '<article class="kanban-card kanban-card--stage-new" data-stable-key="2" data-index="2"><span class="kanban-card__title">Platform</span><span class="kanban-card__company">Initech</span></article>',
      ].join("\n");
      var vm = getDawnViewModel({ doc: d });
      var ok =
        vm &&
        typeof vm.headline === "string" && vm.headline.length > 0 &&
        vm.hero && vm.hero.found && vm.hero.found.value === 3 &&
        vm.hero.offers.value === 1 &&
        Array.isArray(vm.funnel) && vm.funnel.length === STAGE_ORDER.length &&
        vm.total === 3 &&
        Array.isArray(vm.activity) && vm.activity.length === 3 &&
        Array.isArray(vm.noticings) && vm.noticings.length >= 1 &&
        vm.headline.toLowerCase().indexOf("offer") !== -1; // 1 offer should win priority
      if (!ok && typeof console !== "undefined" && console.warn) {
        console.warn("[dawn-data] self-test failed", vm);
      }
    } catch (e) {
      // never throw on load
    }
  })();

  /* ============================================================
     Self-test (Phase-1) — pipeline + letter view-models.
     ============================================================ */
  (function selfTestP1() {
    try {
      if (typeof document === "undefined" || !document.implementation) return;
      var d = document.implementation.createHTMLDocument("dawn-data-p1-test");
      var now = Date.parse("2026-05-06T12:00:00Z");
      var stale = new Date(now - 20 * 24 * 60 * 60 * 1000).toISOString();
      var fresh = new Date(now - 2 * 24 * 60 * 60 * 1000).toISOString();
      var soon  = new Date(now + 12 * 60 * 60 * 1000).toISOString();   // <48h
      var later = new Date(now + 7 * 24 * 60 * 60 * 1000).toISOString(); // >48h

      d.body.innerHTML = [
        // applied + stale
        '<article class="kanban-card kanban-card--stage-applied" data-stable-key="A1" data-index="0" data-applied-at="' + stale + '" data-fit="8" data-salary="$150k">',
        '  <span class="kanban-card__title">Senior SRE</span><span class="kanban-card__company">Acme</span>',
        '</article>',
        // applied + fresh (no flag)
        '<article class="kanban-card kanban-card--stage-applied" data-stable-key="A2" data-index="1" data-applied-at="' + fresh + '" data-fit="6">',
        '  <span class="kanban-card__title">Backend</span><span class="kanban-card__company">Globex</span>',
        '</article>',
        // phone-screen + prep window
        '<article class="kanban-card kanban-card--stage-phone-screen" data-stable-key="P1" data-index="2" data-interview-at="' + soon + '" data-fit="9">',
        '  <span class="kanban-card__title">Platform Eng</span><span class="kanban-card__company">Initech</span>',
        '</article>',
        // interviewing + scheduled
        '<article class="kanban-card kanban-card--stage-interviewing" data-stable-key="I1" data-index="3" data-interview-at="' + later + '" data-fit="7" data-note="Strong team">',
        '  <span class="kanban-card__title">Staff</span><span class="kanban-card__company">Hooli</span>',
        '</article>',
        // offer
        '<article class="kanban-card kanban-card--stage-offer" data-stable-key="O1" data-index="4" data-fit="10">',
        '  <span class="kanban-card__title">Principal</span><span class="kanban-card__company">Pied Piper</span>',
        '</article>',
        // replied (any stage)
        '<article class="kanban-card kanban-card--stage-applied" data-stable-key="R1" data-index="5" data-replied="yes" data-applied-at="' + fresh + '">',
        '  <span class="kanban-card__title">Lead</span><span class="kanban-card__company">Vandelay</span>',
        '</article>',
        // untriaged "new"
        '<article class="kanban-card kanban-card--stage-new" data-stable-key="N1" data-index="6" data-fit="4" data-found-at="2026-05-04">',
        '  <span class="kanban-card__title">Junior</span><span class="kanban-card__company">Stark</span>',
        '</article>',
        '<article class="kanban-card kanban-card--stage-new" data-stable-key="N2" data-index="7" data-fit="9" data-found-at="2026-05-05">',
        '  <span class="kanban-card__title">Senior</span><span class="kanban-card__company">Wayne</span>',
        '</article>',
        // letter draft target
        '<article class="kanban-card kanban-card--stage-applied" data-stable-key="L1" data-index="8" data-applied-at="' + fresh + '" data-jd-snippet="We need a senior backend engineer who has shipped distributed systems. Required: Go, Kubernetes, Postgres." data-letter-draft="I led a migration to Kubernetes and Go, mentored four engineers, owned reliability for Postgres, and shipped weekly.">',
        '  <span class="kanban-card__title">Senior BE</span><span class="kanban-card__company">Cyberdyne</span>',
        '</article>',
      ].join("\n");

      var pipe = getPipelineViewModel({ doc: d, nowMs: now });
      var stages = pipe.stages.reduce(function (m, s) { m[s.key] = s; return m; }, {});
      var flag = function (key, jobKey) {
        var s = stages[key];
        if (!s) return "MISSING_STAGE";
        for (var i = 0; i < s.cards.length; i++) {
          if (s.cards[i].jobKey === jobKey) return s.cards[i].flag;
        }
        return "MISSING_CARD";
      };

      var pipeOk =
        pipe && Array.isArray(pipe.stages) && pipe.stages.length === 9 &&
        pipe.stages[0].key === "new" &&
        pipe.stages[8].key === "expired" &&
        pipe.empty === false &&
        flag("applied", "A1") === "stale" &&
        flag("applied", "A2") === null &&
        flag("phone-screen", "P1") === "prep" &&
        flag("interviewing", "I1") === "scheduled" &&
        flag("offer", "O1") === "offer" &&
        flag("applied", "R1") === "reply" &&
        // untriaged sorted by fit DESC: N2(9) before N1(4)
        Array.isArray(pipe.untriaged) && pipe.untriaged.length === 2 &&
        pipe.untriaged[0].jobKey === "N2" &&
        pipe.untriaged[1].jobKey === "N1" &&
        // shape: salary forwarded
        stages.applied.cards.some(function (c) { return c.jobKey === "A1" && c.salary === "$150k" && c.fitScore === 8; }) &&
        // note forwarded as null when absent, present when set
        stages.interviewing.cards[0].note === "Strong team";

      var role = getRoleViewModel("L1", { doc: d, nowMs: now });
      var roleOk =
        role && role.job && role.job.jobKey === "L1" &&
        role.job.role === "Senior BE" && role.job.company === "Cyberdyne" &&
        Array.isArray(role.job.jdSections) && role.job.jdSections.length >= 1 &&
        Array.isArray(role.job.tags) && Array.isArray(role.job.contacts) &&
        Array.isArray(role.job.links);
      var roleMiss = getRoleViewModel("does-not-exist", { doc: d });
      var roleMissOk = roleMiss && roleMiss.job && roleMiss.job.jobKey === "does-not-exist" && roleMiss.job.role === "";

      var letter = getLetterViewModel("L1", { doc: d });
      var letterOk =
        letter && letter.job && letter.job.jobKey === "L1" &&
        letter.job.role === "Senior BE" && letter.job.company === "Cyberdyne" &&
        typeof letter.draft === "string" && letter.draft.length > 0 &&
        letter.ats && typeof letter.ats.score === "number" &&
        letter.ats.score >= 0 && letter.ats.score <= 100 &&
        letter.ats.length && letter.ats.length.target[0] === 200 &&
        Array.isArray(letter.suggestions) && letter.suggestions.length >= 1 &&
        ["tighten","evidence","honest","trim"].indexOf(letter.suggestions[0].kind) !== -1;

      // missing-key path: empty draft, ats present, suggestions present
      var miss = getLetterViewModel("does-not-exist", { doc: d });
      var missOk = miss && miss.draft === "" && miss.ats && Array.isArray(miss.suggestions);

      // empty-doc path
      var emptyDoc = document.implementation.createHTMLDocument("empty");
      var pipeEmpty = getPipelineViewModel({ doc: emptyDoc });
      var emptyOk = pipeEmpty && pipeEmpty.empty === true && pipeEmpty.stages.length === 9 && pipeEmpty.untriaged.length === 0;
      var atsA = root.JobBoredAts && root.JobBoredAts.score({ jd: "python aws", draft: "I worked with python and aws" });
      var atsB = root.JobBoredAts && root.JobBoredAts.score({ jd: "python aws", draft: "I worked with python and aws" });
      var atsOk = typeof atsA === "number" && atsA === atsB && atsA >= 0 && atsA <= 100;

      if (typeof console !== "undefined") {
        if (pipeOk && letterOk && roleOk && roleMissOk && missOk && emptyOk && atsOk && console.log) {
          console.log("[dawn-data:p1] self-test pass");
        } else if (console.warn) {
          console.warn("[dawn-data:p1] self-test fail", { pipeOk: pipeOk, letterOk: letterOk, roleOk: roleOk, roleMissOk: roleMissOk, missOk: missOk, emptyOk: emptyOk, atsOk: atsOk, pipe: pipe, letter: letter, role: role });
        }
      }

      /* --------- P2: role VM with full v2 data-* attribute set --------- */
      try {
        var d2 = document.implementation.createHTMLDocument("dawn-data-p2-test");
        var appliedAt = new Date(now - 10 * 24 * 60 * 60 * 1000).toISOString();
        var followUp = new Date(now + 5 * 24 * 60 * 60 * 1000).toISOString();
        var contacts = JSON.stringify([
          { name: "Ada Lovelace", role: "Eng Manager", note: "warm intro", when: "2026-05-03" }
        ]);
        d2.body.innerHTML = [
          '<article class="kanban-card kanban-card--stage-applied"',
          ' data-stable-key="FULL" data-index="0"',
          ' data-jd-snippet="Senior backend role.\n\nRequirements:\n- Go\n- Postgres"',
          ' data-notes="  spoke with recruiter  "',
          ' data-location="Remote (US)"',
          ' data-salary="$180k–$210k"',
          ' data-job-url="https://example.com/jobs/42"',
          ' data-source="ATS — Greenhouse"',
          ' data-applied-at="' + appliedAt + '"',
          ' data-follow-up="' + followUp + '"',
          ' data-tags="Go,Postgres,Kubernetes"',
          ' data-fit="8"',
          ' data-replied="yes"',
          ' data-talking-points="Shipped distributed systems · Led Postgres migration · Mentored four engineers"',
          " data-contacts='" + contacts + "'",
          ' data-company-tagline="Distributed systems for builders"',
          ' data-employment="Full-time"',
          '>',
          '  <span class="kanban-card__title">Senior Backend</span>',
          '  <span class="kanban-card__company">Cyberdyne</span>',
          '</article>',
        ].join("\n");

        var fullRole = getRoleViewModel("FULL", { doc: d2, nowMs: now });
        var j = fullRole && fullRole.job;
        var fullOk =
          !!j &&
          j.jobKey === "FULL" &&
          j.role === "Senior Backend" &&
          j.company === "Cyberdyne" &&
          j.companyTagline === "Distributed systems for builders" &&
          j.location === "Remote (US)" &&
          j.employment === "Full-time" &&
          j.stage === "applied" &&
          j.daysInStage === 10 &&
          j.appliedAt === appliedAt &&
          j.source === "ATS — Greenhouse" &&
          j.fitScore === 8 &&
          j.salary === "$180k–$210k" &&
          Array.isArray(j.tags) && j.tags.length === 3 && j.tags[0] === "Go" &&
          typeof j.jdSnippet === "string" && j.jdSnippet.length > 0 &&
          Array.isArray(j.jdSections) && j.jdSections.length >= 1 &&
          j.deadline && j.deadline.dueDate === followUp &&
          j.notes && j.notes.body === "spoke with recruiter" && j.notes.editedAt === "" &&
          Array.isArray(j.contacts) && j.contacts.length === 1 && j.contacts[0].name === "Ada Lovelace" &&
          Array.isArray(j.links) && j.links.length >= 1 && j.links[0].href === "https://example.com/jobs/42";

        // Talking-points fallback: same card without data-jd-snippet should produce a "Why you" section.
        var d3 = document.implementation.createHTMLDocument("dawn-data-p2-tp");
        d3.body.innerHTML = [
          '<article class="kanban-card kanban-card--stage-applied"',
          ' data-stable-key="TP" data-index="0"',
          ' data-talking-points="Point one\nPoint two · Point three"',
          '>',
          '  <span class="kanban-card__title">Role</span>',
          '  <span class="kanban-card__company">Co</span>',
          '</article>',
        ].join("\n");
        var tpRole = getRoleViewModel("TP", { doc: d3, nowMs: now });
        var tpOk = tpRole && tpRole.job && Array.isArray(tpRole.job.jdSections) &&
          tpRole.job.jdSections.length === 1 &&
          tpRole.job.jdSections[0].heading === "Why you" &&
          tpRole.job.jdSections[0].bullets.length === 3;

        if (typeof console !== "undefined") {
          if (fullOk && tpOk && console.log) {
            console.log("[dawn-data:p2] role-shape ok");
          } else if (console.warn) {
            console.warn("[dawn-data:p2] role-shape fail", { fullOk: fullOk, tpOk: tpOk, fullRole: fullRole, tpRole: tpRole });
          }
        }
      } catch (eP2) {
        if (typeof console !== "undefined" && console.warn) {
          console.warn("[dawn-data:p2] role-shape fail (threw)", eP2 && eP2.message);
        }
      }
    } catch (e) {
      // never throw on load
    }
  })();
})(typeof window !== "undefined" ? window : globalThis);
