/**
 * The one app window and its locks (W3-S2, spec 3.5.1 and 3.5.3).
 *
 * The window shows the app's own dashboard as its top-level document (the
 * page refuses to be framed). Navigation stays on the app origin; any
 * other web or mail link opens in the system browser; everything else is
 * blocked. No child windows, no <webview>, no permissions beyond copying to
 * the clipboard, and Google's embedded sign-in script never loads (sign-in
 * runs in the system browser through the bridge, google-auth.mjs).
 *
 * The security settings are identical in smoke and normal runs: the release
 * check is only meaningful if it exercises the shipped configuration.
 * Electron is injected so this file has no top-level Electron import.
 */

import { classifyUrl, createRateLimit, schemeOf } from "./nav-policy.mjs";
import { DEFAULT_SIZE, MIN_SIZE } from "./window-state.mjs";

export const GOOGLE_SIGN_IN_SCRIPT_URLS = Object.freeze(["https://accounts.google.com/gsi/*"]);
/* A smoke window is signed in with a sample token (google-auth.mjs, PLAN
   4.4). It must never carry that token to Google: every Google address is
   cancelled in the smoke profile. */
export const SMOKE_BLOCKED_GOOGLE_URLS = Object.freeze([
  "https://accounts.google.com/*",
  "https://*.googleapis.com/*",
  "https://*.google.com/*",
]);
const ALLOWED_PERMISSIONS = new Set(["clipboard-sanitized-write"]);

/**
 * webPreferences for the app window. Exported so a test can pin them.
 * @param {{ preloadPath: string, isPackaged: boolean, smoke: boolean, info: Record<string, unknown> }} input
 */
export function windowPreferences({ preloadPath, isPackaged, smoke, info }) {
  return {
    contextIsolation: true,
    sandbox: true,
    nodeIntegration: false,
    nodeIntegrationInSubFrames: false,
    webSecurity: true,
    webviewTag: false,
    allowRunningInsecureContent: false,
    spellcheck: true,
    preload: preloadPath,
    devTools: !isPackaged,
    // An in-memory profile: a check run leaves nothing behind.
    ...(smoke ? { partition: "smoke" } : {}),
    additionalArguments: [`--jb-info=${Buffer.from(JSON.stringify(info), "utf8").toString("base64")}`],
  };
}

/** Contents already locked: app.on("web-contents-created") and createMainWindow both lock, once. */
const locked = new WeakSet();

/**
 * Rules every webContents gets, the app window's and any created later.
 * Locking twice is a no-op, so one external link never opens two tabs.
 * @param {any} contents Electron.WebContents
 * @param {{ appOrigin: string, openExternal: (url: string) => void, log: (line: string) => void }} deps
 */
export function lockContents(contents, { appOrigin, openExternal, log }) {
  if (locked.has(contents)) return;
  locked.add(contents);
  /** @param {any} event @param {string} url */
  const guard = (event, url) => {
    const kind = classifyUrl(url, appOrigin);
    if (kind === "app") return;
    event.preventDefault();
    if (kind === "external") openExternal(url);
    else log(`blocked a navigation to a ${schemeOf(url)} address`);
  };
  contents.on("will-navigate", (/** @type {any} */ details) => guard(details, details.url));
  contents.on("will-redirect", (/** @type {any} */ details) => {
    if (details.isMainFrame) guard(details, details.url);
  });
  contents.setWindowOpenHandler((/** @type {{ url: string }} */ { url }) => {
    const kind = classifyUrl(url, appOrigin);
    if (kind === "external") openExternal(url);
    // A same-origin "new tab" stays in this window: there are no child windows.
    else if (kind === "app") void Promise.resolve(contents.loadURL(url)).catch((/** @type {Error} */ err) => log(`load failed: ${err.message}`));
    else if (kind === "block") log(`blocked a new window for a ${schemeOf(url)} address`);
    return { action: "deny" };
  });
  contents.on("will-attach-webview", (/** @type {any} */ event) => {
    event.preventDefault();
    log("blocked a <webview>");
  });
}

/**
 * The window session's permission and request rules.
 * @param {any} session Electron.Session
 * @param {{ appOrigin: string, log: (line: string) => void, smoke?: boolean }} deps
 */
export function lockSession(session, { appOrigin, log, smoke = false }) {
  /** @param {string} permission @param {string} origin */
  const allowed = (permission, origin) => ALLOWED_PERMISSIONS.has(permission) && origin === appOrigin;
  session.setPermissionRequestHandler(
    (/** @type {any} */ contents, /** @type {string} */ permission, /** @type {(ok: boolean) => void} */ callback, /** @type {any} */ details) => {
      const origin = originOf(details && (details.requestingUrl || details.securityOrigin));
      const ok = allowed(permission, origin);
      if (!ok) log(`denied the ${permission} permission`);
      callback(ok);
    },
  );
  session.setPermissionCheckHandler(
    (/** @type {any} */ contents, /** @type {string} */ permission, /** @type {string} */ requestingOrigin) =>
      allowed(permission, originOf(requestingOrigin)),
  );
  session.webRequest.onBeforeRequest(
    { urls: smoke ? [...GOOGLE_SIGN_IN_SCRIPT_URLS, ...SMOKE_BLOCKED_GOOGLE_URLS] : [...GOOGLE_SIGN_IN_SCRIPT_URLS] },
    (/** @type {any} */ _details, /** @type {(r: { cancel: boolean }) => void} */ callback) => callback({ cancel: true }),
  );
  session.on("will-download", (/** @type {any} */ _event, /** @type {any} */ item) => {
    // The file name only: the URL of a blob or a posting may carry data.
    log(`download: ${String(item.getFilename ? item.getFilename() : "").slice(0, 200)}`);
  });
}

/** @param {unknown} raw */
function originOf(raw) {
  try {
    return new URL(String(raw || "")).origin;
  } catch {
    return "";
  }
}

/**
 * @param {object} input
 * @param {any} input.BrowserWindow
 * @param {string} input.appOrigin
 * @param {{ x: number, y: number, width: number, height: number } | null} input.bounds
 * @param {boolean} input.smoke
 * @param {boolean} input.isPackaged
 * @param {Record<string, unknown>} input.info what the bridge tells the page
 * @param {string} input.preloadPath
 * @param {(url: string) => void} input.openExternal rate-limited system-browser open
 * @param {(line: string) => void} input.log
 * @returns {any} Electron.BrowserWindow, created hidden; the caller decides when it shows
 */
export function createMainWindow({ BrowserWindow, appOrigin, bounds, smoke, isPackaged, info, preloadPath, openExternal, log }) {
  const win = new BrowserWindow({
    ...(bounds || DEFAULT_SIZE),
    minWidth: MIN_SIZE.width,
    minHeight: MIN_SIZE.height,
    title: "JobBored",
    show: false,
    webPreferences: windowPreferences({ preloadPath, isPackaged, smoke, info }),
  });
  lockContents(win.webContents, { appOrigin, openExternal, log });
  lockSession(win.webContents.session, { appOrigin, log, smoke });
  win.webContents.on("console-message", (/** @type {any} */ details) => {
    if (details.level !== "warning" && details.level !== "error") return;
    log(`page ${details.level}: ${String(details.message || "").slice(0, 500)}`);
  });
  return win;
}

/**
 * The one way the app opens a browser tab: allowed schemes only, at most
 * five per ten seconds.
 * @param {{ openExternal: (url: string) => Promise<void> }} shell
 * @param {string} appOrigin
 * @param {(line: string) => void} log
 */
export function createExternalOpener(shell, appOrigin, log) {
  const limit = createRateLimit({ max: 5, windowMs: 10_000 });
  return (/** @type {string} */ url) => {
    const kind = classifyUrl(url, appOrigin);
    // The dashboard itself may be opened in the browser (Help menu, sign-in interim).
    if (kind === "block") return;
    if (!limit.tryTake()) {
      log("too many links opened at once; ignored one");
      return;
    }
    void shell.openExternal(url).catch((err) => log(`could not open a ${schemeOf(url)} link: ${err.message}`));
  };
}
