/**
 * RC-8's view of the PDF browser's own network (C4). The refusing proxy
 * (egress-proxy.mjs) only sees a browser that honours HTTP_PROXY, and Chrome
 * on macOS does not, so a clean proxy log there proved nothing. This hook
 * gives every browser the API launches for PDF work a network log of its
 * own (--log-net-log), written by the browser's network stack, which the
 * driver reads after the inbox pass (pdfNetLogVerdict).
 *
 * server-fence.mjs installs it in the check stack's Node servers when
 * JOBBORED_RELEASE_CHECK_PDF_NETLOG_DIR is set. It wraps the Playwright that
 * server/materials-pdf.mjs imports, at the import, so the product's launch
 * code and launch options run unchanged; the wrapper only appends the
 * net-log arguments. Under the canary break "pdf-wall-off" it also removes
 * the product's wall (PDF_BROWSER_WALL), and RC-8 must catch it.
 *
 * C5: a clean log alone proved nothing on Linux. Playwright's headless shell
 * makes no background requests, so with the wall removed its log was as
 * empty as with the wall, and the canary went uncaught. So after each launch
 * the wrapper asks the new browser, in a context of its own that it closes
 * before the product sees the browser, for one URL on this computer (a
 * listener of the hook's own, WALL_PROBE_PATH). That request goes through the
 * browser's network stack, which writes down the proxy settings it took,
 * where it sent the request and what its resolver answered: the positive
 * proof RC-8 requires of every launch (pdf-browser-netlog.mjs wallProblems).
 * Without the wall the probe stays on this computer (Chrome never sends
 * loopback through a proxy by default), so even the canary sends nothing out.
 *
 * Test code only: never staged, never packaged (W4 2.3).
 */
import { existsSync, readdirSync, renameSync } from "node:fs";
import { registerHooks } from "node:module";
import { createServer } from "node:net";
import { join } from "node:path";

import { outsideAttempts, outsideProblems, readNetLog, WALL_PROBE_PATH, WALL_PROXY, wallEvidence, wallProblems } from "../pdf-browser-netlog.mjs";

export const PDF_NETLOG_DIR_ENV = "JOBBORED_RELEASE_CHECK_PDF_NETLOG_DIR";
export const WALL_OFF_BREAK = "pdf-wall-off";
const BREAK_ENV = "JOBBORED_RELEASE_CHECK_BREAK";
const HOOK_URL = import.meta.url;
const REAL_PARAM = "jobbored-pdf-netlog-real";
const PRODUCT_PDF_MODULE = /\/server\/materials-pdf\.mjs$/;
/** The flags that make the product's wall (server/materials-pdf.mjs); the canary break removes these. */
const WALL_FLAG = /^--(?:host-resolver-rules|proxy-server|proxy-bypass-list|webrtc-ip-handling-policy|force-webrtc-ip-handling-policy)=/;

let launches = 0;

/** Where one launch's net log goes. @param {string} dir @param {number} pid @param {number} seq */
export function netLogPath(dir, pid, seq) {
  return join(dir, `pdf-browser-${pid}-${seq}.json`);
}

/** A launch that failed keeps its log (if any) under this name: read for outside traffic, not for the wall probe. @param {string} dir @param {number} pid @param {number} seq */
export function failedLaunchPath(dir, pid, seq) {
  return join(dir, `failed-launch-${pid}-${seq}.json`);
}

/**
 * The product's launch options with this launch's net log added (and, for
 * the canary break, the wall removed).
 * @param {any} options
 * @param {{ dir: string, wallOff: boolean, seq: number, pid?: number }} how
 */
export function netLogLaunchOptions(options, { dir, wallOff, seq, pid = process.pid }) {
  const args = [...(options?.args || [])].filter((arg) => !(wallOff && WALL_FLAG.test(String(arg))));
  return {
    ...options,
    args: [...args, `--log-net-log=${netLogPath(dir, pid, seq)}`, "--net-log-capture-mode=Everything"],
  };
}

/** @type {Promise<number> | null} */
let probeListener = null;

/**
 * The port of the hook's own listener on 127.0.0.1, where the wall probe is
 * aimed: a port nothing else owns, that closes every connection it gets.
 */
export function probePort() {
  probeListener ??= new Promise((resolve, reject) => {
    const server = createServer((socket) => socket.destroy());
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.unref();
      resolve(/** @type {import("node:net").AddressInfo} */ (server.address()).port);
    });
  });
  return probeListener;
}

/**
 * Ask a freshly launched browser for the probe URL, in a context of its own,
 * closed before the product sees the browser. The answer is not used: the
 * browser's own log records what its network stack did with the request.
 * @param {any} browser
 * @param {number} port
 */
export async function probeWall(browser, port) {
  /** @type {any} */
  let context = null;
  try {
    context = await browser.newContext();
    const page = await context.newPage();
    await page.goto(`http://127.0.0.1:${port}${WALL_PROBE_PATH}`, { timeout: 10_000 }).catch(() => {});
  } catch {
    // No probe in the log fails RC-8 (wallProblems); the product's launch goes on.
  } finally {
    await context?.close().catch(() => {});
  }
}

/** @param {{ launch: Function }} chromium */
export function wrapChromium(chromium, env = process.env) {
  const dir = String(env[PDF_NETLOG_DIR_ENV] || "");
  const wallOff = env[BREAK_ENV] === WALL_OFF_BREAK;
  const launch = async (/** @type {any} */ options) => {
    const seq = ++launches;
    let browser;
    try {
      browser = await chromium.launch(netLogLaunchOptions(options, { dir, wallOff, seq }));
    } catch (error) {
      // The product falls back to another browser; this one never ran a page.
      try {
        renameSync(netLogPath(dir, process.pid, seq), failedLaunchPath(dir, process.pid, seq));
      } catch {
        // it left no log
      }
      throw error;
    }
    await probeWall(browser, await probePort());
    return browser;
  };
  return new Proxy(chromium, {
    get(target, prop) {
      if (prop === "launch") return launch;
      const value = Reflect.get(target, prop, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

/** The module served in place of playwright / playwright-core to materials-pdf.mjs. @param {string} realUrl */
export function shimSource(realUrl) {
  const real = JSON.stringify(realUrl);
  return [
    `import * as real from ${real};`,
    `import { wrapChromium } from ${JSON.stringify(HOOK_URL)};`,
    `export * from ${real};`,
    "export const chromium = wrapChromium(real.chromium ?? real.default?.chromium);",
    "export default real.default;",
    "",
  ].join("\n");
}

/** Install the import hook, once, when the driver asked for PDF net logs. */
export function installPdfNetLogHook(env = process.env) {
  if (!env[PDF_NETLOG_DIR_ENV]) return false;
  registerHooks({
    resolve(specifier, context, nextResolve) {
      if ((specifier === "playwright" || specifier === "playwright-core") && PRODUCT_PDF_MODULE.test(String(context.parentURL || ""))) {
        const resolved = nextResolve(specifier, context);
        return { url: `${HOOK_URL}?${REAL_PARAM}=${encodeURIComponent(resolved.url)}`, format: "module", shortCircuit: true };
      }
      return nextResolve(specifier, context);
    },
    load(url, context, nextLoad) {
      if (url.startsWith(`${HOOK_URL}?${REAL_PARAM}=`)) {
        const realUrl = decodeURIComponent(url.slice(url.indexOf("=") + 1));
        return { format: "module", source: shimSource(realUrl), shortCircuit: true };
      }
      return nextLoad(url, context);
    },
  });
  return true;
}

/**
 * What RC-8 says about the PDF browser's own network, launch by launch:
 * that its log shows the wall in force (wallProblems: the dead proxy, no
 * direct route, the resolver rule, the probe stopped), and every way it got
 * out, or would have (outsideProblems). A pass that printed a PDF but left
 * no log is blind, and says so. A launch that failed (the product then tries
 * another browser) is read for outside traffic only.
 * @param {string} dir
 * @param {{ printed: boolean }} pass
 * @returns {{ logs: number, stopped: number, problems: string[], detail: string }}
 */
export function pdfNetLogVerdict(dir, { printed }) {
  const all = dir && existsSync(dir) ? readdirSync(dir).sort() : [];
  const files = all.filter((f) => /^pdf-browser-.*\.json$/.test(f));
  const failed = all.filter((f) => /^failed-launch-.*\.json$/.test(f));
  /** @type {string[]} */
  const outside = [];
  /** @type {string[]} */
  const wall = [];
  /** @type {string[]} */
  const unwalled = [];
  /** @type {Set<string>} */
  const stopped = new Set();
  for (const file of [...files, ...failed]) {
    const launch = file.replace(/^(?:pdf-browser|failed-launch)-|\.json$/g, "");
    try {
      const log = readNetLog(join(dir, file));
      const found = outsideAttempts(log);
      for (const problem of outsideProblems(found)) if (!outside.includes(problem)) outside.push(problem);
      for (const url of found.requests) stopped.add(url);
      if (files.includes(file)) {
        const missing = wallProblems(wallEvidence(log));
        if (missing.length) unwalled.push(launch);
        for (const problem of missing) wall.push(`launch ${launch}: ${problem}`);
      }
    } catch (error) {
      outside.push(`${file} could not be read (${/** @type {Error} */ (error).message})`);
    }
  }
  if (printed && files.length === 0) outside.push("the PDF browser left no network log, so its traffic was not seen");
  // A launch without its wall first: it is the reason, whatever else got out.
  const problems = [...wall, ...outside];
  const launches = `${files.length} PDF browser launch${files.length === 1 ? "" : "es"}`;
  const detail = problems.length
    ? `${unwalled.length ? `${unwalled.length} of ${launches} ran without the wall, by its own network log` : "the PDF browser reached outside"}: ${problems.slice(0, 6).join("; ")}${problems.length > 6 ? `; and ${problems.length - 6} more` : ""}`
    : `${launches}, each with the wall in force by its own network log (every request sent to the dead proxy ${WALL_PROXY}, every name answered not-found); 0 outside connections or lookups; ${stopped.size} outside request${stopped.size === 1 ? "" : "s"} it started failed at the wall`;
  return { logs: files.length, stopped: stopped.size, problems, detail };
}
