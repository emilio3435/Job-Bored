// W3-S2 (spec 3.5.6): the application menu keeps Copy and Paste working and
// never offers developer tools in the shipped app.
import { test } from "node:test";
import assert from "node:assert/strict";
import { buildMenuTemplate } from "../app-menu.mjs";

const calls = /** @type {string[]} */ ([]);
const actions = {
  checkForUpdates: () => calls.push("check"),
  installUpdate: () => calls.push("install"),
  setOpenAtLogin: (/** @type {boolean} */ on) => calls.push(`login:${on}`),
  reload: () => calls.push("reload"),
  showLogs: () => calls.push("logs"),
  openInBrowser: () => calls.push("browser"),
  restartServices: () => calls.push("restart"),
};
const idle = { label: "Check for Updates…", enabled: true, ready: false };

/** @param {any[]} items @returns {any[]} */
function flatten(items) {
  return items.flatMap((i) => [i, ...(Array.isArray(i.submenu) ? flatten(i.submenu) : [])]);
}

test("the packaged menu has no developer tools", () => {
  const items = flatten(buildMenuTemplate({ isPackaged: true, openAtLogin: false, update: idle, actions }));
  assert.equal(items.some((i) => /devtools/i.test(String(i.role || ""))), false);
  const dev = flatten(buildMenuTemplate({ isPackaged: false, openAtLogin: false, update: idle, actions }));
  assert.equal(dev.some((i) => i.role === "toggleDevTools"), true, "an unpackaged run keeps them");
});

test("Edit carries the standard roles so text fields copy and paste", () => {
  const roles = flatten(buildMenuTemplate({ isPackaged: true, openAtLogin: false, update: idle, actions })).map((i) => i.role);
  for (const role of ["undo", "redo", "cut", "copy", "paste", "selectAll", "close", "quit", "hide"]) assert.ok(roles.includes(role), role);
});

test("Reload goes through the app (the own-dashboard check), not the role", () => {
  const items = flatten(buildMenuTemplate({ isPackaged: true, openAtLogin: false, update: idle, actions }));
  const reload = items.find((i) => i.label === "Reload");
  assert.equal(reload.role, undefined);
  assert.equal(reload.accelerator, "CmdOrCtrl+R");
  reload.click();
  assert.equal(calls.at(-1), "reload");
});

test("Help opens logs, the browser copy and a service restart; Start at Login is a checkbox", () => {
  const items = flatten(buildMenuTemplate({ isPackaged: true, openAtLogin: true, update: idle, actions }));
  for (const [label, call] of [["Show Logs", "logs"], ["Open JobBored in My Browser", "browser"], ["Restart JobBored's Services", "restart"]]) {
    items.find((i) => i.label === label).click();
    assert.equal(calls.at(-1), call);
  }
  const login = items.find((i) => i.label === "Start at Login");
  assert.equal(login.type, "checkbox");
  assert.equal(login.checked, true);
  login.click({ checked: false });
  assert.equal(calls.at(-1), "login:false");
});

test("a ready update offers the restart", () => {
  const items = flatten(buildMenuTemplate({ isPackaged: true, openAtLogin: false, update: { label: "Restart to Update (0.2.0)", enabled: true, ready: true }, actions }));
  items.find((i) => i.label === "Restart to Update (0.2.0)").click();
  assert.equal(calls.at(-1), "install");
});
