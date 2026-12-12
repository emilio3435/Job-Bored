#!/usr/bin/env node
/* global document, window -- referenced only inside page callbacks */
/**
 * step-B-probe.mjs — browser evidence for STEP lane B that a screenshot alone
 * cannot carry. Hermetic app, headless Chromium.
 *
 *   node docs/programs/step-20261211/probes/step-B-probe.mjs <out-dir>
 *
 * 1. Manifest: DevTools Page.getAppManifest on /, /privacy.html, /terms.html
 *    (errors, name, display, icons) plus console errors.
 * 2. First paint: OS dark/light x stored none/paper/night x 1440/390; the
 *    theme and page colour read at the first animation frame, and a shot.
 * 3. Install row: a simulated beforeinstallprompt, the Settings row, its
 *    button calling prompt(), and appinstalled removing it; Paper and Night shots.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { chromium } from "@playwright/test";
import { paintChromiumPath } from "../../../../tools/paint-chromium.mjs";
import { installHermeticNetworkFence, startHermeticApp } from "../../../../tests/e2e-fixtures/hermetic-harness.mjs";

const out = resolve(process.argv[2] || "probe-out");
mkdirSync(out, { recursive: true });
const HEIGHTS = { 1440: 900, 390: 844 };
const report = { manifest: [], firstPaint: [], install: [] };

const app = await startHermeticApp();
const browser = await chromium.launch({ executablePath: paintChromiumPath() || undefined });
report.browser = browser.version();

async function newPage(opts = {}) {
  const context = await browser.newContext({
    viewport: { width: opts.width || 1440, height: HEIGHTS[opts.width || 1440] },
    colorScheme: opts.scheme || "light",
    reducedMotion: "reduce",
  });
  const page = await context.newPage();
  const consoleErrors = [];
  page.on("console", (m) => { if (m.type() === "error") consoleErrors.push(m.text().slice(0, 200)); });
  page.on("pageerror", (e) => consoleErrors.push(String(e.message || e).slice(0, 200)));
  await installHermeticNetworkFence(page, { baseUrl: app.baseUrl });
  return { context, page, consoleErrors };
}

try {
  /* 1. manifest */
  for (const path of ["/", "/privacy.html", "/terms.html"]) {
    const { context, page, consoleErrors } = await newPage();
    let manifestResponse = null;
    page.on("response", (r) => {
      if (r.url().includes("site.webmanifest")) manifestResponse = { status: r.status(), type: r.headers()["content-type"] };
    });
    await page.goto(app.baseUrl + path, { waitUntil: "load" });
    await page.waitForTimeout(800);
    const cdp = await context.newCDPSession(page);
    const got = await cdp.send("Page.getAppManifest");
    const data = got.data ? JSON.parse(got.data) : null;
    report.manifest.push({
      path,
      url: got.url.replace(app.baseUrl, ""),
      response: manifestResponse,
      errors: got.errors,
      name: data && data.name,
      display: data && data.display,
      icons: data && data.icons.map((i) => [i.src, i.sizes, i.purpose || "any"].join(" ")),
      manifestConsoleErrors: consoleErrors.filter((e) => /manifest/i.test(e)),
    });
    await context.close();
  }

  /* 2. first paint */
  for (const width of [1440, 390]) {
    for (const scheme of ["dark", "light"]) {
      for (const stored of [null, "paper", "night"]) {
        const { context, page } = await newPage({ width, scheme });
        await page.addInitScript((s) => {
          if (s) try { window.localStorage.setItem("jb-theme", s); } catch { /* blocked */ }
          window.__firstFrame = null;
          window.requestAnimationFrame(() => {
            const cs = window.getComputedStyle(document.documentElement);
            window.__firstFrame = {
              theme: document.documentElement.getAttribute("data-theme") || "paper",
              paper: cs.getPropertyValue("--jb-paper").trim(),
            };
          });
        }, stored);
        await page.goto(app.baseUrl + "/", { waitUntil: "load" });
        await page.waitForFunction(() => window.__firstFrame, null, { timeout: 10_000 });
        await page.waitForTimeout(600);
        const first = await page.evaluate(() => window.__firstFrame);
        const settled = await page.evaluate(() => ({
          theme: document.documentElement.getAttribute("data-theme") || "paper",
          choice: window.JobBoredTheme && window.JobBoredTheme.get(),
        }));
        const shot = `first-paint-${scheme}-${stored || "none"}-${width}.png`;
        await page.screenshot({ path: join(out, shot) });
        report.firstPaint.push({ width, os: scheme, stored, firstFrame: first, settled, shot });
        await context.close();
      }
    }
  }

  /* 3. install row */
  for (const [width, scheme, stored] of [[1440, "light", "paper"], [1440, "dark", "night"], [390, "light", "paper"], [390, "dark", "night"]]) {
    const { context, page } = await newPage({ width, scheme });
    await page.addInitScript((s) => { try { window.localStorage.setItem("jb-theme", s); } catch { /* blocked */ } }, stored);
    await page.goto(app.baseUrl + "/", { waitUntil: "load" });
    await page.waitForFunction(() => !!document.getElementById("settingsAppearanceRow"), null, { timeout: 10_000 });
    await page.evaluate(() => window.openCommandCenterSettingsModal());
    await page.locator("#settingsModal").waitFor({ state: "visible", timeout: 10_000 });
    const before = await page.evaluate(() => !!document.getElementById("settingsInstallRow"));
    await page.evaluate(() => {
      window.__prompted = 0;
      const e = new Event("beforeinstallprompt", { cancelable: true });
      e.prompt = () => { window.__prompted += 1; return Promise.resolve({ outcome: "dismissed" }); };
      e.userChoice = Promise.resolve({ outcome: "dismissed" });
      window.__bipDefaultPrevented = () => e.defaultPrevented;
      window.dispatchEvent(e);
    });
    const row = page.locator("#settingsInstallRow");
    await row.waitFor({ state: "visible", timeout: 5_000 });
    await row.scrollIntoViewIfNeeded();
    await page.waitForTimeout(300);
    const shot = `install-row-${stored}-${width}.png`;
    await page.locator("#settingsAppearanceRow").screenshot({ path: join(out, shot) });
    await page.screenshot({ path: join(out, "settings-" + shot) });
    const shown = await page.evaluate(() => {
      const r = document.getElementById("settingsInstallRow");
      const b = r.querySelector("button");
      const box = r.getBoundingClientRect();
      return {
        inAppearance: !!r.closest("#settingsAppearanceRow"),
        label: r.querySelector(".settings-install-row__label").textContent,
        button: b.textContent,
        buttonHeight: Math.round(b.getBoundingClientRect().height),
        overflowX: box.right > window.innerWidth,
        defaultPrevented: window.__bipDefaultPrevented(),
      };
    });
    await row.locator("button").click();
    await page.waitForTimeout(200);
    const afterClick = await page.evaluate(() => ({ prompted: window.__prompted, row: !!document.getElementById("settingsInstallRow") }));
    await page.evaluate(() => {
      const e = new Event("beforeinstallprompt", { cancelable: true });
      e.prompt = () => Promise.resolve();
      window.dispatchEvent(e);
    });
    const reoffered = await page.evaluate(() => !!document.getElementById("settingsInstallRow"));
    await page.evaluate(() => window.dispatchEvent(new Event("appinstalled")));
    const afterInstalled = await page.evaluate(() => !!document.getElementById("settingsInstallRow"));
    report.install.push({ width, theme: stored, before, shown, afterClick, reoffered, afterInstalled, shot });
    await context.close();
  }
} finally {
  await browser.close();
  await app.close();
}
writeFileSync(join(out, "probe.json"), JSON.stringify(report, null, 2) + "\n");
console.log(JSON.stringify(report, null, 2));
