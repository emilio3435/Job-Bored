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

/** The declaration block for an exact selector (first match). */
function block(css, selector) {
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
