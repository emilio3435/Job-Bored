/**
 * The desktop app's one daily discovery timer. Replaces the launchd refresh
 * job (com.jobbored.refresh): while the app runs, it reads the dashboard's
 * schedule setting from worker-config.json once a minute and, once per local
 * day after the chosen time, runs scripts/run-scheduled-discovery.mjs on the
 * app's own Node. A Mac that slept through the time catches up on wake.
 *
 * Electron-free: spawn, clock, timers, file IO and the config reader are
 * injected so the tests drive it without the app (same pattern as
 * supervisor.mjs).
 */
import { spawn as nodeSpawn } from "node:child_process";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

export const DEFAULT_HOUR = 8;
export const DEFAULT_MINUTE = 15;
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
 * The dashboard's schedule setting, normalized. Only "local" schedules (or a
 * schedule saved before modes existed) belong to this machine.
 * @param {Record<string, any>} settings the picked worker-config payload
 * @returns {{ enabled: boolean, hour: number, minute: number }}
 */
export function readScheduleSetting(settings) {
  const raw = settings && typeof settings === "object" && !Array.isArray(settings) ? settings.schedule : null;
  const schedule = raw && typeof raw === "object" ? raw : {};
  const mode = typeof schedule.mode === "string" ? schedule.mode : "";
  const hour = Number.isInteger(schedule.hour) && schedule.hour >= 0 && schedule.hour <= 23 ? schedule.hour : DEFAULT_HOUR;
  const minute =
    Number.isInteger(schedule.minute) && schedule.minute >= 0 && schedule.minute <= 59 ? schedule.minute : DEFAULT_MINUTE;
  return { enabled: schedule.enabled === true && (mode === "" || mode === "local"), hour, minute };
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
 * @param {object} options
 * @param {string} options.appRoot
 * @param {string} options.statePath where the last run day is remembered
 * @param {{ cmd: string, env: Record<string, string | undefined>, cwd?: string }} options.workerSpec
 *   the worker's resolved spawn spec; its Node binary and env (config paths,
 *   ELECTRON_RUN_AS_NODE) are reused so the runner sees what the worker sees
 * @param {(raw: unknown) => Record<string, any>} options.pickConfig
 *   scripts/lib/worker-config-shape.mjs pickWorkerConfigPayload, loaded from the bundle
 * @param {() => boolean} options.isWorkerReady true once the supervisor's worker is serving
 * @param {() => boolean} [options.legacyRefreshActive] true while the old
 *   launchd refresh job is installed and enabled; the timer stands down so a
 *   day never gets two runs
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
  pickConfig,
  isWorkerReady,
  legacyRefreshActive = () => false,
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
  if (typeof pickConfig !== "function") throw new TypeError("daily-discovery: pickConfig is required");
  const workerConfigPath = String(
    workerSpec.env.BROWSER_USE_DISCOVERY_WORKER_CONFIG || workerSpec.env.BROWSER_USE_DISCOVERY_CONFIG_PATH || "",
  );
  if (!workerConfigPath) throw new TypeError("daily-discovery: worker spec has no worker config path");
  const scheduleBreadcrumbPath = join(dirname(workerConfigPath), "schedule-installed.json");
  const script = join(appRoot, "scripts", "run-scheduled-discovery.mjs");

  let interval = null;
  /** @type {any} */
  let child = null;
  let stopped = false;
  let legacyNoted = false;
  /** In-memory copy, so a failed state write still never repeats a day. */
  let memory = {};

  function read(pathname) {
    try {
      return parseObject(readFile(pathname));
    } catch {
      return {};
    }
  }

  function state() {
    const saved = read(statePath);
    const lastRunDay = [String(saved.lastRunDay || ""), String(memory.lastRunDay || "")].sort().pop();
    return { ...saved, ...memory, lastRunDay };
  }

  function record(patch) {
    memory = { ...memory, ...patch };
    try {
      writeFile(statePath, `${JSON.stringify({ ...read(statePath), ...patch }, null, 2)}\n`);
    } catch (error) {
      log(`daily discovery: could not save state (${error instanceof Error ? error.message : String(error)})`);
    }
  }

  function setting() {
    return readScheduleSetting(pickConfig(read(workerConfigPath)));
  }

  /** Lets the dashboard's schedule card show this timer as installed. */
  function syncBreadcrumb(current) {
    if (!current.enabled) return;
    const existing = read(scheduleBreadcrumbPath);
    if (existing.platform === "desktop" && existing.hour === current.hour && existing.minute === current.minute) return;
    try {
      writeFile(
        scheduleBreadcrumbPath,
        `${JSON.stringify(
          {
            platform: "desktop",
            installedAt: now().toISOString(),
            artifactPath: "JobBored desktop app (daily timer)",
            hour: current.hour,
            minute: current.minute,
            port: Number(workerSpec.env.BROWSER_USE_DISCOVERY_PORT) || 8644,
          },
          null,
          2,
        )}\n`,
      );
    } catch (error) {
      log(`daily discovery: could not mark the schedule installed (${error instanceof Error ? error.message : String(error)})`);
    }
  }

  function runNow(trigger = "scheduled-local") {
    if (child || stopped) return false;
    const before = state();
    const startedAt = now();
    log(`daily discovery: starting (${trigger})`);
    /** @type {any} */
    let proc;
    try {
      proc = spawn(workerSpec.cmd, [script, "--trigger", trigger, "--no-start-worker"], {
        cwd: workerSpec.cwd || appRoot,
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
          memory = { ...memory, lastRunDay: before.lastRunDay || "" };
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
      const current = setting();
      syncBreadcrumb(current);
      if (!isRunDue(current, state(), now())) return;
      if (legacyRefreshActive()) {
        if (!legacyNoted) log("daily discovery: the old launchd refresh job is active, so the desktop timer stands by");
        legacyNoted = true;
        return;
      }
      legacyNoted = false;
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
    status() {
      return { setting: setting(), ...state(), running: Boolean(child) };
    },
  };
}
