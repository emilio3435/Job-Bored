// W3-S4 (spec 3.8, defect W3-3, Sol F13): the one-time receiver for the
// setup copied from the browser. Real loopback sockets on ports the system
// picks; no Electron.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, statSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import {
  HANDOFF_MAX_BYTES,
  allowedHandoffOrigins,
  clearPendingHandoff,
  codeHash,
  handoffSummary,
  helloProof,
  newHandoffCode,
  shapePayload,
  shouldOfferHandoff,
  startHandoffReceiver,
  writePendingHandoff,
} from "../handoff.mjs";
import { CHANNELS, FORBIDDEN, cleanHandoffCounts, registerIpc } from "../ipc.mjs";
import { buildMenuTemplate } from "../app-menu.mjs";
import { readPendingHandoff } from "../../scripts/lib/desktop-handoff-pending.mjs";

const DESKTOP = join(dirname(fileURLToPath(import.meta.url)), "..");
const PAGE = "http://localhost:8080";
const CODE = "abcdefghijklmnopqrstuv";
const BODY = { code: CODE, localStorage: { command_center_config_overrides: "{\"sheetId\":\"s\"}" }, indexedDB: { resumeVersions: [{ id: "__primary__" }] }, skipped: 0 };

/** @param {Partial<Parameters<typeof startHandoffReceiver>[0]>} [over] */
async function receiver(over = {}) {
  const lines = /** @type {string[]} */ ([]);
  const r = await startHandoffReceiver({ code: CODE, origins: allowedHandoffOrigins(8080), log: (l) => lines.push(l), ...over });
  return { r, lines, url: `http://127.0.0.1:${r.port}` };
}

/** @param {string} url @param {{ origin?: string, code?: string, body?: string, method?: string }} [o] */
function post(url, { origin = PAGE, code = CODE, body = JSON.stringify(BODY), method = "POST" } = {}) {
  /** @type {Record<string, string>} */
  const headers = { "content-type": "application/json", "x-jobbored-handoff-code": code };
  if (origin) headers.origin = origin;
  return fetch(`${url}/handoff`, { method, headers, body: method === "POST" ? body : undefined });
}

test("a valid POST is delivered once by take(), then gone; the receiver closes", async () => {
  const { r, url, lines } = await receiver();
  assert.equal(r.state, "waiting");
  assert.equal(r.take(), null, "nothing before a POST");
  const res = await post(url);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("access-control-allow-origin"), PAGE);
  assert.equal(r.state, "ready");
  const got = r.take();
  assert.deepEqual(got, { localStorage: BODY.localStorage, indexedDB: BODY.indexedDB, skipped: 0 });
  assert.equal(r.take(), null, "delivered once");
  assert.equal(r.state, "taken");
  await new Promise((resolve) => setTimeout(resolve, 20));
  await assert.rejects(post(url), "the listener closed after its one POST");
  assert.ok(lines.every((l) => !l.includes("sheetId") && !l.includes(CODE)), "only counts and reasons are logged");
  r.close();
});

test("wrong code, wrong Origin, no Origin, a second POST, an oversize body and a POST after expiry are all refused", async () => {
  {
    const { r, url } = await receiver();
    assert.equal((await post(url, { code: "zzzzzzzzzzzzzzzzzzzzzz" })).status, 403);
    assert.equal((await post(url, { origin: "https://evil.example" })).status, 403);
    assert.equal((await post(url, { origin: "http://localhost:9999" })).status, 403);
    assert.equal((await post(url, { origin: "" })).status, 403);
    assert.equal(r.state, "waiting");
    assert.equal(r.take(), null);
    assert.equal((await post(url)).status, 200);
    await post(url).then(
      (res) => assert.equal(res.status, 409, "second POST refused if the socket is still up"),
      () => {},
    );
    r.close();
  }
  {
    const { r, url } = await receiver({ maxBytes: 1024 });
    const big = JSON.stringify({ ...BODY, localStorage: { command_center_config_overrides: "x".repeat(4096) } });
    assert.equal((await post(url, { body: big })).status, 413);
    assert.equal(r.take(), null);
    r.close();
  }
  {
    let t = 1_000;
    const { r, url } = await receiver({ now: () => t, ttlMs: 10 });
    t = 2_000;
    assert.equal((await post(url)).status, 410);
    assert.equal(r.state, "expired");
    assert.equal(r.take(), null);
    r.close();
  }
  assert.equal(HANDOFF_MAX_BYTES, 64 * 1024 * 1024);
});

test("Sol B4: the hello answers a fresh nonce with proof of the code, only to the dashboard origin, and never needs the code", async () => {
  const { r, url } = await receiver();
  const nonce = "0123456789abcdef0123456789abcdef";
  const hello = (/** @type {Record<string, string>} */ headers, origin = PAGE) => fetch(`${url}/hello`, { headers: { origin, ...headers } });
  assert.equal((await hello({ "x-jobbored-handoff-nonce": nonce }, "https://evil.example")).status, 403);
  assert.equal((await hello({})).status, 400, "no nonce, no answer");
  assert.equal((await hello({ "x-jobbored-handoff-nonce": "short" })).status, 400);
  const ok = await hello({ "x-jobbored-handoff-nonce": nonce });
  assert.equal(ok.status, 200);
  assert.deepEqual(await ok.json(), { ok: true, app: "jobbored", state: "waiting", proof: helloProof(CODE, nonce) });
  assert.notEqual(helloProof("another-code-entirely-0", nonce), helloProof(CODE, nonce));
  const pre = await fetch(`${url}/handoff`, { method: "OPTIONS", headers: { origin: "http://127.0.0.1:8080" } });
  assert.equal(pre.status, 204);
  assert.equal(pre.headers.get("access-control-allow-origin"), "http://127.0.0.1:8080");
  assert.match(String(pre.headers.get("access-control-allow-headers")), /x-jobbored-handoff-nonce/);
  r.close();
});

test("Sol S3: an upload cut off midway frees the receiver; the retry is accepted, not answered 409 used", async () => {
  const { r, url } = await receiver();
  const { request } = await import("node:http");
  const port = Number(new URL(url).port);
  await new Promise((resolve) => {
    const req = request({ host: "127.0.0.1", port, method: "POST", path: "/handoff", headers: { origin: PAGE, "x-jobbored-handoff-code": CODE, "content-type": "application/json", "content-length": "100000" } });
    req.on("error", () => resolve(undefined));
    req.write("{\"code\":");
    setTimeout(() => {
      req.destroy();
      setTimeout(resolve, 50);
    }, 50);
  });
  try {
    const retry = await post(url);
    assert.equal(retry.status, 200, "the retry is received");
    assert.equal(r.state, "ready");
  } finally {
    r.close();
  }
});

test("the body is reduced to its expected shape; a code in the body must match", () => {
  assert.equal(shapePayload(null, CODE), null);
  assert.equal(shapePayload({ ...BODY, code: "other-other-other-1" }, CODE), null);
  assert.deepEqual(shapePayload({ localStorage: { a: "1", b: 2 }, indexedDB: { s: [1], t: "x" }, skipped: -1, extra: true }, CODE), {
    localStorage: { a: "1" },
    indexedDB: { s: [1] },
    skipped: 0,
  });
});

test("Sol F13: main's pending record holds the port and a hash of the code, never the code; the dashboard reads it until it expires", () => {
  const dir = mkdtempSync(join(tmpdir(), "jb-handoff-"));
  try {
    const file = join(dir, "desktop", "handoff-pending.json");
    const code = newHandoffCode();
    assert.match(code, /^[A-Za-z0-9_-]{22}$/);
    writePendingHandoff(file, { port: 50123, code, expiresAt: 5_000 });
    assert.equal(statSync(file).mode & 0o777, 0o600);
    const text = readFileSync(file, "utf8");
    assert.equal(text.includes(code), false, "the code itself is not written");
    assert.deepEqual(readPendingHandoff(file, 4_000), { port: 50123, codeHash: codeHash(code), expiresAt: 5_000 });
    assert.equal(readPendingHandoff(file, 5_000), null, "expired");
    clearPendingHandoff(file);
    assert.equal(existsSync(file), false);
    assert.equal(readPendingHandoff(file), null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the closing sentence names what was copied and what was skipped", () => {
  assert.equal(handoffSummary({ settings: 3, resumes: 1, samples: 4, drafts: 12 }), "Copied your settings, 1 resume, 4 writing samples and 12 drafts.");
  assert.equal(handoffSummary({ settings: 1 }), "Copied your settings.");
  assert.equal(handoffSummary({ resumes: 2, skipped: 1 }), "Copied 2 resumes. 1 item could not be copied and was left in your browser.");
  assert.equal(handoffSummary({}), "Nothing was copied.");
});

test("the offer appears once, for an upgraded install only, never in a smoke run", () => {
  assert.equal(shouldOfferHandoff({ smoke: false, stateExistedBefore: true, handoff: undefined }), true);
  assert.equal(shouldOfferHandoff({ smoke: false, stateExistedBefore: false, handoff: undefined }), false, "new install");
  for (const v of ["new", "later", "done", "declined"]) assert.equal(shouldOfferHandoff({ smoke: false, stateExistedBefore: true, handoff: v }), false);
  assert.equal(shouldOfferHandoff({ smoke: true, stateExistedBefore: true, handoff: undefined }), false);
});

test("IPC: handoff channels answer only the app window and pass counts only", async () => {
  /** @type {Record<string, Function>} */
  const handlers = {};
  const ipcMain = { handle: (/** @type {string} */ ch, /** @type {any} */ fn) => { handlers[ch] = fn; }, on: (/** @type {string} */ ch, /** @type {any} */ fn) => { handlers[ch] = fn; } };
  const contents = {};
  const calls = /** @type {any[]} */ ([]);
  const handoff = {
    status: async () => ({ state: "waiting" }),
    take: async () => ({ state: "ready", payload: { localStorage: {} } }),
    confirmReplace: async () => true,
    done: async (/** @type {any} */ c) => { calls.push(c); return { ok: true }; },
    cancel: async () => ({ ok: true }),
  };
  const WINDOW = "http://127.0.0.1:8080";
  const proven = { allows: async () => true, allowsNow: () => true };
  registerIpc({ ipcMain, appOrigin: WINDOW, getWindow: () => ({ webContents: contents }), getTrust: () => proven, info: () => ({}), openInBrowser: () => {}, handoff });
  for (const ch of [CHANNELS.handoffStatus, CHANNELS.handoffTake, CHANNELS.handoffConfirmReplace, CHANNELS.handoffDone, CHANNELS.handoffCancel]) {
    assert.equal(typeof handlers[ch], "function", ch);
  }
  const evil = { sender: contents, senderFrame: { origin: "https://evil.test", url: "https://evil.test/", parent: null } };
  const good = { sender: contents, senderFrame: { origin: WINDOW, url: `${WINDOW}/desktop-handoff.html?mode=wait`, parent: null } };
  assert.deepEqual(await handlers[CHANNELS.handoffTake](evil), FORBIDDEN);
  assert.equal(await handlers[CHANNELS.handoffConfirmReplace](evil), false);
  assert.deepEqual(await handlers[CHANNELS.handoffTake](good), { state: "ready", payload: { localStorage: {} } });
  await handlers[CHANNELS.handoffDone](good, { settings: 2, resumes: 1, note: "resume text", drafts: -1, failed: "yes" });
  assert.deepEqual(calls, [{ settings: 2, resumes: 1 }]);
  assert.deepEqual(cleanHandoffCounts({ failed: true, skipped: 3 }), { skipped: 3, failed: true });
});

test("preload: handoff.* exists only with the capability, and passes no channel or URL", async () => {
  const run = (/** @type {any} */ capabilities) => {
    /** @type {Record<string, any>} */
    const exposed = {};
    const invoked = /** @type {any[]} */ ([]);
    const info = { appOrigin: PAGE, version: "0.2.0", build: "b", platform: "mac", googleClientId: null, capabilities };
    const ctx = vm.createContext({
      require: () => ({
        contextBridge: { exposeInMainWorld: (/** @type {string} */ n, /** @type {any} */ api) => { exposed[n] = api; } },
        ipcRenderer: { invoke: async (/** @type {string} */ ch, /** @type {any} */ arg) => { invoked.push([ch, arg]); return null; }, sendSync: () => null },
      }),
      process: { argv: [`--jb-info=${Buffer.from(JSON.stringify(info)).toString("base64")}`] },
      location: { origin: PAGE },
      atob,
      TextDecoder,
      Uint8Array,
    });
    vm.runInContext(readFileSync(join(DESKTOP, "preload.cjs"), "utf8"), ctx);
    return { bridge: exposed.jobboredDesktop, invoked };
  };
  assert.equal(run({ googleSignIn: false, handoff: false }).bridge.handoff, undefined);
  const { bridge, invoked } = run({ googleSignIn: false, handoff: true });
  assert.deepEqual(Object.keys(bridge.handoff).sort(), ["cancel", "confirmReplace", "done", "status", "take"]);
  await bridge.handoff.take("jb:info");
  await bridge.handoff.done({ settings: 1 });
  assert.deepEqual(invoked, [["jb:handoff-take", undefined], ["jb:handoff-done", { settings: 1 }]]);
});

test("menu: File > Copy Setup from My Browser… calls the action", () => {
  let copied = 0;
  const actions = { checkForUpdates() {}, installUpdate() {}, setOpenAtLogin() {}, reload() {}, showLogs() {}, openInBrowser() {}, restartServices() {}, copySetupFromBrowser: () => { copied += 1; } };
  const template = buildMenuTemplate({ isPackaged: true, openAtLogin: false, update: { label: "Check for Updates…", enabled: true, ready: false }, actions });
  const file = template.find((m) => m.label === "File");
  const item = file.submenu.find((/** @type {any} */ i) => i.label === "Copy Setup from My Browser…");
  assert.ok(item);
  item.click();
  assert.equal(copied, 1);
});

test("main wires the handoff: pending file next to the served config, offer once, bridge capability, nothing copied is logged", () => {
  const main = readFileSync(join(DESKTOP, "main.mjs"), "utf8");
  assert.match(main, /capabilities: \{ googleSignIn: true, handoff: !smoke \}/);
  assert.match(main, /writePendingHandoff\(handoffPendingFile, \{ port: receiver\.port, code, expiresAt: receiver\.expiresAt \}\)/);
  assert.match(main, /handoffPendingFile = join\(jobBoredHome, "desktop", PENDING_FILE_NAME\)/);
  assert.match(main, /handoff: handoffBridge,/);
  assert.match(main, /"Bring your JobBored setup into the app\?"/);
  assert.match(main, /\["Copy from my browser", "Start fresh", "Decide later"\]/);
  assert.match(main, /"Replace what's in the app with your browser's copy\?"/);
  assert.doesNotMatch(main, /log\([^)]*payload/, "the payload never reaches a log line");
  const start = main.slice(main.indexOf("async function startHandoff()"), main.indexOf("function endHandoff()"));
  assert.ok(start.indexOf("writePendingHandoff(") < start.indexOf("openExternal(link)"), "the pending record exists before the link opens");
});
