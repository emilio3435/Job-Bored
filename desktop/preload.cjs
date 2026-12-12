/**
 * The bridge the dashboard sees in the app window: window.jobboredDesktop
 * (W3-S2, spec 3.5.4, PLAN 4.3).
 *
 * CommonJS on purpose: a sandboxed preload cannot be an ES module, and
 * desktop/package.json sets "type": "module", so this file needs .cjs.
 *
 * Present only on the app's own origin. Its presence is how the page knows
 * it runs inside the app. It exposes no openExternal (links go through the
 * window's navigation rule) and no setBadgeCount (main sets the Dock badge).
 * google.* (W3-S3) exists only when capabilities.googleSignIn is true; it
 * hands the page an access token and reason codes, never the refresh token
 * or the client secret. handoff.* (W3-S4) exists only when
 * capabilities.handoff is true.
 */

const { contextBridge, ipcRenderer } = require("electron");

const INFO_ARG = "--jb-info=";

function readInfo() {
  try {
    const arg = (process.argv || []).find((a) => typeof a === "string" && a.startsWith(INFO_ARG));
    if (arg) {
      // base64 of UTF-8 JSON: a source build's fingerprint names its folder.
      const bytes = Uint8Array.from(atob(arg.slice(INFO_ARG.length)), (c) => c.charCodeAt(0));
      return JSON.parse(new TextDecoder().decode(bytes));
    }
  } catch (_) {
    /* fall through to the main process */
  }
  try {
    return ipcRenderer.sendSync("jb:info");
  } catch (_) {
    return null;
  }
}

const info = readInfo();

if (info && typeof info.appOrigin === "string" && globalThis.location && location.origin === info.appOrigin) {
  const capabilities = Object.freeze({
    googleSignIn: info.capabilities ? info.capabilities.googleSignIn === true : false,
    handoff: info.capabilities ? info.capabilities.handoff === true : false,
  });
  contextBridge.exposeInMainWorld(
    "jobboredDesktop",
    Object.freeze({
      info: Object.freeze({
        version: String(info.version || ""),
        build: String(info.build || ""),
        platform: "mac",
        googleClientId: typeof info.googleClientId === "string" ? info.googleClientId : null,
        capabilities,
      }),
      /** Opens the dashboard (a constant in main) in the system browser. */
      openInBrowser: () => ipcRenderer.invoke("jb:open-in-browser"),
      ...(capabilities.googleSignIn
        ? {
            google: Object.freeze({
              status: () => ipcRenderer.invoke("jb:google-status"),
              /** @param {{ interactive?: boolean, forceConsent?: boolean }} [request] */
              getAccessToken: (request) =>
                ipcRenderer.invoke("jb:google-token", {
                  interactive: Boolean(request && request.interactive === true),
                  forceConsent: Boolean(request && request.forceConsent === true),
                }),
              cancelSignIn: () => ipcRenderer.invoke("jb:google-cancel"),
              signOut: () => ipcRenderer.invoke("jb:google-sign-out"),
              chooseClientFile: () => ipcRenderer.invoke("jb:google-choose-client"),
            }),
          }
        : {}),
      // W3-S4: the waiting page takes the setup the browser sent, once.
      ...(capabilities.handoff
        ? {
            handoff: Object.freeze({
              status: () => ipcRenderer.invoke("jb:handoff-status"),
              take: () => ipcRenderer.invoke("jb:handoff-take"),
              confirmReplace: () => ipcRenderer.invoke("jb:handoff-confirm-replace"),
              /** @param {Record<string, number | boolean>} counts */
              done: (counts) => ipcRenderer.invoke("jb:handoff-done", counts),
              cancel: () => ipcRenderer.invoke("jb:handoff-cancel"),
            }),
          }
        : {}),
    }),
  );
}
