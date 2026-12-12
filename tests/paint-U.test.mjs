// tests/paint-U.test.mjs — PAINT lane U (unify the integrated repaint).
//
// Claims (KICKOFF-PAINT-U):
//   A1. every button family whose resting/selected shadow out-ranks its
//       shared focus rule restates the focus ring for :focus-visible;
//   A2. an uploaded voice guide is written to the flow draft at once, not
//       after the typing debounce.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The declaration block for a selector: an exact "selector {" rule first,
 *  else the first selector list that starts with it. */
function block(css, selector) {
  const exact = new RegExp(`(?:^|[}\\n])\\s*${escape(selector)}\\s*\\{([^}]*)\\}`, "m").exec(css);
  if (exact) return exact[1];
  const m = new RegExp(`(?:^|[},])\\s*${escape(selector)}\\s*(?:,[^{]*)?\\{([^}]*)\\}`, "m").exec(css);
  return m ? m[1] : null;
}

describe("A1 focus rings restated where a shadow rule out-ranks them", () => {
  const cases = [
    ["scribe-v2.css", 'jb-scribe.scribe .scribe__btn[aria-disabled="true"]:focus-visible'],
    ["scribe-v2.css", "jb-scribe.scribe .scribe__btn:focus-visible"],
    ["scribe-v2.css", "jb-scribe.scribe .scribe__status-action:focus-visible"],
    ["css/profile-voice.css", '.oneflow-voice .oneflow-voice__tab[aria-selected="true"]:focus-visible'],
    ["flowing-chrome.css", "body.jb-v2 .page-nav__pill.is-active:focus-visible"],
    ["pipeline.css", 'body.jb-v2 [data-region="pipeline"] .pipe-closed .pipe-col--closed[data-stage] .pipe-closed__chip:focus-visible'],
  ];
  for (const [path, selector] of cases) {
    it(`${path}: ${selector}`, () => {
      const css = read(path);
      const body = block(css, selector);
      assert.ok(body, `no rule for ${selector}`);
      assert.match(body, /box-shadow:[^;]*var\(--jb-shadow-focus\)/);
    });
  }

  it("the Scribe ring rules come after the disabled-button shadow reset", () => {
    const css = read("scribe-v2.css");
    const reset = css.indexOf('jb-scribe.scribe .scribe__btn[aria-disabled="true"] { box-shadow: none; }');
    const ring = css.indexOf('jb-scribe.scribe .scribe__btn[aria-disabled="true"]:focus-visible');
    assert.ok(reset > 0 && ring > reset);
  });
});

describe("A2 the voice upload flushes its draft", () => {
  it("oneflow-beat-voice.js awaits JobBoredOneFlow.flushDrafts after a loaded file", () => {
    const js = read("oneflow-beat-voice.js");
    const loaded = js.indexOf('status.textContent = "Loaded "');
    const flush = js.indexOf("await flow.flushDrafts()");
    assert.ok(flush > 0 && flush < loaded, "flush runs before the Loaded note");
  });
});

describe("B2 .jb-empty centres its parts, not its container", () => {
  it("the container carries no justify-items; bean and action justify-self", () => {
    const css = read("jb-ui.css");
    const box = block(css, ".jb-empty");
    assert.ok(box);
    assert.doesNotMatch(box, /justify-items/);
    assert.match(css, /\.jb-empty > :where\([^)]*\.jb-empty__bean[^)]*\) \{ justify-self: center; \}/);
  });
});

describe("B3 tokens", () => {
  const tokens = read("tokens-v2.css");
  it("defines --jb-doc-sheet, --jb-shadow-none and a solid --jb-line-strong in both themes", () => {
    assert.match(tokens, /--jb-doc-sheet:\s*#FFFFFF;/);
    assert.match(tokens, /--jb-shadow-none:\s*0 0 0 0 transparent;/);
    const lines = [...tokens.matchAll(/--jb-line-strong:\s*([^;]+);/g)].map((m) => m[1].trim());
    assert.equal(lines.length, 2);
    for (const v of lines) assert.match(v, /^#[0-9A-F]{6}/i);
  });
  it("no materials sheet paints a document preview with the system Canvas", () => {
    for (const p of ["scribe-v2.css", "css/materials.css"]) assert.doesNotMatch(read(p), /\bCanvas\b/);
  });
  it("no sheet carries a fallback for --jb-line-strong or --jb-info-bg", () => {
    for (const p of ["role-case.css", "css/profile-voice.css", "css/profile-identity.css", "css/oneflow.css"]) {
      assert.doesNotMatch(read(p), /var\(--jb-(line-strong|info-bg),/);
    }
  });
});

describe("B4 the sync strip is on the kit", () => {
  it("sits in the regions' column with a status dot and small secondary buttons", () => {
    const css = read("settings-tabs.css");
    assert.match(block(css, ".jb-sync"), /width: var\(--jb-flow-content-width/);
    assert.match(css, /\.jb-sync \.jb-sync__label::before \{[^}]*background: var\(--jb-ok\)/);
    assert.match(css, /\.jb-sync\[data-state="failed"\] \.jb-sync__label::before \{ background: var\(--jb-err\); \}/);
    assert.match(block(css, ".jb-sync .jb-sync__refresh"), /box-shadow: var\(--jb-shadow-rest\)/);
  });
});

describe("B5 script-built empty and waiting states use .jb-empty with the bean", () => {
  const cases = [
    ["expired-review-ui.js", /class="expired-review-empty jb-empty"><jb-bean class="jb-empty__bean" mood="sleepy"/],
    ["blacklist-manager.js", /classList\.add\("jb-empty"\);\s*view\.status\.prepend\(bean\("sleepy"\)\)/],
    ["oneflow-beat-payoff.js", /"oneflow-payoff__empty jb-empty"[\s\S]{0,400}setAttribute\("mood", "curious"\)/],
    ["fit-profile-editor.js", /class: "fp-brand-logos__empty jb-empty" \}, \[emptyBean\("sleepy"\), "Loading logo marks/],
    ["resume-generation.js", /st\.classList\.toggle\("jb-empty", !!statusText\)/],
    ["role-materials.js", /'<p class="mat-hist__empty jb-empty"><jb-bean class="jb-empty__bean" mood="' \+ mood/],
  ];
  for (const [path, re] of cases) it(path, () => assert.match(read(path), re));
  it("role-materials.js has no bare mat-hist__empty line left", () => {
    assert.doesNotMatch(read("role-materials.js"), /'<p class="mat-hist__empty">/);
  });
});

describe("B6 Upgrades icons", () => {
  it("the Upgrades tab carries inline stroke SVGs in currentColor, no emoji", () => {
    const html = read("partials/settings-modal.html");
    const start = html.indexOf('id="settings-panel-upgrades"');
    const panel = html.slice(start, start + 12000);
    assert.doesNotMatch(panel, /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u);
    const icons = panel.match(/<svg class="settings-setup-block__icon"[^>]*>/g) || [];
    assert.ok(icons.length >= 5, `expected the Upgrades icons, got ${icons.length}`);
    for (const tag of icons) {
      assert.match(tag, /stroke="currentColor"/);
      assert.match(tag, /aria-hidden="true"/);
    }
  });
});

describe("B7 celebration", () => {
  const js = read("onboarding-celebration.js");
  it("confetti colours come from tokens, not hex literals", () => {
    assert.doesNotMatch(js, /#[0-9a-f]{6}\b/i);
    assert.match(js, /getComputedStyle\(document\.documentElement\)/);
    assert.match(js, /"--jb-mint", "--jb-amber", "--jb-violet"/);
  });
  it("the burst floats low, clear of the wizard's title and progress bar", () => {
    const css = read("css/onboarding-celebration.css");
    assert.match(block(css, ".onboarding-celebration--burst"), /align-items: flex-end;/);
    assert.match(block(css, ".onboarding-celebration--burst"), /pointer-events: none;/);
  });
});

describe("B8-B10", () => {
  it("B8 the drafting chip uses the amber ink pair", () => {
    const css = read("materials-queue.css");
    assert.match(css, /\.mq__phase \{[^}]*background: var\(--jb-amber-soft\);[^}]*color: var\(--jb-amber-ink\);/);
  });
  it("B9 jb-theme.js points <meta name=theme-color> at the chosen theme", () => {
    const js = read("jb-theme.js");
    assert.match(js, /doc\.addEventListener\("jb:themechange", syncThemeColor\)/);
    assert.match(js, /meta\[name="theme-color"\]/);
  });
  for (const page of ["privacy.html", "terms.html"]) {
    it(`B10 ${page} carries the compact theme switch in its header`, () => {
      const html = read(page);
      const header = html.slice(html.indexOf('<header class="legal__bar">'), html.indexOf("</header>"));
      assert.match(header, /<jb-theme-switch class="legal__theme" compact><\/jb-theme-switch>/);
      assert.match(html, /<link rel="stylesheet" href="jb-ui\.css" \/>/);
    });
  }
});

describe("B11–B13 chassis, runs table and kit button heights", () => {
  it("B11 the LinkedIn capture modal is a flex column whose body scrolls", () => {
    const b = block(read("css/materials-modal.css"), ".modal-card.profile-modal.profile-modal--capture");
    assert.ok(b, "capture modal rule present");
    assert.match(b, /display: flex;/);
    assert.match(b, /flex-direction: column;/);
  });
  it("B12 'Save as hunt' stacks under the reason and never wraps", () => {
    const b = block(read("css/runs-log.css"), ".runs-table .runs-why-cell .hunts-switch--row");
    assert.ok(b, "runs-why-cell switch rule present");
    assert.match(b, /display: flex;/);
    assert.match(b, /white-space: nowrap;/);
    assert.match(b, /width: max-content;/);
  });
  it("B13 off-kit buttons sit on the kit heights (36 default, 32 small)", () => {
    assert.match(block(read("pipeline.css"), 'body.jb-v2 [data-region="pipeline"] .pipe-tool__btn--url'), /min-height: 36px;/);
    assert.match(read("css/oneflow.css"), /\.oneflow-google__client-id-save \{\n  \/\* PAINT U[^*]*\*\/\n  min-height: 32px;/);
    assert.match(read("role-case.css"), /\.case__fit-cta button \{[^}]*min-height: 32px;/);
  });
});
