// jb-recap.js — Weekly recap card (PAINT, owner: lane T; SPEC §3.5)
// ------------------------------------------------------------
// A card with this week's numbers and a "Save as picture" button (SVG
// drawn to a canvas, downloaded as PNG, no dependency). Mounts into
// [data-jb-host="recap"], the sibling right after the Dawn region.
//
// Where the data comes from (keep this working when the morning page
// is rebuilt):
//   - found / applied: window.JobBoredApp.brief.getBriefStats()
//     (daily-brief.js) -> discRecent / appRecent, the brief's rolling
//     week (local midnight seven days ago up to the end of today).
//     Always shown; without them, or when both are zero, nothing renders.
//   - replies / offers: only from dated stage moves this browser saw,
//     localStorage["jb-toy-moves"] (written by jb-milestones.js), and only
//     when that log started before this week began, so the figure covers
//     the whole week. Replies = distinct roles moved into phone screen or
//     interviewing; offers = distinct roles moved into offer. Shown only
//     when above zero. Never an all-time count.
//   - Refreshes on jb:data:loaded, jb:pipeline:rendered,
//     jb:write:succeeded and jb:themechange.
// Classic script, off-by-failure, no network, no Sheet writes.
(function (root) {
  "use strict";
  if (!root) return;
  var MOVES = "jb-toy-moves";
  var DAY = 86400000;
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
  function readJson(key) {
    try {
      var raw = root.localStorage && root.localStorage.getItem(key);
      return raw ? JSON.parse(raw) : null;
    } catch (_) { return null; }
  }

  /** The brief's rolling week: [today - 7 days 00:00, tomorrow 00:00). */
  function weekWindow(nowMs) {
    var today = new Date(nowMs);
    today.setHours(0, 0, 0, 0);
    var start = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 7).getTime();
    var end = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 1).getTime();
    return { start: start, end: end, today: today.getTime() };
  }

  function fmtDay(ms) { var d = new Date(ms); return MONTHS[d.getMonth()] + " " + d.getDate(); }

  function isCount(n) { return typeof n === "number" && isFinite(n) && n >= 0; }

  /** Card model, or null when found and applied are not both known. */
  function model(stats, moveLog, nowMs) {
    if (!stats || !isCount(stats.discRecent) || !isCount(stats.appRecent)) return null;
    if (stats.discRecent === 0 && stats.appRecent === 0) return null;
    var w = weekWindow(nowMs);
    var items = [
      { id: "found", value: stats.discRecent, label: "found" },
      { id: "applied", value: stats.appRecent, label: "applied" },
    ];
    var log = moveLog && Array.isArray(moveLog.moves) ? moveLog : null;
    // Only a log that started before this week can give a whole-week figure.
    if (log && isFinite(log.since) && log.since <= w.start) {
      var replies = {};
      var offers = {};
      log.moves.forEach(function (m) {
        if (!m || !(m.at >= w.start && m.at < w.end)) return;
        var key = m.key == null ? "at:" + m.at : String(m.key);
        if (m.kind === "phone" || m.kind === "interview") replies[key] = true;
        else if (m.kind === "offer") offers[key] = true;
      });
      var r = Object.keys(replies).length;
      var o = Object.keys(offers).length;
      if (r > 0) items.push({ id: "replies", value: r, label: r === 1 ? "reply" : "replies" });
      if (o > 0) items.push({ id: "offers", value: o, label: o === 1 ? "offer" : "offers" });
    }
    return {
      title: "Your week",
      range: fmtDay(w.start) + " to " + fmtDay(w.today),
      items: items,
      file: "jobbored-week-" + new Date(w.today).toISOString().slice(0, 10) + ".png",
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
    var m = model(stats(), readJson(MOVES), Date.now());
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
    try { return brief && typeof brief.getBriefStats === "function" ? brief.getBriefStats() : null; } catch (_) { return null; }
  }

  function hostEl() {
    return doc && typeof doc.querySelector === "function" ? doc.querySelector('[data-jb-host="recap"]') : null;
  }

  var render = safe(function () {
    var host = hostEl();
    if (!host) return;
    var markup = html(model(stats(), readJson(MOVES), Date.now()));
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

  var pending = false;
  function schedule() {
    if (pending) return;
    pending = true;
    root.setTimeout(function () { pending = false; render(); }, 120);
  }

  var start = safe(function () {
    if (!doc || typeof doc.addEventListener !== "function") return;
    ["jb:data:loaded", "jb:pipeline:rendered", "jb:write:succeeded", "jb:themechange"].forEach(function (name) {
      doc.addEventListener(name, schedule);
    });
    render();
  });

  root.JobBoredPaint = root.JobBoredPaint || {};
  root.JobBoredPaint.recap = {
    ready: true,
    weekWindow: weekWindow,
    model: model,
    html: html,
    buildSvg: buildSvg,
    resolveVars: resolveVars,
    render: render,
    save: save,
  };

  if (doc && doc.readyState === "loading" && typeof doc.addEventListener === "function") {
    doc.addEventListener("DOMContentLoaded", start);
  } else {
    start();
  }
})(typeof window !== "undefined" ? window : this);
