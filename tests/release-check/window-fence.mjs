/* global location, Response -- the shim below runs in the app window's page */
/**
 * The fence for RC-9, the journey inside the packaged app's own window
 * (W4-S5). The driver reaches that window over the debugging port the app
 * opens in hold mode (desktop/smoke-hold.mjs smokeCdpSwitches).
 *
 * Two layers, because the window is not a Playwright-launched Chromium:
 *
 *   loopback     the same context-wide route as the Chromium pass
 *                (fence.mjs installReleaseFence): only the check ports,
 *                8644 re-pointed, host-acting dashboard calls stubbed.
 *   Google       the app's smoke session already cancels every Google
 *                address before any route sees it (desktop/window.mjs
 *                SMOKE_BLOCKED_GOOGLE_URLS), so the sample token never
 *                leaves the machine. The page's Sheets reads therefore get
 *                their sample answers from a fetch wrapper installed before
 *                the page's own scripts; a Sheets write is answered "{}" and
 *                recorded, and fails the run like any other Sheet write.
 *
 * Nothing here changes the app: the window, its preload, its session rules
 * and the bridge's smoke sign-in are the shipped ones.
 */
import { installReleaseFence } from "./fence.mjs";
import { DISPOSABLE_AUTH, PIPELINE_HEADERS, SHEET_TABS, sampleRows } from "./fixtures.mjs";

/** Where the wrapper keeps what it answered, read back by the spec. */
export const WINDOW_SHEETS_LOG = "__jbReleaseCheckSheets";

/**
 * Installed with addInitScript, so it runs in the page before its scripts.
 * Self-contained: it is serialised into the page.
 * @param {{ logKey: string, values: string[][], tabs: Array<{ properties: { title: string, sheetId: number } }>, columns: number, email: string }} data
 */
export function windowSheetsShim(data) {
  const log = { reads: /** @type {string[]} */ ([]), writes: /** @type {string[]} */ ([]) };
  Object.defineProperty(globalThis, data.logKey, { value: log, enumerable: false });
  const realFetch = globalThis.fetch.bind(globalThis);
  const json = (/** @type {unknown} */ body) => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
  globalThis.fetch = function releaseCheckFetch(input, init) {
    let url;
    try {
      url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url, location.href);
    } catch {
      return realFetch(input, init);
    }
    const method = String((init && init.method) || (typeof input === "object" && "method" in input ? input.method : "GET")).toUpperCase();
    const label = `${method} ${url.origin}${url.pathname}`;
    if (url.hostname === "www.googleapis.com" && url.pathname === "/oauth2/v3/userinfo") {
      log.reads.push(label);
      return Promise.resolve(json({ email: data.email, name: "Release Check" }));
    }
    if (url.hostname !== "sheets.googleapis.com") return realFetch(input, init);
    const path = decodeURIComponent(url.pathname);
    if (method === "GET") {
      log.reads.push(label);
      if (/\/values\/Pipeline/.test(path)) return Promise.resolve(json({ range: "Pipeline!A:ZZ", majorDimension: "ROWS", values: data.values }));
      if (/\/values:batchGet$/.test(path)) {
        return Promise.resolve(json({ valueRanges: url.searchParams.getAll("ranges").map((range) => ({ range, majorDimension: "ROWS", values: [] })) }));
      }
      if (/^\/v4\/spreadsheets\/[^/]+$/.test(path) && (url.searchParams.get("fields") || "").startsWith("sheets")) {
        return Promise.resolve(
          json({ sheets: data.tabs.map((s) => ({ properties: { ...s.properties, gridProperties: { rowCount: 100, columnCount: data.columns } } })) }),
        );
      }
      return Promise.resolve(json({ range: "", majorDimension: "ROWS", values: [] }));
    }
    if (method === "POST" && /\/developerMetadata:search$/.test(path)) {
      log.reads.push(label);
      return Promise.resolve(json({}));
    }
    log.writes.push(label);
    return Promise.resolve(json({}));
  };
}

/**
 * Fences the app window's context and page. Call before the window's next
 * navigation; the spec then reloads it so every request meets the fence.
 * @param {import("@playwright/test").BrowserContext} context the CDP-connected default context
 * @param {import("@playwright/test").Page} page the app window
 * @param {{ dashboard: number, api: number, worker: number }} ports
 */
export async function installWindowFence(context, page, ports) {
  const records = await installReleaseFence(context, ports, {});
  await page.addInitScript(windowSheetsShim, {
    logKey: WINDOW_SHEETS_LOG,
    values: [PIPELINE_HEADERS, ...sampleRows()],
    tabs: SHEET_TABS.sheets.map((s) => ({ properties: { ...s.properties } })),
    columns: PIPELINE_HEADERS.length,
    email: DISPOSABLE_AUTH.userEmail,
  });
  return records;
}
