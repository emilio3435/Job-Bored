// W4-S1: hold mode keeps the smoke stack up for the release-check driver and
// always stops it again. These tests fail if hold mode is missing, reads its
// env outside smoke mode, or is not wired into main.mjs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  DEBUGGING_SWITCHES,
  READY_PREFIX,
  SMOKE_HOLD_DEFAULT_SECONDS,
  applyDebuggingSwitches,
  createHoldGate,
  deferWindowLoad,
  holdFailures,
  resolveSmokeHold,
  smokeCdpSwitches,
  smokeReadyLine,
} from "../smoke-hold.mjs";

const DESKTOP_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");
const SMOKE = { JOBBORED_DESKTOP_SMOKE: "1" };
const HOLD = { ...SMOKE, JOBBORED_SMOKE_HOLD: "1" };

test("hold is off by default and never read outside smoke mode", () => {
  assert.deepEqual(resolveSmokeHold({}), { hold: false, seconds: 300, artifactsDir: null, cdpPort: null });
  assert.equal(resolveSmokeHold(SMOKE).hold, false);
  assert.equal(resolveSmokeHold({ ...SMOKE, JOBBORED_SMOKE_HOLD: "0" }).hold, false);
  assert.equal(resolveSmokeHold({ ...SMOKE, JOBBORED_SMOKE_HOLD: "" }).hold, false);
  // Not smoke: every hold variable is ignored, even junk ones.
  const notSmoke = resolveSmokeHold({
    JOBBORED_SMOKE_HOLD: "1",
    JOBBORED_SMOKE_HOLD_SECONDS: "abc",
    JOBBORED_SMOKE_CDP_PORT: "8080",
    JOBBORED_SMOKE_ARTIFACTS_DIR: "relative",
  });
  assert.equal(notSmoke.hold, false);
  assert.equal(notSmoke.cdpPort, null);
  assert.equal(notSmoke.artifactsDir, null);
  // Plain smoke ignores the hold-only variables too.
  const plain = resolveSmokeHold({ ...SMOKE, JOBBORED_SMOKE_CDP_PORT: "9222", JOBBORED_SMOKE_ARTIFACTS_DIR: "/tmp/a" });
  assert.equal(plain.cdpPort, null);
  assert.equal(plain.artifactsDir, null);
});

test("hold defaults to 300 seconds and takes whole numbers 30 to 900", () => {
  assert.equal(SMOKE_HOLD_DEFAULT_SECONDS, 300);
  assert.deepEqual(resolveSmokeHold(HOLD), { hold: true, seconds: 300, artifactsDir: null, cdpPort: null });
  assert.equal(resolveSmokeHold({ ...HOLD, JOBBORED_SMOKE_HOLD_SECONDS: "30" }).seconds, 30);
  assert.equal(resolveSmokeHold({ ...HOLD, JOBBORED_SMOKE_HOLD_SECONDS: "900" }).seconds, 900);
  for (const bad of ["29", "901", "abc", "0", "-30", "30.5", " 60", "1e2", "0060"]) {
    assert.throws(() => resolveSmokeHold({ ...HOLD, JOBBORED_SMOKE_HOLD_SECONDS: bad }), TypeError, bad);
  }
  for (const bad of ["true", "yes", "2", " 1"]) {
    assert.throws(() => resolveSmokeHold({ ...SMOKE, JOBBORED_SMOKE_HOLD: bad }), TypeError, bad);
  }
});

test("artifacts folder and debugging port are read in hold mode and checked", () => {
  const got = resolveSmokeHold({ ...HOLD, JOBBORED_SMOKE_ARTIFACTS_DIR: "/tmp/rc", JOBBORED_SMOKE_CDP_PORT: "18583" });
  assert.equal(got.artifactsDir, "/tmp/rc");
  assert.equal(got.cdpPort, 18583);
  assert.throws(() => resolveSmokeHold({ ...HOLD, JOBBORED_SMOKE_ARTIFACTS_DIR: "rc" }), TypeError);
  for (const bad of ["abc", "80", "65536", "9222x"]) {
    assert.throws(() => resolveSmokeHold({ ...HOLD, JOBBORED_SMOKE_CDP_PORT: bad }), TypeError, bad);
  }
  for (const live of ["8080", "8644", "3847"]) {
    assert.throws(() => resolveSmokeHold({ ...HOLD, JOBBORED_SMOKE_CDP_PORT: live }), /live port/);
  }
});

test("smoke-hold.mjs no longer exports smokeHoldChildEnv: the app's own port-following adds the origin allowance", async () => {
  const mod = await import("../smoke-hold.mjs");
  assert.equal(mod.smokeHoldChildEnv, undefined);
});

test("the READY line is one prefixed JSON line with ok:true", () => {
  const line = smokeReadyLine({ version: "0.1.0", ports: { dashboard: 1 }, pids: [1, 2, 3], holdSeconds: 300 });
  assert.ok(line.endsWith("\n"));
  assert.equal(line.split("\n").length, 2);
  assert.ok(line.startsWith(`${READY_PREFIX} `));
  const payload = JSON.parse(line.slice(READY_PREFIX.length + 1));
  assert.deepEqual(payload, { ok: true, version: "0.1.0", ports: { dashboard: 1 }, pids: [1, 2, 3], holdSeconds: 300 });
});

function fakes() {
  const stdin = Object.assign(new EventEmitter(), { resumed: false, resume() { this.resumed = true; }, pause() {} });
  const proc = new EventEmitter();
  /** @type {{ fn: () => void, ms: number } | null} */
  let timer = null;
  let cleared = false;
  return {
    stdin,
    proc,
    setTimer: (/** @type {() => void} */ fn, /** @type {number} */ ms) => (timer = { fn, ms }),
    clearTimer: () => {
      cleared = true;
    },
    fire: () => timer?.fn(),
    get timer() {
      return timer;
    },
    get cleared() {
      return cleared;
    },
  };
}

test("stdin ending releases the hold (the driver's dead-man's switch)", async () => {
  for (const event of ["end", "close", "error"]) {
    const f = fakes();
    const gate = createHoldGate({ seconds: 300, stdin: f.stdin, proc: f.proc, setTimer: f.setTimer, clearTimer: f.clearTimer });
    assert.equal(f.stdin.resumed, true);
    gate.start();
    f.stdin.emit(event);
    assert.equal(await gate.ended, "stdin", event);
    assert.equal(f.cleared, true);
  }
});

test("SIGTERM or SIGINT releases with 'signal' and a second signal is still swallowed", async () => {
  for (const sig of ["SIGTERM", "SIGINT"]) {
    const f = fakes();
    const gate = createHoldGate({ seconds: 300, stdin: f.stdin, proc: f.proc, setTimer: f.setTimer, clearTimer: f.clearTimer });
    gate.start();
    f.proc.emit(sig);
    assert.equal(await gate.ended, "signal");
    // Still listening, so Node's default handler cannot kill the app mid-cleanup.
    assert.equal(f.proc.listenerCount("SIGTERM"), 1);
    f.proc.emit("SIGTERM");
    assert.equal(gate.endedBy, "signal");
    gate.dispose();
    assert.equal(f.proc.listenerCount("SIGTERM"), 0);
    assert.equal(f.proc.listenerCount("SIGINT"), 0);
  }
});

test("a quit request releases with 'quit'; the first reason wins", async () => {
  const f = fakes();
  const gate = createHoldGate({ seconds: 300, stdin: f.stdin, proc: f.proc, setTimer: f.setTimer, clearTimer: f.clearTimer });
  gate.start();
  gate.release("quit");
  f.stdin.emit("end");
  f.proc.emit("SIGTERM");
  assert.equal(await gate.ended, "quit");
});

test("the hold clock starts at start(), runs the set seconds and ends with 'timeout'", async () => {
  const f = fakes();
  const gate = createHoldGate({ seconds: 30, stdin: f.stdin, proc: f.proc, setTimer: f.setTimer, clearTimer: f.clearTimer });
  assert.equal(f.timer, null, "no clock before READY");
  gate.start();
  assert.equal(f.timer?.ms, 30_000);
  f.fire();
  assert.equal(await gate.ended, "timeout");
});

test("a release before start() is kept and start() then sets no clock", async () => {
  const f = fakes();
  const gate = createHoldGate({ seconds: 300, stdin: f.stdin, proc: f.proc, setTimer: f.setTimer, clearTimer: f.clearTimer });
  f.proc.emit("SIGINT");
  gate.start();
  assert.equal(f.timer, null);
  assert.equal(await gate.ended, "signal");
});

test("a missing stdin still holds on signals, quit and time", async () => {
  const f = fakes();
  const gate = createHoldGate({ seconds: 300, stdin: null, proc: f.proc, setTimer: f.setTimer, clearTimer: f.clearTimer });
  gate.start();
  f.proc.emit("SIGTERM");
  assert.equal(await gate.ended, "signal");
});

test("holdFailures: a server that died while held, or a timeout, fails the run", () => {
  const running = { state: "running" };
  const snap = { dashboard: running, api: running, worker: running };
  assert.deepEqual(holdFailures(snap, "stdin", 300), []);
  assert.deepEqual(holdFailures(snap, "signal", 300), []);
  assert.deepEqual(holdFailures(snap, "quit", 300), []);
  assert.deepEqual(holdFailures(snap, "timeout", 30), ["hold timed out after 30s with no release"]);
  assert.deepEqual(holdFailures({ ...snap, api: { state: "failed" } }, "stdin", 300), ["api is failed after the hold, not running"]);
});

test("main.mjs wires hold mode into runSmoke and routes a held quit through the gate", () => {
  const main = readFileSync(join(DESKTOP_DIR, "main.mjs"), "utf8");
  const runSmoke = main.slice(main.indexOf("async function runSmoke()"), main.indexOf("// ---- lifecycle"));
  assert.match(runSmoke, /resolveSmokeHold\(process\.env\)/);
  assert.match(runSmoke, /createHoldGate\(/);
  assert.match(runSmoke, /smokeReadyLine\(/);
  assert.match(runSmoke, /holdFailures\(supervisor\.snapshot\(\)/);
  // Hold mode adds nothing to the children's env: runtime-env follows the
  // dashboard port and adds the origin allowance itself (W3-S1, C-11).
  assert.match(runSmoke, /baseEnv: childBaseEnv\(process\.env, tmp\),/);
  assert.doesNotMatch(main, /smokeHoldChildEnv/);
  assert.doesNotMatch(runSmoke, /COMMAND_CENTER_ALLOWED_ORIGINS/);
  const beforeQuit = main.slice(main.indexOf('app.on("before-quit"'), main.indexOf("app.whenReady()"));
  assert.match(beforeQuit, /if \(smoke && smokeHoldGate\) \{\s*\/\/[^\n]*\n\s*event\.preventDefault\(\);\s*smokeHoldGate\.release\("quit"\);/);
  // The hold branch comes before the old smoke early return.
  assert.ok(beforeQuit.indexOf("smokeHoldGate.release") < beforeQuit.indexOf("if (smoke || quitting"));
});

// ---- W4-S5: the app window's debugging port (RC-9) --------------------------

test("the debugging port opens only in hold mode with JOBBORED_SMOKE_CDP_PORT set; a normal launch never gets one", () => {
  assert.deepEqual(smokeCdpSwitches({ ...HOLD, JOBBORED_SMOKE_CDP_PORT: "18583" }), [["remote-debugging-port", "18583"]]);
  // A normal launch, even with the variable in its environment.
  assert.deepEqual(smokeCdpSwitches({ JOBBORED_SMOKE_CDP_PORT: "18583" }), []);
  assert.deepEqual(smokeCdpSwitches({ JOBBORED_SMOKE_HOLD: "1", JOBBORED_SMOKE_CDP_PORT: "18583" }), []);
  assert.deepEqual(smokeCdpSwitches({ JOBBORED_DESKTOP_SMOKE: "0", JOBBORED_SMOKE_HOLD: "1", JOBBORED_SMOKE_CDP_PORT: "18583" }), []);
  assert.deepEqual(smokeCdpSwitches({}), []);
  // Plain smoke (no hold), and a hold without the port.
  assert.deepEqual(smokeCdpSwitches({ ...SMOKE, JOBBORED_SMOKE_CDP_PORT: "18583" }), []);
  assert.deepEqual(smokeCdpSwitches(HOLD), []);
  // A malformed or live port opens nothing; runSmoke reports the reason.
  for (const bad of ["8080", "80", "abc", "70000"]) {
    assert.deepEqual(smokeCdpSwitches({ ...HOLD, JOBBORED_SMOKE_CDP_PORT: bad }), [], bad);
    assert.throws(() => resolveSmokeHold({ ...HOLD, JOBBORED_SMOKE_CDP_PORT: bad }));
  }
});

test("main.mjs sets the debugging switches only through applyDebuggingSwitches, before 'ready'", () => {
  const main = readFileSync(join(DESKTOP_DIR, "main.mjs"), "utf8");
  const wiring = "const debugging = applyDebuggingSwitches(app.commandLine, process.env, inspector);";
  assert.ok(main.includes(wiring), "main.mjs strips inherited switches and appends smokeCdpSwitches' switches");
  // No other switch handling in the app, and no debugging switch or port of its own.
  assert.doesNotMatch(main, /appendSwitch\(|removeSwitch\(/);
  assert.doesNotMatch(main, /["'`]remote-debugging|--inspect|process\.env\.JOBBORED_SMOKE_CDP_PORT/);
  // Top level, before the app is ready and before any window exists.
  assert.ok(main.indexOf(wiring) < main.indexOf("app.whenReady()"));
  assert.ok(main.indexOf(wiring) < main.indexOf("function runApp"));
  assert.match(main, /^import inspector from "node:inspector";$/m);
});

/** Chromium's command line as Electron's app.commandLine exposes it. */
function fakeCommandLine(/** @type {string[]} */ argv) {
  /** @type {Map<string, string>} */
  const switches = new Map();
  for (const arg of argv) {
    const m = /^--([^=]+)(?:=(.*))?$/.exec(arg);
    if (m) switches.set(m[1], m[2] ?? "");
  }
  return {
    switches,
    hasSwitch: (/** @type {string} */ name) => switches.has(name),
    removeSwitch: (/** @type {string} */ name) => void switches.delete(name),
    appendSwitch: (/** @type {string} */ name, /** @type {string} */ value = "") => void switches.set(name, value),
  };
}

const INHERITED = [
  "--remote-debugging-port=9222",
  "--remote-debugging-pipe",
  "--remote-debugging-address=0.0.0.0",
  "--remote-allow-origins=*",
  "--inspect=9229",
  "--inspect-brk",
  "--lang=en-US",
];

test("Sol B5: a launch that inherited debugging switches keeps none of them (normal, plain smoke, hold without a port)", () => {
  for (const env of [{}, { JOBBORED_SMOKE_CDP_PORT: "18583" }, SMOKE, HOLD, { ...SMOKE, JOBBORED_SMOKE_CDP_PORT: "18583" }]) {
    const cl = fakeCommandLine(INHERITED);
    const result = applyDebuggingSwitches(cl, env);
    for (const name of DEBUGGING_SWITCHES) assert.equal(cl.hasSwitch(name), false, `${name} survives with ${JSON.stringify(env)}`);
    assert.equal(cl.switches.get("lang"), "en-US", "unrelated switches stay");
    assert.deepEqual(result.appended, []);
    assert.ok(result.removed.includes("remote-debugging-port") && result.removed.includes("remote-debugging-pipe"));
  }
});

test("Sol B5: hold mode with the port set ends with exactly the validated port, never the inherited one", () => {
  const cl = fakeCommandLine(INHERITED);
  const result = applyDebuggingSwitches(cl, { ...HOLD, JOBBORED_SMOKE_CDP_PORT: "18583" });
  assert.equal(cl.switches.get("remote-debugging-port"), "18583");
  for (const name of DEBUGGING_SWITCHES.filter((n) => n !== "remote-debugging-port")) assert.equal(cl.hasSwitch(name), false, name);
  assert.deepEqual(result.appended, [["remote-debugging-port", "18583"]]);
  // A malformed port appends nothing and still strips (runSmoke then fails loudly).
  const bad = fakeCommandLine(INHERITED);
  applyDebuggingSwitches(bad, { ...HOLD, JOBBORED_SMOKE_CDP_PORT: "8080" });
  assert.equal(bad.hasSwitch("remote-debugging-port"), false);
});

test("Sol B5: an inspector the launch already opened is closed", () => {
  let closed = 0;
  const open = { url: () => "ws://127.0.0.1:9229/x", close: () => void (closed += 1) };
  assert.equal(applyDebuggingSwitches(fakeCommandLine([]), {}, open).inspectorClosed, true);
  assert.equal(closed, 1);
  const none = { url: () => undefined, close: () => void (closed += 1) };
  assert.equal(applyDebuggingSwitches(fakeCommandLine([]), {}, none).inspectorClosed, false);
  assert.equal(closed, 1);
});

// ---- the leftover of Sol W4-B4: no unfenced first load in a driven hold ----------

test("W4-B4 leftover: only a hold with a debugging port keeps the window on its starting page; every other launch loads the dashboard as before", () => {
  assert.equal(deferWindowLoad(resolveSmokeHold({ ...HOLD, JOBBORED_SMOKE_CDP_PORT: "18583" })), true);
  assert.equal(deferWindowLoad(resolveSmokeHold(HOLD)), false, "a hold without a port: no driver in the window");
  assert.equal(deferWindowLoad(resolveSmokeHold(SMOKE)), false, "plain smoke loads and checks the window itself");
  assert.equal(deferWindowLoad(resolveSmokeHold({ JOBBORED_SMOKE_CDP_PORT: "18583" })), false, "a normal launch");
  assert.equal(deferWindowLoad(resolveSmokeHold({})), false);
});

test("W4-B4 leftover: runSmoke defers the window only through deferWindowLoad, checks it after the hold, and a normal launch never consults it", () => {
  const main = readFileSync(join(DESKTOP_DIR, "main.mjs"), "utf8");
  const runSmoke = main.slice(main.indexOf("async function runSmoke()"), main.indexOf("// ---- lifecycle"));
  const runApp = main.slice(main.indexOf("async function runApp()"), main.indexOf("function recordHandoffForNewInstall"));
  assert.match(runSmoke, /const deferWindow = deferWindowLoad\(hold\);/);
  assert.match(runSmoke, /smokeWindowCheck\(ports, supervisor\.desktopBuild, \{ defer: deferWindow \}\)/);
  assert.match(runSmoke, /if \(!deferWindow\) verdict\.failures\.push\(\.\.\.evaluateWindow/);
  // After the hold the window must show the dashboard the driver navigated to, with the bridge.
  assert.match(runSmoke, /if \(deferWindow\) \{\s*\/\/[^\n]*\n\s*result\.window = await finalWindowCheck\(\);\s*verdict\.failures\.push\(\.\.\.evaluateWindow/);
  assert.doesNotMatch(runApp, /deferWindow/);
  const check = main.slice(main.indexOf("async function smokeWindowCheck"), main.indexOf("async function probeSmokeWindow"));
  // Deferred: the starting page and nothing else; loadURL only after that branch.
  assert.ok(check.indexOf("if (defer)") < check.indexOf("win.loadURL("), "the deferred branch returns before any dashboard load");
  assert.match(check, /if \(defer\) \{\s*await win\.loadFile\(STARTING_PAGE\)[^\n]*\n\s*return \{ \.\.\.check, deferred: true, page: "starting" \};/);
});
