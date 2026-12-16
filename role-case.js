/* ============================================================
   role-case.js — The Case renderer (spec §2.1, §5, §7)
   window.JobBoredCase.render(mount, model). String templates,
   escape exactly once; role.js wires every data-action.
   ============================================================ */
(function (root) {
  "use strict";

  function esc(s) { return root.JobBoredText.escapeHtml(s); }
  function attr(s) { return root.JobBoredText.escapeAttr(s); }
  /* P2-7: the source tags were the engineering reliability legend shipped as
     UI with no key. Each one now says, in words, where the fact came from.
     P1-4: they are decoration for the eye — a screen reader that reads every
     chip hears ~10 stray tokens per dossier, so the chip is aria-hidden and
     the source is folded into the owning tile's own label instead. */
  var SRC_WORDS = { sheet: "from your sheet", scrape: "from the posting", ai: "written by AI", derived: "matched here", files: "your files" };
  function srcWords(kind) { return SRC_WORDS[kind] || kind; }
  function src(kind, extra) { return '<span class="case__src case__src--' + esc(kind) + '" aria-hidden="true">' + esc(extra || srcWords(kind)) + "</span>"; }
  /* PAINT D: the bean that sits in every empty, waiting and error state
     (.jb-empty, JB-UI.md). Decorative: the state's own words carry it. */
  function stateBean(mood, size) { return '<jb-bean class="jb-empty__bean" mood="' + mood + '" size="' + (size || "md") + '" decorative></jb-bean>'; }
  /* The fit plate's waiting cell keeps its words first (they are what the
     live region announces); the bean floats to the start of the line. */
  function fitWait(mood) { return '<span class="jb-empty case__fit-wait">' + stateBean(mood, "sm") + "</span>"; }
  function safeHref(h) { var s = String(h || "").trim(); return /^https?:|^mailto:/i.test(s) ? s : ""; }
  function previewFixture() {
    return root.JBRoleWorkflowFixture && root.JBRoleWorkflowFixture.enabled();
  }

  function postingHref(url) {
    return previewFixture() ? root.JBRoleWorkflowFixture.displayLink(url) : safeHref(url);
  }
  var GUARDS = ' autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false"';

  function editInput(field, value, cls, label, extra) {
    return '<input type="text" class="' + cls + '" data-action="edit-field" data-field="' + field + '"' +
      ' data-original="' + attr(value) + '" value="' + attr(value) + '" aria-label="' + attr(label) + '"' + (extra || "") + GUARDS + ">";
  }
  /* The title WRAPS. TEARDOWN §7 measured 81px of a real 57-character posting
     title unreachable inside an `<input width: 100%>` — no ellipsis, no wrap,
     no way to read it, and the deficit grows as the frame narrows. SPEC §5.2
     sanctions a `<textarea rows="1">` as the lower-risk form of
     display-then-edit: role.js's keydown and commit wiring already accept
     TEXTAREA, so the frozen edit-field contract is untouched — including
     data-original as the no-op baseline — and the text simply wraps. */
  function editText(field, value, cls, label) {
    return '<textarea class="' + cls + '" rows="1" data-action="edit-field" data-field="' + field + '"' +
      ' data-original="' + attr(value) + '" aria-label="' + attr(label) + '"' + GUARDS + ">" + esc(value) + "</textarea>";
  }

  function renderRail(m) {
    var id = m.identity;
    var logo = id.logoUrl && safeHref(id.logoUrl)
      ? '<img class="case__logo" src="' + attr(id.logoUrl) + '" alt="">'
      : '<div class="case__logo case__logo--mono">' + esc((id.company || "?").charAt(0).toUpperCase()) + "</div>";
    var meta = [];
    var closesIn = id.closesInDays;
    /* P0-B: Greenhouse and LinkedIn mirrors routinely carry a validThrough ~30
       days after posting on roles that stay live for months, so a deeply
       negative value is a stale feed, not a closed posting — the pill is
       suppressed below -30 days. And getPostingHealth returns "open" for any
       active row with an http link, having verified nothing, so it never gets
       to print "Posting open" beside a close date already in the past. */
    var closesSoon = closesIn != null && closesIn <= 14 && closesIn >= -30;
    /* Spec §5: all four rail identity fields edit in place. Location and
       salary are borderless inline inputs on the navy rail — the same
       edit-field contract role.js wires for title and company, not the
       read-only text the first cut shipped. Both render even when empty so
       a missing fact can be filled in without leaving the dossier. */
    meta.push(editInput("location", id.location, "case__fact-input", "Location", ' placeholder="Location"'));
    if (id.employment) meta.push(esc(id.employment));
    /* The posting's own salary is a scrape, not the user's data: it stands in
       as the placeholder so the empty input reads as a fact the sheet has yet
       to confirm, and the `scrape` tag says where the number came from. */
    var salaryHint = !id.salary && id.postingSalary ? id.postingSalary : "Add salary";
    meta.push(editInput("salary", id.salary, "case__fact-input", "Salary", ' placeholder="' + attr(salaryHint) + '"'));
    if (!id.salary && id.postingSalary) meta.push(src("scrape"));
    if (id.source) meta.push("via " + esc(id.source));
    /* DOSSIER-01: an identity the classifier will not ground in the posting is
       said so on the rail, never left to read like a scraped fact. */
    if (m.provenance && m.provenance.inferredIdentity) meta.push(src("inferred"));
    if (id.foundAt) meta.push("Found " + esc(id.foundAt));
    if (id.postedAt) meta.push("Posted " + esc(id.postedAt));
    /* A closing date the hunter still has time on is a meta line; one that is
       near or past is a pill instead — never both, or the same date reads as
       two facts. */
    if (id.closesAt && !closesSoon) meta.push("Closes " + esc(id.closesAt));
    if (id.priority) meta.push("Priority <b>" + esc(id.priority.charAt(0).toUpperCase() + id.priority.slice(1)) + "</b>");
    if (id.favorite) meta.push("<b>&#9733;</b> Favorite");
    var pills = "";
    if (m.nextAction) {
      var d = m.nextAction.daysUntil;
      var when = d == null ? "" : (d < 0 ? " · " + Math.abs(d) + "d overdue" : d === 0 ? " · today" : " · in " + d + " day" + (d === 1 ? "" : "s"));
      pills += '<span class="case__pill case__pill--due"><span class="case__dot case__dot--amber"></span>Follow-up ' + esc(m.nextAction.followUpAt) + esc(when) + "</span>";
    }
    if (closesSoon) {
      var closes = closesIn > 0
        ? "Closes in " + closesIn + " day" + (closesIn === 1 ? "" : "s")
        : (closesIn === 0 ? "Closes today" : "Closed " + Math.abs(closesIn) + " day" + (Math.abs(closesIn) === 1 ? "" : "s") + " ago");
      pills += '<span class="case__pill case__pill--due" data-pill="closes"><span class="case__dot case__dot--amber"></span>' + esc(closes) + "</span>";
    }
    if (m.health) {
      var cls = { verified: "open", closed: "expired", unavailable: "review" }[m.health.state] || "unchecked";
      pills += '<span class="case__pill case__pill--' + cls + '">' + (cls === "unchecked" ? "" : '<span class="case__dot case__dot--' + (cls === "open" ? "mint" : "crimson") + '"></span>') +
        esc(m.health.label) + (m.health.checkedAt ? " · checked " + esc(m.health.checkedAt.slice(0, 10)) : "") + "</span>";
    }
    var link = safeHref(m.posting && m.posting.url || id.link);
    /* `View posting` stays here and NOT in the docket: it is navigation, and
       it belongs with "via Ashby · found · posted" rather than with the
       controls that change this role. Keeping it out of the docket is also
       what makes six stage labels fit — it is ~125px, the difference between
       the whole funnel being visible at a 1220px frame and the last stage
       scrolling out of view (SPEC §5.1). */
    var view = link ? '<a class="case__cta" data-action="brief-view-posting" href="' + attr(link) + '" target="_blank" rel="noopener">View posting</a>' : "";
    /* P1-1: the dossier had no headings at all — lane titles were spans and
       the role's own name existed only as "Role title, edit text", so H-key
       navigation and the rotor returned an empty list. The heading is the
       masthead's own identity block, so H-key navigation lands on the title
       the eye is already reading; the spoken name is the visually-hidden span
       inside it, because the ink itself is an edit surface. */
    var heading = '<h2 class="case__title-h">' +
      '<span class="case__vh">' + esc((id.title || "Role") + (id.company ? " at " + id.company : "")) + "</span>" +
      editText("title", id.title, "case__title", "Role title") +
    "</h2>";
    return '<header class="case__rail">' + logo +
      '<div class="case__rail-id">' + heading +
        editInput("company", id.company, "case__company", "Company") +
        '<div class="case__meta">' + meta.map(function (x) { return "<span>" + x + "</span>"; }).join("") + "</div>" +
      "</div>" +
      '<div class="case__rail-right">' + pills + view + "</div>" +
    "</header>";
  }

  /* ---------------- the docket (SPEC §5.1) ----------------
     Sticky. Stage on the left, the controls that change this role on the
     right, and the live materials run in between. It is the surface that
     makes the reading layout work: the reader can be anywhere in the dossier
     and still act, where before the drafting buttons sat in the masthead and
     scrolled away after ~200px of a 1,956px-tall frame (TEARDOWN §5). */
  function elapsedWords(seconds) {
    var n = Number(seconds);
    if (!Number.isFinite(n) || n < 0) n = 0;
    var m = Math.floor(n / 60), s = Math.floor(n % 60);
    if (m === 0) return s + "s";
    return m + "m " + (s < 10 ? "0" + s : s) + "s";
  }
  var DOC_WORDS = { resume: "resume", cover_letter: "cover letter" };
  function docWords(type) { return DOC_WORDS[type] || "materials"; }
  /* The docket mirror and the ledger row render from the SAME manifest in the
     same render pass — two renderings of one run is how the overlay and the
     row came to disagree. This never polls. */
  function inflightChip(doc) {
    if (doc.status === "failed") {
      return '<button type="button" class="case__inflight case__inflight--failed" data-action="materials-retry"' +
        ' data-feature="' + attr(doc.type) + '" data-doc="' + attr(doc.type) + '"' +
        ' aria-label="' + attr("Retry the " + docWords(doc.type)) + '">' +
        esc(docWords(doc.type).charAt(0).toUpperCase() + docWords(doc.type).slice(1)) + " failed · retry</button>";
    }
    var word = /^queued$/i.test(doc.phase) ? "Queued" : "Drafting";
    return '<span class="case__inflight" role="status" aria-live="polite" data-doc="' + attr(doc.type) + '"' +
      ' data-phase="' + attr(doc.phase || "drafting") + '">' +
      '<span class="case__inflight-spin" aria-hidden="true"></span>' +
      esc(word + " " + docWords(doc.type) + " · " + elapsedWords(doc.elapsedSeconds)) + "</span>";
  }
  function docketAction(m, type, action, label, aria, primary) {
    var doc = (m.moves.materials || []).filter(function (d) { return d && d.type === type; })[0] || null;
    var down = m.moves.materialsServer === "down";
    if (down && doc && doc.status === "failed") {
      return '<span class="case__inflight case__inflight--failed" aria-describedby="case-materials-server">' + esc(label) + " failed · drafting server offline</span>";
    }
    /* The same request cannot be issued twice from the same surface: while a
       run is in flight its button IS the chip. */
    if (doc && (doc.status === "pending" || doc.status === "failed")) return inflightChip(doc);
    /* C12 (TA-06): with the materials server down the button is off, not a
       promise of a queue nothing will ever read. The Materials section says
       why and how to start it; the disabled control names the reason too. */
    return '<button type="button" class="case__btn' + (primary ? " case__btn--primary" : "") + '" data-action="' + action + '"' +
      ' aria-label="' + attr(down ? aria + " (the drafting server isn't running)" : aria) + '"' +
      (down ? ' disabled aria-describedby="case-materials-server"' : "") + ">" + esc(label) + "</button>";
  }
  function renderDocket(m, stages) {
    var actions = "";
    /* On a closed role the drafting actions are removed entirely — there is
       nothing to draft for a role that is over. */
    if (!m.stage.terminal && !m.workflow) {
      actions += docketAction(m, "cover_letter", "resume-cover", "Draft cover letter", "Draft a cover letter for this role", true);
      actions += docketAction(m, "resume", "resume-tailor", "Tailor resume", "Tailor your resume for this role", false);
    }
    /* `close-role` has been wired in role.js since the cutover and nothing
       ever rendered it, so the dossier had no close control at all. */
    actions += '<button type="button" class="case__btn case__btn--icon" data-action="close-role" aria-label="Close this role">&times;</button>';
    return '<div class="case__docket" role="group" aria-label="Role docket">' +
      renderStepper(m, stages) +
      '<div class="case__docket-actions">' + actions + "</div>" +
    "</div>";
  }

  /* ---------------- the verdict (SPEC §4) ----------------
     One derived sentence, assembled in role-case-model.js from fields the
     model already carries, then the numbers. The gap clause is the only
     emphasis in the line, and it is always the thing the reader can do
     something about. */
  function renderVerdict(m) {
    var v = m.verdict || {};
    var parts = [];
    if (v.standing) parts.push("<b>" + esc(v.standing) + ".</b>");
    if (v.gap) parts.push("<em>" + esc(v.gap) + "</em>");
    if (v.next) parts.push(esc(v.next) + ".");
    if (v.note) parts.push(esc(v.note));
    var fit = renderFit(m);
    var numbers = renderNumbers(m);
    if (!parts.length && !fit && !numbers) return "";
    return '<section class="case__verdict" aria-labelledby="case-verdict-h">' +
      '<h3 class="case__vh" id="case-verdict-h">Where this stands</h3>' +
      (parts.length ? '<p class="case__verdict-line">' + parts.join(" ") + "</p>" : "") +
      fit + numbers +
    "</section>";
  }

  /* DFIT: the fit instrument. One engraved dial carries the canonical
     score (column H, the only fit number), and up to three strip gauges
     beside it carry the evidence: reasons, requirements, keywords. Each
     gauge opens one full-width drawer beneath the plate, one at a time;
     layer 0 shows counts, layer 1 names the items, layer 2 quotes the
     evidence — nothing duplicated between layers. An absent input hides
     its readout; no readout ever renders 0, 0% or "Unknown" as a value. */
  var FIT_ARC = "M 30.72 140 A 80 80 0 1 1 169.28 140";
  function fitPoint(r, s) {
    var a = (150 + 24 * s) * Math.PI / 180;
    return [+(100 + r * Math.cos(a)).toFixed(2), +(100 + r * Math.sin(a)).toFixed(2)];
  }
  function fitPlural(n, word) { return n + " " + word + (Math.abs(n) === 1 ? "" : "s"); }
  /* DFIT-1: one builder per readout value, shared by the glance cell and
     the drawer heading, so a zero omitted in one is omitted in both. */
  function reasonsValueParts(r) {
    var parts = [];
    if (r.matches.length) parts.push({ n: r.matches.length, unit: "for", head: fitPlural(r.matches.length, "fit") });
    if (r.concerns.length) parts.push({ n: r.concerns.length, unit: "to watch", head: r.concerns.length + " to watch" });
    return parts;
  }
  function reqValueParts(req) {
    return req.met
      ? { head: String(req.met), tail: "of " + req.total + " met", small: true }
      : { head: "None", tail: "of " + req.total + " met", small: false };
  }
  function kwValueHead(kw) { return kw.percentage ? String(kw.percentage) : "<1"; }
  function fitDial(score, dial) {
    var ticks = "";
    for (var s = 0; s <= 10; s++) {
      var major = s === 5 || s === 8;
      var inner = fitPoint(major ? 60 : 64, s), outer = fitPoint(69, s);
      ticks += '<line class="case__fit-tick' + (major ? " case__fit-tick--major" : "") +
        '" x1="' + inner[0] + '" y1="' + inner[1] + '" x2="' + outer[0] + '" y2="' + outer[1] + '"/>';
      if (major) {
        var at = fitPoint(50, s);
        ticks += '<text class="case__fit-tick-label" x="' + at[0] + '" y="' + (at[1] + 3.5) + '" text-anchor="middle">' + s + "</text>";
      }
    }
    var idx = dial.index;
    return '<div class="case__fit-dial" role="img" aria-label="Fit score ' + score.value + " out of 10, " + esc(score.standing.toLowerCase()) + '" style="--fit-pct:' + dial.pct + '">' +
      '<svg viewBox="0 0 200 150" aria-hidden="true" focusable="false">' +
      '<path class="case__fit-zone case__fit-zone--low" d="' + FIT_ARC + '" pathLength="100"/>' +
      '<path class="case__fit-zone case__fit-zone--mid" d="' + FIT_ARC + '" pathLength="100"/>' +
      '<path class="case__fit-zone case__fit-zone--high" d="' + FIT_ARC + '" pathLength="100"/>' +
      ticks +
      '<path class="case__fit-fill" d="' + FIT_ARC + '" pathLength="100"/>' +
      '<line class="case__fit-index" x1="' + idx.x1 + '" y1="' + idx.y1 + '" x2="' + idx.x2 + '" y2="' + idx.y2 + '"/>' +
      "</svg>" +
      '<div class="case__fit-read" aria-hidden="true"><span class="case__fit-num">' + score.value + '</span><span class="case__fit-max">/10</span><span class="case__fit-standing">' + esc(score.standing) + "</span></div></div>";
  }
  function segmentsMeter(req) {
    if (req.total > 24) {
      /* One continuous stacked bar, widths proportional to the counts. */
      return '<span class="case__fit-meter case__fit-meter--stacked" aria-hidden="true">' +
        '<i style="width:' + (req.met / req.total * 100).toFixed(1) + '%" data-status="found"></i>' +
        '<i style="width:' + (req.partial / req.total * 100).toFixed(1) + '%" data-status="partial"></i>' +
        '<i style="width:' + (req.missing / req.total * 100).toFixed(1) + '%" data-status="missing"></i></span>';
    }
    var segs = "";
    [["found", req.met], ["partial", req.partial], ["missing", req.missing]].forEach(function (pair) {
      for (var i = 0; i < pair[1]; i++) segs += '<i class="case__fit-seg" data-status="' + pair[0] + '"></i>';
    });
    return '<span class="case__fit-meter case__fit-meter--seg" aria-hidden="true">' + segs + "</span>";
  }
  function tallyMeter(reasons) {
    /* One tick per match, then one per concern; the first twelve show and
       the overflow count moves into the sub line. */
    var ticks = "", shown = 0, overflow = 0;
    reasons.matches.forEach(function () {
      if (shown < 12) { ticks += '<i data-kind="fit"></i>'; shown++; } else overflow++;
    });
    reasons.concerns.forEach(function () {
      if (shown < 12) { ticks += '<i data-kind="watch"></i>'; shown++; } else overflow++;
    });
    return { html: '<span class="case__fit-meter case__fit-meter--tally" aria-hidden="true">' + ticks + "</span>", overflow: overflow };
  }
  function barMeter(kw) {
    var total = kw.total > 0 ? kw.total : 1;
    return '<span class="case__fit-meter case__fit-meter--bar" aria-hidden="true">' +
      '<i class="f" style="width:' + (kw.found / total * 100).toFixed(1) + '%"></i>' +
      '<i class="p" style="width:' + (kw.partial / total * 100).toFixed(1) + '%"></i></span>';
  }
  function fitReadout(key, ids, label, valueHtml, meterHtml, subHtml, open) {
    /* data-value mirrors data-ro so role.js focus survival (which reads
       data-action + data-value + …) tells the three same-action buttons
       apart across a re-render. */
    return '<li><button type="button" class="case__fit-ro" id="' + attr(ids.bid) + '" data-ro="' + key +
      '" data-action="toggle-fit-readout" data-value="' + key + '" aria-expanded="' + (open ? "true" : "false") + '" aria-controls="' + attr(ids.pid) + '">' +
      '<span class="case__fit-ro-k">' + esc(label) + '</span><span class="case__fit-ro-v">' + valueHtml + "</span>" +
      (meterHtml || "") +
      '<span class="case__fit-ro-sub">' + subHtml + "</span></button></li>";
  }
  function fitQuote(snippet) {
    return '<span class="case__fit-quote">&ldquo;' + esc(snippet) + "&rdquo;<i>from your resume</i></span>";
  }
  function fitPanel(key, m, open) {
    var g = m.fitGauge, id = "case-fit-" + safeId(m.jobKey);
    var bid = id + "-ro-" + key, pid = id + "-panel-" + key;
    var head = "", body = "";
    if (key === "reasons") {
      var r = g.reasons, nF = r.matches.length, nW = r.concerns.length;
      head = "Reasons · " + reasonsValueParts(r).map(function (p) { return p.head; }).join(", ");
      var note = r.writtenAt != null && g.score
        ? '<p class="case__fit-note">These reasons were written when it scored ' + r.writtenAt + "/10. It now scores " + g.score.value + "/10.</p>" : "";
      var how = g.score
        ? '<details class="case__fit-how"><summary>How this score was made</summary>Discovery scored this role against your fit profile: the strengths, wants and avoids you set. Re-score from Settings › Fit profile to refresh it.</details>' : "";
      var lists = "";
      if (nF) lists += '<p class="case__fit-group-h">Why it fits</p><ul class="case__fit-list case__fit-list--plain">' +
        r.matches.map(function (t) { return "<li>" + esc(t) + "</li>"; }).join("") + "</ul>";
      if (nW) lists += '<p class="case__fit-group-h">Watch for</p><ul class="case__fit-list case__fit-list--plain case__fit-list--watch">' +
        r.concerns.map(function (t) { return "<li>" + esc(t) + "</li>"; }).join("") + "</ul>";
      if (r.application) lists += '<p class="case__fit-note">Applying: ' + esc(r.application) + "</p>";
      body = '<div class="case__fit-cols case__fit-cols--why"><div><p class="case__fit-prose">' +
        esc(r.parsed ? r.rationale : r.raw) + "</p>" + note + how + "</div><div>" + lists + "</div></div>";
    } else if (key === "requirements") {
      var req = g.requirements, rvp = reqValueParts(req);
      head = "Requirements · " + rvp.head + " " + rvp.tail;
      var DOT = { met: "found", partial: "partial", missing: "missing" };
      var WORD = { met: "met", partial: "partial", missing: "missing" };
      var group = function (gkey, label) {
        var list = req.groups[gkey === "met" ? "met" : gkey];
        if (!list.length) return "";
        return '<div><p class="case__fit-group-h">' + label + " · " + list.length + '</p><ul class="case__fit-list">' + list.map(function (x) {
          var dot = '<span class="case__m case__m--' + DOT[gkey] + '"></span>';
          var st = '<span class="case__st case__st--vh"> ' + WORD[gkey] + "</span>";
          if (x.evidence && x.evidence.snippet && gkey !== "missing") {
            return "<li>" + dot + '<details class="case__fit-ev"><summary>' + esc(x.text) + st + "</summary>" + fitQuote(x.evidence.snippet) + "</details></li>";
          }
          return "<li>" + dot + "<span>" + esc(x.text) + st + "</span></li>";
        }).join("") + "</ul></div>";
      };
      body = '<div class="case__fit-cols case__fit-cols--req">' +
        group("missing", "Missing") + group("partial", "Partial") + group("met", "Met") + "</div>" +
        '<div class="case__fit-actions"><a class="case__fit-all" href="#case-they-' + attr(safeId(m.jobKey)) + '">See all ' + m.theyWant.requirements.length + " in They want</a></div>";
    } else if (key === "keywords") {
      var kw = g.keywords;
      head = "Keywords · " + kwValueHead(kw) + "% on your resume";
      var chip = function (status) {
        return function (t) {
          var inner = '<span class="case__m case__m--' + status + '"></span>' + esc(t.label);
          if (t.evidence && t.evidence.snippet) {
            return '<details class="case__fit-ev"><summary class="case__fit-chip">' + inner + "</summary>" + fitQuote(t.evidence.snippet) + "</details>";
          }
          return '<span class="case__fit-chip">' + inner + "</span>";
        };
      };
      var col = function (terms, label) {
        if (!terms.length) return "";
        return '<div><p class="case__fit-group-h">' + label + " · " + terms.length + '</p><div class="case__fit-chips">' +
          terms.map(chip(label === "Missing" ? "missing" : "partial")).join("") + "</div></div>";
      };
      body = '<div class="case__fit-cols case__fit-cols--kw">' + col(kw.terms.missing, "Missing") + col(kw.terms.partial, "Partial") + "</div>";
      if (kw.terms.found.length) {
        body += '<details class="case__fit-found"><summary>' + kw.found + " found</summary>" +
          '<div class="case__fit-chips">' + kw.terms.found.map(chip("found")).join("") + "</div></details>";
      }
      body += '<div class="case__fit-actions"><button type="button" class="case__fit-btn" data-action="open-profile-match">Open the full keyword match</button></div>';
    }
    return '<div class="case__fit-panel" id="' + attr(pid) + '" role="region" aria-labelledby="' + attr(bid) + '"' +
      (open ? " data-instant" : " hidden") + '><p class="case__fit-panel-h">' + esc(head) + "</p>" + body + "</div>";
  }
  function renderFit(m) {
    var g = m.fitGauge;
    if (!g) return "";
    var id = "case-fit-" + safeId(m.jobKey);
    var hasDial = !!g.score;
    var zone = m.stage && m.stage.terminal ? "closed" : (hasDial ? g.score.zone : "");
    var open = fitUi.openJobKey === m.jobKey ? fitUi.openKey : "";
    var sweep = hasDial && zone !== "closed" && fitUi.sweptKey !== m.jobKey;
    var ro = [], panels = [];
    var idsFor = function (key) { return { bid: id + "-ro-" + key, pid: id + "-panel-" + key }; };
    if (g.reasons) {
      var r = g.reasons;
      if (r.parsed) {
        var tally = tallyMeter(r);
        var value = reasonsValueParts(r).map(function (p) { return p.n + "<small>" + p.unit + "</small>"; }).join("");
        var sub = "From discovery&#8217;s read of the posting" + (tally.overflow ? " · +" + tally.overflow : "");
        ro.push(fitReadout("reasons", idsFor("reasons"), "Reasons", value, tally.html, sub, open === "reasons"));
      } else {
        ro.push(fitReadout("reasons", idsFor("reasons"), "Reasons", "Your note", "", "Written in your sheet", open === "reasons"));
      }
      panels.push(fitPanel("reasons", m, open === "reasons"));
    }
    if (g.requirements) {
      var req = g.requirements, rvp = reqValueParts(req);
      ro.push(fitReadout("requirements", idsFor("requirements"), "Requirements",
        rvp.small ? rvp.head + "<small>" + rvp.tail + "</small>" : rvp.head + " " + rvp.tail,
        segmentsMeter(req),
        req.partial || req.missing
          ? [req.partial && (req.partial + " partial"), req.missing && (req.missing + " missing")].filter(Boolean).join(" · ")
          : "All met",
        open === "requirements"));
      panels.push(fitPanel("requirements", m, open === "requirements"));
    }
    if (g.keywords) {
      var kw = g.keywords, kvh = kwValueHead(kw);
      ro.push(fitReadout("keywords", idsFor("keywords"), "Keywords",
        kvh + "<small>% on your resume</small>",
        barMeter(kw),
        kw.found + " found · " + kw.partial + " partial · " + kw.missing + " missing",
        open === "keywords"));
      panels.push(fitPanel("keywords", m, open === "keywords"));
    }
    if (!g.requirements && !g.keywords && !m.stage.terminal) {
      var span = g.reasons ? "span" : "full";
      if (g.state === "loading") {
        ro.push('<li class="case__fit-cta ' + span + '" role="status" aria-live="polite">Reading the posting…' + fitWait("sleepy") + '<span class="case__shimmer"></span><span class="case__shimmer case__shimmer--short"></span></li>');
      } else if (g.state === "no-resume") {
        var n = g.requirementsTotal;
        ro.push('<li class="case__fit-cta ' + span + '">' + fitWait("curious") +
          (n ? "Add your resume to see which of the " + fitPlural(n, "requirement") + " you meet." : "Add your resume to see which requirements you meet.") +
          '<br><button type="button" data-action="open-resume">Add your resume</button></li>');
      } else if (g.state === "matching") {
        ro.push('<li class="case__fit-cta ' + span + '" role="status" aria-live="polite">Matching against your resume…' + fitWait("sleepy") + '<span class="case__shimmer"></span><span class="case__shimmer case__shimmer--short"></span></li>');
      }
    }
    if (!hasDial && !ro.length) return "";
    if (sweep) fitUi.sweptKey = m.jobKey;
    var src = m.stage.terminal ? "Scored before it closed" : (hasDial ? "Scored by discovery · from your sheet" : "From your sheet");
    return '<section class="case__fit' + (hasDial ? "" : " case__fit--nodial") + '"' +
      (zone ? ' data-zone="' + zone + '"' : "") + (sweep ? ' data-sweep="true"' : "") +
      ' aria-labelledby="' + attr(id + "-h") + '"><div class="case__fit-grid">' +
      '<div class="case__fit-head"><h4 class="case__fit-h" id="' + attr(id + "-h") + '">Why it fits</h4><span class="case__fit-src">' + src + "</span></div>" +
      (hasDial ? fitDial(g.score, g.dial) : "") +
      '<ul class="case__fit-readouts">' + ro.join("") + "</ul>" +
      '<div class="case__fit-panels">' + panels.join("") + "</div>" +
      "</div></section><!--/case__fit-->";
  }

  function renderStepper(m, stages) {
    if (m.stage.terminal) {
      /* P0-11: every non-terminal step goes through the registry's label, so
         the terminal chip does too — it was printing the raw key. */
      var termLabel = stages && stages.toLabel ? stages.toLabel(m.stage.current) : m.stage.current;
      return '<div class="case__stepper"><span class="case__terminal">' + esc(termLabel) + (m.stage.appliedAt ? " · applied " + esc(m.stage.appliedAt) : "") + "</span></div>";
    }
    var cur = m.stage.order.indexOf(m.stage.current);
    /* P1-2: N identical buttons with the current stage encoded only in a CSS
       class told assistive tech nothing. The row is a group, the current step
       carries aria-current, and each button says what pressing it does. */
    return '<div class="case__stepper" role="group" aria-label="Stage">' + m.stage.order.map(function (key, i) {
      var state = i < cur ? "done" : (i === cur ? "now" : "");
      var days = i === cur && m.stage.daysInStage != null ? ' <span class="case__step-days">· day ' + esc(String(m.stage.daysInStage)) + "</span>" : "";
      var label = stages && stages.toLabel ? stages.toLabel(key) : key;
      return (i ? '<span class="case__step-line"></span>' : "") +
        '<button type="button" class="case__step' + (state ? " case__step--" + state : "") + '" data-action="stage-step" data-stage="' + attr(key) + '"' +
          (state === "now" ? ' aria-current="step"' : "") + ' aria-label="' + attr("Move to " + label) + '">' +
          '<span class="case__step-dot"></span>' + esc(label) + days + "</button>";
    }).join("") + "</div>";
  }

  function renderNumbers(m) {
    var n = m.numbers, tiles = [];
    /* DFIT: the plate owns the fit readouts, so the Fit and Keywords tiles
       stand down whenever it renders — the dial is the Fit tile's one home
       and the Keywords drawer carries the full-match action. */
    if (n.fit && !m.fitGauge) tiles.push(tile("fit", "Fit", src("sheet"), esc(String(n.fit.value)) + "<small>/" + n.fit.max + "</small>", "Your agent's score", "sheet"));
    /* GRADE (D6): the tile is this draft's requirement coverage, from the
       run its quality check graded; it opens that check. A record that
       recorded no coverage (an old checker's) has no tile. */
    var cov = m.score && m.score.coverage;
    var ms = root.JobBoredMaterialsScore;
    if (cov && ms && typeof ms.coverageLine === "function") {
      var covDoc = m.score.feature === "cover_letter" ? "Cover letter" : "Resume";
      var covLine = ms.coverageLine({ covered: cov.covered, total: cov.total, missing: [] });
      var covSub = [cov.stale ? "From an earlier version" : "", cov.missing.length ? "missing: " + cov.missing.join(", ") : ""].filter(Boolean).join(" · ");
      tiles.push('<li><button type="button" class="case__num case__num--btn" data-num="coverage" data-score-open data-feature="' + attr(m.score.feature) + '"' +
        ' aria-label="' + attr(covDoc + " coverage: " + ms.coverageLine(cov) + (cov.stale ? ", from an earlier version" : "") + ". Open the quality check.") + '">' +
        '<div class="case__num-k">' + esc(covDoc + " coverage") + " " + src("ai") + '</div><div class="case__num-v">' + esc(covLine) + "</div>" +
        (covSub ? '<div class="case__num-sub">' + esc(covSub) + "</div>" : "") + "</button></li>");
    }
    /* DFIT-2: a closed role shows no keywords anywhere, so the tile stays
       down on terminal stages even when there is no plate to own it. */
    if (n.keywords && !m.fitGauge && !(m.stage && m.stage.terminal)) tiles.push('<li><button type="button" class="case__num case__num--btn" data-num="keywords" data-action="open-profile-match">' +
      '<div class="case__num-k">Keywords ' + src("derived") + '</div><div class="case__num-v">' + esc(String(n.keywords.percentage)) + "<small>%</small></div>" +
      '<div class="case__num-sub">' + esc(n.keywords.found + " found · " + n.keywords.partial + " partial · " + n.keywords.missing + " missing") + "</div></button></li>");
    /* P0-6 (spec §3, "each tile hides when its input is absent"): a role with
       nothing recorded was showing a tile whose entire value was the word
       "Unknown". Nothing recorded is not a number. */
    if (n.reply && (n.reply.value === "Yes" || n.reply.value === "No")) {
      tiles.push(tile("reply", "Reply", src("sheet"), esc(n.reply.value), m.nextAction && m.nextAction.lastContactAt ? "Last contact " + esc(m.nextAction.lastContactAt) : "", "sheet"));
    }
    /* P0-5: the caption branched only on `drafting`, so 0/4 was captioned
       "All ready" — the tile contradicting its own number. It reads off ready
       vs. total instead. */
    if (n.materials) {
      var mReady = Number(n.materials.ready) || 0, mTotal = Number(n.materials.total) || 0;
      var mCaption = n.materials.drafting
        ? esc(n.materials.drafting + " drafting")
        : (mTotal > 0 && mReady >= mTotal ? "All ready" : esc(mReady + " of " + mTotal + " ready"));
      tiles.push(tile("materials", "Materials", src("files"), esc(String(n.materials.ready)) + "<small>/" + n.materials.total + "</small>", mCaption, "files"));
    }
    /* `repeat(auto-fit, minmax(10rem, 1fr))` in the stylesheet, and the <li>
       is the grid cell: the shipped `repeat(var(--case-num-cols), minmax(0,
       1fr))` made every tile narrower each time one was added, which is the
       same no-floor pattern that crushed the materials row (SPEC §3.3). */
    return tiles.length >= 2 ? '<ul class="case__numbers" data-count="' + tiles.length + '">' + tiles.join("") + "</ul>" : "";
  }
  function tile(key, k, s, v, sub, srcKind) {
    /* P1-4: the aria-hidden source chip's meaning is folded back in here, so
       the tile is still announced with where its number came from. */
    var label = srcKind ? ' aria-label="' + attr(k + ", " + srcWords(srcKind)) + '"' : "";
    return '<li><div class="case__num" data-num="' + key + '"' + label + '><div class="case__num-k">' + esc(k) + " " + s + '</div><div class="case__num-v">' + v + "</div>" + (sub ? '<div class="case__num-sub">' + sub + "</div>" : "") + "</div></li>";
  }

  function marked(list, cls, hasMatch) {
    return list.map(function (it) {
      var st = hasMatch ? it.status : "unknown";
      /* Spec §3.3: under a found/partial requirement, the profile sentence
         that answers it. Never on missing/unknown — the model already nulls
         evidence there, and the renderer re-checks the status. */
      var ev = hasMatch && (st === "found" || st === "partial") && it.evidence && it.evidence.snippet
        ? '<span class="case__req-ev">&ldquo;' + esc(it.evidence.snippet) + "&rdquo; <i>from your resume</i></span>" : "";
      return "<li" + (cls ? ' class="' + cls + '"' : "") + ' data-status="' + st + '"><span class="case__m case__m--' + st + '"></span><span>' + esc(it.text) + "</span>" +
        (hasMatch && st !== "unknown" ? '<span class="case__st">' + esc(st) + "</span>" : "") + ev + "</li>";
    }).join("");
  }
  function safeId(s) { var v = String(s == null ? "" : s).replace(/[^a-zA-Z0-9_-]+/g, "-"); return v || "case"; }
  function niceList(list, h) { return '<div class="case__sub">Nice to have</div><ul class="case__req">' + marked(list, "", h) + "</ul>"; }
  /* Section furniture, shared by the canvas and the ledger. The board's three
     lanes had identical weight — same 11px mono title, same 2px rule, nothing
     primary — and the eye picked the leftmost, which was the reference
     material rather than the task (TEARDOWN §6). Sections are now stacked in
     one reading order, so weight comes from position. */
  function sectionHead(title, marks) {
    return '<div class="case__section-head"><h3 class="case__section-title">' + esc(title) + "</h3>" + (marks || "") + "</div>";
  }

  function workflowButton(action, label, more) {
    return '<button type="button" class="case__btn" data-action="workflow-' + attr(action) + '"' + (more || "") + ">" + esc(label) + "</button>";
  }

  function renderPosting(m) {
    var posting = m.posting;
    var role = m.workflow && m.workflow.role || {};
    var dossier = role.dossier || {};
    var research = (role.jobs || {}).research || {};
    var facts = dossier.facts || {};
    var source = posting || {};
    var sampleUrl = previewFixture() && root.JBRoleWorkflowFixture.samplePostingLink(m.identity.link);
    var sourceName = { employer: "Employer posting", ats: "Employer's ATS", pasted: "Pasted description", cached: "Previously captured posting" }[source.kind];
    if (!sourceName && !m.workflow && !m.identity.link) return "";
    var html = '<section class="case__section case__section--posting" aria-labelledby="case-posting-title">' +
      '<div class="case__section-head"><h3 class="case__section-title" id="case-posting-title">Posting</h3></div>';
    if (sampleUrl) {
      html += '<p class="case__source-line"><a href="' + attr(sampleUrl) + '" target="_blank" rel="noopener noreferrer">Open sample posting</a></p>';
    } else if (sourceName) {
      var sourceUrl = /^https?:\/\//i.test(source.url || "") ? postingHref(source.url) : "";
      html += '<p class="case__source-line">' + esc(sourceName) + (sourceUrl ? ' · <a href="' + attr(sourceUrl) + '" target="_blank" rel="noopener noreferrer">' + esc(previewFixture() && sourceUrl.startsWith("/") ? "Open sample posting" : "Open original posting") + "</a>" : "") +
        (source.capturedAt ? " · captured " + esc(source.capturedAt.slice(0, 10)) : "") +
        (source.verifiedAt && (m.health.state !== "verified" || source.verifiedAt !== m.health.checkedAt) ? " · last verified " + esc(source.verifiedAt.slice(0, 10)) : "") + "</p>";
    }
    if (dossier.version) {
      var factLabels = [["employmentType", "Contract type"], ["remote", "Remote eligibility"], ["schedule", "Schedule"], ["pay", "Pay"]];
      if (facts.location) factLabels.push(["location", "Location"]);
      if (facts.postedAt) factLabels.push(["postedAt", "Posted"]);
      if (facts.closesAt && !(previewFixture() && facts.closesAt === "2099-12-31")) factLabels.push(["closesAt", "Closes"]);
      if (facts.requisition) factLabels.push(["requisition", "Requisition"]);
      html += '<dl class="case__source-facts">' + factLabels.map(function (field) {
        return "<div><dt>" + esc(field[1]) + "</dt><dd>" + esc(facts[field[0]] || "Not stated") + "</dd></div>";
      }).join("") + "</dl>";
    }
    if (source.text) {
      var title = source.excerpt ? "Read captured posting excerpt" : (source.kind === "pasted" ? "Read pasted description" : "Read posting text");
      html += '<details class="case__source-details" data-case-disclosure="posting"><summary>' + esc(title) + '</summary><div class="case__source-text">' + esc(source.text) + "</div>";
      if (source.verifiedAt) {
        var method = { "ats-api": "ATS listing", "json-ld": "employer posting data", dom: "employer page" }[source.method];
        html += '<p class="case__source-line">Retrieved <time datetime="' + attr(source.verifiedAt) + '">' + esc(source.verifiedAt.slice(0, 16).replace("T", " ")) + " UTC</time>" + (method ? " · " + esc(method) : "") + "</p>";
      }
      if (source.fetchedUrl && source.fetchedUrl !== source.url && /^https?:\/\//i.test(source.fetchedUrl)) {
        html += '<p class="case__source-line">Retrieved from <a href="' + attr(safeHref(source.fetchedUrl)) + '" target="_blank" rel="noopener noreferrer">' + esc(source.fetchedUrl) + "</a></p>";
      }
      if (source.checkedUrl && source.checkedUrl !== source.url && source.status === "unavailable" && /^https?:\/\//i.test(source.checkedUrl)) {
        html += '<p class="case__source-line">Latest check attempted <a href="' + attr(safeHref(source.checkedUrl)) + '" target="_blank" rel="noopener noreferrer">' + esc(source.checkedUrl) + "</a></p>";
      }
      html += "</details>";
    }
    var active = m.stage.current === "researching" || m.stage.current === "applying";
    var working = research.status === "queued" || research.status === "running";
    var researchPending = m.workflow && m.workflow.transport && m.workflow.transport.pendingType === "research";
    var status = working || researchPending ? "Building dossier" : research.status === "failed" ? "Research interrupted" : dossier.status === "ready" ? "Dossier ready" : dossier.status === "blocked" ? "Needs one detail" : "";
    var reason = dossier.reason || research.error && (research.error.message || research.error) || "";
    if (sampleUrl && !source.text && !working && !researchPending) {
      status = "Sample posting available";
      reason = "Load the sample posting to build this dossier and unlock drafting.";
    } else if (!source.text && !status) reason = m.workflow && m.stage.current === "new" ? "Move to Researching to read the employer’s source." : "Posting text has yet to be captured.";
    var stateLine = '<p class="case__workflow-state" role="status">' + (status ? '<strong>' + esc(status) + '</strong>' : "") + (status && reason ? " · " : "") + esc(reason) + "</p>";
    if (!source.text && (status || reason)) html += '<div class="case__empty jb-empty">' + stateBean(working || researchPending || !status ? "sleepy" : "curious") + stateLine + "</div>";
    else if (status || reason) html += stateLine;
    if (m.health.stale) html += '<p class="case__hint">Recheck the employer’s source to confirm current availability.</p>';
    if (m.workflow && active && !working && !researchPending) {
      var recover = dossier.status === "blocked";
      var canCheck = !recover || dossier.retryable || research.status === "failed";
      var sourceAction = sampleUrl && !source.text
        ? workflowButton("sample", "Use sample posting", ' data-source-url="' + attr(m.identity.link) + '"')
        : !sampleUrl && canCheck && (source.url || m.identity.link)
          ? workflowButton("research", recover ? "Retry source check" : source.text ? "Recheck posting" : "Check posting")
          : "";
      html += '<div class="case__workflow-actions">' + sourceAction + '<p class="case__hint" data-workflow-message role="status"></p></div>';
      html += '<details class="case__source-details" data-case-disclosure="paste"><summary>Use a pasted description</summary>' +
        '<div class="case__paste"><label>Direct posting URL<input type="url" data-workflow-input="sourceUrl" placeholder="https://"' + (m.identity.link && !/^https:\/\/example\.invalid/.test(m.identity.link) ? ' value="' + attr(m.identity.link) + '"' : "") + GUARDS + '></label>' +
        '<label>Posting description<textarea rows="6" data-workflow-input="description"' + GUARDS + ">" + esc(m.workflow.intakeDescription || "") + "</textarea></label>" +
        workflowButton("paste", "Save source") + '<p class="case__hint" data-workflow-source-message role="status"></p></div></details>';
    } else if (m.workflow && m.stage.current === "new") {
      html += '<div class="case__workflow-actions">' + workflowButton("move-research", "Start research") + "</div>";
    }
    return html + "</section>";
  }

  /* ------------------------------------------------------------
     Workflow dossier. Five views share one identity header and one
     state summary (wfState) so every view tells the same story:
     what the posting says, how the evidence answers it, the two
     documents, the application checks, and the notes.
     ------------------------------------------------------------ */
  var EMPLOYMENT_WORDS = { CONTRACTOR: "Contract", CONTRACT: "Contract", FULL_TIME: "Full-time", PART_TIME: "Part-time", TEMPORARY: "Temporary", INTERN: "Internship", PER_DIEM: "Per diem" };
  function employmentWords(value) {
    var raw = String(value || "").trim();
    var key = raw.toUpperCase().replace(/[\s-]+/g, "_");
    return EMPLOYMENT_WORDS[key] || raw;
  }
  function dateWords(value) {
    var raw = String(value || "").trim();
    if (!raw) return "";
    var date = new Date(/^\d{4}-\d{2}-\d{2}$/.test(raw) ? raw + "T12:00:00Z" : raw);
    if (!Number.isFinite(date.getTime())) return raw;
    return date.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
  }
  function timeWords(value) {
    var date = new Date(String(value || ""));
    if (!Number.isFinite(date.getTime()) || !/T\d/.test(String(value))) return dateWords(value);
    return dateWords(value) + ", " + date.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", timeZone: "UTC" }) + " UTC";
  }
  function shortVersion(value) {
    var raw = String(value || "");
    if (/^[0-9a-f]{16,}$/i.test(raw)) return raw.slice(0, 7);
    var tail = raw.replace(/^(dossier|packet)-/, "");
    return tail.length > 10 ? tail.slice(0, 8) : tail;
  }
  function humanize(slug) {
    var raw = String(slug || "").trim();
    if (!raw || /\s|[A-Z]/.test(raw)) return raw;
    return raw.split(/[-_]+/).filter(Boolean).map(function (word) { return word.charAt(0).toUpperCase() + word.slice(1); }).join(" ");
  }
  var REF_WORDS = { "master-resume": "Master résumé", resume: "Résumé", approved: "Approved evidence", ledger: "Evidence ledger", letter: "Earlier letter" };
  /* Only words reach the page: an id-like slug (digits, hashes) is dropped
     rather than printed, so internal references never show as labels. */
  function slugWords(value) {
    var raw = String(value || "").trim();
    /* Written words (with a space) are a label; any bare slug may be an id. */
    return /\s/.test(raw) ? raw : "";
  }
  function refWords(ref) {
    var base = String(ref || "").split(/[#:]/)[0].trim().toLowerCase();
    return Object.prototype.hasOwnProperty.call(REF_WORDS, base) ? REF_WORDS[base] : "";
  }
  function bytesWords(n) {
    var value = Number(n);
    if (!Number.isFinite(value) || value <= 0) return "";
    return value < 1024 ? value + " B" : value < 1048576 ? Math.round(value / 1024) + " KB" : (value / 1048576).toFixed(1) + " MB";
  }
  /* The shared words in an evidence line get a quiet highlight, so the
     pairing reads at a glance without a list of raw terms. */
  function markTerms(text, terms) {
    var words = (terms || []).filter(function (t) { return typeof t === "string" && t.length > 2; })
      .map(function (t) { return t.toLowerCase(); });
    if (!words.length) return esc(text);
    var tokens = String(text || "").split(/(\s+)/);
    var hits = tokens.map(function (token) {
      var core = token.toLowerCase().replace(/[^a-z0-9]+/g, "");
      return Boolean(core && words.some(function (w) { return core === w || (core.length > 4 && core.indexOf(w) === 0); }));
    });
    /* Neighbouring shared words read as one highlighted phrase. */
    var out = "";
    var open = false;
    tokens.forEach(function (token, i) {
      var space = /^\s+$/.test(token);
      var hit = space ? open && hits[i + 1] : hits[i];
      if (hit && !open) { out += "<mark>"; open = true; }
      if (!hit && open) { out += "</mark>"; open = false; }
      out += esc(token);
    });
    return out + (open ? "</mark>" : "");
  }

  function wfState(m) {
    var wf = m.workflow || {};
    var role = wf.role || {};
    var transport = wf.transport || {};
    var dossier = role.dossier || {};
    var jobs = role.jobs || {};
    var research = jobs.research || {};
    var draft = jobs.draft || {};
    var savedPacket = role.packet || {};
    var packet = savedPacket.audience && savedPacket.audience !== "job" ? {} : savedPacket;
    var ready = dossier.status === "ready";
    var current = Boolean(packet.version && packet.dossierVersion === dossier.version &&
      (!dossier.evidence || !dossier.evidence.revision || !packet.evidenceVersion || packet.evidenceVersion === dossier.evidence.revision));
    var applyingModel = role.applying || null;
    var applying = Boolean(transport.preparing || applyingModel && applyingModel.active !== false && applyingModel.status !== "superseded" && applyingModel.status !== "canceled");
    var requirements = Array.isArray(dossier.requirements) ? dossier.requirements : [];
    var matches = Array.isArray(dossier.matches) ? dossier.matches : [];
    var gaps = Array.isArray(dossier.gaps) ? dossier.gaps : [];
    var source = m.posting || {};
    /* A restarted preparation must not show the cancelled attempt's handoff
       or approval while the new attempt is still pending. */
    var stalePrep = Boolean(transport.preparing && (!applyingModel || applyingModel.active === false ||
      applyingModel.status === "superseded" || applyingModel.status === "canceled"));
    var appView = stalePrep ? Object.assign({}, applyingModel || {}, { status: "preparing", handoff: {}, approval: null, form: null, audit: null }) : applyingModel;
    var handoff = appView && appView.handoff || {};
    var approval = appView && appView.approval;
    var permitted = Boolean(approval && handoff.version && approval.version === handoff.version &&
      (handoff.requiredGrants || []).every(function (grant) { return (approval.grants || []).indexOf(grant) !== -1; }));
    return {
      appView: appView, stalePrep: stalePrep, permitted: permitted,
      /* transport.preparing stays true for a live attempt after its checks
         finish, so "checking" comes from the attempt and its jobs. */
      preparing: Boolean(stalePrep || appView && appView.status === "preparing" ||
        ["form", "audit"].some(function (kind) { return jobs[kind] && (jobs[kind].status === "queued" || jobs[kind].status === "running"); }) && applying),
      role: role, transport: transport, dossier: dossier, jobs: jobs, research: research, draft: draft, packet: packet,
      ready: ready, current: current, applyingModel: applyingModel, applying: applying, receipt: role.receipt || null,
      drafting: draft.status === "queued" || draft.status === "running" || transport.pendingType === "draft",
      researching: research.status === "queued" || research.status === "running" || transport.pendingType === "research",
      active: m.stage.current === "researching" || m.stage.current === "applying",
      /* A row added at Applied or later has no dossier; its posting can be
         read there once. A finished or drafted-from dossier is left alone. */
      backfill: ["applied", "phone-screen", "interviewing", "offer"].indexOf(m.stage.current) !== -1 && !ready && !savedPacket.version,
      decision: role.decision || "", requirements: requirements, matches: matches, gaps: gaps,
      facts: dossier.facts || {}, source: source, hasText: Boolean(source.text),
    };
  }

  /* One row per real requirement: the evidence that answers it, or a gap.
     Gaps that name no requirement stay as open questions. */
  function fitRows(s) {
    var byReq = {};
    s.matches.forEach(function (match) { (byReq[match.requirementId] = byReq[match.requirementId] || []).push(match); });
    var gapByReq = {};
    var loose = [];
    s.gaps.forEach(function (gap) {
      if (gap && gap.requirementId) gapByReq[gap.requirementId] = gap;
      else if (gap && gap.text) loose.push(gap);
    });
    var rows = s.requirements.map(function (req) {
      return { id: req.id, text: req.text, kind: req.kind, matches: byReq[req.id] || [], gap: gapByReq[req.id] || null };
    });
    var known = {};
    rows.forEach(function (row) { known[row.id] = true; });
    s.matches.forEach(function (match) {
      if (!known[match.requirementId]) {
        known[match.requirementId] = true;
        rows.push({ id: match.requirementId, text: match.requirementText, kind: "must-have", matches: byReq[match.requirementId], gap: null });
      }
    });
    s.gaps.forEach(function (gap) {
      if (gap && gap.requirementId && !known[gap.requirementId]) {
        known[gap.requirementId] = true;
        rows.push({ id: gap.requirementId, text: String(gap.text || "").replace(/^Unconfirmed in approved evidence:\s*/i, ""), kind: "must-have", matches: [], gap: gap });
      }
    });
    /* The comparison only checks required items and keeps its top matches
       and gaps, so a requirement with neither was not assessed: it is not a gap. */
    return {
      backed: rows.filter(function (row) { return row.matches.length; }),
      gaps: rows.filter(function (row) { return !row.matches.length && row.gap; }),
      unassessed: rows.filter(function (row) { return !row.matches.length && !row.gap; }),
      loose: loose, total: rows.length,
    };
  }

  /* A native date input only shows YYYY-MM-DD. A Sheet value like
     "12/18/2026" is converted; one it can't read stays out of the input so
     an untouched field never looks like a cleared date. */
  function isoDateOrEmpty(value) {
    var v = String(value == null ? "" : value).trim();
    if (!v) return "";
    if (/^\d{4}-\d{2}-\d{2}$/.test(v)) return v;
    var m = v.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
    if (m) return m[3] + "-" + ("0" + m[1]).slice(-2) + "-" + ("0" + m[2]).slice(-2);
    var d = new Date(v);
    if (isNaN(d.getTime())) return "";
    return d.getFullYear() + "-" + ("0" + (d.getMonth() + 1)).slice(-2) + "-" + ("0" + d.getDate()).slice(-2);
  }

  function wfNext(m, s) {
    var tab = function (target, label, extra) { return '<button type="button" class="case__btn case__btn--primary" data-case-tab="' + target + '"' + (extra || "") + ">" + esc(label) + "</button>"; };
    if (m.stage.current === "new") return { copy: "Start research to read the employer’s posting. The résumé and cover letter are drafted from it.", action: workflowButton("move-research", "Start research", ' data-tone="primary"') };
    var notes = function (label, field) {
      return '<button type="button" class="case__btn case__btn--primary" data-case-notes' + (field ? ' data-case-note-field="' + attr(field) + '"' : "") + '>' + esc(label) + "</button>";
    };
    var people = m.moves && m.moves.people || {};
    var status = m.stage.current;
    if (status === "applied") {
      if (people.replied === "Yes") return { copy: "Review the employer’s reply and record what happens next.", action: notes("Open notes") };
      var followUp = dateWords(people.followUpAt);
      return { copy: followUp ? "Follow up " + followUp + " if you haven’t heard back." : "Watch for a reply. Set a follow-up date so this doesn’t get lost.", action: followUp ? notes("Open notes") : notes("Set follow-up", "followupAt") };
    }
    if (status === "phone-screen" || status === "interviewing") return { copy: "Capture the time, who you’ll meet, and what you want to ask.", action: notes("Add interview notes") };
    if (status === "offer") return { copy: "Write down the terms, response deadline, and anything you want to negotiate.", action: notes("Review offer notes") };
    if (!s.active) return { copy: status === "expired" ? "The posting expired. Keep the record for reference." : m.stage.terminal ? "This role is closed. Your notes and history stay on file." : "Track replies and follow-ups in your notes.", action: notes("Open notes") };
    if (s.applying) {
      var handoff = s.appView && s.appView.handoff || {};
      if (s.researching) return { copy: "Reading the posting. The documents and checks follow.", action: tab("posting", "View posting") };
      if (s.drafting) return { copy: "Drafting the résumé and cover letter. The checks finish after that.", action: tab("drafts", "View progress") };
      if (s.preparing) return { copy: "Checking the application form and documents.", action: tab("application", "View checks") };
      if (handoff.status === "ready-for-review" && !s.permitted) return { copy: "Give permission for the required steps under Needs your decision.", action: tab("application", "Review permission") };
      if (handoff.status === "ready-for-review") return { copy: "Permission recorded. Review the handoff before running it.", action: tab("application", "Review the handoff", " data-open-handoff") };
      return { copy: "The application needs a closer look.", action: tab("application", "Review checks") };
    }
    if (s.researching) return { copy: "Reading the posting and building the dossier.", action: tab("posting", "View posting") };
    if (!s.ready) return { copy: s.hasText ? "The dossier needs one more detail." : "Add the posting so the dossier can be built.", action: tab("posting", "Open posting") };
    if (s.drafting) return { copy: "Drafting the résumé and cover letter.", action: tab("drafts", "View progress") };
    if (s.decision === "pass") return { copy: "You passed on this role. Nothing was sent.", action: tab("fit", "Review decision") };
    if (s.decision === "hold") return { copy: s.current ? "On hold. Your documents are saved if you change your mind." : "On hold. Revisit the fit when you’re ready.", action: tab("fit", "Review fit") };
    if (s.current) return { copy: "Review both documents, then prepare the application.", action: tab("drafts", "Review documents") };
    if (!s.decision) return { copy: "Compare the requirements with your evidence and decide.", action: tab("fit", "Review fit") };
    return { copy: "Create the tailored résumé and cover letter.", action: tab("drafts", "Open documents") };
  }

  /* The employer's live logo, through the same local logo service the board
     uses (company-logo.js: the Sheet's logo URL, else the server's cached or
     resolved mark, swapped in when it arrives). Initials stay only as the
     fallback while nothing is found. */
  function companyMark(id, initial) {
    var logos = root.JobBoredApp && root.JobBoredApp.companyLogo;
    if (logos && typeof logos.renderLogoHtml === "function" && id.company) {
      try {
        return '<span class="case__logo-slot" aria-hidden="true">' + logos.renderLogoHtml({ company: id.company, logoUrl: id.logoUrl || "" }, "drawer") + "</span>";
      } catch (_) { /* fall through to initials */ }
    }
    var logo = /^https?:\/\//i.test(String(id.logoUrl || "")) ? String(id.logoUrl) : "";
    return logo ? '<span class="case__logo-slot" aria-hidden="true"><img class="co-logo" src="' + attr(logo) + '" alt="" referrerpolicy="no-referrer"></span>'
      : '<span class="case__monogram" aria-hidden="true">' + esc(initial) + "</span>";
  }

  var DECISION_WORDS = { apply: "Decision: apply", hold: "Decision: hold", pass: "Decision: pass" };

  function wfHeader(m, s, stageKey) {
    var id = m.identity;
    var stageLabel = { new: "Discovered", researching: "Researching", applying: "Applying", applied: "Applied",
      "phone-screen": "Phone Screen", interviewing: "Interviewing", offer: "Offer", rejected: "Rejected",
      passed: "Passed", expired: "Expired" }[stageKey] || m.stage.label || stageKey;
    var closes = s.facts.closesAt && !(previewFixture() && s.facts.closesAt === "2099-12-31") ? dateWords(s.facts.closesAt) : "";
    var terms = [
      ["type", employmentWords(s.facts.employmentType || id.employment)],
      ["place", id.location || s.facts.location],
      ["pay", s.facts.pay || id.salary],
      ["date", closes ? "Closes " + closes : ""],
    ].filter(function (t) { return t[1]; });
    var next = wfNext(m, s);
    var initial = String(id.company || id.title || "?").trim().charAt(0).toUpperCase();
    return '<header class="case__work-head">' +
      '<div class="case__id">' +
        '<button type="button" class="case__back" data-action="close-role">← Back to pipeline</button>' +
        '<div class="case__id-main">' + companyMark(id, initial) + '<div>' +
          '<p class="case__work-company">' + esc(id.company) + '</p><h2>' + esc(id.title || "Opportunity") + "</h2></div></div>" +
        (terms.length ? '<ul class="case__work-terms" aria-label="Role facts">' + terms.map(function (t) {
          return '<li data-term="' + t[0] + '">' + esc(t[1]) + "</li>";
        }).join("") + "</ul>" : "") +
      "</div>" +
      '<div class="case__next" role="group" aria-label="Status and next step">' +
        '<p class="case__stage-line"><span class="case__stage" data-stage="' + attr(stageKey) + '">' + esc(stageLabel) + "</span>" +
          (s.decision && DECISION_WORDS[s.decision] && stageKey !== "applying" ? '<span class="case__decision-tag" data-decision="' + attr(s.decision) + '">' + esc(DECISION_WORDS[s.decision]) + "</span>" : "") + "</p>" +
        '<p class="case__next-k">Next step</p><p class="case__next-copy">' + esc(next.copy) + "</p>" + next.action +
        '<p class="case__hint" data-workflow-message role="status"></p>' +
      "</div></header>";
  }

  function tabMark(key, m, s) {
    var mark = function (tone, short, words) { return '<span class="case__tab-mark" data-tone="' + tone + '" aria-hidden="true">' + esc(short) + '</span><span class="case__vh">, ' + esc(words) + "</span>"; };
    if (key === "posting") return s.hasText ? mark("done", "✓", "captured") : s.researching ? mark("busy", "…", "reading") : mark("todo", "!", "needs the posting");
    if (key === "fit") {
      if (!s.ready) return "";
      var rows = fitRows(s);
      return rows.total ? mark(rows.gaps.length ? "warn" : "done", String(rows.backed.length), rows.backed.length + " matched" + (rows.gaps.length ? ", " + rows.gaps.length + " with no match" : "")) : "";
    }
    if (key === "drafts") return s.drafting ? mark("busy", "…", "drafting") : s.current ? mark("done", "✓", "ready to review") : s.packet.version ? mark("warn", "Old", "earlier version") : "";
    if (key === "application") {
      if (s.receipt) return mark("done", "✓", "submitted");
      if (!s.applying) return "";
      if (s.preparing) return mark("busy", "…", "checking");
      var status = s.appView && s.appView.handoff && s.appView.handoff.status;
      return status === "ready-for-review" ? mark("todo", "Review", s.permitted ? "ready for your review" : "needs your permission") : mark("warn", "!", "needs a closer look");
    }
    return "";
  }

  function postingBody(text) {
    var blocks = String(text || "").replace(/\r/g, "").split(/\n\s*\n/).map(function (b) { return b.trim(); }).filter(Boolean);
    var html = "";
    var list = [];
    var flush = function () { if (list.length) { html += "<ul>" + list.join("") + "</ul>"; list = []; } };
    blocks.forEach(function (block) {
      block.split(/\n/).forEach(function (line) {
        var trimmed = line.trim();
        if (!trimmed) return;
        var bullet = /^[-•*]\s+/.exec(trimmed);
        if (bullet) { list.push("<li>" + esc(trimmed.slice(bullet[0].length)) + "</li>"); return; }
        flush();
        if (trimmed.length < 60 && !/[.!?:;,]$/.test(trimmed) && trimmed.split(/\s+/).length <= 7) html += "<h4>" + esc(trimmed) + "</h4>";
        else html += "<p>" + esc(trimmed) + "</p>";
      });
    });
    flush();
    return html;
  }

  function sourceCard(m, s) {
    var source = s.source;
    var sampleUrl = previewFixture() && root.JBRoleWorkflowFixture.samplePostingLink(m.identity.link);
    var kindWords = { employer: "Employer posting", ats: "Employer’s applicant tracking system", pasted: "Description you pasted", cached: "Previously captured posting" }[source.kind] || (sampleUrl ? "Sample posting" : "No posting yet");
    var method = { "ats-api": "ATS listing", "json-ld": "employer posting data", dom: "employer page" }[source.method];
    var checked = dateWords(source.verifiedAt || source.checkedAt || m.health.checkedAt);
    var checkRaw = source.checkedAt || m.health.checkedAt || "";
    var verifiedRaw = source.verifiedAt || "";
    var sameDay = verifiedRaw && checkRaw && verifiedRaw !== checkRaw && dateWords(verifiedRaw) === dateWords(checkRaw);
    var lastCheck = sameDay ? timeWords(checkRaw) : dateWords(checkRaw);
    var lastVerified = verifiedRaw && verifiedRaw !== checkRaw ? (sameDay ? timeWords(verifiedRaw) : dateWords(verifiedRaw)) : "";
    var verify;
    var tone;
    if (m.health.state === "verified" && !m.health.stale) { tone = "ok"; verify = "Verified with the employer" + (checked ? " " + checked : "") + (method ? " · " + method : ""); }
    else if (m.health.stale) { tone = "warn"; verify = "Last verified " + (lastVerified || checked) + ". Recheck to confirm it’s still open."; }
    else if (source.status === "unavailable" || m.health.state === "unavailable") {
      tone = "warn";
      verify = "The last check" + (lastCheck ? " (" + lastCheck + ")" : "") + " couldn’t confirm this posting." +
        (lastVerified ? " Last verified " + lastVerified + "." : "");
    }
    else if (source.status === "closed" || m.health.state === "closed") { tone = "warn"; verify = "The employer has closed this posting."; }
    else if (source.kind === "pasted") { tone = "muted"; verify = "Not checked against the employer’s site."; }
    else { tone = "muted"; verify = source.text ? "Not yet verified with the employer." : "Nothing captured yet."; }
    var href = sampleUrl || (/^https?:\/\//i.test(source.url || m.identity.link || "") ? postingHref(source.url || m.identity.link) : "");
    var linkWords = sampleUrl || (previewFixture() && href && href.charAt(0) === "/") ? "Open sample posting" : "Open original posting";
    var html = '<section class="case__card case__card--source" aria-labelledby="case-source-h"><h4 id="case-source-h">Source</h4>' +
      '<p class="case__source-kind">' + esc(kindWords) + "</p>" +
      '<p class="case__verify" data-tone="' + tone + '">' + esc(verify) + "</p>" +
      (source.capturedAt ? '<p class="case__source-line">Captured ' + esc(dateWords(source.capturedAt)) + "</p>" : "") +
      (href ? '<p class="case__source-line"><a href="' + attr(href) + '" target="_blank" rel="noopener noreferrer">' + esc(linkWords) + "</a></p>" : "");
    if (source.fetchedUrl && source.fetchedUrl !== source.url && /^https?:\/\//i.test(source.fetchedUrl)) {
      html += '<p class="case__source-line">Read from <a href="' + attr(safeHref(source.fetchedUrl)) + '" target="_blank" rel="noopener noreferrer">' + esc(source.fetchedUrl) + "</a></p>";
    }
    if (source.checkedUrl && source.checkedUrl !== source.url && source.status === "unavailable" && /^https?:\/\//i.test(source.checkedUrl)) {
      html += '<p class="case__source-line">Last check tried <a href="' + attr(safeHref(source.checkedUrl)) + '" target="_blank" rel="noopener noreferrer">' + esc(source.checkedUrl) + "</a></p>";
    }
    return html + "</section>";
  }

  function termsCard(s) {
    if (!s.dossier.version) return "";
    var f = s.facts;
    var rows = [
      ["Contract", employmentWords(f.employmentType)], ["Work arrangement", f.remote], ["Location", f.location], ["Schedule", f.schedule],
      ["Pay", f.pay], ["Posted", dateWords(f.postedAt)],
      ["Closes", f.closesAt && !(previewFixture() && f.closesAt === "2099-12-31") ? dateWords(f.closesAt) : ""],
      ["Requisition", f.requisition],
    ].filter(function (row) { return row[1]; });
    var missingCheck = !s.hasText ? [] : ["Pay", "Schedule", "Contract"].filter(function (label) { return !rows.some(function (row) { return row[0] === label; }); });
    var missing = missingCheck;
    if (!rows.length && !missing.length) return "";
    return '<section class="case__card case__card--terms" aria-labelledby="case-terms-h"><h4 id="case-terms-h">Stated terms</h4>' +
      (rows.length ? '<dl class="case__terms">' + rows.map(function (row) { return "<div><dt>" + esc(row[0]) + "</dt><dd>" + esc(row[1]) + "</dd></div>"; }).join("") + "</dl>" : "") +
      (missing.length ? '<p class="case__source-line">JobBored didn’t find ' + esc(missing.map(function (x) { return x.toLowerCase(); }).join(", ").replace(/, ([^,]*)$/, " or $1")) + " in the posting text.</p>" : "") +
      "</section>";
  }

  function wfPosting(m, s) {
    var dossier = s.dossier;
    var research = s.research;
    var sampleUrl = previewFixture() && root.JBRoleWorkflowFixture.samplePostingLink(m.identity.link);
    var status = s.researching ? "Building dossier" : research.status === "failed" ? "Research interrupted" : dossier.status === "blocked" ? "Needs one detail" : "";
    var reason = dossier.reason || research.error && (research.error.message || research.error) || "";
    if (m.stage.current === "new" && !s.hasText) { status = "Not researched yet"; reason = "Start research to read the employer’s posting."; }
    else if (sampleUrl && !s.hasText && !s.researching) { status = "Sample posting available"; reason = "Load the sample posting to build this dossier and unlock drafting."; }
    var read = s.hasText
      ? '<div class="case__posting-body">' + postingBody(s.source.text) + "</div>" +
        (s.source.excerpt ? '<p class="case__source-line">This is the captured excerpt; the full posting may be longer.</p>' : "")
      : '<div class="case__empty jb-empty">' + stateBean(s.researching ? "sleepy" : "curious") + '<p class="case__empty-h jb-empty__title">' + esc(status || "No posting text yet") + '</p><p class="jb-empty__body">' +
        esc(reason || (m.stage.current === "new" ? "Start research to read the employer’s posting." : "Check the employer’s posting or paste the description.")) + "</p></div>";
    var actions = "";
    if (m.workflow && (s.active || s.backfill) && !s.researching) {
      var recover = dossier.status === "blocked";
      var canCheck = !recover || dossier.retryable || research.status === "failed";
      var sourceAction = sampleUrl && !s.hasText
        ? workflowButton("sample", "Use sample posting", ' data-source-url="' + attr(m.identity.link) + '" data-tone="primary"')
        : !sampleUrl && canCheck && (s.source.url || m.identity.link)
          ? workflowButton("research", recover ? "Retry source check" : s.hasText ? "Recheck posting" : "Check posting", s.hasText ? "" : ' data-tone="primary"')
          : "";
      actions = '<div class="case__workflow-actions">' + sourceAction + '<p class="case__hint" data-workflow-message role="status"></p></div>' +
        '<details class="case__disclosure" data-case-disclosure="paste"><summary>Paste a description instead</summary>' +
        '<div class="case__paste"><label>Direct posting URL<input type="url" data-workflow-input="sourceUrl" placeholder="https://"' + (m.identity.link && !/^https:\/\/example\.invalid/.test(m.identity.link) ? ' value="' + attr(m.identity.link) + '"' : "") + GUARDS + "></label>" +
        '<label>Posting description<textarea rows="6" data-workflow-input="description"' + GUARDS + ">" + esc(m.workflow.intakeDescription || "") + "</textarea></label>" +
        workflowButton("paste", "Save source") + '<p class="case__hint" data-workflow-source-message role="status"></p></div></details>';
    } else if (m.workflow && m.stage.current === "new") {
      actions = '<div class="case__workflow-actions">' + workflowButton("move-research", "Start research", ' data-tone="primary"') + "</div>";
    }
    var state = s.hasText && status ? '<p class="case__workflow-state" role="status"><strong>' + esc(status) + "</strong>" + (reason ? " · " + esc(reason) : "") + "</p>" :
      s.researching ? '<p class="case__workflow-state" role="status"><strong>Building dossier</strong></p>' : "";
    return '<section class="case__section case__section--posting" aria-labelledby="case-posting-title">' +
      '<div class="case__split"><article class="case__read"><h3 class="case__section-title" id="case-posting-title">' + (s.hasText ? "What the posting says" : "Posting") + "</h3>" + state + read + "</article>" +
      '<aside class="case__aside" aria-label="Posting source and terms">' + sourceCard(m, s) + termsCard(s) + actions + "</aside></div></section>";
  }

  function decisionBlock(m, s) {
    if (m.stage.terminal) return "";
    var choices = [
      ["apply", "Apply", "Worth it. Draft the documents and prepare the application."],
      ["hold", "Hold", "Keep it here and decide later."],
      ["pass", "Pass", "Not pursuing. Nothing is sent or deleted."],
    ];
    return '<section class="case__decide" aria-labelledby="case-decide-h"><h4 id="case-decide-h">Your decision</h4>' +
      '<div class="case__choices" role="group" aria-labelledby="case-decide-h">' + choices.map(function (c) {
        return '<button type="button" class="case__choice" data-action="workflow-decision" data-value="' + c[0] + '" aria-pressed="' + (s.decision === c[0] ? "true" : "false") + '">' +
          '<span class="case__choice-icon" aria-hidden="true"></span><span class="case__choice-label">' + c[1] + '</span><span class="case__choice-copy">' + esc(c[2]) + "</span></button>";
      }).join("") + '</div><p class="case__hint" data-workflow-message role="status"></p></section>';
  }

  function wfFit(m, s) {
    var html = '<section class="case__section case__section--evidence" aria-labelledby="case-fit-title">';
    if (!s.ready) {
      return html + '<h3 class="case__section-title" id="case-fit-title">Fit &amp; evidence</h3><div class="case__empty jb-empty">' + stateBean("sleepy") + '<p class="case__empty-h jb-empty__title">Waiting for the posting</p>' +
        '<p class="jb-empty__body">Requirements are paired with your approved evidence once the dossier is built.</p>' +
        '<button type="button" class="case__btn jb-empty__action" data-case-tab="posting">Go to posting</button></div>' + decisionBlock(m, s) + "</section>";
    }
    var rows = fitRows(s);
    var evidence = s.dossier.evidence || {};
    var count = function (n, one, many) { return n + " " + (n === 1 ? one : many); };
    var tail = [rows.gaps.length ? count(rows.gaps.length, "has no match", "have no match") : "",
      rows.unassessed.length ? count(rows.unassessed.length, "isn’t listed", "aren’t listed") : ""].filter(Boolean);
    html += '<div class="case__view-head"><div><h3 class="case__section-title" id="case-fit-title">Fit &amp; evidence</h3>' +
      '<p class="case__fit-sum"><strong>' + count(rows.backed.length, "requirement shares", "requirements share") + "</strong> wording with your approved evidence" +
      (tail.length ? "; " + esc(tail.join("; ")) + "." : ".") + "</p></div>" +
      (rows.total ? '<div class="case__fit-meter" role="img" aria-label="' + attr(rows.backed.length + " matched, " + rows.gaps.length + " without a match, " + rows.unassessed.length + " not listed") + '">' +
        rows.backed.map(function () { return '<span data-tone="ok"></span>'; }).join("") + rows.gaps.map(function () { return '<span data-tone="gap"></span>'; }).join("") +
        rows.unassessed.map(function () { return '<span data-tone="none"></span>'; }).join("") + "</div>" : "") +
      "</div>";
    if (rows.backed.length) {
      html += '<div class="case__pairs-head" aria-hidden="true"><span>The posting asks for</span><span>Closest approved evidence</span></div>' +
        '<ol class="case__pairs" aria-label="Requirements with matching evidence">' + rows.backed.map(function (row) {
          return '<li class="case__pair"><p class="case__ask"><span class="case__vh">Requirement: </span>' + esc(row.text) + "</p>" +
            '<div class="case__proofs">' + row.matches.map(function (match) {
              var refs = (match.sourceRefs || []).map(refWords).filter(function (v, i, a) { return v && a.indexOf(v) === i; });
              var from = [refs.join(", ") || "Approved evidence", slugWords(match.scope)].filter(Boolean).join(" · ");
              return '<blockquote class="case__proof"><span class="case__vh">Evidence: </span><p>' + markTerms(match.evidenceText, match.sharedTerms) + "</p>" +
                '<footer>From ' + esc(from) + "</footer></blockquote>";
            }).join("") + "</div></li>";
        }).join("") + "</ol>" +
        '<p class="case__source-line">Matches are based on shared wording. Check that each one really meets the requirement.</p>';
    }
    if (rows.gaps.length) {
      html += '<section class="case__gaps" aria-labelledby="case-gaps-h"><h4 id="case-gaps-h">Gaps to address</h4>' +
        "<p>No approved evidence shares enough wording with these. Address them in the letter or an interview, or decide they’re not worth it.</p>" +
        '<ul aria-label="Gaps">' + rows.gaps.map(function (row) { return "<li>" + esc(row.text) + "</li>"; }).join("") + "</ul></section>";
    }
    if (rows.loose.length) {
      html += '<section class="case__fit-notes" aria-labelledby="case-fit-notes-h"><h4 id="case-fit-notes-h">Worth checking</h4>' +
        '<ul aria-label="Comparison notes">' + rows.loose.map(function (gap) { return "<li>" + esc(gap.text) + "</li>"; }).join("") + "</ul></section>";
    }
    if (rows.unassessed.length) {
      html += '<section class="case__unassessed" aria-labelledby="case-unassessed-h"><h4 id="case-unassessed-h">Not listed by the comparison</h4>' +
        "<p>The comparison lists at most three matches and three gaps, and skips preferred items. Check these against your evidence yourself.</p>" +
        '<ul aria-label="Requirements not listed by the comparison">' + rows.unassessed.map(function (row) {
          return "<li>" + esc(row.text) + (row.kind === "preferred" ? ' <span class="case__soft">preferred</span>' : "") + "</li>";
        }).join("") + "</ul></section>";
    }
    html += evidence.revision
      ? '<p class="case__source-line case__provenance">Matched against <span title="' + attr(evidence.revision) + '">' + esc("approved evidence" + (evidence.filename ? " (" + evidence.filename + ")" : "")) + " · revision " + esc(shortVersion(evidence.revision)) + "</span></p>"
      : '<p class="case__source-line case__provenance">The approved evidence revision is unavailable.</p>';
    return html + decisionBlock(m, s) + "</section>";
  }

  function documentCard(kind, label, files, packet, s) {
    var labels = { html: "Open to review", pdf: "PDF", docx: "Word" };
    var order = { html: 0, pdf: 1, docx: 2 };
    var exports = files.filter(function (file) {
      return file && file.kind === kind && typeof file.url === "string" && (/^https?:\/\//i.test(file.url) || /^\/api\//.test(file.url));
    }).sort(function (a, b) { return (order[a.format] || 9) - (order[b.format] || 9); });
    if (!exports.length) return "";
    var primary = exports.filter(function (f) { return f.format === "html"; })[0];
    var rest = exports.filter(function (f) { return f !== primary; });
    var link = function (file, cls) {
      var extra = file.format === "docx" ? " · downloads" : file.format === "pdf" ? " · opens in a new tab" : "";
      var size = bytesWords(file.bytes);
      return '<a class="' + cls + '" href="' + attr(file.url) + '" target="_blank" rel="noopener noreferrer" data-format="' + attr(file.format) + '" aria-label="' +
        attr(label + " · " + labels[file.format] + extra) + '"><span>' + esc(labels[file.format] || file.format) + "</span>" + (size && file.format !== "html" ? "<small>" + esc(size) + "</small>" : "") + "</a>";
    };
    var review = packet.review || {};
    /* Each label says what its check actually tested; a check that is always
       true proves nothing and stays off the card. */
    var checkWords = { nameSwap: "Uses a detail from this posting", plainLanguage: "Avoids phrases your voice rules out", oneAsk: "At most one question" };
    /* A phrase check only means something when a voice guide listed phrases. */
    var guided = review.route && review.route !== "simple-local";
    var checks = kind === "coverLetter" && review.checks ? Object.keys(review.checks).filter(function (key) {
      return checkWords[key] && typeof review.checks[key] === "boolean" && (key !== "plainLanguage" || guided);
    }) : [];
    /* The target comes from the dossier the packet was built from, never the
       editable tracker title, so a renamed role can't relabel an old export. */
    var target = s.current && s.dossier.role || null;
    return '<article class="case__doc" data-doc="' + attr(kind) + '" aria-labelledby="case-doc-' + attr(kind) + '">' +
      '<div class="case__doc-sheet" aria-hidden="true"><span></span><span></span><span></span><span></span><span></span></div>' +
      '<div class="case__doc-body"><h4 id="case-doc-' + attr(kind) + '">' + esc(label) + "</h4>" +
      (target && target.title ? '<p class="case__doc-for">For ' + esc(target.title) + (target.company ? " at " + esc(target.company) : "") + "</p>" : "") +
      (checks.length ? '<ul class="case__doc-checks" aria-label="Letter checks">' + checks.map(function (key) {
        return '<li data-ok="' + (review.checks[key] ? "true" : "false") + '">' + esc(checkWords[key] || humanize(key)) + (review.checks[key] ? "" : " · needs review") + "</li>";
      }).join("") + (review.wordCount ? '<li data-ok="' + (review.withinWordTarget === false ? "warn" : "true") + '">' + esc(review.wordCount + " words" + (review.withinWordTarget === false ? " · outside the target length" : "")) + "</li>" : "") + "</ul>" : "") +
      '<div class="case__doc-actions">' + (primary ? link(primary, "case__doc-open") : "") + rest.map(function (f) { return link(f, "case__doc-file"); }).join("") + "</div>" +
      "</div></article>";
  }

  function styleWords(style) {
    if (!style || !style.id) return "";
    if (style.id === "office-v3") return "Office V3" + (style.revision ? " " + style.revision : "");
    return style.revision === "local-composition-v1" ? "standard wording, no voice guide" : "earlier voice guide";
  }

  /* ---------- Document review: what the exports say, editable in place. ---------- */
  function docExports(kind, files) {
    var order = { html: 0, pdf: 1, docx: 2 };
    return files.filter(function (file) {
      return file && file.kind === kind && typeof file.url === "string" && (/^https?:\/\//i.test(file.url) || /^\/api\//.test(file.url));
    }).sort(function (a, b) { return (order[a.format] || 9) - (order[b.format] || 9); });
  }

  function docToolbar(kind, label, files) {
    var words = { html: "Open full page", pdf: "PDF", docx: "Word" };
    var extra = { html: " · opens in a new tab", pdf: " · opens in a new tab", docx: " · downloads" };
    return docExports(kind, files).map(function (file) {
      var size = bytesWords(file.bytes);
      return '<a class="' + (file.format === "html" ? "case__doc-open" : "case__doc-file") + '" href="' + attr(file.url) + '" target="_blank" rel="noopener noreferrer" data-format="' + attr(file.format) + '" aria-label="' +
        attr(label + " · " + words[file.format] + extra[file.format]) + '"><span>' + esc(words[file.format] || file.format) + "</span>" + (size && file.format !== "html" ? "<small>" + esc(size) + "</small>" : "") + "</a>";
    }).join("");
  }

  function resumePaper(r) {
    var head = '<header class="case__paper-head"><p class="case__paper-name">' + esc(r.name) + '</p>' + (r.headline ? '<p class="case__paper-role">' + esc(r.headline) + "</p>" : "") + "</header>" +
      (r.summary ? '<p class="case__paper-summary">' + esc(r.summary) + "</p>" : "");
    return head + (r.sections || []).map(function (section) {
      var body = section.entries ? section.entries.map(function (entry) {
        return '<div class="case__paper-entry"><p class="case__paper-org"><strong>' + esc(entry.organization) + "</strong>" + (entry.title ? " <em>" + esc(entry.title) + "</em>" : "") +
          (entry.dates ? '<span class="case__paper-dates">' + esc(entry.dates) + "</span>" : "") + "</p>" +
          (entry.lines && entry.lines.length ? "<ul>" + entry.lines.map(function (line) { return "<li>" + esc(line.text) + "</li>"; }).join("") + "</ul>" : "") + "</div>";
      }).join("") : "<ul>" + (section.lines || []).map(function (line) { return "<li>" + esc(line.text) + "</li>"; }).join("") + "</ul>";
      return '<section class="case__paper-section"><h5>' + esc(section.label) + "</h5>" + body + "</section>";
    }).join("");
  }

  function letterPaper(l, name) {
    return '<header class="case__paper-head"><p class="case__paper-name">' + esc(name) + "</p></header>" +
      '<p class="case__paper-salute">' + esc(l.salutation) + "</p>" +
      (l.paragraphs || []).map(function (p) {
        return '<p class="case__paper-para"' + (p.owner ? ' data-owner="true"' : "") + ">" + esc(p.text) + (p.owner ? '<span class="case__vh"> (your edit)</span>' : "") + "</p>";
      }).join("") +
      '<p class="case__paper-sign">' + esc(l.signoff) + "<br><strong>" + esc(l.signature) + "</strong></p>";
  }

  /* The owner's last attempted revision, per role, until a new packet
     replaces the one it was made from. A refused or failed revision keeps
     its inputs; a successful one changes the packet and lets this go. */
  var reviseDrafts = {};

  /* Whether a saved attempt is what the current packet now holds. */
  function attemptLanded(stash, revision) {
    revision = revision || {};
    if (stash.kind === "resume") {
      var ids = (revision.resume && revision.resume.claimIds) || [];
      return Boolean(stash.claimIds) && ids.length === stash.claimIds.length && stash.claimIds.every(function (id) { return ids.indexOf(id) !== -1; });
    }
    var paragraphs = (revision.letter && revision.letter.paragraphs) || [];
    return Boolean(stash.paragraphs) && JSON.stringify(paragraphs) === JSON.stringify(stash.paragraphs);
  }

  function resumeEditor(preview, mine) {
    var groups = preview.evidence || [];
    if (!groups.length) return "<p>No approved evidence lines are available to choose from.</p>";
    return '<p class="case__edit-note">Choose the approved lines this résumé carries. Only lines from your approved résumé can appear; to add a new line, add it there first.</p>' +
      groups.map(function (group, gi) {
        return '<fieldset class="case__edit-group"><legend>' + esc(group.organization) + (group.title ? " <span>" + esc(group.title) + "</span>" : "") + "</legend>" +
          group.claims.map(function (claim, ci) {
            var id = "case-rev-" + gi + "-" + ci;
            var on = mine && mine.claimIds ? mine.claimIds.indexOf(claim.id) !== -1 : claim.included;
            return '<label class="case__check-row" for="' + id + '"><input type="checkbox" id="' + id + '" data-revise-claim data-saved="' + (claim.included ? "true" : "false") + '" value="' + attr(claim.id) + '"' + (on ? " checked" : "") + "> " + esc(claim.text) + "</label>";
          }).join("") + "</fieldset>";
      }).join("");
  }

  function letterEditor(preview, mine) {
    var paragraphs = (preview.letter && preview.letter.paragraphs) || [];
    var attempt = mine && mine.paragraphs ? mine.paragraphs : null;
    var count = attempt ? Math.max(attempt.length, paragraphs.length) : paragraphs.length;
    var rows = [];
    for (var index = 0; index < count; index++) {
      var p = paragraphs[index] || { text: "", owner: false };
      var value = attempt ? attempt[index] || "" : p.text;
      var id = "case-rev-p-" + index;
      rows.push('<label class="case__edit-para" for="' + id + '"><span>Paragraph ' + (index + 1) + (p.owner ? " · your edit" : "") + '</span><textarea id="' + id + '" rows="' + Math.min(9, Math.max(3, Math.ceil(value.length / 80))) + '" data-revise-paragraph data-saved="' + attr(p.text) + '" maxlength="1500" autocomplete="off" spellcheck="true">' + esc(value) + "</textarea></label>");
    }
    return '<p class="case__edit-note">Rewrite any paragraph in your own words, up to 1,500 characters each. Your words are kept as you wrote them, with extra spaces tidied, and marked as your edit. JobBored doesn’t check them against your evidence, and the application handoff asks you to confirm them. Clear a paragraph to remove it.</p>' + rows.join("");
  }

  function docReview(kind, m, s, files) {
    var preview = s.packet.preview;
    var resume = kind === "resume";
    var label = resume ? "Résumé" : "Cover letter";
    var target = s.current && s.dossier.role || null;
    var edits = s.packet.edits || {};
    var edited = resume ? edits.resumeSelection > 0 : edits.letterParagraphs > 0;
    var canEdit = s.active && s.current && !s.drafting && !s.receipt && !s.applying && !s.transport.offline;
    /* Each document keeps its own failed attempt, so working on one never erases the other's. */
    /* An attempt stays until it lands or is cancelled: a later packet from
       an edit to the other document (same dossier) keeps it on screen. */
    var stashKey = m.jobKey + "|" + kind;
    var stash = reviseDrafts[stashKey];
    if (stash && stash.packet !== s.packet.version && attemptLanded(stash, s.packet.revision)) { delete reviseDrafts[stashKey]; stash = null; }
    if (stash && stash.reset && stash.reset !== s.packet.version && !((s.packet.revision || {})[kind === "resume" ? "resume" : "letter"])) { delete reviseDrafts[stashKey]; stash = null; }
    var mine = canEdit && stash && stash.kind === kind && (stash.packet === s.packet.version || (stash.dossier && stash.dossier === s.dossier.version)) ? stash : null;
    var review = s.packet.review || {};
    var guided = review.route && review.route !== "simple-local";
    var checkWords = { nameSwap: "Uses a detail from this posting", plainLanguage: "Avoids phrases your voice rules out", oneAsk: "At most one question" };
    var checks = !resume && review.checks ? Object.keys(review.checks).filter(function (key) {
      return checkWords[key] && typeof review.checks[key] === "boolean" && (key !== "plainLanguage" || guided);
    }) : [];
    var meta = (target && target.title ? "For " + target.title + (target.company ? " at " + target.company : "") : "") ;
    return '<article class="case__review" data-doc-review="' + kind + '" data-packet-version="' + attr(s.packet.version) + '"' + (kind === "coverLetter" ? " hidden" : "") + ' aria-labelledby="case-review-' + kind + '">' +
      '<header class="case__review-bar"><div><h4 id="case-review-' + kind + '">' + label + "</h4>" +
        (meta ? '<p class="case__doc-for">' + esc(meta) + "</p>" : "") +
        (edited ? '<p class="case__edited-tag">' + (resume ? "Lines chosen by you" : "Includes your wording") + "</p>" : "") + "</div>" +
        '<div class="case__doc-actions">' + docToolbar(kind, label, files) + "</div></header>" +
      (canEdit ? '<div class="case__review-edit"><button type="button" class="case__btn" data-doc-edit aria-expanded="' + (mine ? "true" : "false") + '"' + (mine ? " hidden" : "") + ">" + (resume ? "Choose résumé lines" : "Edit the letter") + "</button>" +
        '<div class="case__editor" data-doc-editor' + (mine ? "" : " hidden") + ">" +
        (mine ? '<p class="case__notice" role="status">Your last change didn’t go through. Your edits are kept below.</p>' : "") +
        (resume ? resumeEditor(preview, mine) : letterEditor(preview, mine)) +
        '<div class="case__workflow-actions">' + workflowButton("revise", "Create revised version", ' data-tone="primary" data-doc="' + kind + '" data-dossier-version="' + attr(s.dossier.version) + '" data-packet-version="' + attr(s.packet.version) + '"') +
        '<button type="button" class="case__btn" data-doc-cancel>Cancel</button></div></div>' +
        (edited ? workflowButton("revise-reset", resume ? "Use the suggested lines" : "Use the suggested letter", ' data-doc="' + kind + '" data-dossier-version="' + attr(s.dossier.version) + '" data-packet-version="' + attr(s.packet.version) + '"') : "") +
        "</div>" : "") +
      (checks.length ? '<ul class="case__doc-checks" aria-label="Letter checks">' + checks.map(function (key) {
        return '<li data-ok="' + (review.checks[key] ? "true" : "false") + '">' + esc(checkWords[key]) + (review.checks[key] ? "" : " · needs review") + "</li>";
      }).join("") + (review.wordCount ? '<li data-ok="' + (review.withinWordTarget === false ? "warn" : "true") + '">' + esc(review.wordCount + " words" + (review.withinWordTarget === false ? " · outside the target length" : "")) + "</li>" : "") + "</ul>" : "") +
      '<div class="case__paper" data-doc-paper aria-label="' + attr(label + " text") + '">' + (resume ? resumePaper(preview.resume) : letterPaper(preview.letter, preview.resume.name)) + "</div>" +
      "</article>";
  }

  function wfMaterials(m, s) {
    var packet = s.packet;
    var draft = s.draft;
    var transport = s.transport;
    var html = '<section class="case__section case__section--workflow" aria-labelledby="case-docs-title"><div class="case__view-head"><div>' +
      '<h3 class="case__section-title" id="case-docs-title">Résumé and cover letter</h3>';
    var state = s.drafting ? ["busy", "Drafting résumé and letter"] :
      draft.status === "failed" || draft.status === "blocked" ? ["warn", "Drafting needs attention"] :
        s.current ? ["ok", "Ready to review"] : packet.version ? ["warn", "Earlier version available"] :
          s.ready ? ["todo", "Ready to create both documents"] : ["muted", "Waiting for the job description"];
    html += '<p class="case__workflow-state" role="status" data-tone="' + state[0] + '">' + esc(state[1]) + "</p></div></div>";
    if (transport.offline) html += '<p class="case__notice" role="status">' + (transport.queued ? "Saved locally. Queued work resumes when the workflow API is reachable." : "Workflow API offline. Previously loaded materials remain here.") + "</p>";
    else if (transport.uncertain) html += '<p class="case__notice" role="status">Checking that the stage move was saved.</p>';
    else if (transport.error) {
      /* Dismiss removes only this failure. One that holds an unsaved edit
         says so, because dismissing it discards that edit. */
      var dismiss = transport.errorHasEdit ? ["Discard this edit", "Discard the edit that failed to save"] : ["Dismiss", "Dismiss this error"];
      html += '<p class="case__notice" role="status">' + esc(transport.error) + (transport.errorId ? " " + workflowButton("clear-failed", dismiss[0], ' data-action-id="' + attr(transport.errorId) + '" aria-label="' + attr(dismiss[1]) + '"') : "") + "</p>";
    }
    if (draft.error) html += '<p class="case__notice">' + esc(draft.error.message || draft.error) + "</p>";
    if (!s.ready && !s.drafting && !m.stage.terminal) {
      html += '<div class="case__empty jb-empty">' + stateBean("curious") + '<p class="case__empty-h jb-empty__title">Drafting starts from the posting</p><p class="jb-empty__body">Once the dossier has the job description, one action creates both documents.</p>' +
        '<button type="button" class="case__btn jb-empty__action" data-case-tab="posting">Go to posting</button></div>';
    }
    if (packet.version) {
      var files = Array.isArray(packet.files) ? packet.files : Object.values(packet.files || {});
      html += packet.preview && packet.preview.resume && packet.preview.letter && packet.reviewContract >= 2
        ? '<div class="case__doc-switch" role="group" aria-label="Choose a document">' +
          '<button type="button" class="case__doc-tab" data-doc-tab="resume" aria-pressed="true">Résumé</button>' +
          '<button type="button" class="case__doc-tab" data-doc-tab="coverLetter" aria-pressed="false">Cover letter</button></div>' +
          docReview("resume", m, s, files) + docReview("coverLetter", m, s, files)
        : '<div class="case__docs">' + documentCard("resume", "Résumé", files, packet, s) + documentCard("coverLetter", "Cover letter", files, packet, s) + "</div>";
      var history = Array.isArray(s.role.packetHistory) ? s.role.packetHistory.length : 0;
      html += '<p class="case__source-line case__provenance" title="' + attr([packet.version, packet.dossierVersion, packet.evidenceVersion, packet.style && packet.style.revision].filter(Boolean).join(" · ")) + '">' +
        esc(["Version " + shortVersion(packet.version), packet.dossierVersion && "dossier " + shortVersion(packet.dossierVersion),
          packet.evidenceVersion && "evidence " + shortVersion(packet.evidenceVersion), styleWords(packet.style),
          history ? history + (history === 1 ? " earlier version" : " earlier versions") : ""].filter(Boolean).join(" · ")) +
        (!s.current && packet.dossierVersion ? " · built from an earlier dossier" : "") + "</p>";
    }
    if (s.ready && !packet.version && !s.drafting) html += '<p class="case__materials-copy">One action creates both documents from the job description and the résumé evidence on file, in the job-application format. The cover letter uses your Office V3 voice.</p>';
    if (s.active) {
      var prepare = s.current && !s.drafting && !s.receipt && !s.applying ? workflowButton("move-applying", "Prepare application", ' data-tone="primary"') : "";
      /* Drafting is deterministic, so a current packet is changed through the
         review editors rather than regenerated to the same result. */
      var reviewable = Boolean(packet.preview && packet.preview.resume && packet.preview.letter && packet.reviewContract >= 2);
      /* Saved edits carry over only within the same dossier: after new
         research they were made against evidence that may have changed, so
         the update starts from the current evidence instead. */
      var savedEdits = Boolean(packet.revision && (packet.revision.resume || packet.revision.letter));
      var carry = savedEdits && s.current;
      var create = s.ready && (!s.current || !reviewable) && !s.drafting && !transport.offline ? workflowButton("draft", packet.version ? "Create updated documents" : "Create résumé and cover letter", ' data-tone="primary" data-dossier-version="' + attr(s.dossier.version) + '"' + (packet.version ? ' data-packet-version="' + attr(packet.version) + '"' : "") + (carry ? " data-carry-edits" : "")) : "";
      if (s.current && !reviewable && create) html += '<p class="case__materials-copy">These documents were made before the current review checks. Create updated documents to read, edit and check them here.' + (carry ? " Your saved edits are kept." : "") + "</p>";
      if (!s.current && savedEdits && create) html += '<p class="case__materials-copy">The research changed since your edits, so updated documents start from the current evidence. Edit them again afterwards.</p>';
      if (prepare || create) html += '<div class="case__workflow-actions">' + prepare + create + "</div>";
    }
    return html + '<p class="case__hint" data-workflow-message role="status"></p></section>';
  }

  function wfApplication(m, s) {
    if ((s.applying || s.receipt) && root.JBRoleApplying && typeof root.JBRoleApplying.render === "function") {
      var api = root.JBRoleWorkflow;
      var controls = { retry: s.active && s.applying && !s.receipt, recordReceipt: Boolean(api && typeof api.recordReceipt === "function") };
      var applyingData = Object.assign({}, s.appView, { receipt: s.receipt || (s.appView && s.appView.receipt) });
      return '<div class="case__applying" data-workflow-applying>' + root.JBRoleApplying.render(applyingData, s.stalePrep ? Object.assign({}, s.jobs, { form: null, audit: null }) : s.jobs, controls) +
        (s.active && s.applying && !s.receipt ? '<div class="case__workflow-actions case__workflow-actions--quiet">' + workflowButton("move-research", "Return to Researching") +
        '<p class="case__hint" data-workflow-message role="status"></p></div>' : "") + "</div>";
    }
    return '<section class="case__section" aria-labelledby="case-app-title"><h3 class="case__section-title" id="case-app-title">Application prep</h3>' +
      '<div class="case__empty jb-empty">' + stateBean("curious") + '<p class="case__empty-h jb-empty__title">' + (s.current ? "Ready when you are" : "Documents first") + '</p><p class="jb-empty__body">' +
      (s.current ? "Prepare the application from the Résumé &amp; letter view. JobBored checks the form and audits both documents before anything is entered." :
        "Review the résumé and cover letter before preparing the application.") + "</p>" +
      '<button type="button" class="case__btn jb-empty__action" data-case-tab="drafts">Open résumé and cover letter</button></div></section>';
  }

  function wfNotes(m) {
    var id = m.identity;
    var body = m.notes ? m.notes.body : "";
    return '<div class="case__split case__split--notes">' +
      '<section class="case__section case__section--notes" aria-labelledby="case-notes-h"><h3 class="case__section-title" id="case-notes-h">Notes</h3>' +
      '<div class="case__notes"><textarea data-action="notes" aria-labelledby="case-notes-h" placeholder="Interview prep, recruiter name, links you’ve gathered, next steps…">' + esc(body) + "</textarea></div>" +
      '<p class="case__source-line">Saved to the Notes column of your sheet.</p></section>' +
      '<div class="case__aside">' + renderPeople(m) + renderRecord(m) +
      '<details class="case__disclosure" data-case-disclosure="identity"><summary>Edit role details</summary>' +
      [["title", "Title"], ["company", "Company"], ["location", "Location"], ["salary", "Pay"]].map(function (field) {
        return '<label class="case__edit-field">' + field[1] + editInput(field[0], id[field[0]], "case__fact-input", field[1]) + "</label>";
      }).join("") + "</details></div></div>";
  }

  function workflowRequest(jobKey, type, input, options) {
    var core = root.JobBoredApp && root.JobBoredApp.core;
    var app = root.JBRoleWorkflow;
    var job = core && core.getJobByStableKey && core.getJobByStableKey(jobKey);
    if (!app || !job) return Promise.resolve({ ok: false, message: "This role is no longer available on the loaded board." });
    return app.request(job, type, input, options);
  }

  /* The saved materialsTemplate preference rides each draft as `template`.
     The server prints the packet in it when the packet audit can map that
     family, and in Editorial otherwise. */
  function withTemplate(input) {
    var uc = root.CommandCenterUserContent;
    if (!uc || typeof uc.getPreferences !== "function") return Promise.resolve(input);
    return Promise.resolve()
      .then(function () { return uc.getPreferences(); })
      .then(function (prefs) {
        if (prefs && prefs.materialsTemplate) input.template = String(prefs.materialsTemplate);
        return input;
      })
      .catch(function () { return input; });
  }

  function workflowRole(jobKey) {
    var core = root.JobBoredApp && root.JobBoredApp.core;
    var app = root.JBRoleWorkflow;
    var job = core && core.getJobByStableKey && core.getJobByStableKey(jobKey);
    return app && job && typeof app.getRole === "function" ? app.getRole(job) : null;
  }

  function bindApplying(mount, jobKey) {
    var applying = root.JBRoleApplying;
    if (!applying || typeof applying.bind !== "function" || typeof mount.querySelector !== "function") return;
    var panel = mount.querySelector("[data-workflow-applying]");
    if (!panel) return;
    var api = root.JBRoleWorkflow;
    applying.bind(panel, {
      approve: function (approval) { return workflowRequest(jobKey, "approval", approval); },
      retry: function (job) { return workflowRequest(jobKey, "retry", { job: job }); },
      confirmReceipt: function (receipt) { return workflowRequest(jobKey, "receipt", receipt); },
      recordReceipt: api && typeof api.recordReceipt === "function" ? function (receiptId) { return api.recordReceipt(jobKey, receiptId); } : undefined,
    });
  }

  function handleWorkflowClick(region, button, action, jobKey) {
    var context = button.closest("[data-case-page], .case__work-head");
    var message = action === "paste" ? region.querySelector("[data-workflow-source-message]") :
      (context || region).querySelector("[data-workflow-message], [data-workflow-source-message]");
    var value = function (field) {
      var control = region.querySelector('[data-workflow-input="' + field + '"]');
      return control ? control.value : "";
    };
    var request;
    if (action === "move-applying" || action === "move-research") {
      var now = region.querySelector("[data-workflow-stage], .case__step--now");
      var stage = now && (now.dataset.workflowStage || now.getAttribute("data-stage"));
      var toStage = action === "move-applying" ? "applying" : "researching";
      var fromStage = action === "move-research" && stage !== "new" ? "applying" : stage;
      var adapter = root.JobBoredPipelineTransitionAdapter;
      if (adapter) request = adapter.move({ jobKey: jobKey, fromStage: fromStage, toStage: toStage, source: "dossier" });
    } else if (action === "paste") {
      var description = value("description");
      var sourceUrl = value("sourceUrl").trim();
      if (!description.trim() && !sourceUrl) {
        if (message) message.textContent = "Paste the description or enter the employer’s direct URL.";
        return;
      }
      if (description.trim() && (description.trim().length < 80 || description.trim().split(/\s+/).length < 10)) {
        if (message) message.textContent = "Paste the full description including duties and requirements.";
        return;
      }
      if (sourceUrl && !/^https?:\/\/[^\s]+$/i.test(sourceUrl)) {
        if (message) message.textContent = "Enter the complete employer URL beginning with https://.";
        return;
      }
      request = workflowRequest(jobKey, "research", { description: description, sourceUrl: sourceUrl });
    } else if (action === "sample") {
      var fixture = root.JBRoleWorkflowFixture;
      if (previewFixture()) {
        request = fixture.readSamplePosting(button.getAttribute("data-source-url")).then(function (input) {
          return workflowRequest(jobKey, "research", input);
        });
      }
    } else if (action === "research") {
      request = workflowRequest(jobKey, "research", {});
    } else if (action === "draft") {
      /* Updating saved documents keeps the owner's saved edits and names the
         packet it replaces, so it can't replace newer documents. */
      var draftInput = { audience: "job", style: "office-v3", dossierVersion: button.getAttribute("data-dossier-version") };
      var basePacket = button.getAttribute("data-packet-version");
      if (basePacket) draftInput.basePacketVersion = basePacket;
      if (basePacket && button.hasAttribute && button.hasAttribute("data-carry-edits")) {
        var savedRole = workflowRole(jobKey);
        var saved = savedRole && savedRole.packet && savedRole.packet.version === basePacket && savedRole.packet.revision || {};
        var carried = {};
        if (saved.resume) carried.resume = saved.resume;
        if (saved.letter) carried.letter = saved.letter;
        if (carried.resume || carried.letter) draftInput.revision = carried;
      }
      request = withTemplate(draftInput).then(function (input) { return workflowRequest(jobKey, "draft", input); });
    } else if (action === "revise" || action === "revise-reset") {
      var review = button.closest("[data-doc-review]");
      var doc = button.getAttribute("data-doc");
      var role = workflowRole(jobKey);
      var prior = role && role.packet && role.packet.revision || {};
      var revision = {};
      if (prior.resume) revision.resume = prior.resume;
      if (prior.letter) revision.letter = prior.letter;
      /* Choosing the suggested version discards a failed attempt for it once
         the reset lands; a refused reset leaves the attempt in the editor. */
      if (action === "revise-reset") {
        delete revision[doc === "resume" ? "resume" : "letter"];
        if (reviseDrafts[jobKey + "|" + doc]) reviseDrafts[jobKey + "|" + doc].reset = button.getAttribute("data-packet-version");
      }
      else if (doc === "resume") {
        var ids = Array.prototype.map.call(review.querySelectorAll("[data-revise-claim]:checked"), function (input) { return input.value; });
        if (!ids.length) { if (message) message.textContent = "Keep at least one approved line on the résumé."; return; }
        revision.resume = { claimIds: ids };
      } else {
        /* The letter is sent whole, in order, without the cleared paragraphs. */
        var raw = Array.prototype.map.call(review.querySelectorAll("[data-revise-paragraph]"), function (area) { return area.value; });
        if (raw.some(function (text) { return text.length > 1500; })) { if (message) message.textContent = "Keep each paragraph to 1,500 characters or fewer."; return; }
        var paragraphs = raw.map(function (text) { return text.trim(); }).filter(Boolean);
        if (!paragraphs.length) { if (message) message.textContent = "Keep at least one paragraph in the letter."; return; }
        revision.letter = { paragraphs: paragraphs };
      }
      /* Every change from the review, a reset included, names the packet it
         was made from, so it can't replace newer documents. */
      var payload = { audience: "job", style: "office-v3", dossierVersion: button.getAttribute("data-dossier-version"), basePacketVersion: button.getAttribute("data-packet-version") };
      if (revision.resume || revision.letter) payload.revision = revision;
      if (action === "revise") reviseDrafts[jobKey + "|" + doc] = { packet: payload.basePacketVersion, dossier: payload.dossierVersion, kind: doc, claimIds: doc === "resume" ? revision.resume.claimIds : null, paragraphs: doc === "resume" ? null : revision.letter.paragraphs };
      request = withTemplate(payload).then(function (input) { return workflowRequest(jobKey, "draft", input, { slot: "draft:" + doc }); });
    } else if (action === "clear-failed") {
      var runtime = root.JBRoleWorkflow;
      if (runtime && typeof runtime.clearFailures === "function") runtime.clearFailures(jobKey, button.getAttribute("data-action-id"));
      return;
    } else if (action === "decision") {
      request = workflowRequest(jobKey, "decision", { decision: button.getAttribute("data-value") });
    }
    if (!request) return;
    button.disabled = true;
    Promise.resolve(request).then(function (result) {
      if (result && result.ok === false && message) message.textContent = result.message || "This action could not be saved. Try again.";
    }).catch(function (error) {
      if (message) message.textContent = error.message || "This action could not be saved. Try again.";
    }).finally(function () { button.disabled = false; });
  }

  function renderTheyWant(m) {
    var w = m.theyWant;
    var theyId = "case-they-" + safeId(m.jobKey);
    if (m.loading.enrichment && !w.requirements.length) return '<section class="case__section case__section--they" id="' + attr(theyId) + '">' + sectionHead("They want") + skeletonRows(4, "Reading the posting…") + "</section>";
    if (!w.requirements.length && !w.niceToHaves.length && !w.stack.length) return "";
    var h = w.hasMatchData;
    /* DOSSIER-02: a payload the pipeline had to recover, or one the validator
       sent to review, is not evidence yet. The section says so at its head and
       again over the requirements, because that list is what a hunter acts on. */
    var review = !!(m.provenance && m.provenance.needsReview && !m.workflow);
    var kind = w.source === "scrape" ? src("scrape") : w.source === "pasted" ? src("sheet", "pasted description") : src("unknown", "source unverified");
    var html = '<section class="case__section case__section--they" id="' + attr(theyId) + '">' +
      sectionHead("They want", kind + (h ? src("derived", "matched") : "") + (review ? src("review", "unverified") : ""));
    /* C11 (TA-15): the sentence that says what is missing is also the way to
       fix it. Once a resume is on file the hint says matching is on its way. */
    if (!h && !m.workflow) {
      html += m.moves.resume
        ? '<p class="case__hint">' + (m.loading.keywords ? "Matching against your resume…" : "No résumé match result is available.") + "</p>"
        : '<p class="case__hint"><button type="button" class="case__link" data-action="open-resume">Add your resume</button> to see what matches.</p>';
    }
    var reqSub = review ? "Requirements · unverified — read these against the posting before you rely on them" :
      (!w.source ? "Requirements · confirm against the posting" : ("Requirements" + (h ? " · vs. your resume" : "")));
    /* Spec §3.2: the first visibleCount requirements render; the rest sit in
       .case__more behind a client-state toggle. Nice-to-haves keep their own
       list but move inside .case__more when collapsed, so the visible lane
       height stays bounded. At or under the cap there is no disclosure. */
    var total = w.requirements.length;
    var visibleCount = typeof w.visibleCount === "number" && w.visibleCount > 0 ? w.visibleCount : 8;
    var collapsed = total > visibleCount;
    var moreId = "case-more-" + safeId(m.jobKey);
    if (total) html += '<div class="case__sub">' + reqSub + '</div><ul class="case__req">' + marked(collapsed ? w.requirements.slice(0, visibleCount) : w.requirements, "", h) + "</ul>";
    if (collapsed) html += '<div class="case__more" id="' + attr(moreId) + '" hidden><ul class="case__req">' + marked(w.requirements.slice(visibleCount), "", h) + "</ul>";
    if (w.niceToHaves.length && collapsed) html += niceList(w.niceToHaves, h);
    if (collapsed) html += "</div>";
    /* Spec §3.2: twelve chips, then one quiet +N more chip that expands in
       place — the overflow sits in .case__chips-more under the same
       client-state pattern as the requirements disclosure. */
    function chip(s) { var st = h ? s.status : "unknown"; return '<span class="case__chip" data-status="' + st + '"><span class="case__m case__m--' + st + '"></span>' + esc(s.text) + (h && st !== "unknown" ? '<span class="case__st case__st--vh">' + esc(st) + "</span>" : "") + "</span>"; }
    if (w.stack.length) {
      html += '<div class="case__sub">Stack they name</div><div class="case__chips">' + w.stack.map(chip).join("");
      var hiddenCount = w.stackHidden && w.stackHidden.length ? w.stackHidden.length : 0;
      if (hiddenCount) {
        var stackId = "case-stack-" + safeId(m.jobKey);
        html += '<span class="case__chips-more" id="' + attr(stackId) + '" hidden>' + w.stackHidden.map(chip).join("") + "</span>" +
          '<button type="button" class="case__chip case__chip--more" data-action="toggle-stack" aria-expanded="false" aria-controls="' + attr(stackId) + '" data-collapsed-label="+' + hiddenCount + ' more">+' + hiddenCount + " more</button>";
      }
      html += "</div>";
    }
    if (w.niceToHaves.length && !collapsed) html += niceList(w.niceToHaves, h);
    if (collapsed) html += '<button type="button" class="case__more-btn" data-action="toggle-requirements" aria-expanded="false" aria-controls="' + attr(moreId) + '" data-collapsed-label="Show all ' + total + '">Show all ' + total + "</button>";
    return html + "</section>";
  }
  /* Spec §4: toggle-requirements and toggle-stack are client-state only — no
     event, no writeback. role.js is frozen, so the Case binds its own
     single delegated listener on the mount at render time. */
  function toggleDisclosure(button, panel) {
    var expanded = button.getAttribute("aria-expanded") === "true";
    if (expanded) {
      panel.setAttribute("hidden", "");
      button.setAttribute("aria-expanded", "false");
      button.textContent = button.getAttribute("data-collapsed-label") || button.textContent;
    } else {
      panel.removeAttribute("hidden");
      button.setAttribute("aria-expanded", "true");
      button.textContent = "Show fewer";
    }
  }
  /* DFIT: which drawer is open, and which roles have swept. Module-level,
     keyed by jobKey: role.js rebuilds the mount node on every render
     (renderDossier replaces region.innerHTML), so mount-carried state
     cannot survive a re-render. One dossier is live at a time. */
  var fitUi = { renderedJobKey: "", openJobKey: "", openKey: "", sweptKey: "" };
  var FIT_TOGGLE_ACTIONS = { "toggle-requirements": 1, "toggle-stack": 1, "toggle-fit-readout": 1 };
  function closestToggle(node) {
    var t = node;
    while (t && typeof t.getAttribute === "function") {
      var action = t.getAttribute("data-action");
      if (action && FIT_TOGGLE_ACTIONS[action]) return t;
      t = t.parentNode;
    }
    return null;
  }
  function panelById(mount, id) {
    if (!mount || typeof mount.querySelector !== "function" || !id) return null;
    var found = null;
    try { found = mount.querySelector("#" + id); } catch (e) { found = null; }
    if (!found) { try { found = mount.querySelector('[id="' + id + '"]'); } catch (e2) { found = null; } }
    return found;
  }
  /* The accordion: opening one readout closes the others, and clicking the
     open one closes it. Focus stays on the button; the drawer's content
     follows the last button in tab order. */
  function toggleFitReadout(mount, button) {
    var controls = button.getAttribute("aria-controls");
    var panel = panelById(mount, controls);
    var isOpen = button.getAttribute("aria-expanded") === "true";
    var all = mount && typeof mount.querySelectorAll === "function"
      ? mount.querySelectorAll('[data-action="toggle-fit-readout"]') : [];
    for (var i = 0; i < all.length; i++) {
      all[i].setAttribute("aria-expanded", "false");
      var sibling = panelById(mount, all[i].getAttribute("aria-controls"));
      if (sibling && typeof sibling.setAttribute === "function") sibling.setAttribute("hidden", "");
    }
    fitUi.openJobKey = fitUi.renderedJobKey;
    if (!isOpen) {
      button.setAttribute("aria-expanded", "true");
      if (panel && typeof panel.removeAttribute === "function") {
        panel.removeAttribute("hidden");
        panel.removeAttribute("data-instant");
      }
      fitUi.openKey = button.getAttribute("data-ro") || "";
      /* On a phone the drawer sits below the stacked rows, so bring it
         into view; block:nearest is a no-op when it is already visible. */
      if (panel && typeof panel.scrollIntoView === "function") {
        var smooth = true;
        try {
          var mm = typeof window !== "undefined" && window.matchMedia
            ? window.matchMedia("(prefers-reduced-motion: reduce)") : null;
          if (mm && mm.matches) smooth = false;
        } catch (e) { smooth = true; }
        try { panel.scrollIntoView({ block: "nearest", behavior: smooth ? "smooth" : "auto" }); } catch (e2) { /* host without it */ }
      }
    } else {
      fitUi.openKey = "";
    }
  }
  /* A verdict button outside the materials rows (the coverage tile, "You
     have") opens the quality-check modal; the rows' own buttons are
     role-materials.js's. */
  function closestGrade(node) {
    var grade = null;
    for (var t = node; t && typeof t.getAttribute === "function"; t = t.parentNode) {
      if (t.getAttribute("data-mount") === "materials" || /\bbrief-materials\b/.test(String(t.getAttribute("class") || ""))) return null;
      if (!grade && t.getAttribute("data-score-open") != null) grade = t;
    }
    return grade;
  }
  function onBoardClick(mount, event) {
    var grade = closestGrade(event && event.target);
    if (grade) {
      var rm = root.JobBoredRoleMaterials;
      if (rm && typeof rm.openScore === "function") {
        if (event && typeof event.preventDefault === "function") event.preventDefault();
        rm.openScore(grade.getAttribute("data-feature") || "", grade);
      }
      return;
    }
    var button = closestToggle(event && event.target);
    if (!button) return;
    if (button.getAttribute("data-action") === "toggle-fit-readout") {
      toggleFitReadout(mount, button);
      return;
    }
    var panel = panelById(mount, button.getAttribute("aria-controls"));
    if (!panel || typeof panel.removeAttribute !== "function") return;
    toggleDisclosure(button, panel);
  }
  function onBoardKeydown(mount, event) {
    if (!event || event.key !== "Escape") return;
    var target = event.target;
    var open = mount && typeof mount.querySelectorAll === "function"
      ? mount.querySelectorAll('[data-action="toggle-fit-readout"][aria-expanded="true"]') : [];
    for (var i = 0; i < open.length; i++) {
      var panel = panelById(mount, open[i].getAttribute("aria-controls"));
      var inside = target === open[i] ||
        (panel && typeof panel.contains === "function" && panel.contains(target));
      if (!inside) continue;
      open[i].setAttribute("aria-expanded", "false");
      if (panel && typeof panel.setAttribute === "function") panel.setAttribute("hidden", "");
      fitUi.openJobKey = fitUi.renderedJobKey;
      fitUi.openKey = "";
      if (typeof open[i].focus === "function") open[i].focus();
      /* This Escape is spent: the chrome must not also close the dossier. */
      if (typeof event.preventDefault === "function") event.preventDefault();
    }
  }
  function bindBoardToggles(mountEl) {
    if (!mountEl || typeof mountEl.addEventListener !== "function" || mountEl.__caseBoardBound) return;
    mountEl.__caseBoardBound = true;
    mountEl.addEventListener("click", function (event) { onBoardClick(mountEl, event); });
    mountEl.addEventListener("keydown", function (event) { onBoardKeydown(mountEl, event); });
  }
  /* aria-busy alone is silent: a screen reader announces nothing while the
     enrichment runs. role="status" + aria-live="polite" make the region a
     live one, and `status` gives it a line to actually read out — the Brief's
     announcement, restored (LANE-REPORT-L5.md §5, item 3). The aria-busy
     attribute stays adjacent to the class: tests/enrichment-self-heal.test.mjs
     greps this file for that exact pair. */
  function skeletonRows(n, status) {
    var s = status ? '<span class="case__skeleton-status">' + esc(status) + "</span>" : "";
    var rows = "";
    for (var i = 0; i < n; i++) rows += '<span class="case__shimmer' + (i === n - 1 ? " case__shimmer--short" : "") + '"></span>';
    return '<div class="case__skeleton" aria-busy="true" role="status" aria-live="polite"><span class="jb-empty case__skeleton-head">' + stateBean("sleepy", "sm") + s + "</span>" + rows + "</div>";
  }

  /* The verdict button from materials-score.js, or "" when it isn't loaded
     or there is nothing graded. */
  function scoreButton(m, scope) {
    var ms = root.JobBoredMaterialsScore;
    if (!m.score || !ms || typeof ms.buttonHtml !== "function") return "";
    return ms.buttonHtml(m.score.verdict, { feature: m.score.feature, scope: scope, stale: m.score.stale });
  }

  /* GRADE (D7): "You have" is the package's verdict button; what decided
     it — checks, sentences, reviews, coverage — opens in its modal. */
  function renderYouHave(m) {
    var btn = scoreButton(m, "case");
    if (!btn) return "";
    /* FIX3-W2: it names the document whose verdict it shows. */
    var doc = m.score.feature === "cover_letter" ? "Cover letter" : "Resume";
    return '<section class="case__section case__section--you">' +
      sectionHead("You have", src("ai", "ai · quality check")) +
      '<p class="case__grade"><span class="case__grade-doc">' + esc(doc) + "</span>" + btn + "</p></section>";
  }

  /* Replied is three-state, so it is a segmented control, not a toggle that
     hides one of its values behind a click. Every value is visible and the
     active one is filled; role.js reads data-value verbatim, so `Unknown`
     writes as itself. */
  var REPLY_VALUES = ["Yes", "No", "Unknown"];
  function replySegment(current) {
    var cur = current || "Unknown";
    return '<span class="case__seg" role="group" aria-label="Replied">' + REPLY_VALUES.map(function (value) {
      var on = value === cur;
      return '<button type="button" class="case__seg-b' + (on ? " case__seg-b--on" : "") + '"' +
        ' data-action="edit-field" data-field="reply" data-value="' + attr(value) + '"' +
        ' aria-pressed="' + (on ? "true" : "false") + '">' + esc(value) + "</button>";
    }).join("") + "</span>";
  }

  /* The result half of the vocabulary: the control says what it does, this
     says it happened. Painted by role.js on jb:write:succeeded and re-painted
     after every render, so a re-render mid-fade cannot swallow it. */
  function savedMark(field) {
    return '<span class="case__saved" data-saved="' + attr(field) + '" role="status" aria-live="polite"></span>';
  }

  /* Canvas: what the reader says back. Prose, so it belongs at the reading
     measure rather than in a 320px widget column. */
  function renderSayThis(m) {
    var points = m.moves.talkingPoints;
    if (!points.length) return "";
    return '<section class="case__section case__section--say">' + sectionHead("Say this", src("ai")) +
      '<ul class="case__tp">' + points.map(function (t, i) { return '<li><span class="case__idx">' + (i < 9 ? "0" : "") + (i + 1) + "</span><span>" + esc(t) + "</span></li>"; }).join("") + "</ul>" +
    "</section>";
  }

  /* Ledger: bounded widgets, every one designed and audited at 320px. The
     materials mount is a frozen contract — role-materials.js renders its rows
     into it — so this section renders whether or not there is a manifest. */
  function renderMaterialsSection() {
    return '<section class="case__section case__section--materials">' + sectionHead("Materials", src("files")) +
      '<div class="case__materials" data-mount="materials"></div>' +
    "</section>";
  }

  /* A ledger row puts its label ABOVE its value, so the value gets the row's
     full width: a nowrap mono label beside a `width: 60%` input is what
     truncated "Dana Whitfield (Talent Partner)" to "Dana Whitfield (Talent
     Partn" in the shipped dossier (TEARDOWN §7). */
  function ledgerRow(label, control, saved) {
    return '<div class="case__row"><dt class="case__k">' + esc(label) + (saved || "") + "</dt><dd>" + control + "</dd></div>";
  }
  function renderPeople(m) {
    var p = m.moves.people;
    /* People opens with a sentence rather than a form: the one move that
       follows from the four facts below it. */
    return '<section class="case__section case__section--people">' + sectionHead("People", src("sheet")) +
      '<p class="case__move"><span class="case__move-k">Next move</span>' +
      '<span class="case__move-v">' + esc(p.nextMove) + "</span></p>" +
      '<dl class="case__rows case__rows--people">' +
      ledgerRow("Contact", editInput("contact", p.contact, "case__v case__v--edit", "Contact", ' placeholder="Add a contact"'), savedMark("contact")) +
      ledgerRow("Last contact", editInput("heardBack", p.lastContactAt, "case__v case__v--edit", "Last contact", ' placeholder="Add a date"'), savedMark("heardBack")) +
      ledgerRow("Replied", replySegment(p.replied), savedMark("reply")) +
      /* Spec §3.7: the native date control stays, but its raw mm/dd/yyyy
         never reads as content — a Not-set sibling shows only while the
         input's value is empty (see the .case__date CSS rule). */
      ledgerRow("Follow-up", '<span class="case__date"><input class="case__v case__v--edit" data-action="edit-field" data-field="followupAt" type="date" data-original="' + attr(isoDateOrEmpty(p.followUpAt)) + '" value="' + attr(isoDateOrEmpty(p.followUpAt)) + '"' + (p.followUpAt && !isoDateOrEmpty(p.followUpAt) ? ' data-unparsed="' + attr(p.followUpAt) + '"' : "") + ' aria-label="Follow-up date"><span class="case__date-empty">Not set</span></span>', savedMark("followupAt")) +
    "</dl></section>";
  }

  function renderNotes(m) {
    var body = m.notes ? m.notes.body : "";
    return '<section class="case__section case__section--notes"><h3 class="case__vh">Notes</h3>' +
      '<div class="case__notes"><textarea data-action="notes" placeholder="Interview prep, recruiter name, links you’ve gathered, next steps…">' + esc(body) + "</textarea></div>" +
    "</section>";
  }

  function renderRecord(m) {
    if (!m.record.length) return "";
    return '<section class="case__section case__section--record">' + sectionHead("The record", src("sheet") + src("files")) +
      '<div class="case__events" data-count="' + m.record.length + '">' + m.record.map(function (e) {
        return '<div class="case__ev case__ev--' + esc(e.state) + '"><div class="case__ev-dot"></div><div class="case__ev-d">' + esc(e.at || "—") + '</div><div class="case__ev-t">' + esc(e.label) + (e.detail ? "<small>" + esc(e.detail) + "</small>" : "") + "</div></div>";
      }).join("") + "</div>" +
      (m.provenance && m.provenance.freshness ? '<div class="case__stamp case__stamp--fresh">' + esc(m.provenance.freshness) + "</div>" : "") +
    "</section>";
  }

  function workflowPage(model) {
    var s = wfState(model);
    var role = s.role;
    var applying = Boolean(role.receipt ||
      (model.workflow.transport && model.workflow.transport.preparing && model.stage.current === "researching"));
    var currentStage = applying && !role.receipt ? "applying" : model.stage.current;
    var phase = applying && !role.receipt ? "application" : role.packet ? "drafts" : "posting";
    var sections = [
      ["posting", "Posting", wfPosting(model, s)],
      ["fit", "Fit & evidence", wfFit(model, s)],
      ["drafts", "Résumé & letter", wfMaterials(model, s)],
    ];
    if (role.receipt || s.active) sections.push(["application", role.receipt ? "Submission details" : "Application prep", wfApplication(model, s)]);
    sections.push(["notes", "Notes & history", wfNotes(model)]);
    return '<div class="case case--workflow" data-workflow-stage="' + attr(currentStage) + '" data-case-phase="' + phase + '">' + wfHeader(model, s, currentStage) +
      '<nav class="case__work-nav" aria-label="Dossier sections">' + sections.map(function (entry) {
        return '<button type="button" data-case-tab="' + entry[0] + '"><span class="case__tab-label">' + esc(entry[1]) + "</span>" + tabMark(entry[0], model, s) + "</button>";
      }).join("") + '</nav><div class="case__work-content">' + sections.map(function (entry) {
        return '<div data-case-page="' + entry[0] + '" hidden>' + entry[2] + "</div>";
      }).join("") + "</div></div>";
  }

  /* W2-S3 show-tab: another surface (the morning inbox's Edit, an approved
     application's Open) opens a role on one dossier tab. The caller sets the
     role, then dispatches { action: "show-tab", tab, jobKey } on the next
     tick; the dossier may still be loading then, so the request waits for
     that role's tabbed page for a short while and is dropped otherwise. */
  var SHOW_TABS = { posting: true, fit: true, drafts: true, application: true, notes: true };
  var SHOW_TAB_TTL_MS = 10000;
  var pendingTab = null;

  function liveWorkflowOwner(jobKey) {
    if (typeof document === "undefined") return null;
    var region = document.querySelector('[data-region="role"]');
    var current = region && region.__workflowPage;
    if (!current || String(current.jobKey) !== jobKey || typeof region.__workflowSelect !== "function") return null;
    if (!region.querySelector(".case--workflow")) return null;
    return region;
  }

  function onShowTab(event) {
    var d = event && event.detail;
    if (!d || d.action !== "show-tab") return;
    var tab = String(d.tab || "");
    if (!SHOW_TABS[tab] || d.jobKey == null) return;
    var jobKey = String(d.jobKey);
    var region = liveWorkflowOwner(jobKey);
    if (region) {
      pendingTab = null;
      /* Focus stays where opening the role put it (the dossier heading). */
      region.__workflowSelect(tab, false);
      return;
    }
    pendingTab = { jobKey: jobKey, tab: tab, at: Date.now() };
  }

  function takePendingTab(jobKey) {
    var p = pendingTab;
    if (!p) return null;
    if (Date.now() - p.at > SHOW_TAB_TTL_MS) { pendingTab = null; return null; }
    if (p.jobKey !== String(jobKey)) return null;
    pendingTab = null;
    return p.tab;
  }

  /* role.js sends jb:role:action on document and window; document only, so
     one request selects once. */
  if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
    document.addEventListener("jb:role:action", onShowTab);
  }

  function bindWorkflowPage(mount, jobKey) {
    var page = mount.querySelector(".case--workflow");
    var phase = page.dataset.casePhase;
    var owner = mount.closest('[data-region="role"]') || mount;
    var previous = owner.__workflowPage;
    function select(target, focus) {
      var panels = page.querySelectorAll("[data-case-page]");
      if (!Array.from(panels).some(function (panel) { return panel.dataset.casePage === target; })) target = phase;
      owner.__workflowPage = { jobKey: jobKey, phase: phase, target: target };
      page.querySelectorAll("[data-case-page]").forEach(function (panel) {
        panel.hidden = panel.dataset.casePage !== target;
      });
      page.querySelectorAll(".case__work-nav button").forEach(function (button) {
        if (button.dataset.caseTab === target) button.setAttribute("aria-current", "page");
        else button.removeAttribute("aria-current");
      });
      if (focus) {
        var selected = page.querySelector('.case__work-nav [aria-current="page"]');
        if (selected) {
          selected.focus({ preventScroll: true });
          if (focus === "jump") selected.scrollIntoView({ block: "nearest" });
        }
      }
    }
    owner.__workflowSelect = select;
    var asked = takePendingTab(jobKey);
    if (asked) select(asked, false);
    else select(previous && previous.jobKey === jobKey && previous.phase === phase ? previous.target : phase);
    page.addEventListener("click", function (event) {
      var docTab = event.target.closest("[data-doc-tab]");
      if (docTab) {
        page.querySelectorAll("[data-doc-tab]").forEach(function (b) { b.setAttribute("aria-pressed", b === docTab ? "true" : "false"); });
        page.querySelectorAll("[data-doc-review]").forEach(function (panel) { panel.hidden = panel.getAttribute("data-doc-review") !== docTab.getAttribute("data-doc-tab"); });
        return;
      }
      var edit = event.target.closest("[data-doc-edit], [data-doc-cancel]");
      if (edit) {
        var box = edit.closest(".case__review-edit");
        var editor = box && box.querySelector("[data-doc-editor]");
        var toggle = box && box.querySelector("[data-doc-edit]");
        if (editor && toggle) {
          var open = edit.hasAttribute("data-doc-edit");
          if (!open) {
            /* Cancel discards what wasn't saved, so a later save can't carry it. */
            editor.querySelectorAll("[data-revise-paragraph]").forEach(function (area) { area.value = area.getAttribute("data-saved") || ""; });
            editor.querySelectorAll("[data-revise-claim]").forEach(function (input) { input.checked = input.getAttribute("data-saved") === "true"; });
            var notice = editor.querySelector(".case__notice");
            if (notice) notice.remove();
            var panel = edit.closest("[data-doc-review]");
            var panelDoc = panel && panel.getAttribute("data-doc-review");
            if (panelDoc) delete reviseDrafts[jobKey + "|" + panelDoc];
          }
          editor.hidden = !open;
          toggle.hidden = open;
          toggle.setAttribute("aria-expanded", open ? "true" : "false");
          var first = open && editor.querySelector("input, textarea");
          if (first) first.focus({ preventScroll: false });
          else if (!open) toggle.focus();
        }
        return;
      }
      var jumpNotes = event.target.closest("[data-case-notes]");
      if (jumpNotes) {
        select("notes", true);
        var rail = page.querySelector('[data-case-page="notes"]');
        var followup = jumpNotes.getAttribute("data-case-note-field") === "followupAt";
        var notes = rail && rail.querySelector(followup ? '[data-field="followupAt"]' : '[data-action="notes"]');
        if (notes && followup) {
          var contact = notes.closest("details");
          if (contact) contact.open = true;
        }
        if (notes) notes.focus();
        return;
      }
      var button = event.target.closest("[data-case-tab]");
      if (!button) return;
      select(button.dataset.caseTab, button.closest(".case__work-nav") ? true : "jump");
      var handoff = button.hasAttribute("data-open-handoff") && page.querySelector('[data-case-disclosure="handoff"]');
      if (handoff) {
        handoff.open = true;
        handoff.querySelector("summary").focus({ preventScroll: true });
        handoff.scrollIntoView({ block: "center" });
      }
    });
  }

  function render(mount, model) {
    if (!mount || !model) return;
    if (model.workflow) {
      mount.innerHTML = workflowPage(model);
      bindWorkflowPage(mount, model.jobKey);
      bindApplying(mount, model.jobKey);
      return;
    }
    var stages = root.JobBoredStages;
    /* The canvas holds prose and the ledger holds bounded widgets (SPEC §2).
       Three rules decide what goes where, and they are the reason a 320px
       ledger does not repeat the shipped bug: anything that is sentences gets
       a reading measure, anything that is a row or a pill or a field is
       designed for 320px, and anything the reader might want while looking at
       something else is in the docket. */
    var canvas = '<div class="case__canvas">' +
      (model.oneLine ? '<div class="case__quote"><span class="case__k">' + esc(model.oneLineSource || "AI summary") + '</span>' + esc(model.oneLine) + "</div>" : "") +
      renderTheyWant(model) + renderYouHave(model) +
      renderSayThis(model) + renderNotes(model) +
    "</div>";
    var existingMaterials = (model.moves.materials || []).some(function (doc) { return doc.status === "ready" || doc.status === "review"; });
    var ledger = '<aside class="case__ledger" aria-label="Role ledger">' +
      (!model.workflow ? renderMaterialsSection() : existingMaterials ? '<details class="case__source-details" data-case-disclosure="earlier-materials"><summary>Earlier materials</summary>' + renderMaterialsSection() + "</details>" : "") +
      renderPeople(model) + renderRecord(model) +
    "</aside>";
    /* Source order is reading order, tab order and the single-column order
       (SPEC §2): masthead, verdict, docket, then the read. The ledger follows
       the canvas in source order and is never reordered visually, so tab order
       and reading order agree at every width (WCAG 1.3.2, 2.4.3). */
    /* C12 (TA-18): one inline line for a missing AI provider, in place of the
       stacked red toasts that covered the docket on every open. */
    var notice = model.notice
      ? '<p class="case__notice" role="status">' + esc(model.notice) + "</p>"
      : "";
    /* Spec §4 (casefit): the They-want disclosures are client-state only;
       the Case binds its own single delegated listener on the mount. */
    bindBoardToggles(mount);
    /* DFIT: the open drawer belongs to its role — a re-render of the same
       role restores it, and opening another role resets it. */
    fitUi.renderedJobKey = model.jobKey || "";
    if (fitUi.openJobKey !== fitUi.renderedJobKey) {
      fitUi.openJobKey = fitUi.renderedJobKey;
      fitUi.openKey = "";
    }
    var posting = renderPosting(model);
    var overview = posting ? '<div class="case__overview">' + posting + "</div>" : "";
    mount.innerHTML = '<div class="case">' +
      renderRail(model) + notice + (model.workflow ? renderDocket(model, stages) + overview + renderVerdict(model) : overview + renderVerdict(model) + renderDocket(model, stages)) +
      '<div class="case__body">' + canvas + ledger + "</div>" +
    "</div>";
    bindApplying(mount, model.jobKey);
  }

  root.JobBoredCase = root.JobBoredCase || {};
  root.JobBoredCase.render = render;
  root.JobBoredCase.handleWorkflowClick = handleWorkflowClick;
  root.JobBoredCase.workflowRequest = workflowRequest;
})(typeof window !== "undefined" ? window : globalThis);
