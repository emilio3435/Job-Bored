// tests/paint-O.test.mjs — PAINT lane O (the first-run experience).
//
// Claims (SPEC-PAINT-20261211 §2.3, KICKOFF-PAINT-O "Success means"):
//   1. the fenced stylesheets carry zero colour literals, so Night shift
//      reaches every surface (a literal is the only thing that breaks it);
//   2. the key objects consume the Fresh ink tokens: ink edge + rest/pop
//      shadow on the page, ink edge + float on floating layers, the inked
//      well on inputs, and no navy-as-fill / inverse-text pairs left;
//   3. the mascots are the one vector bean (<jb-bean> or the F0 bean SVGs),
//      and the demo board's empty state renders the kit's .jb-empty.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

import { findColorLiterals } from "../tools/lint-tokens.mjs";
import { loadDemoBoard } from "./oneflow-l4-harness.mjs";

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");

const FENCED_SHEETS = [
  "css/login-gate.css",
  "css/oneflow.css",
  "css/discovery-setup-wizard.css",
  "css/onboarding-celebration.css",
  "css/profile-identity.css",
  "css/profile-voice.css",
  "fit-profile.css",
  "css/fit-profile-overlay.css",
];

function stripComments(css) {
  return css.replace(/\/\*[\s\S]*?\*\//g, "");
}

/** Every declaration block whose selector list names `selector` exactly. */
function bodiesFor(css, selector) {
  const out = [];
  const re = /([^{}]+)\{([^{}]*)\}/g;
  let m;
  const src = stripComments(css);
  while ((m = re.exec(src))) {
    const sels = m[1].split(",").map((s) => s.replace(/\s+/g, " ").trim());
    if (sels.includes(selector)) out.push(m[2]);
  }
  return out.join("\n");
}

function assertConsumes(file, selector, patterns) {
  const body = bodiesFor(read(file), selector);
  assert.ok(body, `${file}: no rule for ${selector}`);
  for (const p of patterns) {
    assert.match(body, p, `${file} ${selector} should use ${p}`);
  }
}

const EDGE = /border:\s*var\(--jb-edge-w\)\s+solid\s+var\(--jb-edge\)/;
const REST = /box-shadow:\s*var\(--jb-shadow-rest\)/;
const POP = /box-shadow:\s*var\(--jb-shadow-pop\)/;
const FLOAT = /box-shadow:\s*var\(--jb-shadow-float\)/;
const INSET = /box-shadow:\s*var\(--jb-shadow-inset\)/;
const ACTION = /background:\s*var\(--jb-action\)/;

describe("paint-O: zero colour literals in the fenced sheets", () => {
  for (const file of FENCED_SHEETS) {
    it(`${file} has no colour literal`, () => {
      const found = findColorLiterals(read(file), file);
      assert.deepEqual(
        found.map((f) => `${f.line}: ${f.literal}`),
        [],
        `${file} still carries colour literals`,
      );
    });
  }

  it("no fenced sheet puts inverse ink on a fill that flips", () => {
    for (const file of FENCED_SHEETS) {
      const css = stripComments(read(file));
      assert.doesNotMatch(css, /--text-inverse|--jb-ink-inverse/, `${file} uses an inverse ink`);
      assert.doesNotMatch(
        css,
        /background(?:-color)?:\s*var\(--jb-navy(?:,[^)]*)?\)/,
        `${file} uses navy as a fill (use --jb-action)`,
      );
    }
  });
});

describe("paint-O: key objects consume the Fresh ink tokens", () => {
  it("login gate: the one primary is the kit primary", () => {
    assertConsumes("css/login-gate.css", ".login-gate__btn-google", [EDGE, POP, ACTION, /color:\s*var\(--jb-on-action\)/]);
    assertConsumes("css/login-gate.css", ".login-gate__showcase", [/border:\s*1px solid var\(--jb-line\)/]);
  });

  it("wizard chassis: the modal floats, cards rest, buttons pop", () => {
    const f = "css/discovery-setup-wizard.css";
    assertConsumes(f, ".discovery-setup-wizard", [EDGE, FLOAT]);
    assertConsumes(f, ".discovery-setup-wizard__option-col", [EDGE, REST]);
    assertConsumes(f, ".go-live-wizard__path-card", [EDGE, REST]);
    assertConsumes(f, ".discovery-setup-wizard__btn", [EDGE, REST]);
    assertConsumes(f, ".discovery-setup-wizard__btn--primary", [ACTION, POP, /color:\s*var\(--jb-on-action\)/]);
    assertConsumes(f, ".discovery-setup-wizard__frame", [/border:\s*1px solid var\(--jb-line\)/, /box-shadow:\s*none/]);
  });

  it("one-flow: shell floats; provider, template and demo cards are edged; inputs are wells", () => {
    const f = "css/oneflow.css";
    assertConsumes(f, ".discovery-setup-wizard--spine", [EDGE, FLOAT]);
    assertConsumes(f, ".oneflow-ai .oneflow-ai__card", [EDGE, REST]);
    assertConsumes(f, ".oneflow-resume .oneflow-resume__template-card", [EDGE, REST]);
    assertConsumes(f, ".oneflow-demo .oneflow-demo__card", [EDGE, REST]);
    assertConsumes(f, ".oneflow-demo .oneflow-demo__card:hover", [/box-shadow:\s*var\(--jb-shadow-lift\)/]);
    assertConsumes(f, ".oneflow-demo .oneflow-demo__invite", [EDGE, FLOAT]);
    assertConsumes(f, ".oneflow-fit .oneflow-fit-textarea", [EDGE, INSET]);
  });

  it("fit profile, details, voice and the celebration", () => {
    assertConsumes("fit-profile.css", ".fp-btn", [EDGE, REST]);
    assertConsumes("fit-profile.css", ".fp-btn--primary", [ACTION, POP]);
    assertConsumes("fit-profile.css", ".fp-template-card", [EDGE, REST]);
    assertConsumes("fit-profile.css", ".fp-input", [EDGE, INSET]);
    assertConsumes("css/profile-identity.css", ".jb-details .jb-details__input", [EDGE, INSET]);
    assertConsumes("css/profile-voice.css", ".oneflow-voice .jb-voice__btn", [EDGE, REST]);
    assertConsumes("css/onboarding-celebration.css", ".onboarding-celebration__card", [EDGE, FLOAT]);
    assertConsumes("css/onboarding-celebration.css", ".onboarding-celebration__cta", [EDGE, POP, ACTION]);
  });

  it("the fit profile head shares the content column (title no longer clipped)", () => {
    assertConsumes("fit-profile.css", ".fp-wizard__head-wrap", [/max-width:\s*720px/, /padding:\s*32px/]);
  });
});

describe("paint-O: shadow hierarchy — only the one main action pops", () => {
  // Integrator note (2026-12-11): the dark pop shadow is for the ONE main
  // action in a group; secondaries rest; chips, tabs, toggles and icon
  // buttons carry the edge alone; cards rest and selection is a fill.
  const POP_ALLOWED = new Set([
    "css/login-gate.css .login-gate__btn-google",
    "css/login-gate.css .login-gate__btn-oauth-primary",
    "css/discovery-setup-wizard.css .discovery-setup-wizard__btn--primary",
    "css/discovery-setup-wizard.css .discovery-setup-wizard .btn-modal-primary",
    "css/discovery-setup-wizard.css .discovery-setup-wizard__footer .btn-modal-primary",
    "css/onboarding-celebration.css .onboarding-celebration__cta",
    "fit-profile.css .fp-btn--primary",
    "css/oneflow.css .oneflow-demo .oneflow-demo__invite-action--primary",
  ]);

  it("no selector outside the primaries carries --jb-shadow-pop", () => {
    const offenders = [];
    for (const file of FENCED_SHEETS) {
      const src = stripComments(read(file));
      const re = /([^{}]+)\{([^{}]*)\}/g;
      let m;
      while ((m = re.exec(src))) {
        if (!/--jb-shadow-pop/.test(m[2])) continue;
        const sels = m[1].split(",").map((s) => s.replace(/\s+/g, " ").trim().replace(/:focus-visible$/, ""));
        for (const s of sels) {
          if (!POP_ALLOWED.has(`${file} ${s}`)) offenders.push(`${file} ${s}`);
        }
      }
    }
    assert.deepEqual(offenders, [], "secondaries, cards, tabs and icon buttons must not pop");
  });

  it("selected cards change fill, not shadow weight", () => {
    assertConsumes("fit-profile.css", ".fp-template-card[data-selected=\"true\"]", [REST, /background:\s*var\(--jb-mint-soft\)/]);
    assertConsumes("css/oneflow.css", ".oneflow-ai .oneflow-ai__card[data-selected=\"true\"]", [REST]);
  });

  it("tabs and icon buttons carry the edge with no offset shadow", () => {
    assertConsumes("css/profile-voice.css", ".oneflow-voice .oneflow-voice__tab[aria-selected=\"true\"]", [/border-color:\s*var\(--jb-edge\)/, /box-shadow:\s*none/]);
    assertConsumes("css/profile-identity.css", ".jb-details .jb-details__remove", [EDGE, /box-shadow:\s*none/]);
  });
});

describe("paint-O: the one bean, and .jb-empty for the empty state", () => {
  it("the login gate shows the curious <jb-bean>, with the live wordmark", () => {
    const html = read("index.html");
    const gate = html.slice(html.indexOf('id="sheetAccessGateScreen"'), html.indexOf('id="sheetAccessGateFoot"'));
    assert.match(gate, /<jb-bean[^>]*class="login-gate__logo login-gate__logo--mascot"[^>]*mood="curious"/s);
    assert.doesNotMatch(gate, /jobbored-mascot-thinking/);
    assert.match(gate, /login-gate__wordmark-job">Job</);
    assert.match(gate, /login-gate__wordmark-bored">Bored</);
  });

  it("the celebration shows the proud <jb-bean>", () => {
    const html = read("index.html");
    const cel = html.slice(html.indexOf('id="onboardingCelebration"'), html.indexOf('id="onboardingCelebrationTitle"'));
    assert.match(cel, /<jb-bean[^>]*class="onboarding-celebration__mascot"[^>]*mood="proud"/s);
    assert.doesNotMatch(cel, /pose-07-celebrating/);
  });

  it("the setup wizards pass the F0 bean SVG as their mascot URL", () => {
    for (const f of ["discovery-wizard-ui.js", "go-live-wizard-ui.js"]) {
      const src = read(f);
      assert.match(src, /mascotSrc:\s*"assets\/brand\/bean-curious\.svg"/, `${f} mascot`);
      assert.doesNotMatch(src, /04-mascot-poses/, `${f} still points at a raster pose`);
    }
  });

  it("the demo board, when the sample cannot load, renders .jb-empty with the sleepy bean", async () => {
    const env = loadDemoBoard({
      fetchImpl: async () => ({ ok: false, status: 404, async json() { return null; } }),
    });
    const root = await env.board.mount();
    const empty = root.querySelector(".jb-empty");
    assert.ok(empty, "the bare frame renders a .jb-empty");
    const bean = empty.children.find((c) => String(c.tagName).toLowerCase() === "jb-bean");
    assert.ok(bean, "the empty state carries a <jb-bean>");
    assert.equal(bean.getAttribute("mood"), "sleepy");
    assert.ok(empty.querySelector(".jb-empty__title"), "it has a title");
    assert.ok(empty.querySelector(".jb-empty__body"), "it names the next step");
    assert.ok(root.querySelector(".oneflow-demo__ask"), "the ask (the next step) is still there");
  });

  it("the demo board's mark is the bean, not a CSS-drawn tile", async () => {
    const env = loadDemoBoard();
    const root = await env.board.mount();
    const mark = root.querySelector(".oneflow-demo__wordmark-mark");
    assert.ok(mark, "the wordmark keeps its mark span");
    assert.ok(
      mark.children.some((c) => String(c.tagName).toLowerCase() === "jb-bean"),
      "the mark holds a <jb-bean>",
    );
  });
});
