// jb-recap.js — Weekly recap card (PAINT, owner: lane T; SPEC §3.5)
// ------------------------------------------------------------
// A card with this week's numbers and a "Save as picture" button (SVG
// drawn to a canvas, downloaded as PNG, no dependency). Mounts into
// [data-jb-host="recap"], the sibling right after the Dawn region.
//
// Where the data comes from (keep this working when the morning page
// is rebuilt):
//   - found / applied only: window.JobBoredApp.brief.getBriefStats(rows)
//     (daily-brief.js) -> discRecent / appRecent over
//     window.JobBored.getPipelineJobs(). The brief's own window runs from
//     local midnight seven days ago to the end of today, eight calendar
//     dates; rows dated on the oldest of those are dropped before its
//     counter runs, so both figures cover exactly the seven dates the card
//     prints. Without both figures, or when both are zero, nothing renders.
//   - No replies or offers: the toy cannot see a reliable, dated history.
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
   *  `eighth` is the brief's extra oldest date, [today - 7, today - 6). */
  function weekWindow(nowMs) {
    var today = new Date(nowMs);
    today.setHours(0, 0, 0, 0);
    var y = today.getFullYear();
    var mo = today.getMonth();
    var d = today.getDate();
    return {
      start: new Date(y, mo, d - 6).getTime(),
      end: new Date(y, mo, d + 1).getTime(),
      today: today.getTime(),
      eighth: new Date(y, mo, d - 7).getTime(),
    };
  }

  /**
   * found / applied over the seven printed dates, counted by the brief's own
   * getBriefStats(rows). Rows dated on the brief's eighth (oldest) date are
   * left out per field, parsed the way the brief parses (new Date(str)).
   */
  function weekStats(getStats, jobs, nowMs) {
    if (typeof getStats !== "function" || !Array.isArray(jobs)) return null;
    var w = weekWindow(nowMs);
    function onEighth(v) {
      if (!v) return false;
      var t = new Date(v).getTime();
      return isFinite(t) && t >= w.eighth && t < w.start;
    }
    var found = getStats(jobs.filter(function (j) { return !(j && onEighth(j.dateFound)); }));
    var applied = getStats(jobs.filter(function (j) { return !(j && onEighth(j.appliedDate)); }));
    if (!found || !applied) return null;
    return { discRecent: found.discRecent, appRecent: applied.appRecent };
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
    if (stats.discRecent === 0 && stats.appRecent === 0) return null;
    var w = weekWindow(nowMs);
    var items = [
      { id: "found", value: stats.discRecent, label: "found" },
      { id: "applied", value: stats.appRecent, label: "applied" },
    ];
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
    var colW = 116;
    var W = Math.max(480, 48 + n * colW + 170);
    var H = 260;
    var out = '<svg xmlns="http://www.w3.org/2000/svg" width="' + W + '" height="' + H + '" viewBox="0 0 ' + W + " " + H + '">' +
      '<rect width="' + W + '" height="' + H + '" fill="' + xml(c.page || c.bg) + '"/>' +
      '<rect x="26" y="26" width="' + (W - 48) + '" height="' + (H - 48) + '" rx="18" fill="' + xml(c.shade) + '"/>' +
      '<rect x="20" y="20" width="' + (W - 48) + '" height="' + (H - 48) + '" rx="18" fill="' + xml(c.bg) + '" stroke="' + xml(c.edge) + '" stroke-width="2"/>' +
      '<text x="48" y="76" font-family="' + xml(f.display) + '" font-size="40" font-weight="700" fill="' + xml(c.accent) + '">' + xml(m.title) + "</text>" +
      '<text x="48" y="102" font-family="' + xml(f.body) + '" font-size="15" fill="' + xml(c.soft) + '">' + xml(m.range) + "</text>";
    for (var i = 0; i < n; i += 1) {
      var x = 48 + i * colW;
      out += '<text x="' + x + '" y="172" font-family="' + xml(f.body) + '" font-size="44" font-weight="800" fill="' + xml(c.ink) + '">' + xml(m.items[i].value) + "</text>" +
        '<text x="' + x + '" y="198" font-family="' + xml(f.body) + '" font-size="15" fill="' + xml(c.soft) + '">' + xml(m.items[i].label) + "</text>";
    }
    if (bean) {
      out += '<g transform="translate(' + (W - 160) + ',' + (H - 170) + ')"><svg width="104" height="104" viewBox="0 0 120 120">' +
        String(bean).replace(/^<svg[^>]*>/, "").replace(/<\/svg>\s*$/, "") + "</svg></g>";
    }
    return out + "</svg>";
  }

  function cssVar(name) {
    try { return root.getComputedStyle(doc.documentElement).getPropertyValue(name).trim(); } catch (_) { return ""; }
  }

  var save = safe(function (host) {
    if (!authed()) return;
    var m = model(stats(), Date.now());
    if (!m) return;
    var card = host.querySelector(".jb-recap__card");
    var title = host.querySelector(".jb-recap__title");
    var label = host.querySelector(".jb-recap__label");
    var cs = root.getComputedStyle(card);
    var ts = root.getComputedStyle(title);
    var ls = label ? root.getComputedStyle(label) : cs;
    var colors = {
      page: cssVar("--jb-paper-2") || cs.backgroundColor,
      bg: cs.backgroundColor,
      ink: cs.color,
      accent: ts.color,
      soft: ls.color,
      edge: cs.borderTopColor,
      // --jb-shade is an "r, g, b" triplet for the solid shadow.
      shade: cssVar("--jb-shade") ? "rgba(" + cssVar("--jb-shade") + ", 0.18)" : cs.borderTopColor,
    };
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
    var app = root.JobBoredApp;
    var brief = app && app.brief;
    var api = root.JobBored;
    try {
      if (!brief || typeof brief.getBriefStats !== "function") return null;
      var jobs = api && typeof api.getPipelineJobs === "function" ? api.getPipelineJobs() : null;
      return weekStats(function (rows) { return brief.getBriefStats(rows); }, jobs, Date.now());
    } catch (_) { return null; }
  }

  function hostEl() {
    return doc && typeof doc.querySelector === "function" ? doc.querySelector('[data-jb-host="recap"]') : null;
  }

  var render = safe(function () {
    var host = hostEl();
    if (!host) return;
    var markup = authed() ? html(model(stats(), Date.now())) : "";
    if (host._jbToyMarkup === markup && (host.firstChild || !markup)) return;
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
    var host = hostEl();
    if (host) { host.innerHTML = ""; host._jbToyMarkup = ""; }
  });

  var start = safe(function () {
    if (!doc || typeof doc.addEventListener !== "function") return;
    ["jb:data:loaded", "jb:pipeline:rendered", "jb:write:succeeded", "jb:themechange"].forEach(function (name) {
      doc.addEventListener(name, schedule);
    });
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
