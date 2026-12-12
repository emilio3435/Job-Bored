/**
 * PAINT lane P — the pipeline board and cards in Fresh ink.
 *
 * Pins: zero colour literals in the board's sheets; the card, the toolbar
 * button, the URL dialog and the search field on the §2.3 recipe; columns as
 * hairline groups; Paper and Night contrast for the fills this lane paints;
 * every empty, loading and error state on .jb-empty with a bean; the "+N"
 * chip reachable by keyboard and touch (#181 follow-up 1); the list view's
 * star and pencil on one measured spacing (#181 follow-up 2); the density
 * choice; the stage stamp.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { findColorLiterals } from "../tools/lint-tokens.mjs";
import { createBoardEnv } from "./holes-board-dom.mjs";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (f) => readFileSync(join(repoRoot, f), "utf8");
const pipelineCss = read("pipeline.css");
const recruiterCss = read("recruiter-strip.css");
const pipelineJs = read("pipeline.js");
const densityJs = read("jb-density.js");
const tokensCss = read("tokens-v2.css");

const R = 'body.jb-v2 [data-region="pipeline"]';

/** Every declaration block whose selector is exactly `selector` (comments
 *  dropped, at any @media depth), joined. */
function ruleBody(css, selector) {
  const clean = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const bodies = [];
  for (const m of clean.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (m[1].trim() === selector) bodies.push(m[2]);
  }
  assert.ok(bodies.length, `stylesheet should declare ${selector}`);
  return bodies.join("\n");
}

/* ---------- token resolver for contrast ---------- */
function block(src, opener) {
  const i = src.indexOf(opener);
  assert.ok(i >= 0, opener);
  const start = src.indexOf("{", i);
  let depth = 0;
  for (let j = start; j < src.length; j++) {
    if (src[j] === "{") depth++;
    else if (src[j] === "}" && --depth === 0) return src.slice(start + 1, j);
  }
  return "";
}
function decls(body) {
  const out = {};
  for (const m of body.matchAll(/(--jb-[a-z0-9-]+)\s*:\s*([^;]+);/g)) out[m[1]] = m[2].trim();
  return out;
}
const paperTokens = decls(block(tokensCss, ":root {"));
const nightTokens = { ...paperTokens, ...decls(block(tokensCss, ':root[data-theme="night"]')) };
function resolve(tokens, name, seen = 0) {
  const v = tokens[name];
  assert.ok(v, `token ${name} is defined`);
  const ref = /^var\((--jb-[a-z0-9-]+)\)$/.exec(v);
  if (ref && seen < 10) return resolve(tokens, ref[1], seen + 1);
  assert.match(v, /^#[0-9a-f]{6}$/i, `${name} resolves to a hex (got ${v})`);
  return v;
}
function lum(hex) {
  const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((x) => (x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4));
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
}
function contrast(a, b) {
  const [l1, l2] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (l1 + 0.05) / (l2 + 0.05);
}

/* ---------- board mount (same harness as pipeline-card-scan) ---------- */
const STAGE_KEYS = ["new", "researching", "applied", "phone-screen", "interviewing", "offer", "rejected", "passed", "expired"];
function viewModelFrom(jobs) {
  const byStage = Object.fromEntries(STAGE_KEYS.map((k) => [k, []]));
  jobs.forEach((j, i) => {
    byStage[j.stage].push({ jobKey: String(i), role: j.title, company: j.company, fitScore: j.fit ?? null, index: i });
  });
  return { stages: STAGE_KEYS.map((key) => ({ key, label: key, cards: byStage[key] })), untriaged: byStage.new.slice(), empty: jobs.length === 0 };
}
function mountBoard(jobs, { density = false } = {}) {
  const env = createBoardEnv({ html: '<section data-region="pipeline"></section>' });
  const w = env.window;
  w.JobBoredDawn = { data: { getPipelineViewModel: () => viewModelFrom(jobs) } };
  w.JobBored = { getPipelineJobs: () => jobs };
  if (density) vm.runInNewContext(densityJs, w, { filename: "jb-density.js" });
  vm.runInNewContext(pipelineJs, w, { filename: "pipeline.js" });
  env.flush();
  return { env, w, region: env.document.querySelector('[data-region="pipeline"]') };
}
const DISCOVERED = { stage: "new", title: "Senior Performance Marketing Manager", company: "Northwind", source: "Ashby", tags: "Performance, Paid Media, FullTime", fit: 8 };

describe("PAINT P · colour literals", () => {
  for (const [file, css] of [["pipeline.css", pipelineCss], ["recruiter-strip.css", recruiterCss]]) {
    it(`${file} has zero colour literals`, () => {
      assert.deepEqual(findColorLiterals(css, file).map((f) => `${f.line}: ${f.raw}`), []);
    });
  }
  it("no fill in pipeline.css carries --jb-ink-inverse text (it flips to dark-on-dark in Night)", () => {
    assert.doesNotMatch(pipelineCss, /--jb-ink-inverse/);
  });
  it("navy is never a fill; fills use the action pair", () => {
    assert.doesNotMatch(pipelineCss, /background:\s*var\(--jb-navy\)/);
  });
});

describe("PAINT P · Fresh ink recipe (SPEC §2.3)", () => {
  it("a sticker card wears the ink edge and the rest shadow", () => {
    const body = ruleBody(pipelineCss, `${R} .pipe-sticker`);
    assert.match(body, /border:\s*var\(--jb-edge-w\) solid var\(--jb-edge\)/);
    assert.match(body, /box-shadow:[^;]*var\(--jb-shadow-rest\)/);
  });
  it("a card lifts on hover and presses on click", () => {
    const hover = ruleBody(pipelineCss, `${R} .pipe-sticker:hover`);
    assert.match(hover, /var\(--jb-shadow-lift\)/);
    assert.match(hover, /translate\(calc\(var\(--jb-press-shift\) \* -1\)/);
    const active = ruleBody(pipelineCss, `${R} .pipe-sticker:active`);
    assert.match(active, /var\(--jb-shadow-pressed\)/);
  });
  it("the stage colour rides a thin rail on the card, not a tint", () => {
    const body = ruleBody(pipelineCss, `${R} .pipe-sticker`);
    assert.match(body, /var\(--pipe-card-rail\)/);
    assert.match(pipelineCss, /--pipe-card-rail:\s*inset 3px 0 0 var\(--pipe-stage\)/);
  });
  it("columns are hairline groups on the desk, not edged boxes (edge budget)", () => {
    const body = ruleBody(pipelineCss, `${R} .pipe-col`);
    assert.match(body, /border:\s*1px solid var\(--jb-line\)/);
    assert.match(body, /background:\s*var\(--jb-paper-2\)/);
    assert.doesNotMatch(body, /--jb-edge\b|--jb-shadow-/);
  });
  it("the toolbar's main button is the action pair with the pop shadow", () => {
    const body = ruleBody(pipelineCss, `${R} .pipe-tool__btn`);
    assert.match(body, /background:\s*var\(--jb-action\)/);
    assert.match(body, /color:\s*var\(--jb-on-action\)/);
    assert.match(body, /border:\s*var\(--jb-edge-w\) solid var\(--jb-edge\)/);
    assert.match(body, /box-shadow:\s*var\(--jb-shadow-pop\)/);
  });
  it("the URL dialog's confirm is the action pair; its panel floats", () => {
    const primary = ruleBody(pipelineCss, `${R} .pipe-url-modal__primary`);
    assert.match(primary, /background:\s*var\(--jb-action\)/);
    assert.match(primary, /color:\s*var\(--jb-on-action\)/);
    const panel = ruleBody(pipelineCss, `${R} .pipe-url-modal__panel`);
    assert.match(panel, /border:\s*var\(--jb-edge-w\) solid var\(--jb-edge\)/);
    assert.match(panel, /box-shadow:\s*var\(--jb-shadow-float\)/);
  });
  it("the search field is an inked well", () => {
    const body = ruleBody(pipelineCss, `${R} .pipe-tool__search-input`);
    assert.match(body, /border:\s*var\(--jb-edge-w\) solid var\(--jb-edge\)/);
    assert.match(body, /background:\s*var\(--jb-paper-2\)/);
    assert.match(body, /box-shadow:\s*var\(--jb-shadow-inset\)/);
  });
  it("the recruiter strip inside a card is a hairline group, not a second edged card", () => {
    const body = ruleBody(recruiterCss, ".jb-recruiter-strip");
    assert.match(body, /border:\s*1px solid var\(--jb-line\)/);
    assert.doesNotMatch(body, /box-shadow/);
  });
  it("reduced motion drops the card's movement and keeps the shadow change", () => {
    assert.match(pipelineCss, /@media \(prefers-reduced-motion: reduce\) \{[^@]*\.pipe-sticker:hover,[^@]*transform: none;/);
  });
});

describe("PAINT P · polish: the pop shadow is for the one main action", () => {
  const quiet = [
    `${R} .pipe-tool__chip`,
    `${R} .pipe-col__toggle`,
    `${R} .pipe-closed .pipe-col--closed[data-stage] .pipe-closed__chip`,
  ];
  for (const sel of quiet) {
    it(`${sel.replace(R, "").trim()} wears the ink edge with no offset shadow at rest`, () => {
      const body = ruleBody(pipelineCss, sel);
      assert.match(body, /border:\s*var\(--jb-edge-w\) solid var\(--jb-edge\)/);
      assert.match(body, /box-shadow:\s*none/);
      assert.doesNotMatch(body, /--jb-shadow-pop/);
    });
  }
  it("the column count is inked, without a shadow", () => {
    const body = ruleBody(pipelineCss, `${R} .pipe-col__count`);
    assert.match(body, /border:\s*var\(--jb-edge-w\) solid var\(--jb-edge\)/);
    assert.doesNotMatch(body, /box-shadow/);
  });
  it("only + Add job from URL keeps the pop shadow in the toolbar", () => {
    assert.match(ruleBody(pipelineCss, `${R} .pipe-tool__btn`), /box-shadow:\s*var\(--jb-shadow-pop\)/);
    const pops = [...pipelineCss.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/([^{}]+)\{([^{}]*--jb-shadow-pop[^{}]*)\}/g)]
      .map((m) => m[1].trim())
      .filter((s) => /pipe-tool__chip|pipe-col__toggle|pipe-closed__chip|pipe-col__count/.test(s) && !/focus-visible/.test(s));
    assert.deepEqual(pops, []);
  });
  it("a flag straddling the card top has room inside the scrolling column", () => {
    const body = ruleBody(pipelineCss, `${R} .pipe-col__body`);
    assert.match(body, /padding-block-start:\s*10px/);
  });
});

describe("PAINT P · Paper and Night contrast for the fills this lane paints", () => {
  const pairs = [
    ["pressed sort chip", "--jb-mint", "--jb-on-accent", `${R} .pipe-tool__chip[aria-pressed="true"]`],
    ["toolbar button", "--jb-action", "--jb-on-action", `${R} .pipe-tool__btn`],
    ["reply flag", "--jb-ok-tint", "--jb-ok", `${R} .pipe-sticker__flag[data-flag="reply"]`],
    ["stale flag", "--jb-err-tint", "--jb-err", `${R} .pipe-sticker__flag[data-flag="stale"]`],
    ["scheduled flag", "--jb-violet-soft", "--jb-violet-ink", `${R} .pipe-sticker__flag[data-flag="scheduled"]`],
    ["prep flag", "--jb-amber-soft", "--jb-amber-ink", `${R} .pipe-sticker__flag[data-flag="prep"]`],
    ["offer flag", "--jb-mint", "--jb-on-accent", `${R} .pipe-sticker__flag[data-flag="offer"]`],
    ["doc badge", "--jb-mint-soft", "--jb-accent-ink", `${R} .pipe-sticker__doc-badge`],
    ["doc badge, repair", "--jb-amber-soft", "--jb-amber-ink", `${R} .pipe-sticker__doc-badge[data-state="repair"]`],
    ["company line", "--jb-paper", "--jb-accent-ink", `${R} .pipe-sticker__co`],
  ];
  for (const [name, bg, fg, selector] of pairs) {
    it(`${name}: ${fg} on ${bg} passes 4.5:1 in Paper and Night`, () => {
      const body = ruleBody(pipelineCss, selector);
      if (bg !== "--jb-paper") assert.match(body, new RegExp(`background:\\s*var\\(${bg}\\)`));
      assert.match(body, new RegExp(`(^|[^-])color:\\s*var\\(${fg}\\)`, "m"));
      for (const [theme, tokens] of [["paper", paperTokens], ["night", nightTokens]]) {
        const ratio = contrast(resolve(tokens, bg), resolve(tokens, fg));
        assert.ok(ratio >= 4.5, `${theme}: ${ratio.toFixed(2)}:1`);
      }
    });
  }
});

describe("PAINT P · empty, loading and error states use .jb-empty with a bean", () => {
  it("each empty column shows a sleepy bean and its one-line next step", () => {
    const { region } = mountBoard([]);
    const empties = region.querySelectorAll(".pipe-col__empty");
    assert.ok(empties.length >= 6);
    for (const el of empties) {
      assert.ok(el.classList.contains("jb-empty"), "the column hint is a .jb-empty");
      const bean = el.querySelector("jb-bean");
      assert.ok(bean, "it carries a bean");
      assert.equal(bean.getAttribute("mood"), "sleepy");
      assert.ok(el.querySelector(".jb-empty__body").textContent.trim().length > 0);
    }
  });
  it("loading is a sleepy bean; a failed load is a curious bean naming the fix", () => {
    const { env, region } = mountBoard([]);
    env.fire(env.document, "jb:data:loading", { detail: { generation: 1 } });
    env.flush();
    let status = region.querySelector("[data-pipeline-status]");
    assert.ok(status.classList.contains("jb-empty"));
    assert.equal(status.querySelector("jb-bean").getAttribute("mood"), "sleepy");
    assert.match(status.textContent, /Loading your pipeline/);
    env.fire(env.document, "jb:data:failed", { detail: { generation: 2 } });
    env.flush();
    status = region.querySelector("[data-pipeline-status]");
    assert.equal(status.querySelector("jb-bean").getAttribute("mood"), "curious");
    assert.match(status.textContent, /retry from the banner above/);
  });
});

describe("PAINT P · #181 follow-up 1: the +N chip opens by keyboard and touch", () => {
  function setup() {
    const board = mountBoard([DISCOVERED]);
    const more = board.region.querySelector(".pipe-sticker__chip-more");
    return { ...board, more };
  }
  it("is focusable and announces a collapsed popup", () => {
    const { more } = setup();
    assert.equal(more.getAttribute("role"), "button");
    assert.equal(more.getAttribute("tabindex"), "0");
    assert.equal(more.getAttribute("aria-expanded"), "false");
  });
  it("opens on tap, lists what it hid, and does not open the dossier", () => {
    const { env, region, more, w } = setup();
    let opened = 0;
    w.JobBoredFlowing = { openRole: { set: () => opened++ } };
    env.fire(more, "pointerdown", { props: { button: 0, pointerId: 1 } });
    env.fire(more, "pointerup", { props: { button: 0, pointerId: 1 } });
    more.click();
    env.flush(200);
    assert.equal(more.getAttribute("aria-expanded"), "true");
    const pop = region.querySelector(".pipe-sticker__chip-pop");
    assert.ok(pop && !pop.hidden, "the popover shows");
    assert.match(pop.textContent, /FullTime/);
    assert.equal(more.getAttribute("aria-controls"), pop.getAttribute("id"));
    assert.equal(opened, 0, "the dossier stays shut");
    assert.equal(w.location.hash, "");
  });
  it("opens on Enter, closes on Escape and returns focus to the chip", () => {
    const { env, region, more } = setup();
    more.focus();
    env.fire(more, "keydown", { props: { key: "Enter" } });
    assert.equal(more.getAttribute("aria-expanded"), "true");
    env.fire(more, "keydown", { props: { key: "Escape" } });
    assert.equal(more.getAttribute("aria-expanded"), "false");
    const pop = region.querySelector(".pipe-sticker__chip-pop");
    assert.ok(!pop || pop.hidden);
    assert.equal(env.document.activeElement, more);
  });
  it("closes on an outside tap", () => {
    const { env, more } = setup();
    more.click();
    env.fire(env.document.body, "pointerdown", { props: { button: 0 } });
    assert.equal(more.getAttribute("aria-expanded"), "false");
  });
});

describe("PAINT P · #181 follow-up 2: list-view tools sit on one measured spacing", () => {
  it("on a fine pointer the list's star, pencil and Move share one size and step", () => {
    const vars = ruleBody(pipelineCss, `${R}[data-view="list"] .pipe-sticker`);
    assert.match(vars, /--pipe-tool-size:\s*44px/);
    assert.match(vars, /--pipe-tool-gap:\s*4px/);
    const star = ruleBody(pipelineCss, `${R}[data-view="list"] .pipe-sticker:not([data-selected="true"]) .pipe-sticker__favorite`);
    assert.match(star, /width:\s*var\(--pipe-tool-size\)/);
    const pencil = ruleBody(pipelineCss, `${R}[data-view="list"] .pipe-sticker:not([data-selected="true"]) .pipe-sticker__edit`);
    assert.match(pencil, /width:\s*var\(--pipe-tool-size\)/);
    assert.match(pencil, /right:\s*calc\(8px \+ var\(--pipe-tool-size\) \+ var\(--pipe-tool-gap\)\)/);
  });
});

describe("PAINT P · density", () => {
  it("mounts one quiet icon toggle ('Compact cards') into the host, defaults to roomy and persists", () => {
    const { env, w, region } = mountBoard([DISCOVERED], { density: true });
    const host = region.querySelector('[data-jb-host="density"]');
    const buttons = host.querySelectorAll("button");
    assert.equal(buttons.length, 1, "a single toggle, not a segmented pair");
    const toggle = buttons[0];
    assert.equal(toggle.getAttribute("aria-label"), "Compact cards");
    assert.equal(toggle.getAttribute("title"), "Compact cards");
    assert.ok(toggle.querySelector("svg"), "an icon");
    assert.equal(toggle.textContent.trim(), "", "no text label");
    assert.equal(region.getAttribute("data-density"), "roomy");
    assert.equal(toggle.getAttribute("aria-pressed"), "false");
    toggle.click();
    env.flush();
    assert.equal(region.getAttribute("data-density"), "compact");
    assert.equal(toggle.getAttribute("aria-pressed"), "true");
    assert.equal(w.localStorage.getItem("jb-board-density"), "compact");
    toggle.click();
    assert.equal(region.getAttribute("data-density"), "roomy");
    assert.equal(w.localStorage.getItem("jb-board-density"), "roomy");
  });

  it("the density host sits immediately before the Board / List group", () => {
    const { region } = mountBoard([DISCOVERED], { density: true });
    const host = region.querySelector('[data-jb-host="density"]');
    const kids = host.parentNode.children;
    assert.equal(kids[kids.indexOf(host) + 1].getAttribute("class"), "pipe-tool__view");
  });
  it("reads a stored choice on load", () => {
    const env = createBoardEnv({ html: '<section data-region="pipeline"></section>' });
    env.window.localStorage.setItem("jb-board-density", "compact");
    env.window.JobBoredDawn = { data: { getPipelineViewModel: () => viewModelFrom([]) } };
    env.window.JobBored = { getPipelineJobs: () => [] };
    vm.runInNewContext(pipelineJs, env.window, { filename: "pipeline.js" });
    vm.runInNewContext(densityJs, env.window, { filename: "jb-density.js" });
    env.flush();
    assert.equal(env.document.querySelector('[data-region="pipeline"]').getAttribute("data-density"), "compact");
  });
  it("compact changes card padding and gaps", () => {
    assert.match(pipelineCss, /\[data-region="pipeline"\]\[data-density="compact"\] \.pipe-sticker[^{]*\{[^}]*padding/);
    assert.match(pipelineCss, /\[data-region="pipeline"\]\[data-density="compact"\] \.pipe-col__body[^{]*\{[^}]*gap/);
  });
});

describe("PAINT P · stage stamp", () => {
  it("a card that changed stage lands with a stamp that clears itself", () => {
    const jobs = [{ stage: "researching", title: "Design Systems Lead", company: "Meridian", fit: 9 }];
    const { env, region } = mountBoard(jobs);
    jobs[0].stage = "applied";
    env.fire(env.document, "jb:write:succeeded", { detail: { kind: "pipeline:move", jobKey: "0", fromStage: "researching", toStage: "applied" } });
    env.flush();
    const card = region.querySelector('.pipe-sticker[data-stable-key="0"]');
    assert.equal(card.getAttribute("data-stage"), "applied");
    assert.equal(card.getAttribute("data-stage-stamp"), "true");
    env.flush(1000);
    assert.equal(card.getAttribute("data-stage-stamp"), null);
  });
  it("the stamp is a scale and a ring in the stage colour, and reduced motion gets none", () => {
    assert.match(pipelineCss, /@keyframes pipe-stage-stamp \{[^@]*scale\([^@]*var\(--pipe-stage\)/);
    assert.match(pipelineCss, /\.pipe-sticker\[data-stage-stamp="true"\] \{[^}]*animation: pipe-stage-stamp/);
    assert.match(pipelineCss, /@media \(prefers-reduced-motion: reduce\) \{[^@]*\.pipe-sticker\[data-stage-stamp="true"\][^@]*animation: none/);
  });
});
