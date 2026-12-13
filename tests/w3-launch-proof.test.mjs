// Sol autopilot-w3-train-B1, B7: the build fingerprint is public, so the app
// asks each launch's dashboard and API to prove they hold this launch's
// secret. These run the real dev-server.mjs and server/index.mjs on this
// lane's private ports (19316, 19317) with a temp HOME, and check the
// answer each gives to the app's challenge.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { resolveDevServerEnv, resolveScraperEnv } from "../scripts/lib/runtime-env.mjs";
import { LAUNCH_CHALLENGE_HEADER, LAUNCH_PROOF_LABEL, launchProof } from "../server/launch-proof.mjs";
import {
  LAUNCH_CHALLENGE_HEADER as APP_HEADER,
  LAUNCH_PROOF_LABEL as APP_LABEL,
  LAUNCH_PROOF_LABEL_WORKER,
  expectedLaunchProof,
  launchProofMatches,
  newLaunchChallenge,
  newLaunchSecret,
} from "../desktop/launch-proof.mjs";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..");
const BUILD = "0.2.0+abcdef012345-lq2k3";
const P = { dashboard: 19316, api: 19317, worker: 19318 };

function get(port, path, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = request({ host: "127.0.0.1", port, path, method: "GET", headers, timeout: 5000 }, (res) => {
      let text = "";
      res.setEncoding("utf8");
      res.on("data", (c) => (text += c));
      res.on("end", () => resolve({ status: res.statusCode, text }));
    });
    req.on("timeout", () => req.destroy(new Error(`timeout ${path}`)));
    req.on("error", reject);
    req.end();
  });
}

async function withServer(spec, port, path, headers, fn) {
  const child = spawn(spec.cmd === "npm" ? process.execPath : spec.cmd, spec.args, { cwd: spec.cwd, env: spec.env, stdio: ["ignore", "pipe", "pipe"] });
  let log = "";
  child.stdout.on("data", (c) => (log += c));
  child.stderr.on("data", (c) => (log += c));
  try {
    for (let i = 0; i < 150; i += 1) {
      if (child.exitCode !== null) break;
      try {
        if ((await get(port, path, headers)).status === 200) return await fn();
      } catch {
        // not up yet
      }
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error(`no answer on ${port}${path}: ${log.slice(-2000)}`);
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      const exited = new Promise((r) => child.once("exit", r));
      child.kill("SIGTERM");
      await exited;
    }
  }
}

test("the app's check and the servers' answer are the same HMAC", () => {
  assert.equal(APP_HEADER, LAUNCH_CHALLENGE_HEADER);
  const secret = newLaunchSecret();
  const challenge = newLaunchChallenge();
  assert.equal(launchProof(secret, challenge), expectedLaunchProof(secret, challenge));
  assert.equal(launchProofMatches(secret, challenge, launchProof(secret, challenge)), true);
  assert.equal(launchProofMatches(secret, challenge, launchProof(newLaunchSecret(), challenge)), false, "another launch's secret");
  assert.equal(launchProofMatches(secret, newLaunchChallenge(), launchProof(secret, challenge)), false, "an answer to another challenge");
  assert.equal(launchProofMatches(secret, challenge, undefined), false);
  assert.equal(launchProof("", challenge), "", "no secret, no proof");
  assert.equal(launchProof(secret, "short"), "", "a malformed challenge gets none");
  // The app's default label is the servers' label; the worker's own label never matches a server answer.
  assert.equal(APP_LABEL, LAUNCH_PROOF_LABEL);
  assert.equal(expectedLaunchProof(secret, challenge, APP_LABEL), launchProof(secret, challenge));
  assert.notEqual(LAUNCH_PROOF_LABEL_WORKER, LAUNCH_PROOF_LABEL);
  assert.equal(launchProofMatches(secret, challenge, launchProof(secret, challenge), LAUNCH_PROOF_LABEL_WORKER), false,
    "a server's (API-label) answer is no worker proof");
  assert.equal(launchProofMatches(secret, challenge, expectedLaunchProof(secret, challenge, LAUNCH_PROOF_LABEL_WORKER), LAUNCH_PROOF_LABEL_WORKER), true);
  assert.equal(launchProofMatches(secret, challenge, expectedLaunchProof(secret, challenge, LAUNCH_PROOF_LABEL_WORKER)), false,
    "a worker-label answer is no server proof");
});

test("Sol B1: the real dashboard proves this launch's key on a challenge, never shows the key, and a dashboard of another launch cannot", async () => {
  const root = mkdtempSync(join(tmpdir(), "w3-launch-proof-dash-"));
  const key = newLaunchSecret();
  const spec = resolveDevServerEnv({
    appRoot: REPO,
    home: root,
    execPath: process.execPath,
    desktop: true,
    desktopVersion: "0.2.0",
    desktopBuild: BUILD,
    launchKey: key,
    ports: P,
    baseEnv: { PATH: "/usr/bin:/bin", JOBBORED_DESKTOP_LAUNCH_KEY: "inherited-key-must-be-dropped-000000" },
  });
  assert.equal(spec.env.JOBBORED_DESKTOP_LAUNCH_KEY, key, "this launch's key, never an inherited one");
  const wide = resolveDevServerEnv({ appRoot: REPO, home: root, execPath: process.execPath, desktop: true, ports: P, baseEnv: { PATH: "/usr/bin", COMMAND_CENTER_LISTEN_HOST: "0.0.0.0" } });
  assert.equal(wide.env.COMMAND_CENTER_LISTEN_HOST, "127.0.0.1", "the dashboard binds the address the window loads, whatever the environment says");
  const origin = { origin: `http://localhost:${P.dashboard}` };
  try {
    await withServer(spec, P.dashboard, "/__proxy/ping", origin, async () => {
      const challenge = newLaunchChallenge();
      const res = await get(P.dashboard, "/__proxy/ping", { ...origin, [LAUNCH_CHALLENGE_HEADER]: challenge });
      const body = JSON.parse(res.text);
      assert.equal(body.desktopBuild, BUILD);
      assert.equal(launchProofMatches(key, challenge, body.launchProof), true, "the dashboard this launch started proves it");
      assert.equal(launchProofMatches(newLaunchSecret(), challenge, body.launchProof), false, "a later launch's key does not match it");
      assert.equal(res.text.includes(key), false, "the key itself never leaves the server");
      const plain = JSON.parse((await get(P.dashboard, "/__proxy/ping", origin)).text);
      assert.equal("launchProof" in plain, false, "no challenge, no proof field");
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("Sol B7: the real API's health answer is bound to the timer token it holds", async () => {
  const root = mkdtempSync(join(tmpdir(), "w3-launch-proof-api-"));
  const earlier = newLaunchSecret();
  const spec = resolveScraperEnv({
    appRoot: REPO,
    home: root,
    execPath: process.execPath,
    desktop: true,
    desktopVersion: "0.2.0",
    desktopBuild: BUILD,
    autopilotToken: earlier,
    ports: P,
    baseEnv: { PATH: "/usr/bin:/bin" },
  });
  assert.equal(spec.env.JOBBORED_DESKTOP_LAUNCH_KEY, undefined, "the API never gets the dashboard's key");
  const wide = resolveScraperEnv({ appRoot: REPO, home: root, execPath: process.execPath, desktop: true, ports: P, baseEnv: { PATH: "/usr/bin", LISTEN_HOST: "0.0.0.0" } });
  assert.equal(wide.env.LISTEN_HOST, "127.0.0.1", "the API binds the address the app probes");
  try {
    await withServer(spec, P.api, "/health", {}, async () => {
      const challenge = newLaunchChallenge();
      const res = await get(P.api, "/health", { [LAUNCH_CHALLENGE_HEADER]: challenge });
      const body = JSON.parse(res.text);
      assert.equal(body.desktopBuild, BUILD);
      assert.equal(launchProofMatches(earlier, challenge, body.launchProof), true, "it proves the token it was started with");
      // The relaunched app has a new token: this API (left by the earlier launch) cannot prove it.
      assert.equal(launchProofMatches(newLaunchSecret(), challenge, body.launchProof), false);
      assert.equal(res.text.includes(earlier), false, "the token never appears in the answer");
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
