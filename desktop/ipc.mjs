/**
 * The main-process side of the bridge (W3-S2, spec 3.5.3 "IPC").
 *
 * Every channel answers only the window's own main frame, showing a page on
 * the app origin (checked on the frame's URL as well as its origin), and
 * only a document the app has proven came from the dashboard this launch
 * started (document-trust.mjs, Sol B1), checked again on every call.
 * Anything else gets { ok: false, reason: "forbidden" } and nothing runs.
 *
 * Channels, all fixed: the bridge never forwards a channel name or a URL
 * from the page.
 */

export const CHANNELS = Object.freeze({
  info: "jb:info",
  openInBrowser: "jb:open-in-browser",
  googleStatus: "jb:google-status",
  googleToken: "jb:google-token",
  googleCancel: "jb:google-cancel",
  googleSignOut: "jb:google-sign-out",
  googleChooseClient: "jb:google-choose-client",
  handoffStatus: "jb:handoff-status",
  handoffTake: "jb:handoff-take",
  handoffConfirmReplace: "jb:handoff-confirm-replace",
  handoffDone: "jb:handoff-done",
  handoffCancel: "jb:handoff-cancel",
});

export const FORBIDDEN = Object.freeze({ ok: false, reason: "forbidden" });

/**
 * The sender is the window's own top frame, showing the app origin. The
 * webContents is compared by identity (stable per window); the frame by
 * being top-level, since frame wrappers are not guaranteed to be the same
 * object across calls.
 * @param {{ sender?: unknown, senderFrame?: { origin?: string, url?: string, parent?: unknown } | null } | null | undefined} event
 * @param {unknown} webContents the window's webContents, or null
 * @param {string} appOrigin
 */
export function senderIsApp(event, webContents, appOrigin) {
  const frame = event && event.senderFrame;
  return Boolean(
    frame &&
      webContents &&
      event.sender === webContents &&
      frame.parent == null &&
      frame.origin === appOrigin &&
      urlOrigin(/** @type {any} */ (frame).url) === appOrigin,
  );
}

/** @param {unknown} raw */
function urlOrigin(raw) {
  try {
    return new URL(String(raw || "")).origin;
  } catch {
    return "";
  }
}

/**
 * What main hands the bridge for sign-in. The refresh token and the client
 * secret never cross: the page gets an access token and reason codes.
 * @typedef {{
 *   status(): Promise<unknown>,
 *   getAccessToken(request: { interactive: boolean, forceConsent: boolean }): Promise<unknown>,
 *   cancelSignIn(): Promise<void>,
 *   signOut(): Promise<unknown>,
 *   chooseClientFile(): Promise<unknown>,
 * }} GoogleBridge
 */

/**
 * What main hands the bridge for the setup copy (W3-S4). The window takes
 * the payload once; done() gets counts only.
 * @typedef {{
 *   status(): Promise<unknown>,
 *   take(): Promise<unknown>,
 *   confirmReplace(): Promise<boolean>,
 *   done(counts: Record<string, number | boolean>): Promise<unknown>,
 *   cancel(): Promise<unknown>,
 * }} HandoffBridge
 */

/**
 * Only small non-negative integers (and the failed flag) cross from the
 * page into main's log and dialog.
 * @param {unknown} raw
 */
export function cleanHandoffCounts(raw) {
  /** @type {Record<string, number | boolean>} */
  const out = {};
  if (!raw || typeof raw !== "object") return out;
  const src = /** @type {Record<string, unknown>} */ (raw);
  for (const k of ["settings", "resumes", "samples", "drafts", "skipped"]) {
    const v = src[k];
    if (Number.isInteger(v) && /** @type {number} */ (v) >= 0 && /** @type {number} */ (v) < 1e6) out[k] = /** @type {number} */ (v);
  }
  if (src.failed === true) out.failed = true;
  return out;
}

/**
 * @param {object} deps
 * @param {{ handle: Function, on: Function, removeHandler?: Function, removeAllListeners?: Function }} deps.ipcMain
 * @param {string} deps.appOrigin
 * @param {() => ({ webContents: unknown } | null)} deps.getWindow
 * @param {() => ({ allows(url: unknown): Promise<boolean>, allowsNow(url: unknown): boolean } | null)} deps.getTrust
 *   the window's document trust (document-trust.mjs); none means nothing is trusted
 * @param {() => Record<string, unknown>} deps.info what the page may read about the app
 * @param {() => Promise<unknown> | unknown} deps.openInBrowser opens the dashboard constant in the browser
 * @param {GoogleBridge} [deps.google] sign-in (W3-S3); absent, its channels are not registered
 * @param {HandoffBridge} [deps.handoff] setup copy (W3-S4); absent, its channels are not registered
 * @param {(line: string) => void} [deps.log]
 */
export function registerIpc({ ipcMain, appOrigin, getWindow, getTrust, info, openInBrowser, google, handoff, log = () => {} }) {
  /** @param {any} event */
  const trusted = async (event) => {
    const win = getWindow();
    const trust = typeof getTrust === "function" ? getTrust() : null;
    const ok =
      senderIsApp(event, win ? win.webContents : null, appOrigin) && Boolean(trust) && (await /** @type {any} */ (trust).allows(event.senderFrame.url));
    if (!ok) log("bridge call refused: not a page the app has proven is its own dashboard");
    return ok;
  };

  // Fallback for a preload that could not read its launch argument.
  ipcMain.on(CHANNELS.info, (/** @type {any} */ event) => {
    const win = getWindow();
    const trust = typeof getTrust === "function" ? getTrust() : null;
    const ok = senderIsApp(event, win ? win.webContents : null, appOrigin) && Boolean(trust && trust.allowsNow(event.senderFrame.url));
    event.returnValue = ok ? info() : null;
  });

  ipcMain.handle(CHANNELS.openInBrowser, async (/** @type {any} */ event) => {
    if (!(await trusted(event))) return FORBIDDEN;
    await openInBrowser();
    return { ok: true };
  });

  if (handoff) {
    ipcMain.handle(CHANNELS.handoffStatus, async (/** @type {any} */ event) => ((await trusted(event)) ? handoff.status() : FORBIDDEN));
    ipcMain.handle(CHANNELS.handoffTake, async (/** @type {any} */ event) => ((await trusted(event)) ? handoff.take() : FORBIDDEN));
    ipcMain.handle(CHANNELS.handoffConfirmReplace, async (/** @type {any} */ event) =>
      (await trusted(event)) ? handoff.confirmReplace() : false,
    );
    ipcMain.handle(CHANNELS.handoffDone, async (/** @type {any} */ event, /** @type {unknown} */ counts) =>
      (await trusted(event)) ? handoff.done(cleanHandoffCounts(counts)) : FORBIDDEN,
    );
    ipcMain.handle(CHANNELS.handoffCancel, async (/** @type {any} */ event) => ((await trusted(event)) ? handoff.cancel() : FORBIDDEN));
  }

  if (!google) return;
  ipcMain.handle(CHANNELS.googleStatus, async (/** @type {any} */ event) => ((await trusted(event)) ? google.status() : FORBIDDEN));
  ipcMain.handle(CHANNELS.googleToken, async (/** @type {any} */ event, /** @type {any} */ request) => {
    if (!(await trusted(event))) return FORBIDDEN;
    // Only two booleans are read from the page; nothing else it sends is used.
    return google.getAccessToken({
      interactive: Boolean(request && request.interactive === true),
      forceConsent: Boolean(request && request.forceConsent === true),
    });
  });
  ipcMain.handle(CHANNELS.googleCancel, async (/** @type {any} */ event) => {
    if (!(await trusted(event))) return FORBIDDEN;
    await google.cancelSignIn();
    return { ok: true };
  });
  ipcMain.handle(CHANNELS.googleSignOut, async (/** @type {any} */ event) => ((await trusted(event)) ? google.signOut() : FORBIDDEN));
  ipcMain.handle(CHANNELS.googleChooseClient, async (/** @type {any} */ event) =>
    (await trusted(event)) ? google.chooseClientFile() : FORBIDDEN,
  );
}
