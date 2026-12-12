/* ============================================================
   paint-F0.test.mjs — PAINT lane F0 (docs/programs/paint-20261211)
   ------------------------------------------------------------
   The shared substrate every other paint lane builds on:
     - Fresh ink tokens in Paper and Night shift, proved by WCAG
       ratios computed from tokens-v2.css itself (both themes);
     - the navy foreground / fill split and the dark --jb-on-accent;
     - JobBoredTheme (jb-theme.js) persists and announces;
     - <jb-bean> (jb-bean.js) draws four moods;
     - every pre-wired stub is linked from index.html and parses;
     - the five SPEC §3.4 hosts exist and survive a re-render.
   No jsdom in this repo: classic scripts run in node:vm against
   small fakes, and the CSS cascade is resolved from the token file.
   ============================================================ */
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";
import vm from "node:vm";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(repoRoot, rel), "utf8");
const stripComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, "");

/* ---------------- token cascade ---------------- */

function block(css, selector) {
  const src = stripComments(css);
  const at = src.indexOf(selector + " {");
  assert.notEqual(at, -1, selector + " block missing from tokens-v2.css");
  let depth = 0;
  const open = src.indexOf("{", at);
  for (let i = open; i < src.length; i++) {
    if (src[i] === "{") depth++;
    else if (src[i] === "}") {
      depth--;
      if (depth === 0) return src.slice(open + 1, i);
    }
  }
  throw new Error("unbalanced " + selector);
}

function decls(body) {
  const out = {};
  for (const m of body.matchAll(/(--[a-z0-9-]+|color-scheme)\s*:\s*([^;]+);/gi)) out[m[1]] = m[2].trim();
  return out;
}

const tokensCss = read("tokens-v2.css");
const PAPER = decls(block(tokensCss, ":root"));
const NIGHT_SELECTOR = ':root[data-theme="night"]';
const HAS_NIGHT = stripComments(tokensCss).includes(NIGHT_SELECTOR + " {");
const NIGHT_ONLY = HAS_NIGHT ? decls(block(tokensCss, NIGHT_SELECTOR)) : {};
const NIGHT = { ...PAPER, ...NIGHT_ONLY };
const THEMES = { paper: PAPER, night: NIGHT };

/** Resolve a custom property the way the browser does for :root. */
function resolve(theme, name, seen = new Set()) {
  assert.ok(!seen.has(name), "var() cycle at " + name);
  seen.add(name);
  const raw = theme[name];
  assert.ok(raw != null, name + " is not defined");
  return raw.replace(/var\(\s*(--[a-z0-9-]+)\s*(?:,\s*([^)]+))?\)/gi, (_, n, fb) =>
    theme[n] != null ? resolve(theme, n, new Set(seen)) : String(fb || "").trim(),
  );
}

function rgb(value) {
  const v = value.trim();
  const hex = /^#([0-9a-f]{6})$/i.exec(v);
  assert.ok(hex, "expected an opaque hex colour, got " + v);
  return [0, 2, 4].map((i) => parseInt(hex[1].slice(i, i + 2), 16));
}

function luminance([r, g, b]) {
  const f = (c) => {
    c /= 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
}

function ratio(theme, fg, bg) {
  const a = luminance(rgb(resolve(THEMES[theme], fg)));
  const b = luminance(rgb(resolve(THEMES[theme], bg)));
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

const PAIRS = [];
for (const ink of ["--jb-ink", "--jb-ink-2", "--jb-ink-3"]) {
  for (const ground of ["--jb-paper", "--jb-paper-2", "--jb-paper-3"]) PAIRS.push([ink, ground, 4.5]);
}
PAIRS.push(["--jb-on-action", "--jb-action", 4.5]);
PAIRS.push(["--jb-on-accent", "--jb-mint", 4.5]);
for (const tone of ["ok", "warn", "err", "info"]) PAIRS.push(["--jb-" + tone, "--jb-" + tone + "-tint", 4.5]);
PAIRS.push(["--jb-edge", "--jb-paper", 3]);

describe("PAINT F0 · contrast computed from tokens-v2.css", () => {
  for (const theme of ["paper", "night"]) {
    for (const [fg, bg, min] of PAIRS) {
      it(theme + ": " + fg + " on " + bg + " ≥ " + min + ":1", () => {
        if (theme === "night") assert.ok(HAS_NIGHT, "no Night shift block to measure");
        const r = ratio(theme, fg, bg);
        assert.ok(r >= min, theme + " " + fg + " on " + bg + " is " + r.toFixed(2) + ":1");
      });
    }
  }
});

describe("PAINT F0 · Fresh ink palette and Night shift", () => {
  it("defines a Night shift block", () => {
    assert.ok(HAS_NIGHT, NIGHT_SELECTOR + " block missing from tokens-v2.css");
  });

  it("Paper holds the SPEC §2.2 values", () => {
    const want = {
      "--jb-paper": "#FFFDF6", "--jb-paper-2": "#F8F3E6", "--jb-paper-3": "#EFE8D6",
      "--jb-line": "#D6CDB8", "--jb-line-soft": "#E8E1CF", "--jb-ink": "#10242E",
      "--jb-ink-2": "#3A5566", "--jb-ink-3": "#546C7C", "--jb-navy": "#003851",
      "--jb-mint": "#59CB89", "--jb-mint-hover": "#4CC07E", "--jb-mint-soft": "#DDF4E6",
      "--jb-green-ink": "#1B6E48", "--jb-amber": "#EF8F26", "--jb-amber-soft": "#FCE7C8",
      "--jb-amber-ink": "#8F4F05", "--jb-violet": "#6D3BE0", "--jb-violet-soft": "#EAE2FB",
      "--jb-edge": "#003851",
    };
    for (const [k, v] of Object.entries(want)) assert.equal(resolve(PAPER, k).toUpperCase(), v, k);
    assert.equal(PAPER["--jb-shade"], "0, 56, 81");
  });

  it("data-theme=night changes the resolved --jb-paper (and the rest of the ground)", () => {
    assert.equal(resolve(PAPER, "--jb-paper"), "#FFFDF6");
    assert.equal(resolve(NIGHT, "--jb-paper"), "#0E2A38");
    assert.equal(resolve(NIGHT, "--jb-paper-2"), "#0A212D");
    assert.equal(resolve(NIGHT, "--jb-ink"), "#F6F1E2");
  });

  it("sets color-scheme per theme", () => {
    assert.equal(PAPER["color-scheme"], "light");
    assert.equal(NIGHT_ONLY["color-scheme"], "dark");
  });

  it("Night only changes values, never introduces a name Paper lacks", () => {
    const missing = Object.keys(NIGHT_ONLY).filter((k) => k.startsWith("--") && !(k in PAPER));
    assert.deepEqual(missing, []);
  });

  it("--jb-on-accent is the dark primitive #06283A in both themes, not an alias of navy", () => {
    assert.equal(PAPER["--jb-on-accent"], "#06283A");
    assert.equal(resolve(NIGHT, "--jb-on-accent"), "#06283A");
  });

  it("separates navy's two jobs: --jb-navy is foreground and flips; fills go through --jb-action", () => {
    assert.equal(resolve(PAPER, "--jb-navy"), "#003851");
    assert.equal(resolve(NIGHT, "--jb-navy"), "#F6F1E2");
    assert.equal(resolve(PAPER, "--jb-action"), "#003851");
    assert.equal(resolve(NIGHT, "--jb-action"), "#59CB89");
    assert.equal(resolve(NIGHT, "--jb-on-action"), "#06283A");
    assert.equal(PAPER["--jb-navy-fill"], "var(--jb-action)");
    assert.doesNotMatch(PAPER["--jb-action"], /--jb-navy\b/);
  });

  it("status, stage and fit tokens all resolve to a colour in Night", () => {
    const names = Object.keys(PAPER).filter((k) => /^--jb-(ok|warn|err|info|stage|fit)(-|$)/.test(k));
    assert.ok(names.length >= 20);
    for (const k of names) assert.match(resolve(NIGHT, k), /^(#|rgba?\()/i, k);
    for (const k of ["--jb-ok", "--jb-warn", "--jb-err", "--jb-stage-new", "--jb-stage-phone", "--jb-fit-mid"]) {
      assert.ok(k in NIGHT_ONLY, k + " needs a Night value");
    }
  });

  it("makes the dossier primitives aliases of the main palette", () => {
    const dossier = Object.keys(PAPER).filter((k) => /^--jb-(dossier-|parchment|workshop-|crimson)/.test(k));
    assert.ok(dossier.length >= 14);
    for (const k of dossier) assert.match(PAPER[k], /^var\(--jb-/, k + " should alias the main palette");
  });

  it("defines the SPEC §2.3 edge tokens and re-points the legacy shadows", () => {
    assert.equal(PAPER["--jb-edge-w"], "1.5px");
    assert.equal(PAPER["--jb-radius-sm"], "8px");
    assert.equal(PAPER["--jb-radius-md"], "12px");
    assert.equal(PAPER["--jb-radius-lg"], "18px");
    assert.equal(PAPER["--jb-press-shift"], "2px");
    for (const k of ["rest", "pop", "lift", "pressed", "float"]) assert.ok(PAPER["--jb-shadow-" + k], k);
    for (const k of ["pencil", "sticker", "card", "sm", "md"]) assert.equal(PAPER["--jb-shadow-" + k], "var(--jb-shadow-rest)", k);
    for (const k of ["lg", "hover", "soft", "strong", "drawer"]) assert.equal(PAPER["--jb-shadow-" + k], "var(--jb-shadow-float)", k);
  });
});

/* ---------------- JobBoredTheme ---------------- */

function fakeDom({ dark = false, reduce = false } = {}) {
  const attrs = new Map();
  const classes = new Set();
  const listeners = {};
  const store = new Map();
  const events = [];
  const html = {
    setAttribute: (k, v) => attrs.set(k, String(v)),
    removeAttribute: (k) => attrs.delete(k),
    getAttribute: (k) => (attrs.has(k) ? attrs.get(k) : null),
    classList: { add: (c) => classes.add(c), remove: (c) => classes.delete(c), contains: (c) => classes.has(c) },
  };
  const document = {
    documentElement: html,
    addEventListener: (t, fn) => (listeners[t] = listeners[t] || []).push(fn),
    removeEventListener: () => {},
    dispatchEvent: (e) => {
      events.push(e);
      (listeners[e.type] || []).forEach((fn) => fn(e));
      return true;
    },
    createElement: () => ({}),
  };
  class CustomEvent {
    constructor(type, init) {
      this.type = type;
      this.detail = init && init.detail;
    }
  }
  const defined = {};
  const window = {
    document,
    CustomEvent,
    localStorage: {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: (k) => store.delete(k),
    },
    matchMedia: (q) => ({
      matches: q.includes("dark") ? dark : q.includes("reduced-motion") ? reduce : false,
      addEventListener: () => {},
    }),
    addEventListener: () => {},
    setTimeout: () => 1,
    clearTimeout: () => {},
    HTMLElement: class {},
    customElements: { get: (n) => defined[n], define: (n, c) => (defined[n] = c) },
  };
  window.window = window;
  return { window, html, attrs, classes, store, events, defined };
}

function load(rel, dom) {
  vm.runInNewContext(read(rel), dom.window, { filename: rel });
  return dom.window;
}

describe("PAINT F0 · JobBoredTheme (jb-theme.js)", () => {
  it("set() persists the choice, applies data-theme and dispatches jb:themechange", () => {
    const dom = fakeDom();
    const w = load("jb-theme.js", dom);
    // STEP B: nothing stored follows the system (light here), not Paper.
    assert.equal(w.JobBoredTheme.get(), "system");
    assert.equal(w.JobBoredTheme.resolved(), "paper");

    w.JobBoredTheme.set("night");
    assert.equal(dom.store.get("jb-theme"), "night");
    assert.equal(dom.attrs.get("data-theme"), "night");
    const last = dom.events.at(-1);
    assert.equal(last.type, "jb:themechange");
    assert.equal(last.detail.theme, "night");
    assert.equal(last.detail.resolved, "night");

    w.JobBoredTheme.set("paper");
    assert.equal(dom.store.get("jb-theme"), "paper");
    assert.equal(dom.attrs.has("data-theme"), false, "Paper is the attribute's absence");
    assert.equal(dom.events.at(-1).detail.resolved, "paper");
  });

  it("'system' follows prefers-color-scheme and unknown values fall back to paper", () => {
    const dom = fakeDom({ dark: true });
    const w = load("jb-theme.js", dom);
    w.JobBoredTheme.set("system");
    assert.equal(w.JobBoredTheme.get(), "system");
    assert.equal(w.JobBoredTheme.resolved(), "night");
    assert.equal(dom.attrs.get("data-theme"), "night");
    assert.equal(w.JobBoredTheme.set("sepia"), "paper");
  });

  it("applies the stored theme on load and defines <jb-theme-switch>", () => {
    const dom = fakeDom();
    dom.store.set("jb-theme", "night");
    load("jb-theme.js", dom);
    assert.equal(dom.attrs.get("data-theme"), "night");
    assert.ok(dom.defined["jb-theme-switch"], "jb-theme-switch is not defined");
  });

  it("cross-fades only when motion is allowed", () => {
    const calm = fakeDom({ reduce: true });
    load("jb-theme.js", calm).JobBoredTheme.set("night");
    assert.equal(calm.classes.has("jb-theme-fading"), false);
    const moving = fakeDom();
    load("jb-theme.js", moving).JobBoredTheme.set("night");
    assert.equal(moving.classes.has("jb-theme-fading"), true);
  });

  for (const page of ["index.html", "privacy.html", "terms.html"]) {
    it(page + " applies the stored theme before its first stylesheet", () => {
      const html = read(page);
      const firstSheet = html.indexOf('rel="stylesheet"');
      const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].filter((m) => m[1].includes('"jb-theme"'));
      assert.equal(scripts.length, 1, page + " needs one pre-paint snippet");
      assert.ok(scripts[0].index < firstSheet, "pre-paint must run before the first stylesheet");
      for (const [stored, dark, want] of [["night", false, "night"], ["system", true, "night"], ["system", false, null], [null, true, "night"], [null, false, null]]) {
        const dom = fakeDom({ dark });
        if (stored) dom.store.set("jb-theme", stored);
        vm.runInNewContext(scripts[0][1], { ...dom.window, window: dom.window, localStorage: dom.window.localStorage, document: dom.window.document });
        assert.equal(dom.attrs.get("data-theme") || null, want, page + " stored=" + stored + " dark=" + dark);
      }
      assert.match(html, /<script src="jb-theme\.js" defer><\/script>/);
      assert.match(html, /<script src="jb-bean\.js" defer><\/script>/);
    });
  }
});

/* ---------------- <jb-bean> ---------------- */

describe("PAINT F0 · <jb-bean> (jb-bean.js)", () => {
  const dom = fakeDom();
  const w = load("jb-bean.js", dom);

  it("defines four moods, each its own drawing", () => {
    assert.deepEqual([...w.JobBoredBean.MOODS], ["curious", "stoked", "proud", "sleepy"]);
    const drawings = new Set(w.JobBoredBean.MOODS.map((m) => w.JobBoredBean.markup(m)));
    assert.equal(drawings.size, 4);
    for (const m of w.JobBoredBean.MOODS) {
      assert.match(w.JobBoredBean.markup(m), /viewBox="0 0 120 120"/);
      assert.match(w.JobBoredBean.LABELS[m], new RegExp(m));
    }
    assert.ok(dom.defined["jb-bean"], "jb-bean is not defined");
  });

  it("draws from tokens so it follows the theme, with Paper fallbacks", () => {
    const svg = w.JobBoredBean.markup("curious");
    assert.match(svg, /var\(--jb-mint, #59CB89\)/);
    assert.match(svg, /var\(--jb-bean-line, #003851\)/);
    assert.ok("--jb-bean-line" in NIGHT_ONLY, "the bean outline needs a Night value");
  });

  it("has no body.jb-v2 kill-switch", () => {
    for (const f of ["jb-ui.css", "jb-v2.css", "style.css", "jb-a11y.css"]) {
      assert.doesNotMatch(read(f), /body:not\(\.jb-v2\)[^{]*jb-(bean|theme-switch)/, f);
    }
  });

  it("ships the four static mood files with the same shapes", () => {
    for (const m of w.JobBoredBean.MOODS) {
      const file = "assets/brand/bean-" + m + ".svg";
      assert.ok(existsSync(join(repoRoot, file)), file);
      const svg = read(file);
      assert.doesNotMatch(svg, /var\(/, file + " must use fixed colours");
      const shapes = (s) => [...s.matchAll(/\b(?:d|cx|cy|rx|ry|r)="([^"]+)"/g)].map((x) => x[1]).join("|");
      assert.equal(shapes(svg), shapes(w.JobBoredBean.markup(m)), file + " drifted from <jb-bean>");
    }
  });
});

/* ---------------- stubs ---------------- */

const STUBS_JS = ["jb-momentum.js", "jb-milestones.js", "jb-recap.js", "jb-tab-badge.js", "jb-density.js", "jb-state-bean.js"];
const NEW_JS = ["jb-theme.js", "jb-bean.js", ...STUBS_JS];

describe("PAINT F0 · stubs are linked, parse and do nothing", () => {
  const index = read("index.html");
  const pkg = JSON.parse(read("package.json"));

  for (const f of NEW_JS) {
    it(f + " is linked once (defer), parses, runs and is type-checked", () => {
      const tags = index.match(new RegExp('<script src="' + f.replace(".", "\\.") + '" defer></script>', "g")) || [];
      assert.equal(tags.length, 1, f + " must be linked once from index.html");
      assert.doesNotThrow(() => new vm.Script(read(f), { filename: f }));
      assert.doesNotMatch(read(f), /^\s*(import|export)\s/m, "classic scripts only");
      assert.doesNotThrow(() => load(f, fakeDom()));
      const tc = pkg.scripts["typecheck:repo"];
      const pat = f.replace(/\./g, "\\.");
      assert.ok(
        new RegExp("node --check " + pat + "(?![\\w.-])").test(tc)
          || (tc.includes("scripts/check-syntax-parallel.mjs") && new RegExp("(?:^|\\s)" + pat + "(?![\\w.-])").test(tc)),
        f + " must be checked by typecheck:repo",
      );
    });
  }

  it("jb-toys.css is linked once and is valid CSS", () => {
    assert.equal((index.match(/<link rel="stylesheet" href="jb-toys\.css" \/>/g) || []).length, 1);
    const css = stripComments(read("jb-toys.css"));
    assert.equal((css.match(/\{/g) || []).length, (css.match(/\}/g) || []).length);
  });

  it("loads theme and bean before the surfaces and the toys after the writes they listen to", () => {
    const at = (f) => index.indexOf('src="' + f + '"');
    assert.ok(at("jb-ui.js") < at("jb-theme.js") && at("jb-theme.js") < at("flowing-chrome.js"));
    assert.ok(at("jb-bean.js") < at("today.js"));
    assert.ok(at("today.js") < at("jb-state-bean.js"));
    assert.ok(at("pipeline.js") < at("jb-density.js"));
    for (const toy of ["jb-momentum.js", "jb-milestones.js", "jb-recap.js", "jb-tab-badge.js"]) {
      assert.ok(at("flowing-writes.js") < at(toy) && at("pipeline-transition-adapter.js") < at(toy), toy);
    }
  });
});

/* ---------------- hosts ---------------- */

function fnSource(src, name) {
  const start = src.indexOf("function " + name + "(");
  assert.notEqual(start, -1, name + "() not found");
  let depth = 0;
  for (let i = src.indexOf("{", start); i < src.length; i++) {
    if (src[i] === "{") depth++;
    else if (src[i] === "}" && --depth === 0) return src.slice(start, i + 1);
  }
  throw new Error("unbalanced " + name);
}

class Node {
  constructor(tag) {
    this.tagName = tag.toUpperCase();
    this.attrs = {};
    this.children = [];
    this.parentNode = null;
  }
  set className(v) { this.attrs.class = v; }
  get className() { return this.attrs.class || ""; }
  set textContent(v) { this.children = [String(v)]; }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  getAttribute(k) { return k in this.attrs ? this.attrs[k] : null; }
  appendChild(c) { if (c && typeof c === "object") c.parentNode = this; this.children.push(c); return c; }
  insertBefore(c, ref) {
    c.parentNode = this;
    const i = ref ? this.children.indexOf(ref) : -1;
    if (i < 0) this.children.push(c);
    else this.children.splice(i, 0, c);
    return c;
  }
  removeChild(c) { this.children = this.children.filter((x) => x !== c); c.parentNode = null; return c; }
  *walk() { for (const c of this.children) if (typeof c === "object") { yield c; yield* c.walk(); } }
  querySelector(sel) {
    for (const n of this.walk()) {
      const cls = /^\.([\w-]+)$/.exec(sel);
      const host = /^\[data-jb-host="([\w-]+)"\]$/.exec(sel);
      if (cls && n.className.split(/\s+/).includes(cls[1])) return n;
      if (host && n.attrs["data-jb-host"] === host[1]) return n;
      if (sel === n.tagName.toLowerCase()) return n;
    }
    return null;
  }
}

describe("PAINT F0 · SPEC §3.4 hosts", () => {
  it("the top bar builds theme and momentum hosts with the cluster, and rebuilds them with it", () => {
    const src = read("flowing-chrome.js");
    const code = ["el", "buildPaintHosts", "buildActionsShell", "ensureActionsShell"].map((n) => fnSource(src, n)).join("\n");
    const ctx = { document: { createElement: (t) => new Node(t), createTextNode: (t) => t }, state: {} };
    vm.runInNewContext(code + "\nthis.api = { buildActionsShell, ensureActionsShell };", ctx);
    const top = new Node("header");
    const menu = top.appendChild(Object.assign(new Node("button"), {}));
    menu.className = "page-top__menu-btn";
    top.insertBefore(ctx.api.buildActionsShell(), menu);
    ctx.state.top = top;
    const first = top.querySelector(".page-top__actions");
    assert.ok(first.querySelector('[data-jb-host="theme"]'));
    assert.ok(first.querySelector('[data-jb-host="momentum"]'));
    assert.ok(first.querySelector('[data-jb-host="theme"]').querySelector("jb-theme-switch"), "theme host mounts <jb-theme-switch>");
    // Re-render: the cluster is dropped and rebuilt by its owner.
    top.removeChild(first);
    const again = ctx.api.ensureActionsShell();
    assert.notEqual(again, first);
    assert.ok(again.querySelector('[data-jb-host="theme"]').querySelector("jb-theme-switch"));
    assert.ok(again.querySelector('[data-jb-host="momentum"]'));
    assert.match(fnSource(src, "buildTop"), /buildActionsShell\(\)/);
  });

  it("the pipeline toolbar carries the density host on every render", () => {
    const src = read("pipeline.js");
    const code = fnSource(src, "buildToolbar");
    const ctx = {
      escapeHtml: (s) => String(s),
      readPipelineFilters: () => ({ favoritesOnly: false, showDismissed: false }),
      resolveView: (state) => state.view,
    };
    vm.runInNewContext(code + "\nthis.buildToolbar = buildToolbar;", ctx);
    for (const state of [{ sort: "urgency", view: "board", search: "" }, { sort: "fit", view: "list", search: "acme" }]) {
      const html = ctx.buildToolbar(state);
      assert.equal((html.match(/data-jb-host="density"/g) || []).length, 1);
    }
    assert.match(fnSource(src, "buildShell"), /buildToolbar\(state\)/);
  });

  it("index.html places recap after the Dawn region (outside its render target) and milestone as a fixed layer", () => {
    const html = read("index.html");
    const dawn = html.indexOf('<section data-region="dawn"');
    const dawnEnd = html.indexOf("</section>", dawn);
    const recap = html.indexOf('data-jb-host="recap"');
    assert.ok(dawn > 0 && recap > dawnEnd, "recap host must follow the Dawn section");
    assert.ok(recap < html.indexOf('data-region="materials-queue"'), "recap host sits right after Dawn");
    assert.equal((html.match(/data-jb-host="milestone"/g) || []).length, 1);
    const style = stripComments(read("style.css"));
    assert.match(style, /\[data-jb-host="milestone"\]\s*\{[^}]*position:\s*fixed[^}]*z-index:\s*var\(--jb-z-toast\)/);
  });
});

/* ---------------- kit ---------------- */

describe("PAINT F0 · the kit wears Fresh ink", () => {
  const css = stripComments(read("jb-ui.css"));
  const rule = (sel) => {
    const m = css.match(new RegExp(sel.replace(/[.[\]()"=-]/g, "\\$&") + "\\s*\\{([^}]*)\\}"));
    assert.ok(m, sel + " rule missing");
    return m[1];
  };

  it("buttons, chips, fields, banners and toasts are inked", () => {
    for (const sel of [".jb-btn", ".jb-chip", ".jb-input,\n.jb-select", ".jb-banner", ".jb-toast", ".jb-card"]) {
      assert.match(rule(sel), /border:\s*var\(--jb-edge-w\) solid var\(--jb-edge\)/, sel);
    }
    // Shadow hierarchy: a plain button rests light; only the main action pops.
    assert.match(rule(".jb-btn"), /--jb-btn-sh:\s*var\(--jb-shadow-rest\)/);
    assert.match(rule(".jb-btn"), /box-shadow:\s*var\(--jb-btn-sh\)/);
    assert.match(css, /\.jb-btn--primary,\s*\.jb-btn--accent\s*\{[^}]*--jb-btn-sh:\s*var\(--jb-shadow-pop\)/);
    assert.match(rule(".jb-card"), /box-shadow:\s*var\(--jb-shadow-rest\)/);
    assert.match(rule(".jb-toast"), /box-shadow:\s*var\(--jb-shadow-float\)/);
  });

  it(".jb-press lifts and presses, and reduced motion drops the transform", () => {
    assert.match(rule(".jb-press:hover"), /var\(--jb-shadow-lift\)/);
    assert.match(rule(".jb-press:active"), /var\(--jb-shadow-pressed\)/);
    const reduced = css.slice(css.lastIndexOf("prefers-reduced-motion"));
    assert.match(reduced, /\.jb-press:hover[\s\S]*transform:\s*none/);
  });

  it(".jb-empty and the new parts are documented in JB-UI.md", () => {
    const doc = read("JB-UI.md");
    for (const cls of [".jb-card", ".jb-press", ".jb-empty", "<jb-bean", "<jb-theme-switch", "data-jb-host"]) {
      assert.ok(doc.includes(cls), "JB-UI.md does not document " + cls);
    }
  });
});
