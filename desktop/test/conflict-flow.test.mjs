// W3-S1 (spec 3.4.3, PLAN D-5): when anything but this build holds a port,
// the app names it and offers Try again and Quit, never a button that stops
// another program. Any conflict on any of the three ports blocks opening.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { QUIT, TRY_AGAIN, blockingProblem, conflictDialog, pingIsOurs } from "../conflict-flow.mjs";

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
  assert.ok(!d.buttons.some((b) => /stop/i.test(b)), "no Stop button until the owner answers D-5");
  const unknown = conflictDialog({ kind: "other-jobbored", service: "api", snap: { state: "conflict", detail: "", port: 3847, pid: null, restarts: 0, own: false, conflict: { kind: "other-jobbored", owners: [] } } });
  assert.match(unknown.detail, /version unknown/);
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
  assert.doesNotMatch(main, /process\.kill\(/, "the app never signals a process it did not start");
  assert.doesNotMatch(main, /Stop the other copy/);
});
