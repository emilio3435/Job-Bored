// GFX DESK-A: smoke mode never touches the live ports, the app runs from its
// own bundle, and children get a curated environment, not the app's.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  LIVE_PORTS,
  SMOKE_DEFAULT_PORTS,
  WINDOW_PROBE,
  childBaseEnv,
  evaluateSmoke,
  evaluateWindow,
  isSmokeMode,
  resolveAppRoot,
  resolveSmokePorts,
} from "../app-config.mjs";

test("smoke mode is JOBBORED_DESKTOP_SMOKE=1 only", () => {
  assert.equal(isSmokeMode({ JOBBORED_DESKTOP_SMOKE: "1" }), true);
  for (const v of [undefined, "", "0", "true", "yes", " 1"]) assert.equal(isSmokeMode({ JOBBORED_DESKTOP_SMOKE: v }), false);
});

test("smoke ports default off the live ports and read DESK-D's env names", () => {
  assert.deepEqual(resolveSmokePorts({}), SMOKE_DEFAULT_PORTS);
  for (const p of Object.values(SMOKE_DEFAULT_PORTS)) assert.ok(!LIVE_PORTS.includes(p));
  assert.deepEqual(
    resolveSmokePorts({ JOBBORED_SMOKE_DASHBOARD_PORT: "19080", JOBBORED_SMOKE_API_PORT: "19847", JOBBORED_SMOKE_WORKER_PORT: "19644" }),
    { dashboard: 19080, api: 19847, worker: 19644 },
  );
});

test("smoke refuses 8080/8644/3847, junk and duplicates", () => {
  for (const live of ["8080", "8644", "3847"]) {
    assert.throws(() => resolveSmokePorts({ JOBBORED_SMOKE_API_PORT: live }), /live port/);
  }
  for (const junk of ["0", "65536", "80a", "-1", "1e4", " 19080", "19080.5"]) {
    assert.throws(() => resolveSmokePorts({ JOBBORED_SMOKE_DASHBOARD_PORT: junk }), TypeError);
  }
  assert.throws(() => resolveSmokePorts({ JOBBORED_SMOKE_DASHBOARD_PORT: "19000", JOBBORED_SMOKE_API_PORT: "19000" }), /distinct/);
});

test("the packaged app runs from Resources/app-bundle; dev prefers a staged bundle", () => {
  assert.equal(
    resolveAppRoot({ isPackaged: true, resourcesPath: "/Applications/JobBored.app/Contents/Resources", desktopDir: "/x/desktop", exists: () => false }),
    "/Applications/JobBored.app/Contents/Resources/app-bundle",
  );
  assert.equal(resolveAppRoot({ isPackaged: false, resourcesPath: "", desktopDir: "/x/desktop", exists: () => true }), "/x/desktop/app-bundle");
  assert.equal(resolveAppRoot({ isPackaged: false, resourcesPath: "", desktopDir: "/x/desktop", exists: () => false }), "/x");
});

test("children inherit a curated env: no secrets, no Electron or Node knobs from the app", () => {
  const env = childBaseEnv(
    {
      PATH: "/evil/bin:/usr/bin",
      LANG: "en_US.UTF-8",
      USER: "tester",
      GEMINI_API_KEY: "fake-key",
      NODE_OPTIONS: "--require /tmp/x.js",
      ELECTRON_RUN_AS_NODE: "1",
      DYLD_INSERT_LIBRARIES: "/tmp/x.dylib",
      JOBBORED_DESKTOP_SMOKE: "1",
    },
    "/tmp/jb",
  );
  assert.equal(env.PATH, "/usr/bin:/bin:/usr/sbin:/sbin:/opt/homebrew/bin:/usr/local/bin");
  assert.equal(env.TMPDIR, "/tmp/jb");
  assert.equal(env.LANG, "en_US.UTF-8");
  assert.equal(env.USER, "tester");
  for (const k of ["GEMINI_API_KEY", "NODE_OPTIONS", "ELECTRON_RUN_AS_NODE", "DYLD_INSERT_LIBRARIES", "JOBBORED_DESKTOP_SMOKE"]) {
    assert.equal(env[k], undefined, k);
  }
});

test("evaluateSmoke needs all three spawned by us and a desktop ping with our version", () => {
  const running = { state: "running", detail: "", port: 1, pid: 1, restarts: 0, own: true };
  const snap = { dashboard: running, api: running, worker: running };
  const ping = { ok: true, runtime: "desktop", desktopVersion: "0.1.0", desktopBuild: "0.1.0+abc", routes: ["ping"] };
  assert.deepEqual(evaluateSmoke(snap, ping, "0.1.0"), { ok: true, failures: [] });
  const attached = { ...snap, api: { ...running, state: "attached" } };
  assert.equal(evaluateSmoke(attached, ping, "0.1.0").ok, false);
  assert.equal(evaluateSmoke(snap, { ...ping, runtime: "source" }, "0.1.0").ok, false);
  assert.equal(evaluateSmoke(snap, { ...ping, desktopVersion: "0.0.9" }, "0.1.0").ok, false);
  assert.equal(evaluateSmoke(snap, null, "0.1.0").ok, false);
});

test("W3-S1: evaluateSmoke fails a ping without this build's fingerprint, or a server that is not ours", () => {
  const running = { state: "running", detail: "", port: 1, pid: 1, restarts: 0, own: true };
  const snap = { dashboard: running, api: running, worker: running };
  const ping = { ok: true, runtime: "desktop", desktopVersion: "0.1.0", desktopBuild: "0.1.0+abc", routes: ["ping"] };
  const { desktopBuild: _drop, ...bare } = ping;
  assert.deepEqual(evaluateSmoke(snap, bare, "0.1.0").failures, ["ping carries no desktopBuild fingerprint"]);
  assert.equal(evaluateSmoke(snap, ping, "0.1.0", "0.1.0+abc").ok, true);
  assert.deepEqual(evaluateSmoke(snap, ping, "0.1.0", "0.1.0+zzz").failures, ["ping desktopBuild 0.1.0+abc != 0.1.0+zzz"]);
  const stranger = { ...snap, worker: { ...running, own: false } };
  assert.deepEqual(evaluateSmoke(stranger, ping, "0.1.0").failures, ["worker is not this build's server"]);
});

const SMOKE_ORIGIN = "http://localhost:18680";
const GOOD_WINDOW = { loaded: true, origin: SMOKE_ORIGIN, title: "JobBored", view: "today", bridge: "object", roleWorkflowEnabled: true };

test("W3-S2: a window that loaded the smoke dashboard with the bridge and the dossier passes", () => {
  assert.deepEqual(evaluateWindow(GOOD_WINDOW, SMOKE_ORIGIN), []);
  assert.deepEqual(evaluateWindow({ ...GOOD_WINDOW, view: null }, SMOKE_ORIGIN), [], "a signed-out page has no view yet");
});

test("W3-S2: the window fails when it did not load, shows another origin, lacks the bridge or the dossier", () => {
  assert.deepEqual(evaluateWindow({ ...GOOD_WINDOW, loaded: false }, SMOKE_ORIGIN), ["the app window did not load the dashboard"]);
  assert.match(evaluateWindow({ ...GOOD_WINDOW, origin: "http://localhost:8080" }, SMOKE_ORIGIN).join(), /shows http:\/\/localhost:8080/);
  assert.match(evaluateWindow({ ...GOOD_WINDOW, bridge: "undefined" }, SMOKE_ORIGIN).join(), /no jobboredDesktop bridge/);
  for (const off of [false, null, "true", 1]) {
    assert.match(evaluateWindow({ ...GOOD_WINDOW, roleWorkflowEnabled: off }, SMOKE_ORIGIN).join(), /dossier switched off/);
  }
  assert.equal(evaluateWindow(/** @type {any} */ (null), SMOKE_ORIGIN).length, 1);
});

test("W3-S2: the window probe reads exactly the six fields RESULT and READY carry (PLAN 4.4)", () => {
  const page = {
    location: { origin: SMOKE_ORIGIN },
    document: { title: "JobBored", body: { getAttribute: (/** @type {string} */ a) => (a === "data-jb-view" ? "today" : null) } },
    window: { jobboredDesktop: {}, COMMAND_CENTER_CONFIG: { roleWorkflowEnabled: true } },
  };
  const read = new Function("location", "document", "window", `return ${WINDOW_PROBE};`)(page.location, page.document, page.window);
  assert.deepEqual({ loaded: true, ...read }, GOOD_WINDOW);
});
