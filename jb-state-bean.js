// jb-state-bean.js — Bean in Today / Dawn empty and waiting states (PAINT lane S; SPEC §3.3 step 4)
// ------------------------------------------------------------
// today.js and dawn.js render their empty, loading and error states and are
// never edited by the repaint (SPEC §0.9). This decorator watches the two
// regions and, for each existing state element (found by its existing class),
// adds the kit's .jb-empty class plus one decorative <jb-bean> in the right
// mood as its first child. It never edits text, never removes anything and
// survives re-renders (both scripts replace their nodes, so a fresh node is
// simply decorated again).
//
// Moods (SPEC §2.4): sleepy for nothing due and quiet waiting (empty,
// loading), curious for setup and errors (first run, "didn't load").
//
// Classic script (no import/export), attaches to window, off-by-failure:
// every entry point is wrapped so a thrown error cannot break the page.
// No network, no Sheet writes.
(function (root) {
  "use strict";
  if (!root) return;
  var ns = (root.JobBoredPaint = root.JobBoredPaint || {});

  var REGIONS = ['[data-region="today"]', '[data-region="dawn"]'];
  var MARK = "data-jb-state-bean";
  var FAILED_RE = /didn.t load|couldn.t|could not|failed/i;

  function stateMood(el) {
    var text = String(el.textContent || "");
    if (FAILED_RE.test(text)) return "curious";
    return "sleepy";
  }

  /* Each state: its existing selector, the mood rule and the bean size.
     Title / body hooks are added so the kit's .jb-empty type applies. */
  var STATES = [
    { sel: ".today-empty", mood: stateMood, size: "md", title: ".today-empty__line", body: ".today-empty__hint" },
    { sel: ".today-first-run", mood: function () { return "curious"; }, size: "md", body: ".today-first-run__lede" },
    { sel: ".brief-leads-section--empty", mood: stateMood, size: "md", title: ".brief-leads-empty", body: ".brief-leads-empty__hint" },
    { sel: ".brief-letgo__empty", mood: function () { return "sleepy"; }, size: "sm" },
  ];

  function firstBean(el) {
    var c = el.firstElementChild;
    return c && String(c.tagName).toLowerCase() === "jb-bean" && c.hasAttribute(MARK) ? c : null;
  }

  function decorateOne(el, spec) {
    var mood = spec.mood(el);
    if (!el.classList.contains("jb-empty")) el.classList.add("jb-empty");
    if (!el.classList.contains("jb-empty--" + spec.size)) el.classList.add("jb-empty--" + spec.size);
    if (spec.title) {
      var t = el.querySelector(spec.title);
      if (t && !t.classList.contains("jb-empty__title")) t.classList.add("jb-empty__title");
    }
    if (spec.body) {
      var b = el.querySelector(spec.body);
      if (b && !b.classList.contains("jb-empty__body")) b.classList.add("jb-empty__body");
    }
    var bean = firstBean(el);
    if (bean) {
      if (bean.getAttribute("mood") !== mood) bean.setAttribute("mood", mood);
      return;
    }
    var doc = el.ownerDocument || root.document;
    bean = doc.createElement("jb-bean");
    bean.setAttribute("class", "jb-empty__bean");
    bean.setAttribute("mood", mood);
    bean.setAttribute("size", spec.size);
    bean.setAttribute("decorative", "");
    bean.setAttribute(MARK, "");
    el.insertBefore(bean, el.firstChild);
  }

  function decorate() {
    try {
      var doc = root.document;
      if (!doc) return;
      var regions = doc.querySelectorAll(REGIONS.join(","));
      for (var r = 0; r < regions.length; r++) {
        var region = regions[r];
        for (var s = 0; s < STATES.length; s++) {
          var found = region.querySelectorAll(STATES[s].sel);
          for (var i = 0; i < found.length; i++) {
            try { decorateOne(found[i], STATES[s]); } catch (_) { /* one bad node never stops the rest */ }
          }
        }
      }
    } catch (_) {
      /* off-by-failure */
    }
  }

  var observers = [];
  var queued = false;
  function schedule() {
    if (queued) return;
    queued = true;
    var run = function () { queued = false; decorate(); };
    try {
      if (typeof root.requestAnimationFrame === "function") root.requestAnimationFrame(run);
      else if (typeof root.setTimeout === "function") root.setTimeout(run, 0);
      else run();
    } catch (_) {
      queued = false;
    }
  }

  function watch() {
    try {
      var doc = root.document;
      var MO = root.MutationObserver;
      if (!doc || typeof MO !== "function") return;
      var regions = doc.querySelectorAll(REGIONS.join(","));
      for (var r = 0; r < regions.length; r++) {
        var region = regions[r];
        if (region.__jbStateBeanWatched) continue;
        region.__jbStateBeanWatched = true;
        var mo = new MO(schedule);
        mo.observe(region, { childList: true, subtree: true });
        observers.push(mo);
      }
    } catch (_) {
      /* off-by-failure */
    }
  }

  function start() {
    watch();
    decorate();
  }

  ns.stateBean = { ready: true, decorate: decorate, start: start };

  try {
    var doc = root.document;
    if (doc && doc.readyState === "loading" && typeof doc.addEventListener === "function") {
      doc.addEventListener("DOMContentLoaded", start);
    } else {
      start();
    }
  } catch (_) {
    /* off-by-failure */
  }
})(typeof window !== "undefined" ? window : this);
