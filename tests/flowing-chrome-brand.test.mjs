/* ============================================================
   flowing-chrome-brand.test.mjs
   ------------------------------------------------------------
   Locks the v2 top-bar brand contract (PAINT S, SPEC §0.7):
     - .page-top__brand-mark is the vector <jb-bean> (curious,
       decorative), drawn from tokens so it follows Night shift.
     - .page-top__brand-wordmark is live text: "Job" in Geist 800,
       "Bored" in Caveat 700.
     - The legacy `.page-top__brand-em` span is fully removed.
   Pure static-analysis (no jsdom available in this repo).
   ============================================================ */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const chromeJs = readFileSync(join(repoRoot, "flowing-chrome.js"), "utf8");
const chromeCss = readFileSync(join(repoRoot, "flowing-chrome.css"), "utf8");

/* Pull out the buildBrand function body so each assertion targets
   the chrome's brand cluster construction directly, not random
   strings elsewhere in the file. */
function brandFnBody() {
  const start = chromeJs.indexOf("function buildBrand(");
  assert.ok(start > 0, "buildBrand() must be declared");
  const end = chromeJs.indexOf("function buildNav(", start);
  assert.ok(end > start, "buildBrand() body must precede buildNav()");
  return chromeJs.slice(start, end);
}

describe("v2 top-bar brand — vector bean + live-text wordmark (PAINT S)", () => {
  it("buildBrand returns an <a class='page-top__brand'> wiring up the mark + wordmark", () => {
    const body = brandFnBody();
    assert.match(body, /class:\s*"page-top__brand"/);
    assert.match(body, /aria-label":\s*"JobBored — home"/);
    /* buildBrand splices in the bean and the live-text wordmark via
       module-scope constants. */
    assert.match(body, /BRAND_MARK_HTML/);
    assert.match(body, /WORDMARK_HTML/);
    /* The wordmark (defined at module scope) carries the BEM class so the
       chrome CSS can target it. */
    assert.match(chromeJs, /class="page-top__brand-wordmark"/);
  });

  it("the brand mark is the vector <jb-bean> (no raster picture, no rocket assets)", () => {
    /* PAINT (SPEC §0.7, §2.4): the raster rocket <picture> is replaced by the
       one vector bean drawn from tokens, so it follows Night shift. */
    assert.match(
      chromeJs,
      /var\s+BRAND_MARK_HTML\s*=[\s\S]*?<jb-bean class="page-top__brand-mark" mood="curious"[^>]*decorative/,
      ".page-top__brand-mark must be a decorative curious <jb-bean>",
    );
    const chromeJsCodeOnly = chromeJs.replace(/\/\*[\s\S]*?\*\//g, "");
    assert.doesNotMatch(chromeJsCodeOnly, /<picture/, "no raster <picture> in the chrome");
    assert.doesNotMatch(chromeJsCodeOnly, /MASCOT_ROCKET_(WEBP|PNG2?)\b/);
    assert.doesNotMatch(
      chromeJsCodeOnly,
      /jobbored-square-rocket-light\.png/,
      "the chrome runtime code must not reference the original off-cream brand-kit PNG (comments are fine)",
    );
    /* Defense in depth: previous indirections gone. */
    assert.doesNotMatch(chromeJs, /MASCOT_FACE_SVG/);
    assert.doesNotMatch(chromeJs, /MASCOT_ROCKET_SRC\b/);
  });

  it("the login-gate thinking mascot fallback assets actually exist on disk", () => {
    const assetDir = join(repoRoot, "assets", "chrome");
    for (const file of [
      "jobbored-mascot-thinking.webp",
      "jobbored-mascot-thinking.png",
      "jobbored-mascot-thinking@2x.png",
    ]) {
      const bytes = readFileSync(join(assetDir, file));
      assert.ok(bytes.length > 1000, file + " must exist and be non-trivial");
    }
  });

  it("the wordmark is live text: Job in Geist 800, Bored in Caveat 700 (no SVG, no background)", () => {
    assert.match(chromeJs, /var\s+WORDMARK_HTML\s*=/);
    const block = chromeJs.match(/var\s+WORDMARK_HTML\s*=([\s\S]*?);\n/);
    assert.ok(block, "wordmark string literal must be findable");
    assert.match(block[1], /class="page-top__brand-job">Job</);
    assert.match(block[1], /class="page-top__brand-bored">Bored</);
    assert.doesNotMatch(block[1], /<svg|<rect/, "the wordmark is live text, not an SVG");
    assert.match(chromeCss, /\.page-top__brand-job\s*\{[\s\S]*?font-weight:\s*800/);
    assert.match(chromeCss, /\.page-top__brand-job\s*\{[\s\S]*?letter-spacing:\s*-0\.03em/);
    assert.match(chromeCss, /\.page-top__brand-bored\s*\{[\s\S]*?font-family:\s*var\(--jb-font-display\)/);
    assert.match(chromeCss, /\.page-top__brand-bored\s*\{[\s\S]*?font-weight:\s*700/);
  });

  it("removes all references to the legacy .page-top__brand-em span", () => {
    /* The old chrome built `<span class="page-top__brand-em">Bored</span>`
       next to a text node "Job". Both are gone. */
    assert.doesNotMatch(
      chromeJs,
      /page-top__brand-em/,
      "no JS may still construct .page-top__brand-em",
    );
    assert.doesNotMatch(
      chromeCss,
      /page-top__brand-em/,
      "no CSS rule may still target .page-top__brand-em",
    );
    assert.doesNotMatch(
      brandFnBody(),
      /createTextNode\(\s*"Job"\s*\)/,
      'the inline document.createTextNode("Job") shape must be gone',
    );
  });

  it("CSS sizes the bean flat (no tile) and lets the wordmark inherit navy", () => {
    const markRuleMatch = chromeCss.match(/\.page-top__brand-mark\s*\{[\s\S]*?\n\}/);
    assert.ok(markRuleMatch, ".page-top__brand-mark rule must exist");
    const markRule = markRuleMatch[0];
    assert.doesNotMatch(
      markRule,
      /background:\s*var\(--jb-mint\)/,
      "the mark must NOT use a mint tile background",
    );
    assert.match(markRule, /width:\s*\d+px/);
    assert.match(markRule, /height:\s*\d+px/);

    /* The bean's SVG fills the mark box so the breakpoints can resize it. */
    assert.match(
      chromeCss,
      /\.page-top__brand-mark\s*>\s*svg\s*\{[\s\S]*?width:\s*100%/,
      ".page-top__brand-mark > svg must fill the mark",
    );

    /* The wordmark has a fixed line height and inherits the navy. */
    assert.match(chromeCss, /\.page-top__brand-wordmark\s*\{[\s\S]*?height:\s*\d+px/);
    assert.match(chromeCss, /\.page-top__brand-wordmark\s*\{[\s\S]*?color:\s*var\(--jb-navy\)/);
  });

  it("mobile breakpoint (<=430px) hides the wordmark and keeps the mark tappable", () => {
    const narrowBlock = chromeCss.match(
      /@media\s*\(max-width:\s*430px\)\s*\{[\s\S]*?\n\}/,
    );
    assert.ok(narrowBlock, "must declare a <=430px media query for the chrome");
    assert.match(narrowBlock[0], /\.page-top__brand-wordmark[\s\S]*?display:\s*none/);
    assert.match(narrowBlock[0], /\.page-top__brand-mark/);
  });
});
