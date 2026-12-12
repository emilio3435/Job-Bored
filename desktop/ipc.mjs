/**
 * The main-process side of the bridge (W3-S2, spec 3.5.3 "IPC").
 *
 * Every channel answers only the window's own main frame on the app origin
 * (Electron's security guide: validate the sender by origin, not by URL).
 * Anything else gets { ok: false, reason: "forbidden" } and nothing runs.
 *
 * Channels, all fixed: the bridge never forwards a channel name or a URL
 * from the page.
 */

export const CHANNELS = Object.freeze({
  info: "jb:info",
  openInBrowser: "jb:open-in-browser",
});

export const FORBIDDEN = Object.freeze({ ok: false, reason: "forbidden" });

/**
 * The sender is the window's own top frame, showing the app origin. The
 * webContents is compared by identity (stable per window); the frame by
 * being top-level, since frame wrappers are not guaranteed to be the same
 * object across calls.
 * @param {{ sender?: unknown, senderFrame?: { origin?: string, parent?: unknown } | null } | null | undefined} event
 * @param {unknown} webContents the window's webContents, or null
 * @param {string} appOrigin
 */
export function senderIsApp(event, webContents, appOrigin) {
  const frame = event && event.senderFrame;
  return Boolean(
    frame && webContents && event.sender === webContents && frame.parent == null && frame.origin === appOrigin,
  );
}

/**
 * @param {object} deps
 * @param {{ handle: Function, on: Function, removeHandler?: Function, removeAllListeners?: Function }} deps.ipcMain
 * @param {string} deps.appOrigin
 * @param {() => ({ webContents: unknown } | null)} deps.getWindow
 * @param {() => Record<string, unknown>} deps.info what the page may read about the app
 * @param {() => Promise<unknown> | unknown} deps.openInBrowser opens the dashboard constant in the browser
 * @param {(line: string) => void} [deps.log]
 */
export function registerIpc({ ipcMain, appOrigin, getWindow, info, openInBrowser, log = () => {} }) {
  /** @param {any} event */
  const trusted = (event) => {
    const win = getWindow();
    const ok = senderIsApp(event, win ? win.webContents : null, appOrigin);
    if (!ok) log("bridge call refused: not the app window's own page");
    return ok;
  };

  // Fallback for a preload that could not read its launch argument.
  ipcMain.on(CHANNELS.info, (/** @type {any} */ event) => {
    event.returnValue = trusted(event) ? info() : null;
  });

  ipcMain.handle(CHANNELS.openInBrowser, async (/** @type {any} */ event) => {
    if (!trusted(event)) return FORBIDDEN;
    await openInBrowser();
    return { ok: true };
  });
}
