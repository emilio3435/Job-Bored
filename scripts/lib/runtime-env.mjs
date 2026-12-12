/**
 * How to spawn each JobBored server. This file is the contract between the
 * source launchers (scripts/start-*-local.mjs) and the desktop supervisor
 * (DESK-A, desktop/supervisor.mjs). GFX R14 froze it; change it only with
 * both sides.
 *
 * @typedef {object} RuntimePorts
 * @property {number} [dashboard] dev-server.mjs listen port (PORT). Default 8080.
 * @property {number} [api] server/index.mjs listen port (PORT, and the
 *   dashboard's JOBBORED_API_PORT). Default 3847.
 * @property {number} [worker] discovery worker port
 *   (BROWSER_USE_DISCOVERY_PORT). Default 8644.
 *
 * @typedef {object} RuntimeEnvOptions
 * @property {string} appRoot Absolute path of the app: a repo checkout in
 *   source mode, the read-only bundle's app folder in desktop mode.
 * @property {string} [home] Absolute HOME for the child. Required in desktop
 *   mode; every write lands under `<home>/.jobbored`.
 * @property {string} [execPath] Absolute runtime binary. Required in desktop
 *   mode: Electron's `process.execPath`, run with ELECTRON_RUN_AS_NODE=1
 *   (S1). Source mode defaults to `node` on PATH, as the launchers always did.
 * @property {boolean} [desktop] Desktop mode. Omitted: true only when
 *   `baseEnv.JOBBORED_DESKTOP === "1"`.
 * @property {string} [desktopVersion] The app's version, surfaced by the
 *   dashboard's /__proxy/ping as `desktopVersion`.
 * @property {string} [desktopBuild] Desktop mode: this build's fingerprint
 *   (desktop/identity.mjs). Every server echoes it in its health answer as
 *   `desktopBuild`, so the app attaches only to its own servers.
 * @property {boolean} [desktopWindow] Desktop mode: the app shows the
 *   dashboard in its own window. The ping answers `desktopWindow: true`.
 * @property {string} [autopilotToken] The secret the app's nightly timer
 *   sends as `X-JobBored-Autopilot-Token`. Given to the API child and the
 *   discovery worker child (which answers the nightly search, contract
 *   NIGHTLY-SEARCH-CONTRACT), as JOBBORED_AUTOPILOT_TOKEN; the dashboard
 *   never sees it. 16-400
 *   characters of A-Z, a-z, 0-9, `-` and `_` (base64url).
 * @property {string} [launchKey] Desktop mode: this launch's secret for the
 *   dashboard child only, as JOBBORED_DESKTOP_LAUNCH_KEY. The dashboard
 *   answers the app's ping challenge with an HMAC of it, so the app shows
 *   only the dashboard it started (Sol B1). Same pattern as autopilotToken.
 * @property {RuntimePorts} [ports] Port overrides; distinct, 1-65535.
 * @property {Record<string, string | undefined>} [baseEnv] Environment the
 *   child inherits. Default `process.env`.
 * @property {(message: string) => void} [warn] Receives unreadable env-file
 *   warnings. Default: silent.
 *
 * @typedef {object} RuntimeSpawnSpec
 * @property {string} cmd Executable. Pass to `spawn(cmd, args, { cwd, env })`
 *   with no `shell` option (R18). The source-mode scraper is always `npm`
 *   (execPath ignored); spawn it through scripts/lib/spawn-npm.mjs.
 * @property {string[]} args Argument vector; never a shell string.
 * @property {Record<string, string>} env Complete child environment.
 * @property {string} cwd Working directory.
 *
 * Desktop mode sets, on every child: ELECTRON_RUN_AS_NODE=1,
 * JOBBORED_DESKTOP=1, JOBBORED_DESKTOP_VERSION, JOBBORED_DESKTOP_BUILD and
 * JOBBORED_DESKTOP_WINDOW (each only when given; an inherited value is
 * dropped), JOBBORED_REPO=<appRoot>, HOME, JOBBORED_HOME,
 * JOBBORED_BOOTSTRAP_STATE_PATH, JOBBORED_DASHBOARD_CONFIG_PATH,
 * JOBBORED_WORKFLOW=1 and JOBBORED_WORKFLOW_DIR=<JOBBORED_HOME>/workflow
 * (never inherited: the build decides that the dossier is on), and a PATH
 * that includes /usr/sbin (F2). On a non-default dashboard port the API
 * child also trusts that port's two loopback origins
 * (COMMAND_CENTER_ALLOWED_ORIGINS) unless the environment already names some.
 * JOBBORED_AUTOPILOT_TOKEN reaches the API and worker children only when
 * `autopilotToken` is given; in desktop mode an inherited value is dropped from every child.
 * JOBBORED_DESKTOP_LAUNCH_KEY reaches the dashboard child only, only when
 * `launchKey` is given; an inherited value is dropped from every child.
 * Invalid options throw TypeError: nothing is spawned on a guess.
 */

import { existsSync, readFileSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import { mergeEnvFileValues, parseEnvFileText } from "./env-file-merge.mjs";
import { applyAtsProviderAliases, applyDiscoveryWorkerLlmAliases } from "./llm-env.mjs";
import { resolveJobBoredPaths } from "./paths.mjs";

export const DEFAULT_RUNTIME_PORTS = Object.freeze({
  dashboard: 8080,
  api: 3847,
  worker: 8644,
});

export const WORKER_ENTRY = "integrations/browser-use-discovery/src/server.ts";
export const BOOTSTRAP_STATE_FILENAME = "discovery-local-bootstrap.json";
const SYSTEM_PATH_DIRS = ["/usr/bin", "/bin", "/usr/sbin", "/sbin"];
const DESKTOP_VERSION_PATTERN = /^[0-9A-Za-z][0-9A-Za-z.+-]{0,63}$/;
/* "<version>+<buildId>" or "<version>+src:<hash of appRoot>": printable,
   no control characters, bounded. It is an env value, never a shell word. */
const DESKTOP_BUILD_PATTERN = /^[0-9A-Za-z][\x20-\x7e]{0,1023}$/;
/* server/autopilot-api.mjs reads at most 400 characters of it. */
const AUTOPILOT_TOKEN_PATTERN = /^[A-Za-z0-9_-]{16,400}$/;
const BROWSER_COMMAND_ENV_KEYS = [
  "BROWSER_USE_DISCOVERY_BROWSER_COMMAND",
  "BROWSER_USE_COMMAND",
  "DISCOVERY_BROWSER_COMMAND",
];

/** @param {unknown} value */
function clean(value) {
  return String(value ?? "").trim();
}

/**
 * @param {string} label
 * @param {unknown} value
 */
function requireAbsolutePath(label, value) {
  const path = typeof value === "string" ? value : "";
  if (!path || path.includes("\0") || !isAbsolute(path)) {
    throw new TypeError(`runtime-env: ${label} must be an absolute path`);
  }
  return path;
}

/**
 * @param {RuntimePorts | undefined} ports
 * @returns {Partial<Record<keyof RuntimePorts, number>>}
 */
function normalizePorts(ports) {
  /** @type {Partial<Record<keyof RuntimePorts, number>>} */
  const out = {};
  if (ports == null) return out;
  if (typeof ports !== "object") throw new TypeError("runtime-env: ports must be an object");
  const seen = new Set();
  for (const key of /** @type {(keyof RuntimePorts)[]} */ (["dashboard", "api", "worker"])) {
    const raw = ports[key];
    if (raw === undefined) continue;
    if (!Number.isInteger(raw) || raw < 1 || raw > 65535) {
      throw new TypeError(`runtime-env: ports.${key} must be an integer 1-65535`);
    }
    if (seen.has(raw)) throw new TypeError(`runtime-env: ports.${key} duplicates another port`);
    seen.add(raw);
    out[key] = raw;
  }
  return out;
}

/** Single-quote one word for a POSIX shell. */
export function shellQuote(value) {
  return `'${String(value).replaceAll("'", `'\\''`)}'`;
}

/**
 * @param {RuntimeEnvOptions} opts
 */
function normalizeOptions(opts) {
  if (!opts || typeof opts !== "object") throw new TypeError("runtime-env: options are required");
  const baseEnv = opts.baseEnv && typeof opts.baseEnv === "object" ? opts.baseEnv : process.env;
  const appRoot = requireAbsolutePath("appRoot", opts.appRoot);
  const desktop =
    typeof opts.desktop === "boolean" ? opts.desktop : clean(baseEnv.JOBBORED_DESKTOP) === "1";
  const ports = normalizePorts(opts.ports);
  const warn = typeof opts.warn === "function" ? opts.warn : () => {};
  if (opts.autopilotToken !== undefined && opts.autopilotToken !== null
      && (typeof opts.autopilotToken !== "string" || !AUTOPILOT_TOKEN_PATTERN.test(opts.autopilotToken))) {
    throw new TypeError("runtime-env: autopilotToken must be 16-400 base64url characters");
  }
  const autopilotToken = typeof opts.autopilotToken === "string" ? opts.autopilotToken : "";
  if (opts.launchKey !== undefined && opts.launchKey !== null
      && (typeof opts.launchKey !== "string" || !AUTOPILOT_TOKEN_PATTERN.test(opts.launchKey))) {
    throw new TypeError("runtime-env: launchKey must be 16-400 base64url characters");
  }
  const launchKey = typeof opts.launchKey === "string" ? opts.launchKey : "";

  if (!desktop) {
    const home = opts.home ? requireAbsolutePath("home", opts.home) : "";
    const execPath = opts.execPath ? requireAbsolutePath("execPath", opts.execPath) : "";
    return { desktop, appRoot, home, execPath, ports, baseEnv, warn, desktopVersion: "", desktopBuild: "", desktopWindow: false, autopilotToken, launchKey: "" };
  }

  const home = requireAbsolutePath("home", opts.home);
  const execPath = requireAbsolutePath("execPath", opts.execPath);
  const desktopVersion = opts.desktopVersion === undefined || opts.desktopVersion === null
    ? ""
    : String(opts.desktopVersion);
  if (desktopVersion && !DESKTOP_VERSION_PATTERN.test(desktopVersion)) {
    throw new TypeError("runtime-env: desktopVersion must look like a version (1.2.3)");
  }
  const desktopBuild = opts.desktopBuild === undefined || opts.desktopBuild === null ? "" : String(opts.desktopBuild);
  if (desktopBuild && !DESKTOP_BUILD_PATTERN.test(desktopBuild)) {
    throw new TypeError("runtime-env: desktopBuild must be printable text");
  }
  if (opts.desktopWindow !== undefined && typeof opts.desktopWindow !== "boolean") {
    throw new TypeError("runtime-env: desktopWindow must be true or false");
  }
  const desktopWindow = opts.desktopWindow === true;
  return { desktop, appRoot, home, execPath, ports, baseEnv, warn, desktopVersion, desktopBuild, desktopWindow, autopilotToken, launchKey };
}

/** @param {Record<string, unknown>} env */
function stringEnv(env) {
  /** @type {Record<string, string>} */
  const out = {};
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined || value === null) continue;
    out[key] = String(value);
  }
  return out;
}

/** @param {unknown} path */
function withSystemPath(path) {
  const parts = clean(path).split(":").filter(Boolean);
  for (const dir of SYSTEM_PATH_DIRS) {
    if (!parts.includes(dir)) parts.push(dir);
  }
  return parts.join(":");
}

/**
 * The environment every desktop child shares.
 * @param {ReturnType<typeof normalizeOptions>} o
 */
function desktopBaseEnv(o) {
  const inheritedHome = clean(o.baseEnv.JOBBORED_HOME);
  const jobBoredHome = inheritedHome && isAbsolute(inheritedHome)
    ? inheritedHome
    : join(o.home, ".jobbored");
  /** @type {Record<string, string | undefined>} */
  const env = {
    ...o.baseEnv,
    HOME: o.home,
    PATH: withSystemPath(o.baseEnv.PATH),
    ELECTRON_RUN_AS_NODE: "1",
    JOBBORED_DESKTOP: "1",
    JOBBORED_DESKTOP_VERSION: o.desktopVersion || undefined,
    JOBBORED_DESKTOP_BUILD: o.desktopBuild || undefined,
    JOBBORED_DESKTOP_WINDOW: o.desktopWindow ? "1" : undefined,
    // Only the API and worker children get the timer's secret, and only the
    // app's own value (resolveScraperEnv, resolveWorkerEnv).
    JOBBORED_AUTOPILOT_TOKEN: undefined,
    // Only the dashboard child gets this launch's key (resolveDevServerEnv).
    JOBBORED_DESKTOP_LAUNCH_KEY: undefined,
    JOBBORED_REPO: o.appRoot,
    JOBBORED_HOME: jobBoredHome,
    JOBBORED_BOOTSTRAP_STATE_PATH: join(jobBoredHome, BOOTSTRAP_STATE_FILENAME),
    JOBBORED_DASHBOARD_CONFIG_PATH: join(jobBoredHome, "desktop", "config.js"),
    /* The desktop app always runs the role workflow (the tabbed dossier):
       the API mounts it only with JOBBORED_WORKFLOW=1 and an absolute state
       folder. The build decides, not the environment (W3 3.7, safe default
       S-2), and the supervisor refuses an API that reports it missing. */
    JOBBORED_WORKFLOW: "1",
    JOBBORED_WORKFLOW_DIR: join(jobBoredHome, "workflow"),
  };
  return env;
}

/**
 * @param {ReturnType<typeof normalizeOptions>} o
 */
function sourceBaseEnv(o) {
  /** @type {Record<string, string | undefined>} */
  const env = { ...o.baseEnv };
  if (o.home) env.HOME = o.home;
  return env;
}

/**
 * @param {string[]} paths
 * @param {(message: string) => void} warn
 */
function readEnvFileLayers(paths, warn) {
  /** @type {Record<string, string>[]} */
  const layers = [];
  for (const path of paths) {
    if (!path || !existsSync(path)) continue;
    try {
      layers.push(parseEnvFileText(readFileSync(path, "utf8")));
    } catch (err) {
      warn(`could not read ${path}: ${err && /** @type {Error} */ (err).message ? /** @type {Error} */ (err).message : String(err)}`);
    }
  }
  return layers;
}

/**
 * @param {ReturnType<typeof normalizeOptions>} o
 * @param {Record<string, string | undefined>} env
 */
function jobBoredPathsFor(o, env) {
  const scoped =
    o.home && !clean(env.JOBBORED_HOME) ? { ...env, JOBBORED_HOME: join(o.home, ".jobbored") } : env;
  return resolveJobBoredPaths({ env: scoped, repoRoot: o.appRoot, cwd: o.appRoot });
}

/**
 * @param {ReturnType<typeof normalizeOptions>} o
 * @param {Record<string, string | undefined>} env
 * @param {Record<string, keyof RuntimePorts>} keys env key -> port it takes
 */
function applyPorts(o, env, keys) {
  for (const [envKey, portKey] of Object.entries(keys)) {
    const port = o.ports[portKey];
    if (port !== undefined) env[envKey] = String(port);
  }
  return env;
}

/**
 * dev-server.mjs: the dashboard, /__proxy/*, and the /profile proxy.
 * @param {RuntimeEnvOptions} opts
 * @returns {RuntimeSpawnSpec}
 */
export function resolveDevServerEnv(opts) {
  const o = normalizeOptions(opts);
  const env = o.desktop ? desktopBaseEnv(o) : sourceBaseEnv(o);
  applyPorts(o, env, {
    PORT: "dashboard",
    JOBBORED_API_PORT: "api",
    BROWSER_USE_DISCOVERY_PORT: "worker",
  });
  if (o.desktop && o.launchKey) env.JOBBORED_DESKTOP_LAUNCH_KEY = o.launchKey;
  // The app loads and probes 127.0.0.1 exactly; its dashboard binds there too (Sol B1).
  if (o.desktop) env.COMMAND_CENTER_LISTEN_HOST = "127.0.0.1";
  return {
    cmd: o.execPath || "node",
    args: ["dev-server.mjs"],
    env: stringEnv(env),
    cwd: o.appRoot,
  };
}

/**
 * server/index.mjs: the local API (/profile, /api/*).
 * Source mode is `npm run start --prefix server`, as start-scraper-local.mjs
 * always ran it; desktop mode runs index.mjs directly (no npm in the bundle).
 * @param {RuntimeEnvOptions} opts
 * @returns {RuntimeSpawnSpec}
 */
export function resolveScraperEnv(opts) {
  const o = normalizeOptions(opts);
  const base = o.desktop ? desktopBaseEnv(o) : sourceBaseEnv(o);
  const files = o.desktop
    ? [jobBoredPathsFor(o, base).workerEnv]
    : [
        join(o.appRoot, "server", ".env"),
        join(o.appRoot, "integrations", "browser-use-discovery", ".env"),
      ];
  // The scraper has always let a later file's value (even an empty one)
  // replace an earlier one; the process env wins over every file.
  const fromFiles = Object.assign({}, ...readEnvFileLayers(files, o.warn));
  /** @type {Record<string, string | undefined>} */
  const env = { ...fromFiles, ...base };
  const fallbackGemini = clean(
    env.ATS_GEMINI_API_KEY ||
      env.GEMINI_API_KEY ||
      env.BROWSER_USE_DISCOVERY_GEMINI_API_KEY ||
      env.DISCOVERY_GEMINI_API_KEY,
  );
  if (!clean(env.ATS_GEMINI_API_KEY) && fallbackGemini) env.ATS_GEMINI_API_KEY = fallbackGemini;
  if (!clean(env.GEMINI_API_KEY) && fallbackGemini) env.GEMINI_API_KEY = fallbackGemini;
  applyPorts(o, env, { PORT: "api" });
  if (o.autopilotToken) env.JOBBORED_AUTOPILOT_TOKEN = o.autopilotToken;
  // The app probes its API on 127.0.0.1; an inherited hosted-deploy setting must not widen it.
  if (o.desktop) env.LISTEN_HOST = "127.0.0.1";
  const dashboardPort = o.ports.dashboard;
  if (o.desktop && dashboardPort !== undefined && dashboardPort !== DEFAULT_RUNTIME_PORTS.dashboard
      && !clean(env.COMMAND_CENTER_ALLOWED_ORIGINS)) {
    // The API trusts only :8080's origins by default; a dashboard on another
    // port (a smoke or check run) must still reach its own API.
    env.COMMAND_CENTER_ALLOWED_ORIGINS = `http://localhost:${dashboardPort},http://127.0.0.1:${dashboardPort}`;
  }
  const aliased = applyAtsProviderAliases(env);

  if (!o.desktop) {
    return {
      cmd: "npm",
      args: ["run", "start", "--prefix", "server"],
      env: stringEnv(aliased),
      cwd: o.appRoot,
    };
  }
  return {
    cmd: o.execPath,
    args: ["index.mjs"],
    env: stringEnv(aliased),
    cwd: join(o.appRoot, "server"),
  };
}

/**
 * @param {Record<string, string | undefined>} source
 */
function readFirstEnvValue(source) {
  for (const key of BROWSER_COMMAND_ENV_KEYS) {
    const value = clean(source[key]);
    if (value) return value;
  }
  return "";
}

/**
 * @param {ReturnType<typeof normalizeOptions>} o
 * @param {Record<string, string>} fromFiles
 */
function resolveBrowserUseCommand(o, fromFiles) {
  const bundled = join(o.appRoot, "integrations", "browser-use-discovery", "bin", "browser-use-agent-browser.mjs");
  const processCommand = readFirstEnvValue(o.baseEnv);
  if (processCommand) {
    // session.ts executes this through a shell. A configured executable path
    // is one word even when HOME or the app folder contains spaces.
    return existsSync(processCommand) ? shellQuote(processCommand) : processCommand;
  }

  const fileCommand = readFirstEnvValue(fromFiles);
  const isPathLike = fileCommand.includes("/") || fileCommand.includes("\\");
  if (fileCommand && (!isPathLike || existsSync(resolve(o.appRoot, fileCommand)))) {
    return isPathLike ? shellQuote(fileCommand) : fileCommand;
  }
  if (fileCommand) {
    o.warn(`ignoring stale browser command from env file because it does not exist: ${fileCommand}`);
  }
  // Desktop: the bin's `#!/usr/bin/env node` finds no node on a fresh Mac,
  // so run it on Electron's Node. The worker spawns this line through a
  // shell (session.ts), so each path is quoted for a HOME with spaces (R18).
  return o.desktop ? `${shellQuote(o.execPath)} ${shellQuote(bundled)}` : bundled;
}

/**
 * integrations/browser-use-discovery/src/server.ts under strip-types.
 * @param {RuntimeEnvOptions} opts
 * @returns {RuntimeSpawnSpec}
 */
export function resolveWorkerEnv(opts) {
  const o = normalizeOptions(opts);
  const base = o.desktop ? desktopBaseEnv(o) : sourceBaseEnv(o);
  const initialPaths = jobBoredPathsFor(o, base);
  const files = (o.desktop
    ? [initialPaths.workerEnv]
    : [
        join(o.appRoot, "integrations", "browser-use-discovery", ".env"),
        join(o.appRoot, "server", ".env"),
        initialPaths.workerEnv,
      ]
  ).filter((path, index, all) => path && all.indexOf(path) === index);
  // Later files override earlier ones, but a present-but-EMPTY value never
  // erases a configured one (scripts/lib/env-file-merge.mjs).
  const fromFiles = mergeEnvFileValues(readEnvFileLayers(files, o.warn));
  /** @type {Record<string, string | undefined>} */
  const env = { ...fromFiles, ...base };
  applyPorts(o, env, { BROWSER_USE_DISCOVERY_PORT: "worker" });
  const paths = jobBoredPathsFor(o, env);
  const fallbackGemini =
    clean(env.BROWSER_USE_DISCOVERY_GEMINI_API_KEY) ||
    clean(env.ATS_GEMINI_API_KEY) ||
    clean(env.GEMINI_API_KEY);
  const runtimeEnv = {
    ...env,
    BROWSER_USE_DISCOVERY_RUN_MODE: clean(env.BROWSER_USE_DISCOVERY_RUN_MODE) || "local",
    BROWSER_USE_DISCOVERY_HOST: clean(env.BROWSER_USE_DISCOVERY_HOST) || "127.0.0.1",
    BROWSER_USE_DISCOVERY_PORT:
      clean(env.BROWSER_USE_DISCOVERY_PORT) || String(DEFAULT_RUNTIME_PORTS.worker),
    BROWSER_USE_DISCOVERY_CONFIG_PATH:
      clean(env.BROWSER_USE_DISCOVERY_CONFIG_PATH) ||
      clean(env.BROWSER_USE_DISCOVERY_WORKER_CONFIG) ||
      paths.workerConfig,
    BROWSER_USE_DISCOVERY_WORKER_CONFIG:
      clean(env.BROWSER_USE_DISCOVERY_WORKER_CONFIG) ||
      clean(env.BROWSER_USE_DISCOVERY_CONFIG_PATH) ||
      paths.workerConfig,
    BROWSER_USE_DISCOVERY_ENV_FILE:
      clean(env.BROWSER_USE_DISCOVERY_ENV_FILE) ||
      clean(env.BROWSER_USE_DISCOVERY_WORKER_ENV) ||
      paths.workerEnv,
    BROWSER_USE_DISCOVERY_WORKER_ENV:
      clean(env.BROWSER_USE_DISCOVERY_WORKER_ENV) ||
      clean(env.BROWSER_USE_DISCOVERY_ENV_FILE) ||
      paths.workerEnv,
    BROWSER_USE_DISCOVERY_STATE_DB_PATH:
      clean(env.BROWSER_USE_DISCOVERY_STATE_DB_PATH) || paths.workerStateDb,
    BROWSER_USE_DISCOVERY_BROWSER_COMMAND: resolveBrowserUseCommand(o, fromFiles),
    BROWSER_USE_DISCOVERY_GEMINI_API_KEY: fallbackGemini,
  };
  // The worker refuses a nightly POST /runs without this secret, so the
  // timer's search can only start from this app.
  if (o.autopilotToken) runtimeEnv.JOBBORED_AUTOPILOT_TOKEN = o.autopilotToken;
  return {
    cmd: o.execPath || "node",
    args: ["--experimental-strip-types", WORKER_ENTRY],
    env: stringEnv(applyDiscoveryWorkerLlmAliases(runtimeEnv)),
    cwd: o.appRoot,
  };
}
