// jb-tab-badge.js — Tab badge (favicon count) (PAINT, owner: lane T; SPEC §3.5)
// ------------------------------------------------------------
// Draws the favicon with the number of dated Today items due today or
// earlier, and puts the plain icon back at zero.
//
// Where the data comes from (keep this working when the morning page
// is rebuilt):
//   - window.JobBored.getTodayQueue() (app.js, backed by today-data.js)
//     -> items[].dueMs. An item counts when dueMs is a number before the
//     next local midnight. Undated items (dueMs null: replies, gone quiet,
//     worth a look) do not count.
//   - The plain icon is the first <link rel="icon"> in <head>; its href is
//     kept on the element as data-jb-toy-plain and restored at zero.
//   - Refreshes on jb:data:loaded, jb:pipeline:rendered,
//     jb:write:succeeded, tab focus, and once a minute (day rollover).
//   - Drawn only while the app is signed in (body.jb-authed, kept by
//     app-bootstrap.js); the plain icon comes back the moment that ends.
// Nothing stored. Classic script, off-by-failure, no network, no Sheet
// writes.
(function (root) {
  "use strict";
  if (!root) return;
  var doc = root.document;
  var SIZE = 64;

  function warn(err) {
    try { root.console && root.console.warn("[jb-toys] tab badge", err); } catch (_) { /* */ }
  }
  function safe(fn) {
    return function () {
      try { return fn.apply(this, arguments); } catch (err) { warn(err); return undefined; }
    };
  }

  /** Next local midnight after nowMs. */
  function endOfToday(nowMs) {
    var d = new Date(nowMs);
    return new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1).getTime();
  }

  /** Dated queue items due today or earlier. */
  function dueCount(queue, nowMs) {
    var items = queue && Array.isArray(queue.items) ? queue.items : [];
    var end = endOfToday(nowMs);
    var n = 0;
    items.forEach(function (it) {
      var due = it && it.dueMs;
      if (typeof due === "number" && isFinite(due) && due < end) n += 1;
    });
    return n;
  }

  function badgeText(n) { return n > 9 ? "9+" : String(n); }

  function readQueue() {
    var api = root.JobBored;
    try { return api && typeof api.getTodayQueue === "function" ? api.getTodayQueue() : null; } catch (_) { return null; }
  }

  function iconLink() {
    if (!doc || typeof doc.querySelector !== "function") return null;
    return doc.querySelector('link[rel~="icon"]');
  }

  function cssVar(name, fallback) {
    try {
      var v = root.getComputedStyle(doc.documentElement).getPropertyValue(name).trim();
      return v || fallback;
    } catch (_) { return fallback; }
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

  var shown = null;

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

  /** Draw the plain icon plus the count, then swap the link's href. */
  function paint(link, plain, n) {
    var img = new root.Image();
    img.onload = safe(function () {
      if (shown !== n || !authed()) return; // a newer count arrived, or signed out, while loading
      var canvas = doc.createElement("canvas");
      canvas.width = SIZE;
      canvas.height = SIZE;
      var ctx = canvas.getContext("2d");
      ctx.drawImage(img, 0, 0, SIZE, SIZE);
      var text = badgeText(n);
      var r = text.length > 1 ? 19 : 17;
      var cx = SIZE - r - 1;
      var cy = r + 1;
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.fillStyle = cssVar("--jb-amber", "#EF8F26");
      ctx.fill();
      ctx.lineWidth = 3;
      ctx.strokeStyle = cssVar("--jb-bean-line", "#003851");
      ctx.stroke();
      ctx.fillStyle = cssVar("--jb-on-accent", "#06283A");
      ctx.font = "800 " + (text.length > 1 ? 20 : 24) + "px system-ui, sans-serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(text, cx, cy + 1);
      link.setAttribute("href", canvas.toDataURL("image/png"));
    });
    img.src = plain;
  }

  var update = safe(function () {
    var link = iconLink();
    if (!link) return;
    var plain = link.getAttribute("data-jb-toy-plain");
    if (plain == null) {
      plain = link.getAttribute("href") || "";
      link.setAttribute("data-jb-toy-plain", plain);
    }
    var n = authed() ? dueCount(readQueue(), Date.now()) : 0;
    if (n === shown) return;
    shown = n;
    if (n === 0) { link.setAttribute("href", plain); return; }
    paint(link, plain, n);
  });

  var pending = null;
  function schedule() {
    if (!authed()) { clear(); return; }
    if (pending) return;
    pending = root.setTimeout(function () { pending = null; update(); }, 150);
  }

  /** Signed out (or session ended): cancel queued work and put the plain icon back. */
  var clear = safe(function () {
    if (pending) { root.clearTimeout(pending); pending = null; }
    var link = iconLink();
    var plain = link && link.getAttribute("data-jb-toy-plain");
    if (link && plain != null) link.setAttribute("href", plain);
    shown = 0;
  });

  var start = safe(function () {
    if (!doc || typeof doc.addEventListener !== "function") return;
    ["jb:data:loaded", "jb:pipeline:rendered"].forEach(function (name) {
      doc.addEventListener(name, schedule);
    });
    doc.addEventListener("jb:write:succeeded", function (e) { if (!foreign(e)) schedule(); });
    doc.addEventListener("visibilitychange", schedule);
    if (typeof root.MutationObserver === "function" && doc.body) {
      new root.MutationObserver(safe(function () { if (authed()) update(); else clear(); }))
        .observe(doc.body, { attributes: true, attributeFilter: ["class"] });
    }
    if (typeof root.setInterval === "function") root.setInterval(update, 60000);
    update();
  });

  root.JobBoredPaint = root.JobBoredPaint || {};
  root.JobBoredPaint.tabBadge = {
    ready: true,
    dueCount: dueCount,
    badgeText: badgeText,
    count: function () { return dueCount(readQueue(), Date.now()); },
    update: update,
    clear: clear,
    current: function () { return shown; },
  };

  if (doc && doc.readyState === "loading" && typeof doc.addEventListener === "function") {
    doc.addEventListener("DOMContentLoaded", start);
  } else {
    start();
  }
})(typeof window !== "undefined" ? window : this);
