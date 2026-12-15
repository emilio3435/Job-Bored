// jb-recap.js — Weekly recap card (PAINT, owner: lane T; SPEC §3.5)
// ------------------------------------------------------------
// A card with this week's numbers and a "Save as picture" button (SVG
// drawn to a canvas, downloaded as PNG, no dependency). Mounts into
// [data-jb-host="recap"], the sibling right after the Dawn region.
//
// Where the data comes from (keep this working when the morning page
// is rebuilt):
//   - found / applied only, counted here over window.JobBored.getPipelineJobs()
//     from each row's dateFound / appliedDate by local calendar date
//     (localDay below: a date-only "2026-12-05" is Dec 5 in every time zone;
//     cells that are not dates are ignored). The window is the seven local
//     dates ending today, inclusive, exactly the range the card prints.
//     Without a row list, or when both figures are zero (and no covered
//     stage move, STEP F), nothing renders.
//   - STEP A: a third figure, "moved to a screen or interview": distinct
//     roles moved forward into phone screen or interviewing in this browser
//     inside the same seven dates (jb-history.js movedInto). Shown only when
//     the history covers the whole window (coversSince(local midnight of the
//     first date)); otherwise the card stays at found and applied. Never
//     called replies: a manual move is not a reply. The picture exports the
//     model that painted the card (STEP F).
//   - Shown only while the app is signed in (body.jb-authed, kept by
//     app-bootstrap.js); emptied the moment that ends.
//   - Refreshes on jb:data:loaded, jb:pipeline:rendered,
//     jb:write:succeeded and jb:themechange.
// Classic script, off-by-failure, no network, no Sheet writes, nothing stored.
(function (root) {
  "use strict";
  if (!root) return;
  var MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  var doc = root.document;

  function warn(err) {
    try { root.console && root.console.warn("[jb-toys] recap", err); } catch (_) { /* */ }
  }
  function safe(fn) {
    return function () {
      try { return fn.apply(this, arguments); } catch (err) { warn(err); return undefined; }
    };
  }
  function esc(s) {
    return String(s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }
  /** Signed in: the dashboard is shown (app-bootstrap.js mirrors it onto
   *  body.jb-authed) and a live session holds a token. Both, because after a
   *  sign-out with no OAuth client the demo board can show the dashboard
   *  again in the same task. */
  function authed() {
    var b = doc && doc.body;
    if (!(b && b.classList && typeof b.classList.contains === "function" && b.classList.contains("jb-authed"))) return false;
    try {
      var api = root.JobBored;
      return !!(api && typeof api.getAccessToken === "function" && api.getAccessToken());
    } catch (_) { return false; }
  }

  /** Seven local calendar dates ending today: [today - 6 days 00:00, tomorrow 00:00).
   *  `startKey` / `todayKey` are the first and last dates as "YYYY-MM-DD". */
  function weekWindow(nowMs) {
    var today = new Date(nowMs);
    today.setHours(0, 0, 0, 0);
    var y = today.getFullYear();
    var mo = today.getMonth();
    var d = today.getDate();
    var start = new Date(y, mo, d - 6).getTime();
    return {
      start: start,
      end: new Date(y, mo, d + 1).getTime(),
      today: today.getTime(),
      startKey: localDate(start),
      todayKey: localDate(today.getTime()),
    };
  }

  /** Local calendar date "YYYY-MM-DD" of a Sheet date cell, or null when the
   *  cell is not a date. A date-only value ("2026-12-05") is that calendar date
   *  as written, never UTC midnight. Other shapes the app accepts (Date objects,
   *  ISO date-times, "12/5/2026", "Dec 5, 2026") land on their local date.
   *  Bare numbers and words ("TBD") are not dates. */
  function localDay(value) {
    var d = null;
    if (Object.prototype.toString.call(value) === "[object Date]") {
      d = value;
    } else if (typeof value === "string") {
      var s = value.trim();
      var m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(s);
      if (m) {
        d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
        if (d.getMonth() !== Number(m[2]) - 1 || d.getDate() !== Number(m[3])) return null;
      } else if (/\d/.test(s) && !/^\d+$/.test(s)) {
        d = new Date(s);
      }
    }
    if (!d || !isFinite(d.getTime())) return null;
    var p = function (n) { return (n < 10 ? "0" : "") + n; };
    return d.getFullYear() + "-" + p(d.getMonth() + 1) + "-" + p(d.getDate());
  }

  /**
   * found / applied over the seven printed dates, counted here from the rows'
   * own Date Found / Applied Date by local calendar date. Cells that are not
   * dates are ignored. Null without a row list.
   */
  function weekStats(jobs, nowMs, history) {
    if (!Array.isArray(jobs)) return null;
    var w = weekWindow(nowMs);
    var moved = null;
    try {
      if (history && typeof history.coversSince === "function" && typeof history.movedInto === "function" &&
          history.coversSince(w.start) === true) {
        var keys = history.movedInto(["phone-screen", "interviewing"], w.start, w.end);
        if (Array.isArray(keys)) moved = keys.length;
      }
    } catch (_) { moved = null; }
    function inWeek(v) {
      var k = localDay(v);
      return k !== null && k >= w.startKey && k <= w.todayKey;
    }
    var found = 0;
    var applied = 0;
    jobs.forEach(function (j) {
      if (!j) return;
      if (inWeek(j.dateFound)) found += 1;
      if (inWeek(j.appliedDate)) applied += 1;
    });
    var out = { discRecent: found, appRecent: applied };
    if (moved !== null) out.moved = moved;
    return out;
  }

  function fmtDay(ms) { var d = new Date(ms); return MONTHS[d.getMonth()] + " " + d.getDate(); }

  function localDate(ms) {
    var d = new Date(ms);
    var p = function (n) { return (n < 10 ? "0" : "") + n; };
    return d.getFullYear() + "-" + p(d.getMonth() + 1) + "-" + p(d.getDate());
  }

  function isCount(n) { return typeof n === "number" && isFinite(n) && n >= 0; }

  /** Card model, or null when found and applied are not both known. */
  function model(stats, nowMs) {
    if (!stats || !isCount(stats.discRecent) || !isCount(stats.appRecent)) return null;
    // STEP F: a covered week with stage moves still has something to show.
    if (stats.discRecent === 0 && stats.appRecent === 0 && !(isCount(stats.moved) && stats.moved > 0)) return null;
    var w = weekWindow(nowMs);
    var items = [
      { id: "found", value: stats.discRecent, label: "found" },
      { id: "applied", value: stats.appRecent, label: "applied" },
    ];
    if (isCount(stats.moved)) items.push({ id: "moved", value: stats.moved, label: "moved to a screen or interview" });
    return {
      title: "Your week",
      range: fmtDay(w.start) + " to " + fmtDay(w.today),
      items: items,
      file: "jobbored-week-" + localDate(w.today) + ".png",
    };
  }

  var DL_SVG = '<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" focusable="false"><path d="M8 2v8M4.5 6.5 8 10l3.5-3.5M3 13h10" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg>';

  function html(m) {
    if (!m) return "";
    var stats = m.items.map(function (it) {
      return '<div class="jb-recap__stat" data-stat="' + esc(it.id) + '">' +
        '<span class="jb-recap__num">' + esc(it.value) + "</span>" +
        '<span class="jb-recap__label">' + esc(it.label) + "</span></div>";
    }).join("");
    return '<section class="jb-recap" aria-labelledby="jb-recap-title">' +
      '<div class="jb-recap__card">' +
      '<div class="jb-recap__head">' +
      '<h2 class="jb-recap__title" id="jb-recap-title">' + esc(m.title) + "</h2>" +
      '<p class="jb-recap__range">' + esc(m.range) + "</p>" +
      "</div>" +
      '<div class="jb-recap__stats">' + stats + "</div>" +
      '<jb-bean class="jb-recap__bean" mood="proud" size="64" decorative></jb-bean>' +
      "</div>" +
      '<button type="button" class="jb-btn jb-btn--secondary jb-btn--sm jb-recap__save" data-jb-toy-action="save-recap">' +
      DL_SVG + "<span>Save as picture</span></button>" +
      "</section>";
  }

  /* ---------- Save as picture ---------- */

  function xml(s) { return esc(s); }

  /** Resolve var(--token, fallback) in bean markup to plain colours. */
  function resolveVars(markup, read) {
    return String(markup).replace(/var\((--[\w-]+)\s*,\s*([^)]+)\)/g, function (_, name, fb) {
      var v = read ? read(name) : "";
      return v || fb.trim();
    });
  }

  /**
   * The picture as an SVG string. `colors`: { bg, ink, accent, edge, shade,
   * soft }; `fonts`: { display, body }. `bean`: optional SVG markup.
   */
  function buildSvg(m, colors, fonts, bean) {
    var c = colors || {};
    var f = fonts || {};
    var n = m.items.length;
    /* Each column is as wide as its label needs (15px body text), at least 116. */
    var cols = m.items.map(function (it) { return Math.max(116, Math.ceil(String(it.label).length * 7.6) + 28); });
    var total = cols.reduce(function (a, b) { return a + b; }, 0);
    var W = Math.max(480, 48 + total + 170);
    var H = 260;
    var out = '<svg xmlns="http://www.w3.org/2000/svg" width="' + W + '" height="' + H + '" viewBox="0 0 ' + W + " " + H + '">' +
      '<rect width="' + W + '" height="' + H + '" fill="' + xml(c.page || c.bg) + '"/>' +
      '<rect x="26" y="26" width="' + (W - 48) + '" height="' + (H - 48) + '" rx="18" fill="' + xml(c.shade) + '"/>' +
      '<rect x="20" y="20" width="' + (W - 48) + '" height="' + (H - 48) + '" rx="18" fill="' + xml(c.bg) + '" stroke="' + xml(c.edge) + '" stroke-width="2"/>' +
      '<text x="48" y="76" font-family="' + xml(f.display) + '" font-size="40" font-weight="700" fill="' + xml(c.accent) + '">' + xml(m.title) + "</text>" +
      '<text x="48" y="102" font-family="' + xml(f.body) + '" font-size="15" fill="' + xml(c.soft) + '">' + xml(m.range) + "</text>";
    for (var i = 0, x = 48; i < n; x += cols[i], i += 1) {
      out += '<text x="' + x + '" y="172" font-family="' + xml(f.body) + '" font-size="44" font-weight="800" fill="' + xml(c.ink) + '">' + xml(m.items[i].value) + "</text>" +
        '<text x="' + x + '" y="198" font-family="' + xml(f.body) + '" font-size="15" fill="' + xml(c.soft) + '">' + xml(m.items[i].label) + "</text>";
    }
    if (bean) {
      out += '<g transform="translate(' + (W - 160) + ',' + (H - 170) + ')"><svg width="104" height="104" viewBox="0 0 120 120">' +
        String(bean).replace(/^<svg[^>]*>/, "").replace(/<\/svg>\s*$/, "") + "</svg></g>";
    }
    return out + "</svg>";
  }

  function cssVar(name, el) {
    try { return root.getComputedStyle(el || doc.documentElement).getPropertyValue(name).trim(); } catch (_) { return ""; }
  }

  /** The picture's colours: the recap's own values (jb-toys.css, per theme) and
   *  the theme's tokens. Never the painted card: the Brief's This week tile
   *  takes its fill and border away (morning.css) and darkens its labels. */
  function pictureColors(recap) {
    var ink = cssVar("--jb-recap-ink", recap);
    return {
      page: cssVar("--jb-paper-2"),
      bg: cssVar("--jb-recap-bg", recap),
      ink: ink,
      accent: cssVar("--jb-recap-accent", recap),
      soft: ink,
      edge: cssVar("--jb-edge"),
      // --jb-shade is an "r, g, b" triplet for the solid shadow.
      shade: "rgba(" + cssVar("--jb-shade") + ", 0.18)",
    };
  }

  var save = safe(function (host) {
    if (!authed()) return;
    // STEP F: the picture is the card on screen, not a fresh recompute.
    var m = host && host._jbRecapModel;
    if (!m) return;
    var cs = root.getComputedStyle(host.querySelector(".jb-recap__card"));
    var ts = root.getComputedStyle(host.querySelector(".jb-recap__title"));
    var colors = pictureColors(host.querySelector(".jb-recap"));
    var fonts = { display: ts.fontFamily, body: cs.fontFamily };
    var beanApi = root.JobBoredBean;
    var bean = beanApi && typeof beanApi.markup === "function" ? resolveVars(beanApi.markup("proud"), cssVar) : "";
    var svg = buildSvg(m, colors, fonts, bean);
    var img = new root.Image();
    img.onload = safe(function () {
      var scale = 2;
      var canvas = doc.createElement("canvas");
      canvas.width = (img.naturalWidth || img.width) * scale;
      canvas.height = (img.naturalHeight || img.height) * scale;
      var ctx = canvas.getContext("2d");
      ctx.scale(scale, scale);
      ctx.drawImage(img, 0, 0);
      canvas.toBlob(safe(function (blob) {
        if (!blob) return;
        var url = root.URL.createObjectURL(blob);
        var a = doc.createElement("a");
        a.href = url;
        a.download = m.file;
        a.rel = "noopener";
        doc.body.appendChild(a);
        a.click();
        a.remove();
        root.setTimeout(function () { root.URL.revokeObjectURL(url); }, 4000);
      }), "image/png");
    });
    img.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg);
  });

  /* ---------- mount ---------- */

  function stats() {
    var api = root.JobBored;
    try {
      var jobs = api && typeof api.getPipelineJobs === "function" ? api.getPipelineJobs() : null;
      return weekStats(jobs, Date.now(), root.JobBoredHistory || null);
    } catch (_) { return null; }
  }

  /** STEP F: a write pinned to another Sheet (detail.sheetId) is not the open Sheet's. */
  function foreign(e) {
    try {
      var d = e && e.detail;
      var pinned = d && typeof d.sheetId === "string" ? d.sheetId.trim() : "";
      if (!pinned) return false;
      var api = root.JobBored;
      var id = api && typeof api.getSheetId === "function" ? api.getSheetId() : "";
      return pinned !== (typeof id === "string" ? id.trim() : "");
    } catch (_) { return false; }
  }

  function hostEl() {
    return doc && typeof doc.querySelector === "function" ? doc.querySelector('[data-jb-host="recap"]') : null;
  }

  /** Every recap host in the page, in document order. The Brief's This week
   *  tile holds one (UX Today take A), ahead of the page's own. */
  function hostEls() {
    if (doc && typeof doc.querySelectorAll === "function") {
      return Array.prototype.slice.call(doc.querySelectorAll('[data-jb-host="recap"]'));
    }
    var one = hostEl();
    return one ? [one] : [];
  }

  function emptyHost(host) {
    if (!host._jbToyMarkup && !host.firstChild) return;
    host.innerHTML = "";
    host._jbToyMarkup = "";
    host._jbRecapModel = null;
  }

  var render = safe(function () {
    var host = hostEl();
    if (!host) return;
    /* One recap in the page: a host painted before the Brief added its own
       would keep that paint's numbers, since later paints go to the first. */
    hostEls().forEach(function (other) { if (other !== host) emptyHost(other); });
    var m = authed() ? model(stats(), Date.now()) : null;
    var markup = html(m);
    if (host._jbToyMarkup === markup && (host.firstChild || !markup)) return;
    host._jbRecapModel = m;
    host.innerHTML = markup;
    host._jbToyMarkup = markup;
    if (!host._jbToyBound && typeof host.addEventListener === "function") {
      host._jbToyBound = true;
      host.addEventListener("click", safe(function (e) {
        var t = e && e.target && e.target.closest ? e.target.closest('[data-jb-toy-action="save-recap"]') : null;
        if (t) save(host);
      }));
    }
  });

  var pending = null;
  function schedule() {
    if (!authed()) { clear(); return; }
    if (pending) return;
    pending = root.setTimeout(function () { pending = null; render(); }, 120);
  }

  /** Signed out (or session ended): empty the host now, drop the queued refresh. */
  var clear = safe(function () {
    if (pending) { root.clearTimeout(pending); pending = null; }
    hostEls().forEach(emptyHost);
  });

  var start = safe(function () {
    if (!doc || typeof doc.addEventListener !== "function") return;
    /* jb:brief:rendered: the Brief's This week tile holds a recap host
       (UX Today take A) and a repaint of the Brief replaces it. */
    ["jb:data:loaded", "jb:pipeline:rendered", "jb:themechange", "jb:brief:rendered"].forEach(function (name) {
      doc.addEventListener(name, schedule);
    });
    doc.addEventListener("jb:write:succeeded", function (e) { if (!foreign(e)) schedule(); });
    if (typeof root.MutationObserver === "function" && doc.body) {
      new root.MutationObserver(safe(function () { if (authed()) render(); else clear(); }))
        .observe(doc.body, { attributes: true, attributeFilter: ["class"] });
    }
    render();
  });

  root.JobBoredPaint = root.JobBoredPaint || {};
  root.JobBoredPaint.recap = {
    ready: true,
    weekWindow: weekWindow,
    weekStats: weekStats,
    localDay: localDay,
    model: model,
    html: html,
    buildSvg: buildSvg,
    resolveVars: resolveVars,
    render: render,
    clear: clear,
    save: save,
  };

  if (doc && doc.readyState === "loading" && typeof doc.addEventListener === "function") {
    doc.addEventListener("DOMContentLoaded", start);
  } else {
    start();
  }
})(typeof window !== "undefined" ? window : this);
