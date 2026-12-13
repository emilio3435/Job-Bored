/**
 * JobBored for Mac: runs JobBored's three servers from its own read-only
 * bundle and shows the dashboard at http://127.0.0.1:8080/ in its own window
 * (W3-S2). It is in the Dock like any Mac app: closing the window hides it
 * (overnight work keeps running), the Dock icon brings it back, Quit stops
 * the servers. The tray is status only. jobbored:// links (from the hosted
 * page's Open JobBored button) go through protocol.mjs and only ever load a
 * constant URL into the window.
 *
 * It opens only its own servers (W3-S1): each echoes this build's
 * fingerprint, the dashboard and API also prove this launch's secret (Sol
 * B1, B7), and any other JobBored or app on a port is named in a dialog
 * (conflict-flow.mjs) instead of being shown. Every document the window
 * starts loading is proven again before the bridge answers it
 * (document-trust.mjs).
 *
 * JOBBORED_DESKTOP_SMOKE=1 starts the stack on alternate ports with a
 * throwaway HOME, checks health, prints one result line and exits 0 or 1.
 */

import { app, BrowserWindow, dialog, ipcMain, Menu, nativeImage, Notification, powerMonitor, safeStorage, screen, shell, Tray } from "electron";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import inspector from "node:inspector";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { buildMenuTemplate } from "./app-menu.mjs";
import { createAutopilotTimer, runFinishedNotice } from "./autopilot-timer.mjs";
import {
  WINDOW_PROBE,
  childBaseEnv,
  evaluateSmoke,
  evaluateWindow,
  isSmokeMode,
  resolveAppRoot,
  resolveSmokePorts,
} from "./app-config.mjs";
import { blockingProblem, resolveConflicts } from "./conflict-flow.mjs";
import { createDocumentTrust } from "./document-trust.mjs";
import {
  SMOKE_CLIENT_ID,
  chooseGoogleBackend,
  createGoogleAuth,
  createSessionStore,
  installClientFile,
  mintGoogleAccessToken,
  readClientFile,
} from "./google-auth.mjs";
import {
  PENDING_FILE_NAME,
  allowedHandoffOrigins,
  clearPendingHandoff,
  handoffSummary,
  newHandoffCode,
  shouldOfferHandoff,
  startHandoffReceiver,
  writePendingHandoff,
} from "./handoff.mjs";
import { readBuildFingerprint } from "./identity.mjs";
import { registerIpc } from "./ipc.mjs";
import { closeDecision, dockDecision, showDecision, startupPlan } from "./launch-policy.mjs";
import { listJobBoredLaunchAgents, migrateLaunchAgents } from "./launchagents.mjs";
import { newLaunchSecret } from "./launch-proof.mjs";
import { createLogSink } from "./log-file.mjs";
import { BROWSER_DASHBOARD_URL, DASHBOARD_URL, createLaunchGate, parseJobBoredUrl } from "./protocol.mjs";
import {
  applyDebuggingSwitches,
  createHoldGate,
  deferWindowLoad,
  holdFailures,
  resolveSmokeHold,
  smokeReadyLine,
} from "./smoke-hold.mjs";
import { DEFAULT_PORTS, SERVICE_NAMES, createSupervisor } from "./supervisor.mjs";
import { ICON_SIZE, briefcaseBitmap } from "./tray-icon.mjs";
import { createUpdater, updateMenuLabel } from "./updater.mjs";
import { createExternalOpener, createMainWindow, lockContents } from "./window.mjs";
import { restoreBounds } from "./window-state.mjs";

const DESKTOP_DIR = dirname(fileURLToPath(import.meta.url));
const PRELOAD = join(DESKTOP_DIR, "preload.cjs");
/* The file:// loader cannot read inside app.asar while the
   grantFileProtocolExtraPrivileges fuse is off, so the packaged starting
   page ships unpacked beside it (electron-builder.yml asarUnpack). */
const STARTING_PAGE = join(DESKTOP_DIR.replace(/app\.asar$/, "app.asar.unpacked"), "starting.html");
const smoke = isSmokeMode(process.env);
const launchGate = createLaunchGate();
/** The origin the window may show: the live dashboard, or the smoke run's. */
let appOrigin = new URL(DASHBOARD_URL).origin;

/* A smoke run must leave nothing in the owner's Library or home: its
   throwaway HOME is made here, before 'ready', so Chromium's profile
   (userData) can live inside it and goes away with it. */
const smokeHome = smoke ? mkdtempSync(join(tmpdir(), "jobbored-desktop-smoke-")) : null;
if (smokeHome) app.setPath("userData", join(smokeHome, "userData"));

/* W4-S5: the release check drives the hidden smoke window over Chromium's
   debugging port. Only hold mode with JOBBORED_SMOKE_CDP_PORT gets one
   (smokeCdpSwitches); every debugging switch the launch inherited is
   removed first (Sol B5). Both must happen before 'ready'. */
const debugging = applyDebuggingSwitches(app.commandLine, process.env, inspector);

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
/** @type {BrowserWindow | null} */
let mainWindow = null;
/** @type {string | null} */
let pendingTarget = null;
/* Someone asked for the window (Dock click, second launch) before startup
   created it: startup shows it even after a quiet login start. */
let showRequested = false;
let quitting = false;
let ready = false;
/* True once startup has opened (or deliberately not opened) its one target.
   Until then every request to open something joins pendingTarget, so a
   launch never opens two tabs. */
let startupSettled = false;
let lockLost = false;
/** Per launch, in memory only: the API child requires it on the nightly claim, and proves it holds it (Sol B7). */
const autopilotToken = randomBytes(32).toString("base64url");
/** Per launch, in memory only: the dashboard child proves it holds it before the window trusts it (Sol B1). */
const launchKey = newLaunchSecret();
/** The current window's document trust (document-trust.mjs); the bridge asks it on every call. */
let mainTrust = /** @type {ReturnType<typeof createDocumentTrust> | null} */ (null);
/** The installed Google "Desktop app" client's ID, read at startup and after Choose file. */
let googleClientId = /** @type {string | null} */ (null);
/** @type {ReturnType<typeof createAutopilotTimer> | null} */
let autopilotTimer = null;
/** The window's sign-in, kept so the nightly search mints from the same store. @type {ReturnType<typeof createGoogleBridge> | null} */
let googleBridge = null;
/** @type {Notification | null} */
let runNotification = null;

const log = (/** @type {string} */ line) => logs?.event(line);

/** Says once, in the log, that a debugging switch the launch inherited was dropped. */
function logDebuggingCleanup() {
  if (debugging.removed.length) log(`removed inherited debugging switches: ${debugging.removed.join(", ")}`);
  if (debugging.inspectorClosed) log("closed an inherited Node inspector");
}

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
  showWindow();
  void openTarget(parsed.target).catch((err) => log(`open failed: ${err.message}`));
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
      else showWindow();
    });
    /* macOS reopens a running app (Finder, Launchpad, Spotlight, the DMG, a
       Dock click) with 'activate', not a second instance. */
    app.on("activate", () => showWindow("activate"));
  }
}

/**
 * The owner asked for JobBored: show and focus the window, recreate it if
 * it was destroyed, or have startup show it.
 * @param {"activate" | "request"} [source]
 */
function showWindow(source = "request") {
  const decision = showDecision({ startupSettled, hasWindow: Boolean(mainWindow && !mainWindow.isDestroyed()), source });
  if (decision === "ignore") return;
  if (decision === "queue") {
    showRequested = true;
    return;
  }
  if (decision === "create") {
    openMainWindow({ show: true });
    void openTarget(DASHBOARD_URL).catch((err) => log(`open failed: ${err.message}`));
    return;
  }
  const win = /** @type {BrowserWindow} */ (mainWindow);
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

/** Opens a link in the system browser; the one place that does (rate-limited). */
const openExternal = createExternalOpener(shell, appOrigin, log);

/** Help menu and the sign-in interim: the dashboard in the owner's browser, under the name its data lives at. */
function openInBrowser() {
  openExternal(BROWSER_DASHBOARD_URL);
}

/** What the bridge tells the page about this app (preload.cjs). */
function bridgeInfo(/** @type {string} */ build) {
  return {
    appOrigin,
    version: app.getVersion(),
    build,
    platform: "mac",
    googleClientId,
    // W3-S3: the window signs in through the bridge (system browser + loopback).
    // W3-S4: the window can take the setup copied from the browser.
    capabilities: { googleSignIn: true, handoff: !smoke },
  };
}

/** @param {string} stateFile */
function savedBounds(stateFile) {
  try {
    return restoreBounds(readState(stateFile).windowBounds, screen.getAllDisplays().map((d) => d.workArea));
  } catch {
    return null;
  }
}

/** @type {string} */
let appStateFile = "";
/** @type {ReturnType<typeof setTimeout> | null} */
let boundsTimer = null;

function saveBounds() {
  if (!mainWindow || mainWindow.isDestroyed() || !appStateFile) return;
  if (mainWindow.isFullScreen() || mainWindow.isMinimized()) return;
  writeState(appStateFile, { ...readState(appStateFile), windowBounds: mainWindow.getBounds() });
}

/**
 * Creates the one window, showing "Starting JobBored…" until the servers
 * prove they are this build's.
 * @param {{ show: boolean }} options
 */
function openMainWindow({ show }) {
  const trust = createDocumentTrust({ appOrigin, verify: dashboardIsOurs, onRefused: refusedDocument });
  /** @type {BrowserWindow} */
  const win = createMainWindow({
    BrowserWindow,
    appOrigin,
    bounds: appStateFile ? savedBounds(appStateFile) : null,
    smoke: false,
    isPackaged: app.isPackaged,
    info: bridgeInfo(supervisor?.desktopBuild ?? ""),
    preloadPath: PRELOAD,
    openExternal,
    log,
    trust,
  });
  mainWindow = win;
  mainTrust = trust;
  if (show) win.once("ready-to-show", () => win.show());
  win.on("close", (event) => {
    saveBounds();
    if (closeDecision({ quitting }) === "hide") {
      event.preventDefault();
      win.hide();
    }
  });
  for (const name of /** @type {const} */ (["resize", "move"])) {
    win.on(/** @type {any} */ (name), () => {
      if (boundsTimer) clearTimeout(boundsTimer);
      boundsTimer = setTimeout(saveBounds, 1_000);
    });
  }
  win.on("closed", () => {
    if (mainWindow === win) mainWindow = null;
    if (mainTrust === trust) mainTrust = null;
  });
  void win.loadFile(STARTING_PAGE).catch((err) => log(`starting page failed: ${err.message}`));
  return win;
}

/** @type {number} */
let lastRefusalReopen = 0;

/**
 * The window started loading a page the app could not prove is its own
 * dashboard: the bridge already refuses it; show "Starting JobBored…" and
 * open the dashboard again through openTarget, at most every few seconds.
 */
function refusedDocument() {
  log("the window's page did not prove it is this launch's dashboard; the bridge refuses it");
  showStarting();
  const now = Date.now();
  if (now - lastRefusalReopen < 5_000) return;
  lastRefusalReopen = now;
  void openTarget(DASHBOARD_URL).catch((err) => log(`open failed: ${err.message}`));
}

/** Back to "Starting JobBored…" while something blocks the app's own servers. */
function showStarting() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (mainWindow.webContents.getURL().startsWith("file:")) return;
  void mainWindow.loadFile(STARTING_PAGE).catch((err) => log(`starting page failed: ${err.message}`));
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
 * Until nothing blocks JobBored: tell the owner what is in the way, then close
 * the other copy (only on their click), try again or quit. Resolves true
 * when the app's own servers are up (conflict-flow.mjs resolveConflicts).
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
  return resolveConflicts({
    getSupervisor: () => supervisor,
    showMessageBox: (options) => dialog.showMessageBox(options),
    offerLaunchAgentMigration: () => offerLaunchAgentMigration(appHome),
    isQuitting: () => quitting,
    quit: () => app.quit(),
    home: appHome,
    log,
  });
}

/**
 * Does the dashboard answering on 127.0.0.1 prove, right now, that it is the
 * child this launch started? The build fingerprint is public; the launch
 * proof is not (Sol B1).
 */
async function dashboardIsOurs() {
  if (!supervisor) return false;
  try {
    return await supervisor.proveOwn("dashboard");
  } catch {
    return false;
  }
}

/**
 * Loads a constant target into the window. Every load goes through here:
 * the monitor runs every 15 s and another copy could have taken the port
 * since, so the fingerprint is checked right before each loadURL.
 * @param {string} target a constant from protocol.mjs
 */
async function openTarget(target) {
  if (supervisorReady) await supervisorReady;
  if (!(await resolveBlockers())) return;
  if (!(await dashboardIsOurs())) {
    log("dashboard did not answer with this build's fingerprint; checking again");
    showStarting();
    await supervisor?.checkNow();
    if (!(await resolveBlockers())) return;
    if (!(await dashboardIsOurs())) {
      log("not opening: the dashboard on its port is not this build's");
      return;
    }
  }
  if (!mainWindow || mainWindow.isDestroyed()) openMainWindow({ show: false });
  await /** @type {BrowserWindow} */ (mainWindow).loadURL(target);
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
  if (!blockingProblem(supervisor.snapshot())) return;
  // The window must not keep showing a page from a server that is not ours.
  showStarting();
  void resolveBlockers().then((ok) => {
    if (ok) return openTarget(DASHBOARD_URL);
  }).catch((err) => log(`conflict flow failed: ${err.message}`));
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
    { label: "Show JobBored", click: () => showWindow() },
    { type: "separator" },
    ...statusItems,
    { label: "Restart services", click: () => void supervisor?.restart() },
    { label: "Open logs", click: () => void shell.openPath(logs?.path("desktop.log") ?? "") },
    { type: "separator" },
    {
      label: "Start at login",
      type: "checkbox",
      checked: app.getLoginItemSettings().openAtLogin,
      click: (item) => {
        app.setLoginItemSettings({ openAtLogin: item.checked });
        refreshAppMenu();
      },
    },
    updateItem,
    { type: "separator" },
    { label: "Quit JobBored", click: () => app.quit() },
  ]);
  tray.setContextMenu(menu);
  const bad = SERVICE_NAMES.some((n) => snap[n].state === "conflict" || snap[n].state === "failed");
  tray.setToolTip(bad ? "JobBored — needs attention" : "JobBored");
  refreshAppMenu();
}

function refreshAppMenu() {
  const update = updater?.state;
  const template = buildMenuTemplate({
    isPackaged: app.isPackaged,
    openAtLogin: app.getLoginItemSettings().openAtLogin,
    update:
      update?.state === "ready"
        ? { label: `Restart to Update${update.version ? ` (${update.version})` : ""}`, enabled: true, ready: true }
        : {
            label: updateMenuLabel(update),
            enabled: Boolean(updater?.enabled) && update?.state !== "checking" && update?.state !== "downloading",
            ready: false,
          },
    actions: {
      checkForUpdates: () => updater?.check(),
      installUpdate: () => void installUpdate(),
      setOpenAtLogin: (on) => {
        app.setLoginItemSettings({ openAtLogin: on });
        refreshTray();
      },
      reload: () => void openTarget(DASHBOARD_URL).catch((err) => log(`reload failed: ${err.message}`)),
      showLogs: () => void shell.openPath(logs?.path("desktop.log") ?? ""),
      openInBrowser,
      restartServices: () => void supervisor?.restart(),
      copySetupFromBrowser: () => void startHandoff().catch((err) => log(`handoff failed to start: ${err.message}`)),
    },
  });
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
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

// ---- Google sign-in (W3-S3) ---------------------------------------------------

/**
 * The bridge's sign-in. A smoke run gets the fixed sample (PLAN 4.4); every
 * other run the real flow, which keeps its files under the given HOME.
 * @param {string} home
 */
function createGoogleBridge(home) {
  const dir = join(home, ".jobbored", "desktop");
  const clientFile = join(dir, "google-oauth-client.json");
  const backend = chooseGoogleBackend({
    smoke,
    makeReal: () =>
      createGoogleAuth({
        readClient: () => readClientFile(clientFile),
        store: createSessionStore({ safeStorage, file: join(dir, "google-session.json"), log }),
        // Keep the caller's abort (a cancelled sign-in, Sol B3) alongside the time limit.
        fetch: (url, init) => {
          const limit = AbortSignal.timeout(20_000);
          return fetch(url, { ...init, signal: init?.signal ? AbortSignal.any([init.signal, limit]) : limit });
        },
        openBrowser: (url) => openExternal(url),
        log,
        onSignedIn: () => showWindow(),
      }),
  });
  return {
    ...backend,
    async chooseClientFile() {
      if (smoke) return { ok: false, reason: "cancelled" };
      const picked = await dialog.showOpenDialog({
        title: "Choose your Google client file",
        properties: ["openFile"],
        filters: [{ name: "Google client file", extensions: ["json"] }],
      });
      const path = picked.canceled ? "" : picked.filePaths[0] || "";
      if (!path) return { ok: false, reason: "cancelled" };
      let text = "";
      try {
        if (statSync(path).size > 64 * 1024) return { ok: false, reason: "unreadable" };
        text = readFileSync(path, "utf8");
      } catch {
        return { ok: false, reason: "unreadable" };
      }
      const installed = await installClientFile({ text, dest: clientFile });
      log(`google: client file ${installed.ok ? "installed" : `refused (${installed.reason})`}`);
      if (!installed.ok) return installed;
      googleClientId = installed.clientId;
      // The client ID reaches the page through the window's launch argument,
      // so the window is made again to carry the new one.
      setImmediate(() => {
        mainWindow?.destroy();
        mainWindow = null;
        openMainWindow({ show: true });
        void openTarget(DASHBOARD_URL).catch((err) => log(`open failed: ${err.message}`));
      });
      return { ok: true };
    },
  };
}

/** @param {string} home */
async function loadGoogleClientId(home) {
  if (smoke) return SMOKE_CLIENT_ID;
  const client = await readClientFile(join(home, ".jobbored", "desktop", "google-oauth-client.json"));
  return client ? client.clientId : null;
}

// ---- setup copy from the browser (W3-S4) ----------------------------------------

/** The window's waiting page: a constant on the app origin. */
const HANDOFF_WAIT_URL = new URL("desktop-handoff.html?mode=wait", DASHBOARD_URL).href;
/** Where the dashboard child looks for the pending handoff (next to its served config). */
let handoffPendingFile = "";
/** @type {{ receiver: Awaited<ReturnType<typeof startHandoffReceiver>>, link: string, altLink: string } | null} */
let handoff = null;

/**
 * Opens a one-time receiver, tells the app's own dashboard which receiver
 * is pending (the channel the link cannot touch, Sol F13), opens the link in
 * the owner's browser and shows the waiting page in the window. Nothing is
 * sent until the owner clicks Send in the browser page.
 */
async function startHandoff() {
  if (smoke || !handoffPendingFile) return;
  endHandoff();
  const port = new URL(DASHBOARD_URL).port || "80";
  const code = newHandoffCode();
  const receiver = await startHandoffReceiver({ code, origins: allowedHandoffOrigins(Number(port)), log });
  writePendingHandoff(handoffPendingFile, { port: receiver.port, code, expiresAt: receiver.expiresAt });
  const fragment = `#port=${receiver.port}&code=${code}`;
  // Opened in the owner's browser, whose JobBored data lives under localhost.
  const link = new URL("desktop-handoff.html", BROWSER_DASHBOARD_URL).href + fragment;
  const altLink = `http://127.0.0.1:${port}/desktop-handoff.html${fragment}`;
  handoff = { receiver, link, altLink };
  log(`handoff: waiting on a one-time receiver (port ${receiver.port})`);
  showWindow();
  await openTarget(HANDOFF_WAIT_URL);
  openExternal(link);
}

/** Closes the receiver and withdraws the pending handoff. The payload, if any, is dropped. */
function endHandoff() {
  if (handoff) handoff.receiver.close();
  handoff = null;
  if (handoffPendingFile) clearPendingHandoff(handoffPendingFile);
}

/** @param {"done" | "later" | "declined"} value */
function recordHandoff(value) {
  if (appStateFile) writeState(appStateFile, { ...readState(appStateFile), handoff: value });
}

/** The bridge's handoff.* (ipc.mjs): the window page drives the last steps. */
const handoffBridge = {
  async status() {
    return handoff ? { state: handoff.receiver.state, link: handoff.link, altLink: handoff.altLink } : { state: "closed" };
  },
  async take() {
    if (!handoff) return { state: "closed" };
    const state = handoff.receiver.state;
    if (state !== "ready") return { state };
    return { state: "ready", payload: handoff.receiver.take() };
  },
  async confirmReplace() {
    const { response } = await dialog.showMessageBox({
      type: "question",
      message: "Replace what's in the app with your browser's copy?",
      detail: "The app already has a setup. Your browser's copy will take its place.",
      buttons: ["Replace", "Cancel"],
      defaultId: 0,
      cancelId: 1,
    });
    return response === 0;
  },
  /** @param {any} counts */
  async done(counts) {
    endHandoff();
    const failed = Boolean(counts && counts.failed);
    if (!failed) recordHandoff("done");
    // Counts only: what was copied never reaches the log.
    log(`handoff: ${failed ? "the window could not save the copy" : `done (${JSON.stringify(counts || {})})`}`);
    await openTarget(DASHBOARD_URL);
    await dialog.showMessageBox({
      type: failed ? "warning" : "info",
      message: failed ? "Your setup could not be copied" : "Your setup is in the app",
      detail: failed ? "Your browser copy is unchanged. Choose File > Copy Setup from My Browser… to try again." : handoffSummary(counts || {}),
      buttons: ["OK"],
    });
    return { ok: true };
  },
  async cancel() {
    endHandoff();
    log("handoff: cancelled");
    await openTarget(DASHBOARD_URL);
    return { ok: true };
  },
};

/**
 * First windowed launch of an upgraded install (spec 3.8.1). New installs
 * never see it; "Decide later" leaves File > Copy Setup from My Browser….
 */
async function offerHandoff() {
  const { response } = await dialog.showMessageBox({
    type: "question",
    message: "Bring your JobBored setup into the app?",
    detail:
      "Until now JobBored ran in your browser, and your sheet connection, resume, writing samples and settings are saved there. " +
      "The app can copy them over. Nothing leaves this Mac. Your browser copy stays as it is.",
    buttons: ["Copy from my browser", "Start fresh", "Decide later"],
    defaultId: 0,
    cancelId: 2,
  });
  if (response === 1) recordHandoff("declined");
  else if (response === 2) recordHandoff("later");
  else await startHandoff();
}

// ---- normal run --------------------------------------------------------------

async function runApp() {
  const home = app.getPath("home");
  appHome = home;
  logs = createLogSink(join(home, ".jobbored", "logs"));
  log(`JobBored ${app.getVersion()} starting (${app.isPackaged ? "packaged" : "unpackaged"})`);
  logDebuggingCleanup();

  if (app.isPackaged) app.setAsDefaultProtocolClient("jobbored");
  else log("unpackaged run: not registering jobbored:// (the packaged app's Info.plist does)");

  const stateFile = join(home, ".jobbored", "desktop", "app-state.json");
  appStateFile = stateFile;
  // An upgraded install already has this file; a new one gets it below.
  const stateExistedBefore = existsSync(stateFile);
  // Before the first-run offers: moving to /Applications relaunches, and the
  // relaunch must still know this was a new install.
  if (!stateExistedBefore) recordHandoffForNewInstall(stateFile);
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
  const childEnv = childBaseEnv(process.env, tmp);
  // Same rule as runtime-env's JOBBORED_DASHBOARD_CONFIG_PATH, so the dashboard reads it.
  const jobBoredHome = childEnv.JOBBORED_HOME && childEnv.JOBBORED_HOME.startsWith("/") ? childEnv.JOBBORED_HOME : join(home, ".jobbored");
  handoffPendingFile = join(jobBoredHome, "desktop", PENDING_FILE_NAME);
  // A pending handoff never outlives the launch that made it.
  clearPendingHandoff(handoffPendingFile);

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
    desktopWindow: true,
    autopilotToken,
    launchKey,
    ports: DEFAULT_PORTS,
    runtimeEnv: await loadRuntimeEnv(appRoot),
    baseEnv: childEnv,
    onChange: onSupervisorChange,
    onOutput: (service, chunk) => logs?.child(service, chunk),
    log,
  });
  googleClientId = await loadGoogleClientId(home);
  googleBridge = createGoogleBridge(home);
  registerIpc({
    ipcMain,
    appOrigin,
    getWindow: () => mainWindow,
    getTrust: () => mainTrust,
    info: () => bridgeInfo(desktopBuild),
    openInBrowser,
    google: googleBridge,
    handoff: handoffBridge,
    log,
  });

  /* A login-item start (or a relaunch that asked to stay hidden) keeps the
     window hidden with the Dock icon present (S-11); everything else shows
     "Starting JobBored…" at once. */
  const relaunchHidden = readState(stateFile).relaunchHidden === true;
  if (relaunchHidden) writeState(stateFile, { ...readState(stateFile), relaunchHidden: false });
  const quietStart = openedAtLogin() || relaunchHidden;
  openMainWindow({ show: !quietStart });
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
  /* The nightly run (W1-S5): asks only this app's own API, only when the
     owner turned nightly work on. It never wakes the Mac. Not in smoke runs. */
  autopilotTimer = createAutopilotTimer({
    fetch: globalThis.fetch,
    power: powerMonitor,
    apiState: () => supervisor?.snapshot().api,
    apiPort: DEFAULT_PORTS.api,
    /* W1-S6: the weekday search goes only to this app's own worker, with a token minted fresh from
       the window's own sign-in store (W3-F). It resolves to the token or null; only the reason is logged. */
    workerState: () => supervisor?.snapshot().worker,
    workerPort: DEFAULT_PORTS.worker,
    mintGoogleAccessToken: () => (googleBridge ? mintGoogleAccessToken(googleBridge, { log }) : Promise.resolve(null)),
    token: autopilotToken,
    onRunFinished: (finished) => {
      const notice = runFinishedNotice(finished);
      app.setBadgeCount(notice.badge);
      if (!Notification.isSupported()) return;
      // Held so the click handler outlives garbage collection.
      runNotification = new Notification({ title: notice.title, body: notice.body });
      runNotification.on("click", () => showWindow("request"));
      runNotification.show();
    },
    log,
  });
  autopilotTimer.start();
  /* Startup loads exactly one target: a deep link that arrived meanwhile,
     else the dashboard. A quiet start loads it too, hidden, so a later Dock
     click shows a ready page. A blocker is named either way: JobBored
     cannot do its work. */
  const plan = startupPlan({ pendingTarget, showRequested, openedAtLogin: quietStart, relaunchHidden: false });
  pendingTarget = null;
  showRequested = false;
  startupSettled = true;
  if (plan.show) showWindow();
  await openTarget(plan.target).catch((err) => log(`open failed: ${err.message}`));
  if (!quietStart && shouldOfferHandoff({ smoke, stateExistedBefore, handoff: readState(stateFile).handoff })) {
    await offerHandoff().catch((err) => log(`handoff offer failed: ${err.message}`));
  }
}

/**
 * A new install has nothing in a browser to bring over: mark it so the
 * offer never appears on a later launch (File > Copy Setup still works).
 * @param {string} stateFile
 */
function recordHandoffForNewInstall(stateFile) {
  const state = readState(stateFile);
  if (state.handoff === undefined) writeState(stateFile, { ...state, handoff: "new" });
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

/**
 * The real app window, hidden: same preferences, locks, document trust and
 * bridge as a normal run, in an in-memory profile. Never shown.
 *
 * Hold mode with a debugging port (the release check's RC-9) leaves it on
 * its starting page: the driver connects, installs its network fence, then
 * navigates it, so the dashboard never loads unfenced. Every other smoke run
 * loads the dashboard at once and checks it.
 * @param {{ dashboard: number }} ports
 * @param {string} build
 * @param {{ defer: boolean }} options
 */
async function smokeWindowCheck(ports, build, { defer }) {
  /** @type {import("./app-config.mjs").WindowCheck} */
  const check = { loaded: false, origin: null, title: null, view: null, bridge: "undefined", roleWorkflowEnabled: null };
  const trust = createDocumentTrust({ appOrigin, verify: dashboardIsOurs, onRefused: () => log("smoke window: a page did not prove it is this launch's dashboard") });
  const win = createMainWindow({
    BrowserWindow,
    appOrigin,
    bounds: null,
    smoke: true,
    isPackaged: app.isPackaged,
    info: bridgeInfo(build),
    preloadPath: PRELOAD,
    // A smoke run opens nothing on the owner's screen.
    openExternal: () => log("smoke: an external link was not opened"),
    log,
    trust,
  });
  mainWindow = win;
  mainTrust = trust;
  registerIpc({
    ipcMain,
    appOrigin,
    getWindow: () => mainWindow,
    getTrust: () => mainTrust,
    info: () => bridgeInfo(build),
    openInBrowser: () => {},
    google: createGoogleBridge(/** @type {string} */ (smokeHome)),
    log,
  });
  if (defer) {
    await win.loadFile(STARTING_PAGE).catch((/** @type {Error} */ err) => log(`smoke window: starting page failed: ${err.message}`));
    return { ...check, deferred: true, page: "starting" };
  }
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let timer;
  try {
    await Promise.race([
      win.loadURL(`http://127.0.0.1:${ports.dashboard}/`),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error("the dashboard did not finish loading within 30 s")), 30_000);
      }),
    ]);
    check.loaded = true;
    Object.assign(check, await probeSmokeWindow(win));
  } catch (err) {
    log(`smoke window: ${/** @type {Error} */ (err).message}`);
  } finally {
    clearTimeout(timer);
  }
  return check;
}

/**
 * What the smoke window shows: origin, view, bridge. The view attribute is
 * set by the page's own scripts after load, so it is polled briefly.
 * @param {BrowserWindow} win
 */
async function probeSmokeWindow(win) {
  /** @type {Record<string, unknown>} */
  let seen = {};
  for (let i = 0; i < 25; i += 1) {
    seen = await win.webContents.executeJavaScript(WINDOW_PROBE, true);
    if (seen.view) break;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  return seen;
}

/** The deferred smoke window after the hold: what it shows now. */
async function finalWindowCheck() {
  const win = mainWindow;
  if (!win || win.isDestroyed() || !win.webContents.getURL().startsWith("http")) return { loaded: false, deferred: true };
  try {
    return { loaded: true, deferred: true, ...(await probeSmokeWindow(win)) };
  } catch (err) {
    log(`smoke window: ${/** @type {Error} */ (err).message}`);
    return { loaded: false, deferred: true };
  }
}

async function runSmoke() {
  if (dockDecision({ smoke: true }) === "hide") app.dock?.hide();
  const started = Date.now();
  /** @type {Record<string, unknown>} */
  const result = { ok: false, packaged: app.isPackaged, version: app.getVersion() };
  const home = /** @type {string} */ (smokeHome);
  googleClientId = await loadGoogleClientId(home);
  logs = createLogSink(join(home, ".jobbored", "logs"));
  logDebuggingCleanup();
  /** @type {Record<string, string>} */
  const tails = { dashboard: "", api: "", worker: "" };
  try {
    const ports = resolveSmokePorts(process.env);
    result.ports = ports;
    appOrigin = `http://127.0.0.1:${ports.dashboard}`;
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
      desktopWindow: true,
      autopilotToken,
      launchKey,
      ports,
      runtimeEnv: await loadRuntimeEnv(appRoot),
      // Hold or not, the children get the same base env; runtime-env adds the
      // origin allowance for a dashboard on a non-default port (W3-S1, C-11).
      baseEnv: childBaseEnv(process.env, tmp),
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
    if (ping && ping.desktopWindow !== true) verdict.failures.push("ping does not say the app shows its own window (desktopWindow)");
    // RC-9's driver fences the window before its first load (Sol W4-B4 leftover).
    const deferWindow = deferWindowLoad(hold);
    const windowCheck = snap.dashboard.state === "running" ? await smokeWindowCheck(ports, supervisor.desktopBuild, { defer: deferWindow }) : null;
    result.window = windowCheck ?? { loaded: false };
    if (!deferWindow) verdict.failures.push(...evaluateWindow(/** @type {any} */ (result.window), appOrigin));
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
            window: result.window,
            ...(hold.artifactsDir ? { artifactsDir: hold.artifactsDir } : {}),
            ...(hold.cdpPort ? { cdpPort: hold.cdpPort } : {}),
          }),
        );
        smokeHoldGate.start();
        const endedBy = await smokeHoldGate.ended;
        result.held = true;
        result.holdEndedBy = endedBy;
        verdict.failures.push(...holdFailures(supervisor.snapshot(), endedBy, hold.seconds));
        if (deferWindow) {
          // What the driver left in the window: the dashboard, on the app origin, with the bridge.
          result.window = await finalWindowCheck();
          verdict.failures.push(...evaluateWindow(/** @type {any} */ (result.window), appOrigin));
        }
        verdict.ok = verdict.failures.length === 0;
      }
    }
    result.failures = verdict.failures;
    mainWindow?.destroy();
    mainWindow = null;
    await supervisor.stop();
    const freed = await Promise.all(Object.values(ports).map(isPortFree));
    result.portsFreed = freed.every(Boolean);
    result.ok = verdict.ok && result.portsFreed;
  } catch (err) {
    result.error = /** @type {Error} */ (err).message;
    mainWindow?.destroy();
    await supervisor?.stop().catch(() => {});
  }
  result.seconds = Math.round((Date.now() - started) / 100) / 10;
  if (!result.ok) result.logs = tails;
  process.stdout.write(`JOBBORED_DESKTOP_SMOKE_RESULT ${JSON.stringify(result)}\n`);
  rmSync(home, { recursive: true, force: true });
  app.exit(result.ok ? 0 : 1);
}

// ---- lifecycle -------------------------------------------------------------------

/* JobBored keeps running with its window closed: it has overnight work,
   and the Dock icon brings the window back (launch-policy.mjs). */
app.on("window-all-closed", () => {});

/* Every webContents, including any created later, gets the same locks: no
   child windows, no <webview>, no navigation off the app origin. */
app.on("web-contents-created", (_event, contents) => {
  lockContents(contents, { appOrigin, openExternal: smoke ? () => {} : openExternal, log });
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
  endHandoff();
  log("quitting: stopping the services this app started");
  updater?.stop();
  autopilotTimer?.stop();
  supervisor.stop().finally(() => app.exit(0));
});

app.whenReady().then(() => (lockLost ? undefined : smoke ? runSmoke() : runApp())).catch((err) => {
  log(`fatal: ${err && err.stack ? err.stack : err}`);
  if (smoke) {
    process.stdout.write(`JOBBORED_DESKTOP_SMOKE_RESULT ${JSON.stringify({ ok: false, error: String(err && err.message) })}\n`);
    app.exit(1);
  }
});
