/**
 * The application menu (W3-S2, spec 3.5.6). The template is pure; main.mjs
 * hands it to Menu.buildFromTemplate. Without an application menu, text
 * fields lose Copy and Paste shortcuts, and Electron's default menu would
 * expose developer tools in the shipped app.
 */

/**
 * @typedef {object} MenuActions
 * @property {() => void} checkForUpdates
 * @property {() => void} installUpdate
 * @property {(on: boolean) => void} setOpenAtLogin
 * @property {() => void} reload runs the own-dashboard check before loading
 * @property {() => void} showLogs
 * @property {() => void} openInBrowser
 * @property {() => void} restartServices
 * @property {() => void} [copySetupFromBrowser] W3-S4; absent, the item is not shown
 */

/**
 * @param {object} input
 * @param {boolean} input.isPackaged
 * @param {boolean} input.openAtLogin
 * @param {{ label: string, enabled: boolean, ready: boolean }} input.update
 * @param {MenuActions} input.actions
 * @returns {any[]} Electron.MenuItemConstructorOptions[]
 */
export function buildMenuTemplate({ isPackaged, openAtLogin, update, actions }) {
  const view = [
    { label: "Reload", accelerator: "CmdOrCtrl+R", click: () => actions.reload() },
    { type: "separator" },
    { role: "resetZoom", label: "Actual Size" },
    { role: "zoomIn" },
    { role: "zoomOut" },
    { type: "separator" },
    { role: "togglefullscreen" },
  ];
  // Developer tools exist only in an unpackaged run (webPreferences.devTools agrees).
  if (!isPackaged) view.push({ type: "separator" }, { role: "toggleDevTools" });
  return [
    {
      label: "JobBored",
      submenu: [
        { role: "about", label: "About JobBored" },
        update.ready
          ? { label: update.label, click: () => actions.installUpdate() }
          : { label: update.label, enabled: update.enabled, click: () => actions.checkForUpdates() },
        { type: "separator" },
        {
          label: "Start at Login",
          type: "checkbox",
          checked: openAtLogin,
          click: (/** @type {{ checked: boolean }} */ item) => actions.setOpenAtLogin(item.checked),
        },
        { type: "separator" },
        { role: "hide", label: "Hide JobBored" },
        { role: "hideOthers" },
        { role: "unhide" },
        { type: "separator" },
        { role: "quit", label: "Quit JobBored" },
      ],
    },
    {
      label: "File",
      submenu: [
        ...(actions.copySetupFromBrowser
          ? [{ label: "Copy Setup from My Browser…", click: () => actions.copySetupFromBrowser?.() }, { type: "separator" }]
          : []),
        { role: "close", label: "Close Window" },
      ],
    },
    {
      label: "Edit",
      submenu: [
        { role: "undo" },
        { role: "redo" },
        { type: "separator" },
        { role: "cut" },
        { role: "copy" },
        { role: "paste" },
        { role: "selectAll" },
      ],
    },
    { label: "View", submenu: view },
    { role: "windowMenu" },
    {
      role: "help",
      submenu: [
        { label: "Show Logs", click: () => actions.showLogs() },
        { label: "Open JobBored in My Browser", click: () => actions.openInBrowser() },
        { label: "Restart JobBored's Services", click: () => actions.restartServices() },
      ],
    },
  ];
}
