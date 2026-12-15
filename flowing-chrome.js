/* ============================================================
   flowing-chrome.js — JobBored v2 page chrome (Phase 2.A)
   ------------------------------------------------------------
   Owner:    FE droid 2.A (page chrome + scroll-spy)
   Purpose:  Build the sticky .page-top DOM, wire scroll-spy
             across the live flow regions (dawn / pipeline /
             role), and handle smooth-scroll on pill click.

   Visual reference: ./JobBored.html

   Activation:
             Runs only when document.body has class "jb-v2".
             Off-flag: this script is a no-op. Reads region
             data only via window.JobBoredDawn.data when
             needed (today the chrome is data-free; the IIFE
             still respects the read-only contract).

   Public surface:
             window.JobBoredFlowing.chrome = {
               mount: function () { ... },     // idempotent
               unmount: function () { ... },   // teardown
               isMounted: function () { ... }
             };
   ============================================================ */

(function (root) {
  "use strict";

  var BODY_FLAG = "jb-v2";
  var TOP_CLASS = "page-top";
  /* UX01 C18: the pills are views, not scroll targets. Each view shows
     its own regions and hides the rest; the anchors (data-region ids) are
     unchanged, so every region still lives where it did in the document. */
  /* W2-S3: Today is the home page; Pipeline and Leads are quieter places
     to go. The dossier is not a tab: it is what a role opens into, shown
     over the view it was opened from (VIEW_REGIONS.role stays). */
  var PILLS = [
    { id: "today",    label: "Today",    rank: "primary" },
    { id: "pipeline", label: "Pipeline", rank: "secondary" },
    { id: "leads",    label: "Leads",    rank: "secondary" },
  ];
  /* LEADTABS: one Leads view; its Filters / Chat toggle lives in leads.js. */
  var VIEW_REGIONS = {
    /* The home page: the morning region (date, What changed, Ready for
       your approval), then Needs you today, then the Brief. */
    today: ["morning", "today", "dawn"],
    pipeline: ["pipeline", "lattice"],
    leads: ["leads"],
    role: ["role", "scribe"],
  };
  var VIEW_ATTR = "data-jb-view";
  /* Set while a dossier is open: the view it was opened from, whose tab
     stays current and where closing it returns. */
  var ORIGIN_ATTR = "data-jb-view-origin";
  /* Secondary actions that leave the bar for the "More" menu on a phone
     (AX-15), so Run discovery, Settings and the account stay reachable. */
  var SECONDARY_ACTIONS = { sheetLink: true, materialsBtn: true, runsBtn: true, expiredReviewBtn: true };
  var NARROW_QUERY = "(max-width: 600px)";
  var ACTIONS = [
    { id: "discoveryBtn", label: "Run discovery", mode: "primary" },
    { id: "sheetLink", label: "Open Google Sheet", mode: "icon" },
    { id: "materialsBtn", label: "Portfolio", mode: "icon" },
    { id: "runsBtn", label: "Discovery run history", mode: "icon" },
    { id: "expiredReviewBtn", label: "Review potentially expired postings", mode: "icon" },
    { id: "settingsBtn", label: "Settings and setup", mode: "icon" },
    { id: "authSection", label: "Account", mode: "auth" },
  ];

  var state = {
    mounted: false,
    top: null,
    pillById: Object.create(null),
    adoptedActions: [],
    activeId: null,
    onResize: null,
    onDocClick: null,
    classObserver: null,
    view: null,
    returnTo: null,
    narrowMq: null,
    onNarrow: null,
    fitObserver: null,
    onKeydown: null,
    onSearchHotkey: null,
    onRoleOpened: null,
    onRoleClosed: null,
    skip: null,
    closing: false,
  };

  function isFlagOn() {
    return !!(document.body && document.body.classList.contains(BODY_FLAG));
  }

  function el(tag, attrs, children) {
    var node = document.createElement(tag);
    if (attrs) {
      for (var k in attrs) {
        if (!Object.prototype.hasOwnProperty.call(attrs, k)) continue;
        var v = attrs[k];
        if (v == null) continue;
        if (k === "class") node.className = v;
        else if (k === "text") node.textContent = v;
        else if (k.indexOf("data-") === 0 || k === "role" || k === "aria-label" || k === "aria-controls" || k === "aria-expanded" || k === "type" || k === "href") node.setAttribute(k, v);
        else node.setAttribute(k, v);
      }
    }
    if (children) {
      for (var i = 0; i < children.length; i++) {
        var c = children[i];
        if (c == null) continue;
        node.appendChild(typeof c === "string" ? document.createTextNode(c) : c);
      }
    }
    return node;
  }

  function findRegion(id) {
    return document.querySelector('[data-region="' + id + '"]');
  }

  /* Brand cluster — the vector bean and the live-text wordmark (PAINT
     lane S, SPEC §2.4 and §0.7).

       (a) `.page-top__brand-mark` — a decorative `<jb-bean>` (jb-bean.js),
           curious mood: the one vector drawing, so it follows Paper and
           Night shift through tokens and stays sharp at every size.
       (b) `.page-top__brand-wordmark` — live text: "Job" in Geist 800
           (navy, flips to cream in Night) and "Bored" in Caveat 700
           (green ink). Hidden from assistive tech; the link's own
           aria-label names it. */
  var BRAND_MARK_HTML = ''
    + '<jb-bean class="page-top__brand-mark" mood="curious" size="40" decorative></jb-bean>';
  var WORDMARK_HTML = ''
    + '<span class="page-top__brand-wordmark" aria-hidden="true">'
    +   '<span class="page-top__brand-job">Job</span>'
    +   '<span class="page-top__brand-bored">Bored</span>'
    + '</span>';

  function buildBrand() {
    var brand = el(
      "a",
      { class: "page-top__brand", href: "#", "aria-label": "JobBored — home" },
      []
    );
    /* Static markup only (no data): the bean element upgrades itself. */
    brand.innerHTML = BRAND_MARK_HTML + WORDMARK_HTML;
    brand.addEventListener("click", function (e) {
      e.preventDefault();
      showView("today", { focus: true });
    });
    return brand;
  }

  function buildNav() {
    /* Plain buttons with aria-current, not role="tab": a tablist promises
       arrow-key roving the page never had, and its aria-controls pointed at
       ids that did not exist (AX-12). */
    var nav = el("nav", {
      class: "page-nav",
      "aria-label": "Views",
    });
    PILLS.forEach(function (p) {
      var label = document.createTextNode(p.label);
      var pill = el(
        "button",
        {
          class: "page-nav__pill" + (p.rank === "secondary" ? " page-nav__pill--secondary" : ""),
          type: "button",
          "data-region-target": p.id,
          "data-nav-rank": p.rank,
          "aria-controls": "region-" + p.id,
        },
        [label]
      );
      pill.addEventListener("click", function () {
        showView(p.id, { focus: true });
      });
      state.pillById[p.id] = pill;
      nav.appendChild(pill);
    });
    return nav;
  }

  function buildMenuBtn() {
    var bars = el("span", { class: "page-top__menu-btn-bars", "aria-hidden": "true" });
    var btn = el(
      "button",
      {
        class: "page-top__menu-btn",
        type: "button",
        "aria-label": "More actions",
        "aria-expanded": "false",
        "aria-controls": "jb-page-top-more",
      },
      [bars]
    );
    btn.addEventListener("click", function () {
      if (!state.top) return;
      setMenuOpen(!state.top.classList.contains("is-menu-open"));
    });
    return btn;
  }

  function buildMorePanel() {
    return el("div", {
      class: "page-top__more",
      id: "jb-page-top-more",
      role: "group",
      "aria-label": "More actions",
    });
  }

  function setMenuOpen(open, opts) {
    if (!state.top) return;
    var btn = state.top.querySelector(".page-top__menu-btn");
    if (open) state.top.classList.add("is-menu-open");
    else state.top.classList.remove("is-menu-open");
    if (btn) btn.setAttribute("aria-expanded", open ? "true" : "false");
    if (!open && opts && opts.returnFocus && btn && typeof btn.focus === "function") btn.focus();
  }

  /* "Add job" (C5): the one intake that needs no search setup, in the bar
     beside Run discovery on every view. */
  function buildAddJobBtn() {
    var plus = el("span", { class: "page-top__add-plus", "aria-hidden": "true", text: "+" });
    var label = el("span", { class: "page-top__add-label", text: "Add job" });
    var btn = el(
      "button",
      {
        class: "page-top__action page-top__action--add",
        type: "button",
        "aria-label": "Add job",
        "data-v2-action": "add-job",
      },
      [plus, label]
    );
    btn.addEventListener("click", function () {
      if (fixtureMode()) openAddJobManual({ direct: true, message: "Add a role to this local board. Paste the full posting to use it in the dossier." });
      else openAddJobUrl();
    });
    return btn;
  }

  /* PAINT hosts (SPEC §3.4): built with the cluster, so every path that
     (re)creates it — buildTop and ensureActionsShell — carries them.
     Momentum is filled by jb-momentum.js; theme holds the compact
     <jb-theme-switch> (jb-theme.js). */
  function buildPaintHosts() {
    return [
      el("div", { class: "page-top__host page-top__host--momentum", "data-jb-host": "momentum" }),
      el("div", { class: "page-top__host page-top__host--theme", "data-jb-host": "theme" }, [
        el("jb-theme-switch", { compact: "" }),
      ]),
    ];
  }

  function buildActionsShell() {
    return el("div", {
      class: "page-top__actions",
      "aria-label": "Dashboard actions",
    }, buildPaintHosts());
  }

  function fixtureMode() {
    return root.COMMAND_CENTER_CONFIG && root.COMMAND_CENTER_CONFIG.roleWorkflowFixture === true;
  }

  function buildTop() {
    var brand = buildBrand();
    var nav = buildNav();
    var actions = buildActionsShell();
    actions.appendChild(buildAddJobBtn());
    var menuBtn = buildMenuBtn();
    var more = buildMorePanel();
    var top = el("header", { class: TOP_CLASS, role: "banner" }, [brand, nav, actions, menuBtn, more]);
    return top;
  }

  function ensureActionsShell() {
    if (!state.top) return null;
    var shell = state.top.querySelector(".page-top__actions");
    if (shell) return shell;
    shell = buildActionsShell();
    var menuBtn = state.top.querySelector(".page-top__menu-btn");
    state.top.insertBefore(shell, menuBtn || null);
    return shell;
  }

  function findAdopted(node) {
    for (var i = 0; i < state.adoptedActions.length; i++) {
      if (state.adoptedActions[i].node === node) return state.adoptedActions[i];
    }
    return null;
  }

  function rememberAction(node, action) {
    var saved = findAdopted(node);
    if (saved) return saved;
    saved = {
      node: node,
      parent: node.parentNode,
      nextSibling: node.nextSibling,
      mode: action.mode,
      addedAriaLabel: false,
      ariaLabel: action.label,
      actionClass: "page-top__action--" + action.mode,
    };
    state.adoptedActions.push(saved);
    return saved;
  }

  function adoptActions() {
    var shell = ensureActionsShell();
    if (!shell) return;
    ACTIONS.forEach(function (action) {
      var node = document.getElementById(action.id);
      if (!node) return;
      var saved = rememberAction(node, action);
      if (action.mode === "auth") {
        node.classList.add("page-top__auth");
      } else {
        node.classList.add("page-top__action");
      }
      node.classList.add(saved.actionClass);
      if (!node.getAttribute("aria-label")) {
        node.setAttribute("aria-label", action.label);
        saved.addedAriaLabel = true;
      }
      if (action.id === "discoveryBtn") {
        node.setAttribute("data-v2-action", "run-discovery");
      }
      shell.appendChild(node);
    });
  }

  /* On a phone the secondary actions move into the More panel, and back
     into the bar when the viewport widens. Nodes are moved, never cloned,
     so their legacy listeners and ids keep working. */
  function placeSecondary() {
    if (!state.top) return;
    var narrow = !!(state.narrowMq && state.narrowMq.matches);
    var shell = state.top.querySelector(".page-top__actions");
    var more = state.top.querySelector(".page-top__more");
    if (!shell || !more) return;
    var settings = document.getElementById("settingsBtn");
    Object.keys(SECONDARY_ACTIONS).forEach(function (id) {
      var node = document.getElementById(id);
      if (!node || !findAdopted(node)) return;
      if (narrow) {
        if (node.parentNode !== more) more.appendChild(node);
      } else if (node.parentNode !== shell) {
        if (settings && settings.parentNode === shell) shell.insertBefore(node, settings);
        else shell.appendChild(node);
      }
    });
    if (!narrow) setMenuOpen(false);
  }

  /* Between the phone layout and a laptop the one-row bar is wider than the
     window. Give up room a step at a time, only as far as it needs
     (flowing-chrome.css, data-squeeze): 1 short "Run" and closer spacing,
     2 Add job as its plus, 3 the bean without the wordmark, 4 a second row.
     No control is ever hidden. The width needed depends on what shows
     (account, review count, live-run dot), so this measures instead of
     naming widths. The momentum strip is left out: jb-momentum.js gives
     that up before any label goes. */
  var SQUEEZE_ATTR = "data-squeeze";
  var MAX_SQUEEZE = 4;

  function rowFits(top, shell) {
    var strip = shell.querySelector('[data-jb-host="momentum"]');
    var stripWidth = strip ? strip.getBoundingClientRect().width : 0;
    var gutter = parseFloat(root.getComputedStyle(top).paddingRight) || 0;
    var room = top.getBoundingClientRect().right - gutter;
    return shell.getBoundingClientRect().right - stripWidth <= room + 0.5;
  }

  function fitRow() {
    var top = state.top;
    var shell = top && top.querySelector(".page-top__actions");
    if (!shell) return;
    top.removeAttribute(SQUEEZE_ATTR);
    for (var step = 1; step <= MAX_SQUEEZE && !rowFits(top, shell); step++) {
      top.setAttribute(SQUEEZE_ATTR, String(step));
    }
    /* Every time, not only when the step changed: a control that appears
       can take the strip's room without costing a label. */
    var momentum = root.JobBoredPaint && root.JobBoredPaint.momentum;
    if (momentum && typeof momentum.fit === "function") momentum.fit();
  }

  /* A window resize refits before paint, so no frame is too wide. A change
     inside the bar (a control appears, a font loads) refits on the next
     frame: resizing the group that reported it, from its own callback, is
     the "ResizeObserver loop" error. */
  function watchRow() {
    if (typeof root.ResizeObserver !== "function") return;
    state.fitObserver = new root.ResizeObserver(function (entries) {
      var resized = entries.some(function (entry) { return entry.target === state.top; });
      if (resized) fitRow();
      else root.requestAnimationFrame(fitRow);
    });
    state.fitObserver.observe(state.top);
    Array.prototype.forEach.call(
      state.top.querySelectorAll(".page-top__brand, .page-nav, .page-top__actions"),
      function (node) { state.fitObserver.observe(node); }
    );
  }

  function restoreActions() {
    for (var i = state.adoptedActions.length - 1; i >= 0; i--) {
      var saved = state.adoptedActions[i];
      var node = saved.node;
      if (!node) continue;
      node.classList.remove("page-top__action");
      node.classList.remove("page-top__auth");
      node.classList.remove(saved.actionClass);
      if (node.getAttribute("data-v2-action") === "run-discovery") {
        node.removeAttribute("data-v2-action");
      }
      if (saved.addedAriaLabel && node.getAttribute("aria-label") === saved.ariaLabel) {
        node.removeAttribute("aria-label");
      }
      if (saved.parent && saved.parent.isConnected) {
        if (saved.nextSibling && saved.nextSibling.parentNode === saved.parent) {
          saved.parent.insertBefore(node, saved.nextSibling);
        } else {
          saved.parent.appendChild(node);
        }
      }
    }
    state.adoptedActions = [];
  }

  /** The view an open dossier was opened from; a deep link has none, so it
   *  belongs to the home page. */
  function originView() {
    var back = state.returnTo;
    return back && back.view && back.view !== "role" ? back.view : "today";
  }

  function setActive(viewId) {
    var id = viewId === "role" ? originView() : viewId;
    if (state.activeId === id) return;
    state.activeId = id;
    PILLS.forEach(function (p) {
      var pill = state.pillById[p.id];
      if (!pill) return;
      if (p.id === id) {
        pill.classList.add("is-active");
        pill.setAttribute("aria-current", "page");
      } else {
        pill.classList.remove("is-active");
        pill.removeAttribute("aria-current");
      }
    });
  }

  function prefersReducedMotion() {
    return !!(root.matchMedia && root.matchMedia("(prefers-reduced-motion: reduce)").matches);
  }

  function viewOfRegion(regionId) {
    for (var v in VIEW_REGIONS) {
      if (VIEW_REGIONS[v].indexOf(regionId) !== -1) return v;
    }
    return null;
  }

  /* Where focus lands when a view opens: its heading when it has one, else
     the region itself (made programmatically focusable, never a tab stop). */
  function viewFocusTarget(id) {
    var region = findRegion(id);
    if (!region) return null;
    var heading = null;
    if (id === "today") {
      /* The morning page's date heading, once its region is on the page. */
      var morning = findRegion("morning");
      heading = (morning && morning.querySelector(".morning-head__title")) || region.querySelector(".today-head__title");
    }
    else if (id === "role") heading = region.querySelector(".case__title-h, .jb-shelf__title");
    else if (id === "leads") heading = region.querySelector(".jbl-title");
    var target = heading || region;
    if (!target.hasAttribute("tabindex")) target.setAttribute("tabindex", "-1");
    return target;
  }

  function focusView(id) {
    var target = viewFocusTarget(id);
    if (!target || typeof target.focus !== "function") return;
    try { target.focus({ preventScroll: true }); } catch (_) { target.focus(); }
  }

  /** Show one view and hide the others (C18). The regions stay in the DOM;
   *  body[data-jb-view] drives which ones render. */
  function showView(id, opts) {
    if (!VIEW_REGIONS[id]) return;
    var o = opts || {};
    /* Any way out of an open dossier closes the role, so the hash never says
       a role is open while another view is showing. */
    if (state.view === "role" && id !== "role" && !state.closing && roleIsOpen()) {
      leaveRole(id, o);
      return;
    }
    if (document.body) {
      document.body.setAttribute(VIEW_ATTR, id);
      if (id === "role") document.body.setAttribute(ORIGIN_ATTR, originView());
      else document.body.removeAttribute(ORIGIN_ATTR);
    }
    var changed = state.view !== id;
    state.view = id;
    setActive(id);
    setMenuOpen(false);
    if (changed && o.scroll !== false && typeof root.scrollTo === "function") {
      /* "instant", not "auto": a page-level smooth scroll-behavior would
         otherwise animate every view change, under reduced motion too, and
         an in-place return could land mid-animation. */
      try { root.scrollTo({ top: 0, behavior: "instant" }); } catch (_) { root.scrollTo(0, 0); }
    }
    if (o.focus) focusView(id);
    dispatchViewChange(id);
  }

  function dispatchViewChange(id) {
    if (typeof root.CustomEvent !== "function") return;
    try {
      document.dispatchEvent(new root.CustomEvent("jb:view:changed", { detail: { view: id }, bubbles: true }));
    } catch (_) { /* */ }
  }

  function getView() {
    return state.view;
  }

  /* Kept for callers that still ask for a region by name: a region now
     lives in a view, so "scroll to it" means "show its view". */
  function scrollToRegion(id) {
    var view = viewOfRegion(id) || id;
    showView(view, { focus: false });
    var node = findRegion(id);
    if (!node || view === id) return;
    try {
      node.scrollIntoView({ behavior: prefersReducedMotion() ? "auto" : "smooth", block: "start" });
    } catch (e) {
      node.scrollIntoView();
    }
  }

  /* ---- the dossier opens in place: take focus in, give it back exactly
     (AX-05, TA-17, W2-S3) ----

     The dossier keeps its own full-width region (its layout contract needs
     that), but it is a state of the view it was opened from, not a place in
     the navigation. Opening records the opener, the section it sat in and
     the scroll position; every way out (Close, the origin tab, Escape, Back,
     a role cleared in code) comes back to that spot. */

  function cssEscape(value) {
    if (root.CSS && typeof root.CSS.escape === "function") return root.CSS.escape(String(value));
    return String(value).replace(/["\\]/g, "\\$&");
  }

  function openRoleApi() {
    var api = root.JobBoredFlowing && root.JobBoredFlowing.openRole;
    return api && typeof api.clear === "function" ? api : null;
  }

  function roleIsOpen() {
    var api = openRoleApi();
    if (!api || typeof api.get !== "function") return false;
    try { return api.get() != null; } catch (_) { return false; }
  }

  function currentScrollY() {
    var y = root.scrollY != null ? root.scrollY : root.pageYOffset;
    return Number(y) || 0;
  }

  /** How to find the opener again after its view re-renders. Each opener
   *  is matched by the same control (action and key), not the row's first
   *  button, so focus returns to the button that was used. */
  function openerSelector(ae) {
    var sticker = ae.closest(".pipe-sticker[data-stable-key]");
    if (sticker) {
      return {
        view: "pipeline",
        key: sticker.getAttribute("data-stable-key"),
        selectorFor: function (key) { return '.pipe-sticker[data-stable-key="' + cssEscape(key) + '"]'; },
      };
    }
    var todayBtn = ae.closest("[data-today-key]");
    if (todayBtn) {
      var todayAct = todayBtn.getAttribute("data-today-action");
      return {
        view: "today",
        key: todayBtn.getAttribute("data-today-key"),
        selectorFor: function (key) {
          return (todayAct ? '[data-today-action="' + cssEscape(todayAct) + '"]' : "[data-today-action]") +
            '[data-today-key="' + cssEscape(key) + '"]';
        },
      };
    }
    /* W2-S5: an inbox card's Edit, Open or Review (W1's Review opens the
       dossier itself). Matched by action and item id, which the provider
       keeps stable across refreshes, so the row's index does not matter. */
    var inboxBtn = ae.closest("[data-morning-action][data-morning-item]");
    if (inboxBtn) {
      var inboxSel = '[data-morning-action="' + cssEscape(inboxBtn.getAttribute("data-morning-action")) +
        '"][data-morning-item="' + cssEscape(inboxBtn.getAttribute("data-morning-item")) + '"]';
      return {
        view: "today",
        key: inboxBtn.getAttribute("data-morning-item"),
        selectorFor: function () { return inboxSel; },
      };
    }
    var leadBtn = ae.closest("[data-lead-action][data-key]");
    if (leadBtn) {
      var leadAct = leadBtn.getAttribute("data-lead-action");
      return {
        view: null,
        key: leadBtn.getAttribute("data-key"),
        selectorFor: function (key) {
          return '[data-lead-action="' + cssEscape(leadAct) + '"][data-key="' + cssEscape(key) + '"]';
        },
      };
    }
    var briefBtn = ae.closest("[data-brief-open]");
    if (briefBtn) {
      return {
        view: "today",
        key: briefBtn.getAttribute("data-brief-open"),
        selectorFor: function (key) { return '[data-brief-open="' + cssEscape(key) + '"]'; },
      };
    }
    return null;
  }

  /** Remember what opened the dossier so closing it can return there. */
  function captureOpener(jobKey) {
    var ae = document.activeElement;
    var fromView = state.view && state.view !== "role" ? state.view : null;
    var selector = null;
    var selectorFor = null;
    var section = null;
    if (ae && ae !== document.body && typeof ae.closest === "function") {
      var regionEl = ae.closest("[data-region]");
      var regionView = regionEl ? viewOfRegion(regionEl.getAttribute("data-region")) : null;
      if (regionView && regionView !== "role") fromView = regionView;
      var found = openerSelector(ae);
      if (found) {
        if (found.view && !regionView) fromView = found.view;
        selectorFor = found.selectorFor;
        selector = selectorFor(found.key);
      }
      var sectionEl = ae.closest("[data-morning-section]");
      if (sectionEl) section = '[data-morning-section="' + cssEscape(sectionEl.getAttribute("data-morning-section")) + '"]';
    }
    if (!selector && jobKey != null && fromView === "pipeline") {
      selectorFor = function (key) { return '.pipe-sticker[data-stable-key="' + cssEscape(key) + '"]'; };
      selector = selectorFor(jobKey);
    }
    var writer = root.JobBoredApp?.sheetsWrite;
    var ref = root.JBRoleWorkflow?.enabled() && jobKey != null && writer?.jobRefAt
      ? writer.jobRefAt(Number(jobKey)) : null;
    state.returnTo = {
      view: fromView || "today",
      selector: selector,
      selectorFor: selectorFor,
      ref: ref,
      section: section,
      scrollY: currentScrollY(),
    };
  }

  function focusable(node) {
    if (!node) return null;
    if (node.matches && node.matches("button, a[href], input, select, textarea, [tabindex]")) return node;
    var inner = node.querySelector && node.querySelector("button, a[href], [tabindex]");
    if (inner) return inner;
    node.setAttribute("tabindex", "-1");
    return node;
  }

  function focusNoScroll(node) {
    if (!node || typeof node.focus !== "function") return;
    try { node.focus({ preventScroll: true }); } catch (_) { node.focus(); }
  }

  function onRoleOpened(e) {
    var key = e && e.detail && e.detail.jobKey;
    if (state.view !== "role") captureOpener(key);
    showView("role", { focus: false });
  }

  /* The dossier view follows jb:role:opened, which the store fires only when
     the open key changes. Leaving the dossier now closes the role, but a
     hashchange can still leave the store holding a key while another view
     shows; re-opening that key then changes nothing in the store and sends
     no event. Every such caller goes through openRole.set, so the chrome,
     which owns the views, answers a same-key set by showing the dossier. */
  function wrapOpenRole() {
    var api = root.JobBoredFlowing && root.JobBoredFlowing.openRole;
    if (!api || typeof api.set !== "function" || api.set.__jbChromeWrapped) return;
    var inner = api.set;
    var wrapped = function (jobKey) {
      var key = jobKey == null ? null : String(jobKey);
      var reopen = key != null && typeof api.get === "function" && api.get() === key;
      var out = inner.apply(this, arguments);
      if (reopen && state.mounted && state.view !== "role") {
        captureOpener(key);
        showView("role", { focus: true });
      }
      return out;
    };
    wrapped.__jbChromeWrapped = true;
    api.set = wrapped;
  }

  /** Leave an open dossier for `target`. The origin view comes back in place
   *  (scroll and opener); any other view opens at its top. Either way the
   *  role is closed in the store, and the close event does the switching. */
  function leaveRole(target, opts) {
    var o = opts || {};
    var back = state.returnTo || { view: "today", toTop: true };
    if (o.fresh || target !== back.view) {
      state.returnTo = { view: target, toTop: true, focus: !!o.focus };
    } else {
      back.focus = !!o.focus;
      state.returnTo = back;
    }
    var api = openRoleApi();
    if (api) api.clear();
    /* No store, or it was already closed: no close event is coming. */
    if (state.view === "role") onRoleClosed();
  }

  /** Two frames: the origin's renderers repaint on the view switch, and the
   *  scroll height they produce is what the saved position refers to. */
  function afterPaint(fn) {
    var raf = typeof root.requestAnimationFrame === "function" ? root.requestAnimationFrame.bind(root) : null;
    if (!raf) { root.setTimeout(fn, 0); return; }
    raf(function () { raf(fn); });
  }

  function restoreScroll(y) {
    if (typeof root.scrollTo !== "function") return;
    try { root.scrollTo({ top: y, left: 0, behavior: "instant" }); } catch (_) { root.scrollTo(0, y); }
  }

  /** The opener, looked up after its view re-rendered (by job ref when one
   *  was captured, so a re-sorted Sheet still finds the same role). */
  function resolveOpener(back) {
    if (!back.selector) return null;
    var selector = back.selector;
    var writer = root.JobBoredApp?.sheetsWrite;
    if (back.ref && back.selectorFor && writer?.indexOfJobRef) {
      var key = writer.indexOfJobRef(back.ref);
      selector = key >= 0 ? back.selectorFor(key) : null;
    }
    var node = selector ? document.querySelector(selector) : null;
    return node ? focusable(node) : null;
  }

  /** The heading of the section the opener sat in: the card may be gone
   *  because the owner acted on it in the dossier. */
  function sectionHeading(sectionSel) {
    if (!sectionSel) return null;
    var sectionEl = document.querySelector(sectionSel);
    if (!sectionEl) return null;
    var labelId = sectionEl.getAttribute("aria-labelledby");
    var heading = (labelId && document.getElementById(labelId)) || sectionEl.querySelector(".morning-section__title");
    if (!heading) return null;
    if (!heading.hasAttribute("tabindex")) heading.setAttribute("tabindex", "-1");
    return heading;
  }

  function onRoleClosed() {
    /* The store announces a close on window and on document; the second
       delivery, or a close while another view already shows, has nothing to
       return to. */
    if (state.view !== "role") return;
    var back = state.returnTo || { view: "today", toTop: true };
    state.returnTo = null;
    state.closing = true;
    try {
      showView(back.view, { focus: false, scroll: !!back.toTop });
    } finally {
      state.closing = false;
    }
    afterPaint(function () {
      if (state.view !== back.view) return;
      if (!back.toTop) restoreScroll(back.scrollY || 0);
      if (back.focus === false) return;
      var target = back.toTop ? null : (resolveOpener(back) || sectionHeading(back.section));
      if (target) focusNoScroll(target);
      else focusView(back.view);
    });
  }

  /* Escape closes the dossier, unless the key belongs to something else:
     a field being typed in, an open dialog or menu, or a control inside the
     dossier that already used it. */
  function isTypingTarget(node) {
    if (!node || node.nodeType !== 1) return false;
    var tag = String(node.tagName || "").toLowerCase();
    if (tag === "input" || tag === "textarea" || tag === "select") return true;
    if (node.isContentEditable) return true;
    var editable = node.getAttribute && node.getAttribute("contenteditable");
    return editable != null && editable !== "false";
  }

  function openDialogPresent() {
    var nodes = document.querySelectorAll('[role="dialog"], [role="alertdialog"], dialog');
    for (var i = 0; i < nodes.length; i++) {
      var n = nodes[i];
      if (n.hidden) continue;
      if (String(n.tagName).toLowerCase() === "dialog" && !n.hasAttribute("open")) continue;
      /* Dialogs here are shown and hidden by class as often as by [hidden];
         one with no box is not open. */
      if (typeof n.getClientRects === "function" && !n.getClientRects().length) continue;
      return true;
    }
    return false;
  }

  function escapeClosesRole(e) {
    if (state.view !== "role" || e.defaultPrevented) return false;
    if (isTypingTarget(e.target)) return false;
    if (state.top && state.top.classList.contains("is-menu-open")) return false;
    if (openDialogPresent()) return false;
    return roleIsOpen();
  }

  /* ---- Add job (C5) ---- */

  function ingestApi() {
    var api = root.JobBoredIngest;
    return api && typeof api === "object" ? api : null;
  }

  var LINK_INTAKE_FAILED_COPY =
    "The link box didn't open here. Fill in what you know and JobBored adds the role to your Pipeline.";

  function urlModalOpen() {
    var modal = document.querySelector('[data-region="pipeline"] [data-pipeline-url-modal]');
    return !!(modal && !modal.hidden);
  }

  /** Paste-a-link intake: the pipeline's own URL modal (whose failure path
   *  opens the prefilled manual entry). When the link path itself fails —
   *  no opener, a throw, or a click that leaves no dialog open — the manual
   *  entry opens instead, prefilled with any link and warned (C5). */
  function openAddJobUrl(url) {
    var link = typeof url === "string" ? url.trim() : "";
    var ingest = ingestApi();
    try {
      if (ingest && typeof ingest.openAddJob === "function" && ingest.openAddJob(link ? { url: link } : undefined) !== false) {
        return;
      }
      showView("pipeline", { focus: false });
      var btn = document.querySelector('[data-region="pipeline"] [data-action="add-job-url"]');
      if (btn && typeof btn.click === "function") {
        btn.click();
        if (urlModalOpen()) return;
      }
    } catch (_) {
      /* fall through to the manual entry */
    }
    linkIntakeFailed(link);
  }

  function linkIntakeFailed(link) {
    var ingest = ingestApi();
    if (ingest && typeof ingest.openManual === "function") {
      var opened = ingest.openManual({ url: link, tone: "warn", message: LINK_INTAKE_FAILED_COPY });
      if (opened !== false) return;
    }
    showView("pipeline", { focus: true });
  }

  /** Type-it-in intake. Lane D's JobBoredIngest.openManual; until it lands,
   *  the URL modal is the only v2 intake, so it opens that instead. */
  function openAddJobManual(prefill) {
    var ingest = ingestApi();
    if (ingest && typeof ingest.openManual === "function") return ingest.openManual(prefill || {});
    showView("pipeline", { focus: false });
    var btn = document.querySelector('[data-region="pipeline"] [data-action="add-job-url"]');
    if (btn && typeof btn.click === "function") btn.click();
  }

  function runDiscovery() {
    var btn = document.getElementById("discoveryBtn");
    if (btn && typeof btn.click === "function") btn.click();
  }

  /* ---- skip link (AX-12, TR-23, W2-S3) ---- */

  /* Skips the bar, not the view: focus lands on the heading of whatever is
     showing (the home page's heading, or an open dossier's). */
  function buildSkip() {
    var link = el("a", { class: "jb-skip", href: "#region-morning", text: "Skip to content" });
    link.addEventListener("click", function (e) {
      e.preventDefault();
      focusView(state.view || "today");
    });
    return link;
  }

  /* The local preview opens on the same home page the owner does, so the
     release check looks at what he looks at. */
  function initialView() {
    var hash = String((root.location && root.location.hash) || "");
    if (/(^#|&)role=[^&]+/.test(hash)) return "role";
    return "today";
  }

  function handleDocClick(e) {
    if (!state.top) return;
    if (!state.top.classList.contains("is-menu-open")) return;
    if (state.top.contains(e.target)) return;
    setMenuOpen(false);
  }

  /* AX-16: Escape closes the menu and hands focus back to its button.
     W2-S3: with no menu open, Escape closes an open dossier in place. */
  function handleKeydown(e) {
    if (e.key !== "Escape" || !state.top) return;
    if (state.top.classList.contains("is-menu-open")) {
      setMenuOpen(false, { returnFocus: true });
      return;
    }
    if (!escapeClosesRole(e)) return;
    var api = openRoleApi();
    if (api) api.clear();
  }

  /* C18 + the global search hotkey: pipeline.js binds Cmd/Ctrl+K document-
     wide and focuses its search input, which lives in the Pipeline view. On
     Today or the Dossier that region is display:none, so focus would land
     nowhere. Show the Pipeline view first, in the capture phase on window so
     it runs before pipeline.js's bubble-phase handler. */
  function isSearchHotkey(e) {
    if (!e || e.defaultPrevented) return false;
    if (!(e.metaKey || e.ctrlKey) || e.altKey) return false;
    return String(e.key || "").toLowerCase() === "k";
  }

  function handleSearchHotkey(e) {
    if (!isSearchHotkey(e)) return;
    var pipe = root.JobBoredPipeline;
    if (!pipe || typeof pipe.focusSearch !== "function") return;
    if (!findRegion("pipeline")) return;
    /* From an open dossier this is "another tab": the role closes and the
       Pipeline opens at its top, where the search is. */
    if (state.view === "role" && roleIsOpen()) leaveRole("pipeline", { focus: false, fresh: true });
    else if (state.view !== "pipeline") showView("pipeline", { focus: false });
  }

  function handleResize() {
    if (!state.top) return;
    if (root.innerWidth > 600) setMenuOpen(false);
  }

  function mount() {
    if (state.mounted) return;
    if (!isFlagOn()) return;
    if (!document.body) return;
    // Idempotent: if a previous instance left a node, reuse it.
    var existing = document.body.querySelector("." + TOP_CLASS);
    if (existing) {
      state.top = existing;
    } else {
      state.top = buildTop();
      document.body.insertBefore(state.top, document.body.firstChild);
    }
    // Re-grab pills if we reused existing DOM that wasn't ours.
    if (!Object.keys(state.pillById).length) {
      var pillNodes = state.top.querySelectorAll(".page-nav__pill");
      for (var i = 0; i < pillNodes.length; i++) {
        var n = pillNodes[i];
        var id = n.getAttribute("data-region-target");
        if (id) state.pillById[id] = n;
      }
    }
    if (!state.top.querySelector(".page-top__more")) state.top.appendChild(buildMorePanel());
    adoptActions();
    if (fixtureMode()) {
      document.body.classList.add("jb-workflow-preview");
      var actions = ensureActionsShell();
      if (!actions.querySelector(".jb-preview-label")) {
        actions.prepend(el("span", { class: "jb-preview-label", text: "Local preview" }));
      }
    }
    if (!state.skip) {
      state.skip = buildSkip();
      document.body.insertBefore(state.skip, document.body.firstChild);
    }
    if (typeof root.matchMedia === "function") {
      state.narrowMq = root.matchMedia(NARROW_QUERY);
      state.onNarrow = placeSecondary;
      if (typeof state.narrowMq.addEventListener === "function") state.narrowMq.addEventListener("change", state.onNarrow);
      else if (typeof state.narrowMq.addListener === "function") state.narrowMq.addListener(state.onNarrow);
    }
    placeSecondary();
    watchRow();
    state.onDocClick = handleDocClick;
    state.onResize = handleResize;
    state.onKeydown = handleKeydown;
    state.onSearchHotkey = handleSearchHotkey;
    state.onRoleOpened = onRoleOpened;
    state.onRoleClosed = onRoleClosed;
    document.addEventListener("click", state.onDocClick, true);
    document.addEventListener("keydown", state.onKeydown);
    root.addEventListener("keydown", state.onSearchHotkey, true);
    root.addEventListener("resize", state.onResize);
    root.addEventListener("jb:role:opened", state.onRoleOpened);
    root.addEventListener("jb:role:closed", state.onRoleClosed);
    state.mounted = true;
    wrapOpenRole();
    showView(initialView(), { focus: false, scroll: false });
  }

  function unmount() {
    if (!state.mounted) return;
    if (state.onDocClick) document.removeEventListener("click", state.onDocClick, true);
    if (state.onKeydown) document.removeEventListener("keydown", state.onKeydown);
    if (state.onSearchHotkey) root.removeEventListener("keydown", state.onSearchHotkey, true);
    if (state.onResize) root.removeEventListener("resize", state.onResize);
    if (state.onRoleOpened) root.removeEventListener("jb:role:opened", state.onRoleOpened);
    if (state.onRoleClosed) root.removeEventListener("jb:role:closed", state.onRoleClosed);
    if (state.narrowMq && state.onNarrow) {
      if (typeof state.narrowMq.removeEventListener === "function") state.narrowMq.removeEventListener("change", state.onNarrow);
      else if (typeof state.narrowMq.removeListener === "function") state.narrowMq.removeListener(state.onNarrow);
    }
    state.onDocClick = null;
    state.onResize = null;
    state.onKeydown = null;
    state.onSearchHotkey = null;
    state.onRoleOpened = null;
    state.onRoleClosed = null;
    state.narrowMq = null;
    state.onNarrow = null;
    if (state.fitObserver) state.fitObserver.disconnect();
    state.fitObserver = null;
    restoreActions();
    if (state.skip && state.skip.parentNode) state.skip.parentNode.removeChild(state.skip);
    state.skip = null;
    if (document.body) {
      document.body.removeAttribute(VIEW_ATTR);
      document.body.removeAttribute(ORIGIN_ATTR);
    }
    state.view = null;
    state.returnTo = null;
    if (state.top && state.top.parentNode) {
      state.top.parentNode.removeChild(state.top);
    }
    state.top = null;
    state.pillById = Object.create(null);
    state.activeId = null;
    state.mounted = false;
  }

  function isMounted() {
    return state.mounted;
  }

  function startClassObserver() {
    if (state.classObserver || typeof root.MutationObserver !== "function") return;
    state.classObserver = new root.MutationObserver(function () {
      if (isFlagOn() && !state.mounted) mount();
      else if (!isFlagOn() && state.mounted) unmount();
    });
    state.classObserver.observe(document.body, { attributes: true, attributeFilter: ["class"] });
  }

  function init() {
    if (root.JobBoredV2Boot && typeof root.JobBoredV2Boot.register === "function") {
      root.JobBoredV2Boot.register({
        chrome: { mount: mount, unmount: unmount },
      });
    }
    if (isFlagOn()) {
      mount();
    }
    // Watch for flag flips during the session (settings toggle).
    startClassObserver();
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }

  // Public surface.
  root.JobBoredFlowing = root.JobBoredFlowing || {};
  root.JobBoredFlowing.chrome = {
    mount: mount,
    unmount: unmount,
    isMounted: isMounted,
    scrollToRegion: scrollToRegion,
  };
  /* C18: one view at a time. show(id, { focus }) with id today | pipeline | leads | role.
     Showing another view while a dossier is open closes the role (W2-S3). */
  root.JobBoredFlowing.views = {
    show: showView,
    current: getView,
    regionsOf: function (id) { return (VIEW_REGIONS[id] || []).slice(); },
  };
  /* C5: the three ways in, shared by the bar and every empty state. */
  root.JobBoredFlowing.addJob = {
    openUrl: openAddJobUrl,
    openManual: openAddJobManual,
    runDiscovery: runDiscovery,
  };
})(typeof window !== "undefined" ? window : this);
