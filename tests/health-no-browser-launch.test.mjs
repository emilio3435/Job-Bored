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

/* F1's private band, upper half (19520-19529). A busy port belongs to another lane: wait, never take it. */
async function pickPort() {
  for (let round = 0; round < 40; round += 1) {
    for (let port = 19520; port <= 19523; port += 1) if (await portIsFree(port)) return port;
    await sleep(500);
  }
  throw new Error("no free port in 19520-19523");
}

/** @param {string} file */
const launches = (file) => existsSync(file) ? readFileSync(file, "utf8").split("\n").filter(Boolean).length : 0;

test("autopilot-w1-train-B1: neither health GET launches the PDF browser; only the protected POST probe does", async (t) => {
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
      JOBBORED_HOME: join(scratch, "jobbored"), PORT: String(port), LISTEN_HOST: "127.0.0.1",
      JOBBORED_WORKFLOW: "1", JOBBORED_WORKFLOW_DIR: join(scratch, "workflow"),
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
  const base = `http://127.0.0.1:${port}`;
  let ready = false;
  for (let attempt = 0; attempt < 300 && child.exitCode === null; attempt += 1) {
    if ((await fetch(`${base}/health`).catch(() => null))?.ok) { ready = true; break; }
    await sleep(100);
  }
  assert.ok(ready, `API did not start: ${stderr.slice(-800)}`);

  const deepBody = await (await fetch(`${base}/health?deep=1`)).json();
  await fetch(`${base}/api/workflow/autopilot/health`);
  await fetch(`${base}/api/workflow/autopilot/health?probe=1`);
  await sleep(300);
  assert.equal(launches(marker), 0, "no health GET launched the PDF browser");
  assert.equal(deepBody.checks.schemas.ok, true, "the deep GET still reports readiness");
  assert.equal(deepBody.checks.playwright.ok, false);
  assert.equal(deepBody.checks.playwright.state, "unchecked", JSON.stringify(deepBody.checks.playwright));

  const probe = await fetch(`${base}/api/workflow/autopilot/health/probe`, { method: "POST" });
  assert.equal(probe.status, 200);
  assert.equal((await probe.json()).pdfEngine, "unavailable");
  assert.ok(launches(marker) >= 1, "the POST probe launched the (fake) browser, so the counter works");
  const counted = launches(marker);
  const after = await (await fetch(`${base}/health?deep=1`)).json();
  assert.equal(after.checks.playwright.state, "checked", "the deep GET reports the POST probe's answer");
  assert.equal(after.checks.playwright.ok, false);
  await sleep(200);
  assert.equal(launches(marker), counted, "reading the cached answer launched nothing");
});
