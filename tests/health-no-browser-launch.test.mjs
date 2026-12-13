/* autopilot-w1-train-B1: a web request must not be able to launch the PDF browser. The full API boots on
   loopback with the workflow and inbox mounted; the PDF browser is a fake executable that only counts its
   launches. Neither health GET may launch it (no Origin, no token: what an <img> or <script> tag sends);
   the protected POST probe launches it once, and the deep GET then reports that cached answer. */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const SERVER_DIR = join(resolve(dirname(fileURLToPath(import.meta.url)), ".."), "server");

/** @param {number} port */
function portIsFree(port) {
  return new Promise((done) => {
    const probe = createServer();
    probe.once("error", () => done(false));
    probe.listen(port, "127.0.0.1", () => probe.close(() => done(true)));
  });
}

/* G1's private band (19710-19729). A busy port belongs to another lane: wait, never take it. */
async function pickPort() {
  for (let round = 0; round < 40; round += 1) {
    for (let port = 19710; port <= 19719; port += 1) if (await portIsFree(port)) return port;
    await sleep(500);
  }
  throw new Error("no free port in 19710-19719");
}

/** @param {string} file */
const launches = (file) => existsSync(file) ? readFileSync(file, "utf8").split("\n").filter(Boolean).length : 0;

const TIMER_TOKEN = "timer-token-for-health-test";
const API_TOKEN = "api-token-for-health-test";

/**
 * Boots the real API with a fake PDF browser that only counts its launches.
 * `hosted` binds IPv6 loopback written in long form: the server treats any listen host outside its loopback
 * names as hosted (token required, the old deep-health probe path), yet nothing leaves this Mac.
 * @param {import("node:test").TestContext} t @param {{ hosted?: boolean }} [options]
 */
async function bootApi(t, { hosted = false } = {}) {
  const scratch = mkdtempSync(join(tmpdir(), "jobbored-health-launch-"));
  const marker = join(scratch, "launches.log");
  const fakeBrowser = join(scratch, "fake-chrome.sh");
  writeFileSync(fakeBrowser, `#!/bin/sh\necho launched >> "${marker}"\nexit 1\n`);
  chmodSync(fakeBrowser, 0o755);
  mkdirSync(join(scratch, "home"), { recursive: true });
  const port = await pickPort();
  const child = spawn(process.execPath, ["index.mjs"], {
    cwd: SERVER_DIR,
    env: {
      PATH: process.env.PATH || "", HOME: join(scratch, "home"), USERPROFILE: join(scratch, "home"),
      JOBBORED_HOME: join(scratch, "jobbored"), PORT: String(port),
      LISTEN_HOST: hosted ? "0:0:0:0:0:0:0:1" : "127.0.0.1",
      /* The workflow service mounts on loopback only; a hosted API has the legacy deep GET alone. */
      ...(hosted ? {} : { JOBBORED_WORKFLOW: "1", JOBBORED_WORKFLOW_DIR: join(scratch, "workflow") }),
      JOBBORED_AUTOPILOT_TOKEN: TIMER_TOKEN, JOBBORED_API_TOKEN: API_TOKEN,
      JOBBORED_CHROMIUM_PATH: fakeBrowser, HERMES_APPLICATIONS_ROOT: join(scratch, "applications"),
      JOBBORED_LOGOS_DIR: join(scratch, "logos"),
    },
    stdio: ["ignore", "ignore", "pipe"],
  });
  let stderr = "";
  child.stderr?.on("data", (chunk) => { stderr += String(chunk); });
  t.after(async () => {
    if (child.exitCode === null) {
      const exited = new Promise((done) => child.once("exit", done));
      child.kill();
      await exited;
    }
    rmSync(scratch, { recursive: true, force: true });
  });
  const base = hosted ? `http://[::1]:${port}` : `http://127.0.0.1:${port}`;
  let ready = false;
  for (let attempt = 0; attempt < 300 && child.exitCode === null; attempt += 1) {
    if ((await fetch(`${base}/health`).catch(() => null))?.ok) { ready = true; break; }
    await sleep(100);
  }
  assert.ok(ready, `API did not start: ${stderr.slice(-800)}`);
  return { base, launches: () => launches(marker) };
}

test("autopilot-w1-train-B1: neither health GET launches the PDF browser; only the protected POST probe does", async (t) => {
  const { base, launches: count } = await bootApi(t);
  const deepBody = await (await fetch(`${base}/health?deep=1`)).json();
  await fetch(`${base}/api/workflow/autopilot/health`);
  await fetch(`${base}/api/workflow/autopilot/health?probe=1`);
  await sleep(300);
  assert.equal(count(), 0, "no health GET launched the PDF browser");
  assert.equal(deepBody.checks.schemas.ok, true, "the deep GET still reports readiness");
  assert.equal(deepBody.checks.playwright.ok, false);
  assert.equal(deepBody.checks.playwright.state, "unchecked", JSON.stringify(deepBody.checks.playwright));

  const probe = await fetch(`${base}/api/workflow/autopilot/health/probe`, { method: "POST" });
  assert.equal(probe.status, 200);
  assert.equal((await probe.json()).pdfEngine, "unavailable");
  assert.ok(count() >= 1, "the POST probe launched the (fake) browser, so the counter works");
  const counted = count();
  const after = await (await fetch(`${base}/health?deep=1`)).json();
  assert.equal(after.checks.playwright.state, "checked", "the deep GET reports the POST probe's answer");
  assert.equal(after.checks.playwright.ok, false);
  await sleep(200);
  assert.equal(count(), counted, "reading the cached answer launched nothing");
});

/* Sol round 2: the timer token on a GET opened the launch path, so whoever holds it could launch from a GET.
   Every GET now reads the cached answer; the token changes nothing about that. */
test("autopilot-w1-train-B1: GETs carrying the app's timer token (with and without ?probe=1) launch nothing", async (t) => {
  const { base, launches: count } = await bootApi(t);
  const headers = { "x-jobbored-autopilot-token": TIMER_TOKEN };
  const authed = await fetch(`${base}/api/workflow/autopilot/health`, { headers });
  const authedProbe = await fetch(`${base}/api/workflow/autopilot/health?probe=1`, { headers });
  const legacy = await fetch(`${base}/health?deep=1`, { headers });
  await Promise.all([authed.text(), legacy.text()]);
  assert.equal(authed.status, 200);
  assert.equal(authedProbe.status, 200);
  assert.equal((await authedProbe.json()).pdfEngine, "unchecked", "?probe=1 with the token reports the cached state");
  await sleep(300);
  assert.equal(count(), 0, "no authenticated GET launched the PDF browser");

  /* Two POSTs in flight share one launch; the GETs between them still read only. */
  const [a, b] = await Promise.all([
    fetch(`${base}/api/workflow/autopilot/health/probe`, { method: "POST", headers }),
    fetch(`${base}/api/workflow/autopilot/health/probe`, { method: "POST", headers }),
  ]);
  await Promise.all([a.text(), b.text()]);
  const afterPost = count();
  assert.ok(afterPost >= 1, "the POST probe still launches");
  await fetch(`${base}/api/workflow/autopilot/health?probe=1`, { headers }).then((r) => r.text());
  await fetch(`${base}/api/workflow/autopilot/health/probe`, { method: "POST", headers }).then((r) => r.text());
  await sleep(200);
  assert.equal(count(), afterPost, "a GET and a POST inside 30 seconds reuse the answer");
});

test("autopilot-w1-train-B1: the hosted deep-health GET with the API token launches nothing", async (t) => {
  const { base, launches: count } = await bootApi(t, { hosted: true });
  const refused = await fetch(`${base}/health?deep=1`);
  assert.equal(refused.status, 401, "a hosted deep read still needs the API token");
  const answer = await fetch(`${base}/health?deep=1`, { headers: { "x-api-token": API_TOKEN } });
  const body = await answer.json();
  assert.equal(answer.status, 200, JSON.stringify(body));
  assert.equal(body.checks.playwright.state, "unchecked", "the hosted deep GET reports the cached state");
  const again = await (await fetch(`${base}/health?deep=1`, { headers: { authorization: `Bearer ${API_TOKEN}` } })).json();
  assert.equal(again.checks.playwright.state, "unchecked");
  await sleep(300);
  assert.equal(count(), 0, "the hosted deep GET launched no PDF browser");
});
