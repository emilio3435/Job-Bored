/**
 * Hold mode for the desktop smoke run (W4-S1, W4 spec 3.2, PLAN 4.4).
 *
 * Plain smoke starts the stack, checks it and exits. Hold mode keeps the
 * stack up after a passing verdict so an outside driver (the release check)
 * can drive the real app's servers, then stops them when the driver lets go.
 * This file holds the pure parts so main.mjs only gains a few call sites in
 * runSmoke and before-quit; W3 owns the rest of main.mjs and app-config.mjs.
 *
 * Everything here is read only when JOBBORED_DESKTOP_SMOKE=1.
 */

import { isAbsolute } from "node:path";

export const SMOKE_HOLD_DEFAULT_SECONDS = 300;
export const SMOKE_HOLD_MIN_SECONDS = 30;
export const SMOKE_HOLD_MAX_SECONDS = 900;

/** Same list as app-config.mjs LIVE_PORTS; kept local so this file stays W4's alone. */
const LIVE_PORTS = Object.freeze([8080, 8644, 3847]);

export const READY_PREFIX = "JOBBORED_DESKTOP_SMOKE_READY";

/** @typedef {"stdin" | "signal" | "quit" | "timeout"} HoldEndedBy */

/**
 * @typedef {object} SmokeHold
 * @property {boolean} hold
 * @property {number} seconds longest hold
 * @property {string | null} artifactsDir absolute folder for app-written captures, or null
 * @property {number | null} cdpPort Chromium debugging port for the app window (W4-S5), or null
 */

/**
 * Reads the hold settings. A malformed value throws so the run fails loudly
 * instead of silently falling back to plain smoke, which would leave a driver
 * waiting for a READY line that never comes.
 * @param {Record<string, string | undefined>} env
 * @returns {SmokeHold}
 */
export function resolveSmokeHold(env) {
  /** @type {SmokeHold} */
  const off = { hold: false, seconds: SMOKE_HOLD_DEFAULT_SECONDS, artifactsDir: null, cdpPort: null };
  if (env.JOBBORED_DESKTOP_SMOKE !== "1") return off;
  const raw = env.JOBBORED_SMOKE_HOLD;
  if (raw === undefined || raw === "" || raw === "0") return off;
  if (raw !== "1") throw new TypeError("JOBBORED_SMOKE_HOLD must be 1 (hold) or 0 (no hold)");

  let seconds = SMOKE_HOLD_DEFAULT_SECONDS;
  const rawSeconds = env.JOBBORED_SMOKE_HOLD_SECONDS;
  if (rawSeconds !== undefined && rawSeconds !== "") {
    if (!/^[1-9][0-9]{0,3}$/.test(rawSeconds)) {
      throw new TypeError(`JOBBORED_SMOKE_HOLD_SECONDS must be a whole number ${SMOKE_HOLD_MIN_SECONDS}-${SMOKE_HOLD_MAX_SECONDS}`);
    }
    seconds = Number(rawSeconds);
    if (seconds < SMOKE_HOLD_MIN_SECONDS || seconds > SMOKE_HOLD_MAX_SECONDS) {
      throw new TypeError(`JOBBORED_SMOKE_HOLD_SECONDS must be a whole number ${SMOKE_HOLD_MIN_SECONDS}-${SMOKE_HOLD_MAX_SECONDS}`);
    }
  }

  let artifactsDir = null;
  const rawDir = env.JOBBORED_SMOKE_ARTIFACTS_DIR;
  if (rawDir !== undefined && rawDir !== "") {
    if (!isAbsolute(rawDir)) throw new TypeError("JOBBORED_SMOKE_ARTIFACTS_DIR must be an absolute path");
    artifactsDir = rawDir;
  }

  let cdpPort = null;
  const rawCdp = env.JOBBORED_SMOKE_CDP_PORT;
  if (rawCdp !== undefined && rawCdp !== "") {
    if (!/^[1-9][0-9]{0,4}$/.test(rawCdp) || Number(rawCdp) < 1024 || Number(rawCdp) > 65535) {
      throw new TypeError("JOBBORED_SMOKE_CDP_PORT must be a port number 1024-65535");
    }
    cdpPort = Number(rawCdp);
    if (LIVE_PORTS.includes(cdpPort)) throw new RangeError(`JOBBORED_SMOKE_CDP_PORT ${cdpPort} is a live port; pick another`);
  }

  return { hold: true, seconds, artifactsDir, cdpPort };
}

/**
 * The Chromium switches that open the app window to the release check's
 * driver (W4-S5, RC-9): a debugging port, only in hold mode and only when
 * JOBBORED_SMOKE_CDP_PORT is set. main.mjs appends them before 'ready'.
 * A normal launch, plain smoke and a hold without the port all get none:
 * the port would let any local program drive the window.
 *
 * A malformed value yields none here instead of throwing at import time;
 * runSmoke reads the same settings again and fails the run with the reason.
 * @param {Record<string, string | undefined>} env
 * @returns {Array<[string, string]>}
 */
export function smokeCdpSwitches(env) {
  let hold;
  try {
    hold = resolveSmokeHold(env);
  } catch {
    return [];
  }
  if (!hold.hold || hold.cdpPort === null) return [];
  return [["remote-debugging-port", String(hold.cdpPort)]];
}

/**
 * Chromium and Node switches that hand control of the app to another
 * program: a debugging port or pipe, who may connect to it, and the Node
 * inspector. Any of them can reach a launch from outside (a parent's argv,
 * `open --args`, a wrapper script), and a debugging endpoint on a real-data
 * window drives the page and its Google bridge (Sol autopilot-w3-train-B5).
 */
export const DEBUGGING_SWITCHES = Object.freeze([
  "remote-debugging-port",
  "remote-debugging-pipe",
  "remote-debugging-io-pipes",
  "remote-debugging-address",
  "remote-debugging-targets",
  "remote-allow-origins",
  "auto-open-devtools-for-tabs",
  "inspect",
  "inspect-brk",
  "inspect-port",
  "inspect-brk-node",
  "inspect-publish-uid",
  "debug",
  "debug-brk",
]);

/**
 * Makes the launch's debugging state exactly what smokeCdpSwitches allows:
 * every inherited debugging switch is removed, then only the validated
 * hold-mode port is appended. Must run before 'ready' (Chromium reads the
 * switches when it starts its DevTools server). A Node inspector that an
 * inherited flag already opened is closed too.
 * @param {{ hasSwitch(name: string): boolean, removeSwitch(name: string): void, appendSwitch(name: string, value?: string): void }} commandLine
 * @param {Record<string, string | undefined>} env
 * @param {{ url(): string | undefined, close(): void } | null} [inspector] node:inspector
 * @returns {{ removed: string[], appended: Array<[string, string]>, inspectorClosed: boolean }}
 */
export function applyDebuggingSwitches(commandLine, env, inspector = null) {
  const removed = [];
  for (const name of DEBUGGING_SWITCHES) {
    if (!commandLine.hasSwitch(name)) continue;
    commandLine.removeSwitch(name);
    removed.push(name);
  }
  const appended = smokeCdpSwitches(env);
  for (const [name, value] of appended) commandLine.appendSwitch(name, value);
  let inspectorClosed = false;
  try {
    if (inspector && inspector.url()) {
      inspector.close();
      inspectorClosed = true;
    }
  } catch {
    // An inspector that cannot be read or closed is reported by the caller's log line.
  }
  return { removed, appended, inspectorClosed };
}

/**
 * Whether the smoke window waits on its starting page for the driver (the
 * leftover from Sol W4-B4): only in hold mode with a debugging port, where
 * the release check connects, installs its network fence and then
 * navigates the window itself. Plain smoke, a hold without a port and a
 * normal launch load the dashboard at once, as before.
 * @param {SmokeHold} hold resolveSmokeHold's answer
 */
export function deferWindowLoad(hold) {
  return Boolean(hold && hold.hold && hold.cdpPort !== null);
}

/**
 * @param {Record<string, unknown>} payload
 * @returns {string} one line, newline-terminated
 */
export function smokeReadyLine(payload) {
  return `${READY_PREFIX} ${JSON.stringify({ ok: true, ...payload })}\n`;
}

/**
 * @typedef {object} HoldStdin
 * @property {(event: string, listener: (...args: any[]) => void) => unknown} on
 * @property {(event: string, listener: (...args: any[]) => void) => unknown} removeListener
 * @property {() => unknown} [resume]
 * @property {() => unknown} [pause]
 */

/**
 * @typedef {object} HoldProcess
 * @property {(event: string, listener: (...args: any[]) => void) => unknown} on
 * @property {(event: string, listener: (...args: any[]) => void) => unknown} removeListener
 */

/**
 * Created before the servers start, so a quit or signal that arrives during
 * startup is caught (and the children stopped) instead of killing the app
 * with its detached children still on the check ports. The hold clock runs
 * from start(), called once READY is printed.
 *
 * Waits until the first of: stdin ends or closes (the driver let go, or
 * died: its pipe closing is the dead-man's switch), SIGTERM or SIGINT, an
 * app quit request (release("quit") from before-quit), or the hold time.
 *
 * The signal listeners stay installed until dispose(): once a signal ends
 * the hold, a second one must not fall back to the default handler and kill
 * the app while it is still stopping its children on the check ports.
 *
 * @param {object} options
 * @param {number} options.seconds
 * @param {HoldStdin | null | undefined} options.stdin
 * @param {HoldProcess} options.proc
 * @param {(fn: () => void, ms: number) => unknown} [options.setTimer]
 * @param {(handle: any) => void} [options.clearTimer]
 * @returns {{ ended: Promise<HoldEndedBy>, start: () => void, release: (reason: HoldEndedBy) => void, readonly endedBy: HoldEndedBy | null, dispose: () => void }}
 */
export function createHoldGate({ seconds, stdin, proc, setTimer = setTimeout, clearTimer = clearTimeout }) {
  /** @type {HoldEndedBy | null} */
  let endedBy = null;
  /** @type {(reason: HoldEndedBy) => void} */
  let resolveEnded = () => {};
  /** @type {Promise<HoldEndedBy>} */
  const ended = new Promise((resolve) => {
    resolveEnded = resolve;
  });

  const onStdinEnd = () => release("stdin");
  const onSignal = () => release("signal");
  /** @type {unknown} */
  let timer = null;

  /** @param {HoldEndedBy} reason */
  function release(reason) {
    if (endedBy) return;
    endedBy = reason;
    if (timer !== null) clearTimer(timer);
    if (stdin) {
      stdin.removeListener("end", onStdinEnd);
      stdin.removeListener("close", onStdinEnd);
      stdin.removeListener("error", onStdinEnd);
      stdin.pause?.();
    }
    resolveEnded(reason);
  }

  if (stdin) {
    stdin.on("end", onStdinEnd);
    stdin.on("close", onStdinEnd);
    stdin.on("error", onStdinEnd);
    // Reading is what lets 'end' fire; the bytes themselves are ignored.
    stdin.on("data", () => {});
    stdin.resume?.();
  }
  proc.on("SIGTERM", onSignal);
  proc.on("SIGINT", onSignal);

  return {
    ended,
    start() {
      if (endedBy || timer !== null) return;
      timer = setTimer(() => release("timeout"), seconds * 1000);
    },
    release,
    get endedBy() {
      return endedBy;
    },
    dispose() {
      proc.removeListener("SIGTERM", onSignal);
      proc.removeListener("SIGINT", onSignal);
    },
  };
}

/**
 * Failures found when the hold ends: a server that died while being driven,
 * or a driver that never let go.
 * @param {Record<string, { state: string }>} snapshot fresh supervisor snapshot
 * @param {HoldEndedBy} endedBy
 * @param {number} seconds
 * @returns {string[]}
 */
export function holdFailures(snapshot, endedBy, seconds) {
  /** @type {string[]} */
  const failures = [];
  for (const [name, s] of Object.entries(snapshot)) {
    if (s.state !== "running") failures.push(`${name} is ${s.state} after the hold, not running`);
  }
  if (endedBy === "timeout") failures.push(`hold timed out after ${seconds}s with no release`);
  return failures;
}
