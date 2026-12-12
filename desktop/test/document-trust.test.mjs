// Sol autopilot-w3-train-B1: the window's Google and setup bridge answers
// only a document the app has proven came from the dashboard child this
// launch started, checked again on every navigation (same-origin ones
// included), and the IPC handlers check the calling frame's URL each time.
import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { CHANNELS, FORBIDDEN, registerIpc } from "../ipc.mjs";
import { DASHBOARD_URL, BROWSER_DASHBOARD_URL } from "../protocol.mjs";

const DESKTOP = join(dirname(fileURLToPath(import.meta.url)), "..");
const APP = "http://127.0.0.1:8080";

/** The bridge's Google side: hands out a token to whoever main lets through. */
function fakeGoogle() {
  let tokens = 0;
  return {
    get tokens() {
      return tokens;
    },
    status: async () => ({ configured: true, signedIn: true }),
    getAccessToken: async () => {
      tokens += 1;
      return { ok: true, accessToken: "ya29.sheets-token", expiresIn: 3600, scope: "" };
    },
    cancelSignIn: async () => {},
    signOut: async () => ({ ok: true }),
    chooseClientFile: async () => ({ ok: false, reason: "cancelled" }),
  };
}

function bridgeWorld({ verify }) {
  /** @type {Record<string, any>} */
  const handlers = {};
  const ipcMain = { handle: (ch, fn) => void (handlers[ch] = fn), on: (ch, fn) => void (handlers[ch] = fn) };
  const contents = Object.assign(new EventEmitter(), {});
  const google = fakeGoogle();
  let trust = null;
  return { handlers, ipcMain, contents, google, setTrust: (t) => (trust = t), getTrust: () => trust, verify };
}

/** A call from the window's top frame showing `url`. */
const callFrom = (contents, url) => ({ sender: contents, senderFrame: { origin: new URL(url).origin, url, parent: null } });

test("Sol B1: a document whose dashboard was never proven gets no Sheets token, even on the app origin", async () => {
  const { createDocumentTrust } = await import("../document-trust.mjs");
  const w = bridgeWorld({ verify: async () => false });
  const trust = createDocumentTrust({ appOrigin: APP, verify: w.verify });
  registerIpc({ ipcMain: w.ipcMain, appOrigin: APP, getWindow: () => ({ webContents: w.contents }), getTrust: () => trust, info: () => ({}), openInBrowser: () => {}, google: w.google });
  // A foreign listener answered on the app origin: the window shows it, the proof fails.
  trust.navigationStarted(`${APP}/`);
  const answer = await w.handlers[CHANNELS.googleToken](callFrom(w.contents, `${APP}/`), { interactive: false });
  assert.deepEqual(answer, FORBIDDEN);
  assert.equal(w.google.tokens, 0, "no access token left main");
});

test("Sol B1: every navigation is proven again, same-origin ones too; the bridge waits for the proof and a stale document is refused", async () => {
  const { createDocumentTrust } = await import("../document-trust.mjs");
  let proven = true;
  let verifications = 0;
  const w = bridgeWorld({});
  const trust = createDocumentTrust({
    appOrigin: APP,
    verify: async () => {
      verifications += 1;
      await new Promise((r) => setTimeout(r, 5));
      return proven;
    },
  });
  registerIpc({ ipcMain: w.ipcMain, appOrigin: APP, getWindow: () => ({ webContents: w.contents }), getTrust: () => trust, info: () => ({}), openInBrowser: () => {}, google: w.google });
  trust.navigationStarted(`${APP}/`);
  // A call made while the proof is in flight waits for it instead of failing.
  const first = await w.handlers[CHANNELS.googleToken](callFrom(w.contents, `${APP}/`), {});
  assert.equal(first.ok, true);
  // A same-origin navigation (a link click, a reload): proven again before the bridge answers.
  proven = false;
  trust.navigationStarted(`${APP}/?beat=google`);
  assert.deepEqual(await w.handlers[CHANNELS.googleToken](callFrom(w.contents, `${APP}/?beat=google`), {}), FORBIDDEN);
  assert.equal(verifications, 2, "the same-origin navigation was checked, not waved through");
  // Back to a proven document; a call from the document that was replaced is refused.
  proven = true;
  trust.navigationStarted(`${APP}/`);
  const pending = w.handlers[CHANNELS.googleToken](callFrom(w.contents, `${APP}/`), {});
  trust.navigationStarted(`${APP}/#later`.replace("#later", "?x=1"));
  assert.deepEqual(await pending, FORBIDDEN, "a call from a document that navigated away mid-proof is refused");
  // The calling frame's URL decides, not its reported origin alone.
  await new Promise((r) => setTimeout(r, 20));
  const lying = { sender: w.contents, senderFrame: { origin: APP, url: "http://localhost:8080/", parent: null } };
  assert.deepEqual(await w.handlers[CHANNELS.googleToken](lying, {}), FORBIDDEN);
  // A page that is not the dashboard (the starting page, another site) is never trusted.
  trust.navigationStarted("file:///Applications/JobBored.app/starting.html");
  assert.deepEqual(await w.handlers[CHANNELS.googleToken](callFrom(w.contents, `${APP}/`), {}), FORBIDDEN);
});

test("Sol B1: the window loads the dashboard by its literal IPv4 address, the same one the app probes", () => {
  assert.equal(DASHBOARD_URL, "http://127.0.0.1:8080/", "never a name that can resolve to another listener");
  assert.equal(BROWSER_DASHBOARD_URL, "http://localhost:8080/", "the owner's browser keeps its own storage origin");
  const main = readFileSync(join(DESKTOP, "main.mjs"), "utf8");
  assert.doesNotMatch(main, /loadURL\(`http:\/\/localhost/, "the smoke window loads 127.0.0.1 too");
  assert.match(main, /appOrigin = `http:\/\/127\.0\.0\.1:\$\{ports\.dashboard\}`/);
  // The last check before a load is the launch proof, not the public build id.
  assert.match(main, /supervisor\.proveOwn\("dashboard"\)/);
  assert.doesNotMatch(main, /pingIsOurs\(/);
});
