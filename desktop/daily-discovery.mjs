/**
 * The desktop app's one daily discovery timer. Replaces the launchd refresh
 * job (com.jobbored.refresh): while the app runs, it reads the dashboard's
 * schedule setting from worker-config.json once a minute and, once per local
 * day after the chosen time, runs scripts/run-scheduled-discovery.mjs on the
 * app's own Node. A Mac that slept through the time catches up on wake.
 *
 * Electron-free: spawn, clock, timers and file IO are injected so the tests
 * drive it without the app (same pattern as supervisor.mjs).
 */
import { spawn as nodeSpawn } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

export const DEFAULT_HOUR = 8;
export const DEFAULT_MINUTE = 15;
export const TICK_MS = 60_000;
/** A run that has not exited after this long is treated as finished. */
export const RUN_TIMEOUT_MS = 45 * 60_000;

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
 * @param {unknown} workerConfig
 * @returns {{ enabled: boolean, hour: number, minute: number }}
 */
export function readScheduleSetting(workerConfig) {
  const raw =
    workerConfig && typeof workerConfig === "object" && !Array.isArray(workerConfig)
      ? /** @type {any} */ (workerConfig).schedule
      : null;
  const schedule = raw && typeof raw === "object" ? raw : {};
  const mode = typeof schedule.mode === "string" ? schedule.mode : "";
  const hour = Number.isInteger(schedule.hour) && schedule.hour >= 0 && schedule.hour <= 23 ? schedule.hour : DEFAULT_HOUR;
  const minute =
    Number.isInteger(schedule.minute) && schedule.minute >= 0 && schedule.minute <= 59 ? schedule.minute : DEFAULT_MINUTE;
  return { enabled: schedule.enabled === true && (mode === "" || mode === "local"), hour, minute };
}

/**
 * True when today's run is owed: the schedule is on, today's time has passed,
 * and no run has started today.
 * @param {{ enabled: boolean, hour: number, minute: number }} setting
 * @param {string} lastRunDay
 * @param {Date} now
 */
export function isRunDue(setting, lastRunDay, now) {
  if (!setting.enabled) return false;
  if (lastRunDay === localDay(now)) return false;
  const minutesNow = now.getHours() * 60 + now.getMinutes();
  return minutesNow >= setting.hour * 60 + setting.minute;
}

function readJson(readFile, pathname) {
  try {
    const parsed = JSON.parse(readFile(pathname, "utf8"));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

/**
 * @param {object} options
 * @param {string} options.appRoot
 * @param {string} options.statePath where the last run day is remembered
 * @param {{ cmd: string, env: Record<string, string | undefined>, cwd?: string }} options.workerSpec
 *   the worker's resolved spawn spec; its Node binary and env (config paths,
 *   ELECTRON_RUN_AS_NODE) are reused so the runner sees what the worker sees
 * @param {() => boolean} options.isWorkerReady true once the supervisor's worker is serving
 * @param {typeof nodeSpawn} [options.spawn]
 * @param {() => Date} [options.now]
 * @param {(fn: () => void, ms: number) => any} [options.setInterval]
 * @param {(handle: any) => void} [options.clearInterval]
 * @param {(fn: () => void, ms: number) => any} [options.setTimeout]
 * @param {(handle: any) => void} [options.clearTimeout]
 * @param {typeof readFileSync} [options.readFile]
 * @param {(pathname: string, text: string) => void} [options.writeFile]
 * @param {(line: string) => void} [options.log]
 * @param {(chunk: string) => void} [options.onOutput]
 */
export function createDailyDiscovery({
  appRoot,
  statePath,
  workerSpec,
  isWorkerReady,
  spawn = nodeSpawn,
  now = () => new Date(),
  setInterval: startInterval = setInterval,
  clearInterval: stopInterval = clearInterval,
  setTimeout: startTimeout = setTimeout,
  clearTimeout: stopTimeout = clearTimeout,
  readFile = readFileSync,
  writeFile = (pathname, text) => {
    mkdirSync(dirname(pathname), { recursive: true, mode: 0o700 });
    writeFileSync(pathname, text, { encoding: "utf8", mode: 0o600 });
  },
  log = () => {},
  onOutput = () => {},
}) {
  const workerConfigPath = String(
    workerSpec.env.BROWSER_USE_DISCOVERY_WORKER_CONFIG || workerSpec.env.BROWSER_USE_DISCOVERY_CONFIG_PATH || "",
  );
  if (!workerConfigPath) throw new TypeError("daily-discovery: worker spec has no worker config path");
  const scheduleBreadcrumbPath = join(dirname(workerConfigPath), "schedule-installed.json");
  const script = join(appRoot, "scripts", "run-scheduled-discovery.mjs");

  let interval = null;
  let running = false;
  let breadcrumbWritten = false;

  function setting() {
    return readScheduleSetting(readJson(readFile, workerConfigPath));
  }

  function record(patch) {
    const next = { ...readJson(readFile, statePath), ...patch };
    writeFile(statePath, `${JSON.stringify(next, null, 2)}\n`);
  }

  /** Lets the dashboard's schedule card show this timer as installed. */
  function writeBreadcrumb(current) {
    if (breadcrumbWritten || !current.enabled) return;
    const existing = readJson(readFile, scheduleBreadcrumbPath);
    if (existing.platform === "desktop" && existing.hour === current.hour && existing.minute === current.minute) {
      breadcrumbWritten = true;
      return;
    }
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
    breadcrumbWritten = true;
  }

  function runNow(trigger = "scheduled-local") {
    if (running) return false;
    running = true;
    const startedAt = now();
    record({ lastRunDay: localDay(startedAt), lastStartedAt: startedAt.toISOString(), lastTrigger: trigger });
    log(`daily discovery: starting (${trigger})`);
    let child;
    try {
      child = spawn(workerSpec.cmd, [script, "--trigger", trigger], {
        cwd: workerSpec.cwd || appRoot,
        env: /** @type {any} */ ({ ...workerSpec.env }),
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch (error) {
      running = false;
      const message = error instanceof Error ? error.message : String(error);
      record({ lastExitCode: null, lastError: message, lastFinishedAt: now().toISOString() });
      log(`daily discovery: could not start (${message})`);
      return false;
    }
    child.stdout?.on("data", (chunk) => onOutput(String(chunk)));
    child.stderr?.on("data", (chunk) => onOutput(String(chunk)));
    let settled = false;
    const finish = (code, error) => {
      if (settled) return;
      settled = true;
      stopTimeout(guard);
      running = false;
      record({ lastExitCode: code, lastError: error || "", lastFinishedAt: now().toISOString() });
      log(`daily discovery: finished (${error ? error : `exit ${code}`})`);
    };
    const guard = startTimeout(() => finish(null, "timed out"), RUN_TIMEOUT_MS);
    child.on("error", (error) => finish(null, error.message));
    child.on("exit", (code) => finish(code, ""));
    return true;
  }

  function tick() {
    try {
      const current = setting();
      writeBreadcrumb(current);
      if (!isRunDue(current, String(readJson(readFile, statePath).lastRunDay || ""), now())) return;
      // The runner falls back to `npm` when no worker answers, and a packaged
      // app has no npm; wait for the supervisor's worker instead.
      if (!isWorkerReady()) return;
      runNow();
    } catch (error) {
      log(`daily discovery: tick failed (${error instanceof Error ? error.message : String(error)})`);
    }
  }

  return {
    start() {
      if (interval) return;
      tick();
      interval = startInterval(tick, TICK_MS);
    },
    stop() {
      if (interval) stopInterval(interval);
      interval = null;
    },
    tick,
    runNow,
    isRunning: () => running,
    status() {
      return { setting: setting(), ...readJson(readFile, statePath), running };
    },
  };
}
