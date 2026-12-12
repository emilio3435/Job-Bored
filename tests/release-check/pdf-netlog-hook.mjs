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
 * Test code only: never staged, never packaged (W4 2.3).
 */
import { existsSync, readdirSync } from "node:fs";
import { registerHooks } from "node:module";
import { join } from "node:path";

import { outsideAttempts, outsideProblems, readNetLog } from "../pdf-browser-netlog.mjs";

export const PDF_NETLOG_DIR_ENV = "JOBBORED_RELEASE_CHECK_PDF_NETLOG_DIR";
export const WALL_OFF_BREAK = "pdf-wall-off";
const BREAK_ENV = "JOBBORED_RELEASE_CHECK_BREAK";
const HOOK_URL = import.meta.url;
const REAL_PARAM = "jobbored-pdf-netlog-real";
const PRODUCT_PDF_MODULE = /\/server\/materials-pdf\.mjs$/;
/** The flags that make the product's wall (server/materials-pdf.mjs); the canary break removes these. */
const WALL_FLAG = /^--(?:host-resolver-rules|proxy-server|proxy-bypass-list|webrtc-ip-handling-policy|force-webrtc-ip-handling-policy)=/;

let launches = 0;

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
    args: [...args, `--log-net-log=${join(dir, `pdf-browser-${pid}-${seq}.json`)}`, "--net-log-capture-mode=Everything"],
  };
}

/** @param {{ launch: Function }} chromium */
export function wrapChromium(chromium, env = process.env) {
  const dir = String(env[PDF_NETLOG_DIR_ENV] || "");
  const wallOff = env[BREAK_ENV] === WALL_OFF_BREAK;
  return new Proxy(chromium, {
    get(target, prop) {
      if (prop === "launch") return (/** @type {any} */ options) => target.launch(netLogLaunchOptions(options, { dir, wallOff, seq: ++launches }));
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
 * What RC-8 says about the PDF browser's own network: how many launches left
 * a log, and every way one of them got out, or would have (outsideProblems).
 * A pass that printed a PDF but left no log is blind, and says so.
 * @param {string} dir
 * @param {{ printed: boolean }} pass
 * @returns {{ logs: number, stopped: number, problems: string[], detail: string }}
 */
export function pdfNetLogVerdict(dir, { printed }) {
  const files = dir && existsSync(dir) ? readdirSync(dir).filter((f) => /^pdf-browser-.*\.json$/.test(f)).sort() : [];
  /** @type {string[]} */
  const problems = [];
  /** @type {Set<string>} */
  const stopped = new Set();
  for (const file of files) {
    try {
      const found = outsideAttempts(readNetLog(join(dir, file)));
      for (const problem of outsideProblems(found)) if (!problems.includes(problem)) problems.push(problem);
      for (const url of found.requests) stopped.add(url);
    } catch (error) {
      problems.push(`${file} could not be read (${/** @type {Error} */ (error).message})`);
    }
  }
  if (printed && files.length === 0) problems.push("the PDF browser left no network log, so its traffic was not seen");
  const detail = problems.length
    ? `the PDF browser reached outside: ${problems.slice(0, 6).join("; ")}${problems.length > 6 ? `; and ${problems.length - 6} more` : ""}`
    : `${files.length} PDF browser launch${files.length === 1 ? "" : "es"}, 0 outside connections or lookups in its own network log; ${stopped.size} outside request${stopped.size === 1 ? "" : "s"} it started failed at the wall`;
  return { logs: files.length, stopped: stopped.size, problems, detail };
}
