// jb-theme.js — Paper / Night shift / Match system (PAINT F0, SPEC §3.1)
// ------------------------------------------------------------
// window.JobBoredTheme
//   get()        → "paper" | "night" | "system"   (the stored choice)
//   set(choice)  → stores localStorage["jb-theme"], applies it, and
//                  dispatches "jb:themechange" on document with
//                  detail { theme, resolved }
//   resolved()   → "paper" | "night"              (what is on screen)
// Night is <html data-theme="night">; Paper removes the attribute.
// "system" follows prefers-color-scheme live.
//
// <jb-theme-switch>          three real buttons: Paper, Night shift,
//                            Match system (aria-pressed on the choice)
// <jb-theme-switch compact>  one toggle button for the top bar
//                            (Night shift on/off; aria-pressed)
//
// The pre-paint snippet in index.html / privacy.html / terms.html
// applies the stored theme before first paint with the same rule as
// resolved(); keep the two in step. Classic script; no import/export.
(function (root) {
  "use strict";
  if (!root || !root.document) return;

  var doc = root.document;
  var KEY = "jb-theme";
  var CHOICES = ["paper", "night", "system"];
  var FADE_MS = 240;
  var mq = typeof root.matchMedia === "function" ? root.matchMedia("(prefers-color-scheme: dark)") : null;
  var fadeTimer = 0;

  function normalize(value) {
    return CHOICES.indexOf(value) >= 0 ? value : "paper";
  }

  function get() {
    try {
      return normalize(root.localStorage.getItem(KEY));
    } catch (e) {
      return memo;
    }
  }
  var memo = "paper";

  function resolvedOf(choice) {
    if (choice === "system") return mq && mq.matches ? "night" : "paper";
    return choice === "night" ? "night" : "paper";
  }

  function resolved() {
    return resolvedOf(get());
  }

  function reducedMotion() {
    try {
      return !!(root.matchMedia && root.matchMedia("(prefers-reduced-motion: reduce)").matches);
    } catch (e) {
      return false;
    }
  }

  function apply(fade) {
    var html = doc.documentElement;
    if (!html) return;
    if (fade && !reducedMotion() && html.classList) {
      html.classList.add("jb-theme-fading");
      if (fadeTimer) root.clearTimeout(fadeTimer);
      fadeTimer = root.setTimeout(function () {
        html.classList.remove("jb-theme-fading");
        fadeTimer = 0;
      }, FADE_MS);
    }
    if (resolved() === "night") html.setAttribute("data-theme", "night");
    else html.removeAttribute("data-theme");
  }

  function announce() {
    var detail = { theme: get(), resolved: resolved() };
    var evt;
    try {
      evt = new root.CustomEvent("jb:themechange", { detail: detail });
    } catch (e) {
      evt = doc.createEvent("CustomEvent");
      evt.initCustomEvent("jb:themechange", false, false, detail);
    }
    doc.dispatchEvent(evt);
  }

  function set(choice) {
    var next = normalize(String(choice || "").trim().toLowerCase());
    memo = next;
    try {
      root.localStorage.setItem(KEY, next);
    } catch (e) {
      /* storage blocked: the choice lasts for this page only */
    }
    apply(true);
    announce();
    return next;
  }

  if (mq) {
    var onScheme = function () {
      if (get() !== "system") return;
      apply(true);
      announce();
    };
    if (typeof mq.addEventListener === "function") mq.addEventListener("change", onScheme);
    else if (typeof mq.addListener === "function") mq.addListener(onScheme);
  }

  /* Another tab changed the theme. */
  root.addEventListener("storage", function (e) {
    if (e && e.key === KEY) {
      apply(true);
      announce();
    }
  });

  apply(false);

  root.JobBoredTheme = { get: get, set: set, resolved: resolved, CHOICES: CHOICES.slice() };

  /* ------------------------------------------------------------
     <jb-theme-switch>
     ------------------------------------------------------------ */
  var ICONS = {
    paper: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true" focusable="false"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>',
    night: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z"/></svg>',
    system: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true" focusable="false"><circle cx="12" cy="12" r="8"/><path d="M12 4a8 8 0 0 1 0 16z" fill="currentColor"/></svg>',
  };
  var OPTION_LABELS = { paper: "Paper", night: "Night shift", system: "Match system" };

  var Base = root.HTMLElement || function () {};

  class JbThemeSwitch extends Base {
    connectedCallback() {
      if (!this._built) this._build();
      this._sync();
      if (!this._onChange) {
        this._onChange = this._sync.bind(this);
        doc.addEventListener("jb:themechange", this._onChange);
      }
    }

    disconnectedCallback() {
      if (this._onChange) doc.removeEventListener("jb:themechange", this._onChange);
      this._onChange = null;
    }

    _build() {
      this.textContent = "";
      this._compact = this.hasAttribute("compact");
      if (this._compact) {
        var btn = doc.createElement("button");
        btn.type = "button";
        btn.className = "jb-theme-switch__toggle";
        btn.setAttribute("aria-label", "Night shift");
        btn.addEventListener("click", function () {
          set(resolved() === "night" ? "paper" : "night");
        });
        this.appendChild(btn);
        this._toggle = btn;
      } else {
        var group = doc.createElement("div");
        group.className = "jb-theme-switch__group";
        group.setAttribute("role", "group");
        group.setAttribute("aria-label", this.getAttribute("label") || "Theme");
        this._opts = {};
        var self = this;
        CHOICES.forEach(function (choice) {
          var b = doc.createElement("button");
          b.type = "button";
          b.className = "jb-theme-switch__opt";
          b.setAttribute("data-theme-choice", choice);
          b.innerHTML = ICONS[choice] + "<span>" + OPTION_LABELS[choice] + "</span>";
          b.addEventListener("click", function () {
            set(choice);
          });
          group.appendChild(b);
          self._opts[choice] = b;
        });
        this.appendChild(group);
      }
      this._built = true;
    }

    _sync() {
      if (this._toggle) {
        var night = resolved() === "night";
        this._toggle.innerHTML = night ? ICONS.paper : ICONS.night;
        this._toggle.setAttribute("aria-pressed", night ? "true" : "false");
        this._toggle.title = night ? "Switch to Paper" : "Switch to Night shift";
        return;
      }
      var current = get();
      for (var k in this._opts) {
        this._opts[k].setAttribute("aria-pressed", k === current ? "true" : "false");
      }
    }
  }

  if (root.customElements && !root.customElements.get("jb-theme-switch")) {
    root.customElements.define("jb-theme-switch", JbThemeSwitch);
  }
})(typeof window !== "undefined" ? window : this);
