/**
 * The nightly search's Google token source (wave 4 integration): main.mjs
 * hands the autopilot timer W3-F's mintGoogleAccessToken over the same
 * sign-in the window uses, and the token it mints reaches only the worker's
 * POST /runs body, never a log line.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { TOKEN_HEADER, createAutopilotTimer } from "../autopilot-timer.mjs";
import { mintGoogleAccessToken } from "../google-auth.mjs";

const DESKTOP = join(dirname(fileURLToPath(import.meta.url)), "..");
/** A sample Google access token; real ones never reach a test. */
const GOOGLE = "ya29.sample-token-for-the-wiring-test";
const AUTOPILOT = "tok_wiring_test_abcdefghijklmnopqrstuvwxyz";
const API_PORT = 19551;
const WORKER_PORT = 19552;

test("main.mjs gives the timer the real mintGoogleAccessToken over the window's own sign-in", () => {
  const main = readFileSync(join(DESKTOP, "main.mjs"), "utf8");
  const imports = main.slice(0, main.indexOf('} from "./google-auth.mjs";'));
  assert.match(imports.slice(imports.lastIndexOf("import {")), /\bmintGoogleAccessToken,/, "imported from google-auth.mjs");
  const runApp = main.slice(main.indexOf("async function runApp("));
  assert.match(runApp, /googleBridge = createGoogleBridge\(home\);/);
  assert.match(runApp, /google: googleBridge,/, "the window and the timer share one sign-in");
  const wiring = runApp.slice(runApp.indexOf("createAutopilotTimer({"), runApp.indexOf("autopilotTimer.start();"));
  assert.match(wiring, /mintGoogleAccessToken: \(\) => \(googleBridge \? mintGoogleAccessToken\(googleBridge, \{ log \}\) : Promise\.resolve\(null\)\),/);
  assert.doesNotMatch(wiring, /mintGoogleAccessToken: async \(\) => null/, "the placeholder is gone");
  assert.ok(runApp.indexOf("googleBridge = createGoogleBridge(home);") < runApp.indexOf("createAutopilotTimer({"), "the sign-in exists before the timer");
});

/** @param {{ answer: any }} google */
function nightWorld(google) {
  /** @type {{ url: string, init: any }[]} */
  const requests = [];
  /** @type {string[]} */
  const logs = [];
  let created = false;
  const json = (/** @type {any} */ body, status = 200) => new Response(JSON.stringify(body), { status });
  const fetchImpl = async (/** @type {string} */ url, /** @type {any} */ init = {}) => {
    requests.push({ url, init });
    const u = new URL(url);
    if (Number(u.port) === WORKER_PORT) {
      if (u.pathname === "/runs" && init.method === "POST") return json({ runId: "nightly-1", state: "running", reused: false });
      return json({ runId: "nightly-1", state: "done", found: 1, written: 1, message: "Added 1 new role to Pipeline." });
    }
    if (u.pathname === "/api/workflow/autopilot/settings") return json({ settings: { nightly: true, hour: 2 }, sheetId: "sheet-wiring" });
    if (u.pathname === "/api/workflow/autopilot/runs" && init.method === "POST") {
      const body = JSON.parse(init.body);
      created = true;
      return json({ run: { id: body.slotKey, state: "running", ready: 0, needsYou: 0, documentsReady: 0, message: "Working." } }, 201);
    }
    if (u.pathname.startsWith("/api/workflow/autopilot/runs/")) {
      return created ? json({ run: { id: "x", state: "running", ready: 0, needsYou: 0, documentsReady: 0, message: "Working." }, roles: [], events: [] }) : json({ error: "missing" }, 404);
    }
    return json({ error: "unexpected" }, 404);
  };
  /** @type {any[]} */
  const asked = [];
  const backend = {
    async getAccessToken(/** @type {any} */ options) {
      asked.push(options);
      return google.answer;
    },
  };
  const log = (/** @type {string} */ line) => logs.push(line);
  const timer = createAutopilotTimer({
    now: () => new Date("2026-12-15T03:00:00"), // a Tuesday morning, after the hour
    fetch: /** @type {any} */ (fetchImpl),
    setInterval: () => 0,
    clearInterval: () => {},
    wait: async () => {},
    apiState: () => ({ own: true, state: "running", port: API_PORT }),
    workerState: () => ({ own: true, state: "running", port: WORKER_PORT }),
    // The same expression main.mjs passes, over a fake sign-in backend.
    mintGoogleAccessToken: () => mintGoogleAccessToken(backend, { log }),
    token: AUTOPILOT,
    log,
  });
  return { timer, requests, logs, asked };
}

const settle = async () => {
  for (let i = 0; i < 40; i += 1) await new Promise((resolve) => setImmediate(resolve));
};

test("a signed-in night: the minted token goes only into the worker's POST /runs body, and no log line carries it", async () => {
  const w = nightWorld({ answer: { ok: true, accessToken: GOOGLE, expiresIn: 3600 } });
  w.timer.start();
  await settle();
  w.timer.stop();
  assert.deepEqual(w.asked, [{ interactive: false, fresh: true }], "a fresh token, never an interactive sign-in");
  const carrying = w.requests.filter((r) => JSON.stringify(r).includes(GOOGLE));
  assert.equal(carrying.length, 1, "sent once");
  assert.equal(carrying[0].url, `http://127.0.0.1:${WORKER_PORT}/runs`);
  assert.equal(JSON.parse(carrying[0].init.body).googleAccessToken, GOOGLE);
  assert.equal(carrying[0].init.headers[TOKEN_HEADER], AUTOPILOT, "with this launch's autopilot token");
  assert.ok(w.logs.length > 0, "the night was logged");
  for (const line of w.logs) assert.ok(!line.includes(GOOGLE), `never logged: ${line}`);
});

test("a night with no sign-in: no search, the reason is logged without any token", async () => {
  const w = nightWorld({ answer: { ok: false, reason: "signed_out" } });
  w.timer.start();
  await settle();
  w.timer.stop();
  assert.equal(w.requests.filter((r) => Number(new URL(r.url).port) === WORKER_PORT).length, 0, "nothing asked of the worker");
  assert.ok(w.logs.some((l) => l === "google: no access token for the main process (signed_out)"));
  assert.ok(w.logs.some((l) => /nobody is signed in to Google/.test(l)));
});
