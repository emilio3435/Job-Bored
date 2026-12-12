/* measureInPage, the fonts wait and rasterize run inside the Playwright page. */
/* global document, NodeFilter, Image */
import { existsSync } from "node:fs";
import { homedir, userInfo } from "node:os";
import { join } from "node:path";

const PDF_TIMEOUT_MS = 30_000;

/**
 * @param {Promise<T>} work
 * @param {number} ms
 * @returns {Promise<T>}
 * @template T
 */
function withTimeout(work, ms) {
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      reject(new Error("pdf_timeout"));
    }, ms);
  });
  // Timeout winners must not leave `work` as an unhandledRejection when
  // setContent/pdf reject later (Node 24 treats that as fatal).
  work.catch(() => {});
  return Promise.race([work, timeout]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

/**
 * HOLES S9: the full `playwright` package (a repo-root dev dependency) keeps
 * local dev on its own browser builds; the server image has only its own
 * playwright-core, so fall back to that.
 * @param {(name: string) => Promise<any>} [importImpl]
 * @returns {Promise<{ chromium: { launch: Function } }>}
 */
export async function importPlaywright(importImpl = (name) => import(name)) {
  try {
    return await importImpl("playwright");
  } catch {
    return importImpl("playwright-core");
  }
}

/**
 * C4: the PDF browser's network wall. Printing needs no network: the HTML is
 * set with page.setContent, its fonts are inlined, openPdfSession aborts every
 * request that is not data: or about:, and Playwright drives the browser over
 * a pipe, not a socket. No product path loads a URL in this browser, loopback
 * included, so the wall shuts the browser's network stack entirely, with two
 * locks, each of which stops a request on its own:
 *
 *   1. Name resolution: every name and every literal address, IPv4 or IPv6,
 *      loopback included, resolves to "not found". No DNS query is sent (the
 *      rule answers before the resolver, so neither the system resolver nor
 *      DNS over HTTPS is asked), and no socket is opened, whatever asked for
 *      it: the page, network time, sign-in, Safe Browsing, the component
 *      updater, variations, a future feature. It also stops the browser
 *      reaching a proxy named by the environment or the system, even one on
 *      this computer that would forward.
 *   2. Proxy: every request goes to a proxy at 127.0.0.1:0, where nothing can
 *      listen, and fails there; Chrome does not fall back to a direct
 *      connection. It replaces any proxy from the environment (HTTP_PROXY and
 *      the rest, which Chrome reads on Linux) or from the system settings
 *      (macOS, Windows). `<-loopback>` drops Chrome's built-in direct list,
 *      which would let loopback and link-local addresses (a cloud metadata
 *      server) go around the proxy.
 *
 * WebRTC's UDP does not use the proxy and, to a literal address, not the
 * resolver either. The IP handling policy disable_non_proxied_udp makes it
 * use the proxy only, so it gathers no route out. Chrome reads it as
 * `--webrtc-ip-handling-policy`, Playwright's headless shell only as
 * `--force-webrtc-ip-handling-policy` (measured: without that one the shell
 * sent STUN datagrams to a literal address), so both are passed. WebRTC
 * rests on this flag alone; no product page runs WebRTC.
 *
 * Chrome's own background features are still attempted under the wall and
 * fail (tests/pdf-browser-offline.test.mjs reads them from the browser's net
 * log); `--disable-background-networking` and the rest only make them fewer.
 */
export const PDF_BROWSER_WALL = Object.freeze([
  "--host-resolver-rules=MAP * ~NOTFOUND",
  "--proxy-server=http://127.0.0.1:0",
  "--proxy-bypass-list=<-loopback>",
  "--webrtc-ip-handling-policy=disable_non_proxied_udp",
  "--force-webrtc-ip-handling-policy=disable_non_proxied_udp",
]);

/** Fewer attempts for the wall to stop; none of these is what keeps a request in. */
const PDF_BROWSER_QUIET = Object.freeze(["--disable-background-networking", "--disable-domain-reliability", "--no-pings"]);

/**
 * HOLES S9: JOBBORED_CHROMIUM_PATH points Playwright at a system Chromium
 * (the Alpine image has no Playwright browser build). Every browser the
 * product starts (configured, Playwright's, installed) gets the wall above.
 */
export function launchOptions() {
  const executablePath = String(process.env.JOBBORED_CHROMIUM_PATH || "").trim();
  return {
    headless: true,
    ...(executablePath ? { executablePath } : {}),
    ...(process.env.JOBBORED_CHROMIUM_SANDBOX === "1" ? { chromiumSandbox: true } : {}),
    args: [
      ...PDF_BROWSER_WALL,
      ...PDF_BROWSER_QUIET,
      ...(process.env.JOBBORED_CHROMIUM_SINGLE_PROCESS === "1" ? ["--single-process"] : []),
    ],
  };
}

/** Safe default S-5: the sentence shown when no browser can print a PDF. */
export const PDF_BROWSER_MISSING = "Install Google Chrome so JobBored can create PDF files.";

/**
 * Which browser printed (or would print) a PDF: the path set in
 * JOBBORED_CHROMIUM_PATH, Playwright's own build, or a browser installed on
 * this computer.
 * @typedef {{ name: string, source: "configured" | "playwright" | "installed" }} PdfBrowser
 */
/** @typedef {{ name: string, path: string }} InstalledBrowser */

function accountHome() {
  try {
    return userInfo().homedir || homedir();
  } catch {
    return homedir();
  }
}

/**
 * Where Chrome, Chromium and Edge install themselves, in the order JobBored
 * prefers them. The Mac app ships no browser of its own (defect W1-2), so
 * these are what it prints with on a Mac without Playwright's cache. The
 * account's real home is used because the app may run with HOME elsewhere.
 * @param {{ platform?: string, env?: NodeJS.ProcessEnv, home?: string }} [options]
 * @returns {InstalledBrowser[]}
 */
export function installedBrowserCandidates({ platform = process.platform, env = process.env, home = accountHome() } = {}) {
  if (platform === "darwin") {
    return ["Google Chrome", "Chromium", "Microsoft Edge"].flatMap((name) => ["/Applications", join(home, "Applications")]
      .map((root) => ({ name, path: join(root, `${name}.app`, "Contents", "MacOS", name) })));
  }
  if (platform === "win32") {
    const roots = [env.PROGRAMFILES, env["PROGRAMFILES(X86)"], env.LOCALAPPDATA].filter((root) => typeof root === "string" && root);
    return /** @type {[string, string][]} */ ([
      ["Google Chrome", "Google\\Chrome\\Application\\chrome.exe"],
      ["Chromium", "Chromium\\Application\\chrome.exe"],
      ["Microsoft Edge", "Microsoft\\Edge\\Application\\msedge.exe"],
    ]).flatMap(([name, rest]) => roots.map((root) => ({ name, path: `${root}\\${rest}` })));
  }
  return /** @type {[string, string][]} */ ([
    ["Google Chrome", "/usr/bin/google-chrome"], ["Google Chrome", "/usr/bin/google-chrome-stable"],
    ["Chromium", "/usr/bin/chromium"], ["Chromium", "/usr/bin/chromium-browser"], ["Chromium", "/snap/bin/chromium"],
    ["Microsoft Edge", "/usr/bin/microsoft-edge"], ["Microsoft Edge", "/usr/bin/microsoft-edge-stable"],
  ]).map(([name, path]) => ({ name, path }));
}

/**
 * The first installed Chrome, Chromium or Edge, or null. Looks at files only;
 * nothing is launched.
 * @param {{ platform?: string, env?: NodeJS.ProcessEnv, home?: string, exists?: (path: string) => boolean }} [options]
 * @returns {InstalledBrowser | null}
 */
export function findInstalledBrowser({ exists = existsSync, ...options } = {}) {
  return installedBrowserCandidates(options).find((candidate) => exists(candidate.path)) ?? null;
}

/**
 * Launch the PDF browser. A configured path is used as given. Otherwise
 * Playwright's own build is tried first, so a computer that already prints
 * keeps printing exactly as before; when it cannot start (the Mac app has
 * none), an installed Chrome, Chromium or Edge is used (safe default S-5).
 * With none of them the error carries code `pdf_browser_missing`.
 * @param {{ launch: Function }} chromium
 * @param {() => InstalledBrowser | null} [findBrowser]
 * @returns {Promise<{ browser: any, found: PdfBrowser }>}
 */
export async function launchPdfBrowser(chromium, findBrowser = findInstalledBrowser) {
  const options = launchOptions();
  if (options.executablePath) return { browser: await chromium.launch(options), found: { name: "Configured browser", source: "configured" } };
  try {
    return { browser: await chromium.launch(options), found: { name: "Playwright Chromium", source: "playwright" } };
  } catch (error) {
    const installed = findBrowser();
    if (!installed) throw Object.assign(new Error(PDF_BROWSER_MISSING), { code: "pdf_browser_missing", cause: error });
    return {
      browser: await chromium.launch({ ...options, executablePath: installed.path }),
      found: { name: installed.name, source: "installed" },
    };
  }
}

/**
 * HOLES HOST /health?deep=1 and the unattended run: can this host launch the
 * PDF browser, and which one? Launches and closes it with the renderer's own
 * options; a path guess would miss the headless shell Playwright actually
 * runs. Never throws. `missing` means no browser was found at all.
 * @param {{ playwrightImport?: () => Promise<{ chromium: { launch: Function } }>, timeoutMs?: number, findBrowser?: () => InstalledBrowser | null }} [options]
 * @returns {Promise<{ ok: boolean, detail?: string, browser?: PdfBrowser, missing?: boolean }>}
 */
export async function probePdfBrowser(options = {}) {
  const result = await probeOnce(options);
  lastProbe = { ...result, at: Date.now() };
  return result;
}

/** @type {({ ok: boolean, detail?: string, browser?: PdfBrowser, missing?: boolean, at: number }) | null} */
let lastProbe = null;

/**
 * What the last launch check in this process found, or null before the first. Reading it launches
 * nothing, so a health GET (which any web page can fire) reports this instead of probing (W1 B1).
 */
export function lastPdfProbe() {
  return lastProbe;
}

/** @param {Parameters<typeof probePdfBrowser>[0]} options @returns {ReturnType<typeof probePdfBrowser>} */
async function probeOnce(options = {}) {
  ensureBrowsersPath();
  const load = options.playwrightImport || (() => importPlaywright());
  /** @type {{ launch: Function }} */
  let chromium;
  try {
    ({ chromium } = await load());
  } catch {
    return { ok: false, detail: "playwright is not installed" };
  }
  const launching = Promise.resolve().then(() => launchPdfBrowser(chromium, options.findBrowser));
  let launched;
  try {
    launched = await withTimeout(launching, options.timeoutMs || PDF_TIMEOUT_MS);
  } catch (error) {
    /* Closes it even when it comes up after the timeout. */
    launching.then((late) => late.browser.close(), () => {}).catch(() => {});
    if (/** @type {{ code?: string }} */ (error)?.code === "pdf_browser_missing") return { ok: false, missing: true, detail: PDF_BROWSER_MISSING };
    return { ok: false, detail: "the browser did not launch" };
  }
  /* Awaited: Playwright holds a SIGTERM handler until the browser is gone. */
  try {
    await launched.browser.close();
  } catch {
    // it launched, which is what this answers
  }
  return { ok: true, browser: launched.found };
}

/**
 * Optional Playwright PDF render. Missing Playwright, a launch/render
 * failure, or a timeout returns `{ skipped: true, note: "pdf_skipped" }`
 * and never throws.
 *
 * @param {string} html
 * @param {string} outPath
 * @param {{
 *   playwrightImport?: () => Promise<{ chromium: { launch: Function } }>,
 *   timeoutMs?: number,
 *   findBrowser?: () => InstalledBrowser | null,
 * }} [options]
 * @returns {Promise<{ skipped: boolean, path?: string, note?: string }>}
 */
export async function renderPdfIfPossible(html, outPath, options = {}) {
  const load = options.playwrightImport || (() => importPlaywright());
  const timeoutMs =
    typeof options.timeoutMs === "number" && Number.isFinite(options.timeoutMs) && options.timeoutMs > 0
      ? options.timeoutMs
      : PDF_TIMEOUT_MS;
  /** @type {() => Promise<unknown>} */
  let closeBrowser = async () => {};
  try {
    await withTimeout(
      (async () => {
        const { chromium } = await load();
        const { browser: launched } = await launchPdfBrowser(chromium, options.findBrowser);
        closeBrowser = () => launched.close();
        const page = await launched.newPage();
        await page.setContent(html, { waitUntil: "load" });
        await page.pdf({ path: outPath, format: "Letter", printBackground: true, tagged: true });
      })(),
      timeoutMs,
    );
    return { skipped: false, path: outPath };
  } catch {
    return { skipped: true, note: "pdf_skipped" };
  } finally {
    try {
      await closeBrowser();
    } catch {
      // ignore
    }
  }
}

/**
 * @typedef {object} LayoutMeasurement
 * @property {boolean} fits
 * @property {number} scrollHeight
 * @property {number} clientHeight
 * @property {number} lastTextBottom px from the top of the viewport
 * @property {number} limit px: the sheet's bottom edge less the family's bottom margin
 * @property {number} blockedRequests requests the page tried to make off the machine
 */

/**
 * @typedef {object} PdfSession
 * @property {(html: string, opts?: { bottomMarginIn?: number }) => Promise<LayoutMeasurement>} measure
 * @property {(html: string, outPath: string) => Promise<{ path: string, pages: number, blockedRequests: number, type3Fonts?: number, tagged?: boolean }>} pdf
 * @property {(src: string) => Promise<string>} rasterize an SVG data: URI as a PNG data: URI
 * @property {() => Promise<void>} close
 */

/**
 * Count Type3 fonts in PDF bytes. Chromium falls back to Type3 for a font it
 * cannot embed (every variable font), and Type3 text extracts with words
 * split apart, so a materials PDF should have none.
 * @param {Buffer} bytes
 */
export function pdfType3FontCount(bytes) {
  return (bytes.toString("latin1").match(/\/Subtype\s*\/Type3\b/g) || []).length;
}

/** Count /Type /Page objects in PDF bytes. */
/** @param {Buffer} bytes */
export function pdfPageCount(bytes) {
  return (bytes.toString("latin1").match(/\/Type\s*\/Page\b/g) || []).length;
}

/**
 * Layout measurement, run inside the page (visual spec §9.2 rule 4): the
 * sheet must not overflow (scrollHeight equals clientHeight) and the last
 * text box must end inside the family's bottom margin. A visually hidden
 * duplicate (the ATS copy of a wordmark's name) is not a layout box.
 *
 * @param {number} bottomMarginPx
 */
function measureInPage(bottomMarginPx) {
  const sheet = document.querySelector("article.page");
  if (!sheet) return { scrollHeight: 0, clientHeight: 0, lastTextBottom: 0, limit: 0 };
  const rect = sheet.getBoundingClientRect();
  const limit = rect.top + sheet.clientHeight - bottomMarginPx;
  let last = 0;
  const walker = document.createTreeWalker(sheet, NodeFilter.SHOW_TEXT);
  const range = document.createRange();
  while (walker.nextNode()) {
    const node = walker.currentNode;
    if (!node.textContent || !node.textContent.trim()) continue;
    const parent = node.parentElement;
    if (parent && parent.closest(".visually-dup")) continue;
    range.selectNodeContents(node);
    for (const box of range.getClientRects()) {
      if (box.height > 0 && box.bottom > last) last = box.bottom;
    }
  }
  return { scrollHeight: sheet.scrollHeight, clientHeight: sheet.clientHeight, lastTextBottom: last, limit };
}

/**
 * Playwright keeps its browsers under the user's home cache. A process
 * that runs with HOME pointed elsewhere (a sandboxed or copied profile)
 * would look in the wrong place and find no browser. When HOME is not the
 * account's real home and PLAYWRIGHT_BROWSERS_PATH is unset, point it at
 * the real cache if one exists.
 * @param {NodeJS.ProcessEnv} [env]
 */
export function ensureBrowsersPath(env = process.env) {
  if (env.PLAYWRIGHT_BROWSERS_PATH) return env.PLAYWRIGHT_BROWSERS_PATH;
  let realHome = "";
  try {
    realHome = userInfo().homedir;
  } catch {
    return "";
  }
  if (!realHome || realHome === homedir()) return "";
  const candidates = [
    join(realHome, "Library", "Caches", "ms-playwright"),
    join(realHome, ".cache", "ms-playwright"),
    join(realHome, "AppData", "Local", "ms-playwright"),
  ];
  const found = candidates.find((path) => existsSync(path));
  if (found) env.PLAYWRIGHT_BROWSERS_PATH = found;
  return found || "";
}

/**
 * One headless browser for a whole fit → render pass, so the fit loop can
 * measure, trim and re-measure without relaunching. Every request that is
 * not a data: or about: URL is aborted and counted: a render never touches
 * the network (rule 5). Returns null when Playwright is unavailable, and
 * callers then record the fit as unmeasured instead of guessing.
 *
 * @param {{ playwrightImport?: () => Promise<{ chromium: { launch: Function } }>, timeoutMs?: number, findBrowser?: () => InstalledBrowser | null }} [options]
 * @returns {Promise<PdfSession | null>}
 */
export async function openPdfSession(options = {}) {
  ensureBrowsersPath();
  const load = options.playwrightImport || (() => importPlaywright());
  const timeoutMs =
    typeof options.timeoutMs === "number" && Number.isFinite(options.timeoutMs) && options.timeoutMs > 0
      ? options.timeoutMs
      : PDF_TIMEOUT_MS;
  /** @type {{ newPage: Function, close: Function } | null} */
  let browser = null;
  try {
    const { chromium } = await withTimeout(load(), timeoutMs);
    const launching = launchPdfBrowser(chromium, options.findBrowser);
    try {
      browser = (await withTimeout(launching, timeoutMs)).browser;
    } catch (error) {
      /* As in the probe: a browser that comes up after the timeout is closed, not left running. */
      launching.then((late) => late.browser.close(), () => {}).catch(() => {});
      throw error;
    }
  } catch {
    return null;
  }
  const launched = /** @type {{ newPage: Function, close: Function }} */ (browser);
  /** @type {Map<string, string>} */
  const rasterCache = new Map();
  const singleProcess = process.env.JOBBORED_CHROMIUM_SINGLE_PROCESS === "1";
  /** @type {{ page: any, blocked: { count: number } } | undefined} */
  let sharedPage;

  /**
   * @param {string} html
   * @returns {Promise<{ page: any, blocked: { count: number } }>}
   */
  async function openPage(html) {
    if (!sharedPage) {
      const page = await launched.newPage({ viewport: { width: 816, height: 1056 } });
      const blocked = { count: 0 };
      if (typeof page.route === "function") {
        await page.route("**/*", (/** @type {any} */ route) => {
          const url = String(route.request().url());
          if (url.startsWith("data:") || url.startsWith("about:")) return route.continue();
          blocked.count += 1;
          return route.abort();
        });
      }
      if (typeof page.emulateMedia === "function") await page.emulateMedia({ media: "print" });
      if (singleProcess) sharedPage = { page, blocked };
      else return await loadPage({ page, blocked }, html);
    }
    return await loadPage(sharedPage, html);
  }

  /** @param {{ page: any, blocked: { count: number } }} slot @param {string} html */
  async function loadPage(slot, html) {
    const { page, blocked } = slot;
    blocked.count = 0;
    await page.setContent(html, { waitUntil: "load" });
    if (typeof page.evaluate === "function") {
      await page.evaluate(() => document.fonts && document.fonts.ready.then(() => true));
    }
    return slot;
  }

  /** @param {any} page */
  async function release(page) {
    // Single-process Chromium can exit when its last context closes.
    if (!singleProcess) await page.close();
  }

  return {
    async measure(html, opts = {}) {
      const bottomMarginPx = Math.round((opts.bottomMarginIn ?? 0.3) * 96);
      return withTimeout((async () => {
        const { page, blocked } = await openPage(html);
        try {
          const m = await page.evaluate(measureInPage, bottomMarginPx);
          const fits = m.scrollHeight <= m.clientHeight + 1 && m.lastTextBottom <= m.limit + 0.5;
          return { ...m, fits, blockedRequests: blocked.count };
        } finally {
          await release(page);
        }
      })(), timeoutMs);
    },
    async pdf(html, outPath) {
      return withTimeout((async () => {
        const { page, blocked } = await openPage(html);
        try {
          await page.pdf({ path: outPath, width: "8.5in", height: "11in", printBackground: true, preferCSSPageSize: true, tagged: true });
        } finally {
          await release(page);
        }
        const { readFile } = await import("node:fs/promises");
        const bytes = await readFile(outPath);
        return {
          path: outPath,
          pages: pdfPageCount(bytes),
          blockedRequests: blocked.count,
          type3Fonts: pdfType3FontCount(bytes),
          tagged: /\/StructTreeRoot\b/.test(bytes.toString("latin1")),
        };
      })(), timeoutMs);
    },
    /* Chrome prints an SVG <img> as vectors, <text> included, so a
       generated monogram or wordmark would put its letters into the PDF
       text layer beside the employer's real name. Logos contribute no text:
       an SVG mark is drawn to a canvas at 4x its largest print size and
       embedded as a PNG, same pixels, no glyphs. */
    async rasterize(src) {
      if (!/^data:image\/svg\+xml/i.test(src)) return src;
      const cached = rasterCache.get(src);
      if (cached) return cached;
      const { page } = await openPage("<!doctype html>");
      try {
        const png = await withTimeout(page.evaluate(async (/** @type {string} */ svg) => {
          const img = new Image();
          img.src = svg;
          await img.decode();
          const w = img.naturalWidth || 300;
          const h = img.naturalHeight || 150;
          const scale = 384 / h;
          const canvas = document.createElement("canvas");
          canvas.width = Math.max(1, Math.round(w * scale));
          canvas.height = 384;
          const ctx = canvas.getContext("2d");
          if (!ctx) return svg;
          ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
          return canvas.toDataURL("image/png");
        }, src), timeoutMs);
        rasterCache.set(src, png);
        return png;
      } finally {
        await release(page);
      }
    },
    async close() {
      try {
        await launched.close();
      } catch {
        // ignore
      }
    },
  };
}
