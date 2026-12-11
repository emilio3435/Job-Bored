/**
 * JobBored for Mac: a menu-bar app that runs JobBored's three servers from
 * its own read-only bundle and opens the dashboard at http://localhost:8080/.
 *
 * No windows. The tray shows each server's state; jobbored:// links (from
 * the hosted page's Open JobBored button) go through protocol.mjs and reach
 * nothing but shell.openExternal with a constant URL.
 *
 * It opens only its own servers (W3-S1): each echoes this build's
 * fingerprint, and any other JobBored or app on a port is named in a dialog
 * (conflict-flow.mjs) instead of being shown.
 *
 * JOBBORED_DESKTOP_SMOKE=1 starts the stack on alternate ports with a
 * throwaway HOME, checks health, prints one result line and exits 0 or 1.
 */

import { app, dialog, Menu, nativeImage, shell, Tray } from "electron";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  childBaseEnv,
  evaluateSmoke,
  isSmokeMode,
  resolveAppRoot,
  resolveSmokePorts,
} from "./app-config.mjs";
import { QUIT, blockingProblem, conflictDialog, pingIsOurs } from "./conflict-flow.mjs";
import { readBuildFingerprint } from "./identity.mjs";
import { listJobBoredLaunchAgents, migrateLaunchAgents } from "./launchagents.mjs";
import { createLogSink } from "./log-file.mjs";
import { DASHBOARD_URL, createLaunchGate, parseJobBoredUrl } from "./protocol.mjs";
import { createHoldGate, holdFailures, resolveSmokeHold, smokeHoldChildEnv, smokeReadyLine } from "./smoke-hold.mjs";
import { DEFAULT_PORTS, SERVICE_NAMES, createSupervisor } from "./supervisor.mjs";
import { ICON_SIZE, briefcaseBitmap } from "./tray-icon.mjs";
import { createUpdater, updateMenuLabel } from "./updater.mjs";

const DESKTOP_DIR = dirname(fileURLToPath(import.meta.url));
const smoke = isSmokeMode(process.env);
const launchGate = createLaunchGate();

/** @type {ReturnType<typeof createSupervisor> | null} */
let supervisor = null;
/** @type {Promise<void> | null} */
let supervisorReady = null;
/** @type {ReturnType<typeof createUpdater> | null} */
let updater = null;
/** @type {Tray | null} */
let tray = null;
/** @type {ReturnType<typeof createLogSink> | null} */
let logs = null;
/** @type {string | null} */
let pendingTarget = null;
let quitting = false;
let ready = false;
/* True once startup has opened (or deliberately not opened) its one target.
   Until then every request to open something joins pendingTarget, so a
   launch never opens two tabs. */
let startupSettled = false;
let lockLost = false;

const log = (/** @type {string} */ line) => logs?.event(line);

// ---- jobbored:// (registered before `ready`, R21) -------------------------

/** @param {unknown} raw */
function handleDeepLink(raw) {
  const parsed = parseJobBoredUrl(raw);
  if (!parsed.ok) {
    log(`deep link refused (${parsed.reason})`);
    return;
  }
  if (!launchGate.tryLaunch()) {
    log("deep link debounced");
    return;
  }
  log(`deep link accepted (${new URL(parsed.target).search || "root"})`);
  if (!ready || !startupSettled) {
    pendingTarget = parsed.target;
    return;
  }
  void openTarget(parsed.target);
}

app.on("open-url", (event, url) => {
  event.preventDefault();
  if (!smoke) handleDeepLink(url);
});

if (!smoke) {
  if (!app.requestSingleInstanceLock()) {
    lockLost = true;
    app.quit();
  } else {
    app.on("second-instance", (_event, argv) => {
      const link = argv.find((arg) => typeof arg === "string" && arg.startsWith("jobbored:"));
      if (link) handleDeepLink(link);
      else openDashboardOnRequest();
    });
    /* macOS reopens a running app (Finder, Launchpad, Spotlight, the DMG) with
       'activate', not a second instance. It also fires for the launch itself,
       which startup already handles, so it only acts once startup settled. */
    app.on("activate", () => {
      if (startupSettled) void openTarget(DASHBOARD_URL).catch((err) => log(`open failed: ${err.message}`));
    });
  }
}

/** The person asked for JobBored (a second launch): open it, or have startup open it. */
function openDashboardOnRequest() {
  if (!startupSettled) {
    pendingTarget = pendingTarget || DASHBOARD_URL;
    return;
  }
  void openTarget(DASHBOARD_URL).catch((err) => log(`open failed: ${err.message}`));
}

// ---- helpers ---------------------------------------------------------------

/** Loads the frozen runtime-env contract from the bundle the children run. */
async function loadRuntimeEnv(/** @type {string} */ appRoot) {
  return import(pathToFileURL(join(appRoot, "scripts", "lib", "runtime-env.mjs")).href);
}

/** @param {string} stateFile */
function readState(stateFile) {
  try {
    return JSON.parse(readFileSync(stateFile, "utf8"));
  } catch {
    return {};
  }
}

/** @param {string} stateFile @param {object} state */
function writeState(stateFile, state) {
  try {
    mkdirSync(dirname(stateFile), { recursive: true, mode: 0o700 });
    writeFileSync(stateFile, JSON.stringify(state, null, 2), { mode: 0o600 });
  } catch (err) {
    log(`could not save app state: ${/** @type {Error} */ (err).message}`);
  }
}

/** @type {Promise<boolean> | null} */
let conflictWarning = null;
/** @type {string} */
let appHome = "";

/**
 * Until nothing blocks JobBored: tell the owner what is in the way, then try
 * again or quit. Resolves true when the app's own servers are up.
 * One dialog at a time, however many times the app is reopened or the
 * monitor notices something.
 */
function resolveBlockers() {
  if (!conflictWarning) {
    conflictWarning = runConflictFlow().finally(() => {
      conflictWarning = null;
    });
  }
  return conflictWarning;
}

async function runConflictFlow() {
  let agentsOffered = false;
  for (;;) {
    if (quitting || !supervisor) return false;
    const problem = blockingProblem(supervisor.snapshot());
    if (!problem) return true;
    log(`blocked: ${problem.service} ${problem.kind} (${problem.snap.detail})`);
    /* An old install's LaunchAgents restart their servers by themselves, so
       asking the owner to quit that copy would not hold. Offer the migration
       again, even if it was declined before (spec 3.4.3 step 1). */
    if (problem.kind === "other-jobbored" && !agentsOffered) {
      agentsOffered = true;
      if (await offerLaunchAgentMigration(appHome)) {
        await supervisor.restart();
        continue;
      }
    }
    const { response } = await dialog.showMessageBox(conflictDialog(problem, { home: appHome }));
    if (quitting) return false;
    if (response === QUIT) {
      log("owner chose Quit at the conflict dialog");
      app.quit();
      return false;
    }
    log("owner chose Try again at the conflict dialog");
    await supervisor.restart();
  }
}

/** Does the dashboard answering on its port prove it is this build? */
async function dashboardIsOurs() {
  if (!supervisor) return false;
  const port = supervisor.snapshot().dashboard.port;
  try {
    const res = await fetch(`http://127.0.0.1:${port}/__proxy/ping`, {
      headers: { origin: `http://localhost:${port}` },
      signal: AbortSignal.timeout(3_000),
    });
    return pingIsOurs(await res.json(), supervisor.desktopBuild);
  } catch {
    return false;
  }
}

/** @param {string} target a constant from protocol.mjs */
async function openTarget(target) {
  if (supervisorReady) await supervisorReady;
  if (!(await resolveBlockers())) return;
  /* The monitor runs every 15 s; another copy could have taken the port
     since. Check the fingerprint right before showing anything. */
  if (!(await dashboardIsOurs())) {
    log("dashboard did not answer with this build's fingerprint; checking again");
    await supervisor?.checkNow();
    if (!(await resolveBlockers())) return;
    if (!(await dashboardIsOurs())) {
      log("not opening: the dashboard on its port is not this build's");
      return;
    }
  }
  await shell.openExternal(target);
}

const STATE_TEXT = /** @type {Record<string, string>} */ ({
  idle: "Waiting",
  starting: "Starting…",
  running: "Running",
  attached: "Running",
  conflict: "Port in use",
  restarting: "Restarting…",
  failed: "Stopped",
  stopped: "Stopped",
});

/** Supervisor onChange: repaint, and name a blocker the monitor found later. */
function onSupervisorChange() {
  refreshTray();
  if (!startupSettled || quitting || conflictWarning || !supervisor) return;
  if (blockingProblem(supervisor.snapshot())) void resolveBlockers();
}

function refreshTray() {
  if (!tray || !supervisor) return;
  const snap = supervisor.snapshot();
  const sup = supervisor;
  /** @type {Electron.MenuItemConstructorOptions[]} */
  const statusItems = SERVICE_NAMES.map((name) => {
    const s = snap[name];
    const warn = s.state === "conflict" || s.state === "failed" ? "⚠︎ " : "";
    const detail = s.state === "running" ? "" : s.detail ? ` — ${s.detail}` : "";
    return { label: `${warn}${sup.label(name)}: ${STATE_TEXT[s.state]}${detail}`, enabled: false };
  });
  const update = updater?.state;
  /** @type {Electron.MenuItemConstructorOptions} */
  const updateItem =
    update?.state === "ready"
      ? { label: `Restart to update${update.version ? ` (${update.version})` : ""}`, click: () => void installUpdate() }
      : {
          label: updateMenuLabel(update),
          enabled: Boolean(updater?.enabled) && update?.state !== "checking" && update?.state !== "downloading",
          click: () => updater?.check(),
        };
  const menu = Menu.buildFromTemplate([
    { label: "Open JobBored", click: () => void openTarget(DASHBOARD_URL) },
    { type: "separator" },
    ...statusItems,
    { label: "Restart services", click: () => void supervisor?.restart() },
    { label: "Open logs", click: () => void shell.openPath(logs?.path("desktop.log") ?? "") },
    { type: "separator" },
    {
      label: "Start at login",
      type: "checkbox",
      checked: app.getLoginItemSettings().openAtLogin,
      click: (item) => app.setLoginItemSettings({ openAtLogin: item.checked }),
    },
    updateItem,
    { type: "separator" },
    { label: "Quit JobBored", click: () => app.quit() },
  ]);
  tray.setContextMenu(menu);
  const bad = SERVICE_NAMES.some((n) => snap[n].state === "conflict" || snap[n].state === "failed");
  tray.setToolTip(bad ? "JobBored — needs attention" : "JobBored");
}

async function installUpdate() {
  quitting = true;
  await supervisor?.stop();
  if (!updater?.installNow()) app.exit(0);
}

/** First launch only: offer /Applications, then the LaunchAgent migration. */
async function firstRunOffers(/** @type {string} */ home, /** @type {string} */ stateFile) {
  const state = readState(stateFile);
  if (app.isPackaged && !state.moveOffered && !app.isInApplicationsFolder()) {
    writeState(stateFile, { ...state, moveOffered: true });
    const { response } = await dialog.showMessageBox({
      type: "question",
      message: "Move JobBored to your Applications folder?",
      detail: "It keeps JobBored up to date and easy to find.",
      buttons: ["Move to Applications", "Not now"],
      defaultId: 0,
      cancelId: 1,
    });
    if (response === 0) {
      try {
        if (app.moveToApplicationsFolder()) return false; // relaunching from /Applications
      } catch (err) {
        log(`move to Applications failed: ${/** @type {Error} */ (err).message}`);
      }
    }
  }
  const latest = readState(stateFile);
  if (!latest.launchAgentsOffered) {
    await offerLaunchAgentMigration(home);
    writeState(stateFile, { ...readState(stateFile), launchAgentsOffered: true });
  }
  return true;
}

/**
 * Offers to turn off an earlier setup's LaunchAgents. True when at least one
 * was turned off (the caller restarts the servers).
 * @param {string} home
 */
async function offerLaunchAgentMigration(home) {
  const uid = process.getuid?.() ?? -1;
  const agents = uid >= 0 && home ? await listJobBoredLaunchAgents({ home, uid }) : [];
  if (!agents.length) return false;
  const { response } = await dialog.showMessageBox({
    type: "question",
    message: "Let the JobBored app run JobBored from now on?",
    detail:
      `An earlier setup left ${agents.length} background helper${agents.length === 1 ? "" : "s"} running ` +
      `(${agents.map((a) => a.label).join(", ")}). The app can turn them off and keep JobBored running itself. ` +
      "Their files are moved to ~/.jobbored/launchagents-disabled, so you can put them back.",
    buttons: ["Turn them off", "Keep them"],
    defaultId: 0,
    cancelId: 1,
  });
  const result = await migrateLaunchAgents({ consent: response === 0, home, uid });
  log(
    result.declined
      ? "launchagent migration declined; the app will not show their servers"
      : `launchagents migrated: ${result.migrated.map((m) => m.label).join(", ") || "none"}; failed: ${result.failed.map((f) => f.label).join(", ") || "none"}`,
  );
  return !result.declined && result.migrated.length > 0;
}

// ---- normal run --------------------------------------------------------------

async function runApp() {
  const home = app.getPath("home");
  appHome = home;
  logs = createLogSink(join(home, ".jobbored", "logs"));
  log(`JobBored ${app.getVersion()} starting (${app.isPackaged ? "packaged" : "unpackaged"})`);
  app.dock?.hide();

  if (app.isPackaged) app.setAsDefaultProtocolClient("jobbored");
  else log("unpackaged run: not registering jobbored:// (the packaged app's Info.plist does)");

  const stateFile = join(home, ".jobbored", "desktop", "app-state.json");
  if (!(await firstRunOffers(home, stateFile))) return;

  const appRoot = resolveAppRoot({
    isPackaged: app.isPackaged,
    resourcesPath: process.resourcesPath,
    desktopDir: DESKTOP_DIR,
    exists: existsSync,
  });
  log(`app root: ${appRoot}`);
  const desktopBuild = readBuildFingerprint(appRoot, app.getVersion());
  log(`build fingerprint: ${desktopBuild}`);
  const tmp = join(home, ".jobbored", "desktop", "tmp");
  mkdirSync(tmp, { recursive: true, mode: 0o700 });

  tray = new Tray(
    (() => {
      const image = nativeImage.createFromBitmap(briefcaseBitmap(), { width: ICON_SIZE, height: ICON_SIZE, scaleFactor: 2 });
      image.setTemplateImage(true);
      return image;
    })(),
  );
  tray.setToolTip("JobBored");

  supervisor = createSupervisor({
    appRoot,
    home,
    execPath: process.execPath,
    desktopVersion: app.getVersion(),
    desktopBuild,
    ports: DEFAULT_PORTS,
    runtimeEnv: await loadRuntimeEnv(appRoot),
    baseEnv: childBaseEnv(process.env, tmp),
    onChange: onSupervisorChange,
    onOutput: (service, chunk) => logs?.child(service, chunk),
    log,
  });
  refreshTray();

  if (!app.isPackaged) {
    updater = createUpdater({ autoUpdater: null, isPackaged: false, smoke: false, log });
  } else {
    const { default: updaterPkg } = await import("electron-updater");
    updater = createUpdater({ autoUpdater: updaterPkg.autoUpdater, isPackaged: true, smoke: false, onState: refreshTray, log });
  }
  updater.start();

  supervisorReady = supervisor.start().catch((err) => log(`supervisor start failed: ${err.message}`));
  ready = true;
  await supervisorReady;
  /* Startup opens exactly one target: a deep link or second launch that
     arrived meanwhile, else the dashboard. A menu-bar app has no window, so
     opening it used to look like nothing happened; a login-item start stays
     quiet in the menu bar. */
  const target = pendingTarget || (openedAtLogin() ? null : DASHBOARD_URL);
  pendingTarget = null;
  startupSettled = true;
  if (target) await openTarget(target).catch((err) => log(`open failed: ${err.message}`));
  // A quiet login start still names a blocker: JobBored cannot do its work.
  else await resolveBlockers().catch((err) => log(`conflict flow failed: ${err.message}`));
}

/** True when macOS started the app as a login item (Electron 44: macOS only). */
function openedAtLogin() {
  try {
    return Boolean(app.getLoginItemSettings().wasOpenedAtLogin);
  } catch {
    return false;
  }
}

// ---- smoke run (DESK-D CI and local proof) -----------------------------------

/** @param {number} port */
function isPortFree(port) {
  return new Promise((resolve) => {
    const probe = createServer();
    probe.once("error", () => resolve(false));
    probe.listen(port, "127.0.0.1", () => probe.close(() => resolve(true)));
  });
}

/** Set only in hold mode; before-quit routes a quit through it (W4-S1). @type {ReturnType<typeof createHoldGate> | null} */
let smokeHoldGate = null;

async function runSmoke() {
  app.dock?.hide();
  const started = Date.now();
  /** @type {Record<string, unknown>} */
  const result = { ok: false, packaged: app.isPackaged, version: app.getVersion() };
  const home = mkdtempSync(join(tmpdir(), "jobbored-desktop-smoke-"));
  logs = createLogSink(join(home, ".jobbored", "logs"));
  /** @type {Record<string, string>} */
  const tails = { dashboard: "", api: "", worker: "" };
  try {
    const ports = resolveSmokePorts(process.env);
    result.ports = ports;
    const hold = resolveSmokeHold(process.env);
    if (hold.hold) smokeHoldGate = createHoldGate({ seconds: hold.seconds, stdin: process.stdin, proc: process });
    for (const port of Object.values(ports)) {
      if (!(await isPortFree(port))) throw new Error(`smoke port ${port} is in use (nothing was killed)`);
    }
    const appRoot = resolveAppRoot({
      isPackaged: app.isPackaged,
      resourcesPath: process.resourcesPath,
      desktopDir: DESKTOP_DIR,
      exists: existsSync,
    });
    result.appRoot = appRoot;
    const tmp = join(home, "tmp");
    mkdirSync(tmp);
    supervisor = createSupervisor({
      appRoot,
      home,
      execPath: process.execPath,
      desktopVersion: app.getVersion(),
      ports,
      runtimeEnv: await loadRuntimeEnv(appRoot),
      baseEnv: hold.hold ? { ...childBaseEnv(process.env, tmp), ...smokeHoldChildEnv(ports) } : childBaseEnv(process.env, tmp),
      onOutput: (service, chunk) => {
        tails[service] = (tails[service] + chunk).slice(-4_000);
        logs?.child(service, chunk);
      },
      log,
      timing: { monitorIntervalMs: 0, healthTimeoutMs: 90_000 },
      restartBudget: { max: 0, windowMs: 1 },
    });
    await supervisor.start();
    const snap = supervisor.snapshot();
    let ping = null;
    try {
      const res = await fetch(`http://127.0.0.1:${ports.dashboard}/__proxy/ping`, {
        headers: { origin: `http://localhost:${ports.dashboard}` },
        signal: AbortSignal.timeout(3_000),
      });
      ping = await res.json();
    } catch (err) {
      ping = { ok: false, error: /** @type {Error} */ (err).message };
    }
    const verdict = evaluateSmoke(snap, ping, app.getVersion());
    // The dashboard page itself must be served from the bundle.
    const index = await fetch(`http://127.0.0.1:${ports.dashboard}/`, { signal: AbortSignal.timeout(3_000) }).catch(() => null);
    result.indexStatus = index?.status ?? 0;
    await index?.body?.cancel();
    if (result.indexStatus !== 200) verdict.failures.push(`GET / answered ${result.indexStatus}`);
    verdict.ok = verdict.failures.length === 0;
    result.services = Object.fromEntries(SERVICE_NAMES.map((n) => [n, { state: snap[n].state, pid: snap[n].pid, detail: snap[n].detail }]));
    result.ping = ping;
    if (smokeHoldGate) {
      // A failed verdict is never held: the driver gets RESULT and exit 1.
      result.held = false;
      result.holdEndedBy = smokeHoldGate.endedBy;
      if (verdict.ok && !smokeHoldGate.endedBy) {
        process.stdout.write(
          smokeReadyLine({
            version: app.getVersion(),
            packaged: app.isPackaged,
            appRoot,
            home,
            ports,
            pids: supervisor.ownedPids(),
            holdSeconds: hold.seconds,
            ...(hold.artifactsDir ? { artifactsDir: hold.artifactsDir } : {}),
            ...(hold.cdpPort ? { cdpPort: hold.cdpPort } : {}),
          }),
        );
        smokeHoldGate.start();
        const endedBy = await smokeHoldGate.ended;
        result.held = true;
        result.holdEndedBy = endedBy;
        verdict.failures.push(...holdFailures(supervisor.snapshot(), endedBy, hold.seconds));
        verdict.ok = verdict.failures.length === 0;
      }
    }
    result.failures = verdict.failures;
    await supervisor.stop();
    const freed = await Promise.all(Object.values(ports).map(isPortFree));
    result.portsFreed = freed.every(Boolean);
    result.ok = verdict.ok && result.portsFreed;
  } catch (err) {
    result.error = /** @type {Error} */ (err).message;
    await supervisor?.stop().catch(() => {});
  }
  result.seconds = Math.round((Date.now() - started) / 100) / 10;
  if (!result.ok) result.logs = tails;
  process.stdout.write(`JOBBORED_DESKTOP_SMOKE_RESULT ${JSON.stringify(result)}\n`);
  rmSync(home, { recursive: true, force: true });
  app.exit(result.ok ? 0 : 1);
}

// ---- lifecycle -------------------------------------------------------------------

app.on("window-all-closed", () => {
  // A menu-bar app keeps running with no windows.
});

app.on("before-quit", (event) => {
  if (smoke && smokeHoldGate) {
    // Hold mode: runSmoke stops the children and exits; quitting here would orphan them.
    event.preventDefault();
    smokeHoldGate.release("quit");
    return;
  }
  if (smoke || quitting || !supervisor) return;
  event.preventDefault();
  quitting = true;
  log("quitting: stopping the services this app started");
  updater?.stop();
  supervisor.stop().finally(() => app.exit(0));
});

app.whenReady().then(() => (lockLost ? undefined : smoke ? runSmoke() : runApp())).catch((err) => {
  log(`fatal: ${err && err.stack ? err.stack : err}`);
  if (smoke) {
    process.stdout.write(`JOBBORED_DESKTOP_SMOKE_RESULT ${JSON.stringify({ ok: false, error: String(err && err.message) })}\n`);
    app.exit(1);
  }
});
