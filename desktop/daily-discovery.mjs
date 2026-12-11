/**
 * The desktop app's daily discovery timer: on macOS, the only local
 * scheduler (the launchd refresh job is retired, and the runner refuses a
 * scheduled-local run that this timer did not start).
 *
 * Once a minute it reads the dashboard's schedule from worker-config.json
 * and, once per local day after the chosen time, runs
 * scripts/run-scheduled-discovery.mjs --desktop-timer on the app's own Node.
 * A Mac that slept through the time catches up on wake.
 *
 * "Is today done?" is answered by the runner's own record of today's run
 * (scripts/lib/scheduled-claim.mjs), not by state kept here, so a failed
 * write or a relaunch can neither lose nor repeat a day. A run that sent
 * nothing (worker down or busy) leaves the day open and is retried after a
 * short back-off.
 *
 * Each tick also writes a heartbeat (desktop-timer.json, beside the worker
 * config) naming the sheet it serves. The worker's schedule-status reads it
 * to say "installed" only while this timer is alive and serving that sheet.
 *
 * Electron-free: spawn, clock, timers, file IO and the shared modules are
 * injected so the tests drive it without the app.
 */
import { spawn as nodeSpawn } from "node:child_process";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export const TICK_MS = 60_000;
/** A run still going after this long is stopped and treated as finished. */
export const RUN_TIMEOUT_MS = 45 * 60_000;
/** After a run that sent nothing (worker down or busy), retry after. */
export const RETRY_AFTER_MS = 10 * 60_000;
/** After any other failure (e.g. the worker rejected the request), retry after. */
export const RETRY_AFTER_FAILURE_MS = 60 * 60_000;
/** scripts/run-scheduled-discovery.mjs EXIT_WORKER_UNAVAILABLE: nothing was sent. */
export const EXIT_WORKER_UNAVAILABLE = 75;
export const HEARTBEAT_FILE = "desktop-timer.json";

/**
 * True when it is time to try today's run.
 * @param {{ enabled: boolean, hour: number, minute: number }} setting
 * @param {"sent" | "busy" | "open"} dayState from scheduledDayState
 * @param {number} retryAfterMs epoch ms before which no retry happens (0 = none)
 * @param {Date} now
 */
export function isRunDue(setting, dayState, retryAfterMs, now) {
  if (!setting.enabled) return false;
  if (dayState !== "open") return false;
  if (retryAfterMs && now.getTime() < retryAfterMs) return false;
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
 * @typedef {object} Claims scripts/lib/scheduled-claim.mjs
 * @property {(options: { env: Record<string, string | undefined>, cwd: string }) => string} scheduledDispatchDir
 * @property {(dir: string, now: Date) => "sent" | "busy" | "open"} scheduledDayState
 * @property {(date: Date) => string} localDay
 */

/**
 * @param {object} options
 * @param {string} options.appRoot
 * @param {{ cmd: string, env: Record<string, string | undefined>, cwd?: string }} options.workerSpec
 *   the worker's resolved spawn spec; its Node binary and env (config paths,
 *   ELECTRON_RUN_AS_NODE) are reused so the runner sees what the worker sees
 * @param {ConfigShape} options.configShape
 * @param {Claims} options.claims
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
 * @param {(pathname: string) => void} [options.removeFile]
 * @param {(line: string) => void} [options.log]
 * @param {(chunk: string) => void} [options.onOutput]
 */
export function createDailyDiscovery({
  appRoot,
  workerSpec,
  configShape,
  claims,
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
  removeFile = (pathname) => rmSync(pathname, { force: true }),
  log = () => {},
  onOutput = () => {},
}) {
  if (!configShape || typeof configShape.scheduledTarget !== "function" || typeof configShape.resolveConfigPath !== "function") {
    throw new TypeError("daily-discovery: configShape (scripts/lib/worker-config-shape.mjs) is required");
  }
  if (!claims || typeof claims.scheduledDayState !== "function" || typeof claims.scheduledDispatchDir !== "function" || typeof claims.localDay !== "function") {
    throw new TypeError("daily-discovery: claims (scripts/lib/scheduled-claim.mjs) is required");
  }
  const cwd = workerSpec.cwd || appRoot;
  // The worker expands `~` and resolves relative paths against its cwd; do the same.
  const workerConfigPath = configShape.resolveConfigPath(
    String(workerSpec.env.BROWSER_USE_DISCOVERY_WORKER_CONFIG || workerSpec.env.BROWSER_USE_DISCOVERY_CONFIG_PATH || ""),
    { home, cwd },
  );
  if (!workerConfigPath) throw new TypeError("daily-discovery: worker spec has no worker config path");
  const heartbeatPath = join(dirname(workerConfigPath), HEARTBEAT_FILE);
  const dispatchDir = claims.scheduledDispatchDir({ env: workerSpec.env, cwd });
  const script = join(appRoot, "scripts", "run-scheduled-discovery.mjs");

  let interval = null;
  /** @type {any} */
  let child = null;
  let stopped = false;
  /** In memory only: a relaunch simply retries, and the runner's record prevents a repeat. */
  let retryAfterMs = 0;
  let lastResult = null;

  function target() {
    let raw = {};
    try {
      raw = parseObject(readFile(workerConfigPath));
    } catch {
      raw = {};
    }
    return configShape.scheduledTarget(raw);
  }

  /**
   * The heartbeat says "this timer will run that sheet's schedule": written
   * only while the schedule is on, names a sheet, and the app's own worker
   * is serving; otherwise removed, so nothing looks scheduled that is not.
   */
  function beat(current, ready) {
    try {
      if (!current.enabled || !current.sheetId || !ready) {
        removeFile(heartbeatPath);
        return;
      }
      writeFile(
        heartbeatPath,
        `${JSON.stringify(
          { pid: process.pid, updatedAt: now().toISOString(), sheetId: current.sheetId, hour: current.hour, minute: current.minute },
          null,
          2,
        )}\n`,
      );
    } catch (error) {
      log(`daily discovery: heartbeat not written (${error instanceof Error ? error.message : String(error)})`);
    }
  }

  function runNow(current = target(), day = claims.localDay(now())) {
    if (child || stopped) return false;
    const startedAt = now();
    // --day: the runner claims the day this timer decided on, so a run
    // started a moment before midnight never spends tomorrow's slot.
    const args = [script, "--trigger", "scheduled-local", "--desktop-timer", "--no-start-worker", "--day", day];
    if (current.sheetId) args.push("--sheet-id", current.sheetId);
    log("daily discovery: starting");
    /** @type {any} */
    let proc;
    try {
      proc = spawn(workerSpec.cmd, args, {
        cwd,
        env: /** @type {any} */ ({ ...workerSpec.env }),
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch (error) {
      retryAfterMs = startedAt.getTime() + RETRY_AFTER_MS;
      log(`daily discovery: could not start (${error instanceof Error ? error.message : String(error)}); retrying later`);
      return false;
    }
    child = proc;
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
        lastResult = { code, error, finishedAt: now().toISOString() };
        const sentNothing = error === "spawn" || code === EXIT_WORKER_UNAVAILABLE;
        // A sent day is never retried (the runner's record says so). Anything
        // that left today open retries: soon when the worker was down or busy,
        // after an hour for other failures, so a lasting error is not hammered.
        retryAfterMs = now().getTime() + (sentNothing || code === 0 ? RETRY_AFTER_MS : RETRY_AFTER_FAILURE_MS);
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
      const current = target();
      // The runner would fall back to `npm` when no worker answers, and a
      // packaged app has no npm; wait for the supervisor's own worker.
      const ready = isWorkerReady();
      beat(current, ready);
      if (child || !ready) return;
      const at = now();
      if (!isRunDue(current, claims.scheduledDayState(dispatchDir, at), retryAfterMs, at)) return;
      runNow(current, claims.localDay(at));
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
      try {
        removeFile(heartbeatPath);
      } catch {
        // best effort; a stale heartbeat ages out
      }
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
    heartbeatPath: () => heartbeatPath,
    dispatchDir: () => dispatchDir,
    status() {
      return { target: target(), day: claims.scheduledDayState(dispatchDir, now()), running: Boolean(child), retryAfterMs, lastResult };
    },
  };
}
