// jb-density.js — Board density (roomy / compact) (PAINT, owner: lane P; SPEC §3.5)
// ------------------------------------------------------------
// Mounts one icon toggle ("Compact cards", aria-pressed) into [data-jb-host="density"] in the
// pipeline toolbar (pipeline.js buildToolbar places the host and calls
// mount() after each shell build), applies the choice as data-density on the
// pipeline region, and remembers it in localStorage["jb-board-density"].
// With nothing stored, 430px and below starts compact (STEP C).
// pipeline.css owns the look. Classic script (no import/export), attaches to
// window, off-by-failure (a thrown error must not break the page), no
// network, no Sheet writes.
(function (root) {
  "use strict";
  if (!root) return;

  var STORAGE_KEY = "jb-board-density";
  // STEP C: with nothing stored, a phone (430px and below) starts compact.
  var PHONE_QUERY = "(max-width: 430px)";

  function phoneDefault() {
    try {
      return root.matchMedia && root.matchMedia(PHONE_QUERY).matches ? "compact" : "roomy";
    } catch (_) {
      return "roomy";
    }
  }

  function stored() {
    try {
      var v = root.localStorage && root.localStorage.getItem(STORAGE_KEY);
      return v === "compact" || v === "roomy" ? v : null;
    } catch (_) {
      return null;
    }
  }
  var LABEL = "Compact cards";
  var ICON = '<svg viewBox="0 0 16 16" width="16" height="16" focusable="false" aria-hidden="true" fill="none" ' +
    'stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><path d="M3 4h10M3 8h10M3 12h10"></path></svg>';

  /** The stored choice wins at any width; otherwise the width decides. */
  function read() {
    return stored() || phoneDefault();
  }

  function store(choice) {
    try {
      if (root.localStorage) root.localStorage.setItem(STORAGE_KEY, choice);
    } catch (_) { /* storage blocked: the choice lasts this page view */ }
  }

  function apply(region, choice) {
    region.setAttribute("data-density", choice);
    var buttons = region.querySelectorAll("[data-density-toggle]");
    for (var i = 0; i < buttons.length; i++) {
      buttons[i].setAttribute("aria-pressed", choice === "compact" ? "true" : "false");
    }
  }

  /* One quiet icon toggle: pressed = compact, released = roomy (default). */
  function controlHtml() {
    return '<button type="button" class="pipe-tool__chip pipe-tool__chip--density" data-density-toggle' +
      ' aria-pressed="false" aria-label="' + LABEL + '" title="' + LABEL + '">' + ICON + "</button>";
  }

  /** Fill the region's density host (once per host) and apply the stored choice. */
  function mount(region) {
    try {
      if (!region || typeof region.querySelector !== "function") return false;
      var host = region.querySelector('[data-jb-host="density"]');
      if (host && !host.querySelector("[data-density-toggle]")) {
        host.innerHTML = controlHtml();
        host.addEventListener("click", function (e) {
          var btn = e.target && e.target.closest ? e.target.closest("[data-density-toggle]") : null;
          if (!btn) return;
          var next = btn.getAttribute("aria-pressed") === "true" ? "roomy" : "compact";
          store(next);
          apply(region, next);
        });
      }
      apply(region, read());
      return true;
    } catch (err) {
      try { root.console && root.console.warn("[jb-density] mount failed", err); } catch (_) {}
      return false;
    }
  }

  function mountPage() {
    var doc = root.document;
    if (!doc || typeof doc.querySelector !== "function") return;
    var region = doc.querySelector('[data-region="pipeline"]');
    if (region) mount(region);
  }

  root.JobBoredPaint = root.JobBoredPaint || {};
  root.JobBoredPaint.density = {
    ready: true,
    mount: mount,
    get: read,
    set: function (choice) {
      var next = choice === "compact" ? "compact" : "roomy";
      store(next);
      mountPage();
      return next;
    },
  };

  try { mountPage(); } catch (_) { /* off-by-failure */ }

  // Crossing 430px with nothing stored follows the new width.
  try {
    var mql = root.matchMedia && root.matchMedia(PHONE_QUERY);
    if (mql && typeof mql.addEventListener === "function") {
      mql.addEventListener("change", function () {
        if (!stored()) mountPage();
      });
    }
  } catch (_) { /* off-by-failure */ }
})(typeof window !== "undefined" ? window : this);
