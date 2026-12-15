// jb-momentum.js — Momentum strip (PAINT, owner: lane T; SPEC §3.5)
// ------------------------------------------------------------
// Days in a row on the board, plus this week (Mon–Sun) as seven dots,
// mounted into [data-jb-host="momentum"] in the top bar.
//
// Where the data comes from (keep this working when the morning page
// is rebuilt):
//   - An "active day" is a local calendar day on which the document saw
//     at least one `jb:write:succeeded` event (flowing-writes.js emitResult,
//     pipeline-transition-adapter.js settleSuccess — stage moves arrive as
//     kind "pipeline:move"). Any successful write counts: it is the person
//     changing something on the board.
//   - Stored only here, per Sheet (window.JobBored.getSheetId()):
//     localStorage["jb-toy-momentum:<sheetId>"] =
//     { v: 1, days: ["YYYY-MM-DD", ...] } (local days, newest 70 kept).
//     The old unscoped "jb-toy-momentum" key is removed, never migrated.
//   - Shown only while the app is signed in (body.jb-authed, kept by
//     app-bootstrap.js); emptied, with its timers cancelled, when that ends.
//   - The host is rebuilt with the top bar (flowing-chrome.js
//     buildPaintHosts); a MutationObserver refills it when it comes back.
// Hidden until there is an active day this week or a live streak. A
// missed day resets the streak silently: no copy about the break.
// Classic script, off-by-failure, no network, no Sheet writes.
(function (root) {
  "use strict";
  if (!root) return;
  var STORE = "jb-toy-momentum";
  var KEEP = 70;
  var doc = root.document;

  function warn(err) {
    try { root.console && root.console.warn("[jb-toys] momentum", err); } catch (_) { /* */ }
  }
  function safe(fn) {
    return function () {
      try { return fn.apply(this, arguments); } catch (err) { warn(err); return undefined; }
    };
  }
  function pad(n) { return (n < 10 ? "0" : "") + n; }
  function keyOfDate(d) { return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate()); }
  /** Local calendar day "YYYY-MM-DD" for a timestamp. */
  function dayKey(ms) { return keyOfDate(new Date(ms)); }
  function parseKey(key) {
    var p = String(key).split("-");
    return new Date(Number(p[0]), Number(p[1]) - 1, Number(p[2]));
  }
  /** Shift a day key by whole local days (built from parts, so DST-safe). */
  function addDays(key, n) {
    var d = parseKey(key);
    return keyOfDate(new Date(d.getFullYear(), d.getMonth(), d.getDate() + n));
  }
  function validKey(k) { return typeof k === "string" && /^\d{4}-\d{2}-\d{2}$/.test(k); }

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
  /** The open Sheet's id, or "" (nothing is read or stored without one). */
  function sheetId() {
    try {
      var api = root.JobBored;
      var id = api && typeof api.getSheetId === "function" ? api.getSheetId() : "";
      return typeof id === "string" ? id.trim() : "";
    } catch (_) { return ""; }
  }
  function scopedKey() { var id = sheetId(); return id ? STORE + ":" + id : null; }

  function read() {
    var key = scopedKey();
    if (!key) return { v: 1, days: [] };
    try {
      var raw = root.localStorage && root.localStorage.getItem(key);
      var data = raw ? JSON.parse(raw) : null;
      var days = data && Array.isArray(data.days) ? data.days.filter(validKey) : [];
      return { v: 1, days: days };
    } catch (_) {
      return { v: 1, days: [] };
    }
  }
  function save(state) {
    var key = scopedKey();
    if (!key) return;
    try { root.localStorage.setItem(key, JSON.stringify(state)); } catch (_) { /* storage blocked */ }
  }

  /** Add the day of `ms` to the state (sorted, unique, newest KEEP). */
  function record(state, ms) {
    var days = (state && Array.isArray(state.days) ? state.days.slice() : []).filter(validKey);
    var k = dayKey(ms);
    if (days.indexOf(k) === -1) days.push(k);
    days.sort();
    if (days.length > KEEP) days = days.slice(days.length - KEEP);
    return { v: 1, days: days };
  }

  /** Consecutive active days ending today, or yesterday while today is still open. */
  function streak(days, today) {
    var set = {};
    (days || []).forEach(function (k) { set[k] = true; });
    var k = set[today] ? today : addDays(today, -1);
    var n = 0;
    while (set[k]) { n += 1; k = addDays(k, -1); }
    return n;
  }

  /** This week, Monday first: [{ key, active, today, future }] x 7. */
  function weekDots(days, today) {
    var set = {};
    (days || []).forEach(function (k) { set[k] = true; });
    var dow = (parseKey(today).getDay() + 6) % 7;
    var monday = addDays(today, -dow);
    var out = [];
    for (var i = 0; i < 7; i += 1) {
      var k = addDays(monday, i);
      out.push({ key: k, active: !!set[k], today: k === today, future: k > today });
    }
    return out;
  }

  /** What the strip shows, or null when there is nothing true to show. */
  function view(state, nowMs) {
    var days = state && state.days ? state.days : [];
    var today = dayKey(nowMs);
    var run = streak(days, today);
    var dots = weekDots(days, today);
    var activeWeek = dots.filter(function (d) { return d.active; }).length;
    if (run === 0 && activeWeek === 0) return null;
    var text = "";
    if (run >= 2) text = run + " days in a row";
    else if (run === 1) text = days.indexOf(today) !== -1 ? "Active today" : "Active yesterday";
    var week = activeWeek + " of 7 days this week";
    return {
      streak: run,
      text: text,
      dots: dots,
      activeThisWeek: activeWeek,
      label: (text ? text + ". " : "") + "Active " + week + ".",
    };
  }

  function html(model, justKey) {
    if (!model) return "";
    var dots = model.dots.map(function (d) {
      var st = d.active ? "on" : d.future ? "future" : "off";
      return '<span class="jb-momentum__dot" data-state="' + st + '"' +
        (d.today ? ' data-today=""' : "") +
        (d.active && d.key === justKey ? ' data-just=""' : "") + "></span>";
    }).join("");
    // Compact for the top bar: bean + count + dots. The sentence is the
    // accessible name and the tooltip, never visible text.
    return '<div class="jb-momentum" data-streak="' + model.streak + '" title="' + model.label + '">' +
      '<span class="jb-toy-sr">' + model.label + "</span>" +
      '<jb-bean class="jb-momentum__bean" mood="' + (model.streak >= 2 ? "stoked" : "curious") + '" size="20" decorative></jb-bean>' +
      (model.streak >= 1 ? '<span class="jb-momentum__count" aria-hidden="true">' + model.streak + "</span>" : "") +
      '<span class="jb-momentum__dots" aria-hidden="true">' + dots + "</span>" +
      "</div>";
  }


  function hostEl() {
    return doc && typeof doc.querySelector === "function" ? doc.querySelector('[data-jb-host="momentum"]') : null;
  }

  var render = safe(function (justKey) {
    if (!authed()) { clear(); return; }
    var host = hostEl();
    if (!host) return;
    var markup = html(view(read(), Date.now()), justKey);
    // Compare with what we last wrote (jb-bean expands its own markup, so
    // host.innerHTML never equals the string we set).
    if (!justKey && host._jbToyMarkup === markup && (host.firstChild || !markup)) return;
    host.innerHTML = markup;
    host._jbToyMarkup = markup;
    fit();
  });

  /* The top bar has fixed room. Step the strip down until neither a top-bar
     control nor the group around them spills into the bar's side margin:
     full (bean, count, dots) -> mini (bean, count) -> count -> none
     (screen-reader text only). */
  var LEVELS = ["full", "mini", "count", "none"];
  function barOverflows(bar) {
    var vw = doc.documentElement ? doc.documentElement.clientWidth : 0;
    if (!vw) return false;
    var edge = vw - (parseFloat(root.getComputedStyle(bar).paddingRight) || 0);
    var els = bar.querySelectorAll("a, button, .page-top__actions, .jb-momentum");
    for (var i = 0; i < els.length; i += 1) {
      var r = els[i].getBoundingClientRect();
      if (r.width && (r.left < -0.5 || r.right > edge + 0.5)) return true;
    }
    return false;
  }
  var fit = safe(function () {
    var host = hostEl();
    var strip = host && host.querySelector ? host.querySelector(".jb-momentum") : null;
    var bar = host && host.closest ? host.closest(".page-top") : null;
    if (!strip || !bar) return;
    for (var i = 0; i < LEVELS.length; i += 1) {
      strip.setAttribute("data-fit", LEVELS[i]);
      if (!barOverflows(bar)) return;
    }
  });
  var fitTimer = null;
  function scheduleFit() {
    if (fitTimer) root.clearTimeout(fitTimer);
    fitTimer = root.setTimeout(function () { fitTimer = null; fit(); }, 120);
  }

  /** STEP F: a move pinned to another Sheet (detail.sheetId) is not the open Sheet's. */
  function foreign(e) {
    var d = e && e.detail;
    var pinned = d && typeof d.sheetId === "string" ? d.sheetId.trim() : "";
    return !!pinned && pinned !== sheetId();
  }

  var onWrite = safe(function (e) {
    if (!authed() || !sheetId() || foreign(e)) return;
    var now = Date.now();
    var before = read();
    var k = dayKey(now);
    var fresh = before.days.indexOf(k) === -1;
    save(record(before, now));
    render(fresh ? k : undefined);
  });

  var pending = null;
  function schedule() {
    if (pending || !authed()) return;
    pending = root.setTimeout(function () {
      pending = null;
      var host = hostEl();
      // Refill only a host the top bar rebuilt empty; our own writes leave it full.
      if (host && !host.firstChild) render();
    }, 60);
  }

  /** Signed out (or session ended): empty the host and cancel queued work. */
  var clear = safe(function () {
    if (pending) { root.clearTimeout(pending); pending = null; }
    if (fitTimer) { root.clearTimeout(fitTimer); fitTimer = null; }
    var host = hostEl();
    if (host) { host.innerHTML = ""; host._jbToyMarkup = ""; }
  });

  var start = safe(function () {
    try { root.localStorage.removeItem(STORE); } catch (_) { /* storage blocked */ }
    if (!doc || typeof doc.addEventListener !== "function") return;
    doc.addEventListener("jb:write:succeeded", onWrite);
    // A different Sheet loaded while signed in: show that Sheet's days.
    doc.addEventListener("jb:data:loaded", function () { render(); });
    doc.addEventListener("jb:pipeline:rendered", function () { if (!authed()) clear(); });
    if (typeof root.addEventListener === "function") {
      root.addEventListener("storage", safe(function (e) { if (!e || e.key === null || e.key === scopedKey()) render(); }));
    }
    if (typeof root.MutationObserver === "function" && doc.body) {
      new root.MutationObserver(schedule).observe(doc.body, { childList: true, subtree: true });
      new root.MutationObserver(safe(function () { if (authed()) render(); else clear(); }))
        .observe(doc.body, { attributes: true, attributeFilter: ["class"] });
    }
    if (typeof root.addEventListener === "function") root.addEventListener("resize", scheduleFit);
    if (doc.fonts && doc.fonts.ready && typeof doc.fonts.ready.then === "function") doc.fonts.ready.then(fit);
    // Day rollover: recheck once a minute (cheap: one storage read).
    if (typeof root.setInterval === "function") root.setInterval(render, 60000);
    render();
  });

  root.JobBoredPaint = root.JobBoredPaint || {};
  root.JobBoredPaint.momentum = {
    ready: true,
    dayKey: dayKey,
    addDays: addDays,
    record: record,
    streak: streak,
    weekDots: weekDots,
    view: view,
    html: html,
    render: render,
    clear: clear,
    fit: fit,
    _onWrite: onWrite,
    storeKey: scopedKey,
  };

  if (doc && doc.readyState === "loading" && typeof doc.addEventListener === "function") {
    doc.addEventListener("DOMContentLoaded", start);
  } else {
    start();
  }
})(typeof window !== "undefined" ? window : this);
