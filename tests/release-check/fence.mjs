/**
 * The browser half of the release check's network fence (W4 3.4). One
 * context-wide route("**\/*") handler (Sol W4-B5: a page route misses a
 * popup's first request), rules in a fixed order:
 *
 *   dashboard /__proxy/* reads  the worker port is pinned to the check
 *                               worker (missing, 8644, or anything the
 *                               dashboard reads as 8644) or refused as a
 *                               live-port hit; ngrok-tunnels and
 *                               discovery-state (both reach 4040 from the
 *                               dashboard process) are answered here
 *                               (Sol W4-B4)
 *   dashboard GET/HEAD          passed (config.js is never replaced)
 *   dashboard other methods     503 stub, recorded in hostWritesStubbed
 *   loopback :8644              re-pointed to the check worker
 *   any other loopback port     aborted, recorded in livePortHits (a failure):
 *                               8080 and 3847 are the owner's live servers,
 *                               and only the check ports are ours (Sol W4-B4)
 *   check API / worker          passed
 *   sheets.googleapis.com       sample rows; any write recorded in sheetWrites
 *   Google sign-in, fonts       stubs
 *   anything else               aborted; a non-GET is recorded in
 *                               externalWritesBlocked (a failure)
 *
 * A route sees only a request's first URL: Chromium follows a redirect on
 * its own (Sol W4-B5). So the browser is launched with an allowlisting proxy
 * as its only way out, loopback included (egress-proxy.mjs
 * startAllowlistProxy, set up by the driver): a request that reaches the
 * network is forwarded only to a check port, and anything else, redirect
 * destinations included, is recorded and refused there. Service workers are
 * blocked in playwright.config.mjs.
 *
 * The server half (server-fence.mjs, egress-proxy.mjs) covers what the check
 * stack itself sends, including subprocesses.
 */
import { DISPOSABLE_AUTH, PIPELINE_HEADERS, SHEET_TABS, sampleRows } from "./fixtures.mjs";

/** Canary breaks (canary.mjs). Read only here and by the source-mode driver. */
export const BREAKS = Object.freeze(["switch-off", "api-unmounted", "server-egress", "inbox-unregistered", "pdf-wall-off"]);
/** The one packaged-mode break: RC-9's window is pointed where the bridge is withheld (canary.mjs). */
export const PACKAGED_BREAKS = Object.freeze(["window-bridge-missing"]);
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

/** Dashboard reads that take the worker's port, explicitly or by fallback (dev-server.mjs). */
const PORT_READS = new Set(["/__proxy/local-health", "/__proxy/discovery-health"]);

/**
 * The port the dashboard itself will connect to for a ?port= value, read the
 * way dev-server.mjs resolveDiscoveryWorkerPort reads it: parseInt, and an
 * unusable or missing value falls back toward the live worker (8644). The
 * fence must agree with that reading, not with Number(): "0x4ab2" is 19122 to
 * Number but 8644 to the dashboard (Sol W4-B4).
 * @param {string | null} raw
 */
export function dashboardPortFor(raw) {
  const text = String(raw ?? "").trim();
  if (!text) return LIVE_PORTS.worker;
  const port = Number.parseInt(text, 10);
  return Number.isInteger(port) && port > 0 && port < 65536 ? port : LIVE_PORTS.worker;
}

/**
 * The discovery-state answer for the check stack: the check worker is up and
 * there is no tunnel. The real handler probes ngrok's inspector on 4040, the
 * owner's live service, so it is never reached (Sol W4-B4).
 * @param {{ worker: number }} ports
 */
export function discoveryStateFixture(ports) {
  return {
    ok: true,
    releaseCheck: true,
    envSources: {},
    worker: { up: true, port: ports.worker, originAllowed: true },
    ngrok: { up: false },
    cloudflared: { up: false },
    relay: { reachable: false },
    recommendation: "ready",
  };
}

/**
 * What the fence does with a dashboard GET/HEAD /__proxy/* read.
 *   fixture  answered here; the dashboard never sees it
 *   pass     sent on, to `url` when the worker port had to be pinned
 *   refuse   a port that is neither the check worker nor the live worker
 * @param {URL} url
 * @param {{ worker: number }} ports
 * @returns {{ action: "fixture", body: unknown } | { action: "pass", url?: string } | { action: "refuse", asked: string }}
 */
export function dashboardProxyRead(url, ports) {
  if (url.pathname === "/__proxy/ngrok-tunnels") return { action: "fixture", body: { tunnels: [] } };
  if (url.pathname === "/__proxy/discovery-state") return { action: "fixture", body: discoveryStateFixture(ports) };
  const asked = url.searchParams.get("port");
  if (asked === null && !PORT_READS.has(url.pathname)) return { action: "pass" };
  const resolved = dashboardPortFor(asked);
  if (resolved !== ports.worker && resolved !== LIVE_PORTS.worker) return { action: "refuse", asked: String(asked) };
  if (asked === String(ports.worker)) return { action: "pass" };
  // Missing, the live port, or anything the dashboard would read as the live
  // port: pin it to the check worker in a form both sides read the same way.
  const moved = new URL(url.href);
  moved.searchParams.set("port", String(ports.worker));
  return { action: "pass", url: moved.href };
}

/**
 * What the fence does with a loopback request that is not for the check
 * dashboard. The app's page follows its own API port (W3-S1), so a request
 * to 3847 is the page reaching the owner's live API: a failure, never a
 * re-point (conflict C-11). The worker's 8644 is still hard-coded in page
 * scripts the app does not own, so it alone is moved to the check worker.
 * Any other loopback port is a live-port hit too (Sol W4-B4): only the
 * check ports are this run's.
 * @param {number} port
 * @param {{ dashboard: number, api: number, worker: number }} ports
 * @returns {"repoint-worker" | "live-port" | "continue"}
 */
export function loopbackRule(port, ports) {
  if (port === LIVE_PORTS.worker) return "repoint-worker";
  if (port === ports.api || port === ports.worker) return "continue";
  return "live-port";
}

/**
 * Let the request go on (to its own URL or a re-pointed one). It leaves
 * through Chromium's network stack, so it meets the allowlisting proxy the
 * browser is launched with; so does any redirect it is answered with.
 * @param {import("@playwright/test").Route} route
 * @param {string} [url]
 */
function pass(route, url) {
  return url ? route.continue({ url }) : route.continue();
}

/**
 * @param {import("@playwright/test").Page | import("@playwright/test").BrowserContext} where a page (its whole context is fenced) or a context
 * @param {{ dashboard: number, api: number, worker: number }} ports
 * @param {{ breakName?: string }} [options]
 */
export async function installReleaseFence(where, ports, options = {}) {
  const context = "context" in where && typeof where.context === "function" ? where.context() : /** @type {import("@playwright/test").BrowserContext} */ (where);
  const breakName = options.breakName || "";
  const records = {
    repointed: 0,
    externalBlocked: /** @type {string[]} */ ([]),
    hostWritesStubbed: /** @type {string[]} */ ([]),
    sheetWrites: /** @type {string[]} */ ([]),
    livePortHits: /** @type {string[]} */ ([]),
    externalWritesBlocked: /** @type {string[]} */ ([]),
    proxyReadsStubbed: /** @type {string[]} */ ([]),
    configReplaced: false,
  };

  await context.route("**/*", async (route) => {
    const request = route.request();
    const method = request.method();
    const url = new URL(request.url());
    if (url.protocol !== "http:" && url.protocol !== "https:") return route.continue();
    const port = effectivePort(url);
    const label = `${method} ${url.origin}${url.pathname}`;

    if (isLoopback(url)) {
      if (port === ports.dashboard) {
        if (url.pathname.startsWith("/__proxy/") && (method === "GET" || method === "HEAD")) {
          // The dashboard serves these reads by connecting to other loopback
          // ports from its own process, outside Chromium and its proxy; in a
          // packaged run nothing fences that process (Sol W4-B4).
          const decision = dashboardProxyRead(url, ports);
          if (decision.action === "fixture") {
            records.proxyReadsStubbed.push(label);
            return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(decision.body) });
          }
          if (decision.action === "refuse") {
            records.livePortHits.push(`${label}?port=${decision.asked}`);
            return route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ ok: false, releaseCheck: true }) });
          }
          if (decision.url) {
            records.repointed += 1;
            return pass(route, decision.url);
          }
        }
        if (method === "GET" || method === "HEAD") {
          if (url.pathname === "/config.js" && breakName === "switch-off") {
            // Canary only: the real file, with the page switch turned off after it.
            const response = await route.fetch();
            const body = `${await response.text()}\n;window.COMMAND_CENTER_CONFIG.roleWorkflowEnabled = false;\n`;
            records.configReplaced = true;
            return route.fulfill({ response, body });
          }
          if (url.pathname === "/inbox-data.js" && breakName === "inbox-unregistered") {
            // Canary only: the inbox provider's script arrives empty, so
            // window.JobBoredInbox is never registered. RC-8 must fail.
            return route.fulfill({ status: 200, contentType: "application/javascript", body: "/* release check canary: inbox provider removed */\n" });
          }
          return pass(route);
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
      const rule = loopbackRule(port, ports);
      if (rule === "repoint-worker") {
        const moved = new URL(url.href);
        moved.hostname = "127.0.0.1";
        moved.port = String(ports.worker);
        records.repointed += 1;
        return pass(route, moved.href);
      }
      if (rule === "continue") return pass(route);
      records.livePortHits.push(label);
      return route.abort("blockedbyclient");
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
