/* W9 C1: POST /health/probe, the PDF browser check for a host without the workflow service (the hosted
   image). Boots the real server/index.mjs with a fake PDF browser that only counts its launches. Every
   health GET launches nothing (autopilot-w1-train-B1); the POST needs the API token, refuses any Origin,
   shares one launch between concurrent callers, reuses its answer for 30 seconds, and sits behind the
   route limiter. */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { isLimitedRoute } from "../server/route-limits.mjs";

const SERVER_DIR = join(resolve(dirname(fileURLToPath(import.meta.url)), ".."), "server");
const API_TOKEN = "api-token-for-health-probe-test";
const DASHBOARD = "https://dashboard.example";

/** @param {number} port */
function portIsFree(port) {
  return new Promise((done) => {
    const probe = createServer();
    probe.once("error", () => done(false));
    probe.listen(port, "127.0.0.1", () => probe.close(() => done(true)));
  });
}

/* C1's private band (20110-20129). A busy port belongs to another lane: wait, never take it. */
async function pickPort() {
  for (let round = 0; round < 40; round += 1) {
    for (let port = 20112; port <= 20129; port += 1) if (await portIsFree(port)) return port;
    await sleep(500);
  }
  throw new Error("no free port in 20112-20129");
}

/** @param {string} file */
const launches = (file) => existsSync(file) ? readFileSync(file, "utf8").split("\n").filter(Boolean).length : 0;

/**
 * `hosted` binds IPv6 loopback written in long form: the server treats any listen host outside its loopback
 * names as hosted (token required), yet nothing leaves this Mac. No workflow service is mounted, as in the image.
 * @param {import("node:test").TestContext} t @param {{ hosted?: boolean, env?: Record<string, string> }} [options]
 */
async function bootApi(t, { hosted = false, env = {} } = {}) {
  const scratch = mkdtempSync(join(tmpdir(), "jobbored-health-probe-"));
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
      JOBBORED_API_TOKEN: API_TOKEN, COMMAND_CENTER_ALLOWED_ORIGINS: DASHBOARD,
      JOBBORED_CHROMIUM_PATH: fakeBrowser, HERMES_APPLICATIONS_ROOT: join(scratch, "applications"),
      JOBBORED_LOGOS_DIR: join(scratch, "logos"),
      ...env,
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

const bearer = { authorization: `Bearer ${API_TOKEN}` };

test("W9 C1: hosted POST /health/probe needs the token, refuses any Origin, and shares one launch", async (t) => {
  const { base, launches: count } = await bootApi(t, { hosted: true });

  /* No GET launches, token or not. */
  await fetch(`${base}/health`).then((r) => r.text());
  assert.equal((await fetch(`${base}/health?deep=1`)).status, 401);
  const before = await (await fetch(`${base}/health?deep=1`, { headers: bearer })).json();
  assert.equal(before.checks.playwright.state, "unchecked", JSON.stringify(before.checks.playwright));
  assert.equal(before.checks.playwright.ok, false);

  /* Refused POSTs launch nothing. */
  const noToken = await fetch(`${base}/health/probe`, { method: "POST" });
  assert.equal(noToken.status, 401);
  const allowedOrigin = await fetch(`${base}/health/probe`, { method: "POST", headers: { ...bearer, origin: DASHBOARD } });
  assert.equal(allowedOrigin.status, 403, "even an origin the CORS policy admits cannot start the browser");
  assert.equal((await allowedOrigin.json()).code, "origin_not_allowed");
  const otherOrigin = await fetch(`${base}/health/probe`, { method: "POST", headers: { ...bearer, origin: "https://evil.example" } });
  assert.equal(otherOrigin.status, 403);
  await otherOrigin.text();
  await sleep(300);
  assert.equal(count(), 0, "no GET and no refused POST launched the PDF browser");

  /* Two POSTs in flight share one launch and answer the deep GET's body. */
  const [a, b] = await Promise.all([
    fetch(`${base}/health/probe`, { method: "POST", headers: bearer }),
    fetch(`${base}/health/probe`, { method: "POST", headers: bearer }),
  ]);
  const [bodyA, bodyB] = await Promise.all([a.json(), b.json()]);
  assert.equal(a.status, 200, JSON.stringify(bodyA));
  assert.equal(b.status, 200, JSON.stringify(bodyB));
  assert.equal(a.headers.get("cache-control"), "no-store");
  assert.equal(count(), 1, "two concurrent POSTs launched the browser once");
  assert.equal(bodyA.service, "command-center-job-scraper");
  assert.equal(bodyA.checks.schemas.ok, true);
  assert.equal(bodyA.checks.playwright.state, "checked");
  assert.equal(bodyA.checks.playwright.ok, false, "the fake browser exits at once");
  assert.equal(bodyA.checks.playwright.browser, "system");
  assert.deepEqual(bodyB.checks.playwright, bodyA.checks.playwright);

  /* The GET reports that checked result; a POST inside 30 seconds reuses it. */
  const after = await (await fetch(`${base}/health?deep=1`, { headers: bearer })).json();
  assert.deepEqual(after.checks.playwright, bodyA.checks.playwright);
  const again = await (await fetch(`${base}/health/probe`, { method: "POST", headers: bearer })).json();
  assert.deepEqual(again.checks.playwright, bodyA.checks.playwright);
  await sleep(200);
  assert.equal(count(), 1, "the GET and the second POST launched nothing");
});

test("W9 C1: on loopback a POST /health/probe from a page is refused, and the route limiter covers it", async (t) => {
  assert.equal(isLimitedRoute("POST", "/health/probe"), true);
  /* Two a minute: the limiter admits a request before the route sees its Origin, so the refused page's
     POST spends one, the next launches, and the third is limited. */
  const { base, launches: count } = await bootApi(t, { env: { JOBBORED_ROUTE_RATE_PER_MINUTE: "2" } });
  const fromPage = await fetch(`${base}/health/probe`, { method: "POST", headers: { origin: base } });
  assert.equal(fromPage.status, 403);
  assert.equal((await fromPage.json()).code, "origin_not_allowed");
  await sleep(300);
  assert.equal(count(), 0, "a page's POST launched nothing");

  const first = await fetch(`${base}/health/probe`, { method: "POST" });
  await first.text();
  assert.equal(first.status, 200);
  assert.equal(count(), 1);
  const limited = await fetch(`${base}/health/probe`, { method: "POST" });
  assert.equal(limited.status, 429, "past the per-minute budget the limiter answers first");
  assert.equal((await limited.json()).code, "rate_limited");
  await sleep(200);
  assert.equal(count(), 1);
});
