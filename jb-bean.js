// jb-bean.js — <jb-bean mood size> (PAINT F0, SPEC §2.4)
// ------------------------------------------------------------
// The one bean, drawn as inline SVG from the canonical shapes in
// docs/programs/paint-20261211/direction/direction-board.dc.html
// (symbols bean, f-curious, f-stoked, f-proud, f-sleepy). Fills come
// from tokens (--jb-mint, --jb-bean-line, --jb-green-ink …) with Paper
// fallbacks, so it follows Night shift and still draws on a page that
// loads no stylesheet. No body.jb-v2 kill-switch: the login gate and
// the legal pages use it.
//
//   <jb-bean mood="curious|stoked|proud|sleepy" size="sm|md|lg|xl|<px>">
//   decorative / aria-hidden="true" → hidden from assistive tech;
//   otherwise role="img" with a per-mood aria-label.
//
// Classic script (no import/export); exposes window.JobBoredBean.
(function (root) {
  "use strict";
  if (!root || !root.document) return;

  var NS = "http://www.w3.org/2000/svg";
  var MOODS = ["curious", "stoked", "proud", "sleepy"];
  var LABELS = {
    curious: "JobBored bean, curious",
    stoked: "JobBored bean, stoked",
    proud: "JobBored bean, proud",
    sleepy: "JobBored bean, sleepy",
  };
  var SIZES = { sm: 24, md: 48, lg: 72, xl: 120 };

  var LINE = "var(--jb-bean-line, #003851)";
  var EYE = "var(--jb-bean-eye, #FFFDF6)";
  var BLUSH = "var(--jb-amber, #EF8F26)";

  /* Body: stem, bean, highlight (symbol "bean"). */
  var BODY =
    '<path d="M64 17c0-10 9-15 16-9" fill="none" stroke="var(--jb-green-ink, #1B6E48)" stroke-width="4" stroke-linecap="round"/>' +
    '<path d="M60 17c24 0 39 21 39 48s-16 41-39 41-39-15-39-41 15-48 39-48z" fill="var(--jb-mint, #59CB89)" stroke="' + LINE + '" stroke-width="4" stroke-linejoin="round"/>' +
    '<path d="M33 48c3-11 11-18 21-20" fill="none" stroke="#FFFFFF" stroke-opacity=".6" stroke-width="4" stroke-linecap="round"/>';

  var BLUSHES =
    '<circle cx="34" cy="74" r="5" fill="' + BLUSH + '" fill-opacity=".45"/>' +
    '<circle cx="87" cy="74" r="5" fill="' + BLUSH + '" fill-opacity=".45"/>';

  /* Faces (symbols f-curious, f-stoked, f-proud, f-sleepy). */
  var FACES = {
    curious:
      '<ellipse cx="47" cy="57" rx="11" ry="13" fill="' + EYE + '" stroke="' + LINE + '" stroke-width="3"/>' +
      '<ellipse cx="74" cy="57" rx="11" ry="13" fill="' + EYE + '" stroke="' + LINE + '" stroke-width="3"/>' +
      '<circle cx="51" cy="60" r="5.5" fill="' + LINE + '"/><circle cx="78" cy="60" r="5.5" fill="' + LINE + '"/>' +
      '<circle cx="53" cy="58" r="1.6" fill="#FFFFFF"/><circle cx="80" cy="58" r="1.6" fill="#FFFFFF"/>' +
      '<path d="M53 81q8 6 16 0" fill="none" stroke="' + LINE + '" stroke-width="3" stroke-linecap="round"/>',
    stoked:
      '<ellipse cx="47" cy="55" rx="11" ry="13" fill="' + EYE + '" stroke="' + LINE + '" stroke-width="3"/>' +
      '<ellipse cx="74" cy="55" rx="11" ry="13" fill="' + EYE + '" stroke="' + LINE + '" stroke-width="3"/>' +
      '<circle cx="47" cy="52" r="5.5" fill="' + LINE + '"/><circle cx="74" cy="52" r="5.5" fill="' + LINE + '"/>' +
      '<circle cx="49" cy="50" r="1.6" fill="#FFFFFF"/><circle cx="76" cy="50" r="1.6" fill="#FFFFFF"/>' +
      '<path d="M50 77h22c0 9-5 14-11 14s-11-5-11-14z" fill="' + LINE + '"/>' + BLUSHES,
    proud:
      '<path d="M37 61q10-11 20 0M64 61q10-11 20 0" fill="none" stroke="' + LINE + '" stroke-width="3.5" stroke-linecap="round"/>' +
      '<path d="M47 76q14 13 28 0" fill="none" stroke="' + LINE + '" stroke-width="3.5" stroke-linecap="round"/>' + BLUSHES,
    sleepy:
      '<path d="M37 58q10 8 20 0M64 58q10 8 20 0" fill="none" stroke="' + LINE + '" stroke-width="3.5" stroke-linecap="round"/>' +
      '<ellipse cx="61" cy="81" rx="4" ry="5" fill="' + LINE + '"/>',
  };

  function normalizeMood(value) {
    var m = String(value || "").trim().toLowerCase();
    return MOODS.indexOf(m) >= 0 ? m : "curious";
  }

  function sizeToPx(value) {
    var raw = String(value == null ? "" : value).trim().toLowerCase();
    if (!raw) return SIZES.md;
    if (Object.prototype.hasOwnProperty.call(SIZES, raw)) return SIZES[raw];
    var n = parseFloat(raw);
    return Number.isFinite(n) && n > 0 ? Math.min(n, 512) : SIZES.md;
  }

  /** The SVG markup for a mood (used by the element and by tests). */
  function markup(mood) {
    var m = normalizeMood(mood);
    return '<svg xmlns="' + NS + '" viewBox="0 0 120 120" focusable="false" aria-hidden="true">' +
      BODY + FACES[m] + "</svg>";
  }

  var Base = root.HTMLElement || function () {};

  class JbBean extends Base {
    static get observedAttributes() {
      return ["mood", "size", "decorative", "aria-hidden", "label"];
    }

    connectedCallback() {
      this._render();
    }

    attributeChangedCallback() {
      if (this.isConnected) this._render();
    }

    _render() {
      var mood = normalizeMood(this.getAttribute("mood"));
      var px = sizeToPx(this.getAttribute("size"));
      if (this._mood !== mood) {
        this.innerHTML = markup(mood);
        this._mood = mood;
      }
      var svg = this.firstElementChild;
      if (svg) {
        svg.setAttribute("width", String(px));
        svg.setAttribute("height", String(px));
      }
      this.style.display = this.style.display || "inline-block";
      this.style.lineHeight = "0";
      this.setAttribute("data-mood", mood);
      var decorative = this.hasAttribute("decorative") || this.getAttribute("aria-hidden") === "true";
      if (decorative) {
        this.removeAttribute("role");
        if (this.getAttribute("aria-label") === this._autoLabel) this.removeAttribute("aria-label");
        if (this.getAttribute("aria-hidden") !== "true") this.setAttribute("aria-hidden", "true");
      } else {
        this.setAttribute("role", "img");
        var label = this.getAttribute("label") || LABELS[mood];
        if (!this.getAttribute("aria-label") || this.getAttribute("aria-label") === this._autoLabel) {
          this.setAttribute("aria-label", label);
          this._autoLabel = label;
        }
      }
    }
  }

  if (root.customElements && !root.customElements.get("jb-bean")) {
    root.customElements.define("jb-bean", JbBean);
  }

  root.JobBoredBean = {
    MOODS: MOODS.slice(),
    LABELS: Object.assign({}, LABELS),
    SIZES: Object.assign({}, SIZES),
    markup: markup,
  };
})(typeof window !== "undefined" ? window : this);
