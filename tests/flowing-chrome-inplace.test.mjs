/**
 * W2-S3 — the dossier opens in place, and the bar is Today / Pipeline / Leads.
 *
 * Runs the real flowing-store.js and flowing-chrome.js in the HOLES BOARD
 * fake DOM, with a small session history (push/replace apply at once, back()
 * traverses later and fires popstate then hashchange, as a browser does).
 * Covers W2 spec 3.6 and 3.7: the origin view, exact return (scroll and the
 * same button), every way out (Close, the origin tab, another tab, Escape,
 * Back, Cmd/Ctrl+K), the deep-link default, the skip link, the tabs, and the
 * dossier's show-tab action in role-case.js.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { createBoardEnv } from "./holes-board-dom.mjs";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (f) => readFileSync(join(repoRoot, f), "utf8");
const storeJs = read("flowing-store.js");
const chromeJs = read("flowing-chrome.js");

const PAGE = `
<section data-region="today" id="region-today" aria-label="Today">
  <h2 class="today-head__title" id="jb-view-today-title">Needs you today</h2>
  <section data-morning-section="needs" aria-labelledby="morning-section-needs-title">
    <h2 class="morning-section__title" id="morning-section-needs-title">Needs you today</h2>
    <article class="today-item" data-today-key="3">
      <button type="button" data-today-action="open" data-today-key="3">Open and reply</button>
      <button type="button" data-today-action="done" data-today-key="3">Done</button>
    </article>
  </section>
</section>
<section data-region="dawn" id="region-dawn" aria-label="Daily Brief">
  <button type="button" class="brief-letgo__role" data-brief-open="5">Quiet role</button>
  <button type="button" data-lead-action="draft-cover" data-key="6">Draft cover letter</button>
  <button type="button" data-lead-action="open-dossier" data-key="6">Open dossier</button>
</section>
<section data-region="pipeline" id="region-pipeline" aria-label="Pipeline">
  <div class="pipe-sticker" data-stable-key="2" tabindex="0">Card two</div>
</section>
<section data-region="leads" id="region-leads" aria-label="Leads"><h1 class="jbl-title">Leads</h1></section>
<section data-region="role" id="region-role" aria-label="Dossier">
  <h2 class="case__title-h">Growth Analyst</h2>
  <input type="text" id="role-note" aria-label="Note">
  <button type="button" id="close-role">Close this role</button>
</section>`;

const hashOf = (url) => {
  const at = String(url).indexOf("#");
  return at === -1 ? "" : String(url).slice(at);
};

function boot({ hash = "", fixture = false, html = PAGE } = {}) {
  const env = createBoardEnv({ html });
  const { window, document } = env;
  /* The fake DOM has no prepend; the preview label uses it. */
  const proto = Object.getPrototypeOf(document.body);
  if (typeof proto.prepend !== "function") proto.prepend = function (n) { this.insertBefore(n, this.firstChild); };
  const location = window.location;
  location.hash = hash;
  const entries = [{ hash, state: null }];
  let index = 0;
  const queued = [];
  window.history = {
    get state() { return entries[index].state; },
    pushState(state, _t, url) {
      entries.splice(index + 1);
      entries.push({ hash: hashOf(url), state: JSON.parse(JSON.stringify(state)) });
      index = entries.length - 1;
      location.hash = hashOf(url);
    },
    replaceState(state, _t, url) {
      entries[index] = { hash: hashOf(url), state: state == null ? null : JSON.parse(JSON.stringify(state)) };
      location.hash = hashOf(url);
    },
    back() { queued.push(-1); },
  };
  function settle() {
    while (queued.length) {
      const target = index + queued.shift();
      if (target < 0) continue;
      const old = location.hash;
      index = target;
      location.hash = entries[index].hash;
      env.fire(window, "popstate", { bubbles: false });
      if (old !== location.hash) env.fire(window, "hashchange", { bubbles: false });
    }
  }
  const scrolls = [];
  window.scrollY = 0;
  window.scrollTo = (a, b) => {
    const top = typeof a === "object" ? a.top : b;
    scrolls.push(top);
    window.scrollY = top;
  };
  window.innerWidth = 1280;
  if (fixture) window.COMMAND_CENTER_CONFIG = { roleWorkflowFixture: true };
  vm.runInNewContext(storeJs, window, { filename: "flowing-store.js" });
  vm.runInNewContext(chromeJs, window, { filename: "flowing-chrome.js" });
  env.flush();
  const body = document.body;
  const q = (sel) => document.querySelector(sel);
  const pill = (id) => q(`.page-nav__pill[data-region-target="${id}"]`);
  const openRole = window.JobBoredFlowing.openRole;
  /** Focus a control and open its role the way its click handler does. */
  function openFrom(selector, key, { scrollY = 0 } = {}) {
    window.scrollY = scrollY;
    const node = q(selector);
    node.focus();
    assert.equal(document.activeElement, node, `${selector} takes focus`);
    openRole.set(key);
    env.flush();
  }
  function key(target, name, props = {}) {
    return env.fire(target, "keydown", { props: { key: name, ...props } });
  }
  return { ...env, body, q, pill, openRole, openFrom, key, settle, scrolls, location };
}

const view = (t) => t.body.getAttribute("data-jb-view");
const origin = (t) => t.body.getAttribute("data-jb-view-origin");
const current = (t) => t.document.querySelectorAll('.page-nav__pill[aria-current="page"]').map((p) => p.getAttribute("data-region-target"));

describe("W2-S3 navigation: Today, then Pipeline and Leads", () => {
  it("draws three tabs with no Dossier tab and no numbers", () => {
    const t = boot();
    const pills = t.document.querySelectorAll(".page-nav__pill");
    assert.deepEqual(pills.map((p) => p.textContent.trim()), ["Today", "Pipeline", "Leads"]);
    assert.deepEqual(pills.map((p) => p.getAttribute("data-nav-rank")), ["primary", "secondary", "secondary"]);
    assert.equal(t.pill("role"), null, "the dossier is not a tab");
    assert.equal(t.document.querySelectorAll(".page-nav__pill-num").length, 0);
    assert.equal(pills[0].classList.contains("page-nav__pill--secondary"), false);
    assert.ok(pills[1].classList.contains("page-nav__pill--secondary"));
    assert.ok(pills[2].classList.contains("page-nav__pill--secondary"));
    for (const p of pills) assert.equal(p.tagName, "BUTTON");
    assert.equal(t.q("nav.page-nav").getAttribute("aria-label"), "Views");
  });

  it("opens on Today, in the local preview too", () => {
    assert.equal(view(boot()), "today");
    const preview = boot({ fixture: true });
    assert.equal(view(preview), "today");
    assert.deepEqual(current(preview), ["today"]);
  });

  it("makes the skip link 'Skip to content': it focuses the view's heading and does not change view", () => {
    const t = boot();
    const skip = t.q("a.jb-skip");
    assert.equal(t.document.body.firstElementChild, skip, "first Tab stop");
    assert.equal(skip.textContent, "Skip to content");
    assert.equal(skip.getAttribute("href"), "#region-morning");
    skip.click();
    assert.equal(view(t), "today");
    assert.equal(t.document.activeElement, t.q(".today-head__title"));

    t.openFrom('[data-today-action="open"]', "3");
    skip.click();
    assert.equal(view(t), "role", "skipping never leaves the dossier");
    assert.equal(t.document.activeElement, t.q(".case__title-h"));
  });

  it("focuses the morning page's date heading on Today when it is on the page", () => {
    const t = boot({
      html: `<section data-region="morning" id="region-morning"><h1 class="morning-head__title" id="jb-view-morning-title">Friday</h1></section>${PAGE}`,
    });
    t.pill("pipeline").click();
    t.pill("today").click();
    assert.equal(t.document.activeElement, t.q(".morning-head__title"));
  });
});

describe("W2-S3 the dossier opens in place and returns exactly", () => {
  it("keeps the origin tab current and records the origin on the body", () => {
    const t = boot();
    t.pill("pipeline").click();
    t.openFrom('.pipe-sticker[data-stable-key="2"]', "2");
    assert.equal(view(t), "role");
    assert.equal(origin(t), "pipeline");
    assert.deepEqual(current(t), ["pipeline"]);
    assert.match(t.location.hash, /role=2/);
  });

  it("Close returns to Today at the same scroll position with focus on the same button", () => {
    const t = boot();
    t.openFrom('[data-today-action="done"]', "3", { scrollY: 600 });
    assert.equal(view(t), "role");
    assert.equal(origin(t), "today");
    t.window.scrollY = 0;
    t.openRole.clear();
    t.flush();
    t.settle();
    t.flush();
    assert.equal(view(t), "today", "a Today-opened dossier closes back to Today, not Pipeline");
    assert.equal(origin(t), null, "the origin attribute goes with the dossier");
    assert.equal(t.window.scrollY, 600);
    assert.equal(t.document.activeElement, t.q('[data-today-action="done"][data-today-key="3"]'), "the button used, not the row's first");
    assert.equal(t.openRole.get(), null);
    assert.doesNotMatch(t.location.hash, /role=/);
  });

  it("falls back to the section heading when the opener is gone", () => {
    const t = boot();
    t.openFrom('[data-today-action="open"]', "3", { scrollY: 300 });
    t.q("article.today-item").remove();
    t.openRole.clear();
    t.flush();
    assert.equal(view(t), "today");
    assert.equal(t.document.activeElement, t.q("#morning-section-needs-title"));
  });

  it("returns to the Brief's let-go row and to the lead button that was used", () => {
    const t = boot();
    t.openFrom('[data-brief-open="5"]', "5");
    t.openRole.clear();
    t.flush();
    assert.equal(t.document.activeElement, t.q('[data-brief-open="5"]'));

    t.openFrom('[data-lead-action="draft-cover"][data-key="6"]', "6");
    t.openRole.clear();
    t.flush();
    assert.equal(t.document.activeElement, t.q('[data-lead-action="draft-cover"][data-key="6"]'));
  });

  it("clicking the origin tab closes the role and returns in place", () => {
    const t = boot();
    t.openFrom('[data-today-action="open"]', "3", { scrollY: 420 });
    t.pill("today").click();
    t.flush();
    assert.equal(view(t), "today");
    assert.equal(t.openRole.get(), null, "the store no longer holds the role");
    t.settle();
    assert.doesNotMatch(t.location.hash, /role=/, "the hash never says a role is open on another view");
    assert.equal(t.window.scrollY, 420);
    assert.equal(t.document.activeElement, t.q('[data-today-action="open"]'));
  });

  it("clicking another tab closes the role and shows that view at its top", () => {
    const t = boot();
    t.openFrom('[data-today-action="open"]', "3", { scrollY: 420 });
    t.window.scrollY = 900;
    t.pill("leads").click();
    t.flush();
    assert.equal(view(t), "leads");
    assert.equal(t.openRole.get(), null);
    assert.equal(t.window.scrollY, 0);
    assert.equal(t.document.activeElement, t.q(".jbl-title"));
    assert.deepEqual(current(t), ["leads"]);
  });

  it("opening the same role again after leaving shows the dossier, with the origin tab current", () => {
    const t = boot();
    t.pill("pipeline").click();
    t.openFrom('.pipe-sticker[data-stable-key="2"]', "2");
    t.pill("pipeline").click();
    t.flush();
    t.settle();
    assert.equal(view(t), "pipeline");
    assert.doesNotMatch(t.location.hash, /role=/);
    t.openFrom('.pipe-sticker[data-stable-key="2"]', "2");
    assert.equal(view(t), "role");
    assert.deepEqual(current(t), ["pipeline"]);
  });

  it("Escape closes the dossier from its heading, and not from a text field, a used key, an open dialog or the menu", () => {
    const t = boot();
    t.openFrom('[data-today-action="open"]', "3", { scrollY: 250 });
    const heading = t.q(".case__title-h");
    const field = t.q("#role-note");

    t.key(field, "Escape");
    assert.equal(view(t), "role", "typing keeps the dossier");

    const used = new t.FakeEvent("keydown", { bubbles: true, cancelable: true, props: { key: "Escape" } });
    used.preventDefault();
    heading.dispatchEvent(used);
    assert.equal(view(t), "role", "a control that used Escape keeps the dossier");

    const dialog = t.document.createElement("div");
    dialog.setAttribute("role", "dialog");
    t.document.body.appendChild(dialog);
    t.key(heading, "Escape");
    assert.equal(view(t), "role", "an open dialog takes Escape first");
    dialog.setAttribute("hidden", "");

    t.q(".page-top__menu-btn").click();
    assert.ok(t.q(".page-top").classList.contains("is-menu-open"));
    t.key(heading, "Escape");
    assert.equal(view(t), "role", "Escape closes the menu first");
    assert.equal(t.q(".page-top").classList.contains("is-menu-open"), false);

    t.key(heading, "Escape");
    t.flush();
    assert.equal(view(t), "today");
    assert.equal(t.openRole.get(), null);
    assert.equal(t.window.scrollY, 250);
    assert.equal(t.document.activeElement, t.q('[data-today-action="open"]'));
  });

  it("browser Back closes the dossier and restores the same way", () => {
    const t = boot();
    t.pill("pipeline").click();
    t.openFrom('.pipe-sticker[data-stable-key="2"]', "2", { scrollY: 640 });
    t.window.history.back();
    t.settle();
    t.flush();
    assert.equal(view(t), "pipeline");
    assert.equal(t.openRole.get(), null);
    assert.equal(t.window.scrollY, 640);
    assert.equal(t.document.activeElement, t.q('.pipe-sticker[data-stable-key="2"]'));
  });

  it("a deep link closes to the top of Today with focus on its heading", () => {
    const t = boot({ hash: "#role=2" });
    assert.equal(view(t), "role");
    assert.equal(origin(t), "today");
    assert.deepEqual(current(t), ["today"]);
    t.window.scrollY = 700;
    t.openRole.clear();
    t.flush();
    assert.equal(view(t), "today", "no opener: home, not Pipeline");
    assert.equal(t.window.scrollY, 0);
    assert.equal(t.document.activeElement, t.q(".today-head__title"));
  });

  it("a role cleared in code returns like Close", () => {
    const t = boot();
    t.openFrom('[data-brief-open="5"]', "5", { scrollY: 120 });
    t.q("#close-role").focus();
    t.window.JobBoredFlowing.openRole.clear();
    t.flush();
    assert.equal(view(t), "today");
    assert.equal(t.window.scrollY, 120);
  });

  it("Cmd/Ctrl+K from an open dossier closes the role and shows Pipeline at its top", () => {
    const t = boot();
    t.window.JobBoredPipeline = { focusSearch() {} };
    t.pill("pipeline").click();
    t.openFrom('.pipe-sticker[data-stable-key="2"]', "2", { scrollY: 500 });
    t.window.scrollY = 800;
    const sticker = t.q('.pipe-sticker[data-stable-key="2"]');
    const focusesBefore = sticker._focusCalls;
    t.key(t.q(".case__title-h"), "k", { metaKey: true });
    t.flush();
    assert.equal(view(t), "pipeline");
    assert.equal(t.openRole.get(), null);
    assert.equal(t.window.scrollY, 0, "another-tab rule: the top, where the search is");
    assert.equal(sticker._focusCalls, focusesBefore, "nothing pulls focus away from the search");
  });

  it("showing another view from code while a dossier is open closes the role", () => {
    const t = boot();
    t.openFrom('[data-today-action="open"]', "3");
    t.window.JobBoredFlowing.views.show("pipeline", { focus: false });
    t.flush();
    assert.equal(view(t), "pipeline");
    assert.equal(t.openRole.get(), null);
  });
});

/* ---- show-tab: open a role on one dossier tab (role-case.js) ---- */

const STAGES = ["new", "researching", "applied", "rejected", "passed", "expired"];
const stages = {
  pairs: () => STAGES.map((k) => ({ key: k, label: k })),
  toKey: (v) => (STAGES.includes(v) ? v : ""),
  toLabel: (v) => String(v),
  isClosed: (v) => ["rejected", "passed", "expired"].includes(v),
  toDotKey: (v) => v,
};

function bootCase() {
  const env = createBoardEnv({ html: '<section data-region="role" id="region-role"><div id="mount"></div></section>' });
  const { window } = env;
  window.JobBoredStages = stages;
  for (const file of ["jb-text.js", "dossier-field-provenance.js", "recruiter-strip.js", "materials-score.js", "role-applying.js", "role-case-model.js", "role-case.js"]) {
    vm.runInNewContext(read(file), window, { filename: file });
  }
  const Case = window.JobBoredCase;
  const deps = (jobKey) => ({
    vm: { job: {
      jobKey, role: "Growth Analyst", company: "Northwind", location: "Remote", employment: "", salary: "", source: "", stage: "researching",
      daysInStage: 1, appliedAt: "", fitScore: null, tags: [], links: [], foundAt: "2026-12-01",
      talkingPoints: [], notes: { body: "", editedAt: "" }, priority: "", favorite: false, logoUrl: "", matchScore: null, requirements: [], skills: [],
    } },
    keywords: null, scorecard: null, manifest: { documents: [] }, materialsError: "",
    health: { state: "open", label: "Posting open", detail: "", checkedAt: "" },
    workflow: { role: { jobs: {} }, transport: {} }, stages, providerLabel: "", nowMs: Date.parse("2026-12-10T12:00:00Z"),
    parseDate: (s) => { const n = Date.parse(s); return Number.isFinite(n) ? n : null; },
  });
  const mount = env.document.querySelector("#mount");
  const render = (jobKey) => Case.render(mount, Case.model.buildCaseModel(jobKey, deps(jobKey)));
  const selected = () => {
    const btn = env.document.querySelector('.case__work-nav [aria-current="page"]');
    return btn ? btn.getAttribute("data-case-tab") : null;
  };
  const showTab = (tab, jobKey) =>
    env.fire(env.document, "jb:role:action", { detail: { action: "show-tab", tab, jobKey } });
  return { ...env, render, selected, showTab };
}

describe("W2-S3 show-tab opens a role on one dossier tab", () => {
  it("selects the tab when the tabbed dossier for that role is on screen", () => {
    const t = bootCase();
    t.render("4");
    assert.equal(t.selected(), "posting", "a role with no packet opens on the posting");
    t.showTab("drafts", "4");
    assert.equal(t.selected(), "drafts");
    assert.equal(t.document.querySelector('[data-case-page="drafts"]').hidden, false);
    assert.equal(t.document.querySelector('[data-case-page="posting"]').hidden, true);
  });

  it("waits for the role's dossier when it is still loading, and ignores another role's", () => {
    const t = bootCase();
    t.showTab("notes", "7");
    t.render("4");
    assert.equal(t.selected(), "posting", "a request for role 7 does not move role 4");
    t.render("7");
    assert.equal(t.selected(), "notes", "role 7 opens on the tab that was asked for");
  });

  it("ignores unknown tabs and other actions", () => {
    const t = bootCase();
    t.render("4");
    t.showTab("everything", "4");
    assert.equal(t.selected(), "posting");
    t.fire(t.document, "jb:role:action", { detail: { action: "resume-cover", jobKey: "4", tab: "drafts" } });
    assert.equal(t.selected(), "posting");
  });
});
