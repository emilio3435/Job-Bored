/**
 * Sol W4-B4: the dashboard's own /__proxy/* reads. The dashboard connects to
 * other loopback ports from its process, outside Chromium and its proxy, and
 * a packaged run cannot fence that process. So the browser fence answers the
 * reads that reach ngrok's inspector (4040) itself, and pins every worker
 * port to the check worker in a form the dashboard reads the same way.
 *
 * The second test runs the REAL dashboard (dev-server.mjs) under the server
 * fence, with a disposable listener as the check worker, and sends it exactly
 * what the browser fence lets through. Every port is picked free at run time;
 * nothing binds 4040, 8080, 3847 or 8644.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { createServer as createNetServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { LIVE_PORTS, dashboardPortFor, dashboardProxyRead, discoveryStateFixture } from "./fence.mjs";

const REPO = join(import.meta.dirname, "..", "..");
const SERVER_FENCE = join(import.meta.dirname, "server-fence.mjs");

/** @param {number} worker */
function hexFor(worker) {
  return `0x${worker.toString(16)}`;
}

test("dashboard reads: 4040 readers are answered here, worker ports are pinned the way the dashboard parses them (Sol W4-B4)", () => {
  const ports = { dashboard: 18580, api: 18581, worker: 18582 };
  const at = (path) => new URL(`http://127.0.0.1:${ports.dashboard}${path}`);

  assert.deepEqual(dashboardProxyRead(at("/__proxy/ngrok-tunnels"), ports), { action: "fixture", body: { tunnels: [] } });
  for (const path of ["/__proxy/discovery-state", "/__proxy/discovery-state?port=18582", "/__proxy/discovery-state?port=8644"]) {
    const d = dashboardProxyRead(at(path), ports);
    assert.equal(d.action, "fixture", path);
    assert.deepEqual(d.body, discoveryStateFixture(ports));
  }
  assert.equal(discoveryStateFixture(ports).worker.port, ports.worker);
  assert.equal(discoveryStateFixture(ports).recommendation, "ready");

  // The old rule compared with Number(): this value passed as the check
  // worker while the dashboard falls back to the live one.
  const hex = hexFor(ports.worker);
  assert.equal(Number(hex), ports.worker);
  assert.equal(dashboardPortFor(hex), LIVE_PORTS.worker);

  const pinned = (path) => {
    const d = dashboardProxyRead(at(path), ports);
    assert.equal(d.action, "pass", path);
    assert.ok(d.url, `${path} is pinned`);
    return new URL(d.url).searchParams.get("port");
  };
  for (const path of [
    "/__proxy/local-health",
    "/__proxy/local-health?port=",
    "/__proxy/local-health?port=8644",
    `/__proxy/local-health?port=${hex}`,
    "/__proxy/local-health?port=abc",
    "/__proxy/local-health?port=18582abc",
    "/__proxy/discovery-health",
    `/__proxy/discovery-health?port=${hex}`,
  ]) {
    assert.equal(pinned(path), String(ports.worker), path);
  }
  assert.deepEqual(dashboardProxyRead(at("/__proxy/local-health?port=18582"), ports), { action: "pass" });
  assert.deepEqual(dashboardProxyRead(at("/__proxy/ping"), ports), { action: "pass" });

  for (const raw of ["3847", "4040", "1.8582e4", "8080"]) {
    assert.deepEqual(dashboardProxyRead(at(`/__proxy/local-health?port=${encodeURIComponent(raw)}`), ports), { action: "refuse", asked: raw }, raw);
  }
});

function freePort() {
  return new Promise((resolve, reject) => {
    const s = createNetServer();
    s.once("error", reject);
    s.listen(0, "127.0.0.1", () => {
      const { port } = /** @type {import("node:net").AddressInfo} */ (s.address());
      s.close(() => resolve(port));
    });
  });
}

/** @param {string} url @param {number} timeoutMs */
async function waitUp(url, timeoutMs) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(1000) });
      if (r.status < 500) return;
    } catch {
      // not up yet
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`dashboard did not come up at ${url}`);
}

/** @param {string} log */
function egress(log) {
  if (!existsSync(log)) return [];
  return readFileSync(log, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l));
}

test("the real dashboard, fed what the fence lets through, connects only to the check worker; its discovery-state handler reaches for 4040 (Sol W4-B4)", { timeout: 60_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "rc-proxy-reads-"));
  const home = join(dir, "home");
  mkdirSync(home, { recursive: true });
  const log = join(dir, "egress.jsonl");
  let workerHits = 0;
  const worker = createServer((_req, res) => {
    workerHits += 1;
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ ok: true, service: "release-check-disposable" }));
  });
  await new Promise((r) => worker.listen(0, "127.0.0.1", r));
  const workerPort = /** @type {import("node:net").AddressInfo} */ (worker.address()).port;
  const dashboardPort = await freePort();
  const ports = { dashboard: dashboardPort, api: 0, worker: workerPort };
  const child = spawn(process.execPath, [join(REPO, "dev-server.mjs")], {
    cwd: REPO,
    env: {
      PATH: process.env.PATH,
      HOME: home,
      TMPDIR: dir,
      JOBBORED_HOME: join(home, ".jobbored"),
      PORT: String(dashboardPort),
      NODE_OPTIONS: `--import=${pathToFileURL(SERVER_FENCE).href}`,
      JOBBORED_RELEASE_CHECK_EGRESS_LOG: log,
      JOBBORED_RELEASE_CHECK_ALLOWED_PORTS: [dashboardPort, workerPort].join(","),
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  child.stdout.on("data", (d) => (output += d));
  child.stderr.on("data", (d) => (output += d));
  try {
    const origin = `http://localhost:${dashboardPort}`;
    await waitUp(`http://127.0.0.1:${dashboardPort}/__proxy/ping`, 30_000);
    const before = egress(log).length;

    for (const path of ["/__proxy/local-health", `/__proxy/local-health?port=${hexFor(workerPort)}`, "/__proxy/local-health?port=8644", "/__proxy/discovery-health"]) {
      const decision = dashboardProxyRead(new URL(`${origin}${path}`), ports);
      assert.equal(decision.action, "pass", path);
      const sent = decision.url || `${origin}${path}`;
      const hitsBefore = workerHits;
      const r = await fetch(sent.replace("localhost", "127.0.0.1"), { headers: { origin } });
      await r.arrayBuffer();
      assert.equal(workerHits, hitsBefore + 1, `${path} reached the disposable check worker (status ${r.status})`);
    }
    const loopbackRefusals = egress(log).slice(before).filter((e) => e.kind === "loopback");
    assert.deepEqual(loopbackRefusals, [], "no read tried another loopback port");

    // Without the fixture, the real handler goes for ngrok's inspector. The
    // server fence refuses it here; a packaged dashboard would not.
    const r = await fetch(`http://127.0.0.1:${dashboardPort}/__proxy/discovery-state?port=${workerPort}`, { headers: { origin } });
    await r.arrayBuffer();
    const ports4040 = egress(log).slice(before).filter((e) => Number(e.port) === 4040);
    assert.ok(ports4040.length >= 1, `the real discovery-state handler tried 4040; egress log: ${JSON.stringify(egress(log))}`);
  } catch (error) {
    error.message += `\n--- dashboard output ---\n${output.slice(-2000)}`;
    throw error;
  } finally {
    child.kill("SIGTERM");
    await new Promise((r) => (child.exitCode !== null ? r() : child.once("exit", r)));
    await new Promise((r) => worker.close(r));
    rmSync(dir, { recursive: true, force: true });
  }
});
