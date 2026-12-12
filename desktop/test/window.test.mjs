// W3-S2 (spec 3.5.3): the window's locks and its bridge, with Electron
// replaced by fakes. The security settings are the same in smoke and
// normal runs, so the release check exercises the shipped configuration.
import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { CHANNELS, FORBIDDEN, registerIpc, senderIsApp } from "../ipc.mjs";
import { createExternalOpener, createMainWindow, lockContents, lockSession, windowPreferences } from "../window.mjs";

const DESKTOP = join(dirname(fileURLToPath(import.meta.url)), "..");
const APP = "http://localhost:8080";
const INFO = { appOrigin: APP, version: "0.2.0", build: "0.2.0+abc", platform: "mac", googleClientId: null, capabilities: { googleSignIn: false, handoff: false } };

function fakeContents() {
  const contents = Object.assign(new EventEmitter(), {
    /** @type {any} */ openHandler: null,
    loaded: /** @type {string[]} */ ([]),
    setWindowOpenHandler(/** @type {any} */ fn) {
      this.openHandler = fn;
    },
    async loadURL(/** @type {string} */ url) {
      this.loaded.push(url);
    },
  });
  return contents;
}

function navEvent(/** @type {string} */ url, isMainFrame = true) {
  return { url, isMainFrame, prevented: false, preventDefault() { this.prevented = true; } };
}

test("preferences: isolation and sandbox on, no Node, no webview, devtools only unpackaged", () => {
  for (const smoke of [false, true]) {
    const p = windowPreferences({ preloadPath: "/x/preload.cjs", isPackaged: true, smoke, info: INFO });
    assert.equal(p.contextIsolation, true);
    assert.equal(p.sandbox, true);
    assert.equal(p.nodeIntegration, false);
    assert.equal(p.nodeIntegrationInSubFrames, false);
    assert.equal(p.webSecurity, true);
    assert.equal(p.webviewTag, false);
    assert.equal(p.allowRunningInsecureContent, false);
    assert.equal(p.devTools, false);
    assert.equal(p.preload, "/x/preload.cjs");
  }
  assert.equal(windowPreferences({ preloadPath: "/p", isPackaged: false, smoke: false, info: INFO }).devTools, true);
  assert.equal(windowPreferences({ preloadPath: "/p", isPackaged: true, smoke: true, info: INFO }).partition, "smoke", "smoke keeps nothing on disk");
  assert.equal(windowPreferences({ preloadPath: "/p", isPackaged: true, smoke: false, info: INFO }).partition, undefined);
  const arg = windowPreferences({ preloadPath: "/p", isPackaged: true, smoke: false, info: INFO }).additionalArguments[0];
  assert.deepEqual(JSON.parse(Buffer.from(arg.slice("--jb-info=".length), "base64").toString("utf8")), INFO);
});

test("navigation: the app stays, the web goes to the browser, the rest is blocked", () => {
  const contents = fakeContents();
  const opened = /** @type {string[]} */ ([]);
  const logs = /** @type {string[]} */ ([]);
  lockContents(contents, { appOrigin: APP, openExternal: (u) => opened.push(u), log: (l) => logs.push(l) });
  const app = navEvent(`${APP}/#role/1`);
  contents.emit("will-navigate", app);
  assert.equal(app.prevented, false);
  const web = navEvent("https://jobs.example.com/posting/1");
  contents.emit("will-navigate", web);
  assert.equal(web.prevented, true);
  assert.deepEqual(opened, ["https://jobs.example.com/posting/1"]);
  const file = navEvent("file:///Users/someone/secret.txt");
  contents.emit("will-navigate", file);
  assert.equal(file.prevented, true);
  assert.equal(opened.length, 1);
  assert.ok(logs.some((l) => l.includes("file:")) && !logs.some((l) => l.includes("secret")), "logs name the scheme only");
  const redirect = navEvent("https://evil.test/");
  contents.emit("will-redirect", redirect);
  assert.equal(redirect.prevented, true);
});

test("new windows are always denied: external to the browser, app links stay in the window", () => {
  const contents = fakeContents();
  const opened = /** @type {string[]} */ ([]);
  lockContents(contents, { appOrigin: APP, openExternal: (u) => opened.push(u), log: () => {} });
  assert.deepEqual(contents.openHandler({ url: "https://example.com/" }), { action: "deny" });
  assert.deepEqual(contents.openHandler({ url: `${APP}/?beat=google` }), { action: "deny" });
  assert.deepEqual(contents.openHandler({ url: "javascript:alert(1)" }), { action: "deny" });
  assert.deepEqual(opened, ["https://example.com/"]);
  assert.deepEqual(contents.loaded, [`${APP}/?beat=google`]);
});

test("locking twice is a no-op, so one link never opens two tabs", () => {
  const contents = fakeContents();
  const opened = /** @type {string[]} */ ([]);
  const deps = { appOrigin: APP, openExternal: (/** @type {string} */ u) => opened.push(u), log: () => {} };
  lockContents(contents, deps);
  lockContents(contents, deps);
  contents.emit("will-navigate", navEvent("https://example.com/"));
  assert.equal(opened.length, 1);
});

test("<webview> is refused", () => {
  const contents = fakeContents();
  lockContents(contents, { appOrigin: APP, openExternal: () => {}, log: () => {} });
  const ev = navEvent("");
  contents.emit("will-attach-webview", ev);
  assert.equal(ev.prevented, true);
});

function fakeSession() {
  const session = Object.assign(new EventEmitter(), {
    /** @type {any} */ request: null,
    /** @type {any} */ check: null,
    /** @type {any} */ filter: null,
    /** @type {any} */ before: null,
    setPermissionRequestHandler(/** @type {any} */ fn) { session.request = fn; },
    setPermissionCheckHandler(/** @type {any} */ fn) { session.check = fn; },
    webRequest: {
      onBeforeRequest(/** @type {any} */ filter, /** @type {any} */ fn) {
        session.filter = filter;
        session.before = fn;
      },
    },
  });
  return session;
}

test("permissions: only clipboard writes from the app origin; Google's embedded sign-in script never loads", () => {
  const session = fakeSession();
  lockSession(session, { appOrigin: APP, log: () => {} });
  /** @type {boolean[]} */
  const answers = [];
  session.request(null, "clipboard-sanitized-write", (/** @type {boolean} */ ok) => answers.push(ok), { requestingUrl: `${APP}/` });
  session.request(null, "media", (/** @type {boolean} */ ok) => answers.push(ok), { requestingUrl: `${APP}/` });
  session.request(null, "clipboard-sanitized-write", (/** @type {boolean} */ ok) => answers.push(ok), { requestingUrl: "https://evil.test/" });
  session.request(null, "notifications", (/** @type {boolean} */ ok) => answers.push(ok), { requestingUrl: `${APP}/` });
  assert.deepEqual(answers, [true, false, false, false]);
  assert.equal(session.check(null, "clipboard-sanitized-write", APP), true);
  assert.equal(session.check(null, "geolocation", APP), false);
  assert.deepEqual(session.filter.urls, ["https://accounts.google.com/gsi/*"]);
  /** @type {any} */
  let verdict = null;
  session.before({ url: "https://accounts.google.com/gsi/client" }, (/** @type {any} */ r) => { verdict = r; });
  assert.deepEqual(verdict, { cancel: true });
});

test("createMainWindow: one hidden window, titled JobBored, locked, at least 960 x 600", () => {
  /** @type {any[]} */
  const made = [];
  class FakeWindow {
    constructor(/** @type {any} */ opts) {
      this.opts = opts;
      this.webContents = Object.assign(fakeContents(), { session: fakeSession() });
      made.push(this);
    }
  }
  const win = createMainWindow({
    BrowserWindow: FakeWindow, appOrigin: APP, bounds: null, smoke: true, isPackaged: true, info: INFO,
    preloadPath: "/p/preload.cjs", openExternal: () => {}, log: () => {},
  });
  assert.equal(made.length, 1);
  assert.equal(win.opts.show, false, "created hidden; the caller shows it (never in smoke)");
  assert.equal(win.opts.title, "JobBored");
  assert.equal(win.opts.minWidth, 960);
  assert.equal(win.opts.minHeight, 600);
  assert.equal(win.opts.width, 1280);
  assert.equal(win.opts.webPreferences.sandbox, true);
  assert.equal(typeof win.webContents.openHandler, "function", "navigation locks are on");
});

test("the external opener refuses blocked schemes and floods", async () => {
  const opened = /** @type {string[]} */ ([]);
  const open = createExternalOpener({ openExternal: async (u) => void opened.push(u) }, APP, () => {});
  open("file:///etc/hosts");
  open("javascript:alert(1)");
  for (let i = 0; i < 8; i += 1) open(`https://example.com/${i}`);
  assert.equal(opened.length, 5);
  assert.ok(opened.every((u) => u.startsWith("https://example.com/")));
});

test("IPC answers only the window's own top frame on the app origin", async () => {
  const contents = {};
  const at = (/** @type {string} */ origin, url = `${origin}/`, parent = /** @type {any} */ (null)) => ({ origin, url, parent });
  assert.equal(senderIsApp({ sender: contents, senderFrame: at(APP) }, contents, APP), true);
  assert.equal(senderIsApp({ sender: contents, senderFrame: at("https://evil.test") }, contents, APP), false);
  assert.equal(senderIsApp({ sender: contents, senderFrame: at(APP, `${APP}/`, {}) }, contents, APP), false, "a subframe");
  assert.equal(senderIsApp({ sender: {}, senderFrame: at(APP) }, contents, APP), false, "another webContents");
  assert.equal(senderIsApp({ sender: contents, senderFrame: null }, contents, APP), false);
  assert.equal(senderIsApp({ sender: contents, senderFrame: at(APP, "http://127.0.0.1:8080/") }, contents, APP), false, "the frame's URL must be on the app origin too");

  /** @type {Record<string, any>} */
  const handlers = {};
  const ipcMain = {
    handle: (/** @type {string} */ ch, /** @type {any} */ fn) => { handlers[ch] = fn; },
    on: (/** @type {string} */ ch, /** @type {any} */ fn) => { handlers[ch] = fn; },
  };
  let opens = 0;
  const proven = { allows: async () => true, allowsNow: () => true };
  registerIpc({ ipcMain, appOrigin: APP, getWindow: () => ({ webContents: contents }), getTrust: () => proven, info: () => INFO, openInBrowser: () => { opens += 1; } });
  assert.deepEqual(Object.keys(handlers).sort(), [CHANNELS.info, CHANNELS.openInBrowser].sort(), "two fixed channels, nothing else");
  assert.deepEqual(await handlers[CHANNELS.openInBrowser]({ sender: contents, senderFrame: at("https://evil.test") }), FORBIDDEN);
  assert.equal(opens, 0);
  assert.deepEqual(await handlers[CHANNELS.openInBrowser]({ sender: contents, senderFrame: at(APP) }), { ok: true });
  assert.equal(opens, 1);
  const ev = /** @type {any} */ ({ sender: contents, senderFrame: { origin: "file://", url: "file:///x/starting.html", parent: null } });
  handlers[CHANNELS.info](ev);
  assert.equal(ev.returnValue, null);
});

/** Runs preload.cjs in a sandbox-like context and returns what it exposed. */
function runPreload(/** @type {string} */ origin, /** @type {any} */ info = INFO) {
  /** @type {Record<string, any>} */
  const exposed = {};
  const invoked = /** @type {string[]} */ ([]);
  const electron = {
    contextBridge: { exposeInMainWorld: (/** @type {string} */ name, /** @type {any} */ api) => { exposed[name] = api; } },
    ipcRenderer: {
      invoke: async (/** @type {string} */ ch) => { invoked.push(ch); return { ok: true }; },
      sendSync: () => null,
    },
  };
  const arg = `--jb-info=${Buffer.from(JSON.stringify(info), "utf8").toString("base64")}`;
  const ctx = vm.createContext({
    require: (/** @type {string} */ name) => {
      if (name !== "electron") throw new Error(`preload must not require ${name}`);
      return electron;
    },
    process: { argv: ["electron", arg] },
    location: { origin },
    atob,
    TextDecoder,
    Uint8Array,
  });
  ctx.globalThis = ctx;
  vm.runInContext(readFileSync(join(DESKTOP, "preload.cjs"), "utf8"), ctx);
  return { exposed, invoked };
}

test("the bridge: window.jobboredDesktop on the app origin only, with no openExternal or setBadgeCount", async () => {
  const { exposed, invoked } = runPreload(APP);
  const bridge = exposed.jobboredDesktop;
  assert.ok(bridge, "present on the app origin");
  assert.deepEqual(Object.keys(bridge).sort(), ["info", "openInBrowser"]);
  assert.equal(bridge.openExternal, undefined);
  assert.equal(bridge.setBadgeCount, undefined);
  assert.deepEqual(JSON.parse(JSON.stringify(bridge.info)), {
    version: "0.2.0", build: "0.2.0+abc", platform: "mac", googleClientId: null, capabilities: { googleSignIn: false, handoff: false },
  });
  await bridge.openInBrowser("https://ignored.example/");
  assert.deepEqual(invoked, ["jb:open-in-browser"], "the page cannot pass a URL through");
  assert.equal(runPreload("file://").exposed.jobboredDesktop, undefined, "not on the starting page");
  assert.equal(runPreload("https://evil.test").exposed.jobboredDesktop, undefined);
});

test("packaging: the preload and starting page ship; the starting page runs no script", () => {
  const yml = readFileSync(join(DESKTOP, "electron-builder.yml"), "utf8");
  assert.match(yml, /^\s*- "\*\.cjs"\s*$/m);
  assert.match(yml, /^\s*- starting\.html\s*$/m);
  const html = readFileSync(join(DESKTOP, "starting.html"), "utf8");
  assert.match(html, /Starting JobBored…/);
  assert.match(html, /default-src 'none'/);
  assert.equal(/<script|<a\s|href=/i.test(html), false);
});

test("packaging: with the file-protocol fuse off, the starting page ships unpacked and the window loads it from there", () => {
  /* Chromium's file:// loader cannot read inside app.asar once
     grantFileProtocolExtraPrivileges is off: the packaged window got
     ERR_FILE_NOT_FOUND and sat on chrome-error:// (wave 5 packaged RC-9). */
  const yml = readFileSync(join(DESKTOP, "electron-builder.yml"), "utf8");
  assert.match(yml, /^\s*grantFileProtocolExtraPrivileges:\s*false\s*$/m);
  assert.match(yml, /^asarUnpack:\s*\n\s*- starting\.html\s*$/m);
  const main = readFileSync(join(DESKTOP, "main.mjs"), "utf8");
  assert.ok(main.includes('const STARTING_PAGE = join(DESKTOP_DIR.replace(/app\\.asar$/, "app.asar.unpacked"), "starting.html");'));
});

test("W3-S3: with googleSignIn the bridge gains google.*, which passes only two booleans and never a URL or token", async () => {
  const info = { ...INFO, googleClientId: "123-desktop.apps.googleusercontent.com", capabilities: { googleSignIn: true, handoff: false } };
  const { exposed, invoked } = runPreload(APP, info);
  const bridge = exposed.jobboredDesktop;
  assert.deepEqual(Object.keys(bridge).sort(), ["google", "info", "openInBrowser"]);
  assert.equal(bridge.info.googleClientId, "123-desktop.apps.googleusercontent.com");
  assert.equal(bridge.info.capabilities.googleSignIn, true);
  assert.deepEqual(Object.keys(bridge.google).sort(), ["cancelSignIn", "chooseClientFile", "getAccessToken", "signOut", "status"]);
  await bridge.google.status();
  await bridge.google.getAccessToken({ interactive: true, forceConsent: "yes", redirect: "https://evil.test" });
  await bridge.google.cancelSignIn("x");
  await bridge.google.signOut();
  await bridge.google.chooseClientFile("/etc/passwd");
  assert.deepEqual(invoked, ["jb:google-status", "jb:google-token", "jb:google-cancel", "jb:google-sign-out", "jb:google-choose-client"]);
  // Without the capability there is no google object at all.
  assert.equal(runPreload(APP).exposed.jobboredDesktop.google, undefined);
});

test("W3-S3: a smoke window cancels every Google address, so the sample token never leaves the Mac", () => {
  const smokeSession = fakeSession();
  lockSession(smokeSession, { appOrigin: APP, log: () => {}, smoke: true });
  assert.ok(smokeSession.filter.urls.includes("https://*.googleapis.com/*"));
  assert.ok(smokeSession.filter.urls.includes("https://accounts.google.com/*"));
  const normal = fakeSession();
  lockSession(normal, { appOrigin: APP, log: () => {} });
  assert.deepEqual(normal.filter.urls, ["https://accounts.google.com/gsi/*"], "the owner's window still reaches Google");
});

// ---- Sol S1, S2, and B1's per-navigation hook ------------------------------------

test("Sol S1: a subframe may show only the app's pages; it never opens the browser", () => {
  const contents = fakeContents();
  const opened = /** @type {string[]} */ ([]);
  const logs = /** @type {string[]} */ ([]);
  lockContents(contents, { appOrigin: APP, openExternal: (u) => opened.push(u), log: (l) => logs.push(l) });
  const frame = (/** @type {string} */ url, isMainFrame = false) => ({ url, isMainFrame, prevented: false, preventDefault() { this.prevented = true; } });
  const sub = frame("https://evil.test/phish");
  contents.emit("will-frame-navigate", sub);
  assert.equal(sub.prevented, true);
  const file = frame("file:///etc/passwd");
  contents.emit("will-frame-navigate", file);
  assert.equal(file.prevented, true);
  const own = frame(`${APP}/desktop-handoff.html`);
  contents.emit("will-frame-navigate", own);
  assert.equal(own.prevented, false, "the app's own page may load in a frame");
  const top = frame("https://example.com/", true);
  contents.emit("will-frame-navigate", top);
  assert.equal(top.prevented, false, "main-frame navigation is will-navigate's job");
  assert.deepEqual(opened, [], "a frame never opens the system browser");
  assert.ok(logs.every((l) => !l.includes("evil.test") && !l.includes("passwd")), "only the scheme is logged");
});

test("Sol S2: page warnings reach the log without addresses, emails or token-like text; an open failure logs a reason code", async () => {
  const { redactPageText } = await import("../window.mjs");
  const line = redactPageText("GET https://sheets.googleapis.com/v4/spreadsheets/1AbC?access_token=ya29.A0AfB_byC1234567890abcdefghij failed for owner@example.com");
  assert.doesNotMatch(line, /googleapis|ya29|owner@example\.com|1AbC/);
  assert.match(line, /\[address\]/);
  assert.ok(redactPageText("x".repeat(2000)).length <= 300);
  const logs = /** @type {string[]} */ ([]);
  const open = createExternalOpener(
    { openExternal: async () => Promise.reject(Object.assign(new Error("Failed to open https://x.test/?code=SECRET-CODE"), { code: "ENOENT" })) },
    APP,
    (l) => logs.push(l),
  );
  open("https://x.test/?code=SECRET-CODE");
  await new Promise((r) => setTimeout(r, 5));
  assert.deepEqual(logs, ["could not open a https: link (ENOENT)"]);
  // The window's console sink uses the same redaction.
  const src = readFileSync(join(DESKTOP, "window.mjs"), "utf8");
  assert.match(src, /log\(`page \$\{details\.level\}: \$\{redactPageText\(details\.message\)\}`\)/);
});

test("Sol B1: the window tells its document trust about every main-frame document it starts loading, and nothing else", () => {
  const made = /** @type {any[]} */ ([]);
  class FakeWindow {
    constructor(/** @type {any} */ opts) {
      this.opts = opts;
      this.webContents = Object.assign(fakeContents(), {
        session: { setPermissionRequestHandler() {}, setPermissionCheckHandler() {}, webRequest: { onBeforeRequest() {} }, on() {} },
      });
      made.push(this);
    }
  }
  const started = /** @type {string[]} */ ([]);
  const win = createMainWindow({
    BrowserWindow: FakeWindow, appOrigin: APP, bounds: null, smoke: false, isPackaged: true, info: INFO,
    preloadPath: "/p/preload.cjs", openExternal: () => {}, log: () => {}, trust: { navigationStarted: (/** @type {string} */ u) => void started.push(u) },
  });
  win.webContents.emit("did-start-navigation", { url: `${APP}/`, isMainFrame: true, isSameDocument: false });
  win.webContents.emit("did-start-navigation", { url: `${APP}/?beat=google`, isMainFrame: true, isSameDocument: false });
  win.webContents.emit("did-start-navigation", { url: `${APP}/#role/1`, isMainFrame: true, isSameDocument: true });
  win.webContents.emit("did-start-navigation", { url: "https://frame.test/", isMainFrame: false, isSameDocument: false });
  assert.deepEqual(started, [`${APP}/`, `${APP}/?beat=google`], "same-origin navigations count; in-page changes and subframes do not");
});
