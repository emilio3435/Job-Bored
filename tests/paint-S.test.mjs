/**
 * PAINT lane S — the page shell on Fresh ink (SPEC §2.3, §3.3).
 *   1. The fenced sheets carry no colour literals (Night only works on tokens).
 *   2. The key objects consume the ink edge and the shared shadows; fills
 *      that were navy-with-inverse-text use the action pair.
 *   3. Every Today / Brief empty, loading and error state is decorated by
 *      jb-state-bean.js into a .jb-empty with a bean in the right mood,
 *      survives a re-render, and never changes the state's text.
 * Static analysis plus the repo's small DOM (no jsdom here).
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";
import vm from "node:vm";
import { findColorLiterals, stripComments } from "../tools/lint-tokens.mjs";
import { createBoardEnv } from "./holes-board-dom.mjs";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (f) => readFileSync(join(repoRoot, f), "utf8");
const SHEETS = ["flowing-chrome.css", "today.css", "dawn.css", "materials-queue.css"];

/** Body of the first rule whose selector list is exactly `selector`. */
function rule(css, selector) {
  const src = stripComments(css);
  const at = src.indexOf(selector + " {");
  assert.notEqual(at, -1, "missing rule " + selector);
  return src.slice(at, src.indexOf("}", at));
}

describe("paint S: colour literals", () => {
  for (const sheet of SHEETS) {
    it(sheet + " has zero colour literals", () => {
      const found = findColorLiterals(read(sheet), sheet);
      assert.deepEqual(found.map((f) => f.line + ": " + f.literal), [], sheet + " still has colour literals");
    });
    it(sheet + " has no named white/black paint", () => {
      const src = stripComments(read(sheet));
      assert.doesNotMatch(src, /(?:color|background|border[a-z-]*|fill|stroke)\s*:[^;]*\b(?:white|black)\b/i);
    });
  }
});

describe("paint S: Fresh ink objects", () => {
  const chrome = read("flowing-chrome.css");
  const today = read("today.css");
  const dawn = read("dawn.css");
  const mq = read("materials-queue.css");
  const EDGE = /border(?:-color)?:[^;]*var\(--jb-edge\)/;

  it("Today's queue items are edged cards that rest on the shared shadow", () => {
    const body = rule(today, 'body.jb-v2 [data-region="today"] .today-item');
    assert.match(body, EDGE);
    assert.match(body, /box-shadow: var\(--jb-shadow-rest\)/);
  });

  it("Today's and the Brief's buttons wear the kit's edge and press; only the main action pops", () => {
    for (const [css, sel, shadow] of [
      [today, 'body.jb-v2 [data-region="today"] .today-item__action', "pop"],
      [today, 'body.jb-v2 [data-region="today"] .today-item__action--secondary', "rest"],
      [dawn, 'body.jb-v2 [data-region="dawn"] .brief-btn', "rest"],
      [dawn, 'body.jb-v2 [data-region="dawn"] .brief-btn--primary', "pop"],
    ]) {
      const body = rule(css, sel);
      if (!/--secondary|--primary/.test(sel)) {
        assert.match(body, EDGE, sel);
        assert.match(body, /border-radius: var\(--jb-radius-sm\)/, sel);
      }
      assert.match(body, new RegExp("box-shadow: var\\(--jb-shadow-" + shadow + "\\)"), sel);
    }
    assert.match(today, /\.today-item__action:hover:not\(:disabled\) \{[^}]*--jb-shadow-lift/);
    assert.match(today, /\.today-item__action:active:not\(:disabled\) \{[^}]*--jb-shadow-pressed/);
    assert.match(dawn, /\.brief-btn--primary:hover:not\(:disabled\) \{[^}]*--jb-shadow-lift/);
    assert.match(dawn, /\.brief-btn:active:not\(:disabled\) \{[^}]*--jb-shadow-pressed/);
  });

  it("the Brief's cards are edged; nested rows stay on hairlines", () => {
    const card = rule(dawn, 'body.jb-v2 [data-region="dawn"] .brief-card');
    assert.match(card, EDGE);
    assert.match(card, /box-shadow: var\(--jb-shadow-rest\)/);
    const recap = rule(dawn, 'body.jb-v2 [data-region="dawn"] .brief-recap');
    assert.match(recap, EDGE);
    const queue = rule(dawn, 'body.jb-v2 [data-region="dawn"] .brief-leads-queue');
    assert.match(queue, EDGE);
    const row = rule(dawn, 'body.jb-v2 [data-region="dawn"] .brief-leads-queue__row');
    assert.doesNotMatch(row, /--jb-edge\b/, "queue rows use hairlines, not edges");
  });

  it("the fit sticker is an edged sticker on the rest shadow", () => {
    const body = rule(dawn, 'body.jb-v2 [data-region="dawn"] .brief-leads-stage .brief-lead__sticker');
    assert.match(body, EDGE);
    assert.match(body, /box-shadow: var\(--jb-shadow-rest\)/);
  });

  it("chips, segmented controls and icon buttons are edge only, no offset shadow", () => {
    for (const [css, sel] of [
      [dawn, 'body.jb-v2 [data-region="dawn"] .brief-recap__chip'],
      [dawn, 'body.jb-v2 [data-region="dawn"] .brief-leads-nav'],
      [dawn, 'body.jb-v2 [data-region="dawn"] .brief-goal__btn'],
      [chrome, "body.jb-v2 .page-top__menu-btn"],
    ]) {
      const body = rule(css, sel);
      assert.match(body, EDGE, sel);
      assert.match(body, /box-shadow: none/, sel);
    }
  });

  it("Run discovery is a secondary on the rest shadow beside the popping Add job", () => {
    const src = stripComments(chrome);
    const sel = "body.jb-v2 .page-top__actions .page-top__action--primary {";
    const at = src.lastIndexOf(sel);
    assert.match(src.slice(at, src.indexOf("}", at)), /box-shadow: var\(--jb-shadow-rest\)/);
  });

  it("the queue strip floats: ink edge plus the float shadow", () => {
    const body = rule(mq, '[data-region="materials-queue"]');
    assert.match(body, EDGE);
    assert.match(body, /box-shadow: var\(--jb-shadow-float\)/);
  });

  it("the top bar's active pill and Add job use the action pair, not navy + inverse", () => {
    const pill = rule(chrome, "body.jb-v2 .page-nav__pill.is-active");
    assert.match(pill, /background: var\(--jb-action\)/);
    assert.match(pill, /color: var\(--jb-on-action\)/);
    const add = rule(chrome, "body.jb-v2 .page-top__actions .page-top__action--add");
    assert.match(add, /background: var\(--jb-action\)/);
    assert.match(add, /color: var\(--jb-on-action\)/);
    assert.match(add, EDGE);
    assert.match(add, /box-shadow: var\(--jb-shadow-pop\)/);
    assert.doesNotMatch(stripComments(chrome), /background: var\(--jb-navy\);\s*color: var\(--jb-ink-inverse\)/);
    assert.doesNotMatch(stripComments(chrome), /color: var\(--jb-ink-inverse\);\s*background: var\(--jb-navy\)/);
  });

  it("the More menu floats on the float shadow", () => {
    assert.match(stripComments(chrome), /\.page-top\.is-menu-open \.page-top__more \{[^}]*var\(--jb-edge\)[^}]*--jb-shadow-float/);
  });

  it("the what's-next banner is an edged card whose borrowed buttons are overridden under its root", () => {
    const card = rule(chrome, "body.jb-v2 .whats-next-banner");
    assert.match(card, EDGE);
    assert.match(card, /box-shadow: var\(--jb-shadow-rest\)/);
    const cta = rule(chrome, "body.jb-v2 .whats-next-banner .btn-modal-secondary");
    assert.match(cta, EDGE);
    assert.match(cta, /box-shadow: var\(--jb-shadow-rest\)/);
    const rec = rule(chrome, "body.jb-v2 .whats-next-banner .btn-modal-secondary.whats-next-banner__cta--recommended");
    assert.match(rec, /box-shadow: var\(--jb-shadow-pop\)/);
    assert.match(chrome, /\.whats-next-banner \.login-gate__text-btn \{/);
  });
});

describe("paint S: live-text brand mark", () => {
  it("buildBrand renders <jb-bean> and a live-text wordmark, no raster picture", () => {
    const js = read("flowing-chrome.js");
    const start = js.indexOf("function buildBrand(");
    const body = js.slice(start, js.indexOf("function buildNav(", start));
    assert.match(body, /BRAND_MARK_HTML/);
    assert.match(js, /<jb-bean class="page-top__brand-mark" mood="curious"[^>]*decorative/);
    assert.doesNotMatch(body, /<picture/);
    assert.doesNotMatch(js.replace(/\/\*[\s\S]*?\*\//g, ""), /<picture|MASCOT_ROCKET/);
    assert.match(js, /class="page-top__brand-wordmark"/);
    assert.match(js, /page-top__brand-job[^]*>Job</);
    assert.match(js, /page-top__brand-bored[^]*>Bored</);
  });
});

/* ---------------- jb-state-bean.js ------------------------------------ */

function mount(html) {
  const env = createBoardEnv({ html });
  vm.runInNewContext(read("jb-state-bean.js"), env.window);
  env.flush();
  return env;
}

function beanOf(el) {
  const b = el.firstElementChild;
  return b && b.tagName.toLowerCase() === "jb-bean" ? b : null;
}

const TODAY_EMPTY =
  '<article class="brief-card today-empty"><p class="today-empty__line">Nothing is waiting on you today.</p>' +
  '<p class="today-empty__hint">No replies to answer.</p><div class="today-empty__acts"><button class="today-item__action">Add job</button></div></article>';
const TODAY_LOADING =
  '<article class="brief-card today-empty" aria-live="polite"><p class="today-empty__line">Loading your pipeline…</p></article>';
const TODAY_FAILED =
  '<article class="brief-card today-empty" aria-live="polite"><p class="today-empty__line">Your pipeline didn\'t load.</p><p class="today-empty__hint">Retry from the banner above.</p></article>';
const TODAY_FIRST =
  '<div class="today-first-run"><p class="today-first-run__lede">Your pipeline is empty.</p><div class="today-ways"></div></div>';
const DAWN_EMPTY =
  '<section class="brief-leads-section brief-leads-section--empty"><p class="brief-leads-empty">No untouched roles waiting.</p><div class="brief-leads-empty__acts"></div></section>';
const DAWN_LOADING =
  '<section class="brief-leads-section brief-leads-section--empty" aria-live="polite"><p class="brief-leads-empty">Loading your pipeline…</p></section>';
const DAWN_FAILED =
  '<section class="brief-leads-section brief-leads-section--empty" aria-live="polite"><p class="brief-leads-empty">Your pipeline didn\'t load.</p><p class="brief-leads-empty__hint">Retry.</p></section>';
const LETGO_EMPTY = '<div class="brief-card brief-letgo-card"><p class="brief-letgo__empty">Nothing to let go.</p></div>';

describe("paint S: jb-state-bean decorates Today and Brief states", () => {
  const cases = [
    ["today", TODAY_EMPTY, ".today-empty", "sleepy"],
    ["today", TODAY_LOADING, ".today-empty", "sleepy"],
    ["today", TODAY_FAILED, ".today-empty", "curious"],
    ["today", TODAY_FIRST, ".today-first-run", "curious"],
    ["dawn", DAWN_EMPTY, ".brief-leads-section--empty", "sleepy"],
    ["dawn", DAWN_LOADING, ".brief-leads-section--empty", "sleepy"],
    ["dawn", DAWN_FAILED, ".brief-leads-section--empty", "curious"],
    ["dawn", LETGO_EMPTY, ".brief-letgo__empty", "sleepy"],
  ];
  for (const [region, inner, sel, mood] of cases) {
    it(region + " " + sel + " (" + mood + ") renders as .jb-empty with one bean and unchanged text", () => {
      const env = mount('<section data-region="' + region + '">' + inner + "</section>");
      const el = env.document.querySelector(sel);
      const before = el.textContent;
      env.window.JobBoredPaint.stateBean.decorate();
      env.window.JobBoredPaint.stateBean.decorate();
      assert.ok(el.classList.contains("jb-empty"), sel + " should carry .jb-empty");
      const bean = beanOf(el);
      assert.ok(bean, sel + " should start with a <jb-bean>");
      assert.equal(bean.getAttribute("mood"), mood);
      assert.ok(bean.hasAttribute("decorative"), "the state's text carries the meaning; the bean is decorative");
      assert.equal(el.querySelectorAll("jb-bean").length, 1, "decorating twice adds one bean");
      assert.equal(el.textContent, before, "the decorator never edits the state's text");
    });
  }

  it("survives a re-render: a fresh state node is decorated again", () => {
    const env = mount('<section data-region="today">' + TODAY_LOADING + "</section>");
    const region = env.document.querySelector('[data-region="today"]');
    region.innerHTML = TODAY_EMPTY;
    for (const ob of env.observers) ob.cb([{ type: "childList", target: region }], ob);
    env.flush();
    const el = env.document.querySelector(".today-empty");
    assert.ok(beanOf(el), "the re-rendered empty card gets its bean back");
    assert.equal(beanOf(el).getAttribute("mood"), "sleepy");
  });

  it("watches both regions", () => {
    const env = mount('<section data-region="today"></section><section data-region="dawn"></section>');
    const watched = env.observers.flatMap((o) => o.targets.map((t) => t.target.getAttribute && t.target.getAttribute("data-region")));
    assert.ok(watched.includes("today") && watched.includes("dawn"), "observes Today and Dawn: " + watched.join(","));
  });

  it("is off-by-failure: a throwing DOM does not escape", () => {
    const env = createBoardEnv({ html: '<section data-region="today">' + TODAY_EMPTY + "</section>" });
    env.document.querySelectorAll = () => { throw new Error("boom"); };
    assert.doesNotThrow(() => vm.runInNewContext(read("jb-state-bean.js"), env.window));
    assert.doesNotThrow(() => env.window.JobBoredPaint.stateBean.decorate());
  });
});
