/**
 * The desktop app's one daily discovery timer. Replaces the launchd refresh
 * job (com.jobbored.refresh): while the app runs, it reads the dashboard's
 * schedule setting from worker-config.json once a minute and, once per local
 * day after the chosen time, runs scripts/run-scheduled-discovery.mjs on the
 * app's own Node. A Mac that slept through the time catches up on wake.
 *
 * The runner claims each local day itself (one scheduled dispatch per day,
 * whoever fires it), so an old launchd job left loaded can never add a second
 * run; this timer only decides when to try.
 *
 * Electron-free: spawn, clock, timers, file IO and the config rules are
 * injected so the tests drive it without the app (same pattern as
 * supervisor.mjs). The config rules come from the bundle's
 * scripts/lib/worker-config-shape.mjs, the same module the runner uses.
 */
import { spawn as nodeSpawn } from "node:child_process";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export const TICK_MS = 60_000;
/** A run still going after this long is stopped and treated as finished. */
export const RUN_TIMEOUT_MS = 45 * 60_000;
/** After a run that sent nothing (worker down, spawn failed), retry after. */
export const RETRY_AFTER_MS = 10 * 60_000;
/** scripts/run-scheduled-discovery.mjs EXIT_WORKER_UNAVAILABLE: nothing was sent. */
export const EXIT_WORKER_UNAVAILABLE = 75;

/** @param {Date} date */
export function localDay(date) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

/**
 * True when today's run is owed: the schedule is on, today's time has
 * passed, no run started on this day or a later one (a clock moved back
 * never repeats a day), and no retry back-off is pending.
 * @param {{ enabled: boolean, hour: number, minute: number }} setting
 * @param {{ lastRunDay?: string, retryAfter?: string }} state
 * @param {Date} now
 */
export function isRunDue(setting, state, now) {
  if (!setting.enabled) return false;
  const today = localDay(now);
  const last = String(state.lastRunDay || "");
  if (last && last >= today) return false;
  const retryAt = Date.parse(String(state.retryAfter || ""));
  if (Number.isFinite(retryAt) && now.getTime() < retryAt) return false;
  const minutesNow = now.getHours() * 60 + now.getMinutes();
  return minutesNow >= setting.hour * 60 + setting.minute;
}

function parseObject(text) {
  try {
    const parsed = JSON.parse(text);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

/** Write via a temp file and rename, so a crash never leaves torn JSON. */
function atomicWrite(pathname, text) {
  mkdirSync(dirname(pathname), { recursive: true, mode: 0o700 });
  const tmp = `${pathname}.${process.pid}.tmp`;
  writeFileSync(tmp, text, { encoding: "utf8", mode: 0o600 });
  renameSync(tmp, pathname);
}

/**
 * @typedef {object} ConfigShape scripts/lib/worker-config-shape.mjs
 * @property {(raw: unknown) => { sheetId: string, enabled: boolean, hour: number, minute: number }} scheduledTarget
 * @property {(raw: string, options: { home: string, cwd: string }) => string} resolveConfigPath
 */

/**
 * @param {object} options
 * @param {string} options.appRoot
 * @param {string} options.statePath where the last run day is remembered
 * @param {{ cmd: string, env: Record<string, string | undefined>, cwd?: string }} options.workerSpec
 *   the worker's resolved spawn spec; its Node binary and env (config paths,
 *   ELECTRON_RUN_AS_NODE) are reused so the runner sees what the worker sees
 * @param {ConfigShape} options.configShape
 * @param {() => boolean} options.isWorkerReady true once the supervisor's worker is serving
 * @param {string} [options.home]
 * @param {typeof nodeSpawn} [options.spawn]
 * @param {() => Date} [options.now]
 * @param {(fn: () => void, ms: number) => any} [options.setInterval]
 * @param {(handle: any) => void} [options.clearInterval]
 * @param {(fn: () => void, ms: number) => any} [options.setTimeout]
 * @param {(handle: any) => void} [options.clearTimeout]
 * @param {(pathname: string) => string} [options.readFile]
 * @param {(pathname: string, text: string) => void} [options.writeFile]
 * @param {(line: string) => void} [options.log]
 * @param {(chunk: string) => void} [options.onOutput]
 */
export function createDailyDiscovery({
  appRoot,
  statePath,
  workerSpec,
  configShape,
  isWorkerReady,
  home = homedir(),
  spawn = nodeSpawn,
  now = () => new Date(),
  setInterval: startInterval = setInterval,
  clearInterval: stopInterval = clearInterval,
  setTimeout: startTimeout = setTimeout,
  clearTimeout: stopTimeout = clearTimeout,
  readFile = (pathname) => readFileSync(pathname, "utf8"),
  writeFile = atomicWrite,
  log = () => {},
  onOutput = () => {},
}) {
  if (!configShape || typeof configShape.scheduledTarget !== "function" || typeof configShape.resolveConfigPath !== "function") {
    throw new TypeError("daily-discovery: configShape (scripts/lib/worker-config-shape.mjs) is required");
  }
  const cwd = workerSpec.cwd || appRoot;
  // The worker expands `~` and resolves relative paths against its cwd; do the same.
  const workerConfigPath = configShape.resolveConfigPath(
    String(workerSpec.env.BROWSER_USE_DISCOVERY_WORKER_CONFIG || workerSpec.env.BROWSER_USE_DISCOVERY_CONFIG_PATH || ""),
    { home, cwd },
  );
  if (!workerConfigPath) throw new TypeError("daily-discovery: worker spec has no worker config path");
  const script = join(appRoot, "scripts", "run-scheduled-discovery.mjs");

  let interval = null;
  /** @type {any} */
  let child = null;
  let stopped = false;
  /**
   * This process's view of the timer state. Once loaded it is the authority
   * (a failed write never loses or resurrects a day); every write persists
   * all of it, so a later successful write repairs an earlier failed one.
   * @type {Record<string, any> | null}
   */
  let memory = null;

  function read(pathname) {
    try {
      return parseObject(readFile(pathname));
    } catch {
      return {};
    }
  }

  function state() {
    if (!memory) memory = read(statePath);
    return memory;
  }

  function record(patch) {
    memory = { ...state(), ...patch };
    try {
      writeFile(statePath, `${JSON.stringify(memory, null, 2)}\n`);
    } catch (error) {
      log(`daily discovery: could not save state (${error instanceof Error ? error.message : String(error)})`);
    }
  }

  function target() {
    return configShape.scheduledTarget(read(workerConfigPath));
  }

  function runNow(trigger = "scheduled-local") {
    if (child || stopped) return false;
    const current = target();
    const before = state();
    const startedAt = now();
    const args = [script, "--trigger", trigger, "--no-start-worker"];
    if (current.sheetId) args.push("--sheet-id", current.sheetId);
    log(`daily discovery: starting (${trigger})`);
    /** @type {any} */
    let proc;
    try {
      proc = spawn(workerSpec.cmd, args, {
        cwd,
        env: /** @type {any} */ ({ ...workerSpec.env }),
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      record({ lastError: message, lastFinishedAt: now().toISOString(), retryAfter: new Date(startedAt.getTime() + RETRY_AFTER_MS).toISOString() });
      log(`daily discovery: could not start (${message}); retrying later`);
      return false;
    }
    child = proc;
    record({ lastRunDay: localDay(startedAt), lastStartedAt: startedAt.toISOString(), lastTrigger: trigger, retryAfter: "" });
    proc.stdout?.on("data", (chunk) => onOutput(String(chunk)));
    proc.stderr?.on("data", (chunk) => onOutput(String(chunk)));
    let settled = false;
    let guard = null;
    const finish = (code, error) => {
      if (settled) return;
      settled = true;
      try {
        if (guard) stopTimeout(guard);
        child = null;
        const sentNothing = error === "spawn" || code === EXIT_WORKER_UNAVAILABLE;
        const patch = { lastExitCode: code, lastError: error && error !== "spawn" ? error : "", lastFinishedAt: now().toISOString() };
        if (sentNothing) {
          // Nothing reached the worker: give the day back and retry later.
          Object.assign(patch, {
            lastRunDay: before.lastRunDay || "",
            retryAfter: new Date(now().getTime() + RETRY_AFTER_MS).toISOString(),
          });
        }
        record(patch);
        log(`daily discovery: finished (${sentNothing ? "nothing sent; retrying later" : error ? error : `exit ${code}`})`);
      } catch (err) {
        log(`daily discovery: finish failed (${err instanceof Error ? err.message : String(err)})`);
      }
    };
    guard = startTimeout(() => {
      try {
        proc.kill?.("SIGTERM");
      } catch {
        // already gone
      }
      finish(null, "timed out");
    }, RUN_TIMEOUT_MS);
    proc.on("error", (error) => {
      log(`daily discovery: runner error (${error && error.message ? error.message : String(error)})`);
      finish(null, "spawn");
    });
    proc.on("exit", (code) => finish(code, ""));
    return true;
  }

  function tick() {
    if (stopped) return;
    try {
      if (!isRunDue(target(), state(), now())) return;
      // The runner would fall back to `npm` when no worker answers, and a
      // packaged app has no npm; wait for the supervisor's worker instead.
      if (!isWorkerReady()) return;
      runNow();
    } catch (error) {
      log(`daily discovery: tick failed (${error instanceof Error ? error.message : String(error)})`);
    }
  }

  return {
    start() {
      if (interval || stopped) return;
      tick();
      interval = startInterval(tick, TICK_MS);
    },
    /** Stops the timer and any run in flight (app quit or update). */
    stop() {
      stopped = true;
      if (interval) stopInterval(interval);
      interval = null;
      if (child) {
        try {
          child.kill?.("SIGTERM");
        } catch {
          // already gone
        }
      }
    },
    tick,
    runNow,
    isRunning: () => Boolean(child),
    workerConfigPath: () => workerConfigPath,
    status() {
      return { target: target(), ...state(), running: Boolean(child) };
    },
  };
}
