#!/usr/bin/env node
/* global document -- referenced only inside a page.waitForFunction callback */
/**
 * paint-brand-export.mjs — render the brand kit's PNGs from its SVGs.
 *
 *   node tools/paint-brand-export.mjs [--no-icns]
 *
 * The SVGs in assets/brand/ (and desktop/build/icon.svg) are the source of
 * truth; every PNG here is a screenshot of one of them in headless Chromium,
 * so the kit can be regenerated after any change to a drawing. On macOS it
 * also rebuilds desktop/build/icon.icns from icon.svg with sips + iconutil.
 * No dependency beyond the Playwright the repo already has.
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";
import { paintChromiumPath } from "./paint-chromium.mjs";

const ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)));
const BRAND = join(ROOT, "assets", "brand");

/** [source svg, output png, width, height] */
const JOBS = [
  ["assets/brand/favicon.svg", "assets/brand/favicon-32.png", 32, 32],
  ["assets/brand/favicon-16.svg", "assets/brand/favicon-16.png", 16, 16],
  ["assets/brand/app-tile.svg", "assets/brand/apple-touch-icon.png", 180, 180],
  ["assets/brand/app-tile.svg", "assets/brand/icon-192.png", 192, 192],
  ["assets/brand/app-tile.svg", "assets/brand/icon-512.png", 512, 512],
  ["assets/brand/app-tile-maskable.svg", "assets/brand/icon-maskable-512.png", 512, 512],
  ["assets/brand/og-image.svg", "assets/brand/og-image.png", 1200, 630],
];

const ICON_SIZES = [16, 32, 128, 256, 512];

async function renderSvg(page, svgPath, width, height) {
  const svg = readFileSync(join(ROOT, svgPath), "utf8");
  const src = "data:image/svg+xml;base64," + Buffer.from(svg).toString("base64");
  await page.setViewportSize({ width, height });
  await page.setContent(
    `<!doctype html><html><body style="margin:0;background:transparent">` +
      `<img src="${src}" width="${width}" height="${height}" style="display:block"></body></html>`,
  );
  await page.waitForFunction(() => document.images[0] && document.images[0].complete);
  return page.screenshot({ omitBackground: true, clip: { x: 0, y: 0, width, height } });
}

async function main() {
  const withIcns = !process.argv.includes("--no-icns") && process.platform === "darwin";
  const executablePath = paintChromiumPath() || undefined;
  const browser = await chromium.launch({ executablePath });
  try {
    const page = await browser.newPage({ deviceScaleFactor: 1 });
    for (const [svg, png, w, h] of JOBS) {
      writeFileSync(join(ROOT, png), await renderSvg(page, svg, w, h));
      console.log(`ok  ${png}  ${w}x${h}`);
    }
    if (withIcns) {
      const work = mkdtempSync(join(tmpdir(), "jb-icon-"));
      try {
        const master = join(work, "icon-1024.png");
        writeFileSync(master, await renderSvg(page, "desktop/build/icon.svg", 1024, 1024));
        const set = join(work, "icon.iconset");
        execFileSync("mkdir", ["-p", set]);
        for (const size of ICON_SIZES) {
          for (const [scale, px] of [["", size], ["@2x", size * 2]]) {
            const out = join(set, `icon_${size}x${size}${scale}.png`);
            execFileSync("sips", ["-z", String(px), String(px), master, "--out", out], { stdio: "ignore" });
          }
        }
        execFileSync("iconutil", ["-c", "icns", set, "-o", join(ROOT, "desktop", "build", "icon.icns")]);
        console.log("ok  desktop/build/icon.icns  (16-1024)");
      } finally {
        rmSync(work, { recursive: true, force: true });
      }
    }
  } finally {
    await browser.close();
  }
  console.log(`brand kit: ${BRAND}`);
}

await main();
