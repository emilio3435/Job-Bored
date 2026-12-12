#!/usr/bin/env node
/**
 * Release check driver (W4 3.3): start JobBored's three servers on the check
 * ports, ask them who they are, run the browser journey
 * (tests/release-check/), stop what it started, and write report.json,
 * release-check.md and the screenshots (six; seven on the packaged app, RC-9).
 *
 *   node scripts/desktop-release-check.mjs --source [--out <dir>]
 *   node scripts/desktop-release-check.mjs --app <JobBored.app|auto> [--out <dir>]
 *
 * Source mode runs the checkout's servers through the desktop app's own
 * supervisor and runtime-env, with this Node standing in for Electron. It is
 * fast, but it is not the packaged app, and every summary says so.
 *
 * Packaged mode (W4-S3) launches the built app itself in hold mode
 * (desktop/smoke-hold.mjs): the app runs its own smoke verdict, prints READY,
 * and keeps its servers up until this driver closes the app's stdin. That
 * pipe is the dead-man's switch: if the driver dies, the app cleans up.
 * It also opens the app's hidden window to the journey over a debugging port
 * (W4-S5): RC-9 runs inside that window. Source mode has no window, and its
 * report says RC-9 is not applicable, never that it passed.
 *
 * Safety: the check ports are set here, explicitly (defect W4-4), and a busy
 * port stops the run. It kills nothing it did not start. The children get a
 * throwaway HOME, and a network fence on the browser and on every server
 * process (tests/release-check/server-fence.mjs) refuses anything that is not
 * loopback.
 *
 * Not staged, not packaged: desktop/scripts/stage.mjs copies no scripts/ file
 * that the servers do not import, and tests/ is excluded.
 */

import { spawn, spawnSync } from "node:child_process";
import { appendFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { prepareInboxSample } from "../tests/release-check/inbox-pass.mjs";
import { PDF_NETLOG_DIR_ENV, pdfNetLogVerdict } from "../tests/release-check/pdf-netlog-hook.mjs";

export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export const DEFAULT_OUT = join(REPO_ROOT, "desktop", "dist", "release-check");
export const CHECK_PORTS = Object.freeze({ dashboard: 18580, api: 18581, worker: 18582 });
export const SOURCE_VERSION = "0.0.0-source";
export const SCHEMA = "jobbored-release-check.v1";
export const BREAK_ENV = "JOBBORED_RELEASE_CHECK_BREAK";
export const BREAKS = Object.freeze(["switch-off", "api-unmounted", "server-egress", "inbox-unregistered", "pdf-wall-off"]);
/** A caller (the canary) names the run it is waiting for; the report carries it back. */
export const RUN_ID_ENV = "JOBBORED_RELEASE_CHECK_RUN_ID";

/**
 * This run's identifier (Sol W4-S3): the caller's, when it gave a usable
 * one, otherwise a fresh one. A report.json left by an earlier run carries
 * another id, so a caller that reads it after a failed start can tell.
 * @param {Record<string, string | undefined>} [env]
 */
export function resolveRunId(env = process.env) {
  const given = String(env[RUN_ID_ENV] || "");
  return /^[A-Za-z0-9-]{8,64}$/.test(given) ? given : randomUUID();
}
/** Breaks that only change what the journey does in the app window; never the app (canary.mjs). */
export const PACKAGED_BREAKS = Object.freeze(["window-bridge-missing"]);
/** The app window's debugging port in packaged mode (JOBBORED_SMOKE_CDP_PORT), next to the check ports. */
export const CHECK_CDP_PORT = 18583;
export const MIN_SCREENSHOT_BYTES = 10 * 1024;
/** RC-9's picture, taken inside the app window: packaged runs only. */
export const WINDOW_SCREENSHOT = "release-check-07-app-window.png";
export const EXPECTED_SCREENSHOTS = Object.freeze([
  "release-check-01-morning-desktop.png",
  "release-check-02-morning-narrow.png",
  "release-check-03-dossier-posting-desktop.png",
  "release-check-04-dossier-fit-desktop.png",
  "release-check-05-dossier-drafts-desktop.png",
  "release-check-06-dossier-narrow.png",
]);
export const CHECKS = Object.freeze([
  { id: "RC-1", title: "Config as shipped" },
  { id: "RC-2", title: "Identity" },
  { id: "RC-3", title: "Morning page" },
  { id: "RC-4", title: "Only sample data" },
  { id: "RC-5", title: "Tabbed dossier" },
  { id: "RC-6", title: "Workflow service live" },
  { id: "RC-7", title: "Clean run" },
  { id: "RC-8", title: "Ready for your approval" },
  { id: "RC-9", title: "App window" },
]);
/** Checks that need the packaged app's window; source mode reports them as not applicable. */
export const WINDOW_CHECKS = Object.freeze(["RC-9"]);
export const NOT_APPLICABLE = "not applicable";
const NOT_APPLICABLE_DETAIL = "not applicable in source mode: the checkout runs under Node, with no app window. Only the packaged check runs RC-9.";
export const NOT_CHECKED = Object.freeze([
  "Google sign-in",
  "reading or writing the real Sheet",
  "discovery runs",
  "the updater",
  "the tray menu",
  "first-run dialogs",
  "the DMG and Gatekeeper",
]);
/** Source mode also leaves out the app window (RC-9). */
export const SOURCE_NOT_CHECKED = "the app's own window (RC-9 runs only on the packaged app)";
export const DIFFERENCES = Object.freeze([
  "The page's discovery worker address was re-pointed from the default port (8644) to the check worker; the page found its API on the check port by itself, and any request to 3847 failed the run.",
  "The data was five fictional sample rows; Google and the Sheet were stubbed in the browser.",
  "For RC-8 the driver wrote synthetic résumé facts into the check HOME and pasted one sample posting through the app's own API; the sample role's link is a local (.localhost) address, which the app never reads, so no employer page was requested and the role was offered as \"Use these documents\".",
]);

/** Said only for packaged runs: the app hands its servers a stripped env, so the driver cannot fence them. */
export const PACKAGED_DIFFERENCE =
  "Server-side outbound traffic was not fenced, and the PDF browser's own network log was not read: the packaged app passes its servers only locale settings, so the browser fence alone guarded the network.";

/** Said only for packaged runs: how RC-9 reached and fed the app window. */
export const WINDOW_DIFFERENCE =
  "RC-9 drove the app's own hidden window through a debugging port the app opens only in hold mode; it was signed in by the app's smoke sign-in, and because the app's smoke session blocks every Google address, its Sheets reads were answered with the sample rows inside the page.";

/** The app's two protocol lines (desktop/main.mjs runSmoke, desktop/smoke-hold.mjs). */
export const READY_PREFIX = "JOBBORED_DESKTOP_SMOKE_READY";
export const RESULT_PREFIX = "JOBBORED_DESKTOP_SMOKE_RESULT";
/** Longest wait for READY: a cold packaged start on a CI runner, plus the 90 s health budget. */
export const READY_TIMEOUT_MS = 150_000;
/** Long enough for the inbox pass and eight checks with a CI retry each; the app's own ceiling is 900. */
export const PACKAGED_HOLD_SECONDS = 900;
const RELEASE_WAIT_MS = 30_000;
const TERM_WAIT_MS = 10_000;
const KILL_WAIT_MS = 5_000;
/** The whole shutdown, from closing stdin to the app's output closing. */
const STOP_DEADLINE_MS = RELEASE_WAIT_MS + TERM_WAIT_MS + KILL_WAIT_MS;

const SERVER_FENCE = join(REPO_ROOT, "tests", "release-check", "server-fence.mjs");
const PLAYWRIGHT_CONFIG = join(REPO_ROOT, "tests", "release-check", "playwright.config.mjs");
const PLAYWRIGHT_TIMEOUT_MS = 10 * 60_000;

const USAGE = `usage:
  node scripts/desktop-release-check.mjs --source [--out <dir>]
  node scripts/desktop-release-check.mjs --app <JobBored.app|auto> [--out <dir>] [--cdp-port <port>]`;

/**
 * @param {string[]} argv arguments after the script name
 * @param {Record<string, string | undefined>} [env]
 * @returns {{ mode: "source" | "packaged", app: string, out: string, breakName: string, ports: { dashboard: number, api: number, worker: number }, cdpPort: number | null }}
 */
export function parseArgs(argv, env = process.env) {
  let mode = /** @type {"" | "source" | "packaged"} */ ("");
  let app = "";
  let out = DEFAULT_OUT;
  /** @type {Record<string, string>} */
  const portEnv = {};
  let cdpPort = CHECK_CDP_PORT;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const value = () => {
      const v = argv[++i];
      if (v === undefined || v.startsWith("--")) throw new TypeError(`${arg} needs a value\n${USAGE}`);
      return v;
    };
    if (arg === "--source") {
      if (mode) throw new TypeError(`choose one of --source and --app\n${USAGE}`);
      mode = "source";
    } else if (arg === "--app") {
      if (mode) throw new TypeError(`choose one of --source and --app\n${USAGE}`);
      mode = "packaged";
      app = value();
    } else if (arg === "--out") {
      out = resolve(value());
    } else if (arg === "--dashboard-port") {
      portEnv.JOBBORED_SMOKE_DASHBOARD_PORT = value();
    } else if (arg === "--api-port") {
      portEnv.JOBBORED_SMOKE_API_PORT = value();
    } else if (arg === "--worker-port") {
      portEnv.JOBBORED_SMOKE_WORKER_PORT = value();
    } else if (arg === "--cdp-port") {
      const raw = value();
      if (!/^[1-9][0-9]{3,4}$/.test(raw) || Number(raw) > 65535) throw new TypeError(`--cdp-port must be a port number 1024-65535\n${USAGE}`);
      cdpPort = Number(raw);
    } else {
      throw new TypeError(`unknown argument ${arg}\n${USAGE}`);
    }
  }
  if (!mode) throw new TypeError(`choose --source or --app\n${USAGE}`);
  const breakName = String(env[BREAK_ENV] || "").trim();
  const allowed = mode === "source" ? BREAKS : PACKAGED_BREAKS;
  if (breakName && !allowed.includes(breakName)) {
    throw new TypeError(
      mode === "source"
        ? `${BREAK_ENV}=${breakName} is not one of ${BREAKS.join(", ")}`
        : `${BREAK_ENV}=${breakName} is for the source-mode canary only; a packaged check takes only ${PACKAGED_BREAKS.join(", ")}, which changes nothing in the app`,
    );
  }
  const ports = resolveCheckPorts(portEnv);
  if (Object.values(ports).includes(cdpPort) || [8080, 8644, 3847].includes(cdpPort)) {
    throw new TypeError(`--cdp-port ${cdpPort} is a check or live port; pick another`);
  }
  return { mode, app, out, breakName, ports, cdpPort: mode === "packaged" ? cdpPort : null };
}

/**
 * The check ports, set explicitly (defect W4-4): resolveSmokePorts' own
 * defaults are 18680-18682, so every key is passed. Refuses live ports.
 * @param {Record<string, string>} [overrides]
 */
export function resolveCheckPorts(overrides = {}) {
  const env = {
    JOBBORED_SMOKE_DASHBOARD_PORT: String(CHECK_PORTS.dashboard),
    JOBBORED_SMOKE_API_PORT: String(CHECK_PORTS.api),
    JOBBORED_SMOKE_WORKER_PORT: String(CHECK_PORTS.worker),
    ...overrides,
  };
  return smokePorts(env);
}

/** desktop/app-config.mjs is loaded lazily so the unit tests stay light. */
let appConfig = /** @type {any} */ (null);
async function loadAppConfig() {
  appConfig ??= await import(pathToFileURL(join(REPO_ROOT, "desktop", "app-config.mjs")).href);
  return appConfig;
}
/** @param {Record<string, string>} env */
function smokePorts(env) {
  if (!appConfig) throw new Error("call loadAppConfig() first");
  return appConfig.resolveSmokePorts(env);
}
export { loadAppConfig };

/** desktop/identity.mjs, loaded lazily for the same reason. */
let identity = /** @type {any} */ (null);
async function loadIdentity() {
  identity ??= await import(pathToFileURL(join(REPO_ROOT, "desktop", "identity.mjs")).href);
  return identity;
}

/**
 * The fingerprint the check servers must echo (conflict C-10). Source mode:
 * this checkout under the source version. Packaged mode: the build-id.json
 * inside the bundle the driver launched, so READY cannot vouch for itself.
 * @param {string} appRoot
 * @param {string} version
 */
export async function expectedBuild(appRoot, version) {
  return (await loadIdentity()).readBuildFingerprint(appRoot, version);
}

/**
 * Source mode only (conflict C-9): the app's runtime-env decides that the API
 * mounts the dossier service and ignores an inherited JOBBORED_WORKFLOW, so
 * the api-unmounted canary has to change the API's resolved spec instead.
 * Every other break, and every packaged run, gets runtime-env untouched.
 * @param {Record<string, any>} runtimeEnv scripts/lib/runtime-env.mjs
 * @param {string} breakName
 */
export function sourceRuntimeEnv(runtimeEnv, breakName) {
  if (breakName !== "api-unmounted") return runtimeEnv;
  return {
    ...runtimeEnv,
    resolveScraperEnv(/** @type {any} */ opts) {
      const spec = runtimeEnv.resolveScraperEnv(opts);
      return { ...spec, env: { ...spec.env, JOBBORED_WORKFLOW: "0" } };
    },
  };
}

/** What the canary's api-unmounted break must produce, and nothing else does. */
export const DOSSIER_MISSING = "the API did not start: dossier service missing";

/**
 * Driver step 2's verdict in plain words. The supervisor marks an API of this
 * build without the dossier service as failed with "dossier service" in its
 * detail; that one case is named exactly, so a canary cannot pass on some
 * other startup failure.
 * @param {Record<string, { state: string, detail: string }>} snapshot
 * @param {string[]} failures evaluateSmoke's
 */
export function stackFailureDetail(snapshot, failures) {
  const api = snapshot?.api;
  const lines = [];
  if (api?.state === "failed" && /dossier service/.test(api.detail || "")) lines.push(DOSSIER_MISSING);
  for (const [name, s] of Object.entries(snapshot || {})) {
    if (s.state !== "running" && s.detail) lines.push(`${name}: ${s.detail}`);
  }
  lines.push(...failures);
  return lines.join("; ");
}

/**
 * One line of the app's stdout, if it is READY or RESULT. Anything else
 * (log noise, a half-written line) is null, never an error.
 * @param {string} line
 * @returns {{ kind: "ready" | "result", payload: any } | null}
 */
export function parseSmokeLine(line) {
  const text = String(line || "").trim();
  for (const [kind, prefix] of /** @type {const} */ ([["ready", READY_PREFIX], ["result", RESULT_PREFIX]])) {
    if (!text.startsWith(`${prefix} `)) continue;
    try {
      const payload = JSON.parse(text.slice(prefix.length + 1));
      return payload && typeof payload === "object" ? { kind, payload } : null;
    } catch {
      return null;
    }
  }
  return null;
}

/**
 * What READY must say before the driver trusts it: the app is up on exactly
 * the ports it was given, and it named the server pids it owns.
 * With a debugging port (packaged, W4-S5) READY must also say the app opened
 * it and that its hidden window is still on its starting page: RC-9 fences
 * the window before its first load of the dashboard, so READY must show
 * that no load happened yet (leftover of Sol W4-B4).
 * @param {any} ready
 * @param {{ dashboard: number, api: number, worker: number }} ports
 * @param {number | null} [cdpPort]
 * @returns {string[]} problems; empty when READY is usable
 */
export function readyProblems(ready, ports, cdpPort = null) {
  const problems = [];
  if (!ready || ready.ok !== true) problems.push("READY did not say ok");
  if (typeof ready?.version !== "string" || !ready.version) problems.push("READY carries no version");
  for (const key of /** @type {const} */ (["dashboard", "api", "worker"])) {
    if (ready?.ports?.[key] !== ports[key]) problems.push(`READY ${key} port ${ready?.ports?.[key]} != ${ports[key]}`);
  }
  if (!Array.isArray(ready?.pids) || !ready.pids.every((p) => Number.isInteger(p) && p > 1)) problems.push("READY pids are not a list of process ids");
  if (typeof ready?.home !== "string" || !ready.home) problems.push("READY carries no home");
  if (cdpPort) {
    if (ready?.cdpPort !== cdpPort) problems.push(`READY debugging port ${ready?.cdpPort} != ${cdpPort}`);
    problems.push(...waitingWindowProblems(ready?.window));
  }
  return problems;
}

/**
 * READY's window fields in a driven run: the window waits on its starting
 * page, so the driver's fence is in place before anything loads.
 * @param {any} window
 */
export function waitingWindowProblems(window) {
  if (!window || window.deferred !== true || window.page !== "starting") {
    return ["READY says the app window is not waiting on its starting page for the driver"];
  }
  if (window.loaded !== false) return ["READY says the app window already loaded the dashboard, before the driver's fence"];
  return [];
}

/**
 * The window fields RESULT carries (desktop/main.mjs finalWindowCheck): after
 * the hold the hidden window shows the check dashboard on the app origin
 * (127.0.0.1, the address the app probes, Sol B1), with the bridge.
 * @param {string} line "READY" or "RESULT"
 * @param {any} window
 * @param {{ dashboard: number }} ports
 */
export function windowProblems(line, window, ports) {
  const origin = `http://127.0.0.1:${ports.dashboard}`;
  if (!window || window.loaded !== true) return [`${line} says the app window did not load the dashboard`];
  const problems = [];
  if (window.origin !== origin) problems.push(`${line} window origin ${window.origin} != ${origin}`);
  if (window.bridge !== "object") problems.push(`${line} window has no jobboredDesktop bridge (${window.bridge})`);
  return problems;
}

/**
 * The app bundle to drive. "auto" is the first desktop/dist/<target>/JobBored.app,
 * universal first, as `npm run dist:unsigned --prefix desktop` writes it.
 * @param {string} app
 * @param {{ distDir?: string, exists?: (p: string) => boolean, list?: (p: string) => string[] }} [io]
 */
export function resolveAppBundle(app, io = {}) {
  const distDir = io.distDir ?? join(REPO_ROOT, "desktop", "dist");
  const exists = io.exists ?? existsSync;
  const list = io.list ?? ((/** @type {string} */ p) => (existsSync(p) ? readdirSync(p) : []));
  let bundle = app;
  if (app === "auto") {
    const targets = list(distDir)
      .filter((name) => exists(join(distDir, name, "JobBored.app")))
      .sort((a, b) => Number(b === "mac-universal") - Number(a === "mac-universal") || a.localeCompare(b));
    if (!targets.length) {
      throw new Error(`no JobBored.app under ${distDir}; build one with \`npm run dist:unsigned --prefix desktop\``);
    }
    bundle = join(distDir, targets[0], "JobBored.app");
  }
  bundle = resolve(bundle);
  const executable = join(bundle, "Contents", "MacOS", "JobBored");
  if (!exists(executable)) throw new Error(`${bundle} is not a JobBored.app (no Contents/MacOS/JobBored)`);
  return { bundle, executable };
}

/**
 * CFBundleShortVersionString from the bundle's Info.plist (XML, as
 * electron-builder writes it), so the report names the build that was
 * actually launched and READY can be held to it.
 * @param {string} plistText
 */
export function bundleVersionFromPlist(plistText) {
  const m = String(plistText || "").match(/<key>CFBundleShortVersionString<\/key>\s*<string>([^<]+)<\/string>/);
  return m ? m[1].trim() : "";
}

/**
 * The packaged app's whole environment: smoke and hold switches, the check
 * ports, and PATH, HOME, TMPDIR, LANG. Nothing else from this shell reaches
 * it (no NODE_OPTIONS, no keys, no canary break).
 * With cdpPort the app opens its hidden window on that debugging port (W4-S5).
 * @param {{ ports: { dashboard: number, api: number, worker: number }, home: string, tmp: string, cdpPort?: number | null, env?: Record<string, string | undefined> }} input
 */
export function packagedAppEnv({ ports, home, tmp, cdpPort = null, env = process.env }) {
  /** @type {Record<string, string>} */
  const out = {
    PATH: env.PATH || "/usr/bin:/bin:/usr/sbin:/sbin",
    HOME: home,
    TMPDIR: tmp,
    JOBBORED_DESKTOP_SMOKE: "1",
    JOBBORED_SMOKE_HOLD: "1",
    JOBBORED_SMOKE_HOLD_SECONDS: String(PACKAGED_HOLD_SECONDS),
    JOBBORED_SMOKE_DASHBOARD_PORT: String(ports.dashboard),
    JOBBORED_SMOKE_API_PORT: String(ports.api),
    JOBBORED_SMOKE_WORKER_PORT: String(ports.worker),
  };
  if (cdpPort) out.JOBBORED_SMOKE_CDP_PORT = String(cdpPort);
  if (env.LANG) out.LANG = env.LANG;
  return out;
}

/**
 * Which pids the driver may force-stop: the app it spawned and the server
 * pids that app reported in READY. Nothing else, ever (rule 6 of 3.7).
 * @param {number | undefined} appPid
 * @param {any} ready
 */
export function ownedStopList(appPid, ready) {
  const pids = new Set();
  if (Number.isInteger(appPid) && /** @type {number} */ (appPid) > 1) pids.add(appPid);
  for (const p of Array.isArray(ready?.pids) ? ready.pids : []) if (Number.isInteger(p) && p > 1 && p !== process.pid) pids.add(p);
  return [.../** @type {Set<number>} */ (pids)];
}

/**
 * The file that marks a folder as the release check's own output. Only a
 * marked folder (or one holding an earlier run's report) is ever cleared.
 */
export const OUT_MARKER = ".jobbored-release-check";
/** Everything a run writes into --out; nothing else there is ever removed. */
export const OUT_ENTRIES = Object.freeze([
  OUT_MARKER,
  "report.json",
  "release-check.md",
  "playwright-report.json",
  "server-egress.jsonl",
  "journal",
  "logs",
  "test-results",
  ...EXPECTED_SCREENSHOTS,
  WINDOW_SCREENSHOT,
]);

/** @param {string} out */
function holdsEarlierReport(out) {
  try {
    return JSON.parse(readFileSync(join(out, "report.json"), "utf8"))?.schema === SCHEMA;
  } catch {
    return false;
  }
}

/**
 * Makes --out ready for a run (Sol W4-B2). A new or empty folder is used as
 * is. A folder the check wrote before loses only the check's own files, so
 * stale pictures cannot pass as new. Any other folder that holds something
 * (".", a home folder, a source tree) is refused and nothing in it is
 * touched: --out used to be emptied wholesale.
 * @param {string} out
 * @returns {{ ok: true } | { ok: false, reason: string }}
 */
export function prepareOutDir(out) {
  if (existsSync(out)) {
    if (!statSync(out).isDirectory()) return { ok: false, reason: `--out ${out} is a file, not a folder` };
    const entries = readdirSync(out);
    const ours = entries.includes(OUT_MARKER) || holdsEarlierReport(out);
    if (entries.length && !ours) {
      return {
        ok: false,
        reason: `--out ${out} already holds files the release check did not write; choose a new or empty folder (nothing was removed)`,
      };
    }
    for (const name of OUT_ENTRIES) rmSync(join(out, name), { recursive: true, force: true });
  }
  mkdirSync(out, { recursive: true });
  writeFileSync(join(out, OUT_MARKER), "Output of scripts/desktop-release-check.mjs. The check clears only its own files here.\n");
  return { ok: true };
}

/**
 * The journey step (Sol W4-B6): passing needs Playwright to exit 0, a JSON
 * report with no top-level errors, and every required check passed on its
 * final try. Per-test statuses alone let a crashed runner pass.
 * @param {{ code?: number | null, signal?: string | null }} run
 * @param {any} json the parsed Playwright JSON report, or null
 * @param {Array<{ id: string, ok: boolean, status: string }>} checks
 * @returns {{ ok: boolean, detail: string }}
 */
export function journeyStep(run, json, checks) {
  const problems = [];
  if (run.code !== 0) problems.push(`playwright exit ${run.code ?? run.signal ?? "unknown"}`);
  if (!json) problems.push("no Playwright report");
  const errors = Array.isArray(json?.errors) ? json.errors : [];
  if (errors.length) {
    const first = stripAnsi(String(errors[0]?.message || errors[0]?.value || "")).split("\n")[0].slice(0, 200);
    problems.push(`${errors.length} runner error(s): ${first}`);
  }
  // A window check the source mode cannot run is reported, not required;
  // assembleReport refuses "not applicable" in a packaged run.
  const notPassed = checks.filter((c) => c.status !== NOT_APPLICABLE && !(c.ok && c.status === "passed"));
  if (notPassed.length) problems.push(`not passed: ${notPassed.map((c) => `${c.id} ${c.status}`).join(", ")}`);
  if (checks.length !== CHECKS.length) problems.push(`expected ${CHECKS.length} checks, got ${checks.length}`);
  return { ok: problems.length === 0, detail: problems.join("; ") || "playwright exit 0, every check passed" };
}

/**
 * How the packaged app's stop is judged (Sol W4-B6): RESULT must be ok, the
 * hold must have ended by stdin, the app must have exited 0 on its own, and
 * its stdout must have closed (drained) before RESULT was read (Sol W4-S2).
 * With ports given, RESULT must also carry the window fields (W4-S5).
 * @param {{ how: string, released: boolean, result: any, ready: any, exited: { code: number | null, signal: string | null } | null, drained?: boolean, ports?: { dashboard: number } | null }} input
 */
export function packagedStopProblems({ how, released, result, ready, exited, drained = true, ports = null }) {
  const problems = [];
  if (!released) problems.push(how);
  if (!drained) problems.push("the app's output did not close within the shutdown deadline, so RESULT may be missing its end");
  if (!result) problems.push("the app printed no RESULT line");
  else {
    if (result.ok !== true) problems.push(`RESULT not ok: ${(result.failures || []).join("; ") || result.error || "no detail"}`);
    if (ready && result.holdEndedBy !== "stdin") problems.push(`hold ended by ${result.holdEndedBy}, not stdin`);
    if (ready && result.held !== true) problems.push("RESULT says the servers were not held");
    if (ready && ports) problems.push(...windowProblems("RESULT", result.window, ports));
  }
  if (!exited) problems.push("the app had not exited");
  else if (exited.code !== 0) problems.push(`the app exited ${exited.code ?? exited.signal}, not 0`);
  return problems;
}

/**
 * The source stack's shared child environment. Source mode starts the
 * checkout's API with cwd server/, and server/index.mjs imports dotenv/config:
 * without the two DOTENV paths below, an owner's server/.env (real
 * JOBBORED_APPLICATIONS_ROOT, JOBBORED_PROFILE_PATH, keys) would fill in
 * whatever the throwaway HOME leaves unset (Sol W4-B3). They point dotenv at
 * an empty file inside that HOME.
 * @param {{ ports: { dashboard: number, api: number, worker: number }, proxy: Record<string, string>, proxyPort: number, egressLog: string, emptyEnvFile: string, inherited: Record<string, string> }} input
 */
export function sourceStackEnv({ ports, proxy, proxyPort, egressLog, emptyEnvFile, inherited, pdfNetLogDir = "" }) {
  return {
    ...inherited,
    ...proxy,
    NODE_OPTIONS: `--import=${pathToFileURL(SERVER_FENCE).href}`,
    JOBBORED_RELEASE_CHECK_EGRESS_LOG: egressLog,
    // C4: the PDF browser's own network log, one file per launch (pdf-netlog-hook.mjs), read for RC-8.
    ...(pdfNetLogDir ? { [PDF_NETLOG_DIR_ENV]: pdfNetLogDir } : {}),
    // Loopback is fenced too (Sol W4-B4): only the check ports and the refusing proxy.
    JOBBORED_RELEASE_CHECK_ALLOWED_PORTS: [ports.dashboard, ports.api, ports.worker, proxyPort].join(","),
    DOTENV_PATH: emptyEnvFile,
    DOTENV_CONFIG_PATH: emptyEnvFile,
  };
}

/** @param {string} mode */
export function differencesFor(mode) {
  return mode === "packaged" ? [...DIFFERENCES, PACKAGED_DIFFERENCE, WINDOW_DIFFERENCE] : [...DIFFERENCES];
}

/** @param {string} mode */
export function notCheckedFor(mode) {
  return mode === "packaged" ? [...NOT_CHECKED] : [...NOT_CHECKED, SOURCE_NOT_CHECKED];
}

/** @param {string} mode */
export function expectedScreenshots(mode) {
  return mode === "packaged" ? [...EXPECTED_SCREENSHOTS, WINDOW_SCREENSHOT] : [...EXPECTED_SCREENSHOTS];
}

/** @param {number} port @param {string} host */
function canListen(port, host) {
  return new Promise((done) => {
    const probe = createServer();
    probe.once("error", () => done(false));
    probe.listen({ port, host, exclusive: true }, () => probe.close(() => done(true)));
  });
}

/**
 * Is anything listening on this port? Never connects (a connection would
 * end a one-shot listener such as `nc -l`), never signals anything.
 * @param {number} port
 */
export async function portInUse(port) {
  const lsof = ["/usr/sbin/lsof", "/usr/bin/lsof"].find((p) => existsSync(p));
  if (lsof) {
    const listed = spawnSync(lsof, ["-nP", `-iTCP:${port}`, "-sTCP:LISTEN", "-t"], { encoding: "utf8" });
    if (listed.stdout.trim()) return true;
  }
  return !(await canListen(port, "127.0.0.1")) || !(await canListen(port, "0.0.0.0"));
}

/** @param {string} text */
function stripAnsi(text) {
  return String(text || "").replace(/\u001b\[[0-9;]*m/g, "");
}

/**
 * One entry per RC id from Playwright's JSON report. A check that is absent,
 * skipped or interrupted is not ok and says so (finding F7). In source mode
 * the window checks are "not applicable", whatever Playwright said: there
 * is no app window to run them in, and they never read as passed.
 * @param {any} json
 * @param {string} [mode]
 */
export function readPlaywrightResults(json, mode = "packaged") {
  /** @type {Map<string, any>} */
  const byId = new Map();
  const walk = (/** @type {any} */ suite) => {
    for (const spec of suite?.specs || []) {
      const id = String(spec.title || "").split(" ")[0];
      if (/^RC-\d+$/.test(id)) byId.set(id, spec);
    }
    for (const child of suite?.suites || []) walk(child);
  };
  for (const suite of json?.suites || []) walk(suite);
  return CHECKS.map(({ id, title }) => {
    if (mode === "source" && WINDOW_CHECKS.includes(id)) {
      return { id, title, ok: false, status: NOT_APPLICABLE, retried: false, detail: NOT_APPLICABLE_DETAIL };
    }
    const spec = byId.get(id);
    const t = spec?.tests?.[0];
    if (!t) return { id, title, ok: false, status: "not run", retried: false, detail: "This check did not run." };
    const results = t.results || [];
    const last = results[results.length - 1] || {};
    // A final "passed" try is required as well (Sol W4-B6): "expected" alone
    // also covers a test marked to skip or to fail.
    const ok = (t.status === "expected" || t.status === "flaky") && last.status === "passed";
    const failed = results.find((r) => r.status !== "passed" && r.status !== "skipped");
    // A check with soft assertions (RC-7, RC-8) fails for several reasons at
    // once; the first line of each is kept so every reason tag reaches the
    // report. Each reason is shortened on its own, so a long one cannot push
    // a later reason's tag out of the detail (C5: the canary reads the tags).
    const messages = (failed?.errors?.length ? failed.errors : failed?.error ? [failed.error] : []).map((e) => String(e?.message || ""));
    const several = messages.length > 1;
    return {
      id,
      title,
      ok,
      status: t.status === "skipped" ? "skipped" : ok ? "passed" : String(last.status || "failed"),
      retried: t.status === "flaky",
      detail: messages.map((m) => stripAnsi(m).split("\n").filter(Boolean).slice(0, several ? 1 : 3).join(" ").slice(0, several ? 400 : 900)).join(" / "),
    };
  });
}

/**
 * Exactly the expected pictures (six; seven with the app window in packaged
 * mode), each over 10 kB. A missing or small one is a failure, never a pass
 * with fewer pictures (rule 1 of 3.7).
 * @param {string} out
 * @param {string} [mode]
 */
export function readScreenshots(out, mode = "source") {
  return expectedScreenshots(mode).map((file) => {
    const path = join(out, file);
    const bytes = existsSync(path) ? statSync(path).size : 0;
    return { file, bytes, ok: bytes > MIN_SCREENSHOT_BYTES };
  });
}

/**
 * @param {string} dir the journal folder the spec writes, one file per test run
 */
export function readNetwork(dir) {
  const network = {
    repointed: 0,
    externalBlocked: /** @type {string[]} */ ([]),
    hostWritesStubbed: /** @type {string[]} */ ([]),
    sheetWrites: /** @type {string[]} */ ([]),
    livePortHits: /** @type {string[]} */ ([]),
    externalWritesBlocked: /** @type {string[]} */ ([]),
    serverEgress: /** @type {any[]} */ ([]),
  };
  if (!existsSync(dir)) return network;
  for (const file of readdirSync(dir).sort()) {
    const j = JSON.parse(readFileSync(join(dir, file), "utf8"));
    network.repointed += Number(j.records?.repointed) || 0;
    for (const key of ["externalBlocked", "hostWritesStubbed", "sheetWrites", "livePortHits", "externalWritesBlocked"]) {
      for (const entry of j.records?.[key] || []) {
        const line = `${j.id}: ${entry}`;
        if (!/** @type {any} */ (network)[key].includes(line)) /** @type {any} */ (network)[key].push(line);
      }
    }
  }
  return network;
}

/** @param {string} path */
export function readEgressLog(path) {
  if (!path || !existsSync(path)) return [];
  return readFileSync(path, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      try {
        return JSON.parse(line);
      } catch {
        return { raw: line };
      }
    });
}

/**
 * The report and its verdict. ok only if the stack started, the servers
 * answered as this build, every check ran and passed, the stack stopped and
 * freed its ports, every expected picture exists, and nothing tried to leave.
 * @param {{ mode: string, breakName?: string, app: any, ports: any, seconds: number, steps: Record<string, { ok: boolean, detail?: string }>, checks: any[], screenshots: any[], network: any, smoke?: any, inbox?: any }} input
 */
export function assembleReport(input) {
  const failures = [];
  for (const [name, step] of Object.entries(input.steps)) if (!step.ok) failures.push(`${name}: ${step.detail || "failed"}`);
  for (const c of input.checks) {
    if (c.status === NOT_APPLICABLE && input.mode === "source" && WINDOW_CHECKS.includes(c.id)) continue;
    if (!c.ok) failures.push(`${c.id} ${c.status}: ${c.detail}`);
  }
  for (const s of input.screenshots) if (!s.ok) failures.push(`screenshot ${s.file} ${s.bytes ? `is only ${s.bytes} bytes` : "is missing"}`);
  for (const key of ["livePortHits", "sheetWrites", "externalWritesBlocked", "serverEgress", "pdfBrowserEgress"]) {
    if (input.network[key]?.length) failures.push(`network ${key}: ${input.network[key].length}`);
  }
  if (input.checks.length !== CHECKS.length) failures.push(`expected ${CHECKS.length} checks, got ${input.checks.length}`);
  return {
    schema: SCHEMA,
    runId: input.runId ?? null,
    ok: failures.length === 0,
    mode: input.mode,
    ...(input.breakName ? { break: input.breakName } : {}),
    app: input.app,
    ports: input.ports,
    seconds: input.seconds,
    steps: input.steps,
    checks: input.checks,
    screenshots: input.screenshots.map(({ file, bytes }) => ({ file, bytes })),
    network: input.network,
    smoke: input.smoke ?? null,
    inbox: input.inbox ?? null,
    failures,
    differences: differencesFor(input.mode),
    notChecked: notCheckedFor(input.mode),
  };
}

/** @param {ReturnType<typeof assembleReport>} report */
export function renderSummary(report) {
  const verdict = report.ok ? "PASSED" : "FAILED";
  const first =
    report.mode === "source"
      ? `Release check, source mode (checkout under Node, not the packaged app): ${verdict}`
      : `Release check, packaged app ${report.app?.version || ""}: ${verdict}`;
  const lines = [`# ${first}`, ""];
  if (report.break) lines.push(`Canary run: the check was deliberately broken with \`${report.break}\`. A failure is expected.`, "");
  lines.push(`Ports: dashboard ${report.ports.dashboard}, API ${report.ports.api}, worker ${report.ports.worker}. Took ${report.seconds} s.`, "");
  lines.push("| Check | Result | Detail |", "| --- | --- | --- |");
  for (const [name, step] of Object.entries(report.steps)) {
    lines.push(`| ${name} | ${step.ok ? "passed" : "FAILED"} | ${(step.detail || "").replace(/\|/g, "/")} |`);
  }
  for (const c of report.checks) {
    const result =
      c.status === NOT_APPLICABLE ? NOT_APPLICABLE : c.ok ? (c.retried ? "passed on second try" : "passed") : c.status === "failed" ? "FAILED" : c.status.toUpperCase();
    lines.push(`| ${c.id} ${c.title} | ${result} | ${(c.detail || "").replace(/\|/g, "/")} |`);
  }
  lines.push("", "Screenshots (sample data only):", "");
  for (const s of report.screenshots) lines.push(`- ${s.file} (${s.bytes ? `${Math.round(s.bytes / 1024)} kB` : "missing"})`);
  const n = report.network;
  const zeros = Array.isArray(n.pdfBrowserEgress)
    ? `${n.sheetWrites.length} Sheet writes, ${n.livePortHits.length} live-port hits, ${n.externalWritesBlocked.length} outside sends, ${n.serverEgress.length} server-side outbound attempts and ${n.pdfBrowserEgress.length} problems in the PDF browser's own network log (an outside connection or lookup, or a launch without its wall) (each of those five must be 0).`
    : `${n.sheetWrites.length} Sheet writes, ${n.livePortHits.length} live-port hits, ${n.externalWritesBlocked.length} outside sends and ${n.serverEgress.length} server-side outbound attempts (each of those four must be 0).`;
  lines.push(
    "",
    `Network: ${n.repointed} requests re-pointed to the check ports; ${n.externalBlocked.length} outside reads blocked; ${n.hostWritesStubbed.length} host-acting calls answered by the fence; ${zeros}`,
  );
  if (report.inbox) {
    const pdfNetwork = report.inbox.pdfNetwork ? `; ${report.inbox.pdfNetwork.detail}` : "";
    lines.push("", `Inbox pass (RC-8): ${report.inbox.ok ? "a prepare run wrote documents" : "no documents"}; PDF browser: ${report.inbox.pdfBrowser || "none found"}${pdfNetwork}.`);
  }
  if (report.failures.length) lines.push("", "Why it failed:", "", ...report.failures.map((f) => `- ${f}`));
  lines.push("", "How this run differs from the shipped app:", "", ...report.differences.map((d) => `- ${d}`));
  lines.push("", `Not checked: ${report.notChecked.join(", ")}.`, "");
  return lines.join("\n");
}

/** @param {string} url @param {Record<string, string>} [headers] */
async function getJson(url, headers = {}) {
  try {
    const res = await fetch(url, { headers, signal: AbortSignal.timeout(5_000) });
    const text = await res.text();
    let body = null;
    try {
      body = JSON.parse(text);
    } catch {
      body = null;
    }
    return { status: res.status, body };
  } catch (err) {
    return { status: 0, body: null, error: /** @type {Error} */ (err).message };
  }
}

/**
 * Which servers did not echo this build's fingerprint (empty = all did).
 * An expected fingerprint that is empty proves nothing and is itself a problem.
 * @param {Record<string, unknown>} builds desktopBuild as each server reported it
 * @param {string} build
 */
export function buildMismatches(builds, build) {
  if (typeof build !== "string" || !build) return ["the driver has no fingerprint to check against"];
  return Object.entries(builds)
    .filter(([, seen]) => seen !== build)
    .map(([name, seen]) => `${name} desktopBuild ${seen === undefined ? "missing" : seen} != ${build}`);
}

/**
 * Driver step 3: the servers answer as this build, and the workflow API is
 * mounted. Asked from Node, before and independent of the browser.
 * @param {{ dashboard: number, api: number, worker: number }} ports
 * @param {string} version
 * @param {string} build this build's fingerprint (expectedBuild)
 */
export async function preflight(ports, version, build) {
  const ping = await getJson(`http://127.0.0.1:${ports.dashboard}/__proxy/ping`, { origin: `http://localhost:${ports.dashboard}` });
  const pingProblems = [];
  if (ping.status !== 200) pingProblems.push(`ping answered ${ping.status}`);
  if (ping.body?.runtime !== "desktop") pingProblems.push(`runtime ${ping.body?.runtime}`);
  if (ping.body?.desktopVersion !== version) pingProblems.push(`desktopVersion ${ping.body?.desktopVersion} != ${version}`);
  // Conflict C-10: a server that answers with another build's fingerprint is
  // another copy of JobBored, whatever version it reports.
  const builds = {
    dashboard: ping.body?.desktopBuild,
    api: (await getJson(`http://127.0.0.1:${ports.api}/health`)).body?.desktopBuild,
    worker: (await getJson(`http://127.0.0.1:${ports.worker}/health`)).body?.desktopBuild,
  };
  const buildProblems = buildMismatches(builds, build);
  const health = await getJson(`http://127.0.0.1:${ports.api}/api/workflow/health`);
  const healthProblems = [];
  if (health.status !== 200) healthProblems.push(`/api/workflow/health answered ${health.status}`);
  else {
    if (health.body?.ok !== true) healthProblems.push("ok is not true");
    if (health.body?.workflow !== "job-bored-workflow.v1") healthProblems.push(`workflow ${health.body?.workflow}`);
  }
  return {
    ping: { ok: pingProblems.length === 0, detail: pingProblems.join("; ") || `desktop ${version}` },
    desktopBuild: { ok: buildProblems.length === 0, detail: buildProblems.join("; ") || `all three servers echo ${build}` },
    workflowHealth: { ok: healthProblems.length === 0, detail: healthProblems.join("; ") || "job-bored-workflow.v1" },
  };
}

/**
 * Source mode: the app's own supervisor and settings (main.mjs runSmoke),
 * started from the checkout under this Node.
 * @param {{ ports: any, breakName: string, build: string, logsDir: string, egressLog: string, proxyUrl: string }} options
 */
async function startSourceStack({ ports, breakName, build, logsDir, egressLog, proxyUrl, pdfNetLogDir }) {
  const [{ createSupervisor }, runtimeEnv, { childBaseEnv }, { proxyEnv }] = await Promise.all([
    import(pathToFileURL(join(REPO_ROOT, "desktop", "supervisor.mjs")).href),
    import(pathToFileURL(join(REPO_ROOT, "scripts", "lib", "runtime-env.mjs")).href),
    loadAppConfig(),
    import(pathToFileURL(join(REPO_ROOT, "tests", "release-check", "egress-proxy.mjs")).href),
  ]);
  const home = mkdtempSync(join(tmpdir(), "jobbored-release-check-"));
  const tmp = join(home, "tmp");
  mkdirSync(tmp);
  mkdirSync(logsDir, { recursive: true });
  const emptyEnvFile = join(home, "empty.env");
  writeFileSync(emptyEnvFile, "");
  /** @type {Record<string, string>} */
  const baseEnv = sourceStackEnv({
    ports,
    proxy: proxyEnv(proxyUrl),
    proxyPort: Number(new URL(proxyUrl).port),
    egressLog,
    emptyEnvFile,
    inherited: childBaseEnv(process.env, tmp),
    pdfNetLogDir,
  });
  // Canary breaks, source mode only (W4 3.5); api-unmounted goes through
  // sourceRuntimeEnv below, since runtime-env drops an inherited value.
  if (breakName === "server-egress" || breakName === "pdf-wall-off") baseEnv[BREAK_ENV] = breakName;
  const supervisor = createSupervisor({
    appRoot: REPO_ROOT,
    home,
    execPath: process.execPath,
    desktopVersion: SOURCE_VERSION,
    desktopBuild: build,
    ports,
    runtimeEnv: sourceRuntimeEnv(runtimeEnv, breakName),
    baseEnv,
    onOutput: (/** @type {string} */ service, /** @type {string} */ chunk) => appendFileSync(join(logsDir, `${service}.log`), chunk),
    log: (/** @type {string} */ line) => appendFileSync(join(logsDir, "supervisor.log"), `${line}\n`),
    timing: { monitorIntervalMs: 0, healthTimeoutMs: 90_000 },
    restartBudget: { max: 0, windowMs: 1 },
  });
  return { supervisor, home };
}

/**
 * @param {Record<string, string>} env
 * @param {string} logFile
 */
function runPlaywright(env, logFile) {
  return new Promise((done) => {
    const cli = join(REPO_ROOT, "node_modules", "@playwright", "test", "cli.js");
    const child = spawn(process.execPath, [cli, "test", "--config", PLAYWRIGHT_CONFIG], {
      cwd: REPO_ROOT,
      env: { ...process.env, ...env },
      stdio: ["ignore", "pipe", "pipe"],
    });
    const forward = (/** @type {Buffer} */ chunk) => {
      process.stdout.write(chunk);
      appendFileSync(logFile, chunk);
    };
    child.stdout.on("data", forward);
    child.stderr.on("data", forward);
    const timer = setTimeout(() => child.kill("SIGTERM"), PLAYWRIGHT_TIMEOUT_MS);
    child.on("error", (err) => {
      clearTimeout(timer);
      done({ code: -1, error: err.message });
    });
    child.on("exit", (code, signal) => {
      clearTimeout(timer);
      done({ code, signal });
    });
  });
}

/** @param {number} pid */
function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return /** @type {NodeJS.ErrnoException} */ (err).code === "EPERM";
  }
}

/** @param {number} ms */
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

/**
 * Packaged mode, driver step 2: launch the built app in hold mode and wait
 * for READY. A RESULT line or an exit before READY is a failure whose JSON
 * goes into the report. The app gets a throwaway HOME made here, on top of
 * the throwaway HOME its smoke run makes for its servers.
 * @param {{ executable: string, ports: any, cdpPort: number, logsDir: string }} options
 */
export async function startPackagedStack({ executable, ports, cdpPort, logsDir }) {
  const home = mkdtempSync(join(tmpdir(), "jobbored-release-check-app-"));
  const tmp = join(home, "tmp");
  mkdirSync(tmp);
  mkdirSync(logsDir, { recursive: true });
  const appLog = join(logsDir, "app.log");
  const child = spawn(executable, [], {
    env: packagedAppEnv({ ports, home, tmp, cdpPort }),
    stdio: ["pipe", "pipe", "pipe"],
  });
  /** @type {any} */
  let ready = null;
  /** @type {any} */
  let result = null;
  let exited = /** @type {{ code: number | null, signal: string | null } | null} */ (null);
  /** @type {Array<() => void>} */
  const waiters = [];
  const wake = () => waiters.splice(0).forEach((fn) => fn());
  let pending = "";
  child.stdout.on("data", (/** @type {Buffer} */ chunk) => {
    appendFileSync(appLog, chunk);
    pending += chunk.toString("utf8");
    let nl;
    while ((nl = pending.indexOf("\n")) >= 0) {
      const parsed = parseSmokeLine(pending.slice(0, nl));
      pending = pending.slice(nl + 1);
      if (parsed?.kind === "ready" && !ready) ready = parsed.payload;
      if (parsed?.kind === "result") result = parsed.payload;
      if (parsed) wake();
    }
  });
  child.stderr.on("data", (/** @type {Buffer} */ chunk) => appendFileSync(appLog, chunk));
  // A closed stdin pipe on an app that already exited must not crash the driver.
  child.stdin.on("error", () => {});
  const spawnError = new Promise((done) => child.once("error", (err) => done(err)));
  child.once("exit", (code, signal) => {
    exited = { code, signal };
    wake();
  });
  // 'exit' can fire while stdout still holds the last chunk (the RESULT
  // line); 'close' comes only after every stdio stream has drained (Sol W4-S2).
  let closed = false;
  child.once("close", () => {
    closed = true;
    wake();
  });
  /** @param {() => boolean} predicate @param {number} ms */
  const until = async (predicate, ms) => {
    const deadline = Date.now() + ms;
    while (!predicate() && Date.now() < deadline) {
      await Promise.race([new Promise((done) => waiters.push(/** @type {() => void} */ (done))), sleep(Math.min(1_000, Math.max(1, deadline - Date.now())))]);
    }
    return predicate();
  };

  const started = await Promise.race([until(() => Boolean(ready || result || exited), READY_TIMEOUT_MS), spawnError.then(() => false)]);
  /** @type {{ ok: boolean, detail: string }} */
  let step;
  if (ready) {
    const problems = readyProblems(ready, ports, cdpPort);
    step = problems.length
      ? { ok: false, detail: problems.join("; ") }
      : { ok: true, detail: `${ready.packaged ? "packaged" : "unpackaged"} app ${ready.version} held its servers (pids ${ready.pids.join(", ")})` };
  } else if (result) {
    step = { ok: false, detail: `the app's own smoke check failed before READY: ${(result.failures || []).join("; ") || result.error || "no detail"}` };
  } else if (exited) {
    step = { ok: false, detail: `the app exited (${exited.code ?? exited.signal}) before READY` };
  } else {
    step = { ok: false, detail: started === false && !child.pid ? "the app could not be launched" : `no READY line within ${READY_TIMEOUT_MS / 1000} s` };
  }

  return {
    home,
    /** The servers' JOBBORED_HOME inside the app's own throwaway HOME (runtime-env). */
    jobboredHome: ready?.home ? join(ready.home, ".jobbored") : "",
    step,
    version: ready?.version || "",
    appRoot: ready?.appRoot || "",
    get smoke() {
      return result;
    },
    ownedPids: () => ownedStopList(child.pid, ready),
    /** Copies the servers' logs out of the app's HOME, which the app deletes on exit. */
    copyLogs() {
      const src = ready?.home ? join(ready.home, ".jobbored", "logs") : "";
      if (src && existsSync(src)) cpSync(src, join(logsDir, "home"), { recursive: true });
    },
    /**
     * Driver step 6: let go (close stdin), wait for RESULT; then SIGTERM;
     * then SIGKILL the app and the pids it reported, only those.
     * @returns {Promise<{ ok: boolean, detail: string }>}
     */
    async stop() {
      const stopList = ownedStopList(child.pid, ready);
      const deadline = Date.now() + STOP_DEADLINE_MS;
      child.stdin.end();
      let how = "released by closing stdin";
      if (!(await until(() => Boolean(exited), RELEASE_WAIT_MS))) {
        how = "did not exit after stdin closed; sent SIGTERM";
        child.kill("SIGTERM");
        if (!(await until(() => Boolean(exited), TERM_WAIT_MS))) {
          how = "did not exit after SIGTERM; sent SIGKILL to the app and its reported pids";
          for (const pid of stopList) if (alive(pid)) process.kill(pid, "SIGKILL");
          await until(() => Boolean(exited), KILL_WAIT_MS);
        }
      }
      // RESULT is judged only once stdout has drained, inside the same deadline.
      const drained = await until(() => closed, Math.max(0, deadline - Date.now()));
      rmSync(home, { recursive: true, force: true });
      const problems = packagedStopProblems({ how, released: how === "released by closing stdin", result, ready, exited, drained, ports });
      return { ok: problems.length === 0, detail: problems.join("; ") || `RESULT ok, hold ended by stdin, exit 0 (${how})` };
    },
  };
}

/** @param {string[]} argv */
export async function main(argv = process.argv.slice(2)) {
  const started = Date.now();
  const runId = resolveRunId();
  await loadAppConfig();
  let opts;
  /** @type {{ bundle: string, executable: string } | null} */
  let bundle = null;
  try {
    opts = parseArgs(argv);
    if (opts.mode === "packaged") {
      if (process.platform !== "darwin") throw new Error("packaged mode drives a macOS app; run it on a Mac");
      bundle = resolveAppBundle(opts.app);
    }
  } catch (err) {
    process.stderr.write(`release check: ${/** @type {Error} */ (err).message}\n`);
    return 2;
  }
  const { mode, ports, out, breakName, cdpPort } = opts;

  for (const port of [...Object.values(ports), ...(cdpPort ? [cdpPort] : [])]) {
    if (await portInUse(port)) {
      process.stderr.write(`release check: port ${port} is in use by another program; nothing was started and nothing was stopped. Free it and run again.\n`);
      return 1;
    }
  }

  // The check's own earlier files go first, so stale pictures cannot pass as
  // new; a folder holding anything else is refused untouched (Sol W4-B2).
  const prepared = prepareOutDir(out);
  if (!prepared.ok) {
    process.stderr.write(`release check: ${prepared.reason}\n`);
    return 2;
  }
  const logsDir = join(out, "logs");
  const egressLog = join(out, "server-egress.jsonl");
  writeFileSync(egressLog, "");
  // C4, source mode: each PDF browser the API starts writes its own network
  // log here (pdf-netlog-hook.mjs); RC-8 reads them after the inbox pass.
  // The packaged app passes its servers no such setting (PACKAGED_DIFFERENCE).
  const pdfNetLogDir = mode === "source" ? mkdtempSync(join(tmpdir(), "jobbored-release-check-pdf-netlog-")) : "";
  /** @type {string[] | null} */
  let pdfBrowserEgress = mode === "source" ? [] : null;

  /** @type {Record<string, { ok: boolean, detail?: string }>} */
  const steps = {};
  /** @type {any[]} */
  let checks = readPlaywrightResults(null, mode).map((c) => (c.status === NOT_APPLICABLE ? c : { ...c, detail: "The stack did not start." }));
  /** @type {{ path: string, version: string, packaged: boolean }} */
  const appInfo = bundle
    ? { path: bundle.bundle, version: "", packaged: true }
    : { path: REPO_ROOT, version: SOURCE_VERSION, packaged: false };
  let version = mode === "source" ? SOURCE_VERSION : "";
  let build = mode === "source" ? await expectedBuild(REPO_ROOT, SOURCE_VERSION) : "";
  /** @type {any} */
  let smoke = null;

  // Source mode fences its servers' outbound traffic through a refusing
  // proxy; the packaged app strips proxy variables from its children, so
  // there it would only look like a fence (PACKAGED_DIFFERENCE says so).
  let proxy = /** @type {{ url: string, close: () => Promise<void> } | null} */ (null);
  const { startEgressProxy, startAllowlistProxy } = await import(pathToFileURL(join(REPO_ROOT, "tests", "release-check", "egress-proxy.mjs")).href);
  if (mode === "source") {
    proxy = await startEgressProxy((/** @type {any} */ entry) =>
      appendFileSync(egressLog, `${JSON.stringify({ at: new Date().toISOString(), who: "subprocess", ...entry })}\n`),
    );
  }
  // Both modes: Chromium's own network stack goes through this proxy
  // (playwright.config.mjs). It forwards only to the check ports; anything
  // else, a followed redirect included, is recorded and fails the run (Sol W4-B5).
  const browserProxy = await startAllowlistProxy([ports.dashboard, ports.api, ports.worker], (/** @type {any} */ entry) =>
    appendFileSync(egressLog, `${JSON.stringify({ at: new Date().toISOString(), who: "browser", ...entry })}\n`),
  );

  /** @type {null | { ownedPids: () => number[], stop: () => Promise<{ ok: boolean, detail: string }> }} */
  let stack = null;
  /** @type {Promise<{ ok: boolean, detail: string }> | null} */
  let stopping = null;
  const stopStack = () => {
    if (!stack) return Promise.resolve({ ok: true, detail: "nothing was started" });
    stopping ??= stack.stop();
    return stopping;
  };
  const onSignal = (/** @type {NodeJS.Signals} */ signal) => {
    process.stderr.write(`release check: ${signal}; stopping the servers it started\n`);
    void stopStack().finally(() => process.exit(1));
  };
  process.once("SIGINT", onSignal);
  process.once("SIGTERM", onSignal);

  let owned = /** @type {number[]} */ ([]);
  let jobboredHome = "";
  /** @type {any} */
  let inbox = null;
  try {
    if (mode === "packaged" && bundle) {
      const plist = join(bundle.bundle, "Contents", "Info.plist");
      const bundleVersion = existsSync(plist) ? bundleVersionFromPlist(readFileSync(plist, "utf8")) : "";
      const app = await startPackagedStack({ executable: bundle.executable, ports, cdpPort: /** @type {number} */ (cdpPort), logsDir });
      stack = {
        ownedPids: app.ownedPids,
        stop: async () => {
          app.copyLogs();
          const res = await app.stop();
          smoke = app.smoke;
          return res;
        },
      };
      smoke = app.smoke;
      jobboredHome = app.jobboredHome;
      version = app.version;
      appInfo.version = app.version || bundleVersion;
      steps.stack = app.step;
      if (app.step.ok && bundleVersion && app.version !== bundleVersion) {
        steps.stack = { ok: false, detail: `the app reported ${app.version}, but the bundle's Info.plist says ${bundleVersion}` };
      }
      if (app.step.ok) {
        const appRoot = String(app.appRoot || "");
        if (!appRoot.startsWith(`${bundle.bundle}/`)) {
          steps.stack = { ok: false, detail: `the app runs from ${appRoot || "nowhere"}, not from inside ${bundle.bundle}` };
        } else {
          build = await expectedBuild(appRoot, app.version);
        }
      }
    } else {
      const src = await startSourceStack({ ports, breakName, build, logsDir, egressLog, proxyUrl: /** @type {any} */ (proxy).url, pdfNetLogDir });
      stack = {
        ownedPids: () => src.supervisor.ownedPids(),
        stop: async () => {
          await src.supervisor.stop();
          if (existsSync(join(src.home, ".jobbored", "logs"))) cpSync(join(src.home, ".jobbored", "logs"), join(logsDir, "home"), { recursive: true });
          rmSync(src.home, { recursive: true, force: true });
          return { ok: true, detail: "supervisor stopped" };
        },
      };
      jobboredHome = join(src.home, ".jobbored");
      await src.supervisor.start();
      const { evaluateSmoke } = await loadAppConfig();
      const snap = src.supervisor.snapshot();
      const ping = (await getJson(`http://127.0.0.1:${ports.dashboard}/__proxy/ping`, { origin: `http://localhost:${ports.dashboard}` })).body;
      const verdict = evaluateSmoke(snap, ping, SOURCE_VERSION, build);
      steps.stack = {
        ok: verdict.ok,
        detail: verdict.ok
          ? `dashboard, API and worker running (pids ${src.supervisor.ownedPids().join(", ")})`
          : stackFailureDetail(snap, verdict.failures),
      };
    }
    owned = stack.ownedPids();
    if (steps.stack.ok) {
      const pre = await preflight(ports, version, build);
      steps.ping = pre.ping;
      steps.desktopBuild = pre.desktopBuild;
      steps.workflowHealth = pre.workflowHealth;
      // RC-8's setup: a real prepare run on one pasted sample posting. The
      // journey runs either way, so RC-8 reports this step's reason itself.
      inbox = pre.workflowHealth.ok && jobboredHome
        ? await prepareInboxSample({ apiPort: ports.api, jobboredHome, log: (line) => process.stdout.write(`release check: ${line}\n`) })
        : { ok: false, detail: "the workflow API is not mounted, so no application was prepared", pdfBrowser: "" };
      if (pdfNetLogDir) {
        inbox.pdfNetwork = pdfNetLogVerdict(pdfNetLogDir, { printed: inbox.ok });
        pdfBrowserEgress = inbox.pdfNetwork.problems;
      }
      steps.inbox = { ok: inbox.ok, detail: inbox.detail };
      // The journey runs even when a preflight failed, so every check reports
      // for itself (finding F7): the API-unmounted canary needs RC-6 to run.
      const run = await runPlaywright(
        {
          JOBBORED_RELEASE_CHECK_MODE: mode,
          JOBBORED_RELEASE_CHECK_DASHBOARD_PORT: String(ports.dashboard),
          JOBBORED_RELEASE_CHECK_API_PORT: String(ports.api),
          JOBBORED_RELEASE_CHECK_WORKER_PORT: String(ports.worker),
          JOBBORED_RELEASE_CHECK_VERSION: version,
          JOBBORED_RELEASE_CHECK_BUILD: build,
          JOBBORED_RELEASE_CHECK_OUT: out,
          JOBBORED_RELEASE_CHECK_EGRESS_LOG: egressLog,
          JOBBORED_RELEASE_CHECK_BROWSER_PROXY: browserProxy.url,
          // RC-9: packaged only; the spec skips the window check without it.
          JOBBORED_RELEASE_CHECK_CDP_PORT: cdpPort ? String(cdpPort) : "",
          JOBBORED_RELEASE_CHECK_INBOX: JSON.stringify(inbox),
          [BREAK_ENV]: breakName,
        },
        join(logsDir, "playwright.log"),
      );
      const reportPath = join(out, "playwright-report.json");
      let json = null;
      try {
        json = existsSync(reportPath) ? JSON.parse(readFileSync(reportPath, "utf8")) : null;
      } catch {
        json = null;
      }
      if (json) checks = readPlaywrightResults(json, mode);
      else checks = checks.map((c) => ({ ...c, detail: `The journey did not report (exit ${run.code ?? run.signal}).` }));
      steps.journey = journeyStep(run, json, checks);
    }
  } catch (err) {
    steps.stack = { ok: false, detail: /** @type {Error} */ (err).message };
  }

  try {
    const stopped = await stopStack();
    const busy = [];
    for (const port of Object.values(ports)) if (await portInUse(port)) busy.push(port);
    const problems = [...(stopped.ok ? [] : [stopped.detail]), ...(busy.length ? [`ports still in use after stopping: ${busy.join(", ")}`] : [])];
    steps.release = problems.length
      ? { ok: false, detail: problems.join("; ") }
      : { ok: true, detail: `${stopped.detail}; stopped pids ${owned.join(", ") || "none"}; ports free` };
  } catch (err) {
    steps.release = { ok: false, detail: /** @type {Error} */ (err).message };
  }
  await proxy?.close();
  await browserProxy.close();
  if (pdfNetLogDir) rmSync(pdfNetLogDir, { recursive: true, force: true });
  process.off("SIGINT", onSignal);
  process.off("SIGTERM", onSignal);

  const network = { ...readNetwork(join(out, "journal")), serverEgress: readEgressLog(egressLog), ...(pdfBrowserEgress ? { pdfBrowserEgress } : {}) };
  const report = assembleReport({
    runId,
    mode,
    breakName,
    app: appInfo,
    ports,
    seconds: Math.round((Date.now() - started) / 100) / 10,
    steps,
    checks,
    screenshots: readScreenshots(out, mode),
    network,
    smoke,
    inbox,
  });
  writeFileSync(join(out, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  writeFileSync(join(out, "release-check.md"), renderSummary(report));
  process.stdout.write(`\n${renderSummary(report)}\nreport: ${join(out, "report.json")}\n`);
  return report.ok ? 0 : 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().then(
    (code) => process.exit(code),
    (err) => {
      process.stderr.write(`release check: ${err && err.stack ? err.stack : err}\n`);
      process.exit(1);
    },
  );
}
