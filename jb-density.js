// jb-density.js — Board density (roomy / compact) (PAINT, owner: lane P; SPEC §3.5)
// ------------------------------------------------------------
// Mounts a Roomy / Compact choice into [data-jb-host="density"] in the
// pipeline toolbar (pipeline.js buildToolbar places the host and calls
// mount() after each shell build), applies the choice as data-density on the
// pipeline region, and remembers it in localStorage["jb-board-density"].
// pipeline.css owns the look. Classic script (no import/export), attaches to
// window, off-by-failure (a thrown error must not break the page), no
// network, no Sheet writes.
(function (root) {
  "use strict";
  if (!root) return;

  var STORAGE_KEY = "jb-board-density";
  var CHOICES = [
    { key: "roomy", label: "Roomy" },
    { key: "compact", label: "Compact" },
  ];

  function read() {
    try {
      var v = root.localStorage && root.localStorage.getItem(STORAGE_KEY);
      return v === "compact" ? "compact" : "roomy";
    } catch (_) {
      return "roomy";
    }
  }

  function store(choice) {
    try {
      if (root.localStorage) root.localStorage.setItem(STORAGE_KEY, choice);
    } catch (_) { /* storage blocked: the choice lasts this page view */ }
  }

  function apply(region, choice) {
    region.setAttribute("data-density", choice);
    var buttons = region.querySelectorAll("[data-density-choice]");
    for (var i = 0; i < buttons.length; i++) {
      var on = buttons[i].getAttribute("data-density-choice") === choice;
      buttons[i].setAttribute("aria-pressed", on ? "true" : "false");
    }
  }

  function controlHtml() {
    return '<div class="pipe-density" role="group" aria-label="Card density">' +
      CHOICES.map(function (c) {
        return '<button type="button" class="pipe-tool__chip pipe-tool__chip--density" data-density-choice="' +
          c.key + '" aria-pressed="false">' + c.label + "</button>";
      }).join("") +
      "</div>";
  }

  /** Fill the region's density host (once per host) and apply the stored choice. */
  function mount(region) {
    try {
      if (!region || typeof region.querySelector !== "function") return false;
      var host = region.querySelector('[data-jb-host="density"]');
      if (host && !host.querySelector("[data-density-choice]")) {
        host.innerHTML = controlHtml();
        host.addEventListener("click", function (e) {
          var btn = e.target && e.target.closest ? e.target.closest("[data-density-choice]") : null;
          if (!btn) return;
          var next = btn.getAttribute("data-density-choice") === "compact" ? "compact" : "roomy";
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
})(typeof window !== "undefined" ? window : this);
