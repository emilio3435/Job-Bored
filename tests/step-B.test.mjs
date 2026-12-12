// STEP lane B — an installable dashboard and a system-following theme.
// SPEC-STEP-20261211 §B. Each claim here went red before it went green.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { mkdtempSync, readFileSync, rmSync, writeFileSync, unlinkSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildSite, stampLocalAssetDigests, verifySiteAssets } from "../scripts/assemble-index.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const read = (rel) => readFileSync(join(ROOT, rel), "utf8");

function withTemp(fn) {
  const dir = mkdtempSync(join(tmpdir(), "step-b-"));
  try {
    return fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function pngSize(rel) {
  const b = readFileSync(join(ROOT, rel));
  assert.equal(b.toString("ascii", 1, 4), "PNG", rel + " is a PNG");
  return [b.readUInt32BE(16), b.readUInt32BE(20)];
}

/* ---------------- B1 · the Pages asset guard ---------------- */

const RELS = [
  ["icon", "favicon.svg", "<svg/>"],
  ["apple-touch-icon", "touch.png", "touch-bytes"],
  ["manifest", "site.webmanifest", '{"name":"x"}'],
];

describe("STEP B1 · icon, apple-touch-icon and manifest links are stamped and verified", () => {
  it("stamps each local link with its content digest and verifies clean", () => {
    withTemp((root) => {
      for (const [, file, bytes] of RELS) writeFileSync(join(root, file), bytes);
      const html = RELS.map(([rel, file]) => '<link rel="' + rel + '" href="' + file + '" />').join("\n");
      const stamped = stampLocalAssetDigests(html, root);
      for (const [rel, file] of RELS) {
        assert.match(stamped, new RegExp('rel="' + rel + '" href="' + file.replace(".", "\\.") + '\\?v=[0-9a-f]{10}"'), rel + " is stamped");
      }
      writeFileSync(join(root, "index.html"), stamped);
      assert.deepEqual(verifySiteAssets(root), []);
    });
  });

  for (const [rel, file, bytes] of RELS) {
    it("reports a missing and a drifted " + rel + " asset", () => {
      withTemp((root) => {
        writeFileSync(join(root, file), bytes);
        writeFileSync(join(root, "index.html"), stampLocalAssetDigests('<link rel="' + rel + '" href="' + file + '" />', root));
        writeFileSync(join(root, file), bytes + "-drifted");
        const drift = verifySiteAssets(root);
        assert.equal(drift.length, 1, drift.join("\n"));
        assert.match(drift[0], /expects v=/);
        unlinkSync(join(root, file));
        const missing = verifySiteAssets(root);
        assert.equal(missing.length, 1, missing.join("\n"));
        assert.match(missing[0], /missing from the site/);
      });
    });

    it("reports an unstamped local " + rel + " reference", () => {
      withTemp((root) => {
        writeFileSync(join(root, file), bytes);
        writeFileSync(join(root, "index.html"), '<link rel="' + rel + '" href="' + file + '" />');
        const problems = verifySiteAssets(root);
        assert.equal(problems.length, 1, problems.join("\n"));
        assert.match(problems[0], /carries no content digest/);
      });
    });
  }

  it("leaves the inline data: tab icon byte-identical and unstamped", () => {
    const tag = '<link\n      rel="icon"\n      href="data:image/svg+xml,<svg xmlns=\'http://www.w3.org/2000/svg\'><rect/></svg>"\n    />';
    withTemp((root) => {
      assert.equal(stampLocalAssetDigests(tag, root), tag);
      writeFileSync(join(root, "index.html"), tag);
      assert.deepEqual(verifySiteAssets(root), []);
    });
  });

  it("a changed manifest changes its digest", () => {
    withTemp((root) => {
      const html = '<link rel="manifest" href="m.webmanifest" />';
      writeFileSync(join(root, "m.webmanifest"), '{"name":"a"}');
      const one = stampLocalAssetDigests(html, root);
      writeFileSync(join(root, "m.webmanifest"), '{"name":"b"}');
      const two = stampLocalAssetDigests(html, root);
      assert.notEqual(one, two);
    });
  });

  it("the real repo builds a site whose apple-touch icon and manifest carry digests and verify", () => {
    withTemp((site) => {
      buildSite(ROOT, site);
      const html = readFileSync(join(site, "index.html"), "utf8");
      assert.match(html, /<link rel="apple-touch-icon" href="assets\/brand\/apple-touch-icon\.png\?v=[0-9a-f]{10}"/);
      assert.match(html, /<link rel="manifest" href="assets\/brand\/site\.webmanifest\?v=[0-9a-f]{10}"/);
      assert.ok(html.includes('href="data:image/svg+xml,'), "the inline tab icon survives");
      assert.deepEqual(verifySiteAssets(site), []);
      writeFileSync(join(site, "assets/brand/site.webmanifest"), read("assets/brand/site.webmanifest") + "\n");
      const drift = verifySiteAssets(site);
      assert.equal(drift.length, 1, drift.join("\n"));
      assert.match(drift[0], /site\.webmanifest: index\.html expects v=/);
    });
  });
});

/* ---------------- B2 · dashboard head ---------------- */

describe("STEP B2 · the dashboard head links the apple-touch icon and the manifest", () => {
  const head = read("index.html").split("</head>")[0];
  it("links both, keeps the inline data: tab icon", () => {
    assert.match(head, /<link rel="apple-touch-icon" href="assets\/brand\/apple-touch-icon\.png" \/>/);
    assert.match(head, /<link rel="manifest" href="assets\/brand\/site\.webmanifest" \/>/);
    assert.match(head, /rel="icon"\s+href="data:image\/svg\+xml,/);
  });
});

/* ---------------- B3 · the manifest ---------------- */

describe("STEP B3 · site.webmanifest", () => {
  const m = JSON.parse(read("assets/brand/site.webmanifest"));
  const paper = /--jb-paper:\s*(#[0-9A-Fa-f]{6});/.exec(read("tokens-v2.css"))[1];

  it("names the app and opens standalone", () => {
    assert.equal(m.name, "JobBored");
    assert.equal(m.short_name, "JobBored");
    assert.ok(m.description && m.description.length > 10);
    assert.equal(m.display, "standalone");
  });

  it("starts and scopes at the site root on the custom domain and on localhost", () => {
    for (const at of ["https://jobbored.elioai.app/assets/brand/site.webmanifest?v=abc", "http://localhost:8080/assets/brand/site.webmanifest"]) {
      const origin = new URL(at).origin;
      assert.equal(new URL(m.start_url, at).href, origin + "/", "start_url from " + at);
      assert.equal(new URL(m.scope, at).href, origin + "/", "scope from " + at);
    }
  });

  it("takes theme and background colour from the Paper tokens", () => {
    assert.equal(m.background_color.toUpperCase(), paper.toUpperCase());
    assert.equal(m.theme_color.toUpperCase(), paper.toUpperCase());
  });

  it("ships PNG icons at 192 and 512 and a separate maskable 512", () => {
    const png = m.icons.filter((i) => i.type === "image/png");
    const find = (size, purpose) => png.find((i) => i.sizes === size && (i.purpose || "any").split(/\s+/).includes(purpose));
    const any192 = find("192x192", "any");
    const any512 = find("512x512", "any");
    const mask = find("512x512", "maskable");
    assert.ok(any192 && any512 && mask, JSON.stringify(m.icons));
    assert.notEqual(mask.src, any512.src, "the maskable icon is its own file with safe padding");
    assert.ok(!(any512.purpose || "").includes("maskable"), "an any icon is not also maskable");
    for (const icon of [any192, any512, mask]) {
      const rel = "assets/brand/" + icon.src;
      assert.ok(existsSync(join(ROOT, rel)), rel);
      assert.deepEqual(pngSize(rel), icon.sizes.split("x").map(Number), rel);
    }
  });

  it("the maskable drawing keeps the face inside the 80% safe circle", () => {
    const svg = read("assets/brand/app-tile-maskable.svg");
    const scale = Number((/scale\(([\d.]+)\)/.exec(svg) || [])[1] || 1);
    // The face spans about 10.1 units from the tile centre at scale 1.1 (PAINT B);
    // the safe circle has a radius of 12.8 on the 32-unit tile.
    assert.ok(scale <= 1, "face scale " + scale);
    assert.match(read("tools/paint-brand-export.mjs"), /app-tile-maskable\.svg/);
  });
});

/* ---------------- B4 · theme follows the system by default ---------------- */

function fakeDom({ dark = false } = {}) {
  const store = new Map();
  const attrs = new Map();
  const events = [];
  const html = {
    setAttribute: (k, v) => attrs.set(k, String(v)),
    removeAttribute: (k) => attrs.delete(k),
    getAttribute: (k) => (attrs.has(k) ? attrs.get(k) : null),
    classList: { add() {}, remove() {} },
  };
  const document = {
    readyState: "complete",
    documentElement: html,
    addEventListener() {},
    removeEventListener() {},
    dispatchEvent: (e) => events.push(e),
    querySelectorAll: () => [],
    createElement: () => ({}),
  };
  const window = {
    document,
    localStorage: {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: (k) => store.delete(k),
    },
    matchMedia: (q) => ({ matches: /dark/.test(q) ? dark : false, addEventListener() {} }),
    addEventListener() {},
    setTimeout: () => 0,
    clearTimeout() {},
    CustomEvent: class { constructor(type, init) { this.type = type; this.detail = init && init.detail; } },
    HTMLElement: class {},
    customElements: { get: () => undefined, define() {} },
  };
  window.window = window;
  return { window, document, store, attrs, events };
}

describe("STEP B4 · with nothing stored the theme follows the system", () => {
  it("jb-theme.js reports 'system' and resolves from prefers-color-scheme", () => {
    for (const dark of [true, false]) {
      const dom = fakeDom({ dark });
      vm.runInNewContext(read("jb-theme.js"), dom.window);
      assert.equal(dom.window.JobBoredTheme.get(), "system");
      assert.equal(dom.window.JobBoredTheme.resolved(), dark ? "night" : "paper");
      assert.equal(dom.attrs.get("data-theme") || null, dark ? "night" : null);
    }
  });

  it("a stored choice wins over the system", () => {
    for (const [stored, dark, want] of [["paper", true, null], ["night", false, "night"]]) {
      const dom = fakeDom({ dark });
      dom.store.set("jb-theme", stored);
      vm.runInNewContext(read("jb-theme.js"), dom.window);
      assert.equal(dom.window.JobBoredTheme.get(), stored);
      assert.equal(dom.attrs.get("data-theme") || null, want);
    }
  });

  for (const page of ["index.html", "privacy.html", "terms.html"]) {
    it(page + " pre-paint follows the system when nothing is stored", () => {
      const snippet = [...read(page).matchAll(/<script>([\s\S]*?)<\/script>/g)].find((m) => m[1].includes('"jb-theme"'))[1];
      for (const [stored, dark, want] of [[null, true, "night"], [null, false, null], ["paper", true, null], ["night", false, "night"], ["system", true, "night"]]) {
        const dom = fakeDom({ dark });
        if (stored) dom.store.set("jb-theme", stored);
        vm.runInNewContext(snippet, { window: dom.window, localStorage: dom.window.localStorage, document: dom.document });
        assert.equal(dom.attrs.get("data-theme") || null, want, page + " stored=" + stored + " dark=" + dark);
      }
    });
  }
});

/* ---------------- B5 · the Install row ---------------- */

class El {
  constructor(tag) {
    this.tagName = String(tag).toUpperCase();
    this.children = [];
    this.parentNode = null;
    this.attrs = {};
    this.className = "";
    this.id = "";
    this.textContent = "";
    this.hidden = false;
    this.style = {};
    this.listeners = {};
  }
  setAttribute(k, v) { this.attrs[k] = String(v); if (k === "id") this.id = String(v); }
  getAttribute(k) { return k in this.attrs ? this.attrs[k] : null; }
  hasAttribute(k) { return k in this.attrs; }
  removeAttribute(k) { delete this.attrs[k]; }
  appendChild(c) { if (c.parentNode) c.parentNode.removeChild(c); c.parentNode = this; this.children.push(c); return c; }
  removeChild(c) { const i = this.children.indexOf(c); if (i >= 0) this.children.splice(i, 1); c.parentNode = null; return c; }
  remove() { if (this.parentNode) this.parentNode.removeChild(this); }
  insertBefore(c, ref) {
    c.parentNode = this;
    const i = ref ? this.children.indexOf(ref) : -1;
    if (i < 0) this.children.push(c); else this.children.splice(i, 0, c);
    return c;
  }
  addEventListener(t, fn) { (this.listeners[t] ||= []).push(fn); }
  click() { for (const fn of this.listeners.click || []) fn({ type: "click" }); }
  hasClass(c) { return (" " + this.className + " ").includes(" " + c + " "); }
  closest(sel) {
    const c = sel.replace(/^\./, "");
    for (let n = this; n; n = n.parentNode) if (n.hasClass && n.hasClass(c)) return n;
    return null;
  }
  *walk() { for (const c of this.children) { yield c; yield* c.walk(); } }
}

function bootSettings() {
  const body = new El("body");
  body.classList = { contains: () => true, add() {}, remove() {} };
  const panel = body.appendChild(new El("div"));
  const v2Block = panel.appendChild(new El("div"));
  v2Block.className = "settings-setup-block";
  const row = v2Block.appendChild(new El("div"));
  row.className = "jb-v2-toggle-row";
  const input = row.appendChild(new El("input"));
  input.id = "settingsJbV2Toggle";
  const byId = (id) => { for (const n of body.walk()) if (n.id === id) return n; return null; };
  const winListeners = {};
  const document = { readyState: "complete", body, getElementById: byId, createElement: (t) => new El(t), addEventListener() {} };
  const window = {
    JB_V2: { on: true, enable() {}, disable() {} },
    location: { search: "" },
    addEventListener: (t, fn) => (winListeners[t] ||= []).push(fn),
  };
  window.document = document;
  const fire = (t, e) => { for (const fn of winListeners[t] || []) fn(e || { type: t }); };
  const ctx = { window, document, localStorage: { getItem: () => null, setItem() {}, removeItem() {} }, URLSearchParams, console };
  vm.runInNewContext(read("settings-jb-v2-tab.js"), ctx);
  const installRow = () => byId("settingsInstallRow");
  return { panel, v2Block, byId, fire, installRow, appearance: () => byId("settingsAppearanceRow") };
}

function installButton(row) {
  return [...row.walk()].find((n) => n.tagName === "BUTTON");
}

describe("STEP B5 · Install JobBored appears only when the browser offers it", () => {
  it("shows nothing when the browser never fires beforeinstallprompt", () => {
    const s = bootSettings();
    assert.equal(s.installRow(), null);
  });

  it("shows a labelled row with one button inside Appearance, and the button calls prompt()", async () => {
    const s = bootSettings();
    let prevented = 0;
    let prompted = 0;
    const evt = {
      type: "beforeinstallprompt",
      preventDefault: () => prevented++,
      prompt: () => { prompted++; return Promise.resolve(); },
      userChoice: Promise.resolve({ outcome: "dismissed" }),
    };
    s.fire("beforeinstallprompt", evt);
    assert.equal(prevented, 1, "the browser's own mini-infobar is suppressed: no nagging banner");
    const row = s.installRow();
    assert.ok(row, "row appears");
    assert.equal(row.closest(".settings-appearance"), s.appearance(), "row sits inside the Appearance group");
    const text = [...row.walk()].map((n) => n.textContent).join(" ");
    assert.match(text, /Install JobBored/);
    const buttons = [...row.walk()].filter((n) => n.tagName === "BUTTON");
    assert.equal(buttons.length, 1);
    assert.match(buttons[0].textContent, /^Install/);
    assert.equal(buttons[0].getAttribute("type"), "button");
    installButton(row).click();
    assert.equal(prompted, 1);
    await new Promise((r) => setTimeout(r, 0));
    assert.equal(s.installRow(), null, "a used prompt cannot be reused, so the row goes");
  });

  it("is gone after appinstalled", () => {
    const s = bootSettings();
    s.fire("beforeinstallprompt", { preventDefault() {}, prompt: () => Promise.resolve(), userChoice: Promise.resolve({ outcome: "accepted" }) });
    assert.ok(s.installRow());
    s.fire("appinstalled");
    assert.equal(s.installRow(), null);
  });

  it("keeps the Appearance block right before the v2 block", () => {
    const s = bootSettings();
    s.fire("beforeinstallprompt", { preventDefault() {}, prompt: () => Promise.resolve(), userChoice: Promise.resolve({}) });
    const kids = s.panel.children;
    assert.equal(kids.indexOf(s.appearance()), kids.indexOf(s.v2Block) - 1);
  });

  it("styles the new row with tokens only, a hairline and no shadow of its own", () => {
    const css = read("settings-tabs.css");
    const block = css.slice(css.indexOf(".settings-install-row"));
    assert.ok(css.includes(".settings-install-row"), "row styles exist");
    const rules = block.split("\n").slice(0, 60).join("\n");
    assert.doesNotMatch(rules, /#[0-9a-fA-F]{3,8}\b/, "no colour literals");
    assert.doesNotMatch(rules.split("@media")[0], /box-shadow/, "nested row: hairline, not a second shadow");
  });
});
