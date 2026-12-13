/* W1-SRV-B, defect W1-2 and safe default S-5: the Mac app ships no browser, so when no path is set and
   Playwright's own build cannot start, PDFs are printed with an installed Chrome, Chromium or Edge. With none,
   nothing is printed and the answer says "Install Google Chrome so JobBored can create PDF files." No real
   browser is launched here: every launch goes to a stand-in that records its options. */
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import {
  PDF_BROWSER_MISSING, findInstalledBrowser, installedBrowserCandidates, openPdfSession, probePdfBrowser, renderPdfIfPossible,
} from "../server/materials-pdf.mjs";

/**
 * A Playwright stand-in: its own build is missing (launch without a path throws, as Playwright does), and any
 * launch with an executablePath succeeds.
 */
function playwrightWithoutItsBrowser() {
  /** @type {any[]} */
  const launches = [];
  const chromium = {
    launch: async (/** @type {any} */ options) => {
      launches.push(options);
      if (!options.executablePath) throw new Error("browserType.launch: Executable doesn't exist at /cache/chrome-headless-shell");
      return {
        newPage: async () => ({ setContent: async () => {}, pdf: async () => {}, close: async () => {} }),
        close: async () => {},
      };
    },
  };
  return { launches, importer: async () => ({ chromium }) };
}

describe("installed browser lookup", () => {
  it("looks for Chrome, Chromium and Edge in both Applications folders on a Mac, Chrome first", () => {
    const paths = installedBrowserCandidates({ platform: "darwin", home: "/Users/owner" }).map((entry) => entry.path);
    assert.deepEqual(paths, [
      "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
      "/Users/owner/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
      "/Applications/Chromium.app/Contents/MacOS/Chromium",
      "/Users/owner/Applications/Chromium.app/Contents/MacOS/Chromium",
      "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
      "/Users/owner/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
    ]);
  });

  it("finds the first one that exists, and nothing when none does", () => {
    const edgeOnly = (/** @type {string} */ path) => path.includes("Microsoft Edge.app") && path.startsWith("/Applications");
    assert.deepEqual(findInstalledBrowser({ platform: "darwin", home: "/Users/owner", exists: edgeOnly }), {
      name: "Microsoft Edge", path: "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
    });
    assert.equal(findInstalledBrowser({ platform: "darwin", home: "/Users/owner", exists: () => false }), null);
    assert.equal(findInstalledBrowser({ platform: "linux", exists: (path) => path === "/usr/bin/chromium" })?.name, "Chromium");
    const windows = findInstalledBrowser({ platform: "win32", env: { PROGRAMFILES: "C:\\Program Files" }, exists: (path) => path.endsWith("msedge.exe") });
    assert.deepEqual(windows, { name: "Microsoft Edge", path: "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe" });
  });
});

describe("printing without Playwright's own browser", () => {
  /** @type {string|undefined} */
  let configured;
  beforeEach(() => {
    configured = process.env.JOBBORED_CHROMIUM_PATH;
    delete process.env.JOBBORED_CHROMIUM_PATH;
  });
  afterEach(() => {
    if (configured === undefined) delete process.env.JOBBORED_CHROMIUM_PATH;
    else process.env.JOBBORED_CHROMIUM_PATH = configured;
  });
  const chrome = { name: "Google Chrome", path: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" };

  it("the probe falls back to an installed Chrome and says which browser it found", async () => {
    const fake = playwrightWithoutItsBrowser();
    const result = await probePdfBrowser({ playwrightImport: fake.importer, findBrowser: () => chrome });
    assert.deepEqual(result, { ok: true, browser: { name: "Google Chrome", source: "installed" } });
    assert.equal(fake.launches.length, 2);
    assert.equal(fake.launches[0].executablePath, undefined, "Playwright's own build is tried first");
    assert.equal(fake.launches[1].executablePath, chrome.path);
    assert.equal(fake.launches[1].headless, true, "the installed browser runs headless, never as a window");
  });

  it("with no browser at all the probe says to install Chrome", async () => {
    const fake = playwrightWithoutItsBrowser();
    const result = await probePdfBrowser({ playwrightImport: fake.importer, findBrowser: () => null });
    assert.deepEqual(result, { ok: false, missing: true, detail: PDF_BROWSER_MISSING });
    assert.equal(PDF_BROWSER_MISSING, "Install Google Chrome so JobBored can create PDF files.");
  });

  it("the renderer's session and the one-shot render print with the installed browser too", async () => {
    const fake = playwrightWithoutItsBrowser();
    const session = await openPdfSession({ playwrightImport: fake.importer, findBrowser: () => chrome });
    assert.ok(session, "a session opens on the installed browser");
    await session.close();
    assert.equal(fake.launches.at(-1).executablePath, chrome.path);
    const none = await openPdfSession({ playwrightImport: fake.importer, findBrowser: () => null });
    assert.equal(none, null, "with no browser, no session: no documents are written");
    const rendered = await renderPdfIfPossible("<p>hi</p>", "/nonexistent/out.pdf", { playwrightImport: fake.importer, findBrowser: () => chrome });
    assert.equal(rendered.skipped, false);
  });

  it("a configured path is used as given, with no lookup", async () => {
    process.env.JOBBORED_CHROMIUM_PATH = "/opt/chromium/chrome";
    const fake = playwrightWithoutItsBrowser();
    const result = await probePdfBrowser({ playwrightImport: fake.importer, findBrowser: () => assert.fail("no lookup with a configured path") });
    assert.deepEqual(result, { ok: true, browser: { name: "Configured browser", source: "configured" } });
    assert.deepEqual(fake.launches.map((options) => options.executablePath), ["/opt/chromium/chrome"]);
  });
});

describe("late launch", () => it("autopilot-w1-train-S1: a PDF session browser that arrives after the timeout is closed", async () => {
  let closes = 0;
  const importer = async () => ({
    chromium: {
      launch: async () => {
        await new Promise((resolve) => setTimeout(resolve, 80));
        return { close: async () => { closes += 1; }, newPage: async () => ({}) };
      },
    },
  });
  const session = await openPdfSession({ playwrightImport: importer, timeoutMs: 20 });
  assert.equal(session, null);
  await new Promise((resolve) => setTimeout(resolve, 150));
  assert.equal(closes, 1, "the late browser was closed");
}));
