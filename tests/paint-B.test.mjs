/**
 * PAINT lane B — the vector brand kit and the legal pages.
 * Every asset is drawn from the canonical shapes in jb-bean.js and the
 * direction board's <symbol> set (SPEC §2.4).
 */
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { describe, it } from "node:test";

const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url));
const text = (rel) => read(rel).toString("utf8");
const BOARD = text("docs/programs/paint-20261211/direction/direction-board.dc.html");

/** Well-formed enough to be an SVG document: one root <svg>, balanced tags. */
function assertSvg(rel) {
  const src = text(rel).replace(/<!--[\s\S]*?-->/g, "").replace(/<\?xml[^>]*\?>/, "").trim();
  assert.match(src, /^<svg\b[^>]*xmlns="http:\/\/www\.w3\.org\/2000\/svg"/, `${rel}: root is <svg> with the SVG namespace`);
  assert.match(src, /^<svg\b[^>]*viewBox="[\d.\s-]+"/, `${rel}: has a viewBox`);
  const stack = [];
  for (const m of src.matchAll(/<(\/?)([a-zA-Z][\w:-]*)\b[^>]*?(\/?)>/g)) {
    const [, close, name, self] = m;
    if (self) continue;
    if (close) assert.equal(stack.pop(), name, `${rel}: </${name}> closes the open tag`);
    else stack.push(name);
  }
  assert.deepEqual(stack, [], `${rel}: every tag is closed`);
  return src;
}

function pngSize(rel) {
  const buf = read(rel);
  assert.equal(buf.subarray(1, 4).toString("latin1"), "PNG", `${rel} is a PNG`);
  return [buf.readUInt32BE(16), buf.readUInt32BE(20)];
}

function symbol(id) {
  const m = new RegExp(`<symbol id="${id}"[^>]*>([\\s\\S]*?)</symbol>`).exec(BOARD);
  assert.ok(m, `direction board has <symbol id="${id}">`);
  return m[1];
}

/** Geometry attributes of each shape in a fragment, in order, as strings. */
function shapes(fragment) {
  return [...fragment.matchAll(/<(rect|circle|ellipse|path)\b([^>]*)>/g)].map(([, tag, attrs]) => {
    const pick = (k) => (new RegExp(`\\s${k}="([^"]*)"`).exec(attrs) || [])[1];
    const keys = { rect: ["x", "y", "width", "height", "rx"], circle: ["cx", "cy", "r"], ellipse: ["cx", "cy", "rx", "ry"], path: ["d"] }[tag];
    return `${tag} ${keys.map((k) => `${k}=${pick(k)}`).join(" ")}`;
  });
}

const SVGS = [
  "assets/brand/bean-curious.svg",
  "assets/brand/bean-stoked.svg",
  "assets/brand/bean-proud.svg",
  "assets/brand/bean-sleepy.svg",
  "assets/brand/favicon.svg",
  "assets/brand/favicon-16.svg",
  "assets/brand/app-tile.svg",
  "assets/brand/lockup-horizontal-light.svg",
  "assets/brand/lockup-horizontal-dark.svg",
  "assets/brand/lockup-stacked-light.svg",
  "assets/brand/lockup-stacked-dark.svg",
  "assets/brand/og-image.svg",
  "jobbored.svg",
  "desktop/build/icon.svg",
];

const PNGS = {
  "assets/brand/favicon-32.png": [32, 32],
  "assets/brand/favicon-16.png": [16, 16],
  "assets/brand/apple-touch-icon.png": [180, 180],
  "assets/brand/icon-512.png": [512, 512],
  "assets/brand/og-image.png": [1200, 630],
};

const BEAN_BODY = "M60 17c24 0 39 21 39 48s-16 41-39 41-39-15-39-41 15-48 39-48z";

describe("PAINT B: brand kit assets", () => {
  it("ships every SVG in the kit, each a well-formed SVG document", () => {
    for (const rel of SVGS) {
      assert.ok(existsSync(new URL(`../${rel}`, import.meta.url)), `${rel} exists`);
      assertSvg(rel);
    }
  });

  it("ships every PNG at its stated pixel size", () => {
    for (const [rel, size] of Object.entries(PNGS)) assert.deepEqual(pngSize(rel), size, rel);
  });

  it("draws the favicon with the canonical face tile and the 16px file with the two-dot tile", () => {
    const fav = shapes(assertSvg("assets/brand/favicon.svg"));
    for (const s of shapes(symbol("fav"))) assert.ok(fav.includes(s), `favicon.svg has ${s}`);
    const fav16 = shapes(assertSvg("assets/brand/favicon-16.svg"));
    for (const s of shapes(symbol("fav16"))) assert.ok(fav16.includes(s), `favicon-16.svg has ${s}`);
    // The eyes and the smile, named so a redraw cannot slip past.
    assert.ok(fav.includes("circle cx=11.5 cy=15 r=3.4") && fav.includes("circle cx=20.5 cy=15 r=3.4"), "eye whites");
    assert.ok(fav.includes("path d=M12.5 22.5q3.5 2.5 7 0"), "smile");
  });

  it("draws every lockup, the root logo and the app icon from the one bean", () => {
    const curious = shapes(symbol("f-curious"));
    for (const rel of SVGS.filter((r) => /lockup|^jobbored\.svg$|build\/icon\.svg|og-image/.test(r))) {
      const src = text(rel);
      assert.ok(src.includes(BEAN_BODY), `${rel} uses the canonical bean body`);
      const own = shapes(src);
      for (const s of curious) assert.ok(own.includes(s), `${rel} has the curious face: ${s}`);
    }
  });

  it("outlines the wordmark so it renders without the web fonts, and spells JobBored", () => {
    for (const rel of ["assets/brand/lockup-stacked-light.svg", "assets/brand/lockup-horizontal-dark.svg", "jobbored.svg"]) {
      const src = text(rel);
      assert.doesNotMatch(src, /<text\b/, `${rel}: no live <text> (an <img> cannot load Geist or Caveat)`);
      assert.match(src, /aria-label="JobBored"|<title[^>]*>JobBored<\/title>/, `${rel}: names itself JobBored`);
    }
  });

  it("writes a web manifest whose icons exist", () => {
    const manifest = JSON.parse(text("assets/brand/site.webmanifest"));
    assert.equal(manifest.name, "JobBored");
    assert.ok(manifest.icons.length >= 2);
    for (const icon of manifest.icons) {
      assert.ok(existsSync(new URL(`../assets/brand/${icon.src}`, import.meta.url)), `manifest icon ${icon.src} exists`);
    }
  });

  it("documents the rules in assets/brand/README.md and points the old kit at it", () => {
    const readme = text("assets/brand/README.md");
    for (const heading of ["One model", "Moods", "Colours", "Clear space", "Don't"]) {
      assert.match(readme, new RegExp(`^## ${heading}`, "m"), `brand README has "${heading}"`);
    }
    assert.match(text("assets/jobbored-brand-mascot-kit/README.md"), /assets\/brand\/.*source of truth/);
    assert.match(text("README.md"), /assets\/brand\/lockup-stacked-(light|dark)\.svg/);
  });

  it("renders PNGs from a committed export script", () => {
    const src = text("tools/paint-brand-export.mjs");
    assert.match(src, /from "playwright"|from "@playwright\/test"/);
    assert.match(src, /iconutil/);
  });
});

describe("PAINT B: legal pages", () => {
  const LITERAL = /#[0-9a-fA-F]{3,8}\b|\b(?:rgb|rgba|hsl|hsla|hwb|lab|lch|oklab|oklch|color)\(|(?<![\w-])(?:white|black|red|green|blue|gray|grey|navy|transparent)(?![\w-])/;

  for (const page of ["privacy.html", "terms.html"]) {
    it(`${page} themes, brands and tags itself`, () => {
      const html = text(page);
      assert.match(html, /<script src="jb-theme\.js" defer><\/script>/);
      assert.match(html, /<script src="jb-bean\.js" defer><\/script>/);
      assert.match(html, /<jb-bean\b[^>]*mood="curious"/);
      assert.match(html, /class="jb-wordmark"[\s\S]*?>Job<[\s\S]*?>Bored</);
      assert.match(html, /<link rel="icon" href="assets\/brand\/favicon\.svg" type="image\/svg\+xml"/);
      assert.match(html, /<link rel="icon" href="assets\/brand\/favicon-16\.png" sizes="16x16"/);
      assert.match(html, /<link rel="apple-touch-icon" href="assets\/brand\/apple-touch-icon\.png"/);
      assert.match(html, /<link rel="manifest" href="assets\/brand\/site\.webmanifest"/);
      assert.match(html, /<meta property="og:image" content="https:\/\/jobbored\.elioai\.app\/assets\/brand\/og-image\.png"/);
      assert.match(html, /<meta name="twitter:card" content="summary_large_image"/);
    });
  }

  it("css/legal.css carries zero colour literals", () => {
    const css = text("css/legal.css").replace(/\/\*[\s\S]*?\*\//g, "");
    const hits = css.split("\n").filter((line) => LITERAL.test(line));
    assert.deepEqual(hits, []);
    assert.match(css, /var\(--jb-edge\)/, "the card wears the Fresh ink edge");
  });
});
