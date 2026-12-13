// W3-S1 (spec 3.4.3) and decision D-5 (confirmed, W3-F): when anything but
// this build holds a port, the app names it and offers Try again and Quit.
// Another JobBored, and only another JobBored, also gets "Close the other
// copy", which stops it only after the click. Any conflict blocks opening.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { QUIT, TRY_AGAIN, blockingProblem, conflictDialog, pingIsOurs, resolveConflicts, stopResultDialog } from "../conflict-flow.mjs";

const running = (port) => ({ state: "running", detail: "", port, pid: 1, restarts: 0, own: true });
const ok = () => ({ dashboard: running(8080), api: running(3847), worker: running(8644) });

test("nothing blocks when all three are ours (running or attached)", () => {
  assert.equal(blockingProblem(ok()), null);
  assert.equal(blockingProblem({ ...ok(), api: { ...running(3847), state: "attached" } }), null);
  assert.equal(blockingProblem(null), null);
});

test("a conflict on ANY port blocks, another JobBored first", () => {
  const otherApp = { state: "conflict", detail: "Port 8644 is in use by hermes (pid 222)", port: 8644, pid: null, restarts: 0, own: false, conflict: { kind: "other-app", owners: [{ pid: 222, command: "hermes" }] } };
  const otherJb = { state: "conflict", detail: "x", port: 3847, pid: null, restarts: 0, own: false, conflict: { kind: "other-jobbored", owners: [{ pid: 333, command: "node", cwd: "/Users/me/Job-Bored/server" }], version: "0.1.0" } };
  assert.equal(blockingProblem({ ...ok(), worker: otherApp })?.kind, "other-app", "a foreign worker blocks too");
  const both = blockingProblem({ ...ok(), worker: otherApp, api: otherJb });
  assert.equal(both?.kind, "other-jobbored");
  assert.equal(both?.service, "api");
});

test("our own dashboard or API failing blocks; a failed worker does not", () => {
  const failed = (port, detail) => ({ state: "failed", detail, port, pid: null, restarts: 0, own: false });
  assert.equal(blockingProblem({ ...ok(), api: failed(3847, "the dossier service did not start") })?.kind, "failed");
  assert.equal(blockingProblem({ ...ok(), dashboard: failed(8080, "x") })?.service, "dashboard");
  assert.equal(blockingProblem({ ...ok(), worker: failed(8644, "x") }), null);
});

test("D-5: another JobBored is offered 'Close the other copy' with the owner's wording; another app or a failure never is", () => {
  const otherJb = { kind: /** @type {const} */ ("other-jobbored"), service: /** @type {const} */ ("dashboard"), snap: { state: "conflict", detail: "", port: 8080, pid: null, restarts: 0, own: false, conflict: { kind: /** @type {const} */ ("other-jobbored"), owners: [{ pid: 4312, command: "node", cwd: "/Users/me/Job-Bored" }], version: "0.1.0", responder: { pid: 4312, command: "node", cwd: "/Users/me/Job-Bored", address: "127.0.0.1:8080" }, stoppable: true } } };
  const d = conflictDialog(/** @type {any} */ (otherJb), { home: "/Users/me" });
  assert.equal(d.message, "Another JobBored is open. Close it and use this one?");
  assert.deepEqual(d.buttons, ["Close the other copy", "Try again", "Quit JobBored"]);
  assert.deepEqual(d.actions, ["stop", "retry", "quit"]);
  assert.equal(d.actions[d.cancelId], "quit", "Escape quits, it never stops anything");
  assert.match(d.detail, /^It is running from ~\/Job-Bored \(version 0\.1\.0\)\. /);
  assert.match(d.detail, /Closing it does not delete anything\.$/);
  const unknown = conflictDialog({ kind: "other-jobbored", service: "api", snap: { state: "conflict", detail: "", port: 3847, pid: null, restarts: 0, own: false, conflict: { kind: "other-jobbored", owners: [], responder: { pid: 9, command: "node", address: "127.0.0.1:3847" }, stoppable: true } } });
  assert.match(unknown.detail, /version unknown/);
  assert.equal(unknown.message, "Another JobBored is open. Close it and use this one?");
  // Sol B2: a copy without a fingerprint, or with no single process to name, is never offered a stop.
  for (const conflict of [
    { kind: "other-jobbored", owners: [{ pid: 4312, command: "node" }], version: "0.1.0", responder: { pid: 4312, command: "node", address: "127.0.0.1:8080" }, stoppable: false },
    { kind: "other-jobbored", owners: [{ pid: 1, command: "a" }, { pid: 2, command: "b" }], responder: null },
  ]) {
    const withheld = conflictDialog(/** @type {any} */ ({ kind: "other-jobbored", service: "dashboard", snap: { state: "conflict", detail: "", port: 8080, pid: null, restarts: 0, own: false, conflict } }));
    assert.equal(withheld.message, "Another JobBored is open");
    assert.ok(!withheld.actions.includes("stop"), "no stop action without a verified process");
    assert.ok(!withheld.buttons.some((b) => /close/i.test(b)));
    assert.match(withheld.detail, /Quit that copy yourself, then choose Try again\.$/);
  }
  const otherApp = conflictDialog(
    { kind: "other-app", service: "dashboard", snap: { state: "conflict", detail: "", port: 8080, pid: null, restarts: 0, own: false, conflict: { kind: "other-app", owners: [{ pid: 1, command: "python3" }] } } },
  );
  assert.ok(!otherApp.actions.includes("stop"), "another app is never offered a stop");
  assert.ok(!otherApp.buttons.some((b) => /stop|close/i.test(b)));
  const failed = conflictDialog({ kind: "failed", service: "api", snap: { state: "failed", detail: "x", port: 3847, pid: null, restarts: 0, own: false } });
  assert.ok(!failed.actions.includes("stop"));
});

// ---- the flow main.mjs runs (resolveConflicts) ----------------------------------

const otherJbSnap = () => ({ state: "conflict", detail: "another JobBored", port: 8080, pid: null, restarts: 0, own: false, conflict: { kind: "other-jobbored", owners: [{ pid: 4312, command: "node", cwd: "/Users/me/Job-Bored" }], version: "0.1.0", responder: { pid: 4312, command: "node", cwd: "/Users/me/Job-Bored", address: "127.0.0.1:8080" }, stoppable: true } });
const otherAppSnap = () => ({ state: "conflict", detail: "Port 8080 is in use by python3 (pid 4312)", port: 8080, pid: null, restarts: 0, own: false, conflict: { kind: "other-app", owners: [{ pid: 4312, command: "python3" }] } });

/**
 * A fake supervisor whose snapshots come from a script, and a fake dialog
 * that answers with the owner's scripted choices. Records the order of events.
 */
function flowWorld({ snapshots, answers, stopResult = { ok: true, stopped: [4312] } }) {
  const events = /** @type {any[]} */ ([]);
  /** What each stopForeign call was told the dialog showed. */
  const stopped = /** @type {any[]} */ ([]);
  const queue = [...snapshots];
  let last = queue[0];
  const supervisor = {
    snapshot: () => {
      if (queue.length) last = queue.shift();
      return last;
    },
    restart: async () => void events.push("restart"),
    stopForeign: async (/** @type {string} */ name, /** @type {any} */ expected) => (events.push(["stopForeign", name]), stopped.push(expected), stopResult),
  };
  const replies = [...answers];
  const shown = /** @type {any[]} */ ([]);
  let quits = 0;
  const run = () =>
    resolveConflicts({
      getSupervisor: () => supervisor,
      showMessageBox: async (options) => {
        shown.push(options);
        events.push(["dialog", options.message]);
        const pick = replies.shift();
        const response = typeof pick === "string" ? options.actions.indexOf(pick) : pick ?? options.cancelId;
        return { response };
      },
      quit: () => {
        quits += 1;
        events.push("quit");
      },
      home: "/Users/me",
    });
  return { run, events, shown, stopped, get quits() { return quits; } };
}

test("D-5 flow: the owner clicks 'Close the other copy': stopForeign runs once, after the dialog, then the app's own servers open", async () => {
  const w = flowWorld({ snapshots: [{ ...ok(), dashboard: otherJbSnap() }, ok()], answers: ["stop"] });
  assert.equal(await w.run(), true);
  assert.deepEqual(w.events, [["dialog", "Another JobBored is open. Close it and use this one?"], ["stopForeign", "dashboard"]]);
  assert.deepEqual(w.stopped, [{ pid: 4312, command: "node", cwd: "/Users/me/Job-Bored", address: "127.0.0.1:8080" }], "the process the dialog named is what stopForeign rechecks");
  assert.equal(w.quits, 0);
});

test("D-5 flow: the owner declines with Try again: nothing is stopped, the app checks again", async () => {
  const w = flowWorld({ snapshots: [{ ...ok(), dashboard: otherJbSnap() }, ok()], answers: ["retry"] });
  assert.equal(await w.run(), true);
  assert.deepEqual(w.events, [["dialog", "Another JobBored is open. Close it and use this one?"], "restart"]);
  assert.ok(!w.events.some((e) => Array.isArray(e) && e[0] === "stopForeign"));
});

test("D-5 flow: the owner declines with Quit, Escape or closing the dialog: nothing is stopped, the app quits", async () => {
  for (const answer of ["quit", undefined, 99]) {
    const w = flowWorld({ snapshots: [{ ...ok(), dashboard: otherJbSnap() }], answers: [answer] });
    assert.equal(await w.run(), false, String(answer));
    assert.equal(w.quits, 1, String(answer));
    assert.ok(!w.events.some((e) => Array.isArray(e) && e[0] === "stopForeign"), String(answer));
  }
});

test("D-5 flow: a non-JobBored listener on the port is never stopped, whatever the owner clicks", async () => {
  for (const answer of [0, 1, 2, 3, undefined]) {
    const w = flowWorld({ snapshots: [{ ...ok(), dashboard: otherAppSnap() }, ok()], answers: [answer] });
    await w.run();
    assert.ok(!w.events.some((e) => Array.isArray(e) && e[0] === "stopForeign"), `answer ${answer}`);
    assert.equal(w.shown[0].message, "Something else is using a port JobBored needs");
    assert.ok(!w.shown[0].actions.includes("stop"));
  }
});

test("D-5 flow: a copy that would not stop is named, and Quit there quits without a second stop", async () => {
  const w = flowWorld({ snapshots: [{ ...ok(), dashboard: otherJbSnap() }], answers: ["stop", "quit"], stopResult: { ok: false, reason: "still-held", stopped: [] } });
  assert.equal(await w.run(), false);
  assert.deepEqual(w.events, [
    ["dialog", "Another JobBored is open. Close it and use this one?"],
    ["stopForeign", "dashboard"],
    ["dialog", "It did not stop"],
    "quit",
  ]);
});

test("after a stop: a copy that did not stop or came back is named; Try again and Quit only", () => {
  assert.equal(stopResultDialog({ ok: true }), null);
  assert.equal(stopResultDialog({ ok: false, reason: "not-jobbored" }), null, "nothing was stopped; the loop re-checks");
  const held = stopResultDialog({ ok: false, reason: "still-held" });
  assert.equal(held?.message, "It did not stop");
  assert.equal(held?.detail, "Quit it yourself, then try again.");
  assert.deepEqual(held?.buttons, ["Try again", "Quit JobBored"]);
  const back = stopResultDialog({ ok: false, reason: "came-back" });
  assert.equal(back?.message, "It started again by itself");
  assert.match(back?.detail ?? "", /^Something on this Mac is set to keep it running\./);
});

test("the other-app dialog names port, command and pid", () => {
  const d = conflictDialog({
    kind: "other-app",
    service: "dashboard",
    snap: { state: "conflict", detail: "", port: 8080, pid: null, restarts: 0, own: false, conflict: { kind: "other-app", owners: [{ pid: 4312, command: "python3" }] } },
  });
  assert.equal(d.message, "Something else is using a port JobBored needs");
  assert.equal(d.detail, "Port 8080 is in use by python3 (pid 4312). Quit that app, then try again. JobBored never stops apps that are not JobBored.");
  assert.deepEqual(d.buttons, ["Try again", "Quit JobBored"]);
  assert.equal(d.buttons[TRY_AGAIN], "Try again");
  assert.equal(d.buttons[QUIT], "Quit JobBored");
  assert.equal(d.cancelId, QUIT);
});

test("the failed dialog carries the supervisor's reason", () => {
  const d = conflictDialog({ kind: "failed", service: "api", snap: { state: "failed", detail: "the dossier service did not start", port: 3847, pid: null, restarts: 0, own: false } });
  assert.equal(d.message, "JobBored could not start");
  assert.match(d.detail, /^The JobBored API did not start: the dossier service did not start\./);
});

test("pingIsOurs needs this build's exact fingerprint", () => {
  const ours = "0.2.0+abcdef012345-lq2k3";
  assert.equal(pingIsOurs({ ok: true, routes: ["ping"], desktopBuild: ours }, ours), true);
  assert.equal(pingIsOurs({ ok: true, routes: ["ping"], desktopBuild: "0.1.0+x" }, ours), false);
  assert.equal(pingIsOurs({ ok: true, routes: ["ping"] }, ours), false);
  assert.equal(pingIsOurs({ ok: true, routes: ["ping"] }, ""), false, "no fingerprint of our own proves nothing");
  assert.equal(pingIsOurs(null, ours), false);
});

test("main.mjs wires the flow: blockers before opening, a fingerprint check, the supervisor's build, no foreign kill", () => {
  const main = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", "main.mjs"), "utf8");
  const runApp = main.slice(main.indexOf("async function runApp()"), main.indexOf("function openedAtLogin()"));
  assert.match(runApp, /desktopBuild = readBuildFingerprint\(appRoot, app\.getVersion\(\)\)/);
  assert.match(runApp, /createSupervisor\(\{[^}]*\bdesktopBuild,/s);
  assert.match(runApp, /onChange: onSupervisorChange/);
  const open = main.slice(main.indexOf("async function openTarget("), main.indexOf("const STATE_TEXT"));
  assert.match(open, /await resolveBlockers\(\)/);
  assert.match(open, /dashboardIsOurs\(\)/);
  assert.ok(open.includes(".loadURL("), "the window loads the target");
  assert.ok(open.indexOf("dashboardIsOurs()") < open.indexOf(".loadURL("), "fingerprint checked before anything is shown");
  assert.doesNotMatch(main, /process\.kill\(/, "main never signals a process; only supervisor.stopForeign may, after a click");
  assert.doesNotMatch(main, /Stop the other copy|Close the other copy/, "button wording lives in conflict-flow.mjs");
  const flow = main.slice(main.indexOf("async function runConflictFlow()"), main.indexOf("async function dashboardIsOurs()"));
  assert.match(flow, /return resolveConflicts\(\{/, "main runs the tested flow");
  assert.equal((main.match(/stopForeign\(/g) || []).length, 0, "main never calls stopForeign itself");
  const module = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", "conflict-flow.mjs"), "utf8");
  const loop = module.slice(module.indexOf("export async function resolveConflicts("));
  assert.match(loop, /action === "stop" && problem\.kind === "other-jobbored"/);
  assert.ok(loop.indexOf("showMessageBox(shown)") < loop.indexOf("supervisor.stopForeign("), "stopForeign runs only after the owner's answer");
  assert.equal((module.match(/\.stopForeign\(/g) || []).length, 1, "one call site");
});
