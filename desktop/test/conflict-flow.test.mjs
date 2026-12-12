// W3-S1 (spec 3.4.3, PLAN D-5): when anything but this build holds a port,
// the app names it and offers Try again and Quit. With D-5 on
// (OFFER_STOP_OTHER_COPY) another JobBored, and only another JobBored, also
// gets "Close the other copy". Any conflict on any port blocks opening.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { OFFER_STOP_OTHER_COPY, QUIT, TRY_AGAIN, blockingProblem, conflictDialog, pingIsOurs, stopResultDialog } from "../conflict-flow.mjs";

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

test("the other-JobBored dialog names the copy and offers Try again and Quit, and no Stop button (D-5)", () => {
  const d = conflictDialog(
    {
      kind: "other-jobbored",
      service: "dashboard",
      snap: { state: "conflict", detail: "", port: 8080, pid: null, restarts: 0, own: false, conflict: { kind: "other-jobbored", owners: [{ pid: 4312, command: "node", cwd: "/Users/me/Job-Bored" }], version: "0.1.0" } },
    },
    { home: "/Users/me" },
  );
  assert.equal(d.message, "Another copy of JobBored is already running");
  assert.match(d.detail, /^It is running from ~\/Job-Bored \(version 0\.1\.0\)\. /);
  assert.deepEqual(d.buttons, ["Try again", "Quit JobBored"]);
  assert.equal(d.buttons[TRY_AGAIN], "Try again");
  assert.equal(d.buttons[QUIT], "Quit JobBored");
  assert.equal(d.cancelId, QUIT);
  assert.ok(!d.buttons.some((b) => /stop|close/i.test(b)), "no Stop button until the owner answers D-5");
  assert.deepEqual(d.actions, ["retry", "quit"]);
  const unknown = conflictDialog({ kind: "other-jobbored", service: "api", snap: { state: "conflict", detail: "", port: 3847, pid: null, restarts: 0, own: false, conflict: { kind: "other-jobbored", owners: [] } } });
  assert.match(unknown.detail, /version unknown/);
});

test("D-5 ships off: OFFER_STOP_OTHER_COPY is false and the default dialog has no stop button", () => {
  assert.equal(OFFER_STOP_OTHER_COPY, false);
  const d = conflictDialog({ kind: "other-jobbored", service: "api", snap: { state: "conflict", detail: "", port: 3847, pid: null, restarts: 0, own: false, conflict: { kind: "other-jobbored", owners: [] } } });
  assert.ok(!d.actions.includes("stop"));
});

test("D-5 on: another JobBored is offered 'Close the other copy' with the owner's wording; another app never is", () => {
  const otherJb = { kind: /** @type {const} */ ("other-jobbored"), service: /** @type {const} */ ("dashboard"), snap: { state: "conflict", detail: "", port: 8080, pid: null, restarts: 0, own: false, conflict: { kind: /** @type {const} */ ("other-jobbored"), owners: [{ pid: 4312, command: "node", cwd: "/Users/me/Job-Bored" }], version: "0.1.0" } } };
  const d = conflictDialog(/** @type {any} */ (otherJb), { home: "/Users/me", offerStop: true });
  assert.equal(d.message, "Another JobBored is open. Close it and use this one?");
  assert.deepEqual(d.buttons, ["Close the other copy", "Try again", "Quit JobBored"]);
  assert.deepEqual(d.actions, ["stop", "retry", "quit"]);
  assert.equal(d.actions[d.cancelId], "quit", "Escape quits, it never stops anything");
  assert.match(d.detail, /~\/Job-Bored \(version 0\.1\.0\)/);
  const otherApp = conflictDialog(
    { kind: "other-app", service: "dashboard", snap: { state: "conflict", detail: "", port: 8080, pid: null, restarts: 0, own: false, conflict: { kind: "other-app", owners: [{ pid: 1, command: "python3" }] } } },
    { offerStop: true },
  );
  assert.ok(!otherApp.actions.includes("stop"), "another app is never offered a stop");
  const failed = conflictDialog({ kind: "failed", service: "api", snap: { state: "failed", detail: "x", port: 3847, pid: null, restarts: 0, own: false } }, { offerStop: true });
  assert.ok(!failed.actions.includes("stop"));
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
  assert.match(flow, /const action = shown\.actions\[response\]/);
  assert.match(flow, /action === "stop" && problem\.kind === "other-jobbored"/);
  assert.ok(flow.indexOf("dialog.showMessageBox(shown)") < flow.indexOf("supervisor.stopForeign("), "stopForeign runs only after the owner's answer");
  assert.equal((main.match(/stopForeign\(/g) || []).length, 1, "one call site");
});
