/**
 * The browser half of the release check's network fence (W4 3.4). One
 * page.route("**\/*") handler, rules in a fixed order:
 *
 *   dashboard GET/HEAD          continue (config.js is never replaced)
 *   dashboard other methods     503 stub, recorded in hostWritesStubbed
 *   loopback :3847 / :8644      re-pointed to the check API / worker
 *   loopback :8080              aborted, recorded in livePortHits (a failure)
 *   check API / worker          continue
 *   sheets.googleapis.com       sample rows; any write recorded in sheetWrites
 *   Google sign-in, fonts       stubs
 *   anything else               aborted; a non-GET is recorded in
 *                               externalWritesBlocked (a failure)
 *
 * The server half (server-fence.mjs, egress-proxy.mjs) covers what the check
 * stack itself sends, including subprocesses.
 */
import { DISPOSABLE_AUTH, PIPELINE_HEADERS, SHEET_TABS, sampleRows } from "./fixtures.mjs";

/** Canary breaks (canary.mjs). Read only here and by the source-mode driver. */
export const BREAKS = Object.freeze(["switch-off", "api-unmounted", "server-egress"]);
export const BREAK_ENV = "JOBBORED_RELEASE_CHECK_BREAK";

export const LIVE_PORTS = Object.freeze({ dashboard: 8080, api: 3847, worker: 8644 });
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]", "::1"]);

const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-headers": "authorization, content-type, x-goog-api-client",
  "access-control-allow-methods": "GET, POST, PUT, OPTIONS",
};

/** @param {URL} url */
function isLoopback(url) {
  return LOOPBACK_HOSTS.has(url.hostname);
}

/** @param {URL} url */
function effectivePort(url) {
  if (url.port) return Number(url.port);
  return url.protocol === "https:" ? 443 : 80;
}

/**
 * The sample answer for a Sheets API call, or null when the request is a
 * write the journey should never make.
 * @param {string} method
 * @param {URL} url
 */
export function sheetsAnswer(method, url) {
  const path = decodeURIComponent(url.pathname);
  if (method === "GET") {
    if (/\/values\/Pipeline/.test(path)) {
      return { range: "Pipeline!A:ZZ", majorDimension: "ROWS", values: [PIPELINE_HEADERS, ...sampleRows()] };
    }
    if (/\/values:batchGet$/.test(path)) {
      return { valueRanges: url.searchParams.getAll("ranges").map((range) => ({ range, majorDimension: "ROWS", values: [] })) };
    }
    if (/^\/v4\/spreadsheets\/[^/]+$/.test(path) && (url.searchParams.get("fields") || "").startsWith("sheets")) {
      return {
        sheets: SHEET_TABS.sheets.map((s) => ({
          properties: { ...s.properties, gridProperties: { rowCount: 100, columnCount: PIPELINE_HEADERS.length } },
        })),
      };
    }
    return { range: "", majorDimension: "ROWS", values: [] };
  }
  if (method === "POST" && /\/developerMetadata:search$/.test(path)) return {};
  return null;
}

function gsiStub() {
  return `window.google = { accounts: { oauth2: {
    initTokenClient: function () { return { requestAccessToken: function () {} }; },
    revoke: function (_token, callback) { if (callback) callback(); }
  } } };`;
}

/**
 * @param {import("@playwright/test").Page} page
 * @param {{ dashboard: number, api: number, worker: number }} ports
 * @param {{ breakName?: string }} [options]
 */
export async function installReleaseFence(page, ports, options = {}) {
  const breakName = options.breakName || "";
  const records = {
    repointed: 0,
    externalBlocked: /** @type {string[]} */ ([]),
    hostWritesStubbed: /** @type {string[]} */ ([]),
    sheetWrites: /** @type {string[]} */ ([]),
    livePortHits: /** @type {string[]} */ ([]),
    externalWritesBlocked: /** @type {string[]} */ ([]),
    configReplaced: false,
  };
  const target = { [LIVE_PORTS.api]: ports.api, [LIVE_PORTS.worker]: ports.worker };

  await page.route("**/*", async (route) => {
    const request = route.request();
    const method = request.method();
    const url = new URL(request.url());
    if (url.protocol !== "http:" && url.protocol !== "https:") return route.continue();
    const port = effectivePort(url);
    const label = `${method} ${url.origin}${url.pathname}`;

    if (isLoopback(url)) {
      if (port === ports.dashboard) {
        if (method === "GET" || method === "HEAD") {
          if (url.pathname === "/config.js" && breakName === "switch-off") {
            // Canary only: the real file, with the page switch turned off after it.
            const response = await route.fetch();
            const body = `${await response.text()}\n;window.COMMAND_CENTER_CONFIG.roleWorkflowEnabled = false;\n`;
            records.configReplaced = true;
            return route.fulfill({ response, body });
          }
          return route.continue();
        }
        // Same rule as the hermetic harness: a browser suite never reaches a
        // dashboard route that acts on the host (/__proxy/*, /profile*, chat).
        records.hostWritesStubbed.push(label);
        return route.fulfill({
          status: 503,
          contentType: "application/json",
          body: JSON.stringify({ ok: false, releaseCheck: true }),
        });
      }
      if (port === LIVE_PORTS.api || port === LIVE_PORTS.worker) {
        // The page hard-codes the default API and worker ports; on this Mac
        // those are the owner's live servers. Send them to the check stack.
        const moved = new URL(url.href);
        moved.hostname = "127.0.0.1";
        moved.port = String(target[port]);
        records.repointed += 1;
        return route.continue({ url: moved.href });
      }
      if (port === LIVE_PORTS.dashboard) {
        records.livePortHits.push(label);
        return route.abort("blockedbyclient");
      }
      if (port === ports.api || port === ports.worker) return route.continue();
    }

    const host = url.hostname;
    if (method === "OPTIONS" && /(^|\.)googleapis\.com$|^accounts\.google\.com$/.test(host)) {
      return route.fulfill({ status: 204, headers: CORS });
    }
    if (host === "sheets.googleapis.com") {
      const answer = sheetsAnswer(method, url);
      if (answer === null) {
        records.sheetWrites.push(label);
        return route.fulfill({ status: 200, contentType: "application/json", headers: CORS, body: "{}" });
      }
      return route.fulfill({ status: 200, contentType: "application/json", headers: CORS, body: JSON.stringify(answer) });
    }
    if (host === "accounts.google.com" && url.pathname === "/gsi/client") {
      return route.fulfill({ status: 200, contentType: "application/javascript", headers: CORS, body: gsiStub() });
    }
    if (host === "www.googleapis.com" && url.pathname === "/oauth2/v3/userinfo") {
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        headers: CORS,
        body: JSON.stringify({ email: DISPOSABLE_AUTH.userEmail, name: "Release Check" }),
      });
    }
    if (host === "fonts.googleapis.com" || host === "fonts.gstatic.com") {
      return route.fulfill({ status: 200, contentType: url.pathname.endsWith(".css") ? "text/css" : "application/octet-stream", body: "" });
    }
    // Nothing leaves the machine. Reading is reported; sending is a failure.
    if (method === "GET" || method === "HEAD") records.externalBlocked.push(label);
    else records.externalWritesBlocked.push(label);
    return route.abort("blockedbyclient");
  });

  return records;
}

/** The lists that fail the run when not empty. */
export const FORBIDDEN_LISTS = Object.freeze(["livePortHits", "sheetWrites", "externalWritesBlocked"]);
