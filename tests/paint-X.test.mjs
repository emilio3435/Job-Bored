/* ============================================================
   paint-X.test.mjs — PAINT lane X (docs/programs/paint-20261211)
   ------------------------------------------------------------
   Settings and the shared modal chassis:
     - the fenced sheets carry no colour literals (Night flips them);
     - the chassis objects consume the Fresh ink edge and shadows;
     - the Settings waiting state renders .jb-empty with a bean;
     - Settings has an Appearance row with the full <jb-theme-switch>.
   Static analysis plus node:vm against a small fake DOM (no jsdom).
   ============================================================ */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";
import vm from "node:vm";
import { findColorLiterals, stripComments } from "../tools/lint-tokens.mjs";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(repoRoot, rel), "utf8");

/** Every rule body whose selector list contains `selector` exactly. */
function rules(css, selector) {
  const src = stripComments(css);
  const out = [];
  const re = /([^{}]+)\{([^{}]*)\}/g;
  let m;
  while ((m = re.exec(src))) {
    const sels = m[1].split(",").map((s) => s.trim().replace(/\s+/g, " "));
    if (sels.includes(selector)) out.push(m[2]);
  }
  return out;
}
function body(css, selector) {
  const all = rules(css, selector);
  assert.ok(all.length, selector + " has no rule");
  return all.join("\n");
}

const BRIEF_LIVE_MARKER = "PAINT X: live modal rules below";

describe("paint-X: no colour literals in the fenced sheets", () => {
  for (const rel of ["settings-tabs.css", "css/settings-profile.css", "css/overlay.css", "css/blacklist-manager.css"]) {
    it(rel + " has zero colour literals", () => {
      const found = findColorLiterals(read(rel), rel);
      assert.deepEqual(found.map((f) => f.line + ":" + f.literal), []);
    });
  }

  it("css/brief.css live modal rules (after the marker) have zero colour literals", () => {
    const css = read("css/brief.css");
    const at = css.indexOf(BRIEF_LIVE_MARKER);
    assert.notEqual(at, -1, "live-rules marker missing from css/brief.css");
    const offset = css.slice(0, at).split("\n").length;
    const found = findColorLiterals(css, "css/brief.css").filter((f) => f.line >= offset);
    assert.deepEqual(found.map((f) => f.line + ":" + f.literal), []);
  });

  it("css/cards-drawer.css live .detail-drawer__close rules have zero colour literals", () => {
    const css = read("css/cards-drawer.css");
    for (const sel of [".detail-drawer__close", ".detail-drawer__close:hover"]) {
      assert.deepEqual(findColorLiterals(body(css, sel), sel), [], sel);
    }
  });
});

describe("paint-X: chassis objects consume the Fresh ink edge and shadows", () => {
  const overlay = read("css/overlay.css");
  const brief = read("css/brief.css");
  const tabs = read("settings-tabs.css");
  const drawer = read("css/cards-drawer.css");
  const edged = (b) => /var\(--jb-edge-w\)\s+solid\s+var\(--jb-edge\)/.test(b);

  it(".modal-card floats: ink edge + --jb-shadow-float", () => {
    const b = body(brief, ".modal-card");
    assert.ok(edged(b), "edge");
    assert.match(b, /box-shadow:\s*var\(--jb-shadow-float\)/);
    assert.match(b, /background:\s*var\(--jb-paper\)/);
  });

  it(".detail-drawer floats: ink edge + --jb-shadow-float", () => {
    const b = body(overlay, ".detail-drawer");
    assert.match(b, /var\(--jb-edge\)/);
    assert.match(b, /box-shadow:\s*var\(--jb-shadow-float\)/);
  });

  it(".btn-modal-primary matches .jb-btn--primary (action pair, edge, pop, lift, press)", () => {
    const b = body(overlay, ".btn-modal-primary");
    assert.ok(edged(b), "edge");
    assert.match(b, /background:\s*var\(--jb-action\)/);
    assert.match(b, /color:\s*var\(--jb-on-action\)/);
    assert.match(b, /box-shadow:\s*var\(--jb-shadow-pop\)/);
    assert.match(overlay, /--jb-shadow-lift/);
    assert.match(overlay, /--jb-shadow-pressed/);
  });

  it(".btn-modal-secondary is a secondary: paper, navy ink, edge, light rest shadow (no pop)", () => {
    const b = body(overlay, ".btn-modal-secondary");
    assert.ok(edged(b), "edge");
    assert.match(b, /background:\s*var\(--jb-paper\)/);
    assert.match(b, /color:\s*var\(--jb-navy\)/);
    assert.match(b, /box-shadow:\s*var\(--jb-shadow-rest\)/);
    assert.doesNotMatch(b, /--jb-shadow-pop/);
  });

  it("close controls are inked icon buttons: edge only, no offset shadow", () => {
    for (const sel of [".modal-overlay .settings-modal-close", ".modal-overlay .profile-modal__close-x"]) {
      const b = body(overlay, sel);
      assert.ok(edged(b), sel + " edge");
      assert.doesNotMatch(b, /--jb-shadow-(rest|pop|lift)/, sel);
    }
    const d = body(drawer, ".detail-drawer__close");
    assert.ok(edged(d), "drawer close edge");
    assert.doesNotMatch(d, /--jb-shadow-(rest|pop|lift)/, "drawer close shadow");
  });

  it("the selected Settings tab is inked; the setup blocks stay hairline (edge budget)", () => {
    const sel = body(tabs, '.settings-tablist__btn[aria-selected="true"]');
    assert.match(sel, /var\(--jb-edge\)/);
    assert.doesNotMatch(sel, /--jb-shadow-(rest|pop|lift)/, "tabs carry no offset shadow");
    const block = body(tabs, ".settings-setup-block");
    assert.match(block, /var\(--jb-line\)/);
    assert.doesNotMatch(block, /--jb-shadow-(rest|pop|lift)/);
  });

  it("modal inputs follow the input recipe (edge, desk fill, inset)", () => {
    const b = body(brief, ".modal-input");
    assert.ok(edged(b), "edge");
    assert.match(b, /background:\s*var\(--jb-paper-2\)/);
    assert.match(b, /box-shadow:\s*var\(--jb-shadow-inset\)/);
  });
});

describe("paint-X: waiting state uses .jb-empty with a bean", () => {
  it("the Fit Profile loading placeholder renders .jb-empty + <jb-bean mood=sleepy>", () => {
    const html = read("partials/settings-modal.html");
    const start = html.indexOf('id="settings-panel-fit-profile"');
    const panel = html.slice(start, html.indexOf("</div>", html.indexOf("jb-empty", start) + 1) + 6);
    assert.match(panel, /class="jb-empty[^"]*"/);
    assert.match(panel, /<jb-bean[^>]*class="jb-empty__bean"[^>]*mood="sleepy"/);
    assert.match(panel, /class="settings-tab-panel__lede[^"]*"[^>]*>Loading your Fit Profile…/);
  });
});

/* ---------------- Appearance row (settings-jb-v2-tab.js) ---------------- */

class FakeEl {
  constructor(tag) {
    this.tagName = String(tag).toUpperCase();
    this.children = [];
    this.parentNode = null;
    this.attrs = {};
    this.className = "";
    this.id = "";
    this.textContent = "";
    this.style = {};
    this.listeners = {};
  }
  setAttribute(k, v) { this.attrs[k] = String(v); if (k === "id") this.id = String(v); if (k === "class") this.className = String(v); }
  getAttribute(k) { return k in this.attrs ? this.attrs[k] : null; }
  hasAttribute(k) { return k in this.attrs; }
  appendChild(c) { c.parentNode = this; this.children.push(c); return c; }
  insertBefore(c, ref) {
    c.parentNode = this;
    const i = ref ? this.children.indexOf(ref) : -1;
    if (i < 0) this.children.push(c); else this.children.splice(i, 0, c);
    return c;
  }
  get nextSibling() { const p = this.parentNode; if (!p) return null; return p.children[p.children.indexOf(this) + 1] || null; }
  addEventListener(t, fn) { (this.listeners[t] ||= []).push(fn); }
  matchesClass(c) { return (" " + this.className + " ").includes(" " + c + " "); }
  closest(sel) {
    const c = sel.replace(/^\./, "");
    let n = this;
    while (n) { if (n.matchesClass && n.matchesClass(c)) return n; n = n.parentNode; }
    return null;
  }
  *walk() { for (const c of this.children) { yield c; yield* c.walk(); } }
}

function bootSettingsTab() {
  const body = new FakeEl("body");
  body.classList = { contains: () => true, add() {}, remove() {} };
  const panel = body.appendChild(new FakeEl("div"));
  panel.id = "settings-panel-google";
  const before = panel.appendChild(new FakeEl("div"));
  before.className = "settings-setup-block";
  const v2Block = panel.appendChild(new FakeEl("div"));
  v2Block.className = "settings-setup-block";
  const row = v2Block.appendChild(new FakeEl("div"));
  row.className = "jb-v2-toggle-row";
  const input = row.appendChild(new FakeEl("input"));
  input.id = "settingsJbV2Toggle";
  const byId = (id) => { if (body.id === id) return body; for (const n of body.walk()) if (n.id === id) return n; return null; };
  const document = {
    readyState: "complete",
    body,
    getElementById: byId,
    createElement: (t) => new FakeEl(t),
    addEventListener() {},
  };
  const window = { JB_V2: { on: true, enable() {}, disable() {} }, location: { search: "" }, addEventListener() {} };
  const localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
  const ctx = { window, document, localStorage, URLSearchParams, console };
  ctx.window.document = document;
  vm.runInNewContext(read("settings-jb-v2-tab.js"), ctx);
  return { panel, v2Block, byId, api: window.JobBoredJbV2Tab };
}

describe("paint-X: Settings Appearance row", () => {
  it("mounts the full three-way <jb-theme-switch> in an Appearance block, before the v2 block", () => {
    const { panel, v2Block } = bootSettingsTab();
    const nodes = [...panel.walk()];
    const sw = nodes.find((n) => n.tagName === "JB-THEME-SWITCH");
    assert.ok(sw, "no <jb-theme-switch> mounted");
    assert.equal(sw.hasAttribute("compact"), false, "Settings gets the full switch, not the compact toggle");
    const block = sw.closest(".settings-setup-block");
    assert.ok(block, "switch sits in a settings-setup-block");
    const title = block.children.find((c) => c.matchesClass("settings-setup-block__title"));
    assert.equal(title && title.textContent, "Appearance");
    assert.equal(panel.children.indexOf(block), panel.children.indexOf(v2Block) - 1, "Appearance sits right before the v2 block");
  });

  it("mounts once, however many times init runs", () => {
    const { panel, api } = bootSettingsTab();
    api.init();
    api.ensureAppearanceRow();
    const count = [...panel.walk()].filter((n) => n.tagName === "JB-THEME-SWITCH").length;
    assert.equal(count, 1);
  });
});
